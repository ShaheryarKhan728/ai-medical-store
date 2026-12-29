/** Customer-facing WhatsApp texts in Roman Urdu, Urdu and English. */
import { formatPKR } from "../../lib/money.js";
import type { MedicineRow } from "../inventory/service.js";
import type { Lang } from "./nlu.js";

type L3 = Record<Lang, string>;
const pick = (lang: Lang, t: L3) => t[lang];

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** "2 patte", "1 box", "15 گولیاں" from a unit count. */
export function describeQty(m: Pick<MedicineRow, "form" | "units_per_strip" | "strips_per_box">, units: number, lang: Lang,
  asked?: "unit" | "strip" | "box" | null): string {
  const countable = m.form === "tablet" || m.form === "capsule";
  if (!countable) return `${units} ${pick(lang, { roman_ur: "adad", en: plural(units, "pc", "pcs"), ur: "عدد" })}`;
  const box = m.units_per_strip * m.strips_per_box;
  // Echo the unit the customer asked in: "teen patte" stays "3 patte", not "1 dabba".
  const preferStrip = asked === "strip" && m.units_per_strip > 1 && units % m.units_per_strip === 0;
  if (asked !== "unit" && !preferStrip && m.strips_per_box > 1 && units % box === 0) {
    const n = units / box;
    return `${n} ${pick(lang, { roman_ur: plural(n, "dabba", "dabbe"), en: plural(n, "box", "boxes"), ur: plural(n, "ڈبہ", "ڈبے") })}`;
  }
  if (asked !== "unit" && m.units_per_strip > 1 && units % m.units_per_strip === 0) {
    const n = units / m.units_per_strip;
    return `${n} ${pick(lang, { roman_ur: plural(n, "patta", "patte"), en: plural(n, "strip", "strips"), ur: plural(n, "پتہ", "پتے") })}`;
  }
  const word = m.form === "capsule"
    ? { roman_ur: plural(units, "capsule", "capsules"), en: plural(units, "capsule", "capsules"), ur: "کیپسول" }
    : { roman_ur: plural(units, "goli", "goliyan"), en: plural(units, "tablet", "tablets"), ur: plural(units, "گولی", "گولیاں") };
  return `${units} ${pick(lang, word)}`;
}

/** "Panadol 500mg" (strength from the salt unless the brand already carries a number). */
export function displayName(m: Pick<MedicineRow, "brand_name" | "salt">): string {
  if (/\d/.test(m.brand_name)) return m.brand_name;
  const s = m.salt.match(/\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu|%)/i);
  return s ? `${m.brand_name} ${s[0].replace(/\s+/g, "")}` : m.brand_name;
}

export interface BillLine { medicine: MedicineRow; qtyUnits: number; lineTotal: number; asked?: "unit" | "strip" | "box" | null }

