import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTestApp } from "./helpers.js";
import { openDb } from "../src/db/db.js";
import { recordConsent } from "../src/modules/core.js";
import { expiryRadar, searchMedicines } from "../src/modules/inventory/service.js";
import { upsertPlanFromSale } from "../src/modules/refills/service.js";
import {
  detectMapping, isChronicSalt, mapPaymentMethod, mapUnit, normHeader, presetInfo,
} from "../src/modules/integrations/profiles.js";
import { ensureIntegrationIndexes, hashApiKey, parseSaleDate, strongNameMatch } from "../src/modules/integrations/service.js";

// Seeded clock: 2026-12-29 09:00 PKT. Seed customers all have refill consent:
// Ahmed Raza 0300-1234567, Fatima Bibi 0321-1112233, Imran Khan 0333-4445566.

type T = Awaited<ReturnType<typeof makeTestApp>>;
type Ctx = T["ctx"];

const med = (ctx: Ctx, q: string) => searchMedicines(ctx, q)[0]!;
const count = (ctx: Ctx, sql: string, ...args: (string | number)[]) =>
  (ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args) as { n: number }).n;
const batch = (ctx: Ctx, batchNo: string) =>
  ctx.db.prepare("SELECT * FROM batch WHERE batch_no = ?").get(batchNo) as { id: number; qty_units: number; expiry_date: string; cost_price_per_unit: number; external_source_id: number | null };
const plan = (ctx: Ctx, customerId: number, medicineId: number) =>
  ctx.db.prepare("SELECT * FROM refill_plan WHERE customer_id = ? AND medicine_id = ?").get(customerId, medicineId) as
    { dose_per_day: number; last_qty_units: number; last_purchase_date: string; run_out_date: string; source_sale_id: number } | undefined;
const customerId = (ctx: Ctx, phone: string) =>
  (ctx.db.prepare("SELECT id FROM customer WHERE phone = ?").get(phone) as { id: number } | undefined)?.id;

async function setup(opts: { mode?: "builtin" | "external" } = {}) {
  const t = await makeTestApp();
  const csv = (url: string, body: string) => t.app.inject({ method: "POST", url, payload: body, headers: { "content-type": "text/csv" } });
  const json = (method: "POST" | "PATCH" | "GET", url: string, payload?: unknown, headers?: Record<string, string>) =>
    t.app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), headers });
  if ((opts.mode ?? "external") === "external") {
    expect((await json("PATCH", "/api/integrations/mode", { posMode: "external" })).statusCode).toBe(200);
  }
  const source = async (posSystem: string, name = `${posSystem} counter`) => {
    const r = await json("POST", "/api/integrations/sources", { name, posSystem });
    expect(r.statusCode).toBe(201);
    return r.json() as { id: number; apiKey: string; preset: { verified: boolean; note: string } };
  };
  return { ...t, csv, json, source };
}

// ---------------------------------------------------------------------------------------------
// Fixtures: what each POS's export might look like. Column names for the named POS systems are
// the same PLACEHOLDER guesses as the presets; messy spacing/case/punctuation is deliberate.
// ---------------------------------------------------------------------------------------------

const PHARNIX_SALES = `\uFEFF"Invoice #","Invoice Date"," Customer  Mobile ","Customer Name","Product Code","Product Name","Qty (Tabs)","Rate","Net Amount","Payment Mode"
PX-1001,05/12/2026 10:15,0300-1234567,Ahmed Raza,PNX-NOR5,Norvasc 5mg Tab,30,"Rs 35.00","Rs 1,050.00",Cash
PX-1001,05/12/2026 10:15,0300-1234567,Ahmed Raza,PNX-RSK,Risek 20 Cap,14,20,"280",Cash
PX-1002,06/12/2026,,,PNX-ZYR,Zyrtec 10mg,10,15,150,JazzCash
PX-1003,07/12/2026,0321 1112233,Fatima Bibi,PNX-PCM,Paracetamol 500,20,2.5,"50/-",Udhaar
`;

const KAROBAR_SALES = `BILL NO,bill_date,Party Name,Party-Phone,Item Code,Item Name,Quantity,Unit,Sale Rate,Amount,Pay Type
KB-77,20-12-2026,Ahmed Raza,+92 300 1234567,KB-GLU500,GLUCOPHAGE 500MG,2,Strip,60,120,Easy Paisa
KB-77,20-12-2026,Ahmed Raza,+92 300 1234567,KB-THY50,Thyroxin 50mcg,1,Box,300,"3,000",Easy Paisa
KB-78,21-12-2026,Walk In,,KB-BRF,Brufen 400,1,Patta,90,90,Credit Card
KB-79,21-12-2026,Walk In,,KB-BRF,Brufen 400,1,dozen,90,90,Cash
`;

const SELLY_SALES = `Receipt No.,Date/Time,Customer,Phone,SKU,Barcode,Product,Qty,Price,Total,Payment
SP-5001,2026-12-22 18:40,Imran Khan,03334445566,SKU-1,8961100012345,Concor 5mg,30,17,510,Voucher
SP-5002,22/12/26 19:05,Bilal Ahmed,0301 7654321,SKU-2,,Amlopin 5,20,15,300,cash
`;

const PHARNIX_STOCK = `Product Code,Product Name,Generic Name,Batch #,Expiry,Stock (Tabs),Trade Price,Retail Price
PNX-NOR5,Norvasc 5,Amlodipine 5mg,NV2503,30/09/2027,85,"Rs 28.00",Rs 35
PNX-XPL,Xplendid 20,Esomeprazole 20mg,XP01,01/2027,40,"1,250.50/-","Rs 1,500"
PNX-PAN,Panadol,Paracetamol 500mg,PN2401,15/02/2027,120,1.8,2.5
PNX-BAD,Mystery Syrup,,MS1,,10,,
`;

const SELLY_CUSTOMERS = `Customer ID,Customer,Phone
C-1,Ahmed Raza Sb,0300 1234567
C-2,Nadia Shah,0345-9876543
C-3,No Phone Guy,
C-4,Bad Phone,12345
`;

// ---------------------------------------------------------------------------------------------

