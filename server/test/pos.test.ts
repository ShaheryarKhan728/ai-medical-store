import { describe, expect, it } from "vitest";
import { makeTestApp } from "./helpers.js";
import { tx } from "../src/db/db.js";
import { searchMedicines, stockUnits } from "../src/modules/inventory/service.js";
import { hasConsent, recordConsent } from "../src/modules/core.js";
import {
  createSale, describeQty, khataBalance, khataOutstandingTotal, localPhone, renderKhataReminder, salesSummary,
} from "../src/modules/pos/service.js";

type Ctx = Awaited<ReturnType<typeof makeTestApp>>["ctx"];
const med = (ctx: Ctx, q: string) => searchMedicines(ctx, q)[0]!;
const batchQty = (ctx: Ctx, batchNo: string) =>
  (ctx.db.prepare("SELECT qty_units FROM batch WHERE batch_no = ?").get(batchNo) as { qty_units: number }).qty_units;

async function setup(now?: string) {
  const t = await makeTestApp(now ? { now } : {});
  const ids = {
    panadol: med(t.ctx, "panadol").id, norvasc: med(t.ctx, "norvasc").id, ors: med(t.ctx, "ors").id,
    loprin: med(t.ctx, "loprin").id, sunny: med(t.ctx, "sunny d").id,
  };
  const post = (url: string, payload: unknown) => t.app.inject({ method: "POST", url, payload: payload as object });
  const get = (url: string) => t.app.inject(url);
  return { ...t, ids, post, get };
}

