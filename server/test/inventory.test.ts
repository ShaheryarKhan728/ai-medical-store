import { describe, expect, it } from "vitest";
import { makeTestApp } from "./helpers.js";
import {
  expiryBand, expirySummary, findSubstitutes, nearestExpiry, parseCsv, parseExpiry, parseRupees, pickFefo, deductStock,
  searchMedicines, searchTokens, stockUnits,
} from "../src/modules/inventory/service.js";
import type { AppContext } from "../src/context.js";

// Seeded clock: 2026-12-29 (PKT). Seed medicine ids follow seed order: 1 Panadol, 2 Calpol, 3 Brufen 400, 4 Norvasc 5,
// 5 Amlopin 5, 6 Glucophage 500, 7 Neodipar 500, ... 19 Voltral Emulgel. Supplier 1 = Muller & Phipps.
const PANADOL = 1, CALPOL = 2, BRUFEN = 3, NORVASC = 4, AMLOPIN = 5, VOLTRAL = 19;

const brands = (rows: { brand_name: string }[]) => rows.map((r) => r.brand_name);
const batchId = (ctx: AppContext, no: string) =>
  (ctx.db.prepare("SELECT id FROM batch WHERE batch_no = ?").get(no) as { id: number }).id;

describe("fuzzy medicine search", () => {
  it("tokenises letter/digit run-ons", () => {
    expect(searchTokens("Panadol500")).toEqual(["panadol", "500"]);
    expect(searchTokens("Amlo-5 mg")).toEqual(["amlo", "5", "mg"]);
  });

  it("matches brand, salt, run-ons, prefixes and one-letter typos", async () => {
    const { ctx } = await makeTestApp();
    expect(brands(searchMedicines(ctx, "panadol"))[0]).toBe("Panadol");
    expect(brands(searchMedicines(ctx, "PANADOL"))[0]).toBe("Panadol");
    expect(brands(searchMedicines(ctx, "panadol500"))[0]).toBe("Panadol");
    expect(brands(searchMedicines(ctx, "panadol 500"))[0]).toBe("Panadol");
    expect(brands(searchMedicines(ctx, "amlo 5")).sort()).toEqual(["Amlopin 5", "Norvasc 5"]);
    expect(brands(searchMedicines(ctx, "panadl"))).toContain("Panadol"); // deletion
    expect(brands(searchMedicines(ctx, "panadool"))).toContain("Panadol"); // insertion
    expect(brands(searchMedicines(ctx, "nrovasc"))).toContain("Norvasc 5"); // transposition
    expect(brands(searchMedicines(ctx, "amlodipin"))).toEqual(expect.arrayContaining(["Amlopin 5", "Norvasc 5"]));
    expect(brands(searchMedicines(ctx, "paracetamol")).sort()).toEqual(["Calpol", "Panadol"]);
    expect(brands(searchMedicines(ctx, "glucophage-500"))[0]).toBe("Glucophage 500");
    expect(brands(searchMedicines(ctx, "metformin 500")).sort()).toEqual(["Glucophage 500", "Neodipar 500"]);
  });

  it("does not over-match", async () => {
    const { ctx } = await makeTestApp();
    expect(searchMedicines(ctx, "xyzzy")).toEqual([]);
    expect(searchMedicines(ctx, "norvasc 10")).toEqual([]); // numbers must match exactly
    expect(brands(searchMedicines(ctx, "risk"))).toEqual([]); // 4 letters: no typo tolerance
    expect(brands(searchMedicines(ctx, "panadol")).length).toBe(1);
  });

  it("empty query lists catalogue, limit respected, barcode exact", async () => {
    const { ctx } = await makeTestApp();
    expect(searchMedicines(ctx, "").length).toBe(20);
    expect(searchMedicines(ctx, "", 5).length).toBe(5);
    ctx.db.prepare("UPDATE medicine SET barcode = '8961100123456' WHERE id = ?").run(CALPOL);
    expect(brands(searchMedicines(ctx, "8961100123456"))).toEqual(["Calpol"]);
  });

  it("GET /medicines returns stockUnits and nearestExpiry", async () => {
    const { app } = await makeTestApp();
    const res = await app.inject("/api/inventory/medicines?q=panadol");
    expect(res.statusCode).toBe(200);
    const [p] = res.json();
    expect(p).toMatchObject({ id: PANADOL, brand_name: "Panadol", stockUnits: 900, nearestExpiry: "2027-02-15" });
    const all = (await app.inject("/api/inventory/medicines?limit=100")).json();
    expect(all).toHaveLength(20);
    expect((await app.inject("/api/inventory/medicines?limit=0")).statusCode).toBe(400);
  });

  it("nearestExpiry skips expired, empty and inactive batches", async () => {
    const { ctx } = await makeTestApp({ now: "2027-02-20T04:00:00Z" });
    // PN2401 (2027-02-15) has expired by now
    expect(nearestExpiry(ctx, PANADOL)).toBe("2028-06-30");
    expect(stockUnits(ctx, PANADOL)).toBe(600);
    ctx.db.prepare("UPDATE batch SET qty_units = 0 WHERE batch_no = 'PN2507'").run();
    expect(nearestExpiry(ctx, PANADOL)).toBeNull();
  });
});

