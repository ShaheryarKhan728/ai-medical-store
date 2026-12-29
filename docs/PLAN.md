# AI Medical Store — development plan

Status: v1 plan, 2026-12-29. Source research: `docs/research/reel-product-and-competitors.md`.

## 1. What we are building

A WhatsApp-first software for Pakistani retail pharmacies ("medical stores"), modelled on the
flows of **DawaDesk** (the closest Pakistani product) and the best patterns from PharNix,
KarobarPlus, PingMeDoc, Medstocksy, Beejek and Pill_reminder. One store owner runs it from a
web dashboard; customers talk to it on WhatsApp.

No existing medical-store code was in this repo, so it is built from scratch.

## 2. Scope of the MVP (in build order)

| # | Module | Research flow | What it does |
|---|---|---|---|
| M0 | Foundation | – | Monorepo, SQLite schema for every module, API server, test harness, seed data (Pakistani medicines, PKR) |
| M1 | Refill reminders | F2, F3 | Chronic sale capture with dose/day → run-out date; daily 09:00 (Asia/Karachi) due list at −3/−1/+2 days; reminder text in Roman Urdu / Urdu / English, naming the medicine by default (setting); click-to-chat `wa.me` link (zero cost) + "Bheja" / "Wapas aaya" tracking; consent + STOP opt-out |
| M2 | Inventory & expiry radar | F5 | Medicines with salt/formula, batch + expiry per purchase, FEFO picking, 90/60/30-day alerts, CSV import, same-salt substitutes, low-stock reorder list |
| M3 | POS & khata | F2 | Counter bill by tablet/strip/box, FEFO batch deduction, payment by cash / card / JazzCash / Easypaisa / khata, receipt text for WhatsApp, khata ledger + reminder with payment note, auto-enrol chronic lines into refills |
| M4 | WhatsApp bot + AI Rx | F3 step 4, F4 | Inbound message handling (Cloud API webhook + local simulator), Roman Urdu/Urdu/English intent parsing ("haan", "2 patte", "STOP"), refill "Haan" → draft order, prescription photo → open-source vision model extracts lines → mapped to stock → **pharmacist approval queue** (Rx-only never auto-sold) → priced bill |
| M5 | Owner dashboard (web) | F6 | React UI: today's refill list with WhatsApp buttons, expiry radar, POS screen, orders/approval queue, khata, reports (refill revenue, return rate, out-of-stock demand, expiring stock value, khata outstanding) |

### 2a. Refinements from DawaDesk's public page (`docs/research/dawadesk-public-pages.md`)
- Bot bill: one line per item (qty × brand — Rs), a total, then a pickup/delivery choice (interactive buttons on Cloud API, numbered options otherwise); then payment (COD / JazzCash / Easypaisa); then confirmation with a 4-digit delivery OTP.
- Out of stock: same-salt substitute offered with its price saving. Rx item asked by text: ask for a nuskha photo, then pharmacist review.
- NLU also handles Urdu number words ("do dabbi", "teen patte") and replies in the language of the customer's latest message.
- Refill reorders of Rx-only medicines still go to pharmacist review. Reminders name the medicine by default, as DawaDesk does (owner decision, 2026-12-29); a store setting can turn names off for privacy.
- Dashboard home: today's sales, refill revenue, khata outstanding, and a "needs attention today" panel. The refill page lists all monthly patients. POS lines show batch + expiry and a printable receipt. The reorder list includes missed demand.

### 2b. M6 — Integration with an existing POS ("lite mode")
Goal: a store that keeps its current POS still gets refill reminders, the expiry radar, khata
reminders and the WhatsApp bot. DawaDesk and Beejek both sell this "keep your POS" entry.

Targets in Pakistan (research §3.1): **PharNix** (desktop, offline SQLite + cloud sync),
**KarobarPlus** (browser or offline Windows), **SellyPOS** (Windows offline), plus generic
Excel/CSV exports, which most local POS software can produce. None of them publishes an API, so
the integration works over files and a small push API rather than vendor APIs:

Owner decision (2026-12-29): no POS comes first, and there is no Windows sync app. Two ways in:

1. **Excel upload (primary):** an upload button on the "POS link" page takes an `.xlsx` (or CSV)
   in **our own template** (download it from the page: sheets Sales, Customers, Stock plus
   instructions). There's a preview step before import. Column-mapping presets for PharNix,
   KarobarPlus and SellyPOS exports are kept only as labelled examples.
2. **Push API:** `POST /api/integrations/push/{sales,customers,stock}` with a per-source API key,
   idempotent on the external id, for POS vendors or scripts that want to sync automatically.
3. *(dropped)* Windows sync agent.
4. **Store mode:** `pos_mode = 'builtin' | 'external'`. In external mode, imported sales record
   history and enrol refills but don't deduct our stock. Stock comes from the stock snapshot
   import, which replaces quantities per batch. Our counter POS screen is hidden.
5. Medicines are matched by external code, barcode, or brand + strength (fuzzy). Unmatched lines
   go to a review list.
6. Every external record keeps its `external_id` + `source_id`, so re-importing never duplicates.

Out of MVP (later): rider app + delivery OTP, FBR fiscal invoices, payment-gateway APIs for
JazzCash/Easypaisa (MVP records the method and sends a pay note), multi-branch, loyalty points,
distributor ordering over WhatsApp.

## 3. Architecture

