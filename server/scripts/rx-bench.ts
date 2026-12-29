/**
 * Prescription-reading benchmark: run several providers over the same labelled photos and compare.
 *
 *   npm run rx-bench -w server -- --images <dir> --labels <labels.json> --providers <providers.json> [--out report.md] [--timeout-ms 180000]
 *
 * providers.json: [{name, provider: "ocr"|"openai_compat"|"gemini", url?, model?, apiKeyEnv?, ocrPrompt?}]
 * labels.json:    {"<image file name>": [{name, strength?, dosage?}]}
 *
 * Runs sequentially (one image at a time, one provider at a time) with a per-image timeout, then
 * writes a markdown table and a JSON file with every extracted line. See rx-bench.example/README.md.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { loadDotEnv } from "../src/env.js";
import { dosePerDayFrom } from "../src/modules/whatsapp/nlu.js";
import {
  GEMINI_TESTING_WARNING, RxExtractionError, rxExtractorFromSpec,
  type RxExtractor, type RxLine, type RxMediaType, type RxProvider,
} from "../src/modules/whatsapp/rx.js";

// ---------------------------------------------------------------- input files

export const ProviderEntry = z.object({
  name: z.string().min(1),
  provider: z.enum(["ocr", "openai_compat", "gemini"]),
  url: z.string().optional(),
  model: z.string().optional(),
  /** Name of the env var holding the key (never the key itself). */
  apiKeyEnv: z.string().optional(),
  ocrPrompt: z.string().optional(),
});
export type ProviderEntry = z.infer<typeof ProviderEntry>;
export const ProvidersFile = z.array(ProviderEntry).min(1);

export const LabelLine = z.object({
  name: z.string().min(1),
  strength: z.preprocess((v) => v ?? undefined, z.string().optional()),
  dosage: z.preprocess((v) => v ?? undefined, z.string().optional()),
}).passthrough(); // extra fields (durationDays) are ignored
export type LabelLine = z.infer<typeof LabelLine>;
export const LabelsFile = z.record(z.string(), z.array(LabelLine));

const MEDIA: Record<string, RxMediaType> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" };

// ---------------------------------------------------------------- scoring

export function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

const FORM_WORDS = new Set(["tab", "tabs", "tablet", "cap", "caps", "capsule", "syp", "syr", "syrup", "inj", "injection", "drops", "drop", "susp", "suspension", "t"]);
/** Lower-case words of a medicine name, without dosage forms or pure numbers. */
export function nameWords(name: string): string[] {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w && !FORM_WORDS.has(w) && !/^\d+$/.test(w));
}

/** Case-insensitive; words of 5+ letters may differ by one typo. */
export function wordsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  return a.length >= 5 && b.length >= 5 && levenshtein(a, b) <= 1;
}

/** Every word of the expected name matches some word of the extracted name. */
export function namesMatch(expected: string, got: string): boolean {
  const e = nameWords(expected);
  const g = nameWords(got);
  if (!e.length || !g.length) return false;
  return e.every((w) => g.some((x) => wordsMatch(w, x)));
}

export function normalizeStrengthForScore(s: string | undefined): string {
  return (s ?? "").toLowerCase().replace(/[\s,]/g, "").replace(/gm$/, "g").replace(/i\.?u\.?/, "iu");
}
export function strengthsMatch(expected: string, got: string | undefined): boolean {
  const e = normalizeStrengthForScore(expected);
  const g = normalizeStrengthForScore(got);
  if (!g) return false;
  if (e === g) return true;
  // "625" written without a unit counts as "625mg".
  const num = (x: string) => x.match(/^\d+(?:\.\d+)?/)?.[0];
  return /^\d+(?:\.\d+)?$/.test(g) && num(e) === g || /^\d+(?:\.\d+)?$/.test(e) && num(g) === e;
}

