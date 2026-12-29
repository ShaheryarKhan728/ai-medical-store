# AI Medical Store

WhatsApp-first software for Pakistani medical stores: refill reminders, expiry radar, POS with
khata and JazzCash/Easypaisa, a WhatsApp ordering bot in Roman Urdu/Urdu/English that reads
prescriptions with AI (pharmacist approves every line), and an owner dashboard.

- Plan: [docs/PLAN.md](docs/PLAN.md) · API contract: [docs/API.md](docs/API.md)
- Research: [docs/research/reel-product-and-competitors.md](docs/research/reel-product-and-competitors.md)

## Run

```bash
npm install
npm run seed      # creates server/ams.db with a demo Lahore store
npm run dev       # API on http://localhost:3000
npm test
```

Run the dashboard: `npm run dev:web` (with `npm run dev` running) and open http://localhost:5173. Vite proxies `/api` to the API on port 3000. `npm run build:web` builds an installable PWA into `web/dist` ("Add to Home screen" on the phone); `npm run test:web` runs the dashboard tests.
