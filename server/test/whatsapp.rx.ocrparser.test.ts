import { describe, expect, it } from "vitest";
import { normalizeTranscript, parsePrescriptionText, transcriptToRxResult } from "../src/modules/whatsapp/rx/ocrText.js";
import { dosePerDayFrom } from "../src/modules/whatsapp/nlu.js";

// Realistic OCR transcripts of Pakistani prescriptions (names and numbers invented). The parser
// must keep medicines, drop letterhead / patient details / advice, and survive OCR slips.

describe("parsePrescriptionText: realistic transcripts", () => {
  it("1. printed clinic letterhead, numbered list, Tab./Cap./Syp.", () => {
    const t = `Dr. Ahmed Khan
MBBS, FCPS (Medicine)
Shifa Clinic, Main Boulevard Gulberg, Lahore
Ph: 0300-1234567
Name: Ali Raza   Age: 45 yrs   Sex: M
Date: 12/10/2026
Rx
1. Tab. Augmentin 625mg 1+0+1 x 5 days
2. Tab. Panadol 500 mg TDS x 3/7
3. Cap. Risek 20mg OD (before breakfast) x 2/52
4. Syp. Hydryllin 2 tsp TDS #1
Signature`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Augmentin", strength: "625mg", dosage: "1+0+1", durationDays: 5 },
      { name: "Panadol", strength: "500mg", dosage: "TDS", durationDays: 3 },
      { name: "Risek", strength: "20mg", dosage: "OD before breakfast", durationDays: 14 },
      { name: "Hydryllin", dosage: "2 tsp TDS", qty: 1 },
    ]);
  });

  it("2. markdown output from an OCR model (bold, bullets, heading)", () => {
    const t = `# Dr. Sana Malik
**MBBS, MCPS (Family Medicine)**

**Rx**

- **Tab Norvasc 5mg** 1+0+0 x 1/12
- **Tab Glucophage 500mg** 1-0-1 for 1 month
- **Tab Lipiget 10mg** 0+0+1`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Norvasc", strength: "5mg", dosage: "1+0+0", durationDays: 30 },
      { name: "Glucophage", strength: "500mg", dosage: "1-0-1", durationDays: 30 },
      { name: "Lipiget", strength: "10mg", dosage: "0+0+1" },
    ]);
  });

  it("3. markdown table output", () => {
    const t = `| Medicine | Dose | Duration |
|---|---|---|
| Tab. Brufen 400mg | BD | 5 days |
| Cap. Omeprazole 20mg | OD | 2 weeks |`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Brufen", strength: "400mg", dosage: "BD", durationDays: 5 },
      { name: "Omeprazole", strength: "20mg", dosage: "OD", durationDays: 14 },
    ]);
  });

  it("4. messy OCR: l/O for 1/0, digits inside names, no spaces", () => {
    const t = `Rx
Tab.Augmentin625mg l+O+l x5days
Cap 0mepraz0le 20mg OD
T. Panado1 500mg t.d.s`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Augmentin", strength: "625mg", dosage: "1+0+1", durationDays: 5 },
      { name: "Omeprazole", strength: "20mg", dosage: "OD" },
      { name: "Panadol", strength: "500mg", dosage: "tds" },
    ]);
  });

  it("5. Roman Urdu dosage: subah sham, raat ko, din", () => {
    const t = `Tab Concor 5mg subha shaam 10 din
Tab Thyroxin 50mcg subah nihar munh
Tab Loprin 75mg raat ko khane ke baad`;
    const lines = parsePrescriptionText(t);
    expect(lines).toEqual([
      { name: "Concor", strength: "5mg", dosage: "subah sham", durationDays: 10 },
      { name: "Thyroxin", strength: "50mcg", dosage: "subah" },
      { name: "Loprin", strength: "75mg", dosage: "raat ko khane ke baad" },
    ]);
    expect(dosePerDayFrom(lines[0]!.dosage)).toBe(2);
    expect(dosePerDayFrom(lines[2]!.dosage)).toBe(1);
  });

  it("6. dosage on the next line (handwritten layout)", () => {
    const t = `Rx
Tab Augmentin 625
1+0+1 x 5/7
Tab Brufen 400
BD after meals
x 3 days`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Augmentin", strength: "625", dosage: "1+0+1", durationDays: 5 },
      { name: "Brufen", strength: "400", dosage: "BD after meals", durationDays: 3 },
    ]);
  });

  it("7. bare-number strengths and quantities (#10, x10, 10 tabs)", () => {
    const t = `1) Norvasc 5 1+0+0 #30
2) Getryl 2 1+0+0 x30
3) Neodipar 500 BD 60 tabs`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Norvasc", strength: "5", dosage: "1+0+0", qty: 30 },
      { name: "Getryl", strength: "2", dosage: "1+0+0", qty: 30 },
      { name: "Neodipar", strength: "500", dosage: "BD", qty: 60 },
    ]);
  });

  it("8. IU, %, mcg and lakh-style numbers", () => {
    const t = `Cap Vitamin D3 200000IU once weekly x 4 weeks
Inj. Indrop-D 2,00,000 IU stat
Drops Tobradex 0.3% 1 drop QID x 1/52
Tab Thyroxin 100 mcg OD`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Vitamin D3", strength: "200000IU", dosage: "once weekly", durationDays: 28 },
      { name: "Indrop-D", strength: "200000IU", dosage: "stat" },
      { name: "Tobradex", strength: "0.3%", dosage: "1 drop QID", durationDays: 7 },
      { name: "Thyroxin", strength: "100mcg", dosage: "OD" },
    ]);
  });

  it("9. syrup with mg/5ml and spoon doses; bottle size is not the strength", () => {
    const t = `Syp. Calpol 120mg/5ml 1 tsp TDS x 3 days
Syr Ventolin 2 tsp BD
Susp. Amoxil 250mg/5ml 5ml TDS 5/7
Syp Hydryllin 120ml 2 tsp TDS`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Calpol", strength: "120mg/5ml", dosage: "1 tsp TDS", durationDays: 3 },
      { name: "Ventolin", dosage: "2 tsp BD" },
      { name: "Amoxil", strength: "250mg/5ml", dosage: "5ml TDS", durationDays: 5 },
      { name: "Hydryllin", dosage: "2 tsp TDS" },
    ]);
  });

  it("10. diagnosis, vitals and advice lines are skipped", () => {
    const t = `C/O fever, sore throat x 3 days
BP 130/85  Temp 101F  Wt 70kg
Dx: URTI
Rx:
Tab. Klaricid 500mg BD x 7 days
Tab. Panadol 1g SOS
Advice: plenty of fluids, steam inhalation
Follow up after 1 week`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Klaricid", strength: "500mg", dosage: "BD", durationDays: 7 },
      { name: "Panadol", strength: "1g", dosage: "SOS" },
    ]);
  });

  it("11. frequency words: HS, 1 tab at night, BID, TID, QID, twice daily", () => {
    const t = `Tab Xanax 0.25mg HS
Tab Lipiget 10mg 1 tab at night
Tab Metformin 500mg BID
Cap Doxycycline 100mg twice daily x 10 days
Tab Flagyl 400mg TID
Tab Brufen 400mg QID`;
    const lines = parsePrescriptionText(t);
    expect(lines.map((l) => [l.name, l.dosage, dosePerDayFrom(l.dosage)])).toEqual([
      ["Xanax", "HS", 1], ["Lipiget", "1 tab at night", 1], ["Metformin", "BID", 2],
      ["Doxycycline", "twice daily", 2], ["Flagyl", "TID", 3], ["Brufen", "QID", 4],
    ]);
    expect(lines[3]!.durationDays).toBe(10);
  });

  it("12. two medicines on one line separated by a comma", () => {
    const t = `Rx Tab Panadol 500mg TDS, Cap Risek 20mg OD x 2/52`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Panadol", strength: "500mg", dosage: "TDS" },
      { name: "Risek", strength: "20mg", dosage: "OD", durationDays: 14 },
    ]);
  });

  it("13. child prescription with weight, age in months, and Urdu line", () => {
    const t = `Child Specialist Clinic
Baby of Ayesha  Age: 8 months  Wt 7.5 kg
تشخیص: بخار
℞
Syp Brufen 100mg/5ml 2.5ml TDS x 3 days
Drops Panadol 3 drops QID
Sachet ORS 1 sachet after every loose motion`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Brufen", strength: "100mg/5ml", dosage: "2.5ml TDS", durationDays: 3 },
      { name: "Panadol", dosage: "3 drops QID" },
      { name: "ORS" },
    ]);
  });

  it("14. injections and creams, roman numerals, (qty)", () => {
    const t = `i. Inj Ceftriaxone 1g IV OD x 3 days (3)
ii. Oint Polyfax apply BD
iii. Cream Betnovate-N 0.1% at night`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Ceftriaxone", strength: "1g", dosage: "OD", durationDays: 3, qty: 3 },
      { name: "Polyfax", dosage: "BD" },
      { name: "Betnovate-N", strength: "0.1%", dosage: "at night" },
    ]);
  });

  it("15. footer with timings, phone, address and signature is dropped", () => {
    const t = `Tab Concor 2.5mg 1+0+0 x 1/12
Tab Loprin 75mg 0+1+0 x 1/12
Not valid for court
Timings: 5pm - 9pm (Sunday closed)
Clinic: 42-B Model Town, Lahore. Cell 0321 7654321
Dr. Signature ________`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Concor", strength: "2.5mg", dosage: "1+0+0", durationDays: 30 },
      { name: "Loprin", strength: "75mg", dosage: "0+1+0", durationDays: 30 },
    ]);
  });

  it("16. 1-0-1 style, 1/2 tablets and four-slot dosages", () => {
    const t = `Tab Inderal 10mg 1/2+0+1/2
Tab Lasix 40mg 1-0-0
Tab Ponstan 250mg 1-1-1-1 x 2 days`;
    const lines = parsePrescriptionText(t);
    expect(lines).toEqual([
      { name: "Inderal", strength: "10mg", dosage: "0.5+0+0.5" },
      { name: "Lasix", strength: "40mg", dosage: "1-0-0" },
      { name: "Ponstan", strength: "250mg", dosage: "1-1-1-1", durationDays: 2 },
    ]);
    // Half tablets are not auto-counted (dosePerDayFrom gives null): the pharmacist enters the quantity.
    expect(lines.map((l) => dosePerDayFrom(l.dosage))).toEqual([null, 1, 4]);
  });

  it("17. very messy handwriting OCR with junk and stray punctuation", () => {
    const t = `~~ Dr. R. Iqbal ~~
M.B.B.S
Pt: Fatima Bibi 32/F
R/
1- Tab: Flagyl 400 mg , 1+1+1 , x 5 / 7
2- Cap; Amoxil 500 mg - TDS - 5 days
3- ???  illegible
4- Tab Motilium 10mg 1+1+1 before meals
_________
sign`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Flagyl", strength: "400mg", dosage: "1+1+1", durationDays: 5 },
      { name: "Amoxil", strength: "500mg", dosage: "TDS", durationDays: 5 },
      { name: "Motilium", strength: "10mg", dosage: "1+1+1 before meals" },
    ]);
  });

  it("18. Roman Urdu with 'subah dopahar sham' and weeks in Urdu", () => {
    const t = `Tab Flagyl 400mg subah dopehar sham ek hafta
Cap Ampiclox 500mg do din subah sham`;
    expect(parsePrescriptionText(t)).toEqual([
      { name: "Flagyl", strength: "400mg", dosage: "subah dopahar sham", durationDays: 7 },
      { name: "Ampiclox", strength: "500mg", dosage: "subah sham", durationDays: 2 },
    ]);
  });

  it("returns nothing for text that is not a prescription", () => {
    expect(parsePrescriptionText("Lab report\nHb 12.5 g/dl\nTLC 7000\nPlatelets 250000")).toEqual([]);
    expect(parsePrescriptionText("")).toEqual([]);
  });
});