describe("POS: sales", () => {
  it("counter cash sale with no customer: FEFO, total, receipt, no link", async () => {
    const { ctx, ids, post } = await setup();
    const res = await post("/api/pos/sales", { paymentMethod: "cash", lines: [{ medicineId: ids.panadol, qty: 2, unit: "strip" }] });
    expect(res.statusCode).toBe(201);
    const r = res.json();
    expect(r.total).toBe(20 * 250);
    expect(r.customerId).toBeNull();
    expect(r.receiptLink).toBeNull();
    expect(r.lines[0]).toMatchObject({ brandName: "Panadol", qtyUnits: 20, qtyText: "2 strips", lineTotal: 5000 });
    expect(batchQty(ctx, "PN2401")).toBe(280); // earliest expiry first
    expect(batchQty(ctx, "PN2507")).toBe(600);
    const text: string = r.receiptText;
    for (const s of ["Shifa Medical Store", "Licence No: DSL-LHR-12345", "Pharmacist: Ph. Sana Tariq",
      "Panadol × 2 strips — Rs 50", "Total: Rs 50", "Payment: Cash", "Shukriya"]) expect(text).toContain(s);
  });

  it("sale split over two batches shows one receipt line and two batch lines", async () => {
    const { ids, post, get } = await setup();
    const r = (await post("/api/pos/sales", { paymentMethod: "card", lines: [{ medicineId: ids.panadol, qty: 35, unit: "strip" }] })).json();
    expect(r.total).toBe(350 * 250);
    const d = (await get(`/api/pos/sales/${r.saleId}`)).json();
    expect(d.batchLines.map((b: { batchNo: string; qtyUnits: number }) => [b.batchNo, b.qtyUnits])).toEqual([["PN2401", 300], ["PN2507", 50]]);
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0].qtyText).toBe("35 strips");
    expect(d.receiptText).toBe(r.receiptText);
    expect(d.receiptText).toContain("Payment: Card");
    expect(d.receiptText).toContain("Rs 875");
  });

  it("box quantities and discount", async () => {
    const { ids, post } = await setup();
    const r = (await post("/api/pos/sales", { paymentMethod: "cash", discount: 1000,
      lines: [{ medicineId: ids.panadol, qty: 1, unit: "box" }, { medicineId: ids.ors, qty: 3, unit: "unit" }] })).json();
    expect(r.subtotal).toBe(200 * 250 + 3 * 3500);
    expect(r.discount).toBe(1000);
    expect(r.total).toBe(r.subtotal - 1000);
    expect(r.lines.map((l: { qtyText: string }) => l.qtyText)).toEqual(["1 box", "3 units"]);
    expect(r.receiptText).toContain("Discount: -Rs 10");
    expect(r.receiptText).toContain("Subtotal: Rs 605");
  });

  it("discount never exceeds subtotal", async () => {
    const { ids, post } = await setup();
    const r = (await post("/api/pos/sales", { paymentMethod: "cash", discount: 999_999, lines: [{ medicineId: ids.panadol, qty: 1 }] })).json();
    expect(r.total).toBe(0);
    expect(r.discount).toBe(250);
  });

  it("customerPhone + customerName creates a customer and returns a wa.me receipt link", async () => {
    const { ctx, ids, post } = await setup();
    const r = (await post("/api/pos/sales", { customerPhone: "0301-2223344", customerName: "Ramesh", paymentMethod: "jazzcash",
      lines: [{ medicineId: ids.panadol, qty: 1, unit: "strip" }] })).json();
    const c = ctx.db.prepare("SELECT * FROM customer WHERE phone = '+923012223344'").get() as { id: number; name: string };
    expect(c.name).toBe("Ramesh");
    expect(r.customerId).toBe(c.id);
    expect(r.receiptLink).toMatch(/^https:\/\/wa\.me\/923012223344\?text=/);
    expect(decodeURIComponent(r.receiptLink.split("text=")[1])).toBe(r.receiptText);
    expect(r.receiptText).toContain("Customer: Ramesh");
    expect(r.receiptText).toContain("Payment: JazzCash");
  });

  it("customerPhone of an existing customer reuses them without clobbering language", async () => {
    const { ctx, ids, post } = await setup();
    const r = (await post("/api/pos/sales", { customerPhone: "+92 321 1112233", paymentMethod: "cash",
      lines: [{ medicineId: ids.panadol, qty: 1 }] })).json();
    expect(r.customerId).toBe(2);
    const c = ctx.db.prepare("SELECT name, language FROM customer WHERE id = 2").get() as { name: string; language: string };
    expect(c).toEqual({ name: "Fatima Bibi", language: "ur" });
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM customer").get() as { n: number }).n).toBe(5);
  });

  it("rejects new phone without name, invalid phone, unknown customer / medicine", async () => {
    const { ids, post } = await setup();
    const line = [{ medicineId: ids.panadol, qty: 1 }];
    expect((await post("/api/pos/sales", { customerPhone: "03012223344", paymentMethod: "cash", lines: line })).statusCode).toBe(400);
    expect((await post("/api/pos/sales", { customerPhone: "12345", customerName: "X", paymentMethod: "cash", lines: line })).statusCode).toBe(400);
    expect((await post("/api/pos/sales", { customerId: 999, paymentMethod: "cash", lines: line })).statusCode).toBe(404);
    expect((await post("/api/pos/sales", { paymentMethod: "cash", lines: [{ medicineId: 9999, qty: 1 }] })).statusCode).toBe(404);
    expect((await post("/api/pos/sales", { paymentMethod: "bitcoin", lines: line })).statusCode).toBe(400);
    expect((await post("/api/pos/sales", { paymentMethod: "cash", lines: [] })).statusCode).toBe(400);
  });

  it("insufficient stock is 409 and rolls back everything", async () => {
    const { ctx, ids, post } = await setup();
    const before = stockUnits(ctx, ids.panadol);
    const res = await post("/api/pos/sales", { customerPhone: "03012223344", customerName: "New", paymentMethod: "cash",
      lines: [{ medicineId: ids.panadol, qty: 1, unit: "strip" }, { medicineId: ids.ors, qty: 999 }] });
    expect(res.statusCode).toBe(409);
    expect(stockUnits(ctx, ids.panadol)).toBe(before);
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM sale").get() as { n: number }).n).toBe(0);
    expect(ctx.db.prepare("SELECT 1 FROM customer WHERE phone = '+923012223344'").get()).toBeUndefined();
  });

  it("two lines of the same medicine draw on already-reduced stock", async () => {
    const { ctx, ids, post } = await setup();
    const res = await post("/api/pos/sales", { paymentMethod: "cash",
      lines: [{ medicineId: ids.sunny, qty: 15 }, { medicineId: ids.sunny, qty: 10 }] }); // only 20 in stock
    expect(res.statusCode).toBe(409);
    expect(stockUnits(ctx, ids.sunny)).toBe(20);
  });

  it("Rx-only needs a real pharmacist", async () => {
    const { ids, post } = await setup();
    const line = [{ medicineId: ids.norvasc, qty: 1, unit: "strip" }];
    const noPh = await post("/api/pos/sales", { paymentMethod: "cash", lines: line });
    expect(noPh.statusCode).toBe(400);
    expect(noPh.json().error).toMatch(/Rx-only/);
    expect((await post("/api/pos/sales", { paymentMethod: "cash", pharmacistId: 3, lines: line })).statusCode).toBe(400); // cashier
    expect((await post("/api/pos/sales", { paymentMethod: "cash", pharmacistId: 99, lines: line })).statusCode).toBe(400);
    expect((await post("/api/pos/sales", { paymentMethod: "cash", pharmacistId: 2, lines: line })).statusCode).toBe(201);
  });

  it("khata sale needs a customer and adds a debit", async () => {
    const { ctx, ids, post } = await setup();
    expect((await post("/api/pos/sales", { paymentMethod: "khata", lines: [{ medicineId: ids.panadol, qty: 1 }] })).statusCode).toBe(400);
    const r = (await post("/api/pos/sales", { customerId: 1, paymentMethod: "khata", lines: [{ medicineId: ids.panadol, qty: 4, unit: "strip" }] })).json();
    expect(khataBalance(ctx, 1)).toBe(r.total);
    expect(r.receiptText).toContain("Payment: Khata (udhaar)");
    const viaPhone = (await post("/api/pos/sales", { customerPhone: "03334445566", paymentMethod: "khata",
      lines: [{ medicineId: ids.panadol, qty: 1, unit: "strip" }] })).json();
    expect(viaPhone.customerId).toBe(3);
    expect(khataBalance(ctx, 3)).toBe(2500);
  });

  it("dosePerDay lines enrol consenting customers into refills", async () => {
    const { ctx, ids, post } = await setup();
    const r = (await post("/api/pos/sales", { customerId: 1, paymentMethod: "cash", pharmacistId: 2,
      lines: [{ medicineId: ids.norvasc, qty: 3, unit: "strip", dosePerDay: 1, conditionTag: "BP" }, { medicineId: ids.panadol, qty: 1 }] })).json();
    expect(r.refillPlans).toEqual([{ medicineId: ids.norvasc, runOutDate: "2027-01-28" }]);
    expect(r.refillSkipped).toEqual([]);
    const plan = ctx.db.prepare("SELECT * FROM refill_plan WHERE customer_id = 1").get() as { condition_tag: string; source_sale_id: number };
    expect(plan.condition_tag).toBe("BP");
    expect(plan.source_sale_id).toBe(r.saleId);
  });

  it("new counter buyer is enrolled only with refillConsent: true", async () => {
    const { ctx, ids, post } = await setup();
    const line = [{ medicineId: ids.loprin, qty: 3, unit: "strip", dosePerDay: 1, conditionTag: "Heart" }];
    const no = (await post("/api/pos/sales", { customerPhone: "03012223344", customerName: "Ramesh", paymentMethod: "cash", lines: line })).json();
    expect(no.refillPlans).toEqual([]);
    expect(no.refillSkipped).toEqual([ids.loprin]);
    expect(hasConsent(ctx, no.customerId, "refill_reminders")).toBe(false);

    const yes = (await post("/api/pos/sales", { customerPhone: "03019998888", customerName: "Sadia", refillConsent: true,
      paymentMethod: "cash", lines: line })).json();
    expect(yes.refillPlans).toEqual([{ medicineId: ids.loprin, runOutDate: "2027-01-28" }]);
    const ev = ctx.db.prepare("SELECT granted, source FROM consent_event WHERE customer_id = ?").all(yes.customerId);
    expect(ev).toEqual([{ granted: 1, source: "counter" }]);
  });

  it("refillConsent: true does not override a prior STOP opt-out", async () => {
    const { ctx, ids, post } = await setup();
    recordConsent(ctx, 1, "refill_reminders", false, "whatsapp_stop");
    const r = (await post("/api/pos/sales", { customerId: 1, refillConsent: true, paymentMethod: "cash",
      lines: [{ medicineId: ids.loprin, qty: 30, dosePerDay: 1 }] })).json();
    expect(r.refillPlans).toEqual([]);
    expect(r.refillSkipped).toEqual([ids.loprin]);
    expect(hasConsent(ctx, 1, "refill_reminders")).toBe(false);
  });

  it("refillConsent is not recorded when there are no chronic lines", async () => {
    const { ctx, ids, post } = await setup();
    const r = (await post("/api/pos/sales", { customerPhone: "03012223344", customerName: "R", refillConsent: true, paymentMethod: "cash",
      lines: [{ medicineId: ids.panadol, qty: 1 }] })).json();
    expect(hasConsent(ctx, r.customerId, "refill_reminders")).toBe(false);
  });

  it("reminderId marks the refill reminder converted", async () => {
    const { ctx, ids, post } = await setup();
    const plan = (await post("/api/pos/sales", { customerId: 1, paymentMethod: "cash",
      lines: [{ medicineId: ids.loprin, qty: 30, dosePerDay: 1 }] })).json();
    const planId = (ctx.db.prepare("SELECT id FROM refill_plan WHERE customer_id = 1").get() as { id: number }).id;
    const remId = Number(ctx.db.prepare("INSERT INTO reminder (refill_plan_id, due_date, offset_days, message_text) VALUES (?,?,?,?)")
      .run(planId, "2026-12-29", 3, "x").lastInsertRowid);
    const r = (await post("/api/pos/sales", { customerId: 1, channel: "refill", reminderId: remId, paymentMethod: "cash",
      lines: [{ medicineId: ids.loprin, qty: 30, dosePerDay: 1 }] })).json();
    expect(plan.saleId).not.toBe(r.saleId);
    expect(ctx.db.prepare("SELECT status, converted_sale_id FROM reminder WHERE id = ?").get(remId))
      .toEqual({ status: "converted", converted_sale_id: r.saleId });
  });

  it("createSale joins a caller's transaction and rolls back with it", async () => {
    const { ctx, ids } = await setup();
    const before = stockUnits(ctx, ids.panadol);
    expect(() => tx(ctx.db, () => {
      createSale(ctx, { paymentMethod: "cash", channel: "whatsapp", lines: [{ medicineId: ids.panadol, qty: 10 }] });
      throw new Error("outer failure");
    })).toThrow("outer failure");
    expect(stockUnits(ctx, ids.panadol)).toBe(before);
    // and commits with it
    tx(ctx.db, () => createSale(ctx, { paymentMethod: "cash", channel: "whatsapp", lines: [{ medicineId: ids.panadol, qty: 10 }] }));
    expect(stockUnits(ctx, ids.panadol)).toBe(before - 10);
    // a failing sale inside an outer transaction rolls back only its own savepoint
    tx(ctx.db, () => {
      expect(() => createSale(ctx, { paymentMethod: "cash", lines: [{ medicineId: ids.panadol, qty: 99_999 }] })).toThrow(/insufficient/);
    });
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM sale").get() as { n: number }).n).toBe(1);
  });

  it("lists sales by date (default today) and 404s an unknown sale", async () => {
    const { ids, post, get } = await setup();
    await post("/api/pos/sales", { paymentMethod: "cash", lines: [{ medicineId: ids.panadol, qty: 1, unit: "strip" }] });
    await post("/api/pos/sales", { customerId: 4, paymentMethod: "easypaisa", lines: [{ medicineId: ids.panadol, qty: 2, unit: "strip" }] });
    const list = (await get("/api/pos/sales")).json();
    expect(list.date).toBe("2026-12-29");
    expect(list.count).toBe(2);
    expect(list.total).toBe(7500);
    expect(list.sales[1]).toMatchObject({ customerName: "Ayesha Malik", paymentMethod: "easypaisa", lineCount: 1, total: 5000 });
    expect((await get("/api/pos/sales?date=2026-12-28")).json().count).toBe(0);
    expect((await get("/api/pos/sales?date=yesterday")).statusCode).toBe(400);
    expect((await get("/api/pos/sales/999")).statusCode).toBe(404);
    const d = (await get("/api/pos/sales/2")).json();
    expect(d.customer.name).toBe("Ayesha Malik");
    expect(d.receiptLink).toMatch(/^https:\/\/wa\.me\/923451239876/);
  });
});

