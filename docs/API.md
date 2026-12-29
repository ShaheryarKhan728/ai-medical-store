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
- `GET /whatsapp/webhook` (Meta verify) · `POST /whatsapp/webhook` (Meta Cloud API payload)
- `POST /whatsapp/simulate {from, text?, imageBase64?, mediaType?}` → `{replies: string[]}` (local simulator)
- `GET /whatsapp/conversations` · `GET /whatsapp/conversations/:phone`
- `GET /whatsapp/orders?status=` · `GET /whatsapp/orders/:id`
- `POST /whatsapp/orders/:id/lines/:lineId {medicineId?, qtyUnits?, approved?}` · `POST /whatsapp/orders/:id/approve {pharmacistId}` → prices and sends bill · `POST /whatsapp/orders/:id/fulfil {paymentMethod}` → creates POS sale
- Intents understood in Roman Urdu / Urdu / English: yes (haan, ji, han, ہاں, yes, bhej do), no, STOP / band, START, order text ("Panadol 2 patte", "norvasc ka 1 dabba"), prescription image, address, pickup/delivery, payment choice

## Reports — `/reports` (feature/web-dashboard owns the UI; endpoints built on develop after merges)
- `GET /reports/summary?from=&to=` → `{salesByChannel, refillRevenue, returnRate, remindersSent, replies, outOfStockDemand[], expiringStockValue, khataOutstanding}`
