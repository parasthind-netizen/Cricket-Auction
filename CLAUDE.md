# CLAUDE.md

Guidance for Claude Code (and humans) working in this repository: **Techsara Premier League — Auction Arena**, an internal office cricket player auction (admin dashboard, captain mobile bidding, read-only audience/projector link).

## Commands

| Task | Command |
|---|---|
| Install | `npm install` (runs `prisma generate`) |
| Run everything locally | `npm run dev` — embedded PostgreSQL :54329 (`.data/pg`), migrations, demo seed, API :3000, worker, Vite :5173 |
| Demo logins (dev only) | Admin: `admin@techsarasolutions.com / DemoAdmin2026` (Organiser sign-in). Captains: `captain1@example.com`…`captain6@example.com`, the emailed code is printed in the dev console (`MAIL_TRANSPORT=log`) |
| Lint / types | `npm run lint`, `npm run typecheck` |
| Build | `npm run build` (Vite → `dist/client`, esbuild → `dist/server`) |
| Unit + integration tests | `npm test` (real PostgreSQL 18 via embedded-postgres on :54330) |
| One test file | `node scripts/vitest.mjs run tests/integration/bidding.test.ts` |
| Browser tests | `npm run build && npx playwright install chromium && npm run test:e2e` (server: `scripts/e2e-server.ts`, :4173) |
| Load test | `npm run load-test -- --base http://localhost:4173 --spectators 300 --captains 12 --duration 60` |
| New migration | `npm run db:migrate:dev -- --name <name>` then **review the SQL** (see invariants) |
| Regenerate sounds | `npm run audio:generate` |
| First admin (prod) | `docker compose run --rm api node dist/server/create-admin.js` (login fixed to `admin@techsarasolutions.com`; `--reset-password` to recover) |

Always run vitest through `scripts/vitest.mjs` (the npm scripts do). On Windows a lower-case drive letter in the cwd (`c:\…`) makes Vitest load twice and fail with "failed to find the current suite"; the wrapper upper-cases it.

## Layout

```
src/shared/   rules (bid amounts, eligibility, reservation, anti-snipe), zod schemas, wire types, sync (client convergence)
src/server/
  domain/     commands.ts (single command path), lots.ts (settlement), tx.ts (locking/outbox), jobs.ts, recovery.ts, snapshot.ts (projections)
  services/   admin CRUD: auctions, teams, enrollment, players (+import/export), users, media, audience, reports
  http/       express app, middleware (session, CSRF, origin), routes (auth, admin, captain, public, media)
  realtime/   Socket.IO server (io.ts), outbox publisher, in-process bus
  main.ts / worker-main.ts / server.ts / worker.ts
src/client/   React app: pages/admin, pages/captain, pages/live (audience/projector), lib (api, live sync, audio engine)
prisma/       schema + migrations (init migration has hand-written constraints)
scripts/      dev, seeds, create-admin, build, load test, audio generator, backup/restore/deploy (bash)
tests/        unit/ and integration/ (real Postgres); e2e/ Playwright
docs/         ADMIN_GUIDE, AUCTION_RULES, ARCHITECTURE, DEPLOYMENT, LOAD_TEST
```

## Invariants — do not break

