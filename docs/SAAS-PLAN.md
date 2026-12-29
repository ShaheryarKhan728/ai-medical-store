# SaaS plan: many medical stores on one service

Status: **planning document only, development not started** (owner decision 2026-12-29).
Today the app is **one store per install**: one SQLite file, one Settings page, no login. This
document describes how to turn it into a hosted service where any medical store can sign up, set up
its own store and pay monthly.

## 1. Where we are and where we're going

| | Today (single store) | SaaS target |
|---|---|---|
| Install | Owner runs it on a PC or server | Store signs up at a web address, nothing to install |
| Data | One `ams.db` file | Each store's data kept apart |
| Users | Nobody logs in | Owner, pharmacist and cashier accounts per store; a platform admin |
| Setup | Seed script and Settings page | Self-service onboarding wizard and per-store settings |
| WhatsApp | One number from env vars | Each store connects its own WhatsApp Business number |
| Money | Free | Plans, trials, invoices, payment by JazzCash, Easypaisa or bank |
| Running it | The owner's PC | Hosted, monitored and backed up by us |

## 2. Separating each store's data (multi-tenancy)

Two workable designs:

| | A. One database file per store (recommended to start) | B. One shared Postgres database |
|---|---|---|
| How | `stores/<storeId>.db`; each request picks the store's file | Every table gets `store_id`; Postgres row-level security |
| Code change | Small: `ctx.db` is chosen per request, and all current SQL stays as it is | Large: every query and index changes; move from `node:sqlite` to Postgres |
| Isolation | Strong: another store's data is never in the same file | Depends on every query and RLS policy being right |
| Backup and restore of one store | Copy one file; continuous backup with Litestream to object storage | Per-store export needed |
| Cross-store reports for us | Need a small aggregation job | Easy SQL |
| Fits | Up to a few thousand stores on a few servers | Tens of thousands |

**Recommendation:** start with **A**. It keeps today's code and tests, gives the strongest
separation for patient data, and an existing store's `ams.db` becomes its tenant file with no
conversion. Keep a small shared **platform database** for accounts, stores, plans, invoices and
WhatsApp number → store routing. Move to B only if we pass a few thousand stores or need heavy
cross-store analytics.

Code changes for A:
- Tenant resolution: a subdomain (`shifa.ourapp.pk`) or the logged-in user's store id picks the DB.
  Every module already receives `ctx`, so `ctx` becomes per request.
- The scheduler runs the 09:00 refill job for every active store, staggered so messages don't all
  go out at once.
- The WhatsApp webhook routes by the receiving `phone_number_id` to the right store.
- Integration API keys belong to a store: the push API finds the store from the key.
- Schema migrations run on every store file on deploy. `addMissingColumns` already does this; add
  versioned migrations.

## 3. Accounts, login and roles
This was the backlog item "staff login"; it's required for SaaS.
- **Sign-up and login:** phone number with an OTP (cheapest is SMS or a WhatsApp authentication
  template, about $0.015 each in Pakistan) or email + password. Staff on a shared counter PC get a
  short **PIN**.
- **Roles per store:**
  - **Owner:** everything, including billing, settings, the POS link and API keys.
  - **Pharmacist:** approves Rx lines and prescriptions, runs sales.
  - **Cashier:** counter sales, khata payments and the Aaj list. No settings and no reports.
- **Chains:** one owner can have several stores (branches) and switch between them. Each branch
  keeps its own data and stock.
- **Platform admin (us):** store list, plan status, support view. Support can only read a store's
  data with the owner's permission, and that access is logged.
- **Audit log:** who sold, approved, edited a price, or changed consent.

## 4. Store onboarding (self-service wizard)
1. **Sign up:** owner name, phone OTP, store name and city.
2. **Licence check:** drug sale licence number, pharmacist name and registration, address. These
   are shown on receipts. We review them manually before WhatsApp ordering is turned on.
3. **Medicines:** pick from the shared master catalogue of Pakistani medicines (brand, salt, pack
   size), then set their own prices and stock. Or upload the Excel template or their old POS export
   (the POS link already does this).
4. **WhatsApp:**
   - **Lite (free):** click-to-chat links, where staff tap send. Works from day one.
   - **Full:** connect their own WhatsApp Business number through Meta's Embedded Signup. For this
     we become a Meta Tech Provider, or work through a WhatsApp Business Solution Provider. Reminder
     templates are submitted for approval at the same time.
5. **Payments:** JazzCash and Easypaisa numbers for khata and order messages.
6. **Staff:** invite the pharmacist and cashiers by phone number.
7. **Go-live checklist:** a test sale, a test refill reminder, and a test bot order, each with a
   "Done" tick.

## 5. What each store can change
Everything below is a per-store setting stored in the store's own DB. The settings page grows tabs.

| Area | Settings |
|---|---|
| Store profile | Name, logo, address, licence no, pharmacist, receipt footer, opening hours |
| Language | Default reply language (Roman Urdu, Urdu or English), message wording per template |
| Refill reminders | Send time (default 09:00), reminder days (−3/−1/+2), name the medicine (on/off), automatic sending vs staff tap, quiet days |
| Bot | Greeting text, delivery on/off, delivery fee and area, minimum order, pickup only, which payment methods, OTP on/off |
| Prescriptions | Reading provider (none, own model, or a paid API), always pharmacist approval (cannot be turned off) |
| Counter | Units shown (goli/patta/dabba), discounts allowed, khata limit per customer, receipt printer size |
| Stock | Expiry alert days (90/60/30), reorder levels, distributor list |
| POS mode | Our POS, or their own POS (Excel upload or push API) |
| Branding | Colour and logo on receipts and the dashboard |

