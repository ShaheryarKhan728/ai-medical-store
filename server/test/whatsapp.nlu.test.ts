import { describe, expect, it } from "vitest";
import {
  classify, detectLanguage, dosePerDayFrom, extractAddress, extractChoiceNumber, extractFulfilment, extractPayment,
  isNo, isStart, isStop, isYes, normalize, parseLine, parseOrderLines,
} from "../src/modules/whatsapp/nlu.js";

describe("nlu: yes / no / stop / start", () => {
  it.each([
    "haan", "Haan", "han", "HAAN!", "ji", "jee", "ji haan", "Haan ji", "haan bhej do", "bhej do", "bhej dein", "ok", "OK",
    "okay", "yes", "Yes please", "theek hai", "ہاں", "جی", "جی ہاں", "ہاں بھیج دیں", "haan ji zaroor",
  ])("yes: %s", (t) => {
    expect(isYes(t)).toBe(true);
    expect(classify(t)).toEqual({ kind: "yes" });
  });

  it.each(["nahi", "nahin", "Nahi", "no", "No thanks", "nahi chahiye", "abhi nahi", "نہیں", "نہیں چاہیے", "nai ji"])("no: %s", (t) => {
    expect(isNo(t)).toBe(true);
    expect(classify(t)).toEqual({ kind: "no" });
  });

  it.each(["stop", "STOP", "Stop.", "band", "band karo", "Band kar do", "بند", "بند کرو", "unsubscribe", "stop please"])("stop: %s", (t) => {
    expect(isStop(t)).toBe(true);
    expect(classify(t)).toEqual({ kind: "stop" });
  });

  it.each(["start", "START", "shuru karo", "شروع", "start karo"])("start: %s", (t) => {
    expect(isStart(t)).toBe(true);
    expect(classify(t)).toEqual({ kind: "start" });
  });

  it("does not confuse orders or negatives with yes", () => {
    expect(isYes("panadol bhej do")).toBe(false);
    expect(isYes("haan nahi")).toBe(false);
    expect(isNo("nahi panadol 2 patte")).toBe(false);
    expect(isStop("bandage 2")).toBe(false);
    expect(classify("panadol bhej do").kind).toBe("order");
  });
});

describe("nlu: greetings", () => {
  it.each(["Assalam o Alaikum", "assalamualaikum", "AOA", "salam", "Hi", "hello", "السلام علیکم", "سلام", "Assalam o alaikum ji"])("greeting: %s", (t) => {
    expect(classify(t)).toEqual({ kind: "greeting" });
  });

  it("strips a greeting in front of an order", () => {
    expect(classify("Salam! Panadol 2 patte")).toEqual({
      kind: "order", lines: [{ name: "panadol", qty: 2, unit: "strip", qtyGiven: true, raw: "Panadol 2 patte" }],
    });
  });
});

describe("nlu: order lines", () => {
  const one = (t: string) => {
    const l = parseLine(t)!;
    return { name: l.name, qty: l.qty, unit: l.unit };
  };

  it.each([
    ["Panadol 2 patte", "panadol", 2, "strip"],
    ["panadol 2 patta", "panadol", 2, "strip"],
    ["norvasc ka 1 dabba", "norvasc", 1, "box"],
    ["Norvasc 5 ka 2 dabbe", "norvasc 5", 2, "box"],
    ["brufen 10 goli", "brufen", 10, "unit"],
    ["brufen 10 goliyan", "brufen", 10, "unit"],
    ["2 strip risek", "risek", 2, "strip"],
    ["2 strips Risek 20", "risek 20", 2, "strip"],
    ["risek 3 box", "risek", 3, "box"],
    ["glucophage ek packet", "glucophage", 1, "box"],
    ["do dabbi panadol", "panadol", 2, "box"],
    ["teen patte brufen", "brufen", 3, "strip"],
    ["char patte calpol", "calpol", 4, "strip"],
    ["chaar goli panadol", "panadol", 4, "unit"],
    ["panch tablet brufen", "brufen", 5, "unit"],
    ["paanch patte panadol", "panadol", 5, "strip"],
    ["chhe goli panadol", "panadol", 6, "unit"],
    ["saat goli panadol", "panadol", 7, "unit"],
    ["aath goli panadol", "panadol", 8, "unit"],
    ["nau goli panadol", "panadol", 9, "unit"],
    ["das goli panadol", "panadol", 10, "unit"],
    ["aik dabba risek", "risek", 1, "box"],
    ["mujhe panadol ke 2 patte chahiye", "panadol", 2, "strip"],
    ["I need 3 strips of panadol", "panadol", 3, "strip"],
    ["panadol 2patte", "panadol", 2, "strip"],
    ["پیناڈول ۲ پتے", "پیناڈول", 2, "strip"],
    ["Panadol ٣ گولیاں", "panadol", 3, "unit"],
    ["Panadol ek ڈبہ", "panadol", 1, "box"],
  ] as const)("%s", (text, name, qty, unit) => {
    expect(one(text)).toEqual({ name, qty, unit });
  });

  it("keeps strengths in the name and treats small trailing numbers as quantity", () => {
    expect(one("brufen 400")).toEqual({ name: "brufen 400", qty: 1, unit: undefined });
    expect(one("augmentin 625")).toEqual({ name: "augmentin 625", qty: 1, unit: undefined });
    expect(one("panadol 2")).toEqual({ name: "panadol", qty: 2, unit: undefined });
    expect(one("3 panadol")).toEqual({ name: "panadol", qty: 3, unit: undefined });
    expect(one("panadol")).toEqual({ name: "panadol", qty: 1, unit: undefined });
    expect(parseLine("panadol")!.qtyGiven).toBe(false);
    expect(parseLine("panadol 2 patte")!.qtyGiven).toBe(true);
  });

  it("number words only count as quantities next to a unit", () => {
    // "do" here means "give", not 2
    expect(one("panadol bhej do")).toEqual({ name: "panadol", qty: 1, unit: undefined });
  });

  it("splits multi-item messages", () => {
    const lines = parseOrderLines("Panadol 2 patte, norvasc ka 1 dabba aur 2 strip risek\nbrufen 10 goli");
    expect(lines.map((l) => [l.name, l.qty, l.unit])).toEqual([
      ["panadol", 2, "strip"], ["norvasc", 1, "box"], ["risek", 2, "strip"], ["brufen", 10, "unit"],
    ]);
    expect(parseOrderLines("Panadol 2 patte اور Risek ایک ڈبہ").map((l) => l.name)).toEqual(["panadol", "risek"]);
    expect(parseOrderLines("panadol 2 patte + calpol 1 patta").length).toBe(2);
  });

  it("returns nothing for empty / numeric text", () => {
    expect(parseOrderLines("")).toEqual([]);
    expect(parseOrderLines("2")).toEqual([]);
    expect(parseOrderLines("ka ki ke")).toEqual([]);
  });
});

