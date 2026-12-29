/**
 * `ocr` provider: a two-stage pipeline for small OCR-specialist models that output text or
 * markdown rather than JSON (GLM-OCR 0.9B, PaddleOCR-VL 0.9B), served behind an OpenAI-compatible
 * API by Ollama or vLLM.
 *
 *   1. The image goes to the model with a plain transcription prompt (no response_format).
 *   2. parsePrescriptionText(), a deterministic parser below, turns the transcript into RxLine[].
 *
 * The raw transcript (first 500 chars) is attached to notes so the pharmacist can compare it with
 * the photo. As with every provider, each line still waits for pharmacist approval.
 */
import { chatWithImage, RX_DEFAULT_TIMEOUT_MS, RX_DEFAULT_URL } from "./openaiCompat.js";
import { RxExtractionError, type RxExtractor, type RxImage, type RxLine, type RxResult } from "./types.js";

/**
 * Default OCR model: GLM-OCR (MIT) on Ollama, 8-bit quantised (~1.6 GB), the smallest tag and the
 * best fit for a CPU-only PC. Check the exact tag with `ollama list` or the Ollama library page
 * (tags seen: `glm-ocr`, `glm-ocr:q8_0`, `glm-ocr:bf16`).
 */
export const RX_OCR_DEFAULT_MODEL = "glm-ocr:q8_0";

/** GLM-OCR's documented prompt for plain text recognition. */
export const GLM_OCR_PROMPT = "Text Recognition:";
export const GENERIC_OCR_PROMPT =
  "Transcribe this prescription exactly as written, line by line. Keep medicine names, strengths, doses, durations and quantities exactly. Do not translate, explain or add anything.";

export function ocrPromptFor(model: string): string {
  return /glm-?ocr/i.test(model) ? GLM_OCR_PROMPT : GENERIC_OCR_PROMPT;
}

export const TRANSCRIPT_NOTE_CHARS = 500;

