import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import type { DB } from "../../db/db.js";
import { tx } from "../../db/db.js";
import { HttpError, badRequest, notFound } from "../../lib/errors.js";
import { todayPK } from "../../lib/dates.js";
import { normalizePKPhone } from "../../lib/phone.js";
import { findCustomerByPhone, hasConsent, recordConsent, upsertCustomer } from "../core.js";
import { khataBalance } from "../pos/service.js";
import {
  getMedicine, parseExpiry, parseRupees, searchMedicines, searchTokens, toUnits, type MedicineRow,
} from "../inventory/service.js";
import { listPlans, upsertPlanFromSale, type RefillPlan } from "../refills/service.js";
import {
  FIELDS, IMPORT_KINDS, POS_SYSTEMS, REQUIRED, detectMapping, isChronicSalt, mapPaymentMethod, mapUnit, presetInfo,
  type CustomMapping, type DetectedMapping, type ImportKind, type PaymentMethod, type PosSystem,
} from "./profiles.js";
import { csvTable, detectFormat, kindForSheet, readWorkbook, type Table } from "./files.js";

// ---------------------------------------------------------------------------------------------
// Schema helpers
// ---------------------------------------------------------------------------------------------

/**
 * Unique (external_source_id, external_id) indexes. Kept out of schema.sql because schema.sql runs
 * before addMissingColumns adds these columns to older databases. Idempotent.
 */
