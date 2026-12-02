import { useQuery } from '@tanstack/react-query';
import { isRevealHighlight } from '@shared/sync';
import { RevealStage } from '../../components/reveal';
import clsx from 'clsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Gavel, Loader2, LogOut, Menu, Trophy } from 'lucide-react';
import { BID_BLOCK_MESSAGES, bidEligibility, checkBidAmount, quickBidAmounts, reservedFunds } from '@shared/rules';
import type { LiveSnapshot } from '@shared/types';
import { ROLE_LABELS } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { audio } from '../../lib/audio';
import { playEffect, useAudioSync } from '../../lib/effects';
import { newKey } from '../../lib/keys';
import { useCountdown, useLiveAuction, useRosters, useStartCountdown } from '../../lib/live';
import { Wordmark } from '../../components/brand';
import { Avatar, ConnectionPill, moneyOf, ResultBanner, SoundControls, StartCountdown, TeamBudgetGrid, TeamChip } from '../../components/live-widgets';
import { Button, Card, EmptyState, LoadingBlock, Modal, StatusBadge, Tabs } from '../../components/ui';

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
    <div className="stadium flex min-h-dvh flex-col">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-white/[0.08] bg-navy-950/70 px-3 py-2 backdrop-blur-xl">
        <Link to="/captain" aria-label="My auctions">
          <Wordmark compact iconOnlyOnMobile />
        </Link>
        <div className="flex items-center gap-1.5">
          {right}
          <Button size="sm" variant="ghost" aria-label={`Sign out ${me?.user.displayName ?? ''}`} icon={<LogOut className="size-4" />} onClick={() => void logout().then(() => navigate('/login'))} />
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col p-4">{children}</main>
    </div>
  );
}

function CaptainHome() {
  // Captains often sign in before the event is opened: keep checking, so the phone
  // moves into the event by itself once it is ready or starts (no refresh needed).
  const q = useQuery({ queryKey: ['captain-auctions'], queryFn: () => api.get<CaptainAuction[]>('/api/captain/auctions'), refetchInterval: 5000 });
  if (q.isLoading) return <Shell><LoadingBlock /></Shell>;
  const list = q.data ?? [];
  const active = list.filter((a) => ['READY', 'LIVE', 'PAUSED'].includes(a.status));
  // Only with a single open event: a captain in several events picks one here (status badges
  // update), and going back to this list must never bounce them into another event.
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
  const [moreOpen, setMoreOpen] = useState(false);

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
    <Shell
      right={
        <>
          <ConnectionPill conn={live.conn} synced={live.synced} />
          <SoundControls compact />
          <Button size="sm" variant="ghost" icon={<Menu className="size-4" />} onClick={() => setMoreOpen(true)} aria-label="More: my squad, teams and results">
            <span className="hidden sm:inline">More</span>
          </Button>
        </>
      }
    >
      {team && (
        <div className="app-card mb-3 flex items-center justify-between gap-3 px-4 py-2.5 lg:mx-auto lg:w-full lg:max-w-md" data-testid="team-strip">
          <TeamChip team={team} size="sm" className="min-w-0" />
          <div className="tabular shrink-0 text-right text-xs text-slate-300">
            <span className="text-sm font-extrabold text-emerald-300">{money(team.remaining)}</span> left · {team.squadCount}/{team.maxSquadSize}
          </div>
        </div>
      )}
      <div className="flex flex-1 flex-col">
        <BidTab s={s} live={live} remaining={remaining} celebrate={celebrate} onOpenMore={() => setMoreOpen(true)} />
      </div>
      <Modal open={moreOpen} onOpenChange={setMoreOpen} title={team?.name ?? 'Auction'} description="Your squad, every team's purse, and the results so far." wide>
        <Tabs
          tabs={[
            { value: 'squad', label: 'My Squad', content: <SquadTab s={s} teamId={live.myTeamId} rosters={rosters} /> },
            { value: 'teams', label: 'All Teams', content: <TeamsTab s={s} rosters={rosters} myTeamId={live.myTeamId} /> },
            { value: 'results', label: 'Results', content: <ResultsTab s={s} /> },
          ]}
        />
      </Modal>
    </Shell>
  );
}

