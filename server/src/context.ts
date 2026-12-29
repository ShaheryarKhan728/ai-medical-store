import type { DB } from "./db/db.js";
import type { MessagingAdapter } from "./lib/messaging.js";

/** Shared dependencies handed to every module plugin. */
export interface AppContext {
  db: DB;
  messaging: MessagingAdapter;
  /** Injectable clock for tests. */
  now: () => Date;
}
