import type { AppContext } from "../../context.js";
import { todayPK } from "../../lib/dates.js";
import { expirySummary } from "../inventory/service.js";
import { khataOutstandingTotal, salesSummary } from "../pos/service.js";

export interface ReportSummary {
  from: string; to: string;
  salesByChannel: Record<"counter" | "whatsapp" | "refill", number>;
  salesTotal: number; salesCount: number;
  refillRevenue: number;        // paisa: sales that came from a refill reminder
  remindersSent: number;
  replies: number;
  returned: number;             // reminders that turned into a sale ("Wapas aaye")
  returnRate: number;           // returned / remindersSent, 0..1
  outOfStockDemand: { medicineId: number | null; brandName: string | null; rawText: string | null; count: number }[];
  expiringStockValue: number;   // paisa at cost, within 90 days (not yet expired)
  expiredStockValue: number;
  khataOutstanding: number;
}

const SENT = "('sent','replied','converted','skipped')";
const ANSWERED = "('replied','converted','skipped')";

/** Owner report for an inclusive Asia/Karachi date range (default: this month to today). */
export function reportSummary(ctx: AppContext, from?: string, to?: string): ReportSummary {
  const today = todayPK(ctx.now());
  const f = from ?? today.slice(0, 8) + "01";
  const t = to ?? today;
  const sales = salesSummary(ctx, f, t);
  const count = (sql: string) => (ctx.db.prepare(sql).get(f, t) as { n: number }).n;
  const remindersSent = count(`SELECT COUNT(*) AS n FROM reminder WHERE status IN ${SENT} AND due_date BETWEEN ? AND ?`);
  const replies = count(`SELECT COUNT(*) AS n FROM reminder WHERE status IN ${ANSWERED} AND due_date BETWEEN ? AND ?`);
  const returned = count(`SELECT COUNT(*) AS n FROM reminder WHERE status = 'converted' AND due_date BETWEEN ? AND ?`);
  const refillRevenue = (ctx.db.prepare(
    `SELECT COALESCE(SUM(s.total),0) AS n FROM sale s
     WHERE s.sale_date BETWEEN ? AND ?
       AND (s.channel = 'refill' OR s.id IN (SELECT converted_sale_id FROM reminder WHERE converted_sale_id IS NOT NULL))`,
  ).get(f, t) as { n: number }).n;
  const outOfStockDemand = (ctx.db.prepare(
    `SELECT d.medicine_id AS medicineId, m.brand_name AS brandName,
            CASE WHEN d.medicine_id IS NULL THEN lower(trim(d.raw_text)) END AS rawText, COUNT(*) AS count
     FROM demand_miss d LEFT JOIN medicine m ON m.id = d.medicine_id
     WHERE substr(d.created_at, 1, 10) BETWEEN ? AND ?
     GROUP BY d.medicine_id, CASE WHEN d.medicine_id IS NULL THEN lower(trim(d.raw_text)) END
     ORDER BY count DESC LIMIT 20`,
  ).all(f, t)) as ReportSummary["outOfStockDemand"];
  const exp = expirySummary(ctx);
  return {
    from: f, to: t,
    salesByChannel: sales.byChannel, salesTotal: sales.total, salesCount: sales.count,
    refillRevenue, remindersSent, replies, returned,
    returnRate: remindersSent ? Math.round((returned / remindersSent) * 1000) / 1000 : 0,
    outOfStockDemand,
    expiringStockValue: exp.within90Value, expiredStockValue: exp.expiredValue,
    khataOutstanding: khataOutstandingTotal(ctx),
  };
}