describe("normalizeTranscript", () => {
  it("strips markdown and fixes dotted abbreviations and OCR digits in dosages", () => {
    expect(normalizeTranscript("**Tab X** b.d.\n- l+O+l\n|---|---|\n| a | b |")).toEqual(["Tab X bd", "1+0+1", "a b"]);
  });
});

describe("transcriptToRxResult", () => {
  it("attaches the transcript, truncated to 500 chars, for the pharmacist", () => {
    const long = "Tab Panadol 500mg TDS\n" + "x".repeat(800);
    const r = transcriptToRxResult(long);
    expect(r.lines).toEqual([{ name: "Panadol", strength: "500mg", dosage: "TDS" }]);
    expect(r.notes).toMatch(/^OCR transcript \(check against the photo\): Tab Panadol/);
    expect(r.notes!.length).toBeLessThan(600);
    expect(r.notes!.endsWith("…")).toBe(true);
  });

  it("says when no lines were recognised and strips code fences", () => {
    const r = transcriptToRxResult("```markdown\nhello\n```");
    expect(r.lines).toEqual([]);
    expect(r.notes).toBe("No medicine lines recognised in the transcript. OCR transcript (check against the photo): hello");
  });
});

describe("OCR mix-ups seen in the GLM-OCR CPU bench", () => {
  it("fixes S/O/l for digits in strengths and misread frequency codes", () => {
    const text = "Rx\n\n1. Tab. Calamox 62Smg\n1+1+1 x 3 days\n\n2. Tab. Norvasc Smg\nT19S 1/12\n\n3. Cap. Risek 2Omg\n8D\n\n4. Tab. Lipiget l0mg\n0D";
    expect(parsePrescriptionText(text)).toEqual([
      expect.objectContaining({ name: "Calamox", strength: "625mg" }),
      expect.objectContaining({ name: "Norvasc", strength: "5mg", dosage: "TDS", durationDays: 30 }),
      expect.objectContaining({ name: "Risek", strength: "20mg", dosage: "BD" }),
      expect.objectContaining({ name: "Lipiget", strength: "10mg", dosage: "OD" }),
    ]);
  });

  it("lowercase s/o/z in strengths and misread form prefixes", () => {
    expect(parsePrescriptionText("1. Fab. Norvasc smg\n0+0+1\n2. Lyp. Hydryllin\n1 tsp BD\n3. Cap. Risek zomg\nBD\n4. Jab. Gravinate somg")).toEqual([
      expect.objectContaining({ name: "Norvasc", strength: "5mg", dosage: "0+0+1" }),
      expect.objectContaining({ name: "Hydryllin" }),
      expect.objectContaining({ name: "Risek", strength: "20mg", dosage: "BD" }),
      expect.objectContaining({ name: "Gravinate", strength: "50mg" }),
    ]);
  });

  it("leaves real words alone", () => {
    expect(normalizeTranscript("Tab. Sunny D 200000IU\nTips: drink water")).toEqual(["Tab. Sunny D 200000IU", "Tips: drink water"]);
  });
});
