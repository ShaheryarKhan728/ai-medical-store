import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { badRequest } from "../../lib/errors.js";
import { CloudMediaFetcherStub, parseWebhook, verifyWebhook, type MediaFetcher } from "./cloudApi.js";
import { RX_MEDIA_TYPES } from "./rx.js";
import {
  addLine, approveOrder, cancelOrder, editLine, fulfilOrder, getConversation, handleInbound, listConversations, listOrders, orderDetail,
} from "./service.js";

export interface WhatsappPluginOptions {
  ctx: AppContext;
  /** Cloud API media download; defaults to the stub (images go to the pharmacist unread). */
  media?: MediaFetcher;
  /** Defaults to process.env.WA_VERIFY_TOKEN. */
  verifyToken?: string;
}

const id = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw badRequest("invalid id");
  return n;
};

/** Module 'whatsapp' — routes are mounted under /api/whatsapp. */
export const plugin: FastifyPluginAsync<WhatsappPluginOptions> = async (app, opts) => {
  const { ctx } = opts;
  const media = opts.media ?? new CloudMediaFetcherStub();

  // ---- Meta Cloud API webhook
  app.get("/webhook", async (req, reply) => {
    const challenge = verifyWebhook(req.query as Record<string, string>, opts.verifyToken ?? process.env.WA_VERIFY_TOKEN);
    if (challenge === null) return reply.status(403).send({ error: "verification failed" });
    return reply.type("text/plain").send(challenge);
  });

  // TODO: verify X-Hub-Signature-256 with WA_APP_SECRET (needs the raw request body).
  app.post("/webhook", async (req) => {
    for (const msg of parseWebhook(req.body)) {
      try {
        await handleInbound(ctx, msg, { media });
      } catch (err) {
        app.log.error(err, "whatsapp inbound failed");
      }
    }
    return { ok: true }; // always 200 so Meta doesn't retry forever
  });

  // ---- Local simulator
  app.post("/simulate", async (req) => {
    const b = z.object({
      from: z.string().min(1),
      text: z.string().optional(),
      imageBase64: z.string().optional(),
      mediaType: z.enum(RX_MEDIA_TYPES as unknown as [string, ...string[]]).optional(),
      profileName: z.string().optional(),
    }).parse(req.body);
    if (!b.text && !b.imageBase64) throw badRequest("text or imageBase64 is required");
    const from = b.from.startsWith("+") || b.from.startsWith("0") ? b.from : `+${b.from}`;
    if (b.imageBase64) {
      const m = b.imageBase64.match(/^data:([^;]+);base64,(.*)$/s);
      const base64 = m ? m[2]! : b.imageBase64;
      const mediaType = (b.mediaType ?? m?.[1] ?? "image/jpeg") as (typeof RX_MEDIA_TYPES)[number];
      return handleInbound(ctx, { from, kind: "image", text: b.text, image: { base64, mediaType }, profileName: b.profileName })
        .then((r) => ({ replies: r.replies }));
    }
    const r = await handleInbound(ctx, { from, kind: "text", text: b.text, profileName: b.profileName });
    return { replies: r.replies };
  });

  // ---- Prescription reading config (provider, model, host only; never keys)
  app.get("/rx/config", async () => ctx.rxConfig ?? {
    provider: ctx.rx ? "custom" : "none", model: null, url: null, testingOnly: false, warnings: [],
  });

  // ---- Conversations
  app.get("/conversations", async () => listConversations(ctx));
  app.get("/conversations/:phone", async (req) => getConversation(ctx, (req.params as { phone: string }).phone));

  // ---- Orders
  const statuses = z.enum(["draft", "needs_review", "approved", "priced_sent", "confirmed", "fulfilled", "cancelled"]);
  app.get("/orders", async (req) => {
    const q = z.object({ status: statuses.optional() }).parse(req.query);
    return listOrders(ctx, q.status);
  });
  app.get("/orders/:id", async (req) => orderDetail(ctx, id((req.params as { id: string }).id)));

  app.post("/orders/:id/lines", async (req, reply) => {
    const b = z.object({ medicineId: z.number().int(), qtyUnits: z.number().int().positive(), rawText: z.string().optional() }).parse(req.body);
    const out = addLine(ctx, id((req.params as { id: string }).id), b);
    return reply.status(201).send(out);
  });

  app.post("/orders/:id/lines/:lineId", async (req) => {
    const p = req.params as { id: string; lineId: string };
    const b = z.object({
      medicineId: z.number().int().optional(),
      qtyUnits: z.number().int().min(0).optional(),
      approved: z.boolean().optional(),
      remove: z.boolean().optional(),
    }).parse(req.body ?? {});
    return editLine(ctx, id(p.id), id(p.lineId), b);
  });

  app.post("/orders/:id/approve", async (req) => {
    const b = z.object({ pharmacistId: z.number().int() }).parse(req.body);
    return approveOrder(ctx, id((req.params as { id: string }).id), b.pharmacistId);
  });

  app.post("/orders/:id/cancel", async (req) => {
    const b = z.object({ notifyCustomer: z.boolean().default(true) }).parse(req.body ?? {});
    return cancelOrder(ctx, id((req.params as { id: string }).id), b.notifyCustomer);
  });

  app.post("/orders/:id/fulfil", async (req) => {
    const b = z.object({
      paymentMethod: z.enum(["cash", "card", "jazzcash", "easypaisa", "khata"]).optional(),
      pharmacistId: z.number().int().optional(),
      staffId: z.number().int().optional(),
    }).parse(req.body ?? {});
    return fulfilOrder(ctx, id((req.params as { id: string }).id), b);
  });
};