describe("profiles", () => {
  it("normalises headers ignoring case, spaces and punctuation", () => {
    expect(normHeader(" Invoice  # ")).toBe("invoiceno");
    expect(normHeader("Invoice No.")).toBe("invoiceno");
    expect(normHeader("QTY (Tabs)")).toBe("qtytabs");
    expect(normHeader("party-phone")).toBe("partyphone");
  });

  it("detects the PharNix placeholder mapping on messy headers", () => {
    const headers = PHARNIX_SALES.replace("\uFEFF", "").split("\n")[0]!.split(",").map((h) => h.replace(/"/g, ""));
    const d = detectMapping(headers, "pharnix", "sales");
    expect(d.missingRequired).toEqual([]);
    expect(d.mapping).toMatchObject({
      invoice_no: "Invoice #", date: "Invoice Date", customer_phone: " Customer  Mobile ", item_code: "Product Code",
      item_name: "Product Name", qty_units: "Qty (Tabs)", unit_price_rs: "Rate", line_total_rs: "Net Amount", payment_method: "Payment Mode",
    });
    expect(d.unmappedHeaders).toEqual([]);
  });

  it("a custom mapping wins over aliases and missing groups are reported", () => {
    const d = detectMapping(["Voucher Ref", "Medicine Desc", "Pcs", "Amount"], "generic", "sales");
    expect(d.missingRequired).toEqual(["invoice_no", "item_code or barcode or item_name", "qty_units or qty"]);
    const c = detectMapping(["Voucher Ref", "Medicine Desc", "Pcs", "Amount"], "generic", "sales",
      { invoice_no: "voucher ref", qty_units: "PCS", item_name: "medicine-desc" });
    expect(c.missingRequired).toEqual([]);
    expect(c.mapping).toMatchObject({ invoice_no: "Voucher Ref", qty_units: "Pcs", item_name: "Medicine Desc", line_total_rs: "Amount" });
  });

  it("presets are flagged unverified", () => {
    for (const p of ["pharnix", "karobarplus", "sellypos"] as const) {
      expect(presetInfo(p).verified).toBe(false);
      expect(presetInfo(p).note).toMatch(/Example preset, UNVERIFIED placeholder/);
      expect(presetInfo(p).label).toMatch(/example, unverified/);
    }
    expect(presetInfo("generic")).toMatchObject({ verified: true, label: "AI Medical Store template (recommended)" });
  });

  it("maps payment labels and units", () => {
    expect(mapPaymentMethod("Cash")).toEqual({ method: "cash", known: true });
    expect(mapPaymentMethod("Credit Card").method).toBe("card");
    expect(mapPaymentMethod("Udhaar").method).toBe("khata");
    expect(mapPaymentMethod("CREDIT").method).toBe("khata");
    expect(mapPaymentMethod("Easy Paisa").method).toBe("easypaisa");
    expect(mapPaymentMethod("Jazz Cash").method).toBe("jazzcash");
    expect(mapPaymentMethod("Voucher")).toEqual({ method: "cash", known: false });
    expect(mapUnit("Tabs")).toBe("unit");
    expect(mapUnit("Patta")).toBe("strip");
    expect(mapUnit("Box")).toBe("box");
    expect(mapUnit("dozen")).toBeNull();
  });

  it("recognises chronic salts", () => {
    expect(isChronicSalt("Amlodipine 5mg")).toBe(true);
    expect(isChronicSalt("Levothyroxine 50mcg")).toBe(true);
    expect(isChronicSalt("Aspirin 75mg")).toBe(true);
    expect(isChronicSalt("Aspirin 300mg")).toBe(false);
    expect(isChronicSalt("Omeprazole 20mg")).toBe(false);
  });

  it("parses Pakistani sale dates (day first)", () => {
    expect(parseSaleDate("05/12/2026")).toBe("2026-12-05");
    expect(parseSaleDate("5-12-2026 14:32")).toBe("2026-12-05");
    expect(parseSaleDate("22/12/26 19:05")).toBe("2026-12-22");
    expect(parseSaleDate("2026-12-22 18:40")).toBe("2026-12-22");
    expect(parseSaleDate("2026-12-22T18:40:00Z")).toBe("2026-12-22");
    expect(parseSaleDate("5-Dec-2026")).toBe("2026-12-05");
    expect(parseSaleDate("05 Dec 2026 3:15 PM")).toBe("2026-12-05");
    expect(parseSaleDate("31/02/2026")).toBeNull();
    expect(parseSaleDate("12/2026")).toBeNull();
  });

  it("strong name match needs exactly one hit", async () => {
    const { ctx } = await makeTestApp();
    expect(strongNameMatch(ctx, "Norvasc 5mg Tab")?.brand_name).toBe("Norvasc 5");
    expect(strongNameMatch(ctx, "GLUCOPHAGE 500MG")?.brand_name).toBe("Glucophage 500");
    expect(strongNameMatch(ctx, "Panadol")?.brand_name).toBe("Panadol");
    expect(strongNameMatch(ctx, "Paracetamol 500")).toBeNull(); // Panadol and Calpol
    expect(strongNameMatch(ctx, "Zyrtec 10mg")).toBeNull();
  });
});

describe("sources and mode", () => {
  it("creates a source, returns the API key once and stores only its sha256", async () => {
    const { ctx, json, source } = await setup();
    const s = await source("pharnix");
    expect(s.apiKey).toMatch(/^ams_[A-Za-z0-9_-]{20,}$/);
    expect(s.preset.verified).toBe(false);
    const row = ctx.db.prepare("SELECT api_key_hash FROM integration_source WHERE id = ?").get(s.id) as { api_key_hash: string };
    expect(row.api_key_hash).toBe(hashApiKey(s.apiKey));
    expect(row.api_key_hash).not.toContain(s.apiKey);
    const list = (await json("GET", "/api/integrations/sources")).json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: s.id, posSystem: "pharnix", preset: { verified: false } });
    expect(JSON.stringify(list)).not.toContain(s.apiKey);
    expect(list[0]).not.toHaveProperty("apiKey");
  });

  it("validates pos_system and mapping fields", async () => {
    const { json, source } = await setup();
    expect((await json("POST", "/api/integrations/sources", { name: "x", posSystem: "marg" })).statusCode).toBe(400);
    const s = await source("generic");
    expect((await json("PATCH", `/api/integrations/sources/${s.id}`, { mapping: { sales: { not_a_field: "X" } } })).statusCode).toBe(400);
    expect((await json("PATCH", "/api/integrations/sources/999", { name: "y" })).statusCode).toBe(404);
  });

  it("switches store mode", async () => {
    const { ctx, json } = await setup({ mode: "builtin" });
    expect((await json("GET", "/api/integrations/mode")).json()).toEqual({ posMode: "builtin" });
    expect((await json("PATCH", "/api/integrations/mode", { posMode: "external" })).json()).toEqual({ posMode: "external" });
    expect((ctx.db.prepare("SELECT pos_mode FROM store").get() as { pos_mode: string }).pos_mode).toBe("external");
    expect((await json("PATCH", "/api/integrations/mode", { posMode: "cloud" })).statusCode).toBe(400);
  });

  it("rotating the key invalidates the old one", async () => {
    const { json, source } = await setup();
    const s = await source("generic");
    const r = (await json("POST", `/api/integrations/sources/${s.id}/rotate-key`)).json();
    expect(r.apiKey).not.toBe(s.apiKey);
    expect((await json("POST", "/api/integrations/push/customers", [], { "x-api-key": s.apiKey })).statusCode).toBe(401);
    expect((await json("POST", "/api/integrations/push/customers", [], { "x-api-key": r.apiKey })).statusCode).toBe(200);
  });
});

