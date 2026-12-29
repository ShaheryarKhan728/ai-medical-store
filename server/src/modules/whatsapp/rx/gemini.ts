/**
 * `gemini` provider: Google Gemini through its native REST API (plain fetch, no SDK).
 *
 * FOR TESTING ONLY on the free tier: Google may use free-tier prompts and images to improve its
 * products, and these are patient prescriptions. Use test / non-patient images, or a paid tier or a
 * self-hosted model for real patient data.
 */
import { z } from "zod";
import { RX_JSON_SCHEMA, RxOutputSchema, SYSTEM_PROMPT, USER_PROMPT, extractJson, toRxResult, type RxOutput } from "./schema.js";
import { RxExtractionError, postJson, type RxExtractor, type RxImage, type RxResult } from "./types.js";
import { RX_DEFAULT_TIMEOUT_MS } from "./openaiCompat.js";

/** Configurable with RX_MODEL because Gemini model names change. */
export const GEMINI_DEFAULT_MODEL = "gemini-2.5-flash";
export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

export interface GeminiRxOptions {
  apiKey: string;
  model?: string;
  /** Override only for tests or a proxy. */
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** Gemini's schema dialect does not need the `$schema` marker; drop it to keep the request minimal. */
function geminiSchema(): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = RX_JSON_SCHEMA as Record<string, unknown>;
  return rest;
}

/**
 * The whole Gemini request shape lives here, in one place.
 *
 * Field names checked on 2026-12-29 against Google's v1beta discovery document
 * (https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta): Part.inlineData
 * {mimeType, data}, GenerateContentRequest.systemInstruction, GenerationConfig.responseMimeType and
 * responseJsonSchema, Candidate.finishReason, PromptFeedback.blockReason. Not yet run with a real key.
 * Alternative: Gemini also offers an
 * OpenAI-compatible endpoint (https://generativelanguage.googleapis.com/v1beta/openai/), which can
 * be used with RX_PROVIDER=openai_compat, RX_MODEL_URL set to it and RX_MODEL_API_KEY = the key.
 */
export function buildGeminiRequest(model: string, image: RxImage, baseUrl = GEMINI_BASE_URL) {
  return {
    url: `${baseUrl.replace(/\/+$/, "")}/models/${encodeURIComponent(model)}:generateContent`,
    body: {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{
        role: "user",
        parts: [
          { inlineData: { mimeType: image.mediaType, data: image.base64 } },
          { text: USER_PROMPT },
        ],
      }],
      generationConfig: {
        temperature: 0,
        // Thinking models count their thinking toward this limit, so leave room.
        maxOutputTokens: 8192,
        responseMimeType: "application/json",
        responseJsonSchema: geminiSchema(),
      },
    },
  };
}

const GeminiReply = z.object({
  promptFeedback: z.object({ blockReason: z.string().optional() }).passthrough().optional(),
  candidates: z.array(z.object({
    finishReason: z.string().optional(),
    content: z.object({
      parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() }).passthrough()).optional(),
    }).passthrough().optional(),
  }).passthrough()).optional(),
}).passthrough();

const REFUSAL_FINISH = new Set(["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT"]);

/** Turn a generateContent reply into RxResult, or throw RxExtractionError. */
export function parseGeminiReply(data: unknown): RxResult {
  const reply = GeminiReply.safeParse(data);
  if (!reply.success) throw new RxExtractionError("api", "unexpected Gemini reply shape");
  const r = reply.data;
  if (r.promptFeedback?.blockReason) throw new RxExtractionError("refusal", `blocked by Gemini: ${r.promptFeedback.blockReason}`);
  const cand = r.candidates?.[0];
  if (!cand) throw new RxExtractionError("no_output", "Gemini returned no candidates");
  if (cand.finishReason && REFUSAL_FINISH.has(cand.finishReason)) {
    throw new RxExtractionError("refusal", `Gemini stopped: ${cand.finishReason}`);
  }
  if (cand.finishReason === "MAX_TOKENS") throw new RxExtractionError("incomplete", "Gemini reply cut off (MAX_TOKENS)");
  const text = (cand.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
  if (!text.trim()) throw new RxExtractionError("no_output", "empty reply");
  let parsed: RxOutput;
  try {
    parsed = RxOutputSchema.parse(extractJson(text));
  } catch (err) {
    throw new RxExtractionError("incomplete", `could not read structured output: ${(err as Error).message}`);
  }
  return toRxResult(parsed);
}

export class GeminiRxExtractor implements RxExtractor {
  readonly model: string;
  readonly baseUrl: string;
  private apiKey: string;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(opts: GeminiRxOptions) {
    if (!opts.apiKey) throw new Error("GeminiRxExtractor needs an API key");
    this.apiKey = opts.apiKey;
    this.model = opts.model ?? GEMINI_DEFAULT_MODEL;
    this.baseUrl = opts.baseUrl ?? GEMINI_BASE_URL;
    this.timeoutMs = opts.timeoutMs ?? RX_DEFAULT_TIMEOUT_MS;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  async extract(image: RxImage): Promise<RxResult> {
    const req = buildGeminiRequest(this.model, image, this.baseUrl);
    // Key in a header, never in the URL, so it cannot end up in logs or error messages.
    const data = await postJson(this.fetchImpl, req.url, { "x-goog-api-key": this.apiKey }, req.body, this.timeoutMs, "Gemini");
    return parseGeminiReply(data);
  }
}
