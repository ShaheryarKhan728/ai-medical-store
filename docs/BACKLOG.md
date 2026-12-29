# Backlog

Things deliberately not built yet. Newest decisions first.

## Must do before any real store uses the app
- **Staff login** (owner decision 2026-12-29: "not right now", keep on record). Owner / pharmacist /
  cashier accounts with a PIN or password, sessions, and role rules:
  - the pharmacist approves Rx lines;
  - the cashier can't change settings or see reports;
  - only the owner manages the POS link and API keys.
  Every owner endpoint is open today.
- **WhatsApp Cloud API hardening:** download prescription images sent through the Cloud API (it's a stub
  today) and verify the webhook signature (`X-Hub-Signature-256` with the app secret).
- **Prescription photo storage:** photos are stored inline as `data:` URIs. Move them to files or object
  storage with a retention period.

## Product
- SaaS / multi-store version: see `docs/SAAS-PLAN.md` (plan only, development not started).
- Rider app with delivery OTP check and per-rider cash settlement (the OTP is already sent to the customer).
- Loyalty points tied to the customer's WhatsApp number.
- FBR fiscal invoice integration for the counter POS.
- Distributor ordering over WhatsApp beyond the reorder text.
- Urdu-script medicine names in the bot ("پیناڈول" → Panadol).
- Half-tablet doses ("1/2+0+1/2") should count toward the refill run-out date.
- Store debit notes and write-offs in their own table (today only the batch status changes).
- Warn at the counter before selling stock close to expiry.

## Prescription reading
- Benchmark on real full-page prescriptions (HMR-65, CC-BY, gated on Hugging Face) and PaddleOCR-VL on a GPU.
- Run Gemini with a real key on the synthetic set (`npm run rx-bench`), then pick the provider per store.

## Tech
- Excel library: `exceljs` is unmaintained since 2023 (pinned safe versions via overrides). Decide:
  keep it, or move to `read-excel-file` / `write-excel-file`.
- `PORT` changes also need the Vite proxy target changed by hand.
