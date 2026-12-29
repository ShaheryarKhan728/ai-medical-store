import type { DB } from "./db/db.js";
import type { MessagingAdapter } from "./lib/messaging.js";
import type { RxConfigInfo, RxExtractor } from "./modules/whatsapp/rx.js";

/** Shared dependencies handed to every module plugin. */
export interface AppContext {
  db: DB;
  messaging: MessagingAdapter;
  /** Injectable clock for tests. */
  now: () => Date;
  /** Prescription reader (RX_PROVIDER). Absent when none is configured: Rx photos go to the pharmacist unread. */
  rx?: RxExtractor;
  /** What `rx` is, for GET /api/whatsapp/rx/config (no secrets). Set from env in index.ts. */
  rxConfig?: RxConfigInfo;
}
