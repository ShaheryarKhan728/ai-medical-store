/**
 * Optional site password for a public demo URL (there's no staff login yet; see docs/BACKLOG.md).
 * When ACCESS_PASSWORD is set, every request needs HTTP Basic auth with that password (any user
 * name), except the routes machines call: health check, the WhatsApp webhook, and the POS push API
 * (which has its own API key).
 */
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";

const OPEN = [/^\/api\/health$/, /^\/api\/whatsapp\/webhook(\?|$)/, /^\/api\/integrations\/push\//];

export function registerAccessPassword(app: FastifyInstance, password = process.env.ACCESS_PASSWORD): boolean {
  if (!password) return false;
  const want = Buffer.from(password);
  app.addHook("onRequest", async (req, reply) => {
    if (OPEN.some((r) => r.test(req.url))) return;
    const h = req.headers.authorization ?? "";
    const given = h.startsWith("Basic ") ? Buffer.from(h.slice(6), "base64").toString().split(":").slice(1).join(":") : "";
    const ok = given.length === want.length && timingSafeEqual(Buffer.from(given), want);
    if (!ok) {
      return reply.status(401).header("www-authenticate", 'Basic realm="AI Medical Store", charset="UTF-8"').send({ error: "password required" });
    }
  });
  return true;
}
