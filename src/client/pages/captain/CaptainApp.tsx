import { useQuery } from '@tanstack/react-query';
import { isRevealHighlight } from '@shared/sync';
import { RevealStage } from '../../components/reveal';
import clsx from 'clsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Gavel, LogOut } from 'lucide-react';
import { BID_BLOCK_MESSAGES, bidEligibility, checkBidAmount, quickBidAmounts, reservedFunds } from '@shared/rules';
import type { LiveSnapshot } from '@shared/types';
import { ROLE_LABELS } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { audio } from '../../lib/audio';
import { playEffect, useAudioSync } from '../../lib/effects';
import { newKey } from '../../lib/keys';
import { useCountdown, useLiveAuction, useRosters } from '../../lib/live';
import { Wordmark } from '../../components/brand';
import { Avatar, ConnectionPill, Countdown, moneyOf, PlayerCard, ResultBanner, SoundControls, TeamBudgetGrid, TeamChip } from '../../components/live-widgets';
import { Bump, Button, Card, EmptyState, LoadingBlock, StatusBadge, Tabs } from '../../components/ui';

interface CaptainAuction {
  auctionId: string;
  auctionName: string;
  season: string | null;
  status: string;
  teamId: string;
  teamName: string;
}

export default function CaptainApp() {
  useEffect(() => audio.setScope('captain'), []);
  return (
    <Routes>
      <Route index element={<CaptainHome />} />
      <Route path=":auctionId" element={<CaptainLive />} />
    </Routes>
  );
}

