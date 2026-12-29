/**
 * Prescription (nuskha) reading: shared types. Every extractor only drafts lines: each Rx order goes
 * to the pharmacist queue and nothing is priced or sold until a pharmacist approves each line.
 */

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

/** POST JSON and return the parsed reply; network and HTTP errors become RxExtractionError("api"). */
export async function postJson(
  fetchImpl: typeof fetch, url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, label: string,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new RxExtractionError("api", `${label} unreachable at ${safeHost(url)}: ${(err as Error).message}`);
  }
  if (!res.ok) throw new RxExtractionError("api", `${label} error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  try {
    return await res.json();
  } catch {
    throw new RxExtractionError("api", `${label} returned a non-JSON reply`);
  }
}

/** Host part of a URL only (never paths or query strings, which could carry keys). */
export function safeHost(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).host;
  } catch {
    return "invalid-url";
  }
}
