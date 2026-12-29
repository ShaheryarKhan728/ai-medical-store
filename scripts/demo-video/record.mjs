// Records a narrated walkthrough of the app with Playwright, using only the seeded demo store
// and fictional sample prescriptions. Usage (app running: `npm run dev`):
//   node scripts/demo-video/record.mjs [--base http://localhost:5173] [--out docs/demo]
// Output: <out>/ai-medical-store-demo.webm (+ .mp4 if ffmpeg is on PATH).
import { createRequire } from "node:module";
// `playwright` comes with the @playwright/test dev dependency (npm run e2e); CommonJS require
// also honours NODE_PATH, for a globally installed Playwright.
const require = createRequire(import.meta.url);
let pw;
try { pw = require("playwright"); } catch { pw = require("@playwright/test"); }
const { chromium, devices } = pw;
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, renameSync, rmSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg("--base", "http://localhost:5173");
const OUT = resolve(arg("--out", "docs/demo"));
const RX_PHOTO = resolve("server/scripts/rx-bench-data/synthetic/rx-002.jpg");
const TMP = join(OUT, ".raw");
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (path, body) => {
  const r = await fetch(BASE + "/api" + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  return r.json();
};

// Captions: a bar at the bottom of the screen, re-created after every navigation.
const CAPTION_JS = `
  window.__cap = (title, sub) => {
    let el = document.getElementById("__cap");
    if (!el) {
      el = document.createElement("div"); el.id = "__cap";
      el.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:99999;padding:14px 28px;background:rgba(10,40,40,.92);color:#fff;font:600 22px system-ui,sans-serif;box-shadow:0 -4px 16px rgba(0,0,0,.25)";
      document.documentElement.appendChild(el);
    }
    el.innerHTML = title + (sub ? '<div style="font-weight:400;font-size:16px;opacity:.85;margin-top:4px">' + sub + "</div>" : "");
  };`;
async function cap(page, title, sub = "", hold = 2500) {
  await page.evaluate(([t, s]) => window.__cap?.(t, s), [title, sub]);
  await pause(hold);
}

async function walkthrough(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, recordVideo: { dir: TMP, size: { width: 1280, height: 800 } } });
  await ctx.addInitScript(CAPTION_JS);
  const page = await ctx.newPage();
  const go = async (path) => { await page.goto(BASE + path, { waitUntil: "networkidle" }); await pause(400); };

  // ---- intro
  await go("/");
  await cap(page, "AI Medical Store", "WhatsApp-first software for Pakistani medical stores · demo store with sample data", 3500);
  await cap(page, "Home: today's sales, refill revenue, khata, and what needs attention today", "", 3000);

  // ---- counter sale with refill enrolment
  await go("/counter");
  await cap(page, "Counter: sell by goli, patta or dabba", "Search by brand or salt", 1500);
  const search = page.getByPlaceholder(/Dawai ka naam/);
  await search.pressSequentially("norvasc", { delay: 90 });
  await page.locator(".picker-list li").first().click();
  await pause(600);
  await page.getByRole("button", { name: "dabba" }).first().click();
  await cap(page, "Batch and expiry shown on every line · Rx-only medicine is flagged", "", 2500);
  await page.getByText("Roz ki dawai").click();
  await pause(500);
  await page.getByPlaceholder("Phone 03xx-xxxxxxx").pressSequentially("0300-1234567", { delay: 60 });
  await page.getByRole("button", { name: "Dhoondein" }).click();
  await pause(800);
  await page.getByLabel("Pharmacist").selectOption({ index: 1 });
  await cap(page, "Chronic medicine: the refill reminder is set from the daily dose", "Pharmacist approves the Rx-only item", 2500);
  await cap(page, "Payment: Cash, Card, JazzCash, Easypaisa or Khata (udhaar)", "", 2000);
  await page.getByRole("button", { name: "Khata", exact: true }).click();
  await pause(1200);
  await cap(page, "Receipt ready to print or send on WhatsApp", "The sale went on Ahmed's khata", 3500);

  // ---- refills (Aaj)
  const t = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10); // Asia/Karachi date
  const d = new Date(t + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - 27);
  await api("/refills/plans", { customerId: 3, medicineId: 6, qtyUnits: 30, dosePerDay: 1, purchaseDate: d.toISOString().slice(0, 10), conditionTag: "Sugar" });
  await go("/refills");
  await cap(page, "Aaj: the 9 AM refill list", "Customers whose medicine runs out in 3 days, 1 day, or 2 days ago", 2000);
  await page.getByRole("button", { name: "Run today's list" }).click();
  await pause(1200);
  await cap(page, "One tap opens WhatsApp with the reminder ready", "\"Imran ji … Aap ki Glucophage 500 3 din mein khatam ho jaye gi. Bhej dein?\"", 3000);
  const [popup] = await Promise.all([ctx.waitForEvent("page").catch(() => null), page.getByRole("button", { name: /WhatsApp/ }).first().click()]);
  if (popup) await popup.close();
  await pause(1000);
  await cap(page, "Marked \"Bheja\" · \"Wapas aaye\" counts customers who came back", "", 3000);

  // ---- WhatsApp bot order
  await go("/chats");
  await cap(page, "WhatsApp bot (simulator): customers order in Roman Urdu, Urdu or English", "", 2500);
  const from = page.getByLabel("From phone");
  await from.fill("0311-1234567");
  const say = async (text, hold = 1800) => {
    await page.getByLabel("Simulator message").pressSequentially(text, { delay: 45 });
    await page.getByRole("button", { name: "Bhejein" }).click();
    await pause(hold);
  };
  await say("Assalam o alaikum");
  await say("Panadol 2 patte aur do dabbi ORS", 2500);
  await cap(page, "Priced bill from live stock, then delivery or pickup", "", 2500);
  await say("1");
  await say("House 5, Model Town Lahore");
  await say("2", 2500);
  await cap(page, "Confirmed: delivery OTP and the store's JazzCash number", "", 3500);

  // ---- prescription flow
  await from.fill("0322-7654321");
  await say("Norvasc 5 ka 1 patta", 2200);
  await cap(page, "Prescription-only medicine: the bot asks for the doctor's nuskha", "", 2500);
  await page.getByLabel("Prescription photo").setInputFiles(RX_PHOTO);
  await page.getByRole("button", { name: "Bhejein" }).click();
  await pause(2500);
  await cap(page, "Photo received: it goes to the pharmacist's queue", "AI reading drafts the lines; a pharmacist approves every line before any price goes out", 3500);

  await go("/orders");
  await cap(page, "Orders: prescription orders wait for pharmacist review", "", 2500);
  const rxRow = page.getByText("Review chahiye").first();
  if (await rxRow.isVisible().catch(() => false)) { await rxRow.click(); await page.waitForLoadState("networkidle"); await pause(1500); }
  await cap(page, "The pharmacist checks each line against the photo, then sends the bill", "", 3500);

  // ---- stock, expiry, khata, POS link, reports
  await go("/expiry");
  await cap(page, "Expiry radar: 30 / 60 / 90-day bands with value at cost", "Sell first, return to supplier, or write off", 4000);
  await go("/stock");
  await cap(page, "Stock: batches, same-salt substitutes, purchases, CSV import, reorder to distributor on WhatsApp", "", 3500);
  await go("/khata");
  const ahmed = page.getByText("Ahmed Raza").first();
  if (await ahmed.isVisible().catch(() => false)) { await ahmed.click(); await pause(1200); }
  await cap(page, "Khata: balances, ledger and polite WhatsApp reminders with JazzCash / Easypaisa", "", 3500);
  await go("/integrations");
  await cap(page, "POS link: stores that keep their own POS upload an Excel file", "Template download · preview · import · push API for vendors", 4000);
  await go("/reports");
  await cap(page, "Reports: refill revenue, return rate, sales by channel, missed demand", "\"Pichhle mahine ke kitne grahak wapas aaye?\"", 4000);
  await go("/settings");
  await cap(page, "Settings: name the medicine in reminders, wallet numbers", "", 3000);

  await ctx.close();
  return page.video().path();
}

