import { expect, nav, stockOf, test } from "../fixtures";

/** "Rs 1,234.50" → 123450 paisa */
const paisa = (s: string) => Math.round(Number(s.replace(/[^\d.]/g, "")) * 100);

test.describe("Expiry radar", () => {
  test("banded rows; Return asks to confirm, then the row leaves and totals drop", async ({ page, problems }) => {
    await page.goto("/");
    await nav(page, "Expiry");
    await expect(page.getByRole("heading", { level: 1, name: "Expiry radar" })).toBeVisible();

    const rows = page.locator("tbody tr");
    await expect(rows.first()).toBeVisible();
    // Every row is coloured by its band.
    const classes = await rows.evaluateAll((trs) => trs.map((tr) => tr.className));
    expect(classes.length).toBeGreaterThan(0);
    for (const c of classes) expect(c).toMatch(/^band-(expired|30|60|90|later)$/);
    for (const label of ["Expire ho chuki", "30 din", "60 din", "90 din", "Kul"]) {
      await expect(page.locator(".stat", { hasText: label }).first()).toBeVisible();
    }

    // Voltral Emulgel batch VE2401 (seeded to expire 2027-01-17) is within 90 days (or already expired).
    const row = page.getByRole("row", { name: /Voltral Emulgel/ });
    await expect(row).toContainText("VE2401");
    const value = paisa(await row.locator("td.num").last().innerText());
    const kul = page.locator(".stat", { hasText: "Kul" }).locator(".stat-value");
    const before = paisa(await kul.innerText());
    expect(value).toBeGreaterThan(0);

    // Cancel the confirm: nothing happens.
    page.once("dialog", (d) => d.dismiss());
    await row.getByRole("button", { name: "Return" }).click();
    await expect(row).toBeVisible();

    let message = "";
    page.once("dialog", (d) => {
      message = d.message();
      void d.accept();
    });
    await row.getByRole("button", { name: "Return" }).click();
    await expect(row).toHaveCount(0);
    expect(message).toContain("Voltral Emulgel batch VE2401: distributor ko wapas?");
    await expect(kul).toHaveText(new RegExp(`^Rs ${((before - value) / 100).toLocaleString("en-US")}(\\.\\d\\d)?$`));

    // The server agrees after a reload.
    await page.reload();
    await expect(page.locator("tbody tr").first()).toBeVisible();
    await expect(page.getByRole("row", { name: /Voltral Emulgel/ })).toHaveCount(0);
    expect(problems.errors).toEqual([]);
  });
});

test.describe("Stock", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await nav(page, "Stock");
    await expect(page.getByRole("heading", { level: 1, name: "Stock" })).toBeVisible();
  });

  test("search by salt finds both amlodipine brands", async ({ page }) => {
    await page.getByPlaceholder("Brand ya salt se search").fill("amlodipine");
    const list = page.locator("ul.rows");
    await expect(list.locator("li")).toHaveCount(2);
    await expect(list).toContainText("Norvasc 5");
    await expect(list).toContainText("Amlopin 5");
    await list.locator("li", { hasText: "Norvasc 5" }).click();
    await expect(page.getByRole("heading", { level: 2, name: /Norvasc 5/ })).toBeVisible();
    await expect(page.getByText("Substitutes (same salt)")).toBeVisible();
    await expect(page.locator(".mini-list")).toContainText("Amlopin 5");
  });

  test("purchase with a future expiry adds stock; a past expiry is refused", async ({ page, api }) => {
    const before = await stockOf(api, "Surbex Z");
    await page.getByRole("tab", { name: "Purchase entry" }).click();
    await page.getByRole("combobox", { name: "Supplier" }).selectOption({ label: "Premier Distributors" });
    await page.getByRole("searchbox", { name: "Search medicine" }).fill("Surbex");
    await page.getByRole("listbox").getByRole("button", { name: /Surbex Z/ }).click();
    const nextYear = new Date().getFullYear() + 2;
    await page.getByRole("textbox", { name: "Batch no" }).fill("E2E-SZ-1");
    await page.getByLabel("Expiry").fill(`${nextYear}-06-30`);
    await page.getByRole("spinbutton", { name: "Qty" }).fill("60");
    await page.getByRole("spinbutton", { name: "Cost" }).fill("10");
    await page.getByRole("button", { name: "Save purchase" }).click();
    await expect(page.getByText("✓ Purchase save ho gayi")).toBeVisible();
    expect(await stockOf(api, "Surbex Z")).toBe(before + 60);

    // Past expiry: the server refuses and the page says why.
    await page.getByRole("searchbox", { name: "Search medicine" }).fill("Surbex");
    await page.getByRole("listbox").getByRole("button", { name: /Surbex Z/ }).click();
    await page.getByRole("textbox", { name: "Batch no" }).fill("E2E-SZ-OLD");
    await page.getByLabel("Expiry").fill("2020-01-31");
    await page.getByRole("spinbutton", { name: "Qty" }).fill("10");
    await page.getByRole("spinbutton", { name: "Cost" }).fill("10");
    await page.getByRole("button", { name: "Save purchase" }).click();
    await expect(page.getByRole("alert")).toContainText(/expir/i);
    await expect(page.getByText("✓ Purchase save ho gayi")).toHaveCount(0);
    expect(await stockOf(api, "Surbex Z")).toBe(before + 60);

    // The list shows the new stock too.
    await page.getByRole("tab", { name: "Dawaiyan" }).click();
    await page.getByPlaceholder("Brand ya salt se search").fill("Surbex");
    await page.locator("ul.rows li", { hasText: "Surbex Z" }).click();
    await expect(page.getByRole("row", { name: /E2E-SZ-1/ })).toContainText("60");
  });

  test("reorder tab lists low stock and offers the distributor WhatsApp link", async ({ page, problems }) => {
    await page.getByRole("tab", { name: "Reorder" }).click();
    await expect(page.getByRole("heading", { name: "Reorder list" })).toBeVisible();
    // Earlier flows sold ORS and returned the Voltral batch, so something is below its reorder level.
    await expect(page.locator("tbody tr").first()).toBeVisible();
    await page.getByRole("combobox", { name: "Supplier" }).selectOption({ label: "Muller & Phipps" });
    const link = page.getByRole("link", { name: /Distributor ko WhatsApp \(Muller & Phipps\)/ });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", /^https:\/\/wa\.me\/924235700000\?text=/);
    await expect(page.locator("pre.receipt")).toContainText("Assalam o Alaikum Muller & Phipps");
    expect(problems.errors).toEqual([]);
  });
});
