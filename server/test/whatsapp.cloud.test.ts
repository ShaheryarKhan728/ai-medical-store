import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "../src/db/db.js";
import { seed } from "../src/db/seed.js";
import { buildApp } from "../src/app.js";
import type { AppContext } from "../src/context.js";
import { CloudApiAdapter, cloudAdapterFromEnv, parseWebhook, verifyWebhook } from "../src/modules/whatsapp/cloudApi.js";
import { makeTestApp } from "./helpers.js";

function fakeFetch(ok = true) {
  const calls: { url: string; init: { method: string; headers: Record<string, string>; body: string } }[] = [];
  const fn = async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    calls.push({ url, init });
    return { ok, status: ok ? 200 : 400, json: async () => ({ messages: [{ id: `wamid.${calls.length}` }] }), text: async () => "" };
  };
  return { fn, calls };
}

const textHook = (from: string, id: string, body: string, name = "Ali") => ({
  object: "whatsapp_business_account",
  entry: [{ changes: [{ field: "messages", value: {
    messaging_product: "whatsapp",
    contacts: [{ wa_id: from, profile: { name } }],
    messages: [{ from, id, timestamp: "1767000000", type: "text", text: { body } }],
  } }] }],
});

describe("Cloud API adapter", () => {
  it("posts text messages to the Graph API with the bearer token", async () => {
    const f = fakeFetch();
    const a = new CloudApiAdapter({ phoneNumberId: "12345", token: "TOKEN", fetch: f.fn });
    const r = await a.send({ to: "+923001234567", text: "Salam" });
    expect(r).toEqual({ delivered: true, providerId: "wamid.1" });
    expect(f.calls[0]!.url).toBe("https://graph.facebook.com/v21.0/12345/messages");
    expect(f.calls[0]!.init.headers.Authorization).toBe("Bearer TOKEN");
    expect(JSON.parse(f.calls[0]!.init.body)).toEqual({
      messaging_product: "whatsapp", recipient_type: "individual", to: "923001234567", type: "text", text: { preview_url: false, body: "Salam" },
    });
  });

  it("sends interactive reply buttons (max 3, titles ≤ 20 chars)", async () => {
    const f = fakeFetch();
    const a = new CloudApiAdapter({ phoneNumberId: "1", token: "T", fetch: f.fn });
    await a.sendButtons("+923001234567", "Pick one", [
      { id: "a", title: "A very very long button title" }, { id: "b", title: "B" }, { id: "c", title: "C" }, { id: "d", title: "D" },
    ]);
    const body = JSON.parse(f.calls[0]!.init.body);
    expect(body.type).toBe("interactive");
    expect(body.interactive.body.text).toBe("Pick one");
    expect(body.interactive.action.buttons).toHaveLength(3);
    expect(body.interactive.action.buttons[0]).toEqual({ type: "reply", reply: { id: "a", title: "A very very long but" } });
  });

  it("falls back to a click-to-chat link when the API rejects", async () => {
    const a = new CloudApiAdapter({ phoneNumberId: "1", token: "T", fetch: fakeFetch(false).fn });
    const r = await a.send({ to: "+923001234567", text: "hi" });
    expect(r.delivered).toBe(false);
    expect(r.link).toBe("https://wa.me/923001234567?text=hi");
  });

  it("is chosen from env only with token and phone number id", () => {
    expect(cloudAdapterFromEnv({})).toBeUndefined();
    expect(cloudAdapterFromEnv({ WA_TOKEN: "t" })).toBeUndefined();
    expect(cloudAdapterFromEnv({ WA_TOKEN: "t", WA_PHONE_NUMBER_ID: "1" })?.name).toBe("cloud_api");
  });
});

describe("webhook parsing and verification", () => {
  it("verifies the subscription challenge", () => {
    const q = { "hub.mode": "subscribe", "hub.verify_token": "secret", "hub.challenge": "42" };
    expect(verifyWebhook(q, "secret")).toBe("42");
    expect(verifyWebhook(q, "other")).toBeNull();
    expect(verifyWebhook(q, undefined)).toBeNull();
  });

  it("parses text, image, button replies and skips statuses", () => {
    const body = {
      entry: [{ changes: [{ value: {
        contacts: [{ wa_id: "923001234567", profile: { name: "Ahmed" } }],
        messages: [
          { from: "923001234567", id: "m1", type: "text", text: { body: "Panadol 2 patte" } },
          { from: "923001234567", id: "m2", type: "image", image: { id: "media-9", mime_type: "image/jpeg", caption: "nuskha" } },
          { from: "923001234567", id: "m3", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "delivery", title: "Ghar delivery" } } },
          { from: "923001234567", id: "m4", type: "sticker" },
        ],
        statuses: [{ id: "x", status: "delivered" }],
      } }] }],
    };
    expect(parseWebhook(body)).toEqual([
      { from: "+923001234567", providerId: "m1", profileName: "Ahmed", kind: "text", text: "Panadol 2 patte" },
      { from: "+923001234567", providerId: "m2", profileName: "Ahmed", kind: "image", mediaId: "media-9", mediaType: "image/jpeg", text: "nuskha" },
      { from: "+923001234567", providerId: "m3", profileName: "Ahmed", kind: "text", text: "delivery" },
    ]);
    expect(parseWebhook({})).toEqual([]);
    expect(parseWebhook(null)).toEqual([]);
  });
});