describe("sales import", () => {
  it("PharNix: groups lines by invoice, maps payment, keeps stock, records unmatched, enrols chronic refills", async () => {
    const { ctx, csv, source } = await setup();
    const s = await source("pharnix");
    const norvasc = med(ctx, "norvasc").id;
    const risek = med(ctx, "risek").id;
    const before = batch(ctx, "NV2503").qty_units;
    const res = await csv(`/api/integrations/sources/${s.id}/import/sales`, PHARNIX_SALES);
    expect(res.statusCode).toBe(200);
    const r = res.json();
    expect(r).toMatchObject({ kind: "sales", via: "csv", rows: 4, created: 3, updated: 0, skipped: 0, errors: [] });
    expect(r.details).toMatchObject({ invoices: 3, unmatchedLines: 2, refillPlansUpdated: 1 });

    const sale = ctx.db.prepare("SELECT * FROM sale WHERE external_id = 'PX-1001'").get() as Record<string, unknown>;
    expect(sale).toMatchObject({ channel: "counter", payment_method: "cash", sale_date: "2026-12-05", external_source_id: s.id,
      total: 105000 + 28000, subtotal: 133000, customer_id: customerId(ctx, "+923001234567") });
    const lines = ctx.db.prepare("SELECT medicine_id, batch_id, qty_units, unit_price, line_total FROM sale_line WHERE sale_id = ? ORDER BY id")
      .all(sale.id as number);
    expect(lines).toEqual([
      { medicine_id: norvasc, batch_id: null, qty_units: 30, unit_price: 3500, line_total: 105000 },
      { medicine_id: risek, batch_id: null, qty_units: 14, unit_price: 2000, line_total: 28000 },
    ]);
    // external mode: our stock is not deducted
    expect(batch(ctx, "NV2503").qty_units).toBe(before);

    // PX-1002: every line unmatched; the sale is still recorded (revenue history), with no lines.
    const px2 = ctx.db.prepare("SELECT * FROM sale WHERE external_id = 'PX-1002'").get() as Record<string, unknown>;
    expect(px2).toMatchObject({ payment_method: "jazzcash", customer_id: null, total: 15000 });
    expect(count(ctx, "sale_line WHERE sale_id = ?", px2.id as number)).toBe(0);
    const px3 = ctx.db.prepare("SELECT * FROM sale WHERE external_id = 'PX-1003'").get() as Record<string, unknown>;
    expect(px3).toMatchObject({ payment_method: "khata", total: 5000, customer_id: customerId(ctx, "+923211112233") });
    // khata stays in the other POS: no khata_entry written
    expect(count(ctx, "khata_entry")).toBe(0);

    // Refills: amlodipine is chronic → new plan at 1/day; omeprazole isn't and had no plan → none.
    const ahmed = customerId(ctx, "+923001234567")!;
    expect(plan(ctx, ahmed, norvasc)).toMatchObject({ dose_per_day: 1, last_qty_units: 30, last_purchase_date: "2026-12-05",
      run_out_date: "2027-01-04", source_sale_id: sale.id });
    expect(plan(ctx, ahmed, risek)).toBeUndefined();

    const un = ctx.db.prepare("SELECT external_code, raw_name, seen_count, resolved FROM unmatched_item ORDER BY id").all();
    expect(un).toEqual([
      { external_code: "PNX-ZYR", raw_name: "Zyrtec 10mg", seen_count: 1, resolved: 0 },
      { external_code: "PNX-PCM", raw_name: "Paracetamol 500", seen_count: 1, resolved: 0 },
    ]);
    // the run is logged and last_sync_at set
    const runs = ctx.db.prepare("SELECT kind, via, rows, created FROM import_run").all();
    expect(runs).toEqual([{ kind: "sales", via: "csv", rows: 4, created: 3 }]);
    expect((ctx.db.prepare("SELECT last_sync_at FROM integration_source").get() as { last_sync_at: string }).last_sync_at)
      .toBe("2026-12-29T04:00:00.000Z");
  });

  it("re-importing the same file never duplicates sales, lines or plans", async () => {
    const { ctx, csv, source } = await setup();
    const s = await source("pharnix");
    await csv(`/api/integrations/sources/${s.id}/import/sales`, PHARNIX_SALES);
    const ahmed = customerId(ctx, "+923001234567")!;
    const planBefore = plan(ctx, ahmed, med(ctx, "norvasc").id);
    const r = (await csv(`/api/integrations/sources/${s.id}/import/sales`, PHARNIX_SALES)).json();
    expect(r).toMatchObject({ created: 0, updated: 0, skipped: 3, errors: [] });
    expect(r.details.refillPlansUpdated).toBe(0);
    expect(count(ctx, "sale")).toBe(3);
    expect(count(ctx, "sale_line")).toBe(2);
    expect(count(ctx, "customer")).toBe(5);
    expect(plan(ctx, ahmed, med(ctx, "norvasc").id)).toEqual(planBefore); // run-out not pushed out again
    expect(count(ctx, "unmatched_item")).toBe(2);
    expect((ctx.db.prepare("SELECT seen_count FROM unmatched_item WHERE external_code = 'PNX-ZYR'").get() as { seen_count: number }).seen_count).toBe(2);
    // unique index guards against duplicates at the DB level too
    expect(() => ctx.db.prepare("INSERT INTO sale (channel, subtotal, total, payment_method, sale_date, external_source_id, external_id) VALUES ('counter',0,0,'cash','2026-12-05',?, 'PX-1001')").run(s.id))
      .toThrow(/UNIQUE/);
  });

  it("resolving an unmatched item remembers the mapping and a re-import fills in the line", async () => {
    const { ctx, csv, json, source } = await setup();
    const s = await source("pharnix");
    await csv(`/api/integrations/sources/${s.id}/import/sales`, PHARNIX_SALES);
    const list = (await json("GET", "/api/integrations/unmatched")).json();
    expect(list).toHaveLength(2);
    const pcm = list.find((u: { externalCode: string }) => u.externalCode === "PNX-PCM");
    expect(pcm).toMatchObject({ rawName: "Paracetamol 500", seenCount: 1, resolved: false, sourceId: s.id });
    expect(pcm.suggestions.map((x: { brandName: string }) => x.brandName).sort()).toEqual(["Calpol", "Panadol"]);

    const panadol = med(ctx, "panadol").id;
    expect((await json("POST", `/api/integrations/unmatched/${pcm.id}/resolve`, { medicineId: 9999 })).statusCode).toBe(404);
    expect((await json("POST", "/api/integrations/unmatched/9999/resolve", { medicineId: panadol })).statusCode).toBe(404);
    const res = (await json("POST", `/api/integrations/unmatched/${pcm.id}/resolve`, { medicineId: panadol })).json();
    expect(res).toMatchObject({ id: pcm.id, medicineId: panadol, brandName: "Panadol", externalIdSet: true });
    expect(ctx.db.prepare("SELECT external_source_id, external_id FROM medicine WHERE id = ?").get(panadol))
      .toEqual({ external_source_id: s.id, external_id: "PNX-PCM" });
    expect((await json("GET", "/api/integrations/unmatched")).json()).toHaveLength(1);
    expect((await json("GET", "/api/integrations/unmatched?resolved=1")).json()[0]).toMatchObject({ brandName: "Panadol", resolved: true });

    const r = (await csv(`/api/integrations/sources/${s.id}/import/sales`, PHARNIX_SALES)).json();
    expect(r).toMatchObject({ created: 0, updated: 1, skipped: 2 });
    const px3 = ctx.db.prepare("SELECT id FROM sale WHERE external_id = 'PX-1003'").get() as { id: number };
    expect(ctx.db.prepare("SELECT medicine_id, qty_units, line_total FROM sale_line WHERE sale_id = ?").all(px3.id))
      .toEqual([{ medicine_id: panadol, qty_units: 20, line_total: 5000 }]);
    // and once more: nothing new
    expect((await csv(`/api/integrations/sources/${s.id}/import/sales`, PHARNIX_SALES)).json()).toMatchObject({ created: 0, updated: 0, skipped: 3 });
    expect(count(ctx, "sale_line")).toBe(3);
  });

  it("KarobarPlus: strips/boxes to units, existing plan keeps its dose, bad unit is a row error", async () => {
    const { ctx, csv, source } = await setup();
    const s = await source("karobarplus");
    const ahmed = customerId(ctx, "+923001234567")!;
    const gluco = med(ctx, "glucophage").id;
    const thyroxin = med(ctx, "thyroxin").id;
    upsertPlanFromSale(ctx, { customerId: ahmed, medicineId: gluco, qtyUnits: 20, dosePerDay: 2, saleDate: "2026-12-01" });
    const r = (await csv(`/api/integrations/sources/${s.id}/import/sales`, KAROBAR_SALES)).json();
    expect(r).toMatchObject({ rows: 4, created: 2, skipped: 0 });
    expect(r.errors).toEqual([{ row: 5, error: "unknown unit 'dozen' (use unit/tablet, strip or box)" }]);
    expect(r.details.refillPlansUpdated).toBe(2);

    const kb77 = ctx.db.prepare("SELECT * FROM sale WHERE external_id = 'KB-77'").get() as Record<string, unknown>;
    expect(kb77).toMatchObject({ payment_method: "easypaisa", sale_date: "2026-12-20", total: 12000 + 300000 });
    expect(ctx.db.prepare("SELECT medicine_id, qty_units, unit_price, line_total FROM sale_line WHERE sale_id = ? ORDER BY id").all(kb77.id as number))
      .toEqual([
        { medicine_id: gluco, qty_units: 20, unit_price: 600, line_total: 12000 },
        { medicine_id: thyroxin, qty_units: 100, unit_price: 3000, line_total: 300000 },
      ]);
    // existing Glucophage plan: dose 2 kept → 20 tabs = 10 days from 20 Dec
    expect(plan(ctx, ahmed, gluco)).toMatchObject({ dose_per_day: 2, last_qty_units: 20, last_purchase_date: "2026-12-20", run_out_date: "2026-12-30" });
    // levothyroxine is chronic → new plan at 1/day
    expect(plan(ctx, ahmed, thyroxin)).toMatchObject({ dose_per_day: 1, last_qty_units: 100, run_out_date: "2027-03-30" });

    const kb78 = ctx.db.prepare("SELECT * FROM sale WHERE external_id = 'KB-78'").get() as Record<string, unknown>;
    expect(kb78).toMatchObject({ payment_method: "card", customer_id: null, total: 9000 });
    expect(ctx.db.prepare("SELECT qty_units FROM sale_line WHERE sale_id = ?").get(kb78.id as number)).toEqual({ qty_units: 10 });
    expect(ctx.db.prepare("SELECT 1 FROM sale WHERE external_id = 'KB-79'").get()).toBeUndefined();
  });

  it("an older invoice imported late does not rewind a plan", async () => {
    const { ctx, json, source } = await setup();
    const s = await source("generic");
    const ahmed = customerId(ctx, "+923001234567")!;
    const norvasc = med(ctx, "norvasc").id;
    upsertPlanFromSale(ctx, { customerId: ahmed, medicineId: norvasc, qtyUnits: 30, dosePerDay: 1, saleDate: "2026-12-20" });
    const r = (await json("POST", "/api/integrations/push/sales", [
      { invoice_no: "OLD-1", date: "2026-11-01", customer_phone: "03001234567", item_name: "Norvasc 5", qty_units: 30, line_total_rs: 1050 },
    ], { "x-api-key": s.apiKey })).json();
    expect(r.created).toBe(1);
    expect(r.details.refillPlansUpdated).toBe(0);
    expect(plan(ctx, ahmed, norvasc)).toMatchObject({ last_purchase_date: "2026-12-20", run_out_date: "2027-01-19" });
  });

  it("SellyPOS: barcode match, unknown payment → cash, no refill plan without consent", async () => {
    const { ctx, csv, source } = await setup();
    const s = await source("sellypos");
    const concor = med(ctx, "concor").id;
    const amlopin = med(ctx, "amlopin").id;
    ctx.db.prepare("UPDATE medicine SET barcode = '8961100012345' WHERE id = ?").run(concor);
    const r = (await csv(`/api/integrations/sources/${s.id}/import/sales`, SELLY_SALES)).json();
    expect(r).toMatchObject({ rows: 2, created: 2, errors: [] });
    expect(r.details).toMatchObject({ unmatchedLines: 0, refillPlansUpdated: 1, refillSkippedNoConsent: 1, unknownPaymentMethods: ["Voucher"] });
    const sp1 = ctx.db.prepare("SELECT * FROM sale WHERE external_id = 'SP-5001'").get() as Record<string, unknown>;
    expect(sp1).toMatchObject({ payment_method: "cash", sale_date: "2026-12-22", total: 51000 });
    expect(ctx.db.prepare("SELECT medicine_id FROM sale_line WHERE sale_id = ?").get(sp1.id as number)).toEqual({ medicine_id: concor });
    const imran = customerId(ctx, "+923334445566")!;
    expect(plan(ctx, imran, concor)).toMatchObject({ dose_per_day: 1, run_out_date: "2027-01-21" });
    // new customer from the sale has no refill consent → no plan even though amlodipine is chronic
    const bilal = customerId(ctx, "+923017654321")!;
    expect(ctx.db.prepare("SELECT name FROM customer WHERE id = ?").get(bilal)).toEqual({ name: "Bilal Ahmed" });
    expect(plan(ctx, bilal, amlopin)).toBeUndefined();
    // once consent is recorded, the next sale enrols
    recordConsent(ctx, bilal, "refill_reminders", true, "counter");
    const again = (await csv(`/api/integrations/sources/${s.id}/import/sales`,
      SELLY_SALES.split("\n")[0] + "\nSP-5003,28/12/2026,Bilal Ahmed,0301 7654321,SKU-2,,Amlopin 5,20,15,300,Cash\n")).json();
    expect(again.details.refillPlansUpdated).toBe(1);
    expect(plan(ctx, bilal, amlopin)).toMatchObject({ dose_per_day: 1, last_qty_units: 20, run_out_date: "2027-01-17" });
  });

  it("builtin mode rejects external sales with 409 and writes nothing", async () => {
    const { ctx, csv, json, source } = await setup({ mode: "builtin" });
    const s = await source("pharnix");
    const res = await csv(`/api/integrations/sources/${s.id}/import/sales`, PHARNIX_SALES);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/builtin POS mode.*count them twice.*external/);
    const push = await json("POST", "/api/integrations/push/sales", [{ invoice_no: "A", item_name: "Panadol", qty_units: 1 }], { "x-api-key": s.apiKey });
    expect(push.statusCode).toBe(409);
    expect(count(ctx, "sale")).toBe(0);
    expect(count(ctx, "unmatched_item")).toBe(0);
    expect(count(ctx, "import_run")).toBe(0);
    // customers and stock imports are still allowed in builtin mode
    expect((await csv(`/api/integrations/sources/${s.id}/import/customers`, "Customer Code,Customer Name,Mobile No.\nP1,Ahmed,03001234567\n")).statusCode).toBe(200);
  });

  it("rejects missing columns, empty bodies and Excel files with an explanation", async () => {
    const { csv, json, source } = await setup();
    const s = await source("generic");
    const res = await csv(`/api/integrations/sources/${s.id}/import/sales`, "Voucher Ref,Medicine Desc,Pcs\nV1,Panadol,10\n");
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/invoice_no; item_code or barcode or item_name; qty_units or qty.*Headers found: Voucher Ref, Medicine Desc, Pcs/);
    expect((await csv(`/api/integrations/sources/${s.id}/import/sales`, "   ")).statusCode).toBe(400);
    const x = await csv(`/api/integrations/sources/${s.id}/import/sales`, "PK\u0003\u0004binary...");
    expect(x.statusCode).toBe(400);
    expect(x.json().error).toMatch(/upload it with POST \/api\/integrations\/sources\/:id\/upload/);
    expect((await csv("/api/integrations/sources/999/import/sales", "a,b\n1,2\n")).statusCode).toBe(404);
    expect((await csv(`/api/integrations/sources/${s.id}/import/orders`, "a\n1\n")).statusCode).toBe(400);
    // JSON {csv} also accepted
    const j = await json("POST", `/api/integrations/sources/${s.id}/import/customers`, { csv: "name,phone\nZara,03001112222\n" });
    expect(j.json()).toMatchObject({ created: 1 });
  });

  it("row errors don't stop the rest of the file", async () => {
    const { ctx, csv, source } = await setup();
    const s = await source("generic");
    const r = (await csv(`/api/integrations/sources/${s.id}/import/sales`, `invoice_no,date,item_name,qty,amount
G1,31/02/2026,Panadol,10,25
G2,28/12/2026,Panadol,-5,25
G3,28/12/2026,Panadol,10,abc
G4,28/12/2026,,10,25
G5,28/12/2026,Panadol,10,"Rs 1,025.00"
`)).json();
    expect(r.created).toBe(1);
    expect(r.errors.map((e: { row: number }) => e.row)).toEqual([2, 3, 4, 5]);
    expect(r.errors[0].error).toMatch(/date '31\/02\/2026'/);
    expect(r.errors[1].error).toMatch(/positive whole number/);
    expect(r.errors[2].error).toMatch(/not a rupee amount/);
    expect(ctx.db.prepare("SELECT total FROM sale WHERE external_id = 'G5'").get()).toEqual({ total: 102500 });
  });
});

