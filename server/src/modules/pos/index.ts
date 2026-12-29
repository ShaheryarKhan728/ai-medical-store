import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import {
  createSale, getPosSettings, getSale, khataLedger, khataOutstanding, khataReminder, listSales,
  khataPaymentInput, posSettingsInput, recordKhataPayment, updatePosSettings, type SaleInput,
} from "./service.js";

const dateQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
const idParam = z.object({ id: z.coerce.number().int().positive() });
const customerParam = z.object({ customerId: z.coerce.number().int().positive() });

/** Module 'pos' (M3): counter sales, receipts, khata ledger and reminders. Mounted under /api/pos. */
export const plugin: FastifyPluginAsync<{ ctx: AppContext }> = async (app, { ctx }) => {
  app.post("/sales", async (req, reply) => {
    const out = createSale(ctx, req.body as SaleInput);
    return reply.status(201).send(out);
  });

  app.get("/sales", async (req) => listSales(ctx, dateQuery.parse(req.query).date));

  app.get("/sales/:id", async (req) => getSale(ctx, idParam.parse(req.params).id));

  app.get("/khata", async () => khataOutstanding(ctx));

  app.get("/khata/:customerId", async (req) => khataLedger(ctx, customerParam.parse(req.params).customerId));

  app.post("/khata/:customerId/payments", async (req, reply) => {
    const out = recordKhataPayment(ctx, customerParam.parse(req.params).customerId, req.body as z.input<typeof khataPaymentInput>);
    return reply.status(201).send(out);
  });

  app.get("/khata/:customerId/reminder", async (req) => khataReminder(ctx, customerParam.parse(req.params).customerId));

  app.get("/settings", async () => getPosSettings(ctx));

  app.patch("/settings", async (req) => updatePosSettings(ctx, req.body as z.input<typeof posSettingsInput>));
};
