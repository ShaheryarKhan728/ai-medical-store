import { buildApp } from "./app.js";
import type { AppContext } from "./context.js";
import { openDb } from "./db/db.js";
import { SimulatorAdapter, clickToChat, type MessagingAdapter } from "./lib/messaging.js";
import { cloudAdapterFromEnv } from "./modules/whatsapp/cloudApi.js";
import { rxExtractorFromEnv } from "./modules/whatsapp/rx.js";

// Messaging: Meta Cloud API when WA_TOKEN + WA_PHONE_NUMBER_ID are set; MESSAGING=simulator for demos;
// otherwise free click-to-chat links.
const messaging: MessagingAdapter =
  cloudAdapterFromEnv() ?? (process.env.MESSAGING === "simulator" ? new SimulatorAdapter() : clickToChat);

// Prescription reading only when ANTHROPIC_API_KEY is set.
const ctx: AppContext = { db: openDb(), messaging, now: () => new Date(), rx: rxExtractorFromEnv() };
const app = await buildApp(ctx);
const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: "0.0.0.0" });
