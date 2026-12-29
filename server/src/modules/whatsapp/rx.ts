/**
 * Prescription (nuskha) reading. The extractor only drafts lines: every Rx order goes to the
 * pharmacist queue and nothing is priced or sold until a pharmacist approves each line.
 */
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

// ---------------------------------------------------------------- Open-source vision model

/**
 * Default model: Qwen2.5-VL 7B (Apache-2.0), self-hosted. Any vision model served behind an
 * OpenAI-compatible /chat/completions endpoint works: Ollama (http://localhost:11434/v1),
 * vLLM, llama.cpp server or LM Studio. Nothing is sent to a paid API.
 */
export const RX_DEFAULT_MODEL = "qwen2.5vl:7b";
export const RX_DEFAULT_URL = "http://localhost:11434/v1";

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

export interface OpenSourceRxOptions {
  /** Base URL of an OpenAI-compatible server, e.g. http://localhost:11434/v1 (Ollama). */
  baseUrl?: string;
  model?: string;
  /** Only if the self-hosted server is behind a key (vLLM --api-key, a reverse proxy). */
  apiKey?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** JSON schema sent as response_format so the server constrains the output (Ollama, vLLM, llama.cpp). */
export const RX_JSON_SCHEMA = z.toJSONSchema(RxOutputSchema);

/** Pull the JSON object out of a reply that may be wrapped in a ```json fence or prose. */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in reply");
  return JSON.parse(body.slice(start, end + 1));
}

/** Reads a prescription image with a self-hosted open-source vision-language model. */
export class OpenSourceRxExtractor implements RxExtractor {
  readonly baseUrl: string;
  readonly model: string;
  private apiKey?: string;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(opts: OpenSourceRxOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? RX_DEFAULT_URL).replace(/\/+$/, "");
    this.model = opts.model ?? RX_DEFAULT_MODEL;
    this.apiKey = opts.apiKey;
    // Small models on CPU can take a while per image; the pharmacist reviews afterwards anyway.
    this.timeoutMs = opts.timeoutMs ?? 120_000;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  async extract(image: RxImage): Promise<RxResult> {
    const body = {
      model: this.model,
      temperature: 0,
      max_tokens: 2000,
      response_format: { type: "json_schema", json_schema: { name: "prescription", strict: true, schema: RX_JSON_SCHEMA } },
      messages: [
        { role: "system", content: SYSTEM_PROMPT + "\n\nReply with one JSON object only, matching the schema." },
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } },
            { type: "text", text: "Extract the medicines from this prescription." },
          ],
        },
      ],
    };
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new RxExtractionError("api", `vision model unreachable at ${this.baseUrl}: ${(err as Error).message}`);
    }
    if (!res.ok) throw new RxExtractionError("api", `vision model error ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { choices?: { message?: { content?: string | null }; finish_reason?: string }[] };
    const choice = data.choices?.[0];
    const text = choice?.message?.content;
    if (!text) throw new RxExtractionError("no_output", "empty reply");
    if (choice?.finish_reason === "length") throw new RxExtractionError("incomplete", "reply cut off (max_tokens)");
    let parsed: RxOutput;
    try {
      parsed = RxOutputSchema.parse(extractJson(text));
    } catch (err) {
      throw new RxExtractionError("incomplete", `could not read structured output: ${(err as Error).message}`);
    }
    return toRxResult(parsed);
  }
}

/**
 * The extractor is on when RX_MODEL_URL is set (e.g. http://localhost:11434/v1 for Ollama);
 * otherwise undefined and every prescription goes straight to the pharmacist.
 */
export function rxExtractorFromEnv(env: NodeJS.ProcessEnv = process.env): RxExtractor | undefined {
  if (!env.RX_MODEL_URL) return undefined;
  return new OpenSourceRxExtractor({
    baseUrl: env.RX_MODEL_URL,
    model: env.RX_MODEL || RX_DEFAULT_MODEL,
    apiKey: env.RX_MODEL_API_KEY || undefined,
    timeoutMs: env.RX_TIMEOUT_MS ? Number(env.RX_TIMEOUT_MS) : undefined,
  });
}
