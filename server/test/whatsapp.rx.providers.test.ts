import { describe, expect, it } from "vitest";
import { makeTestApp } from "./helpers.js";
import {
  GEMINI_DEFAULT_MODEL, GENERIC_OCR_PROMPT, GLM_OCR_PROMPT, GeminiRxExtractor, OcrRxExtractor, OpenSourceRxExtractor, RxExtractionError,
  buildGeminiRequest, describeRxConfig, parseGeminiReply, rxExtractorFromEnv, rxExtractorFromSpec,
} from "../src/modules/whatsapp/rx.js";

// No real network: every extractor gets a fake fetch.
const IMG = { base64: "iVBORw0KGgo=", mediaType: "image/png" as const };
function fakeFetch(reply: { status?: number; body?: unknown; throws?: Error }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (reply.throws) throw reply.throws;
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const goodOutput = {
  is_prescription: true,
  lines: [{ name: "Augmentin", strength: "625mg", dosage: "1+0+1", duration_days: 5, qty_units: null, legible: true }],
  notes: null,
};
const gem = (text: string, finishReason = "STOP", extra: Record<string, unknown> = {}) =>
  ({ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason }], ...extra });
const chat = (content: string | null, finish = "stop") => ({ choices: [{ message: { content }, finish_reason: finish }] });

