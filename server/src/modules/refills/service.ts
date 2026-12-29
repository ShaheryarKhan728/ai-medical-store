import type { AppContext } from "../../context.js";
import { tx } from "../../db/db.js";
import { addDays, diffDays, todayPK } from "../../lib/dates.js";
import { HttpError, notFound } from "../../lib/errors.js";
import { clickToChatLink } from "../../lib/messaging.js";
import { hasConsent, recordConsent } from "../core.js";

export type Lang = "roman_ur" | "ur" | "en";
export type ReminderStatus = "pending" | "sent" | "replied" | "converted" | "skipped";

/** Days before run-out (positive) / after run-out (negative) on which a reminder is built. */
export const REMINDER_OFFSETS = [3, 1, -2] as const;
/** A "yes" reply re-orders every active plan running out within this window of the reminder day. */
const BASKET_WINDOW = { from: -7, to: 3 } as const;

export function computeRunOut(purchaseDate: string, qtyUnits: number, dosePerDay: number): string {
  return addDays(purchaseDate, Math.floor(qtyUnits / dosePerDay));
}

export interface PlanFromSale {
  customerId: number; medicineId: number; qtyUnits: number; dosePerDay: number;
  saleId?: number; saleDate: string; conditionTag?: string;
}

/**
 * Create or update the refill plan for (customer, medicine). If the customer still had tablets
 * left (bought early), the leftover days carry over.
 */
export function upsertPlanFromSale(ctx: AppContext, p: PlanFromSale): { id: number; runOutDate: string } {
  const existing = ctx.db.prepare("SELECT id, run_out_date FROM refill_plan WHERE customer_id = ? AND medicine_id = ?")
    .get(p.customerId, p.medicineId) as { id: number; run_out_date: string } | undefined;
  const start = existing && existing.run_out_date > p.saleDate ? existing.run_out_date : p.saleDate;
  const runOutDate = computeRunOut(start, p.qtyUnits, p.dosePerDay);
  if (existing) {
    ctx.db.prepare(`UPDATE refill_plan SET dose_per_day = ?, last_qty_units = ?, last_purchase_date = ?, run_out_date = ?,
      active = 1, source_sale_id = COALESCE(?, source_sale_id), condition_tag = COALESCE(?, condition_tag) WHERE id = ?`)
      .run(p.dosePerDay, p.qtyUnits, p.saleDate, runOutDate, p.saleId ?? null, p.conditionTag ?? null, existing.id);
    return { id: existing.id, runOutDate };
  }
  const id = Number(ctx.db.prepare(`INSERT INTO refill_plan (customer_id, medicine_id, condition_tag, dose_per_day, last_qty_units,
    last_purchase_date, run_out_date, source_sale_id) VALUES (?,?,?,?,?,?,?,?)`)
    .run(p.customerId, p.medicineId, p.conditionTag ?? null, p.dosePerDay, p.qtyUnits, p.saleDate, runOutDate, p.saleId ?? null)
    .lastInsertRowid);
  return { id, runOutDate };
}

/** A refill reminder turned into a sale ("Wapas aaya"). */
export function markConverted(ctx: AppContext, reminderId: number, saleId: number): void {
  ctx.db.prepare("UPDATE reminder SET status = 'converted', converted_sale_id = ? WHERE id = ?").run(saleId, reminderId);
}

// ---------------------------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------------------------

export interface RefillPlan {
  id: number; customerId: number; medicineId: number; conditionTag: string | null; dosePerDay: number;
  lastQtyUnits: number; lastPurchaseDate: string; runOutDate: string; active: boolean; sourceSaleId: number | null;
  createdAt: string;
}

interface PlanRow {
  id: number; customer_id: number; medicine_id: number; condition_tag: string | null; dose_per_day: number;
  last_qty_units: number; last_purchase_date: string; run_out_date: string; active: number; source_sale_id: number | null;
  created_at: string;
}

