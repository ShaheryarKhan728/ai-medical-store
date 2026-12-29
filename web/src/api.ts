/**
 * Typed client for the AI Medical Store API (docs/API.md). Base path /api; the Vite dev
 * server proxies it to http://localhost:3000.
 *
 * The server returns some rows straight from SQLite (snake_case) and some as camelCase, so
 * every response is deep-converted to camelCase here and the types below are camelCase only.
 */
import type { PaymentMethod, SaleUnit } from "./format";

export class ApiError extends Error {
  constructor(public status: number, message: string, public issues?: unknown[]) {
    super(message);
    this.name = "ApiError";
  }
  /** Endpoint not built yet / not deployed (404, 405, 501) or server down (5xx, network). */
  get unavailable(): boolean {
    return this.status === 0 || this.status === 404 || this.status === 405 || this.status >= 500;
  }
}

const toCamel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

export function camelize<T = unknown>(v: unknown): T {
  if (Array.isArray(v)) return v.map((x) => camelize(x)) as T;
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[toCamel(k)] = camelize(val);
    return out as T;
  }
  return v as T;
}

/** Accept either a bare array or an object wrapping one ({items}, {rows}, {data}, ...). */
export function asArray<T>(v: unknown, ...keys: string[]): T[] {
  if (Array.isArray(v)) return v as T[];
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    for (const k of [...keys, "items", "rows", "data", "results"]) if (Array.isArray(o[k])) return o[k] as T[];
  }
  return [];
}

type Query = Record<string, string | number | undefined | null>;

function qs(q?: Query): string {
  if (!q) return "";
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export async function request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  const init: RequestInit = { method, headers: {} };
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    init.body = body; // browser sets the multipart boundary
  } else if (typeof body === "string") {
    init.body = body;
    (init.headers as Record<string, string>)["content-type"] = "text/plain";
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["content-type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}${qs(query)}`, init);
  } catch {
    if (typeof window !== "undefined") window.dispatchEvent(new Event("ams:network-error"));
    throw new ApiError(0, "Server se rabta nahin ho saka (network error)");
  }
  if (typeof window !== "undefined" && res.status !== 503) window.dispatchEvent(new Event("ams:network-ok"));
  const text = await res.text();
  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const err = data as { error?: string; message?: string; issues?: unknown[] } | undefined;
    const msg = (err && typeof err === "object" && (err.error || err.message)) || `HTTP ${res.status}`;
    throw new ApiError(res.status, msg, err && typeof err === "object" ? err.issues : undefined);
  }
  return camelize<T>(data);
}

const get = <T>(p: string, q?: Query) => request<T>("GET", p, undefined, q);
const post = <T>(p: string, b?: unknown, q?: Query) => request<T>("POST", p, b ?? {}, q);
const patch = <T>(p: string, b?: unknown) => request<T>("PATCH", p, b ?? {});

// ---------- Types ----------
export type Language = "roman_ur" | "ur" | "en";

export interface Store {
  id: number;
  name: string;
  phone: string;
  licenceNo?: string | null;
  pharmacistName?: string | null;
  address?: string | null;
  defaultLanguage?: Language;
}

export interface Staff {
  id: number;
  name: string;
  phone?: string;
  role: "owner" | "pharmacist" | "cashier";
}

export interface Customer {
  id: number;
  name: string;
  phone: string;
  language?: Language;
  address?: string | null;
  refillConsent?: boolean;
}

export interface Medicine {
  id: number;
  brandName: string;
  salt: string;
  company?: string | null;
  form?: string;
  unitsPerStrip: number;
  stripsPerBox: number;
  rxOnly: boolean | number;
  retailPricePerUnit: number;
  reorderLevel?: number;
  barcode?: string | null;
  stockUnits?: number;
  nearestExpiry?: string | null;
}

export interface Batch {
  id: number;
  medicineId?: number;
  batchNo: string;
  expiryDate: string;
  qtyUnits: number;
  costPricePerUnit?: number;
  supplierId?: number | null;
  supplierName?: string | null;
  status?: "active" | "returned" | "written_off";
  daysLeft?: number;
  valuePaisa?: number;
  expired?: boolean;
}

export interface Supplier {
  id: number;
  name: string;
  phone?: string | null;
}

export interface MedicineDetail extends Medicine {
  batches?: Batch[];
}

export interface PurchaseInput {
  supplierId?: number;
  lines: { medicineId: number; batchNo: string; expiryDate: string; qtyUnits: number; unit?: SaleUnit; costPricePerUnit: number }[];
}

