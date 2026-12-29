/** Normalise Pakistani mobile numbers to E.164 (+92XXXXXXXXXX). Returns null if invalid. */
export function normalizePKPhone(input: string): string | null {
  const digits = input.replace(/[^\d+]/g, "");
  let d = digits.startsWith("+") ? digits.slice(1) : digits;
  if (d.startsWith("0092")) d = d.slice(2);
  if (d.startsWith("03") && d.length === 11) d = "92" + d.slice(1);
  if (d.startsWith("3") && d.length === 10) d = "92" + d;
  if (/^923\d{9}$/.test(d)) return "+" + d;
  return null;
}

/** wa.me wants digits only. */
export const waDigits = (e164: string): string => e164.replace(/\D/g, "");
