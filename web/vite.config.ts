import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL(".", import.meta.url));

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? listFiles(p) : [p];
  });
}

/** Emits dist/sw.js whose precache list is every built asset plus the public/ files. */
function swPlugin(): Plugin {
  return {
    name: "ams-service-worker",
    apply: "build",
    generateBundle(_opts, bundle) {
      const publicDir = join(root, "public");
      const publicFiles = listFiles(publicDir).map((p) => "/" + relative(publicDir, p).split("\\").join("/"));
      const built = Object.keys(bundle).map((f) => "/" + f);
      const precache = [...new Set(["/", "/index.html", ...built, ...publicFiles])].filter((f) => f !== "/sw.js").sort();
      const version = createHash("sha256").update(precache.join("\n")).digest("hex").slice(0, 12);
      const source = readFileSync(join(root, "src/sw-template.js"), "utf8")
        .replace("__VERSION__", version)
        .replace("__PRECACHE__", JSON.stringify(precache, null, 2));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

// API_PORT points the /api proxy at another API port (the e2e tests run one on 3100); default 3000.
const apiPort = Number(process.env.API_PORT) || 3000;
const apiProxy = { "/api": { target: `http://localhost:${apiPort}`, changeOrigin: true } };

export default defineConfig({
  plugins: [react(), swPlugin()],
  server: { port: 5173, proxy: apiProxy },
  preview: { proxy: apiProxy },
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
  },
});
