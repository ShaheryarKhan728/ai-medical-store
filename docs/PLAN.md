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
| M1 | Refill reminders | F2, F3 | Chronic sale capture with dose/day → run-out date; daily 09:00 (Asia/Karachi) due list at −3/−1/+2 days; reminder text in Roman Urdu / Urdu / English, no medicine name; click-to-chat `wa.me` link (zero cost) + "Bheja" / "Wapas aaya" tracking; consent + STOP opt-out |
| M2 | Inventory & expiry radar | F5 | Medicines with salt/formula, batch + expiry per purchase, FEFO picking, 90/60/30-day alerts, CSV import, same-salt substitutes, low-stock reorder list |
| M3 | POS & khata | F2 | Counter bill by tablet/strip/box, FEFO batch deduction, payment by cash / card / JazzCash / Easypaisa / khata, receipt text for WhatsApp, khata ledger + reminder with payment note, auto-enrol chronic lines into refills |
| M4 | WhatsApp bot + AI Rx | F3 step 4, F4 | Inbound message handling (Cloud API webhook + local simulator), Roman Urdu/Urdu/English intent parsing ("haan", "2 patte", "STOP"), refill "Haan" → draft order, prescription photo → Claude extracts lines → mapped to stock → **pharmacist approval queue** (Rx-only never auto-sold) → priced bill |
| M5 | Owner dashboard (web) | F6 | React UI: today's refill list with WhatsApp buttons, expiry radar, POS screen, orders/approval queue, khata, reports (refill revenue, return rate, out-of-stock demand, expiring stock value, khata outstanding) |

### 2a. Refinements from DawaDesk's public page (`docs/research/dawadesk-public-pages.md`)
- Bot bill: one line per item (qty × brand — Rs), a total, then a pickup/delivery choice (interactive buttons on Cloud API, numbered options otherwise); then payment (COD / JazzCash / Easypaisa); then confirmation with a 4-digit delivery OTP.
- Out of stock: same-salt substitute offered with its price saving. Rx item asked by text: ask for a nuskha photo, then pharmacist review.
- NLU also handles Urdu number words ("do dabbi", "teen patte") and replies in the language of the customer's latest message.
- Refill reorders of Rx-only medicines still go to pharmacist review. Reminders leave the medicine name out by default; a store setting can turn names on (DawaDesk names it).
- Dashboard home: today's sales, refill revenue, khata outstanding, and a "needs attention today" panel. The refill page lists all monthly patients. POS lines show batch + expiry and a printable receipt. The reorder list includes missed demand.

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
- **AI:** Anthropic TypeScript SDK (`@anthropic-ai/sdk`), model `claude-opus-5-6`, structured
  output for prescription extraction. Behind an `RxExtractor` interface with a deterministic
  fake for tests; the app runs without an API key (AI features show "not configured").
- **Time:** all scheduling in `Asia/Karachi`; dates stored as ISO `YYYY-MM-DD`.
- **Money:** integer paisa (PKR × 100) in the DB.
- **Safety rules (from research §6):** AI never dispenses Rx-only items without a pharmacist
  approving each line; consent and opt-out stored with timestamps; reminder text does not name
  the medicine; online orders are tied to the one licensed store.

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
4. **Anthropic API key** for prescription reading, and acceptance of 30-day data retention for
   prescription images (Claude Opus 5.6 requirement).
5. Re-check current Punjab/Sindh/ICT e-pharmacy rules before taking online orders.
6. Name the medicine in refill reminders (DawaDesk does) or keep names out (privacy default)?
