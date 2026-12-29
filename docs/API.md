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
- `GET /customers?q=` (name, or phone typed any way: `0300-1234567`, `0300 123`, `+92300…`) · `POST /customers {name, phone, language?, address?, refillConsent?}` → `{id}` · `GET /customers/:id` (+ `refillConsent`)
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
are set, `MESSAGING=simulator` for demos, otherwise click-to-chat. Env is read from `.env` at start (see `.env.example`).

Prescription reading is chosen by `RX_PROVIDER` (`server/src/modules/whatsapp/rx/config.ts`); every line still waits for the pharmacist:
- `none`: default when nothing is set; Rx photos go to the pharmacist unread.
- `ocr`: default when `RX_MODEL_URL` is set without `RX_PROVIDER`. OCR model (default `glm-ocr:q8_0` on Ollama; PaddleOCR-VL via vLLM) transcribes the photo, a deterministic parser drafts the lines, and the transcript (first 500 chars) goes into `ai.notes`. Env: `RX_MODEL_URL`, `RX_MODEL`, `RX_MODEL_API_KEY`, `RX_OCR_PROMPT` (default `Text Recognition:` for GLM-OCR, a generic transcribe prompt otherwise).
- `openai_compat`: vision model in JSON-schema mode behind an OpenAI-compatible `/chat/completions` (default `qwen2.5vl:7b`). Env: `RX_MODEL_URL`, `RX_MODEL`, `RX_MODEL_API_KEY`.
- `gemini`: native Gemini REST (`GEMINI_API_KEY`, `RX_MODEL` default `gemini-2.5-flash`). Free tier is for testing with non-patient images only; a warning is logged at start.
- `RX_TIMEOUT_MS` (default 180000) for all. Extraction failures are kept in `ai: {status: "error", reason: refusal|incomplete|no_output|api, error}`.

- `GET /whatsapp/webhook` (Meta verify: `hub.mode`, `hub.verify_token` = `WA_VERIFY_TOKEN`, echoes `hub.challenge`; 403 otherwise)
- `POST /whatsapp/webhook` (Meta Cloud API payload: text, image, interactive button replies) → always `{ok:true}`; repeated message ids are ignored
- `POST /whatsapp/simulate {from, text?, imageBase64?, mediaType?, profileName?}` → `{replies: string[]}` (local simulator; `imageBase64` may be a `data:` URI; `mediaType` jpeg/png/gif/webp)
- `GET /whatsapp/rx/config` → `{provider: "none"|"ocr"|"openai_compat"|"gemini", model, url, testingOnly, warnings: string[]}`. `url` is the host only; no keys are ever returned. `testingOnly` is true for Gemini (free tier may be used by Google).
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


## Integrations (existing POS, "lite mode") — `/integrations` (feature/pos-integration)
For stores that keep their current POS and still want refill reminders and the expiry radar. The **primary format is our own
template**: the owner downloads `template.xlsx`, fills the Sales / Customers / Stock sheets (or pastes their POS export into
them) and uploads the file on the web page **POS link** (`/integrations`). Excel `.xlsx` and CSV are accepted (old `.xls` is
rejected: "save as .xlsx or CSV"). Uploading the same file again never duplicates anything. There is no sync app; a vendor or
script can use the push API instead.

**Presets.** `posSystem: 'generic'` = our template (+ common English headers), `verified: true`. `pharnix`, `karobarplus` and
`sellypos` are labelled examples only and **unverified placeholder guesses** until we have real sample exports (PLAN §6.7);
`other` = no preset. Header matching ignores case, spaces and punctuation (`#` reads as "no": `Invoice #` = `invoice no.`).
Owners can override any column with a custom mapping. Template rows whose first cell starts with `EXAMPLE-` are skipped.