export interface OcrRxOptions {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  /** Override the stage-1 prompt (env RX_OCR_PROMPT). Defaults to ocrPromptFor(model). */
  prompt?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class OcrRxExtractor implements RxExtractor {
  readonly baseUrl: string;
  readonly model: string;
  readonly prompt: string;
  private apiKey?: string;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(opts: OcrRxOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? RX_DEFAULT_URL).replace(/\/+$/, "");
    this.model = opts.model ?? RX_OCR_DEFAULT_MODEL;
    this.prompt = opts.prompt ?? ocrPromptFor(this.model);
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? RX_DEFAULT_TIMEOUT_MS;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  async extract(image: RxImage): Promise<RxResult> {
    const { text, finishReason } = await chatWithImage(
      { baseUrl: this.baseUrl, model: this.model, apiKey: this.apiKey, timeoutMs: this.timeoutMs, fetch: this.fetchImpl },
      image,
      { user: this.prompt, maxTokens: 2000 },
    );
    if (!text || !text.trim()) throw new RxExtractionError("no_output", "empty transcript");
    const result = transcriptToRxResult(text);
    if (finishReason === "length") result.notes = `Transcript was cut off; check the photo. ${result.notes ?? ""}`.trim();
    return result;
  }
}

/** Stage 2 plus the notes: lines parsed from the transcript, transcript attached for the pharmacist. */
export function transcriptToRxResult(transcript: string): RxResult {
  const clean = stripModelWrapping(transcript);
  const lines = parsePrescriptionText(clean);
  const short = clean.length > TRANSCRIPT_NOTE_CHARS ? clean.slice(0, TRANSCRIPT_NOTE_CHARS) + "…" : clean;
  const notes = [
    lines.length ? null : "No medicine lines recognised in the transcript.",
    `OCR transcript (check against the photo): ${short}`,
  ].filter(Boolean).join(" ");
  return { lines, notes };
}

/** Remove ``` fences and <think> blocks some models add around the transcript. */
function stripModelWrapping(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```[a-z]*\n?/gi, "")
    .trim();
}

// ---------------------------------------------------------------- Stage 2: deterministic parser

const NUM_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fourteen: 14, ek: 1, aik: 1, do: 2, teen: 3,
};

/** Dosage form prefixes. Single-letter `T` only with a dot ("T. Panadol"). OCR variants: lnj, 5yp, Tb. */
const FORM_RE =
  /^(?:tab(?:let)?s?|tb|t\.|cap(?:sule)?s?|[s5]y[pr](?:up)?|syrup|inj(?:ection)?|[l1]nj|drops?|gtt|susp(?:ension)?|oint(?:ment)?|cream|gel|sachet|neb(?:ulis(?:e|ation))?|inh(?:aler)?|lotion|supp)(?![a-z])\.?[,:]?\s*/i;
/** Route / instruction words that are not part of a medicine name. */
const NAME_NOISE_RE = /\b(?:apply|use|local(?:ly)?|iv|im|sc|s\/c|i\/v|i\/m|oral(?:ly)?|po|p\/o|take)\b\.?/gi;
/** Form words that can follow a name ("Panadol tab 500mg") and are dropped from the name. */
const FORM_WORD_RE = /\b(?:tab(?:let)?s?|caps?(?:ule)?s?|syrup|syp|syr|inj(?:ection)?|drops?|susp(?:ension)?)\b\.?/gi;

const STRENGTH_RE =
  /(?<![\d.,/])(\d[\d,]*(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?)\s*(mcg|µg|ug|mg|gm|g|i\.?u\.?|units?|%)(?:\s*\/\s*(\d+(?:\.\d+)?)?\s*ml)?(?![a-z])/i;

const AMOUNT = String.raw`(?:(?:\d+(?:\.\d+)?|1\/2|half|one|two|ek|aik|do)\s*(?:tabs?|tablets?|caps?|capsules?|tsp|teaspoons?|tbsp|ml|puffs?|drops?|goli|golian|sachets?|spoons?|chamach)\s*)`;
const MEAL = String.raw`(?:\s*[(,]?\s*(?:a\/?c|p\/?c|after\s+(?:meals?|food|breakfast|lunch|dinner)|before\s+(?:meals?|food|breakfast|lunch|dinner|sleep)|with\s+(?:meals?|food)|empty\s+stomach|khane?\s+(?:ke|se)\s+(?:baad|bad|pehle|pehlay)|nashte?\s+(?:ke|se)\s+(?:baad|pehle))\s*\)?)`;
const FREQ = [
  String.raw`\d(?:\.5)?\s*[+-]\s*\d(?:\.5)?\s*[+-]\s*\d(?:\.5)?(?:\s*[+-]\s*\d(?:\.5)?)?(?![\d\/])`,
  String.raw`(?:once|twice|thrice|one|two|three|four)\s+(?:a\s+)?(?:daily|day|weekly|week)`,
  String.raw`(?:once|twice|thrice|1|2|3|4)\s*(?:times?\s*)?(?:a\s+)?(?:daily|day|per\s+day|weekly)`,
  String.raw`q\s?\d{1,2}\s?h|\d{1,2}\s*hourly`,
  String.raw`subah\s*(?:[,+]|aur|or)?\s*dopahar\s*(?:[,+]|aur|or)?\s*sham(?:\s+ko)?`,
  String.raw`subah\s*(?:[,+]|aur|or)?\s*(?:sham|raat)(?:\s+ko)?`,
  String.raw`raat\s+ko(?:\s+sone\s+se\s+pehle)?|raat|subah|nihar\s+munh`,
  String.raw`(?:at\s+)?(?:night|bed\s?time)|(?:in\s+the\s+)?morning`,
  String.raw`(?:od|bd|bid|tds|tid|qid|qds|hs|sos|prn|stat|ow|daily|weekly|alternate\s+days?)`,
].join("|");
const DOSAGE_RE = new RegExp(String.raw`(?<![\w])(${AMOUNT}?(?:${FREQ})(?![a-z])${MEAL}?|${AMOUNT}${MEAL})`, "i");

const unitDays = (n: number, unit: string) => {
  const u = unit.toLowerCase();
  return /^(w|wk|week|haft)/.test(u) ? n * 7 : /^(m|mah)/.test(u) ? n * 30 : n;
};
const DURATION_RES: { re: RegExp; days: (m: RegExpMatchArray) => number | null }[] = [
  // 5/7 = 5 days, 2/52 = 2 weeks, 1/12 = 1 month
  { re: /(?<![\d/.])(\d{1,2})\s*\/\s*(7|52|12)(?![\d/])/, days: (m) => Number(m[1]) * ({ "7": 1, "52": 7, "12": 30 } as Record<string, number>)[m[2]!]! },
  // x 5 days, for 2 weeks, 10 din, x5d, 1 month
  {
    re: /(?<![\w.+/-])(?:x\s*|for\s+)?(\d{1,3})(?:\s*(days?|din|weeks?|wks?|hafte?|haftay|months?|mahin[ae])|(d|w))(?![a-z])/i,
    days: (m) => unitDays(Number(m[1]), m[2] ?? m[3]!),
  },
  // for one week, x two days
  {
    re: /\b(?:for|x)\s+(a|an|one|two|three|four|five|six|seven|ten|fourteen)\s+(days?|weeks?|months?)\b/i,
    days: (m) => unitDays(NUM_WORDS[m[1]!.toLowerCase()]!, m[2]!),
  },
  // Roman Urdu: do din, ek hafta, teen mahine
  {
    re: /\b(ek|aik|do|teen)\s+(din|hafte?|hafta|haftay|mahin[ae]|mahina)\b/i,
    days: (m) => unitDays(NUM_WORDS[m[1]!.toLowerCase()]!, m[2]!),
  },
];

/** Quantity markers that are unambiguous; taken before the dosage. */
const QTY_PRE_RES: RegExp[] = [
  /#\s*(\d{1,3})\b/,
  /\b(?:qty|no)\.?\s*:?\s*(\d{1,3})\b/i,
  /(?:^|\s)x\s*(\d{1,3})(?![\d/.])/i,
];
/** "10 tabs", "(10)": taken after the dosage so "1 tab at night" stays a dosage. */
const QTY_POST_RES: RegExp[] = [
  /\b([2-9]|\d{2,3})\s*(?:tabs?|tablets?|caps?|capsules?|sachets?|inj(?:ections?)?)\b/i,
  /\(\s*(\d{1,3})\s*\)/,
];
/** Bottle sizes ("60ml", "120 ml") are dropped from the name; the pharmacist picks the pack. */
const PACK_RE = /(?<![\d.])\d{1,4}\s*ml\b/i;

/** Lines that are letterhead, patient details, signatures or advice, not medicines. */
const SKIP_RES: RegExp[] = [
  /^(?:dr|doctor|prof|assoc|asst)\b\.?/i,
  /\b(?:mbbs|fcps|mrcp|frcs|mcps|d\.?ch|dch|pmdc|pmc|consultant|specialist|physician|surgeon|gynaecologist|paediatrician|house officer|professor)\b/i,
  /\b(?:clinic|hospital|medical (?:centre|center|complex|college)|polyclinic|maternity|dispensary|laboratory|diagnostic|timings?|opd|evening|sunday|closed)\b/i,
  /\b(?:ph|phone|tel|cell|mob(?:ile)?|contact|whatsapp|email|e-mail|www|https?)\b|@|\.com\b/i,
  /(?:\+92|\b0)\s?3\d{2}[\s-]?\d{7}\b|\b0\d{2,3}[\s-]?\d{6,8}\b|\b\d{4}[\s-]\d{7}\b/,
  /\b\d{1,2}\s*[/.-]\s*\d{1,2}\s*[/.-]\s*\d{2,4}\b|\bdate\b/i,
  /\bmr\.|\bms\.|\b\d{1,3}\s*\/?\s*(?:y|yr|yrs|years?)\b|\b\d{1,3}\s*\/\s*[mf]\b/i,
  /\b(?:name|patient|pt|age|sex|gender|m\/f|mrs|miss|s\/o|d\/o|w\/o|address|reg(?:istration)?|mr\s?no|cnic|yrs?|years? old|weight|wt|ht|height|bp|pulse|temp|spo2)\b/i,
  /^(?:c\/o|dx|diagnosis|impression|complaints?|history|hx|o\/e|exam|inv(?:estigations?)?|tests?|lab|x-?ray|usg|cbc|lft|rft|advice|adv|follow\s?up|f\/u|review|next visit|allerg|avoid|plenty|steam|gargles?|rest|diet|signature|sign|stamp|note|repeat|come|visit|walk|exercise|drink)\b/i,
  /\b(?:road|rd\.|street|st\.|block|sector|phase|plaza|bazar|bazaar|chowk|town|colony|lahore|karachi|islamabad|rawalpindi|peshawar|multan|faisalabad|quetta|hyderabad|gujranwala|sialkot|pakistan)\b/i,
];
const RX_SYMBOL_ONLY = /^(?:r\s*x|℞|r\/|rx\.)\s*[:.)-]?$/i;
const RX_PREFIX = /^(?:rx|℞|r\/)\s*[:.)-]?\s+/i;
const NUMBERING = /^(?:\(?\d{1,2}\s*[.)\]:]\s*|\d{1,2}\s*-\s+(?=[a-z])|\(\d{1,2}\)\s*|[ivx]{1,4}[.)]\s+)/i;
/** Words that begin a dosage/advice continuation rather than a new medicine. */
const NOT_A_NAME = /^(?:od|bd|bid|tds|tid|qid|qds|hs|sos|prn|stat|x|for|and|then|after|before|with|at|in|once|twice|thrice|daily|weekly|subah|sham|raat|dopahar|khane|nashte|nihar|morning|night|bedtime|half|one|two|three|ek|aik|do|teen|empty|continue|cont|same|ditto|qty|no|days?|weeks?|months?|tabs?|caps?|ml|tsp|goli|times?|e\.?g)\b/i;

/** Normalise markdown and common OCR slips before parsing. */
export function normalizeTranscript(text: string): string[] {
  return text
    .replace(/\r/g, "")
    .split("\n")
    .flatMap((raw) => {
      let l = raw
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<\/?[a-z][^>]*>/gi, " ")
        .replace(/\*\*|__|`/g, "")
        .replace(/^\s*#{1,6}\s*/, "")
        .replace(/^\s*(?:[-*•·▪►>]|\d{1,2}\s*[.)])?\s*\[\s?[x ]?\]\s*/i, "")
        .replace(/^\s*[-*•·▪►>]\s+/, "");
      if (/^\s*\|?\s*:?-{3,}/.test(l)) return [];
      l = l.replace(/\|/g, " ");
      l = l
        .replace(/½/g, "0.5").replace(/¼/g, "0.25")
        .replace(/[–—]/g, "-")
        .replace(/×/g, "x")
        // "1/2+0+1/2" → "0.5+0+0.5"
        .replace(/(?<![\d/])1\/2(?=\s*[+-]\s*\d)|(?<=\d\s*[+-]\s*)1\/2(?![\d/])/g, "0.5")
        // OCR: l/I/| for 1 and o/O for 0 inside "1+0+1" style dosages.
        .replace(/(?<![a-z])([0-2lIoO|](?:\s*[+]\s*[0-2lIoO|]){2,3})(?![a-z])/gi, (m) => m.replace(/[lI|]/g, "1").replace(/[oO]/g, "0"))
        // OCR letter/digit mix-ups in strengths (seen in the GLM-OCR bench): "Smg" → "5mg",
        // "62Smg" → "625mg", "4OOmg" → "400mg", "l0mg" → "10mg".
        .replace(/(?<![a-z])([0-9SsOoIlBZz]*[0-9Ss][0-9SsOoIlBZz]*(?:\.[0-9]+)?|[Zz][0-9Oo]+)\s?(mg|mcg|ml|iu)\b/g, (_m, num: string, unit: string) =>
          num.replace(/[Ss]/g, "5").replace(/[Oo]/g, "0").replace(/[Il]/g, "1").replace(/B/g, "8").replace(/[Zz]/g, "2") + unit)
        // Cursive form prefixes misread: "Fab."/"Jab." → "Tab.", "Lyp."/"Syb." → "Syp.".
        .replace(/^((?:\d{1,2}\s*[.)]\s*)?)(?:Fab|Jab|Iab|Tah|Tob)\.?(?=\s)/, "$1Tab.")
        .replace(/^((?:\d{1,2}\s*[.)]\s*)?)(?:Lyp|Syb|Sup|Sgp)\.?(?=\s)/, "$1Syp.")
        // Cursive frequency codes misread: "T19S"/"TOS"/"T.S" → TDS, "8D"/"B0" → BD, "0D" → OD.
        .replace(/\bT[0-9IlOD.]{1,2}S\b/g, "TDS")
        .replace(/\b(?:8D|B0|8O)\b/g, "BD")
        .replace(/\b0D\b/g, "OD")
        // Dotted abbreviations: "b.d." → "bd", "t.d.s" → "tds", "h.s." → "hs".
        .replace(/\b([a-z])\.\s?([a-z])\.(?:\s?([a-z])\.?)?(?=\s|$|[,;)])/gi, (_m, a: string, b: string, c?: string) => a + b + (c ?? ""))
        // Roman Urdu spelling variants → one spelling.
        .replace(/\b(?:subha|subh|sobah|subhe|suba)\b/gi, "subah")
        .replace(/\b(?:shaam|shām)\b/gi, "sham")
        .replace(/\b(?:dopehar|dopaher|dophar|dopahr)\b/gi, "dopahar")
        .replace(/\b(?:rat|raath)\s+ko\b/gi, "raat ko")
        .replace(/\s+/g, " ")
        .trim();
      return l ? splitMultiple(l) : [];
    });
}

