import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTestApp } from "./helpers.js";
import { addDays } from "../src/lib/dates.js";
import { clickToChat } from "../src/lib/messaging.js";
import { hasConsent, recordConsent } from "../src/modules/core.js";
import { createSale } from "../src/modules/pos/service.js";
import {
  buildReminders, handleRefillReply, markConverted, msUntilNextRun, renderReminder, startDailyScheduler, upsertPlanFromSale,
} from "../src/modules/refills/service.js";

// Seed: customers 1 Ahmed Raza (roman_ur), 2 Fatima Bibi (ur), 3 Imran Khan, 4 Ayesha Malik (en), 5 Muhammad Aslam,
// all with refill consent. Medicines: 1 Panadol, 4 Norvasc 5, 6 Glucophage 500, 10 Thyroxin 50.
const TODAY = "2026-12-29"; // default test clock: 2026-12-29 09:00 PKT
const PANADOL = 1, NORVASC = 4, GLUCOPHAGE = 6, THYROXIN = 10;
const MED_NAMES = ["Norvasc", "Glucophage", "Thyroxin", "Panadol", "Amlodipine", "Metformin", "Levothyroxine", "Concor"];

type Ctx = Parameters<typeof upsertPlanFromSale>[0];

/** A plan for `customerId` that runs out `daysLeft` days after TODAY (30 tablets, 1/day). */
function planRunningOutIn(ctx: Ctx, customerId: number, medicineId: number, daysLeft: number, tag = "BP") {
  return upsertPlanFromSale(ctx, { customerId, medicineId, qtyUnits: 30, dosePerDay: 1, saleDate: addDays(TODAY, daysLeft - 30), conditionTag: tag });
}
const statusOf = (ctx: Ctx, id: number) => (ctx.db.prepare("SELECT status FROM reminder WHERE id = ?").get(id) as { status: string }).status;

describe("renderReminder", () => {
  it("roman_ur, 3 days left, matches the documented template", () => {
    expect(renderReminder("roman_ur", "Ahmed", 3, "Shifa Medical Store")).toBe(
      "Ahmed ji, Shifa Medical Store se salam. Aap ki dawai 3 din mein khatam ho jaye gi. Bhej dein? Jawab dein: HAAN. Band karne ke liye STOP likhein.",
    );
  });

  it("covers tomorrow, today and overdue in every language", () => {
    expect(renderReminder("roman_ur", "Ahmed", 1, "S")).toContain("kal khatam ho jaye gi");
    expect(renderReminder("roman_ur", "Ahmed", 0, "S")).toContain("aaj khatam ho jaye gi");
    expect(renderReminder("roman_ur", "Ahmed", -2, "S")).toContain("2 din pehle khatam ho chuki hai");
    expect(renderReminder("en", "Ayesha", 3, "S")).toContain("will run out in 3 days");
    expect(renderReminder("en", "Ayesha", 1, "S")).toContain("will run out tomorrow");
    expect(renderReminder("en", "Ayesha", 0, "S")).toContain("runs out today");
    expect(renderReminder("en", "Ayesha", -2, "S")).toContain("ran out 2 days ago");
    expect(renderReminder("en", "Ayesha", -1, "S")).toContain("ran out 1 day ago");
    expect(renderReminder("ur", "فاطمہ", 3, "شفا")).toContain("۳ دن میں ختم ہو جائے گی");
    expect(renderReminder("ur", "فاطمہ", 1, "شفا")).toContain("کل ختم ہو جائے گی");
    expect(renderReminder("ur", "فاطمہ", 0, "شفا")).toContain("آج ختم ہو جائے گی");
    expect(renderReminder("ur", "فاطمہ", -2, "شفا")).toContain("۲ دن پہلے ختم ہو چکی ہے");
  });

  it("Urdu variant is in Urdu script", () => {
    const t = renderReminder("ur", "Fatima", 3, "Shifa Medical Store");
    expect(t).toMatch(/[\u0600-\u06FF]/);
    expect(t).toContain("سلام");
    expect(t).not.toMatch(/dawai|khatam/i);
  });

  it("by default never names the medicine and always ends with HAAN + STOP instructions", () => {
    const endings = { roman_ur: "Jawab dein: HAAN. Band karne ke liye STOP likhein.", ur: "آرڈر کے لیے HAAN لکھیں۔ بند کرنے کے لیے STOP لکھیں۔", en: "Reply HAAN to order. To stop these reminders, reply STOP." } as const;
    for (const lang of ["roman_ur", "ur", "en"] as const) {
      for (const d of [3, 1, 0, -2]) {
        for (const count of [1, 2]) {
          for (const label of [undefined, "Concor 5"]) {
            const t = renderReminder(lang, "Ahmed", d, "Shifa Medical Store", label, { count });
            expect(t.endsWith(endings[lang])).toBe(true);
            if (!label) for (const m of MED_NAMES) expect(t.toLowerCase()).not.toContain(m.toLowerCase());
          }
        }
      }
    }
  });

  it("names the medicine only when a label is given", () => {
    expect(renderReminder("roman_ur", "Ahmed", 3, "Shifa Medical Store", "Concor 5")).toBe(
      "Ahmed ji, Shifa Medical Store se salam. Aap ki Concor 5 3 din mein khatam ho jaye gi. Bhej dein? Jawab dein: HAAN. Band karne ke liye STOP likhein.",
    );
    expect(renderReminder("en", "Ayesha", -2, "S", "Concor 5")).toContain("Your Concor 5 ran out 2 days ago.");
    expect(renderReminder("ur", "Fatima", 1, "S", "Concor 5")).toContain("آپ کی Concor 5 کل ختم ہو جائے گی");
    expect(renderReminder("roman_ur", "Ahmed", 3, "S", "  ")).toContain("Aap ki dawai 3 din"); // blank label = no label
  });

  it("plural form for combined reminders", () => {
    expect(renderReminder("roman_ur", "Ahmed", 3, "S", undefined, { count: 2 })).toContain("Aap ki dawaiyan 3 din mein khatam ho jayen gi");
    expect(renderReminder("en", "Ahmed", 3, "S", undefined, { count: 2 })).toContain("Your medicines will run out");
    expect(renderReminder("ur", "Ahmed", 3, "S", undefined, { count: 2 })).toContain("آپ کی دوائیاں ۳ دن میں ختم ہو جائیں گی");
  });
});