const toPlan = (r: PlanRow): RefillPlan => ({
  id: r.id, customerId: r.customer_id, medicineId: r.medicine_id, conditionTag: r.condition_tag, dosePerDay: r.dose_per_day,
  lastQtyUnits: r.last_qty_units, lastPurchaseDate: r.last_purchase_date, runOutDate: r.run_out_date, active: r.active === 1,
  sourceSaleId: r.source_sale_id, createdAt: r.created_at,
});

export function getPlan(ctx: AppContext, id: number): RefillPlan | undefined {
  const r = ctx.db.prepare("SELECT * FROM refill_plan WHERE id = ?").get(id) as PlanRow | undefined;
  return r && toPlan(r);
}

export function listPlans(ctx: AppContext, filter: { customerId?: number } = {}): RefillPlan[] {
  const rows = filter.customerId !== undefined
    ? ctx.db.prepare("SELECT * FROM refill_plan WHERE customer_id = ? ORDER BY run_out_date, id").all(filter.customerId)
    : ctx.db.prepare("SELECT * FROM refill_plan ORDER BY run_out_date, id").all();
  return (rows as unknown as PlanRow[]).map((r) => ({ ...toPlan(r), ...planLabels(ctx, r) }));
}

/** Display fields for plan lists: names and the latest reminder for the plan. */
function planLabels(ctx: AppContext, r: PlanRow) {
  const c = ctx.db.prepare("SELECT name, phone FROM customer WHERE id = ?").get(r.customer_id) as { name: string; phone: string } | undefined;
  const m = ctx.db.prepare("SELECT brand_name FROM medicine WHERE id = ?").get(r.medicine_id) as { brand_name: string } | undefined;
  const last = ctx.db.prepare("SELECT status, due_date FROM reminder WHERE refill_plan_id = ? ORDER BY due_date DESC, id DESC LIMIT 1")
    .get(r.id) as { status: string; due_date: string } | undefined;
  return {
    customerName: c?.name ?? null, phone: c?.phone ?? null, brandName: m?.brand_name ?? null,
    lastReminderStatus: last?.status ?? null, lastReminderDate: last?.due_date ?? null,
  };
}

export interface PlanInput {
  customerId: number; medicineId: number; qtyUnits: number; dosePerDay: number;
  purchaseDate?: string; conditionTag?: string; saleId?: number;
}

/** Create (or, for a re-purchase of the same medicine, update) a plan. purchaseDate defaults to today (PK). */
export function createPlan(ctx: AppContext, p: PlanInput): RefillPlan {
  if (!ctx.db.prepare("SELECT 1 FROM customer WHERE id = ?").get(p.customerId)) throw notFound(`customer ${p.customerId}`);
  if (!ctx.db.prepare("SELECT 1 FROM medicine WHERE id = ?").get(p.medicineId)) throw notFound(`medicine ${p.medicineId}`);
  const { id } = upsertPlanFromSale(ctx, {
    customerId: p.customerId, medicineId: p.medicineId, qtyUnits: p.qtyUnits, dosePerDay: p.dosePerDay,
    saleId: p.saleId, saleDate: p.purchaseDate ?? todayPK(ctx.now()), conditionTag: p.conditionTag,
  });
  return getPlan(ctx, id)!;
}

/** Change a plan. A new dose recomputes the run-out date from the last purchase. */
export function updatePlan(ctx: AppContext, id: number, patch: { active?: boolean; dosePerDay?: number; conditionTag?: string | null }): RefillPlan {
  const plan = getPlan(ctx, id);
  if (!plan) throw notFound(`refill plan ${id}`);
  const active = patch.active ?? plan.active;
  const dose = patch.dosePerDay ?? plan.dosePerDay;
  const tag = patch.conditionTag !== undefined ? patch.conditionTag : plan.conditionTag;
  const runOut = patch.dosePerDay !== undefined ? computeRunOut(plan.lastPurchaseDate, plan.lastQtyUnits, dose) : plan.runOutDate;
  ctx.db.prepare("UPDATE refill_plan SET active = ?, dose_per_day = ?, condition_tag = ?, run_out_date = ? WHERE id = ?")
    .run(active ? 1 : 0, dose, tag, runOut, id);
  return getPlan(ctx, id)!;
}