describe("POS: helpers", () => {
  it("describeQty", () => {
    const tab = { units_per_strip: 10, strips_per_box: 20 };
    expect(describeQty(tab, 10)).toBe("1 strip");
    expect(describeQty(tab, 25)).toBe("2 strips + 5 units");
    expect(describeQty(tab, 7)).toBe("7 units");
    expect(describeQty(tab, 400)).toBe("2 boxes");
    expect(describeQty({ units_per_strip: 10, strips_per_box: 1 }, 30)).toBe("3 strips");
    expect(describeQty({ units_per_strip: 1, strips_per_box: 1 }, 1)).toBe("1 unit");
    expect(describeQty({ units_per_strip: 1, strips_per_box: 20 }, 40)).toBe("2 boxes");
  });

  it("localPhone", () => {
    expect(localPhone("+923035550000")).toBe("0303 5550000");
  });
});

describe("POS: sales summary for reports", () => {
  it("groups by channel over an inclusive date range", async () => {
    const day1 = await setup("2026-12-28T05:00:00Z");
    const { ids } = day1;
    createSale(day1.ctx, { paymentMethod: "cash", lines: [{ medicineId: ids.panadol, qty: 10 }] });
    const t = day1.ctx;
    // Same DB, later clock: simulate subsequent days.
    const at = (iso: string) => ({ ...t, now: () => new Date(iso) });
    createSale(at("2026-12-29T05:00:00Z"), { paymentMethod: "cash", channel: "whatsapp", lines: [{ medicineId: ids.panadol, qty: 4 }] });
    createSale(at("2026-12-29T06:00:00Z"), { customerId: 1, paymentMethod: "khata", channel: "refill", lines: [{ medicineId: ids.panadol, qty: 2 }] });
    createSale(at("2026-12-30T19:30:00Z"), { paymentMethod: "cash", lines: [{ medicineId: ids.panadol, qty: 1 }] }); // 00:30 PKT on 31st
    expect(salesSummary(t, "2026-12-28", "2026-12-29")).toEqual({ byChannel: { counter: 2500, whatsapp: 1000, refill: 500 }, total: 4000, count: 3 });
    expect(salesSummary(t, "2026-12-31", "2026-12-31")).toEqual({ byChannel: { counter: 250, whatsapp: 0, refill: 0 }, total: 250, count: 1 });
    expect(salesSummary(t, "2027-01-01", "2027-01-31")).toEqual({ byChannel: { counter: 0, whatsapp: 0, refill: 0 }, total: 0, count: 0 });
  });
});