describe("refill plans API", () => {
  it("creates a plan with runOutDate = purchaseDate + floor(qty / dose)", async () => {
    const { app } = await makeTestApp();
    const res = await app.inject({ method: "POST", url: "/api/refills/plans",
      payload: { customerId: 1, medicineId: NORVASC, qtyUnits: 45, dosePerDay: 2, purchaseDate: "2026-12-28", conditionTag: "BP" } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ customerId: 1, medicineId: NORVASC, runOutDate: "2027-01-19", dosePerDay: 2,
      lastQtyUnits: 45, lastPurchaseDate: "2026-12-28", active: true, conditionTag: "BP" });
  });

  it("purchaseDate defaults to today (Asia/Karachi)", async () => {
    const { app } = await makeTestApp({ now: "2026-12-29T20:00:00Z" }); // 01:00 on the 30th in Karachi
    const res = await app.inject({ method: "POST", url: "/api/refills/plans", payload: { customerId: 1, medicineId: NORVASC, qtyUnits: 30, dosePerDay: 1 } });
    expect(res.json().lastPurchaseDate).toBe("2026-12-30");
    expect(res.json().runOutDate).toBe("2027-01-29");
  });

  it("re-purchase of the same medicine updates the plan (leftover days carry over)", async () => {
    const { app } = await makeTestApp();
    const post = (payload: object) => app.inject({ method: "POST", url: "/api/refills/plans", payload });
    const a = (await post({ customerId: 1, medicineId: NORVASC, qtyUnits: 30, dosePerDay: 1, purchaseDate: "2026-12-01" })).json();
    expect(a.runOutDate).toBe("2026-12-31");
    const b = (await post({ customerId: 1, medicineId: NORVASC, qtyUnits: 30, dosePerDay: 1, purchaseDate: "2026-12-29" })).json();
    expect(b.id).toBe(a.id);
    expect(b.runOutDate).toBe("2027-01-30"); // 2 days left over + 30
    expect((await app.inject("/api/refills/plans?customerId=1")).json()).toHaveLength(1);
  });

  it("validates input and unknown references", async () => {
    const { app } = await makeTestApp();
    const post = (payload: object) => app.inject({ method: "POST", url: "/api/refills/plans", payload });
    expect((await post({ customerId: 1, medicineId: NORVASC, qtyUnits: 30, dosePerDay: 0 })).statusCode).toBe(400);
    expect((await post({ customerId: 1, medicineId: NORVASC, qtyUnits: -1, dosePerDay: 1 })).statusCode).toBe(400);
    expect((await post({ customerId: 1, medicineId: NORVASC, qtyUnits: 30, dosePerDay: 1, purchaseDate: "2026-13-40" })).statusCode).toBe(400);
    expect((await post({ customerId: 999, medicineId: NORVASC, qtyUnits: 30, dosePerDay: 1 })).statusCode).toBe(404);
    expect((await post({ customerId: 1, medicineId: 999, qtyUnits: 30, dosePerDay: 1 })).statusCode).toBe(404);
    expect((await app.inject("/api/refills/plans/999")).statusCode).toBe(404);
    expect((await app.inject({ method: "PATCH", url: "/api/refills/plans/999", payload: { active: false } })).statusCode).toBe(404);
  });

  it("lists plans, filters by customer, and patches", async () => {
    const { app } = await makeTestApp();
    const post = (payload: object) => app.inject({ method: "POST", url: "/api/refills/plans", payload });
    const p1 = (await post({ customerId: 1, medicineId: NORVASC, qtyUnits: 30, dosePerDay: 1, purchaseDate: "2026-12-20" })).json();
    await post({ customerId: 2, medicineId: GLUCOPHAGE, qtyUnits: 60, dosePerDay: 2, purchaseDate: "2026-12-20" });
    expect((await app.inject("/api/refills/plans")).json()).toHaveLength(2);
    expect((await app.inject("/api/refills/plans?customerId=2")).json()[0].medicineId).toBe(GLUCOPHAGE);
    expect((await app.inject(`/api/refills/plans/${p1.id}`)).json().id).toBe(p1.id);

    const dose = await app.inject({ method: "PATCH", url: `/api/refills/plans/${p1.id}`, payload: { dosePerDay: 2, conditionTag: "Sugar" } });
    expect(dose.json()).toMatchObject({ dosePerDay: 2, conditionTag: "Sugar", runOutDate: "2027-01-04" }); // 20 Dec + 15
    const off = await app.inject({ method: "PATCH", url: `/api/refills/plans/${p1.id}`, payload: { active: false } });
    expect(off.json()).toMatchObject({ active: false, dosePerDay: 2, runOutDate: "2027-01-04" });
    expect((await app.inject({ method: "PATCH", url: `/api/refills/plans/${p1.id}`, payload: { dosePerDay: -1 } })).statusCode).toBe(400);
  });
});