- **Stack:** TypeScript everywhere. Node 22, Fastify API, SQLite through built-in `node:sqlite`
  (no native build, one file per store, easy backup), Zod validation, Vitest tests.
  Web: React + Vite. npm workspaces: `server/`, `web/`.
- **Modules:** `server/src/modules/<name>/` each exports a Fastify plugin + pure service
  functions. Modules talk through service functions, never through each other's tables directly
  where a service exists.
- **WhatsApp:** `MessagingAdapter` interface with three implementations: `clickToChat` (builds
  `wa.me` links, default, free), `cloudApi` (Meta WhatsApp Cloud API, opt-in by env vars),
  `simulator` (in-memory, for tests and demo). Pakistan utility templates cost $0.015 each, so
  reminders default to click-to-chat and replies are handled inside the free 24-hour window.
- **AI (owner decisions 2026-12-29: open-source first, configurable provider, small model by default):**
  prescription reading sits behind the `RxExtractor` interface, chosen with `RX_PROVIDER`:
  `none` (default with nothing set), `ocr` (default when `RX_MODEL_URL` is set: a small OCR model
  transcribes the photo and a deterministic TypeScript parser drafts the lines; default **GLM-OCR**
  `glm-ocr:q8_0` on Ollama, CPU-only), `openai_compat` (a vision model in JSON-schema mode, e.g.
  Qwen2.5-VL 7B) and `gemini` (native REST). **Gemini free tier is for testing only**, with
  non-patient images, because Google may use free-tier data to improve its products; use a paid
  tier or a self-hosted model for real patient data. The model only drafts lines; the pharmacist
  approves every line, as before. A deterministic fake is used in tests, which never touch the
  network. Without a reader, Rx photos go straight to the pharmacist.
  Candidate open models to benchmark (`npm run rx-bench -w server`):
  | Model | Licence | Rough memory | Mode |
  |---|---|---|---|
  | GLM-OCR 0.9B (default) | MIT | ~2–4 GB VRAM, or CPU (~1.6 GB q8_0 on Ollama) | `ocr` |
  | PaddleOCR-VL 0.9B | Apache-2.0 | ~2–4 GB VRAM (mainly via vLLM) | `ocr` |
  | Qwen2.5-VL 7B | Apache-2.0 | ~6–8 GB VRAM at 4-bit | `openai_compat` (JSON) |
  Chandra OCR is excluded for now: its OpenRAIL-M licence restricts commercial use above $2M
  revenue and use for competing products. The final pick comes after the bench on 30–50 real,
  consented, de-identified nuskhas.
- **Time:** all scheduling in `Asia/Karachi`; dates stored as ISO `YYYY-MM-DD`.
- **Money:** integer paisa (PKR × 100) in the DB.
- **Safety rules (from research §6):** AI never dispenses Rx-only items without a pharmacist
  approving each line; consent and opt-out stored with timestamps; refill reminders name the
  medicine only while the store setting is on (default on); online orders are tied to the one licensed store.

## 4. Branching and parallel work

- `main` is untouched. `develop` holds the foundation (M0) and receives merges.
- One feature branch per module off `develop`: `feature/refill-reminders`,
  `feature/inventory-expiry`, `feature/pos-khata`, `feature/whatsapp-ai-bot`,
  `feature/web-dashboard`.
- M1–M4 are built in parallel by subagents in isolated worktrees; each owns its module folder,
  its routes and its tests, against the shared schema from M0. M5 (web) is built in parallel
  against the API contract in `docs/API.md`.
- Each branch must pass `npm test` and `npm run typecheck` before it is merged into `develop`.

## 5. Milestones

1. Plan + foundation on `develop` (this commit).
2. M1–M5 feature branches built and merged into `develop`.
3. End-to-end demo: seed store → counter sale → refill due → WhatsApp reply "haan" → order →
   expiry radar → dashboard reports.
4. Hardening: WhatsApp Cloud API live test, real Pakistani medicine list import, deployment.

## 6. Decisions needed from the owner

1. **Hosting:** single-store SQLite file on a small VPS (proposed) vs. multi-tenant cloud
   Postgres for selling to many stores.
2. **WhatsApp:** stay on free click-to-chat for reminders, or pay for Cloud API templates
   (~$15 per 1,000 reminders in Pakistan) to send automatically.
3. **Medicine database:** source of a licensed Pakistani medicine list (PharNix/SellyPOS ship
   18–28k items); MVP ships a small seed list + CSV import.
4. ~~Anthropic API key~~ Decided 2026-12-29: open-source model, self-hosted, provider configurable
   (`RX_PROVIDER`). Default is the small GLM-OCR model ("7B is too much for this small application"),
   which runs on a CPU-only PC. Qwen2.5-VL 7B stays an option for a GPU box. Gemini free tier only for
   testing with non-patient images. Benchmarked 2026-12-29 on CPU (4 cores, no GPU): names 98%, strength 97%,
   dosage 90% on 36 synthetic nuskhas; 85% close on 46 real handwritten words; ~29 s per photo
   (`server/scripts/rx-bench-data/results/RESULTS.md`). Still to do: real full-page nuskhas (HMR-65, gated).
5. Re-check current Punjab/Sindh/ICT e-pharmacy rules before taking online orders.
6. ~~Name the medicine in refill reminders?~~ Decided 2026-12-29: yes, by default (setting can turn it off).
7. ~~Which POS first?~~ Decided 2026-12-29: none in particular. Excel upload in our template + push API; no Windows app.
