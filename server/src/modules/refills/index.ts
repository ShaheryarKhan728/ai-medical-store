import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { notFound } from "../../lib/errors.js";
import {
  buildReminders, createPlan, getPlan, getRefillSettings, getReminder, getToday, listPlans, markSent, sendAll, sendReminder,
  updatePlan, updateRefillSettings,
} from "./service.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD")
  .refine((d) => !Number.isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().startsWith(d), "invalid date");
const dateQuery = z.object({ date: isoDate.optional() });
const idParam = z.object({ id: z.coerce.number().int().positive() });

const planBody = z.object({
  customerId: z.number().int().positive(),
  medicineId: z.number().int().positive(),
  qtyUnits: z.number().int().positive(),
  dosePerDay: z.number().positive(),
  purchaseDate: isoDate.optional(),
  conditionTag: z.string().trim().min(1).max(40).optional(),
  saleId: z.number().int().positive().optional(),
});

const planPatch = z.object({
  active: z.boolean().optional(),
  dosePerDay: z.number().positive().optional(),
  conditionTag: z.string().trim().min(1).max(40).nullable().optional(),
});

/** Module 'refills' — routes are mounted under /api/refills. */
export const plugin: FastifyPluginAsync<{ ctx: AppContext }> = async (app, { ctx }) => {
  app.post("/plans", async (req, reply) => reply.status(201).send(createPlan(ctx, planBody.parse(req.body))));

  app.get("/plans", async (req) => {
    const q = z.object({ customerId: z.coerce.number().int().positive().optional() }).parse(req.query);
    return listPlans(ctx, { customerId: q.customerId });
  });

  app.get("/plans/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const plan = getPlan(ctx, id);
    if (!plan) throw notFound(`refill plan ${id}`);
    return plan;
  });

  app.patch("/plans/:id", async (req) => updatePlan(ctx, idParam.parse(req.params).id, planPatch.parse(req.body ?? {})));

  app.post("/run", async (req) => buildReminders(ctx, dateQuery.parse(req.query).date));

  app.get("/today", async (req) => getToday(ctx, dateQuery.parse(req.query).date));

  app.get("/reminders/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const r = getReminder(ctx, id);
    if (!r) throw notFound(`reminder ${id}`);
    return r;
  });

  app.post("/reminders/:id/sent", async (req) => markSent(ctx, idParam.parse(req.params).id));

  app.post("/reminders/:id/send", async (req) => sendReminder(ctx, idParam.parse(req.params).id));

  app.get("/settings", async () => getRefillSettings(ctx));

  app.patch("/settings", async (req) =>
    updateRefillSettings(ctx, z.object({ reminderNamesMedicine: z.boolean().optional() }).strict().parse(req.body ?? {})));

  app.post("/send-all", async (req) => sendAll(ctx, dateQuery.parse(req.query).date));
};
