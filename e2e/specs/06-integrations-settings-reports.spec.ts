import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { apiJson, e164, expect, nav, newCustomer, planDueIn, test, uniquePhone } from "../fixtures";

test.describe("POS link (Integrations)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await nav(page, "POS link");
    await expect(page.getByRole("heading", { level: 1, name: "POS link" })).toBeVisible();
  });

  test("download the Excel template", async ({ page }) => {
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("link", { name: "Template download karein" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("ai-medical-store-template.xlsx");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(readFileSync((await download.path())!) as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(expect.arrayContaining(["Instructions", "Sales", "Customers", "Stock"]));
    const headers = (wb.getWorksheet("Customers")!.getRow(1).values as unknown[]).filter(Boolean);
    expect(headers).toEqual(expect.arrayContaining(["Name", "Phone", "Khata Balance Rs", "Refill Consent"]));
  });

  test("upload a Customers sheet: preview, import, results; khata balance lands on Khata", async ({ page, api }) => {
    // A source (the shop's POS computer) is needed before uploading.
    if (await page.getByText("Pehle aik source banayein").isVisible()) {
      await page.getByRole("textbox", { name: "Source name" }).fill("E2E Counter PC");
      await page.getByRole("button", { name: "Source banayein" }).click();
      await expect(page.getByTestId("api-key")).toHaveText(/\S{16,}/);
    }
    await expect(page.getByRole("heading", { name: "File upload karein" })).toBeVisible();

    const p1 = uniquePhone();
    const p2 = uniquePhone();
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Customers");
    ws.addRow(["Customer ID", "Name", "Phone", "Khata Balance Rs", "Refill Consent"]);
    ws.addRow(["E2E-C1", "Import Kamran", p1, "1,250", "yes"]);
    ws.addRow(["E2E-C2", "Import Nasreen", p2, "", "no"]);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());

    const upload = page.locator(".card", { has: page.getByRole("heading", { name: "File upload karein" }) });
    await upload.getByLabel("Excel or CSV file").setInputFiles({
      name: "customers.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer,
    });
    await expect(upload.getByRole("button", { name: "Import karein" })).toBeDisabled();
    await upload.getByRole("button", { name: "Preview dekhein" }).click();
    await expect(upload.getByRole("heading", { name: "Customers → Customers" })).toBeVisible();
    await expect(upload.getByRole("cell", { name: "Khata Balance Rs" })).toBeVisible();
    await expect(upload.getByRole("cell", { name: "Refill Consent" })).toBeVisible();
    await expect(upload.getByText(/Row 2: .*Import Kamran/)).toBeVisible();
    await expect(upload.getByText(/Row 3: .*Import Nasreen/)).toBeVisible();

    await upload.getByRole("button", { name: "Import karein" }).click();
    const result = upload.getByRole("status");
    await expect(result).toContainText("Customers → Customers");
    await expect(result).toContainText("✓ 2 naye · 0 update · 0 pehle se the (2 rows)");
    await expect(page.locator(".card", { has: page.getByRole("heading", { name: "Import history" }) })).toContainText("Customers");

    const found = await apiJson<{ id: number }[]>(await api.get("customers", { params: { q: e164(p1) } }));
    expect(found).toHaveLength(1);
    expect((await apiJson<{ refillConsent: boolean }>(await api.get(`customers/${found[0]!.id}`))).refillConsent).toBe(true);

    await nav(page, "Khata");
    await expect(page.locator("li.row", { hasText: "Import Kamran" })).toContainText("Rs 1,250");
    await expect(page.locator("li.row", { hasText: "Import Nasreen" })).toHaveCount(0);
  });

  test("store mode toggle persists", async ({ page }) => {
    const mode = page.getByRole("group", { name: "Store mode" });
    const ours = mode.getByRole("button", { name: "Hamara POS" });
    const external = mode.getByRole("button", { name: "Bahar ka POS" });
    await expect(ours).toHaveAttribute("aria-pressed", "true");
    await external.click();
    await expect(external).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(/Bikri aap ke purane POS mein hoti hai/)).toBeVisible();
    await page.reload();
    await expect(page.getByRole("group", { name: "Store mode" }).getByRole("button", { name: "Bahar ka POS" })).toHaveAttribute("aria-pressed", "true");
    // Back to the built-in counter for the other flows.
    await page.getByRole("group", { name: "Store mode" }).getByRole("button", { name: "Hamara POS" }).click();
    await expect(page.getByRole("group", { name: "Store mode" }).getByRole("button", { name: "Hamara POS" })).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("Settings", () => {
  test("the medicine-name toggle persists after reload", async ({ page, api }) => {
    await page.goto("/");
    await nav(page, "Settings");
    const toggle = () => page.getByRole("checkbox", { name: "Name the medicine in refill reminders" });
    await expect(toggle()).toBeChecked();
    await toggle().uncheck();
    await expect(page.getByText(/Off \(privacy\)/)).toBeVisible();
    await expect(toggle()).toBeEnabled();
    await page.reload();
    await expect(toggle()).not.toBeChecked();
    await expect(page.getByText(/Off \(privacy\)/)).toBeVisible();

    // Off really changes the reminder: a new one says "dawai", not the brand.
    const c = await newCustomer(api, "Privacy Parveen");
    await planDueIn(api, c.id, "Thyroxin 50", 3, "Thyroid");
    await nav(page, "Aaj");
    await page.getByRole("button", { name: "Run today's list" }).click();
    const wa = page.locator("li.row", { hasText: c.name }).getByRole("button", { name: "WhatsApp" });
    await expect(wa).toHaveAttribute("title", /dawai/);
    await expect(wa).not.toHaveAttribute("title", /Thyroxin/);

    // Back on (the default) so reminders name the medicine again.
    await nav(page, "Settings");
    await toggle().check();
    await expect(toggle()).toBeEnabled();
    await page.reload();
    await expect(toggle()).toBeChecked();
    await expect(page.getByText(/On: message mein dawai ka naam aata hai/)).toBeVisible();
  });
});

test.describe("Reports", () => {
  test("shows the numbers from the sales above", async ({ page, api, problems }) => {
    const s = await apiJson<{ salesTotal: number; salesByChannel: Record<string, { total: number } | number>; khataOutstanding: number }>(
      await api.get("reports/summary"),
    );
    expect(s.salesTotal).toBeGreaterThan(0);

    await page.goto("/");
    await nav(page, "Reports");
    await expect(page.getByRole("heading", { level: 1, name: "Reports" })).toBeVisible();
    const stat = (label: string) => page.locator(".stat", { hasText: label }).locator(".stat-value");
    await expect(stat("Kul sales")).not.toHaveText("Rs 0");
    await expect(stat("Khata outstanding")).not.toHaveText("Rs 0");
    await expect(stat("Reminders bheje / jawab")).not.toHaveText("0 / 0");
    const bars = page.locator("ul.bars");
    await expect(bars).toContainText("Counter");
    await expect(bars).toContainText("WhatsApp");
    expect(problems.errors).toEqual([]);
  });
});
