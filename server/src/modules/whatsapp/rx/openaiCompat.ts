/**
 * `openai_compat` provider: a vision-language model behind an OpenAI-compatible /chat/completions
 * endpoint (Ollama http://localhost:11434/v1, vLLM, llama.cpp server, LM Studio), asked for JSON
 * that matches RxOutputSchema. Suits general VLMs such as Qwen2.5-VL 7B (Apache-2.0).
 *
 * Gemini also has an OpenAI-compatible endpoint, so it can be used through this provider too
 * (see gemini.ts); the free tier is for testing only.
 */
import { RX_JSON_SCHEMA, RxOutputSchema, SYSTEM_PROMPT, USER_PROMPT, extractJson, toRxResult, type RxOutput } from "./schema.js";
import { RxExtractionError, postJson, type RxExtractor, type RxImage, type RxResult } from "./types.js";

/** Default for JSON mode (RX_PROVIDER=openai_compat). The app-wide default is the OCR model, see config.ts. */
export const RX_JSON_DEFAULT_MODEL = "qwen2.5vl:7b";
export const RX_DEFAULT_URL = "http://localhost:11434/v1";
/** Small models on a CPU can take a while per image; the pharmacist reviews afterwards anyway. */
export const RX_DEFAULT_TIMEOUT_MS = 180_000;

export interface OpenSourceRxOptions {
  /** Base URL of an OpenAI-compatible server, e.g. http://localhost:11434/v1 (Ollama). */
  baseUrl?: string;
  model?: string;
  /** Only if the server is behind a key (vLLM --api-key, a reverse proxy, a hosted API). */
  apiKey?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

type ChatReply = { choices?: { message?: { content?: string | null }; finish_reason?: string }[] };

/** One /chat/completions call with an image; returns the reply text and finish reason. */
export async function chatWithImage(
  opts: { baseUrl: string; model: string; apiKey?: string; timeoutMs: number; fetch: typeof fetch },
  image: RxImage,
  prompt: { system?: string; user: string; maxTokens: number; responseFormat?: unknown },
): Promise<{ text: string | null | undefined; finishReason?: string }> {
  const body = {
    model: opts.model,
    temperature: 0,
    max_tokens: prompt.maxTokens,
    ...(prompt.responseFormat ? { response_format: prompt.responseFormat } : {}),
    messages: [
      ...(prompt.system ? [{ role: "system", content: prompt.system }] : []),
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } },
          { type: "text", text: prompt.user },
        ],
      },
    ],
  };
  const headers: Record<string, string> = opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {};
  const data = (await postJson(opts.fetch, `${opts.baseUrl}/chat/completions`, headers, body, opts.timeoutMs, "vision model")) as ChatReply;
  const choice = data.choices?.[0];
  return { text: choice?.message?.content, finishReason: choice?.finish_reason };
}

/** Reads a prescription image with a vision-language model in JSON mode. */
export class OpenSourceRxExtractor implements RxExtractor {
  readonly baseUrl: string;
  readonly model: string;
  private apiKey?: string;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(opts: OpenSourceRxOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? RX_DEFAULT_URL).replace(/\/+$/, "");
    this.model = opts.model ?? RX_JSON_DEFAULT_MODEL;
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? RX_DEFAULT_TIMEOUT_MS;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  async extract(image: RxImage): Promise<RxResult> {
    const { text, finishReason } = await chatWithImage(
      { baseUrl: this.baseUrl, model: this.model, apiKey: this.apiKey, timeoutMs: this.timeoutMs, fetch: this.fetchImpl },
      image,
      {
        system: SYSTEM_PROMPT + "\n\nReply with one JSON object only, matching the schema.",
        user: USER_PROMPT,
        maxTokens: 2000,
        responseFormat: { type: "json_schema", json_schema: { name: "prescription", strict: true, schema: RX_JSON_SCHEMA } },
      },
    );
    if (!text) throw new RxExtractionError("no_output", "empty reply");
    if (finishReason === "length") throw new RxExtractionError("incomplete", "reply cut off (max_tokens)");
    let parsed: RxOutput;
    try {
      parsed = RxOutputSchema.parse(extractJson(text));
    } catch (err) {
      throw new RxExtractionError("incomplete", `could not read structured output: ${(err as Error).message}`);
    }
    return toRxResult(parsed);
  }
}

/** Alias that names the protocol rather than the licence. */
export { OpenSourceRxExtractor as OpenAICompatRxExtractor };