async function mobile(browser) {
  const ctx = await browser.newContext({ ...devices["Pixel 7"], recordVideo: { dir: TMP, size: { width: 412, height: 839 } } });
  await ctx.addInitScript(CAPTION_JS);
  const page = await ctx.newPage();
  await page.goto(BASE + "/refills", { waitUntil: "networkidle" });
  await cap(page, "On the owner's phone", "Installable app: Add to Home screen", 4000);
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await cap(page, "Shukriya!", "Demo data only: fictional store, customers and prescriptions", 3500);
  await ctx.close();
  return page.video().path();
}

const browser = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
const main = await walkthrough(browser);
const phone = await mobile(browser);
await browser.close();

const webm = join(OUT, "ai-medical-store-demo.webm");
const mp4 = join(OUT, "ai-medical-store-demo.mp4");
let ffmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { ffmpeg = false; }
if (ffmpeg) {
  // Phone clip centred on a 1280x800 canvas, then both joined into one MP4 (H.264, plays everywhere).
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", main, "-i", phone, "-filter_complex",
    "[0:v]scale=1280:800,setsar=1,fps=25[a];[1:v]scale=-2:780,pad=1280:800:(ow-iw)/2:(oh-ih)/2:color=0x0d3b3b,setsar=1,fps=25[b];[a][b]concat=n=2:v=1[v]",
    "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "26", "-movflags", "+faststart", mp4]);
  rmSync(TMP, { recursive: true, force: true });
  console.log("Wrote", mp4);
} else {
  renameSync(main, webm);
  console.log("Wrote", webm, "(install ffmpeg for a single MP4 including the phone clip)");
}