describe("POST /refills/run", () => {
  it("builds reminders only at 3, 1 and -2 days from run-out", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    planRunningOutIn(ctx, 2, NORVASC, 1);
    planRunningOutIn(ctx, 3, NORVASC, -2);
    planRunningOutIn(ctx, 4, NORVASC, 2);
    planRunningOutIn(ctx, 5, NORVASC, 0);
    planRunningOutIn(ctx, 5, GLUCOPHAGE, 10);
    const res = await app.inject({ method: "POST", url: `/api/refills/run?date=${TODAY}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.created).toBe(3);
    expect(body.reminders.map((r: { customerId: number; daysLeft: number }) => [r.customerId, r.daysLeft]).sort())
      .toEqual([[1, 3], [2, 1], [3, -2]]);
    expect(ctx.db.prepare("SELECT offset_days, status, due_date FROM reminder ORDER BY offset_days").all()).toEqual([
      { offset_days: -2, status: "pending", due_date: TODAY },
      { offset_days: 1, status: "pending", due_date: TODAY },
      { offset_days: 3, status: "pending", due_date: TODAY },
    ]);
  });

  it("is idempotent", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    expect((await app.inject({ method: "POST", url: "/api/refills/run" })).json().created).toBe(1);
    expect((await app.inject({ method: "POST", url: "/api/refills/run" })).json().created).toBe(0);
    expect((await app.inject({ method: "POST", url: `/api/refills/run?date=${TODAY}` })).json().created).toBe(0);
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM reminder").get() as { n: number }).n).toBe(1);
  });

  it("defaults to today in Asia/Karachi", async () => {
    const { app, ctx } = await makeTestApp({ now: "2026-12-29T20:00:00Z" }); // already the 30th in Karachi
    planRunningOutIn(ctx, 1, NORVASC, 4); // runs out 2027-01-02 → 3 days from the 30th
    const body = (await app.inject({ method: "POST", url: "/api/refills/run" })).json();
    expect(body.date).toBe("2026-12-30");
    expect(body.created).toBe(1);
  });

  it("skips customers without consent, after a revoke, and inactive plans", async () => {
    const { app, ctx } = await makeTestApp();
    const newbie = (await app.inject({ method: "POST", url: "/api/customers", payload: { name: "Ramesh", phone: "03012223344" } })).json().id;
    planRunningOutIn(ctx, newbie, NORVASC, 3);
    planRunningOutIn(ctx, 2, NORVASC, 3);
    recordConsent(ctx, 2, "refill_reminders", false, "dashboard");
    const p3 = planRunningOutIn(ctx, 3, NORVASC, 3);
    await app.inject({ method: "PATCH", url: `/api/refills/plans/${p3.id}`, payload: { active: false } });
    planRunningOutIn(ctx, 4, NORVASC, 3);
    const body = (await app.inject({ method: "POST", url: "/api/refills/run" })).json();
    expect(body.created).toBe(1);
    expect(body.reminders[0].customerId).toBe(4);
    expect(body.skippedNoConsent).toBe(2);
  });

  it("combines several due plans of one customer into one reminder (most urgent first)", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3, "BP");
    planRunningOutIn(ctx, 1, GLUCOPHAGE, 1, "Sugar");
    planRunningOutIn(ctx, 1, THYROXIN, -2, "Thyroid");
    const body = (await app.inject({ method: "POST", url: "/api/refills/run" })).json();
    expect(body.created).toBe(1);
    expect(body.reminders[0].planIds).toHaveLength(3);
    expect(body.reminders[0].daysLeft).toBe(-2);
    const today = (await app.inject("/api/refills/today")).json();
    expect(today.rows).toHaveLength(1);
    expect(today.rows[0].messageText).toBe(
      "Ahmed ji, Shifa Medical Store se salam. Aap ki Thyroxin 50, Glucophage 500 aur Norvasc 5 2 din pehle khatam ho chuki hain. Bhej dein? Jawab dein: HAAN. Band karne ke liye STOP likhein.",
    );
    expect(today.rows[0].conditionTag).toBe("Thyroid, Sugar, BP");
  });

  it("at most one reminder per customer per day, even across runs", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    await app.inject({ method: "POST", url: "/api/refills/run" });
    planRunningOutIn(ctx, 1, GLUCOPHAGE, 1); // a second plan becomes due later the same day
    expect((await app.inject({ method: "POST", url: "/api/refills/run" })).json().created).toBe(0);
    expect((await app.inject("/api/refills/today")).json().rows).toHaveLength(1);
  });

  it("uses the customer's language and first name", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 2, NORVASC, 3); // Fatima, ur
    planRunningOutIn(ctx, 4, NORVASC, 1); // Ayesha, en
    await app.inject({ method: "POST", url: "/api/refills/run" });
    const rows = (await app.inject("/api/refills/today")).json().rows as { customerId: number; messageText: string }[];
    expect(rows.find((r) => r.customerId === 2)!.messageText.startsWith("Fatima جی، Shifa Medical Store کی طرف سے سلام۔")).toBe(true);
    expect(rows.find((r) => r.customerId === 4)!.messageText).toBe(
      "Dear Ayesha, greetings from Shifa Medical Store. Your Norvasc 5 will run out tomorrow. Shall we send a refill? Reply HAAN to order. To stop these reminders, reply STOP.",
    );
  });

  it("does not remind again for a supply the customer already answered", async () => {
    const { ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    buildReminders(ctx, TODAY);
    handleRefillReply(ctx, 1, "no");
    expect(buildReminders(ctx, addDays(TODAY, 2)).created).toBe(0); // offset 1
    expect(buildReminders(ctx, addDays(TODAY, 5)).created).toBe(0); // overdue -2
  });

  it("keeps reminding through the cycle while unanswered, and restarts after a re-purchase", async () => {
    const { ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    expect(buildReminders(ctx, TODAY).created).toBe(1);
    expect(buildReminders(ctx, addDays(TODAY, 2)).created).toBe(1);
    handleRefillReply(ctx, 1, "no");
    expect(buildReminders(ctx, addDays(TODAY, 5)).created).toBe(0);
    // bought again on run-out day → new 30-day cycle; reminders resume 3 days before the new run-out
    upsertPlanFromSale(ctx, { customerId: 1, medicineId: NORVASC, qtyUnits: 30, dosePerDay: 1, saleDate: addDays(TODAY, 3) });
    expect(buildReminders(ctx, addDays(TODAY, 30)).created).toBe(1);
  });

  it("rejects a malformed date", async () => {
    const { app } = await makeTestApp();
    expect((await app.inject({ method: "POST", url: "/api/refills/run?date=29-12-2026" })).statusCode).toBe(400);
    expect((await app.inject("/api/refills/today?date=2026-02-30")).statusCode).toBe(400);
  });
});

describe("store setting: name the medicine in reminders", () => {
  it("defaults to on (owner's choice); turned off, the run leaves the medicine out", async () => {
    const { app, ctx } = await makeTestApp();
    expect((await app.inject("/api/refills/settings")).json()).toEqual({ reminderNamesMedicine: true });
    const off = await app.inject({ method: "PATCH", url: "/api/refills/settings", payload: { reminderNamesMedicine: false } });
    expect(off.json()).toEqual({ reminderNamesMedicine: false });
    planRunningOutIn(ctx, 1, NORVASC, 3);
    await app.inject({ method: "POST", url: "/api/refills/run" });
    const text = (await app.inject("/api/refills/today")).json().rows[0].messageText as string;
    expect(text).toContain("Aap ki dawai 3 din");
    for (const m of MED_NAMES) expect(text).not.toContain(m);
  });

  it("with the setting on, reminders name the medicine (all due ones when combined)", async () => {
    const { app, ctx } = await makeTestApp();
    const res = await app.inject({ method: "PATCH", url: "/api/refills/settings", payload: { reminderNamesMedicine: true } });
    expect(res.json()).toEqual({ reminderNamesMedicine: true });
    expect((ctx.db.prepare("SELECT reminder_names_medicine AS v FROM store").get() as { v: number }).v).toBe(1);
    planRunningOutIn(ctx, 1, NORVASC, 3);
    planRunningOutIn(ctx, 4, GLUCOPHAGE, 1);
    planRunningOutIn(ctx, 4, THYROXIN, 3);
    await app.inject({ method: "POST", url: "/api/refills/run" });
    const rows = (await app.inject("/api/refills/today")).json().rows as { customerId: number; messageText: string }[];
    expect(rows.find((r) => r.customerId === 1)!.messageText).toBe(
      "Ahmed ji, Shifa Medical Store se salam. Aap ki Norvasc 5 3 din mein khatam ho jaye gi. Bhej dein? Jawab dein: HAAN. Band karne ke liye STOP likhein.",
    );
    expect(rows.find((r) => r.customerId === 4)!.messageText)
      .toContain("Your Glucophage 500 and Thyroxin 50 will run out tomorrow.");
  });

  it("validates the settings body", async () => {
    const { app } = await makeTestApp();
    expect((await app.inject({ method: "PATCH", url: "/api/refills/settings", payload: { reminderNamesMedicine: "yes" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: "/api/refills/settings", payload: { other: 1 } })).statusCode).toBe(400);
  });
});

describe("GET /refills/today", () => {
  it("returns rows with wa.me links and counters", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3, "BP");
    planRunningOutIn(ctx, 3, NORVASC, 1, "Sugar");
    await app.inject({ method: "POST", url: "/api/refills/run" });
    const t = (await app.inject("/api/refills/today")).json();
    expect(t.date).toBe(TODAY);
    expect(t.counters).toEqual({ dueToday: 2, sentToday: 0, returnedThisMonth: 0 });
    expect(t.rows).toHaveLength(2);
    const r = t.rows.find((x: { customerId: number }) => x.customerId === 1);
    expect(r).toMatchObject({ customerName: "Ahmed Raza", phone: "+923001234567", conditionTag: "BP", daysLeft: 3, status: "pending", optedOut: false });
    expect(r.waLink).toBe(`https://wa.me/923001234567?text=${encodeURIComponent(r.messageText)}`);
    expect(t.rows[0].daysLeft).toBe(1); // most urgent first
  });

  it("is empty for a day with no run", async () => {
    const { app } = await makeTestApp();
    expect((await app.inject("/api/refills/today?date=2027-03-01")).json()).toEqual({
      date: "2027-03-01", counters: { dueToday: 0, sentToday: 0, returnedThisMonth: 0 }, rows: [],
    });
  });

  it("counts reminders that came back (converted) this month only", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    planRunningOutIn(ctx, 2, NORVASC, 3);
    const run = buildReminders(ctx, TODAY);
    for (const r of run.reminders) await app.inject({ method: "POST", url: `/api/refills/reminders/${r.reminderId}/sent` });
    const sale = createSale(ctx, { customerId: 1, paymentMethod: "cash", lines: [{ medicineId: PANADOL, qty: 10, unit: "unit" }] });
    markConverted(ctx, run.reminders[0]!.reminderId, sale.saleId);
    expect((await app.inject("/api/refills/today")).json().counters).toEqual({ dueToday: 2, sentToday: 2, returnedThisMonth: 1 });
    expect((await app.inject("/api/refills/today?date=2027-01-05")).json().counters.returnedThisMonth).toBe(0); // next month
  });
});