export interface ImportResult {
  created: number;
  updated: number;
  batches: number;
  rows?: number;
  errors: (string | { line?: number; row?: number; error?: string; message?: string })[];
}

export type ExpiryBand = "expired" | "30" | "60" | "90" | "later";
export interface ExpiryRow {
  batchId: number;
  medicineId: number;
  brandName: string;
  salt?: string;
  batchNo: string;
  expiryDate: string;
  daysLeft: number;
  costPricePerUnit?: number;
  supplierId?: number | null;
  qtyUnits: number;
  valuePaisa: number;
  band: ExpiryBand;
}

export interface ReorderRow {
  medicineId: number;
  brandName: string;
  salt?: string;
  company?: string | null;
  stockUnits: number;
  reorderLevel: number;
  unitsPerBox?: number;
  suggestedBoxes?: number;
  suggestedUnits?: number;
  lastSupplierId?: number | null;
}
export interface ReorderWhatsapp extends TextLink {
  supplierId?: number | null;
  supplierName?: string | null;
  to?: string | null;
  items?: unknown[];
}

export interface TextLink {
  text: string;
  link: string;
}

export type ReminderStatus = "pending" | "sent" | "replied" | "converted" | "skipped";
export interface TodayRow {
  reminderId: number;
  customerId: number;
  customerName: string;
  phone: string;
  conditionTag?: string | null;
  daysLeft: number;
  status: ReminderStatus;
  messageText: string;
  waLink: string;
  /** Customer replied STOP / revoked consent after the run: do not send. */
  optedOut?: boolean;
  sentAt?: string | null;
  planId?: number;
}
export interface SendAllResult {
  date: string;
  attempted: number;
  delivered: number;
  skippedOptedOut: number;
  results: { reminderId: number; delivered: boolean; link?: string | null; status: ReminderStatus }[];
}
export interface RefillSettings {
  reminderNamesMedicine: boolean;
}
export interface PosSettings {
  jazzcashNumber: string | null;
  easypaisaNumber: string | null;
}
export interface RefillsToday {
  date: string;
  counters: { dueToday: number; sentToday: number; returnedThisMonth: number };
  rows: TodayRow[];
}

export interface RefillPlan {
  id: number;
  customerId: number;
  medicineId: number;
  conditionTag?: string | null;
  dosePerDay: number;
  lastQtyUnits?: number;
  lastPurchaseDate?: string;
  runOutDate: string;
  active: boolean | number;
  customerName?: string | null;
  phone?: string | null;
  brandName?: string | null;
  daysLeft?: number;
  lastReminderStatus?: ReminderStatus | null;
  lastReminderDate?: string | null;
  lastRemindedAt?: string | null;
}

export interface SaleLineInput {
  medicineId: number;
  qty: number;
  unit: SaleUnit;
  dosePerDay?: number;
  conditionTag?: string;
}
export interface SaleInput {
  customerId?: number;
  customerPhone?: string;
  customerName?: string;
  customerLanguage?: Language;
  refillConsent?: boolean;
  paymentMethod: PaymentMethod;
  channel?: "counter" | "whatsapp" | "refill";
  discount?: number;
  pharmacistId?: number;
  lines: SaleLineInput[];
  orderId?: number;
  reminderId?: number;
}
export interface SaleLineResult {
  medicineId: number;
  brandName: string;
  qtyUnits: number;
  qtyText: string;
  unitPrice: number;
  lineTotal: number;
}
export interface SaleResult {
  saleId: number;
  customerId?: number | null;
  subtotal?: number;
  discount?: number;
  total: number;
  lines: SaleLineResult[];
  refillPlans?: { medicineId: number; runOutDate: string }[];
  refillSkipped?: number[];
  receiptText: string;
  receiptLink: string | null;
}
export interface SalesList {
  date: string;
  count: number;
  total: number;
  sales: {
    saleId: number;
    createdAt: string;
    channel: string;
    customerId: number | null;
    customerName: string | null;
    customerPhone: string | null;
    lineCount: number;
    subtotal: number;
    discount: number;
    total: number;
    paymentMethod: PaymentMethod;
  }[];
}

