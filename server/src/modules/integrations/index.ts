import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { badRequest } from "../../lib/errors.js";
import { IMPORT_KINDS, type ImportKind } from "./profiles.js";
import {
  createSource, ensureIntegrationIndexes, getPosMode, getSource, importCsvFor, listRuns, listSources, listUnmatched,
  previewCsv, pushRecords, resolveUnmatched, rotateApiKey, setPosMode, updateSource,
  type posModeInput, type resolveInput, type sourceInput, type sourcePatch,
} from "./service.js";

const idParam = z.object({ id: z.coerce.number().int().positive() });
const kindParam = z.object({ id: z.coerce.number().int().positive(), kind: z.enum(IMPORT_KINDS) });
const flag = z.union([z.literal("1"), z.literal("true"), z.literal("0"), z.literal("false")]).optional()
  .transform((x) => x === "1" || x === "true");
const importQuery = z.object({ full: flag });

/** CSV from a text/csv or text/plain body, or JSON {csv}. */
function csvBody(req: FastifyRequest): string {
  let csv: unknown = req.body;
  if (csv && typeof csv === "object" && "csv" in csv) csv = (csv as { csv: unknown }).csv;
  if (typeof csv !== "string" || !csv.trim()) throw badRequest("send the export as a text/csv body or JSON {csv}; export as CSV from your POS (XLSX is not supported)");
  return csv;
}

/**
 * Module 'integrations' (M6): keep an existing POS (PharNix, KarobarPlus, SellyPOS, generic CSV) and
 * still get refills + expiry radar. Mounted under /api/integrations.
 */
export const plugin: FastifyPluginAsync<{ ctx: AppContext }> = async (app, { ctx }) => {
  ensureIntegrationIndexes(ctx.db);
  app.addContentTypeParser(["text/csv", "application/csv"], { parseAs: "string" }, (_req, body, done) => done(null, body));

  app.get("/mode", async () => ({ posMode: getPosMode(ctx) }));
  app.patch("/mode", async (req) => setPosMode(ctx, req.body as z.input<typeof posModeInput>));

  app.post("/sources", async (req, reply) => reply.status(201).send(createSource(ctx, req.body as z.input<typeof sourceInput>)));
  app.get("/sources", async () => listSources(ctx));
  app.get("/sources/:id", async (req) => getSource(ctx, idParam.parse(req.params).id));
  app.patch("/sources/:id", async (req) => updateSource(ctx, idParam.parse(req.params).id, req.body as z.input<typeof sourcePatch>));
  app.post("/sources/:id/rotate-key", async (req) => rotateApiKey(ctx, idParam.parse(req.params).id));

  app.post("/sources/:id/import/:kind", async (req) => {
    const { id, kind } = kindParam.parse(req.params);
    return importCsvFor(ctx, id, kind, csvBody(req), { full: importQuery.parse(req.query).full });
  });
  app.post("/sources/:id/preview/:kind", async (req) => {
    const { id, kind } = kindParam.parse(req.params);
    return previewCsv(ctx, id, kind, csvBody(req));
  });
  app.get("/sources/:id/runs", async (req) => listRuns(ctx, idParam.parse(req.params).id));

  app.get("/unmatched", async (req) => {
    const q = z.object({ resolved: flag, sourceId: z.coerce.number().int().positive().optional() }).parse(req.query);
    return listUnmatched(ctx, { resolved: q.resolved, sourceId: q.sourceId });
  });
  app.post("/unmatched/:id/resolve", async (req) => resolveUnmatched(ctx, idParam.parse(req.params).id, req.body as z.input<typeof resolveInput>));

  app.post("/push/:kind", async (req) => {
    const { kind } = z.object({ kind: z.enum(IMPORT_KINDS) }).parse(req.params) as { kind: ImportKind };
    const key = req.headers["x-api-key"];
    return pushRecords(ctx, Array.isArray(key) ? key[0] : key, kind, req.body, { full: importQuery.parse(req.query).full });
  });
};