// ---------------------------------------------------------------------------------------------
// Reminder text
// ---------------------------------------------------------------------------------------------

const toUrduDigits = (n: number): string => String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]!);

/**
 * Reminder text. daysLeft > 0: runs out in N days; 0: today; < 0: ran out N days ago.
 * By default the medicine is never named. `medicineLabel` (e.g. "Concor 5") is put in the text only when given;
 * the run passes it only if the store setting `reminder_names_medicine` is 1.
 * `opts.count` > 1 makes it plural for a combined reminder. Always ends with how to reply HAAN and STOP.
 */
export function renderReminder(
  lang: Lang, name: string, daysLeft: number, storeName: string, medicineLabel?: string, opts: { count?: number } = {},
): string {
  const many = (opts.count ?? 1) > 1;
  const label = medicineLabel?.trim() || undefined;
  const n = Math.abs(daysLeft);
  if (lang === "en") {
    const subject = label ? `Your ${label}` : many ? "Your medicines" : "Your medicine";
    const when = daysLeft > 1 ? `will run out in ${n} days` : daysLeft === 1 ? "will run out tomorrow"
      : daysLeft === 0 ? (many ? "run out today" : "runs out today") : `ran out ${n} day${n === 1 ? "" : "s"} ago`;
    return `Dear ${name}, greetings from ${storeName}. ${subject} ${when}. Shall we send a refill? `
      + "Reply HAAN to order. To stop these reminders, reply STOP.";
  }
  if (lang === "ur") {
    const subject = label ? `آپ کی ${label}` : many ? "آپ کی دوائیاں" : "آپ کی دوائی";
    const verb = many ? "جائیں گی" : "جائے گی";
    const when = daysLeft > 1 ? `${toUrduDigits(n)} دن میں ختم ہو ${verb}` : daysLeft === 1 ? `کل ختم ہو ${verb}`
      : daysLeft === 0 ? `آج ختم ہو ${verb}` : `${toUrduDigits(n)} دن پہلے ختم ہو ${many ? "چکی ہیں" : "چکی ہے"}`;
    return `${name} جی، ${storeName} کی طرف سے سلام۔ ${subject} ${when}۔ کیا ہم بھیج دیں؟ `
      + "آرڈر کے لیے HAAN لکھیں۔ بند کرنے کے لیے STOP لکھیں۔";
  }
  const subject = label ? `Aap ki ${label}` : many ? "Aap ki dawaiyan" : "Aap ki dawai";
  const verb = many ? "jayen gi" : "jaye gi";
  const when = daysLeft > 1 ? `${n} din mein khatam ho ${verb}` : daysLeft === 1 ? `kal khatam ho ${verb}`
    : daysLeft === 0 ? `aaj khatam ho ${verb}` : `${n} din pehle khatam ho ${many ? "chuki hain" : "chuki hai"}`;
  return `${name} ji, ${storeName} se salam. ${subject} ${when}. Bhej dein? `
    + "Jawab dein: HAAN. Band karne ke liye STOP likhein.";
}

const AND: Record<Lang, string> = { roman_ur: " aur ", ur: " اور ", en: " and " };

/** "A", "A aur B", "A, B aur C" in the customer's language. */
export function joinLabels(lang: Lang, labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return labels.slice(0, -1).join(", ") + AND[lang] + labels[labels.length - 1];
}

/** "Ahmed Raza" → "Ahmed": reminders greet by first name. */
const firstName = (full: string): string => full.trim().split(/\s+/)[0] || full;

// ---------------------------------------------------------------------------------------------
// Daily run
// ---------------------------------------------------------------------------------------------

interface DuePlanRow extends PlanRow { cust_name: string; cust_language: Lang }

export interface RunResult {
  date: string;
  created: number;
  /** customers skipped because they have not consented (or opted out) */
  skippedNoConsent: number;
  reminders: { reminderId: number; customerId: number; planIds: number[]; daysLeft: number }[];
}

