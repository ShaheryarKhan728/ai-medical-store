// Starts one of the servers the end-to-end tests need, with its settings set here in code (no `VAR=x` shell
// syntax), so it works the same on Windows, macOS and Linux. Playwright's webServer runs it:
//   node e2e/serve.mjs api [port]                API (default 3100) against a fresh, seeded temporary SQLite file
//   node e2e/serve.mjs web [port] [apiPort]      Vite dev server (default 5174), /api proxied to that API
//   node e2e/serve.mjs preview [port] [apiPort]  production build (PWA) served by `vite preview` (default 5175)
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";


const root = fileURLToPath(new URL("..", import.meta.url));
const tsx = join(root, "node_modules", "tsx", "dist", "cli.mjs");
const vite = join(root, "node_modules", "vite", "bin", "vite.js");

/** Run `node <args>` in cwd with extra env; keeps the child's output on this process's stdout/stderr. */
function start(args, cwd, env, onExit) {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: "inherit" });
  const stop = () => child.exitCode === null && child.kill();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("exit", stop);
  child.on("exit", (code) => {
    onExit?.();
    process.exit(code ?? 0);
  });
  return child;
}

function api(API_PORT = 3100) {
  const dir = mkdtempSync(join(tmpdir(), "ams-e2e-"));
  const env = {
    AMS_DB: join(dir, "e2e.db"),
    PORT: String(API_PORT),
    MESSAGING: "simulator",
    RX_PROVIDER: "none",
    // Never pick up a real WhatsApp Cloud API or a model from the developer's .env (.env never overrides these).
    WA_TOKEN: "",
    WA_PHONE_NUMBER_ID: "",
    RX_MODEL_URL: "",
    GEMINI_API_KEY: "",
    REFILL_AUTO_SEND: "0",
  };
  const serverDir = join(root, "server");
  const seeded = spawnSync(process.execPath, [tsx, "src/db/seed.ts"], { cwd: serverDir, env: { ...process.env, ...env }, stdio: "inherit" });
  if (seeded.status !== 0) process.exit(seeded.status ?? 1);
  console.log(`[e2e] API on http://localhost:${API_PORT}, database ${env.AMS_DB}`);
  start([tsx, "src/index.ts"], serverDir, env, () => rmSync(dir, { recursive: true, force: true }));
}

function web(WEB_PORT = 5174, API_PORT = 3100) {
  // --bypass-lock: Vite refuses a second dev server for the same project, but the desktop and phone runs need one
  // each (and the owner's own `npm run dev` may be running too).
  start([vite, "--port", String(WEB_PORT), "--strictPort", "--bypass-lock"], join(root, "web"), { API_PORT: String(API_PORT) });
}

function preview(PREVIEW_PORT = 5175, API_PORT = 3100) {
  const outDir = mkdtempSync(join(tmpdir(), "ams-e2e-dist-"));
  const webDir = join(root, "web");
  const built = spawnSync(process.execPath, [vite, "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "warn"], {
    cwd: webDir,
    stdio: "inherit",
  });
  if (built.status !== 0) process.exit(built.status ?? 1);
  start(
    [vite, "preview", "--outDir", outDir, "--port", String(PREVIEW_PORT), "--strictPort"],
    webDir,
    { API_PORT: String(API_PORT) },
    () => rmSync(outDir, { recursive: true, force: true }),
  );
}

const [which, ...ports] = process.argv.slice(2);
const nums = ports.map(Number);
if (which === "api") api(...nums);
else if (which === "web") web(...nums);
else if (which === "preview") preview(...nums);
else if (which) {
  console.error(`Unknown server "${which}". Use: api | web | preview`);
  process.exit(1);
}