describe("webhook endpoints", () => {
  afterEach(() => { delete process.env.WA_VERIFY_TOKEN; });

  it("GET verify echoes the challenge or 403s", async () => {
    process.env.WA_VERIFY_TOKEN = "vt";
    const { app } = await makeTestApp();
    const ok = await app.inject({ method: "GET", url: "/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=abc" });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe("abc");
    const bad = await app.inject({ method: "GET", url: "/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=no&hub.challenge=abc" });
    expect(bad.statusCode).toBe(403);
  });

  it("POST handles messages once (retries are ignored) and names new customers from the profile", async () => {
    const { app, ctx } = await makeTestApp();
    const hook = textHook("923019990000", "wamid.A", "Panadol 2 patte", "Ali Hassan");
    expect((await app.inject({ method: "POST", url: "/api/whatsapp/webhook", payload: hook })).json()).toEqual({ ok: true });
    await app.inject({ method: "POST", url: "/api/whatsapp/webhook", payload: hook });
    expect(ctx.messaging.outbox).toHaveLength(1);
    expect(ctx.messaging.outbox[0]!.text).toContain("Kul raqam: Rs 50");
    expect(ctx.db.prepare("SELECT name FROM customer WHERE phone = '+923019990000'").get()).toEqual({ name: "Ali Hassan" });
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM wa_message WHERE provider_id = 'wamid.A'").get()).toEqual({ n: 1 });
  });

  it("image via webhook: media download stub fails → pharmacist queue", async () => {
    const { app, ctx } = await makeTestApp();
    const body = { entry: [{ changes: [{ value: { messages: [{ from: "923001234567", id: "img1", type: "image", image: { id: "MEDIA1", mime_type: "image/jpeg" } }] } }] }] };
    await app.inject({ method: "POST", url: "/api/whatsapp/webhook", payload: body });
    const o = (await app.inject({ method: "GET", url: "/api/whatsapp/orders/1" })).json();
    expect(o).toMatchObject({ source: "whatsapp_rx", status: "needs_review", rxImageUrl: "wa-media:MEDIA1" });
    expect(o.ai.status).toBe("not_configured");
    ctx.rx = { extract: async () => ({ lines: [] }) };
    await app.inject({ method: "POST", url: "/api/whatsapp/webhook", payload: { entry: [{ changes: [{ value: { messages: [{ from: "923001234567", id: "img2", type: "image", image: { id: "MEDIA2", mime_type: "image/jpeg" } }] } }] }] } });
    const o2 = (await app.inject({ method: "GET", url: "/api/whatsapp/orders/2" })).json();
    expect(o2.ai).toMatchObject({ status: "no_image" });
    expect(o2.ai.error).toMatch(/not implemented/);
  });

  it("with the Cloud API adapter the bill's pickup/delivery choice goes out as reply buttons", async () => {
    const f = fakeFetch();
    const ctx: AppContext = { db: openDb(":memory:"), messaging: new CloudApiAdapter({ phoneNumberId: "1", token: "T", fetch: f.fn }), now: () => new Date("2026-12-29T04:00:00Z") };
    seed(ctx.db);
    const app = await buildApp(ctx);
    await app.inject({ method: "POST", url: "/api/whatsapp/webhook", payload: textHook("923001234567", "w1", "Panadol 2 patte") });
    const bill = JSON.parse(f.calls[0]!.init.body);
    expect(bill.type).toBe("interactive");
    expect(bill.interactive.body.text).toContain("Kul raqam: Rs 50");
    expect(bill.interactive.body.text).not.toContain("1 Ghar delivery");
    expect(bill.interactive.action.buttons.map((b: { reply: { id: string } }) => b.reply.id)).toEqual(["delivery", "pickup"]);
    // Customer taps "Store se pickup": the button id comes back as an interactive reply.
    await app.inject({ method: "POST", url: "/api/whatsapp/webhook", payload: { entry: [{ changes: [{ value: { messages: [
      { from: "923001234567", id: "w2", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "pickup", title: "Store se pickup" } } },
    ] } }] }] } });
    const pay = JSON.parse(f.calls[1]!.init.body);
    expect(pay.interactive.action.buttons.map((b: { reply: { id: string } }) => b.reply.id)).toEqual(["pay_cash", "pay_jazzcash", "pay_easypaisa"]);
    await app.inject({ method: "POST", url: "/api/whatsapp/webhook", payload: { entry: [{ changes: [{ value: { messages: [
      { from: "923001234567", id: "w3", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "pay_cash", title: "Cash on delivery" } } },
    ] } }] }] } });
    const conf = JSON.parse(f.calls[2]!.init.body);
    expect(conf.type).toBe("text");
    expect(conf.text.body).toMatch(/Pickup code: \d{4}/);
    const out = ctx.db.prepare("SELECT provider_id FROM wa_message WHERE direction = 'out' ORDER BY id").all();
    expect(out).toEqual([{ provider_id: "wamid.1" }, { provider_id: "wamid.2" }, { provider_id: "wamid.3" }]);
  });
});
