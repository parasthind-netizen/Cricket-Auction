# Architecture

Techsara Premier League — Auction Arena is a single-server application for an office cricket auction (~250 employees; validation target 300 viewers + 12 captains). PostgreSQL is the single source of truth for auction state, money, sessions, jobs and events. There is no Redis and no in-memory financial state.

## Processes

| Process | Entry | Role |
|---|---|---|
| API + Socket.IO | `src/server/main.ts` → `startApiServer` (`src/server/server.ts`) | HTTP API, serves the built React client, Socket.IO, outbox publisher, worker watchdog |
| Worker | `src/server/worker-main.ts` → `startWorker` (`src/server/worker.ts`) | Processes due jobs (lot settlement, auto-advance), overdue sweep, housekeeping, API watchdog |
| PostgreSQL 18 | Docker `postgres` image (prod) / `embedded-postgres` binaries (dev, tests) | Authoritative state |
| Caddy (prod only) | `deploy/Caddyfile` | HTTPS, reverse proxy for API, client and WebSocket upgrades under one origin |

API and worker are built from the same image/bundle (`dist/server/*.js`, built by `scripts/build-server.mjs` with esbuild). Only one API instance is supported (Socket.IO rooms are in-process).

## Repository layout

```
src/shared/            Code used by server AND client
  rules.ts             Bid amounts, increments/bands, max bid, reservation, eligibility, anti-snipe, feasibility warnings
  schemas.ts           Zod schemas for commands and settings
  sync.ts              Client state convergence + effect (sound) gating — unit tested in Node
  types.ts, audio.ts, format.ts
src/server/
  domain/              Correctness core: commands, lots (settlement), tx helpers, jobs, recovery, snapshot projections, audit
  services/            Admin CRUD: auctions, teams, enrollment, players (+import/export), users, audience links, media, reports
  http/                Express app, middleware (session, CSRF, origin), routes (auth, admin, captain, public, media)
  realtime/            Socket.IO server (io.ts), outbox publisher, in-process bus for revocations
  auth/                Argon2id passwords, DB sessions, reset tokens, throttling
  storage/             MediaStorage interface + LocalStorage
  generated/prisma/    Prisma client (generated, gitignored)
src/client/            React 19 + Vite 8 + Tailwind 4 (admin, captain, audience/projector)
prisma/                schema.prisma + migrations (with hand-written constraints)
scripts/               dev orchestrator, local DB, seeds, create-admin, audio generator, load test, backup/restore/deploy
tests/unit, tests/integration   Vitest; integration tests use a real PostgreSQL
e2e/                   Playwright browser acceptance flow
```

## Data model

| Model | Purpose |
|---|---|
| `Auction` | One event. Rules (base price, increments/bands, timer, anti-snipe, squad limits, reservation), cosmetic `theme`/`display`/`audio` JSON, live pointers (`activeAppearanceId`, `onDeckAppearanceId`, `lastResultAppearanceId`), monotonic `version`, `rostersVersion`, recovery flags |
| `Team` | Per auction. Cached `initialBudget`, `budgetTotal`, `spent`, `squadCount` (reconciled against the ledger), optional squad limit overrides, captain (`captainUserId`, unique per auction) |
| `Player` | Master employee record (employee ID, private email/notes, availability, default base price) |
| `Enrollment` | Player ↔ auction link with per-event status (PENDING/ACTIVE/SOLD/UNSOLD/UNAVAILABLE/WITHDRAWN) and base price override |
| `Appearance` | One time a player is put up for bidding (a lot). Snapshot of player details (frozen when bidding starts), queue position, round, live state (`deadlineAt`, `remainingMs`, `deadlineVersion`, `version`, leader, highest amount). Unsold history survives new rounds |
| `Round` | Round 1 created with the auction; later rounds created from unsold players |
| `Bid` | Accepted bids only (`sequence`, unique `(appearanceId, amount)`) |
| `Sale`, `RosterEntry` | Result of a settled lot; roster entry released on correction |
| `LedgerEntry` | ALLOCATION / ADJUSTMENT / PURCHASE / REVERSAL with `balanceAfter` |
| `Correction` | Sale reversal record (reason, optional requeue) |
| `AuctionEvent` | Transactional outbox: one row per committed auction version |
| `Job` | DB-backed jobs (`SETTLE_LOT`, `AUTO_ADVANCE`) with status, attempts, `dedupeKey` |
| `ServiceInstance` | Heartbeats/recovery markers for API and worker |
| `IdempotencyRecord` | Command outcome bound to actor + key + action + payload hash |
| `AudienceLink`, `AudienceSession` | Hashed audience tokens (+ encrypted copy) and cookie sessions |
| `AuditLog` | Actor, action, reason, sanitized before/after |
| `MediaAsset`, `AudioSlotConfig` | Re-encoded images / validated audio; per-auction sound slot settings |
| `Session`, `PasswordResetToken`, `LoginThrottle`, `ImportBatch`, `AppSettings`, `TeamTemplate`, `User` | Auth, import previews, app-wide settings |

### Hand-written database constraints

