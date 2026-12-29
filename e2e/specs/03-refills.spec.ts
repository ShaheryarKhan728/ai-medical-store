import { e164, expect, nav, newCustomer, planDueIn, test } from "../fixtures";

test.describe("Refills (Aaj)", () => {
  test("a plan due in 3 days: run today's list, WhatsApp one row, then Sab bhej dein", async ({ page, api, problems }) => {
    const first = await newCustomer(api, "Refill Rashid");
    const second = await newCustomer(api, "Refill Samina");
    await planDueIn(api, first.id, "Norvasc 5", 3, "BP");
    await planDueIn(api, second.id, "Glucophage 500", 3, "Sugar");

    await page.goto("/");
    await nav(page, "Aaj");
    await expect(page.getByRole("heading", { level: 1, name: "Aaj" })).toBeVisible();
    await page.getByRole("button", { name: "Run today's list" }).click();

    const row1 = page.locator("li.row", { hasText: first.name });
    const row2 = page.locator("li.row", { hasText: second.name });
    await expect(row1).toBeVisible();
    await expect(row1).toContainText("BP");
    await expect(row1).toContainText("3 din");
    await expect(row2).toContainText("Sugar");

    // Names are on by default: the reminder (shown on hover and sent in the link) names the medicine.
    const wa1 = row1.getByRole("button", { name: "WhatsApp" });
    await expect(wa1).toHaveAttribute("title", /Norvasc 5/);
    await expect(wa1).toHaveAttribute("title", /3 din/);

    const popupPromise = page.context().waitForEvent("page");
    await wa1.click();
    const popup = await popupPromise;
    await popup.waitForLoadState();
    const url = new URL(popup.url());
    expect(url.host).toBe("wa.me");
    expect(url.pathname).toBe("/" + e164(first.phone).slice(1));
    expect(url.searchParams.get("text")).toContain("Norvasc 5");
    await popup.close();

    await expect(row1.getByText("Bheja")).toBeVisible();
    await expect(row1.getByRole("button", { name: "WhatsApp" })).toHaveCount(0);

    // Survives a reload: the server recorded it.
    await page.reload();
    await expect(page.locator("li.row", { hasText: first.name }).getByText("Bheja")).toBeVisible();

    await page.getByRole("button", { name: "Sab bhej dein" }).click();
    await expect(page.getByText(/\d+ bhej diye/)).toBeVisible();
    await expect(page.locator("li.row", { hasText: second.name }).getByText("Bheja")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sab bhej dein" })).toBeDisabled();
    expect(problems.errors).toEqual([]);
  });
});