function storeSettings(ctx: AppContext): { name: string; namesMedicine: boolean } {
  const s = ctx.db.prepare("SELECT * FROM store WHERE id = 1").get() as
    { name: string; reminder_names_medicine?: number } | undefined; // column may be missing in an old DB file → treated as 1 (default)
  return { name: s?.name ?? "Medical Store", namesMedicine: (s?.reminder_names_medicine ?? 1) === 1 };
}

export interface RefillSettings { reminderNamesMedicine: boolean }

export function getRefillSettings(ctx: AppContext): RefillSettings {
  return { reminderNamesMedicine: storeSettings(ctx).namesMedicine };
}

/** Owner's choice: name the medicine in reminders (DawaDesk style) or not (default, privacy). Affects future runs. */
export function updateRefillSettings(ctx: AppContext, patch: Partial<RefillSettings>): RefillSettings {
  if (!ctx.db.prepare("SELECT 1 FROM store WHERE id = 1").get()) throw notFound("store");
  if (patch.reminderNamesMedicine !== undefined) {
    ctx.db.prepare("UPDATE store SET reminder_names_medicine = ? WHERE id = 1").run(patch.reminderNamesMedicine ? 1 : 0);
  }
  return getRefillSettings(ctx);
}

function medicineLabel(ctx: AppContext, medicineId: number): string {
  return (ctx.db.prepare("SELECT brand_name FROM medicine WHERE id = ?").get(medicineId) as { brand_name: string } | undefined)?.brand_name ?? "";
}

/** A plan is done for its current supply once the customer answered (or bought) after the last purchase. */
function planHandledThisCycle(ctx: AppContext, planId: number, lastPurchaseDate: string, date: string): boolean {
  return !!ctx.db.prepare(`SELECT 1 FROM reminder WHERE refill_plan_id = ? AND due_date >= ? AND due_date < ?
    AND status IN ('replied','converted','skipped') LIMIT 1`).get(planId, lastPurchaseDate, date);
}

/**
 * Build the reminders for `date` (default: today in Asia/Karachi): active plans whose run-out is exactly
 * 3 or 1 days ahead, or 2 days overdue, for consenting customers. The medicine is named only if the store
 * setting `reminder_names_medicine` is 1. One reminder (one message) per customer
 * per day: several due plans are combined, the reminder row hangs off the most urgent plan. Idempotent.
 */
export function buildReminders(ctx: AppContext, date: string = todayPK(ctx.now())): RunResult {
  const targets = REMINDER_OFFSETS.map((o) => addDays(date, o));
  const rows = ctx.db.prepare(`SELECT p.*, c.name AS cust_name, c.language AS cust_language FROM refill_plan p
      JOIN customer c ON c.id = p.customer_id
      WHERE p.active = 1 AND p.run_out_date IN (?, ?, ?) ORDER BY p.customer_id, p.run_out_date, p.id`)
    .all(...targets) as unknown as DuePlanRow[];

  const byCustomer = new Map<number, DuePlanRow[]>();
  for (const r of rows) byCustomer.set(r.customer_id, [...(byCustomer.get(r.customer_id) ?? []), r]);

  const result: RunResult = { date, created: 0, skippedNoConsent: 0, reminders: [] };
  const store = storeSettings(ctx);
  tx(ctx.db, () => {
    for (const [customerId, plans] of byCustomer) {
      if (!hasConsent(ctx, customerId, "refill_reminders")) { result.skippedNoConsent++; continue; }
      const existing = ctx.db.prepare(`SELECT r.id FROM reminder r JOIN refill_plan p ON p.id = r.refill_plan_id
        WHERE p.customer_id = ? AND r.due_date = ?`).get(customerId, date) as { id: number } | undefined;
      if (existing) continue; // already built today (idempotent; one per customer per day)
      const due = plans.filter((p) => !planHandledThisCycle(ctx, p.id, p.last_purchase_date, date));
      if (due.length === 0) continue;
      const primary = due[0]!; // earliest run-out = most urgent
      const daysLeft = diffDays(date, primary.run_out_date);
      const label = store.namesMedicine
        ? joinLabels(primary.cust_language, due.map((p) => medicineLabel(ctx, p.medicine_id)).filter(Boolean)) : undefined;
      const text = renderReminder(primary.cust_language, firstName(primary.cust_name), daysLeft, store.name, label, { count: due.length });
      const ins = ctx.db.prepare(`INSERT INTO reminder (refill_plan_id, due_date, offset_days, status, channel, message_text)
        VALUES (?, ?, ?, 'pending', 'click_to_chat', ?) ON CONFLICT (refill_plan_id, due_date) DO NOTHING`)
        .run(primary.id, date, daysLeft, text);
      if (Number(ins.changes) === 0) continue;
      const id = Number(ins.lastInsertRowid);
      result.created++;
      result.reminders.push({ reminderId: id, customerId, planIds: due.map((p) => p.id), daysLeft });
    }
  });
  return result;
}