describe("custom mapping", () => {
  it("PATCH saves a per-source mapping used by preview and import", async () => {
    const { ctx, csv, json, source } = await setup();
    const s = await source("other");
    const file = "Voucher Ref,Dt,Cell#,Medicine Desc,Pcs,Amt\nV-1,27/12/2026,0333-4445566,Norvasc 5,10,350\n";
    const p1 = (await csv(`/api/integrations/sources/${s.id}/preview/sales`, file)).json();
    expect(p1.missingRequired).toEqual(["invoice_no", "item_code or barcode or item_name", "qty_units or qty"]);
    const patched = await json("PATCH", `/api/integrations/sources/${s.id}`,
      { mapping: { sales: { invoice_no: "Voucher Ref", date: "dt", customer_phone: "cell #", item_name: "Medicine Desc", qty_units: "Pcs", line_total_rs: "Amt" } } });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().mapping.sales.invoice_no).toBe("Voucher Ref");
    const p2 = (await csv(`/api/integrations/sources/${s.id}/preview/sales`, file)).json();
    expect(p2.missingRequired).toEqual([]);
    expect(p2.mapping).toMatchObject({ invoice_no: "Voucher Ref", date: "Dt", customer_phone: "Cell#", qty_units: "Pcs" });
    const r = (await csv(`/api/integrations/sources/${s.id}/import/sales`, file)).json();
    expect(r).toMatchObject({ created: 1, errors: [] });
    expect(ctx.db.prepare("SELECT total, sale_date FROM sale").get()).toEqual({ total: 35000, sale_date: "2026-12-27" });
    // clearing the mapping for a kind
    expect((await json("PATCH", `/api/integrations/sources/${s.id}`, { mapping: { sales: null } })).json().mapping).toEqual({});
  });
});

