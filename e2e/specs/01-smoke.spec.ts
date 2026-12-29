import { expect, nav, test } from "../fixtures";

const PAGES: { label: string; path: string; heading: RegExp }[] = [
  { label: "Home", path: "/", heading: /Dashboard/ },
  { label: "Aaj", path: "/refills", heading: /^Aaj$/ },
  { label: "Counter", path: "/counter", heading: /^Counter$/ },
  { label: "Orders", path: "/orders", heading: /^Orders$/ },
  { label: "Expiry", path: "/expiry", heading: /Expiry radar/ },
  { label: "Stock", path: "/stock", heading: /^Stock$/ },
  { label: "Khata", path: "/khata", heading: /^Khata$/ },
  { label: "Chats", path: "/chats", heading: /^Chats$/ },
  { label: "Reports", path: "/reports", heading: /^Reports$/ },
  { label: "POS link", path: "/integrations", heading: /POS link/ },
  { label: "Settings", path: "/settings", heading: /^Settings$/ },
];

test("home page shows the demo store name", async ({ page, problems }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Shifa Medical Store/ })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await expect(page.getByText("Aaj tawajjo chahiye")).toBeVisible();
  expect(problems.errors).toEqual([]);
});

test("every page in the nav loads without console or page errors", async ({ page, problems }) => {
  await page.goto("/");
  for (const p of PAGES) {
    await nav(page, p.label);
    await expect(page).toHaveURL(new RegExp(p.path.replace("/", "\\/") + "$"));
    await expect(page.getByRole("heading", { level: 1, name: p.heading })).toBeVisible();
    // Wait for the page's data: no "loading" placeholder and no friendly error box left.
    await expect(page.getByText("Load ho raha hai…")).toHaveCount(0);
    await expect(page.getByText("Kuch masla ho gaya")).toHaveCount(0);
  }
  expect(problems.errors).toEqual([]);
});
