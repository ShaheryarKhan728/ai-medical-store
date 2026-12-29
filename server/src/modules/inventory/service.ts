import { z } from "zod";
import type { AppContext } from "../../context.js";
import { tx } from "../../db/db.js";
import { HttpError, badRequest, notFound } from "../../lib/errors.js";
import { addDays, diffDays, todayPK } from "../../lib/dates.js";
import { clickToChatLink } from "../../lib/messaging.js";
import { normalizePKPhone } from "../../lib/phone.js";
import { rupees } from "../../lib/money.js";

export interface MedicineRow {
  id: number; brand_name: string; salt: string; company: string | null; form: string;
  units_per_strip: number; strips_per_box: number; rx_only: number; retail_price_per_unit: number; reorder_level: number;
}
export interface Pick { batchId: number; qtyUnits: number }
export type MedicineWithStock = MedicineRow & { stockUnits: number; nearestExpiry: string | null };

const today = (ctx: AppContext) => todayPK(ctx.now());

export function getMedicine(ctx: AppContext, id: number): MedicineRow | undefined {
  return ctx.db.prepare("SELECT * FROM medicine WHERE id = ?").get(id) as MedicineRow | undefined;
}

/** Sellable stock: active, not expired. */
export function stockUnits(ctx: AppContext, medicineId: number): number {
  const r = ctx.db.prepare(
    "SELECT COALESCE(SUM(qty_units),0) AS q FROM batch WHERE medicine_id = ? AND status = 'active' AND expiry_date > ?",
  ).get(medicineId, today(ctx)) as { q: number };
  return r.q;
}

/** Earliest expiry among sellable batches (active, in stock, not expired), or null. */
export function nearestExpiry(ctx: AppContext, medicineId: number): string | null {
  const r = ctx.db.prepare(
    "SELECT MIN(expiry_date) AS e FROM batch WHERE medicine_id = ? AND status = 'active' AND qty_units > 0 AND expiry_date > ?",
  ).get(medicineId, today(ctx)) as { e: string | null };
  return r.e ?? null;
}

function withStock(ctx: AppContext, m: MedicineRow): MedicineWithStock {
  return { ...m, stockUnits: stockUnits(ctx, m.id), nearestExpiry: nearestExpiry(ctx, m.id) };
}