describe("preview", () => {
  it("shows detected mapping and first 5 parsed rows, writes nothing", async () => {
    const { ctx, csv, source } = await setup();
    const s = await source("pharnix");
    const many = PHARNIX_SALES + "PX-1004,08/12/2026,,,PNX-NOR5,Norvasc 5,10,35,350,Cash\nPX-1005,08/12/2026,,,X,Bad Row,0,1,1,Cash\n";
    const res = await csv(`/api/integrations/sources/${s.id}/preview/sales`, many);
    expect(res.statusCode).toBe(200);
    const p = res.json();
    expect(p.preset).toMatchObject({ posSystem: "pharnix", verified: false });
    expect(p.preset.note).toMatch(/UNVERIFIED/);
    expect(p.mapping.invoice_no).toBe("Invoice #");
    expect(p.totalRows).toBe(6);
    expect(p.rows).toHaveLength(5);
    expect(p.rows[0]).toMatchObject({ row: 2, ok: true, record: { invoiceNo: "PX-1001", date: "2026-12-05", qtyUnits: 30, unitPrice: 3500, lineTotal: 105000, paymentMethod: "cash" },
      match: { brandName: "Norvasc 5", how: "name" } });
    expect(p.rows[2].match).toBeNull();
    expect(p.rows[3].record.lineTotal).toBe(5000); // "50/-"
    expect(p.posMode).toBe("external");
    for (const t of ["sale", "sale_line", "unmatched_item", "import_run", "customer WHERE phone = '+923017654321'"]) {
      expect(count(ctx, t)).toBe(0);
    }
    const st = (await csv(`/api/integrations/sources/${s.id}/preview/stock`, PHARNIX_STOCK)).json();
    expect(st.rows[0]).toMatchObject({ ok: true, record: { batchNo: "NV2503", expiry: "2027-09-30", qtyUnits: 85, cost: 2800 }, match: { brandName: "Norvasc 5", how: "brand_salt" } });
    expect(st.rows[1].match).toBeNull();
    expect(count(ctx, "medicine")).toBe(20);
  });
});

