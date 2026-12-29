/**
 * Import profiles: for each POS system and each kind of data (sales / customers / stock), the
 * header names we accept for each of our fields.
 *
 * The PRIMARY format is our own template (TEMPLATE below, served as template.xlsx / template/{kind}.csv):
 * pos_system 'generic'. Stores fill it in or paste their POS export into it.
 *
 * The PharNix, KarobarPlus and SellyPOS presets are only LABELLED EXAMPLES, and they are
 * PLACEHOLDER GUESSES: none of these vendors publishes its export format and we have not seen a
 * real export file from any of them (docs/PLAN.md §6, decision 7). They are reported as
 * `verified: false` by the API; the owner can override any column with a custom mapping.
 */

export const POS_SYSTEMS = ["pharnix", "karobarplus", "sellypos", "generic", "other"] as const;
export type PosSystem = (typeof POS_SYSTEMS)[number];

export const IMPORT_KINDS = ["sales", "customers", "stock"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** Our field names per kind. Push API records use exactly these keys. */
export const FIELDS = {
  sales: ["invoice_no", "date", "customer_phone", "customer_name", "item_code", "barcode", "item_name",
    "qty_units", "qty", "unit", "unit_price_rs", "line_total_rs", "payment_method"],
  customers: ["external_id", "name", "phone", "khata_balance_rs", "refill_consent"],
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
    khata_balance_rs: ["khata_balance_rs", "khata balance", "khata", "udhaar", "udhar", "outstanding", "amount due", "due",
      "balance due", "credit balance", "receivable"],
    refill_consent: ["refill_consent", "refill consent", "consent", "whatsapp consent", "refill reminders", "reminders"],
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

/**
 * Our template is ours, so it is verified. The named POS presets are examples and placeholders until
 * checked against a real export (docs/PLAN.md §6.7).
 */
export const PRESET_VERIFIED: Record<PosSystem, boolean> = {
  generic: true, pharnix: false, karobarplus: false, sellypos: false, other: false,
};

export const POS_LABELS: Record<PosSystem, string> = {
  generic: "AI Medical Store template (recommended)",
  pharnix: "PharNix export (example, unverified)",
  karobarplus: "KarobarPlus export (example, unverified)",
  sellypos: "SellyPOS export (example, unverified)",
  other: "Other POS (map the columns yourself)",
};

export function presetInfo(pos: PosSystem): { posSystem: PosSystem; label: string; verified: boolean; note: string } {
  const named = pos === "pharnix" || pos === "karobarplus" || pos === "sellypos";
  const note = pos === "generic"
    ? "Our template: download template.xlsx, fill the Sales / Customers / Stock sheets and upload it (Excel .xlsx or CSV)."
    : named
      ? `Example preset, UNVERIFIED placeholder: the ${pos} column names are guesses until we see a real export. Check the preview, save a custom mapping if columns are missed, or copy your data into our template.`
      : "No preset: our template's column names and common English headers are tried. Check the preview and save a custom mapping for the rest.";
  return { posSystem: pos, label: POS_LABELS[pos], verified: PRESET_VERIFIED[pos], note };
}

export function listProfiles() {
  return POS_SYSTEMS.map((p) => ({ ...presetInfo(p), fields: FIELDS, required: REQUIRED }));
}

// ---------------------------------------------------------------------------------------------
// Our template (the primary import format)
// ---------------------------------------------------------------------------------------------

export interface TemplateSheet {
  sheet: string;
  /** our field → header text (all of these normalise to a generic alias, so they always map) */
  columns: { field: string; header: string; note?: string; text?: boolean }[];
  example: string[];
}

/** Example rows start with EXAMPLE- in their id column and are skipped on import. */
export const EXAMPLE_PREFIX = "EXAMPLE-";

export const TEMPLATE: Record<ImportKind, TemplateSheet> = {
  sales: {
    sheet: "Sales",
    columns: [
      { field: "invoice_no", header: "Invoice No", note: "One row per item. Rows with the same invoice no are one bill.", text: true },
      { field: "date", header: "Date", note: "DD/MM/YYYY, e.g. 05/12/2026", text: true },
      { field: "customer_phone", header: "Customer Phone", note: "03xx-xxxxxxx; blank for walk-in", text: true },
      { field: "customer_name", header: "Customer Name" },
      { field: "item_code", header: "Item Code", note: "Your POS's item code (optional, best for matching)", text: true },
      { field: "barcode", header: "Barcode", text: true },
      { field: "item_name", header: "Item Name", note: "Brand name with strength, e.g. Norvasc 5" },
      { field: "qty", header: "Qty" },
      { field: "unit", header: "Unit", note: "tablet / strip / box (blank = tablet or unit)" },
      { field: "unit_price_rs", header: "Unit Price Rs", note: "Price of one Unit (one strip if Unit = strip)" },
      { field: "line_total_rs", header: "Line Total Rs" },
      { field: "payment_method", header: "Payment Method", note: "cash / card / jazzcash / easypaisa / udhaar" },
    ],
    example: ["EXAMPLE-1001", "05/12/2026", "0300-1234567", "Ahmed Raza", "ITEM-001", "", "Norvasc 5", "3", "strip", "350", "1050", "cash"],
  },
  customers: {
    sheet: "Customers",
    columns: [
      { field: "external_id", header: "Customer ID", note: "Your POS's customer code (optional)", text: true },
      { field: "name", header: "Name" },
      { field: "phone", header: "Phone", note: "03xx-xxxxxxx", text: true },
      { field: "khata_balance_rs", header: "Khata Balance Rs", note: "Optional. What the customer owes now; blank = nothing owed" },
      { field: "refill_consent", header: "Refill Consent", note: "Optional. yes = agreed to WhatsApp refill reminders; blank = no" },
    ],
    example: ["EXAMPLE-C001", "Ahmed Raza", "0300-1234567", "1500", "yes"],
  },
  stock: {
    sheet: "Stock",
    columns: [
      { field: "item_code", header: "Item Code", text: true },
      { field: "barcode", header: "Barcode", text: true },
      { field: "brand_name", header: "Brand Name", note: "e.g. Norvasc 5" },
      { field: "salt", header: "Salt", note: "Generic / formula, e.g. Amlodipine 5mg" },
      { field: "batch_no", header: "Batch No", text: true },
      { field: "expiry_date", header: "Expiry Date", note: "DD/MM/YYYY or MM/YYYY", text: true },
      { field: "qty_units", header: "Qty Units", note: "Tablets / units in stock now" },
      { field: "cost_rs", header: "Cost Rs", note: "Cost of one tablet / unit" },
      { field: "retail_rs", header: "Retail Rs", note: "Sale price of one tablet / unit" },
    ],
    example: ["EXAMPLE-ITEM-001", "", "Norvasc 5", "Amlodipine 5mg", "NV2503", "09/2027", "120", "28", "35"],
  },
};

export const TEMPLATE_INSTRUCTIONS: string[] = [
  "AI Medical Store — import template",
  "",
  "English",
  "1. Fill the Sales, Customers and Stock sheets (any of them; leave a sheet empty if you don't need it). Keep the header row.",
  "2. Delete the grey EXAMPLE row, or leave it: rows starting with EXAMPLE- are skipped.",
  "3. Dates: DD/MM/YYYY (05/12/2026). Expiry can be MM/YYYY. Phones: 0300-1234567. Amounts in rupees (1,250 or Rs 1,250).",
  "4. Sales: one row per item; rows with the same Invoice No are one bill. Unit = tablet, strip or box.",
  "5. Customers (optional columns): Khata Balance Rs = what the customer owes today (blank = nothing owed); Refill Consent = yes only if the customer agreed to WhatsApp refill reminders (blank = no reminders).",
  "6. Stock: the quantity you have NOW for each batch (a snapshot). Tick 'full stock list' when uploading every item, so sold-out batches go to 0.",
  "7. Upload the file on the POS link page: you'll see a preview first, then press Import. Uploading the same file again never makes duplicates.",
  "8. You can also upload a CSV file (one sheet) or your own POS's export; check the preview.",
  "",
  "Roman Urdu",
  "1. Sales, Customers aur Stock sheets bharein (jo zaroori ho; baqi khali chhor dein). Pehli header line na mitayen.",
  "2. Grey EXAMPLE wali line mita dein ya rehne dein: EXAMPLE- se shuru hone wali lines import nahin hoti.",
  "3. Tareekh: DD/MM/YYYY (05/12/2026). Expiry MM/YYYY bhi chalegi. Phone: 0300-1234567. Raqam rupay mein (1,250 ya Rs 1,250).",
  "4. Sales: har dawai ki alag line; aik bill ki saari lines ka Invoice No aik jaisa ho. Unit = tablet, strip ya box.",
  "5. Customers (ikhtiyari columns): Khata Balance Rs = customer ka aaj tak ka udhaar (khali = koi udhaar nahin); Refill Consent = yes sirf tab jab customer ne WhatsApp refill reminder ki ijazat di ho (khali = reminder nahin).",
  "6. Stock: har batch ka ABHI ka stock likhein. Agar poori stock list upload kar rahe hain to 'full stock list' tick karein, khatam hone wale batch 0 ho jayein ge.",
  "7. POS link page par file upload karein: pehle preview aaye ga, phir Import dabayen. Wohi file dobara upload karne se kuch double nahin hota.",
  "8. CSV file (aik sheet) ya apne POS ki export bhi upload kar sakte hain; preview zaroor dekhein.",
];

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
