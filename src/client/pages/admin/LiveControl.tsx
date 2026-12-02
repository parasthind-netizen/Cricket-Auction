import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, ArrowDown, ArrowUp, Ban, ChevronsRight, Clock, Copy, ExternalLink, Gavel, Music2, Pause, Play, Plus, RotateCcw, Shuffle, SkipForward, Square, Users } from 'lucide-react';
import { RecordBidPanel } from './RecordBidPanel';
import { RevealPanel } from './RevealPanel';
import { MarkSoldButton } from './MarkSoldButton';
import { isRevealHighlight } from '@shared/sync';
import type { AnyCommand } from '@shared/schemas';
import type { AdminSnapshot } from '@shared/types';
import { ROLE_LABELS } from '@shared/types';
import { formatDateTime } from '@shared/format';
import { api, errorMessage } from '../../lib/api';
import { newKey } from '../../lib/keys';
import { useCountdown, useLiveAuction, useStartCountdown } from '../../lib/live';
import { playEffect, useAudioSync } from '../../lib/effects';
import type { EnrollmentRow } from '../../lib/admin-types';
import { Avatar, ConnectionPill, Countdown, moneyOf, PlayerCard, ResultBanner, SoundControls, TeamChip } from '../../components/live-widgets';
import { ProjectorView, ScaledPreview } from '../../components/projector';
import { Badge, Bump, Button, Card, CardHeader, ConfirmButton, EmptyState, Input, LoadingBlock, PageHeader, Select, StatusBadge, Toggle } from '../../components/ui';
import { RequireAuction } from './AdminApp';

export default function LiveControlPage() {
  return <RequireAuction>{(id) => <LiveConsole auctionId={id} />}</RequireAuction>;
}