// ---------------------------------------------------------------------------------------------
// Today's list
// ---------------------------------------------------------------------------------------------

export interface ReminderView {
  reminderId: number; customerId: number; customerName: string; phone: string; conditionTag: string | null;
  daysLeft: number; status: ReminderStatus; messageText: string; waLink: string; optedOut: boolean;
  sentAt: string | null; planId: number;
}

interface ReminderRow {
  id: number; refill_plan_id: number; due_date: string; offset_days: number; status: ReminderStatus; channel: string;
  message_text: string; sent_at: string | null; converted_sale_id: number | null;
  customer_id: number; customer_name: string; phone: string; condition_tag: string | null;
}

const REMINDER_SELECT = `SELECT r.*, p.customer_id, p.condition_tag, c.name AS customer_name, c.phone FROM reminder r
  JOIN refill_plan p ON p.id = r.refill_plan_id JOIN customer c ON c.id = p.customer_id`;

/** Active plans of a customer that a reminder on `date` covers (the basket for a "HAAN"). */
export function duePlansFor(ctx: AppContext, customerId: number, date: string): RefillPlan[] {
  const rows = ctx.db.prepare(`SELECT * FROM refill_plan WHERE customer_id = ? AND active = 1
    AND run_out_date BETWEEN ? AND ? ORDER BY run_out_date, id`)
    .all(customerId, addDays(date, BASKET_WINDOW.from), addDays(date, BASKET_WINDOW.to)) as unknown as PlanRow[];
  return rows.map(toPlan);
}

function toView(ctx: AppContext, r: ReminderRow): ReminderView {
  const tags = [...new Set(duePlansFor(ctx, r.customer_id, r.due_date).map((p) => p.conditionTag).filter((t): t is string => !!t))];
  return {
    reminderId: r.id, customerId: r.customer_id, customerName: r.customer_name, phone: r.phone,
    conditionTag: tags.length ? tags.join(", ") : r.condition_tag, daysLeft: r.offset_days, status: r.status,
    messageText: r.message_text, waLink: clickToChatLink(r.phone, r.message_text),
    optedOut: !hasConsent(ctx, r.customer_id, "refill_reminders"), sentAt: r.sent_at, planId: r.refill_plan_id,
  };
}

export function getReminder(ctx: AppContext, id: number): ReminderView | undefined {
  const r = ctx.db.prepare(`${REMINDER_SELECT} WHERE r.id = ?`).get(id) as ReminderRow | undefined;
  return r && toView(ctx, r);
}

/** Calendar date in Asia/Karachi (UTC+5, no DST) of an ISO UTC timestamp column, in SQL. */
const PK_DATE = (col: string) => `date(${col}, '+5 hours')`;

export interface TodayView {
  date: string;
  counters: { dueToday: number; sentToday: number; returnedThisMonth: number };
  rows: ReminderView[];
}

