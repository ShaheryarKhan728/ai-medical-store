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
- `GET /whatsapp/webhook` (Meta verify) · `POST /whatsapp/webhook` (Meta Cloud API payload)
- `POST /whatsapp/simulate {from, text?, imageBase64?, mediaType?}` → `{replies: string[]}` (local simulator)
- `GET /whatsapp/conversations` · `GET /whatsapp/conversations/:phone`
- `GET /whatsapp/orders?status=` · `GET /whatsapp/orders/:id`
- `POST /whatsapp/orders/:id/lines/:lineId {medicineId?, qtyUnits?, approved?}` · `POST /whatsapp/orders/:id/approve {pharmacistId}` → prices and sends bill · `POST /whatsapp/orders/:id/fulfil {paymentMethod}` → creates POS sale
- Intents understood in Roman Urdu / Urdu / English: yes (haan, ji, han, ہاں, yes, bhej do), no, STOP / band, START, order text ("Panadol 2 patte", "norvasc ka 1 dabba"), prescription image, address, pickup/delivery, payment choice

## Reports — `/reports` (feature/web-dashboard owns the UI; endpoints built on develop after merges)
- `GET /reports/summary?from=&to=` → `{salesByChannel, refillRevenue, returnRate, remindersSent, replies, outOfStockDemand[], expiringStockValue, khataOutstanding}`
