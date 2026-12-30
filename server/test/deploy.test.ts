import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { registerAccessPassword } from "../src/access.js";
import { registerWeb } from "../src/web.js";

const basic = (pw: string) => "Basic " + Buffer.from("any:" + pw).toString("base64");

describe("deploy: access password", () => {
  it("needs the password everywhere except health, the WhatsApp webhook and the push API", async () => {
    const app = Fastify();
    registerAccessPassword(app, "s3cret");
    for (const u of ["/api/health", "/api/whatsapp/webhook", "/api/integrations/push/sales", "/api/store", "/"]) app.all(u, async () => ({ ok: true }));
    expect((await app.inject("/api/store")).statusCode).toBe(401);
    expect((await app.inject("/api/store")).headers["www-authenticate"]).toContain("Basic");
    expect((await app.inject({ url: "/api/store", headers: { authorization: basic("wrong") } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/store", headers: { authorization: basic("s3cret") } })).statusCode).toBe(200);
    expect((await app.inject({ url: "/", headers: { authorization: basic("s3cret") } })).statusCode).toBe(200);
    expect((await app.inject("/api/health")).statusCode).toBe(200);
    expect((await app.inject("/api/whatsapp/webhook?hub.mode=subscribe")).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/integrations/push/sales" })).statusCode).toBe(200);
  });

  it("is off when no password is set", async () => {
    const app = Fastify();
    expect(registerAccessPassword(app, "")).toBe(false);
  });
});

describe("deploy: serves the built dashboard", () => {
  it("serves index.html for app routes and keeps /api 404s as JSON", async () => {
    const dir = mkdtempSync(join(tmpdir(), "webdist-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>AMS</title>");
    writeFileSync(join(dir, "manifest.webmanifest"), "{}");
    const app = Fastify();
    expect(await registerWeb(app, dir)).toBe(true);
    expect((await app.inject("/")).body).toContain("<title>AMS</title>");
    expect((await app.inject("/refills")).body).toContain("<title>AMS</title>");
    expect((await app.inject("/manifest.webmanifest")).body).toBe("{}");
    const api = await app.inject("/api/nope");
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: "not found" });
  });

  it("does nothing without a build", async () => {
    expect(await registerWeb(Fastify(), join(tmpdir(), "no-such-dist"))).toBe(false);
  });
});
