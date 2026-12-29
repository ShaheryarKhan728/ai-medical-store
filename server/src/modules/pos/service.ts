import { z } from "zod";
import type { AppContext } from "../../context.js";
import type { DB } from "../../db/db.js";
import { tx } from "../../db/db.js";
import { HttpError, badRequest, notFound } from "../../lib/errors.js";
import { todayPK } from "../../lib/dates.js";
import { formatPKR } from "../../lib/money.js";
import { clickToChatLink } from "../../lib/messaging.js";
import { normalizePKPhone } from "../../lib/phone.js";
import { deductStock, getMedicine, pickFefo, toUnits, type MedicineRow } from "../inventory/service.js";
import { markConverted, upsertPlanFromSale } from "../refills/service.js";
import { findCustomerByPhone, hasConsent, recordConsent, upsertCustomer } from "../core.js";

// ---------------------------------------------------------------------------------------------
// Shared types & helpers
// ---------------------------------------------------------------------------------------------

export type Language = "roman_ur" | "ur" | "en";
export type PaymentMethod = "cash" | "card" | "jazzcash" | "easypaisa" | "khata";
export type Channel = "counter" | "whatsapp" | "refill";

export interface StoreRow {
  id: number; name: string; phone: string; licence_no: string | null; pharmacist_name: string | null;
  address: string | null; default_language: Language;
  /** Columns added by M3; undefined on databases created before them. */
  jazzcash_number?: string | null; easypaisa_number?: string | null;
}

interface CustomerRow { id: number; name: string; phone: string; language: Language; address: string | null }

export function getStore(ctx: AppContext): StoreRow {
  const s = ctx.db.prepare("SELECT * FROM store WHERE id = 1").get() as StoreRow | undefined;
  if (!s) throw notFound("store settings");
  return s;
}

function getCustomer(ctx: AppContext, id: number): CustomerRow | undefined {
  return ctx.db.prepare("SELECT id, name, phone, language, address FROM customer WHERE id = ?").get(id) as CustomerRow | undefined;
}

function requireCustomer(ctx: AppContext, id: number): CustomerRow {
  const c = getCustomer(ctx, id);
  if (!c) throw notFound(`customer ${id}`);
  return c;
}

/**
 * Run fn atomically. Joins a caller's open transaction through a savepoint (so the WhatsApp
 * module can wrap createSale in its own transaction), otherwise opens a new one.
 */
function atomic<T>(db: DB, fn: () => T): T {
  if (!db.isTransaction) return tx(db, fn);
  db.exec("SAVEPOINT pos_atomic");
  try {
    const out = fn();
    db.exec("RELEASE pos_atomic");
    return out;
  } catch (e) {
    db.exec("ROLLBACK TO pos_atomic");
    db.exec("RELEASE pos_atomic");
    throw e;
  }
}

/** True if any refill_reminders consent decision (yes or no) was ever recorded for the customer. */
function hasConsentRecord(ctx: AppContext, customerId: number, purpose: "refill_reminders" | "khata_reminders"): boolean {
  return !!ctx.db.prepare("SELECT 1 FROM consent_event WHERE customer_id = ? AND purpose = ? LIMIT 1").get(customerId, purpose);
}

