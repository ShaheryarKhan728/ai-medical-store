import { e164, expect, newCustomer, planDueIn, test } from "../fixtures";

// Phone-only checks (tap, sideways scroll); runs only in the "pixel-7" project. Every other spec runs at both sizes.
test.describe("Phone size (Pixel 7) @phone-only", () => {
  test("the nav is usable: every page is reachable and the page does not scroll sideways", async ({ page, problems }) => {
    await page.goto("/");
    await expect(page.getByRole("link", { name: /Shifa Medical Store/ })).toBeVisible();
    const navBar = page.getByRole("navigation", { name: "Main" });
    for (const [label, heading] of [
      ["Aaj", "Aaj"], ["Counter", "Counter"], ["Orders", "Orders"], ["Expiry", "Expiry radar"], ["Stock", "Stock"],
      ["Khata", "Khata"], ["Chats", "Chats"], ["Reports", "Reports"], ["POS link", "POS link"], ["Settings", "Settings"], ["Home", "Dashboard"],
    ] as const) {
      const link = navBar.getByRole("link", { name: label, exact: true });
      await link.tap();
      await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
      await expect(link).toHaveClass(/active/);
      // The current page's link is fully on screen (the nav scrolls it into view).
      await expect(link).toBeInViewport({ ratio: 0.95 });
      await expect(page.getByText("Load ho raha hai…")).toHaveCount(0);
      // The nav itself scrolls sideways; the page must not.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${label} page is wider than the phone`).toBeLessThanOrEqual(1);
    }
    expect(problems.errors).toEqual([]);
  });

  test("opening a page directly shows its nav link (the nav scrolls to it)", async ({ page }) => {
    for (const [path, label] of [["/settings", "Settings"], ["/reports", "Reports"], ["/stock", "Stock"]] as const) {
      await page.goto(path);
      const link = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: label, exact: true });
      await expect(link).toHaveClass(/active/);
      await expect(link).toBeInViewport({ ratio: 0.95 });
    }
  });

  test("Stock tabs all fit on the screen", async ({ page }) => {
    await page.goto("/stock");
    for (const tab of ["Dawaiyan", "Purchase entry", "CSV import", "Reorder"]) {
      await expect(page.getByRole("tab", { name: tab })).toBeInViewport({ ratio: 0.95 });
    }
    await page.getByRole("tab", { name: "Reorder" }).tap();
    await expect(page.getByRole("heading", { name: "Reorder list" })).toBeVisible();
  });

  test("Aaj: run today's list, WhatsApp a row, it turns into Bheja", async ({ page, api }) => {
    const c = await newCustomer(api, "Mobile Mehwish");
    await planDueIn(api, c.id, "Getryl 2", 3, "Sugar");

    await page.goto("/");
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Aaj", exact: true }).tap();
    await expect(page.getByRole("heading", { level: 1, name: "Aaj" })).toBeVisible();
    const run = page.getByRole("button", { name: "Run today's list" });
    await expect(run).toBeInViewport();
    await run.tap();

    const row = page.locator("li.row", { hasText: c.name });
    await expect(row).toContainText("Sugar");
    const wa = row.getByRole("button", { name: "WhatsApp" });
    await wa.scrollIntoViewIfNeeded();
    await expect(wa).toBeInViewport();
    const box = await wa.boundingBox();
    // Big enough to hit with a thumb.
    expect(box!.height).toBeGreaterThanOrEqual(32);

    const popupPromise = page.context().waitForEvent("page");
    await wa.tap();
    const popup = await popupPromise;
    await popup.waitForLoadState();
    expect(popup.url()).toMatch(new RegExp(`^https://wa\\.me/${e164(c.phone).slice(1)}\\?text=`));
    await popup.close();
    await expect(row.getByText("Bheja")).toBeVisible();
  });
});