describe("customers import", () => {
  it("upserts by phone, else by external id; re-import doesn't duplicate", async () => {
    const { ctx, csv, json, source } = await setup();
    const s = await source("sellypos");
    const r = (await csv(`/api/integrations/sources/${s.id}/import/customers`, SELLY_CUSTOMERS)).json();
    expect(r).toMatchObject({ rows: 4, created: 1, updated: 1, skipped: 0 });
    expect(r.errors).toEqual([
      { row: 4, error: "new customer needs a phone number" },
      { row: 5, error: "phone '12345' is not a Pakistani mobile number" },
    ]);
    const ahmed = ctx.db.prepare("SELECT name, language, external_source_id, external_id FROM customer WHERE phone = '+923001234567'").get();
    expect(ahmed).toEqual({ name: "Ahmed Raza Sb", language: "roman_ur", external_source_id: s.id, external_id: "C-1" });
    expect(ctx.db.prepare("SELECT name, external_id FROM customer WHERE phone = '+923459876543'").get()).toEqual({ name: "Nadia Shah", external_id: "C-2" });

    const again = (await csv(`/api/integrations/sources/${s.id}/import/customers`, SELLY_CUSTOMERS)).json();
    expect(again).toMatchObject({ created: 0, updated: 0, skipped: 2 });
    expect(count(ctx, "customer")).toBe(6);

    // phone changed in the POS: found by external id, phone updated
    const p = (await json("POST", "/api/integrations/push/customers", [{ external_id: "C-2", name: "Nadia Shah", phone: "0345 1111222" }],
      { "x-api-key": s.apiKey })).json();
    expect(p).toMatchObject({ via: "push", updated: 1 });
    expect(ctx.db.prepare("SELECT phone FROM customer WHERE external_id = 'C-2'").get()).toEqual({ phone: "+923451111222" });
    expect(count(ctx, "customer")).toBe(6);
    // imported customers have no refill consent until the store records it
    expect(count(ctx, "consent_event WHERE customer_id = ?", customerId(ctx, "+923451111222")!)).toBe(0);
  });
});

