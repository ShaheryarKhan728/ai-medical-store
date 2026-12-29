import { openDb } from "../src/db/db.js";
import { SimulatorAdapter } from "../src/lib/messaging.js";
import { buildApp } from "../src/app.js";
import { seed } from "../src/db/seed.js";
import type { AppContext } from "../src/context.js";

/** Fresh in-memory store, seeded, with a fixed clock (default 2026-12-29 09:00 PKT). */
export async function makeTestApp(opts: { now?: string; seed?: boolean } = {}) {
  const fixed = new Date(opts.now ?? "2026-12-29T04:00:00Z");
  const messaging = new SimulatorAdapter();
  const ctx: AppContext & { messaging: SimulatorAdapter } = { db: openDb(":memory:"), messaging, now: () => fixed };
  if (opts.seed !== false) seed(ctx.db);
  const app = await buildApp(ctx);
  return { app, ctx };
}