`prisma/migrations/*_init/migration.sql` ends with constraints Prisma cannot express. They are the database boundary for correctness:

- `Appearance_one_active_per_auction` — at most one LIVE/PAUSED lot per auction (partial unique).
- `Appearance_one_open_per_enrollment` — at most one queued/live/paused appearance per enrollment.
- `Sale_one_active_per_player`, `RosterEntry_one_active_per_player` — no duplicate active ownership.
- `LedgerEntry_one_purchase_per_sale`, `LedgerEntry_one_reversal_per_sale` — one debit / one refund per sale.
- CHECKs: non-negative team balance/spent/squad, positive bid and sale amounts, ledger sign rules, LIVE needs a deadline / PAUSED needs a remaining duration, auction rule sanity.
- Extra foreign keys for history tables not modelled as Prisma relations.

> **Warning:** `prisma migrate dev` diffs only what is in `schema.prisma`. Review every generated migration and make sure it does not drop these indexes, checks or foreign keys. `tests/integration/reports-imports.test.ts` ("database constraints") fails if any are missing.

## Command path (single authoritative path)

All bids and lifecycle actions — from HTTP (`POST /api/admin/auctions/:id/commands`, `POST /api/captain/auctions/:id/bids`) or Socket.IO (`command` event) — call `executeCommand` in `src/server/domain/commands.ts`:

1. Validate the envelope `{ idempotencyKey, auctionId, expectedVersion?, command }` (Zod). Role check: BID → captain; everything else → admin.
2. Idempotency: look up `(actorKey, key)`. Same action + payload hash → return the stored outcome (`replayed: true`); different payload → `IDEMPOTENCY_MISMATCH`. Both accepted and rejected outcomes are stored, so a retry after a lost acknowledgement returns the original answer.
3. `withAuctionTx` (`src/server/domain/tx.ts`): READ COMMITTED transaction with `lock_timeout`, locking in a fixed order **Auction row → Appearance row → Team rows (sorted by id)**. Every writer of auction/lot/team/ledger state goes through it. Transient errors (deadlock, serialization, lock timeout) are retried with the same intent.
4. Re-read state after locks; the deadline decision uses `clock_timestamp()` evaluated after the locks (`dbNow`). Team membership is derived from the session user, never from a submitted team id.
5. Compute the exact legal next amount with `src/shared/rules.ts`; reject stale amount, stale lot version, wrong lot, paused/recovery, expired, leading team, full squad, insufficient funds, unavailable player.
6. Persist, then `emitEvent`: increment `Auction.version`, insert the `AuctionEvent` outbox row and `pg_notify('auction_outbox')` — all in the same transaction. Notifications are delivered only after commit.

Two concurrent equal bids serialize on the auction lock; the second sees the new lot version and is rejected (`STALE_VERSION`). `Bid (appearanceId, amount)` is unique as a backstop.

## Settlement and jobs

- Starting a lot, anti-sniping, add-time and resume each increment `Appearance.deadlineVersion` and schedule a `SETTLE_LOT` job whose `dedupeKey` includes that version.
- The worker claims due jobs with `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`, reclaims jobs stuck in RUNNING, retries failures with backoff, and records DONE/SKIPPED/FAILED.
- A job for an older `deadlineVersion` (after extension, pause or player change) is SKIPPED — it can never close an extended lot.
- `settleLot` (`src/server/domain/lots.ts`) is the single settlement body for timer expiry and manual close. It is idempotent: a lot that is no longer LIVE/PAUSED is left untouched. With a leader it creates one Sale, one RosterEntry, one PURCHASE ledger entry and updates the team cache; without bids it marks UNSOLD.
- `ensureOverdueJobs` sweeps every second so every overdue LIVE lot has a job.
- Auto-advance (`AUTO_ADVANCE` job) starts the next queued player after the result display time, only if nothing changed meanwhile.

## State machines

Event: `DRAFT → READY → LIVE ⇄ PAUSED → COMPLETED → ARCHIVED` (READY → DRAFT allowed; DRAFT/READY/COMPLETED → ARCHIVED).

Lot (appearance): `QUEUED → LIVE ⇄ PAUSED → SOLD | UNSOLD | CANCELLED`, and `SOLD → REVERSED` via correction.

Pause interaction: there is one pause concept. Pausing the event freezes the active lot (`remainingMs` persisted, `deadlineAt` cleared, `deadlineVersion` bumped). A lot is PAUSED only while the event is PAUSED. Resume creates a fresh deadline from `remainingMs` (minimum 1 s; after a recovery pause at least `RECOVERY_MIN_RESUME_SEC`, default 10 s). Ending the event requires settling or cancelling the active lot first. Financial rule changes are allowed only in DRAFT/READY/PAUSED and are validated against the active lot and existing squads.

## Recovery barrier

See the header of `src/server/domain/recovery.ts`:

1. On startup each process registers a `ServiceInstance` under a global advisory lock. If an earlier instance of the same service is still STARTING/RUNNING it crashed: every LIVE auction is recovery-paused (lot frozen, leader preserved) **before** the API accepts requests or the worker processes deadlines.
2. A graceful stop also recovery-pauses LIVE auctions.
3. Each process watches the other's heartbeat (`HEARTBEAT_MS`, stale after `HEARTBEAT_STALE_MS`); a stale peer recovery-pauses LIVE auctions.
4. The worker settles a due lot only if the API heartbeat was fresh at the deadline, so nobody is sold while captains could not bid.
5. Only an admin clears a recovery pause (resume or settle) after reviewing the recovery banner.

## Realtime

- Handshake auth from cookies: user session (admin/captain) or per-auction audience session. Origin is validated before upgrade.
- Subscription: the client emits `subscribe`; the server **joins the room first, then reads the snapshot** and acknowledges it. Anything committed later is broadcast to the socket; overlap is harmless.
- The outbox publisher (`src/server/realtime/publisher.ts`) wakes on `LISTEN auction_outbox` and polls every 500 ms. For each auction batch it builds one role-specific snapshot per non-empty room (public, captain, admin) and emits `auction:event` messages `{eventId, version, type, data, createdAt, snapshot}` in id order, then marks rows published. Re-emission after a crash is harmless.
- Client (`src/shared/sync.ts`): state only moves forward by version; older snapshots never overwrite newer ones; every message carries a full snapshot so gaps cannot leave stale state. Clients resync on reconnect, every 20 s and on tab focus. Effects (sounds/celebrations) fire only for fresh (< 6 s), unseen events newer than the last applied version — initial snapshots and replays are silent.
- Rosters are fetched over HTTP when `rostersVersion` changes.
- Countdown: `remainingMs` computed by the database at snapshot time, advanced locally with `performance.now()` minus half the measured RTT. The database still decides bid acceptance.
- Bidding is disabled unless connected and synced; nothing is queued offline. A lost ack is retried once with the same idempotency key.

## Projections (allowlists)

`src/server/domain/snapshot.ts` builds explicit shapes:

- **public**: only fields enabled in the event display settings (department, profile, budgets, recent bids, up-next, captain names, sales ticker, rosters). Never employee IDs, emails, private notes, credentials or audit data. Event `data` is filtered through an allowlist too.
- **captain**: public fields plus all budgets and rosters; no admin-only data.
- **admin**: everything for the live console (queue with employee IDs, lot bids with captain names, connections, sales, recovery details).

## Security model

- Passwords: Argon2id (19 MiB, t=2). Temporary passwords force a change; admin-issued reset links (24 h, single use) need no email.
- Sessions: random 256-bit token in an HttpOnly cookie (`__Host-tsa_session` when secure); only its SHA-256 is stored. Absolute and idle expiry; revocation on password change/reset/deactivation.
- CSRF: per-session token in `X-CSRF-Token` for cookie-authenticated mutations, plus Origin/Referer checks; SameSite=Lax cookies.
- Socket origin validation; strict CORS in production (same origin); Helmet CSP, `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`.
- Throttling: DB-backed login throttle per username and per IP (5 failures / 15 min); same for audience PIN; express-rate-limit on login/access endpoints.
- Revocation: in-process bus disconnects affected sockets immediately (captain removed, sessions revoked, audience link rotated/PIN changed); a 30 s sweep re-validates every socket.
- Media: served only through `/media/:id` with access checks (admin; captain of a referencing auction; audience session of a referencing auction); same 404 for missing and forbidden. Uploads validated by magic bytes, size and dimensions; images re-encoded to WebP with metadata stripped; generated storage names; no SVG; no server-side URL fetching.
- Audience tokens: 256-bit, looked up by SHA-256; an AES-256-GCM copy (key `APP_ENCRYPTION_KEY`) lets admins re-copy the link/QR. Rotation/revocation drops sessions and sockets.
- Logs: pino with redaction of cookies, auth/CSRF headers, password/token fields and `/live/<token>`, `/reset/<token>` paths; audit before/after snapshots are sanitized.

## Audio

`src/client/lib/audio.ts` (Web Audio). Each device must press "Enable sound" (AudioContext resumed inside the gesture). The projector is the main audio device; phones and the admin console start muted (per-device preference in localStorage — the only thing stored there). Slots: intro music loop, player intro sting, accepted-bid slap, SOLD gavel+cheer, UNSOLD sting, final-5-seconds tick, UI click. Music ducks under stings, overlapping effects are capped, `stopAll()` silences everything. The bid slap plays only on the committed `BID_ACCEPTED` event, never on click. Built-in sounds are original, generated by `scripts/generate-audio.ts`.

**Limitation:** background music is started per device and is not sample-synchronised across devices; play shared music from the projector only.

## Storage

`src/server/storage/storage.ts` defines `MediaStorage` (`put`, `read`, `stream`, `exists`, `remove`, `describe`). `LocalStorage` writes under `UPLOAD_DIR` (a Docker volume in production, included in backups). To add S3, implement `MediaStorage` with the AWS SDK (keys are already generated, path-safe names like `images/<uuid>.webp`), and return it from `getStorage()`; nothing else touches the filesystem.
