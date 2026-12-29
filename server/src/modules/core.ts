import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { normalizePKPhone } from "../lib/phone.js";
import { badRequest, notFound } from "../lib/errors.js";

/** Store settings, customers and consent: shared by every module. */
export const customerInput = z.object({
  name: z.string().min(1),
  phone: z.string(),
  language: z.enum(["roman_ur", "ur", "en"]).default("roman_ur"),
  address: z.string().optional(),
  refillConsent: z.boolean().optional(),
});

export function upsertCustomer(ctx: AppContext, input: z.input<typeof customerInput>): { id: number } {
  const c = customerInput.parse(input);
  const phone = normalizePKPhone(c.phone);
  if (!phone) throw badRequest(`invalid Pakistani mobile number: ${c.phone}`);
  const existing = ctx.db.prepare("SELECT id FROM customer WHERE phone = ?").get(phone) as { id: number } | undefined;
  let id: number;
  if (existing) {
    ctx.db.prepare("UPDATE customer SET name = ?, language = ?, address = COALESCE(?, address) WHERE id = ?")
      .run(c.name, c.language, c.address ?? null, existing.id);
    id = existing.id;
  } else {
    id = Number(ctx.db.prepare("INSERT INTO customer (name, phone, language, address) VALUES (?,?,?,?)")
      .run(c.name, phone, c.language, c.address ?? null).lastInsertRowid);
  }
  if (c.refillConsent !== undefined) recordConsent(ctx, id, "refill_reminders", c.refillConsent, "counter");
  return { id };
}

export type ConsentPurpose = "refill_reminders" | "khata_reminders" | "marketing";

export function recordConsent(ctx: AppContext, customerId: number, purpose: ConsentPurpose, granted: boolean, source: string): void {
  ctx.db.prepare("INSERT INTO consent_event (customer_id, purpose, granted, source, created_at) VALUES (?,?,?,?,?)")
    .run(customerId, purpose, granted ? 1 : 0, source, ctx.now().toISOString());
}

/** Latest consent decision; default is no consent. */
export function hasConsent(ctx: AppContext, customerId: number, purpose: ConsentPurpose): boolean {
  const row = ctx.db.prepare(
    "SELECT granted FROM consent_event WHERE customer_id = ? AND purpose = ? ORDER BY id DESC LIMIT 1",
  ).get(customerId, purpose) as { granted: number } | undefined;
  return row?.granted === 1;
}

export function findCustomerByPhone(ctx: AppContext, phone: string) {
  const p = normalizePKPhone(phone);
  if (!p) return undefined;
  return ctx.db.prepare("SELECT * FROM customer WHERE phone = ?").get(p) as
    | { id: number; name: string; phone: string; language: "roman_ur" | "ur" | "en"; address: string | null }
    | undefined;
}

/**
 * Phones are stored E.164, but the counter types them the local way ("0300-1234567", "0300 123").
 * Turn a typed number (or the start of one) into the stored form for a LIKE search; non-numbers pass through.
 */
export function phoneSearchTerm(q: string): string {
  const full = normalizePKPhone(q);
  if (full) return full;
  const digits = q.replace(/\D/g, "");
  if (digits.length < 3 || /[a-z]/i.test(q)) return q;
  if (digits.startsWith("00")) return digits.slice(2);
  if (digits.startsWith("0")) return "+92" + digits.slice(1);
  return digits;
}

export const plugin: FastifyPluginAsync<{ ctx: AppContext }> = async (app, { ctx }) => {
  app.get("/store", async () => ctx.db.prepare("SELECT * FROM store WHERE id = 1").get() ?? null);

  app.get("/staff", async () => ctx.db.prepare("SELECT id, name, phone, role FROM staff ORDER BY id").all());

  app.get("/customers", async (req) => {
    const q = (req.query as { q?: string }).q;
    if (q) {
      const phone = phoneSearchTerm(q);
      return ctx.db.prepare("SELECT * FROM customer WHERE name LIKE ? OR phone LIKE ? ORDER BY name LIMIT 50").all(`%${q}%`, `%${phone}%`);
    }
    return ctx.db.prepare("SELECT * FROM customer ORDER BY name LIMIT 200").all();
  });

  app.post("/customers", async (req, reply) => {
    const out = upsertCustomer(ctx, req.body as z.input<typeof customerInput>);
    return reply.status(201).send(out);
  });

  app.get("/customers/:id", async (req) => {
    const id = Number((req.params as { id: string }).id);
    const c = ctx.db.prepare("SELECT * FROM customer WHERE id = ?").get(id);
    if (!c) throw notFound("customer");
    return { ...c, refillConsent: hasConsent(ctx, id, "refill_reminders") };
  });

  app.post("/customers/:id/consent", async (req) => {
    const id = Number((req.params as { id: string }).id);
    const body = z.object({ purpose: z.enum(["refill_reminders", "khata_reminders", "marketing"]), granted: z.boolean() }).parse(req.body);
    recordConsent(ctx, id, body.purpose, body.granted, "dashboard");
    return { ok: true };
  });
};