const DOSE_SYNONYMS: [RegExp, string][] = [[/\bbid\b/g, "bd"], [/\btid\b/g, "tds"], [/\bqds\b/g, "qid"], [/\bqd\b/g, "od"], [/-/g, "+"]];
export function normalizeDosageForScore(s: string | undefined): string {
  let d = (s ?? "").toLowerCase().replace(/\./g, "");
  for (const [re, to] of DOSE_SYNONYMS) d = d.replace(re, to);
  return d.replace(/\s+/g, "");
}
/** Same text after normalising (BID = BD, 1-0-1 = 1+0+1), or the same doses per day. */
export function dosagesMatch(expected: string, got: string | undefined): boolean {
  if (!got) return false;
  if (normalizeDosageForScore(expected) === normalizeDosageForScore(got)) return true;
  const a = dosePerDayFrom(expected);
  const b = dosePerDayFrom(got);
  return a !== null && a === b;
}

export interface ImageScore {
  expected: number; extracted: number; matched: number;
  strengthTotal: number; strengthCorrect: number; dosageTotal: number; dosageCorrect: number;
  pairs: { expected: string; got: string | null }[];
}

/** One-to-one greedy matching of expected lines to extracted lines, in order. */
export function scoreImage(expected: LabelLine[], got: RxLine[]): ImageScore {
  const used = new Set<number>();
  const s: ImageScore = { expected: expected.length, extracted: got.length, matched: 0, strengthTotal: 0, strengthCorrect: 0, dosageTotal: 0, dosageCorrect: 0, pairs: [] };
  for (const e of expected) {
    const idx = got.findIndex((g, i) => !used.has(i) && namesMatch(e.name, g.name));
    if (idx < 0) { s.pairs.push({ expected: e.name, got: null }); continue; }
    used.add(idx);
    const g = got[idx]!;
    s.matched++;
    s.pairs.push({ expected: e.name, got: g.name });
    if (e.strength) { s.strengthTotal++; if (strengthsMatch(e.strength, g.strength)) s.strengthCorrect++; }
    if (e.dosage) { s.dosageTotal++; if (dosagesMatch(e.dosage, g.dosage)) s.dosageCorrect++; }
  }
  return s;
}

export interface ProviderSummary {
  name: string; provider: RxProvider; model: string | null;
  images: number; ok: number; errors: number;
  recall: number | null; precision: number | null; strengthAccuracy: number | null; dosageAccuracy: number | null;
  meanLatencyMs: number | null; medianLatencyMs: number | null;
}

const ratio = (n: number, d: number) => (d ? n / d : null);

export function summarize(name: string, provider: RxProvider, model: string | null, runs: ImageRun[]): ProviderSummary {
  const scored = runs.filter((r) => r.score);
  const sum = (k: keyof Omit<ImageScore, "pairs">) => scored.reduce((a, r) => a + r.score![k], 0);
  const lat = runs.filter((r) => r.ok).map((r) => r.latencyMs).sort((a, b) => a - b);
  return {
    name, provider, model,
    images: runs.length,
    ok: runs.filter((r) => r.ok).length,
    errors: runs.filter((r) => !r.ok).length,
    recall: ratio(sum("matched"), sum("expected")),
    precision: ratio(sum("matched"), sum("extracted")),
    strengthAccuracy: ratio(sum("strengthCorrect"), sum("strengthTotal")),
    dosageAccuracy: ratio(sum("dosageCorrect"), sum("dosageTotal")),
    meanLatencyMs: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null,
    medianLatencyMs: lat.length ? lat[Math.floor((lat.length - 1) / 2)]! : null,
  };
}

// ---------------------------------------------------------------- running

export interface ImageRun {
  image: string; ok: boolean; latencyMs: number;
  error?: string; errorReason?: string;
  lines: RxLine[]; notes?: string;
  /** Absent when the image has no label. */
  score?: ImageScore;
}
export interface BenchReport {
  generatedAt: string;
  images: number;
  providers: (ProviderSummary & { runs: ImageRun[] })[];
  warnings: string[];
}

export interface BenchDeps {
  /** Build an extractor for an entry; defaults to the app's own providers. Tests inject fakes. */
  extractorFor?: (p: ProviderEntry, timeoutMs: number) => RxExtractor | undefined;
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  log?: (msg: string) => void;
}