describe("nlu: address, fulfilment, payment, choice", () => {
  it("addresses", () => {
    expect(extractAddress("Address: House 12, Block C, Johar Town")).toBe("House 12, Block C, Johar Town");
    expect(extractAddress("mera pata hai house 5 street 3 model town")).toBe("house 5 street 3 model town");
    expect(extractAddress("Pata: Gali 4, Mohalla Islamabad")).toBe("Gali 4, Mohalla Islamabad");
    expect(extractAddress("House 7, Street 2, DHA Phase 5")).toBe("House 7, Street 2, DHA Phase 5");
    expect(extractAddress("مکان نمبر 5 گلی 3 لاہور")).toBe("مکان نمبر 5 گلی 3 لاہور");
    expect(extractAddress("panadol 2 patte")).toBeNull();
    expect(classify("address: House 12, Block C, Johar Town")).toEqual({ kind: "address", address: "House 12, Block C, Johar Town" });
  });

  it.each([
    ["pickup", "pickup"], ["Pick up", "pickup"], ["khud le lunga", "pickup"], ["store se le lenge", "pickup"], ["خود لے لوں گا", "pickup"],
    ["delivery", "delivery"], ["home delivery please", "delivery"], ["ghar bhej do", "delivery"], ["ڈیلیوری", "delivery"],
  ] as const)("fulfilment: %s", (t, v) => {
    expect(extractFulfilment(t)).toBe(v);
  });

  it.each([
    ["cash", "cash"], ["COD", "cash"], ["cash on delivery", "cash"], ["naqad", "cash"], ["نقد", "cash"],
    ["jazzcash", "jazzcash"], ["Jazz Cash", "jazzcash"], ["جاز کیش", "jazzcash"],
    ["easypaisa", "easypaisa"], ["Easy Paisa", "easypaisa"], ["ایزی پیسہ", "easypaisa"], ["pay_cash", "cash"], ["pay_jazzcash", "jazzcash"],
  ] as const)("payment: %s", (t, v) => {
    expect(extractPayment(t)).toBe(v);
  });

  it("classifies short fulfilment / payment replies", () => {
    expect(classify("delivery")).toEqual({ kind: "fulfilment", value: "delivery" });
    expect(classify("JazzCash")).toEqual({ kind: "payment", value: "jazzcash" });
  });

  it("menu choices", () => {
    expect(extractChoiceNumber("1")).toBe(1);
    expect(extractChoiceNumber(" 2. ")).toBe(2);
    expect(extractChoiceNumber("۳")).toBe(3);
    expect(extractChoiceNumber("12")).toBeNull();
    expect(extractChoiceNumber("panadol 2")).toBeNull();
  });
});

describe("nlu: language and helpers", () => {
  it("detects language per message", () => {
    expect(detectLanguage("ہاں بھیج دیں")).toBe("ur");
    expect(detectLanguage("haan bhej do")).toBe("roman_ur");
    expect(detectLanguage("norvasc ka 1 dabba chahiye")).toBe("roman_ur");
    expect(detectLanguage("Yes please send it")).toBe("en");
    expect(detectLanguage("I need 2 strips of panadol")).toBe("en");
    expect(detectLanguage("Panadol 2")).toBeNull();
  });

  it("normalises Urdu digits and punctuation", () => {
    expect(normalize("Panadol ۲ پتے!")).toBe("panadol 2 پتے");
  });

  it.each([
    ["1+0+1", 2], ["1-1-1", 3], ["1+1+1+1", 4], ["BD", 2], ["TDS", 3], ["OD", 1], ["1 tab at night", 1],
    ["2 tablets twice a day", 4], ["once daily", 1], [undefined, null], ["as needed", null],
  ] as const)("dose per day: %s", (d, n) => {
    expect(dosePerDayFrom(d)).toBe(n);
  });
});
