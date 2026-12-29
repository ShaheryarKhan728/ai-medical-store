# AI Medical Store

WhatsApp-first software for Pakistani medical stores: refill reminders, expiry radar, POS with
khata and JazzCash/Easypaisa, a WhatsApp ordering bot in Roman Urdu/Urdu/English that reads
prescriptions with AI (pharmacist approves every line), and an owner dashboard.

- Plan: [docs/PLAN.md](docs/PLAN.md) · API contract: [docs/API.md](docs/API.md)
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

Works on a normal Windows 10/11 PC (16 GB RAM is plenty; no graphics card needed). macOS and Linux
are the same, using Terminal instead of PowerShell.

1. Install **Node.js 22 LTS or newer** from https://nodejs.org (the database uses `node:sqlite`,
   which needs Node 22.5+) and **Git** from https://git-scm.com. Open a new PowerShell window and
   check: `node -v` should print v22.5 or higher.
2. Get the code and install:
   ```powershell
   git clone <repo url> ai-medical-store
   cd ai-medical-store
   git checkout develop
   npm install
   npm run seed
   copy .env.example .env
   ```
   `.env.example` already sets `MESSAGING=simulator`, so WhatsApp runs inside the app.
3. Start it: `npm run dev`, then open http://localhost:5173 in your browser. Keep the PowerShell
   window open; Ctrl+C stops it.
4. Try the WhatsApp bot on the **Chats** page simulator: send messages like `Panadol 2 patte`,
   `haan`, or a photo of a test prescription. Orders appear on the **Orders** page for the
   pharmacist to approve.
5. Optional, prescription reading (the pharmacist still approves every line), pick one:
   - **GLM-OCR on your PC (recommended, private):** install [Ollama for Windows](https://ollama.com/download),
     then in PowerShell run `ollama pull glm-ocr:q8_0` (check the exact tag with `ollama list` or
     the Ollama library page; `glm-ocr` and `glm-ocr:bf16` also exist). In `.env` set
     `RX_MODEL_URL=http://localhost:11434/v1` and restart `npm run dev`. Expect roughly 10–60 s per
     photo on a CPU and about 2–3 GB of RAM for the model.
   - **Gemini (free key, testing only):** `RX_PROVIDER=gemini` and `GEMINI_API_KEY=...` in `.env`.
     Use **test images only, never real patient prescriptions**: Google may use free-tier data to
     improve its products.
   - **Off:** `RX_PROVIDER=none` (or leave it unset): photos go straight to the pharmacist.

Troubleshooting:
- *Port already in use* (3000 or 5173): close the other program or the old PowerShell window, or set
  `PORT=3001` in `.env` (then also change the proxy target in `web/vite.config.ts`).
- *`node:sqlite` not found / syntax errors*: your Node is too old; install Node 22 LTS and open a
  new window.
- *Start again with fresh demo data*: stop the app, delete `server/ams.db`, run `npm run seed`.
- *Prescription photos are not read*: check the server log line `prescription reading` and run
  `ollama list`; the first photo after starting Ollama is slower while the model loads.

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