export function defaultExtractorFor(p: ProviderEntry, timeoutMs: number, env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): RxExtractor | undefined {
  const keyEnv = p.apiKeyEnv ?? (p.provider === "gemini" ? "GEMINI_API_KEY" : undefined);
  const apiKey = keyEnv ? env[keyEnv] : undefined;
  if (p.provider === "gemini" && !apiKey) throw new Error(`${p.name}: env ${keyEnv} is not set`);
  return rxExtractorFromSpec({ provider: p.provider, url: p.url, model: p.model, apiKey, ocrPrompt: p.ocrPrompt, timeoutMs, fetch: fetchImpl });
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => { t = setTimeout(() => reject(new RxExtractionError("api", `timed out after ${ms} ms`)), ms); }),
  ]).finally(() => clearTimeout(t));
}

export async function runBench(opts: {
  imagesDir: string; labels: Record<string, LabelLine[]>; providers: ProviderEntry[]; timeoutMs: number;
}, deps: BenchDeps = {}): Promise<BenchReport> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => performance.now());
  const log = deps.log ?? (() => {});
  const warnings: string[] = [];
  const files = readdirSync(opts.imagesDir).filter((f) => MEDIA[extname(f).toLowerCase()]).sort();
  if (!files.length) throw new Error(`no .jpg/.jpeg/.png/.webp/.gif images in ${opts.imagesDir}`);
  for (const f of files) if (!opts.labels[f]) warnings.push(`${f}: no label, not scored`);
  for (const l of Object.keys(opts.labels)) if (!files.includes(l)) warnings.push(`${l}: labelled but no image found`);
  if (opts.providers.some((p) => p.provider === "gemini" || /generativelanguage\.googleapis\.com/.test(p.url ?? ""))) {
    warnings.push(GEMINI_TESTING_WARNING);
  }

  const out: BenchReport["providers"] = [];
  for (const p of opts.providers) {
    const runs: ImageRun[] = [];
    let extractor: RxExtractor | undefined;
    let setupError: string | undefined;
    try {
      extractor = (deps.extractorFor ?? ((e, t) => defaultExtractorFor(e, t, env, deps.fetch)))(p, opts.timeoutMs);
      if (!extractor) setupError = "provider builds no extractor";
    } catch (err) {
      setupError = (err as Error).message;
    }
    for (const f of files) {
      const label = opts.labels[f];
      if (setupError || !extractor) {
        log(`${p.name} ${f}: skipped (${setupError})`);
        runs.push({ image: f, ok: false, latencyMs: 0, error: setupError, lines: [], score: label ? scoreImage(label, []) : undefined });
        continue;
      }
      const image = { base64: readFileSync(join(opts.imagesDir, f)).toString("base64"), mediaType: MEDIA[extname(f).toLowerCase()]! };
      const t0 = now();
      try {
        const r = await withTimeout(extractor.extract(image), opts.timeoutMs);
        const latencyMs = Math.round(now() - t0);
        runs.push({ image: f, ok: true, latencyMs, lines: r.lines, notes: r.notes, score: label ? scoreImage(label, r.lines) : undefined });
        log(`${p.name} ${f}: ${r.lines.length} lines in ${latencyMs} ms`);
      } catch (err) {
        const latencyMs = Math.round(now() - t0);
        runs.push({
          image: f, ok: false, latencyMs, error: (err as Error).message, errorReason: (err as { reason?: string }).reason,
          lines: [], score: label ? scoreImage(label, []) : undefined,
        });
        log(`${p.name} ${f}: error ${(err as Error).message}`);
      }
    }
    const model = p.model ?? null;
    out.push({ ...summarize(p.name, p.provider, model, runs), runs });
  }
  return { generatedAt: new Date().toISOString(), images: files.length, providers: out, warnings };
}

// ---------------------------------------------------------------- report

