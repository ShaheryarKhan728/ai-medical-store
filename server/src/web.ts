/**
 * Production: serve the built dashboard (web/dist) from the API server, so one service runs
 * everything (e.g. on Render). Unknown non-API GET routes return index.html (client-side routing).
 * In development Vite serves the dashboard instead and this does nothing.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";

export const WEB_DIST = fileURLToPath(new URL("../../web/dist/", import.meta.url));

export async function registerWeb(app: FastifyInstance, dir = process.env.WEB_DIST ?? WEB_DIST): Promise<boolean> {
  if (!existsSync(dir + "/index.html")) return false;
  await app.register(fastifyStatic, { root: dir, wildcard: false, index: ["index.html"] });
  app.setNotFoundHandler((req, reply) => {
    if (req.method === "GET" && !req.url.startsWith("/api/")) return reply.sendFile("index.html");
    return reply.status(404).send({ error: "not found" });
  });
  return true;
}
