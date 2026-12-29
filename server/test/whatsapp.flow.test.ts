import { describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeTestApp } from "./helpers.js";
import { hasConsent } from "../src/modules/core.js";
import { searchMedicines } from "../src/modules/inventory/service.js";

const AHMED = "+923001234567"; // roman_ur
const FATIMA = "+923211112233"; // ur
const AYESHA = "+923451239876"; // en

async function say(app: FastifyInstance, from: string, text: string): Promise<string[]> {
  const res = await app.inject({ method: "POST", url: "/api/whatsapp/simulate", payload: { from, text } });
  expect(res.statusCode).toBe(200);
  return res.json().replies;
}
async function post(app: FastifyInstance, url: string, payload: unknown = {}) {
  return app.inject({ method: "POST", url, payload: payload as Record<string, unknown> });
}
const latestOrder = async (app: FastifyInstance) => {
  const list = (await app.inject({ method: "GET", url: "/api/whatsapp/orders" })).json();
  return (await app.inject({ method: "GET", url: `/api/whatsapp/orders/${list[0].id}` })).json();
};
const medId = (ctx: Parameters<typeof searchMedicines>[0], q: string) => searchMedicines(ctx, q)[0]!.id;
const emptyStock = (ctx: Parameters<typeof searchMedicines>[0], q: string) =>
  ctx.db.prepare("UPDATE batch SET qty_units = 0 WHERE medicine_id = ?").run(medId(ctx, q));

describe("whatsapp: basics", () => {
  it("greets a new number, creates the customer and logs both directions", async () => {
    const { app, ctx } = await makeTestApp();
    const replies = await say(app, "03019998888", "Assalam o Alaikum");
    expect(replies[0]).toMatch(/Shifa Medical Store mein khush aamdeed/);
    const c = ctx.db.prepare("SELECT * FROM customer WHERE phone = '+923019998888'").get() as { language: string; name: string };
    expect(c.language).toBe("roman_ur");
    const msgs = ctx.db.prepare("SELECT direction, body FROM wa_message WHERE customer_phone = '+923019998888' ORDER BY id").all() as { direction: string }[];
    expect(msgs.map((m) => m.direction)).toEqual(["in", "out"]);
    expect(ctx.messaging.outbox).toHaveLength(1);
    expect(ctx.messaging.outbox[0]!.to).toBe("+923019998888");
  });

  it("validates simulate input", async () => {
    const { app } = await makeTestApp();
    expect((await post(app, "/api/whatsapp/simulate", { from: AHMED })).statusCode).toBe(400);
  });

  it("replies 'not understood' to chit-chat without opening an order", async () => {
    const { app, ctx } = await makeTestApp();
    expect((await say(app, AHMED, "kya haal hai bhai"))[0]).toMatch(/samajh nahi aaya/);
    expect((await say(app, AHMED, "pata nahi"))[0]).toMatch(/samajh nahi aaya/);
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM orders").get()).toEqual({ n: 0 });
  });

  it("saves an address sent on its own", async () => {
    const { app, ctx } = await makeTestApp();
    expect((await say(app, AHMED, "address: House 12, Block C, Johar Town"))[0]).toMatch(/pata save/);
    expect(ctx.db.prepare("SELECT address FROM customer WHERE phone = ?").get(AHMED)).toEqual({ address: "House 12, Block C, Johar Town" });
  });
});

