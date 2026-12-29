import { describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type Anthropic from "@anthropic-ai/sdk";
import { makeTestApp } from "./helpers.js";
import { ClaudeRxExtractor, FakeRxExtractor, RX_MODEL, RxExtractionError, rxExtractorFromEnv, toRxResult, type RxExtractor } from "../src/modules/whatsapp/rx.js";
import { searchMedicines, stockUnits } from "../src/modules/inventory/service.js";

const AHMED = "+923001234567";
const IMG = "iVBORw0KGgo="; // pretend PNG

async function sendRx(app: FastifyInstance, from = AHMED, caption?: string) {
  const res = await app.inject({ method: "POST", url: "/api/whatsapp/simulate", payload: { from, imageBase64: IMG, mediaType: "image/png", text: caption } });
  expect(res.statusCode).toBe(200);
  return res.json().replies as string[];
}
const order = async (app: FastifyInstance, id: number) => (await app.inject({ method: "GET", url: `/api/whatsapp/orders/${id}` })).json();
const post = (app: FastifyInstance, url: string, payload: Record<string, unknown> = {}) => app.inject({ method: "POST", url, payload });

describe("whatsapp: prescription photos", () => {
  it("without an extractor: needs_review order with no lines, pharmacist will check", async () => {
    const { app, ctx } = await makeTestApp();
    const r = await sendRx(app);
    expect(r[0]).toBe("Nuskha mil gaya. Hamare pharmacist isay check karke bill bhejenge.");
    const o = await order(app, 1);
    expect(o).toMatchObject({ source: "whatsapp_rx", status: "needs_review", lines: [], ai: { status: "not_configured" } });
    expect(o.rxImageUrl).toBe(`data:image/png;base64,${IMG}`);
    const msg = ctx.db.prepare("SELECT kind, media_url FROM wa_message WHERE direction = 'in'").get();
    expect(msg).toEqual({ kind: "image", media_url: `data:image/png;base64,${IMG}` });
  });

  it("with the fake extractor: drafts lines, maps to stock, every line waits for the pharmacist", async () => {
    const { app, ctx } = await makeTestApp();
    const fake = new FakeRxExtractor({
      lines: [
        { name: "Norvasc", strength: "5mg", dosage: "1+0+0", durationDays: 30 },
        { name: "Panadol", strength: "500mg", dosage: "TDS", durationDays: 5 },
        { name: "Unknownium", dosage: "BD" },
        { name: "Augmentin", strength: "625mg", qty: 12 },
      ],
      notes: "second line faint",
    });
    ctx.rx = fake;
    const r = await sendRx(app);
    expect(fake.calls).toEqual([{ base64: IMG, mediaType: "image/png" }]);
    expect(r[0]).toMatch(/Humne 4 dawaiyan parhi hain/);
    expect(r[0]).not.toMatch(/Rs/);
    const o = await order(app, 1);
    expect(o.status).toBe("needs_review");
    expect(o.ai).toMatchObject({ status: "ok", notes: "second line faint" });
    expect(o.lines.map((l: { brandName: string | null; qtyUnits: number | null; approved: boolean }) => [l.brandName, l.qtyUnits, l.approved])).toEqual([
      ["Norvasc 5", 30, false], ["Panadol", 15, false], [null, null, false], ["Augmentin 625", 12, false],
    ]);
    expect(o.lines[0].rawText).toBe("Norvasc · 5mg · 1+0+0 · 30 days");
    expect(o.lines[2].state).toBe("unmapped");

    // Every line must be approved (even OTC Panadol) and the unknown one handled.
    expect((await post(app, "/api/whatsapp/orders/1/approve", { pharmacistId: 2 })).statusCode).toBe(409);
    await post(app, `/api/whatsapp/orders/1/lines/${o.lines[2].id}`, { remove: true });
    for (const l of [o.lines[0], o.lines[1]]) await post(app, `/api/whatsapp/orders/1/lines/${l.id}`, { approved: true });
    const blocked = await post(app, "/api/whatsapp/orders/1/approve", { pharmacistId: 2 });
    expect(blocked.json().error).toMatch(/Augmentin 625.*approve the line/);
    await post(app, `/api/whatsapp/orders/1/lines/${o.lines[3].id}`, { approved: true });
    const ok = await post(app, "/api/whatsapp/orders/1/approve", { pharmacistId: 2 });
    expect(ok.statusCode).toBe(200);
    const bill = ok.json().replies[0] as string;
    expect(bill).toContain("• 3 patte × Norvasc 5 — Rs 1,050");
    expect(bill).toContain("• 15 goliyan × Panadol 500mg — Rs 37.5");
    expect(bill).toContain("• 2 patte × Augmentin 625 — Rs 720");
    expect(bill).not.toContain("Unknownium");

    const norvasc = searchMedicines(ctx, "norvasc")[0]!;
    const before = stockUnits(ctx, norvasc.id);
    await app.inject({ method: "POST", url: "/api/whatsapp/simulate", payload: { from: AHMED, text: "pickup" } });
    await app.inject({ method: "POST", url: "/api/whatsapp/simulate", payload: { from: AHMED, text: "easypaisa" } });
    const f = await post(app, "/api/whatsapp/orders/1/fulfil", {});
    expect(f.statusCode).toBe(200);
    expect(stockUnits(ctx, norvasc.id)).toBe(before - 30);
    expect(ctx.db.prepare("SELECT staff_id, payment_method FROM sale").get()).toEqual({ staff_id: 2, payment_method: "easypaisa" });
  });

  it("out-of-stock Rx line gets a same-salt substitute for the pharmacist to confirm, and logs demand", async () => {
    const { app, ctx } = await makeTestApp();
    const norvasc = searchMedicines(ctx, "norvasc")[0]!;
    ctx.db.prepare("UPDATE batch SET qty_units = 0 WHERE medicine_id = ?").run(norvasc.id);
    ctx.rx = new FakeRxExtractor({ lines: [{ name: "Norvasc 5", qty: 30 }] });
    await sendRx(app);
    const o = await order(app, 1);
    expect(o.lines[0]).toMatchObject({ brandName: "Amlopin 5", substituteForBrand: "Norvasc 5", state: "substitute_offered", approved: false });
    expect(ctx.db.prepare("SELECT medicine_id FROM demand_miss").all()).toEqual([{ medicine_id: norvasc.id }]);
  });

  it("extractor failure or refusal → needs_review, error kept for audit", async () => {
    const { app, ctx } = await makeTestApp();
    const failing: RxExtractor = { extract: async () => { throw new RxExtractionError("refusal", "declined"); } };
    ctx.rx = failing;
    const r = await sendRx(app);
    expect(r[0]).toMatch(/pharmacist isay check/);
    const o = await order(app, 1);
    expect(o).toMatchObject({ status: "needs_review", lines: [], ai: { status: "error", reason: "refusal", error: "declined" } });
  });

  it("replies in the language of the caption / previous messages", async () => {
    const { app } = await makeTestApp();
    const r = await sendRx(app, "+923451239876", "my prescription please");
    expect(r[0]).toBe("Prescription received. Our pharmacist will check it and send the bill.");
    const u = await sendRx(app, "+923211112233", "نسخہ");
    expect(u[0]).toMatch(/نسخہ مل گیا/);
  });
});

// ---------------------------------------------------------------- Claude extractor (no network)

type ParseArgs = Record<string, unknown>;
function fakeClient(response: Record<string, unknown> | Error) {
  const calls: ParseArgs[] = [];
  const client = {
    beta: { messages: { parse: async (args: ParseArgs) => { calls.push(args); if (response instanceof Error) throw response; return response; } } },
  } as unknown as Anthropic;
  return { client, calls };
}
const goodOutput = {
  is_prescription: true,
  lines: [{ name: "Norvasc", strength: "5mg", dosage: "1+0+0", duration_days: 30, qty_units: null, legible: true }],
  notes: null,
};

describe("ClaudeRxExtractor", () => {
  it("sends the image with structured output, effort and server-side fallbacks", async () => {
    const { client, calls } = fakeClient({ stop_reason: "end_turn", parsed_output: goodOutput, content: [] });
    const out = await new ClaudeRxExtractor({ client }).extract({ base64: IMG, mediaType: "image/png" });
    expect(out).toEqual({ lines: [{ name: "Norvasc", strength: "5mg", dosage: "1+0+0", durationDays: 30, qty: undefined }], notes: undefined });
    const a = calls[0]!;
    expect(a.model).toBe(RX_MODEL);
    expect(RX_MODEL).toBe("claude-opus-5-6");
    expect(a.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(a.fallbacks).toBe("default");
    expect(a).not.toHaveProperty("thinking");
    const oc = a.output_config as { effort: string; format: { type: string; schema: unknown } };
    expect(oc.effort).toBe("medium");
    expect(oc.format.type).toBe("json_schema");
    const msg = (a.messages as { content: { type: string; source?: unknown }[] }[])[0]!;
    expect(msg.content[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: IMG } });
  });

  it("refusal → RxExtractionError('refusal')", async () => {
    const { client } = fakeClient({ stop_reason: "refusal", stop_details: { type: "refusal", category: null, explanation: "policy" }, parsed_output: null, content: [] });
    await expect(new ClaudeRxExtractor({ client }).extract({ base64: IMG, mediaType: "image/png" }))
      .rejects.toMatchObject({ reason: "refusal" });
  });

  it.each(["max_tokens", "schema_enforcement_failed"])("%s → output discarded", async (stop) => {
    const { client } = fakeClient({ stop_reason: stop, parsed_output: goodOutput, content: [] });
    await expect(new ClaudeRxExtractor({ client }).extract({ base64: IMG, mediaType: "image/png" }))
      .rejects.toMatchObject({ reason: "incomplete" });
  });

  it("empty reply and thrown parse errors become RxExtractionError", async () => {
    const empty = fakeClient({ stop_reason: "end_turn", parsed_output: null, content: [] });
    await expect(new ClaudeRxExtractor({ client: empty.client }).extract({ base64: IMG, mediaType: "image/png" }))
      .rejects.toMatchObject({ reason: "no_output" });
    const thrown = fakeClient(new SyntaxError("Unexpected end of JSON"));
    await expect(new ClaudeRxExtractor({ client: thrown.client }).extract({ base64: IMG, mediaType: "image/png" }))
      .rejects.toBeInstanceOf(RxExtractionError);
  });

  it("toRxResult flags illegible lines and non-prescriptions", () => {
    const r = toRxResult({
      is_prescription: false,
      lines: [{ name: "Glucofage?", strength: null, dosage: null, duration_days: null, qty_units: 10, legible: false }],
      notes: "blurry",
    });
    expect(r.lines[0]).toEqual({ name: "Glucofage?", strength: undefined, dosage: undefined, durationDays: undefined, qty: 10 });
    expect(r.notes).toBe("blurry Image does not look like a prescription. Unsure reading: Glucofage?");
  });

  it("is only enabled when ANTHROPIC_API_KEY is set", () => {
    expect(rxExtractorFromEnv({})).toBeUndefined();
    expect(rxExtractorFromEnv({ ANTHROPIC_API_KEY: "sk-test" })).toBeInstanceOf(ClaudeRxExtractor);
  });
});