export interface KhataBalance {
  customerId: number;
  name: string;
  phone: string;
  language?: Language;
  balance: number;
  lastEntryAt?: string | null;
}
export interface KhataList {
  total: number;
  customers: KhataBalance[];
}
export interface KhataReminder extends TextLink {
  customerId: number;
  language?: Language;
  amountDue: number;
  /** khata_reminders consent; when false the text must not be sent on WhatsApp. */
  consent: boolean;
}
export interface KhataEntry {
  id: number;
  kind: "debit" | "credit";
  amount: number;
  saleId?: number | null;
  method?: string | null;
  note?: string | null;
  createdAt: string;
  /** Running balance after this entry. */
  balance?: number;
}
export interface KhataLedger {
  customer?: Customer;
  balance?: number;
  entries: KhataEntry[];
}

export interface WaMessage {
  id: number;
  customerPhone?: string;
  direction: "in" | "out";
  kind?: "text" | "image" | "template";
  body?: string | null;
  mediaUrl?: string | null;
  createdAt: string;
}
export interface Conversation {
  phone: string;
  customerPhone?: string;
  customerName?: string | null;
  name?: string | null;
  lastMessage?: string | null;
  lastBody?: string | null;
  lastAt?: string | null;
  unread?: number;
}

export type OrderStatus = "draft" | "needs_review" | "approved" | "priced_sent" | "confirmed" | "fulfilled" | "cancelled";
export interface OrderLine {
  id: number;
  rawText?: string | null;
  medicineId?: number | null;
  brandName?: string | null;
  rxOnly?: boolean | number;
  qtyUnits?: number | null;
  unitPrice?: number | null;
  substituteForMedicineId?: number | null;
  approved: boolean | number;
  note?: string | null;
}
export interface Order {
  id: number;
  customerId: number;
  customerName?: string | null;
  customerPhone?: string | null;
  phone?: string | null;
  source: string;
  status: OrderStatus;
  fulfilment?: "delivery" | "pickup" | null;
  paymentMethod?: PaymentMethod | null;
  rxImageUrl?: string | null;
  total: number;
  createdAt: string;
  lines?: OrderLine[];
  /** Optional; shown on confirmed delivery orders when the API provides it. */
  deliveryOtp?: string | null;
}

export interface ChannelSales {
  channel: string;
  total: number;
  count?: number;
}
export interface ReportSummary {
  salesByChannel: ChannelSales[] | Record<string, number | { total: number; count?: number }>;
  refillRevenue: number;
  returnRate: number;
  remindersSent: number;
  replies: number;
  outOfStockDemand: { medicineId?: number | null; brandName?: string | null; rawText?: string | null; count: number }[];
  expiringStockValue: number;
  khataOutstanding: number;
}

// ---------- Integrations (existing POS, M6) ----------
export type PosMode = "builtin" | "external";
export type ImportKind = "sales" | "customers" | "stock";
export type PosSystem = "generic" | "pharnix" | "karobarplus" | "sellypos" | "other";
export interface PresetInfo { posSystem: PosSystem; label: string; verified: boolean; note: string }
export interface IntegrationSource {
  id: number;
  name: string;
  posSystem: PosSystem;
  mapping: Record<string, Record<string, string>>;
  preset: PresetInfo;
  createdAt: string;
  lastSyncAt: string | null;
  /** Only in the create response: shown once. */
  apiKey?: string;
}
export interface RowError { row: number; error: string }
export interface ImportRun {
  id: number;
  sourceId: number;
  kind: ImportKind;
  via: "csv" | "upload" | "push";
  rows: number;
  created: number;
  updated: number;
  skipped: number;
  errors: RowError[];
  createdAt: string;
}
export interface SheetPreview {
  kind: ImportKind;
  preset: PresetInfo;
  headers: string[];
  /** our field (camelCased by the client) → CSV/sheet header, or null */
  mapping: Record<string, string | null>;
  unmappedHeaders: string[];
  missingRequired: string[];
  requiredFields: string[];
  totalRows: number;
  rows: { row: number; ok: boolean; error?: string; record?: Record<string, unknown>; match?: { medicineId: number; brandName: string; how: string } | null }[];
  posMode: PosMode;
}
export interface SheetImport {
  runId: number;
  kind: ImportKind;
  rows: number;
  created: number;
  updated: number;
  skipped: number;
  errors: RowError[];
  details: Record<string, unknown>;
}
export interface UploadResult {
  sourceId: number;
  fileName: string;
  format: "xlsx" | "csv";
  preview: boolean;
  sheets: { sheet: string; kind: ImportKind; ok: boolean; status?: number; error?: string; preview?: SheetPreview; result?: SheetImport }[];
}
export interface UnmatchedItem {
  id: number;
  sourceId: number;
  sourceName: string;
  externalCode: string | null;
  rawName: string;
  seenCount: number;
  resolved: boolean;
  medicineId: number | null;
  brandName: string | null;
  suggestions: { medicineId: number; brandName: string; salt: string }[];
}
export const TEMPLATE_XLSX_URL = "/api/integrations/template.xlsx";
export const templateCsvUrl = (kind: ImportKind) => `/api/integrations/template/${kind}.csv`;

