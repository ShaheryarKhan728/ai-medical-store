// Start the API (port 3000) and the dashboard (port 5173) together, on Windows, macOS and Linux.
// Ctrl+C stops both. Settings come from .env (see .env.example), not from shell syntax.
import { spawn } from "node:child_process";

const procs = [
  ["server", ["run", "dev", "-w", "server"]],
  // Extra args go to Vite, e.g. `npm run dev -- --host` to open the dashboard from a phone on the same Wi-Fi.
  ["web", ["run", "dev", "-w", "web", ...(process.argv.length > 2 ? ["--", ...process.argv.slice(2)] : [])]],
].map(([name, args]) => {
  // shell: true so `npm` resolves to npm.cmd on Windows.
  const p = spawn("npm", args, { stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
  const tag = (chunk) => chunk.toString().split(/\r?\n/).filter(Boolean).map((l) => `[${name}] ${l}`).join("\n") + "\n";
  p.stdout.on("data", (c) => process.stdout.write(tag(c)));
  p.stderr.on("data", (c) => process.stderr.write(tag(c)));
  p.on("exit", (code) => {
    console.log(`[${name}] exited with code ${code}`);
    stopAll();
  });
  return p;
});

let stopping = false;
function stopAll() {
  if (stopping) return;
  stopping = true;
  for (const p of procs) if (p.exitCode === null) p.kill();
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);
console.log("API: http://localhost:3000  ·  Dashboard: http://localhost:5173  (Ctrl+C to stop)");