describe("GeminiRxExtractor (native REST, fake fetch)", () => {
  it("builds the generateContent request: key in header, inline image, JSON schema output", async () => {
    const { f, calls } = fakeFetch({ body: gem(JSON.stringify(goodOutput)) });
    const out = await new GeminiRxExtractor({ apiKey: "test-key", fetch: f }).extract(IMG);
    expect(out.lines).toEqual([{ name: "Augmentin", strength: "625mg", dosage: "1+0+1", durationDays: 5, qty: undefined }]);
    expect(calls[0]!.url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_DEFAULT_MODEL}:generateContent`);
    expect(calls[0]!.url).not.toContain("test-key");
    expect((calls[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("test-key");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.contents[0].role).toBe("user");
    expect(body.contents[0].parts[0]).toEqual({ inline_data: { mime_type: "image/png", data: IMG.base64 } });
    expect(typeof body.contents[0].parts[1].text).toBe("string");
    expect(body.systemInstruction.parts[0].text).toMatch(/pharmacist checks every line/);
    expect(body.generationConfig).toMatchObject({ temperature: 0, responseMimeType: "application/json" });
    expect(body.generationConfig.responseJsonSchema.properties.lines).toBeDefined();
    expect(body.generationConfig.responseJsonSchema.$schema).toBeUndefined();
  });

  it("model is configurable", () => {
    expect(buildGeminiRequest("gemini-3-flash", IMG).url).toMatch(/models\/gemini-3-flash:generateContent$/);
  });

  it("skips thought parts and joins text parts", () => {
    const json = JSON.stringify(goodOutput);
    const r = parseGeminiReply({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "thinking...", thought: true }, { text: json.slice(0, 20) }, { text: json.slice(20) }] } }] });
    expect(r.lines[0]!.name).toBe("Augmentin");
  });

  it("blocked prompts and SAFETY are refusals, MAX_TOKENS is incomplete, bad JSON is incomplete", () => {
    const reason = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as RxExtractionError).reason; } return "ok"; };
    expect(reason(() => parseGeminiReply({ promptFeedback: { blockReason: "SAFETY" } }))).toBe("refusal");
    expect(reason(() => parseGeminiReply(gem("", "SAFETY")))).toBe("refusal");
    expect(reason(() => parseGeminiReply(gem("{\"is_pre", "MAX_TOKENS")))).toBe("incomplete");
    expect(reason(() => parseGeminiReply(gem("{\"lines\": 3}")))).toBe("incomplete");
    expect(reason(() => parseGeminiReply({ candidates: [] }))).toBe("no_output");
    expect(reason(() => parseGeminiReply(gem("   ")))).toBe("no_output");
    expect(reason(() => parseGeminiReply("nonsense"))).toBe("api");
  });

  it("HTTP errors and network failures are api errors and never echo the key", async () => {
    const e1 = await new GeminiRxExtractor({ apiKey: "secret-k", fetch: fakeFetch({ status: 429, body: { error: { message: "quota" } } }).f }).extract(IMG).catch((e) => e);
    expect(e1).toMatchObject({ reason: "api" });
    expect(e1.message).toMatch(/429/);
    expect(e1.message).not.toContain("secret-k");
    const e2 = await new GeminiRxExtractor({ apiKey: "secret-k", fetch: fakeFetch({ throws: new TypeError("fetch failed") }).f }).extract(IMG).catch((e) => e);
    expect(e2).toMatchObject({ reason: "api" });
    expect(e2.message).not.toContain("secret-k");
  });
});

describe("OcrRxExtractor (two-stage, fake fetch)", () => {
  const transcript = "Dr. Ahmed\nMBBS\nRx\n1. Tab. Augmentin 625mg 1+0+1 x 5 days\n2. Tab Panadol 500mg TDS";

  it("GLM-OCR gets 'Text Recognition:' with no response_format, and the transcript is parsed", async () => {
    const { f, calls } = fakeFetch({ body: chat(transcript) });
    const x = new OcrRxExtractor({ baseUrl: "http://localhost:11434/v1", fetch: f });
    expect(x.model).toBe("glm-ocr:q8_0");
    const out = await x.extract(IMG);
    expect(out.lines).toEqual([
      { name: "Augmentin", strength: "625mg", dosage: "1+0+1", durationDays: 5 },
      { name: "Panadol", strength: "500mg", dosage: "TDS" },
    ]);
    expect(out.notes).toContain("OCR transcript (check against the photo): Dr. Ahmed");
    expect(calls[0]!.url).toBe("http://localhost:11434/v1/chat/completions");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.response_format).toBeUndefined();
    expect(body.model).toBe("glm-ocr:q8_0");
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].content[1]).toEqual({ type: "text", text: GLM_OCR_PROMPT });
    expect(body.messages[0].content[0].image_url.url).toBe(`data:image/png;base64,${IMG.base64}`);
  });

  it("other OCR models get the generic transcribe prompt; RX_OCR_PROMPT overrides it", async () => {
    const a = fakeFetch({ body: chat(transcript) });
    await new OcrRxExtractor({ model: "paddleocr-vl", fetch: a.f }).extract(IMG);
    expect(JSON.parse(String(a.calls[0]!.init.body)).messages[0].content[1].text).toBe(GENERIC_OCR_PROMPT);
    const b = fakeFetch({ body: chat(transcript) });
    await new OcrRxExtractor({ model: "paddleocr-vl", prompt: "OCR:", fetch: b.f }).extract(IMG);
    expect(JSON.parse(String(b.calls[0]!.init.body)).messages[0].content[1].text).toBe("OCR:");
  });

  it("cut-off transcripts still give lines with a warning; empty and failing replies are errors", async () => {
    const cut = await new OcrRxExtractor({ fetch: fakeFetch({ body: chat("Tab Panadol 500mg TDS\nTab Aug", "length") }).f }).extract(IMG);
    expect(cut.lines[0]!.name).toBe("Panadol");
    expect(cut.notes).toMatch(/^Transcript was cut off/);
    await expect(new OcrRxExtractor({ fetch: fakeFetch({ body: chat("") }).f }).extract(IMG)).rejects.toMatchObject({ reason: "no_output" });
    await expect(new OcrRxExtractor({ fetch: fakeFetch({ status: 502, body: {} }).f }).extract(IMG)).rejects.toMatchObject({ reason: "api" });
  });

  it("end to end: OCR lines still wait for the pharmacist on every line", async () => {
    const { app, ctx } = await makeTestApp();
    ctx.rx = new OcrRxExtractor({ fetch: fakeFetch({ body: chat(transcript) }).f });
    await app.inject({ method: "POST", url: "/api/whatsapp/simulate", payload: { from: "+923001234567", imageBase64: IMG.base64, mediaType: "image/png" } });
    const o = (await app.inject({ method: "GET", url: "/api/whatsapp/orders/1" })).json();
    expect(o.status).toBe("needs_review");
    expect(o.lines.map((l: { brandName: string; approved: boolean }) => [l.brandName, l.approved])).toEqual([["Augmentin 625", false], ["Panadol", false]]);
    expect(o.ai.notes).toContain("OCR transcript");
    expect((await app.inject({ method: "POST", url: "/api/whatsapp/orders/1/approve", payload: { pharmacistId: 2 } })).statusCode).toBe(409);
  });
});

describe("rx config from env", () => {
  it("defaults: nothing → none; RX_MODEL_URL alone → ocr + glm-ocr:q8_0", () => {
    expect(describeRxConfig({})).toEqual({ provider: "none", model: null, url: null, testingOnly: false, warnings: [] });
    expect(describeRxConfig({ RX_MODEL_URL: "http://localhost:11434/v1" })).toEqual({
      provider: "ocr", model: "glm-ocr:q8_0", url: "localhost:11434", testingOnly: false, warnings: [],
    });
  });

  it("openai_compat keeps Qwen2.5-VL as its default; the key never appears", () => {
    const env = { RX_PROVIDER: "openai_compat", RX_MODEL_URL: "http://gpu:8000/v1?token=abc", RX_MODEL_API_KEY: "sekret" };
    const d = describeRxConfig(env);
    expect(d).toMatchObject({ provider: "openai_compat", model: "qwen2.5vl:7b", url: "gpu:8000", testingOnly: false });
    expect(JSON.stringify(d)).not.toMatch(/sekret|abc/);
    expect(rxExtractorFromEnv(env)).toBeInstanceOf(OpenSourceRxExtractor);
  });

  it("gemini: needs RX_PROVIDER=gemini and a key, is marked testing-only with a warning", () => {
    expect(rxExtractorFromEnv({ GEMINI_API_KEY: "k" })).toBeUndefined();
    expect(describeRxConfig({ GEMINI_API_KEY: "k" }).warnings[0]).toMatch(/ignored/);
    const off = describeRxConfig({ RX_PROVIDER: "gemini" });
    expect(off.provider).toBe("none");
    expect(off.warnings[0]).toMatch(/GEMINI_API_KEY is not set/);
    const env = { RX_PROVIDER: "gemini", GEMINI_API_KEY: "AIza-secret", RX_MODEL: "gemini-2.5-flash-lite" };
    const d = describeRxConfig(env);
    expect(d).toMatchObject({ provider: "gemini", model: "gemini-2.5-flash-lite", url: "generativelanguage.googleapis.com", testingOnly: true });
    expect(d.warnings.join(" ")).toMatch(/TESTING with non-patient images only/);
    expect(JSON.stringify(d)).not.toContain("AIza-secret");
    expect(rxExtractorFromEnv(env)).toBeInstanceOf(GeminiRxExtractor);
  });

  it("Gemini through openai_compat is also testing-only; unknown providers and bad URLs turn reading off", () => {
    const d = describeRxConfig({ RX_PROVIDER: "openai_compat", RX_MODEL_URL: "https://generativelanguage.googleapis.com/v1beta/openai", RX_MODEL: "gemini-2.5-flash" });
    expect(d.testingOnly).toBe(true);
    expect(describeRxConfig({ RX_PROVIDER: "claude" })).toMatchObject({ provider: "none" });
    expect(describeRxConfig({ RX_PROVIDER: "claude" }).warnings[0]).toMatch(/Unknown RX_PROVIDER/);
    expect(describeRxConfig({ RX_MODEL_URL: "not a url" })).toMatchObject({ provider: "none" });
    expect(describeRxConfig({ RX_PROVIDER: "ocr" })).toMatchObject({ provider: "ocr", url: "localhost:11434" });
    expect(describeRxConfig({ RX_PROVIDER: "none", RX_MODEL_URL: "http://x/v1" })).toMatchObject({ provider: "none" });
  });

  it("RX_OCR_PROMPT and RX_TIMEOUT_MS are passed through; spec builds extractors", () => {
    const x = rxExtractorFromEnv({ RX_MODEL_URL: "http://localhost:8000/v1", RX_MODEL: "paddleocr-vl", RX_OCR_PROMPT: "OCR:", RX_TIMEOUT_MS: "5000" }) as OcrRxExtractor;
    expect(x.prompt).toBe("OCR:");
    expect(rxExtractorFromSpec({ provider: "none" })).toBeUndefined();
    expect(() => rxExtractorFromSpec({ provider: "gemini" })).toThrow();
  });

  it("GET /api/whatsapp/rx/config returns the description from the context", async () => {
    const { app, ctx } = await makeTestApp();
    expect((await app.inject({ method: "GET", url: "/api/whatsapp/rx/config" })).json()).toEqual({
      provider: "none", model: null, url: null, testingOnly: false, warnings: [],
    });
    ctx.rxConfig = describeRxConfig({ RX_PROVIDER: "gemini", GEMINI_API_KEY: "AIza-secret" });
    const res = await app.inject({ method: "GET", url: "/api/whatsapp/rx/config" });
    expect(res.json()).toMatchObject({ provider: "gemini", testingOnly: true });
    expect(res.body).not.toContain("AIza-secret");
  });
});