export function ensureIntegrationIndexes(db: DB): void {
  for (const t of ["sale", "customer", "medicine"]) {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${t}_external ON ${t}(external_source_id, external_id) WHERE external_id IS NOT NULL`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_batch_external_source ON batch(external_source_id) WHERE external_source_id IS NOT NULL");
}

/** Run fn in a savepoint inside the current transaction; on throw roll back just fn's writes and rethrow. */
function savepoint<T>(db: DB, fn: () => T): T {
  db.exec("SAVEPOINT integ_row");
  try {
    const out = fn();
    db.exec("RELEASE integ_row");
    return out;
  } catch (e) {
    db.exec("ROLLBACK TO integ_row");
    db.exec("RELEASE integ_row");
    throw e;
  }
}

const today = (ctx: AppContext) => todayPK(ctx.now());
const nowIso = (ctx: AppContext) => ctx.now().toISOString();

// ---------------------------------------------------------------------------------------------
// Store mode
// ---------------------------------------------------------------------------------------------

export type PosMode = "builtin" | "external";

export function getPosMode(ctx: AppContext): PosMode {
  const r = ctx.db.prepare("SELECT pos_mode FROM store WHERE id = 1").get() as { pos_mode: PosMode } | undefined;
  if (!r) throw notFound("store settings");
  return r.pos_mode;
}

export const posModeInput = z.object({ posMode: z.enum(["builtin", "external"]) });

export function setPosMode(ctx: AppContext, input: z.input<typeof posModeInput>): { posMode: PosMode } {
  const { posMode } = posModeInput.parse(input);
  getPosMode(ctx);
  ctx.db.prepare("UPDATE store SET pos_mode = ? WHERE id = 1").run(posMode);
  return { posMode };
}

// ---------------------------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------------------------

interface SourceRow {
  id: number; name: string; pos_system: PosSystem; api_key_hash: string; mapping_json: string | null;
  created_at: string; last_sync_at: string | null;
}

export const hashApiKey = (key: string): string => createHash("sha256").update(key, "utf8").digest("hex");

function newApiKey(): string {
  return "ams_" + randomBytes(24).toString("base64url");
}

function parseMapping(json: string | null): CustomMapping {
  if (!json) return {};
  try { return JSON.parse(json) as CustomMapping; } catch { return {}; }
}

function sourceView(s: SourceRow) {
  return {
    id: s.id, name: s.name, posSystem: s.pos_system, mapping: parseMapping(s.mapping_json),
    preset: presetInfo(s.pos_system), createdAt: s.created_at, lastSyncAt: s.last_sync_at,
  };
}
export type SourceView = ReturnType<typeof sourceView>;

function getSourceRow(ctx: AppContext, id: number): SourceRow {
  const s = ctx.db.prepare("SELECT * FROM integration_source WHERE id = ?").get(id) as SourceRow | undefined;
  if (!s) throw notFound(`integration source ${id}`);
  return s;
}

const mappingSchema = z.object({
  sales: z.partialRecord(z.enum(FIELDS.sales), z.string().min(1)).optional(),
  customers: z.partialRecord(z.enum(FIELDS.customers), z.string().min(1)).optional(),
  stock: z.partialRecord(z.enum(FIELDS.stock), z.string().min(1)).optional(),
}).strict();

export const sourceInput = z.object({
  name: z.string().trim().min(1),
  posSystem: z.enum(POS_SYSTEMS).default("generic"),
  mapping: mappingSchema.optional(),
});

export function createSource(ctx: AppContext, input: z.input<typeof sourceInput>): SourceView & { apiKey: string } {
  const s = sourceInput.parse(input);
  const apiKey = newApiKey();
  const id = Number(ctx.db.prepare(
    "INSERT INTO integration_source (name, pos_system, api_key_hash, mapping_json, created_at) VALUES (?,?,?,?,?)",
  ).run(s.name, s.posSystem, hashApiKey(apiKey), s.mapping ? JSON.stringify(s.mapping) : null, nowIso(ctx)).lastInsertRowid);
  return { ...sourceView(getSourceRow(ctx, id)), apiKey };
}

export function listSources(ctx: AppContext): SourceView[] {
  return (ctx.db.prepare("SELECT * FROM integration_source ORDER BY id").all() as unknown as SourceRow[]).map(sourceView);
}

export function getSource(ctx: AppContext, id: number): SourceView {
  return sourceView(getSourceRow(ctx, id));
}

export const sourcePatch = z.object({
  name: z.string().trim().min(1).optional(),
  posSystem: z.enum(POS_SYSTEMS).optional(),
  /** Replaces the custom mapping for the kinds given; `null` for a kind clears it; `null` overall clears all. */
  mapping: z.union([z.null(), z.object({
    sales: z.partialRecord(z.enum(FIELDS.sales), z.string().min(1)).nullable().optional(),
    customers: z.partialRecord(z.enum(FIELDS.customers), z.string().min(1)).nullable().optional(),
    stock: z.partialRecord(z.enum(FIELDS.stock), z.string().min(1)).nullable().optional(),
  }).strict()]).optional(),
}).refine((o) => Object.keys(o).length > 0, "nothing to update");

export function updateSource(ctx: AppContext, id: number, patch: z.input<typeof sourcePatch>): SourceView {
  const cur = getSourceRow(ctx, id);
  const p = sourcePatch.parse(patch);
  let mapping = parseMapping(cur.mapping_json);
  if (p.mapping === null) mapping = {};
  else if (p.mapping) {
    for (const k of IMPORT_KINDS) {
      const v = p.mapping[k];
      if (v === null) delete mapping[k];
      else if (v) mapping[k] = v as Record<string, string>;
    }
  }
  ctx.db.prepare("UPDATE integration_source SET name = ?, pos_system = ?, mapping_json = ? WHERE id = ?")
    .run(p.name ?? cur.name, p.posSystem ?? cur.pos_system, Object.keys(mapping).length ? JSON.stringify(mapping) : null, id);
  return getSource(ctx, id);
}

/** New push API key for a source (the old one stops working). Shown once. */
export function rotateApiKey(ctx: AppContext, id: number): { id: number; apiKey: string } {
  getSourceRow(ctx, id);
  const apiKey = newApiKey();
  ctx.db.prepare("UPDATE integration_source SET api_key_hash = ? WHERE id = ?").run(hashApiKey(apiKey), id);
  return { id, apiKey };
}

/** Source for a push API key; 401 when missing or wrong. */
export function authenticateSource(ctx: AppContext, apiKey: string | undefined): SourceView {
  if (!apiKey) throw new HttpError(401, "missing x-api-key header");
  const s = ctx.db.prepare("SELECT * FROM integration_source WHERE api_key_hash = ?").get(hashApiKey(apiKey)) as SourceRow | undefined;
  if (!s) throw new HttpError(401, "invalid API key");
  return sourceView(s);
}

// ---------------------------------------------------------------------------------------------
// Parsing records (our field names → typed values)
// ---------------------------------------------------------------------------------------------

/** One input record keyed by our field names, plus its row number (CSV line, header = 1; push: 1-based index). */
export interface RawRecord { row: number; f: Record<string, string> }

const v = (r: RawRecord, field: string): string => (r.f[field] ?? "").trim();

/** Rupee amount; also accepts the Pakistani "1,250/-" style. */
function rupeesOf(s: string): number | null {
  return parseRupees(s.replace(/\/-\s*$/, "").replace(/\s+/g, " ").trim());
}

/** Non-negative whole number, commas allowed ("1,200"); "12.0" accepted. */
function wholeOf(s: string): number | null {
  const t = s.replace(/,/g, "").trim();
  if (!/^\d+(\.0+)?$/.test(t)) return null;
  return Number(t.split(".")[0]);
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function realDate(y: number, m: number, d: number): string | null {
  const iso = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const dt = new Date(iso + "T00:00:00Z");
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === iso ? iso : null;
}

/**
 * A sale date. Pakistani POS exports write DD/MM/YYYY (day first), often with a time:
 * "05/11/2026", "5-11-2026 14:32", "05/11/26", "2026-11-05", "2026-11-05T09:12:00", "5-Nov-2026", "05 Nov 2026 3:15 PM".
 */
export function parseSaleDate(s: string): string | null {
  const t = s.trim();
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/))) return realDate(+m[1]!, +m[2]!, +m[3]!);
  if ((m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:\s.*)?$/))) {
    const y = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
    return realDate(y, +m[2]!, +m[1]!);
  }
  if ((m = t.match(/^(\d{1,2})[\s/-]([a-z]{3})[a-z]*[\s/,-]+(\d{4}|\d{2})(?:\s.*)?$/i))) {
    const mo = MONTHS[m[2]!.toLowerCase()];
    if (!mo) return null;
    const y = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
    return realDate(y, mo, +m[1]!);
  }
  return null;
}

class RowError extends Error {}
const fail = (msg: string): never => { throw new RowError(msg); };

export interface SaleLineRec {
  row: number; invoiceNo: string; date: string | null; customerPhone: string | null; customerName: string | null;
  itemCode: string | null; barcode: string | null; itemName: string | null;
  qtyUnits: number | null; qty: number | null; unit: "unit" | "strip" | "box";
  unitPrice: number | null; lineTotal: number | null; paymentMethod: PaymentMethod; paymentRaw: string | null; paymentKnown: boolean;
}

export function parseSaleRecord(r: RawRecord, defaultDate: string): SaleLineRec {
  const invoiceNo = v(r, "invoice_no") || fail("invoice_no is required");
  const dateRaw = v(r, "date");
  const date = dateRaw ? parseSaleDate(dateRaw) ?? fail(`date '${dateRaw}' is not a date (use DD/MM/YYYY or YYYY-MM-DD)`) : defaultDate;
  const itemCode = v(r, "item_code") || null;
  const barcode = v(r, "barcode") || null;
  const itemName = v(r, "item_name") || null;
  if (!itemCode && !barcode && !itemName) fail("item_code, barcode or item_name is required");
  const qtyUnitsRaw = v(r, "qty_units");
  const qtyRaw = v(r, "qty");
  let qtyUnits: number | null = null;
  let qty: number | null = null;
  if (qtyUnitsRaw) {
    qtyUnits = wholeOf(qtyUnitsRaw);
    if (qtyUnits === null || qtyUnits <= 0) fail(`qty_units '${qtyUnitsRaw}' must be a positive whole number (returns are not imported)`);
  } else if (qtyRaw) {
    qty = wholeOf(qtyRaw);
    if (qty === null || qty <= 0) fail(`qty '${qtyRaw}' must be a positive whole number (returns are not imported)`);
  } else fail("qty_units or qty is required");
  const unitRaw = v(r, "unit");
  const unit = qtyUnits !== null ? "unit" : mapUnit(unitRaw) ?? fail(`unknown unit '${unitRaw}' (use unit/tablet, strip or box)`);
  const priceRaw = v(r, "unit_price_rs");
  const unitPrice = priceRaw ? rupeesOf(priceRaw) ?? fail(`unit_price_rs '${priceRaw}' is not a rupee amount`) : null;
  const totalRaw = v(r, "line_total_rs");
  const lineTotal = totalRaw ? rupeesOf(totalRaw) ?? fail(`line_total_rs '${totalRaw}' is not a rupee amount`) : null;
  const pay = mapPaymentMethod(v(r, "payment_method"));
  const phoneRaw = v(r, "customer_phone");
  return {
    row: r.row, invoiceNo, date, customerPhone: phoneRaw || null, customerName: v(r, "customer_name") || null,
    itemCode, barcode, itemName, qtyUnits, qty, unit, unitPrice, lineTotal,
    paymentMethod: pay.method, paymentRaw: v(r, "payment_method") || null, paymentKnown: pay.known,
  };
}

export interface CustomerRec {
  row: number; externalId: string | null; name: string | null; phone: string | null; phoneRaw: string | null;
  /** Paisa owed now, or null when the column is blank / absent (= leave khata as it is; new customer owes nothing). */
  khataBalance: number | null;
  /** true = agreed to refill reminders, false = said no, null = blank (no consent recorded, so no reminders). */
  refillConsent: boolean | null;
}

const YES = /^(y|yes|haan|han|ha|ji|jee|1|true|agreed?|ok)$/i;
const NO = /^(n|no|nahi|nahin|0|false|stop)$/i;

export function parseCustomerRecord(r: RawRecord): CustomerRec {
  const externalId = v(r, "external_id") || null;
  const phoneRaw = v(r, "phone") || null;
  const phone = phoneRaw ? normalizePKPhone(phoneRaw) : null;
  if (!phone && !externalId) fail(phoneRaw ? `phone '${phoneRaw}' is not a Pakistani mobile number` : "phone or external_id is required");
  const balRaw = v(r, "khata_balance_rs");
  const khataBalance = balRaw ? rupeesOf(balRaw) : null;
  if (balRaw && (khataBalance === null || khataBalance < 0)) fail(`khata balance '${balRaw}' is not a rupee amount`);
  const consentRaw = v(r, "refill_consent");
  let refillConsent: boolean | null = null;
  if (consentRaw) {
    if (YES.test(consentRaw)) refillConsent = true;
    else if (NO.test(consentRaw)) refillConsent = false;
    else fail(`refill consent '${consentRaw}' should be yes or no`);
  }
  return { row: r.row, externalId, name: v(r, "name") || null, phone, phoneRaw, khataBalance, refillConsent };
}

/**
 * Optional customer columns: set the khata balance to the imported figure (one adjusting entry)
 * and record refill consent. Blank cells change nothing. Returns true if anything changed.
 */
function applyCustomerExtras(ctx: AppContext, customerId: number, c: CustomerRec): boolean {
  let changed = false;
  if (c.khataBalance !== null) {
    const diff = c.khataBalance - khataBalance(ctx, customerId);
    if (diff !== 0) {
      ctx.db.prepare("INSERT INTO khata_entry (customer_id, kind, amount, method, note, created_at) VALUES (?,?,?,?,?,?)")
        .run(customerId, diff > 0 ? "debit" : "credit", Math.abs(diff), diff > 0 ? null : "import", "Balance set by POS import", nowIso(ctx));
      changed = true;
    }
  }
  if (c.refillConsent !== null && hasConsent(ctx, customerId, "refill_reminders") !== c.refillConsent) {
    recordConsent(ctx, customerId, "refill_reminders", c.refillConsent, "pos_import");
    changed = true;
  }
  return changed;
}

export interface StockRec {
  row: number; itemCode: string | null; barcode: string | null; brandName: string | null; salt: string | null;
  batchNo: string | null; expiry: string | null; qtyUnits: number; cost: number | null; retail: number | null;
}

export function parseStockRecord(r: RawRecord): StockRec {
  const itemCode = v(r, "item_code") || null;
  const barcode = v(r, "barcode") || null;
  const brandName = v(r, "brand_name") || null;
  if (!itemCode && !barcode && !brandName) fail("item_code, barcode or brand_name is required");
  const qtyRaw = v(r, "qty_units");
  if (!qtyRaw) fail("qty_units is required");
  const qtyUnits = wholeOf(qtyRaw) ?? fail(`qty_units '${qtyRaw}' must be a whole number of 0 or more`);
  const expRaw = v(r, "expiry_date");
  const expiry = expRaw ? parseExpiry(expRaw) ?? fail(`expiry_date '${expRaw}' is not a date (DD/MM/YYYY, MM/YYYY, YYYY-MM-DD)`) : null;
  const costRaw = v(r, "cost_rs");
  const cost = costRaw ? rupeesOf(costRaw) ?? fail(`cost_rs '${costRaw}' is not a rupee amount`) : null;
  const retailRaw = v(r, "retail_rs");
  const retail = retailRaw ? rupeesOf(retailRaw) ?? fail(`retail_rs '${retailRaw}' is not a rupee amount`) : null;
  return { row: r.row, itemCode, barcode, brandName, salt: v(r, "salt") || null, batchNo: v(r, "batch_no") || null, expiry, qtyUnits, cost, retail };
}

// ---------------------------------------------------------------------------------------------
// Medicine matching
// ---------------------------------------------------------------------------------------------

export type MatchHow = "external_id" | "resolved" | "barcode" | "name";

/** Words POS item names add that our catalogue doesn't index ("Panadol Tab 500mg x10"). */
const NOISE = new Set(["tab", "tabs", "tablet", "tablets", "cap", "caps", "capsule", "capsules", "syp", "syrup", "inj",
  "injection", "susp", "suspension", "x", "pcs", "strip", "strips", "box", "pack", "s"]);

/**
 * Exactly one strong fuzzy hit for a POS item name: the search returns a single medicine, or its top
 * hit's brand equals the name (ignoring case/spaces/punctuation) and no other hit's brand does.
 */
export function strongNameMatch(ctx: AppContext, name: string): MedicineRow | null {
  const tokens = searchTokens(name).filter((t) => !NOISE.has(t));
  if (!tokens.length) return null;
  const hits = searchMedicines(ctx, tokens.join(" "), 5);
  if (hits.length === 1) return hits[0]!;
  if (hits.length > 1) {
    const compact = tokens.join("");
    const exact = hits.filter((h) => searchTokens(h.brand_name).join("") === compact);
    if (exact.length === 1) return exact[0]!;
  }
  return null;
}

function byExternalId(ctx: AppContext, sourceId: number, code: string): MedicineRow | undefined {
  return ctx.db.prepare("SELECT * FROM medicine WHERE external_source_id = ? AND external_id = ?").get(sourceId, code) as MedicineRow | undefined;
}

function byBarcode(ctx: AppContext, code: string): MedicineRow | undefined {
  const rows = ctx.db.prepare("SELECT * FROM medicine WHERE barcode = ? LIMIT 2").all(code) as unknown as MedicineRow[];
  return rows.length === 1 ? rows[0] : undefined;
}

function resolvedUnmatched(ctx: AppContext, sourceId: number, code: string | null, name: string | null): MedicineRow | undefined {
  const r = (code
    ? ctx.db.prepare("SELECT medicine_id FROM unmatched_item WHERE source_id = ? AND external_code = ? AND resolved = 1 ORDER BY id DESC LIMIT 1").get(sourceId, code)
    : name
      ? ctx.db.prepare("SELECT medicine_id FROM unmatched_item WHERE source_id = ? AND external_code IS NULL AND lower(raw_name) = lower(?) AND resolved = 1 ORDER BY id DESC LIMIT 1").get(sourceId, name)
      : undefined) as { medicine_id: number } | undefined;
  return r ? getMedicine(ctx, r.medicine_id) : undefined;
}

/** external_id → owner's earlier resolution → barcode (or item code used as barcode) → one strong name hit. */
export function matchMedicine(ctx: AppContext, sourceId: number, l: { itemCode: string | null; barcode: string | null; itemName: string | null }):
  { medicine: MedicineRow; how: MatchHow } | null {
  if (l.itemCode) {
    const m = byExternalId(ctx, sourceId, l.itemCode);
    if (m) return { medicine: m, how: "external_id" };
  }
  const res = resolvedUnmatched(ctx, sourceId, l.itemCode, l.itemName);
  if (res) return { medicine: res, how: "resolved" };
  for (const code of [l.barcode, l.itemCode]) {
    if (!code) continue;
    const m = byBarcode(ctx, code);
    if (m) return { medicine: m, how: "barcode" };
  }
  if (l.itemName) {
    const m = strongNameMatch(ctx, l.itemName);
    if (m) return { medicine: m, how: "name" };
  }
  return null;
}

function recordUnmatched(ctx: AppContext, sourceId: number, code: string | null, name: string): number {
  const existing = (code
    ? ctx.db.prepare("SELECT id FROM unmatched_item WHERE source_id = ? AND external_code = ? AND resolved = 0").get(sourceId, code)
    : ctx.db.prepare("SELECT id FROM unmatched_item WHERE source_id = ? AND external_code IS NULL AND lower(raw_name) = lower(?) AND resolved = 0").get(sourceId, name)
  ) as { id: number } | undefined;
  if (existing) {
    ctx.db.prepare("UPDATE unmatched_item SET seen_count = seen_count + 1, raw_name = ?, last_seen_at = ? WHERE id = ?").run(name, nowIso(ctx), existing.id);
    return existing.id;
  }
  return Number(ctx.db.prepare("INSERT INTO unmatched_item (source_id, external_code, raw_name, seen_count, last_seen_at) VALUES (?,?,?,1,?)")
    .run(sourceId, code, name, nowIso(ctx)).lastInsertRowid);
}

/** Set medicine.external_id for this source when the medicine has none and the code is free. */
function rememberExternalId(ctx: AppContext, sourceId: number, medicineId: number, code: string | null): boolean {
  if (!code) return false;
  if (byExternalId(ctx, sourceId, code)) return false;
  return Number(ctx.db.prepare("UPDATE medicine SET external_source_id = ?, external_id = ? WHERE id = ? AND external_id IS NULL")
    .run(sourceId, code, medicineId).changes) === 1;
}

export function listUnmatched(ctx: AppContext, opts: { resolved?: boolean; sourceId?: number } = {}) {
  const rows = ctx.db.prepare(`SELECT u.*, s.name AS source_name, m.brand_name FROM unmatched_item u
      JOIN integration_source s ON s.id = u.source_id LEFT JOIN medicine m ON m.id = u.medicine_id
    WHERE u.resolved = ? AND (? IS NULL OR u.source_id = ?) ORDER BY u.seen_count DESC, u.id`)
    .all(opts.resolved ? 1 : 0, opts.sourceId ?? null, opts.sourceId ?? null) as unknown as {
      id: number; source_id: number; source_name: string; external_code: string | null; raw_name: string; seen_count: number;
      medicine_id: number | null; brand_name: string | null; resolved: number; last_seen_at: string | null }[];
  return rows.map((r) => ({
    id: r.id, sourceId: r.source_id, sourceName: r.source_name, externalCode: r.external_code, rawName: r.raw_name,
    seenCount: r.seen_count, resolved: r.resolved === 1, medicineId: r.medicine_id, brandName: r.brand_name, lastSeenAt: r.last_seen_at,
    suggestions: r.resolved ? [] : searchMedicines(ctx, searchTokens(r.raw_name).filter((t) => !NOISE.has(t)).join(" "), 3)
      .map((m) => ({ medicineId: m.id, brandName: m.brand_name, salt: m.salt })),
  }));
}

export const resolveInput = z.object({ medicineId: z.number().int().positive() });

/**
 * Map an unmatched POS item to one of our medicines. The mapping is remembered: the medicine's
 * external_id is set to the item code when it has none (else the resolved row itself is used for
 * matching). Lines already skipped are filled in when the same file is imported again.
 */
export function resolveUnmatched(ctx: AppContext, id: number, input: z.input<typeof resolveInput>) {
  const { medicineId } = resolveInput.parse(input);
  const u = ctx.db.prepare("SELECT * FROM unmatched_item WHERE id = ?").get(id) as
    { id: number; source_id: number; external_code: string | null; raw_name: string } | undefined;
  if (!u) throw notFound(`unmatched item ${id}`);
  const m = getMedicine(ctx, medicineId);
  if (!m) throw notFound(`medicine ${medicineId}`);
  return tx(ctx.db, () => {
    ctx.db.prepare("UPDATE unmatched_item SET medicine_id = ?, resolved = 1 WHERE id = ?").run(medicineId, id);
    const remembered = rememberExternalId(ctx, u.source_id, medicineId, u.external_code);
    return { id, medicineId, brandName: m.brand_name, externalIdSet: remembered };
  });
}

// ---------------------------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------------------------

export interface RowErr { row: number; error: string }
export type Via = "csv" | "upload" | "push";

export interface ImportOutcome {
  runId: number; sourceId: number; kind: ImportKind; via: Via;
  rows: number; created: number; updated: number; skipped: number; errors: RowErr[];
  /** Kind-specific detail (unmatched lines, refill plans touched, medicines created, batches zeroed, ...). */
  details: Record<string, unknown>;
}

interface Tally { rows: number; created: number; updated: number; skipped: number; errors: RowErr[]; details: Record<string, unknown> }

function finishRun(ctx: AppContext, sourceId: number, kind: ImportKind, via: Via, t: Tally): ImportOutcome {
  const runId = Number(ctx.db.prepare(`INSERT INTO import_run (source_id, kind, via, rows, created, updated, skipped, errors_json, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(sourceId, kind, via, t.rows, t.created, t.updated, t.skipped, JSON.stringify(t.errors), nowIso(ctx)).lastInsertRowid);
  ctx.db.prepare("UPDATE integration_source SET last_sync_at = ? WHERE id = ?").run(nowIso(ctx), sourceId);
  return { runId, sourceId, kind, via, ...t };
}

function rowError(e: unknown): string {
  if (e instanceof RowError || e instanceof HttpError) return e.message;
  return (e as Error).message ?? String(e);
}

// ----- customers -----

interface CustRow { id: number; name: string; phone: string; language: "roman_ur" | "ur" | "en"; external_source_id: number | null; external_id: string | null }

function importCustomers(ctx: AppContext, sourceId: number, recs: RawRecord[], t: Tally): void {
  for (const r of recs) {
    try {
      savepoint(ctx.db, () => {
        const c = parseCustomerRecord(r);
        let cur = c.phone ? ctx.db.prepare("SELECT * FROM customer WHERE phone = ?").get(c.phone) as CustRow | undefined : undefined;
        if (!cur && c.externalId) {
          cur = ctx.db.prepare("SELECT * FROM customer WHERE external_source_id = ? AND external_id = ?").get(sourceId, c.externalId) as CustRow | undefined;
        }
        if (!cur) {
          if (!c.phone) fail(c.phoneRaw ? `phone '${c.phoneRaw}' is not a Pakistani mobile number` : "new customer needs a phone number");
          const { id } = upsertCustomer(ctx, { name: c.name ?? c.phone!, phone: c.phone! });
          if (c.externalId) setCustomerExternal(ctx, sourceId, id, c.externalId);
          applyCustomerExtras(ctx, id, c);
          t.created++;
          return;
        }
        let changed = false;
        const name = c.name ?? cur.name;
        const phone = c.phone && c.phone !== cur.phone && !findCustomerByPhone(ctx, c.phone) ? c.phone : cur.phone;
        if (name !== cur.name || phone !== cur.phone) {
          ctx.db.prepare("UPDATE customer SET name = ?, phone = ? WHERE id = ?").run(name, phone, cur.id);
          changed = true;
        }
        if (c.externalId && cur.external_id === null && setCustomerExternal(ctx, sourceId, cur.id, c.externalId)) changed = true;
        if (applyCustomerExtras(ctx, cur.id, c)) changed = true;
        if (changed) t.updated++; else t.skipped++;
      });
    } catch (e) {
      t.errors.push({ row: r.row, error: rowError(e) });
    }
  }
}

function setCustomerExternal(ctx: AppContext, sourceId: number, customerId: number, externalId: string): boolean {
  const taken = ctx.db.prepare("SELECT 1 FROM customer WHERE external_source_id = ? AND external_id = ?").get(sourceId, externalId);
  if (taken) return false;
  return Number(ctx.db.prepare("UPDATE customer SET external_source_id = ?, external_id = ? WHERE id = ? AND external_id IS NULL")
    .run(sourceId, externalId, customerId).changes) === 1;
}

// ----- sales -----

function saleCustomer(ctx: AppContext, phoneRaw: string | null, name: string | null): number | null {
  if (!phoneRaw) return null;
  const phone = normalizePKPhone(phoneRaw);
  if (!phone) return null;
  const existing = findCustomerByPhone(ctx, phone);
  if (existing) return existing.id;
  return upsertCustomer(ctx, { name: name ?? phone, phone }).id;
}

interface PlannedLine { rec: SaleLineRec; medicine: MedicineRow; how: MatchHow; qtyUnits: number; unitPrice: number; lineTotal: number }

function lineAmount(rec: SaleLineRec, qtyUnits: number | null, m: MedicineRow | null): { unitPrice: number; lineTotal: number } {
  if (rec.lineTotal !== null && qtyUnits) {
    // a given unit price is per *counted* unit; only reuse it when the quantity was already in units
    const perUnit = rec.qtyUnits !== null && rec.unitPrice !== null ? rec.unitPrice : Math.round(rec.lineTotal / qtyUnits);
    return { lineTotal: rec.lineTotal, unitPrice: perUnit };
  }
  if (rec.lineTotal !== null) return { lineTotal: rec.lineTotal, unitPrice: rec.unitPrice ?? 0 };
  // unit_price_rs is per counted unit (per strip when unit = strip)
  const counted = rec.qtyUnits ?? rec.qty ?? 0;
  if (rec.unitPrice !== null) {
    const lineTotal = rec.unitPrice * counted;
    return { lineTotal, unitPrice: qtyUnits ? Math.round(lineTotal / qtyUnits) : rec.unitPrice };
  }
  const price = m?.retail_price_per_unit ?? 0;
  return { unitPrice: price, lineTotal: price * (qtyUnits ?? 0) };
}

/** Refill plans: consenting customer AND (a plan already exists OR the salt is on the chronic list). */
function updateRefills(ctx: AppContext, customerId: number, saleId: number, saleDate: string, lines: PlannedLine[], t: Tally): void {
  if (!lines.length) return;
  if (!hasConsent(ctx, customerId, "refill_reminders")) {
    // count invoices that would have enrolled (chronic salt or existing plan) but the customer hasn't consented
    const planned = new Set(listPlans(ctx, { customerId }).map((p) => p.medicineId));
    if (lines.some((l) => isChronicSalt(l.medicine.salt) || planned.has(l.medicine.id))) {
      (t.details.refillSkippedNoConsent as number) += 1;
    }
    return;
  }
  const perMed = new Map<number, { m: MedicineRow; qty: number }>();
  for (const l of lines) {
    const cur = perMed.get(l.medicine.id);
    if (cur) cur.qty += l.qtyUnits; else perMed.set(l.medicine.id, { m: l.medicine, qty: l.qtyUnits });
  }
  const plans = new Map<number, RefillPlan>(listPlans(ctx, { customerId }).map((p) => [p.medicineId, p]));
  for (const { m, qty } of perMed.values()) {
    const plan = plans.get(m.id);
    if (!plan && !isChronicSalt(m.salt)) continue;
    if (plan && plan.lastPurchaseDate > saleDate) continue; // an older invoice imported late must not rewind the plan
    upsertPlanFromSale(ctx, { customerId, medicineId: m.id, qtyUnits: qty, dosePerDay: plan?.dosePerDay ?? 1, saleId, saleDate });
    (t.details.refillPlansUpdated as number) += 1;
  }
}

function importSales(ctx: AppContext, sourceId: number, recs: RawRecord[], t: Tally): void {
  if (getPosMode(ctx) !== "external") {
    throw new HttpError(409, "store is in builtin POS mode: sales are recorded at our counter, so importing another POS's sales would count them twice. Switch to external mode first (PATCH /api/integrations/mode {\"posMode\":\"external\"}).");
  }
  t.details.unmatchedLines = 0;
  t.details.refillPlansUpdated = 0;
  t.details.refillSkippedNoConsent = 0;
  t.details.unknownPaymentMethods = [] as string[];
  const defaultDate = today(ctx);
  // Parse, then group by invoice number keeping file order.
  const groups = new Map<string, SaleLineRec[]>();
  for (const r of recs) {
    try {
      const rec = parseSaleRecord(r, defaultDate);
      const g = groups.get(rec.invoiceNo);
      if (g) g.push(rec); else groups.set(rec.invoiceNo, [rec]);
    } catch (e) {
      t.errors.push({ row: r.row, error: rowError(e) });
    }
  }
  const unknownPay = new Set<string>();
  for (const [invoiceNo, lines] of groups) {
    try {
      savepoint(ctx.db, () => {
        const head = lines[0]!;
        const date = lines.find((l) => l.date)?.date ?? defaultDate;
        const pay = lines.find((l) => l.paymentRaw) ?? head;
        if (!pay.paymentKnown && pay.paymentRaw) unknownPay.add(pay.paymentRaw);
        const phoneLine = lines.find((l) => l.customerPhone);
        const customerId = saleCustomer(ctx, phoneLine?.customerPhone ?? null, phoneLine?.customerName ?? lines.find((l) => l.customerName)?.customerName ?? null);

        // Match every line; unmatched ones are recorded for review and left out of sale_line.
        const planned: PlannedLine[] = [];
        let total = 0;
        for (const rec of lines) {
          const match = matchMedicine(ctx, sourceId, rec);
          if (!match) {
            recordUnmatched(ctx, sourceId, rec.itemCode, rec.itemName ?? rec.barcode ?? rec.itemCode!);
            (t.details.unmatchedLines as number) += 1;
            total += lineAmount(rec, rec.qtyUnits, null).lineTotal;
            continue;
          }
          const qtyUnits = rec.qtyUnits ?? toUnits(match.medicine, rec.qty!, rec.unit);
          const amt = lineAmount(rec, qtyUnits, match.medicine);
          total += amt.lineTotal;
          planned.push({ rec, medicine: match.medicine, how: match.how, qtyUnits, ...amt });
        }

        const existing = ctx.db.prepare("SELECT id, customer_id FROM sale WHERE external_source_id = ? AND external_id = ?")
          .get(sourceId, invoiceNo) as { id: number; customer_id: number | null } | undefined;
        const lineSt = ctx.db.prepare("INSERT INTO sale_line (sale_id, medicine_id, batch_id, qty_units, unit_price, line_total) VALUES (?,?,NULL,?,?,?)");
        let saleId: number;
        let newLines: PlannedLine[];
        if (existing) {
          // Re-import: only add lines that weren't matched last time (e.g. resolved since). Never duplicates.
          saleId = existing.id;
          const have = new Map<number, number>();
          for (const r of ctx.db.prepare("SELECT medicine_id, COUNT(*) AS n FROM sale_line WHERE sale_id = ? GROUP BY medicine_id").all(saleId) as unknown as { medicine_id: number; n: number }[]) {
            have.set(r.medicine_id, r.n);
          }
          newLines = planned.filter((p) => {
            const n = have.get(p.medicine.id) ?? 0;
            if (n > 0) { have.set(p.medicine.id, n - 1); return false; }
            return true;
          });
          if (!newLines.length) { t.skipped++; return; }
          ctx.db.prepare("UPDATE sale SET subtotal = ?, total = ? WHERE id = ?").run(total, total, saleId);
          t.updated++;
        } else {
          saleId = Number(ctx.db.prepare(`INSERT INTO sale (customer_id, channel, subtotal, discount, total, payment_method, sale_date,
            external_source_id, external_id, created_at) VALUES (?, 'counter', ?, 0, ?, ?, ?, ?, ?, ?)`)
            .run(customerId, total, total, pay.paymentMethod, date, sourceId, invoiceNo, nowIso(ctx)).lastInsertRowid);
          newLines = planned;
          t.created++;
        }
        // External mode: the other POS owns stock, so no FEFO pick / deduction; batch_id stays NULL.
        for (const p of newLines) lineSt.run(saleId, p.medicine.id, p.qtyUnits, p.unitPrice, p.lineTotal);
        const custId = existing ? existing.customer_id : customerId;
        if (custId !== null) updateRefills(ctx, custId, saleId, date, newLines, t);
      });
    } catch (e) {
      for (const l of lines) t.errors.push({ row: l.row, error: rowError(e) });
    }
  }
  t.details.unknownPaymentMethods = [...unknownPay];
  t.details.invoices = groups.size;
}

// ----- stock -----

function findMedicineForStock(ctx: AppContext, sourceId: number, s: StockRec): { m: MedicineRow; how: string } | null {
  if (s.itemCode) {
    const m = byExternalId(ctx, sourceId, s.itemCode);
    if (m) return { m, how: "external_id" };
  }
  for (const code of [s.barcode, s.itemCode]) {
    if (!code) continue;
    const m = byBarcode(ctx, code);
    if (m) return { m, how: "barcode" };
  }
  if (s.brandName) {
    const rows = (s.salt
      ? ctx.db.prepare("SELECT * FROM medicine WHERE lower(trim(brand_name)) = lower(trim(?)) AND lower(trim(salt)) = lower(trim(?))").all(s.brandName, s.salt)
      : ctx.db.prepare("SELECT * FROM medicine WHERE lower(trim(brand_name)) = lower(trim(?))").all(s.brandName)) as unknown as MedicineRow[];
    if (rows.length === 1) return { m: rows[0]!, how: "brand_salt" };
  }
  return null;
}

/** Stock rows without a batch number share one placeholder batch per medicine. */
export const NO_BATCH = "(no batch)";

function importStock(ctx: AppContext, sourceId: number, recs: RawRecord[], t: Tally, full: boolean): void {
  t.details.medicinesCreated = 0;
  t.details.warnings = [] as RowErr[];
  const warnings = t.details.warnings as RowErr[];
  const touched = new Set<number>();
  for (const r of recs) {
    let createdMed = false;
    const warnAt = warnings.length;
    try {
      savepoint(ctx.db, () => {
        const s = parseStockRecord(r);
        const found = findMedicineForStock(ctx, sourceId, s);
        let m: MedicineRow;
        if (found) {
          m = found.m;
          ctx.db.prepare(`UPDATE medicine SET retail_price_per_unit = COALESCE(?, retail_price_per_unit),
            barcode = COALESCE(barcode, ?) WHERE id = ?`).run(s.retail, s.barcode, m.id);
        } else {
          if (!s.brandName) fail(`no medicine with item code/barcode '${s.itemCode ?? s.barcode}' and no brand_name to create one`);
          if (!s.salt) warnings.push({ row: r.row, error: `no salt for ${s.brandName}: saved with salt = brand name, fix it in the catalogue for substitutes to work` });
          const id = Number(ctx.db.prepare(`INSERT INTO medicine (brand_name, salt, retail_price_per_unit, barcode, created_at) VALUES (?,?,?,?,?)`)
            .run(s.brandName!, s.salt ?? s.brandName!, s.retail ?? 0, s.barcode, nowIso(ctx)).lastInsertRowid);
          m = getMedicine(ctx, id)!;
          createdMed = true;
        }
        rememberExternalId(ctx, sourceId, m.id, s.itemCode);

        const batchNo = s.batchNo ?? NO_BATCH;
        const b = ctx.db.prepare(`SELECT id, qty_units, expiry_date, cost_price_per_unit, external_source_id FROM batch
          WHERE medicine_id = ? AND batch_no = ? ORDER BY id LIMIT 1`).get(m.id, batchNo) as
          { id: number; qty_units: number; expiry_date: string; cost_price_per_unit: number; external_source_id: number | null } | undefined;
        if (b) {
          // A snapshot sets the quantity; the same batch twice in one snapshot adds up (e.g. two shelves).
          const qty = touched.has(b.id) ? b.qty_units + s.qtyUnits : s.qtyUnits;
          ctx.db.prepare(`UPDATE batch SET qty_units = ?, expiry_date = COALESCE(?, expiry_date),
            cost_price_per_unit = COALESCE(?, cost_price_per_unit), external_source_id = ? WHERE id = ?`)
            .run(qty, s.expiry, s.cost, sourceId, b.id);
          touched.add(b.id);
          const same = b.qty_units === qty && (!s.expiry || s.expiry === b.expiry_date)
            && (s.cost === null || s.cost === b.cost_price_per_unit) && b.external_source_id === sourceId;
          if (same) t.skipped++; else t.updated++;
          return;
        }
        if (s.qtyUnits === 0) { t.skipped++; return; }
        if (!s.expiry) fail(`expiry_date is required for new batch '${batchNo}' of ${m.brand_name}`);
        const id = Number(ctx.db.prepare(`INSERT INTO batch (medicine_id, batch_no, expiry_date, qty_units, cost_price_per_unit,
          external_source_id, received_at) VALUES (?,?,?,?,?,?,?)`)
          .run(m.id, batchNo, s.expiry, s.qtyUnits, s.cost ?? 0, sourceId, nowIso(ctx)).lastInsertRowid);
        touched.add(id);
        t.created++;
      });
      if (createdMed) (t.details.medicinesCreated as number) += 1;
    } catch (e) {
      warnings.length = warnAt; // the row was rolled back, so are its warnings
      t.errors.push({ row: r.row, error: rowError(e) });
    }
  }
  let zeroed = 0;
  if (full) {
    // Full snapshot: this source's batches that weren't listed are gone (sold out at the other POS).
    const rows = ctx.db.prepare("SELECT id FROM batch WHERE external_source_id = ? AND qty_units > 0").all(sourceId) as { id: number }[];
    const st = ctx.db.prepare("UPDATE batch SET qty_units = 0 WHERE id = ?");
    for (const r of rows) if (!touched.has(r.id)) { st.run(r.id); zeroed++; }
  }
  t.details.zeroedBatches = zeroed;
  t.details.full = full;
}

// ----- entry points -----

export interface ImportOpts { full?: boolean }

/** Import already-keyed records (push API, or CSV after mapping). Idempotent on external ids. */
export function importRecords(ctx: AppContext, sourceId: number, kind: ImportKind, recs: RawRecord[], via: Via, opts: ImportOpts = {}): ImportOutcome {
  getSourceRow(ctx, sourceId);
  ensureIntegrationIndexes(ctx.db);
  return tx(ctx.db, () => {
    const t: Tally = { rows: recs.length, created: 0, updated: 0, skipped: 0, errors: [], details: {} };
    if (kind === "sales") importSales(ctx, sourceId, recs, t);
    else if (kind === "customers") importCustomers(ctx, sourceId, recs, t);
    else importStock(ctx, sourceId, recs, t, !!opts.full);
    t.errors.sort((a, b) => a.row - b.row);
    return finishRun(ctx, sourceId, kind, via, t);
  });
}

function csvText(csv: string): Table {
  if (csv.startsWith("PK\u0003\u0004") || csv.startsWith("\u00d0\u00cf\u0011\u00e0")) {
    throw badRequest("this is an Excel file: upload it with POST /api/integrations/sources/:id/upload (multipart), or send CSV text here");
  }
  const t = csvTable(csv);
  if (!t.headers.length) throw badRequest("empty CSV");
  return t;
}

function mapTable(source: SourceRow, kind: ImportKind, table: Table): { detected: DetectedMapping; recs: RawRecord[] } {
  const custom = parseMapping(source.mapping_json)[kind];
  const detected = detectMapping(table.headers, source.pos_system, kind, custom);
  const recs = table.rows.map((r) => {
    const f: Record<string, string> = {};
    for (const [field, idx] of Object.entries(detected.columns)) f[field] = r.cells[idx] ?? "";
    return { row: r.row, f };
  });
  return { detected, recs };
}

function missingColumnsError(sourceId: number, kind: ImportKind, detected: DetectedMapping, headers: string[]) {
  return badRequest(`${kind}: could not find column(s) for ${detected.missingRequired.join("; ")}. Headers found: ${headers.join(", ") || "(none)"}. ` +
    `Use our template (GET /api/integrations/template.xlsx) or save a custom mapping with PATCH /api/integrations/sources/${sourceId} {mapping:{${kind}:{field:"Header"}}}.`);
}

export type TableImport = ImportOutcome & { mapping: Record<string, string | null> };

/** Import one sheet / CSV file of a known kind. 400 when required columns can't be found (lists what was found). */
export function importTable(ctx: AppContext, sourceId: number, kind: ImportKind, table: Table, opts: ImportOpts & { via?: "csv" | "upload" } = {}): TableImport {
  const source = getSourceRow(ctx, sourceId);
  const { detected, recs } = mapTable(source, kind, table);
  if (detected.missingRequired.length) throw missingColumnsError(sourceId, kind, detected, table.headers);
  return { ...importRecords(ctx, sourceId, kind, recs, opts.via ?? "csv", opts), mapping: detected.mapping };
}

export function importCsvFor(ctx: AppContext, sourceId: number, kind: ImportKind, csv: string, opts: ImportOpts = {}): TableImport {
  getSourceRow(ctx, sourceId);
  return importTable(ctx, sourceId, kind, csvText(csv), opts);
}

/** Detected mapping + first 5 parsed rows (with the medicine each would match). Writes nothing. */
export function previewTable(ctx: AppContext, sourceId: number, kind: ImportKind, table: Table) {
  const source = getSourceRow(ctx, sourceId);
  const { detected, recs } = mapTable(source, kind, table);
  const sample = recs.slice(0, 5).map((r) => {
    try {
      if (kind === "sales") {
        const rec = parseSaleRecord(r, today(ctx));
        const m = matchMedicine(ctx, sourceId, rec);
        return { row: r.row, ok: true, record: rec, match: m ? { medicineId: m.medicine.id, brandName: m.medicine.brand_name, how: m.how } : null };
      }
      if (kind === "customers") return { row: r.row, ok: true, record: parseCustomerRecord(r) };
      const rec = parseStockRecord(r);
      const m = findMedicineForStock(ctx, sourceId, rec);
      return { row: r.row, ok: true, record: rec, match: m ? { medicineId: m.m.id, brandName: m.m.brand_name, how: m.how } : null };
    } catch (e) {
      return { row: r.row, ok: false, error: rowError(e) };
    }
  });
  return {
    sourceId, kind, preset: presetInfo(source.pos_system), headers: table.headers, mapping: detected.mapping,
    unmappedHeaders: detected.unmappedHeaders, missingRequired: detected.missingRequired,
    requiredFields: REQUIRED[kind].map((g) => g.join(" or ")), totalRows: recs.length, rows: sample,
    posMode: getPosMode(ctx),
  };
}

export function previewCsv(ctx: AppContext, sourceId: number, kind: ImportKind, csv: string) {
  getSourceRow(ctx, sourceId);
  return previewTable(ctx, sourceId, kind, csvText(csv));
}

// ----- one-file upload (Excel or CSV) -----

/** Guess the kind of a single sheet from its headers: the kind whose required columns are all there and that maps the most columns. */
export function guessKind(source: { pos_system: PosSystem; mapping_json: string | null }, headers: string[]): ImportKind | null {
  const custom = parseMapping(source.mapping_json);
  const scored = IMPORT_KINDS.map((k) => {
    const d = detectMapping(headers, source.pos_system, k, custom[k]);
    return { k, ok: d.missingRequired.length === 0, n: Object.keys(d.columns).length };
  }).filter((x) => x.ok).sort((a, b) => b.n - a.n);
  if (!scored.length || (scored.length > 1 && scored[0]!.n === scored[1]!.n)) return null;
  return scored[0]!.k;
}

export interface UploadOpts { kind?: ImportKind; full?: boolean; preview?: boolean }

export interface UploadSheetResult {
  sheet: string; kind: ImportKind; ok: boolean; status?: number; error?: string;
  result?: TableImport; preview?: ReturnType<typeof previewTable>;
}

// Customers first (names), then stock (creates medicines sales lines can match), then sales.
const UPLOAD_ORDER: ImportKind[] = ["customers", "stock", "sales"];

/**
 * One uploaded file: an Excel workbook (sheets named Sales / Customers / Stock; or the first sheet
 * as `kind` / a guessed kind) or a CSV file (one kind). Each sheet is imported (or previewed) on its
 * own: an error in one sheet (e.g. sales in builtin mode → 409) doesn't stop the others.
 */
export async function uploadFile(ctx: AppContext, sourceId: number, file: { fileName: string; data: Buffer }, opts: UploadOpts = {}) {
  const source = getSourceRow(ctx, sourceId);
  const format = detectFormat(file.data, file.fileName);
  const tables: { name: string; kind: ImportKind | null; table: Table }[] = [];
  if (format === "xlsx") {
    const sheets = await readWorkbook(file.data);
    const named = sheets.map((s) => ({ ...s, kind: kindForSheet(s.name) })).filter((s) => s.kind && s.table.headers.length);
    if (named.length) {
      for (const s of named) if (!opts.kind || s.kind === opts.kind) tables.push({ name: s.name, kind: s.kind, table: s.table });
    } else {
      const first = sheets.find((s) => s.table.headers.length && kindForSheet(s.name) === null && !/instruction/i.test(s.name));
      if (first) tables.push({ name: first.name, kind: opts.kind ?? guessKind(source, first.table.headers), table: first.table });
    }
  } else {
    const table = csvTable(file.data.toString("utf8"));
    if (table.headers.length) tables.push({ name: file.fileName || "CSV", kind: opts.kind ?? guessKind(source, table.headers), table });
  }
  if (!tables.length) throw badRequest("no data found: fill the Sales, Customers or Stock sheet of our template (keep the header row), or upload a CSV with a header row");
  const unknown = tables.find((t) => !t.kind);
  if (unknown) {
    throw badRequest(`can't tell whether '${unknown.name}' is sales, customers or stock from its headers (${unknown.table.headers.join(", ")}). ` +
      "Name the sheet Sales / Customers / Stock, choose the kind, or use our template.");
  }
  tables.sort((a, b) => UPLOAD_ORDER.indexOf(a.kind!) - UPLOAD_ORDER.indexOf(b.kind!));
  const sheets: UploadSheetResult[] = tables.map((t) => {
    const kind = t.kind!;
    try {
      if (opts.preview) return { sheet: t.name, kind, ok: true, preview: previewTable(ctx, sourceId, kind, t.table) };
      return { sheet: t.name, kind, ok: true, result: importTable(ctx, sourceId, kind, t.table, { full: opts.full, via: "upload" }) };
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return { sheet: t.name, kind, ok: false, status: e.statusCode, error: e.message };
    }
  });
  return { sourceId, fileName: file.fileName, format, preview: !!opts.preview, sheets };
}

const pushRecord = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));
export const pushBody = z.union([z.array(pushRecord), z.object({ records: z.array(pushRecord) })]);

