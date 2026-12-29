import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ProvidersFile, defaultExtractorFor, dosagesMatch, levenshtein, main, namesMatch, parseArgs, scoreImage, strengthsMatch, summarize, wordsMatch,
} from "../scripts/rx-bench.js";
import type { RxExtractor } from "../src/modules/whatsapp/rx.js";

describe("rx-bench scoring", () => {
  it("levenshtein and one-typo matching only for words of 5+ letters", () => {
    expect(levenshtein("augmentin", "augmentim")).toBe(1);
    expect(levenshtein("", "abc")).toBe(3);
    expect(wordsMatch("panadol", "panadal")).toBe(true);
    expect(wordsMatch("panadol", "panaxal")).toBe(false);
    expect(wordsMatch("risek", "risel")).toBe(true);
    expect(wordsMatch("flagl", "flagyl")).toBe(true);
    expect(wordsMatch("ors", "orz")).toBe(false); // short words must be exact
  });

  it("names match case-insensitively, ignoring forms and numbers", () => {
    expect(namesMatch("Augmentin", "AUGMENTIN")).toBe(true);
    expect(namesMatch("Augmentin", "Tab. Augmentim")).toBe(true);
    expect(namesMatch("Norvasc 5", "Norvasc")).toBe(true);
    expect(namesMatch("Panadol Extra", "Panadol")).toBe(false);
    expect(namesMatch("Panadol", "Panadol Extra")).toBe(true);
    expect(namesMatch("Brufen", "Ponstan")).toBe(false);
    expect(namesMatch("Tab", "Tab")).toBe(false);
  });

  it("strength and dosage equivalence", () => {
    expect(strengthsMatch("625mg", "625 mg")).toBe(true);
    expect(strengthsMatch("625mg", "625")).toBe(true);
    expect(strengthsMatch("1g", "1 gm")).toBe(true);
    expect(strengthsMatch("200000IU", "2,00,000 I.U.")).toBe(true);
    expect(strengthsMatch("500mg", "250mg")).toBe(false);
    expect(strengthsMatch("500mg", undefined)).toBe(false);
    expect(dosagesMatch("1+0+1", "1-0-1")).toBe(true);
    expect(dosagesMatch("BD", "BID")).toBe(true);
    expect(dosagesMatch("BD", "1+0+1")).toBe(true); // same doses per day
    expect(dosagesMatch("TDS", "t.i.d.")).toBe(true);
    expect(dosagesMatch("TDS", "BD")).toBe(false);
    expect(dosagesMatch("OD", undefined)).toBe(false);
  });

  it("scoreImage matches one-to-one and counts strength/dosage only on matched lines", () => {
    const s = scoreImage(
      [{ name: "Augmentin", strength: "625mg", dosage: "1+0+1" }, { name: "Panadol", strength: "500mg" }, { name: "Risek", dosage: "OD" }],
      [{ name: "Augmentim", strength: "625", dosage: "BD" }, { name: "Panadol", strength: "650mg" }, { name: "Panadol" }, { name: "Xyz" }],
    );
    expect(s).toMatchObject({ expected: 3, extracted: 4, matched: 2, strengthTotal: 2, strengthCorrect: 1, dosageTotal: 1, dosageCorrect: 1 });
    expect(s.pairs).toEqual([{ expected: "Augmentin", got: "Augmentim" }, { expected: "Panadol", got: "Panadol" }, { expected: "Risek", got: null }]);
    const sum = summarize("x", "ocr", null, [{ image: "a", ok: true, latencyMs: 10, lines: [], score: s }, { image: "b", ok: false, latencyMs: 30, lines: [] }]);
    expect(sum).toMatchObject({ images: 2, ok: 1, errors: 1, recall: 2 / 3, precision: 0.5, strengthAccuracy: 0.5, dosageAccuracy: 1, meanLatencyMs: 10 });
  });

  it("argument and providers file validation", () => {
    expect(() => parseArgs(["--images", "x"])).toThrow(/usage/);
    expect(parseArgs(["--images", "i", "--labels", "l", "--providers", "p"])).toMatchObject({ out: "rx-bench-report.md", timeoutMs: 180000 });
    expect(() => ProvidersFile.parse([{ name: "a", provider: "claude" }])).toThrow();
    const example = JSON.parse(readFileSync(new URL("../scripts/rx-bench.example/providers.json", import.meta.url), "utf8"));
    expect(ProvidersFile.parse(example).map((p) => p.provider)).toEqual(["ocr", "ocr", "ocr", "openai_compat", "gemini"]);
  });
});

