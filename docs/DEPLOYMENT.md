# Deployment runbook (Ubuntu LTS on AWS EC2)

For the engineer deploying Techsara Auction Arena. Files involved: `Dockerfile`, `docker-compose.yml`, `deploy/Caddyfile`, `.env.example`, `scripts/backup.sh`, `scripts/restore.sh`, `scripts/deploy.sh`.

> **Not yet executed:** these deployment files were written in a development environment without Docker, so `docker build`, Compose, Caddy and the backup/restore scripts have **not** been run. Validate the first deployment on a staging host (including a backup → restore drill) before the event.

## 1. Architecture on the host

```
Internet ──443/80──▶ caddy ──▶ api:3000 (HTTP + Socket.IO + built client)
                                 │
                  worker ────────┤
                                 ▼
                              db:5432 (PostgreSQL 18, internal network only)
volumes: pgdata, uploads, caddy_data, caddy_config
```

- One image (`techsara-auction:<version>`) runs `migrate` (one-shot), `api` and `worker`.
- Only `caddy` publishes ports (80, 443, 443/udp). PostgreSQL and the API are never published on the host.
- One EC2 instance is a **single point of failure**. No high availability is claimed; backups and a practised restore are the recovery plan.

## 2. AWS prerequisites

| Item | Recommendation |
|---|---|
| Instance | x86, ~2 vCPU / 4 GB RAM (t3.medium class) as a **starting hypothesis**. Validate with the load test (section 9) and resize if needed |
| OS | Ubuntu Server LTS |
| Disk | EBS **gp3**, e.g. 30–50 GB, holding Docker data (database, uploads) and local backups. Enable EBS snapshots if your policy allows |
| Address | Allocate an **Elastic IP** so the DNS record survives stop/start |
| DNS | `A` record `auction.yourcompany.com → Elastic IP` (must resolve before first start so Caddy can get a certificate) |
| Security group | Inbound **80/tcp, 443/tcp, 443/udp** from where users connect. **SSH 22 only from the admin IP**, or no SSH at all and use **SSM Session Manager**. Never open 5432 or 3000 |
| IAM role (optional) | Only if you want off-host backups to S3 (section 7) |

HTTPS: Caddy obtains a Let's Encrypt certificate automatically. This needs port **80 and 443 reachable from the internet** for the HTTP-01 challenge (or switch Caddy to DNS-01).

## 3. Install Docker

```bash
sudo apt-get update && sudo apt-get install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker $USER   # log out and back in
```

## 4. First setup

```bash
sudo mkdir -p /opt/techsara-auction && sudo chown $USER /opt/techsara-auction
git clone <repository-url> /opt/techsara-auction
cd /opt/techsara-auction
git checkout <release-tag>
cp .env.example .env
chmod 600 .env
```

Edit `.env`:

| Variable | Value |
|---|---|
| `DOMAIN` | `auction.yourcompany.com` |
| `ACME_EMAIL` | optional contact for certificate notices |
| `POSTGRES_PASSWORD` | long random value, e.g. `openssl rand -base64 30 \| tr -d '/+='` |
| `APP_ENCRYPTION_KEY` | `openssl rand -hex 32`. Store it with your secrets (not only on the server). Changing it means audience links must be rotated |
| `APP_VERSION` | set automatically by `deploy.sh`; `latest` is fine for the first manual start |

The app refuses to start in production if `APP_BASE_URL` is not https, `APP_ENCRYPTION_KEY` is missing or `COOKIE_SECURE` is false (Compose sets these from `DOMAIN`).

**Email.** SMTP for captain login emails is configured by the admin in **Settings → Email** (stored in the database; the password is encrypted with `APP_ENCRYPTION_KEY`, so keep that key stable or the admin must re-enter the SMTP password). The server needs outbound access to the mail server (for Google Workspace: `smtp.gmail.com` on port 587). AWS blocks port 25 by default; 587 and 465 are open. `MAIL_TRANSPORT` must stay unset or `smtp` in production (`log` is for tests only and is refused). The links in emails use `APP_BASE_URL`.

Build, migrate and start:

```bash
docker compose build
docker compose run --rm migrate      # prisma migrate deploy + base settings (never resets data)
docker compose up -d
docker compose ps                     # api/worker healthy, caddy up
```

Create the first administrator. **The login is fixed to `admin@techsarasolutions.com`** — it is set by the organisation and cannot be chosen during deployment. The CLI only asks for the password (interactive, not echoed):

```bash
docker compose run --rm api node dist/server/create-admin.js
```

Alternative: set a temporary `INITIAL_ADMIN_PASSWORD` in `.env` before the first `migrate`; it creates `admin@techsarasolutions.com` only when no admin exists and forces a password change at first sign-in. Remove the value afterwards. (`INITIAL_ADMIN_USERNAME` is no longer supported and is ignored.)

Lost the admin password? Run `docker compose run --rm api node dist/server/create-admin.js --reset-password` (sets a new password and signs out all its sessions). HR can then hand the account over; extra administrators are added from **Settings → Administrators**.

Open `https://auction.yourcompany.com`, sign in, change the password. **No demo data exists in production** (the demo seed refuses to run with `NODE_ENV=production`).

## 5. Upgrades

Pause any live auction first (restarting services recovery-pauses it anyway).

```bash
cd /opt/techsara-auction
./scripts/deploy.sh v1.2.0
```

