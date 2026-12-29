import type { DB } from "./db/db.js";
import type { MessagingAdapter } from "./lib/messaging.js";
import type { RxExtractor } from "./modules/whatsapp/rx.js";

/** Shared dependencies handed to every module plugin. */
export interface AppContext {
  db: DB;
  messaging: MessagingAdapter;
  /** Injectable clock for tests. */
  now: () => Date;
  /** Prescription reader (Claude). Absent when ANTHROPIC_API_KEY is not set: Rx photos go to the pharmacist unread. */
  rx?: RxExtractor;
}