describe("whatsapp: text order → bill → delivery → payment → OTP", () => {
  it("Roman Urdu OTC order, home delivery, JazzCash", async () => {
    const { app, ctx } = await makeTestApp();
    const bill = (await say(app, AHMED, "Panadol 2 patte aur brufen 10 goli"))[0]!;
    expect(bill).toContain("• 2 patte × Panadol 500mg — Rs 50");
    expect(bill).toContain("• 10 goliyan × Brufen 400 — Rs 90"); // echoes "brufen 10 goli"
    expect(bill).toContain("Kul raqam: Rs 140");
    expect(bill).toContain("1 Ghar delivery\n2 Store se pickup");
    let o = await latestOrder(app);
    expect(o.status).toBe("priced_sent");
    expect(o.source).toBe("whatsapp_text");
    expect(o.total).toBe(14000);
    expect(o.lines.every((l: { approved: boolean }) => l.approved)).toBe(true);

    expect((await say(app, AHMED, "1"))[0]).toMatch(/address/);
    const pay = (await say(app, AHMED, "House 12, Block C, Johar Town"))[0]!;
    expect(pay).toMatch(/Payment kaise karenge\?\n1 Cash on delivery\n2 JazzCash\n3 Easypaisa/);
    const conf = (await say(app, AHMED, "2"))[0]!;
    o = await latestOrder(app);
    expect(o.status).toBe("confirmed");
    expect(o.fulfilment).toBe("delivery");
    expect(o.paymentMethod).toBe("jazzcash");
    expect(o.deliveryOtp).toMatch(/^\d{4}$/);
    expect(conf).toContain(`Order #${o.id} confirm ho gaya`);
    expect(conf).toContain(`Delivery OTP: ${o.deliveryOtp}`);
    expect(conf).toContain("Delivery: House 12, Block C, Johar Town");
    expect(conf).toMatch(/Tracking:/);
    expect(conf).toContain("JazzCash par Rs 140 is number par bhejein: 0303-5550000");
    expect(o.address).toBe("House 12, Block C, Johar Town");
  });

  it("English customer, pickup, cash — replies in English", async () => {
    const { app } = await makeTestApp();
    const bill = (await say(app, AYESHA, "I need 3 strips of panadol"))[0]!;
    expect(bill).toContain("Your bill — Shifa Medical Store");
    expect(bill).toContain("• 3 strips × Panadol 500mg — Rs 75");
    expect(bill).toContain("Total: Rs 75");
    expect((await say(app, AYESHA, "pickup"))[0]).toMatch(/How would you like to pay/);
    const conf = (await say(app, AYESHA, "cash"))[0]!;
    expect(conf).toMatch(/confirmed/);
    expect(conf).toMatch(/Pickup code: \d{4}/);
    expect((await latestOrder(app)).status).toBe("confirmed");
  });

  it("Urdu script message gets an Urdu bill; language follows the latest message", async () => {
    const { app } = await makeTestApp();
    const bill = (await say(app, FATIMA, "Panadol ۲ پتے بھیج دیں"))[0]!;
    expect(bill).toContain("آپ کا بل");
    expect(bill).toContain("• 2 پتے × Panadol 500mg — Rs 50");
    expect(bill).toContain("کل رقم: Rs 50");
    // Same customer switches to English: answer in English.
    expect((await say(app, FATIMA, "home delivery please"))[0]).toMatch(/delivery address/);
  });

  it("accepts fulfilment, address and payment in one message and 'nahi' cancels a bill", async () => {
    const { app } = await makeTestApp();
    await say(app, AHMED, "Panadol 2 patte");
    const conf = (await say(app, AHMED, "pickup, cash"))[0]!;
    expect(conf).toMatch(/confirm ho gaya/);
    await say(app, AHMED, "calpol 1 patta");
    expect((await say(app, AHMED, "nahi"))[0]).toMatch(/cancel kar diya/);
    expect((await latestOrder(app)).status).toBe("cancelled");
  });

  it("re-asks the pending question on an unclear answer", async () => {
    const { app } = await makeTestApp();
    await say(app, AHMED, "Panadol 2 patte");
    expect((await say(app, AHMED, "haan"))[0]).toMatch(/Ghar delivery chahiye ya store se pickup/);
  });

  it("unspecified unit defaults to strips for tablets", async () => {
    const { app } = await makeTestApp();
    const bill = (await say(app, AHMED, "panadol 2"))[0]!;
    expect(bill).toContain("2 patte × Panadol 500mg — Rs 50");
  });
});

