/**
 * Deterministic NLU for WhatsApp messages in Roman Urdu, Urdu script and English.
 * No AI here: keyword sets and small grammars only, so behaviour is predictable and testable.
 */

export type Lang = "roman_ur" | "ur" | "en";
export type QtyUnit = "unit" | "strip" | "box";
export type Fulfilment = "pickup" | "delivery";
export type PaymentChoice = "cash" | "card" | "jazzcash" | "easypaisa";

export interface ParsedLine {
  /** Medicine name as written, cleaned of quantity / filler words, e.g. "norvasc 5". */
  name: string;
  qty: number;
  /** undefined when the customer gave no unit ("Panadol", "Panadol 2"). */
  unit?: QtyUnit;
  /** true when the customer wrote a number ("2 patte"), false when qty 1 was assumed. */
  qtyGiven: boolean;
  /** The segment of the message this line came from. */
  raw: string;
}

export type Intent =
  | { kind: "stop" }
  | { kind: "start" }
  | { kind: "yes" }
  | { kind: "no" }
  | { kind: "greeting" }
  | { kind: "fulfilment"; value: Fulfilment }
  | { kind: "payment"; value: PaymentChoice }
  | { kind: "address"; address: string }
  | { kind: "order"; lines: ParsedLine[] }
  | { kind: "unknown" };

// ---------------------------------------------------------------- normalisation

const URDU_DIGITS: Record<string, string> = {
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
};

const URDU_RE = /[\u0600-\u06FF]/;

