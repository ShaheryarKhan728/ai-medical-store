# API contract (v1)

JSON over HTTP, base `/api`. Money fields are integer **paisa** (PKR × 100). Dates are
`YYYY-MM-DD` in Asia/Karachi. Phones are accepted in any Pakistani format and returned as E.164.
Errors: `{ "error": string, "issues"?: ZodIssue[] }` with 400 / 404 / 409.

Feature branches implement their section and may add endpoints; they must not change the
shape of endpoints listed here without updating this file.

## Core (develop)
- `GET /health` → `{ ok, messaging }`
- `GET /store`
- `GET /staff` → `[{id, name, phone, role}]` (role: owner / pharmacist / cashier)
- `GET /customers?q=` · `POST /customers {name, phone, language?, address?, refillConsent?}` → `{id}` · `GET /customers/:id` (+ `refillConsent`)
- `POST /customers/:id/consent {purpose, granted}`

## Inventory & expiry — `/inventory` (feature/inventory-expiry)
Medicine objects are DB rows (`id, brand_name, salt, company, form, units_per_strip, strips_per_box, rx_only, retail_price_per_unit, reorder_level, barcode, created_at`) plus `stockUnits` (active, unexpired) and `nearestExpiry` (earliest sellable batch expiry or `null`). A batch counts as expired **on** its expiry date.
- `GET /inventory/medicines?q=&limit=20` → search brand **or salt** (fuzzy, case-insensitive): every query word must match a word of brand/salt/company by prefix, exact number, or (words ≥5 letters) one typo incl. transposition; letter-digit run-ons are split ("panadol500", "amlo 5", "panadl", "nrovasc"). Exact barcode match wins. Best matches first; empty `q` lists the catalogue A–Z
- `POST /inventory/medicines {brandName, salt, company?, form?, unitsPerStrip?, stripsPerBox?, rxOnly?, retailPricePerUnit?, reorderLevel?, barcode?}` → 201 medicine; 409 if brand+salt exists · `PATCH /inventory/medicines/:id` (same fields, any subset)
- `GET /inventory/medicines/:id` → medicine + `batches:[{id, batchNo, expiryDate, daysLeft, qtyUnits, costPricePerUnit, valuePaisa, supplierId, supplierName, status, expired, receivedAt}]` (all statuses, earliest expiry first)
- `GET /inventory/medicines/:id/substitutes` → same salt, in stock, cheapest first
- `GET /inventory/suppliers` · `POST /inventory/suppliers {name, phone?}` (mobile or landline, stored E.164)
- `POST /inventory/purchases {supplierId?, lines:[{medicineId, batchNo, expiryDate, qtyUnits, unit?:'unit'|'strip'|'box', costPricePerUnit}]}` → 201 `{batches:[{batchId, medicineId, batchNo, expiryDate, qtyUnits, merged}], totalCostPaisa}`. `expiryDate` must be after today (400 otherwise); `costPricePerUnit` is paisa per unit; a line with the same medicine + batchNo + expiry as an active batch tops it up (weighted-average cost). All-or-nothing
- `POST /inventory/import?supplierId=` (body `text/csv`, `text/plain` or JSON `{csv}`; header row required, any column order; columns `brand_name,salt,company,form,units_per_strip,strips_per_box,rx_only,retail_price_rs,batch_no,expiry_date,qty_units,cost_price_rs`) → `{created, updated, batches, rows, errors:[{row, error}]}`. Upsert by brand_name+salt (case-insensitive; blank cells keep existing values). Rs amounts like `Rs 1,250.50` → paisa. `rx_only`: yes/no/1/0. Expiry: `YYYY-MM-DD`, `DD/MM/YYYY`, `MM/YYYY`, `MM/YY`, `YYYY-MM` (month-only = last day), must be in the future. `row` is the CSV line number (header = 1); bad rows are skipped, good rows kept
- `GET /inventory/expiry?within=90` → active in-stock batches expired or expiring within N days, sorted by days left: `[{batchId, medicineId, brandName, salt, batchNo, expiryDate, daysLeft, qtyUnits, costPricePerUnit, valuePaisa, supplierId, band: 'expired'|'30'|'60'|'90'|'later'}]` (`valuePaisa` at cost; `later` only when within > 90)
- `POST /inventory/batches/:id/action {action: 'return'|'write_off'}` → `{batchId, medicineId, brandName, batchNo, status, qtyUnits, valuePaisa, supplierId, debitNote?}`; batch leaves stock; 409 if not active. `return` includes a supplier debit-note text
- `GET /inventory/reorder` → medicines with `reorder_level > 0` and stock ≤ level: `[{medicineId, brandName, salt, company, stockUnits, reorderLevel, unitsPerBox, suggestedBoxes, suggestedUnits, lastSupplierId}]`; suggested = 2×level − stock rounded up to whole boxes
- `GET /inventory/reorder/whatsapp?supplierId=&all=` → `{supplierId, supplierName, to, text, link, items}` (wa.me link). Lists items last bought from that supplier or never bought; `all=1` lists every reorder item. 409 if nothing to order, 400 if supplier has no phone
- Service exports used by other modules: `pickFefo(ctx, medicineId, qtyUnits)` → `[{batchId, qtyUnits}]` (throws 409 if short), `deductStock(ctx, picks)`, `findSubstitutes(ctx, medicineId)`, `searchMedicines(ctx, q, limit?)`, `getMedicine`, `stockUnits`, `nearestExpiry`, `toUnits`, and for reports `expirySummary(ctx)` → `{expiredValue, within30Value, within90Value, count}` (paisa at cost; `within90Value` includes `within30Value`, excludes expired; `count` = batches expired or within 90 days)

