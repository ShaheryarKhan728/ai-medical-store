/**
 * WhatsApp conversation flow and order handling (M4).
 *
 * inbound → wa_message → customer (by phone) → route:
 *   STOP / START → consent ledger
 *   open order waiting on the customer → substitute yes/no, pickup/delivery, address, payment → confirmed + OTP
 *   yes / no after a refill reminder → refill draft order
 *   text order → mapped to stock → bill (OTC, in stock) or pharmacist queue (Rx-only / unmapped)
 *   image → prescription reader → pharmacist queue
 *
 * Safety: an order with any Rx-only line is never priced or sent without a pharmacist/owner approving it.
 */
import { randomInt } from "node:crypto";
import type { AppContext } from "../../context.js";
import { HttpError, badRequest, notFound } from "../../lib/errors.js";
import { normalizePKPhone } from "../../lib/phone.js";
import { findCustomerByPhone, recordConsent, upsertCustomer } from "../core.js";
import { findSubstitutes, getMedicine, searchMedicines, stockUnits, toUnits, type MedicineRow } from "../inventory/service.js";
import { createSale } from "../pos/service.js";
import { supportsButtons, type InboundMessage, type MediaFetcher, type ReplyButton } from "./cloudApi.js";
import { T, describeQty, displayName, type BillLine } from "./messages.js";
import {
  classify, detectLanguage, dosePerDayFrom, extractAddress, extractChoiceNumber, extractFulfilment, extractPayment,
  type Lang, type ParsedLine, type PaymentChoice, type QtyUnit,
} from "./nlu.js";
import { isRxMediaType, type RxImage, type RxResult } from "./rx.js";
// Swap for the refills module's `handleRefillReply` once feature/refill-reminders is merged.
import { handleRefillReplyLocal as handleRefillReply, planDosePerDay } from "./refillReply.js";

// ---------------------------------------------------------------- rows

export type OrderStatus = "draft" | "needs_review" | "approved" | "priced_sent" | "confirmed" | "fulfilled" | "cancelled";
export interface OrderRow {
  id: number; customer_id: number; source: "whatsapp_text" | "whatsapp_rx" | "refill_reply" | "dashboard";
  status: OrderStatus; fulfilment: "delivery" | "pickup" | null; payment_method: string | null;
  rx_image_url: string | null; ai_raw: string | null; reviewed_by: number | null; reminder_id: number | null;
  total: number; delivery_otp: string | null; created_at: string;
}
export interface LineRow {
  id: number; order_id: number; raw_text: string | null; medicine_id: number | null; qty_units: number | null;
  unit_price: number | null; substitute_for_medicine_id: number | null; approved: number; note: string | null;
}
interface CustomerRow { id: number; name: string; phone: string; language: Lang; address: string | null }

/**
 * Line state is kept in `order_line.note` as a leading code ("substitute_offered: …").
 * Lines in REMOVED_STATES are not part of the order any more.
 */
export type LineState = "unmapped" | "out_of_stock" | "substitute_offered" | "substitute_accepted" | "removed" | "rx";
const REMOVED_STATES = new Set<string>(["out_of_stock", "removed"]);
export const lineState = (note: string | null): string | null => note?.match(/^([a-z_]+)(?::|$)/)?.[1] ?? null;
const isActive = (l: LineRow) => !REMOVED_STATES.has(lineState(l.note) ?? "");
const withState = (state: LineState, detail?: string) => (detail ? `${state}: ${detail}` : state);

// ---------------------------------------------------------------- helpers

const store = (ctx: AppContext) =>
  (ctx.db.prepare("SELECT name, default_language FROM store WHERE id = 1").get() as { name: string; default_language: Lang } | undefined)
  ?? { name: "Medical Store", default_language: "roman_ur" as Lang };

export function getOrder(ctx: AppContext, id: number): OrderRow | undefined {
  return ctx.db.prepare("SELECT * FROM orders WHERE id = ?").get(id) as OrderRow | undefined;
}
export function getLines(ctx: AppContext, orderId: number): LineRow[] {
  return ctx.db.prepare("SELECT * FROM order_line WHERE order_id = ? ORDER BY id").all(orderId) as unknown as LineRow[];
}
const getCustomer = (ctx: AppContext, id: number) =>
  ctx.db.prepare("SELECT * FROM customer WHERE id = ?").get(id) as CustomerRow | undefined;
const setStatus = (ctx: AppContext, orderId: number, status: OrderStatus) =>
  ctx.db.prepare("UPDATE orders SET status = ? WHERE id = ?").run(status, orderId);
const setNote = (ctx: AppContext, lineId: number, note: string | null) =>
  ctx.db.prepare("UPDATE order_line SET note = ? WHERE id = ?").run(note, lineId);

/** Language of the customer's latest message that tells it; else their stored language. */
export function conversationLang(ctx: AppContext, phone: string, fallback: Lang): Lang {
  const rows = ctx.db.prepare(
    "SELECT body FROM wa_message WHERE customer_phone = ? AND direction = 'in' AND body IS NOT NULL ORDER BY id DESC LIMIT 10",
  ).all(phone) as { body: string }[];
  for (const r of rows) {
    const l = detectLanguage(r.body);
    if (l) return l;
  }
  return fallback;
}

