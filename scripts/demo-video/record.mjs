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
import { mkdirSync, readFileSync, renameSync, rmSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg("--base", "http://localhost:5173");
const OUT = resolve(arg("--out", "docs/demo"));
const RX_PHOTO = resolve("server/scripts/rx-bench-data/synthetic/rx-002.jpg");
// Optional Urdu voiceover: --narration <dir> made by make-narration.sh (one MP3 per scene + durations.json).
const NARR = arg("--narration", null);
const DUR = NARR ? JSON.parse(readFileSync(join(NARR, "durations.json"), "utf8")) : {};
const events = []; // { id, clip, t } — when each narrated scene starts, in seconds since its clip began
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
      const side = location.search.includes("view=customer"); // customer phone view: caption beside the phone
      el.style.cssText = side
        ? "position:fixed;left:24px;top:200px;width:330px;z-index:99999;padding:18px 20px;border-radius:12px;background:rgba(10,40,40,.92);color:#fff;font:600 21px system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.25)"
        : "position:fixed;left:0;right:0;bottom:0;z-index:99999;padding:14px 28px;background:rgba(10,40,40,.92);color:#fff;font:600 22px system-ui,sans-serif;box-shadow:0 -4px 16px rgba(0,0,0,.25)";
      document.documentElement.appendChild(el);
    }
    el.innerHTML = title + (sub ? '<div style="font-weight:400;font-size:16px;opacity:.85;margin-top:4px">' + sub + "</div>" : "");
  };`;
let clipName = "main", clipStart = Date.now();
function startClip(name) { clipName = name; clipStart = Date.now(); }
/** Show a caption; with narration, say line `id` and hold until it has been spoken. */
async function cap(page, title, sub = "", hold = 2500, id = null) {
  await page.evaluate(([t, s]) => window.__cap?.(t, s), [title, sub]);
  if (id && DUR[id]) {
    events.push({ id, clip: clipName, t: (Date.now() - clipStart) / 1000 });
    hold = Math.max(hold, DUR[id] * 1000 + 400);
  }
  await pause(hold);
}

async function walkthrough(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, recordVideo: { dir: TMP, size: { width: 1280, height: 800 } } });
  await ctx.addInitScript(CAPTION_JS);
  const page = await ctx.newPage();
  startClip("main");
  const go = async (path) => { await page.goto(BASE + path, { waitUntil: "networkidle" }); await pause(400); };

  // ---- intro
  await go("/");
  await cap(page, "AI Medical Store", "WhatsApp-first software for Pakistani medical stores · demo store with sample data", 3500, "intro");
  await cap(page, "Home: today's sales, refill revenue, khata, and what needs attention today", "", 3000, "home");

  // ---- counter sale with refill enrolment
  await go("/counter");
  await cap(page, "Counter: sell by goli, patta or dabba", "Search by brand or salt", 1500, "counter");
  const search = page.getByPlaceholder(/Dawai ka naam/);
  await search.pressSequentially("norvasc", { delay: 90 });
  await page.locator(".picker-list li").first().click();
  await pause(600);
  await page.getByRole("button", { name: "dabba" }).first().click();
  await cap(page, "Batch and expiry shown on every line · Rx-only medicine is flagged", "", 2500, "counter_batch");
  await page.getByText("Roz ki dawai").click();
  await pause(500);
  await page.getByPlaceholder("Phone 03xx-xxxxxxx").pressSequentially("0300-1234567", { delay: 60 });
  await page.getByRole("button", { name: "Dhoondein" }).click();
  await pause(800);
  await page.getByLabel("Pharmacist").selectOption({ index: 1 });
  await cap(page, "Chronic medicine: the refill reminder is set from the daily dose", "Pharmacist approves the Rx-only item", 2500, "counter_refill");
  await cap(page, "Payment: Cash, Card, JazzCash, Easypaisa or Khata (udhaar)", "", 2000, "counter_pay");
  await page.getByRole("button", { name: "Khata", exact: true }).click();
  await pause(1200);
  await cap(page, "Receipt ready to print or send on WhatsApp", "The sale went on Ahmed's khata", 3500, "counter_receipt");

  // ---- refills (Aaj)
  const t = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10); // Asia/Karachi date
  const d = new Date(t + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - 27);
  await api("/refills/plans", { customerId: 3, medicineId: 6, qtyUnits: 30, dosePerDay: 1, purchaseDate: d.toISOString().slice(0, 10), conditionTag: "Sugar" });
  await go("/refills");
  await cap(page, "Aaj: the 9 AM refill list", "Customers whose medicine runs out in 3 days, 1 day, or 2 days ago", 2000, "aaj");
  await page.getByRole("button", { name: "Run today's list" }).click();
  await pause(1200);
  await cap(page, "One tap opens WhatsApp with the reminder ready", "\"Imran ji … Aap ki Glucophage 500 3 din mein khatam ho jaye gi. Bhej dein?\"", 3000, "aaj_wa");
  const [popup] = await Promise.all([ctx.waitForEvent("page").catch(() => null), page.getByRole("button", { name: /WhatsApp/ }).first().click()]);
  if (popup) await popup.close();
  await pause(1000);
  await cap(page, "Marked \"Bheja\" · \"Wapas aaye\" counts customers who came back", "", 3000, "aaj_sent");

  // ---- WhatsApp: the customer's side, full-screen phone view
  await go("/chats?view=customer");
  await cap(page, "The customer's WhatsApp: order in Roman Urdu, Urdu or English", "", 2500, "chat_intro");
  const from = page.getByLabel("From phone");
  await from.fill("0311-1234567");
  const say = async (text, hold = 1800) => {
    await page.getByLabel("Simulator message").pressSequentially(text, { delay: 45 });
    await page.getByRole("button", { name: "Bhejein" }).click();
    await page.locator(".wa-bubble.theirs").last().waitFor();
    await pause(hold);
  };
  await say("Assalam o alaikum");
  await say("Panadol 2 patte aur do dabbi ORS", 1500);
  await cap(page, "Priced bill from live stock, then delivery or pickup", "", 2500, "chat_bill");
  await say("1", 1200);
  await say("House 5, Model Town Lahore", 1200);
  await say("2", 1500);
  await cap(page, "Confirmed: delivery OTP and the store's JazzCash number", "", 3500, "chat_confirm");

  // ---- prescription flow, then STOP (a second customer)
  await go("/chats?view=customer");
  await page.getByLabel("From phone").fill("0322-7654321");
  await say("Norvasc 5 ka 1 patta", 1500);
  await cap(page, "Prescription-only medicine: the bot asks for the doctor's nuskha", "", 2500, "chat_rx");
  await page.getByLabel("Prescription photo").setInputFiles(RX_PHOTO);
  await page.getByRole("button", { name: "Bhejein" }).click();
  await page.locator(".wa-bubble.theirs").nth(1).waitFor();
  await pause(800);
  await cap(page, "Photo received: it goes to the pharmacist's queue", "AI reading drafts the lines; a pharmacist approves every line before any price goes out", 3500, "chat_rx_photo");
  await say("STOP", 1200);
  await cap(page, "STOP: no more reminders for this customer", "", 2500, "chat_stop");

  await go("/orders");
  await cap(page, "Orders: prescription orders wait for pharmacist review", "", 2500, "orders");
  const rxRow = page.getByText("Review chahiye").first();
  if (await rxRow.isVisible().catch(() => false)) { await rxRow.click(); await page.waitForLoadState("networkidle"); await pause(1500); }
  await cap(page, "The pharmacist checks each line against the photo, then sends the bill", "", 3500, "orders_detail");

  // ---- stock, expiry, khata, POS link, reports
  await go("/expiry");
  await cap(page, "Expiry radar: 30 / 60 / 90-day bands with value at cost", "Sell first, return to supplier, or write off", 4000, "expiry");
  await go("/stock");
  await cap(page, "Stock: batches, same-salt substitutes, purchases, CSV import, reorder to distributor on WhatsApp", "", 3500, "stock");
  await go("/khata");
  const ahmed = page.getByText("Ahmed Raza").first();
  if (await ahmed.isVisible().catch(() => false)) { await ahmed.click(); await pause(1200); }
  await cap(page, "Khata: balances, ledger and polite WhatsApp reminders with JazzCash / Easypaisa", "", 3500, "khata");
  await go("/integrations");
  await cap(page, "POS link: stores that keep their own POS upload an Excel file", "Template download · preview · import · push API for vendors", 4000, "poslink");
  await go("/reports");
  await cap(page, "Reports: refill revenue, return rate, sales by channel, missed demand", "\"Pichhle mahine ke kitne grahak wapas aaye?\"", 4000, "reports");
  await go("/settings");
  await cap(page, "Settings: name the medicine in reminders, wallet numbers", "", 3000, "settings");

  await ctx.close();
  return page.video().path();
}

async function mobile(browser) {
  const ctx = await browser.newContext({ ...devices["Pixel 7"], recordVideo: { dir: TMP, size: { width: 412, height: 839 } } });
  await ctx.addInitScript(CAPTION_JS);
  const page = await ctx.newPage();
  startClip("phone");
  await page.goto(BASE + "/refills", { waitUntil: "networkidle" });
  await cap(page, "On the owner's phone", "Installable app: Add to Home screen", 4000, "phone");
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await cap(page, "Shukriya!", "Demo data only: fictional store, customers and prescriptions", 3500, "outro");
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
  const silent = join(TMP, "video.mp4");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", main, "-i", phone, "-filter_complex",
    "[0:v]scale=1280:800,setsar=1,fps=25[a];[1:v]scale=-2:780,pad=1280:800:(ow-iw)/2:(oh-ih)/2:color=0x0d3b3b,setsar=1,fps=25[b];[a][b]concat=n=2:v=1[v]",
    "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "26", "-movflags", "+faststart", silent]);
  if (NARR && events.length) {
    // Voiceover: each scene's clip starts when its caption appeared.
    const mainLen = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", main]).toString());
    const inputs = [], filters = [];
    events.forEach((e, i) => {
      inputs.push("-i", join(NARR, `${e.id}.mp3`));
      const ms = Math.round(((e.clip === "phone" ? mainLen : 0) + e.t) * 1000);
      filters.push(`[${i + 1}:a]adelay=${ms}|${ms}[n${i}]`);
    });
    const mix = `${filters.join(";")};${events.map((_, i) => `[n${i}]`).join("")}amix=inputs=${events.length}:normalize=0[aud]`;
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", silent, ...inputs, "-filter_complex", mix,
      "-map", "0:v", "-map", "[aud]", "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", mp4]);
  } else {
    renameSync(silent, mp4);
  }
  rmSync(TMP, { recursive: true, force: true });
  console.log("Wrote", mp4, NARR ? `with ${events.length} narrated scenes` : "");
} else {
  renameSync(main, webm);
  console.log("Wrote", webm, "(install ffmpeg for a single MP4 including the phone clip)");
}