type Live = ReturnType<typeof useLiveAuction<LiveSnapshot>>;

function BidTab({ s, live, remaining, celebrate, onOpenMore }: { s: LiveSnapshot; live: Live; remaining: number | null; celebrate: string | null; onOpenMore: () => void }) {
  const [inFlight, setInFlight] = useState(false);
  const startCountdown = useStartCountdown(s.auction.countdownMs, live.receivedAt, live.rtt);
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
  // Timer over and the event waits for the auctioneer: bidding stays closed until they decide.
  const held = lot?.status === 'LIVE' && s.rules.holdAtTimerEnd && remaining !== null && remaining <= 0;
  const blocked: string | null =
    live.conn !== 'live'
      ? BID_BLOCK_MESSAGES.OFFLINE
      : !live.synced
        ? BID_BLOCK_MESSAGES.SYNCING
        : inFlight
          ? BID_BLOCK_MESSAGES.IN_FLIGHT
          : elig.ok
            ? amountProblem
            : held
              ? 'Bidding closed. The auctioneer decides.'
              : BID_BLOCK_MESSAGES[elig.reason];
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
    const status = s.auction.status;
    const completed = status === 'COMPLETED';
    const paused = status === 'PAUSED' || s.auction.recoveryRequired;
    return (
      // Fills the screen below the team strip; content centred (laptops: a centred column).
      // Same order as the projector: countdown, reveal, complete, last result, up next, teams.
      <div className="flex flex-1 flex-col gap-3 lg:mx-auto lg:w-full lg:max-w-3xl">
        {startCountdown !== null && !completed ? (
          <div className="app-card flex flex-1 flex-col">
            <StartCountdown ms={startCountdown} compact />
          </div>
        ) : s.reveal ? (
          <div className="flex min-h-[70vh] flex-1 flex-col">
            <RevealStage snapshot={s} celebrate={celebrate === `reveal:${s.reveal.step}`} />
          </div>
        ) : completed ? (
          // The event is over: say so, even though the last player's result is still in the snapshot.
          <div className="app-card flex flex-1 flex-col items-center justify-center px-5 py-8 text-center" data-testid="complete-card">
            <Trophy className="size-14 text-gold-300" aria-hidden />
            <h2 className="display mt-4 text-3xl font-black uppercase text-white">Auction complete</h2>
            <p className="mt-2 text-slate-300">{s.progress.sold} players sold. Thanks for bidding!</p>
            {team && (
              <p className="tabular mt-4 text-sm text-slate-300">
                {team.name}: {team.squadCount} players, {money(team.spent)} spent
              </p>
            )}
            <Button className="mt-5" onClick={onOpenMore}>
              See my squad and the results
            </Button>
          </div>
        ) : s.lastResult ? (
          <div className="flex flex-1 flex-col justify-center">
            <ResultBanner result={s.lastResult} snapshot={s} celebrate={celebrate === s.lastResult.appearanceId} />
          </div>
        ) : !s.onDeck && status === 'LIVE' && !paused ? (
          // After the start countdown and between players: every team, like the projector.
          <PhoneTeams s={s} myTeamId={live.myTeamId} />
        ) : (
          <div className="app-card flex flex-1 flex-col items-center justify-center px-5 py-8 text-center" data-testid="waiting-card">
            {s.onDeck ? (
              <>
                <Avatar name={s.onDeck.playerName} photoUrl={s.onDeck.photoUrl} role={s.onDeck.role} size={128} className="ring-4 ring-emerald-400/40 shadow-[0_0_50px_rgb(16_185_129/0.3)]" />
                <div className="mt-5 text-xs font-bold uppercase tracking-[0.3em] text-gold-300">Up next</div>
                <h2 className="display mt-1 max-w-full break-words text-3xl font-black uppercase leading-tight text-white">{s.onDeck.playerName}</h2>
                <p className="mt-1 text-slate-300">
                  {ROLE_LABELS[s.onDeck.role]} · base <span className="tabular font-bold text-gold-300">{money(s.onDeck.basePrice)}</span>
                </p>
                <p className="mt-4 text-sm text-slate-400">Bidding opens shortly. Stay on this screen.</p>
              </>
            ) : (
              <>
                <div className="text-xl font-bold text-white">{paused ? 'The auction is paused' : status === 'LIVE' ? 'Waiting for the next player' : 'The auction starts soon'}</div>
                <p className="mt-2 max-w-xs text-sm text-slate-400">
                  {paused ? 'Stay on this screen: bidding resumes here automatically.' : status === 'LIVE' ? 'Stay on this screen: the next player appears here automatically.' : 'Stay on this screen: the countdown and the first player appear here automatically.'}
                </p>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  const mine = !!team && lot.leadingTeamId === team.id;
  const status = blocked ?? (leader ? `${leader.name} leads at ${money(lot.highestAmount)}` : `Opening bid · ${money(lot.basePrice)}`);

  return (
    <div className="flex flex-1 flex-col gap-3 text-center lg:mx-auto lg:w-full lg:max-w-md">
      <section className="app-card flex flex-1 flex-col items-center justify-center px-4 pb-6 pt-5" aria-label="Current player">
        <PhotoTimer lot={lot} remaining={remaining} held={held} total={Math.max(s.rules.playerTimerSec, Math.ceil((lot.remainingMs ?? 0) / 1000))} />
        <h1 className="display mt-6 max-w-full break-words text-3xl font-black uppercase leading-tight text-white sm:text-4xl">{lot.playerName}</h1>
        <p className="mt-1 text-sm text-slate-400">
          {ROLE_LABELS[lot.role]} · base <span className="tabular font-semibold text-slate-200">{money(lot.basePrice)}</span>
        </p>
      </section>

      <section className="app-card px-4 pb-4 pt-4" aria-label="Your bid">
        <button
          type="button"
          className="btn-3d h-24 sm:h-28"
          data-tone={mine ? 'leading' : undefined}
          disabled={!!blocked || inFlight}
          onClick={() => {
            audio.click();
            void bid();
          }}
          aria-describedby="bid-status"
          data-testid="bid-button"
        >
          {inFlight ? (
            <Loader2 className="size-9 animate-spin" aria-label="Sending your bid" />
          ) : mine ? (
            <>
              <span className="text-xs font-extrabold uppercase tracking-[0.3em]">You're leading</span>
              <span className="tabular display text-3xl font-black sm:text-4xl">{money(lot.highestAmount)}</span>
            </>
          ) : (
            <span className="tabular display flex items-center gap-3 text-3xl font-black sm:text-4xl">
              <Gavel className="size-8 shrink-0" aria-hidden />
              {amount !== null ? `Bid ${money(amount)}` : 'Bid'}
            </span>
          )}
        </button>
        <p id="bid-status" className="mt-4 min-h-5 text-sm text-slate-300" aria-live="polite">
          {status}
        </p>

        {jump && options.length > 0 && !blocked?.startsWith('Offline') && (
          showCustom || chosen !== null ? (
            <div className="mt-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3 text-left">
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
              <label className="mt-2 flex items-center gap-2 text-sm text-slate-300">
                Other
                <input
                  type="number"
                  inputMode="numeric"
                  min={elig.amount ?? undefined}
                  max={elig.maxBid}
                  step={s.rules.fixedIncrement}
                  value={custom}
                  placeholder={String(elig.amount ?? '')}
                  onChange={(e) => {
                    setCustom(e.target.value);
                    setChosen(e.target.value === '' ? null : Number(e.target.value));
                  }}
                  className="tabular h-10 min-w-0 flex-1 rounded-xl border border-white/15 bg-navy-950 px-3 text-white focus:border-emerald-400 focus:outline-none"
                  aria-label="Other bid amount"
                />
              </label>
              {amountProblem && <p className="mt-2 text-xs text-amber-200">{amountProblem}</p>}
            </div>
          ) : (
            <button type="button" className="mt-1 text-sm font-semibold text-emerald-300 hover:underline" onClick={() => setShowCustom(true)}>
              Bid a higher amount
            </button>
          )
        )}
      </section>
    </div>
  );
}

/**
 * "Meet the teams" on the captain phone (the projector shows the same moment):
 * every team in a slim card with logo, captain, purse left and squad, the
 * captain's own team highlighted. Six teams fit a 375×667 phone without scrolling.
 */
function PhoneTeams({ s, myTeamId }: { s: LiveSnapshot; myTeamId: string | null }) {
  const money = moneyOf(s);
  return (
    <section className="app-card flex flex-1 flex-col px-4 py-5" aria-label="Meet the teams" data-testid="teams-showcase">
      <div className="text-center">
        <h2 className="display text-2xl font-black uppercase leading-none text-white">Meet the teams</h2>
        <p className="mt-1.5 text-sm text-slate-400">Next player coming up. Stay on this screen.</p>
      </div>
      <ul className="mt-4 flex flex-1 flex-col justify-center gap-2">
        {s.teams.map((t) => {
          const mine = t.id === myTeamId;
          return (
            <li
              key={t.id}
              data-testid="team-card"
              className={clsx('relative flex min-w-0 items-center gap-3 overflow-hidden rounded-xl border py-2 pl-4 pr-3', mine ? 'border-emerald-400/50 bg-emerald-500/10' : 'border-white/[0.08] bg-white/[0.03]')}
            >
              <span className="absolute inset-y-0 left-0 w-1" style={{ background: t.primaryColor }} aria-hidden />
              {t.logoUrl ? (
                <img src={t.logoUrl} alt="" className="size-10 shrink-0 rounded-lg object-contain p-0.5" style={{ background: t.primaryColor }} />
              ) : (
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg text-sm font-black" style={{ background: t.primaryColor, color: t.secondaryColor }} aria-hidden>
                  {t.shortName}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate font-bold text-white">{t.name}</div>
                {mine ? (
                  <div className="truncate text-xs font-semibold text-emerald-300">Your team</div>
                ) : (
                  t.captainName && <div className="truncate text-xs text-slate-400">Captain · {t.captainName}</div>
                )}
              </div>
              <div className="shrink-0 text-right">
                <div className="tabular text-sm font-extrabold text-emerald-300">{t.remaining === null ? '—' : money(t.remaining)}</div>
                <div className="tabular text-xs text-slate-400">
                  {t.squadCount}/{t.maxSquadSize} players
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The player's photo inside the countdown ring: one picture, two answers (who and how long). */
function PhotoTimer({ lot, remaining, held, total }: { lot: NonNullable<LiveSnapshot['lot']>; remaining: number | null; held: boolean; total: number }) {
  const size = typeof window === 'undefined' ? 200 : Math.round(Math.max(132, Math.min(220, window.innerWidth * 0.52, window.innerHeight * 0.27)));
  const stroke = 9;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const secs = remaining === null ? null : Math.max(0, Math.ceil(remaining / 1000));
  const paused = lot.status === 'PAUSED';
  const frac = remaining === null ? 1 : Math.max(0, Math.min(1, remaining / Math.max(1, total * 1000)));
  const color = paused ? '#94a3b8' : secs !== null && secs <= 5 ? '#fb7185' : secs !== null && secs <= 10 ? '#fbbf24' : '#34d399';
  const inset = stroke + 7;
  return (
    <div className="relative" style={{ width: size, height: size }} role="timer" aria-label={paused ? 'Paused' : secs !== null ? `${secs} seconds left` : 'Timer'}>
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgb(255 255 255 / 0.1)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - frac)}
          style={{ transition: 'stroke-dashoffset 0.3s linear, stroke 0.3s' }}
        />
      </svg>
      <div className="absolute" style={{ inset }}>
        <Avatar name={lot.playerName} photoUrl={lot.photoUrl} role={lot.role} size={size - inset * 2} />
      </div>
      <span className="tabular absolute -bottom-3 left-1/2 -translate-x-1/2 rounded-full px-3 py-0.5 text-sm font-black shadow-lg" style={{ background: color, color: '#04121f' }}>
        {paused ? 'Paused' : held ? 'Closed' : secs !== null ? `${secs}s` : '—'}
      </span>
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
