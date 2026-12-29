import { z } from "zod";
import type { AppContext } from "../../context.js";
import { tx } from "../../db/db.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { todayPK } from "../../lib/dates.js";
import { deductStock, getMedicine, pickFefo, toUnits } from "../inventory/service.js";
import { markConverted, upsertPlanFromSale } from "../refills/service.js";
import { hasConsent } from "../core.js";

export const saleInput = z.object({
  customerId: z.number().int().optional(),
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
  saleId: number; total: number; subtotal: number;
  lines: { medicineId: number; brandName: string; qtyUnits: number; unitPrice: number; lineTotal: number }[];
  refillPlans: { medicineId: number; runOutDate: string }[];
}

/** Core sale: FEFO stock deduction, Rx gating, khata debit, refill enrolment. All-or-nothing. */
export function createSale(ctx: AppContext, input: SaleInput): SaleResult {
  const s = saleInput.parse(input);
  if (s.paymentMethod === "khata" && !s.customerId) throw badRequest("khata sale needs a customer");
  const saleDate = todayPK(ctx.now());
  return tx(ctx.db, () => {
    const priced = s.lines.map((l) => {
      const m = getMedicine(ctx, l.medicineId);
      if (!m) throw notFound(`medicine ${l.medicineId}`);
      if (m.rx_only && !s.pharmacistId) throw badRequest(`${m.brand_name} is Rx-only: a pharmacist must approve`);
      const qtyUnits = toUnits(m, l.qty, l.unit);
      const picks = pickFefo(ctx, m.id, qtyUnits);
      return { l, m, qtyUnits, picks, lineTotal: qtyUnits * m.retail_price_per_unit };
    });
    const subtotal = priced.reduce((a, p) => a + p.lineTotal, 0);
    const discount = Math.min(s.discount, subtotal);
    const total = subtotal - discount;
    const saleId = Number(ctx.db.prepare(`INSERT INTO sale (customer_id, channel, subtotal, discount, total, payment_method,
      staff_id, order_id, sale_date, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(s.customerId ?? null, s.channel, subtotal, discount, total, s.paymentMethod, s.staffId ?? s.pharmacistId ?? null,
        s.orderId ?? null, saleDate, ctx.now().toISOString()).lastInsertRowid);
    const lineSt = ctx.db.prepare("INSERT INTO sale_line (sale_id, medicine_id, batch_id, qty_units, unit_price, line_total) VALUES (?,?,?,?,?,?)");
    for (const p of priced) {
      deductStock(ctx, p.picks);
      for (const pk of p.picks) lineSt.run(saleId, p.m.id, pk.batchId, pk.qtyUnits, p.m.retail_price_per_unit, pk.qtyUnits * p.m.retail_price_per_unit);
    }
    if (s.paymentMethod === "khata" && total > 0) {
      ctx.db.prepare("INSERT INTO khata_entry (customer_id, kind, amount, sale_id, created_at) VALUES (?, 'debit', ?, ?, ?)")
        .run(s.customerId!, total, saleId, ctx.now().toISOString());
    }
    const refillPlans: SaleResult["refillPlans"] = [];
    if (s.customerId && hasConsent(ctx, s.customerId, "refill_reminders")) {
      for (const p of priced) {
        if (!p.l.dosePerDay) continue;
        const plan = upsertPlanFromSale(ctx, { customerId: s.customerId, medicineId: p.m.id, qtyUnits: p.qtyUnits,
          dosePerDay: p.l.dosePerDay, saleId, saleDate, conditionTag: p.l.conditionTag });
        refillPlans.push({ medicineId: p.m.id, runOutDate: plan.runOutDate });
      }
    }
    if (s.reminderId) markConverted(ctx, s.reminderId, saleId);
    return {
      saleId, total, subtotal, refillPlans,
      lines: priced.map((p) => ({ medicineId: p.m.id, brandName: p.m.brand_name, qtyUnits: p.qtyUnits, unitPrice: p.m.retail_price_per_unit, lineTotal: p.lineTotal })),
    };
  });
}