/** "Tab A 5mg OD, Cap B 20mg BD" → two lines. Only at a separator followed by an abbreviated form. */
function splitMultiple(line: string): string[] {
  return line.split(/[;,]\s*(?=(?:tab|cap|syp|syr|inj|susp)\b\.?\s*[a-z])/i).map((s) => s.trim()).filter(Boolean);
}

function hasLatin(s: string) {
  return /[a-z]{2}/i.test(s);
}

function isSkippable(line: string): boolean {
  if (RX_SYMBOL_ONLY.test(line)) return true;
  if (!hasLatin(line) && !/\d\s*[+-]\s*\d/.test(line)) return true; // Urdu-only or noise
  return SKIP_RES.some((re) => re.test(line));
}

interface Parsed { name: string; strength?: string; dosage?: string; durationDays?: number; qty?: number; hasDetail: boolean }

/** Pull strength, dosage, duration and quantity out of the text after the form prefix. */
function parseBody(body: string): Parsed {
  let rest = ` ${body} `;
  const spans: number[] = [];
  const take = (re: RegExp): RegExpMatchArray | null => {
    const m = rest.match(re);
    if (!m || m.index === undefined) return null;
    spans.push(m.index);
    rest = rest.slice(0, m.index) + " ".repeat(m[0].length) + rest.slice(m.index + m[0].length);
    return m;
  };

  const sm = take(STRENGTH_RE);
  const strength = sm ? normalizeStrength(sm[0]) : undefined;
  let durationDays: number | undefined;
  for (const d of DURATION_RES) {
    const m = take(d.re);
    if (m) { durationDays = d.days(m) ?? undefined; break; }
  }
  let qty: number | undefined;
  for (const re of QTY_PRE_RES) {
    const m = take(re);
    if (m) { qty = Number(m[1]); break; }
  }
  const dm = take(DOSAGE_RE);
  const dosage = dm ? dm[0].replace(/[()]/g, " ").replace(/\s+/g, " ").replace(/^[\s,]+|[\s,]+$/g, "").trim() : undefined;
  if (qty === undefined) {
    for (const re of QTY_POST_RES) {
      const m = take(re);
      if (m) { qty = Number(m[1]); break; }
    }
  }
  take(PACK_RE);

  const firstDetail = spans.length ? Math.min(...spans) : rest.length;
  let name = rest.slice(0, firstDetail).replace(FORM_WORD_RE, " ").replace(NAME_NOISE_RE, " ");
  name = cleanName(name);
  let bareStrength = strength;
  // "Norvasc 5", "Augmentin 625": a bare number right after the name is the strength. Any other
  // number ends the name ("ORS 1 sachet after every motion" → "ORS").
  const words = name ? name.split(" ") : [];
  const firstNum = words.findIndex((w, i) => i > 0 && /^\d/.test(w));
  if (firstNum > 0) {
    const numWord = words[firstNum]!;
    if (firstNum === words.length - 1 && /^\d{1,4}(?:\.\d+)?$/.test(numWord) && !bareStrength) bareStrength = numWord;
    name = words.slice(0, firstNum).join(" ");
  }
  return {
    name,
    strength: bareStrength,
    dosage: dosage || undefined,
    durationDays,
    qty,
    // A bare number alone ("TLC 7000") is not enough to call a line a medicine.
    hasDetail: !!(strength || dosage || durationDays || qty),
  };
}

