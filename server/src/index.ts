import { loadDotEnv } from "./env.js";
import { buildApp } from "./app.js";
import type { AppContext } from "./context.js";
import { openDb } from "./db/db.js";
import { SimulatorAdapter, clickToChat, type MessagingAdapter } from "./lib/messaging.js";
import { startDailyScheduler } from "./modules/refills/service.js";
import { cloudAdapterFromEnv } from "./modules/whatsapp/cloudApi.js";
import { describeRxConfig, rxExtractorFromEnv } from "./modules/whatsapp/rx.js";
import { seed } from "./db/seed.js";
import { registerWeb } from "./web.js";

const envFiles = loadDotEnv();

// Messaging: Meta Cloud API when WA_TOKEN + WA_PHONE_NUMBER_ID are set; MESSAGING=simulator for demos;
// otherwise free click-to-chat links.
const messaging: MessagingAdapter =
  cloudAdapterFromEnv() ?? (process.env.MESSAGING === "simulator" ? new SimulatorAdapter() : clickToChat);

// Prescription reading: RX_PROVIDER = none | ocr | openai_compat | gemini (see modules/whatsapp/rx/config.ts).
// RX_MODEL_URL alone means ocr with GLM-OCR; nothing set means every photo goes to the pharmacist unread.
const rxConfig = describeRxConfig();
const ctx: AppContext = { db: openDb(), messaging, now: () => new Date(), rx: rxExtractorFromEnv(), rxConfig };
// SEED_DEMO=1: fill an empty database with the demo store (hosted demos with no persistent disk).
if (process.env.SEED_DEMO === "1") seed(ctx.db);
const app = await buildApp(ctx);
if (await registerWeb(app)) app.log.info("serving the dashboard from web/dist");
if (envFiles.length) app.log.info({ envFiles }, "loaded .env");
app.log.info({ rx: { provider: rxConfig.provider, model: rxConfig.model, url: rxConfig.url } }, "prescription reading");
// One-time startup warnings (e.g. Gemini free tier is for testing with non-patient images only).
for (const w of rxConfig.warnings) app.log.warn(w);

// Daily refill run at 09:00 Asia/Karachi. Auto-send only when explicitly enabled (Cloud API costs per message).
const scheduler = startDailyScheduler(ctx, {
  autoSend: process.env.REFILL_AUTO_SEND === "1",
  onRun: (r) => app.log.info({ refills: { date: r.date, created: r.created } }, "refill run done"),
  onError: (e) => app.log.error(e, "refill run failed"),
});
app.addHook("onClose", async () => scheduler.stop());

const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: "0.0.0.0" });