describe("sending", () => {
  it("marks Bheja (click-to-chat) without sending anything", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    const id = buildReminders(ctx, TODAY).reminders[0]!.reminderId;
    const res = await app.inject({ method: "POST", url: `/api/refills/reminders/${id}/sent` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ reminderId: id, status: "sent", sentAt: "2026-12-29T04:00:00.000Z" });
    expect(ctx.messaging.outbox).toHaveLength(0);
    expect((await app.inject({ method: "POST", url: `/api/refills/reminders/${id}/sent` })).json().status).toBe("sent");
    expect((await app.inject("/api/refills/today")).json().counters.sentToday).toBe(1);
    expect((await app.inject({ method: "POST", url: "/api/refills/reminders/999/sent" })).statusCode).toBe(404);
    expect((await app.inject(`/api/refills/reminders/${id}`)).json().reminderId).toBe(id);
    expect((await app.inject("/api/refills/reminders/999")).statusCode).toBe(404);
  });

  it("sends via the adapter and records the outbound WhatsApp message", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    const id = buildReminders(ctx, TODAY).reminders[0]!.reminderId;
    const res = (await app.inject({ method: "POST", url: `/api/refills/reminders/${id}/send` })).json();
    expect(res).toMatchObject({ reminderId: id, delivered: true, status: "sent" });
    expect(ctx.messaging.outbox).toEqual([{ to: "+923001234567", text: expect.stringContaining("Ahmed ji") }]);
    expect(ctx.db.prepare("SELECT customer_phone, direction, body, provider_id FROM wa_message").all())
      .toEqual([{ customer_phone: "+923001234567", direction: "out", body: ctx.messaging.outbox[0]!.text, provider_id: "sim-1" }]);
    expect((ctx.db.prepare("SELECT channel FROM reminder WHERE id = ?").get(id) as { channel: string }).channel).toBe("simulator");
    expect((await app.inject({ method: "POST", url: `/api/refills/reminders/${id}/send` })).json().delivered).toBe(false); // no double send
    expect(ctx.messaging.outbox).toHaveLength(1);
    expect((await app.inject({ method: "POST", url: "/api/refills/reminders/999/send" })).statusCode).toBe(404);
  });

  it("with click-to-chat, send returns the link and leaves the reminder pending", async () => {
    const { app, ctx } = await makeTestApp();
    (ctx as { messaging: unknown }).messaging = clickToChat;
    planRunningOutIn(ctx, 1, NORVASC, 3);
    const id = buildReminders(ctx, TODAY).reminders[0]!.reminderId;
    const res = (await app.inject({ method: "POST", url: `/api/refills/reminders/${id}/send` })).json();
    expect(res.delivered).toBe(false);
    expect(res.link).toMatch(/^https:\/\/wa\.me\/923001234567\?text=/);
    expect(res.status).toBe("pending");
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM wa_message").get() as { n: number }).n).toBe(0);
  });

  it("send-all sends every pending reminder of the day, skipping opted-out customers", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    planRunningOutIn(ctx, 2, NORVASC, 1);
    planRunningOutIn(ctx, 3, NORVASC, -2);
    const run = buildReminders(ctx, TODAY);
    await app.inject({ method: "POST", url: `/api/refills/reminders/${run.reminders.find((r) => r.customerId === 1)!.reminderId}/sent` });
    recordConsent(ctx, 3, "refill_reminders", false, "dashboard");
    const res = (await app.inject({ method: "POST", url: `/api/refills/send-all?date=${TODAY}` })).json();
    expect(res).toMatchObject({ date: TODAY, attempted: 1, delivered: 1, skippedOptedOut: 1 });
    expect(ctx.messaging.outbox.map((m) => m.to)).toEqual(["+923211112233"]);
    expect((await app.inject({ method: "POST", url: "/api/refills/send-all" })).json().attempted).toBe(0);
    expect(ctx.messaging.outbox).toHaveLength(1);
  });

  it("refuses to send or mark sent to a customer who opted out after the run", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    const id = buildReminders(ctx, TODAY).reminders[0]!.reminderId;
    handleRefillReply(ctx, 1, "stop");
    expect((await app.inject("/api/refills/today")).json().rows[0].optedOut).toBe(true);
    expect((await app.inject({ method: "POST", url: `/api/refills/reminders/${id}/send` })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/api/refills/reminders/${id}/sent` })).statusCode).toBe(409);
    expect(ctx.messaging.outbox).toHaveLength(0);
  });
});

describe("handleRefillReply", () => {
  it("'yes' marks the latest sent reminder replied and returns the due basket", async () => {
    const { ctx } = await makeTestApp();
    const a = planRunningOutIn(ctx, 1, NORVASC, 3, "BP");
    const b = planRunningOutIn(ctx, 1, GLUCOPHAGE, 2, "Sugar"); // not on an offset today, but due soon → in the basket
    planRunningOutIn(ctx, 1, THYROXIN, 20, "Thyroid"); // far away → not in the basket
    const id = buildReminders(ctx, TODAY).reminders[0]!.reminderId;
    ctx.db.prepare("UPDATE reminder SET status = 'sent', sent_at = ? WHERE id = ?").run(ctx.now().toISOString(), id);
    const r = handleRefillReply(ctx, 1, "yes");
    expect(r.intent).toBe("yes");
    expect(r.reminderId).toBe(id);
    expect(r.duePlans).toEqual([
      { planId: b.id, medicineId: GLUCOPHAGE, lastQtyUnits: 30, conditionTag: "Sugar" },
      { planId: a.id, medicineId: NORVASC, lastQtyUnits: 30, conditionTag: "BP" },
    ]);
    expect(statusOf(ctx, id)).toBe("replied");
  });

  it("'yes' to an unmarked click-to-chat reminder still works (pending → replied)", async () => {
    const { ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    const id = buildReminders(ctx, TODAY).reminders[0]!.reminderId;
    const r = handleRefillReply(ctx, 1, "yes");
    expect(r.reminderId).toBe(id);
    expect(r.duePlans).toHaveLength(1);
    expect(ctx.db.prepare("SELECT status, sent_at FROM reminder WHERE id = ?").get(id))
      .toEqual({ status: "replied", sent_at: "2026-12-29T04:00:00.000Z" });
  });

  it("'yes' prefers the newest sent reminder", async () => {
    const { ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    const first = buildReminders(ctx, TODAY).reminders[0]!.reminderId;
    const second = buildReminders(ctx, addDays(TODAY, 2)).reminders[0]!.reminderId;
    ctx.db.prepare("UPDATE reminder SET status = 'sent', sent_at = ?").run(ctx.now().toISOString());
    expect(handleRefillReply(ctx, 1, "yes").reminderId).toBe(second);
    expect(statusOf(ctx, first)).toBe("sent");
  });

  it("'yes' with no reminder still returns the due basket", async () => {
    const { ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 2);
    const r = handleRefillReply(ctx, 1, "yes");
    expect(r.reminderId).toBeNull();
    expect(r.duePlans.map((p) => p.medicineId)).toEqual([NORVASC]);
  });

  it("'no' marks the reminder skipped", async () => {
    const { ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    const id = buildReminders(ctx, TODAY).reminders[0]!.reminderId;
    expect(handleRefillReply(ctx, 1, "no")).toEqual({ intent: "no", reminderId: id, duePlans: [] });
    expect(statusOf(ctx, id)).toBe("skipped");
    expect(handleRefillReply(ctx, 2, "no").reminderId).toBeNull();
  });

  it("'stop' revokes consent (whatsapp_stop) and leaves plans active", async () => {
    const { ctx } = await makeTestApp();
    const p = planRunningOutIn(ctx, 1, NORVASC, 3);
    expect(handleRefillReply(ctx, 1, "stop")).toEqual({ intent: "stop", reminderId: null, duePlans: [] });
    expect(hasConsent(ctx, 1, "refill_reminders")).toBe(false);
    expect(ctx.db.prepare("SELECT granted, source, created_at FROM consent_event WHERE customer_id = 1 ORDER BY id DESC LIMIT 1").get())
      .toEqual({ granted: 0, source: "whatsapp_stop", created_at: "2026-12-29T04:00:00.000Z" });
    expect((ctx.db.prepare("SELECT active FROM refill_plan WHERE id = ?").get(p.id) as { active: number }).active).toBe(1);
    expect(buildReminders(ctx, TODAY).created).toBe(0);
    recordConsent(ctx, 1, "refill_reminders", true, "whatsapp_start"); // START → reminders resume
    expect(buildReminders(ctx, TODAY).created).toBe(1);
  });
});

describe("conversion via POS", () => {
  it("a sale with reminderId marks it converted ('Wapas aaya') and renews the plan", async () => {
    const { app, ctx } = await makeTestApp();
    planRunningOutIn(ctx, 1, PANADOL, 3);
    const id = buildReminders(ctx, TODAY).reminders[0]!.reminderId;
    await app.inject({ method: "POST", url: `/api/refills/reminders/${id}/send` });
    handleRefillReply(ctx, 1, "yes");
    const sale = createSale(ctx, { customerId: 1, paymentMethod: "cash", channel: "refill", reminderId: id,
      lines: [{ medicineId: PANADOL, qty: 30, unit: "unit", dosePerDay: 1 }] });
    expect(ctx.db.prepare("SELECT status, converted_sale_id FROM reminder WHERE id = ?").get(id))
      .toEqual({ status: "converted", converted_sale_id: sale.saleId });
    expect(sale.refillPlans[0]!.runOutDate).toBe("2027-01-31"); // 3 left over + 30
    expect((await app.inject("/api/refills/today")).json().counters.returnedThisMonth).toBe(1);
  });
});

describe("daily scheduler", () => {
  afterEach(() => vi.useRealTimers());

  it("computes the delay to the next 09:00 Asia/Karachi", () => {
    expect(msUntilNextRun(new Date("2026-12-29T03:00:00Z"))).toBe(3_600_000); // 08:00 PKT → 1 h
    expect(msUntilNextRun(new Date("2026-12-29T04:00:00Z"))).toBe(86_400_000); // exactly 09:00 → tomorrow
    expect(msUntilNextRun(new Date("2026-12-29T20:00:00Z"))).toBe(8 * 3_600_000); // 01:00 PKT → 8 h
    expect(msUntilNextRun(new Date("2026-12-29T04:00:01Z"))).toBe(86_399_000);
  });

  it("runs the job at 09:00 every day and can be stopped", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T03:00:00Z")); // 08:00 PKT
    const { ctx } = await makeTestApp();
    ctx.now = () => new Date();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    planRunningOutIn(ctx, 2, NORVASC, 4); // 3 days left on the next day
    const runs: { date: string; created: number }[] = [];
    const h = startDailyScheduler(ctx, { onRun: (r) => runs.push({ date: r.date, created: r.created }) });
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    expect(runs).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runs).toEqual([{ date: "2026-12-29", created: 1 }]);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(runs).toEqual([{ date: "2026-12-29", created: 1 }, { date: "2026-12-30", created: 1 }]); // Fatima at 3 (Ahmed is at 2)
    h.stop();
    await vi.advanceTimersByTimeAsync(3 * 24 * 3_600_000);
    expect(runs).toHaveLength(2);
    expect(ctx.messaging.outbox).toHaveLength(0); // no auto-send by default
  });

  it("auto-sends when enabled and reports errors without dying", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T03:59:00Z"));
    const { ctx } = await makeTestApp();
    ctx.now = () => new Date();
    planRunningOutIn(ctx, 1, NORVASC, 3);
    const errors: unknown[] = [];
    const h = startDailyScheduler(ctx, { autoSend: true, onError: (e) => errors.push(e) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ctx.messaging.outbox).toHaveLength(1);
    ctx.db.close(); // the next run fails
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(errors).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000); // still re-armed after a failure
    expect(errors).toHaveLength(2);
    h.stop();
  });
});
