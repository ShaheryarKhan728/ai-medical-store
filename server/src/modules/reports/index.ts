import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { reportSummary } from "./service.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();

/** Owner reports, mounted under /api/reports. */
export const plugin: FastifyPluginAsync<{ ctx: AppContext }> = async (app, { ctx }) => {
  app.get("/summary", async (req) => {
    const q = z.object({ from: date, to: date }).parse(req.query);
    return reportSummary(ctx, q.from, q.to);
  });
};