function Shell({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  const { logout, me } = useAuth();
  const navigate = useNavigate();
  return (
    <div className="stadium min-h-screen">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-white/[0.08] bg-navy-950/70 px-3 py-2 backdrop-blur-xl">
        <Link to="/captain" aria-label="My auctions">
          <Wordmark compact iconOnlyOnMobile />
        </Link>
        <div className="flex items-center gap-1.5">
          {right}
          <span className="hidden sm:block">
            <Button size="sm" variant="ghost" onClick={() => navigate('/change-password')}>
              Password
            </Button>
          </span>
          <Button size="sm" variant="ghost" aria-label={`Sign out ${me?.user.displayName ?? ''}`} icon={<LogOut className="size-4" />} onClick={() => void logout().then(() => navigate('/login'))} />
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-3 py-4">{children}</main>
    </div>
  );
}

function CaptainHome() {
  const q = useQuery({ queryKey: ['captain-auctions'], queryFn: () => api.get<CaptainAuction[]>('/api/captain/auctions') });
  if (q.isLoading) return <Shell><LoadingBlock /></Shell>;
  const list = q.data ?? [];
  const active = list.filter((a) => ['READY', 'LIVE', 'PAUSED'].includes(a.status));
  if (active.length === 1) return <Navigate to={`/captain/${active[0]!.auctionId}`} replace />;
  return (
    <Shell>
      <h1 className="mb-4 text-2xl font-extrabold text-white">My auctions</h1>
      {!list.length ? (
        <Card><EmptyState title="You are not assigned to a team yet">Ask the HR administrator to assign you as a captain.</EmptyState></Card>
      ) : (
        <div className="space-y-3">
          {list.map((a) => (
            <Link key={a.auctionId} to={`/captain/${a.auctionId}`} className="block rounded-2xl border border-white/10 bg-navy-900/80 p-4 hover:border-emerald-400/50">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-bold text-white">{a.auctionName}</div>
                  <div className="text-sm text-slate-400">Captain of {a.teamName}</div>
                </div>
                <StatusBadge status={a.status} />
              </div>
            </Link>
          ))}
        </div>
      )}
    </Shell>
  );
}

function CaptainLive() {
  const { auctionId = '' } = useParams();
  const [celebrate, setCelebrate] = useState<string | null>(null);
  const myTeamRef = useRef<string | null>(null);
  const live = useLiveAuction<LiveSnapshot>(auctionId, 'captain', {
    onEffect: (e, snap) => {
      playEffect(e);
      const money = moneyOf(snap);
      const mine = myTeamRef.current;
      if (e.kind === 'BID' && e.data.teamId !== mine && snap.lot && snap.lot.bidCount > 1) {
        const prev = snap.lot.recentBids[1];
        if (prev && prev.teamId === mine) toast.warning(`You were outbid — now ${money(Number(e.data.amount))}`);
      }
      if (e.kind === 'SOLD') {
        setCelebrate(String(e.data.appearanceId));
        const team = snap.teams.find((t) => t.id === e.data.teamId);
        if (e.data.teamId === mine) toast.success(`${String(e.data.playerName)} joins your squad for ${money(Number(e.data.amount))}!`);
        else toast(`SOLD: ${String(e.data.playerName)} → ${team?.name ?? 'team'} (${money(Number(e.data.amount))})`);
      }
      if (e.kind === 'UNSOLD') toast(`${String(e.data.playerName)} went unsold`);
      if (e.kind === 'REVEAL' && isRevealHighlight(e.data)) setCelebrate(`reveal:${String(e.data.step)}`);
    },
  });
  myTeamRef.current = live.myTeamId;
  const s = live.snapshot;
  useAudioSync(s);
  const remaining = useCountdown(s?.lot, live.receivedAt, live.rtt);
  const rosters = useRosters(auctionId, s?.rostersVersion, 'captain');

  if (live.conn === 'error' || live.conn === 'revoked') {
    return (
      <Shell>
        <Card>
          <EmptyState title={live.conn === 'revoked' ? 'Access changed' : 'Cannot join this auction'} action={<Link to="/captain" className="text-emerald-300 hover:underline">Back to my auctions</Link>}>
            {live.error}
          </EmptyState>
        </Card>
      </Shell>
    );
  }
  if (!s) return <Shell right={<ConnectionPill conn={live.conn} synced={live.synced} />}><LoadingBlock label="Joining the auction…" /></Shell>;
  const team = s.teams.find((t) => t.id === live.myTeamId) ?? null;
  const money = moneyOf(s);

  return (
    <Shell right={<><ConnectionPill conn={live.conn} synced={live.synced} /><SoundControls compact /></>}>
      {team && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-navy-900/80 px-4 py-3">
          <TeamChip team={team} />
          <div className="flex gap-4 text-right">
            <div>
              <div className="text-[10px] uppercase tracking-wide text-slate-400">Purse left</div>
              <div className="tabular text-lg font-extrabold text-emerald-300">{money(team.remaining)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wide text-slate-400">Squad</div>
              <div className="tabular text-lg font-extrabold text-white">{team.squadCount}/{team.maxSquadSize}</div>
            </div>
          </div>
        </div>
      )}
      <Tabs
        tabs={[
          { value: 'bid', label: 'Live', content: <BidTab s={s} live={live} remaining={remaining} celebrate={celebrate} /> },
          { value: 'squad', label: 'My Squad', content: <SquadTab s={s} teamId={live.myTeamId} rosters={rosters} /> },
          { value: 'teams', label: 'All Teams', content: <TeamsTab s={s} rosters={rosters} myTeamId={live.myTeamId} /> },
          { value: 'results', label: 'Results', content: <ResultsTab s={s} /> },
        ]}
      />
    </Shell>
  );
}

type Live = ReturnType<typeof useLiveAuction<LiveSnapshot>>;

function BidTab({ s, live, remaining, celebrate }: { s: LiveSnapshot; live: Live; remaining: number | null; celebrate: string | null }) {
  const [inFlight, setInFlight] = useState(false);
  const money = moneyOf(s);
  const lot = s.lot;
  const team = s.teams.find((t) => t.id === live.myTeamId) ?? null;
  const leader = s.teams.find((t) => t.id === lot?.leadingTeamId);
  const elig = useMemo(
    () =>
      bidEligibility({
        auctionStatus: s.auction.status,
        recoveryRequired: s.auction.recoveryRequired,
        lot: lot ? { status: lot.status, basePrice: lot.basePrice, highestAmount: lot.highestAmount, leadingTeamId: lot.leadingTeamId } : null,
        team: team && team.budgetTotal !== null && team.spent !== null ? { id: team.id, budgetTotal: team.budgetTotal, spent: team.spent, squadCount: team.squadCount, minSquadSize: team.minSquadSize, maxSquadSize: team.maxSquadSize } : null,
        bidRules: s.rules,
        squadRules: s.rules,
        remainingMs: remaining,
      }),
    [s, lot, team, remaining],
  );
  // Jump bids: the captain may pick a higher amount. The choice resets whenever the price changes,
  // so a stale selection can never turn into an accidental big jump.
  const [chosen, setChosen] = useState<number | null>(null);
  const [custom, setCustom] = useState('');
  const [showCustom, setShowCustom] = useState(false);
  useEffect(() => {
    setChosen(null);
    setCustom('');
  }, [lot?.appearanceId, lot?.lotVersion]);
  const jump = s.rules.allowJumpBids;
  const options = elig.ok && jump ? quickBidAmounts(elig.amount, elig.maxBid, s.rules) : [];
  const amountCheck = elig.ok && chosen !== null ? checkBidAmount(chosen, elig.amount, elig.maxBid, s.rules) : ({ ok: true } as const);
  const amountProblem = amountCheck.ok
    ? null
    : amountCheck.reason === 'INSUFFICIENT_FUNDS'
      ? `Your maximum is ${money(elig.maxBid)}`
      : amountCheck.reason === 'INVALID_AMOUNT'
        ? `Use steps of ${money(s.rules.fixedIncrement)}`
        : `Minimum bid is ${money(elig.amount ?? 0)}`;
  const blocked: string | null = live.conn !== 'live' ? BID_BLOCK_MESSAGES.OFFLINE : !live.synced ? BID_BLOCK_MESSAGES.SYNCING : inFlight ? BID_BLOCK_MESSAGES.IN_FLIGHT : elig.ok ? amountProblem : BID_BLOCK_MESSAGES[elig.reason];
  const amount = chosen ?? elig.amount ?? lot?.nextBidAmount ?? null;

  const bid = async () => {
    if (!lot || !elig.ok || blocked || amount === null) return;
    setInFlight(true);
    const key = newKey(); // one key per intent; reused automatically if the ack is lost
    try {
      const r = await live.command({ type: 'BID', appearanceId: lot.appearanceId, amount, expectedLotVersion: lot.lotVersion }, { idempotencyKey: key });
      if (r.ok) toast.success(`Your bid of ${money(amount)} is the highest`, { duration: 2000 });
      else toast.error(r.error?.message ?? 'Bid rejected');
    } catch (e) {
      toast.error(`${errorMessage(e)} Check the current bid before trying again.`);
    } finally {
      setInFlight(false);
    }
  };

  if (!lot) {
    return (
      <div className="space-y-4">
        {s.reveal ? (
          <div className="flex min-h-[70vh] flex-col">
            <RevealStage snapshot={s} celebrate={celebrate === `reveal:${s.reveal.step}`} />
          </div>
        ) : s.lastResult ? (
          <ResultBanner result={s.lastResult} snapshot={s} celebrate={celebrate === s.lastResult.appearanceId} />
        ) : (
          <Card>
            <EmptyState title={s.auction.status === 'COMPLETED' ? 'The auction is complete' : s.onDeck ? `Up next: ${s.onDeck.playerName}` : 'Waiting for the next player'}>
              {s.onDeck ? `${ROLE_LABELS[s.onDeck.role]} · base ${money(s.onDeck.basePrice)}. Bidding opens shortly.` : s.auction.status === 'PAUSED' ? 'The auction is paused.' : 'Stay on this screen — the next player appears here automatically.'}
            </EmptyState>
          </Card>
        )}
      </div>
    );
  }

  const mine = !!team && lot.leadingTeamId === team.id;
  const iBidThisLot = !!team && lot.recentBids.some((x) => x.teamId === team.id);
  const paused = lot.status === 'PAUSED' || s.auction.status === 'PAUSED';
  const state: 'paused' | 'leading' | 'outbid' | 'other' | 'open' = paused ? 'paused' : mine ? 'leading' : leader ? (iBidThisLot ? 'outbid' : 'other') : 'open';
  const tone = {
    paused: 'border-amber-400/40 from-amber-500/15',
    leading: 'border-emerald-400/60 from-emerald-500/20',
    outbid: 'border-rose-400/50 from-rose-500/15',
    other: 'border-gold-400/40 from-gold-400/10',
    open: 'border-white/10 from-white/[0.04]',
  }[state];
  const headline = {
    paused: 'Bidding is paused',
    leading: "You're the highest bidder",
    outbid: "You've been outbid",
    other: `${leader?.name ?? 'Another team'} is leading`,
    open: 'Opening bid',
  }[state];
  const subline =
    state === 'leading'
      ? 'Hold on — if nobody bids higher, the player is yours.'
      : state === 'paused'
        ? 'Wait for the auctioneer to resume.'
        : state === 'open'
          ? 'No bids yet. Be the first!'
          : elig.ok
            ? `Bid ${money(elig.amount)} to take the lead.`
            : '';
  return (
    <div className={clsx('lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-5', jump ? 'pb-56 lg:pb-0' : 'pb-32 lg:pb-0')}>
      <div className="space-y-3">
        {/* Player: compact on phones, full card on laptops. */}
        <Card className="p-3 lg:p-5">
          <div className="lg:hidden">
            <div className="flex items-center gap-3">
              <Avatar name={lot.playerName} photoUrl={lot.photoUrl} role={lot.role} size={56} />
              <div className="min-w-0">
                <div className="display truncate text-xl font-black uppercase leading-tight text-white">{lot.playerName}</div>
                <div className="text-sm text-slate-300">
                  {ROLE_LABELS[lot.role]} · base <span className="tabular font-bold text-gold-300">{money(lot.basePrice)}</span>
                </div>
              </div>
            </div>
          </div>
          <div className="hidden lg:block">
            <PlayerCard lot={lot} money={money} />
          </div>
        </Card>

        {/* What is happening, in one glance. */}
        <div className={clsx('rounded-2xl border bg-gradient-to-br to-transparent p-4', tone)} data-testid="bid-state" data-state={state}>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-bold text-white">{headline}</div>
              <div className="tabular display mt-0.5 truncate text-4xl font-black lg:text-5xl" aria-live="polite">
                <Bump value={lot.highestAmount}>
                  <span className={state === 'leading' ? 'text-emerald-300' : 'text-gold-shine'}>{money(lot.highestAmount ?? lot.basePrice)}</span>
                </Bump>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-300">
                {state === 'outbid' && leader && <TeamChip team={leader} size="sm" />}
                <span>{subline}</span>
              </div>
            </div>
            <Countdown remainingMs={remaining} total={s.rules.playerTimerSec} status={lot.status} size={92} />
          </div>
          {lot.recentBids.length > 0 && (
            <ol className="mt-3 flex gap-1.5 overflow-x-auto pb-0.5 text-xs" aria-label="Recent bids">
              {lot.recentBids.slice(0, 4).map((x) => {
                const t = s.teams.find((y) => y.id === x.teamId);
                return (
                  <li key={x.sequence} className={clsx('tabular shrink-0 rounded-full border px-2.5 py-1', x.teamId === team?.id ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-100' : 'border-white/10 bg-white/[0.05] text-slate-300')}>
                    {x.teamId === team?.id ? 'You' : (t?.shortName ?? t?.name)} · <span className="font-bold">{money(x.amount)}</span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        {/* Bid controls: a bar fixed to the bottom on phones (thumb reach), an inline card on laptops. */}
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-navy-950/85 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-12px_40px_rgb(0_0_0/0.45)] backdrop-blur-xl lg:static lg:z-auto lg:rounded-2xl lg:border lg:bg-white/[0.03] lg:p-4 lg:shadow-none">
          <div className="mx-auto max-w-5xl">
            {jump && options.length > 0 && !blocked?.startsWith('Offline') && (
              <div className="mb-2">
                <div className="flex gap-2" role="group" aria-label="Choose bid amount">
                  {options.map((v) => (
                    <button
                      key={v}
                      type="button"
                      aria-pressed={amount === v}
                      onClick={() => {
                        audio.click();
                        setChosen(v === elig.amount ? null : v);
                        setCustom('');
                      }}
                      className={clsx(
                        'tabular min-w-0 flex-1 rounded-xl border px-1 py-2.5 text-sm font-bold transition-colors',
                        amount === v ? 'border-emerald-400 bg-emerald-500/20 text-emerald-100' : 'border-white/15 bg-navy-900 text-slate-200 hover:bg-white/5',
                      )}
                    >
                      {money(v)}
                    </button>
                  ))}
                </div>
                {showCustom || custom ? (
                  <label className="mt-2 flex items-center gap-2 text-sm text-slate-300">
                    Custom
                    <input
                      type="number"
                      inputMode="numeric"
                      min={elig.amount ?? undefined}
                      max={elig.maxBid}
                      step={s.rules.fixedIncrement}
                      value={custom}
                      placeholder={String(elig.amount ?? '')}
                      autoFocus={showCustom && !custom}
                      onChange={(e) => {
                        setCustom(e.target.value);
                        setChosen(e.target.value === '' ? null : Number(e.target.value));
                      }}
                      className="tabular h-10 min-w-0 flex-1 rounded-xl border border-white/15 bg-navy-950 px-3 text-white focus:border-emerald-400 focus:outline-none"
                      aria-label="Other bid amount"
                    />
                  </label>
                ) : (
                  <button type="button" className="mt-1.5 text-sm font-semibold text-emerald-300 hover:underline" onClick={() => setShowCustom(true)}>
                    + Custom amount
                  </button>
                )}
              </div>
            )}
            <Button
              variant={blocked ? 'secondary' : 'primary'}
              size="xl"
              className="h-16 w-full text-xl"
              disabled={!!blocked}
              loading={inFlight}
              icon={!inFlight ? <Gavel className="size-6" /> : undefined}
              onClick={bid}
              aria-describedby="bid-status"
              data-testid="bid-button"
            >
              {amount !== null ? `Bid ${money(amount)}` : 'Bid'}
            </Button>
            <p id="bid-status" className="mt-1.5 text-center text-sm text-slate-300" aria-live="polite">
              {blocked ?? (team ? `Max you can bid now: ${money(elig.maxBid)}` : '')}
            </p>
          </div>
        </div>
      </div>

      {/* Laptops: every team's purse at a glance, beside the bidding. */}
      <aside className="hidden space-y-2 lg:block" aria-label="Teams">
        <div className="px-1 text-xs font-bold uppercase tracking-[0.2em] text-slate-400">Teams · purse left</div>
        {s.teams.map((t) => (
          <div key={t.id} className={clsx('rounded-xl border px-3 py-2', t.id === lot.leadingTeamId ? 'border-gold-400/60 bg-gold-400/10' : t.id === team?.id ? 'border-emerald-400/40 bg-emerald-500/10' : 'border-white/10 bg-white/[0.03]')}>
            <div className="flex items-center justify-between gap-2">
              <TeamChip team={t} size="sm" className="min-w-0" />
              <span className="tabular text-xs font-bold text-slate-300">{t.squadCount}/{t.maxSquadSize}</span>
            </div>
            <div className="mt-0.5 flex items-baseline justify-between gap-2">
              <span className="tabular font-extrabold text-white">{money(t.remaining)}</span>
              <span className="tabular text-[11px] text-slate-400">{t.id === lot.leadingTeamId ? `leading ${money(lot.highestAmount)}` : t.id === team?.id ? 'your team' : `max ${money(t.maxBid)}`}</span>
            </div>
          </div>
        ))}
      </aside>
    </div>
  );
}

function SquadTab({ s, teamId, rosters }: { s: LiveSnapshot; teamId: string | null; rosters: ReturnType<typeof useRosters> }) {
  const money = moneyOf(s);
  const team = s.teams.find((t) => t.id === teamId);
  if (!team) return <EmptyState title="No team" />;
  const players = rosters?.rosters.find((r) => r.teamId === team.id)?.players ?? [];
  const reserve = team.budgetTotal !== null && team.spent !== null ? reservedFunds({ budgetTotal: team.budgetTotal, spent: team.spent, squadCount: team.squadCount, minSquadSize: team.minSquadSize, maxSquadSize: team.maxSquadSize }, s.rules) : 0;
  return (
    <div className="space-y-3">
      <Card className="grid grid-cols-2 gap-3 p-4 text-sm sm:grid-cols-4">
        <div><div className="text-xs text-slate-400">Initial purse</div><div className="tabular font-bold">{money(team.initialBudget)}</div></div>
        <div><div className="text-xs text-slate-400">Adjusted budget</div><div className="tabular font-bold">{money(team.budgetTotal)}</div></div>
        <div><div className="text-xs text-slate-400">Spent</div><div className="tabular font-bold">{money(team.spent)}</div></div>
        <div><div className="text-xs text-slate-400">Remaining</div><div className="tabular font-bold text-emerald-300">{money(team.remaining)}</div></div>
        <div><div className="text-xs text-slate-400">Leading commitment</div><div className="tabular font-bold text-gold-300">{money(team.commitment)}</div></div>
        <div><div className="text-xs text-slate-400">Max legal next bid</div><div className="tabular font-bold">{money(team.maxBid)}</div></div>
        <div><div className="text-xs text-slate-400">Squad</div><div className="tabular font-bold">{team.squadCount} (min {team.minSquadSize}, max {team.maxSquadSize})</div></div>
        {s.rules.reserveForMinSquad && <div><div className="text-xs text-slate-400">Reserved for min squad</div><div className="tabular font-bold">{money(reserve)}</div></div>}
      </Card>
      <Card>
        <ul className="divide-y divide-white/5">
          {players.map((p, i) => (
            <li key={i} className="flex items-center gap-3 px-4 py-2.5">
              <Avatar name={p.name} photoUrl={p.photoUrl} role={p.role ?? undefined} size={40} className={p.isCaptain ? 'ring-gold-400/70' : ''} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-white">{p.name}</div>
                <div className="text-xs text-slate-400">{p.isCaptain ? 'Playing captain · counts as one squad member' : `${p.role ? ROLE_LABELS[p.role] : ''}${p.department ? ` · ${p.department}` : ''}`}</div>
              </div>
              {p.isCaptain ? <span className="rounded-full bg-gold-400/20 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-gold-300">Captain</span> : <span className="tabular font-bold text-emerald-300">{money(p.amount)}</span>}
            </li>
          ))}
          {!players.length && <li className="px-4 py-6 text-center text-sm text-slate-400">No players yet.</li>}
        </ul>
      </Card>
    </div>
  );
}

function TeamsTab({ s, rosters, myTeamId }: { s: LiveSnapshot; rosters: ReturnType<typeof useRosters>; myTeamId: string | null }) {
  const money = moneyOf(s);
  return (
    <div className="space-y-3">
      <TeamBudgetGrid snapshot={s} highlightTeamId={myTeamId} compact />
      {s.teams.map((t) => {
        const players = rosters?.rosters.find((r) => r.teamId === t.id)?.players ?? [];
        return (
          <Card key={t.id} className="p-3">
            <div className="flex items-center justify-between">
              <TeamChip team={t} size="sm" />
              <span className="tabular text-xs text-slate-400">{t.squadCount} players · {money(t.remaining)} left</span>
            </div>
            {players.length > 0 && (
              <ul className="mt-2 space-y-0.5 text-sm">
                {players.map((p, i) => (
                  <li key={i} className="flex justify-between">
                    <span className="truncate">{p.name} <span className="text-xs text-slate-500">{p.isCaptain ? 'Captain' : p.role ? ROLE_LABELS[p.role] : ''}</span></span>
                    <span className="tabular text-slate-300">{p.isCaptain ? '—' : money(p.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        );
      })}
    </div>
  );
}

function ResultsTab({ s }: { s: LiveSnapshot }) {
  const money = moneyOf(s);
  return (
    <Card>
      <div className="grid grid-cols-3 gap-2 p-4 text-center text-sm">
        <div><div className="tabular text-2xl font-black text-emerald-300">{s.progress.sold}</div>sold</div>
        <div><div className="tabular text-2xl font-black text-rose-300">{s.progress.unsold}</div>unsold</div>
        <div><div className="tabular text-2xl font-black text-white">{s.progress.pending + s.progress.live}</div>to go</div>
      </div>
      <ul className="divide-y divide-white/5 border-t border-white/10">
        {s.recentSales.map((x, i) => {
          const t = s.teams.find((tt) => tt.id === x.teamId);
          return (
            <li key={i} className="flex items-center justify-between px-4 py-2 text-sm">
              <span className="font-semibold text-white">{x.playerName}</span>
              <span className="text-slate-300">{t?.name}</span>
              <span className="tabular font-bold text-emerald-300">{money(x.amount)}</span>
            </li>
          );
        })}
        {!s.recentSales.length && <li className="px-4 py-6 text-center text-sm text-slate-400">No sales yet.</li>}
      </ul>
    </Card>
  );
}
