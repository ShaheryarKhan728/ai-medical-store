/**
 * Choose the prescription reader from env. RX_PROVIDER = none | ocr | openai_compat | gemini.
 *
 * - Nothing set → none (photos go straight to the pharmacist).
 * - RX_MODEL_URL alone → ocr with GLM-OCR (small, CPU-friendly). Set RX_PROVIDER=openai_compat
 *   for a general vision model in JSON mode, e.g. RX_MODEL=qwen2.5vl:7b.
 * - gemini is never chosen implicitly: free-tier data may be used by Google, so it is for testing
 *   with non-patient images only.
 */
import { GeminiRxExtractor, GEMINI_BASE_URL, GEMINI_DEFAULT_MODEL } from "./gemini.js";
import { OcrRxExtractor, RX_OCR_DEFAULT_MODEL } from "./ocrText.js";
import { OpenSourceRxExtractor, RX_DEFAULT_URL, RX_JSON_DEFAULT_MODEL } from "./openaiCompat.js";
import { safeHost, type RxExtractor } from "./types.js";

export const RX_PROVIDERS = ["none", "ocr", "openai_compat", "gemini"] as const;
export type RxProvider = (typeof RX_PROVIDERS)[number];

/** App-wide default model: the OCR model (RX_MODEL_URL alone means ocr). */
export const RX_DEFAULT_MODEL = RX_OCR_DEFAULT_MODEL;

export const GEMINI_TESTING_WARNING =
  "Gemini free tier is for TESTING with non-patient images only. Google may use free-tier data to improve its products; use a paid tier or a self-hosted model for real prescriptions.";

/** One provider, fully specified. Also used by the rx-bench harness. */
export interface RxProviderSpec {
  provider: RxProvider;
  url?: string;
  model?: string;
  apiKey?: string;
  ocrPrompt?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface RxConfigInfo {
  provider: RxProvider;
  model: string | null;
  /** Host only (no path, no key). */
  url: string | null;
  /** True when images may be used by the model vendor (Gemini free tier). */
  testingOnly: boolean;
  warnings: string[];
}

function defaultModel(p: RxProvider): string | undefined {
  return p === "ocr" ? RX_OCR_DEFAULT_MODEL : p === "openai_compat" ? RX_JSON_DEFAULT_MODEL : p === "gemini" ? GEMINI_DEFAULT_MODEL : undefined;
}

const isGeminiHost = (url?: string) => !!safeHost(url)?.startsWith("generativelanguage.googleapis.com");

/** Resolve env into a provider spec plus warnings, without building anything. */
export function resolveRxConfig(env: NodeJS.ProcessEnv = process.env): { spec: RxProviderSpec; warnings: string[] } {
  const warnings: string[] = [];
  const raw = (env.RX_PROVIDER ?? "").trim().toLowerCase();
  const url = env.RX_MODEL_URL?.trim() || undefined;
  const model = env.RX_MODEL?.trim() || undefined;
  const timeoutMs = env.RX_TIMEOUT_MS && Number(env.RX_TIMEOUT_MS) > 0 ? Number(env.RX_TIMEOUT_MS) : undefined;
  let provider: RxProvider;
  if (!raw) provider = url ? "ocr" : "none";
  else if ((RX_PROVIDERS as readonly string[]).includes(raw)) provider = raw as RxProvider;
  else {
    warnings.push(`Unknown RX_PROVIDER "${env.RX_PROVIDER}"; prescription reading is off. Use one of: ${RX_PROVIDERS.join(", ")}.`);
    provider = "none";
  }
  if (provider !== "gemini" && env.GEMINI_API_KEY) warnings.push("GEMINI_API_KEY is set but RX_PROVIDER is not gemini; it is ignored.");

  if (provider === "gemini") {
    if (!env.GEMINI_API_KEY) {
      warnings.push("RX_PROVIDER=gemini but GEMINI_API_KEY is not set; prescription reading is off.");
      return { spec: { provider: "none" }, warnings };
    }
    warnings.push(GEMINI_TESTING_WARNING);
    return { spec: { provider, model: model ?? GEMINI_DEFAULT_MODEL, apiKey: env.GEMINI_API_KEY, url: GEMINI_BASE_URL, timeoutMs }, warnings };
  }
  if (provider === "ocr" || provider === "openai_compat") {
    const finalUrl = url ?? RX_DEFAULT_URL;
    if (!url) warnings.push(`RX_PROVIDER=${provider} without RX_MODEL_URL; using ${RX_DEFAULT_URL} (Ollama).`);
    if (safeHost(finalUrl) === "invalid-url") {
      warnings.push("RX_MODEL_URL is not a valid URL; prescription reading is off.");
      return { spec: { provider: "none" }, warnings };
    }
    if (isGeminiHost(finalUrl)) warnings.push(GEMINI_TESTING_WARNING);
    return {
      spec: {
        provider, url: finalUrl, model: model ?? defaultModel(provider), apiKey: env.RX_MODEL_API_KEY || undefined, timeoutMs,
        ocrPrompt: provider === "ocr" ? env.RX_OCR_PROMPT || undefined : undefined,
      },
      warnings,
    };
  }
  return { spec: { provider: "none" }, warnings };
}

/** Build an extractor from a spec; undefined for `none`. */
export function rxExtractorFromSpec(spec: RxProviderSpec): RxExtractor | undefined {
  switch (spec.provider) {
    case "none":
      return undefined;
    case "ocr":
      return new OcrRxExtractor({ baseUrl: spec.url, model: spec.model, apiKey: spec.apiKey, prompt: spec.ocrPrompt, timeoutMs: spec.timeoutMs, fetch: spec.fetch });
    case "openai_compat":
      return new OpenSourceRxExtractor({ baseUrl: spec.url, model: spec.model, apiKey: spec.apiKey, timeoutMs: spec.timeoutMs, fetch: spec.fetch });
    case "gemini":
      if (!spec.apiKey) throw new Error("gemini provider needs an API key");
      return new GeminiRxExtractor({ apiKey: spec.apiKey, model: spec.model, baseUrl: spec.url, timeoutMs: spec.timeoutMs, fetch: spec.fetch });
  }
}

/** The prescription reader configured by env, or undefined (every photo goes to the pharmacist unread). */
export function rxExtractorFromEnv(env: NodeJS.ProcessEnv = process.env): RxExtractor | undefined {
  return rxExtractorFromSpec(resolveRxConfig(env).spec);
}

/** What is configured, safe to show in the dashboard: no keys, URL reduced to its host. */
export function describeRxConfig(env: NodeJS.ProcessEnv = process.env): RxConfigInfo {
  const { spec, warnings } = resolveRxConfig(env);
  return {
    provider: spec.provider,
    model: spec.model ?? null,
    url: safeHost(spec.url) ?? null,
    testingOnly: spec.provider === "gemini" || isGeminiHost(spec.url),
    warnings,
  };
}
