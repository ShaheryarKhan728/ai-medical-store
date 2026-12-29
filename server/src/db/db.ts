import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export type DB = DatabaseSync;

const schemaPath = join(dirname(fileURLToPath(import.meta.url)), "schema.sql");

/** Open (or create) a store database. Use ':memory:' in tests. */
export function openDb(file = process.env.AMS_DB ?? "ams.db"): DB {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(readFileSync(schemaPath, "utf8"));
  return db;
}

/** Run fn inside a transaction; rolls back on throw. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
