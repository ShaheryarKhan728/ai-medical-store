import type { Page } from "@playwright/test";
import { apiJson, e164, expect, nav, stockOf, test, uniquePhone } from "../fixtures";

/** Search the Counter's medicine picker and add the first exact brand match. */
async function addMedicine(page: Page, query: string, brand: string) {
  await page.getByRole("searchbox", { name: "Search medicine" }).fill(query);
  await page.getByRole("listbox").getByRole("button", { name: new RegExp(`^${brand}\\b`) }).first().click();
  await expect(page.locator("li.line", { hasText: brand })).toBeVisible();
}

function line(page: Page, brand: string) {
  return page.locator("li.line", { hasText: brand });
}

test.describe("Counter POS", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await nav(page, "Counter");
    await expect(page.getByRole("heading", { level: 1, name: "Counter" })).toBeVisible();
  });

  test("Panadol 2 patte, cash: total Rs 50 and the receipt", async ({ page, api, problems }) => {
    const before = await stockOf(api, "Panadol");
    await addMedicine(page, "Panadol", "Panadol");
    const l = line(page, "Panadol");
    await l.getByRole("spinbutton", { name: "Quantity" }).fill("2");
    await l.getByRole("button", { name: "patta", exact: true }).click();
    await expect(l.getByText("20 goli")).toBeVisible();
    await expect(page.locator(".totals .grand")).toContainText("Rs 50");

    await page.getByRole("button", { name: "Cash", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Bill ho gaya" })).toBeVisible();
    await expect(page.locator(".stat-value")).toHaveText("Rs 50");
    const receipt = page.locator("pre.receipt");
    await expect(receipt).toContainText("Shifa Medical Store");
    await expect(receipt).toContainText("Pharmacist: Ph. Sana Tariq");
    await expect(receipt).toContainText("Panadol × 2 strips — Rs 50");
    await expect(receipt).toContainText("Total: Rs 50");
    await expect(receipt).toContainText("Payment: Cash");
    await expect(receipt).toContainText("Shukriya");
    expect(await stockOf(api, "Panadol")).toBe(before - 20);

    await page.getByRole("button", { name: "Nayi sale" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Counter" })).toBeVisible();
    expect(problems.errors).toEqual([]);
  });

  test("Rx-only Norvasc 5 is blocked until a pharmacist is chosen", async ({ page }) => {
    await addMedicine(page, "Norvasc", "Norvasc 5");
    await expect(line(page, "Norvasc 5").getByText("Rx", { exact: true })).toBeVisible();
    await expect(page.getByText("Rx dawai hai: pharmacist ki manzoori zaroori.")).toBeVisible();

    await page.getByRole("button", { name: "Cash", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveText("Rx dawai ke liye pharmacist chunein.");
    await expect(page.getByRole("heading", { name: "Bill ho gaya" })).toHaveCount(0);

    await page.getByRole("combobox", { name: "Pharmacist" }).selectOption({ label: "Ph. Sana Tariq" });
    await page.getByRole("button", { name: "Cash", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Bill ho gaya" })).toBeVisible();
    // 1 patta of Norvasc 5 = 10 × Rs 35.
    await expect(page.locator(".stat-value")).toHaveText("Rs 350");
    await expect(page.locator("pre.receipt")).toContainText("Norvasc 5 × 1 strip — Rs 350");
  });

  test("Khata sale for 0300-1234567 shows on Khata; a payment lowers the balance", async ({ page, api }) => {
    const { id: customerId } = (await apiJson<{ id: number }[]>(await api.get("customers", { params: { q: "+923001234567" } })))[0]!;
    const owed = async () => (await apiJson<{ balance: number }>(await api.get(`pos/khata/${customerId}`))).balance;
    const before = await owed();

    await addMedicine(page, "Brufen", "Brufen 400");
    await page.getByPlaceholder("Phone 03xx-xxxxxxx").fill("0300-1234567");
    await page.getByRole("button", { name: "Dhoondein" }).click();
    await expect(page.getByText("✓ Ahmed Raza · +923001234567")).toBeVisible();
    // 1 patta of Brufen 400 = 10 × Rs 9.
    await expect(page.locator(".totals .grand")).toContainText("Rs 90");
    await page.getByRole("button", { name: "Khata", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Bill ho gaya" })).toBeVisible();
    await expect(page.locator("pre.receipt")).toContainText("Payment: Khata");
    expect(await owed()).toBe(before + 9000);

    await nav(page, "Khata");
    const row = page.locator("li.row", { hasText: "Ahmed Raza" });
    const rs = (p: number) => `Rs ${p / 100}`;
    await expect(row).toContainText(rs(before + 9000));
    await row.click();
    await expect(page.getByRole("heading", { level: 2, name: "Ahmed Raza" })).toBeVisible();
    await expect(page.getByText(`Baqaya: ${rs(before + 9000)}`)).toBeVisible();

    await page.getByRole("spinbutton", { name: "Amount" }).fill("40");
    await page.getByRole("button", { name: "Payment record karein" }).click();
    await expect(page.getByText(`Baqaya: ${rs(before + 5000)}`)).toBeVisible();
    await expect(row).toContainText(rs(before + 5000));
    expect(await owed()).toBe(before + 5000);
  });

  test("a chronic line with dose per day creates a refill plan on Aaj → monthly customers", async ({ page }) => {
    const phone = uniquePhone();
    const name = "Chronic Counter " + phone.slice(-4);
    await addMedicine(page, "Loprin", "Loprin 75");
    const l = line(page, "Loprin 75");
    await l.getByRole("checkbox", { name: "Roz ki dawai (refill reminder)" }).check();
    await l.getByRole("spinbutton", { name: "Roz kitni goli" }).fill("1");
    await l.getByRole("combobox", { name: "Bimari" }).fill("Heart");
    await page.getByPlaceholder("Phone 03xx-xxxxxxx").fill(phone);
    await page.getByRole("textbox", { name: "Naam", exact: true }).fill(name);
    await expect(page.getByRole("checkbox", { name: /refill reminders ke liye raazi hai/ })).toBeChecked();
    await page.getByRole("button", { name: "Cash", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Bill ho gaya" })).toBeVisible();
    await expect(page.getByText(/Refill reminder lag gaya: Loprin 75 \(khatam/)).toBeVisible();

    await nav(page, "Aaj");
    await page.getByRole("tab", { name: "Sab mahana customers" }).click();
    const row = page.getByRole("row", { name: new RegExp(name) });
    await expect(row).toContainText("Loprin 75");
    await expect(row).toContainText("Heart");
    await expect(row).toContainText(e164(phone));
    // 1 patta = 10 goli at 1 a day.
    await expect(row).toContainText("10 din");
  });
});
