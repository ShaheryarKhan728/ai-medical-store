import type { AppContext } from "../../context.js";
import { HttpError } from "../../lib/errors.js";
import { todayPK } from "../../lib/dates.js";

export interface MedicineRow {
  id: number; brand_name: string; salt: string; company: string | null; form: string;
  units_per_strip: number; strips_per_box: number; rx_only: number; retail_price_per_unit: number; reorder_level: number;
}
export interface Pick { batchId: number; qtyUnits: number }

export function getMedicine(ctx: AppContext, id: number): MedicineRow | undefined {
  return ctx.db.prepare("SELECT * FROM medicine WHERE id = ?").get(id) as MedicineRow | undefined;
}

/** Sellable stock: active, not expired. */
export function stockUnits(ctx: AppContext, medicineId: number): number {
  const r = ctx.db.prepare(
    "SELECT COALESCE(SUM(qty_units),0) AS q FROM batch WHERE medicine_id = ? AND status = 'active' AND expiry_date > ?",
  ).get(medicineId, todayPK(ctx.now())) as { q: number };
  return r.q;
}

/** First-expiry-first-out picks. Expired batches are never picked. Throws 409 if short. */
export function pickFefo(ctx: AppContext, medicineId: number, qtyUnits: number): Pick[] {
  const batches = ctx.db.prepare(
    `SELECT id, qty_units FROM batch WHERE medicine_id = ? AND status = 'active' AND qty_units > 0 AND expiry_date > ?
     ORDER BY expiry_date, id`,
  ).all(medicineId, todayPK(ctx.now())) as { id: number; qty_units: number }[];
  const picks: Pick[] = [];
  let need = qtyUnits;
  for (const b of batches) {
    if (need <= 0) break;
    const take = Math.min(need, b.qty_units);
    picks.push({ batchId: b.id, qtyUnits: take });
    need -= take;
  }
  if (need > 0) throw new HttpError(409, `insufficient stock for medicine ${medicineId}: short by ${need} units`);
  return picks;
}

export function deductStock(ctx: AppContext, picks: Pick[]): void {
  const st = ctx.db.prepare("UPDATE batch SET qty_units = qty_units - ? WHERE id = ? AND qty_units >= ?");
  for (const p of picks) {
    if (Number(st.run(p.qtyUnits, p.batchId, p.qtyUnits).changes) !== 1) throw new HttpError(409, `batch ${p.batchId} changed`);
  }
}

/** Search by brand or salt; case-insensitive, tolerant of spaces/dashes. */
export function searchMedicines(ctx: AppContext, q: string, limit = 20): (MedicineRow & { stockUnits: number })[] {
  const norm = `%${q.trim().toLowerCase().replace(/[\s\-]+/g, "%")}%`;
  const rows = ctx.db.prepare(
    `SELECT * FROM medicine WHERE lower(brand_name) LIKE ? OR lower(salt) LIKE ? ORDER BY brand_name LIMIT ?`,
  ).all(norm, norm, limit) as unknown as MedicineRow[];
  return rows.map((m) => ({ ...m, stockUnits: stockUnits(ctx, m.id) }));
}

/** Same salt, other brands, in stock, cheapest first. */
export function findSubstitutes(ctx: AppContext, medicineId: number): (MedicineRow & { stockUnits: number })[] {
  const m = getMedicine(ctx, medicineId);
  if (!m) return [];
  const rows = ctx.db.prepare("SELECT * FROM medicine WHERE lower(salt) = lower(?) AND id != ? ORDER BY retail_price_per_unit")
    .all(m.salt, medicineId) as unknown as MedicineRow[];
  return rows.map((r) => ({ ...r, stockUnits: stockUnits(ctx, r.id) })).filter((r) => r.stockUnits > 0);
}

/** Convert a counter quantity (unit / strip / box) to units. */
export function toUnits(m: MedicineRow, qty: number, unit: "unit" | "strip" | "box"): number {
  if (unit === "strip") return qty * m.units_per_strip;
  if (unit === "box") return qty * m.units_per_strip * m.strips_per_box;
  return qty;
}
