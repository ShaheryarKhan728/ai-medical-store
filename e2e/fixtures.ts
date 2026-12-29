import { test as base, expect, type APIRequestContext, type Page } from "@playwright/test";


/** Page errors and console errors seen while a test ran. */
export interface PageProblems {
  errors: string[];
}

export const test = base.extend<{ problems: PageProblems; api: APIRequestContext }, { apiURL: string }>({
  // Each project has its own API + database (see playwright.config.ts); this is that API's base URL.
  apiURL: ["http://localhost:3100/api", { option: true, scope: "worker" }],
  // wa.me links open in a new tab; answer them locally so the tests never need the internet.
  context: async ({ context }, use) => {
    await context.route(/^https:\/\/(wa\.me|api\.whatsapp\.com)\//, (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>WhatsApp (test stub)</title><p>wa.me stub</p>" }),
    );
    await use(context);
  },
  problems: [
    async ({ page }, use) => {
      const problems: PageProblems = { errors: [] };
      page.on("pageerror", (e) => problems.errors.push(`pageerror: ${e.message}`));
      page.on("console", (m) => {
        if (m.type() === "error") problems.errors.push(`console.error: ${m.text()} (${m.location().url})`);
      });
      await use(problems);
    },
    { auto: true },
  ],
  api: async ({ playwright, apiURL }, use) => {
    const ctx = await playwright.request.newContext({ baseURL: apiURL + "/" });
    await use(ctx);
    await ctx.dispose();
  },
});

export { expect };

/** A Pakistani mobile number nobody else in the run uses (0345 + 7 random digits). */
export function uniquePhone(): string {
  return "0345" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
}

export function e164(local: string): string {
  return "+92" + local.replace(/\D/g, "").replace(/^0/, "");
}

export async function apiJson<T = any>(res: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  expect(res.ok(), `${res.url()} → ${res.status()} ${await res.text()}`).toBeTruthy();
  return (await res.json()) as T;
}

export async function medicineId(api: APIRequestContext, brand: string): Promise<number> {
  const list = await apiJson<{ id: number; brand_name: string }[]>(await api.get("inventory/medicines", { params: { q: brand } }));
  const m = list.find((x) => x.brand_name === brand);
  expect(m, `medicine ${brand}`).toBeTruthy();
  return m!.id;
}

/** Create a customer who agreed to refill reminders; returns id and phone. */
export async function newCustomer(api: APIRequestContext, name: string, language = "roman_ur") {
  const phone = uniquePhone();
  const { id } = await apiJson<{ id: number }>(await api.post("customers", { data: { name, phone, language, refillConsent: true } }));
  return { id, phone, name };
}

/** A refill plan bought today that runs out in `days` days (qty = days at 1 a day). */
export async function planDueIn(api: APIRequestContext, customerId: number, brand: string, days: number, conditionTag = "BP") {
  const medId = await medicineId(api, brand);
  return apiJson(await api.post("refills/plans", { data: { customerId, medicineId: medId, qtyUnits: days, dosePerDay: 1, conditionTag } }));
}

export async function stockOf(api: APIRequestContext, brand: string): Promise<number> {
  const id = await medicineId(api, brand);
  const m = await apiJson<{ stockUnits: number }>(await api.get(`inventory/medicines/${id}`));
  return m.stockUnits;
}

/** Click a main-nav link. On a phone the nav may scroll sideways; Playwright scrolls it into view. */
export async function nav(page: Page, label: string) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: label, exact: true }).click();
}