const pct = (x: number | null) => (x === null ? "–" : `${(x * 100).toFixed(0)}%`);
const ms = (x: number | null) => (x === null ? "–" : `${x}`);
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function renderMarkdown(r: BenchReport): string {
  const lines = [
    "# Prescription-reading benchmark",
    "",
    `${r.images} images · ${r.generatedAt}`,
    "",
    "| Provider | Mode | Model | OK | Errors | Name recall | Name precision | Strength acc. | Dosage acc. | Mean ms | Median ms |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...r.providers.map((p) =>
      `| ${cell(p.name)} | ${p.provider} | ${cell(p.model ?? "default")} | ${p.ok}/${p.images} | ${p.errors} | ${pct(p.recall)} | ${pct(p.precision)} | ${pct(p.strengthAccuracy)} | ${pct(p.dosageAccuracy)} | ${ms(p.meanLatencyMs)} | ${ms(p.medianLatencyMs)} |`),
    "",
    "Name recall = expected medicines found; precision = extracted lines that are expected medicines (case-insensitive, one typo allowed in words of 5+ letters). Strength and dosage accuracy are over matched lines that have a labelled strength/dosage.",
  ];
  if (r.warnings.length) lines.push("", "## Warnings", "", ...r.warnings.map((w) => `- ${w}`));
  for (const p of r.providers) {
    lines.push("", `## ${cell(p.name)}`, "", "| Image | Result | ms | Lines | Missed |", "|---|---|---|---|---|");
    for (const run of p.runs) {
      const got = run.lines.map((l) => [l.name, l.strength, l.dosage].filter(Boolean).join(" ")).join("; ");
      const missed = run.score?.pairs.filter((x) => !x.got).map((x) => x.expected).join(", ") ?? "(no label)";
      lines.push(`| ${cell(run.image)} | ${run.ok ? "ok" : `error: ${cell((run.error ?? "").slice(0, 80))}`} | ${run.latencyMs} | ${cell(got)} | ${cell(missed)} |`);
    }
  }
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------- CLI

export function parseArgs(argv: string[]): { images: string; labels: string; providers: string; out: string; timeoutMs: number } {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const images = get("--images");
  const labels = get("--labels");
  const providers = get("--providers");
  if (!images || !labels || !providers) {
    throw new Error("usage: npm run rx-bench -w server -- --images <dir> --labels <labels.json> --providers <providers.json> [--out report.md] [--timeout-ms 180000]");
  }
  const timeoutMs = Number(get("--timeout-ms") ?? 180_000);
  if (!(timeoutMs > 0)) throw new Error("--timeout-ms must be a positive number");
  return { images, labels, providers, out: get("--out") ?? "rx-bench-report.md", timeoutMs };
}

/** Run from the CLI. Relative paths are taken from where `npm run` was started (INIT_CWD). */
export async function main(argv: string[], deps: BenchDeps & { cwd?: string } = {}): Promise<{ md: string; json: string; report: BenchReport }> {
  const a = parseArgs(argv);
  const base = deps.cwd ?? process.env.INIT_CWD ?? process.cwd();
  const abs = (p: string) => (isAbsolute(p) ? p : resolve(base, p));
  const providers = ProvidersFile.parse(JSON.parse(readFileSync(abs(a.providers), "utf8")));
  const labels = LabelsFile.parse(JSON.parse(readFileSync(abs(a.labels), "utf8")));
  const report = await runBench({ imagesDir: abs(a.images), labels, providers, timeoutMs: a.timeoutMs }, deps);
  const md = abs(a.out);
  const json = md.replace(/\.md$/i, "") + ".json";
  mkdirSync(dirname(md), { recursive: true });
  writeFileSync(md, renderMarkdown(report));
  writeFileSync(json, JSON.stringify(report, null, 2));
  return { md, json, report };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  loadDotEnv();
  main(process.argv.slice(2), { log: (m) => console.log(m) })
    .then(({ md, json, report }) => {
      for (const w of report.warnings) console.warn(`warning: ${w}`);
      console.log(`\nWrote ${md} and ${json}`);
    })
    .catch((err) => {
      console.error((err as Error).message);
      process.exitCode = 1;
    });
}