describe("catalogue", () => {
  it("creates, rejects duplicates and validates", async () => {
    const { app } = await makeTestApp();
    const res = await app.inject({ method: "POST", url: "/api/inventory/medicines", payload: {
      brandName: "Arinac Forte", salt: "Ibuprofen + Pseudoephedrine", company: "Abbott", unitsPerStrip: 10, stripsPerBox: 2,
      retailPricePerUnit: 1200, reorderLevel: 40 } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ brand_name: "Arinac Forte", form: "tablet", rx_only: 0, stockUnits: 0, nearestExpiry: null });
    const dup = await app.inject({ method: "POST", url: "/api/inventory/medicines", payload: { brandName: "arinac forte", salt: "ibuprofen + pseudoephedrine" } });
    expect(dup.statusCode).toBe(409);
    const bad = await app.inject({ method: "POST", url: "/api/inventory/medicines", payload: { brandName: "", salt: "x", form: "pill" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("validation");
  });

  it("patches fields", async () => {
    const { app } = await makeTestApp();
    const res = await app.inject({ method: "PATCH", url: `/api/inventory/medicines/${BRUFEN}`, payload: { reorderLevel: 100, rxOnly: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ reorder_level: 100, rx_only: 1, retail_price_per_unit: 900 });
    expect((await app.inject({ method: "PATCH", url: `/api/inventory/medicines/${BRUFEN}`, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: `/api/inventory/medicines/999`, payload: { reorderLevel: 1 } })).statusCode).toBe(404);
    const dup = await app.inject({ method: "PATCH", url: `/api/inventory/medicines/${CALPOL}`, payload: { brandName: "Panadol" } });
    expect(dup.statusCode).toBe(409);
  });

  it("detail includes batches earliest-expiry first", async () => {
    const { app } = await makeTestApp();
    const res = await app.inject(`/api/inventory/medicines/${PANADOL}`);
    expect(res.statusCode).toBe(200);
    const m = res.json();
    expect(m.stockUnits).toBe(900);
    expect(m.batches.map((b: { batchNo: string }) => b.batchNo)).toEqual(["PN2401", "PN2507"]);
    expect(m.batches[0]).toMatchObject({ expiryDate: "2027-02-15", daysLeft: 48, qtyUnits: 300, costPricePerUnit: 180,
      valuePaisa: 54000, supplierName: "Muller & Phipps", status: "active", expired: false });
    expect((await app.inject("/api/inventory/medicines/999")).statusCode).toBe(404);
    expect((await app.inject("/api/inventory/medicines/abc")).statusCode).toBe(400);
  });

  it("substitutes: same salt, in stock, cheapest first", async () => {
    const { app, ctx } = await makeTestApp();
    expect((await app.inject(`/api/inventory/medicines/${NORVASC}/substitutes`)).json().map((m: { brand_name: string }) => m.brand_name))
      .toEqual(["Amlopin 5"]);
    expect(brands(findSubstitutes(ctx, PANADOL))).toEqual(["Calpol"]);
    // out-of-stock substitute is hidden
    ctx.db.prepare("UPDATE batch SET qty_units = 0 WHERE medicine_id = ?").run(AMLOPIN);
    expect(findSubstitutes(ctx, NORVASC)).toEqual([]);
    // two in-stock substitutes sorted by price
    ctx.db.prepare("INSERT INTO medicine (brand_name, salt, retail_price_per_unit) VALUES ('Paracet', 'paracetamol 500mg', 100)").run();
    const pid = (ctx.db.prepare("SELECT id FROM medicine WHERE brand_name = 'Paracet'").get() as { id: number }).id;
    ctx.db.prepare("INSERT INTO batch (medicine_id, batch_no, expiry_date, qty_units) VALUES (?, 'X1', '2028-01-01', 10)").run(pid);
    expect(brands(findSubstitutes(ctx, PANADOL))).toEqual(["Paracet", "Calpol"]);
    expect((await app.inject(`/api/inventory/medicines/999/substitutes`)).statusCode).toBe(404);
  });

  it("suppliers list and create", async () => {
    const { app } = await makeTestApp();
    expect((await app.inject("/api/inventory/suppliers")).json()).toHaveLength(2);
    const res = await app.inject({ method: "POST", url: "/api/inventory/suppliers", payload: { name: "Ali Pharma", phone: "0300-7654321" } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: "Ali Pharma", phone: "+923007654321" });
    const land = await app.inject({ method: "POST", url: "/api/inventory/suppliers", payload: { name: "Land", phone: "042-35700000" } });
    expect(land.json().phone).toBe("+924235700000");
    expect((await app.inject({ method: "POST", url: "/api/inventory/suppliers", payload: { name: "Bad", phone: "12" } })).statusCode).toBe(400);
  });
});

describe("purchases", () => {
  it("receives batches and they become sellable", async () => {
    const { app, ctx } = await makeTestApp();
    const res = await app.inject({ method: "POST", url: "/api/inventory/purchases", payload: { supplierId: 2, lines: [
      { medicineId: BRUFEN, batchNo: "BR2601", expiryDate: "2028-12-31", qtyUnits: 3, unit: "box", costPricePerUnit: 720 },
      { medicineId: CALPOL, batchNo: "CP2601", expiryDate: "2028-10-31", qtyUnits: 100, costPricePerUnit: 150 },
    ] } });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.batches).toHaveLength(2);
    expect(body.batches[0]).toMatchObject({ medicineId: BRUFEN, qtyUnits: 90, merged: false });
    expect(body.totalCostPaisa).toBe(90 * 720 + 100 * 150);
    expect(stockUnits(ctx, BRUFEN)).toBe(180);
    const row = ctx.db.prepare("SELECT * FROM batch WHERE id = ?").get(body.batches[0].batchId) as { supplier_id: number; received_at: string };
    expect(row.supplier_id).toBe(2);
    expect(row.received_at).toBe("2026-12-29T04:00:00.000Z");
  });

  it("merges a re-delivered batch with weighted-average cost", async () => {
    const { app, ctx } = await makeTestApp();
    const res = await app.inject({ method: "POST", url: "/api/inventory/purchases", payload: { lines: [
      { medicineId: PANADOL, batchNo: "PN2507", expiryDate: "2028-06-30", qtyUnits: 200, costPricePerUnit: 230 }] } });
    expect(res.statusCode).toBe(201);
    expect(res.json().batches[0]).toMatchObject({ merged: true, qtyUnits: 800 });
    const b = ctx.db.prepare("SELECT cost_price_per_unit AS c FROM batch WHERE batch_no = 'PN2507'").get() as { c: number };
    expect(b.c).toBe(200); // (600*190 + 200*230) / 800
  });

  it("rejects past/today expiry, bad dates, unknown ids, and is all-or-nothing", async () => {
    const { app, ctx } = await makeTestApp();
    const post = (payload: unknown) => app.inject({ method: "POST", url: "/api/inventory/purchases", payload: payload as object });
    const good = { medicineId: CALPOL, batchNo: "OK1", expiryDate: "2028-01-01", qtyUnits: 10, costPricePerUnit: 100 };
    const today = await post({ lines: [good, { ...good, batchNo: "T", expiryDate: "2026-12-29" }] });
    expect(today.statusCode).toBe(400);
    expect(today.json().error).toMatch(/line 2.*future/);
    expect((await post({ lines: [{ ...good, expiryDate: "2025-06-30" }] })).statusCode).toBe(400);
    expect((await post({ lines: [{ ...good, expiryDate: "2027-02-30" }] })).statusCode).toBe(400);
    expect((await post({ lines: [{ ...good, expiryDate: "31/12/2028" }] })).statusCode).toBe(400);
    expect((await post({ lines: [{ ...good, qtyUnits: 0 }] })).statusCode).toBe(400);
    expect((await post({ lines: [{ ...good, batchNo: " " }] })).statusCode).toBe(400);
    expect((await post({ lines: [] })).statusCode).toBe(400);
    expect((await post({ lines: [{ ...good, medicineId: 999 }] })).statusCode).toBe(404);
    expect((await post({ supplierId: 99, lines: [good] })).statusCode).toBe(404);
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM batch WHERE batch_no = 'OK1'").get()).toEqual({ n: 0 });
  });
});

describe("CSV import", () => {
  const HEADER = "brand_name,salt,company,form,units_per_strip,strips_per_box,rx_only,retail_price_rs,batch_no,expiry_date,qty_units,cost_price_rs";

  it("parses quoted fields, escaped quotes, embedded commas/newlines and CRLF", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n"multi\nline",z\n\n')).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["multi\nline", "z"]]);
    expect(parseCsv("\ufeffa,b\n1,")).toEqual([["a", "b"], ["1", ""]]);
  });

  it("parses rupees and expiry formats", () => {
    expect(parseRupees("Rs 1,250.50")).toBe(125050);
    expect(parseRupees("2.5")).toBe(250);
    expect(parseRupees("PKR 35")).toBe(3500);
    expect(parseRupees("abc")).toBeNull();
    expect(parseRupees("-5")).toBeNull();
    expect(parseExpiry("2028-03-31")).toBe("2028-03-31");
    expect(parseExpiry("31/03/2028")).toBe("2028-03-31");
    expect(parseExpiry("02/2028")).toBe("2028-02-29");
    expect(parseExpiry("12/27")).toBe("2027-12-31");
    expect(parseExpiry("2027-11")).toBe("2027-11-30");
    expect(parseExpiry("2027-02-30")).toBeNull();
    expect(parseExpiry("13/2027")).toBeNull();
    expect(parseExpiry("soon")).toBeNull();
  });

  it("upserts medicines, adds batches, reports per-row errors", async () => {
    const { app, ctx } = await makeTestApp();
    const csv = [
      HEADER,
      `Panadol,Paracetamol 500mg,GSK,tablet,10,20,no,"Rs 2.75",PN2601,2028-12-31,200,"1.90"`, // update + batch
      `"Arinac Forte","Ibuprofen 200mg + Pseudoephedrine 30mg",Abbott,tablet,10,2,0,12,AF01,06/2028,40,9.5`, // create
      `"Arinac Forte","Ibuprofen 200mg + Pseudoephedrine 30mg",,,,,,,AF02,2029-01-31,20,9`, // same med, 2nd batch
      `"Cac-1000 Plus","Calcium, Vitamin C",GSK,"other",1,10,no,"Rs 1,050",,,,`, // create, no batch, comma in salt
      `Expired,Old salt,X,tablet,10,1,0,5,EX1,2026-12-01,10,3`, // error: expiry in past
      `NoQty,Some salt,X,tablet,10,1,0,5,NQ1,2028-01-01,,3`, // error: qty
      `,Missing brand,X,tablet,10,1,0,5,,,,`, // error
      `BadForm,Salt,X,pill,10,1,0,5,,,,`, // error
      `BadPrice,Salt,X,tablet,10,1,0,abc,,,,`, // error
      `BadRx,Salt,X,tablet,10,1,maybe,5,,,,`, // error
      `Orphan,Salt,X,tablet,10,1,0,5,,2028-01-01,10,`, // error: qty without batch
    ].join("\r\n");
    const res = await app.inject({ method: "POST", url: "/api/inventory/import?supplierId=2", headers: { "content-type": "text/csv" }, payload: csv });
    expect(res.statusCode).toBe(200);
    const r = res.json();
    expect(r).toMatchObject({ created: 2, updated: 1, batches: 3, rows: 11 });
    expect(r.errors.map((e: { row: number }) => e.row)).toEqual([6, 7, 8, 9, 10, 11, 12]);
    expect(r.errors[0].error).toMatch(/future/);
    const panadol = ctx.db.prepare("SELECT * FROM medicine WHERE id = ?").get(PANADOL) as { retail_price_per_unit: number };
    expect(panadol.retail_price_per_unit).toBe(275);
    expect(stockUnits(ctx, PANADOL)).toBe(1100);
    const arinac = searchMedicines(ctx, "arinac")[0]!;
    expect(arinac).toMatchObject({ company: "Abbott", strips_per_box: 2, retail_price_per_unit: 1200, stockUnits: 60, nearestExpiry: "2028-06-30" });
    const cac = searchMedicines(ctx, "cac 1000")[0]!;
    expect(cac).toMatchObject({ salt: "Calcium, Vitamin C", form: "other", retail_price_per_unit: 105000, stockUnits: 0 });
    const b = ctx.db.prepare("SELECT supplier_id, cost_price_per_unit FROM batch WHERE batch_no = 'AF01'").get();
    expect(b).toEqual({ supplier_id: 2, cost_price_per_unit: 950 });
    expect(searchMedicines(ctx, "badform")).toEqual([]);
  });

  it("accepts JSON {csv}, any column order, and rejects bad input", async () => {
    const { app } = await makeTestApp();
    const ok = await app.inject({ method: "POST", url: "/api/inventory/import", payload: { csv: "salt,brand_name\nAmlodipine 10mg,Norvasc 10\n" } });
    expect(ok.json()).toMatchObject({ created: 1, updated: 0, batches: 0, errors: [] });
    const again = await app.inject({ method: "POST", url: "/api/inventory/import", payload: { csv: "salt,brand_name\nAMLODIPINE 10MG,norvasc 10\n" } });
    expect(again.json()).toMatchObject({ created: 0, updated: 1 });
    expect((await app.inject({ method: "POST", url: "/api/inventory/import", payload: { csv: "brand,price\nx,1" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/inventory/import", payload: { csv: "" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/inventory/import", headers: { "content-type": "text/plain" }, payload: "brand_name,salt\nA,B" })).json().created).toBe(1);
    expect((await app.inject({ method: "POST", url: "/api/inventory/import?supplierId=99", payload: { csv: "brand_name,salt\nA,B" } })).statusCode).toBe(404);
  });
});

describe("expiry radar", () => {
  it("bands", () => {
    expect([-3, 0, 1, 30, 31, 60, 61, 90, 91].map(expiryBand)).toEqual(["expired", "expired", "30", "30", "60", "60", "90", "90", "later"]);
  });

  it("lists batches within 90 days sorted by days left with value at cost", async () => {
    const { app } = await makeTestApp();
    const res = await app.inject("/api/inventory/expiry");
    expect(res.statusCode).toBe(200);
    const items = res.json();
    expect(items.map((i: { batchNo: string }) => i.batchNo)).toEqual(["VE2401", "BR2411", "TX2409", "PN2401", "GL2412"]);
    expect(items[0]).toMatchObject({ medicineId: VOLTRAL, brandName: "Voltral Emulgel", expiryDate: "2027-01-17", daysLeft: 19,
      qtyUnits: 6, valuePaisa: 6 * 35000, band: "30" });
    expect(items.map((i: { band: string }) => i.band)).toEqual(["30", "30", "60", "60", "90"]);
    expect((await app.inject("/api/inventory/expiry?within=30")).json()).toHaveLength(2);
    expect((await app.inject("/api/inventory/expiry?within=-1")).statusCode).toBe(400);
  });

  it("shows expired stock, skips empty and inactive batches", async () => {
    const { app, ctx } = await makeTestApp({ now: "2027-01-25T04:00:00Z" });
    ctx.db.prepare("UPDATE batch SET qty_units = 0 WHERE batch_no = 'BR2411'").run();
    const items = (await app.inject("/api/inventory/expiry?within=30")).json();
    expect(items[0]).toMatchObject({ batchNo: "VE2401", daysLeft: -8, band: "expired" });
    expect(items.map((i: { batchNo: string }) => i.batchNo)).not.toContain("BR2411");
    await app.inject({ method: "POST", url: `/api/inventory/batches/${batchId(ctx, "VE2401")}/action`, payload: { action: "write_off" } });
    expect((await app.inject("/api/inventory/expiry?within=30")).json().map((i: { batchNo: string }) => i.batchNo)).not.toContain("VE2401");
  });

  it("expirySummary for reports", async () => {
    const { ctx } = await makeTestApp();
    const s = expirySummary(ctx);
    const v30 = 6 * 35000 + 90 * 700;
    expect(s).toEqual({ expiredValue: 0, within30Value: v30, within90Value: v30 + 100 * 220 + 300 * 180 + 150 * 450, count: 5 });
    const later = await makeTestApp({ now: "2027-01-18T04:00:00Z" });
    const s2 = expirySummary(later.ctx);
    expect(s2.expiredValue).toBe(6 * 35000);
    expect(s2.within30Value).toBe(90 * 700 + 100 * 220 + 300 * 180); // BR2411, TX2409, PN2401 (by 2027-02-17)
  });

  it("FEFO never picks expired stock", async () => {
    const { ctx } = await makeTestApp({ now: "2027-02-15T04:00:00Z" }); // PN2401 expires today
    const picks = pickFefo(ctx, PANADOL, 10);
    expect(picks).toEqual([{ batchId: batchId(ctx, "PN2507"), qtyUnits: 10 }]);
    deductStock(ctx, picks);
    expect(stockUnits(ctx, PANADOL)).toBe(590);
    expect(() => deductStock(ctx, [{ batchId: batchId(ctx, "PN2507"), qtyUnits: 10_000 }])).toThrow(/changed/);
  });
});

describe("batch actions", () => {
  it("return creates a debit note and removes stock; write-off; no double action", async () => {
    const { app, ctx } = await makeTestApp();
    const id = batchId(ctx, "BR2411");
    const res = await app.inject({ method: "POST", url: `/api/inventory/batches/${id}/action`, payload: { action: "return" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ batchId: id, medicineId: BRUFEN, status: "returned", qtyUnits: 90, valuePaisa: 63000, supplierId: 1 });
    expect(res.json().debitNote).toMatch(/Muller & Phipps.*BR2411.*90 units.*Rs 630\.00/);
    expect(stockUnits(ctx, BRUFEN)).toBe(0);
    expect(() => pickFefo(ctx, BRUFEN, 1)).toThrow(/insufficient/);
    const again = await app.inject({ method: "POST", url: `/api/inventory/batches/${id}/action`, payload: { action: "write_off" } });
    expect(again.statusCode).toBe(409);
    const w = await app.inject({ method: "POST", url: `/api/inventory/batches/${batchId(ctx, "PN2401")}/action`, payload: { action: "write_off" } });
    expect(w.json()).toMatchObject({ status: "written_off", qtyUnits: 300 });
    expect(w.json().debitNote).toBeUndefined();
    expect(stockUnits(ctx, PANADOL)).toBe(600);
    expect((await app.inject({ method: "POST", url: `/api/inventory/batches/999/action`, payload: { action: "return" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/inventory/batches/${id}/action`, payload: { action: "burn" } })).statusCode).toBe(400);
  });
});

describe("reorder", () => {
  it("lists items at or below reorder level with box-rounded suggestions", async () => {
    const { app, ctx } = await makeTestApp();
    expect((await app.inject("/api/inventory/reorder")).json()).toEqual([]);
    ctx.db.prepare("UPDATE medicine SET reorder_level = 100 WHERE id = ?").run(BRUFEN); // stock 90, box = 30 units
    ctx.db.prepare("UPDATE medicine SET reorder_level = 900 WHERE id = ?").run(PANADOL); // stock 900 == level, box = 200
    const items = (await app.inject("/api/inventory/reorder")).json();
    expect(items.map((i: { brandName: string }) => i.brandName)).toEqual(["Brufen 400", "Panadol"]);
    expect(items[0]).toMatchObject({ medicineId: BRUFEN, stockUnits: 90, reorderLevel: 100, unitsPerBox: 30, suggestedBoxes: 4,
      suggestedUnits: 120, lastSupplierId: 1 }); // 2*100-90 = 110 → 4 boxes
    expect(items[1]).toMatchObject({ suggestedBoxes: 5, suggestedUnits: 1000 }); // 1800-900 = 900 → 5 boxes of 200
  });

  it("expired and returned stock count as zero", async () => {
    const { app } = await makeTestApp({ now: "2027-01-21T04:00:00Z" }); // BR2411 expired yesterday
    const items = (await app.inject("/api/inventory/reorder")).json();
    expect(items.find((i: { medicineId: number }) => i.medicineId === BRUFEN)).toMatchObject({ stockUnits: 0, suggestedBoxes: 4 });
  });

  it("builds a WhatsApp order for a supplier", async () => {
    const { app, ctx } = await makeTestApp();
    ctx.db.prepare("UPDATE medicine SET reorder_level = 100 WHERE id = ?").run(BRUFEN);
    const res = await app.inject("/api/inventory/reorder/whatsapp?supplierId=1");
    expect(res.statusCode).toBe(200);
    const r = res.json();
    expect(r.text).toContain("Muller & Phipps");
    expect(r.text).toContain("Shifa Medical Store");
    expect(r.text).toContain("1. Brufen 400 (Ibuprofen 400mg) — 4 boxes (120 units)");
    expect(r.link).toBe(`https://wa.me/924235700000?text=${encodeURIComponent(r.text)}`);
    expect(r.items).toHaveLength(1);
    // supplier 2 has never supplied Brufen
    expect((await app.inject("/api/inventory/reorder/whatsapp?supplierId=2")).statusCode).toBe(409);
    expect((await app.inject("/api/inventory/reorder/whatsapp?supplierId=2&all=1")).json().items).toHaveLength(1);
    expect((await app.inject("/api/inventory/reorder/whatsapp?supplierId=99")).statusCode).toBe(404);
    expect((await app.inject("/api/inventory/reorder/whatsapp")).statusCode).toBe(400);
    ctx.db.prepare("INSERT INTO supplier (name) VALUES ('No Phone')").run();
    expect((await app.inject("/api/inventory/reorder/whatsapp?supplierId=3&all=true")).statusCode).toBe(400);
  });
});