function normalizeStrength(s: string): string {
  return s.replace(/\s+/g, "").replace(/,/g, "").replace(/i\.?u\.?/i, "IU").replace(/^(.*?)(units?)$/i, "$1 $2");
}

function cleanName(raw: string): string {
  let n = raw
    .replace(/[()[\]{}"“”]/g, " ")
    .replace(/^[\s.,:;-]+|[\s.,:;-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  n = n.replace(/^0(?=[a-z]{2})/i, "O");
  // OCR digits inside words: "Omepraz0le" → "Omeprazole", "Panado1" → "Panadol".
  n = n.split(" ").map((w) => (/[a-z]{2}/i.test(w) && !/^\d/.test(w) ? w.replace(/(?<=[a-z])0(?=[a-z])/gi, "o").replace(/(?<=[a-z]{2})1$/i, "l") : w)).join(" ");
  // Keep at most 4 words: anything longer is probably advice text glued on.
  return n.split(" ").slice(0, 4).join(" ");
}

/**
 * Turn an OCR transcript of a Pakistani prescription into draft lines. Deterministic and
 * conservative: it skips letterhead, patient details and advice, and the pharmacist reviews
 * every line anyway.
 */
export function parsePrescriptionText(text: string): RxLine[] {
  const out: (RxLine & { _detail: boolean })[] = [];
  let last: (RxLine & { _detail: boolean }) | undefined;

  for (let line of normalizeTranscript(text)) {
    line = line.replace(RX_PREFIX, "").trim();
    const numbered = NUMBERING.test(line);
    line = line.replace(NUMBERING, "").replace(RX_PREFIX, "").trim();
    if (!line) continue;
    const formMatch = line.match(FORM_RE);
    if (!formMatch && isSkippable(line)) continue;
    const body = formMatch ? line.slice(formMatch[0].length) : line;
    const p = parseBody(body);
    const startsLikeName = !!p.name && /^[a-z]/i.test(p.name) && p.name.replace(/[^a-z]/gi, "").length >= 3 && !NOT_A_NAME.test(p.name);

    if (formMatch || (startsLikeName && (numbered || p.hasDetail))) {
      if (!startsLikeName) continue; // a form with no readable name: leave it to the pharmacist
      last = { name: p.name, strength: p.strength, dosage: p.dosage, durationDays: p.durationDays, qty: p.qty, _detail: p.hasDetail };
      out.push(last);
      continue;
    }
    // Continuation line ("1+0+1 x 5 days" under the medicine): fill what the previous line lacks.
    if (last && !startsLikeName && p.hasDetail) {
      last.strength ??= p.strength;
      last.dosage ??= p.dosage;
      last.durationDays ??= p.durationDays;
      last.qty ??= p.qty;
      continue;
    }
  }
  return out.map(({ _detail, ...l }) => {
    const r: RxLine = { name: l.name };
    if (l.strength) r.strength = l.strength;
    if (l.dosage) r.dosage = l.dosage;
    if (l.durationDays) r.durationDays = l.durationDays;
    if (l.qty) r.qty = l.qty;
    return r;
  });
}
