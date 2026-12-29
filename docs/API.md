# API contract (v1)

JSON over HTTP, base `/api`. Money fields are integer **paisa** (PKR × 100). Dates are
`YYYY-MM-DD` in Asia/Karachi. Phones are accepted in any Pakistani format and returned as E.164.
Errors: `{ "error": string, "issues"?: ZodIssue[] }` with 400 / 404 / 409.

Feature branches implement their section and may add endpoints; they must not change the
shape of endpoints listed here without updating this file.

## Core (develop)
- `GET /health` → `{ ok, messaging }`
- `GET /store`
- `GET /customers?q=` · `POST /customers {name, phone, language?, address?, refillConsent?}` → `{id}` · `GET /customers/:id` (+ `refillConsent`)
- `POST /customers/:id/consent {purpose, granted}`

## Inventory & expiry — `/inventory` (feature/inventory-expiry)
- `GET /inventory/medicines?q=` → search brand **or salt** (fuzzy, case-insensitive); each item has `stockUnits`, `nearestExpiry`
- `POST /inventory/medicines` · `GET /inventory/medicines/:id` (with batches)
- `GET /inventory/medicines/:id/substitutes` → same salt, in stock, cheapest first
- `POST /inventory/purchases {supplierId?, lines:[{medicineId, batchNo, expiryDate, qtyUnits, costPricePerUnit}]}`
- `POST /inventory/import` (CSV text body; columns `brand_name,salt,company,form,units_per_strip,strips_per_box,rx_only,retail_price_rs,batch_no,expiry_date,qty_units,cost_price_rs`) → `{created, updated, batches, errors[]}`
- `GET /inventory/expiry?within=90` → batches sorted by days left: `{batchId, medicineId, brandName, batchNo, expiryDate, daysLeft, qtyUnits, valuePaisa, band: 'expired'|'30'|'60'|'90'}`
- `POST /inventory/batches/:id/action {action: 'return'|'write_off'}`
- `GET /inventory/reorder` → medicines at or below reorder level, with suggested qty; `GET /inventory/reorder/whatsapp?supplierId=` → `{text, link}`
- Service exports used by other modules: `pickFefo(ctx, medicineId, qtyUnits)` → `[{batchId, qtyUnits}]` (throws 409 if short), `deductStock(ctx, picks)`, `findSubstitutes(ctx, medicineId)`, `searchMedicines(ctx, q)`

## Refills — `/refills` (feature/refill-reminders)
- `POST /refills/plans {customerId, medicineId, qtyUnits, dosePerDay, purchaseDate?, conditionTag?, saleId?}` → plan with `runOutDate = purchaseDate + floor(qty / dosePerDay)`. Re-purchase of the same medicine updates the plan.
- `GET /refills/plans?customerId=` · `PATCH /refills/plans/:id {active?, dosePerDay?, conditionTag?}`
- `POST /refills/run?date=` → builds today's reminders for plans where `runOut - date ∈ {3, 1, -2}`, consenting customers only, at most one reminder per customer per day; idempotent
- `GET /refills/today?date=` → `{date, counters:{dueToday, sentToday, returnedThisMonth}, rows:[{reminderId, customerId, customerName, phone, conditionTag, daysLeft, status, messageText, waLink}]}`
- `POST /refills/reminders/:id/sent` → marks Bheja · `POST /refills/reminders/:id/send` → sends via adapter (Cloud API / simulator)
- `POST /refills/send-all?date=` → sends all pending for the day
- Service exports: `upsertPlanFromSale(ctx, {customerId, medicineId, qtyUnits, dosePerDay, saleId, saleDate, conditionTag?})`, `markConverted(ctx, reminderId, saleId)`, `renderReminder(lang, name, daysLeft, storeName)`
- Reminder text never names the medicine. Example (roman_ur): "Ahmed sahab, Shifa Medical Store se salam. Aap ki dawai 3 din mein khatam ho jaye gi. Bhej dein? Jawab dein: HAAN. Band karne ke liye STOP likhein."

## POS & khata — `/pos` (feature/pos-khata)
- `POST /pos/sales {customerId?, customerPhone?, customerName?, paymentMethod, discount?, lines:[{medicineId, qty, unit:'unit'|'strip'|'box', dosePerDay?, conditionTag?}], orderId?, reminderId?}` → `{saleId, total, lines, receiptText, receiptLink}`; FEFO deduction; Rx-only lines need `pharmacistId`; lines with `dosePerDay` enrol into refills (consent required); khata payment requires a customer and adds a debit
- `GET /pos/sales?date=` · `GET /pos/sales/:id`
- `GET /pos/khata` → customers with outstanding balance · `GET /pos/khata/:customerId` → ledger
- `POST /pos/khata/:customerId/payments {amount, method}`
- `GET /pos/khata/:customerId/reminder` → `{text, link}` incl. JazzCash/Easypaisa payment note from store settings

## WhatsApp & orders — `/whatsapp` (feature/whatsapp-ai-bot)
Messaging adapter is chosen from env in `server/src/index.ts`: Cloud API when `WA_TOKEN` + `WA_PHONE_NUMBER_ID`
are set, `MESSAGING=simulator` for demos, otherwise click-to-chat. Prescription reading (Claude `claude-opus-5-6`)
is on only when `ANTHROPIC_API_KEY` is set; without it Rx photos go to the pharmacist unread.

