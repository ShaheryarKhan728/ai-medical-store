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
  const schema = readFileSync(schemaPath, "utf8");
  db.exec(schema);
  addMissingColumns(db, schema);
  return db;
}

/**
 * Lightweight migration: CREATE TABLE IF NOT EXISTS won't add columns to an existing table,
 * so add any column that schema.sql declares but the database lacks. New columns must be
 * nullable or have a DEFAULT (SQLite's ADD COLUMN rule).
 */
export function addMissingColumns(db: DB, schema: string): string[] {
  const added: string[] = [];
  const noComments = schema.replace(/--[^\n]*/g, "");
  for (const m of noComments.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)\s*\(([\s\S]*?)\n\);/g)) {
    const table = m[1]!;
    const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    for (const raw of m[2]!.split("\n")) {
      const line = raw.trim().replace(/,$/, "");
      const col = /^([a-z_][a-z0-9_]*)\s+(INTEGER|TEXT|REAL|BLOB|NUMERIC)\b/i.exec(line);
      if (!col || /^(PRIMARY|UNIQUE|CHECK|FOREIGN|CONSTRAINT)$/i.test(col[1]!) || have.has(col[1]!)) continue;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${line}`);
      added.push(`${table}.${col[1]}`);
    }
  }
  return added;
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
