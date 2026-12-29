/**
 * Local stand-in for the refills module's `handleRefillReply(ctx, customerId, intent)`.
 * The refills branch will export the real one; swap the import in service.ts when it lands.
 * Works directly on the reminder / refill_plan / consent_event tables.
 */
import type { AppContext } from "../../context.js";
import { recordConsent } from "../core.js";
import { addDays, todayPK } from "../../lib/dates.js";

export type RefillIntent = "yes" | "no" | "stop";
export interface RefillReplyResult {
  /** false when there was no recent sent reminder to answer (yes/no only). */
  handled: boolean;
  reminderId?: number;
  /** Draft order (source 'refill_reply') created for a "yes". */
  orderId?: number;
}

/** How long after sending a reminder a bare "haan" still counts as a reply to it. */
const REPLY_WINDOW_DAYS = 7;

export function handleRefillReplyLocal(ctx: AppContext, customerId: number, intent: RefillIntent): RefillReplyResult {
  const today = todayPK(ctx.now());
  const reminder = ctx.db.prepare(
    `SELECT r.id, r.refill_plan_id FROM reminder r JOIN refill_plan p ON p.id = r.refill_plan_id
     WHERE p.customer_id = ? AND r.status = 'sent' AND r.due_date >= ? ORDER BY r.sent_at DESC, r.id DESC LIMIT 1`,
  ).get(customerId, addDays(today, -REPLY_WINDOW_DAYS)) as { id: number; refill_plan_id: number } | undefined;

  if (intent === "stop") {
    // Opt out of every automated message type, whether or not a reminder is pending.
    for (const purpose of ["refill_reminders", "khata_reminders", "marketing"] as const) {
      recordConsent(ctx, customerId, purpose, false, "whatsapp_stop");
    }
    if (reminder) ctx.db.prepare("UPDATE reminder SET status = 'replied' WHERE id = ?").run(reminder.id);
    return { handled: true, reminderId: reminder?.id };
  }
  if (!reminder) return { handled: false };
  ctx.db.prepare("UPDATE reminder SET status = 'replied' WHERE id = ?").run(reminder.id);
  if (intent === "no") return { handled: true, reminderId: reminder.id };

  // "Haan": draft order with the last basket of every plan due within 3 days (plus the reminded plan).
  const plans = ctx.db.prepare(
    `SELECT p.id, p.medicine_id, p.last_qty_units, m.brand_name FROM refill_plan p JOIN medicine m ON m.id = p.medicine_id
     WHERE p.customer_id = ? AND p.active = 1 AND (p.id = ? OR p.run_out_date <= ?) ORDER BY p.id`,
  ).all(customerId, reminder.refill_plan_id, addDays(today, 3)) as { id: number; medicine_id: number; last_qty_units: number; brand_name: string }[];
  const now = ctx.now().toISOString();
  const orderId = Number(ctx.db.prepare(
    "INSERT INTO orders (customer_id, source, status, reminder_id, created_at) VALUES (?, 'refill_reply', 'draft', ?, ?)",
  ).run(customerId, reminder.id, now).lastInsertRowid);
  const line = ctx.db.prepare("INSERT INTO order_line (order_id, raw_text, medicine_id, qty_units, note) VALUES (?,?,?,?,?)");
  for (const p of plans) line.run(orderId, `refill: ${p.brand_name}`, p.medicine_id, p.last_qty_units, `refill plan ${p.id}`);
  return { handled: true, reminderId: reminder.id, orderId };
}

/** Dose per day of the customer's plan for a medicine, so a fulfilled refill order re-dates the plan. */
export function planDosePerDay(ctx: AppContext, customerId: number, medicineId: number): number | undefined {
  const r = ctx.db.prepare("SELECT dose_per_day FROM refill_plan WHERE customer_id = ? AND medicine_id = ? AND active = 1")
    .get(customerId, medicineId) as { dose_per_day: number } | undefined;
  return r?.dose_per_day;
}