describe("rx-bench end to end (fake providers, no network)", () => {
  it("runs every provider over every image sequentially, with timeouts, and writes md + json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rx-bench-"));
    const images = join(dir, "imgs");
    mkdirSync(images);
    writeFileSync(join(images, "rx-001.jpg"), "fake-jpeg-1");
    writeFileSync(join(images, "rx-002.png"), "fake-png-2");
    writeFileSync(join(images, "notes.txt"), "ignored");
    writeFileSync(join(dir, "labels.json"), JSON.stringify({
      "rx-001.jpg": [{ name: "Augmentin", strength: "625mg", dosage: "1+0+1" }, { name: "Panadol", strength: "500mg", dosage: "TDS" }],
      "rx-002.png": [{ name: "Norvasc", strength: "5mg", dosage: "1+0+0" }],
      "rx-999.jpg": [{ name: "Missing" }],
    }));
    writeFileSync(join(dir, "providers.json"), JSON.stringify([
      { name: "ocr-fake", provider: "ocr", url: "http://fake-ocr/v1", model: "glm-ocr:q8_0" },
      { name: "slow", provider: "openai_compat", url: "http://fake-slow/v1" },
      { name: "gemini-test", provider: "gemini", apiKeyEnv: "NO_SUCH_KEY" },
    ]));

    // OCR provider runs the real OcrRxExtractor against a fake fetch returning transcripts.
    const transcripts: Record<string, string> = {
      [Buffer.from("fake-jpeg-1").toString("base64")]: "Rx\n1. Tab. Augmentin 625mg 1+0+1 x 5 days\n2. Tab. Panadol 500mg TDS\n3. Tab. Extra 10mg OD",
      [Buffer.from("fake-png-2").toString("base64")]: "Tab Norvasc 5mg 1+0+0",
    };
    const calls: string[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push(url);
      const body = JSON.parse(String(init.body));
      const b64 = String(body.messages[0].content[0].image_url.url).split(",")[1]!;
      return new Response(JSON.stringify({ choices: [{ message: { content: transcripts[b64] }, finish_reason: "stop" }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const never: RxExtractor = { extract: () => new Promise(() => {}) };

    let t = 0;
    const { md, json, report } = await main(
      ["--images", "imgs", "--labels", "labels.json", "--providers", "providers.json", "--out", "out/report.md", "--timeout-ms", "50"],
      {
        cwd: dir,
        env: {},
        fetch: fakeFetch,
        now: () => (t += 100),
        extractorFor: (p, timeoutMs) => {
          if (p.name === "slow") return never;
          return defaultExtractorFor(p, timeoutMs, {}, fakeFetch);
        },
      },
    );

    expect(calls).toEqual(["http://fake-ocr/v1/chat/completions", "http://fake-ocr/v1/chat/completions"]);
    const [ocr, slow, gem] = report.providers;
    expect(ocr).toMatchObject({ name: "ocr-fake", ok: 2, errors: 0, recall: 1, precision: 0.75, strengthAccuracy: 1, dosageAccuracy: 1, meanLatencyMs: 100 });
    expect(ocr!.runs[0]!.lines.map((l) => l.name)).toEqual(["Augmentin", "Panadol", "Extra"]);
    expect(slow).toMatchObject({ ok: 0, errors: 2, recall: 0, precision: null });
    expect(slow!.runs[0]!.error).toMatch(/timed out after 50 ms/);
    expect(gem).toMatchObject({ ok: 0, errors: 2 });
    expect(gem!.runs[0]!.error).toMatch(/NO_SUCH_KEY is not set/);
    expect(report.warnings).toEqual(expect.arrayContaining(["rx-999.jpg: labelled but no image found", expect.stringMatching(/TESTING/)]));

    const mdText = readFileSync(md, "utf8");
    expect(mdText).toContain("| ocr-fake | ocr | glm-ocr:q8_0 | 2/2 | 0 | 100% | 75% | 100% | 100% | 100 | 100 |");
    expect(mdText).toContain("| slow | openai_compat | default | 0/2 | 2 | 0% | – |");
    expect(json).toBe(join(dir, "out", "report.json"));
    expect(JSON.parse(readFileSync(json, "utf8")).providers[0].runs[1].lines[0]).toEqual({ name: "Norvasc", strength: "5mg", dosage: "1+0+0" });
  });
});