## Refills — `/refills` (feature/refill-reminders)
- `POST /refills/plans {customerId, medicineId, qtyUnits, dosePerDay, purchaseDate?, conditionTag?, saleId?}` → 201 plan `{id, customerId, medicineId, conditionTag, dosePerDay, lastQtyUnits, lastPurchaseDate, runOutDate, active, sourceSaleId, createdAt}` with `runOutDate = purchaseDate + floor(qty / dosePerDay)`; `purchaseDate` defaults to today. Re-purchase of the same medicine updates the plan (leftover days carry over). 404 for unknown customer/medicine.
- `GET /refills/plans?customerId=` · `GET /refills/plans/:id` · `PATCH /refills/plans/:id {active?, dosePerDay?, conditionTag?}` (a new dose recomputes `runOutDate` from the last purchase). List rows also carry `customerName, phone, brandName, lastReminderStatus, lastReminderDate`.
- `POST /refills/run?date=` → builds the day's reminders (default today, Asia/Karachi) for active plans where `runOut - date ∈ {3, 1, -2}`, consenting customers only, at most one reminder per customer per day (several due plans → one combined message, attached to the most urgent plan); idempotent. A plan whose reminder was already answered (replied / skipped / converted) is not reminded again until it is re-purchased. → `{date, created, skippedNoConsent, reminders:[{reminderId, customerId, planIds, daysLeft}]}`. Runs automatically every day at 09:00 Asia/Karachi (`REFILL_AUTO_SEND=1` also sends through the adapter).
- `GET /refills/today?date=` → `{date, counters:{dueToday, sentToday, returnedThisMonth}, rows:[{reminderId, customerId, customerName, phone, conditionTag, daysLeft, status, messageText, waLink, optedOut, sentAt, planId}]}`. `returnedThisMonth` = reminders with status `converted` sent (or due) in the month of `date`; `conditionTag` lists the tags of all plans the reminder covers.
- `GET /refills/reminders/:id` → one row as above
- `POST /refills/reminders/:id/sent` → marks Bheja (pending → sent) · `POST /refills/reminders/:id/send` → sends via adapter (Cloud API / simulator): when delivered, status `sent` + outbound `wa_message`; with click-to-chat returns `{delivered:false, link}` and stays pending. Both → 409 if the customer has no refill consent (e.g. replied STOP after the run).
- `POST /refills/send-all?date=` → sends all pending for the day → `{date, attempted, delivered, skippedOptedOut, results:[{reminderId, delivered, link, status}]}`
- `GET /refills/settings` → `{reminderNamesMedicine}` · `PATCH /refills/settings {reminderNamesMedicine}` — store setting (`store.reminder_names_medicine`, default 1/true, the owner's choice). On: DawaDesk-style, the brand name(s) replace "dawai". Off: the text never names the medicine (privacy option).
- Service exports: `upsertPlanFromSale(ctx, {customerId, medicineId, qtyUnits, dosePerDay, saleId, saleDate, conditionTag?})`, `markConverted(ctx, reminderId, saleId)`, `computeRunOut(purchaseDate, qty, dosePerDay)`, `renderReminder(lang, name, daysLeft, storeName, medicineLabel?, {count?}?)`, `handleRefillReply(ctx, customerId, 'yes'|'no'|'stop')` → `{intent, reminderId, duePlans:[{planId, medicineId, lastQtyUnits, conditionTag}]}` ('yes' → latest sent (else pending) reminder `replied` + plans running out within −7…+3 days of it, for a draft order; 'no' → `skipped`; 'stop' → consent revoked with source `whatsapp_stop`, plans untouched), `buildReminders(ctx, date?)`, `startDailyScheduler(ctx, {autoSend?, onRun?, onError?})` → `{stop()}`.
- Reminder text ends with how to reply HAAN and STOP; overdue: "…2 din pehle khatam ho chuki hai…". Greets by first name with the neutral "ji". Example (roman_ur): "Ahmed ji, Shifa Medical Store se salam. Aap ki dawai 3 din mein khatam ho jaye gi. Bhej dein? Jawab dein: HAAN. Band karne ke liye STOP likhein."

## POS & khata — `/pos` (feature/pos-khata)
- `POST /pos/sales {customerId? | customerPhone? (+customerName? +customerLanguage?), refillConsent?, paymentMethod: 'cash'|'card'|'jazzcash'|'easypaisa'|'khata', channel?: 'counter'|'whatsapp'|'refill', discount?, pharmacistId?, staffId?, lines:[{medicineId, qty, unit:'unit'|'strip'|'box', dosePerDay?, conditionTag?}], orderId?, reminderId?}` → 201 `{saleId, customerId, subtotal, discount, total, lines:[{medicineId, brandName, qtyUnits, qtyText, unitPrice, lineTotal}], refillPlans:[{medicineId, runOutDate}], refillSkipped: medicineId[], receiptText, receiptLink}`
  - Customer: `customerId` (404 if unknown) or `customerPhone`; an existing phone is reused (name/language updated only if sent), a new phone needs `customerName` (400 otherwise).
  - FEFO batch deduction; whole sale is atomic (409 on short stock, nothing written). Rx-only lines need `pharmacistId` of a staff member with role `pharmacist` (400 otherwise).
  - `discount` is capped at the subtotal. `paymentMethod: 'khata'` requires a customer and adds a debit for the total.
  - Lines with `dosePerDay` enrol into refills when the customer has refill consent. `refillConsent: true` records counter consent only if the customer has **no prior** refill consent record (a STOP opt-out is never overridden). Lines not enrolled are listed in `refillSkipped`.
  - `reminderId` marks that refill reminder converted.
  - `receiptText`: store name, address, licence no, pharmacist name, bill no + date, customer, lines in boxes/strips/units with Rs amounts, subtotal/discount, total, payment method, "Shukriya". `receiptLink` is a `wa.me` click-to-chat link with the receipt (null for walk-in sales without a customer).
- `GET /pos/sales?date=YYYY-MM-DD` (default today) → `{date, count, total, sales:[{saleId, createdAt, channel, customerId, customerName, customerPhone, lineCount, subtotal, discount, total, paymentMethod}]}`
- `GET /pos/sales/:id` → `{saleId, saleDate, createdAt, channel, subtotal, discount, total, paymentMethod, staffId, orderId, customer|null, lines:[…as above], batchLines:[{id, medicineId, brandName, batchId, batchNo, expiryDate, qtyUnits, unitPrice, lineTotal}], receiptText, receiptLink}` · 404
- `GET /pos/khata` → `{total, customers:[{customerId, name, phone, language, balance, lastEntryAt}]}` — only balances > 0 (debits − credits), largest first
- `GET /pos/khata/:customerId` → `{customer, balance, entries:[{id, kind:'debit'|'credit', amount, saleId, method, note, createdAt, balance}]}` — oldest first, `balance` is the running balance · 404
- `POST /pos/khata/:customerId/payments {amount, method:'cash'|'card'|'jazzcash'|'easypaisa', note?}` → 201 `{entryId, balance}`; 400 if nothing is owed or `amount` exceeds the balance
- `GET /pos/khata/:customerId/reminder` → `{customerId, language, amountDue, text, link, consent}`; text in the customer's language (roman_ur / ur / en) with amount due and a JazzCash/Easypaisa payment note from store settings; never names medicines. `consent` is the customer's `khata_reminders` consent: when false the text is still returned but must not be sent on WhatsApp. 409 if nothing is owed.
- `GET /pos/settings` → `{jazzcashNumber, easypaisaNumber}` · `PATCH /pos/settings {jazzcashNumber?, easypaisaNumber?}` (Pakistani mobile, stored E.164; `null` clears). Stored in `store.jazzcash_number` / `store.easypaisa_number`.
- Service exports: `createSale(ctx, input: SaleInput): SaleResult` (joins a caller's open transaction via a savepoint), `saleInput`, `renderReceipt(ctx, saleId)`, `listSales(ctx, date?)`, `getSale(ctx, saleId)`, `salesSummary(ctx, from, to)` → `{byChannel:{counter, whatsapp, refill}, total, count}` (inclusive dates), `khataBalance(ctx, customerId)`, `khataOutstanding(ctx)`, `khataOutstandingTotal(ctx)` → paisa, `khataLedger(ctx, customerId)`, `recordKhataPayment(ctx, customerId, {amount, method, note?})`, `khataReminder(ctx, customerId)`, `renderKhataReminder(lang, name, amountDue, store)`

## WhatsApp & orders — `/whatsapp` (feature/whatsapp-ai-bot)
Messaging adapter is chosen from env in `server/src/index.ts`: Cloud API when `WA_TOKEN` + `WA_PHONE_NUMBER_ID`
are set, `MESSAGING=simulator` for demos, otherwise click-to-chat. Prescription reading uses a self-hosted open-source vision model
(default `qwen2.5vl:7b` on Ollama) and is on only when `RX_MODEL_URL` is set (`RX_MODEL`, `RX_MODEL_API_KEY`, `RX_TIMEOUT_MS` optional); without it Rx photos go to the pharmacist unread.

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
- Prescription photo: the open-source vision model drafts lines (name, strength, dosage, duration → qty) into a `needs_review` order; nothing is priced until a pharmacist approves every line.
- Refill reply to a sent reminder (within 7 days): haan → draft order of the due plans' last baskets (Rx-only → pharmacist queue), nahi → reminder `replied`. STOP / band / بند → consent withdrawn (`whatsapp_stop`) for all reminder purposes; START → refill consent back (`whatsapp_start`).
- Replies use the language of the customer's latest message (Urdu script / Roman Urdu / English), else their stored language.
- Intents understood in Roman Urdu / Urdu / English: yes (haan, ji, han, jee, ji haan, ہاں, جی, yes, ok, bhej do, bhej dein), no (nahi, nahin, no, نہیں), STOP / band / بند, START, greetings, order text with units (patta/patte/strip, dabba/dabbi/box/packet, goli/tablet/tab) and number words (ek/aik, do, teen, char, panch, chhe, saat, aath, nau, das), prescription image, address, pickup/delivery, payment choice (cash/COD, JazzCash, Easypaisa)

## Reports — `/reports`
- `GET /reports/summary?from=&to=` (inclusive Asia/Karachi dates; default: 1st of this month to today) → `{from, to, salesByChannel: {counter, whatsapp, refill}, salesTotal, salesCount, refillRevenue, remindersSent, replies, returned, returnRate (0..1), outOfStockDemand: [{medicineId, brandName, rawText, count}], expiringStockValue (cost, ≤90 days), expiredStockValue, khataOutstanding}`. Money in paisa. A reminder counts as sent if its status is sent/replied/converted/skipped. Returned = converted.
