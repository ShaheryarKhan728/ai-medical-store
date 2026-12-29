import { buildApp } from "./app.js";
import { openDb } from "./db/db.js";
import { clickToChat } from "./lib/messaging.js";
import { startDailyScheduler } from "./modules/refills/service.js";

const ctx = { db: openDb(), messaging: clickToChat, now: () => new Date() };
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
