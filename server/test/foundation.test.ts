import { describe, expect, it } from "vitest";
import { makeTestApp } from "./helpers.js";
import { normalizePKPhone } from "../src/lib/phone.js";
import { addDays, diffDays, todayPK } from "../src/lib/dates.js";

describe("foundation", () => {
  it("health + seeded store", async () => {
    const { app } = await makeTestApp();
    expect((await app.inject("/api/health")).json()).toEqual({ ok: true, messaging: "simulator" });
    expect((await app.inject("/api/store")).json().name).toBe("Shifa Medical Store");
  });

  it("normalises Pakistani phone numbers", () => {
    expect(normalizePKPhone("0300-1234567")).toBe("+923001234567");
    expect(normalizePKPhone("+92 300 1234567")).toBe("+923001234567");
    expect(normalizePKPhone("00923001234567")).toBe("+923001234567");
    expect(normalizePKPhone("042-111")).toBeNull();
  });

  it("dates are Asia/Karachi", () => {
    expect(todayPK(new Date("2026-12-29T20:00:00Z"))).toBe("2026-12-30"); // 01:00 PKT
    expect(addDays("2026-12-28", 30)).toBe("2027-01-27");
    expect(diffDays("2026-12-29", "2027-01-01")).toBe(3);
  });

  it("customer upsert + consent", async () => {
    const { app } = await makeTestApp();
    const res = await app.inject({ method: "POST", url: "/api/customers", payload: { name: "Ramesh", phone: "03012223344", refillConsent: true } });
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    expect((await app.inject(`/api/customers/${id}`)).json().refillConsent).toBe(true);
    const bad = await app.inject({ method: "POST", url: "/api/customers", payload: { name: "X", phone: "123" } });
    expect(bad.statusCode).toBe(400);
  });

  it("customer search finds a phone typed the local way (stored as E.164)", async () => {
    const { app } = await makeTestApp();
    await app.inject({ method: "POST", url: "/api/customers", payload: { name: "Ramesh", phone: "03012223344" } });
    const find = async (q: string) =>
      (await app.inject({ url: `/api/customers?q=${encodeURIComponent(q)}` })).json().map((c: { name: string }) => c.name);
    expect(await find("0301-2223344")).toEqual(["Ramesh"]);
    expect(await find("0301 222")).toEqual(["Ramesh"]);
    expect(await find("+923012223344")).toEqual(["Ramesh"]);
    expect(await find("2223344")).toEqual(["Ramesh"]);
    expect(await find("Rame")).toEqual(["Ramesh"]);
    expect(await find("0399")).toEqual([]);
  });
});