const PAYMENT_LABEL: Record<PaymentMethod, string> = {
  cash: "Cash", card: "Card", jazzcash: "JazzCash", easypaisa: "Easypaisa", khata: "Khata (udhaar)",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Human quantity for a receipt: "3 strips", "2 strips + 5 units", "1 box", "12 units".
 * Whole boxes are shown as boxes only when the box holds more than one strip.
 */
export function describeQty(m: Pick<MedicineRow, "units_per_strip" | "strips_per_box">, qtyUnits: number): string {
  const ups = m.units_per_strip;
  if (ups <= 1) {
    const perBox = m.strips_per_box;
    if (perBox > 1 && qtyUnits % perBox === 0) return plural(qtyUnits / perBox, "box", "boxes");
    return plural(qtyUnits, "unit", "units");
  }
  const perBox = ups * m.strips_per_box;
  if (m.strips_per_box > 1 && qtyUnits % perBox === 0) return plural(qtyUnits / perBox, "box", "boxes");
  const strips = Math.floor(qtyUnits / ups);
  const rest = qtyUnits % ups;
  const parts: string[] = [];
  if (strips) parts.push(plural(strips, "strip", "strips"));
  if (rest) parts.push(plural(rest, "unit", "units"));
  return parts.join(" + ");
}

/** "+923035550000" → "0303 5550000" (how Pakistanis write wallet numbers). */
export function localPhone(e164: string): string {
  const d = e164.replace(/\D/g, "");
  if (/^923\d{9}$/.test(d)) return `0${d.slice(2, 5)} ${d.slice(5)}`;
  return e164;
}

// ---------------------------------------------------------------------------------------------
// Sales
// ---------------------------------------------------------------------------------------------

export const saleInput = z.object({
  customerId: z.number().int().optional(),
  /** Counter buyer by phone (any Pakistani format). Created if new (customerName required then). */
  customerPhone: z.string().min(1).optional(),
  customerName: z.string().min(1).optional(),
  customerLanguage: z.enum(["roman_ur", "ur", "en"]).optional(),
  /** Counter consent to refill reminders. Only applied when the customer has no prior consent record. */
  refillConsent: z.boolean().optional(),
  paymentMethod: z.enum(["cash", "card", "jazzcash", "easypaisa", "khata"]),
  channel: z.enum(["counter", "whatsapp", "refill"]).default("counter"),
  discount: z.number().int().min(0).default(0),
  pharmacistId: z.number().int().optional(),
  staffId: z.number().int().optional(),
  orderId: z.number().int().optional(),
  reminderId: z.number().int().optional(),
  lines: z.array(z.object({
    medicineId: z.number().int(),
    qty: z.number().int().positive(),
    unit: z.enum(["unit", "strip", "box"]).default("unit"),
    dosePerDay: z.number().positive().optional(),
    conditionTag: z.string().optional(),
  })).min(1),
});
export type SaleInput = z.input<typeof saleInput>;

export interface SaleResult {
  saleId: number; total: number; subtotal: number; discount: number;
  customerId: number | null;
  lines: { medicineId: number; brandName: string; qtyUnits: number; qtyText: string; unitPrice: number; lineTotal: number }[];
  refillPlans: { medicineId: number; runOutDate: string }[];
  /** Medicines with dosePerDay that were NOT enrolled because the customer has no refill consent. */
  refillSkipped: number[];
  receiptText: string;
  /** wa.me click-to-chat link with the receipt, when the sale has a customer. */
  receiptLink: string | null;
}

/** Resolve customerId / customerPhone(+customerName) to a customer id (creates a new customer if needed). */
function resolveCustomer(ctx: AppContext, s: z.output<typeof saleInput>): number | null {
  if (s.customerId !== undefined) {
    requireCustomer(ctx, s.customerId);
    return s.customerId;
  }
  if (!s.customerPhone) return null;
  if (!normalizePKPhone(s.customerPhone)) throw badRequest(`invalid Pakistani mobile number: ${s.customerPhone}`);
  const existing = findCustomerByPhone(ctx, s.customerPhone);
  if (existing) {
    if ((s.customerName && s.customerName !== existing.name) || (s.customerLanguage && s.customerLanguage !== existing.language)) {
      upsertCustomer(ctx, { name: s.customerName ?? existing.name, phone: existing.phone, language: s.customerLanguage ?? existing.language });
    }
    return existing.id;
  }
  if (!s.customerName) throw badRequest("customerName is required for a new customer");
  return upsertCustomer(ctx, { name: s.customerName, phone: s.customerPhone, language: s.customerLanguage ?? "roman_ur" }).id;
}

function requirePharmacist(ctx: AppContext, pharmacistId: number | undefined, brandName: string): void {
  if (pharmacistId === undefined) throw badRequest(`${brandName} is Rx-only: a pharmacist must approve`);
  const st = ctx.db.prepare("SELECT role FROM staff WHERE id = ?").get(pharmacistId) as { role: string } | undefined;
  if (st?.role !== "pharmacist") throw badRequest(`${brandName} is Rx-only: staff ${pharmacistId} is not a pharmacist`);
}

/**
 * Core sale: customer resolution, Rx gating, FEFO stock deduction, khata debit, refill enrolment,
 * receipt. All-or-nothing (joins a caller's transaction if one is open).
 */
export function createSale(ctx: AppContext, input: SaleInput): SaleResult {
  const s = saleInput.parse(input);
  if (s.paymentMethod === "khata" && s.customerId === undefined && !s.customerPhone) throw badRequest("khata sale needs a customer");
  const saleDate = todayPK(ctx.now());
  const nowIso = ctx.now().toISOString();
  return atomic(ctx.db, () => {
    const customerId = resolveCustomer(ctx, s);
    if (s.staffId !== undefined && !ctx.db.prepare("SELECT 1 FROM staff WHERE id = ?").get(s.staffId)) throw notFound(`staff ${s.staffId}`);
    const priced = s.lines.map((l) => {
      const m = getMedicine(ctx, l.medicineId);
      if (!m) throw notFound(`medicine ${l.medicineId}`);
      if (m.rx_only) requirePharmacist(ctx, s.pharmacistId, m.brand_name);
      const qtyUnits = toUnits(m, l.qty, l.unit);
      return { l, m, qtyUnits, lineTotal: qtyUnits * m.retail_price_per_unit };
    });
    const subtotal = priced.reduce((a, p) => a + p.lineTotal, 0);
    const discount = Math.min(s.discount, subtotal);
    const total = subtotal - discount;
    const saleId = Number(ctx.db.prepare(`INSERT INTO sale (customer_id, channel, subtotal, discount, total, payment_method,
      staff_id, order_id, sale_date, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(customerId, s.channel, subtotal, discount, total, s.paymentMethod, s.staffId ?? s.pharmacistId ?? null,
        s.orderId ?? null, saleDate, nowIso).lastInsertRowid);
    const lineSt = ctx.db.prepare("INSERT INTO sale_line (sale_id, medicine_id, batch_id, qty_units, unit_price, line_total) VALUES (?,?,?,?,?,?)");
    // Pick + deduct line by line so two lines of the same medicine see already-reduced stock.
    for (const p of priced) {
      const picks = pickFefo(ctx, p.m.id, p.qtyUnits);
      deductStock(ctx, picks);
      for (const pk of picks) lineSt.run(saleId, p.m.id, pk.batchId, pk.qtyUnits, p.m.retail_price_per_unit, pk.qtyUnits * p.m.retail_price_per_unit);
    }
    if (s.paymentMethod === "khata" && total > 0) {
      ctx.db.prepare("INSERT INTO khata_entry (customer_id, kind, amount, sale_id, note, created_at) VALUES (?, 'debit', ?, ?, ?, ?)")
        .run(customerId!, total, saleId, `Bill #${saleId}`, nowIso);
    }
    const refillPlans: SaleResult["refillPlans"] = [];
    const refillSkipped: number[] = [];
    const chronic = priced.filter((p) => p.l.dosePerDay);
    if (customerId !== null && chronic.length) {
      if (s.refillConsent === true && !hasConsentRecord(ctx, customerId, "refill_reminders")) {
        recordConsent(ctx, customerId, "refill_reminders", true, "counter");
      }
      const consent = hasConsent(ctx, customerId, "refill_reminders");
      for (const p of chronic) {
        if (!consent) { refillSkipped.push(p.m.id); continue; }
        const plan = upsertPlanFromSale(ctx, { customerId, medicineId: p.m.id, qtyUnits: p.qtyUnits,
          dosePerDay: p.l.dosePerDay!, saleId, saleDate, conditionTag: p.l.conditionTag });
        refillPlans.push({ medicineId: p.m.id, runOutDate: plan.runOutDate });
      }
    }
    if (s.reminderId) markConverted(ctx, s.reminderId, saleId);
    const receipt = renderReceipt(ctx, saleId);
    return {
      saleId, total, subtotal, discount, customerId, refillPlans, refillSkipped,
      receiptText: receipt.text, receiptLink: receipt.link,
      lines: priced.map((p) => ({ medicineId: p.m.id, brandName: p.m.brand_name, qtyUnits: p.qtyUnits,
        qtyText: describeQty(p.m, p.qtyUnits), unitPrice: p.m.retail_price_per_unit, lineTotal: p.lineTotal })),
    };
  });
}

interface SaleRow {
  id: number; customer_id: number | null; channel: Channel; subtotal: number; discount: number; total: number;
  payment_method: PaymentMethod; staff_id: number | null; order_id: number | null; sale_date: string; created_at: string;
}

/** Sale lines grouped per medicine (a line split over two batches shows once). */
function groupedLines(ctx: AppContext, saleId: number) {
  const rows = ctx.db.prepare(`SELECT sl.medicine_id, m.brand_name, m.units_per_strip, m.strips_per_box,
      SUM(sl.qty_units) AS qty_units, sl.unit_price, SUM(sl.line_total) AS line_total
    FROM sale_line sl JOIN medicine m ON m.id = sl.medicine_id WHERE sl.sale_id = ?
    GROUP BY sl.medicine_id, sl.unit_price ORDER BY MIN(sl.id)`).all(saleId) as unknown as {
      medicine_id: number; brand_name: string; units_per_strip: number; strips_per_box: number;
      qty_units: number; unit_price: number; line_total: number }[];
  return rows.map((r) => ({ medicineId: r.medicine_id, brandName: r.brand_name, qtyUnits: r.qty_units,
    qtyText: describeQty(r, r.qty_units), unitPrice: r.unit_price, lineTotal: r.line_total }));
}

/** Receipt text for WhatsApp / print, and a wa.me link when the sale has a customer. */
export function renderReceipt(ctx: AppContext, saleId: number): { text: string; link: string | null } {
  const sale = ctx.db.prepare("SELECT * FROM sale WHERE id = ?").get(saleId) as SaleRow | undefined;
  if (!sale) throw notFound(`sale ${saleId}`);
  const store = getStore(ctx);
  const customer = sale.customer_id !== null ? getCustomer(ctx, sale.customer_id) : undefined;
  const out: string[] = [store.name];
  if (store.address) out.push(store.address);
  if (store.licence_no) out.push(`Licence No: ${store.licence_no}`);
  if (store.pharmacist_name) out.push(`Pharmacist: ${store.pharmacist_name}`);
  out.push(`Bill #${sale.id} · ${sale.sale_date}`);
  if (customer) out.push(`Customer: ${customer.name}`);
  out.push("------------------------------");
  for (const l of groupedLines(ctx, saleId)) out.push(`${l.brandName} × ${l.qtyText} — ${formatPKR(l.lineTotal)}`);
  out.push("------------------------------");
  if (sale.discount > 0) {
    out.push(`Subtotal: ${formatPKR(sale.subtotal)}`);
    out.push(`Discount: -${formatPKR(sale.discount)}`);
  }
  out.push(`Total: ${formatPKR(sale.total)}`);
  out.push(`Payment: ${PAYMENT_LABEL[sale.payment_method]}`);
  out.push("Shukriya! / Thank you");
  const text = out.join("\n");
  return { text, link: customer ? clickToChatLink(customer.phone, text) : null };
}

export function listSales(ctx: AppContext, date?: string) {
  const d = date ?? todayPK(ctx.now());
  const rows = ctx.db.prepare(`SELECT s.*, c.name AS customer_name, c.phone AS customer_phone,
      (SELECT COUNT(DISTINCT medicine_id) FROM sale_line WHERE sale_id = s.id) AS line_count
    FROM sale s LEFT JOIN customer c ON c.id = s.customer_id WHERE s.sale_date = ? ORDER BY s.id`).all(d) as unknown as
    (SaleRow & { customer_name: string | null; customer_phone: string | null; line_count: number })[];
  const sales = rows.map((r) => ({
    saleId: r.id, createdAt: r.created_at, channel: r.channel, customerId: r.customer_id, customerName: r.customer_name,
    customerPhone: r.customer_phone, lineCount: r.line_count, subtotal: r.subtotal, discount: r.discount, total: r.total,
    paymentMethod: r.payment_method,
  }));
  return { date: d, count: sales.length, total: sales.reduce((a, s) => a + s.total, 0), sales };
}

export function getSale(ctx: AppContext, saleId: number) {
  const sale = ctx.db.prepare("SELECT * FROM sale WHERE id = ?").get(saleId) as SaleRow | undefined;
  if (!sale) throw notFound(`sale ${saleId}`);
  const customer = sale.customer_id !== null ? getCustomer(ctx, sale.customer_id) ?? null : null;
  const batches = ctx.db.prepare(`SELECT sl.id, sl.medicine_id, m.brand_name, sl.batch_id, b.batch_no, b.expiry_date,
      sl.qty_units, sl.unit_price, sl.line_total
    FROM sale_line sl JOIN medicine m ON m.id = sl.medicine_id LEFT JOIN batch b ON b.id = sl.batch_id
    WHERE sl.sale_id = ? ORDER BY sl.id`).all(saleId) as unknown as {
      id: number; medicine_id: number; brand_name: string; batch_id: number | null; batch_no: string | null;
      expiry_date: string | null; qty_units: number; unit_price: number; line_total: number }[];
  const receipt = renderReceipt(ctx, saleId);
  return {
    saleId: sale.id, saleDate: sale.sale_date, createdAt: sale.created_at, channel: sale.channel,
    subtotal: sale.subtotal, discount: sale.discount, total: sale.total, paymentMethod: sale.payment_method,
    staffId: sale.staff_id, orderId: sale.order_id, customer,
    lines: groupedLines(ctx, saleId),
    batchLines: batches.map((b) => ({ id: b.id, medicineId: b.medicine_id, brandName: b.brand_name, batchId: b.batch_id,
      batchNo: b.batch_no, expiryDate: b.expiry_date, qtyUnits: b.qty_units, unitPrice: b.unit_price, lineTotal: b.line_total })),
    receiptText: receipt.text, receiptLink: receipt.link,
  };
}

/** Sales totals by channel over an inclusive Asia/Karachi date range (for the reports module). */
export function salesSummary(ctx: AppContext, from: string, to: string): {
  byChannel: Record<Channel, number>; total: number; count: number;
} {
  const rows = ctx.db.prepare(`SELECT channel, COALESCE(SUM(total),0) AS total, COUNT(*) AS n FROM sale
    WHERE sale_date BETWEEN ? AND ? GROUP BY channel`).all(from, to) as unknown as { channel: Channel; total: number; n: number }[];
  const byChannel: Record<Channel, number> = { counter: 0, whatsapp: 0, refill: 0 };
  let total = 0, count = 0;
  for (const r of rows) { byChannel[r.channel] = r.total; total += r.total; count += r.n; }
  return { byChannel, total, count };
}

// ---------------------------------------------------------------------------------------------
// Khata (customer credit ledger)
// ---------------------------------------------------------------------------------------------

/** Outstanding balance in paisa: debits − credits. */
export function khataBalance(ctx: AppContext, customerId: number): number {
  const r = ctx.db.prepare(`SELECT COALESCE(SUM(CASE kind WHEN 'debit' THEN amount ELSE -amount END),0) AS b
    FROM khata_entry WHERE customer_id = ?`).get(customerId) as { b: number };
  return r.b;
}

/** Customers who owe money, largest balance first. */
export function khataOutstanding(ctx: AppContext) {
  const rows = ctx.db.prepare(`SELECT c.id, c.name, c.phone, c.language,
      SUM(CASE k.kind WHEN 'debit' THEN k.amount ELSE -k.amount END) AS balance, MAX(k.created_at) AS last_entry_at
    FROM khata_entry k JOIN customer c ON c.id = k.customer_id
    GROUP BY c.id HAVING balance > 0 ORDER BY balance DESC, c.name`).all() as unknown as
    { id: number; name: string; phone: string; language: Language; balance: number; last_entry_at: string }[];
  const customers = rows.map((r) => ({ customerId: r.id, name: r.name, phone: r.phone, language: r.language,
    balance: r.balance, lastEntryAt: r.last_entry_at }));
  return { total: customers.reduce((a, c) => a + c.balance, 0), customers };
}

/** Total khata outstanding across customers, in paisa (for the reports module). */
export function khataOutstandingTotal(ctx: AppContext): number {
  return khataOutstanding(ctx).total;
}

/** Ledger, oldest first, with a running balance after each entry. */
export function khataLedger(ctx: AppContext, customerId: number) {
  const customer = requireCustomer(ctx, customerId);
  const rows = ctx.db.prepare(`SELECT id, kind, amount, sale_id, method, note, created_at FROM khata_entry
    WHERE customer_id = ? ORDER BY created_at, id`).all(customerId) as unknown as
    { id: number; kind: "debit" | "credit"; amount: number; sale_id: number | null; method: string | null; note: string | null; created_at: string }[];
  let running = 0;
  const entries = rows.map((r) => {
    running += r.kind === "debit" ? r.amount : -r.amount;
    return { id: r.id, kind: r.kind, amount: r.amount, saleId: r.sale_id, method: r.method, note: r.note,
      createdAt: r.created_at, balance: running };
  });
  return { customer, balance: running, entries };
}

export const khataPaymentInput = z.object({
  amount: z.number().int().positive(),
  method: z.enum(["cash", "card", "jazzcash", "easypaisa"]),
  note: z.string().max(200).optional(),
});

/** Record a khata payment (credit). Rejects paying more than is owed. */
export function recordKhataPayment(ctx: AppContext, customerId: number, input: z.input<typeof khataPaymentInput>):
  { entryId: number; balance: number } {
  const p = khataPaymentInput.parse(input);
  return atomic(ctx.db, () => {
    requireCustomer(ctx, customerId);
    const balance = khataBalance(ctx, customerId);
    if (balance <= 0) throw badRequest("customer has no outstanding khata balance");
    if (p.amount > balance) throw badRequest(`payment ${formatPKR(p.amount)} is more than the outstanding ${formatPKR(balance)}`);
    const entryId = Number(ctx.db.prepare(`INSERT INTO khata_entry (customer_id, kind, amount, method, note, created_at)
      VALUES (?, 'credit', ?, ?, ?, ?)`).run(customerId, p.amount, p.method, p.note ?? null, ctx.now().toISOString()).lastInsertRowid);
    return { entryId, balance: balance - p.amount };
  });
}

/** Payment note listing the store's mobile wallets, in the customer's language. Empty if none set. */
export function walletNote(lang: Language, store: Pick<StoreRow, "name" | "jazzcash_number" | "easypaisa_number">): string {
  const jc = store.jazzcash_number ? localPhone(store.jazzcash_number) : null;
  const ep = store.easypaisa_number ? localPhone(store.easypaisa_number) : null;
  if (!jc && !ep) return "";
  if (lang === "ur") {
    const parts = [jc && `جاز کیش: ${jc}`, ep && `ایزی پیسہ: ${ep}`].filter(Boolean).join("، ");
    return `${parts} (${store.name}) پر ادائیگی کر سکتے ہیں۔`;
  }
  const parts = [jc && `JazzCash: ${jc}`, ep && `Easypaisa: ${ep}`].filter(Boolean).join(", ");
  if (lang === "en") return `You can pay by ${parts} (${store.name}).`;
  return `Aap ${parts} (${store.name}) par bhi ada kar sakte hain.`;
}

/** Khata reminder text. Never names medicines; only the amount due. */
export function renderKhataReminder(lang: Language, name: string, amountDue: number,
  store: Pick<StoreRow, "name" | "jazzcash_number" | "easypaisa_number">): string {
  const amt = formatPKR(amountDue);
  const note = walletNote(lang, store);
  const join = (...xs: string[]) => xs.filter(Boolean).join(" ");
  if (lang === "ur") {
    return join(`${name} جی، ${store.name} کی طرف سے سلام۔`, `آپ کے کھاتے میں ${amt} باقی ہیں۔`,
      "براہ مہربانی جلد ادائیگی کر دیں۔", note, "شکریہ!");
  }
  if (lang === "en") {
    return join(`Dear ${name}, greetings from ${store.name}.`, `Your khata balance due is ${amt}.`,
      "Please clear it at your earliest convenience.", note, "Thank you!");
  }
  return join(`${name} ji, ${store.name} se salam.`, `Aap ke khata mein ${amt} baqi hain.`,
    "Meherbani kar ke jald ada kar dein.", note, "Shukriya!");
}

/**
 * Khata reminder for a customer: text in their language with the amount due and wallet note.
 * `consent` is false when the customer has not agreed to khata reminders; text is still returned
 * so staff can decide (e.g. say it in person), but the UI should not send it on WhatsApp.
 */
export function khataReminder(ctx: AppContext, customerId: number) {
  const customer = requireCustomer(ctx, customerId);
  const balance = khataBalance(ctx, customerId);
  if (balance <= 0) throw new HttpError(409, "customer has no outstanding khata balance");
  const store = getStore(ctx);
  const text = renderKhataReminder(customer.language, customer.name, balance, store);
  return {
    customerId, language: customer.language, amountDue: balance, text,
    link: clickToChatLink(customer.phone, text),
    consent: hasConsent(ctx, customerId, "khata_reminders"),
  };
}

// ---------------------------------------------------------------------------------------------
// Store payment settings (wallet numbers)
// ---------------------------------------------------------------------------------------------

export const posSettingsInput = z.object({
  jazzcashNumber: z.string().nullable().optional(),
  easypaisaNumber: z.string().nullable().optional(),
});

export function getPosSettings(ctx: AppContext) {
  const s = getStore(ctx);
  return { jazzcashNumber: s.jazzcash_number ?? null, easypaisaNumber: s.easypaisa_number ?? null };
}

export function updatePosSettings(ctx: AppContext, input: z.input<typeof posSettingsInput>) {
  const p = posSettingsInput.parse(input);
  const norm = (v: string | null | undefined, label: string) => {
    if (v === undefined || v === null || v.trim() === "") return v === undefined ? undefined : null;
    const n = normalizePKPhone(v);
    if (!n) throw badRequest(`invalid ${label} number: ${v}`);
    return n;
  };
  const jc = norm(p.jazzcashNumber, "JazzCash");
  const ep = norm(p.easypaisaNumber, "Easypaisa");
  getStore(ctx);
  if (jc !== undefined) ctx.db.prepare("UPDATE store SET jazzcash_number = ? WHERE id = 1").run(jc);
  if (ep !== undefined) ctx.db.prepare("UPDATE store SET easypaisa_number = ? WHERE id = 1").run(ep);
  return getPosSettings(ctx);
}