1. **One authoritative command path.** Bids and lifecycle actions go through `executeCommand` (`src/server/domain/commands.ts`), from HTTP and Socket.IO alike. Every command carries an idempotency key bound to (actor, action, payload hash); accepted *and* rejected outcomes are recorded.
2. **All auction writes use `withAuctionTx`**, which locks the `Auction` row first. Lock order: Auction → Appearance → Team (by id). Deadline decisions use `dbNow()` (`clock_timestamp()`) *after* the locks, never `now()` or app time.
3. **Every state change bumps `Auction.version` and writes one `AuctionEvent` outbox row in the same transaction** (`emitEvent`). Clients rely on versions only moving forward. Publication happens after commit (LISTEN/NOTIFY + polling).
4. **Never trust a submitted team id.** Captain authorisation is derived from the session user's team membership.
5. **Public data is an allowlist** (`buildSnapshot` / `buildRosters` / `filterEventData`). Never send employee IDs, emails, private notes or audit data to `public` or `captain` audiences. Hiding with CSS is not enough.
6. **Money is integer points.** No floats. Team `budgetTotal`/`spent`/`squadCount` must reconcile with `LedgerEntry`/`RosterEntry`/`Sale` (`budgetSummary` checks it).
7. **Settlement is idempotent and timer jobs carry `deadlineVersion`**; any extension/pause/add-time bumps it so stale jobs become no-ops. Browser tabs never settle lots.
8. **Recovery barrier:** API and worker register in `ServiceInstance` before serving/processing; unclean restarts, graceful stops and stale peer heartbeats recovery-pause LIVE auctions. Never auto-sell after downtime.
9. **Hand-written DB constraints** live at the end of `prisma/migrations/*_init/migration.sql` (partial unique indexes, CHECKs, extra FKs). Prisma does not know about the partial indexes — review every generated migration and never let it drop them. `tests/integration/reports-imports.test.ts` asserts they exist.
10. **Sounds/celebrations only from fresh, unseen events** (`src/shared/sync.ts`). Snapshots and replays are silent; rejected bids are never broadcast. Each device unlocks audio itself.
11. **Archive, don't delete** history (auctions, players, teams, sales, bids, corrections). One owner-approved exception: an admin may permanently delete a whole event that is not live/paused (`deleteAuction`); events with results require typing the exact event name. Players, captain accounts and the audit log are never deleted with it.
12. **The primary admin login is fixed** to `admin@techsarasolutions.com` (`src/shared/accounts.ts`). Deployment tooling must not offer a way to pick another login, and the account cannot be deactivated. Do not change this without the organisation's approval.

## Gotchas

- Prisma 7 uses the `prisma-client` generator (output `src/server/generated/prisma`, gitignored) with `@prisma/adapter-pg`. `prisma.config.ts` holds the datasource URL.
- `$queryRaw` cannot deserialize `void` — use `$executeRaw` for `pg_notify` and `pg_advisory_xact_lock`.
- TypeScript 6: no `baseUrl`; the `@shared/*` alias is in `tsconfig.json`, `vite.config.ts` and `vitest.config.ts`.
- Express 5 wildcard routes use `/{*rest}`.
- Tailwind 4 is CSS-first (`src/client/styles.css` `@theme`). A component's own `inline-flex` beats a passed `hidden`; wrap in a span for responsive hiding.
- Local PostgreSQL is started detached with `pg_ctl` (log file, ignored stdio). Spawning it with pipes leaves a wedged server if the parent dies.
- Session cookie is `__Host-tsa_session` when `COOKIE_SECURE`; audience cookies are `tsa_aud_<auctionId>`. Mutations need `X-CSRF-Token` (from `/api/auth/me`) and an allowed `Origin`.
- Demo credentials exist only in `scripts/seed-demo.ts`, which refuses `NODE_ENV=production`. Production gets no fixed password.
- Captains are passwordless: a 6-digit code emailed to them (`src/server/auth/login-codes.ts`) or an admin-issued one-time sign-in link. Password sign-in is refused for captains; admins keep passwords. Throttle captain sign-in per address, not per IP: at the event every captain shares the office Wi-Fi address.
- `MAIL_TRANSPORT=log` (dev and tests) captures mail instead of sending it; `npm run dev` prints sign-in codes in its console, browser tests read them from `.data/e2e-mail.jsonl`. Production refuses `log`.

## Design: Floodlit scoreboard

The UI follows one direction (chosen with the frontend-design skill): a hand-painted cricket scoreboard under lights.
- Colours (`src/client/styles.css` @theme): `board-*` scoreboard greens (background `#12302A`, panels `#1C4236`), `cream-*` painted cream for text and numbers, `straw-*` pitch straw for the leading team, `leather-*` cricket-ball red **only** for the captain Bid button and SOLD. `slate-*` is redefined as warm neutrals.
- Type: Big Shoulders Display (`display` class: names, headings, numbers) and Atkinson Hyperlegible Next (everything else). All digits app-wide render in the scoreboard face via the `Scoreboard Digits` font face (its slashed zero reads oddly in money otherwise).
- The one movement: prices on scoreboard plates (`ScorePlates`), changed digits swing in. SOLD is a stamp. No confetti, gradients-as-decoration, glass blur, glows or staggered fade-ins.
- Copy: sentence case, no all-caps letter-spaced labels, no "A · B · C" strings (write a phrase instead).

## Status

See `IMPLEMENTATION_CHECKLIST.md`. Deployment (EC2/Docker) is handled by a separate deployment engineer using `docs/DEPLOYMENT.md`; those files were not executed in the development environment.
