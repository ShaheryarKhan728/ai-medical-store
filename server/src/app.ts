import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import type { AppContext } from "./context.js";
import { HttpError } from "./lib/errors.js";
import { plugin as inventory } from "./modules/inventory/index.js";
import { plugin as refills } from "./modules/refills/index.js";
import { plugin as pos } from "./modules/pos/index.js";
import { plugin as whatsapp } from "./modules/whatsapp/index.js";
import { plugin as reports } from "./modules/reports/index.js";
import { plugin as core } from "./modules/core.js";
import { plugin as integrations } from "./modules/integrations/index.js";
import { registerAccessPassword } from "./access.js";

export async function buildApp(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test" && !process.env.VITEST });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) return reply.status(400).send({ error: "validation", issues: err.issues });
    if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.status(status).send({ error: (err as Error).message });
  });

  registerAccessPassword(app);
  app.get("/api/health", async () => ({ ok: true, messaging: ctx.messaging.name }));
  await app.register(core, { prefix: "/api", ctx });
  await app.register(inventory, { prefix: "/api/inventory", ctx });
  await app.register(refills, { prefix: "/api/refills", ctx });
  await app.register(pos, { prefix: "/api/pos", ctx });
  await app.register(whatsapp, { prefix: "/api/whatsapp", ctx });
  await app.register(reports, { prefix: "/api/reports", ctx });
  await app.register(integrations, { prefix: "/api/integrations", ctx });
  return app;
}
