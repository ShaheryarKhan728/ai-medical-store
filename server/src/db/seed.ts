import { pathToFileURL } from "node:url";
import { openDb, tx, type DB } from "./db.js";
import { loadDotEnv } from "../env.js";

// Demo data for a Lahore medical store. Prices are illustrative, per unit, in paisa.
// [brand, salt, company, form, unitsPerStrip, stripsPerBox, rxOnly, pricePerUnitPaisa, reorderLevel]
const MEDICINES: [string, string, string, string, number, number, number, number, number][] = [
  ["Panadol", "Paracetamol 500mg", "GSK", "tablet", 10, 20, 0, 250, 200],
  ["Calpol", "Paracetamol 500mg", "GSK", "tablet", 10, 10, 0, 220, 100],
  ["Brufen 400", "Ibuprofen 400mg", "Abbott", "tablet", 10, 3, 0, 900, 60],
  ["Norvasc 5", "Amlodipine 5mg", "Pfizer", "tablet", 10, 2, 1, 3500, 60],
  ["Amlopin 5", "Amlodipine 5mg", "Hilton", "tablet", 10, 2, 1, 1500, 60],
  ["Glucophage 500", "Metformin 500mg", "Merck", "tablet", 10, 5, 1, 600, 100],
  ["Neodipar 500", "Metformin 500mg", "Getz", "tablet", 10, 5, 1, 450, 100],
  ["Getryl 2", "Glimepiride 2mg", "Getz", "tablet", 10, 2, 1, 1600, 40],
  ["Concor 5", "Bisoprolol 5mg", "Merck", "tablet", 10, 3, 1, 1700, 40],
  ["Thyroxin 50", "Levothyroxine 50mcg", "GSK", "tablet", 10, 10, 1, 300, 100],
  ["Risek 20", "Omeprazole 20mg", "Getz", "capsule", 7, 2, 0, 2000, 28],
  ["Loprin 75", "Aspirin 75mg", "Highnoon", "tablet", 10, 3, 0, 120, 60],
  ["Lipiget 10", "Atorvastatin 10mg", "Getz", "tablet", 10, 1, 1, 2100, 30],
  ["Augmentin 625", "Amoxicillin + Clavulanic acid 625mg", "GSK", "tablet", 6, 1, 1, 6000, 12],
  ["Sunny D", "Cholecalciferol 200000IU", "Highnoon", "capsule", 1, 1, 0, 25000, 5],
  ["Hydryllin", "Aminophylline + Diphenhydramine syrup", "Searle", "syrup", 1, 1, 0, 18000, 5],
  ["ORS Sachet", "Oral rehydration salts", "Searle", "other", 1, 20, 0, 3500, 20],
  ["Polyfax", "Polymyxin B + Bacitracin eye ointment", "GSK", "drops", 1, 1, 0, 32000, 3],
  ["Voltral Emulgel", "Diclofenac gel 1%", "Novartis", "cream", 1, 1, 0, 45000, 3],
  ["Surbex Z", "Multivitamin + Zinc", "Abbott", "tablet", 10, 3, 0, 1400, 30],
];

// [medicineIndex, batchNo, expiry, qtyUnits, costPerUnitPaisa]
const BATCHES: [number, string, string, number, number][] = [
  [0, "PN2401", "2027-02-15", 300, 180], [0, "PN2507", "2028-06-30", 600, 190],
  [1, "CP2502", "2027-11-30", 200, 160],
  [2, "BR2411", "2027-01-20", 90, 700],
  [3, "NV2503", "2027-09-30", 120, 2800], [4, "AM2504", "2028-03-31", 200, 1100],
  [5, "GL2412", "2027-03-10", 150, 450], [5, "GL2506", "2028-05-31", 300, 460], [6, "ND2505", "2028-01-31", 250, 330],
  [7, "GT2502", "2027-12-31", 80, 1200], [8, "CN2501", "2027-10-31", 60, 1300],
  [9, "TX2409", "2027-01-31", 100, 220], [9, "TX2508", "2028-08-31", 400, 230],
  [10, "RS2503", "2027-06-30", 56, 1500], [11, "LP2410", "2027-04-30", 300, 80],
  [12, "LG2505", "2028-02-28", 60, 1600], [13, "AG2502", "2027-05-31", 30, 4800],
  [14, "SD2411", "2027-11-30", 20, 19000], [15, "HY2409", "2027-08-31", 15, 14000],
  [16, "OR2501", "2027-03-31", 60, 2500], [17, "PF2406", "2027-06-30", 8, 25000],
  [18, "VE2401", "2027-01-17", 6, 35000], [19, "SZ2410", "2027-11-30", 90, 1000],
];

const CUSTOMERS: [string, string, string][] = [
  ["Ahmed Raza", "+923001234567", "roman_ur"],
  ["Fatima Bibi", "+923211112233", "ur"],
  ["Imran Khan", "+923334445566", "roman_ur"],
  ["Ayesha Malik", "+923451239876", "en"],
  ["Muhammad Aslam", "+923009998877", "roman_ur"],
];

export function seed(db: DB): void {
  if (db.prepare("SELECT 1 FROM store WHERE id = 1").get()) return;
  tx(db, () => {
    db.prepare(`INSERT INTO store (id, name, phone, licence_no, pharmacist_name, address, jazzcash_number, easypaisa_number)
      VALUES (1,?,?,?,?,?,?,?)`)
      .run("Shifa Medical Store", "+924235550000", "DSL-LHR-12345", "Ph. Sana Tariq", "Main Boulevard, Gulberg, Lahore",
        "+923035550000", "+923455550000");
    const st = db.prepare("INSERT INTO staff (name, phone, role) VALUES (?,?,?)");
    st.run("Owner", "+923000000001", "owner");
    st.run("Ph. Sana Tariq", "+923000000002", "pharmacist");
    st.run("Bilal (counter)", "+923000000003", "cashier");
    const sup = db.prepare("INSERT INTO supplier (name, phone) VALUES (?,?)");
    sup.run("Muller & Phipps", "+924235700000");
    sup.run("Premier Distributors", "+924235711111");
    const med = db.prepare(`INSERT INTO medicine (brand_name, salt, company, form, units_per_strip, strips_per_box, rx_only,
      retail_price_per_unit, reorder_level) VALUES (?,?,?,?,?,?,?,?,?)`);
    const ids = MEDICINES.map((m) => Number(med.run(...m).lastInsertRowid));
    const b = db.prepare("INSERT INTO batch (medicine_id, batch_no, expiry_date, qty_units, cost_price_per_unit, supplier_id) VALUES (?,?,?,?,?,1)");
    for (const [i, no, exp, qty, cost] of BATCHES) b.run(ids[i], no, exp, qty, cost);
    const c = db.prepare("INSERT INTO customer (name, phone, language) VALUES (?,?,?)");
    const consent = db.prepare("INSERT INTO consent_event (customer_id, purpose, granted, source) VALUES (?, 'refill_reminders', 1, 'counter')");
    for (const row of CUSTOMERS) consent.run(Number(c.run(...row).lastInsertRowid));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  loadDotEnv();
  const db = openDb();
  seed(db);
  console.log("Seeded", process.env.AMS_DB ?? "ams.db");
}