function LiveConsole({ auctionId }: { auctionId: string }) {
  const [celebrate, setCelebrate] = useState<string | null>(null);
  const live = useLiveAuction<AdminSnapshot>(auctionId, 'admin', {
    onEffect: (e, snap) => {
      playEffect(e);
      if (e.kind === 'SOLD') {
        setCelebrate(String(e.data.appearanceId));
        const team = snap.teams.find((t) => t.id === e.data.teamId);
        toast.success(`SOLD: ${String(e.data.playerName)} to ${team?.name ?? 'team'} for ${moneyOf(snap)(Number(e.data.amount))}`);
      }
      if (e.kind === 'UNSOLD') toast(`${String(e.data.playerName)} unsold`);
      if (e.kind === 'REVEAL' && isRevealHighlight(e.data)) setCelebrate(`reveal:${String(e.data.step)}`);
    },
  });
  const s = live.snapshot;
  useAudioSync(s);
  const remaining = useCountdown(s?.lot, live.receivedAt, live.rtt);
  const startCountdown = useStartCountdown(s?.auction.countdownMs, live.receivedAt, live.rtt);
  const [countdownSec, setCountdownSec] = useState(10);

  const run = async (command: AnyCommand, ok: string, opts: { idempotencyKey?: string } = {}) => {
    try {
      const r = await live.command(command, opts);
      if (r.ok) toast.success(ok);
      else toast.error(r.error?.message ?? 'Rejected');
      return r.ok;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    }
  };

  if (!s) {
    return (
      <>
        <PageHeader title="Live Control" actions={<ConnectionPill conn={live.conn} synced={live.synced} />} />
        {live.conn === 'error' ? <EmptyState title="Cannot connect">{live.error}</EmptyState> : <LoadingBlock label="Connecting to the auction…" />}
      </>
    );
  }
  const money = moneyOf(s);
  const status = s.auction.status;
  const lot = s.lot;
  const leader = s.teams.find((t) => t.id === lot?.leadingTeamId);
  const canControl = live.conn === 'live' && live.synced;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Live Control"
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            {s.auction.name} <StatusBadge status={status} /> Round {s.auction.currentRound} · v{s.version} · {s.progress.sold} sold · {s.progress.unsold} unsold · {s.progress.pending} pending
          </span>
        }
        actions={
          <>
            <ConnectionPill conn={live.conn} synced={live.synced} />
            <SoundControls compact />
          </>
        }
      />

      {s.auction.recoveryRequired && (
        <div role="alert" className="rounded-2xl border border-amber-400/50 bg-amber-500/10 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 size-6 shrink-0 text-amber-300" />
            <div className="flex-1">
              <h2 className="text-lg font-bold text-amber-100">Recovery review required</h2>
              <p className="text-sm text-amber-100/90">{s.recoveryReason} {s.recoveryAt && `(${formatDateTime(s.recoveryAt, s.auction.timezone)})`}</p>
              {lot ? (
                <p className="mt-1 text-sm text-amber-100/90">
                  Frozen lot: <strong>{lot.playerName}</strong> — {lot.highestAmount !== null ? <>leader <strong>{leader?.name}</strong> at <strong>{money(lot.highestAmount)}</strong></> : 'no bids yet'}, {Math.ceil((lot.remainingMs ?? 0) / 1000)}s were left. No sale was made automatically. Resume (at least the recovery minimum of time is given) or settle.
                </p>
              ) : (
                <p className="mt-1 text-sm text-amber-100/90">No player was up for bidding. Resume when ready.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Event controls */}
      <Card>
        <div className="flex flex-wrap items-center gap-2 p-4">
          {status === 'READY' && (
            <>
              <label className="flex items-center gap-2 text-sm text-slate-300">
                Countdown
                <Select aria-label="Start countdown" className="h-9 w-24" value={countdownSec} onChange={(e) => setCountdownSec(Number(e.target.value))} disabled={!canControl}>
                  {[0, 5, 10, 15, 20, 30, 60].map((v) => (
                    <option key={v} value={v}>
                      {v === 0 ? 'Off' : `${v} s`}
                    </option>
                  ))}
                </Select>
              </label>
              <ConfirmButton
                buttonVariant="primary"
                variant="primary"
                icon={<Play className="size-4" />}
                title="Start the event?"
                description={
                  countdownSec > 0
                    ? `A ${countdownSec}-second countdown runs on the projector and every phone, then all teams are shown. After that, put the first player on deck and start bidding.`
                    : 'The event goes live and the teams are shown on the live screens. Then put the first player on deck and start bidding.'
                }
                confirmLabel="Start event"
                disabled={!canControl}
                onConfirm={() => run({ type: 'AUCTION_START', countdownSec }, countdownSec > 0 ? `Event is live — ${countdownSec}-second countdown started` : 'Event is live')}
              >
                Start event
              </ConfirmButton>
            </>
          )}
          {status === 'LIVE' && startCountdown !== null && <Badge tone="gold">Countdown on screens: {Math.ceil(startCountdown / 1000)} s</Badge>}
          {status === 'LIVE' && (
            <Button variant="gold" icon={<Pause className="size-4" />} disabled={!canControl} onClick={() => run({ type: 'AUCTION_PAUSE', reason: 'Paused by the organiser' }, 'Paused — timer frozen')}>
              Pause
            </Button>
          )}
          {status === 'PAUSED' && (
            <Button variant="primary" icon={<Play className="size-4" />} disabled={!canControl} onClick={() => run({ type: 'AUCTION_RESUME' }, 'Resumed')}>
              {s.auction.recoveryRequired ? 'Resume after review' : 'Resume'}
            </Button>
          )}
          {(status === 'LIVE' || status === 'PAUSED') && (
            <ConfirmButton
              icon={<Square className="size-4" />}
              disabled={!canControl || !!lot}
              title="End the event?"
              description={`${s.progress.pending} players are still pending; they stay unsold/pending in the reports. This cannot be undone.`}
              confirmLabel="End event"
              onConfirm={() => run({ type: 'AUCTION_COMPLETE' }, 'Event completed')}
            >
              End event
            </ConfirmButton>
          )}
          {lot && (status === 'LIVE' || status === 'PAUSED') && <span className="text-xs text-slate-400">Settle or cancel the active player before ending the event.</span>}
          {status === 'COMPLETED' && (
            <ConfirmButton
              icon={<RotateCcw className="size-4" />}
              disabled={!canControl}
              title="Reopen this event for corrections?"
              description="The event goes back to paused. You can then change teams, captains, budgets and rules, correct sales, and auction unsold players again. Click End event when you are done; the reports use the corrected results."
              requireReason
              confirmLabel="Reopen"
              onConfirm={(reason) => run({ type: 'AUCTION_REOPEN', reason }, 'Event reopened for corrections')}
            >
              Reopen for corrections
            </ConfirmButton>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Button variant={s.auction.musicPlaying ? 'secondary' : 'outline'} icon={<Music2 className="size-4" />} disabled={!canControl || status === 'ARCHIVED'} onClick={() => run({ type: 'MUSIC_CUE', playing: !s.auction.musicPlaying }, s.auction.musicPlaying ? 'Music cue stopped' : 'Music cue started')}>
              {s.auction.musicPlaying ? 'Stop music cue' : 'Start music cue'}
            </Button>
          </div>
        </div>
      </Card>

      {status === 'COMPLETED' && <RevealPanel s={s} run={run} canControl={canControl} />}

      <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        {/* Stage */}
        <div className="min-w-0 space-y-5">
          <Card>
            <CardHeader title={lot ? 'Current player' : 'Stage'} subtitle={lot ? `Round ${lot.roundNumber} · lot v${lot.lotVersion} · ${lot.bidCount} bids` : undefined} />
            <div className="p-5">
              {lot ? (
                <CurrentLot s={s} remaining={remaining} run={run} canControl={canControl} />
              ) : s.lastResult ? (
                <div className="space-y-4">
                  <ResultBanner result={s.lastResult} snapshot={s} celebrate={celebrate === s.lastResult.appearanceId} />
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button variant="primary" icon={<SkipForward className="size-4" />} disabled={!canControl || status !== 'LIVE'} onClick={() => run({ type: 'ADVANCE_NEXT' }, 'Next player on deck')}>
                      Next player
                    </Button>
                    {s.rules.advanceMode === 'AUTO' && <Badge tone="sky">Auto-advance after {s.lastResult.showUntil ? formatDateTime(s.lastResult.showUntil, s.auction.timezone) : 'result display'}</Badge>}
                  </div>
                </div>
              ) : s.onDeck ? (
                <div className="flex flex-col items-center gap-4 text-center">
                  <Badge tone="emerald">On deck</Badge>
                  <Avatar name={s.onDeck.playerName} photoUrl={s.onDeck.photoUrl} role={s.onDeck.role} size={120} />
                  <div className="display text-3xl font-black uppercase">{s.onDeck.playerName}</div>
                  <div className="text-slate-300">{ROLE_LABELS[s.onDeck.role]} · base {money(s.onDeck.basePrice)}</div>
                  <div className="flex gap-2">
                    <Button variant="primary" size="lg" icon={<Gavel className="size-5" />} disabled={!canControl || status !== 'LIVE' || s.auction.recoveryRequired} onClick={() => run({ type: 'LOT_START', appearanceId: s.onDeck!.appearanceId }, 'Bidding open')}>
                      Start bidding
                    </Button>
                    <Button variant="ghost" onClick={() => run({ type: 'LOT_SELECT', appearanceId: null }, 'Cleared')}>
                      Clear
                    </Button>
                  </div>
                  {status !== 'LIVE' && <p className="text-sm text-amber-200">Start or resume the event to open bidding.</p>}
                </div>
              ) : (
                <EmptyState title={s.queue.length ? 'Select the next player' : 'Queue is empty'} icon={<ChevronsRight className="size-8" />}>
                  {s.queue.length ? 'Put a player on deck from the queue (this plays the introduction on the projector), then start bidding.' : 'Create a new round from unsold players, or end the event.'}
                  {s.queue[0] && (
                    <div className="mt-3">
                      <Button variant="primary" disabled={!canControl || status === 'COMPLETED' || status === 'ARCHIVED'} onClick={() => run({ type: 'LOT_SELECT', appearanceId: s.queue[0]!.appearanceId }, 'On deck')}>
                        Put {s.queue[0].playerName} on deck
                      </Button>
                    </div>
                  )}
                </EmptyState>
              )}
            </div>
          </Card>
          <QueuePanel s={s} run={run} canControl={canControl} />
          <NewRoundPanel s={s} run={run} canControl={canControl} />
        </div>

        {/* Side */}
        <div className="min-w-0 space-y-5">
          <Card>
            <CardHeader title="Public display preview" subtitle="Exactly what the projector shows (scaled)." actions={<ProjectorLinkButtons auctionId={auctionId} />} />
            <div className="p-3">
              <ScaledPreview>
                <ProjectorView snapshot={s} remainingMs={remaining} conn={live.conn} celebrate={celebrate} countdownMs={startCountdown} preview />
              </ScaledPreview>
            </div>
          </Card>
          <ConnectionsPanel s={s} />
          <TeamsPanel s={s} />
          <SalesPanel s={s} run={run} canControl={canControl} />
        </div>
      </div>
    </div>
  );
}

type Run = (command: AnyCommand, ok: string, opts?: { idempotencyKey?: string }) => Promise<boolean>;

function CurrentLot({ s, remaining, run, canControl }: { s: AdminSnapshot; remaining: number | null; run: Run; canControl: boolean }) {
  const lot = s.lot!;
  const money = moneyOf(s);
  const leader = s.teams.find((t) => t.id === lot.leadingTeamId);
  const [requeue, setRequeue] = useState(true);
  const overdue = lot.status === 'LIVE' && remaining !== null && remaining <= 0;
  // Timer over and the event waits for the auctioneer: bidding is closed until the admin decides.
  const held = overdue && s.rules.holdAtTimerEnd;
  return (
    <div className="space-y-5">
      <div className="grid items-center gap-5 sm:grid-cols-[1fr_auto]">
        <PlayerCard lot={lot} money={money} />
        <div className="flex flex-col items-center gap-2">
          <Countdown remainingMs={remaining} total={s.rules.playerTimerSec} status={lot.status} size={140} />
          {overdue && <Badge tone="amber">{held ? 'Waiting for you' : 'Settling…'}</Badge>}
        </div>
      </div>
      {held && (
        <div className="rounded-2xl border border-gold-400/40 bg-gold-400/10 p-4" role="status" data-testid="timer-up">
          <div className="font-bold text-gold-300">Time is up. Bidding is closed until you decide.</div>
          <p className="mt-1 text-sm text-slate-300">
            {leader ? `${leader.name} has the highest bid: ${money(lot.highestAmount)}.` : 'No team has bid.'} Sell to the highest bidder, use Mark sold to pick any team and price, or Mark unsold. +10s reopens bidding.
          </p>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 sm:grid-cols-3">
        <div>
          <div className="text-xs uppercase tracking-wide text-slate-400">Highest bid</div>
          <div className="tabular display truncate text-2xl font-black sm:text-3xl">
            <Bump value={lot.highestAmount}>
              <span className="text-gold-shine">{lot.highestAmount !== null ? money(lot.highestAmount) : '—'}</span>
            </Bump>
          </div>
        </div>
        <div>
          <div className="text-xs uppercase tracking-wide text-slate-400">Leader</div>
          <div className="mt-1">{leader ? <TeamChip team={leader} /> : <span className="text-slate-400">No bids yet</span>}</div>
        </div>
        <div>
          <div className="text-xs uppercase tracking-wide text-slate-400">{s.rules.allowJumpBids ? 'Minimum next bid' : 'Next legal bid'}</div>
          <div className="tabular truncate text-xl font-extrabold text-white sm:text-2xl">{money(lot.nextBidAmount)}</div>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button icon={<Plus className="size-4" />} disabled={!canControl} onClick={() => run({ type: 'LOT_ADD_TIME', appearanceId: lot.appearanceId, seconds: 10 }, '+10 seconds')}>
          +10s
        </Button>
        <Button icon={<Clock className="size-4" />} disabled={!canControl} onClick={() => run({ type: 'LOT_ADD_TIME', appearanceId: lot.appearanceId, seconds: 30 }, '+30 seconds')}>
          +30s
        </Button>
        {/* With the timer over and no bids, Mark sold / Mark unsold are the choices. */}
        {!(held && !lot.leadingTeamId) && (
          <ConfirmButton
            buttonVariant="gold"
            variant="gold"
            icon={<Gavel className="size-4" />}
            disabled={!canControl}
            title={lot.leadingTeamId ? `Sell ${lot.playerName} now?` : `Close ${lot.playerName} with no bids?`}
            description={
              lot.leadingTeamId
                ? `Sells to ${leader?.name} for ${money(lot.highestAmount)}. If a new bid arrives before you confirm, the server rejects this and asks you to review again.`
                : 'There are no valid bids, so the player is marked UNSOLD.'
            }
            confirmLabel={lot.leadingTeamId ? 'Sell now' : 'Mark unsold'}
            onConfirm={() => run({ type: 'LOT_CLOSE', appearanceId: lot.appearanceId, expectedLotVersion: lot.lotVersion }, lot.leadingTeamId ? 'Sold' : 'Unsold')}
          >
            {held ? 'Sell to highest bidder' : 'Close bidding & settle'}
          </ConfirmButton>
        )}
        <MarkSoldButton s={s} run={run} canControl={canControl} />
        <ConfirmButton
          icon={<Ban className="size-4" />}
          variant={lot.bidCount > 0 ? 'danger' : undefined}
          disabled={!canControl}
          title={`Mark ${lot.playerName} unsold?`}
          description={
            lot.bidCount > 0
              ? `The highest bid (${leader?.name ?? 'a team'} — ${money(lot.highestAmount)}) is set aside: no team buys ${lot.playerName} and nothing is charged. The bids stay in the history and the audit log records your decision.`
              : 'No team bought this player. They can be offered again in a later round.'
          }
          confirmLabel="Mark unsold"
          onConfirm={() => run({ type: 'LOT_MARK_UNSOLD', appearanceId: lot.appearanceId, expectedLotVersion: lot.lotVersion }, 'Marked unsold')}
        >
          Mark unsold
        </ConfirmButton>
        <ConfirmButton
          icon={<RotateCcw className="size-4" />}
          disabled={!canControl}
          title={`Cancel this lot for ${lot.playerName}?`}
          description="No purchase is made. Bids and the audit trail are kept."
          requireReason
          extra={
            <div className="mt-4">
              <Toggle checked={requeue} onChange={setRequeue} label="Put the player back in the queue" />
            </div>
          }
          confirmLabel="Cancel lot"
          onConfirm={(reason) => run({ type: 'LOT_CANCEL', appearanceId: lot.appearanceId, reason, requeue }, 'Lot cancelled')}
        >
          Cancel lot
        </ConfirmButton>
      </div>
      {/* Bids called out in the room only while bidding is open; afterwards Mark sold sets team and price. */}
      {!held && <RecordBidPanel s={s} run={run} canControl={canControl} />}
      <div>
        <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-slate-400">Bids on this lot</h3>
        {s.lotBids.length === 0 ? (
          <p className="text-sm text-slate-400">No bids yet.</p>
        ) : (
          <ol className="max-h-56 space-y-1 overflow-y-auto text-sm">
            {s.lotBids.map((b) => (
              <li key={b.id} className="flex items-center gap-3 rounded-lg bg-navy-950/40 px-3 py-1.5">
                <span className="tabular w-8 text-slate-500">#{b.sequence}</span>
                <span className="tabular w-24 font-bold text-white">{money(b.amount)}</span>
                <span className="flex-1 truncate text-slate-200">{b.teamName}</span>
                <span className="truncate text-xs text-slate-400">{b.enteredByAdmin ? `recorded by ${b.captainName}` : b.captainName}</span>
                <span className="text-xs text-slate-500">{new Date(b.at).toLocaleTimeString()}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

function QueuePanel({ s, run, canControl }: { s: AdminSnapshot; run: Run; canControl: boolean }) {
  const serverIds = s.queue.map((q) => q.appearanceId);
  const key = serverIds.join(',');
  const [order, setOrder] = useState<string[]>(serverIds);
  useEffect(() => setOrder(serverIds), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const byId = useMemo(() => new Map(s.queue.map((q) => [q.appearanceId, q])), [s.queue]);
  const changed = order.join(',') !== key;
  const money = moneyOf(s);
  const move = (i: number, d: number) => {
    const next = [...order];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j]!, next[i]!];
    setOrder(next);
  };
  const live = s.auction.status === 'LIVE';
  return (
    <Card>
      <CardHeader
        title={`Queue (${s.queue.length})`}
        subtitle={s.femaleFirst ? 'Female players stay at the top (event setting), also after Shuffle. Reordering never affects the active player.' : 'Reordering never affects the active player.'}
        actions={
          <>
            <Button size="sm" icon={<Shuffle className="size-4" />} disabled={!canControl || !s.queue.length} onClick={() => run({ type: 'QUEUE_SHUFFLE' }, 'Queue shuffled')}>
              Shuffle
            </Button>
            <Button size="sm" variant="primary" disabled={!canControl || !changed} onClick={() => run({ type: 'QUEUE_REORDER', appearanceIds: order }, 'Order saved')}>
              Save order
            </Button>
          </>
        }
      />
      {!s.queue.length ? (
        <EmptyState title="No queued players" />
      ) : (
        <ol className="max-h-[28rem] divide-y divide-white/5 overflow-y-auto">
          {order.map((id, i) => {
            const q = byId.get(id);
            if (!q) return null;
            return (
              <li key={id} className={clsx('flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 text-sm transition-colors hover:bg-white/[0.03] sm:px-4', s.onDeck?.appearanceId === id && 'bg-emerald-500/10')}>
                <span className="tabular w-6 text-slate-500">{i + 1}</span>
                <Avatar name={q.playerName} photoUrl={q.photoUrl} role={q.role} size={32} />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-semibold text-white">{q.playerName}</span>
                    {q.female && <Badge tone="violet">Female</Badge>}
                  </div>
                  <div className="truncate text-xs text-slate-400">
                    {q.employeeId} · {ROLE_LABELS[q.role]} · R{q.roundNumber} · base {money(q.basePrice)}
                  </div>
                </div>
                <div className="ml-auto flex items-center gap-1">
                  <Button size="sm" variant="ghost" aria-label={`Move ${q.playerName} up`} disabled={i === 0} onClick={() => move(i, -1)} icon={<ArrowUp className="size-4" />} />
                  <Button size="sm" variant="ghost" aria-label={`Move ${q.playerName} down`} disabled={i === order.length - 1} onClick={() => move(i, 1)} icon={<ArrowDown className="size-4" />} />
                  <Button size="sm" variant="secondary" disabled={!canControl || !!s.lot} onClick={() => run({ type: 'LOT_SELECT', appearanceId: id }, `${q.playerName} on deck`)}>
                    On deck
                  </Button>
                  <Button size="sm" variant="primary" disabled={!canControl || !!s.lot || !live || s.auction.recoveryRequired} onClick={() => run({ type: 'LOT_START', appearanceId: id }, 'Bidding open')}>
                    Start
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

function NewRoundPanel({ s, run, canControl }: { s: AdminSnapshot; run: Run; canControl: boolean }) {
  const q = useQuery({
    queryKey: ['enrollments', s.auctionId, 'UNSOLD', s.version],
    queryFn: () => api.get<EnrollmentRow[]>(`/api/admin/auctions/${s.auctionId}/enrollments?status=UNSOLD`),
  });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [prices, setPrices] = useState<Record<string, string>>({});
  const money = moneyOf(s);
  const rows = (q.data ?? []).filter((e) => e.player.availability === 'AVAILABLE');
  if (!rows.length) return null;
  const allowed = ['READY', 'LIVE', 'PAUSED'].includes(s.auction.status) && !s.lot;
  return (
    <Card>
      <CardHeader
        title={`Unsold players (${rows.length})`}
        subtitle="Create a new round from selected unsold players. Earlier appearances stay in history; sold players cannot re-enter."
        actions={
          <Button
            size="sm"
            variant="primary"
            disabled={!canControl || !sel.size || !allowed}
            onClick={async () => {
              const basePrices: Record<string, number> = {};
              for (const id of sel) if (prices[id]) basePrices[id] = Number(prices[id]);
              const ok = await run({ type: 'ROUND_CREATE', enrollmentIds: [...sel], basePrices }, `Round ${s.auction.currentRound + 1} created`, { idempotencyKey: newKey() });
              if (ok) {
                setSel(new Set());
                setPrices({});
              }
            }}
          >
            Create round {s.auction.currentRound + 1} ({sel.size})
          </Button>
        }
      />
      <div className="flex gap-2 px-4 pt-3">
        <Button size="sm" variant="ghost" onClick={() => setSel(new Set(rows.map((r) => r.id)))}>
          Select all
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setSel(new Set())}>
          Clear
        </Button>
      </div>
      <ul className="max-h-72 divide-y divide-white/5 overflow-y-auto">
        {rows.map((e) => {
          const last = e.appearances.at(-1);
          return (
            <li key={e.id} className="flex items-center gap-3 px-4 py-2 text-sm">
              <input
                type="checkbox"
                aria-label={`Select ${e.player.fullName}`}
                className="size-4 accent-emerald-500"
                checked={sel.has(e.id)}
                onChange={(ev) => {
                  const n = new Set(sel);
                  if (ev.target.checked) n.add(e.id);
                  else n.delete(e.id);
                  setSel(n);
                }}
              />
              <span className="flex-1 truncate font-semibold text-white">{e.player.fullName}</span>
              <span className="text-xs text-slate-400">last base {money(last?.basePrice ?? e.effectiveBasePrice)}</span>
              <Input type="number" min={1} className="h-8 w-24" placeholder="new base" aria-label={`New base price for ${e.player.fullName}`} value={prices[e.id] ?? ''} onChange={(ev) => setPrices({ ...prices, [e.id]: ev.target.value })} />
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function ConnectionsPanel({ s }: { s: AdminSnapshot }) {
  const c = s.connections;
  return (
    <Card>
      <CardHeader title="Connections" actions={<Users className="size-4 text-slate-400" />} />
      <div className="space-y-3 p-4 text-sm">
        <div className="flex gap-4">
          <span>
            Audience <strong className="tabular text-white">{c.audienceCount}</strong>
          </span>
          <span>
            Admins <strong className="tabular text-white">{c.adminCount}</strong>
          </span>
          <span>
            Captains <strong className="tabular text-white">{c.captains.filter((x) => x.connected).length}</strong>/{c.captains.length}
          </span>
        </div>
        <ul className="space-y-1">
          {c.captains.map((cap) => (
            <li key={cap.userId} className="flex items-center justify-between">
              <span className="text-slate-200">
                {cap.displayName} <span className="text-slate-500">· {cap.teamName}</span>
              </span>
              <Badge tone={cap.connected ? 'emerald' : 'slate'}>{cap.connected ? 'Online' : 'Offline'}</Badge>
            </li>
          ))}
          {!c.captains.length && <li className="text-slate-400">No captains assigned.</li>}
        </ul>
      </div>
    </Card>
  );
}

function TeamsPanel({ s }: { s: AdminSnapshot }) {
  const money = moneyOf(s);
  return (
    <Card>
      <CardHeader title="Teams" />
      <ul className="divide-y divide-white/5">
        {s.teams.map((t) => (
          <li key={t.id} className={clsx('flex items-center gap-3 px-4 py-2 text-sm', s.lot?.leadingTeamId === t.id && 'bg-gold-400/10')}>
            <TeamChip team={t} size="sm" className="flex-1" />
            <span className="tabular text-slate-300">
              {t.squadCount}/{t.maxSquadSize}
            </span>
            <span className="tabular w-24 text-right font-bold text-emerald-300">{money(t.remaining)}</span>
            <span className="tabular w-24 text-right text-xs text-slate-400">max {money(t.maxBid)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function SalesPanel({ s, run, canControl }: { s: AdminSnapshot; run: Run; canControl: boolean }) {
  const money = moneyOf(s);
  const [requeue, setRequeue] = useState(false);
  const paused = s.auction.status === 'PAUSED' || s.auction.status === 'COMPLETED';
  return (
    <Card>
      <CardHeader title="Completed sales" subtitle={paused ? 'Corrections reverse the sale and refund once; history is kept.' : 'Pause the auction to correct a sale.'} />
      <ul className="max-h-80 divide-y divide-white/5 overflow-y-auto">
        {s.completedSales.map((x) => (
          <li key={x.saleId} className="flex items-center gap-2 px-4 py-2 text-sm">
            <span className="flex-1 truncate">
              <strong className="text-white">{x.playerName}</strong> <span className="text-slate-400">→ {x.teamName}</span>
            </span>
            <span className="tabular font-bold text-emerald-300">{money(x.amount)}</span>
            {x.reversed ? (
              <Badge tone="rose">Reversed</Badge>
            ) : (
              <ConfirmButton
                size="sm"
                buttonVariant="ghost"
                disabled={!canControl || !paused}
                title={`Reverse the sale of ${x.playerName}?`}
                description={`Refunds ${money(x.amount)} to ${x.teamName} exactly once and removes the player from the squad. The original result and bids remain in history.`}
                requireReason
                extra={
                  s.auction.status === 'PAUSED' ? (
                    <div className="mt-4">
                      <Toggle checked={requeue} onChange={setRequeue} label="Requeue the player" />
                    </div>
                  ) : undefined
                }
                confirmLabel="Reverse sale"
                onConfirm={(reason) => run({ type: 'SALE_REVERSE', saleId: x.saleId, reason, requeue: requeue && s.auction.status === 'PAUSED' }, 'Sale reversed')}
              >
                Correct
              </ConfirmButton>
            )}
          </li>
        ))}
        {!s.completedSales.length && <li className="px-4 py-3 text-sm text-slate-400">No sales yet.</li>}
      </ul>
    </Card>
  );
}

function ProjectorLinkButtons({ auctionId }: { auctionId: string }) {
  const link = useQuery({ queryKey: ['audience-link', auctionId], queryFn: () => api.get<{ active: boolean; url?: string }>(`/api/admin/auctions/${auctionId}/audience-link`) });
  if (!link.data?.active || !link.data.url) return <Badge tone="amber">No audience link</Badge>;
  const url = link.data.url;
  return (
    <>
      <Button
        size="sm"
        icon={<Copy className="size-4" />}
        onClick={() =>
          navigator.clipboard.writeText(url).then(
            () => toast.success('Audience link copied'),
            () => toast.error('Copy failed'),
          )
        }
      >
        Copy link
      </Button>
      <a href={`${url}?projector=1`} target="_blank" rel="noreferrer noopener" className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-navy-700 px-3 text-sm font-semibold text-white hover:bg-navy-600">
        <ExternalLink className="size-4" /> Projector
      </a>
    </>
  );
}