describe("stock snapshot import", () => {
  it("PharNix: upserts medicines, sets batch qty to the snapshot, feeds the expiry radar", async () => {
    const { ctx, csv, source } = await setup();
    const s = await source("pharnix");
    const norvasc = med(ctx, "norvasc").id;
    const res = await csv(`/api/integrations/sources/${s.id}/import/stock`, PHARNIX_STOCK);
    expect(res.statusCode).toBe(200);
    const r = res.json();
    expect(r).toMatchObject({ rows: 4, created: 1, updated: 2, skipped: 0 });
    expect(r.errors).toEqual([{ row: 5, error: "expiry_date is required for new batch 'MS1' of Mystery Syrup" }]);
    expect(r.details.medicinesCreated).toBe(1); // Xplendid; Mystery Syrup rolled back with its row
    expect(r.details.warnings).toEqual([]);

    expect(batch(ctx, "NV2503")).toMatchObject({ qty_units: 85, cost_price_per_unit: 2800, external_source_id: s.id, expiry_date: "2027-09-30" });
    expect(batch(ctx, "PN2401")).toMatchObject({ qty_units: 120, cost_price_per_unit: 180 });
    expect(batch(ctx, "PN2507").qty_units).toBe(600); // other batch of the same medicine: untouched
    expect(ctx.db.prepare("SELECT external_id, retail_price_per_unit FROM medicine WHERE id = ?").get(norvasc))
      .toEqual({ external_id: "PNX-NOR5", retail_price_per_unit: 3500 });
    const xpl = ctx.db.prepare("SELECT * FROM medicine WHERE brand_name = 'Xplendid 20'").get() as Record<string, unknown>;
    expect(xpl).toMatchObject({ salt: "Esomeprazole 20mg", retail_price_per_unit: 150000, external_id: "PNX-XPL", external_source_id: s.id });
    expect(batch(ctx, "XP01")).toMatchObject({ expiry_date: "2027-01-31", qty_units: 40, cost_price_per_unit: 125050 });
    expect(ctx.db.prepare("SELECT 1 FROM medicine WHERE brand_name = 'Mystery Syrup'").get()).toBeUndefined();

    // the new near-expiry batch shows up on the expiry radar
    const radar = expiryRadar(ctx, 90);
    expect(radar.find((x) => x.batchNo === "XP01")).toMatchObject({ brandName: "Xplendid 20", daysLeft: 33, band: "60", qtyUnits: 40 });

    // re-import: matched by external id now, nothing changes
    const again = (await csv(`/api/integrations/sources/${s.id}/import/stock`, PHARNIX_STOCK)).json();
    expect(again).toMatchObject({ created: 0, updated: 0, skipped: 3 });
    expect(count(ctx, "medicine")).toBe(21);
    expect(count(ctx, "batch WHERE batch_no = 'XP01'")).toBe(1);
  });

  it("?full=1 zeroes this source's batches missing from the snapshot", async () => {
    const { ctx, csv, json, source } = await setup();
    const s = await source("pharnix");
    const other = await source("generic", "back office");
    await csv(`/api/integrations/sources/${s.id}/import/stock`, PHARNIX_STOCK);
    await json("POST", "/api/integrations/push/stock", [{ brand_name: "Concor 5", batch_no: "CN2501", qty_units: 50 }], { "x-api-key": other.apiKey });
    const onlyNorvasc = PHARNIX_STOCK.split("\n").slice(0, 2).join("\n").replace(",85,", ",70,");
    const partial = (await csv(`/api/integrations/sources/${s.id}/import/stock`, onlyNorvasc)).json();
    expect(partial.details.zeroedBatches).toBe(0); // not a full snapshot
    expect(batch(ctx, "XP01").qty_units).toBe(40);
    const full = (await csv(`/api/integrations/sources/${s.id}/import/stock?full=1`, onlyNorvasc)).json();
    expect(full.details).toMatchObject({ full: true, zeroedBatches: 2 });
    expect(batch(ctx, "NV2503").qty_units).toBe(70);
    expect(batch(ctx, "XP01").qty_units).toBe(0);
    expect(batch(ctx, "PN2401").qty_units).toBe(0);
    expect(batch(ctx, "PN2507").qty_units).toBe(600); // never managed by this source
    expect(batch(ctx, "CN2501").qty_units).toBe(50); // other source's batch
    expect(expiryRadar(ctx, 90).find((x) => x.batchNo === "XP01")).toBeUndefined();
  });

  it("same batch twice in one snapshot adds up; missing salt warns", async () => {
    const { ctx, json, source } = await setup();
    const s = await source("generic");
    const r = (await json("POST", "/api/integrations/push/stock", [
      { item_code: "G-1", brand_name: "Wonder Gel", batch_no: "WG1", expiry_date: "03/2027", qty_units: 5 },
      { item_code: "G-1", brand_name: "Wonder Gel", batch_no: "WG1", expiry_date: "03/2027", qty_units: "7" },
    ], { "x-api-key": s.apiKey })).json();
    expect(r).toMatchObject({ created: 1, updated: 1, errors: [] });
    expect(r.details.warnings[0].error).toMatch(/no salt for Wonder Gel/);
    expect(batch(ctx, "WG1")).toMatchObject({ qty_units: 12, expiry_date: "2027-03-31" });
    expect(ctx.db.prepare("SELECT salt FROM medicine WHERE external_id = 'G-1'").get()).toEqual({ salt: "Wonder Gel" });
  });
});

describe("push API", () => {
  it("authenticates with x-api-key", async () => {
    const { ctx, json, source } = await setup();
    await source("generic");
    const body = [{ invoice_no: "P-1", item_name: "Panadol", qty_units: 10 }];
    const none = await json("POST", "/api/integrations/push/sales", body);
    expect(none.statusCode).toBe(401);
    expect(none.json().error).toMatch(/x-api-key/);
    const wrong = await json("POST", "/api/integrations/push/sales", body, { "x-api-key": "ams_not_the_key" });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error).toBe("invalid API key");
    expect(count(ctx, "sale")).toBe(0);
    expect(count(ctx, "import_run")).toBe(0);
  });

  it("pushes sales idempotently (JSON array or {records}), with numbers or strings", async () => {
    const { ctx, json, source } = await setup();
    const s = await source("generic");
    const records = [
      { invoice_no: "P-1", date: "2026-12-28", customer_phone: "03001234567", item_name: "Loprin 75", qty_units: 30, unit_price_rs: 1.2, payment_method: "JazzCash", extra_field: "ignored" },
      { invoice_no: "P-1", date: "2026-12-28", customer_phone: "03001234567", item_name: "Panadol", qty: "2", unit: "strip", line_total_rs: "50" },
      { invoice_no: "P-2", item_name: "Mystery", qty_units: 1, line_total_rs: 10, customer_phone: null },
    ];
    const h = { "x-api-key": s.apiKey };
    const r = (await json("POST", "/api/integrations/push/sales", records, h)).json();
    expect(r).toMatchObject({ via: "push", rows: 3, created: 2, errors: [] });
    expect(r.details).toMatchObject({ unmatchedLines: 1, refillPlansUpdated: 1 }); // aspirin 75mg is chronic
    const p1 = ctx.db.prepare("SELECT * FROM sale WHERE external_id = 'P-1'").get() as Record<string, unknown>;
    expect(p1).toMatchObject({ payment_method: "jazzcash", total: 3600 + 5000, sale_date: "2026-12-28" });
    expect(ctx.db.prepare("SELECT sale_date FROM sale WHERE external_id = 'P-2'").get()).toEqual({ sale_date: "2026-12-29" }); // default today
    const again = (await json("POST", "/api/integrations/push/sales", { records }, h)).json();
    expect(again).toMatchObject({ created: 0, skipped: 2 });
    expect(count(ctx, "sale")).toBe(2);
    expect((await json("POST", "/api/integrations/push/sales", { nope: 1 }, h)).statusCode).toBe(400);
    expect((await json("GET", `/api/integrations/sources/${s.id}/runs`)).json().map((x: { via: string; created: number }) => [x.via, x.created]))
      .toEqual([["push", 0], ["push", 2]]);
  });

  it("sources are isolated: the same invoice number from two sources is two sales", async () => {
    const { ctx, json, source } = await setup();
    const a = await source("generic", "A");
    const b = await source("generic", "B");
    const rec = [{ invoice_no: "1", item_name: "Panadol", qty_units: 10 }];
    await json("POST", "/api/integrations/push/sales", rec, { "x-api-key": a.apiKey });
    await json("POST", "/api/integrations/push/sales", rec, { "x-api-key": b.apiKey });
    expect(count(ctx, "sale")).toBe(2);
  });
});

