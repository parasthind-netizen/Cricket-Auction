# Techsara Premier League — Auction Arena

An internal, IPL-style **office cricket player auction** platform for Techsara Solutions, with original Techsara branding. It is **not affiliated with the IPL** or any professional league, and all money is **virtual auction points**.

There are three connected experiences:

| Who | What they get |
|---|---|
| **HR / Admin** | One dashboard to configure and run everything: events, players, teams, captains, live control, audience display, sound, reports and audit. |
| **Captains** | Authenticated, mobile-first bidding for their assigned team, with a big bid button for the next amount, plus quick jump amounts (e.g. 300 / 400 / 500) and a custom amount when the event allows jump bids. |
| **Audience** | A generated, read-only live link for employees and the projector. No login is needed in link mode. |

The admin opens the projector link and runs the auction from Live Control. Captains bid from their phones. Every screen updates in real time and survives a refresh or reconnect.

## Features

- **Authoritative bidding engine.** One server-side command path serves both HTTP and Socket.IO.
  - PostgreSQL row locking and database-clock deadlines.
  - Idempotency keys bound to the user, action and payload.
  - Next-bid amounts from a fixed increment or increment bands; optional jump bids (any higher amount in steps of the increment, within budget), on by default per event.
  - Anti-sniping: a bid with 5 s or less left resets the timer to 10 s.
  - Database constraints rule out double sales, double ownership and negative balances.
- **Lot lifecycle.**
  - Put on deck, start, add time, pause and resume (the remaining time is frozen and persisted), close and settle, mark unsold, cancel with a reason.
  - Unsold rounds keep the full appearance history.
  - Sale corrections reverse and refund exactly once.
- **Durable worker.** A database-backed job queue settles expired lots; an old timeout can never close an extended lot.
- **Crash-recovery barrier.** Persisted heartbeats put live events into a *recovery pause* after an unexpected restart, so no player is ever sold automatically after downtime.
- **Real-time sync.** A transactional outbox feeds LISTEN/NOTIFY.
  - Clients get a join-then-snapshot handshake and monotonic versions.
  - Duplicates are ignored, and reconnect snapshots stay silent: no replayed sounds or celebrations.
- **Security.**
  - Argon2id passwords, login throttling, server-side sessions with idle and absolute expiry.
  - Admin-issued reset links (no email service needed), forced change of temporary passwords.
  - CSRF tokens, origin checks, strict CSP, and log redaction of tokens and cookies.
  - Captain access is derived from the session, never from a submitted team ID.
- **Audience link.**
  - Token with 256-bit entropy, stored hashed; optional PIN.
  - Rotating or revoking the link disconnects live viewers immediately.
  - The public payload is an explicit allowlist: no employee IDs, emails or notes ever.
- **Players.**
  - Master records, separate from each event's enrollment and appearances.
  - CSV/XLSX import with preview, row-level errors, duplicate detection and an atomic commit; export.
  - Photo upload with crop. Images are checked by file signature, re-encoded and stripped of metadata.
- **Teams and budgets.**
  - A financial ledger (allocation, adjustment, purchase, reversal) that reconciles with team totals.
  - Squad limits, and an optional reserve-for-minimum-squad rule.
  - Reusable team templates.
- **Projector view (1920×1080).**
  - Large player card, oversized bid and countdown, team budget strip, sales ticker.
  - SOLD celebration, plus paused, waiting and completed screens, and final squads.
- **Sound Studio.**
  - Original synthesised sounds: music loop, intro sting, bid slap, SOLD gavel and cheer, UNSOLD sting, tick and click.
  - Per-slot upload, preview, volume, enable and restore-default.
  - Each device has an "Enable sound" control, its own mute, and music ducking.
- **Reports.**
  - Final squads, budget summary with reconciliation, ledger, player status, rounds, bids, sales and corrections.
  - CSV/XLSX downloads with spreadsheet formula injection neutralised, plus a print-friendly squads page.
- **Audit log** of every administrative action, with reasons and safe before/after values.

## Tech stack

| Area | Choice (pinned in `package.json`) |
|---|---|
| Frontend | React 19.3, Vite 8.4, Tailwind CSS 4.3, React Router 7, TanStack Query 5, Radix UI, lucide-react, sonner |
| Backend | Node.js 24 LTS, Express 5.3, Socket.IO 4.8, Zod 4.6, pino |
| Database | PostgreSQL 18 with Prisma 7.10 (driver adapter `@prisma/adapter-pg`), plus hand-written SQL constraints |
| Media | sharp (image re-encode), file-type (signature checks), exceljs / csv-parse / csv-stringify |
| Tests | Vitest 5 against real PostgreSQL via `embedded-postgres`, Playwright 1.65 |
| Deploy | Docker Compose: API, worker, PostgreSQL and Caddy (automatic HTTPS) |

## Quick start (local development)

Requirements: Node.js 24. Docker is **not** needed for development.

```bash
npm install
npm run dev
```

`npm run dev`:

1. Starts a local PostgreSQL 18 (embedded binaries) on port **54329**, with data in `./.data/pg`.
2. Applies migrations.
3. Loads demo data if the database is empty.
4. Runs the API on **:3000**, the deadline worker, and Vite on **:5173**.

Open **http://localhost:5173**.

| Demo login (development only) | Sign in with | |
|---|---|---|
| HR admin | `admin@techsarasolutions.com` | password `DemoAdmin2026` (Organiser sign-in) |
| Captains | `captain1@example.com` … `captain6@example.com` | 6-digit code, printed in the `npm run dev` console (no real email is sent locally) |