function logMessage(ctx: AppContext, m: { phone: string; direction: "in" | "out"; kind?: "text" | "image"; body?: string | null; mediaUrl?: string | null; providerId?: string | null }) {
  ctx.db.prepare("INSERT INTO wa_message (customer_phone, direction, kind, body, media_url, provider_id, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(m.phone, m.direction, m.kind ?? "text", m.body ?? null, m.mediaUrl ?? null, m.providerId ?? null, ctx.now().toISOString());
}

/** Collects what was sent during one inbound message (returned by /simulate). */
class Outbox {
  replies: string[] = [];
  constructor(private ctx: AppContext, private phone: string) {}

  async send(text: string, choice?: { buttons: ReplyButton[]; textOptions: string }) {
    let body = text;
    let res;
    if (choice && supportsButtons(this.ctx.messaging)) {
      res = await this.ctx.messaging.sendButtons(this.phone, text, choice.buttons);
      body = `${text}\n[${choice.buttons.map((b) => b.title).join(" | ")}]`;
    } else {
      if (choice?.textOptions) body = `${text}\n${choice.textOptions}`;
      res = await this.ctx.messaging.send({ to: this.phone, text: body });
    }
    logMessage(this.ctx, { phone: this.phone, direction: "out", body, providerId: res.providerId ?? null });
    this.replies.push(body);
  }
}

// ---------------------------------------------------------------- medicine mapping

export interface MappedMedicine { medicine?: MedicineRow; candidates: string[] }

/**
 * Map a customer's medicine name to one catalogue item. Brand-name matches win; a salt name maps
 * only when exactly one brand has it. Anything ambiguous stays unmapped for the pharmacist.
 */
export function mapMedicine(ctx: AppContext, name: string): MappedMedicine {
  const q = name.trim().toLowerCase();
  if (!q || !/[a-z]/.test(q)) return { candidates: [] };
  const first = q.split(" ")[0]!;
  let results: MedicineRow[] = searchMedicines(ctx, q);
  if (!results.length && first !== q && first.length >= 3) results = searchMedicines(ctx, first);
  if (!results.length && first.length >= 5) {
    // Small typo tolerance: "panadool", "norvask" → brand prefix of 4 letters, only if unique.
    const pre = searchMedicines(ctx, first.slice(0, 4)).filter((m) => m.brand_name.toLowerCase().startsWith(first.slice(0, 4)));
    if (pre.length === 1) results = pre;
  }
  const candidates = results.map((m) => m.brand_name);
  if (!results.length) return { candidates };
  const exact = results.find((m) => m.brand_name.toLowerCase() === q);
  if (exact) return { medicine: exact, candidates };
  const brand = results.filter((m) => {
    const b = m.brand_name.toLowerCase();
    return b.startsWith(q) || q.startsWith(b) || b.split(" ")[0] === first;
  });
  if (brand.length === 1) return { medicine: brand[0], candidates };
  if (brand.length > 1) {
    // "norvasc 5" vs "norvasc 10": use the number the customer wrote, if any.
    const num = q.match(/\d+/)?.[0];
    const byNum = num ? brand.filter((m) => m.brand_name.includes(num)) : [];
    return byNum.length === 1 ? { medicine: byNum[0], candidates } : { candidates };
  }
  return results.length === 1 ? { medicine: results[0], candidates } : { candidates };
}

/** Unit when the customer didn't say: strips for tablets/capsules, single units for everything else. */
const defaultUnit = (m: MedicineRow): QtyUnit => (m.form === "tablet" || m.form === "capsule" ? "strip" : "unit");

// ---------------------------------------------------------------- inbound entry point

export interface HandleOptions { media?: MediaFetcher }

/** Handle one inbound WhatsApp message. Returns the texts sent back. */
export async function handleInbound(ctx: AppContext, msg: InboundMessage, opts: HandleOptions = {}): Promise<{ replies: string[]; customerId?: number }> {
  if (msg.providerId && ctx.db.prepare("SELECT 1 FROM wa_message WHERE provider_id = ? AND direction = 'in'").get(msg.providerId)) {
    return { replies: [] }; // webhook retry
  }
  const phone = normalizePKPhone(msg.from) ?? msg.from;
  const mediaUrl = msg.kind === "image"
    ? (msg.image ? `data:${msg.image.mediaType};base64,${msg.image.base64}` : msg.mediaId ? `wa-media:${msg.mediaId}` : null)
    : null;
  logMessage(ctx, { phone, direction: "in", kind: msg.kind, body: msg.text ?? null, mediaUrl, providerId: msg.providerId ?? null });
  if (!normalizePKPhone(msg.from)) return { replies: [] }; // only Pakistani mobiles are customers

  const st = store(ctx);
  let customer = findCustomerByPhone(ctx, phone) as CustomerRow | undefined;
  if (!customer) {
    const lang = (msg.text && detectLanguage(msg.text)) || st.default_language;
    const { id } = upsertCustomer(ctx, { name: msg.profileName?.trim() || `WhatsApp ${phone}`, phone, language: lang });
    customer = getCustomer(ctx, id)!;
  }
  const lang = conversationLang(ctx, phone, customer.language);
  const out = new Outbox(ctx, phone);

  if (msg.kind === "image") {
    await handleRxImage(ctx, customer, msg, lang, out, opts.media);
    return { replies: out.replies, customerId: customer.id };
  }

  const text = msg.text ?? "";
  const intent = classify(text);

  if (intent.kind === "stop") {
    handleRefillReply(ctx, customer.id, "stop");
    await out.send(T.stop(lang));
  } else if (intent.kind === "start") {
    recordConsent(ctx, customer.id, "refill_reminders", true, "whatsapp_start");
    await out.send(T.start(lang));
  } else if (await handleOpenOrder(ctx, customer, text, intent.kind, lang, out)) {
    // answered a question about an open order
  } else if ((intent.kind === "yes" || intent.kind === "no") && (await handleRefill(ctx, customer, intent.kind, lang, out))) {
    // refill reply
  } else if (intent.kind === "greeting") {
    await out.send(T.welcome(lang, st.name));
  } else if (intent.kind === "order" && (await handleTextOrder(ctx, customer, intent.lines, lang, out))) {
    // order created
  } else if (intent.kind === "address") {
    ctx.db.prepare("UPDATE customer SET address = ? WHERE id = ?").run(intent.address, customer.id);
    await out.send(T.addressSaved(lang));
  } else {
    await out.send(T.notUnderstood(lang));
  }
  return { replies: out.replies, customerId: customer.id };
}

// ---------------------------------------------------------------- refill replies

async function handleRefill(ctx: AppContext, customer: CustomerRow, intent: "yes" | "no", lang: Lang, out: Outbox): Promise<boolean> {
  const r = handleRefillReply(ctx, customer.id, intent);
  if (!r.handled) return false;
  if (intent === "no" || !r.orderId) {
    await out.send(T.refillNo(lang));
    return true;
  }
  await evaluateOrder(ctx, r.orderId, lang, out);
  return true;
}

// ---------------------------------------------------------------- text orders

async function handleTextOrder(ctx: AppContext, customer: CustomerRow, parsed: ParsedLine[], lang: Lang, out: Outbox): Promise<boolean> {
  const mapped = parsed.map((p) => ({ p, ...mapMedicine(ctx, p.name) }));
  // Don't open an order for chit-chat: need a known medicine, or an explicit "2 patte"-style quantity.
  if (!mapped.some((m) => m.medicine || (m.p.unit && m.p.qtyGiven))) return false;
  const orderId = Number(ctx.db.prepare("INSERT INTO orders (customer_id, source, status, created_at) VALUES (?, 'whatsapp_text', 'draft', ?)")
    .run(customer.id, ctx.now().toISOString()).lastInsertRowid);
  const ins = ctx.db.prepare("INSERT INTO order_line (order_id, raw_text, medicine_id, qty_units, note, qty_unit) VALUES (?,?,?,?,?,?)");
  for (const m of mapped) {
    if (m.medicine) {
      const unit = m.p.unit ?? defaultUnit(m.medicine);
      ins.run(orderId, m.p.raw, m.medicine.id, toUnits(m.medicine, m.p.qty, unit),
        m.p.unit ? null : `assumed unit: ${defaultUnit(m.medicine)}`, unit);
    } else {
      const detail = `${m.p.name} x${m.p.qty} ${m.p.unit ?? ""}`.trim() + (m.candidates.length ? ` (maybe: ${m.candidates.slice(0, 5).join(", ")})` : "");
      ins.run(orderId, m.p.raw, null, m.p.unit === "unit" ? m.p.qty : null, withState("unmapped", detail), m.p.unit ?? null);
    }
  }
  await evaluateOrder(ctx, orderId, lang, out);
  return true;
}

/**
 * Stock check of a draft order: out-of-stock lines get a same-salt substitute offer (customer must
 * say yes) or are dropped; demand misses are logged either way. Then the order is finalised.
 */
export async function evaluateOrder(ctx: AppContext, orderId: number, lang: Lang, out: Outbox): Promise<void> {
  const order = getOrder(ctx, orderId)!;
  const offers: string[] = [];
  const unavailable: string[] = [];
  for (const l of getLines(ctx, orderId).filter(isActive)) {
    if (!l.medicine_id || !l.qty_units || lineState(l.note) === "substitute_accepted") continue;
    const m = getMedicine(ctx, l.medicine_id)!;
    if (stockUnits(ctx, m.id) >= l.qty_units) continue;
    ctx.db.prepare("INSERT INTO demand_miss (medicine_id, raw_text, customer_id, created_at) VALUES (?,?,?,?)")
      .run(m.id, l.raw_text, order.customer_id, ctx.now().toISOString());
    const sub = findSubstitutes(ctx, m.id).find((s) => s.stockUnits >= l.qty_units!);
    if (sub) {
      ctx.db.prepare("UPDATE order_line SET medicine_id = ?, substitute_for_medicine_id = ?, approved = 0, unit_price = NULL, note = ? WHERE id = ?")
        .run(sub.id, m.id, withState("substitute_offered", `${m.brand_name} out of stock`), l.id);
      offers.push(T.substituteOffer(lang, {
        original: displayName(m), substitute: displayName(sub), salt: sub.salt, qty: describeQty(sub, l.qty_units, lang),
        price: sub.retail_price_per_unit * l.qty_units, cheaper: (m.retail_price_per_unit - sub.retail_price_per_unit) * l.qty_units,
      }));
    } else {
      setNote(ctx, l.id, withState("out_of_stock", m.brand_name));
      unavailable.push(displayName(m));
    }
  }
  if (offers.length) {
    // Wait for the customer's yes/no; the order stays a draft.
    const parts = [...(unavailable.length ? [T.unavailable(lang, unavailable)] : []), ...offers];
    await out.send(parts.join("\n") + "\n" + T.askSubstitute(lang), { buttons: yesNoButtons(lang), textOptions: "" });
    return;
  }
  await finaliseOrder(ctx, orderId, lang, out, unavailable);
}

const yesNoButtons = (lang: Lang): ReplyButton[] => [
  { id: "haan", title: lang === "en" ? "Yes" : lang === "ur" ? "ہاں" : "Haan" },
  { id: "nahi", title: lang === "en" ? "No" : lang === "ur" ? "نہیں" : "Nahi" },
];

/** After stock check: bill straight away (OTC, all mapped) or send to the pharmacist queue. */
async function finaliseOrder(ctx: AppContext, orderId: number, lang: Lang, out: Outbox, unavailable: string[] = []): Promise<void> {
  const order = getOrder(ctx, orderId)!;
  const lines = getLines(ctx, orderId).filter(isActive);
  const prefix = unavailable.length ? T.unavailable(lang, unavailable) + "\n" : "";
  if (!lines.length) {
    setStatus(ctx, orderId, "cancelled");
    await out.send(prefix + T.allUnavailable(lang));
    return;
  }
  const meds = new Map(lines.filter((l) => l.medicine_id).map((l) => [l.id, getMedicine(ctx, l.medicine_id!)!]));
  const rxLines = lines.filter((l) => meds.get(l.id)?.rx_only);
  const unmapped = lines.filter((l) => !l.medicine_id || !l.qty_units);
  if (rxLines.length || unmapped.length || order.source === "whatsapp_rx") {
    // Non-Rx mapped lines are pre-approved; Rx-only lines wait for the pharmacist.
    for (const l of lines) {
      const m = meds.get(l.id);
      ctx.db.prepare("UPDATE order_line SET approved = ? WHERE id = ?").run(m && !m.rx_only && l.qty_units ? 1 : 0, l.id);
    }
    setStatus(ctx, orderId, "needs_review");
    if (order.source === "refill_reply") await out.send(prefix + T.refillReview(lang));
    else if (rxLines.length && !order.rx_image_url) {
      await out.send(prefix + T.rxNeeded(lang, rxLines.map((l) => displayName(meds.get(l.id)!))));
    } else await out.send(prefix + T.pharmacistReview(lang));
    return;
  }
  ctx.db.prepare("UPDATE order_line SET approved = 1 WHERE order_id = ? AND (note IS NULL OR note NOT LIKE 'removed%' AND note NOT LIKE 'out_of_stock%')").run(orderId);
  setStatus(ctx, orderId, "approved");
  await sendBill(ctx, orderId, lang, out, prefix);
}

/** Price approved lines, send the bill with the pickup/delivery choice, status → priced_sent. */
async function sendBill(ctx: AppContext, orderId: number, lang: Lang, out: Outbox, prefix = ""): Promise<void> {
  const billLines: BillLine[] = [];
  for (const l of getLines(ctx, orderId).filter(isActive)) {
    const m = getMedicine(ctx, l.medicine_id!)!;
    ctx.db.prepare("UPDATE order_line SET unit_price = ? WHERE id = ?").run(m.retail_price_per_unit, l.id);
    billLines.push({ medicine: m, qtyUnits: l.qty_units!, lineTotal: m.retail_price_per_unit * l.qty_units!, asked: (l as { qty_unit?: string | null }).qty_unit as BillLine["asked"] });
  }
  const total = billLines.reduce((a, l) => a + l.lineTotal, 0);
  ctx.db.prepare("UPDATE orders SET total = ?, status = 'priced_sent' WHERE id = ?").run(total, orderId);
  const order = getOrder(ctx, orderId)!;
  const text = prefix + T.bill(lang, store(ctx).name, billLines, total) + "\n\n" + T.askFulfilment(lang);
  if (order.fulfilment) {
    // Already known (rare: re-sent bill) — skip straight to the next question.
    await out.send(prefix + T.bill(lang, store(ctx).name, billLines, total));
    await nextQuestion(ctx, orderId, lang, out);
  } else await out.send(text, { buttons: T.fulfilmentButtons(lang), textOptions: T.fulfilmentOptions(lang) });
}

// ---------------------------------------------------------------- answers about an open order

function openOrder(ctx: AppContext, customerId: number): OrderRow | undefined {
  const o = ctx.db.prepare("SELECT * FROM orders WHERE customer_id = ? AND status IN ('draft','priced_sent') ORDER BY id DESC LIMIT 1")
    .get(customerId) as OrderRow | undefined;
  if (!o) return undefined;
  if (o.status === "draft" && !getLines(ctx, o.id).some((l) => lineState(l.note) === "substitute_offered")) return undefined;
  return o;
}

async function handleOpenOrder(ctx: AppContext, customer: CustomerRow, text: string, kind: string, lang: Lang, out: Outbox): Promise<boolean> {
  const order = openOrder(ctx, customer.id);
  if (!order) return false;
  const choice = extractChoiceNumber(text);

  if (order.status === "draft") {
    const offered = getLines(ctx, order.id).filter((l) => lineState(l.note) === "substitute_offered");
    if (kind === "yes" || choice === 1) {
      for (const l of offered) setNote(ctx, l.id, withState("substitute_accepted", l.note?.split(": ")[1]));
      await finaliseOrder(ctx, order.id, lang, out);
      return true;
    }
    if (kind === "no" || choice === 2) {
      for (const l of offered) setNote(ctx, l.id, withState("removed", "substitute declined"));
      await finaliseOrder(ctx, order.id, lang, out);
      return true;
    }
    if (kind === "order") return false; // a new order instead
    await out.send(T.askSubstitute(lang), { buttons: yesNoButtons(lang), textOptions: "" });
    return true;
  }

  // priced_sent: waiting for pickup/delivery, address, payment.
  if (kind === "no") {
    setStatus(ctx, order.id, "cancelled");
    await out.send(T.cancelled(lang, order.id));
    return true;
  }
  const fulfilment = extractFulfilment(text) ?? (!order.fulfilment && choice ? ({ 1: "delivery", 2: "pickup" } as const)[choice as 1 | 2] : undefined) ?? null;
  let payment: PaymentChoice | null = extractPayment(text);
  if (!payment && order.fulfilment && !fulfilment && choice) payment = ({ 1: "cash", 2: "jazzcash", 3: "easypaisa" } as const)[choice as 1 | 2 | 3] ?? null;
  let address = extractAddress(text);
  const wantsAddress = (fulfilment ?? order.fulfilment) === "delivery" && !customer.address;
  if (!address && wantsAddress && order.fulfilment === "delivery" && !fulfilment && !payment && kind !== "yes" && kind !== "order" && text.trim().length >= 8) {
    address = text.trim(); // we just asked for the address: take the whole reply
  }
  if (!fulfilment && !payment && !address) {
    if (kind === "order") return false;
    await nextQuestion(ctx, order.id, lang, out);
    return true;
  }
  if (fulfilment) ctx.db.prepare("UPDATE orders SET fulfilment = ? WHERE id = ?").run(fulfilment, order.id);
  if (payment) ctx.db.prepare("UPDATE orders SET payment_method = ? WHERE id = ?").run(payment, order.id);
  if (address) ctx.db.prepare("UPDATE customer SET address = ? WHERE id = ?").run(address, customer.id);
  await nextQuestion(ctx, order.id, lang, out);
  return true;
}

/** Ask whatever is still missing; when nothing is, confirm with an OTP. */
async function nextQuestion(ctx: AppContext, orderId: number, lang: Lang, out: Outbox): Promise<void> {
  const o = getOrder(ctx, orderId)!;
  const c = getCustomer(ctx, o.customer_id)!;
  if (!o.fulfilment) return out.send(T.askFulfilment(lang), { buttons: T.fulfilmentButtons(lang), textOptions: T.fulfilmentOptions(lang) });
  if (o.fulfilment === "delivery" && !c.address) return out.send(T.askAddress(lang));
  if (!o.payment_method) return out.send(T.askPayment(lang), { buttons: T.paymentButtons(lang), textOptions: T.paymentOptions(lang) });
  const otp = String(randomInt(1000, 10000));
  ctx.db.prepare("UPDATE orders SET status = 'confirmed', delivery_otp = ? WHERE id = ?").run(otp, orderId);
  const wallets = ctx.db.prepare("SELECT jazzcash_number AS j, easypaisa_number AS e FROM store WHERE id = 1").get() as
    { j: string | null; e: string | null } | undefined;
  const walletNumber = o.payment_method === "jazzcash" ? wallets?.j : o.payment_method === "easypaisa" ? wallets?.e : null;
  await out.send(T.confirmed(lang, { id: o.id, total: o.total, payment: o.payment_method, fulfilment: o.fulfilment, address: c.address, otp, walletNumber: walletNumber ? localWallet(walletNumber) : null }));
}

// ---------------------------------------------------------------- prescriptions

async function handleRxImage(ctx: AppContext, customer: CustomerRow, msg: InboundMessage, lang: Lang, out: Outbox, media?: MediaFetcher) {
  let image: RxImage | undefined = msg.image;
  let fetchError: string | undefined;
  if (!image && msg.mediaId && media) {
    try {
      image = await media.fetch(msg.mediaId);
    } catch (e) {
      fetchError = (e as Error).message;
    }
  }
  if (image && !isRxMediaType(image.mediaType)) image = undefined;
  const imageUrl = msg.image ? `data:${msg.image.mediaType};base64,${msg.image.base64}` : msg.mediaId ? `wa-media:${msg.mediaId}` : null;

  // A text order that asked for a nuskha gets the photo attached; otherwise a new Rx order.
  const waiting = ctx.db.prepare(
    "SELECT * FROM orders WHERE customer_id = ? AND status = 'needs_review' AND rx_image_url IS NULL AND source = 'whatsapp_text' ORDER BY id DESC LIMIT 1",
  ).get(customer.id) as OrderRow | undefined;
  const orderId = waiting?.id ?? Number(ctx.db.prepare(
    "INSERT INTO orders (customer_id, source, status, created_at) VALUES (?, 'whatsapp_rx', 'needs_review', ?)",
  ).run(customer.id, ctx.now().toISOString()).lastInsertRowid);

  let result: RxResult | undefined;
  let aiRaw: Record<string, unknown>;
  if (!ctx.rx) aiRaw = { status: "not_configured" };
  else if (!image) aiRaw = { status: "no_image", error: fetchError ?? "image not available" };
  else {
    try {
      result = await ctx.rx.extract(image);
      aiRaw = { status: "ok", ...result };
    } catch (e) {
      aiRaw = { status: "error", reason: (e as { reason?: string }).reason ?? "error", error: (e as Error).message };
    }
  }
  ctx.db.prepare("UPDATE orders SET rx_image_url = ?, ai_raw = ? WHERE id = ?").run(imageUrl, JSON.stringify(aiRaw), orderId);

  let added = 0;
  if (result) {
    const existing = new Set(getLines(ctx, orderId).map((l) => l.medicine_id).filter(Boolean));
    const ins = ctx.db.prepare(
      "INSERT INTO order_line (order_id, raw_text, medicine_id, qty_units, substitute_for_medicine_id, approved, note) VALUES (?,?,?,?,?,0,?)",
    );
    for (const l of result.lines) {
      const raw = [l.name, l.strength, l.dosage, l.durationDays ? `${l.durationDays} days` : null].filter(Boolean).join(" · ");
      const mapped: MappedMedicine = l.strength ? mapMedicine(ctx, `${l.name} ${l.strength}`) : { candidates: [] };
      const m = mapped.medicine ?? mapMedicine(ctx, l.name).medicine;
      const perDay = dosePerDayFrom(l.dosage);
      const qty = l.qty ?? (perDay && l.durationDays ? Math.ceil(perDay * l.durationDays) : null);
      added++;
      if (!m) {
        ins.run(orderId, raw, null, qty, null, withState("unmapped", "from prescription"));
        continue;
      }
      if (existing.has(m.id)) { added--; continue; }
      if (qty && stockUnits(ctx, m.id) < qty) {
        ctx.db.prepare("INSERT INTO demand_miss (medicine_id, raw_text, customer_id, created_at) VALUES (?,?,?,?)")
          .run(m.id, raw, customer.id, ctx.now().toISOString());
        const sub = findSubstitutes(ctx, m.id).find((s) => s.stockUnits >= qty);
        if (sub) {
          ins.run(orderId, raw, sub.id, qty, m.id, withState("substitute_offered", `${m.brand_name} out of stock (pharmacist to confirm)`));
        } else ins.run(orderId, raw, m.id, qty, null, withState("rx", "out of stock"));
        continue;
      }
      ins.run(orderId, raw, m.id, qty, null, withState("rx", qty ? undefined : "quantity not written"));
    }
    // Every prescription line waits for the pharmacist, Rx-only or not.
    ctx.db.prepare("UPDATE order_line SET approved = 0 WHERE order_id = ?").run(orderId);
  }
  await out.send(T.rxReceived(lang, added));
}

// ---------------------------------------------------------------- staff actions

function requirePharmacist(ctx: AppContext, staffId: number | undefined): { id: number; role: string } {
  if (!staffId) throw new HttpError(403, "a pharmacist or owner must approve");
  const s = ctx.db.prepare("SELECT id, role FROM staff WHERE id = ?").get(staffId) as { id: number; role: string } | undefined;
  if (!s) throw notFound("staff");
  if (s.role !== "pharmacist" && s.role !== "owner") throw new HttpError(403, "only a pharmacist or owner can approve orders");
  return s;
}

const EDITABLE: OrderStatus[] = ["draft", "needs_review", "approved"];

export function orderDetail(ctx: AppContext, id: number) {
  const o = getOrder(ctx, id);
  if (!o) throw notFound("order");
  const customer = getCustomer(ctx, o.customer_id);
  const lines = getLines(ctx, id).map((l) => {
    const m = l.medicine_id ? getMedicine(ctx, l.medicine_id) : undefined;
    const orig = l.substitute_for_medicine_id ? getMedicine(ctx, l.substitute_for_medicine_id) : undefined;
    return {
      id: l.id, rawText: l.raw_text, medicineId: l.medicine_id, brandName: m?.brand_name ?? null, salt: m?.salt ?? null,
      rxOnly: !!m?.rx_only, qtyUnits: l.qty_units, unitPrice: l.unit_price, lineTotal: l.unit_price != null && l.qty_units ? l.unit_price * l.qty_units : null,
      stockUnits: m ? stockUnits(ctx, m.id) : null, substituteForMedicineId: l.substitute_for_medicine_id,
      substituteForBrand: orig?.brand_name ?? null, approved: !!l.approved, state: lineState(l.note), note: l.note, active: isActive(l),
    };
  });
  return {
    id: o.id, customerId: o.customer_id, customerName: customer?.name, phone: customer?.phone, address: customer?.address ?? null,
    source: o.source, status: o.status, fulfilment: o.fulfilment, paymentMethod: o.payment_method, rxImageUrl: o.rx_image_url,
    ai: o.ai_raw ? JSON.parse(o.ai_raw) : null, reviewedBy: o.reviewed_by, reminderId: o.reminder_id, total: o.total,
    deliveryOtp: o.delivery_otp, createdAt: o.created_at, lines,
  };
}

export function listOrders(ctx: AppContext, status?: string) {
  const rows = ctx.db.prepare(
    `SELECT o.id, o.customer_id AS customerId, c.name AS customerName, c.phone, o.source, o.status, o.fulfilment,
       o.payment_method AS paymentMethod, o.total, o.created_at AS createdAt,
       (SELECT COUNT(*) FROM order_line l WHERE l.order_id = o.id) AS lineCount,
       (o.rx_image_url IS NOT NULL) AS hasRx
     FROM orders o JOIN customer c ON c.id = o.customer_id ${status ? "WHERE o.status = ?" : ""} ORDER BY o.id DESC LIMIT 200`,
  ).all(...(status ? [status] : [])) as Record<string, unknown>[];
  return rows.map((r) => ({ ...r, hasRx: !!r.hasRx }));
}

export function addLine(ctx: AppContext, orderId: number, input: { medicineId: number; qtyUnits: number; rawText?: string }) {
  const o = getOrder(ctx, orderId);
  if (!o) throw notFound("order");
  if (!EDITABLE.includes(o.status)) throw new HttpError(409, `order is ${o.status}`);
  if (!getMedicine(ctx, input.medicineId)) throw notFound("medicine");
  const id = Number(ctx.db.prepare("INSERT INTO order_line (order_id, raw_text, medicine_id, qty_units, note) VALUES (?,?,?,?,?)")
    .run(orderId, input.rawText ?? "added by pharmacist", input.medicineId, input.qtyUnits, null).lastInsertRowid);
  if (o.status === "approved") setStatus(ctx, orderId, "needs_review");
  return { id };
}

export function editLine(ctx: AppContext, orderId: number, lineId: number, input: { medicineId?: number; qtyUnits?: number; approved?: boolean; remove?: boolean }) {
  const o = getOrder(ctx, orderId);
  if (!o) throw notFound("order");
  if (!EDITABLE.includes(o.status)) throw new HttpError(409, `order is ${o.status}: lines can't change`);
  const l = ctx.db.prepare("SELECT * FROM order_line WHERE id = ? AND order_id = ?").get(lineId, orderId) as LineRow | undefined;
  if (!l) throw notFound("order line");
  if (input.medicineId !== undefined) {
    if (!getMedicine(ctx, input.medicineId)) throw notFound("medicine");
    const keepSub = l.substitute_for_medicine_id && l.substitute_for_medicine_id !== input.medicineId ? l.substitute_for_medicine_id : null;
    ctx.db.prepare("UPDATE order_line SET medicine_id = ?, approved = 0, unit_price = NULL, substitute_for_medicine_id = ?, note = ? WHERE id = ?")
      .run(input.medicineId, keepSub, keepSub ? withState("substitute_accepted", "set by pharmacist") : null, lineId);
  }
  if (input.qtyUnits !== undefined) {
    ctx.db.prepare("UPDATE order_line SET qty_units = ?, unit_price = NULL WHERE id = ?").run(input.qtyUnits || null, lineId);
    if (input.qtyUnits === 0) setNote(ctx, lineId, withState("removed", "removed by pharmacist"));
  }
  if (input.remove) setNote(ctx, lineId, withState("removed", "removed by pharmacist"));
  if (input.approved !== undefined) {
    const cur = ctx.db.prepare("SELECT * FROM order_line WHERE id = ?").get(lineId) as unknown as LineRow;
    if (input.approved && (!cur.medicine_id || !cur.qty_units)) throw new HttpError(409, "set the medicine and quantity before approving");
    ctx.db.prepare("UPDATE order_line SET approved = ? WHERE id = ?").run(input.approved ? 1 : 0, lineId);
  }
  // Any change after approval sends the order back to review.
  if (o.status === "approved") setStatus(ctx, orderId, "needs_review");
  return orderDetail(ctx, orderId);
}

/** Pharmacist/owner approval: every Rx-only line must already be approved; prices and sends the bill. */
export async function approveOrder(ctx: AppContext, orderId: number, pharmacistId: number) {
  const staff = requirePharmacist(ctx, pharmacistId);
  const o = getOrder(ctx, orderId);
  if (!o) throw notFound("order");
  if (!EDITABLE.includes(o.status)) throw new HttpError(409, `order is ${o.status}`);
  const lines = getLines(ctx, orderId).filter(isActive);
  if (!lines.length) throw new HttpError(409, "order has no lines");
  for (const l of lines) {
    if (!l.medicine_id) throw new HttpError(409, `line ${l.id} ("${l.raw_text ?? ""}") has no medicine: map or remove it`);
    if (!l.qty_units || l.qty_units <= 0) throw new HttpError(409, `line ${l.id} has no quantity`);
    const m = getMedicine(ctx, l.medicine_id)!;
    if (m.rx_only && !l.approved) throw new HttpError(409, `line ${l.id} (${m.brand_name}) is Rx-only: approve the line first`);
    if (o.source === "whatsapp_rx" && !l.approved) throw new HttpError(409, `line ${l.id} (${m.brand_name}) is from a prescription: approve the line first`);
    if (stockUnits(ctx, m.id) < l.qty_units) throw new HttpError(409, `not enough stock for ${m.brand_name}`);
  }
  ctx.db.prepare("UPDATE order_line SET approved = 1 WHERE id IN (" + lines.map(() => "?").join(",") + ")").run(...lines.map((l) => l.id));
  ctx.db.prepare("UPDATE orders SET reviewed_by = ?, status = 'approved' WHERE id = ?").run(staff.id, orderId);
  const c = getCustomer(ctx, o.customer_id)!;
  const out = new Outbox(ctx, c.phone);
  await sendBill(ctx, orderId, conversationLang(ctx, c.phone, c.language), out);
  return { order: orderDetail(ctx, orderId), replies: out.replies };
}

export async function cancelOrder(ctx: AppContext, orderId: number, notify: boolean) {
  const o = getOrder(ctx, orderId);
  if (!o) throw notFound("order");
  if (o.status === "fulfilled" || o.status === "cancelled") throw new HttpError(409, `order is ${o.status}`);
  setStatus(ctx, orderId, "cancelled");
  if (notify) {
    const c = getCustomer(ctx, o.customer_id)!;
    await new Outbox(ctx, c.phone).send(T.cancelled(conversationLang(ctx, c.phone, c.language), orderId));
  }
  return orderDetail(ctx, orderId);
}

/** Hand over the order: POS sale (channel 'whatsapp'), stock deducted FEFO, refill reminder marked converted. */
export async function fulfilOrder(ctx: AppContext, orderId: number, input: { paymentMethod?: string; pharmacistId?: number; staffId?: number }) {
  const o = getOrder(ctx, orderId);
  if (!o) throw notFound("order");
  if (!(["approved", "priced_sent", "confirmed"] as OrderStatus[]).includes(o.status)) throw new HttpError(409, `order is ${o.status}: approve it first`);
  const paymentMethod = (input.paymentMethod ?? o.payment_method) as "cash" | "card" | "jazzcash" | "easypaisa" | "khata" | null;
  if (!paymentMethod) throw badRequest("paymentMethod is required");
  const lines = getLines(ctx, orderId).filter(isActive);
  if (lines.some((l) => !l.approved || !l.medicine_id || !l.qty_units)) throw new HttpError(409, "every line must be mapped and approved");
  const hasRx = lines.some((l) => getMedicine(ctx, l.medicine_id!)!.rx_only);
  let pharmacistId: number | undefined;
  if (hasRx) {
    pharmacistId = input.pharmacistId ?? o.reviewed_by ?? undefined;
    requirePharmacist(ctx, pharmacistId);
  }
  const sale = createSale(ctx, {
    customerId: o.customer_id, paymentMethod, channel: "whatsapp", orderId, pharmacistId, staffId: input.staffId,
    reminderId: o.reminder_id ?? undefined,
    lines: lines.map((l) => ({
      medicineId: l.medicine_id!, qty: l.qty_units!, unit: "unit" as const,
      dosePerDay: o.source === "refill_reply" ? planDosePerDay(ctx, o.customer_id, l.medicine_id!) : undefined,
    })),
  });
  ctx.db.prepare("UPDATE orders SET status = 'fulfilled', payment_method = ?, total = ? WHERE id = ?").run(paymentMethod, sale.total, orderId);
  const c = getCustomer(ctx, o.customer_id)!;
  const out = new Outbox(ctx, c.phone);
  await out.send(T.fulfilled(conversationLang(ctx, c.phone, c.language), orderId, store(ctx).name));
  return { saleId: sale.saleId, total: sale.total, order: orderDetail(ctx, orderId), replies: out.replies };
}

// ---------------------------------------------------------------- conversations

export function listConversations(ctx: AppContext) {
  return ctx.db.prepare(
    `SELECT w.customer_phone AS phone, c.id AS customerId, c.name AS customerName, COUNT(*) AS messages,
       MAX(w.created_at) AS lastAt,
       (SELECT body FROM wa_message x WHERE x.customer_phone = w.customer_phone ORDER BY x.id DESC LIMIT 1) AS lastText,
       (SELECT direction FROM wa_message x WHERE x.customer_phone = w.customer_phone ORDER BY x.id DESC LIMIT 1) AS lastDirection
     FROM wa_message w LEFT JOIN customer c ON c.phone = w.customer_phone
     GROUP BY w.customer_phone ORDER BY MAX(w.id) DESC LIMIT 200`,
  ).all();
}

export function getConversation(ctx: AppContext, phoneInput: string) {
  const phone = normalizePKPhone(phoneInput) ?? phoneInput;
  const customer = findCustomerByPhone(ctx, phone) ?? null;
  const messages = ctx.db.prepare(
    "SELECT id, direction, kind, body, media_url AS mediaUrl, provider_id AS providerId, created_at AS createdAt FROM wa_message WHERE customer_phone = ? ORDER BY id",
  ).all(phone);
  return { phone, customer, messages };
}

/** +923035550000 → 0303-5550000, the way customers type wallet numbers. */
function localWallet(e164: string): string {
  const d = e164.replace(/\D/g, "");
  return d.startsWith("92") && d.length === 12 ? `0${d.slice(2, 5)}-${d.slice(5)}` : e164;
}