describe("POS: khata", () => {
  async function withDebts() {
    const t = await setup();
    const { ids, post } = t;
    await post("/api/pos/sales", { customerId: 1, paymentMethod: "khata", lines: [{ medicineId: ids.panadol, qty: 4, unit: "strip" }] }); // Rs 100
    await post("/api/pos/sales", { customerId: 1, paymentMethod: "khata", lines: [{ medicineId: ids.panadol, qty: 2, unit: "strip" }] }); // Rs 50
    await post("/api/pos/sales", { customerId: 2, paymentMethod: "khata", lines: [{ medicineId: ids.ors, qty: 10 }] }); // Rs 350
    await post("/api/pos/sales", { customerId: 3, paymentMethod: "cash", lines: [{ medicineId: ids.panadol, qty: 1 }] });
    return t;
  }

  it("outstanding list: debits − credits, largest first, only owing customers", async () => {
    const { ctx, get, post } = await withDebts();
    let k = (await get("/api/pos/khata")).json();
    expect(k.total).toBe(50000);
    expect(k.customers.map((c: { customerId: number; balance: number }) => [c.customerId, c.balance])).toEqual([[2, 35000], [1, 15000]]);
    expect(k.customers[0]).toMatchObject({ name: "Fatima Bibi", phone: "+923211112233" });
    await post("/api/pos/khata/2/payments", { amount: 35000, method: "cash" });
    k = (await get("/api/pos/khata")).json();
    expect(k.customers.map((c: { customerId: number }) => c.customerId)).toEqual([1]);
    expect(khataOutstandingTotal(ctx)).toBe(15000);
  });

  it("ledger with running balance", async () => {
    const { get, post } = await withDebts();
    await post("/api/pos/khata/1/payments", { amount: 12000, method: "jazzcash", note: "partial" });
    const l = (await get("/api/pos/khata/1")).json();
    expect(l.customer.name).toBe("Ahmed Raza");
    expect(l.balance).toBe(3000);
    expect(l.entries.map((e: { kind: string; amount: number; balance: number }) => [e.kind, e.amount, e.balance]))
      .toEqual([["debit", 10000, 10000], ["debit", 5000, 15000], ["credit", 12000, 3000]]);
    expect(l.entries[0].saleId).toBe(1);
    expect(l.entries[2]).toMatchObject({ method: "jazzcash", note: "partial", saleId: null });
    expect((await get("/api/pos/khata/4")).json()).toMatchObject({ balance: 0, entries: [] });
    expect((await get("/api/pos/khata/999")).statusCode).toBe(404);
  });

  it("payments: credit entries, overpayment and bad input rejected", async () => {
    const { ctx, post } = await withDebts();
    const ok = await post("/api/pos/khata/1/payments", { amount: 5000, method: "easypaisa" });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().balance).toBe(10000);
    const over = await post("/api/pos/khata/1/payments", { amount: 10001, method: "cash" });
    expect(over.statusCode).toBe(400);
    expect(over.json().error).toMatch(/more than the outstanding Rs 100/);
    expect(khataBalance(ctx, 1)).toBe(10000);
    expect((await post("/api/pos/khata/1/payments", { amount: 10000, method: "cash" })).json().balance).toBe(0);
    expect((await post("/api/pos/khata/1/payments", { amount: 1, method: "cash" })).statusCode).toBe(400); // nothing owed
    expect((await post("/api/pos/khata/2/payments", { amount: 0, method: "cash" })).statusCode).toBe(400);
    expect((await post("/api/pos/khata/2/payments", { amount: 12.5, method: "cash" })).statusCode).toBe(400);
    expect((await post("/api/pos/khata/2/payments", { amount: 100, method: "khata" })).statusCode).toBe(400);
    expect((await post("/api/pos/khata/999/payments", { amount: 100, method: "cash" })).statusCode).toBe(404);
  });

  it("reminder in Roman Urdu with amount and wallet note; consent flag", async () => {
    const { ctx, get } = await withDebts();
    let r = (await get("/api/pos/khata/1/reminder")).json();
    expect(r.language).toBe("roman_ur");
    expect(r.amountDue).toBe(15000);
    expect(r.text).toBe("Ahmed Raza ji, Shifa Medical Store se salam. Aap ke khata mein Rs 150 baqi hain. Meherbani kar ke jald ada kar dein. "
      + "Aap JazzCash: 0303 5550000, Easypaisa: 0345 5550000 (Shifa Medical Store) par bhi ada kar sakte hain. Shukriya!");
    expect(r.link).toBe(`https://wa.me/923001234567?text=${encodeURIComponent(r.text)}`);
    expect(r.consent).toBe(false); // seed only has refill consent
    expect(r.text).not.toMatch(/Panadol/i);
    recordConsent(ctx, 1, "khata_reminders", true, "counter");
    r = (await get("/api/pos/khata/1/reminder")).json();
    expect(r.consent).toBe(true);
    recordConsent(ctx, 1, "khata_reminders", false, "whatsapp_stop");
    expect((await get("/api/pos/khata/1/reminder")).json().consent).toBe(false);
  });

  it("reminder in Urdu and English", async () => {
    const { ids, get, post } = await withDebts();
    const ur = (await get("/api/pos/khata/2/reminder")).json();
    expect(ur.language).toBe("ur");
    expect(ur.text).toContain("Fatima Bibi جی");
    expect(ur.text).toContain("Rs 350");
    expect(ur.text).toContain("جاز کیش: 0303 5550000");
    expect(ur.text).toContain("ایزی پیسہ: 0345 5550000");
    await post("/api/pos/sales", { customerId: 4, paymentMethod: "khata", lines: [{ medicineId: ids.panadol, qty: 1, unit: "box" }] });
    const en = (await get("/api/pos/khata/4/reminder")).json();
    expect(en.text).toContain("Dear Ayesha Malik");
    expect(en.text).toContain("Your khata balance due is Rs 500.");
    expect(en.text).toContain("You can pay by JazzCash: 0303 5550000, Easypaisa: 0345 5550000");
  });

  it("reminder: 409 when nothing is owed, 404 for unknown customer", async () => {
    const { get } = await withDebts();
    expect((await get("/api/pos/khata/3/reminder")).statusCode).toBe(409);
    expect((await get("/api/pos/khata/999/reminder")).statusCode).toBe(404);
  });

  it("reminder text without wallets omits the payment note", () => {
    const t = renderKhataReminder("en", "Ali", 12345, { name: "S", jazzcash_number: null, easypaisa_number: null });
    expect(t).toBe("Dear Ali, greetings from S. Your khata balance due is Rs 123.45. Please clear it at your earliest convenience. Thank you!");
    const only = renderKhataReminder("roman_ur", "Ali", 100, { name: "S", jazzcash_number: null, easypaisa_number: "+923451112222" });
    expect(only).toContain("Aap Easypaisa: 0345 1112222 (S) par bhi ada kar sakte hain.");
    expect(only).not.toContain("JazzCash");
  });
});

describe("POS: wallet settings", () => {
  it("seeded, readable and updatable; reminders follow the settings", async () => {
    const { app, get, post } = await setup();
    expect((await get("/api/pos/settings")).json()).toEqual({ jazzcashNumber: "+923035550000", easypaisaNumber: "+923455550000" });
    expect((await get("/api/store")).json().jazzcash_number).toBe("+923035550000");
    const patch = (payload: object) => app.inject({ method: "PATCH", url: "/api/pos/settings", payload });
    expect((await patch({ jazzcashNumber: "0300-7654321", easypaisaNumber: null })).json())
      .toEqual({ jazzcashNumber: "+923007654321", easypaisaNumber: null });
    expect((await patch({ jazzcashNumber: "123" })).statusCode).toBe(400);
    expect((await patch({})).json()).toEqual({ jazzcashNumber: "+923007654321", easypaisaNumber: null });
    await post("/api/pos/sales", { customerId: 1, paymentMethod: "khata", lines: [{ medicineId: 1, qty: 1, unit: "strip" }] });
    const text = (await get("/api/pos/khata/1/reminder")).json().text as string;
    expect(text).toContain("JazzCash: 0300 7654321");
    expect(text).not.toContain("Easypaisa");
  });
});
