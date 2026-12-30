# AI Medical Store

WhatsApp-first software for Pakistani medical stores: refill reminders, expiry radar, POS with
khata and JazzCash/Easypaisa, a WhatsApp ordering bot in Roman Urdu/Urdu/English that reads
prescriptions with AI (pharmacist approves every line), and an owner dashboard.

- Plan: [docs/PLAN.md](docs/PLAN.md) · SaaS plan: [docs/SAAS-PLAN.md](docs/SAAS-PLAN.md) · Backlog: [docs/BACKLOG.md](docs/BACKLOG.md) · API contract: [docs/API.md](docs/API.md)
- Research: [docs/research/reel-product-and-competitors.md](docs/research/reel-product-and-competitors.md)

## Run

```bash
npm run setup     # npm install + seed: creates server/ams.db with a demo Lahore store
cp .env.example .env
npm run dev       # API on http://localhost:3000 and dashboard on http://localhost:5173
npm test
```

`npm run dev` starts both the API and the dashboard (`npm run dev:server` / `npm run dev:web` start
one each). Vite proxies `/api` to the API on port 3000. Settings live in `.env` (see
[.env.example](.env.example)), which the server reads at start on every OS, so no `VAR=x` shell
syntax is needed. `npm run build:web` builds an installable PWA into `web/dist` ("Add to Home
screen" on the phone); `npm run test:web` runs the dashboard tests.

## Run it on your own PC (Windows, no GPU)

This runs on a normal Windows 10/11 PC. 16 GB of RAM is plenty and you don't need a graphics card or
any model download. Use **PowerShell** for the commands.

### 1. Install two programs (once)
- **Node.js 22 LTS or newer** from https://nodejs.org: download the Windows installer (.msi) and keep
  the default options. The database uses Node's built-in SQLite, which needs Node 22.5+.
- **Git** from https://git-scm.com/download/win, with the default options.

Close and reopen PowerShell, then check: `node -v` should print `v22.5` or higher.

### 2. Get the code and the demo data (once)
```powershell
git clone https://github.com/ShaheryarKhan728/ai-medical-store.git
cd ai-medical-store
git checkout develop
npm install
npm run seed
copy .env.example .env
```
If the repository is private, Git opens a GitHub sign-in window the first time. `npm run seed`
creates a demo store, "Shifa Medical Store, Lahore", with medicines, batches and customers.

### 3. Prescription reading with Gemini (testing)
1. Get a free API key: sign in at https://aistudio.google.com with a Google account and click
   **Get API key → Create API key**.
2. Open `.env` in Notepad (`notepad .env`) and add these two lines at the end, with your key:
   ```
   RX_PROVIDER=gemini
   GEMINI_API_KEY=paste-your-key-here
   ```
3. Save the file. The key stays on your PC: `.env` is never committed to Git.

**Test images only.** Google may use free-tier data to improve its products, so never send real
patients' prescriptions through a free key. Use the sample prescriptions in
`server\scripts\rx-bench-data\synthetic\` (`rx-001.jpg` … `rx-036.jpg`, all fictional). Whatever reads
the photo, the pharmacist approves every line before a price goes out. To skip AI reading, set
`RX_PROVIDER=none` instead: photos then go straight to the pharmacist.

### 4. Start it
```powershell
npm run dev
```
Open **http://localhost:5173** in Chrome or Edge. Keep the PowerShell window open while you use
it; **Ctrl+C** stops it. Next time, just `cd ai-medical-store` and `npm run dev`.

### 5. What to try
- **Chats → WhatsApp simulator**: send `Assalam o alaikum`, then `Panadol 2 patte aur do dabbi ORS`.
  Answer `1` (delivery), an address, then `2` (JazzCash) to see the bill and the OTP. Send
  `Norvasc 5 ka 1 patta` to see the prescription request, then attach `rx-002.jpg` from the
  samples folder.
- **Orders**: approve the prescription lines as the pharmacist (Ph. Sana Tariq).
- **Counter**: make a sale, e.g. Norvasc 5, 1 dabba, with "Roz ki dawai" 1 per day, for customer
  0300-1234567.
- **Aaj**: press "Run today's list" to see refill reminders and the WhatsApp buttons.
- **Expiry, Stock, Khata, Reports**: demo data is already there.
- **POS link**: download the Excel template, fill a few rows, and upload it.
- **On your phone** (same Wi-Fi): run `npm run dev -- --host` and open `http://<your-PC-IP>:5173`.
  You can install it from the browser menu ("Add to Home screen").

### Troubleshooting
- *Port already in use* (3000 or 5173): close the old PowerShell window or the other program, or set
  `PORT=3001` in `.env` and change the proxy target in `web/vite.config.ts` to match.
- *`node:sqlite` not found or syntax errors*: Node is too old. Install Node 22 LTS and open a new window.
- *Fresh demo data*: stop the app, delete `server\ams.db`, then run `npm run seed`.
- *Prescription photos are not read*: open http://localhost:3000/api/whatsapp/rx/config. It should show
  `"provider":"gemini"`. Check the key in `.env` and restart `npm run dev`.

### Later: read prescriptions on your own PC, with no Gemini and no internet
This is free and private: images never leave the PC. Install [Ollama for Windows](https://ollama.com/download),
run `ollama pull glm-ocr:q8_0` (a 1.6 GB download), and in `.env` replace the Gemini lines with
`RX_PROVIDER=ocr` and `RX_MODEL_URL=http://localhost:11434/v1`. Measured on a 4-core CPU with no GPU:
about 30 s per photo and about 2–3 GB of RAM. Accuracy is in `server/scripts/rx-bench-data/results/RESULTS.md`.

## End-to-end tests

Playwright drives the dashboard in Chromium the way a person does: a counter sale, khata, refill reminders on
Aaj, a WhatsApp order and a prescription order typed into the simulator as the customer, pharmacist approval,
expiry, stock, POS link upload, settings and reports. Every flow runs twice, at laptop size (1366×768) and at
phone size (Pixel 7), each against its own fresh demo database, plus a check of the installable app (PWA) on a
production build. Nothing touches `server/ams.db` or the internet.

On Windows (PowerShell), once:
```powershell
npx playwright install chromium
```
Then, whenever you want to check the app:
```powershell
npm run e2e
```
It starts its own copies of the app on ports 3100/5174 (laptop), 3101/5176 (phone) and 5175 (PWA build), so it
can run while `npm run dev` is open. `npm run e2e:ui` opens Playwright's window to watch the tests step by step.
Screenshots of failures go to `e2e\test-results\`. To use a Chromium that is already installed elsewhere instead
of `npx playwright install chromium`, set `PW_CHROMIUM_PATH` to its executable (e.g. on Linux
`PW_CHROMIUM_PATH=/opt/pw-browsers/chromium npm run e2e`). The specs are in `e2e/specs/`, the test settings in
`e2e/playwright.config.ts`, and `e2e/serve.mjs` starts the servers with their settings set in code.

## Put it online on Render (free demo)

The repo has a Render Blueprint (`render.yaml`): one web service that runs the API and serves the dashboard.

1. Sign in at https://dashboard.render.com with GitHub. Allow Render to see the
   `ai-medical-store` repository when GitHub asks.
2. **New → Blueprint**, pick `ShaheryarKhan728/ai-medical-store`, then **Apply**.
3. Render asks for **ACCESS_PASSWORD**. Choose a password: anyone opening the site must type it
   (any user name), because the app has no staff login yet. Leave **GEMINI_API_KEY** empty, or add a
   free key and change `RX_PROVIDER` to `gemini` (test images only).
4. Wait for the first build (about 3–5 min), then open `https://ai-medical-store-xxxx.onrender.com`.
   Every push to `develop` redeploys automatically.

On the free plan the service sleeps after about 15 minutes idle (the first visit then takes ~1 min) and the database resets
on every restart or deploy. The demo store is seeded again, which is fine for a demo. For real data, move to a paid plan
with a disk; the commented lines in `render.yaml` show how.

## Prescription reading

Every prescription photo becomes an order in the pharmacist queue. A reader only drafts lines;
**the pharmacist approves every line** before a price is sent. Choose the reader with `RX_PROVIDER`
in `.env`:

| `RX_PROVIDER` | What it is | Env vars |
|---|---|---|
| `none` (default when nothing is set) | No AI: photos go straight to the pharmacist | – |
| `ocr` (default when `RX_MODEL_URL` is set) | Small OCR model (GLM-OCR 0.9B default, or PaddleOCR-VL 0.9B) transcribes the photo; a deterministic parser turns the text into lines. CPU-friendly. The transcript is attached for the pharmacist | `RX_MODEL_URL`, `RX_MODEL` (default `glm-ocr:q8_0`), `RX_MODEL_API_KEY`, `RX_OCR_PROMPT` |
| `openai_compat` | A vision-language model in JSON mode behind an OpenAI-compatible API (Ollama, vLLM, llama.cpp, LM Studio), e.g. Qwen2.5-VL 7B | `RX_MODEL_URL`, `RX_MODEL` (default `qwen2.5vl:7b`), `RX_MODEL_API_KEY` |
| `gemini` | Google Gemini REST API. **Free tier for testing with non-patient images only** (Google may use free-tier data to improve its products); paid tier or self-hosted for real patients | `GEMINI_API_KEY`, `RX_MODEL` (default `gemini-2.5-flash`) |

`RX_TIMEOUT_MS` (default 180000) applies to all. `GET /api/whatsapp/rx/config` shows what is
configured (provider, model, host, warnings; never keys). The server logs a warning at start when
Gemini is configured.

GLM-OCR on Ollama: `ollama pull glm-ocr:q8_0`, then `RX_MODEL_URL=http://localhost:11434/v1`.
Check the exact tag with `ollama list`. PaddleOCR-VL is mainly served with vLLM
(`RX_PROVIDER=ocr`, `RX_MODEL_URL=http://localhost:8000/v1`, `RX_MODEL=<served model name>`).
Qwen2.5-VL 7B: `RX_PROVIDER=openai_compat`, `RX_MODEL=qwen2.5vl:7b` (needs a GPU for usable speed).

### Compare readers on your own photos

```bash
npm run rx-bench -w server -- --images <photo dir> --labels <labels.json> --providers <providers.json> [--out report.md]
```

It runs each provider over each photo in turn (per-image timeout), and scores medicine-name recall
and precision plus strength and dosage accuracy. See
[server/scripts/rx-bench.example/](server/scripts/rx-bench.example/README.md) for example files and
how to collect 30–50 consented, de-identified photos.