export const T = {
  welcome: (lang: Lang, store: string) => pick(lang, {
    roman_ur: `Assalam o Alaikum! ${store} mein khush aamdeed.\nDawai mangwane ke liye naam aur miqdaar likhein, jaise "Panadol 2 patte". Doctor ke nuskhe ki photo bhi bhej sakte hain.`,
    ur: `السلام علیکم! ${store} میں خوش آمدید۔\nدوائی منگوانے کے لیے نام اور مقدار لکھیں، جیسے "Panadol 2 پتے"۔ ڈاکٹر کے نسخے کی تصویر بھی بھیج سکتے ہیں۔`,
    en: `Hello! Welcome to ${store}.\nTo order, type the medicine and quantity, e.g. "Panadol 2 strips". You can also send a photo of your prescription.`,
  }),
  notUnderstood: (lang: Lang) => pick(lang, {
    roman_ur: `Maaf kijiye, samajh nahi aaya. Dawai ka naam aur miqdaar likhein (jaise "Panadol 2 patte") ya nuskhe ki photo bhejein.`,
    ur: `معاف کیجیے، سمجھ نہیں آیا۔ دوائی کا نام اور مقدار لکھیں (جیسے "Panadol 2 پتے") یا نسخے کی تصویر بھیجیں۔`,
    en: `Sorry, I didn't understand. Type the medicine and quantity (e.g. "Panadol 2 strips") or send a photo of your prescription.`,
  }),
  bill: (lang: Lang, store: string, lines: BillLine[], total: number) => {
    const head = pick(lang, { roman_ur: `Aap ka bill — ${store}`, ur: `آپ کا بل — ${store}`, en: `Your bill — ${store}` });
    const body = lines.map((l) => `• ${describeQty(l.medicine, l.qtyUnits, lang, l.asked)} × ${displayName(l.medicine)} — ${formatPKR(l.lineTotal)}`);
    const tot = pick(lang, { roman_ur: `Kul raqam: ${formatPKR(total)}`, ur: `کل رقم: ${formatPKR(total)}`, en: `Total: ${formatPKR(total)}` });
    return [head, ...body, tot].join("\n");
  },
  askFulfilment: (lang: Lang) => pick(lang, {
    roman_ur: "Ghar delivery chahiye ya store se pickup karenge?", ur: "گھر ڈیلیوری چاہیے یا اسٹور سے پک اپ کریں گے؟",
    en: "Home delivery or pickup from the store?",
  }),
  fulfilmentOptions: (lang: Lang) => pick(lang, {
    roman_ur: "1 Ghar delivery\n2 Store se pickup", ur: "1 گھر ڈیلیوری\n2 اسٹور سے پک اپ", en: "1 Home delivery\n2 Store pickup",
  }),
  fulfilmentButtons: (lang: Lang) => [
    { id: "delivery", title: pick(lang, { roman_ur: "Ghar delivery", ur: "گھر ڈیلیوری", en: "Home delivery" }) },
    { id: "pickup", title: pick(lang, { roman_ur: "Store se pickup", ur: "اسٹور سے پک اپ", en: "Store pickup" }) },
  ],
  askAddress: (lang: Lang) => pick(lang, {
    roman_ur: "Delivery ka pata (address) bhej dein.", ur: "ڈیلیوری کا پتہ بھیج دیں۔", en: "Please send your delivery address.",
  }),
  askPayment: (lang: Lang) => pick(lang, {
    roman_ur: "Payment kaise karenge?", ur: "ادائیگی کیسے کریں گے؟", en: "How would you like to pay?",
  }),
  paymentOptions: (lang: Lang) => pick(lang, {
    roman_ur: "1 Cash on delivery\n2 JazzCash\n3 Easypaisa", ur: "1 کیش آن ڈیلیوری\n2 JazzCash\n3 Easypaisa",
    en: "1 Cash on delivery\n2 JazzCash\n3 Easypaisa",
  }),
  paymentButtons: (lang: Lang) => [
    { id: "pay_cash", title: pick(lang, { roman_ur: "Cash on delivery", ur: "کیش آن ڈیلیوری", en: "Cash on delivery" }) },
    { id: "pay_jazzcash", title: "JazzCash" },
    { id: "pay_easypaisa", title: "Easypaisa" },
  ],
  confirmed: (lang: Lang, o: { id: number; total: number; payment: string; fulfilment: "pickup" | "delivery"; address?: string | null; otp: string; walletNumber?: string | null }) => {
    const pay = paymentLabel(o.payment, lang);
    const lines = [
      pick(lang, { roman_ur: `Order #${o.id} confirm ho gaya ✅`, ur: `آرڈر #${o.id} کنفرم ہو گیا ✅`, en: `Order #${o.id} confirmed ✅` }),
      pick(lang, { roman_ur: `Kul raqam: ${formatPKR(o.total)} — ${pay}`, ur: `کل رقم: ${formatPKR(o.total)} — ${pay}`, en: `Total: ${formatPKR(o.total)} — ${pay}` }),
    ];
    if (o.fulfilment === "delivery") {
      lines.push(pick(lang, { roman_ur: `Delivery: ${o.address ?? ""}`, ur: `ڈیلیوری: ${o.address ?? ""}`, en: `Delivery to: ${o.address ?? ""}` }));
      lines.push(pick(lang, {
        roman_ur: `Delivery OTP: ${o.otp} (rider ko dawai lete waqt yahi code batayein)`,
        ur: `ڈیلیوری OTP: ${o.otp} (دوائی لیتے وقت رائیڈر کو یہی کوڈ بتائیں)`,
        en: `Delivery OTP: ${o.otp} (give this code to the rider when you receive the order)`,
      }));
      lines.push(pick(lang, {
        roman_ur: "Tracking: order tayyar hone aur rider ke rawana hone par aap ko yahin itla di jaye gi.",
        ur: "ٹریکنگ: آرڈر تیار ہونے اور رائیڈر کے روانہ ہونے پر آپ کو یہیں اطلاع دی جائے گی۔",
        en: "Tracking: we'll message you here when the order is packed and when the rider leaves.",
      }));
    } else {
      lines.push(pick(lang, {
        roman_ur: `Pickup code: ${o.otp} (counter par yahi code batayein). Order tayyar hone par aap ko yahin itla di jaye gi.`,
        ur: `پک اپ کوڈ: ${o.otp} (کاؤنٹر پر یہی کوڈ بتائیں)۔ آرڈر تیار ہونے پر آپ کو یہیں اطلاع دی جائے گی۔`,
        en: `Pickup code: ${o.otp} (show it at the counter). We'll message you here when it's ready.`,
      }));
    }
    if ((o.payment === "jazzcash" || o.payment === "easypaisa") && o.walletNumber) {
      lines.push(pick(lang, {
        roman_ur: `${pay} par ${formatPKR(o.total)} is number par bhejein: ${o.walletNumber} (Order #${o.id} likhein).`,
        ur: `${pay} پر ${formatPKR(o.total)} اس نمبر پر بھیجیں: ${o.walletNumber} (آرڈر #${o.id} لکھیں)۔`,
        en: `Send ${formatPKR(o.total)} by ${pay} to ${o.walletNumber} (mention order #${o.id}).`,
      }));
    } else if (o.payment === "jazzcash" || o.payment === "easypaisa") {
      lines.push(pick(lang, {
        roman_ur: `${pay} account ki tafseel hamara staff yahin bhej dega.`,
        ur: `${pay} اکاؤنٹ کی تفصیل ہمارا عملہ یہیں بھیج دے گا۔`,
        en: `Our staff will send the ${pay} account details here.`,
      }));
    }
    return lines.join("\n");
  },
  cancelled: (lang: Lang, id: number) => pick(lang, {
    roman_ur: `Theek hai, order #${id} cancel kar diya gaya.`, ur: `ٹھیک ہے، آرڈر #${id} منسوخ کر دیا گیا۔`, en: `OK, order #${id} has been cancelled.`,
  }),
  fulfilled: (lang: Lang, id: number, store: string) => pick(lang, {
    roman_ur: `Order #${id} mukammal. Shukriya! — ${store}`, ur: `آرڈر #${id} مکمل۔ شکریہ! — ${store}`, en: `Order #${id} completed. Thank you! — ${store}`,
  }),
  stop: (lang: Lang) => pick(lang, {
    roman_ur: "Aap ko ab reminder nahi bheje jayenge. Dobara shuru karne ke liye START likhein.",
    ur: "آپ کو اب یاد دہانی نہیں بھیجی جائے گی۔ دوبارہ شروع کرنے کے لیے START لکھیں۔",
    en: "You won't get reminders any more. Reply START to turn them back on.",
  }),
  start: (lang: Lang) => pick(lang, {
    roman_ur: "Reminder dobara shuru kar diye gaye. Band karne ke liye STOP likhein.",
    ur: "یاد دہانی دوبارہ شروع کر دی گئی۔ بند کرنے کے لیے STOP لکھیں۔",
    en: "Reminders are back on. Reply STOP to turn them off.",
  }),
  refillNo: (lang: Lang) => pick(lang, {
    roman_ur: "Theek hai, shukriya. Zaroorat ho to yahan likh dein.", ur: "ٹھیک ہے، شکریہ۔ ضرورت ہو تو یہاں لکھ دیں۔",
    en: "OK, thank you. Message us here whenever you need it.",
  }),
  refillReview: (lang: Lang) => pick(lang, {
    roman_ur: "Shukriya! Aap ka refill order bana diya gaya hai. Pharmacist check karke bill bhejenge.",
    ur: "شکریہ! آپ کا ری فل آرڈر بنا دیا گیا ہے۔ فارماسسٹ چیک کر کے بل بھیجیں گے۔",
    en: "Thank you! Your refill order is created. The pharmacist will check it and send the bill.",
  }),
  rxNeeded: (lang: Lang, names: string[]) => pick(lang, {
    roman_ur: `${names.join(", ")} ke liye doctor ka nuskha zaroori hai. Nuskhe ki photo bhej dein, pharmacist check karke bill bhejenge.`,
    ur: `${names.join("، ")} کے لیے ڈاکٹر کا نسخہ ضروری ہے۔ نسخے کی تصویر بھیج دیں، فارماسسٹ چیک کر کے بل بھیجیں گے۔`,
    en: `${names.join(", ")} needs a doctor's prescription. Please send a photo of it; the pharmacist will check and send the bill.`,
  }),
  pharmacistReview: (lang: Lang) => pick(lang, {
    roman_ur: "Shukriya! Hamare pharmacist aap ka order check kar rahe hain, thori dair mein bill bhej diya jaye ga.",
    ur: "شکریہ! ہمارے فارماسسٹ آپ کا آرڈر چیک کر رہے ہیں، تھوڑی دیر میں بل بھیج دیا جائے گا۔",
    en: "Thank you! Our pharmacist is checking your order and will send the bill shortly.",
  }),
  rxReceived: (lang: Lang, n: number) => n > 0
    ? pick(lang, {
      roman_ur: `Nuskha mil gaya. Humne ${n} dawaiyan parhi hain; pharmacist har dawai check karke bill bhejenge.`,
      ur: `نسخہ مل گیا۔ ہم نے ${n} دوائیاں پڑھی ہیں؛ فارماسسٹ ہر دوائی چیک کر کے بل بھیجیں گے۔`,
      en: `Prescription received. We read ${n} medicine(s); the pharmacist will check each one and send the bill.`,
    })
    : pick(lang, {
      roman_ur: "Nuskha mil gaya. Hamare pharmacist isay check karke bill bhejenge.",
      ur: "نسخہ مل گیا۔ ہمارے فارماسسٹ اسے چیک کر کے بل بھیجیں گے۔",
      en: "Prescription received. Our pharmacist will check it and send the bill.",
    }),
  unavailable: (lang: Lang, names: string[]) => pick(lang, {
    roman_ur: `Maaf kijiye, ${names.join(", ")} abhi stock mein nahi.`,
    ur: `معاف کیجیے، ${names.join("، ")} ابھی اسٹاک میں نہیں۔`,
    en: `Sorry, ${names.join(", ")} is out of stock right now.`,
  }),
  substituteOffer: (lang: Lang, o: { original: string; substitute: string; salt: string; qty: string; price: number; cheaper: number }) => {
    const saving = o.cheaper > 0
      ? pick(lang, { roman_ur: ` (${formatPKR(o.cheaper)} sasti)`, ur: ` (${formatPKR(o.cheaper)} سستی)`, en: ` (${formatPKR(o.cheaper)} cheaper)` })
      : o.cheaper < 0
        ? pick(lang, { roman_ur: ` (${formatPKR(-o.cheaper)} mehngi)`, ur: ` (${formatPKR(-o.cheaper)} مہنگی)`, en: ` (${formatPKR(-o.cheaper)} more)` })
        : "";
    return pick(lang, {
      roman_ur: `${o.original} stock mein nahi. Isi formula (${o.salt}) ki ${o.substitute} hai: ${o.qty} — ${formatPKR(o.price)}${saving}.`,
      ur: `${o.original} اسٹاک میں نہیں۔ اسی فارمولے (${o.salt}) کی ${o.substitute} موجود ہے: ${o.qty} — ${formatPKR(o.price)}${saving}۔`,
      en: `${o.original} is out of stock. Same formula (${o.salt}): ${o.substitute}, ${o.qty} — ${formatPKR(o.price)}${saving}.`,
    });
  },
  askSubstitute: (lang: Lang) => pick(lang, {
    roman_ur: "Alternative bhej dein? Jawab dein: HAAN ya NAHI.", ur: "متبادل بھیج دیں؟ جواب دیں: ہاں یا نہیں۔",
    en: "Shall we send the alternative? Reply YES or NO.",
  }),
  allUnavailable: (lang: Lang) => pick(lang, {
    roman_ur: "Hum ne aap ki talab note kar li hai; stock aate hi itla kar denge.",
    ur: "ہم نے آپ کی طلب نوٹ کر لی ہے؛ اسٹاک آتے ہی اطلاع کر دیں گے۔",
    en: "We've noted your request and will let you know when it's back in stock.",
  }),
  addressSaved: (lang: Lang) => pick(lang, {
    roman_ur: "Shukriya, aap ka pata save kar liya gaya.", ur: "شکریہ، آپ کا پتہ محفوظ کر لیا گیا۔", en: "Thanks, your address is saved.",
  }),
};

export function paymentLabel(p: string, lang: Lang): string {
  if (p === "cash") return pick(lang, { roman_ur: "Cash on delivery", ur: "کیش آن ڈیلیوری", en: "Cash on delivery" });
  if (p === "jazzcash") return "JazzCash";
  if (p === "easypaisa") return "Easypaisa";
  if (p === "card") return pick(lang, { roman_ur: "Card", ur: "کارڈ", en: "Card" });
  return p;
}
