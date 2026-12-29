---
title: DawaDesk public product page — screens and flows
created: 2026-12-29
source: https://www.techmagsolutions.com/products/pharmacy (read 2026-12-29)
scope: public marketing page only. No app files were downloaded; no code, design assets or copy were taken. Short quotes are for reference only.
---

# DawaDesk: what the public pages show

## Where it is published
- Only on the vendor's site (Tech Mag Solutions, Pakistan, demo through their WhatsApp number). The site has no Google Play or App Store link, and a Google Play search for "DawaDesk" on 2026-12-29 returned only unrelated apps. So it is sold as a set-up service with a web dashboard, not as a store-listed app.
- The page has two videos ("full tour", "late-night order") and seven screenshots shown with sample data. They are images, so only their captions can be read.

## Screens (from the screenshot captions)
| Screen | What the caption says it contains |
|---|---|
| Order on WhatsApp | Customer types in Roman Urdu; bot replies with a priced bill and delivery options |
| Prescription, Verified | AI reads the photo into a draft; out-of-stock brands get a same-salt substitute; pharmacist approves |
| Rider App | Cash to collect, navigation, OTP-confirmed delivery; WhatsApp update to customer at each step |
| Owner Dashboard | Today's sales, refill revenue, cash with riders, khata outstanding, and everything that needs attention today on one screen |
| Refill Reminders | Every customer on a monthly medicine, run-out date, whether reminded; one button sends all due reminders |
| Counter POS | Batch expiry on every line; Cash / Card / JazzCash / Easypaisa / Khata; loyalty points linked to WhatsApp profile |
| Inventory & Expiry | Batch-wise stock, FEFO, a 90-day list of what to sell first, return or pull |

## Conversation flows shown as chat mock-ups
1. **Text order:** customer lists medicines in Roman Urdu with strip counts ("… 2 patte aur …"). The bot replies with "Aap ka order", one bullet per item as qty × brand + strength with its price, and a total ("Kul raqam"). Then two choices: home delivery or store pickup.
2. **Refill (next month, automatic):** greeting by name, the **medicine named**, "3 din mein khatam ho jayegi", and an offer to send it. A one-tap "Haan" reply button.
3. **Out of stock + Rx:** customer asks for a brand. The bot says it's out of stock and offers the same salt under another brand, with its price and how much cheaper it is, and asks whether to send the alternative. After "Haan", because it's prescription-only, the bot asks for a photo of the doctor's nuskha. The pharmacist verifies it on the dashboard. Then the bill and total, and a payment choice (COD / JazzCash / Easypaisa). Then the order is confirmed with a **4-digit delivery OTP** and a tracking link, and a rider-left message with an ETA.

## Stated rules and claims
- Runs on the pharmacy's own WhatsApp Business number via the official WhatsApp Business Platform.
- The bot never sells Rx items alone: a prescription photo is needed, and the pharmacist verifies every AI-drafted order before any price goes out. Regular monthly patients with a prescription on file can reorder through refill reminders.
- Understands English, Urdu script and Roman Urdu, including "2 patte" and "do dabbi", and replies in the customer's language.
- Counter sales enrol into refill reminders automatically.
- The reorder list is built from low stock **and customer demand** (items asked for but not in stock), and is sent to distributors on WhatsApp.
- Khata reminders carry a JazzCash/Easypaisa payment link.
- Onboarding: import medicine list and stock, set up the WhatsApp number, train staff; can start with WhatsApp ordering + refill reminders only, keeping the existing POS.
- No pricing on the page.

## What this changed in our build (see PLAN.md §2a)
Bill format and pickup/delivery choice; substitutes shown with savings; Rx-by-text asks for a nuskha photo; payment step then a delivery OTP; Urdu number words ("do dabbi"); reply in the customer's latest language; Rx reorders via refill still go through pharmacist review; dashboard home with a "needs attention today" panel; full refill-plan list; batch + expiry shown on POS lines; reorder list includes missed demand; optional store setting to name the medicine in reminders (default off, for privacy).