`deploy.sh` takes a pre-deploy backup (when the database is running), checks out the ref, builds the image tagged with `git describe`, runs `migrate`, restarts `api worker caddy` and waits for `/api/ready`. It records the previous ref in `.deploy/previous-ref`.

## 6. Rollback

```bash
./scripts/deploy.sh --rollback
```

This redeploys the **code** of the previous ref and **skips migrations**. Database migrations are **forward-only**: a rollback never undoes a schema change. If the older code is incompatible with the migrated schema, restore the pre-deploy backup (section 8). The scripts never run `prisma migrate reset` or other destructive commands.

## 7. Backups

`scripts/backup.sh` writes `$BACKUP_DIR/<UTC timestamp>/` containing `db.dump` (`pg_dump -Fc`), `uploads.tgz` (all photos/logos/audio), `meta.txt` and `SHA256SUMS`, then deletes folders older than `BACKUP_RETENTION_DAYS` (default 14).

```bash
sudo mkdir -p /var/backups/techsara-auction && sudo chown $USER /var/backups/techsara-auction
./scripts/backup.sh
```

Schedule it (crontab of the deploy user):

```
15 */6 * * * cd /opt/techsara-auction && ./scripts/backup.sh >> /var/log/techsara-auction-backup.log 2>&1
```

Also run it manually right before and right after the event.

**Optional off-host copy to S3:** install the AWS CLI on the host, attach an instance IAM role, and set `BACKUP_S3_URI=s3://your-bucket/techsara-auction`. Example least-privilege policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:PutObject"], "Resource": "arn:aws:s3:::your-bucket/techsara-auction/*" },
    { "Effect": "Allow", "Action": ["s3:ListBucket"], "Resource": "arn:aws:s3:::your-bucket", "Condition": { "StringLike": { "s3:prefix": ["techsara-auction/*"] } } }
  ]
}
```

Use bucket versioning/lifecycle rules for retention. S3 is never required for the app itself.

## 8. Restore (practise this)

```bash
./scripts/restore.sh /var/backups/techsara-auction/20261201T101500Z
```

It verifies checksums, asks you to type `RESTORE`, stops `api`/`worker`, recreates the database, runs `pg_restore`, replaces the uploads volume, runs `migrate` and restarts the services. Any auction that was LIVE in the backup comes back **recovery-paused**; review it in Live Control before resuming.

Restore drill on a clean server: install Docker, clone the same tag, create `.env` (same `APP_ENCRYPTION_KEY` if existing audience links should keep working), `docker compose build`, `docker compose up -d db`, copy the backup folder over, run `restore.sh`, then check Reports → Team budget summary shows "Reconciles" and player photos/sounds load.

## 9. Capacity check

From a workstation with Node 24 and a clone of the repository (do not point it at a real event; it creates its own test event, captains and players):

```bash
ADMIN_USER=<admin> ADMIN_PASSWORD=<password> npm run load-test -- --base https://auction.yourcompany.com --spectators 300 --captains 12 --duration 60
```

The production server requires an `Origin` header on sockets; the script sends one. Compare the reported p95 bid-ack and broadcast latencies with your expectations and resize the instance if needed. Remove the load-test event/users afterwards (archive the event, deactivate the users).

## 10. Office / VPN-only access (optional)

The audience link is a **bearer capability**: anyone it is forwarded to can watch. It is not network-restricted unless the whole site is. To restrict the site, uncomment the `@outside not remote_ip …` block in `deploy/Caddyfile`, list your office/VPN egress ranges and `docker compose restart caddy`. Keep port 80 reachable for certificate renewal (HTTP-01), or switch to a DNS-01 challenge. Alternatively restrict the security group, with the same ACME caveat.

## 11. Proxy and WebSocket notes

- Caddy proxies WebSocket upgrades automatically; `flush_interval -1` streams responses. Socket.IO falls back to HTTP long-polling if WebSockets are blocked (e.g. by a corporate proxy) — it works through the same route.
- The app trusts one proxy hop (`TRUST_PROXY=1`) so rate limits and logs see the real client IP.
- Caddy access logs redact `/live/<token>` and `/reset/<token>` and drop cookie/auth headers.

## 12. Operations

| Task | Command / place |
|---|---|
| Logs | `docker compose logs -f --tail=200 api worker caddy` (JSON, request IDs, secrets redacted) |
| Liveness | `GET /api/health` |
| Readiness (DB + migrations) | `GET /api/ready` (used by the image HEALTHCHECK and `deploy.sh`) |
| Worker health | container healthcheck (`worker-healthcheck.js`, heartbeat file) |
| App status | Admin → Settings → System status, and Overview → System health (DB latency, API/worker heartbeats, unpublished events, overdue/failed jobs, instances) |
| Restart | `docker compose restart api worker` (live auctions are recovery-paused; resume from Live Control) |
| Disk | `df -h`, `docker system df`; prune old images with `docker image prune` |

Resource and log limits are set in `docker-compose.yml` (json-file logs 10 MB × 5; memory limits per service). Adjust them if you change instance size.

## 13. Pre-event checklist (deployment side)

- [ ] DNS resolves, HTTPS certificate valid, `/api/ready` returns ready.
- [ ] Backup taken and a restore drill done on staging.
- [ ] Load test run against staging or the real host before the event.
- [ ] Security group: only 80/443 public; SSH restricted or SSM only.
- [ ] `.env` secrets stored safely; `INITIAL_ADMIN_PASSWORD` removed.
- [ ] Admin can sign in; organisers have the admin quick-start guide (`docs/ADMIN_GUIDE.md`).
