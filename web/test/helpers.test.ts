import { describe, expect, it } from "vitest";
import { asArray, camelize, type Order } from "../src/api";
import { fefoBatch } from "../src/pages/Counter";
import { bandTotals } from "../src/pages/Expiry";
import { sortOrders } from "../src/pages/Orders";
import { channelSales } from "../src/pages/Reports";

describe("api helpers", () => {
  it("camelizes snake_case rows deeply", () => {
    expect(camelize({ brand_name: "Panadol", batches: [{ expiry_date: "2027-02-15" }], stockUnits: 5 })).toEqual({
      brandName: "Panadol",
      batches: [{ expiryDate: "2027-02-15" }],
      stockUnits: 5,
    });
  });
  it("unwraps arrays from wrapper objects", () => {
    expect(asArray([1, 2])).toEqual([1, 2]);
    expect(asArray({ customers: [1] }, "customers")).toEqual([1]);
    expect(asArray({ total: 3 })).toEqual([]);
  });
});

describe("page helpers", () => {
  it("puts needs_review orders first, newest first within a status", () => {
    const o = (id: number, status: Order["status"], createdAt: string) => ({ id, status, createdAt }) as Order;
    const sorted = sortOrders([o(1, "fulfilled", "2026-12-29T01"), o(2, "needs_review", "2026-12-28"), o(3, "needs_review", "2026-12-29")]);
    expect(sorted.map((x) => x.id)).toEqual([3, 2, 1]);
  });
  it("totals expiry value per band", () => {
    const t = bandTotals([
      { band: "expired", valuePaisa: 100 },
      { band: "30", valuePaisa: 50 },
      { band: "30", valuePaisa: 25 },
    ] as never);
    expect(t).toMatchObject({ expired: 100, "30": 75, "60": 0, "90": 0 });
  });
  it("picks the earliest unexpired active batch (FEFO)", () => {
    const b = fefoBatch(
      [
        { id: 1, batchNo: "OLD", expiryDate: "2026-12-01", qtyUnits: 10 },
        { id: 2, batchNo: "B", expiryDate: "2028-01-01", qtyUnits: 10 },
        { id: 3, batchNo: "A", expiryDate: "2027-02-15", qtyUnits: 10 },
        { id: 4, batchNo: "RET", expiryDate: "2027-01-01", qtyUnits: 10, status: "returned" },
        { id: 5, batchNo: "EMPTY", expiryDate: "2027-01-02", qtyUnits: 0 },
      ],
      "2026-12-29",
    );
    expect(b?.batchNo).toBe("A");
  });
  it("normalises salesByChannel from a map or an array", () => {
    expect(channelSales({ salesByChannel: { counter: 500, whatsapp: { total: 200, count: 2 } } })).toEqual([
      { channel: "counter", total: 500 },
      { channel: "whatsapp", total: 200, count: 2 },
    ]);
    expect(channelSales({ salesByChannel: [{ channel: "refill", total: 9 }] })).toEqual([{ channel: "refill", total: 9 }]);
  });
});
