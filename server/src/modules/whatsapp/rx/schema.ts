/** Structured output shared by the JSON-mode providers (openai_compat, gemini). */
import { z } from "zod";
import type { RxResult } from "./types.js";

/** Output schema. Nullable rather than optional so every key is always present. */
export const RxOutputSchema = z.object({
  is_prescription: z.boolean(),
  lines: z.array(z.object({
    name: z.string(),
    strength: z.string().nullable(),
    dosage: z.string().nullable(),
    duration_days: z.number().int().nullable(),
    qty_units: z.number().int().nullable(),
    legible: z.boolean(),
  })),
  notes: z.string().nullable(),
});
export type RxOutput = z.infer<typeof RxOutputSchema>;

/** JSON schema of RxOutputSchema, sent to servers that constrain output to a schema. */
export const RX_JSON_SCHEMA = z.toJSONSchema(RxOutputSchema);

export const SYSTEM_PROMPT = `You read photos of handwritten or printed doctors' prescriptions from Pakistan for a licensed pharmacy.
Extract each medicine the doctor wrote, in order. Your output is only a draft: a pharmacist checks every line before anything is sold.

Rules:
- name: the brand or generic name as written (e.g. "Norvasc", "Augmentin", "Panadol"). Expand obvious abbreviations ("Tab.", "Cap.", "Syp." are forms, not names).
- strength: e.g. "5mg", "625mg", "500mg", or null.
- dosage: the frequency exactly as written, e.g. "1+0+1", "BD", "TDS", "1 tab at night", or null.
- duration_days: number of days if written ("x 5 days", "1/52" = 7, "1/12" = 30), else null.
- qty_units: total tablets/capsules/units only if the doctor wrote a quantity, else null. Do not compute it.
- legible: false if you are unsure of the medicine name. Never guess a medicine you cannot read; mark it illegible and give your best reading.
- Ignore patient details, diagnosis text, doctor's name, clinic letterhead and signatures. Do not copy patient identifiers into notes.
- If the image is not a prescription, set is_prescription to false and return no lines.
- notes: anything the pharmacist should double-check (e.g. "second line partly cut off"), or null.`;

export const USER_PROMPT = "Extract the medicines from this prescription.";

export function toRxResult(out: RxOutput): RxResult {
  const notes = [out.notes, out.is_prescription ? null : "Image does not look like a prescription."]
    .filter((x): x is string => !!x);
  const illegible = out.lines.filter((l) => !l.legible).map((l) => l.name);
  if (illegible.length) notes.push(`Unsure reading: ${illegible.join(", ")}`);
  return {
    lines: out.lines.map((l) => ({
      name: l.name,
      strength: l.strength ?? undefined,
      dosage: l.dosage ?? undefined,
      durationDays: l.duration_days ?? undefined,
      qty: l.qty_units ?? undefined,
    })),
    notes: notes.length ? notes.join(" ") : undefined,
  };
}

/** Pull the JSON object out of a reply that may be wrapped in a ```json fence or prose. */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in reply");
  return JSON.parse(body.slice(start, end + 1));
}
