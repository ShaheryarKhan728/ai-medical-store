import path from "node:path";
import type { Page } from "@playwright/test";
import { e164, expect, nav, newCustomer, planDueIn, stockOf, test } from "../fixtures";

const RX_PHOTO = path.join(__dirname, "..", "..", "server", "scripts", "rx-bench-data", "synthetic", "rx-002.jpg");

/**
 * The WhatsApp simulator on the Chats page, used the way a customer uses WhatsApp: type as the customer, read the
 * customer's chat. Only labels and roles: "From phone", "Simulator message", "Prescription photo", "Bhejein", and
 * the customer's chat (role log, "Customer chat").
 */
function customer(page: Page) {
  const chat = page.getByRole("log", { name: "Customer chat" });
  const input = page.getByRole("textbox", { name: "Simulator message" });
  return {
    chat,
    async is(phone: string) {
      await page.getByRole("textbox", { name: "From phone" }).fill(phone);
    },
    /** Send as the customer (optionally with a photo); returns what newly appeared in the customer's chat. */
    async says(text: string, photo?: string): Promise<string> {
      const before = await chat.innerText();
      if (photo) await page.getByLabel("Prescription photo").setInputFiles(photo);
      await input.fill(text);
      await page.getByRole("button", { name: "Bhejein" }).click();
      await expect(input).toHaveValue("");
      await expect(page.getByRole("button", { name: "Bhejein" })).toBeEnabled();
      await expect.poll(async () => (await chat.innerText()).length).toBeGreaterThan(before.length + text.length);
      return (await chat.innerText()).slice(before.length);
    },
  };
}

