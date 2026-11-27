# Implementation checklist

Status legend: [x] done and verified by a check that ran · [~] implemented, verification pending · [ ] not started

## Core
- [x] Prisma schema, migration, partial unique indexes and CHECK constraints
- [x] Authoritative command path (idempotency, auction-row lock, DB clock)
- [x] Bidding, anti-sniping, pause/resume/add-time, settlement, cancel, unsold, rounds
- [x] Sale correction (reverse + optional requeue)
- [x] DB-backed job worker logic (claim/skip-locked/retry, stale deadline no-op)
- [~] Recovery barrier + heartbeats (logic written; tests pending)
- [x] Engine integration tests (criteria 1–9, 13) passing on real PostgreSQL

## Server
- [ ] HTTP API (auth, admin CRUD, captain, public, media, reports, status)
- [ ] Socket.IO (auth, rooms, snapshot handshake, commands, revocation)
- [ ] Outbox publisher (LISTEN/NOTIFY + polling)
- [ ] Worker process entry
- [ ] Players: CRUD, import (CSV/XLSX preview/commit), export, photos
- [ ] Media storage abstraction, image re-encode, audio validation
- [ ] Reports/exports with formula escaping; print view
- [ ] Audit log API, status page

## Client
- [ ] Design system, layout, auth pages
- [ ] Admin: Overview, Auctions, Players, Teams, Captains, Live Control, Audience Display, Sound Studio, Reports, Audit Log, Settings
- [ ] Captain app
- [ ] Audience/projector
- [ ] Audio engine (unlock, mute, ducking, dedupe)

## Assets, ops, docs
- [ ] Original synthesized audio + generator
- [ ] Demo seed / production seed / create-admin CLI
- [ ] Dockerfile, compose, Caddy, backup/restore, deploy scripts
- [ ] Docs: README, architecture, rules, operations/runbook, quick-start, rehearsal checklist
- [ ] E2E (Playwright), load test
- [ ] CLAUDE.md