export function getToday(ctx: AppContext, date: string = todayPK(ctx.now())): TodayView {
  const rows = ctx.db.prepare(`${REMINDER_SELECT} WHERE r.due_date = ? ORDER BY r.offset_days, c.name, r.id`)
    .all(date) as unknown as ReminderRow[];
  const count = (sql: string, ...args: string[]) => (ctx.db.prepare(sql).get(...args) as { n: number }).n;
  const month = date.slice(0, 7);
  return {
    date,
    counters: {
      dueToday: rows.length,
      sentToday: count(`SELECT COUNT(*) AS n FROM reminder WHERE sent_at IS NOT NULL AND ${PK_DATE("sent_at")} = ?`, date),
      returnedThisMonth: count(`SELECT COUNT(*) AS n FROM reminder WHERE status = 'converted'
        AND substr(COALESCE(${PK_DATE("sent_at")}, due_date), 1, 7) = ?`, month),
    },
    rows: rows.map((r) => toView(ctx, r)),
  };
}

// ---------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------

const conflict = (msg: string) => new HttpError(409, msg);

function requireSendable(ctx: AppContext, id: number): ReminderView {
  const r = getReminder(ctx, id);
  if (!r) throw notFound(`reminder ${id}`);
  if (r.optedOut) throw conflict("customer has not consented to refill reminders (or replied STOP)");
  return r;
}

/** Staff sent it from their own WhatsApp ("Bheja"). Only a pending reminder changes; later statuses are kept. */
export function markSent(ctx: AppContext, id: number): ReminderView {
  const r = requireSendable(ctx, id);
  if (r.status === "pending") {
    ctx.db.prepare("UPDATE reminder SET status = 'sent', sent_at = ?, channel = 'click_to_chat' WHERE id = ?")
      .run(ctx.now().toISOString(), id);
  }
  return getReminder(ctx, id)!;
}

export interface SendOutcome { reminderId: number; delivered: boolean; link?: string; status: ReminderStatus }

/**
 * Send through the configured adapter. If it delivered (Cloud API / simulator) the reminder becomes 'sent' and
 * an outbound wa_message row is recorded; with click-to-chat nothing is sent and the link comes back for staff.
 */
export async function sendReminder(ctx: AppContext, id: number): Promise<SendOutcome> {
  const r = requireSendable(ctx, id);
  if (r.status !== "pending") return { reminderId: id, delivered: false, link: r.waLink, status: r.status };
  const res = await ctx.messaging.send({ to: r.phone, text: r.messageText });
  if (res.delivered) {
    const now = ctx.now().toISOString();
    tx(ctx.db, () => {
      ctx.db.prepare("UPDATE reminder SET status = 'sent', sent_at = ?, channel = ? WHERE id = ? AND status = 'pending'")
        .run(now, ctx.messaging.name, id);
      ctx.db.prepare("INSERT INTO wa_message (customer_phone, direction, kind, body, provider_id, created_at) VALUES (?, 'out', 'text', ?, ?, ?)")
        .run(r.phone, r.messageText, res.providerId ?? null, now);
    });
  }
  return { reminderId: id, delivered: res.delivered, link: res.link ?? r.waLink, status: getReminder(ctx, id)!.status };
}

export interface SendAllResult { date: string; attempted: number; delivered: number; skippedOptedOut: number; results: SendOutcome[] }

