import { describe, expect, it } from "vitest";
import { makeTestApp } from "./helpers.js";
import { pickFefo, findSubstitutes, searchMedicines } from "../src/modules/inventory/service.js";
import { createSale } from "../src/modules/pos/service.js";
import { computeRunOut } from "../src/modules/refills/service.js";

describe("shared services", () => {
  it("FEFO picks earliest expiry first", async () => {
    const { ctx } = await makeTestApp();
    const panadol = searchMedicines(ctx, "panadol")[0]!;
    const picks = pickFefo(ctx, panadol.id, 350);
    expect(picks).toHaveLength(2);
    expect(picks[0]!.qtyUnits).toBe(300); // PN2401 expires first
    expect(() => pickFefo(ctx, panadol.id, 10_000)).toThrow(/insufficient/);
  });

  it("salt search and substitutes", async () => {
    const { ctx } = await makeTestApp();
    const norvasc = searchMedicines(ctx, "norvasc")[0]!;
    expect(searchMedicines(ctx, "amlodipine").map((m) => m.brand_name)).toContain("Amlopin 5");
    expect(findSubstitutes(ctx, norvasc.id).map((m) => m.brand_name)).toEqual(["Amlopin 5"]);
  });

  it("run-out date", () => {
    expect(computeRunOut("2026-12-28", 30, 1)).toBe("2027-01-27");
    expect(computeRunOut("2026-12-28", 60, 2)).toBe("2027-01-27");
  });

  it("sale with Rx gating, khata and refill enrolment", async () => {
    const { ctx } = await makeTestApp();
    const norvasc = searchMedicines(ctx, "norvasc")[0]!;
    expect(() => createSale(ctx, { customerId: 1, paymentMethod: "cash", lines: [{ medicineId: norvasc.id, qty: 3, unit: "strip" }] }))
      .toThrow(/Rx-only/);
    const r = createSale(ctx, { customerId: 1, paymentMethod: "khata", pharmacistId: 2,
      lines: [{ medicineId: norvasc.id, qty: 3, unit: "strip", dosePerDay: 1, conditionTag: "BP" }] });
    expect(r.total).toBe(30 * 3500);
    expect(r.refillPlans[0]!.runOutDate).toBe("2027-01-28");
    const k = ctx.db.prepare("SELECT SUM(amount) AS a FROM khata_entry WHERE customer_id = 1").get() as { a: number };
    expect(k.a).toBe(r.total);
  });
});