test.describe("WhatsApp simulator (Chats)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await nav(page, "Chats");
    await expect(page.getByRole("heading", { level: 1, name: "Chats" })).toBeVisible();
  });

  test("full order: greeting, bill, delivery, address, JazzCash, OTP; shows on Orders", async ({ page, problems }) => {
    const sim = customer(page);
    await sim.is("+923001234567");
    expect(await sim.says("Assalam o alaikum")).toContain("Shifa Medical Store");

    const bill = await sim.says("Panadol 2 patte aur do dabbi ORS");
    expect(bill).toContain("2 patte × Panadol 500mg — Rs 50");
    expect(bill).toContain("ORS");
    expect(bill).toContain("Kul raqam: Rs 1,450");
    // The delivery question.
    expect(bill).toContain("1 Ghar delivery");
    expect(bill).toContain("2 Store se pickup");

    expect(await sim.says("1")).toMatch(/address/i);
    const payment = await sim.says("House 12, Block C, Johar Town");
    expect(payment).toContain("Payment kaise karenge?");
    expect(payment).toContain("2 JazzCash");
    const conf = await sim.says("2");
    expect(conf).toMatch(/Order #\d+ confirm ho gaya/);
    expect(conf).toMatch(/Delivery OTP: \d{4}/);
    expect(conf).toContain("0303-5550000");
    expect(conf).toContain("Johar Town");
    const orderNo = /Order #(\d+)/.exec(conf)![1]!;

    // The customer's chat keeps the whole exchange.
    await expect(sim.chat).toContainText("Kul raqam: Rs 1,450");
    await expect(sim.chat).toContainText(/Delivery OTP: \d{4}/);
    // The staff's view of the conversation shows it too, up to the confirmation.
    const thread = page.getByRole("log", { name: "Conversation" });
    await expect(thread).toContainText("Kul raqam");
    await expect(thread).toContainText(/Delivery OTP: \d{4}/);

    await nav(page, "Orders");
    const row = page.locator("li.row", { hasText: `#${orderNo} ` });
    await expect(row).toContainText("Ahmed Raza");
    await expect(row).toContainText("Confirmed");
    await expect(row).toContainText("Rs 1,450");
    // Order time in Asia/Karachi like the rest of the app (UTC would be 5 hours behind).
    const karachi = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
    }).format(new Date());
    const [karachiDate, karachiHour] = karachi.split(", ");
    const shown = /(\d{4}-\d{2}-\d{2}) (\d{2}):\d{2}/.exec(await row.innerText());
    expect(shown, "order date and time").toBeTruthy();
    // Same hour, or the one before if the clock just ticked over (then the date may have, too).
    expect((Number(karachiHour) - Number(shown![2]) + 24) % 24).toBeLessThanOrEqual(1);
    if (shown![2] === karachiHour) expect(shown![1]).toBe(karachiDate);
    await row.getByRole("link").click();
    await expect(page.getByRole("heading", { level: 1, name: `Order #${orderNo}` })).toBeVisible();
    await expect(page.getByText(/Delivery OTP: \d{4}/)).toBeVisible();
    await expect(page.getByText("WhatsApp text · Delivery")).toBeVisible();
    expect(problems.errors).toEqual([]);
  });

  test("Rx order: nuskha request, photo, pharmacist approves lines, bill, fulfil; stock drops", async ({ page, api }) => {
    const sim = customer(page);
    const phone = "0345" + String(Date.now()).slice(-7);
    await sim.is(phone);
    const ask = await sim.says("Norvasc 5 ka 1 patta");
    expect(ask).toContain("Norvasc 5 ke liye doctor ka nuskha zaroori hai");
    expect(ask).not.toMatch(/Rs \d/);
    expect(await sim.says("", RX_PHOTO)).toMatch(/Nuskha mil gaya/);
    await expect(sim.chat).toContainText("Nuskha mil gaya");
    // The staff's view of the conversation shows the photo.
    await expect(page.getByRole("log", { name: "Conversation" }).getByRole("img", { name: "Attachment" })).toBeVisible();

    const stockBefore = await stockOf(api, "Norvasc 5");
    await nav(page, "Orders");
    const row = page.locator("li.row", { hasText: e164(phone) }).first();
    await expect(row).toContainText("Review chahiye");
    await row.getByRole("link").click();
    await expect(page.getByRole("img", { name: "Prescription" })).toBeVisible();
    const line = page.locator("li.line", { hasText: "Norvasc 5" });
    await expect(line).toContainText("Rx");

    const approveBtn = page.getByRole("button", { name: "Approve & send bill" });
    // Nothing is approved yet, so the pharmacist cannot send a bill.
    await expect(approveBtn).toBeDisabled();
    const boxes = page.locator("li.line").getByRole("checkbox", { name: "Approve" });
    for (let i = 0; i < (await boxes.count()); i++) {
      await boxes.nth(i).check();
      await expect(boxes.nth(i)).toBeChecked();
    }
    await expect(page.getByText(/(\d+) \/ \1 lines approved/)).toBeVisible();

    // Without a pharmacist chosen it refuses.
    await approveBtn.click();
    await expect(page.getByRole("alert")).toContainText("Pharmacist chunein");
    await page.getByRole("combobox", { name: "Pharmacist" }).selectOption({ label: "Ph. Sana Tariq" });
    await approveBtn.click();
    await expect(page.locator(".card p .pill")).toHaveText("Bill bheja");
    await expect(page.locator(".totals .grand")).toContainText("Rs 350");

    await page.getByRole("button", { name: "Fulfil" }).click();
    await expect(page.locator(".card p .pill")).toHaveText("Mukammal");
    expect(await stockOf(api, "Norvasc 5")).toBe(stockBefore - 10);
  });

  test("STOP opt-out shows as greyed out on Aaj", async ({ page, api }) => {
    const c = await newCustomer(api, "Stop Shahid");
    await planDueIn(api, c.id, "Concor 5", 3, "Heart");
    await nav(page, "Aaj");
    await page.getByRole("button", { name: "Run today's list" }).click();
    const row = page.locator("li.row", { hasText: c.name });
    await expect(row.getByRole("button", { name: "WhatsApp" })).toBeVisible();

    await nav(page, "Chats");
    const sim = customer(page);
    await sim.is(c.phone);
    expect(await sim.says("STOP")).toContain("Aap ko ab reminder nahi bheje jayenge");
    await expect(sim.chat).toContainText("START likhein");

    await nav(page, "Aaj");
    await expect(row).toHaveClass(/opted-out/);
    await expect(row.getByText("STOP", { exact: true })).toBeVisible();
    await expect(row.getByRole("button", { name: "WhatsApp" })).toHaveCount(0);
    // Greyed out: the row is drawn faded.
    expect(Number(await row.evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(1);
  });
});