/** Send every pending reminder of `date`. Customers who opted out since the run are skipped. */
export async function sendAll(ctx: AppContext, date: string = todayPK(ctx.now())): Promise<SendAllResult> {
  const pending = getToday(ctx, date).rows.filter((r) => r.status === "pending");
  const out: SendAllResult = { date, attempted: 0, delivered: 0, skippedOptedOut: 0, results: [] };
  for (const r of pending) {
    if (r.optedOut) { out.skippedOptedOut++; continue; }
    out.attempted++;
    const res = await sendReminder(ctx, r.reminderId);
    if (res.delivered) out.delivered++;
    out.results.push(res);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Replies (called by the WhatsApp module)
// ---------------------------------------------------------------------------------------------

export interface RefillReplyResult {
  intent: "yes" | "no" | "stop";
  /** the reminder the reply was applied to, if any */
  reminderId: number | null;
  /** for 'yes': the plans to put in a draft order (last basket) */
  duePlans: { planId: number; medicineId: number; lastQtyUnits: number; conditionTag: string | null }[];
}

/** Latest reminder the customer could be answering: newest sent one, else newest pending one. */
function latestOpenReminder(ctx: AppContext, customerId: number): { id: number; due_date: string; status: ReminderStatus } | undefined {
  const q = (status: ReminderStatus) => ctx.db.prepare(`SELECT r.id, r.due_date, r.status FROM reminder r
    JOIN refill_plan p ON p.id = r.refill_plan_id WHERE p.customer_id = ? AND r.status = ?
    ORDER BY r.due_date DESC, r.sent_at DESC, r.id DESC LIMIT 1`).get(customerId, status) as
    { id: number; due_date: string; status: ReminderStatus } | undefined;
  return q("sent") ?? q("pending");
}

/**
 * Apply a customer's WhatsApp reply to their refill reminder.
 *  - 'yes'  → latest sent reminder becomes 'replied'; returns the due plans so a draft order can be made.
 *  - 'no'   → latest sent reminder becomes 'skipped' (no more reminders for this supply).
 *  - 'stop' → refill_reminders consent revoked (source 'whatsapp_stop'); plans stay as they are.
 */
export function handleRefillReply(ctx: AppContext, customerId: number, intent: "yes" | "no" | "stop"): RefillReplyResult {
  if (intent === "stop") {
    recordConsent(ctx, customerId, "refill_reminders", false, "whatsapp_stop");
    return { intent, reminderId: null, duePlans: [] };
  }
  const rem = latestOpenReminder(ctx, customerId);
  if (intent === "no") {
    if (rem) ctx.db.prepare("UPDATE reminder SET status = 'skipped' WHERE id = ?").run(rem.id);
    return { intent, reminderId: rem?.id ?? null, duePlans: [] };
  }
  if (rem) {
    ctx.db.prepare("UPDATE reminder SET status = 'replied', sent_at = COALESCE(sent_at, ?) WHERE id = ?")
      .run(ctx.now().toISOString(), rem.id);
  }
  const plans = duePlansFor(ctx, customerId, rem?.due_date ?? todayPK(ctx.now()));
  return {
    intent, reminderId: rem?.id ?? null,
    duePlans: plans.map((p) => ({ planId: p.id, medicineId: p.medicineId, lastQtyUnits: p.lastQtyUnits, conditionTag: p.conditionTag })),
  };
}

// ---------------------------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------------------------

/** Asia/Karachi is UTC+5 all year (no DST): 09:00 PKT = 04:00 UTC. */
const RUN_HOUR_UTC = 4;

/** Milliseconds from `now` until the next 09:00 Asia/Karachi (strictly in the future). */
export function msUntilNextRun(now: Date): number {
  const next = new Date(now);
  next.setUTCHours(RUN_HOUR_UTC, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - now.getTime();
}

export interface SchedulerHandle { stop(): void }

/**
 * Run the refill job every day at 09:00 Asia/Karachi (setTimeout, re-armed after each run).
 * With autoSend, pending reminders are also sent through the adapter (only useful with Cloud API).
 */
export function startDailyScheduler(
  ctx: AppContext,
  opts: { autoSend?: boolean; onRun?: (r: RunResult) => void; onError?: (e: unknown) => void } = {},
): SchedulerHandle {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const arm = () => {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        const r = buildReminders(ctx, todayPK(ctx.now()));
        if (opts.autoSend) await sendAll(ctx, r.date);
        opts.onRun?.(r);
      } catch (e) {
        (opts.onError ?? ((err) => console.error("refill job failed", err)))(e);
      }
      arm();
    }, msUntilNextRun(ctx.now()));
    timer.unref?.();
  };
  arm();
  return { stop() { stopped = true; if (timer) clearTimeout(timer); } };
}
