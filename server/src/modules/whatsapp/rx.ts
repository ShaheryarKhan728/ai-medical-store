/**
 * Prescription (nuskha) reading. The extractor only drafts lines: every Rx order goes to the
 * pharmacist queue and nothing is priced or sold until a pharmacist approves each line.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export type RxMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";
export interface RxImage { base64: string; mediaType: RxMediaType }
export interface RxLine { name: string; strength?: string; dosage?: string; durationDays?: number; qty?: number }
export interface RxResult { lines: RxLine[]; notes?: string }

export interface RxExtractor {
  extract(image: RxImage): Promise<RxResult>;
}

export const RX_MEDIA_TYPES: readonly RxMediaType[] = ["image/jpeg", "image/png", "image/gif", "image/webp"];
export function isRxMediaType(t: string | undefined): t is RxMediaType {
  return !!t && (RX_MEDIA_TYPES as readonly string[]).includes(t);
}

export class RxExtractionError extends Error {
  constructor(public reason: "refusal" | "incomplete" | "no_output" | "api", message: string) {
    super(message);
  }
}

/** Deterministic extractor for tests and demos. */
export class FakeRxExtractor implements RxExtractor {
  calls: RxImage[] = [];
  constructor(private result: RxResult | ((img: RxImage) => RxResult | Promise<RxResult>) = { lines: [] }) {}
  async extract(image: RxImage): Promise<RxResult> {
    this.calls.push(image);
    return typeof this.result === "function" ? this.result(image) : this.result;
  }
}

// ---------------------------------------------------------------- Claude implementation

export const RX_MODEL = "claude-opus-5-6";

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

const SYSTEM_PROMPT = `You read photos of handwritten or printed doctors' prescriptions from Pakistan for a licensed pharmacy.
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

export interface ClaudeRxOptions {
  /** Defaults to an SDK client using ANTHROPIC_API_KEY from the environment. */
  client?: Anthropic;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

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

/** Reads a prescription image with Claude using structured output (JSON schema). */
export class ClaudeRxExtractor implements RxExtractor {
  private client: Anthropic;
  private model: string;
  private effort: NonNullable<ClaudeRxOptions["effort"]>;

  constructor(opts: ClaudeRxOptions = {}) {
    this.client = opts.client ?? new Anthropic();
    this.model = opts.model ?? RX_MODEL;
    // Thinking is always on for this model; depth is set with effort (default would be medium).
    this.effort = opts.effort ?? "medium";
  }

  async extract(image: RxImage): Promise<RxResult> {
    let response;
    try {
      response = await this.client.beta.messages.parse({
        model: this.model,
        max_tokens: 16000,
        // Server-side refusal fallback: a policy decline is re-run on the server's default fallback model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: SYSTEM_PROMPT,
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } },
            { type: "text", text: "Extract the medicines from this prescription." },
          ],
        }],
        output_config: { effort: this.effort, format: betaZodOutputFormat(RxOutputSchema) },
      });
    } catch (err) {
      // parse() throws on cut-off or invalid JSON as well as on API errors.
      if (err instanceof Anthropic.APIError) throw new RxExtractionError("api", `Claude API error ${err.status}: ${err.message}`);
      throw new RxExtractionError("incomplete", `could not read structured output: ${(err as Error).message}`);
    }
    if (response.stop_reason === "refusal") {
      const why = response.stop_details && "explanation" in response.stop_details ? response.stop_details.explanation : null;
      throw new RxExtractionError("refusal", `prescription reading declined${why ? `: ${why}` : ""}`);
    }
    if (response.stop_reason !== "end_turn") {
      // max_tokens, schema_enforcement_failed, ...: discard the output.
      throw new RxExtractionError("incomplete", `no usable output: ${response.stop_reason}`);
    }
    if (!response.parsed_output) throw new RxExtractionError("no_output", "empty reply");
    return toRxResult(response.parsed_output);
  }
}

/** The real extractor when ANTHROPIC_API_KEY is set, otherwise undefined (Rx goes straight to the pharmacist). */
export function rxExtractorFromEnv(env: NodeJS.ProcessEnv = process.env): RxExtractor | undefined {
  return env.ANTHROPIC_API_KEY ? new ClaudeRxExtractor() : undefined;
}
