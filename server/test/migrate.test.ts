import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { addMissingColumns } from "../src/db/db.js";

describe("addMissingColumns", () => {
  it("adds new nullable/default columns to an existing table", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE store (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
    const schema = `CREATE TABLE IF NOT EXISTS store (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  jazzcash_number TEXT, -- wallet
  flag INTEGER NOT NULL DEFAULT 0,
  UNIQUE (name)
);`;
    expect(addMissingColumns(db, schema)).toEqual(["store.jazzcash_number", "store.flag"]);
    expect(addMissingColumns(db, schema)).toEqual([]);
  });
});
