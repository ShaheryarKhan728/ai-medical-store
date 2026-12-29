import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { makeTestApp } from "./helpers.js";
import { detectMapping, IMPORT_KINDS, TEMPLATE } from "../src/modules/integrations/profiles.js";
import { cellText, csvTable, kindForSheet, readWorkbook } from "../src/modules/integrations/files.js";

// Seeded clock: 2026-12-29 09:00 PKT. Seed customers (all with refill consent): Ahmed Raza 0300-1234567, ...

type T = Awaited<ReturnType<typeof makeTestApp>>;
type Ctx = T["ctx"];
const count = (ctx: Ctx, sql: string) => (ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get() as { n: number }).n;

/** multipart/form-data body with optional fields (sent before the file) and one file. */
function multipart(file: { name: string; data: Buffer; type?: string } | null, fields: Record<string, string> = {}) {
  const boundary = "----amsTestBoundary7MA4YWxkTrZu0gW";
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
      `Content-Type: ${file.type ?? "application/octet-stream"}\r\n\r\n`));
    parts.push(file.data, Buffer.from("\r\n"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

async function setup(mode: "builtin" | "external" = "external") {
  const t = await makeTestApp();
  await t.app.inject({ method: "PATCH", url: "/api/integrations/mode", payload: { posMode: mode } });
  const src = (await t.app.inject({ method: "POST", url: "/api/integrations/sources", payload: { name: "Counter PC", posSystem: "generic" } })).json() as { id: number };
  const upload = (file: { name: string; data: Buffer; type?: string } | null, query = "", fields: Record<string, string> = {}) =>
    t.app.inject({ method: "POST", url: `/api/integrations/sources/${src.id}/upload${query}`, ...multipart(file, fields) });
  return { ...t, sourceId: src.id, upload };
}

type Cell = string | number | Date | null;
async function workbook(sheets: Record<string, Cell[][]>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = wb.addWorksheet(name);
    for (const r of rows) ws.addRow(r);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const d = (y: number, m: number, day: number) => new Date(Date.UTC(y, m - 1, day));

/** A store's filled-in copy of our template: real Excel types (dates, numbers, a number-typed phone). */
async function filledTemplate(): Promise<Buffer> {
  return workbook({
    Instructions: [["Read me"], ["anything here is ignored"]],
    Sales: [
      TEMPLATE.sales.columns.map((c) => c.header),
      TEMPLATE.sales.example,
      ["INV-501", d(2026, 12, 20), 3001234567, "Ahmed Raza", "IC-NOR5", null, "Norvasc 5", 3, "strip", 350, 1050, "Cash"],
      ["INV-501", d(2026, 12, 20), 3001234567, "Ahmed Raza", "IC-PAN", null, "Panadol", 2, "strip", 25, 50, "Cash"],
      [],
      ["INV-502", "21/12/2026", "0321-1112233", "Fatima Bibi", "IC-UNK", null, "Dawa-e-Khas 10", 1, "box", null, "Rs 1,200", "udhaar"],
    ],
    Customers: [
      ["Customer ID", "Name", "Phone"],
      ["EXAMPLE-C001", "Ahmed Raza", "0300-1234567"],
      ["C-9", "Nadia Shah", "0345-9876543"],
    ],
    Stock: [
      TEMPLATE.stock.columns.map((c) => c.header),
      ["IC-XPL", null, "Xplendid 20", "Esomeprazole 20mg", "XP01", d(2027, 1, 31), 40, 12.5, 15],
      ["IC-NOR5", null, "Norvasc 5", "Amlodipine 5mg", "NV2503", "09/2027", 85, 28, 35],
    ],
  });
}

describe("template downloads", () => {
  it("template.xlsx has Instructions + Sales/Customers/Stock with headers and an example row that maps fully", async () => {
    const { app } = await makeTestApp();
    const res = await app.inject("/api/integrations/template.xlsx");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("spreadsheetml");
    expect(res.headers["content-disposition"]).toContain("ai-medical-store-template.xlsx");
    const raw = new ExcelJS.Workbook();
    await raw.xlsx.load(res.rawPayload as unknown as ArrayBuffer);
    expect(raw.worksheets.map((w) => w.name)).toEqual(["Instructions", "Sales", "Customers", "Stock"]);
    const instructions = raw.getWorksheet("Instructions")!.getColumn(1).values.join("\n");
    expect(instructions).toContain("English");
    expect(instructions).toContain("Roman Urdu");
    expect(instructions).toMatch(/dobara upload karne se kuch double nahin hota/);
    const sheets = await readWorkbook(res.rawPayload);
    for (const kind of IMPORT_KINDS) {
      const s = sheets.find((x) => x.name === TEMPLATE[kind].sheet)!;
      expect(s.table.headers).toEqual(TEMPLATE[kind].columns.map((c) => c.header));
      expect(s.table.rows).toEqual([]); // the EXAMPLE- row is skipped on read
      const m = detectMapping(s.table.headers, "generic", kind);
      expect(m.missingRequired).toEqual([]);
      for (const c of TEMPLATE[kind].columns) expect(m.mapping[c.field]).toBe(c.header);
      expect(m.unmappedHeaders).toEqual([]);
    }
  });

  it("serves a CSV template per kind", async () => {
    const { app } = await makeTestApp();
    const res = await app.inject("/api/integrations/template/sales.csv");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.body.split("\r\n")[0]).toBe("Invoice No,Date,Customer Phone,Customer Name,Item Code,Barcode,Item Name,Qty,Unit,Unit Price Rs,Line Total Rs,Payment Method");
    expect(res.body).toContain("EXAMPLE-1001,05/12/2026");
    expect((await app.inject("/api/integrations/template/stock.csv")).body).toMatch(/^Item Code,Barcode,Brand Name,Salt,Batch No,Expiry Date,Qty Units,Cost Rs,Retail Rs\r\n/);
    expect((await app.inject("/api/integrations/template/orders.csv")).statusCode).toBe(400);
  });

  it("lists profiles with our template first-class", async () => {
    const { app } = await makeTestApp();
    const p = (await app.inject("/api/integrations/profiles")).json() as { posSystem: string; verified: boolean }[];
    expect(p.find((x) => x.posSystem === "generic")?.verified).toBe(true);
    expect(p.filter((x) => !x.verified).map((x) => x.posSystem).sort()).toEqual(["karobarplus", "other", "pharnix", "sellypos"]);
  });
});

describe("file helpers", () => {
  it("reads Excel cell values as text", () => {
    expect(cellText(d(2026, 12, 5))).toBe("2026-12-05");
    expect(cellText(3001234567)).toBe("3001234567");
    expect(cellText(0.1 + 0.2)).toBe("0.3");
    expect(cellText({ richText: [{ text: "Nor" }, { text: "vasc" }] })).toBe("Norvasc");
    expect(cellText({ formula: "A1*2", result: 700 } as ExcelJS.CellValue)).toBe("700");
    expect(cellText(null)).toBe("");
  });

  it("maps sheet names to kinds and skips example and blank rows in CSV", () => {
    expect(kindForSheet(" Sales ")).toBe("sales");
    expect(kindForSheet("CUSTOMERS")).toBe("customers");
    expect(kindForSheet("Stock")).toBe("stock");
    expect(kindForSheet("Sheet1")).toBeNull();
    const t = csvTable("Invoice No,Qty\nEXAMPLE-1,1\n\nA-1,2\n");
    expect(t.rows).toEqual([{ row: 3, cells: ["A-1", "2"] }]);
  });
});

describe("one-file upload", () => {
  it("preview of a filled template shows each sheet's mapping and rows and writes nothing", async () => {
    const { ctx, upload } = await setup();
    const res = await upload({ name: "december.xlsx", data: await filledTemplate() }, "?preview=1");
    expect(res.statusCode).toBe(200);
    const r = res.json();
    expect(r).toMatchObject({ format: "xlsx", preview: true, fileName: "december.xlsx" });
    expect(r.sheets.map((s: { sheet: string; kind: string }) => [s.sheet, s.kind])).toEqual([["Customers", "customers"], ["Stock", "stock"], ["Sales", "sales"]]);
    const sales = r.sheets[2].preview;
    expect(sales.missingRequired).toEqual([]);
    expect(sales.totalRows).toBe(3);
    expect(sales.rows[0]).toMatchObject({ row: 3, ok: true, record: { invoiceNo: "INV-501", date: "2026-12-20", customerPhone: "3001234567", qty: 3, unit: "strip", lineTotal: 105000 },
      match: { brandName: "Norvasc 5" } });
    expect(sales.rows[2]).toMatchObject({ row: 6, record: { invoiceNo: "INV-502", unit: "box", lineTotal: 120000, paymentMethod: "khata" }, match: null });
    expect(r.sheets[1].preview.rows[0]).toMatchObject({ record: { expiry: "2027-01-31", qtyUnits: 40, cost: 1250 } });
    for (const t of ["sale", "medicine WHERE brand_name = 'Xplendid 20'", "unmatched_item", "import_run", "customer WHERE name = 'Nadia Shah'"]) {
      expect(count(ctx, t)).toBe(0);
    }
  });

  it("imports every sheet in order (customers, stock, sales) and re-upload doesn't duplicate", async () => {
    const { ctx, upload, sourceId } = await setup();
    const file = { name: "december.xlsx", data: await filledTemplate() };
    const res = await upload(file);
    expect(res.statusCode).toBe(200);
    const r = res.json();
    const by = (k: string) => r.sheets.find((s: { kind: string }) => s.kind === k);
    expect(by("customers")).toMatchObject({ ok: true, result: { via: "upload", rows: 1, created: 1 } });
    expect(by("stock")).toMatchObject({ ok: true, result: { rows: 2, created: 1, updated: 1, errors: [] } });
    expect(by("sales")).toMatchObject({ ok: true, result: { rows: 3, created: 2, errors: [] } });
    expect(by("sales").result.details).toMatchObject({ unmatchedLines: 1, refillPlansUpdated: 1 });

    // Norvasc matched by the item code the stock sheet just stored; 3 strips → 30 units; plan from the chronic list.
    const inv = ctx.db.prepare("SELECT id, total, sale_date, payment_method, customer_id FROM sale WHERE external_id = 'INV-501'").get() as Record<string, number | string>;
    expect(inv).toMatchObject({ total: 110000, sale_date: "2026-12-20", payment_method: "cash" });
    expect(ctx.db.prepare("SELECT qty_units, unit_price, line_total FROM sale_line WHERE sale_id = ? ORDER BY id").all(inv.id!))
      .toEqual([{ qty_units: 30, unit_price: 3500, line_total: 105000 }, { qty_units: 20, unit_price: 250, line_total: 5000 }]);
    expect(ctx.db.prepare("SELECT run_out_date FROM refill_plan WHERE customer_id = ?").get(inv.customer_id!)).toEqual({ run_out_date: "2027-01-19" });
    expect(ctx.db.prepare("SELECT qty_units, expiry_date FROM batch WHERE batch_no = 'XP01'").get()).toEqual({ qty_units: 40, expiry_date: "2027-01-31" });
    expect(ctx.db.prepare("SELECT raw_name FROM unmatched_item").all()).toEqual([{ raw_name: "Dawa-e-Khas 10" }]);
    expect(count(ctx, "customer WHERE name = 'Ahmed Raza'")).toBe(1); // EXAMPLE row skipped, real row matched seed by phone

    const again = (await upload(file)).json();
    expect(again.sheets.map((s: { result: { created: number } }) => s.result.created)).toEqual([0, 0, 0]);
    expect(count(ctx, "sale")).toBe(2);
    expect(count(ctx, "sale_line")).toBe(2);
    expect(count(ctx, `import_run WHERE source_id = ${sourceId} AND via = 'upload'`)).toBe(6);
  });

  it("builtin mode: the Sales sheet gets 409 but the other sheets still import", async () => {
    const { ctx, upload } = await setup("builtin");
    const r = (await upload({ name: "december.xlsx", data: await filledTemplate() })).json();
    const sales = r.sheets.find((s: { kind: string }) => s.kind === "sales");
    expect(sales).toMatchObject({ ok: false, status: 409 });
    expect(sales.error).toMatch(/builtin POS mode/);
    expect(r.sheets.filter((s: { ok: boolean }) => s.ok).map((s: { kind: string }) => s.kind)).toEqual(["customers", "stock"]);
    expect(count(ctx, "sale")).toBe(0);
    expect(count(ctx, "batch WHERE batch_no = 'XP01'")).toBe(1);
  });

  it("a single unnamed sheet uses `kind`, or is guessed from its headers", async () => {
    const { ctx, upload } = await setup();
    const book = await workbook({ Sheet1: [["Customer ID", "Name", "Phone"], ["K-1", "Zara", "0300 1112222"]] });
    const r = (await upload({ name: "c.xlsx", data: book })).json();
    expect(r.sheets).toMatchObject([{ sheet: "Sheet1", kind: "customers", ok: true, result: { created: 1 } }]);
    const stockBook = await workbook({ Sheet1: [["Item Name", "Qty"], ["Panadol", 10]] });
    // "Item Name, Qty" could only be stock here (sales needs an invoice no); with kind=stock it's explicit
    const s = (await upload({ name: "s.xlsx", data: stockBook }, "", { kind: "stock" })).json();
    expect(s.sheets[0]).toMatchObject({ kind: "stock", ok: true });
    expect(count(ctx, "customer WHERE name = 'Zara'")).toBe(1);
  });

  it("CSV upload: kind guessed, or chosen; unclear headers → 400 asking for the kind", async () => {
    const { ctx, upload } = await setup();
    const csv = Buffer.from("Invoice No,Date,Item Name,Qty Units,Line Total Rs\nU-1,28/12/2026,Panadol,10,25\n");
    const r = (await upload({ name: "sales.csv", data: csv, type: "text/csv" })).json();
    expect(r).toMatchObject({ format: "csv", sheets: [{ kind: "sales", ok: true, result: { created: 1 } }] });
    expect(count(ctx, "sale")).toBe(1);
    const unclear = await upload({ name: "x.csv", data: Buffer.from("Foo,Bar\n1,2\n") });
    expect(unclear.statusCode).toBe(400);
    expect(unclear.json().error).toMatch(/can't tell whether 'x.csv' is sales, customers or stock/);
    const chosen = await upload({ name: "x.csv", data: Buffer.from("Foo,Bar\n1,2\n") }, "?kind=stock");
    expect(chosen.json().sheets[0]).toMatchObject({ ok: false, status: 400 });
    expect(chosen.json().sheets[0].error).toMatch(/stock: could not find column/);
  });

  it("rejects .xls, damaged .xlsx, empty and oversized files and non-multipart requests", async () => {
    const { app, upload, sourceId } = await setup();
    const xls = await upload({ name: "old.xls", data: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) });
    expect(xls.statusCode).toBe(400);
    expect(xls.json().error).toMatch(/\.xls files are not supported/);
    expect((await upload({ name: "bad.xlsx", data: Buffer.from("hello") })).json().error).toMatch(/damaged/);
    const brokenZip = await upload({ name: "bad.xlsx", data: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(50)]) });
    expect(brokenZip.statusCode).toBe(400);
    expect((await upload({ name: "empty.csv", data: Buffer.from("\n\n") })).json().error).toMatch(/no data found/);
    expect((await upload(null)).statusCode).toBe(400);
    const big = await upload({ name: "big.csv", data: Buffer.alloc(10 * 1024 * 1024 + 10, 0x41) });
    expect(big.statusCode).toBe(413);
    const notMultipart = await app.inject({ method: "POST", url: `/api/integrations/sources/${sourceId}/upload`, payload: { a: 1 } });
    expect(notMultipart.statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/integrations/sources/999/upload", ...multipart({ name: "a.csv", data: Buffer.from("Name,Phone\nA,03001234567\n") }) })).statusCode).toBe(404);
  });

  it("full=1 as a form field zeroes the source's missing batches", async () => {
    const { ctx, upload } = await setup();
    await upload({ name: "december.xlsx", data: await filledTemplate() });
    const onlyNorvasc = await workbook({ Stock: [TEMPLATE.stock.columns.map((c) => c.header), ["IC-NOR5", null, "Norvasc 5", "Amlodipine 5mg", "NV2503", "09/2027", 80, 28, 35]] });
    const r = (await upload({ name: "stock.xlsx", data: onlyNorvasc }, "", { full: "1" })).json();
    expect(r.sheets[0].result.details).toMatchObject({ full: true, zeroedBatches: 1 });
    expect(ctx.db.prepare("SELECT qty_units FROM batch WHERE batch_no = 'XP01'").get()).toEqual({ qty_units: 0 });
  });
});
