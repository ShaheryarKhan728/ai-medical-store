---
title: Reel product analysis and competitor apps (pharmacy refill reminders)
created: 2026-12-29
purpose: Research input for building the AI medical store product. Written to be read by AI coding agents.
source_reel: https://www.instagram.com/reel/Dha9Cn2BFBr/
status: research (not a spec). Claims come from vendor pages and app listings; see "Verification" on each entry.
---

# Reel product analysis and competitor apps

## 0. TL;DR for agents

- The reel (by Instagram creator `@deepakk.builds`, India, prices in INR) does **not** show a shipped app. It shows a **DIY B2B kit** for retail pharmacies ("medical stores"): Google Sheets + Google Apps Script + ChatGPT-written code + WhatsApp. A freelancer sets it up for a store and charges a monthly fee (reel's example: ₹10,000 per store, 10 stores = ₹1,00,000/month).
- Core features: (1) **refill reminders** for chronic medicines, computed from quantity bought, sent on WhatsApp 3 days before run-out; (2) a **daily 9 AM task list** of whom to message; (3) a **medicine expiry tracker** that floats near-expiry stock to the top in red.
- **This already exists in Pakistan as a real product**: **DawaDesk** by Tech Mag Solutions (Pakistan, +92, PKR, JazzCash/Easypaisa, Urdu/Roman Urdu). It is a superset of the reel: WhatsApp ordering bot, AI prescription reading, refill reminders 3 days before run-out, POS, expiry, rider app, khata. Pricing not public.
- Other Pakistani pharmacy software (**PharNix**, **KarobarPlus**, **SellyPOS**) cover POS + expiry + WhatsApp bills/khata reminders but **not** refill reminders or AI (per their own pages).
- Pakistani consumer pharmacy apps (**Dawaai**, **DVAGO**) are B2C delivery apps, not store-side retention tools. Dawaai lists "reminders for prescribed medicines"; DVAGO does not mention reminders.
- Strongest feature references abroad: **PingMeDoc** (India, AI WhatsApp order agent + predictive refills + expiry), **Medstocksy** (India, ₹399/mo, refill CRM + expiry), **Beejek** (Gulf, WhatsApp retention automation, $59–99/mo), **Nimble**/**BestRx** (US, refill automation).
- Pakistan-specific cost: WhatsApp utility messages cost **$0.0150 each in Pakistan vs $0.0014 in India** (from Oct 1, 2026, per ProPakistani). A reminder-heavy product's unit economics in Pakistan are ~10x worse than the reel's Indian pitch. Design around free 24-hour service windows (customer-initiated replies) and batching.

## 1. The reel, decoded

Account: `@deepakk.builds` (Deepak). Length ~40 s. Language: Hindi/Hinglish. Format: animated explainer + screen mockups. CTA: follow and comment "MEDICAL" to get the "Medical Kit" by DM (comment-to-DM funnel).

### 1.1 Problem stated
A customer buys 30 BP tablets. After 30 days they need more. Store A ("Sharma Medical") bills and forgets; the customer buys elsewhere next month. Store B ("Gupta Medical") logs the sale, the sheet calculates the run-out date, and a WhatsApp reminder 3 days before brings the order back (+₹640 repeat sale).

### 1.2 Screens shown (rebuild targets)
1. **Sales/refill sheet**: columns `Naam` (name) | `Goli` (tablet count) | `Khatam` (run-out date). Example: Ramesh, 30, 27 Jan (= purchase 28 Dec + 30 days).
2. **WhatsApp reminder**: "Ramesh ji, BP ki dawai 3 din mein khatam ho jaayegi. Bhej dein?" → customer: "Haan, bhej do" → "Order mil gaya (+₹640 phir se)".
3. **Daily dashboard (9:00 AM)**: counters `Aaj ke message` (messages today, 0 → 8) and `Wapas aaye` (customers returned, 21). Rows: patient · condition (BP, Sugar, Thyroid, Vitamin D) · days left (1–3). Each row has a green `WhatsApp` button that turns into a grey `Bheja` (sent) tag.
4. **Expiry tracker**: items with expiry (Cough syrup Aug 27, Eye drops Jun 27, ORS Mar 27, Pain gel "18 din", Vitamin C Nov 27). Near-expiry turns red/pink and moves to top.
5. **Apps Script** `Code.gs` with a daily function `roz9Baje()` ("every day at 9") that filters patients with run-out ≤ 3 days.

### 1.3 Inferred architecture (reel kit)
- Data: one Google Sheet per store (tabs: Sales, Inventory/Expiry, Dashboard).
- Logic: `runOut = purchaseDate + quantity / dailyDose` (reel assumes 1 tablet/day). Daily time-driven trigger at 09:00.
- Messaging: very likely **click-to-chat** (`wa.me` links opened by staff), not the WhatsApp Business API. The "button → Bheja" pattern implies a human taps send. Unverified.
- AI: ChatGPT only writes the script and message templates. No AI at runtime.

### 1.4 Business model pitched
Freelancer/agency sells setup + monthly service to local pharmacies. Sales hook: "Pichhle mahine ke kitne grahak wapas aaye?" (How many of last month's customers came back?). The ₹10,000/store figure is labeled "example hisaab" (example math), not proof.

### 1.5 Gaps in the reel kit (opportunities)
- Assumes 1 dose/day; no dosage/frequency capture.
- Manual entry of each sale; no POS integration.
- No consent/opt-out, no prescription validity checks, no Rx-only gating.
- Sheets do not scale past one store; no multi-user roles.
- No ordering, payment, delivery or stock check after the "Haan" reply.

## 2. Is it on the market? Pakistan focus

| Question | Answer | Confidence |
|---|---|---|
| Does the exact reel kit exist as a product? | It is a creator's giveaway/lead magnet, not a commercial product. | High (from the reel) |
| Is the same idea sold in Pakistan? | Yes: **DawaDesk** (Tech Mag Solutions) markets WhatsApp refill reminders 3 days before run-out, plus ordering, POS and expiry. | Medium: vendor page only, no customer count, no public pricing |
| Do mainstream Pakistani pharmacy POS tools do refill reminders? | Not per their pages (PharNix, KarobarPlus, SellyPOS). They do expiry + WhatsApp bills/khata reminders. | Medium |
| Do Pakistani B2C pharmacy apps do it? | Dawaai lists reminders for prescribed medicines; DVAGO doesn't mention reminders. These are the store's competitors, not tools for the store. | Medium |
| Regulation | Online pharmacy rules in Pakistan were unclear as of Feb 2022: provinces treat online sales as legal only when tied to a licensed physical store; DRAP called health a provincial matter. Re-check current Punjab/Sindh/ICT rules before launch. | Low (2022 source) |
| WhatsApp cost in Pakistan | Utility $0.0150, marketing $0.0473, authentication $0.0150 per message from Oct 1, 2026 (India: utility $0.0014). | Medium (ProPakistani, Sep 15, 2026) |

## 3. Competitor catalogue

Schema for each entry: `name`, `country`, `segment` (B2B store tool / B2C app / messaging platform / open source), `pricing`, `features[]`, `flows{}`, `ai[]`, `source`, `verification`.

### 3.1 Pakistan

#### DawaDesk (Tech Mag Solutions) — closest match
- country: Pakistan (PKR, +92, Karachi/Lahore/Islamabad, JazzCash/Easypaisa, Urdu + Roman Urdu)
- segment: B2B store tool (WhatsApp-first pharmacy software)
- pricing: not listed; free live demo via WhatsApp
- features:
  - 24/7 WhatsApp ordering assistant on the pharmacy's own WhatsApp Business number; checks live stock, replies with prices and delivery options
  - Understands English, Urdu script and Roman Urdu, including local quantities ("2 patte")
  - Prescription photo → AI drafts cart → pharmacist approves each line before price is sent; Rx-only items can't be sold by the bot alone
  - Same-salt substitutes from another company when a brand is out of stock
  - Refill reminders 3 days before a monthly medicine runs out; one tap creates the order; counter buyers auto-enrolled; owner button sends all due reminders
  - Counter POS: batch expiry per line; cash, card, JazzCash, Easypaisa, khata; loyalty points tied to WhatsApp profile; printed + WhatsApp receipts
  - Batch-wise inventory, FEFO selling, 90-day expiry alerts, reorder list sent to distributors on WhatsApp
  - Rider app: cash to collect, navigation, delivery confirmed by customer OTP, per-rider COD settlement
  - Khata (credit) with WhatsApp reminders that include a JazzCash/Easypaisa link
  - Owner dashboard: sales by channel, refill revenue, cash with riders, khata outstanding, out-of-stock demand report
- flows:
  - onboarding: import medicine list + stock → set up WhatsApp number → staff training. Can start with WhatsApp ordering + refill reminders only, keeping the existing POS
  - order: customer messages → bot checks stock → priced bill → delivery or pickup → COD/JazzCash/Easypaisa → confirmation with delivery OTP + tracking link
  - refill: reminder before run-out → tap to reorder → order created
  - delivery: rider collects cash, navigates, confirms with OTP; customer gets WhatsApp updates
  - expiry: alert 90 days ahead → sell first / return / remove
- ai: prescription OCR to draft cart, multilingual NLU, stock Q&A, salt-substitute suggestions
- source: https://www.techmagsolutions.com/products/pharmacy
- verification: vendor marketing page only. No pricing, client list, app-store listing or reviews found.

#### PharNix
- country: Pakistan (FBR, PKR)
- segment: B2B POS (desktop, offline-first)
- pricing: Basic Rs 599/month; Professional Rs 2,999 / 6 months; Enterprise Rs 5,499 / 12 months; 7-day free trial (promo prices, page shows "regular" prices higher)
- features: 3-second thermal billing; FBR Tier-1 fiscal QR + invoice reporting; "Batch Expiry Radar" 90/60/30-day alerts, FIFO, supplier return debit notes; WhatsApp bill slips and udhaar reminders with read tracking; 28,000+ preloaded Pakistani medicines with trade/retail prices; offline SQLite with cloud sync; profit, tax, cash-drawer reports; multi-cashier (Pro); multi-branch (Enterprise)
- flows: install → log in → import stock; billing: search → auto-pick earliest-expiry batch → FBR QR → print + WhatsApp copy; dues: WhatsApp reminders
- ai: none mentioned. Refill reminders: not mentioned
- source: https://pharnix.com/
- verification: vendor page; performance and "#1" claims unverified

#### KarobarPlus
- country: Pakistan (Islamabad)
- segment: B2B POS/accounting (browser or offline Windows)
- pricing: free trial; prices not on the pharmacy page
- features: batch + expiry on purchase; sell by tablet/strip/box; nearest-expiry-first with warning before expired stock is billed; formula (generic) search across brands; 30/90-day expiry report with write-off; supplier ledgers; customer khata; online store link; Urdu/English toggle; staff logins; WhatsApp bills and khata reminders
- flows: enter delivery bill with batch/expiry → search by formula at counter → sell strip → khata + WhatsApp reminder → review expiry + profit at close
- ai: none mentioned. Refill reminders: not mentioned
- source: https://www.karobarplus.org/software/pharmacy
- verification: vendor page

#### SellyPOS
- country: Pakistan
- segment: B2B POS (Windows, offline)
- pricing: Basic Rs 35,000 one-time; Professional Rs 45,000 one-time; no monthly fee; 7-day trial
- features: loose tablet/strip/box from one stock; minimum price lock; search by brand/generic/salt with fuzzy matching; 18,567 preloaded products; licence number + pharmacist name on receipts; low stock, barcodes, optional batch/expiry
- ai / refill / customer WhatsApp: not mentioned
- source: https://sellypos.com/pharmacy-software/
- verification: vendor page

#### Dawaai (Dawaai Private Ltd)
- country: Pakistan
- segment: B2C online pharmacy + health app
- features: online medicine ordering; reminders for prescribed medicines; video consults with specialists, free GP chat; lab tests with home sample collection; home nursing, dental, physio; health tracking (glucose, BP, body fat)
- flows: browse/search → cart → checkout; payment COD, card, bank transfer; prescription upload mentioned only in a review
- ai: none mentioned
- source: https://apps.apple.com/pk/app/dawaai/id1338629177 (v3.25.3)
- verification: App Store listing; visible reviews complain about delays and stock-outs

#### DVAGO (Novacare Pvt Ltd)
- country: Pakistan (pharmacy chain + app)
- segment: B2C online pharmacy
- features: 10,000+ products; cart checkout; prescription upload while ordering; COD or card; bank discounts via card BIN in promo field; "1 hour" delivery claim, nationwide delivery; live pharmacist chat 9 AM–6 PM
- reminders / ai: not mentioned
- source: App Store data via https://mwm.ai/de/apps/dvago-pharmacy-healthcare/1603962269 (v2.1.46, first release Feb 2022)
- verification: third-party copy of App Store listing (stored Nov 2026); reviews report delays

### 3.2 India (same market as the reel)

#### PingMeDoc (PingMeDoc HealthTech Pvt Ltd, Chennai)
- segment: B2B pharmacy OS with AI
- pricing: not on page (customer membership ₹299/yr is separate)
- features: preloaded catalogue with generic-substitution map (15,000); batch/expiry/stock; prescription queue (approve/reject/request info) with Schedule H/H1 gating; POs and GRN; coupons, memberships; CLV reports; GST billing; consent records; branded storefront; rider delivery
- flows:
  - refill: predictive reminders for chronic-therapy patients; win-back lists (stopped long-term therapy, lapsed big spenders, refills due this week) → WhatsApp campaign → AI agent handles replies
  - WhatsApp order: Rx photo → AI reads + verifies → prices → confirm saved address → UPI in chat → live tracking
  - expiry: alerts, quarantine; dashboard of batches expiring in 90 days
- ai: WhatsApp order agent (Rx reading, booking), product enrichment/SEO text, auto-categorisation, substitution suggestions
- source: https://www.pingmedoc.com/business/pharmacy
- verification: vendor page

#### Medstocksy (Lucknow)
- segment: B2B inventory + refill CRM
- pricing: ₹399/month or ₹3,999/year; ₹50 7-day test plan
- features: real-time stock, low-stock + expiry alerts, multi-warehouse; patient profiles with dosage and frequency; scheduled WhatsApp refill reminders; GST billing; demand forecasting
- flows: register supplier → log prescription → tag sale to patient with dosage/frequency → scheduled WhatsApp refill alert → repeat sale
- ai: not stated ("smart forecasting" unexplained)
- source: https://www.medstocksy.in/
- verification: vendor page; trial terms on page contradict each other

#### Pharma24*7
- segment: B2B cloud pharmacy software
- pricing: ₹9,999 onboarding + ₹3,500/year; 7-day trial
- features: GST billing, stock + expiry alerts, credit reminders, barcode billing, WhatsApp orders/bills/refill reminders, app + WhatsApp online orders, multi-branch roles, Android/iOS
- source: https://pharma247.in/pharmacy-software-india
- verification: vendor page

#### Marg ERP (Marg Compusoft)
- segment: B2B ERP, market leader for Indian chemists
- features: automated prescription reminders on WhatsApp; WhatsApp invoices with pay link; ledger/payment reminders; notify customer when a "Promise Order" item arrives; expiry tracking + supplier returns; ERP-to-ERP distributor ordering; salt-based substitutes; "Pass Ki Dukaan" local online orders
- pricing: not on page; 15-day trial
- Pakistan: not mentioned
- source: https://margcompusoft.com/retail/medical_store_software.html
- verification: vendor page (stored Dec 29, 2026)

#### Cure Clock
- segment: WhatsApp Business API platform for pharmacies
- features: daily dose reminders, refill alerts with YES-to-confirm reply, adherence tracking, restock alerts for waitlisted patients, promotions; dashboard or API
- pricing: contact sales
- source: https://cureclock.com/for-pharmacies
- verification: vendor page

#### Pill_reminder (open source, GitHub `venu-glitch/Pill_reminder`)
- segment: white-label WhatsApp pill + refill reminder platform (India first, Dubai next)
- stack: Next.js + TypeScript, Postgres with row-level security (multi-tenant), BullMQ scheduler with dead-letter queue, Meta WhatsApp Cloud API adapter + local simulator, Docker Compose, Vitest
- features: OTP login, roles, audit log; patient records, medicine autocomplete, run-out calculation; immutable consent ledger; QR enrollment; daily dose summary (max 1 message/patient) with Taken/Missed/Help replies; caregiver messages; English/Hindi voice notes; refill offsets −3, −1, +2 days from run-out; STOP opt-out; cost meter that auto-pauses sending; kill switches; marketing off by default
- maturity: early (README self-rates proven score 1/10; synthetic data; 46 commits, 0 stars)
- license: not stated on page — do not copy code without checking
- source: https://github.com/venu-glitch/Pill_reminder
- verification: README via fetch on 2026-12-29; useful as an architecture reference

### 3.3 Gulf / Middle East

#### Beejek
- country: UAE, KSA, Oman, Qatar, Kuwait, Bahrain, Jordan, Egypt
- segment: WhatsApp retention automation for retail (pharmacy vertical page)
- pricing: Starter $59/mo + $99 setup (2 stores); Pro $99/mo + $99 setup (unlimited); per-message charges extra
- features: refill reminder at configurable 25–30 days after purchase; WhatsApp receipts with loyalty points; NPS survey +2 h; Google review request day 1; win-back day 90; broadcasts; counter "customer capture" (phone + total) when no POS; multi-branch; Arabic/English; POS integrations (Loyverse, Lightspeed, Shopify, Dynamics 365, REST)
- note: reminders are time-since-purchase, not prescription-based; medicine names are not put in messages (privacy choice worth copying)
- source: https://www.beejek.com/industries/pharmacies
- verification: vendor page

### 3.4 US / global

#### Nimble
- refill flow: reminder a few days before run-out → patient confirms → refill request auto-routed to pharmacy team → ready-for-pickup status updates; pharmacy chooses eligible Rx and timing; patient sets contact preferences; runs beside existing PMS; 24/7 chat
- stat (vendor): retail pharmacies +5.4% refills by month two; specialty +17.5%
- source: https://www.nimblerx.com/articles/how-pharmacy-workflow-automation-for-refills-brings-patients-back

#### BestRx (Best Computer Systems, Illinois)
- features: refill-due reminders; two-way SMS (confirm pickup, request refill, ask questions); YLP patient app (refill requests, notifications, history, messaging, family prescriptions)
- source: https://www.bestrx.com/features/patient-engagement

#### Chatwoot (open-source support inbox, pharmacy vertical)
- features: WhatsApp/SMS refill campaigns (Business+ plans); refill requests via chat; AI agent "Captain" suggests/drafts replies for pharmacist review; pre-chat forms (Rx number, DOB); routing to pharmacist; consent timestamps as contact attributes
- note: says it is not HIPAA certified
- source: https://www.chatwoot.com/industries/pharmacies

## 4. Feature matrix

Legend: Y = stated on source, – = not mentioned, ? = unclear.

| Feature | Reel kit | DawaDesk PK | PharNix PK | KarobarPlus PK | SellyPOS PK | Dawaai PK | DVAGO PK | PingMeDoc IN | Medstocksy IN | Marg IN | Beejek Gulf | Nimble US |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Refill reminder by run-out date | Y | Y | – | – | – | Y? | – | Y | Y | Y | time-based | Y |
| WhatsApp channel | Y | Y | Y (bills/khata) | Y (bills/khata) | – | – | – | Y | Y | Y | Y | SMS/chat |
| Daily "who to message" list | Y | Y (send-all button) | – | – | – | – | – | Y (win-back lists) | ? | ? | – | – |
| Expiry tracking/alerts | Y | Y | Y | Y | optional | n/a | n/a | Y | Y | Y | – | – |
| POS / billing | – | Y | Y | Y | Y | n/a | n/a | Y | Y | Y | integrates | integrates |
| WhatsApp ordering bot | – | Y | – | – | – | – | – | Y | – | ? | – | – |
| AI prescription reading | – | Y | – | – | – | – | – | Y | – | – | – | – |
| Salt/generic substitutes | – | Y | – | Y (search) | Y (search) | – | – | Y | – | Y | – | – |
| Local wallets (JazzCash/Easypaisa) | – | Y | – | – | – | – | – | UPI | – | pay link | – | – |
| Khata / credit reminders | – | Y | Y | Y | – | n/a | n/a | – | – | Y | – | – |
| Delivery / rider | – | Y | – | – | – | Y | Y | Y | – | – | – | pickup |
| FBR / tax compliance | – | ? | Y | – | – | n/a | n/a | GST | GST | GST | – | – |
| Urdu / Roman Urdu | n/a (Hindi) | Y | ? | Y | Urdu videos | ? | ? | – | – | – | Arabic | – |
| Consent / opt-out | – | ? | – | – | – | – | – | Y | – | – | Meta templates | Y |
| Public pricing | n/a | – | Y | – | Y | free app | free app | – | Y | – | Y | – |

## 5. Canonical flows to implement (synthesised)

These merge the best patterns above. Use as user stories.

### F1. Store onboarding
1. Owner signs up with phone OTP.
2. Import stock: preloaded Pakistani medicine DB (PharNix 28k / SellyPOS 18.5k show this is expected) + Excel/CSV import.
3. Connect WhatsApp: start with click-to-chat (zero API cost), upgrade to WhatsApp Cloud API.
4. Optional: keep existing POS and only add retention (DawaDesk and Beejek both offer this "lite" entry).

### F2. Capture a chronic sale (counter)
1. Staff enters/selects customer by phone number.
2. Adds medicine, quantity, dosage (tablets per day), condition tag (BP, Sugar, Thyroid…).
3. System computes `runOutDate = saleDate + floor(qty / dosePerDay)` and enrols the customer for reminders after recording consent.
4. WhatsApp receipt sent.

### F3. Daily refill run (the reel's core)
1. 09:00 local job builds list: `runOutDate - today ∈ {3,1}` and overdue `+2` (Pill_reminder offsets).
2. Dashboard shows rows: name · condition · days left · Send button; counters "messages today" and "came back".
3. Send: template in Urdu/Roman Urdu/English ("…ji, aap ki dawai 3 din mein khatam ho jaye gi. Bhej dein?"). Prefer not naming the medicine (Beejek privacy pattern).
4. Customer replies "Haan"/YES → draft order with last basket → stock check → price → delivery or pickup → payment (COD / JazzCash / Easypaisa).
5. Mark "Bheja" and later "Wapas aaya" (returned) for the retention metric.

### F4. WhatsApp order with prescription (AI)
1. Customer sends Rx photo or typed list (any of Urdu, Roman Urdu, English; units like "patta").
2. AI extracts lines → maps to SKUs → suggests same-salt substitutes if out of stock.
3. Pharmacist reviews each line (mandatory for Rx-only) → priced bill sent.
4. Payment + delivery OTP + tracking.

### F5. Expiry radar
1. Batch + expiry captured on purchase entry.
2. Alerts at 90/60/30 days; list sorted by days left, red when urgent.
3. Actions: sell first (FEFO at billing), return to supplier (debit note), write off.

### F6. Owner reporting
Refill revenue, return rate ("pichhle mahine ke kitne grahak wapas aaye"), messages sent vs replies, out-of-stock demand, expiring stock value, khata outstanding.

## 6. Pakistan-specific design notes
- Payments: COD dominates; add JazzCash/Easypaisa links (DawaDesk, PharNix khata pattern).
- Tax: FBR fiscal invoice integration is a selling point for POS (PharNix). Not needed for a retention-only MVP.
- Language: Roman Urdu is the default chat language for most customers; support Urdu script too.
- WhatsApp cost: at $0.015 per utility template, 1,000 reminders ≈ $15/month per store. Replies inside the 24-hour customer service window are free under Meta's per-message pricing (check https://developers.facebook.com/docs/whatsapp/pricing for current rules). Click-to-chat sending by staff costs nothing but needs a human tap.
- Regulation: tie online ordering to a licensed physical store; never let AI dispense Rx-only items without a pharmacist; keep consent and opt-out records.
- Pricing anchors seen: PharNix Rs 599/month; SellyPOS Rs 35–45k one-time; Medstocksy ₹399/month (India); Beejek $59–99/month (Gulf); reel's pitch ₹10,000/month per store (aspirational).

## 7. Open questions / not verified
- DawaDesk's real pricing, number of live pharmacies and whether its AI features work as described.
- Whether Dawaai's "reminders" are refill reminders or dose reminders.
- Current (2026) provincial e-pharmacy rules in Punjab, Sindh and ICT.
- Other Pakistani retention tools: none found beyond DawaDesk in searches on 2026-12-29; a deeper search or field visits may find local agencies doing the reel's model.
- Pill_reminder license.
- Instagram page itself could not be fetched; reel content comes from an automated video walkthrough (vidIQ) on 2026-12-29.

## 8. Sources
- Reel: https://www.instagram.com/reel/Dha9Cn2BFBr/
- DawaDesk: https://www.techmagsolutions.com/products/pharmacy
- PharNix: https://pharnix.com/
- KarobarPlus: https://www.karobarplus.org/software/pharmacy
- SellyPOS: https://sellypos.com/pharmacy-software/
- Dawaai: https://apps.apple.com/pk/app/dawaai/id1338629177
- DVAGO: https://mwm.ai/de/apps/dvago-pharmacy-healthcare/1603962269
- PingMeDoc: https://www.pingmedoc.com/business/pharmacy
- Medstocksy: https://www.medstocksy.in/
- Pharma24*7: https://pharma247.in/pharmacy-software-india
- Marg ERP: https://margcompusoft.com/retail/medical_store_software.html
- Cure Clock: https://cureclock.com/for-pharmacies
- Pill_reminder: https://github.com/venu-glitch/Pill_reminder
- Beejek: https://www.beejek.com/industries/pharmacies
- Nimble: https://www.nimblerx.com/articles/how-pharmacy-workflow-automation-for-refills-brings-patients-back
- BestRx: https://www.bestrx.com/features/patient-engagement
- Chatwoot: https://www.chatwoot.com/industries/pharmacies
- WhatsApp prices PK vs IN: https://propakistani.pk/2026/09/15/meta-charges-pakistan-11x-more-than-india-for-whatsapp-business-messages/
- Pakistan e-pharmacy regulation (2022): https://www.arabnews.pk/pakistan/in-pakistan-e-pharmacies-emerge-as-challenge-for-health-authorities-public-safety-2027501
