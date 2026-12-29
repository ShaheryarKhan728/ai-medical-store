import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { badRequest } from "../../lib/errors.js";
import {
  batchAction, createMedicine, createSupplier, expiryRadar, findSubstitutes, getMedicineDetail, importCsv, listSuppliers,
  receivePurchase, reorderList, reorderWhatsApp, searchMedicines, updateMedicine,
  type MedicineInput, type MedicinePatch, type PurchaseInput,
} from "./service.js";

const idParam = z.object({ id: z.coerce.number().int().positive() });
const boolish = z.union([z.boolean(), z.enum(["1", "0", "true", "false"]).transform((v) => v === "1" || v === "true")]);

/** Module 'inventory' — routes are mounted under /api/inventory. */
export const plugin: FastifyPluginAsync<{ ctx: AppContext }> = async (app, { ctx }) => {
  // CSV import accepts raw text/csv (and text/plain, which Fastify parses already).
  app.addContentTypeParser(["text/csv", "application/csv"], { parseAs: "string" }, (_req, body, done) => done(null, body));

  app.get("/medicines", async (req) => {
    const q = z.object({ q: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(20) }).parse(req.query);
    return searchMedicines(ctx, q.q ?? "", q.limit);
  });

  app.post("/medicines", async (req, reply) => reply.status(201).send(createMedicine(ctx, req.body as MedicineInput)));

  app.get("/medicines/:id", async (req) => getMedicineDetail(ctx, idParam.parse(req.params).id));

  app.patch("/medicines/:id", async (req) => updateMedicine(ctx, idParam.parse(req.params).id, req.body as MedicinePatch));

  app.get("/medicines/:id/substitutes", async (req) => {
    const { id } = idParam.parse(req.params);
    getMedicineDetail(ctx, id); // 404 for unknown medicine
    return findSubstitutes(ctx, id);
  });

  app.get("/suppliers", async () => listSuppliers(ctx));
  app.post("/suppliers", async (req, reply) => reply.status(201).send(createSupplier(ctx, req.body as { name: string; phone?: string })));

  app.post("/purchases", async (req, reply) => reply.status(201).send(receivePurchase(ctx, req.body as PurchaseInput)));

  app.post("/import", async (req) => {
    const { supplierId } = z.object({ supplierId: z.coerce.number().int().positive().optional() }).parse(req.query);
    let csv: unknown = req.body;
    if (csv && typeof csv === "object" && "csv" in csv) csv = (csv as { csv: unknown }).csv; // JSON {csv: "..."}
    if (typeof csv !== "string" || !csv.trim()) throw badRequest("send the CSV as a text/csv body or JSON {csv}");
    return importCsv(ctx, csv, { supplierId });
  });

  app.get("/expiry", async (req) => {
    const { within } = z.object({ within: z.coerce.number().int().min(0).max(730).default(90) }).parse(req.query);
    return expiryRadar(ctx, within);
  });

  app.post("/batches/:id/action", async (req) => {
    const { id } = idParam.parse(req.params);
    const { action } = z.object({ action: z.enum(["return", "write_off"]) }).parse(req.body);
    return batchAction(ctx, id, action);
  });

  app.get("/reorder", async () => reorderList(ctx));

  app.get("/reorder/whatsapp", async (req) => {
    const q = z.object({ supplierId: z.coerce.number().int().positive(), all: boolish.optional() }).parse(req.query);
    return reorderWhatsApp(ctx, q.supplierId, { all: q.all });
  });
};
