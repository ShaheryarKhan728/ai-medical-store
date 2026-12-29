/**
 * Load `.env` (repo root, then server/) into process.env if present, with Node's built-in
 * process.loadEnvFile (Node 20.12+/22), so settings work the same on Windows, macOS and Linux
 * without `VAR=x cmd` shell syntax. Variables already set in the environment are not overridden.
 * Only the entry points (index.ts, seed) call this; tests never read .env.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function loadDotEnv(): string[] {
  const loaded: string[] = [];
  for (const rel of ["../../.env", "../.env"]) {
    const file = fileURLToPath(new URL(rel, import.meta.url));
    if (!existsSync(file)) continue;
    try {
      process.loadEnvFile(file);
      loaded.push(file);
    } catch (err) {
      console.warn(`Could not read ${file}: ${(err as Error).message}`);
    }
  }
  return loaded;
}