/** First-expiry-first-out picks. Expired batches are never picked. Throws 409 if short. */
export function pickFefo(ctx: AppContext, medicineId: number, qtyUnits: number): Pick[] {
  const batches = ctx.db.prepare(
    `SELECT id, qty_units FROM batch WHERE medicine_id = ? AND status = 'active' AND qty_units > 0 AND expiry_date > ?
     ORDER BY expiry_date, id`,
  ).all(medicineId, today(ctx)) as { id: number; qty_units: number }[];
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

// ---------------------------------------------------------------------------
// Fuzzy search
// ---------------------------------------------------------------------------

/** Lowercase, split on non-alphanumerics and at letter/digit boundaries: "Panadol500" → ["panadol","500"]. */
export function searchTokens(s: string): string[] {
  return s.toLowerCase()
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Optimal-string-alignment distance (Levenshtein + adjacent transposition), early exit above `max`. */
function osa(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => {
    const row = new Array<number>(b.length + 1).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length]![b.length]!;
}

/** How well one query token matches one catalogue token (0 = no match). */
function tokenScore(q: string, t: string): number {
  if (q === t) return 4;
  const numeric = /^\d+$/.test(q);
  if (numeric) return 0; // "5" must not match "500"
  if (t.startsWith(q)) return 3;
  if (q.length >= 3 && t.includes(q)) return 1.5;
  if (q.length >= 5) {
    // one typo (insert/delete/substitute/transpose) against the whole token or a prefix of it
    if (osa(q, t, 1) <= 1) return 2;
    for (const len of [q.length - 1, q.length, q.length + 1]) {
      if (len < t.length && len >= 4 && osa(q, t.slice(0, len), 1) <= 1) return 1;
    }
  }
  return 0;
}

interface SearchCandidate { id: number; brand_name: string; salt: string; company: string | null; barcode: string | null }

function scoreCandidate(qTokens: string[], qCompact: string, c: SearchCandidate): number {
  const brand = searchTokens(c.brand_name);
  const salt = searchTokens(c.salt);
  const company = searchTokens(c.company ?? "");
  let total = 0;
  for (const q of qTokens) {
    let best = 0;
    for (const t of brand) { const v = tokenScore(q, t); if (v) best = Math.max(best, v + 1); } // brand matches rank higher
    for (const t of salt) best = Math.max(best, tokenScore(q, t));
    for (const t of company) best = Math.max(best, tokenScore(q, t) * 0.5);
    if (best === 0) {
      // fall back to substring of the compacted name ("panadolextra" style queries)
      const compact = (c.brand_name + c.salt).toLowerCase().replace(/[^a-z0-9]/g, "");
      if (q.length >= 3 && compact.includes(q)) best = 0.5;
    }
    if (best === 0) return 0;
    total += best;
  }
  // whole-query compact match against the brand ("panadol500" vs "Panadol 500") is a strong signal
  const brandCompact = c.brand_name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (qCompact && brandCompact === qCompact) total += 5;
  else if (qCompact && brandCompact.startsWith(qCompact)) total += 2;
  return total;
}

/**
 * Search by brand or salt (or company / barcode); case-insensitive, tolerant of spaces/dashes, letter-digit
 * run-ons ("panadol500"), prefixes ("amlo 5") and one typo for words of 5+ letters ("panadl", "nrovasc").
 * Every query word must match. Best matches first. Empty query lists the catalogue alphabetically.
 */
export function searchMedicines(ctx: AppContext, q: string, limit = 20): MedicineWithStock[] {
  const query = (q ?? "").trim();
  if (!query) {
    const rows = ctx.db.prepare("SELECT * FROM medicine ORDER BY brand_name, id LIMIT ?").all(limit) as unknown as MedicineRow[];
    return rows.map((m) => withStock(ctx, m));
  }
  const byBarcode = ctx.db.prepare("SELECT * FROM medicine WHERE barcode = ?").all(query) as unknown as MedicineRow[];
  if (byBarcode.length) return byBarcode.slice(0, limit).map((m) => withStock(ctx, m));

  const qTokens = searchTokens(query);
  if (!qTokens.length) return [];
  const qCompact = qTokens.join("");
  const candidates = ctx.db.prepare("SELECT id, brand_name, salt, company, barcode FROM medicine").all() as unknown as SearchCandidate[];
  const scored = candidates
    .map((c) => ({ c, s: scoreCandidate(qTokens, qCompact, c) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.c.brand_name.localeCompare(b.c.brand_name) || a.c.id - b.c.id)
    .slice(0, limit);
  return scored.map((x) => withStock(ctx, getMedicine(ctx, x.c.id)!));
}

/** Same salt, other brands, in stock, cheapest first. */
export function findSubstitutes(ctx: AppContext, medicineId: number): MedicineWithStock[] {
  const m = getMedicine(ctx, medicineId);
  if (!m) return [];
  const rows = ctx.db.prepare(
    "SELECT * FROM medicine WHERE lower(trim(salt)) = lower(trim(?)) AND id != ? ORDER BY retail_price_per_unit, brand_name",
  ).all(m.salt, medicineId) as unknown as MedicineRow[];
  return rows.map((r) => withStock(ctx, r)).filter((r) => r.stockUnits > 0);
}

/** Convert a counter quantity (unit / strip / box) to units. */
export function toUnits(m: MedicineRow, qty: number, unit: "unit" | "strip" | "box"): number {
  if (unit === "strip") return qty * m.units_per_strip;
  if (unit === "box") return qty * m.units_per_strip * m.strips_per_box;
  return qty;
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

export const FORMS = ["tablet", "capsule", "syrup", "injection", "drops", "cream", "other"] as const;

export const medicineInput = z.object({
  brandName: z.string().trim().min(1),
  salt: z.string().trim().min(1),
  company: z.string().trim().min(1).nullish(),
  form: z.enum(FORMS).default("tablet"),
  unitsPerStrip: z.number().int().positive().default(10),
  stripsPerBox: z.number().int().positive().default(1),
  rxOnly: z.boolean().default(false),
  retailPricePerUnit: z.number().int().min(0).default(0),
  reorderLevel: z.number().int().min(0).default(0),
  barcode: z.string().trim().min(1).nullish(),
});
export type MedicineInput = z.input<typeof medicineInput>;
const medicinePatch = z.object({
  brandName: z.string().trim().min(1),
  salt: z.string().trim().min(1),
  company: z.string().trim().min(1).nullable(),
  form: z.enum(FORMS),
  unitsPerStrip: z.number().int().positive(),
  stripsPerBox: z.number().int().positive(),
  rxOnly: z.boolean(),
  retailPricePerUnit: z.number().int().min(0),
  reorderLevel: z.number().int().min(0),
  barcode: z.string().trim().min(1).nullable(),
}).partial().refine((o) => Object.keys(o).length > 0, "nothing to update");
export type MedicinePatch = z.input<typeof medicinePatch>;

function findByBrandSalt(ctx: AppContext, brand: string, salt: string): MedicineRow | undefined {
  return ctx.db.prepare("SELECT * FROM medicine WHERE lower(trim(brand_name)) = lower(trim(?)) AND lower(trim(salt)) = lower(trim(?))")
    .get(brand, salt) as MedicineRow | undefined;
}

/** Create a medicine. 409 if the same brand + salt already exists. */
export function createMedicine(ctx: AppContext, input: MedicineInput): MedicineWithStock {
  const m = medicineInput.parse(input);
  if (findByBrandSalt(ctx, m.brandName, m.salt)) throw new HttpError(409, `${m.brandName} (${m.salt}) already exists`);
  const id = Number(ctx.db.prepare(`INSERT INTO medicine (brand_name, salt, company, form, units_per_strip, strips_per_box, rx_only,
    retail_price_per_unit, reorder_level, barcode, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(m.brandName, m.salt, m.company ?? null, m.form, m.unitsPerStrip, m.stripsPerBox, m.rxOnly ? 1 : 0,
      m.retailPricePerUnit, m.reorderLevel, m.barcode ?? null, ctx.now().toISOString()).lastInsertRowid);
  return withStock(ctx, getMedicine(ctx, id)!);
}

const PATCH_COLUMNS: Record<string, string> = {
  brandName: "brand_name", salt: "salt", company: "company", form: "form", unitsPerStrip: "units_per_strip",
  stripsPerBox: "strips_per_box", rxOnly: "rx_only", retailPricePerUnit: "retail_price_per_unit",
  reorderLevel: "reorder_level", barcode: "barcode",
};

/** Update selected fields of a medicine (price, reorder level, ...). */
export function updateMedicine(ctx: AppContext, id: number, patch: MedicinePatch): MedicineWithStock {
  const cur = getMedicine(ctx, id);
  if (!cur) throw notFound("medicine");
  const p = medicinePatch.parse(patch) as Record<string, string | number | boolean | null | undefined>;
  const brand = (p.brandName as string | undefined) ?? cur.brand_name;
  const salt = (p.salt as string | undefined) ?? cur.salt;
  const dup = findByBrandSalt(ctx, brand, salt);
  if (dup && dup.id !== id) throw new HttpError(409, `${brand} (${salt}) already exists`);
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  for (const [k, col] of Object.entries(PATCH_COLUMNS)) {
    if (!(k in p)) continue;
    const v = p[k];
    sets.push(`${col} = ?`);
    vals.push(typeof v === "boolean" ? (v ? 1 : 0) : (v ?? null));
  }
  ctx.db.prepare(`UPDATE medicine SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
  return withStock(ctx, getMedicine(ctx, id)!);
}

export interface BatchView {
  id: number; batchNo: string; expiryDate: string; daysLeft: number; qtyUnits: number; costPricePerUnit: number;
  valuePaisa: number; supplierId: number | null; supplierName: string | null; status: string; expired: boolean; receivedAt: string;
}

/** Medicine with all its batches (earliest expiry first). */
export function getMedicineDetail(ctx: AppContext, id: number): MedicineWithStock & { batches: BatchView[] } {
  const m = getMedicine(ctx, id);
  if (!m) throw notFound("medicine");
  const t = today(ctx);
  const rows = ctx.db.prepare(`SELECT b.*, s.name AS supplier_name FROM batch b LEFT JOIN supplier s ON s.id = b.supplier_id
    WHERE b.medicine_id = ? ORDER BY b.expiry_date, b.id`).all(id) as unknown as BatchRow[];
  const batches = rows.map((b) => ({
    id: b.id, batchNo: b.batch_no, expiryDate: b.expiry_date, daysLeft: diffDays(t, b.expiry_date), qtyUnits: b.qty_units,
    costPricePerUnit: b.cost_price_per_unit, valuePaisa: b.qty_units * b.cost_price_per_unit, supplierId: b.supplier_id,
    supplierName: b.supplier_name ?? null, status: b.status, expired: b.expiry_date <= t, receivedAt: b.received_at,
  }));
  return { ...withStock(ctx, m), batches };
}

interface BatchRow {
  id: number; medicine_id: number; batch_no: string; expiry_date: string; qty_units: number; cost_price_per_unit: number;
  supplier_id: number | null; status: string; received_at: string; supplier_name?: string | null;
}

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

export interface SupplierRow { id: number; name: string; phone: string | null }

export function listSuppliers(ctx: AppContext): SupplierRow[] {
  return ctx.db.prepare("SELECT * FROM supplier ORDER BY name").all() as unknown as SupplierRow[];
}

export function getSupplier(ctx: AppContext, id: number): SupplierRow | undefined {
  return ctx.db.prepare("SELECT * FROM supplier WHERE id = ?").get(id) as SupplierRow | undefined;
}

export const supplierInput = z.object({ name: z.string().trim().min(1), phone: z.string().optional() });

/** Distributor phones are often landlines, so any number with 10–13 digits is accepted; mobiles are normalised to E.164. */
function normalizeSupplierPhone(phone: string): string {
  const mobile = normalizePKPhone(phone);
  if (mobile) return mobile;
  let d = phone.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0")) d = "92" + d.slice(1);
  if (!/^92\d{8,11}$/.test(d)) throw badRequest(`invalid phone number: ${phone}`);
  return "+" + d;
}

export function createSupplier(ctx: AppContext, input: z.input<typeof supplierInput>): SupplierRow {
  const s = supplierInput.parse(input);
  const phone = s.phone ? normalizeSupplierPhone(s.phone) : null;
  const id = Number(ctx.db.prepare("INSERT INTO supplier (name, phone) VALUES (?,?)").run(s.name, phone).lastInsertRowid);
  return getSupplier(ctx, id)!;
}

// ---------------------------------------------------------------------------
// Purchases (receive stock)
// ---------------------------------------------------------------------------

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD").refine(isRealDate, "not a real date");

function isRealDate(s: string): boolean {
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export const purchaseInput = z.object({
  supplierId: z.number().int().positive().optional(),
  lines: z.array(z.object({
    medicineId: z.number().int().positive(),
    batchNo: z.string().trim().min(1),
    expiryDate: isoDate,
    qtyUnits: z.number().int().positive(),
    unit: z.enum(["unit", "strip", "box"]).default("unit"),
    costPricePerUnit: z.number().int().min(0),
  })).min(1),
});
export type PurchaseInput = z.input<typeof purchaseInput>;

export interface ReceivedBatch { batchId: number; medicineId: number; batchNo: string; expiryDate: string; qtyUnits: number; merged: boolean }

/**
 * Insert a batch, or top up an active batch with the same medicine + batch no + expiry
 * (cost becomes the weighted average). Caller validates and wraps in a transaction.
 */
function receiveBatch(ctx: AppContext, b: { medicineId: number; batchNo: string; expiryDate: string; qtyUnits: number;
  costPricePerUnit: number; supplierId: number | null }): ReceivedBatch {
  const existing = ctx.db.prepare(
    "SELECT * FROM batch WHERE medicine_id = ? AND batch_no = ? AND expiry_date = ? AND status = 'active'",
  ).get(b.medicineId, b.batchNo, b.expiryDate) as BatchRow | undefined;
  if (existing) {
    const qty = existing.qty_units + b.qtyUnits;
    const cost = Math.round((existing.qty_units * existing.cost_price_per_unit + b.qtyUnits * b.costPricePerUnit) / qty);
    ctx.db.prepare("UPDATE batch SET qty_units = ?, cost_price_per_unit = ?, supplier_id = COALESCE(?, supplier_id) WHERE id = ?")
      .run(qty, cost, b.supplierId, existing.id);
    return { batchId: existing.id, medicineId: b.medicineId, batchNo: b.batchNo, expiryDate: b.expiryDate, qtyUnits: qty, merged: true };
  }
  const id = Number(ctx.db.prepare(`INSERT INTO batch (medicine_id, batch_no, expiry_date, qty_units, cost_price_per_unit, supplier_id, received_at)
    VALUES (?,?,?,?,?,?,?)`).run(b.medicineId, b.batchNo, b.expiryDate, b.qtyUnits, b.costPricePerUnit, b.supplierId,
    ctx.now().toISOString()).lastInsertRowid);
  return { batchId: id, medicineId: b.medicineId, batchNo: b.batchNo, expiryDate: b.expiryDate, qtyUnits: b.qtyUnits, merged: false };
}

/** Receive a delivery bill: every line needs batch + future expiry. All-or-nothing. */
export function receivePurchase(ctx: AppContext, input: PurchaseInput): { batches: ReceivedBatch[]; totalCostPaisa: number } {
  const p = purchaseInput.parse(input);
  const t = today(ctx);
  if (p.supplierId !== undefined && !getSupplier(ctx, p.supplierId)) throw notFound(`supplier ${p.supplierId}`);
  const lines = p.lines.map((l, i) => {
    const m = getMedicine(ctx, l.medicineId);
    if (!m) throw notFound(`medicine ${l.medicineId}`);
    if (l.expiryDate <= t) throw badRequest(`line ${i + 1}: expiry ${l.expiryDate} must be in the future (today ${t})`);
    const units = toUnits(m, l.qtyUnits, l.unit);
    // cost is per unit as sent; for strip/box lines it is still per unit
    return { ...l, qtyUnits: units };
  });
  return tx(ctx.db, () => {
    const batches = lines.map((l) => receiveBatch(ctx, { ...l, supplierId: p.supplierId ?? null }));
    const totalCostPaisa = lines.reduce((a, l) => a + l.qtyUnits * l.costPricePerUnit, 0);
    return { batches, totalCostPaisa };
  });
}

// ---------------------------------------------------------------------------
// CSV import
// ---------------------------------------------------------------------------

/** RFC-4180-ish CSV: quoted fields, "" escapes, commas/newlines inside quotes, CRLF, BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

/** "Rs 1,250.50" / "1250.5" / "250" → paisa. */
export function parseRupees(s: string): number | null {
  const clean = s.trim().replace(/^(rs\.?|pkr)\s*/i, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  return rupees(Number(clean));
}

function lastDayOfMonth(y: number, m: number): string {
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); // day 0 of next month
}

/** Expiry in YYYY-MM-DD, DD/MM/YYYY, YYYY-MM, MM/YYYY or MM/YY (month-only → last day of month). */
export function parseExpiry(s: string): string | null {
  const v = s.trim();
  let m: RegExpMatchArray | null;
  if ((m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) {
    const d = `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
    return isRealDate(d) ? d : null;
  }
  if ((m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) {
    const d = `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
    return isRealDate(d) ? d : null;
  }
  let y: number, mo: number;
  if ((m = v.match(/^(\d{4})[-/](\d{1,2})$/))) { y = Number(m[1]); mo = Number(m[2]); }
  else if ((m = v.match(/^(\d{1,2})[/-](\d{4}|\d{2})$/))) { mo = Number(m[1]); y = Number(m[2]); if (y < 100) y += 2000; }
  else return null;
  if (mo < 1 || mo > 12) return null;
  return lastDayOfMonth(y, mo);
}

function parseBool(s: string): boolean | null {
  const v = s.trim().toLowerCase();
  if (["1", "yes", "y", "true", "rx"].includes(v)) return true;
  if (["0", "no", "n", "false", "otc", ""].includes(v)) return false;
  return null;
}

function parsePosInt(s: string): number | null {
  const v = s.trim().replace(/,/g, "");
  return /^\d+$/.test(v) && Number(v) > 0 ? Number(v) : null;
}

export const IMPORT_COLUMNS = ["brand_name", "salt", "company", "form", "units_per_strip", "strips_per_box", "rx_only",
  "retail_price_rs", "batch_no", "expiry_date", "qty_units", "cost_price_rs"] as const;

export interface ImportResult {
  created: number; updated: number; batches: number; rows: number;
  errors: { row: number; error: string }[];
}

/**
 * Import a medicine/stock list. Header row required (column order free, extra columns ignored).
 * Medicines are upserted by brand_name + salt (case-insensitive); a row with batch_no adds a batch.
 * `row` in errors is the 1-based CSV line (header = 1). Bad rows are skipped; good rows are kept.
 */
export function importCsv(ctx: AppContext, csv: string, opts: { supplierId?: number } = {}): ImportResult {
  if (opts.supplierId !== undefined && !getSupplier(ctx, opts.supplierId)) throw notFound(`supplier ${opts.supplierId}`);
  const rows = parseCsv(csv);
  if (!rows.length) throw badRequest("empty CSV");
  const header = rows[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  for (const req of ["brand_name", "salt"]) if (!header.includes(req)) throw badRequest(`CSV header must include ${req}`);
  const col = (r: string[], name: string) => {
    const i = header.indexOf(name);
    return i >= 0 ? (r[i] ?? "").trim() : "";
  };
  const t = today(ctx);
  const result: ImportResult = { created: 0, updated: 0, batches: 0, rows: rows.length - 1, errors: [] };
  const createdIds = new Set<number>();
  const updatedIds = new Set<number>();

  tx(ctx.db, () => {
    rows.slice(1).forEach((r, idx) => {
      const rowNo = idx + 2;
      const fail = (error: string) => { result.errors.push({ row: rowNo, error }); };
      const brand = col(r, "brand_name");
      const salt = col(r, "salt");
      if (!brand) return fail("brand_name is required");
      if (!salt) return fail("salt is required");

      const formRaw = col(r, "form").toLowerCase();
      if (formRaw && !(FORMS as readonly string[]).includes(formRaw)) return fail(`unknown form '${formRaw}'`);
      const ints: Record<string, number | undefined> = {};
      for (const name of ["units_per_strip", "strips_per_box"]) {
        const raw = col(r, name);
        if (!raw) continue;
        const n = parsePosInt(raw);
        if (n === null) return fail(`${name} must be a positive whole number`);
        ints[name] = n;
      }
      const rxRaw = col(r, "rx_only");
      const rx = parseBool(rxRaw);
      if (rx === null) return fail(`rx_only must be yes/no or 1/0`);
      const priceRaw = col(r, "retail_price_rs");
      const price = priceRaw ? parseRupees(priceRaw) : undefined;
      if (price === null) return fail(`retail_price_rs '${priceRaw}' is not a rupee amount`);

      const batchNo = col(r, "batch_no");
      let batch: { expiry: string; qty: number; cost: number } | undefined;
      if (batchNo) {
        const expRaw = col(r, "expiry_date");
        const expiry = expRaw ? parseExpiry(expRaw) : null;
        if (!expiry) return fail(`expiry_date '${expRaw}' is not a valid date`);
        if (expiry <= t) return fail(`expiry_date ${expiry} must be in the future`);
        const qty = parsePosInt(col(r, "qty_units"));
        if (qty === null) return fail("qty_units must be a positive whole number");
        const costRaw = col(r, "cost_price_rs");
        const cost = costRaw ? parseRupees(costRaw) : 0;
        if (cost === null) return fail(`cost_price_rs '${costRaw}' is not a rupee amount`);
        batch = { expiry, qty, cost };
      } else if (col(r, "qty_units") || col(r, "expiry_date")) {
        return fail("batch_no is required when qty_units or expiry_date is given");
      }

      let med = findByBrandSalt(ctx, brand, salt);
      if (med) {
        ctx.db.prepare(`UPDATE medicine SET company = COALESCE(?, company), form = COALESCE(?, form),
          units_per_strip = COALESCE(?, units_per_strip), strips_per_box = COALESCE(?, strips_per_box),
          rx_only = COALESCE(?, rx_only), retail_price_per_unit = COALESCE(?, retail_price_per_unit) WHERE id = ?`)
          .run(col(r, "company") || null, formRaw || null, ints.units_per_strip ?? null, ints.strips_per_box ?? null,
            rxRaw ? (rx ? 1 : 0) : null, price ?? null, med.id);
        if (!createdIds.has(med.id)) updatedIds.add(med.id);
      } else {
        const id = Number(ctx.db.prepare(`INSERT INTO medicine (brand_name, salt, company, form, units_per_strip, strips_per_box,
          rx_only, retail_price_per_unit, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
          .run(brand, salt, col(r, "company") || null, formRaw || "tablet", ints.units_per_strip ?? 10, ints.strips_per_box ?? 1,
            rx ? 1 : 0, price ?? 0, ctx.now().toISOString()).lastInsertRowid);
        createdIds.add(id);
        med = getMedicine(ctx, id)!;
      }
      if (batch) {
        receiveBatch(ctx, { medicineId: med.id, batchNo, expiryDate: batch.expiry, qtyUnits: batch.qty,
          costPricePerUnit: batch.cost, supplierId: opts.supplierId ?? null });
        result.batches++;
      }
    });
  });
  result.created = createdIds.size;
  result.updated = updatedIds.size;
  return result;
}

// ---------------------------------------------------------------------------
// Expiry radar
// ---------------------------------------------------------------------------

export type ExpiryBand = "expired" | "30" | "60" | "90" | "later";

export interface ExpiryItem {
  batchId: number; medicineId: number; brandName: string; salt: string; batchNo: string; expiryDate: string; daysLeft: number;
  qtyUnits: number; costPricePerUnit: number; valuePaisa: number; supplierId: number | null; band: ExpiryBand;
}

export function expiryBand(daysLeft: number): ExpiryBand {
  if (daysLeft <= 0) return "expired";
  if (daysLeft <= 30) return "30";
  if (daysLeft <= 60) return "60";
  if (daysLeft <= 90) return "90";
  return "later";
}

/**
 * Active batches with stock that are expired or expire within `within` days (default 90), soonest first.
 * A batch is expired on its expiry date (it is no longer sold that day). Value is at cost.
 */
export function expiryRadar(ctx: AppContext, within = 90): ExpiryItem[] {
  const t = today(ctx);
  const rows = ctx.db.prepare(`SELECT b.*, m.brand_name, m.salt FROM batch b JOIN medicine m ON m.id = b.medicine_id
    WHERE b.status = 'active' AND b.qty_units > 0 AND b.expiry_date <= ? ORDER BY b.expiry_date, m.brand_name, b.id`)
    .all(addDays(t, within)) as unknown as (BatchRow & { brand_name: string; salt: string })[];
  return rows.map((b) => {
    const daysLeft = diffDays(t, b.expiry_date);
    return {
      batchId: b.id, medicineId: b.medicine_id, brandName: b.brand_name, salt: b.salt, batchNo: b.batch_no,
      expiryDate: b.expiry_date, daysLeft, qtyUnits: b.qty_units, costPricePerUnit: b.cost_price_per_unit,
      valuePaisa: b.qty_units * b.cost_price_per_unit, supplierId: b.supplier_id, band: expiryBand(daysLeft),
    };
  });
}

/** For reports: value at cost of expired stock, of stock expiring within 30 and within 90 days (cumulative), batch count. */
export function expirySummary(ctx: AppContext): { expiredValue: number; within30Value: number; within90Value: number; count: number } {
  const out = { expiredValue: 0, within30Value: 0, within90Value: 0, count: 0 };
  for (const i of expiryRadar(ctx, 90)) {
    out.count++;
    if (i.band === "expired") out.expiredValue += i.valuePaisa;
    else {
      out.within90Value += i.valuePaisa;
      if (i.band === "30") out.within30Value += i.valuePaisa;
    }
  }
  return out;
}

export type BatchAction = "return" | "write_off";

/** Take a batch off the shelf: return to supplier (debit note) or write off. Only active batches. */
export interface BatchActionResult {
  batchId: number; medicineId: number; brandName: string; batchNo: string; status: "returned" | "written_off";
  qtyUnits: number; valuePaisa: number; supplierId: number | null; debitNote?: string;
}

export function batchAction(ctx: AppContext, batchId: number, action: BatchAction): BatchActionResult {
  const b = ctx.db.prepare("SELECT b.*, m.brand_name FROM batch b JOIN medicine m ON m.id = b.medicine_id WHERE b.id = ?")
    .get(batchId) as (BatchRow & { brand_name: string }) | undefined;
  if (!b) throw notFound("batch");
  if (b.status !== "active") throw new HttpError(409, `batch ${batchId} is already ${b.status}`);
  const status: BatchActionResult["status"] = action === "return" ? "returned" : "written_off";
  ctx.db.prepare("UPDATE batch SET status = ? WHERE id = ? AND status = 'active'").run(status, batchId);
  const valuePaisa = b.qty_units * b.cost_price_per_unit;
  const out: BatchActionResult = { batchId, medicineId: b.medicine_id, brandName: b.brand_name, batchNo: b.batch_no, status,
    qtyUnits: b.qty_units, valuePaisa, supplierId: b.supplier_id };
  if (action === "return") {
    const sup = b.supplier_id ? getSupplier(ctx, b.supplier_id) : undefined;
    out.debitNote = `Debit note ${todayPK(ctx.now())}${sup ? ` to ${sup.name}` : ""}: return ${b.brand_name} batch ${b.batch_no}` +
      ` (exp ${b.expiry_date}), ${b.qty_units} units, Rs ${(valuePaisa / 100).toFixed(2)} at cost.`;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Reorder
// ---------------------------------------------------------------------------

export interface ReorderItem {
  medicineId: number; brandName: string; salt: string; company: string | null; stockUnits: number; reorderLevel: number;
  unitsPerBox: number; suggestedBoxes: number; suggestedUnits: number; lastSupplierId: number | null;
}

/** Medicines (with a reorder level set) at or below it. Suggest 2×level − stock, rounded up to whole boxes. */
export function reorderList(ctx: AppContext): ReorderItem[] {
  const meds = ctx.db.prepare("SELECT * FROM medicine WHERE reorder_level > 0 ORDER BY brand_name").all() as unknown as MedicineRow[];
  const lastSup = ctx.db.prepare("SELECT supplier_id FROM batch WHERE medicine_id = ? AND supplier_id IS NOT NULL ORDER BY received_at DESC, id DESC LIMIT 1");
  const out: ReorderItem[] = [];
  for (const m of meds) {
    const stock = stockUnits(ctx, m.id);
    if (stock > m.reorder_level) continue;
    const unitsPerBox = Math.max(1, m.units_per_strip * m.strips_per_box);
    const need = 2 * m.reorder_level - stock;
    const suggestedBoxes = Math.max(1, Math.ceil(need / unitsPerBox));
    const sup = lastSup.get(m.id) as { supplier_id: number } | undefined;
    out.push({ medicineId: m.id, brandName: m.brand_name, salt: m.salt, company: m.company, stockUnits: stock,
      reorderLevel: m.reorder_level, unitsPerBox, suggestedBoxes, suggestedUnits: suggestedBoxes * unitsPerBox,
      lastSupplierId: sup?.supplier_id ?? null });
  }
  return out;
}

/**
 * WhatsApp order text to a distributor. By default lists items last bought from this supplier plus items with no
 * supplier history; `all` lists every reorder item. 409 if there is nothing to order, 400 if the supplier has no phone.
 */
export function reorderWhatsApp(ctx: AppContext, supplierId: number, opts: { all?: boolean } = {}): {
  supplierId: number; supplierName: string; to: string; text: string; link: string; items: ReorderItem[];
} {
  const sup = getSupplier(ctx, supplierId);
  if (!sup) throw notFound("supplier");
  if (!sup.phone) throw badRequest(`supplier ${sup.name} has no phone number`);
  const items = reorderList(ctx).filter((i) => opts.all || i.lastSupplierId === null || i.lastSupplierId === supplierId);
  if (!items.length) throw new HttpError(409, "nothing to reorder");
  const store = ctx.db.prepare("SELECT name FROM store WHERE id = 1").get() as { name: string } | undefined;
  const lines = items.map((i, n) =>
    `${n + 1}. ${i.brandName} (${i.salt}) — ${i.suggestedBoxes} ${i.suggestedBoxes === 1 ? "box" : "boxes"} (${i.suggestedUnits} units)`);
  const text = [
    `Assalam o Alaikum ${sup.name},`,
    `${store?.name ?? "Our store"} ka order (${todayPK(ctx.now())}):`,
    ...lines,
    "Meherbani kar ke rate aur delivery time confirm kar dein. Shukriya.",
  ].join("\n");
  return { supplierId, supplierName: sup.name, to: sup.phone, text, link: clickToChatLink(sup.phone, text), items };
}
