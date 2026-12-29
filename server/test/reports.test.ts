import { describe, expect, it } from "vitest";
import { makeTestApp } from "./helpers.js";
import { createSale } from "../src/modules/pos/service.js";
import { searchMedicines } from "../src/modules/inventory/service.js";

describe("reports", () => {
  it("lists staff", async () => {
    const { app } = await makeTestApp();
    const staff = (await app.inject("/api/staff")).json() as { role: string }[];
    expect(staff.filter((s) => s.role === "pharmacist")).toHaveLength(1);
  });

  it("summary: sales by channel, refill revenue and return rate, demand, khata", async () => {
    const { app, ctx } = await makeTestApp();
    const panadol = searchMedicines(ctx, "panadol")[0]!;
    const norvasc = searchMedicines(ctx, "norvasc")[0]!;
    createSale(ctx, { paymentMethod: "cash", lines: [{ medicineId: panadol.id, qty: 2, unit: "strip" }] });
    // a refill reminder that converted, and one sent with no reply
    const plan = Number(ctx.db.prepare(`INSERT INTO refill_plan (customer_id, medicine_id, dose_per_day, last_qty_units,
      last_purchase_date, run_out_date) VALUES (1, ?, 1, 30, '2026-12-01', '2026-12-31')`).run(norvasc.id).lastInsertRowid);
    const r1 = Number(ctx.db.prepare(`INSERT INTO reminder (refill_plan_id, due_date, offset_days, status, message_text)
      VALUES (?, '2026-12-28', 3, 'sent', 'x')`).run(plan).lastInsertRowid);
    ctx.db.prepare(`INSERT INTO reminder (refill_plan_id, due_date, offset_days, status, message_text) VALUES (?, '2026-12-29', 1, 'sent', 'y')`).run(plan);
    const sale = createSale(ctx, { customerId: 1, paymentMethod: "khata", pharmacistId: 2, channel: "refill", reminderId: r1,
      lines: [{ medicineId: norvasc.id, qty: 3, unit: "strip" }] });
    ctx.db.prepare("INSERT INTO demand_miss (medicine_id, raw_text, created_at) VALUES (NULL, 'Calamox 625', '2026-12-29T05:00:00Z')").run();
    ctx.db.prepare("INSERT INTO demand_miss (medicine_id, raw_text, created_at) VALUES (NULL, 'calamox 625 ', '2026-12-29T06:00:00Z')").run();

    const s = (await app.inject("/api/reports/summary")).json();
    expect(s.from).toBe("2026-12-01");
    expect(s.to).toBe("2026-12-29");
    expect(s.salesByChannel.counter).toBe(20 * 250);
    expect(s.salesByChannel.refill).toBe(sale.total);
    expect(s.refillRevenue).toBe(sale.total);
    expect(s.remindersSent).toBe(2);
    expect(s.returned).toBe(1);
    expect(s.replies).toBe(1);
    expect(s.returnRate).toBe(0.5);
    expect(s.outOfStockDemand).toEqual([{ medicineId: null, brandName: null, rawText: "calamox 625", count: 2 }]);
    expect(s.khataOutstanding).toBe(sale.total);
    expect(s.expiringStockValue).toBeGreaterThan(0);
    expect((await app.inject("/api/reports/summary?from=2026-12")).statusCode).toBe(400);
  });
});