describe("whatsapp: out of stock → same-salt substitute", () => {
  it("offers Calpol for Panadol with price and saving; haan accepts", async () => {
    const { app, ctx } = await makeTestApp();
    emptyStock(ctx, "panadol");
    const offer = (await say(app, AHMED, "Panadol 2 patte"))[0]!;
    expect(offer).toContain("Panadol 500mg stock mein nahi");
    expect(offer).toContain("Calpol 500mg hai: 2 patte — Rs 44 (Rs 6 sasti)");
    expect(offer).toMatch(/Alternative bhej dein\?/);
    let o = await latestOrder(app);
    expect(o.status).toBe("draft");
    expect(o.lines[0].state).toBe("substitute_offered");
    expect(o.lines[0].substituteForBrand).toBe("Panadol");
    const miss = ctx.db.prepare("SELECT * FROM demand_miss").all() as { medicine_id: number }[];
    expect(miss).toHaveLength(1);
    expect(miss[0]!.medicine_id).toBe(medId(ctx, "panadol"));

    const bill = (await say(app, AHMED, "haan"))[0]!;
    expect(bill).toContain("• 2 patte × Calpol 500mg — Rs 44");
    o = await latestOrder(app);
    expect(o.status).toBe("priced_sent");
    expect(o.lines[0].state).toBe("substitute_accepted");
  });

  it("nahi declines the substitute; nothing left → order cancelled, demand still logged", async () => {
    const { app, ctx } = await makeTestApp();
    emptyStock(ctx, "panadol");
    await say(app, AHMED, "Panadol 2 patte");
    expect((await say(app, AHMED, "nahi"))[0]).toMatch(/talab note/);
    expect((await latestOrder(app)).status).toBe("cancelled");
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM demand_miss").get()).toEqual({ n: 1 });
  });

  it("no substitute: line dropped, the rest is billed", async () => {
    const { app, ctx } = await makeTestApp();
    // Brufen has 90 units and no other ibuprofen brand.
    const r = (await say(app, AHMED, "brufen 10 patte, panadol 1 patta"))[0]!;
    expect(r).toContain("Brufen 400 abhi stock mein nahi");
    expect(r).toContain("• 1 patta × Panadol 500mg — Rs 25");
    expect(ctx.db.prepare("SELECT raw_text FROM demand_miss").all()).toEqual([{ raw_text: "brufen 10 patte" }]);
  });

  it("only out-of-stock item with no substitute → cancelled", async () => {
    const { app } = await makeTestApp();
    expect((await say(app, AHMED, "brufen 10 patte"))[0]).toMatch(/stock mein nahi[\s\S]*talab note/);
    expect((await latestOrder(app)).status).toBe("cancelled");
  });
});