/** Push API: JSON records keyed by our field names (see FIELDS). */
export function pushRecords(ctx: AppContext, apiKey: string | undefined, kind: ImportKind, body: unknown, opts: ImportOpts = {}): ImportOutcome {
  const source = authenticateSource(ctx, apiKey);
  const parsed = pushBody.parse(body);
  const list = Array.isArray(parsed) ? parsed : parsed.records;
  if (list.length > 5000) throw badRequest("at most 5000 records per push");
  const allowed = new Set<string>(FIELDS[kind]);
  const recs: RawRecord[] = list.map((o, i) => {
    const f: Record<string, string> = {};
    for (const [k, val] of Object.entries(o)) if (allowed.has(k) && val !== null) f[k] = String(val);
    return { row: i + 1, f };
  });
  return importRecords(ctx, source.id, kind, recs, "push", opts);
}

export function listRuns(ctx: AppContext, sourceId: number, limit = 50) {
  getSourceRow(ctx, sourceId);
  const rows = ctx.db.prepare("SELECT * FROM import_run WHERE source_id = ? ORDER BY id DESC LIMIT ?").all(sourceId, limit) as unknown as {
    id: number; source_id: number; kind: ImportKind; via: string; rows: number; created: number; updated: number; skipped: number;
    errors_json: string; created_at: string }[];
  return rows.map((r) => ({
    id: r.id, sourceId: r.source_id, kind: r.kind, via: r.via, rows: r.rows, created: r.created, updated: r.updated,
    skipped: r.skipped, errors: JSON.parse(r.errors_json) as RowErr[], createdAt: r.created_at,
  }));
}
