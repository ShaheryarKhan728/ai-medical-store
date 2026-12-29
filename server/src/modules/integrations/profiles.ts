/**
 * Import profiles: for each POS system and each kind of export (sales / customers / stock), the
 * header names we accept for each of our fields.
 *
 * !!! The PharNix, KarobarPlus and SellyPOS presets are PLACEHOLDER GUESSES. !!!
 * None of these vendors publishes its export format and we have not yet seen a real export file
 * from any of them (docs/PLAN.md §6, decision 7). The aliases below are what such software
 * typically prints in its CSV/Excel reports. Replace them with the real headers once a store sends
 * a sample export. Until then every preset is reported as `verified: false` by the API, and the
 * owner can override any column with a custom mapping on the source.
 */

export const POS_SYSTEMS = ["pharnix", "karobarplus", "sellypos", "generic", "other"] as const;
export type PosSystem = (typeof POS_SYSTEMS)[number];

export const IMPORT_KINDS = ["sales", "customers", "stock"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** Our field names per kind. Push API records use exactly these keys. */
export const FIELDS = {
  sales: ["invoice_no", "date", "customer_phone", "customer_name", "item_code", "barcode", "item_name",
    "qty_units", "qty", "unit", "unit_price_rs", "line_total_rs", "payment_method"],
  customers: ["external_id", "name", "phone"],
  stock: ["item_code", "barcode", "brand_name", "salt", "batch_no", "expiry_date", "qty_units", "cost_rs", "retail_rs"],
} as const satisfies Record<ImportKind, readonly string[]>;

export type FieldOf<K extends ImportKind> = (typeof FIELDS)[K][number];

/** Each inner list is "at least one of these fields must be mapped". */
export const REQUIRED: Record<ImportKind, string[][]> = {
  sales: [["invoice_no"], ["item_code", "barcode", "item_name"], ["qty_units", "qty"]],
  customers: [["phone", "external_id"]],
  stock: [["item_code", "barcode", "brand_name"], ["qty_units"]],
};

type Aliases = Record<string, string[]>;

/** Generic aliases (our own field names first, then common English report headers). Used by every profile. */
const GENERIC: Record<ImportKind, Aliases> = {
  sales: {
    invoice_no: ["invoice_no", "invoice", "invoice no", "invoice number", "inv no", "bill no", "bill number", "bill",
      "receipt no", "receipt number", "voucher no", "transaction id"],
    date: ["date", "invoice date", "bill date", "sale date", "transaction date", "date time", "created at"],
    customer_phone: ["customer_phone", "phone", "mobile", "mobile no", "mobile number", "contact", "contact no",
      "customer mobile", "customer phone", "cell", "cell no", "whatsapp"],
    customer_name: ["customer_name", "customer", "customer name", "patient", "patient name", "client", "party name"],
    item_code: ["item_code", "item code", "code", "product code", "sku", "item id", "product id"],
    barcode: ["barcode", "bar code", "ean"],
    item_name: ["item_name", "item name", "item", "product", "product name", "medicine", "medicine name", "description"],
    qty_units: ["qty_units", "qty units", "units", "quantity units", "tablets", "qty tabs"],
    qty: ["qty", "quantity", "sold qty"],
    unit: ["unit", "uom", "unit type", "pack type"],
    unit_price_rs: ["unit_price_rs", "unit price", "price", "rate", "sale price", "retail price"],
    line_total_rs: ["line_total_rs", "line total", "amount", "net amount", "total", "value"],
    payment_method: ["payment_method", "payment method", "payment", "payment mode", "pay mode", "payment type", "tender"],
  },
  customers: {
    external_id: ["external_id", "customer id", "customer code", "id", "code", "party code", "account no"],
    name: ["name", "customer name", "customer", "patient name", "party name", "full name"],
    phone: ["phone", "mobile", "mobile no", "mobile number", "phone no", "contact", "contact no", "cell", "whatsapp"],
  },
  stock: {
    item_code: ["item_code", "item code", "code", "product code", "sku", "item id", "product id"],
    barcode: ["barcode", "bar code", "ean"],
    brand_name: ["brand_name", "brand name", "brand", "item name", "item", "product name", "product", "medicine", "medicine name"],
    salt: ["salt", "generic", "generic name", "formula", "composition", "molecule"],
    batch_no: ["batch_no", "batch no", "batch", "batch number", "lot", "lot no"],
    expiry_date: ["expiry_date", "expiry", "expiry date", "exp", "exp date", "expire date"],
    qty_units: ["qty_units", "qty units", "stock", "stock qty", "in stock", "closing stock", "balance", "qty", "quantity", "units"],
    cost_rs: ["cost_rs", "cost", "cost price", "purchase price", "trade price", "tp"],
    retail_rs: ["retail_rs", "retail", "retail price", "mrp", "sale price", "rp", "price"],
  },
};

/**
 * PLACEHOLDER presets — unverified guesses, see the note at the top of this file. They are tried
 * before the generic aliases.
 */
const PRESETS: Record<"pharnix" | "karobarplus" | "sellypos", Record<ImportKind, Aliases>> = {
  // UNVERIFIED guess for PharNix (desktop, offline SQLite + cloud sync; 28k-item catalogue).
  pharnix: {
    sales: {
      invoice_no: ["Invoice #", "Invoice No."], date: ["Invoice Date"], customer_phone: ["Customer Mobile"],
      customer_name: ["Customer Name"], item_code: ["Product Code"], item_name: ["Product Name"],
      qty_units: ["Qty (Tabs)", "Qty (Units)"], unit_price_rs: ["Rate"], line_total_rs: ["Net Amount"],
      payment_method: ["Payment Mode"],
    },
    customers: { external_id: ["Customer Code"], name: ["Customer Name"], phone: ["Mobile No."] },
    stock: {
      item_code: ["Product Code"], brand_name: ["Product Name"], salt: ["Generic Name"], batch_no: ["Batch #"],
      expiry_date: ["Expiry"], qty_units: ["Stock (Tabs)", "Stock (Units)"], cost_rs: ["Trade Price"], retail_rs: ["Retail Price"],
    },
  },
  // UNVERIFIED guess for KarobarPlus (browser or offline Windows; sells by tablet/strip/box).
  karobarplus: {
    sales: {
      invoice_no: ["Bill No"], date: ["Bill Date"], customer_phone: ["Party Phone", "Contact No"],
      customer_name: ["Party Name"], item_code: ["Item Code"], item_name: ["Item Name"], qty: ["Quantity"],
      unit: ["Unit"], unit_price_rs: ["Sale Rate"], line_total_rs: ["Amount"], payment_method: ["Pay Type"],
    },
    customers: { external_id: ["Party Code"], name: ["Party Name"], phone: ["Contact No"] },
    stock: {
      item_code: ["Item Code"], brand_name: ["Item Name"], salt: ["Formula"], batch_no: ["Batch No"],
      expiry_date: ["Expiry Date"], qty_units: ["Closing Stock"], cost_rs: ["Purchase Rate"], retail_rs: ["Sale Rate"],
    },
  },
  // UNVERIFIED guess for SellyPOS (Windows offline; barcodes; batch/expiry optional).
  sellypos: {
    sales: {
      invoice_no: ["Receipt No"], date: ["Date/Time"], customer_phone: ["Phone"], customer_name: ["Customer"],
      item_code: ["SKU"], barcode: ["Barcode"], item_name: ["Product"], qty: ["Qty"], unit: ["Unit"],
      unit_price_rs: ["Price"], line_total_rs: ["Total"], payment_method: ["Payment"],
    },
    customers: { external_id: ["Customer ID"], name: ["Customer"], phone: ["Phone"] },
    stock: {
      item_code: ["SKU"], barcode: ["Barcode"], brand_name: ["Product"], salt: ["Generic"], batch_no: ["Batch"],
      expiry_date: ["Expiry"], qty_units: ["In Stock"], cost_rs: ["Cost"], retail_rs: ["Price"],
    },
  },
};

/** Every preset is a placeholder until checked against a real export (docs/PLAN.md §6.7). */
export const PRESET_VERIFIED: Record<PosSystem, boolean> = {
  pharnix: false, karobarplus: false, sellypos: false, generic: false, other: false,
};

export function presetInfo(pos: PosSystem): { posSystem: PosSystem; verified: boolean; note: string } {
  const named = pos === "pharnix" || pos === "karobarplus" || pos === "sellypos";
  return {
    posSystem: pos,
    verified: PRESET_VERIFIED[pos],
    note: named
      ? `UNVERIFIED placeholder: the ${pos} column names are guesses until we see a real export. Check the preview and save a custom mapping if columns are missed. Export as CSV (XLSX is not supported).`
      : "Generic column names (invoice no, date, item name, qty, ...). Check the preview and save a custom mapping if columns are missed. Export as CSV (XLSX is not supported).",
  };
}

/** Header matching ignores case, spaces and punctuation; '#' reads as 'no' ("Bill #" = "Bill No."). */
export function normHeader(h: string): string {
  return h.toLowerCase().replace(/#/g, "no").replace(/[^a-z0-9]/g, "");
}

/** Aliases for one profile: preset first (if any), then generic; normalised, de-duplicated. */
export function aliasesFor(pos: PosSystem, kind: ImportKind): Record<string, string[]> {
  const preset = pos === "pharnix" || pos === "karobarplus" || pos === "sellypos" ? PRESETS[pos][kind] : {};
  const out: Record<string, string[]> = {};
  for (const f of FIELDS[kind]) {
    const all = [...(preset[f] ?? []), ...(GENERIC[kind][f] ?? [])].map(normHeader);
    out[f] = [...new Set(all)];
  }
  return out;
}

export type CustomMapping = Partial<Record<ImportKind, Record<string, string>>>;

export interface DetectedMapping {
  /** our field → header index in the CSV (absent = not mapped) */
  columns: Record<string, number>;
  /** our field → the CSV header text it was mapped from (null = not found) */
  mapping: Record<string, string | null>;
  unmappedHeaders: string[];
  /** required groups with no mapped field, e.g. "qty_units or qty" */
  missingRequired: string[];
}

/**
 * Map CSV headers to our fields. A custom mapping (field → header text) wins; then preset and generic
 * aliases are tried in order. Each header is used for at most one field. Fields are assigned in
 * alias-priority order so an exact preset header beats a looser generic alias claimed by another field.
 */
export function detectMapping(headers: string[], pos: PosSystem, kind: ImportKind, custom?: Record<string, string>): DetectedMapping {
  const norm = headers.map(normHeader);
  const used = new Set<number>();
  const columns: Record<string, number> = {};
  if (custom) {
    for (const [field, header] of Object.entries(custom)) {
      const i = norm.findIndex((h, idx) => !used.has(idx) && h === normHeader(header));
      if (i >= 0) { columns[field] = i; used.add(i); }
    }
  }
  const aliases = aliasesFor(pos, kind);
  // Round-robin by alias rank: rank 0 aliases of every field, then rank 1, ... (more specific first).
  const maxRank = Math.max(...Object.values(aliases).map((a) => a.length));
  for (let rank = 0; rank < maxRank; rank++) {
    for (const f of FIELDS[kind]) {
      if (columns[f] !== undefined) continue;
      const alias = aliases[f]![rank];
      if (alias === undefined) continue;
      const i = norm.findIndex((h, idx) => !used.has(idx) && h === alias);
      if (i >= 0) { columns[f] = i; used.add(i); }
    }
  }
  const mapping: Record<string, string | null> = {};
  for (const f of FIELDS[kind]) mapping[f] = columns[f] !== undefined ? headers[columns[f]!]! : null;
  const missingRequired = REQUIRED[kind].filter((g) => !g.some((f) => f in columns)).map((g) => g.join(" or "));
  const unmappedHeaders = headers.filter((_, i) => !used.has(i) && headers[i]!.trim() !== "");
  return { columns, mapping, unmappedHeaders, missingRequired };
}

// ---------------------------------------------------------------------------------------------
// Value vocabularies
// ---------------------------------------------------------------------------------------------

export type PaymentMethod = "cash" | "card" | "jazzcash" | "easypaisa" | "khata";

/** POS payment labels → ours. Unknown or blank → cash. */
export function mapPaymentMethod(raw: string | undefined): { method: PaymentMethod; known: boolean } {
  const v = (raw ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (!v) return { method: "cash", known: true };
  if (/^(cash|naqd|naqad|cod)/.test(v)) return { method: "cash", known: true };
  if (/jazz/.test(v)) return { method: "jazzcash", known: true };
  if (/easy/.test(v)) return { method: "easypaisa", known: true };
  if (/(card|visa|master|debit|bank)/.test(v)) return { method: "card", known: true };
  if (/(credit|udhaar|udhar|khata|account|due)/.test(v)) return { method: "khata", known: true };
  return { method: "cash", known: false };
}

/** POS unit labels → our counter units. */
export function mapUnit(raw: string | undefined): "unit" | "strip" | "box" | null {
  const v = (raw ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (!v) return "unit";
  if (/^(unit|units|tab|tabs|tablet|tablets|cap|caps|capsule|capsules|pc|pcs|piece|pieces|nos|each|loose)$/.test(v)) return "unit";
  if (/^(strip|strips|str|patta|patti|patte|blister)$/.test(v)) return "strip";
  if (/^(box|boxes|pack|packs|pkt|packet|dabba|carton)$/.test(v)) return "box";
  return null;
}

/**
 * Chronic-therapy salts: an imported sale of one of these to a consenting customer starts a refill
 * plan (dose 1/day by default) even when no plan exists yet. Matched against medicine.salt,
 * case/space-insensitive substring.
 */
export const CHRONIC_SALTS = [
  "amlodipine", "metformin", "glimepiride", "gliclazide", "bisoprolol", "levothyroxine", "atorvastatin",
  "rosuvastatin", "losartan", "valsartan", "telmisartan", "sitagliptin", "vildagliptin", "empagliflozin",
  "dapagliflozin", "clopidogrel", "aspirin 75mg", "carvedilol", "nebivolol", "spironolactone",
] as const;

export function isChronicSalt(salt: string): boolean {
  const s = salt.toLowerCase().replace(/[^a-z0-9]/g, "");
  return CHRONIC_SALTS.some((c) => s.includes(c.replace(/[^a-z0-9]/g, "")));
}