describe("runs", () => {
  it("lists import runs newest first with errors", async () => {
    const { csv, json, source } = await setup();
    const s = await source("karobarplus");
    await csv(`/api/integrations/sources/${s.id}/import/sales`, KAROBAR_SALES);
    await csv(`/api/integrations/sources/${s.id}/import/customers`, "Party Code,Party Name,Contact No\nK1,Ali,03001231231\n");
    const runs = (await json("GET", `/api/integrations/sources/${s.id}/runs`)).json();
    expect(runs.map((r: { kind: string }) => r.kind)).toEqual(["customers", "sales"]);
    expect(runs[1]).toMatchObject({ rows: 4, created: 2, via: "csv", errors: [{ row: 5 }] });
    expect((await json("GET", "/api/integrations/sources/999/runs")).statusCode).toBe(404);
    expect((await json("GET", "/api/integrations/sources")).json()[0].lastSyncAt).toBe("2026-12-29T04:00:00.000Z");
  });
});

describe("schema migration", () => {
  it("an older database gets the M6 columns and unique indexes", () => {
    const schemaPath = join(dirname(fileURLToPath(import.meta.url)), "../src/db/schema.sql");
    const full = readFileSync(schemaPath, "utf8");
    // The schema as it was before M6: no M6 columns, no M6 tables.
    const old = full.split("-- ---------- Integration with an existing POS (M6)")[0]!
      .split("\n").filter((l) => !/-- M6/.test(l)).join("\n")
      .replace(/,(\s*(?:--[^\n]*)?)\n\);/g, "$1\n);");
    const dir = mkdtempSync(join(tmpdir(), "ams-m6-"));
    try {
      const file = join(dir, "old.db");
      const legacy = new DatabaseSync(file);
      legacy.exec(old);
      legacy.exec("INSERT INTO store (id, name, phone) VALUES (1, 'Old Store', '+924235550000')");
      legacy.close();
      const db = openDb(file);
      ensureIntegrationIndexes(db);
      ensureIntegrationIndexes(db); // idempotent
      expect((db.prepare("SELECT pos_mode FROM store").get() as { pos_mode: string }).pos_mode).toBe("builtin");
      const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
      for (const t of ["sale", "customer", "medicine"]) expect(cols(t)).toEqual(expect.arrayContaining(["external_source_id", "external_id"]));
      expect(cols("batch")).toContain("external_source_id");
      const idx = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%_external'").all() as { name: string }[]).map((r) => r.name).sort();
      expect(idx).toEqual(["idx_customer_external", "idx_medicine_external", "idx_sale_external"]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("customers: optional khata balance and refill consent columns", () => {
  it("sets the khata balance and records consent; blanks change nothing; re-import is idempotent", async () => {
    const { ctx, csv, source } = await setup();
    const s = await source("generic");
    const body = `Name,Phone,Khata Balance Rs,Refill Consent
Ahmed Raza,0300-1234567,"1,500",yes
Nadia Khan,0333-5556667,,
Bilal Shah,0345-1112223,250,no
`;
    const r = (await csv(`/api/integrations/sources/${s.id}/import/customers`, body)).json();
    expect(r.errors).toEqual([]);
    const bal = (phone: string) => (ctx.db.prepare(`SELECT COALESCE(SUM(CASE kind WHEN 'debit' THEN amount ELSE -amount END),0) AS b
      FROM khata_entry k JOIN customer c ON c.id = k.customer_id WHERE c.phone = ?`).get(phone) as { b: number }).b;
    const consent = (phone: string) => (ctx.db.prepare(`SELECT e.granted, e.source FROM consent_event e JOIN customer c ON c.id = e.customer_id
      WHERE c.phone = ? AND e.purpose = 'refill_reminders' ORDER BY e.id DESC LIMIT 1`).get(phone) as { granted: number; source: string } | undefined);
    expect(bal("+923001234567")).toBe(150000);       // Ahmed is seeded with consent already
    expect(consent("+923001234567")!.granted).toBe(1);
    expect(bal("+923335556667")).toBe(0);
    expect(consent("+923335556667")).toBeUndefined(); // blank consent = none recorded = no reminders
    expect(bal("+923451112223")).toBe(25000);
    expect(consent("+923451112223")).toBeUndefined(); // "no" for a customer who never consented changes nothing

    // Paid down in the other POS: the next import sets the new balance with one credit entry.
    await csv(`/api/integrations/sources/${s.id}/import/customers`, "Name,Phone,Khata Balance Rs,Refill Consent\nAhmed Raza,0300-1234567,500,no\n");
    expect(bal("+923001234567")).toBe(50000);
    expect(consent("+923001234567")).toEqual({ granted: 0, source: "pos_import" });
    const again = (await csv(`/api/integrations/sources/${s.id}/import/customers`, "Name,Phone,Khata Balance Rs,Refill Consent\nAhmed Raza,0300-1234567,500,no\n")).json();
    expect(again.skipped).toBe(1);
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM khata_entry").get() as { n: number }).n).toBe(3);
  });

  it("rejects a bad balance or consent value for that row only", async () => {
    const { csv, source } = await setup();
    const s = await source("generic");
    const r = (await csv(`/api/integrations/sources/${s.id}/import/customers`,
      "Name,Phone,Khata Balance Rs,Refill Consent\nA,0300-1234567,abc,\nB,0333-5556667,,maybe\nC,0345-1112223,100,haan\n")).json();
    expect(r.errors.map((e: { row: number }) => e.row)).toEqual([2, 3]);
    expect(r.created).toBe(1); // only C: A and B errored
  });

  it("the template has the two optional columns", async () => {
    const { app } = await setup();
    const t = await app.inject("/api/integrations/template/customers.csv");
    expect(t.body.split(/\r?\n/)[0]).toContain("Khata Balance Rs");
    expect(t.body.split(/\r?\n/)[0]).toContain("Refill Consent");
  });
});