The demo seed refuses to run with `NODE_ENV=production`. The audience link is printed by the seed and is always available under **Admin → Audience Display** (with a QR code and a "Open projector mode" button).

Production never ships fixed passwords. The first admin is created with the `create-admin` CLI (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).

## npm scripts

| Script | What it does |
|---|---|
| `dev` | One-command local environment: database, migrations, demo seed, API, worker and Vite. |
| `db:start` | Start only the local PostgreSQL (port 54329) and keep it running. |
| `db:migrate` | `prisma migrate deploy`. Applies committed migrations and never resets. |
| `db:migrate:dev` | `prisma migrate dev`, to author a new migration. Review the generated SQL so it does not drop the hand-written constraints. |
| `db:generate` | Regenerate the Prisma client (also runs on `postinstall`). |
| `db:seed:demo` | Load the fictional demo event (development only; needs `DATABASE_URL`). |
| `db:seed:prod` | Production seed: settings row, plus the fixed primary admin when `INITIAL_ADMIN_PASSWORD` is set. |
| `admin:create` | Interactive first-admin / extra-admin CLI. |
| `dev:api` / `dev:worker` / `dev:web` | Run a single process with hot reload. |
| `build` | `build:web` (Vite → `dist/client`) and `build:server` (esbuild → `dist/server`). |
| `start` / `start:worker` | Run the built API (which serves the client) and the worker. |
| `audio:generate` | Re-synthesise the built-in original sounds into `src/client/public/audio`. |
| `lint` / `typecheck` / `format` | ESLint, `tsc --noEmit`, Prettier. |
| `test` / `test:unit` / `test:integration` | Vitest (through `scripts/vitest.mjs`). |
| `test:e2e` | Playwright browser tests. |
| `load-test` | Socket.IO load test (see [docs/LOAD_TEST.md](docs/LOAD_TEST.md)). |
| `check` | lint → typecheck → build → test → e2e. |

## Testing

```bash
npm run lint
npm run typecheck
npm run build
npm test                        # unit + integration tests on a real PostgreSQL (embedded, port 54330)
npx playwright install chromium # once
npm run test:e2e                # needs `npm run build` first; starts its own server on :4173
npm run load-test -- --base http://localhost:4173 --spectators 300 --captains 12 --duration 60
```

- Integration tests start an embedded PostgreSQL automatically. Set `TEST_DATABASE_URL` to use an existing server instead (for example in CI).
- `scripts/vitest.mjs` normalises the Windows drive-letter case before launching Vitest. A lower-case `c:\` working directory, as some editors spawn, otherwise makes Vitest load twice and fail with "failed to find the current suite".
- The Playwright flow covers one admin, two captains (one on a mobile viewport) and a 1920×1080 projector: start a player, bid from both captains, verify the public update, pause and resume, let the timer settle, check the winning roster, budget and reconciliation, and export a CSV. It also proves that sound unlock works and that a rejected bid plays no sound.

## Project layout

```
prisma/                 schema.prisma + migrations (incl. hand-written partial indexes / CHECKs)
src/shared/             rules (bid amounts, eligibility, reservation), wire types, zod schemas, sync logic
src/server/             config, db, auth, domain (commands, settlement, jobs, recovery, snapshots),
                        services, http (Express routes), realtime (Socket.IO + outbox publisher),
                        main.ts (API) and worker-main.ts (worker)
src/client/             React app: admin dashboard, captain app, audience/projector, audio engine
src/client/public/audio original synthesised sound set (+ LICENSE.txt)
scripts/                dev, local DB, seeds, create-admin, build, audio generator, load test,
                        e2e server, screenshots, backup/restore/deploy shell scripts
tests/unit, tests/integration, e2e/
deploy/Caddyfile, Dockerfile, docker-compose.yml, .env.example
docs/                   guides (see below)
```

## Documentation

- [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md): HR quick-start and pre-event rehearsal checklist
- [docs/AUCTION_RULES.md](docs/AUCTION_RULES.md): bidding, budget and lifecycle rules
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): architecture, data model and security notes
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): EC2 runbook, backups and operations (for the deployment team)
- [docs/LOAD_TEST.md](docs/LOAD_TEST.md): load test procedure and measured results
- [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md): what is done and verified
- [CLAUDE.md](CLAUDE.md): notes for AI-assisted development in this repository

## Production deployment

The deployment team handles production using [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). The target is Docker Compose on an Ubuntu EC2 host, running API, worker, a one-shot migration job, PostgreSQL 18, and Caddy for HTTPS. Only Caddy publishes ports.

The administrator login is fixed to **`admin@techsarasolutions.com`** (see `src/shared/accounts.ts`); the deployment engineer only sets its password: `docker compose run --rm api node dist/server/create-admin.js`, or once through `INITIAL_ADMIN_PASSWORD` (password change forced at first sign-in). `create-admin --reset-password` recovers a lost password. Never use a fixed production password.

## Known limitations

- **One server is a single point of failure.** Backups and the recovery procedure matter; no multi-instance high availability is claimed.
- **Background music is not sample-synchronised across devices.** Play shared music from the projector only.
- **The Docker, Compose, Caddy and EC2 scripts were not executed** in the development environment, which had no Docker. They need a first run by the deployment team.
- **The backup/restore test was not executed locally.** `tests/integration/backup-restore.test.ts` is skip-guarded because `pg_dump`/`pg_restore` binaries were unavailable. Run it wherever PostgreSQL 18 client tools exist: set `PG_BIN` to their `bin` directory.
- **Capacity numbers come from one laptop run** ([docs/LOAD_TEST.md](docs/LOAD_TEST.md)). They are a validation result, not a guarantee. Repeat the load test on the production instance size.