describe("whatsapp: Rx-only and pharmacist approval", () => {
  it("Rx-only text order asks for a nuskha, waits for the pharmacist, then bills", async () => {
    const { app, ctx } = await makeTestApp();
    const r = (await say(app, AHMED, "norvasc ka 1 dabba"))[0]!;
    expect(r).toMatch(/Norvasc 5 ke liye doctor ka nuskha zaroori hai/);
    expect(r).not.toMatch(/Rs/);
    let o = await latestOrder(app);
    expect(o.status).toBe("needs_review");
    expect(o.lines[0]).toMatchObject({ brandName: "Norvasc 5", rxOnly: true, qtyUnits: 20, approved: false, unitPrice: null });

    // Photo goes onto the same order.
    const img = await post(app, "/api/whatsapp/simulate", { from: AHMED, imageBase64: "aGVsbG8=", mediaType: "image/jpeg" });
    expect(img.json().replies[0]).toMatch(/Nuskha mil gaya/);
    o = await latestOrder(app);
    expect(o.rxImageUrl).toBe("data:image/jpeg;base64,aGVsbG8=");
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM orders").get()).toEqual({ n: 1 });

    // Cashier can't approve; pharmacist can't approve before the Rx line is approved.
    expect((await post(app, `/api/whatsapp/orders/${o.id}/approve`, { pharmacistId: 3 })).statusCode).toBe(403);
    const early = await post(app, `/api/whatsapp/orders/${o.id}/approve`, { pharmacistId: 2 });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toMatch(/Rx-only/);
    expect(ctx.messaging.outbox.some((m) => /Rs/.test(m.text))).toBe(false);

    await post(app, `/api/whatsapp/orders/${o.id}/lines/${o.lines[0].id}`, { approved: true });
    const ok = await post(app, `/api/whatsapp/orders/${o.id}/approve`, { pharmacistId: 2 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().order.status).toBe("priced_sent");
    expect(ok.json().order.reviewedBy).toBe(2);
    expect(ok.json().replies[0]).toContain("• 1 dabba × Norvasc 5 — Rs 700");

    await say(app, AHMED, "2");
    await say(app, AHMED, "cash");
    const f = await post(app, `/api/whatsapp/orders/${o.id}/fulfil`, {});
    expect(f.statusCode).toBe(200);
    expect(f.json().total).toBe(70000);
    const sale = ctx.db.prepare("SELECT channel, order_id, staff_id, payment_method FROM sale WHERE id = ?").get(f.json().saleId);
    expect(sale).toEqual({ channel: "whatsapp", order_id: o.id, staff_id: 2, payment_method: "cash" });
    expect((await latestOrder(app)).status).toBe("fulfilled");
    expect(f.json().replies[0]).toMatch(/mukammal/);
  });

  it("unmapped lines block approval until mapped or removed", async () => {
    const { app, ctx } = await makeTestApp();
    const r = (await say(app, AHMED, "xyzocin 2 patte"))[0]!;
    expect(r).toMatch(/pharmacist aap ka order check/);
    const o = await latestOrder(app);
    expect(o.lines[0]).toMatchObject({ medicineId: null, state: "unmapped" });
    expect((await post(app, `/api/whatsapp/orders/${o.id}/approve`, { pharmacistId: 2 })).json().error).toMatch(/no medicine/);
    const edited = (await post(app, `/api/whatsapp/orders/${o.id}/lines/${o.lines[0].id}`, { medicineId: medId(ctx, "risek"), qtyUnits: 14 })).json();
    expect(edited.lines[0]).toMatchObject({ brandName: "Risek 20", qtyUnits: 14, approved: false });
    const ok = await post(app, `/api/whatsapp/orders/${o.id}/approve`, { pharmacistId: 1 }); // owner
    expect(ok.statusCode).toBe(200);
    expect(ok.json().replies[0]).toContain("• 2 patte × Risek 20 — Rs 280"); // echoes "2 strip"
  });

  it("ambiguous salt names stay unmapped with candidates", async () => {
    const { app } = await makeTestApp();
    await say(app, AHMED, "amlodipine 1 patta");
    const o = await latestOrder(app);
    expect(o.status).toBe("needs_review");
    expect(o.lines[0].note).toMatch(/maybe: .*Amlopin 5.*Norvasc 5|maybe: .*Norvasc 5.*Amlopin 5/);
  });

  it("line edits: add, remove, and edits only before the bill", async () => {
    const { app, ctx } = await makeTestApp();
    await say(app, AHMED, "xyzocin 2 patte");
    const o = await latestOrder(app);
    const add = await post(app, `/api/whatsapp/orders/${o.id}/lines`, { medicineId: medId(ctx, "calpol"), qtyUnits: 10 });
    expect(add.statusCode).toBe(201);
    await post(app, `/api/whatsapp/orders/${o.id}/lines/${o.lines[0].id}`, { remove: true });
    const ok = await post(app, `/api/whatsapp/orders/${o.id}/approve`, { pharmacistId: 2 });
    expect(ok.json().order.total).toBe(2200);
    expect((await post(app, `/api/whatsapp/orders/${o.id}/lines/${o.lines[0].id}`, { qtyUnits: 5 })).statusCode).toBe(409);
    expect((await post(app, `/api/whatsapp/orders/${o.id}/approve`, { pharmacistId: 2 })).statusCode).toBe(409);
  });

  it("fulfil needs an approved order and a payment method", async () => {
    const { app } = await makeTestApp();
    await say(app, AHMED, "norvasc ka 1 dabba");
    const o = await latestOrder(app);
    expect((await post(app, `/api/whatsapp/orders/${o.id}/fulfil`, { paymentMethod: "cash" })).statusCode).toBe(409);
    await say(app, AYESHA, "panadol 1 strip");
    const p = await latestOrder(app);
    expect((await post(app, `/api/whatsapp/orders/${p.id}/fulfil`, {})).json().error).toMatch(/paymentMethod/);
    const f = await post(app, `/api/whatsapp/orders/${p.id}/fulfil`, { paymentMethod: "cash" });
    expect(f.statusCode).toBe(200);
    expect(f.json().total).toBe(2500);
  });

  it("cancel endpoint notifies the customer", async () => {
    const { app, ctx } = await makeTestApp();
    await say(app, AHMED, "norvasc ka 1 dabba");
    const o = await latestOrder(app);
    const r = await post(app, `/api/whatsapp/orders/${o.id}/cancel`, {});
    expect(r.json().status).toBe("cancelled");
    expect(ctx.messaging.outbox.at(-1)!.text).toMatch(/cancel kar diya/);
  });
});

describe("whatsapp: refill replies", () => {
  function sentReminder(ctx: Awaited<ReturnType<typeof makeTestApp>>["ctx"], customerId: number, medicineQ: string, qty = 30) {
    const mid = medId(ctx, medicineQ);
    const plan = Number(ctx.db.prepare(`INSERT INTO refill_plan (customer_id, medicine_id, dose_per_day, last_qty_units, last_purchase_date, run_out_date)
      VALUES (?, ?, 1, ?, '2026-12-01', '2027-01-01')`).run(customerId, mid, qty).lastInsertRowid);
    const rem = Number(ctx.db.prepare(`INSERT INTO reminder (refill_plan_id, due_date, offset_days, status, message_text, sent_at)
      VALUES (?, '2026-12-29', 3, 'sent', 'reminder', '2026-12-29T04:00:00Z')`).run(plan).lastInsertRowid);
    return { plan, rem, mid };
  }

  it("haan on an OTC refill → bill straight away; fulfil marks the reminder converted and re-dates the plan", async () => {
    const { app, ctx } = await makeTestApp();
    const { rem, plan } = sentReminder(ctx, 1, "loprin", 30);
    const bill = (await say(app, AHMED, "Haan ji"))[0]!;
    expect(bill).toContain("• 1 dabba × Loprin 75 — Rs 36");
    const o = await latestOrder(app);
    expect(o).toMatchObject({ source: "refill_reply", status: "priced_sent", reminderId: rem });
    expect(ctx.db.prepare("SELECT status FROM reminder WHERE id = ?").get(rem)).toEqual({ status: "replied" });
    await say(app, AHMED, "pickup");
    await say(app, AHMED, "cash");
    const f = await post(app, `/api/whatsapp/orders/${o.id}/fulfil`, {});
    expect(f.statusCode).toBe(200);
    expect(ctx.db.prepare("SELECT status, converted_sale_id FROM reminder WHERE id = ?").get(rem))
      .toEqual({ status: "converted", converted_sale_id: f.json().saleId });
    // 30 tablets bought 2026-12-29 at 1/day, plan still had 3 days left → 2027-01-31
    expect(ctx.db.prepare("SELECT run_out_date FROM refill_plan WHERE id = ?").get(plan)).toEqual({ run_out_date: "2027-01-31" });
  });

  it("Rx-only refill goes to needs_review", async () => {
    const { app, ctx } = await makeTestApp();
    sentReminder(ctx, 1, "norvasc", 30);
    const r = (await say(app, AHMED, "haan"))[0]!;
    expect(r).toMatch(/refill order bana diya gaya/);
    expect(r).not.toMatch(/Rs/);
    const o = await latestOrder(app);
    expect(o).toMatchObject({ source: "refill_reply", status: "needs_review" });
    expect(o.lines[0]).toMatchObject({ brandName: "Norvasc 5", qtyUnits: 30, approved: false });
  });

  it("nahi marks the reminder replied without an order", async () => {
    const { app, ctx } = await makeTestApp();
    const { rem } = sentReminder(ctx, 1, "loprin");
    expect((await say(app, AHMED, "nahi"))[0]).toMatch(/Theek hai, shukriya/);
    expect(ctx.db.prepare("SELECT status FROM reminder WHERE id = ?").get(rem)).toEqual({ status: "replied" });
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM orders").get()).toEqual({ n: 0 });
  });

  it("haan with no reminder and no open order is not an order", async () => {
    const { app, ctx } = await makeTestApp();
    expect((await say(app, AHMED, "haan"))[0]).toMatch(/samajh nahi aaya/);
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM orders").get()).toEqual({ n: 0 });
  });

  it("STOP opts out (consent ledger) and START opts back in", async () => {
    const { app, ctx } = await makeTestApp();
    const { rem } = sentReminder(ctx, 1, "loprin");
    expect(hasConsent(ctx, 1, "refill_reminders")).toBe(true);
    expect((await say(app, AHMED, "STOP"))[0]).toMatch(/reminder nahi bheje jayenge/);
    expect(hasConsent(ctx, 1, "refill_reminders")).toBe(false);
    const ev = ctx.db.prepare("SELECT granted, source FROM consent_event WHERE customer_id = 1 AND purpose = 'refill_reminders' ORDER BY id DESC LIMIT 1").get();
    expect(ev).toEqual({ granted: 0, source: "whatsapp_stop" });
    expect(ctx.db.prepare("SELECT status FROM reminder WHERE id = ?").get(rem)).toEqual({ status: "replied" });
    expect((await say(app, FATIMA, "بند"))[0]).toMatch(/یاد دہانی نہیں/);
    expect((await say(app, AHMED, "start"))[0]).toMatch(/dobara shuru/);
    expect(hasConsent(ctx, 1, "refill_reminders")).toBe(true);
  });
});

describe("whatsapp: conversations and order lists", () => {
  it("lists conversations and messages by phone", async () => {
    const { app } = await makeTestApp();
    await say(app, AHMED, "salam");
    await say(app, AYESHA, "hello");
    const list = (await app.inject({ method: "GET", url: "/api/whatsapp/conversations" })).json();
    expect(list.map((c: { phone: string }) => c.phone)).toEqual([AYESHA, AHMED]);
    expect(list[0]).toMatchObject({ customerName: "Ayesha Malik", messages: 2, lastDirection: "out" });
    const conv = (await app.inject({ method: "GET", url: "/api/whatsapp/conversations/03001234567" })).json();
    expect(conv.phone).toBe(AHMED);
    expect(conv.messages.map((m: { direction: string; body: string }) => m.direction)).toEqual(["in", "out"]);
    expect(conv.messages[0].body).toBe("salam");
  });

  it("filters orders by status and 404s unknown orders", async () => {
    const { app } = await makeTestApp();
    await say(app, AHMED, "norvasc ka 1 dabba");
    await say(app, AYESHA, "panadol 1 strip");
    const review = (await app.inject({ method: "GET", url: "/api/whatsapp/orders?status=needs_review" })).json();
    expect(review).toHaveLength(1);
    expect(review[0]).toMatchObject({ customerName: "Ahmed Raza", lineCount: 1, hasRx: false });
    expect((await app.inject({ method: "GET", url: "/api/whatsapp/orders?status=priced_sent" })).json()).toHaveLength(1);
    expect((await app.inject({ method: "GET", url: "/api/whatsapp/orders?status=bogus" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/whatsapp/orders/999" })).statusCode).toBe(404);
  });
});

describe("whatsapp: bill echoes the customer's unit", () => {
  it('"Brufen 400 teen patte" is billed as 3 patte, not 1 dabba; "1 dabba" stays a box', async () => {
    const { app } = await makeTestApp();
    const bill = (await say(app, "+923001112222", "Brufen 400 teen patte")).join("\n");
    expect(bill).toContain("• 3 patte × Brufen 400 — Rs 270");
    const box = (await say(app, "+923001113333", "Brufen 400 ka 1 dabba")).join("\n");
    expect(box).toContain("• 1 dabba × Brufen 400 — Rs 270");
  });
});