Fields (our names; push API records use exactly these keys; `*_rs` are rupees, e.g. `Rs 1,250.50` or `1,250/-`):
- sales: `invoice_no`*, `date` (`DD/MM/YYYY` day-first, `DD-MM-YY`, `YYYY-MM-DD`, `5-Dec-2026`, time ignored; blank = today), `customer_phone`, `customer_name`, `item_code`/`barcode`/`item_name`* (one of), `qty_units`* or `qty` + `unit` (`tab/unit`, `strip/patta`, `box/pack`), `unit_price_rs` (per counted unit), `line_total_rs`, `payment_method`
- customers: `external_id`, `name`, `phone` (`phone` or `external_id` required), optional `khata_balance_rs` (what the customer owes now: the import adds one adjusting khata entry so the balance matches; blank = unchanged, and a new customer owes nothing) and `refill_consent` (yes/haan/1 or no/nahi/0, recorded as consent source `pos_import`; blank = nothing recorded, so no refill reminders)
- stock: `item_code`/`barcode`/`brand_name`* (one of), `salt`, `batch_no`, `expiry_date` (as inventory import; may be past), `qty_units`* (≥ 0), `cost_rs`, `retail_rs` (per unit)

Endpoints:
- `GET /integrations/template.xlsx` → our workbook: sheets `Instructions` (English + Roman Urdu), `Sales`, `Customers`, `Stock`, each with the header row (header notes explain formats; id/phone/date columns are text-formatted) and one grey `EXAMPLE-` row
- `GET /integrations/template/{sales|customers|stock}.csv` → header + example row. Template headers: Sales `Invoice No, Date, Customer Phone, Customer Name, Item Code, Barcode, Item Name, Qty, Unit, Unit Price Rs, Line Total Rs, Payment Method`; Customers `Customer ID, Name, Phone`; Stock `Item Code, Barcode, Brand Name, Salt, Batch No, Expiry Date, Qty Units, Cost Rs, Retail Rs`
- `GET /integrations/profiles` → `[{posSystem, label, verified, note, fields, required}]`
- `POST /integrations/sources/:id/upload` — `multipart/form-data` with one `file` (≤ 10 MB, else 413) and optional fields (before the file) or query params `kind` (`sales|customers|stock`), `full=1`, `preview=1`. Format by magic bytes (zip → xlsx, else CSV text). Workbook: sheets named Sales / Customers / Stock (case-insensitive; also Sale, Customer, Inventory) are each processed; with none of those, the first data sheet is used as `kind`, or the kind is guessed from its headers (400 if it can't tell). Excel dates → `YYYY-MM-DD`; number cells as plain numbers (a phone typed as a number, 3001234567, still works). Order: customers → stock → sales. → `{sourceId, fileName, format:'xlsx'|'csv', preview, sheets:[{sheet, kind, ok, status?, error?, preview? (as the preview endpoint), result? (as the import endpoint, via 'upload')}]}`. One sheet's error (e.g. sales in builtin mode → `status: 409`) doesn't stop the others; `preview=1` writes nothing
- `GET /integrations/mode` → `{posMode}` · `PATCH /integrations/mode {posMode: 'builtin'|'external'}` (stored in `store.pos_mode`, default `builtin`)
- `POST /integrations/sources {name, posSystem?: 'generic' (default, our template)|'pharnix'|'karobarplus'|'sellypos'|'other', mapping?}` → 201 source + `apiKey` (**shown once**; only its sha256 is stored)
- `GET /integrations/sources` · `GET /integrations/sources/:id` → `[{id, name, posSystem, mapping, preset:{posSystem, label, verified, note}, createdAt, lastSyncAt}]`
- `PATCH /integrations/sources/:id {name?, posSystem?, mapping?: {sales?|customers?|stock?: {field: "Header text"} | null} | null}` — replaces the mapping of the kinds given; `null` clears (stored as `integration_source.mapping_json`)
- `POST /integrations/sources/:id/rotate-key` → `{id, apiKey}` (old key stops working)
- `POST /integrations/sources/:id/preview/{sales|customers|stock}` (CSV text body) → `{sourceId, kind, preset, headers, mapping:{field: header|null}, unmappedHeaders, missingRequired, requiredFields, totalRows, rows:[{row, ok, record|error, match?:{medicineId, brandName, how}|null}] (first 5), posMode}`. Writes nothing
- `POST /integrations/sources/:id/import/{sales|customers|stock}?full=1` (CSV text body) → `{runId, sourceId, kind, via:'csv', rows, created, updated, skipped, errors:[{row, error}], details, mapping}`. 400 if required columns aren't found (message lists the headers found). `row` = CSV line (header = 1). Bad rows are skipped, the rest kept
- `POST /integrations/push/{sales|customers|stock}?full=1` with header `x-api-key: <source key>` and a JSON array of records (or `{records:[…]}`, max 5000; numbers or strings; unknown keys ignored) → same result with `via:'push'`, `row` = 1-based index. 401 without / with a wrong key
- `GET /integrations/sources/:id/runs` → newest first `[{id, sourceId, kind, via: 'csv'|'upload'|'push', rows, created, updated, skipped, errors, createdAt}]`
- `GET /integrations/unmatched?resolved=0|1&sourceId=` → `[{id, sourceId, sourceName, externalCode, rawName, seenCount, resolved, medicineId, brandName, lastSeenAt, suggestions:[{medicineId, brandName, salt}]}]` (most seen first)
- `POST /integrations/unmatched/:id/resolve {medicineId}` → `{id, medicineId, brandName, externalIdSet}`; sets `medicine.external_id` to the item code when the medicine has none. Re-import the file to fill in the skipped lines

Semantics:
- Everything is idempotent per source: sales on (source, `invoice_no`) → `sale.external_id`; customers on phone, else (source, `external_id`); medicines on (source, `item_code`) → `medicine.external_id`. Unique indexes on `(external_source_id, external_id)` for sale/customer/medicine. Re-importing a file creates nothing new (`skipped`); a sale gains only lines that were unmatched before and are matched now (`updated`).
- **Sales** need `posMode = 'external'` (409 in builtin mode: those sales would be counted twice). Rows are grouped by `invoice_no` into one sale: channel `counter`, payment mapped (cash/naqd, card, JazzCash, Easypaisa, credit/udhaar → `khata`; unknown → `cash`, listed in `details.unknownPaymentMethods`), `sale_date` = invoice date. Lines go to `sale_line` with `batch_id NULL`; **our stock is not deducted**. A `khata` sale writes no khata ledger entry (the other POS keeps the udhaar). Customer by phone (created if new, **without** refill consent). `total` = sum of all line totals, including unmatched lines.
- Line → medicine: (source, `item_code`) = `medicine.external_id` → an earlier `resolve` → barcode (`barcode` or `item_code`) → brand-name fuzzy search with exactly one strong hit (pack words like "tab", "cap" ignored). Otherwise the line is skipped and recorded in `unmatched_item` (`seen_count` grows); the rest of the sale is kept.
- Refills: only for a customer with `refill_reminders` consent, and only if a plan already exists for that medicine (its `dose_per_day` is kept) or the salt is on the chronic list (amlodipine, metformin, glimepiride, gliclazide, bisoprolol, levothyroxine, atorvastatin, rosuvastatin, losartan, valsartan, telmisartan, sitagliptin, vildagliptin, empagliflozin, dapagliflozin, clopidogrel, aspirin 75mg, carvedilol, nebivolol, spironolactone → new plan at 1/day). An invoice older than the plan's last purchase doesn't change it. `details: {invoices, unmatchedLines, refillPlansUpdated, refillSkippedNoConsent, unknownPaymentMethods}`.
- **Stock** is a snapshot (allowed in either mode): medicines upserted by (source, `item_code`), barcode, then brand + salt (created if new; salt defaults to the brand name with a warning); each batch keyed by medicine + `batch_no` (blank = `(no batch)`) gets `qty_units` set to the snapshot value (the same batch twice in one file adds up); new batches need `expiry_date`. The batch is marked as managed by the source (`batch.external_source_id`). With `?full=1`, that source's batches not in the file are set to qty 0. Feeds `/inventory/expiry`. `details: {medicinesCreated, warnings, zeroedBatches, full}`.
