# Conventions for agents

- TypeScript, Node 22, Fastify, `node:sqlite`, Zod, Vitest. Server code in `server/`, web in `web/`.
- Schema: `server/src/db/schema.sql` (one file, `CREATE TABLE IF NOT EXISTS`). Add columns/tables there.
- Money is integer paisa; dates `YYYY-MM-DD` Asia/Karachi via `src/lib/dates.ts`; phones E.164 via `src/lib/phone.ts`.
- Modules live in `server/src/modules/<name>/`: `index.ts` exports `plugin` (routes under `/api/<name>`),
  `service.ts` exports pure functions taking `ctx: AppContext`. Use other modules' services, not their SQL.
- Always use `ctx.now()` for time (tests use a fixed clock). Tests: `server/test/*.test.ts` with `makeTestApp()`.
- Never let AI or the bot sell Rx-only items without a pharmacist approving. Refill reminders name the medicine by default (store setting `reminder_names_medicine`, owner can turn off).
- Branches: `develop` + `feature/<name>`; never commit to `main`. `npm test` and `npm run typecheck` must pass.
- API changes: update `docs/API.md`.