// ---------- Endpoints ----------
export const api = {
  health: () => get<{ ok: boolean; messaging: string }>("/health"),
  store: () => get<Store | null>("/store"),
  /** Not in the v1 contract; the caller falls back to the seeded pharmacist if missing. */
  staff: async () => asArray<Staff>(await get<unknown>("/staff"), "staff"),

  customers: async (q?: string) => asArray<Customer>(await get<unknown>("/customers", { q }), "customers"),
  createCustomer: (c: { name: string; phone: string; language?: Language; address?: string; refillConsent?: boolean }) =>
    post<{ id: number }>("/customers", c),
  customer: (id: number) => get<Customer>(`/customers/${id}`),
  consent: (id: number, purpose: string, granted: boolean) => post(`/customers/${id}/consent`, { purpose, granted }),

  medicines: async (q?: string, limit?: number) => asArray<Medicine>(await get<unknown>("/inventory/medicines", { q, limit }), "medicines"),
  suppliers: async () => asArray<Supplier>(await get<unknown>("/inventory/suppliers"), "suppliers"),
  medicine: (id: number) => get<MedicineDetail>(`/inventory/medicines/${id}`),
  substitutes: async (id: number) => asArray<Medicine>(await get<unknown>(`/inventory/medicines/${id}/substitutes`), "substitutes"),
  purchase: (p: PurchaseInput) => post<unknown>("/inventory/purchases", p),
  importCsv: (csv: string) => post<ImportResult>("/inventory/import", csv),
  expiry: async (within = 90) => asArray<ExpiryRow>(await get<unknown>("/inventory/expiry", { within }), "batches"),
  batchAction: (batchId: number, action: "return" | "write_off") => post(`/inventory/batches/${batchId}/action`, { action }),
  reorder: async () => asArray<ReorderRow>(await get<unknown>("/inventory/reorder"), "medicines"),
  /** Without a supplier, lists every reorder item (`all=1`). 409 when nothing to order. */
  /** The server needs a supplier: the message goes to that distributor's phone. `all` lists every reorder item. */
  reorderWhatsapp: (supplierId: number, all?: boolean) =>
    get<ReorderWhatsapp>("/inventory/reorder/whatsapp", all ? { supplierId, all: 1 } : { supplierId }),

  refillsToday: (date?: string) => get<RefillsToday>("/refills/today", { date }),
  refillsRun: (date?: string) => post<unknown>("/refills/run", {}, { date }),
  markSent: (reminderId: number) => post(`/refills/reminders/${reminderId}/sent`),
  sendReminder: (reminderId: number) => post(`/refills/reminders/${reminderId}/send`),
  sendAll: (date?: string) => post<SendAllResult>("/refills/send-all", {}, { date }),
  refillSettings: () => get<RefillSettings>("/refills/settings"),
  updateRefillSettings: (p: RefillSettings) => patch<RefillSettings>("/refills/settings", p),
  plans: async (customerId?: number) => asArray<RefillPlan>(await get<unknown>("/refills/plans", { customerId }), "plans"),
  updatePlan: (id: number, p: { active?: boolean; dosePerDay?: number; conditionTag?: string }) => patch(`/refills/plans/${id}`, p),

  createSale: (s: SaleInput) => post<SaleResult>("/pos/sales", s),
  sales: (date?: string) => get<SalesList>("/pos/sales", { date }),
  khata: async (): Promise<KhataList> => {
    const raw = await get<unknown>("/pos/khata");
    const customers = asArray<KhataBalance>(raw, "customers");
    const total = raw && typeof raw === "object" && "total" in raw ? Number((raw as { total: number }).total) : customers.reduce((a, c) => a + c.balance, 0);
    return { total, customers };
  },
  ledger: async (customerId: number): Promise<KhataLedger> => {
    const raw = await get<unknown>(`/pos/khata/${customerId}`);
    if (Array.isArray(raw)) return { entries: raw as KhataEntry[] };
    const o = (raw ?? {}) as KhataLedger & { ledger?: KhataEntry[] };
    return { ...o, entries: asArray<KhataEntry>(o, "entries", "ledger") };
  },
  khataPayment: (customerId: number, amount: number, method: string, note?: string) =>
    post<{ entryId: number; balance: number }>(`/pos/khata/${customerId}/payments`, { amount, method, note }),
  khataReminder: (customerId: number) => get<KhataReminder>(`/pos/khata/${customerId}/reminder`),
  posSettings: () => get<PosSettings>("/pos/settings"),
  updatePosSettings: (p: Partial<PosSettings>) => patch<PosSettings>("/pos/settings", p),

  simulate: (m: { from: string; text?: string; imageBase64?: string; mediaType?: string }) =>
    post<{ replies: string[] }>("/whatsapp/simulate", m),
  conversations: async () => asArray<Conversation>(await get<unknown>("/whatsapp/conversations"), "conversations"),
  conversation: async (phone: string) =>
    asArray<WaMessage>(await get<unknown>(`/whatsapp/conversations/${encodeURIComponent(phone)}`), "messages"),
  orders: async (status?: string) => asArray<Order>(await get<unknown>("/whatsapp/orders", { status }), "orders"),
  order: (id: number) => get<Order>(`/whatsapp/orders/${id}`),
  updateOrderLine: (orderId: number, lineId: number, p: { medicineId?: number; qtyUnits?: number; approved?: boolean }) =>
    post(`/whatsapp/orders/${orderId}/lines/${lineId}`, p),
  approveOrder: (orderId: number, pharmacistId: number) => post(`/whatsapp/orders/${orderId}/approve`, { pharmacistId }),
  fulfilOrder: (orderId: number, paymentMethod: PaymentMethod) => post(`/whatsapp/orders/${orderId}/fulfil`, { paymentMethod }),

  posMode: () => get<{ posMode: PosMode }>("/integrations/mode"),
  setPosMode: (posMode: PosMode) => patch<{ posMode: PosMode }>("/integrations/mode", { posMode }),
  posProfiles: async () => asArray<PresetInfo>(await get<unknown>("/integrations/profiles")),
  integrationSources: async () => asArray<IntegrationSource>(await get<unknown>("/integrations/sources"), "sources"),
  createIntegrationSource: (name: string, posSystem: PosSystem) => post<IntegrationSource>("/integrations/sources", { name, posSystem }),
  rotateSourceKey: (id: number) => post<{ id: number; apiKey: string }>(`/integrations/sources/${id}/rotate-key`),
  /** Excel (.xlsx) or CSV file; preview=true writes nothing. Fields go before the file (multipart order matters). */
  uploadPosFile: (sourceId: number, file: File, opts: { kind?: ImportKind; full?: boolean; preview?: boolean } = {}) => {
    const fd = new FormData();
    if (opts.kind) fd.append("kind", opts.kind);
    if (opts.full) fd.append("full", "1");
    if (opts.preview) fd.append("preview", "1");
    fd.append("file", file, file.name);
    return request<UploadResult>("POST", `/integrations/sources/${sourceId}/upload`, fd);
  },
  importRuns: async (sourceId: number) => asArray<ImportRun>(await get<unknown>(`/integrations/sources/${sourceId}/runs`), "runs"),
  unmatchedItems: async () => asArray<UnmatchedItem>(await get<unknown>("/integrations/unmatched"), "items"),
  resolveUnmatched: (id: number, medicineId: number) =>
    post<{ id: number; medicineId: number; brandName: string; externalIdSet: boolean }>(`/integrations/unmatched/${id}/resolve`, { medicineId }),

  reportSummary: (from?: string, to?: string) => get<ReportSummary>("/reports/summary", { from, to }),
};

/** Seeded pharmacist (server/src/db/seed.ts) used when GET /staff is not available. */
export const FALLBACK_PHARMACISTS: Staff[] = [{ id: 2, name: "Ph. Sana Tariq", role: "pharmacist" }];

export async function loadPharmacists(): Promise<Staff[]> {
  try {
    // POS requires a staff member with role 'pharmacist' for Rx-only lines.
    const list = (await api.staff()).filter((s) => s.role === "pharmacist");
    return list.length ? list : FALLBACK_PHARMACISTS;
  } catch {
    return FALLBACK_PHARMACISTS;
  }
}

export const isRx = (m: { rxOnly?: boolean | number } | null | undefined) => !!m && (m.rxOnly === true || m.rxOnly === 1);
