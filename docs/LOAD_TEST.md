# Load test

The validation target for an office event of about 250 employees is **300 simultaneous viewers plus 12 captain connections**. This is a target for testing, not a capacity guarantee.

## How to run

```bash
# against a running server (e.g. `npx tsx scripts/e2e-server.ts` or `npm run dev` on :5173/:3000)
npm run load-test -- --base http://localhost:4173 --spectators 300 --captains 12 --duration 60
```

| Option | Default | Meaning |
|---|---|---|
| `--base` | `http://localhost:4173` | Server origin |
| `--spectators` | `300` | Audience WebSocket connections |
| `--captains` | `12` | Captain accounts / teams that bid |
| `--duration` | `60` | Seconds of active bidding |
| `--reconnect-every` | `5` | Seconds between reconnect waves |
| `--reconnect-count` | 3% of spectators | Spectators dropped and reconnected per wave |

- The script **provisions its own event** through the admin API: captains, teams, 40 players, activation and start. It needs an admin account, set with the `ADMIN_USER` / `ADMIN_PASSWORD` environment variables (default: the development demo admin).
- **Never point it at a production event.** It creates accounts and an auction, then ends that auction.
- Results are written to `load-test-results/load-<timestamp>.json`.

## What it does

- **300 spectators** connect over WebSocket. They share one audience session, subscribe with the snapshot handshake, and count every broadcast event. They also check that the snapshot version never goes backwards.
- **12 captains** each own a team and bid with **real contention**. Every ~120 ms, each captain has a 35% chance of bidding the exact next amount from its latest snapshot (and only when it is not already leading). Rejections are expected and counted.
- **Snapshot requests:** about 2% of spectators request a fresh snapshot each second.
- **Reconnects:** about 3% of spectators are dropped and reconnected every 5 seconds.
- **The admin** starts each lot over HTTP and closes it after 12–19 accepted bids, using the optimistic lot version.
- **At the end**, the script settles the last lot, completes the event, and checks that the **budget ledger reconciles**.

Two latencies are measured:

- **Bid ack latency:** the captain sends a bid, and the server acknowledges (accepted or rejected).
- **Broadcast fan-out latency:** the captain sends a bid, and a spectator receives the matching `BID_ACCEPTED` event.

## Measured result (2026-11-27)

| Item | Value |
|---|---|
| Target | Local development server (`NODE_ENV=development`) |
| Machine | One Windows 11 laptop: 13th Gen Intel Core i5-13420H, 12 logical cores, 16 GB RAM, Node v24.15.0 |
| Co-located | API, worker, PostgreSQL 18 and the load generator, all on the same machine |
| Settings | 300 spectators, 12 captains, 60 s, 9 reconnects every 5 s |

| Counter | Result |
|---|---|
| Spectators connected | 300 in 1,135 ms |
| Connect failures | 0 |
| Spectator events received | 126,894 |
| Snapshot requests / errors | 354 / 0 |
| Reconnects | 108 |
| Bids sent / accepted | 1,552 / 378 |
| Rejections | `STALE_VERSION` 1,101 · `WRONG_LOT` 73 |
| Bid transport errors | 0 |
| Lots sold | 21 |
| Snapshot version regressions | 0 |
| Ledger reconciles | true |

The rejections are expected under contention. When several captains bid the same price at the same moment, exactly one is accepted and the rest are rejected as stale. That is the guarantee of one winner per price.

| Latency (ms) | p50 | p95 | p99 | max | n |
|---|---|---|---|---|---|
| Bid acknowledgement | 51.7 | 132.7 | 174.8 | 243.3 | 1,552 |
| Broadcast fan-out | 58.3 | 105.4 | 148.5 | 199.5 | 113,394 |

Raw output: `load-test-results/load-2026-11-27T19-14-22-882Z.json`.

## Limitations

- Everything ran on a **single machine** over **loopback**. There was no Wi-Fi or Internet latency, and the load generator competed with the server for CPU.
- This is **not the production EC2 instance size**. Repeat the test on the target instance (and ideally from another machine) before the event, then adjust the instance size if needed.
- These numbers validate the design under the target load. They are **not a capacity guarantee**.
