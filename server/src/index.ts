import { buildApp } from "./app.js";
import { openDb } from "./db/db.js";
import { clickToChat } from "./lib/messaging.js";

const ctx = { db: openDb(), messaging: clickToChat, now: () => new Date() };
const app = await buildApp(ctx);
const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: "0.0.0.0" });
