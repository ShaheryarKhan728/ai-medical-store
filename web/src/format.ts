/** Formatting helpers. Money from the API is integer paisa (PKR x 100). */

function groupThousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** 123400 -> "Rs 1,234"; 123450 -> "Rs 1,234.50"; -5000 -> "-Rs 50". */
export function formatRs(paisa: number | null | undefined): string {
  if (paisa == null || !Number.isFinite(paisa)) return "Rs 0";
  const sign = paisa < 0 ? "-" : "";
  const abs = Math.round(Math.abs(paisa));
  const rupees = Math.floor(abs / 100);
  const rest = abs % 100;
  return `${sign}Rs ${groupThousands(rupees)}${rest ? "." + String(rest).padStart(2, "0") : ""}`;
}

/** Rupees typed in a form -> paisa. "12.5" -> 1250. Returns NaN for bad input. */
export function rupeesToPaisa(input: string | number): number {
  const n = typeof input === "number" ? input : Number(String(input).replace(/,/g, "").trim());
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

/** Days left in Roman Urdu: 3 -> "3 din", 1 -> "1 din", 0 -> "Aaj", -2 -> "2 din guzar gaye". */
export function daysLeftLabel(days: number): string {
  if (days === 0) return "Aaj";
  if (days < 0) return `${-days} din guzar gaye`;
  return `${days} din`;
}

/** Red when one day or less is left (including overdue). */
export function isUrgent(days: number): boolean {
  return days <= 1;
}

/** Percentage from a 0..1 ratio or an already-0..100 number. */
export function formatPercent(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "–";
  const pct = Math.abs(v) <= 1 ? v * 100 : v;
  return `${Math.round(pct * 10) / 10}%`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2027-01-20" -> "20 Jan 27". */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "–";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1].slice(2)}`;
}

/** Today's date in Asia/Karachi as YYYY-MM-DD. */
export function todayPK(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Server timestamps are UTC ISO ("2026-12-29T19:36:00.000Z"; SQLite "2026-12-29 19:36:00" = UTC too). */
function parseUtc(ts: string): Date | null {
  const iso = ts.includes("T") ? ts : ts.replace(" ", "T");
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + "Z");
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A server timestamp as its Asia/Karachi date, YYYY-MM-DD ("2026-12-29T19:36Z" -> "2026-12-30"). Bare dates pass through. */
export function datePK(ts: string | null | undefined): string | undefined {
  if (!ts) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(ts)) return ts;
  const d = parseUtc(ts);
  return d ? todayPK(d) : ts.slice(0, 10);
}

/** A server timestamp as Asia/Karachi clock time, HH:mm ("2026-12-29T19:36Z" -> "00:36"). */
export function timePK(ts: string | null | undefined): string {
  if (!ts) return "";
  const d = parseUtc(ts);
  if (!d) return ts.slice(11, 16);
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}

/** "2026-12-29T19:36:00Z" -> "2026-12-30 00:36" (Asia/Karachi). */
export function dateTimePK(ts: string | null | undefined): string {
  if (!ts) return "";
  return `${datePK(ts)} ${timePK(ts)}`;
}

export function firstOfMonthPK(now: Date = new Date()): string {
  return todayPK(now).slice(0, 8) + "01";
}

export type SaleUnit = "unit" | "strip" | "box";
export const UNIT_LABEL: Record<SaleUnit, string> = { unit: "goli", strip: "patta", box: "dabba" };

/** Convert a quantity in goli/patta/dabba to single units (tablets). */
export function toUnits(qty: number, unit: SaleUnit, med: { unitsPerStrip?: number; stripsPerBox?: number }): number {
  const perStrip = med.unitsPerStrip || 1;
  const perBox = perStrip * (med.stripsPerBox || 1);
  return unit === "unit" ? qty : unit === "strip" ? qty * perStrip : qty * perBox;
}

/** Stock in units shown as "3 patte + 4 goli" style text. */
export function stockLabel(units: number, unitsPerStrip = 1): string {
  if (!unitsPerStrip || unitsPerStrip <= 1) return `${units}`;
  const strips = Math.floor(units / unitsPerStrip);
  const loose = units % unitsPerStrip;
  if (!strips) return `${loose} goli`;
  return loose ? `${strips} patte + ${loose} goli` : `${strips} patte`;
}

export const PAYMENT_METHODS = [
  { id: "cash", label: "Cash" },
  { id: "card", label: "Card" },
  { id: "jazzcash", label: "JazzCash" },
  { id: "easypaisa", label: "Easypaisa" },
  { id: "khata", label: "Khata" },
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]["id"];

/** wa.me click-to-chat link for an E.164 phone. */
export function waMeLink(phone: string, text?: string): string {
  const digits = phone.replace(/\D/g, "");
  return `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}
