import { buildApp } from "./app.js";
import type { AppContext } from "./context.js";
import { openDb } from "./db/db.js";
import { SimulatorAdapter, clickToChat, type MessagingAdapter } from "./lib/messaging.js";
import { startDailyScheduler } from "./modules/refills/service.js";
import { cloudAdapterFromEnv } from "./modules/whatsapp/cloudApi.js";
import { rxExtractorFromEnv } from "./modules/whatsapp/rx.js";

// Messaging: Meta Cloud API when WA_TOKEN + WA_PHONE_NUMBER_ID are set; MESSAGING=simulator for demos;
// otherwise free click-to-chat links.
const messaging: MessagingAdapter =
  cloudAdapterFromEnv() ?? (process.env.MESSAGING === "simulator" ? new SimulatorAdapter() : clickToChat);

// Prescription reading only when RX_MODEL_URL points at a self-hosted open-source vision model (e.g. Ollama).
const ctx: AppContext = { db: openDb(), messaging, now: () => new Date(), rx: rxExtractorFromEnv() };
const app = await buildApp(ctx);

// Daily refill run at 09:00 Asia/Karachi. Auto-send only when explicitly enabled (Cloud API costs per message).
const scheduler = startDailyScheduler(ctx, {
  autoSend: process.env.REFILL_AUTO_SEND === "1",
  onRun: (r) => app.log.info({ refills: { date: r.date, created: r.created } }, "refill run done"),
  onError: (e) => app.log.error(e, "refill run failed"),
});
app.addHook("onClose", async () => scheduler.stop());

const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: "0.0.0.0" });
