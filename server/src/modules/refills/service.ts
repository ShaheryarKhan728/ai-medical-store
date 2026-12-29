import type { AppContext } from "../../context.js";
import { addDays } from "../../lib/dates.js";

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