- `GET /whatsapp/webhook` (Meta verify: `hub.mode`, `hub.verify_token` = `WA_VERIFY_TOKEN`, echoes `hub.challenge`; 403 otherwise)
- `POST /whatsapp/webhook` (Meta Cloud API payload: text, image, interactive button replies) → always `{ok:true}`; repeated message ids are ignored
- `POST /whatsapp/simulate {from, text?, imageBase64?, mediaType?, profileName?}` → `{replies: string[]}` (local simulator; `imageBase64` may be a `data:` URI; `mediaType` jpeg/png/gif/webp)
- `GET /whatsapp/conversations` → `[{phone, customerId, customerName, messages, lastAt, lastText, lastDirection}]`
- `GET /whatsapp/conversations/:phone` → `{phone, customer, messages:[{id, direction, kind, body, mediaUrl, providerId, createdAt}]}`
- `GET /whatsapp/orders?status=` → `[{id, customerId, customerName, phone, source, status, fulfilment, paymentMethod, total, createdAt, lineCount, hasRx}]`
- `GET /whatsapp/orders/:id` → `{id, customerId, customerName, phone, address, source, status, fulfilment, paymentMethod, rxImageUrl, ai, reviewedBy, reminderId, total, deliveryOtp, createdAt, lines:[{id, rawText, medicineId, brandName, salt, rxOnly, qtyUnits, unitPrice, lineTotal, stockUnits, substituteForMedicineId, substituteForBrand, approved, state, note, active}]}`
  - line `state`: `null` | `unmapped` | `substitute_offered` | `substitute_accepted` | `rx` | `out_of_stock` / `removed` (inactive)
- `POST /whatsapp/orders/:id/lines {medicineId, qtyUnits, rawText?}` → `201 {id}` (pharmacist adds a line, e.g. from an unread Rx photo)
- `POST /whatsapp/orders/:id/lines/:lineId {medicineId?, qtyUnits?, approved?, remove?}` → order detail. Changing the medicine resets `approved`; `qtyUnits: 0` or `remove: true` drops the line. Only while status is draft / needs_review / approved (else 409).
- `POST /whatsapp/orders/:id/approve {pharmacistId}` → `{order, replies}`. Staff must be `pharmacist` or `owner` (403). 409 if any active line is unmapped, has no quantity, is short of stock, or is Rx-only (or from a prescription photo) and not yet approved line by line. Prices the lines, sends the bill, status → `priced_sent`, `reviewedBy` set.
- `POST /whatsapp/orders/:id/cancel {notifyCustomer?=true}` → order detail
- `POST /whatsapp/orders/:id/fulfil {paymentMethod?, pharmacistId?, staffId?}` → `{saleId, total, order, replies}`. Creates the POS sale (channel `whatsapp`, `orderId`, `pharmacistId` = body or reviewer, `reminderId` for refill orders → reminder `converted`; refill orders re-date the plan). `paymentMethod` defaults to the customer's choice. Order must be approved / priced_sent / confirmed.

Order statuses: `draft` (refill basket, or waiting for the customer to accept a substitute) → `needs_review` (any Rx-only,
unmapped or prescription line: pharmacist queue) → `approved` → `priced_sent` (bill sent, asking pickup/delivery, address,
payment) → `confirmed` (4-digit `deliveryOtp` sent with a tracking note) → `fulfilled`; or `cancelled`.

Conversation flow:
- Text order ("Panadol 2 patte, norvasc ka 1 dabba aur 2 strip risek"): lines mapped by brand (salt only if one brand has it); no unit → strips for tablets/capsules.
  OTC + in stock → bill at once: `• 2 patte × Panadol 500mg — Rs 50`, `Kul raqam: Rs 50`, then pickup/delivery
  (Cloud API: reply buttons; otherwise numbered options `1 Ghar delivery / 2 Store se pickup`), address if needed,
  payment (`1 Cash on delivery / 2 JazzCash / 3 Easypaisa`, or buttons), confirmation with OTP.
- Out of stock: `demand_miss` logged; same-salt substitute offered with its price and saving ("Rs 6 sasti"), "Alternative bhej dein?" — haan accepts, nahi drops it.
- Rx-only by text: customer is told a nuskha is needed and asked for a photo; order goes to the pharmacist queue; the photo is attached to that order.
- Prescription photo: Claude drafts lines (name, strength, dosage, duration → qty) into a `needs_review` order; nothing is priced until a pharmacist approves every line.
- Refill reply to a sent reminder (within 7 days): haan → draft order of the due plans' last baskets (Rx-only → pharmacist queue), nahi → reminder `replied`. STOP / band / بند → consent withdrawn (`whatsapp_stop`) for all reminder purposes; START → refill consent back (`whatsapp_start`).
- Replies use the language of the customer's latest message (Urdu script / Roman Urdu / English), else their stored language.
- Intents understood in Roman Urdu / Urdu / English: yes (haan, ji, han, jee, ji haan, ہاں, جی, yes, ok, bhej do, bhej dein), no (nahi, nahin, no, نہیں), STOP / band / بند, START, greetings, order text with units (patta/patte/strip, dabba/dabbi/box/packet, goli/tablet/tab) and number words (ek/aik, do, teen, char, panch, chhe, saat, aath, nau, das), prescription image, address, pickup/delivery, payment choice (cash/COD, JazzCash, Easypaisa)

## Reports — `/reports` (feature/web-dashboard owns the UI; endpoints built on develop after merges)
- `GET /reports/summary?from=&to=` → `{salesByChannel, refillRevenue, returnRate, remindersSent, replies, outOfStockDemand[], expiringStockValue, khataOutstanding}`