## 6. Plans and billing (hypotheses to validate with stores)
Price anchors from research: PharNix Rs 599/month, SellyPOS Rs 35–45k one-time, Medstocksy ₹399/month,
Beejek $59–99/month.

| Plan | For | Includes | Price idea (PKR/month) |
|---|---|---|---|
| **Lite** | Trying it out | Refill reminders by click-to-chat, expiry radar, 1 user, Excel upload | Free, or Rs 500 |
| **Standard** | Single medical store | Everything in Lite + counter POS, khata, bot by click-to-chat, 3 users | Rs 1,500–2,500 |
| **Pro** | Busy store or chain branch | Standard + own WhatsApp number (Cloud API), automatic reminders, prescription reading, unlimited users, reports | Rs 4,000–6,000 |
| Add-on | — | WhatsApp messages at cost + small margin; extra branches | Metered |

- **Trial:** 14–30 days of Pro with no card needed. After the trial ends, the store moves to Lite.
  It never loses its data.
- **Collecting money:** monthly invoice paid by JazzCash or Easypaisa (merchant account) or bank
  transfer, plus yearly prepay with a discount. Card billing later.
- **Metering:** count WhatsApp template messages and prescription readings per store. Show the
  usage on the owner's billing page and stop sending at a cap the owner sets (the cost-meter idea
  from Pill_reminder in the research doc).
- **When payment fails:** reminders, then a 7-day grace period, then read-only. Data is never
  deleted without notice.

## 7. Data protection and privacy (patient health data)
- **Separation:** one DB per store (section 2). Each file is encrypted on disk, and backups are
  encrypted.
- **Access:** role checks on every endpoint, audit log, and support access only with permission.
- **Consent:** the consent ledger already exists (refill, khata, marketing, with source and time).
  Keep it per store, and STOP always works.
- **Prescriptions:**
  - Photos go to object storage with a retention period the store chooses (e.g. 12 months), then
    they're deleted.
  - Free AI tiers that may train on data are never used for real patients. Use self-hosted GLM-OCR
    or a paid, no-training API.
- **Data residency:** prefer hosting in or near Pakistan. Check current rules, including the
  Personal Data Protection Bill status and PECA 2016, with a lawyer before launch. Record which
  cloud region holds the data.
- **Export and delete:** the owner can download all their data (Excel plus the raw DB file) and
  close the account, with deletion after 30 days.
- **Regulation:**
  - Online ordering stays tied to the licensed store.
  - The pharmacist approves Rx lines.
  - Re-check the Punjab, Sindh and Islamabad e-pharmacy rules (research §2).

## 8. Hosting and operations
- **Start:** one or two Linux servers (4–8 vCPU) behind a load balancer, running the Node app, one DB
  file per store on fast disk, and Litestream continuous backup to object storage. Add servers by
  giving each server a share of the stores.
- **Prescription reading service:** a shared GLM-OCR service on CPU servers (about 30 s per photo per
  4 cores), or one small GPU server when volume grows. Each store's requests are queued and limited.
- **Monitoring:** uptime checks, error tracking, a WhatsApp delivery dashboard, a daily backup
  restore test.
- **Releases:** staging environment, versioned migrations run on all store DBs, rollback plan.
- **Support:** in-app WhatsApp support number and a help page in Roman Urdu.

## 9. Moving from the single-store version
- An existing install's `ams.db` uploads as that store's tenant file: same schema, with
  migrations applied on upload.
- An "Export my store" button in the single-store version produces that file plus the settings.
- The single-store, run-it-yourself version can stay as a free or offline option.
- All current features keep working, because every module already uses `ctx.db` and its own
  service functions.

## 10. Phased roadmap

| Phase | What | Rough effort |
|---|---|---|
| 0. Groundwork | Staff login + roles + audit log in the single-store app (backlog item), versioned migrations | 1–2 weeks |
| 1. Multi-store core | Platform DB, tenant resolution, per-request `ctx`, per-store scheduler, signup + onboarding wizard (lite WhatsApp), per-store settings tabs, hosting on one server, backups | 3–4 weeks |
| 2. Pilot | 5–10 stores in one city on free Pro: measure refill return rate, bot orders, support load | 4–6 weeks of running |
| 3. Billing + WhatsApp at scale | Plans, invoices, JazzCash/Easypaisa collection, usage metering; Meta Tech Provider / BSP and Embedded Signup; template management per store | 3–5 weeks |
| 4. Scale | Shared prescription-reading service, chains/branches, platform admin, more servers; Postgres only if needed | ongoing |

## 11. Decisions needed from the owner
1. Tenancy design: one database file per store (recommended) or shared Postgres.
2. Login method: phone OTP (has a per-message cost) or email + password, plus a PIN at the counter.
3. WhatsApp route for Pro: become a Meta Tech Provider ourselves, or partner with a BSP.
4. Prices and plan contents, after talking to 5–10 store owners.
5. Hosting region and provider, after the legal check on health data.
6. A pilot city and the first stores.
