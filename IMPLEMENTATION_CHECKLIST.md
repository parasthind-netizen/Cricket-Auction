# Implementation checklist

Legend: **[x]** done and verified by a check that ran · **[~]** implemented, not executed in this environment · **[ ]** not done

## Core engine
- [x] Prisma schema, init migration, partial unique indexes, CHECK constraints (constraint test)
- [x] Single command path with idempotency (actor + action + payload hash), auction-row lock, DB clock after locks
- [x] Bids: base price first, fixed/band increments, exact next amount only, leader/full squad/funds/paused/expired rejections
- [x] Anti-sniping with persisted deadline; stale timeout jobs are no-ops (deadlineVersion)
- [x] Pause/resume/add-time with frozen remaining duration
- [x] Idempotent settlement (sale + roster + ledger debit), unsold, cancel with reason, mark-unsold (also over bids, as an audited override)
- [x] Rounds from unsold players, appearance history preserved
- [x] Sale correction (pause required, refund once, optional requeue, audit)
- [x] Budget adjustments with reasons; cannot go negative or invalidate a leading bid
- [x] DB-backed worker (SKIP LOCKED claiming, retries, overdue sweeper), auto-advance
- [x] Recovery barrier: heartbeats, unclean API/worker restart → recovery pause, worker waits for API heartbeat, admin resume
- [x] Event isolation; DB prevents two active lots

## Server
- [x] Auth: Argon2id, DB sessions (hashed tokens, idle + absolute expiry), throttling, logout, password change, forced change for temporary credentials, admin reset links
- [x] Captains passwordless: 6-digit emailed sign-in codes (HMAC-stored, 10 min, one use, 5 tries, resend limits; no account enumeration) and admin one-time sign-in links; captain password sign-in refused (integration + browser tests)
- [x] Email (SMTP) settings with encrypted password, test email, captain invites
- [x] CSRF header + origin checks, security headers (CSP, HSTS in prod), request IDs, structured logs with token/cookie redaction
- [x] Admin API: settings, users/captains, players (CRUD, archive, photos with re-encode), CSV/XLSX import preview → atomic commit, export, teams, templates, enrollments, audience link/QR/PIN/rotate/revoke, Sound Studio, reports, audit, status
- [x] Captain and public (audience) APIs with allowlisted projections; access-controlled media
- [x] Socket.IO: cookie auth, origin validation, join-then-snapshot handshake, command path, prompt revocation (captain removal, session revoke, link rotation) + 30 s sweep
- [x] Durable outbox publisher (LISTEN/NOTIFY + polling), duplicate-tolerant clients
- [x] Reports reconcile with roster/ledger; formula-injection neutralised; print view

## Client
- [x] Admin: Overview, Auctions, Players, Teams, Captains, Live Control, Audience Display, Sound Studio, Reports, Audit Log, Settings
- [x] Captain mobile app (exact-amount bid button, disabled reasons, in-flight guard, squad/teams/results tabs)
- [x] Audience / projector (1920×1080 and phones), fullscreen, SOLD/UNSOLD/paused/waiting/offline/completed screens, final squads
- [x] Audio engine: per-device unlock, mute/volume, ducking, overlap cap, stop-all, dedupe; accepted-bid slap and SOLD only after server events (browser test)
- [x] Original synthesised sound set + generator + licence note
- [x] Results reveal after the event: admin steps through awards, teams from last to #1 and final standings on every live screen; public gets only the current slide (integration + browser tests)
- [x] Projector layout keeps every team budget visible on display-scaled screens (browser layout checks at 1024–1920 widths)

## Quality
- [x] Lint (ESLint 10 + typescript-eslint), typecheck (TS 6), production build
- [x] Integration tests on real PostgreSQL 18 (acceptance criteria 1–15, 17)
- [x] Playwright flow: admin + two captains (one mobile) + projector 1920×1080; pause/resume, timer settle, roster/budget, CSV export, sound checks
- [x] Playwright real-time check: each admin/captain action timed from the click to the projector and phone screens (~100–250 ms locally); results reveal across projector, phone and captain
- [x] Load test run: 300 spectators + 12 captains, 60 s (see docs/LOAD_TEST.md)
- [~] Backup/restore test (criterion 18) written (`tests/integration/backup-restore.test.ts`); skipped locally because PostgreSQL client tools (pg_dump/pg_restore) were not available. Run with `PG_BIN=<path to PG 18 bin> npm test`.

## Deployment (handled by the deployment engineer)
- [~] Dockerfile, docker-compose.yml, Caddyfile, .env.example, backup/restore/deploy scripts (bash syntax-checked; Docker not available in the dev environment, so never built or run here)
- [~] EC2 runbook: docs/DEPLOYMENT.md

## Docs
- [x] CLAUDE.md, README.md, docs/ADMIN_GUIDE.md (quick start + rehearsal checklist), docs/AUCTION_RULES.md, docs/ARCHITECTURE.md, docs/DEPLOYMENT.md, docs/LOAD_TEST.md
