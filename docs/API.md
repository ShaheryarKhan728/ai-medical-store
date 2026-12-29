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