/** Lowercase, Urdu digits → ASCII, punctuation → space, collapse whitespace. Keeps Urdu letters. */
export function normalize(text: string): string {
  return text
    .replace(/[۰-۹٠-٩]/g, (d) => URDU_DIGITS[d] ?? d)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "") // Urdu diacritics (zer, zabar, ...)
    .replace(/[!?.,;:"'`()\[\]{}،۔؟*_~]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const tokens = (norm: string): string[] => (norm ? norm.split(" ") : []);

// ---------------------------------------------------------------- vocabularies

/** Words that may pad a yes/no/stop reply without changing it. */
const FILLER = new Set([
  "please", "plz", "pls", "g", "jee", "ji", "sir", "sahab", "bhai", "zaroor", "zarur", "bilkul", "theek", "thik",
  "hai", "he", "sure", "jaldi", "jee", "shukriya", "thanks", "thank", "you", "karo", "kar", "do", "dein", "den",
  "dena", "hain", "jazakallah", "جی", "ہے", "شکریہ", "پلیز", "ضرور", "بالکل", "کریں", "کرو", "دیں", "دو",
]);

const YES_WORDS = new Set([
  "haan", "han", "haa", "ha", "hanji", "haanji", "ji", "jee", "g", "yes", "yeah", "yep", "ok", "okay", "okk", "y",
  "theek", "thik", "bhej", "bhejo", "bhejdo", "bhejein", "bhejen", "bhejain", "hn", "ہاں", "جی", "ہان", "بھیج",
  "بھیجیں", "بھیجو", "اوکے", "ٹھیک",
]);
const NO_WORDS = new Set(["nahi", "nahin", "nai", "nhi", "nahi", "no", "nope", "na", "mat", "نہیں", "نہ", "نا", "مت"]);
/** Words that can only appear in yes/no answers together with the core words above. */
const NO_PADDING = new Set(["chahiye", "chahye", "abhi", "zaroorat", "zarurat", "thanks", "شکریہ", "چاہیے", "ابھی", "ضرورت"]);

const STOP_PHRASES = [
  "stop", "unsubscribe", "band", "band karo", "band kar do", "band kardo", "band kar dein", "band karein",
  "message band karo", "reminder band karo", "mat bhejo", "مت بھیجو", "بند", "بند کرو", "بند کریں", "بند کر دیں", "سٹاپ", "اسٹاپ",
];
const START_PHRASES = ["start", "subscribe", "shuru", "shuru karo", "dobara shuru karo", "start karo", "شروع", "شروع کرو", "شروع کریں", "سٹارٹ"];

const GREETING_RE =
  /^(assalam[ uo]*(o|u)?[ ]*(alaikum|alaykum|alykum|aleikum)|asalam[ uo]*(o|u)?[ ]*(alaikum|alaykum|alykum)|salam|salaam|aoa|slam|hi|hello|hey|hy|helo|السلام علیکم|السلام عليكم|سلام|ہیلو)(?=\s|$)/;

const PICKUP_RE =
  /\b(pick ?up|pickup|self ?pickup|collect|khud (le|lay|aa)\w*|aa kar le\w*|a kar le\w*|store se le\w*|dukaan se le\w*|dukan se le\w*|le jaun\w*|le jaon\w*|le jayen\w*)\b|خود|پک ?اپ|آ کر لے/;
const DELIVERY_RE = /\b(deliver\w*|home delivery|ghar (bhej|pe|par|tak|per)\w*|ghar)\b|ڈیلیوری|ڈلیوری|گھر/;

const PAYMENT_RES: [PaymentChoice, RegExp][] = [
  ["jazzcash", /\b(jazz ?cash|jaz ?cash|jazcash)\b|جاز ?کیش/],
  ["easypaisa", /\b(easy ?paisa|easy ?pesa|ezpaisa)\b|ایزی ?پیسہ|ایزی ?پیسا/],
  ["card", /\b(card|debit card|credit card)\b|کارڈ/],
  ["cash", /\b(cash|cod|c o d|cash on delivery|naqad|nakad|naqd|nakd)\b|نقد|کیش/],
];

const ADDRESS_PREFIX_RE =
  /^(address is|address|adress|addres|mera pata|ghar ka pata|mera address|my address is|my address|میرا پتہ|پتہ|ایڈریس)(?=\s|$)\s*(hai|he|is)?\s*/;
const ADDRESS_HINT_RE =
  /\b(house|h ?#|h no|house no|makan|street|st ?#|gali|galli|block|sector|phase|road|rd|town|colony|mohalla|muhalla|flat|apartment|plot|near|nazd|chowk|bazar|society|scheme|dha|bahria|gulberg|johar|model town|iqbal town)\b|\d+[- ]?[a-z]\b|مکان|گلی|بلاک|سیکٹر|محلہ|روڈ|کالونی|فیز/;

// Units: Roman Urdu / English / Urdu script.
const UNIT_WORDS: Record<string, QtyUnit> = {
  patta: "strip", patte: "strip", pattay: "strip", pattey: "strip", pata: "strip", patay: "strip", patty: "strip",
  strip: "strip", strips: "strip", stripe: "strip", sheet: "strip", sheets: "strip", "پتہ": "strip", "پتے": "strip", "پتا": "strip", "سٹرپ": "strip",
  dabba: "box", dabbe: "box", dabay: "box", dabbay: "box", dabba_: "box", dibba: "box", dibbi: "box", dabbi: "box",
  box: "box", boxes: "box", packet: "box", packets: "box", pack: "box", packs: "box", "ڈبہ": "box", "ڈبے": "box", "ڈبا": "box", "ڈبی": "box", "پیکٹ": "box",
  goli: "unit", golian: "unit", goliyan: "unit", goliyaan: "unit", golia: "unit", tablet: "unit", tablets: "unit", tab: "unit",
  tabs: "unit", capsule: "unit", capsules: "unit", cap: "unit", caps: "unit", pcs: "unit", pc: "unit", piece: "unit", pieces: "unit",
  adad: "unit", bottle: "unit", bottles: "unit", botal: "unit", sachet: "unit", sachets: "unit", tube: "unit", tubes: "unit",
  "گولی": "unit", "گولیاں": "unit", "گولیا": "unit", "کیپسول": "unit", "عدد": "unit", "بوتل": "unit",
};

const NUMBER_WORDS: Record<string, number> = {
  ek: 1, aik: 1, ik: 1, one: 1, do: 2, two: 2, teen: 3, three: 3, char: 4, chaar: 4, four: 4, panch: 5, paanch: 5,
  five: 5, che: 6, chay: 6, chhe: 6, six: 6, saat: 7, seven: 7, aath: 8, eight: 8, nau: 9, nine: 9, das: 10, ten: 10,
  "ایک": 1, "دو": 2, "تین": 3, "چار": 4, "پانچ": 5, "چھ": 6, "سات": 7, "آٹھ": 8, "نو": 9, "دس": 10,
};

/** Words removed from an order line before the medicine name is taken. */
const ORDER_FILLER = new Set([
  "ka", "ki", "ke", "kay", "wala", "wali", "wale", "mujhe", "muje", "mjhe", "hamein", "humein", "chahiye", "chahye", "chaiye",
  "chahie", "chaheye", "bhej", "bhejo", "bhejdo", "bhejein", "bhejen", "bhejain", "do", "dein", "den", "de", "dedo", "dena",
  "please", "plz", "pls", "i", "need", "want", "send", "me", "give", "order", "of", "x", "a", "an", "the", "aur", "and",
  "or", "bhi", "sirf", "zara", "sir", "bhai", "jee", "ji", "kar", "karo", "ko", "hai", "hain", "required",
  "کا", "کی", "کے", "والا", "والی", "مجھے", "چاہیے", "بھیج", "بھیجو", "بھیجیں", "دیں", "دو", "اور", "بھی", "کو",
]);

// ---------------------------------------------------------------- language

const ROMAN_UR_MARKERS = new Set([
  "haan", "han", "ji", "jee", "nahi", "nahin", "bhej", "bhejo", "bhejdo", "bhejein", "karo", "kar", "ka", "ki", "ke", "patte",
  "patta", "dabba", "goli", "chahiye", "dein", "band", "aur", "mujhe", "hai", "hain", "salam", "assalam", "aoa",
  "shukriya", "mera", "pata", "ghar", "khud", "naqad", "theek", "kitne", "kitna", "dawai", "dawa", "kya", "mein",
]);
const EN_MARKERS = new Set([
  "yes", "no", "please", "need", "want", "send", "box", "tablet", "tablets", "strip", "strips", "hello", "hi",
  "the", "i", "my", "thanks", "thank", "you", "is", "and", "medicine", "order", "of", "want", "can", "home",
  // Not evidence: "stop", "ok", "pickup", "delivery", "address", "cash" are used as-is in Roman Urdu too.
]);

/** Language of a message; null when it can't be told (e.g. just "Panadol 2"). */
export function detectLanguage(text: string): Lang | null {
  if (URDU_RE.test(text)) return "ur";
  const t = tokens(normalize(text));
  let ur = 0;
  let en = 0;
  for (const w of t) {
    if (ROMAN_UR_MARKERS.has(w)) ur++;
    if (EN_MARKERS.has(w)) en++;
  }
  if (ur === 0 && en === 0) return null;
  return ur >= en ? "roman_ur" : "en";
}

// ---------------------------------------------------------------- single-purpose extractors

function onlyWords(t: string[], core: Set<string>, extra: Set<string>): boolean {
  return t.length > 0 && t.some((w) => core.has(w)) && t.every((w) => core.has(w) || extra.has(w));
}

export function isStop(text: string): boolean {
  const n = normalize(text);
  if (STOP_PHRASES.includes(n)) return true;
  const t = tokens(n);
  return t[0] === "stop" && t.length <= 3;
}

export function isStart(text: string): boolean {
  const n = normalize(text);
  if (START_PHRASES.includes(n)) return true;
  const t = tokens(n);
  return t[0] === "start" && t.length <= 3;
}

export function isYes(text: string): boolean {
  const t = tokens(normalize(text));
  if (t.some((w) => NO_WORDS.has(w))) return false;
  return t.length <= 6 && onlyWords(t, YES_WORDS, FILLER);
}

export function isNo(text: string): boolean {
  const t = tokens(normalize(text));
  return t.length <= 6 && onlyWords(t, NO_WORDS, new Set([...FILLER, ...NO_PADDING]));
}

export function isGreeting(text: string): boolean {
  const n = normalize(text);
  return GREETING_RE.test(n) && tokens(n).length <= 8;
}

/** The message with a leading greeting removed ("salam, panadol 2 patte" → "panadol 2 patte"). */
export function stripGreeting(text: string): string {
  const n = normalize(text);
  const m = n.match(GREETING_RE);
  if (!m) return text;
  // Remove the same number of words from the original text so names keep their casing.
  const words = text.trim().split(/[\s,،!.]+/).filter(Boolean);
  return words.slice(tokens(m[0]).length).join(" ");
}

export function extractFulfilment(text: string): Fulfilment | null {
  const n = normalize(text);
  if (PICKUP_RE.test(n)) return "pickup";
  if (DELIVERY_RE.test(n)) return "delivery";
  return null;
}

export function extractPayment(text: string): PaymentChoice | null {
  const n = normalize(text);
  for (const [value, re] of PAYMENT_RES) if (re.test(n)) return value;
  return null;
}

/** An address, if the message looks like one ("address: House 12, Block C, Johar Town"). */
export function extractAddress(text: string): string | null {
  const trimmed = text.trim();
  const n = normalize(trimmed);
  const prefix = n.match(ADDRESS_PREFIX_RE) ?? (/^\s*pata\s*:/i.test(trimmed) ? ["pata "] : null);
  if (prefix && n.length > prefix[0].length + 3) {
    // Cut the same prefix off the original text so casing and punctuation are kept.
    const cut = trimmed.replace(/^[^:]*:\s*/, "");
    return cut !== trimmed ? cut.trim() : trimmed.split(/\s+/).slice(tokens(prefix[0].trim()).length).join(" ").trim();
  }
  if (ADDRESS_HINT_RE.test(n) && tokens(n).length >= 3) return trimmed;
  return null;
}

// ---------------------------------------------------------------- order lines

const SPLIT_RE = /\n|,|،|;|\+|&|\s(?:aur|and|or|اور)\s/i;

function toNumber(w: string): number | null {
  if (/^\d+$/.test(w)) return Number(w);
  return null;
}

/** "2patte" → "2 patte", "x2" → "2". */
function splitGlued(t: string[]): string[] {
  const out: string[] = [];
  for (const w of t) {
    const m = w.match(/^(\d+)([a-z\u0600-\u06FF]+)$/);
    if (m && UNIT_WORDS[m[2]!]) out.push(m[1]!, m[2]!);
    else if (/^x\d+$/.test(w)) out.push(w.slice(1));
    else if (/^\d+x$/.test(w)) out.push(w.slice(0, -1));
    else out.push(w);
  }
  return out;
}

/** Parse one segment such as "norvasc ka 1 dabba", "2 strip risek", "brufen 10 goli". */
export function parseLine(segment: string): ParsedLine | null {
  const raw = segment.trim();
  const t = splitGlued(tokens(normalize(raw)));
  if (t.length === 0) return null;

  let qty: number | null = null;
  let unit: QtyUnit | undefined;
  const used = new Set<number>();

  // 1. A unit word, with the number (digit or number word) right before it: "2 patte", "ek dabba".
  for (let i = 0; i < t.length; i++) {
    const u = UNIT_WORDS[t[i]!];
    if (!u) continue;
    unit = u;
    used.add(i);
    const prev = i > 0 ? t[i - 1]! : undefined;
    const n = prev !== undefined ? (toNumber(prev) ?? NUMBER_WORDS[prev] ?? null) : null;
    if (n !== null) {
      qty = n;
      used.add(i - 1);
    } else {
      // "patte 2" / "strip: 2"
      const next = t[i + 1];
      const nn = next !== undefined ? toNumber(next) : null;
      if (nn !== null) {
        qty = nn;
        used.add(i + 1);
      }
    }
    break;
  }

  // 2. No unit: a leading number ("2 panadol") or a small trailing number ("panadol 2").
  //    Larger trailing numbers (400, 500, 625) are strengths and stay in the name.
  if (unit === undefined) {
    const first = toNumber(t[0]!);
    const last = toNumber(t[t.length - 1]!);
    if (first !== null && t.length > 1) {
      qty = first;
      used.add(0);
    } else if (last !== null && t.length > 1 && last <= 20) {
      qty = last;
      used.add(t.length - 1);
    }
  }

  const nameWords = t.filter((w, i) => !used.has(i) && !ORDER_FILLER.has(w));
  // Drop dangling number words that weren't used as a quantity (e.g. "do" = "give").
  const name = nameWords.join(" ").trim();
  if (!name || !/[a-z\u0600-\u06FF]/.test(name)) return null;
  return { name, qty: qty && qty > 0 ? qty : 1, unit, qtyGiven: qty !== null && qty > 0, raw };
}

/** Split an order message into lines. Returns [] if nothing that looks like a medicine is found. */
export function parseOrderLines(text: string): ParsedLine[] {
  const segments = text.split(SPLIT_RE).map((s) => s.trim()).filter(Boolean);
  const out: ParsedLine[] = [];
  for (const s of segments) {
    const l = parseLine(s);
    if (l) out.push(l);
  }
  return out;
}

// ---------------------------------------------------------------- top-level classifier

/**
 * Classify a message with no conversation context. Order of checks matters:
 * STOP/START beat everything (consent), then yes/no, greeting, payment/fulfilment/address words,
 * and finally order lines.
 */
export function classify(text: string): Intent {
  if (!text.trim()) return { kind: "unknown" };
  if (isStop(text)) return { kind: "stop" };
  if (isStart(text)) return { kind: "start" };
  if (isNo(text)) return { kind: "no" };
  if (isYes(text)) return { kind: "yes" };
  if (GREETING_RE.test(normalize(text))) {
    const rest = stripGreeting(text);
    if (tokens(normalize(rest)).every((w) => FILLER.has(w))) return { kind: "greeting" };
    return classify(rest);
  }
  const n = normalize(text);
  const short = tokens(n).length <= 5;
  const pay = extractPayment(text);
  if (pay && short) return { kind: "payment", value: pay };
  const ful = extractFulfilment(text);
  if (ful && short) return { kind: "fulfilment", value: ful };
  const addr = extractAddress(text);
  if (addr) return { kind: "address", address: addr };
  const lines = parseOrderLines(text);
  if (lines.length) return { kind: "order", lines };
  return { kind: "unknown" };
}

/** A bare menu choice: "1", "2", "۱", "option 2", "2)". */
export function extractChoiceNumber(text: string): number | null {
  const m = normalize(text).match(/^(?:option |no |number )?(\d)$/);
  return m ? Number(m[1]) : null;
}

/**
 * Daily dose from common prescription shorthand: "1+0+1" → 2, "1-1-1" → 3, "BD" → 2, "TDS" → 3,
 * "OD" → 1, "2 tablets twice a day" → 4. Null if it can't be read.
 */
export function dosePerDayFrom(dosage: string | undefined | null): number | null {
  if (!dosage) return null;
  const d = normalize(dosage);
  const plus = d.match(/^(\d+(?:\.\d+)?)\s*[+\-x]\s*(\d+(?:\.\d+)?)\s*[+\-x]\s*(\d+(?:\.\d+)?)(?:\s*[+\-x]\s*(\d+(?:\.\d+)?))?/);
  if (plus) return plus.slice(1).filter(Boolean).reduce((a, n) => a + Number(n), 0) || null;
  const per = /\b(qid|qds|4 times|four times|char bar|chaar bar)\b/.test(d) ? 4
    : /\b(tds|tid|thrice|3 times|three times|teen bar)\b/.test(d) ? 3
    : /\b(bd|bid|twice|2 times|two times|do bar|subah sham)\b/.test(d) ? 2
    : /\b(od|qd|once|daily|1 time|one time|ek bar|aik bar|hs|at night|raat)\b/.test(d) ? 1
    : null;
  if (per === null) return null;
  const count = d.match(/^(\d+(?:\.\d+)?)\s*(tab|tablet|tablets|cap|caps|capsule|goli|puff|puffs)?\b/);
  return (count ? Number(count[1]) : 1) * per;
}
