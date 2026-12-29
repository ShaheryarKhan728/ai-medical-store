import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { HttpError, badRequest } from "../../lib/errors.js";
import { IMPORT_KINDS, listProfiles, type ImportKind } from "./profiles.js";
import { templateCsv, templateWorkbook } from "./files.js";
import {
  createSource, ensureIntegrationIndexes, getPosMode, getSource, importCsvFor, listRuns, listSources, listUnmatched,
  previewCsv, pushRecords, uploadFile, resolveUnmatched, rotateApiKey, setPosMode, updateSource,
  type posModeInput, type resolveInput, type sourceInput, type sourcePatch,
} from "./service.js";

const idParam = z.object({ id: z.coerce.number().int().positive() });
const kindParam = z.object({ id: z.coerce.number().int().positive(), kind: z.enum(IMPORT_KINDS) });
const flag = z.union([z.literal("1"), z.literal("true"), z.literal("0"), z.literal("false")]).optional()
  .transform((x) => x === "1" || x === "true");
const importQuery = z.object({ full: flag });
const uploadQuery = z.object({ full: flag, preview: flag, kind: z.enum(IMPORT_KINDS).optional() });

/** Upload limit for one Excel / CSV file. */
export const UPLOAD_LIMIT_BYTES = 10 * 1024 * 1024;

/** CSV from a text/csv or text/plain body, or JSON {csv}. */
function csvBody(req: FastifyRequest): string {
  let csv: unknown = req.body;
  if (csv && typeof csv === "object" && "csv" in csv) csv = (csv as { csv: unknown }).csv;
  if (typeof csv !== "string" || !csv.trim()) throw badRequest("send CSV as a text/csv body or JSON {csv}; for Excel (.xlsx) files use POST /api/integrations/sources/:id/upload");
  return csv;
}

/**
 * Module 'integrations' (M6): keep an existing POS (PharNix, KarobarPlus, SellyPOS, generic CSV) and
 * still get refills + expiry radar. Mounted under /api/integrations.
 */
export const plugin: FastifyPluginAsync<{ ctx: AppContext }> = async (app, { ctx }) => {
  ensureIntegrationIndexes(ctx.db);
  app.addContentTypeParser(["text/csv", "application/csv"], { parseAs: "string" }, (_req, body, done) => done(null, body));
  await app.register(multipart, { limits: { fileSize: UPLOAD_LIMIT_BYTES, files: 1, fields: 10 } });

  app.get("/profiles", async () => listProfiles());
  app.get("/template.xlsx", async (_req, reply) => {
    const buf = await templateWorkbook();
    return reply
      .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("content-disposition", 'attachment; filename="ai-medical-store-template.xlsx"')
      .send(buf);
  });
  app.get("/template/:file", async (req, reply) => {
    const { file } = z.object({ file: z.string() }).parse(req.params);
    const kind = z.enum(IMPORT_KINDS).parse(file.replace(/\.csv$/i, ""));
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="ai-medical-store-${kind}.csv"`)
      .send(templateCsv(kind));
  });

  /** Multipart upload of one Excel (.xlsx) or CSV file; fields or query: kind?, full?, preview?. */
  app.post("/sources/:id/upload", async (req) => {
    const { id } = idParam.parse(req.params);
    if (!req.isMultipart()) throw badRequest("upload the file as multipart/form-data (field 'file'): Excel .xlsx or CSV");
    const part = await req.file();
    if (!part) throw badRequest("no file in the upload (field 'file')");
    let data: Buffer;
    try {
      data = await part.toBuffer();
    } catch (e) {
      if ((e as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") throw new HttpError(413, "file is larger than 10 MB; split it or upload CSV per sheet");
      throw e;
    }
    const fieldVal = (name: string) => {
      const f = part.fields[name];
      const one = Array.isArray(f) ? f[0] : f;
      return one && "value" in one ? String(one.value) : undefined;
    };
    const q = req.query as Record<string, string | undefined>;
    const opts = uploadQuery.parse({ full: q.full ?? fieldVal("full"), preview: q.preview ?? fieldVal("preview"), kind: q.kind ?? fieldVal("kind") });
    return uploadFile(ctx, id, { fileName: part.filename ?? "", data }, opts);
  });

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
