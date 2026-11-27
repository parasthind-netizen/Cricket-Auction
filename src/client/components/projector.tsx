import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Clock, Pause, Trophy } from 'lucide-react';
import type { LiveSnapshot, RostersPayload } from '@shared/types';
import { ROLE_LABELS } from '@shared/types';
import { formatPoints } from '@shared/format';
import { LogoMark, StadiumArt } from './brand';
import { Avatar, Countdown, moneyOf, PlayerCard, ResultBanner, SalesTicker, TeamBudgetGrid, TeamChip } from './live-widgets';
import type { ConnState } from '../lib/live';

export interface ProjectorProps {
  snapshot: LiveSnapshot;
  remainingMs: number | null;
  conn: ConnState;
  rosters?: RostersPayload | null;
  celebrate?: string | null;
  showSquads?: boolean;
  preview?: boolean;
}

/** 16:9 broadcast layout (1920×1080 target) that also reflows for phones. */
export function ProjectorView({ snapshot: s, remainingMs, conn, rosters, celebrate, showSquads, preview }: ProjectorProps) {
  const money = moneyOf(s);
  const lot = s.lot;
  const leader = s.teams.find((t) => t.id === lot?.leadingTeamId);
  const status = s.auction.status;
  const completed = status === 'COMPLETED';
  const paused = status === 'PAUSED';
  const done = s.progress.sold + s.progress.unsold;
  return (
    <div className={clsx('stadium stadium-beams pitch-lines relative flex flex-col overflow-hidden text-white', preview ? 'h-full' : 'min-h-screen')}>
      {/* Header */}
      <header className="relative z-10 flex flex-wrap items-center justify-between gap-4 border-b border-white/10 bg-navy-950/60 px-6 py-3 backdrop-blur">
        <div className="flex items-center gap-3">
          {s.auction.companyLogoUrl ? <img src={s.auction.companyLogoUrl} alt="" className="h-12 w-auto max-w-40 object-contain" /> : <LogoMark className="size-12" />}
          <div className="leading-tight">
            <div className="display text-xl font-black uppercase tracking-tight md:text-2xl">{s.auction.name}</div>
            <div className="text-xs font-semibold uppercase tracking-[0.2em] text-gold-400">
              {s.auction.companyName} · {s.auction.productName.split('—')[0]?.trim()}
              {s.auction.season ? ` · ${s.auction.season}` : ''}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <span className="rounded-full bg-white/10 px-3 py-1 font-bold">Round {s.auction.currentRound}</span>
          <span className="tabular font-semibold text-slate-300">
            {done}/{s.progress.total} auctioned · <span className="text-emerald-300">{s.progress.sold} sold</span> · <span className="text-rose-300">{s.progress.unsold} unsold</span>
          </span>
          {conn !== 'live' && <span className="rounded-full bg-amber-500/20 px-3 py-1 text-xs font-bold text-amber-200">{conn === 'offline' ? 'Offline' : 'Reconnecting…'}</span>}
        </div>
        <div className="absolute inset-x-0 bottom-0 h-1 bg-white/5">
          <div className="h-full bg-gradient-to-r from-emerald-400 to-gold-400 transition-all" style={{ width: `${s.progress.total ? (done / s.progress.total) * 100 : 0}%` }} />
        </div>
      </header>

      {/* Main stage */}
      <main className="relative z-10 flex flex-1 flex-col gap-4 p-4 md:p-6">
        {s.auction.recoveryRequired || paused ? (
          <StatusScreen icon={<Pause className="size-16 text-amber-300" />} title="Auction paused" subtitle={s.auction.recoveryRequired ? 'A short technical pause — bidding resumes shortly.' : s.auction.pauseReason ?? 'Bidding will resume shortly.'}>
            {lot && <div className="mt-6"><PlayerCard lot={lot} money={money} /></div>}
            {lot && <div className="mt-4 text-2xl">Current bid <span className="tabular font-black text-gold-300">{lot.highestAmount !== null ? money(lot.highestAmount) : '—'}</span> {leader && <TeamChip team={leader} />}</div>}
          </StatusScreen>
        ) : completed && !showSquads ? (
          <StatusScreen icon={<Trophy className="size-16 text-gold-300" />} title="Auction complete" subtitle={`${s.progress.sold} players sold. Thank you for joining!`} />
        ) : showSquads || completed ? (
          <FinalSquads snapshot={s} rosters={rosters} />
        ) : lot ? (
          <div className="grid flex-1 gap-4 lg:grid-cols-[1.35fr_1fr]">
            <section className="flex flex-col justify-center rounded-3xl border border-white/10 bg-navy-900/70 p-6 md:p-8" aria-label="Current player">
              <PlayerCard lot={lot} money={money} large />
            </section>
            <section className="flex flex-col gap-4" aria-label="Bidding">
              <div className={clsx('flex flex-1 flex-col items-center justify-center rounded-3xl border p-6 text-center', leader ? 'border-gold-400/50 bg-gradient-to-b from-gold-400/10 to-transparent animate-glow' : 'border-white/10 bg-navy-900/70')}>
                <div className="text-sm font-bold uppercase tracking-[0.3em] text-slate-300">{lot.highestAmount !== null ? 'Highest bid' : 'Opening at base price'}</div>
                <div className="tabular display mt-2 text-6xl font-black text-gold-300 md:text-8xl xl:text-9xl" aria-live="polite">{money(lot.highestAmount ?? lot.basePrice)}</div>
                <div className="mt-4 min-h-14">{leader ? <TeamChip team={leader} size="lg" /> : <span className="text-xl text-slate-400">Waiting for the first bid</span>}</div>
                <div className="mt-2 text-sm text-slate-400">{s.rules.allowJumpBids ? 'Next bid from' : 'Next bid'} {money(lot.nextBidAmount)} · {lot.bidCount} bids</div>
              </div>
              <div className="flex items-center justify-center gap-6 rounded-3xl border border-white/10 bg-navy-900/70 p-4">
                <Countdown remainingMs={remainingMs} total={Math.max(s.rules.playerTimerSec, Math.ceil((lot.remainingMs ?? 0) / 1000))} status={lot.status} size={preview ? 110 : 180} />
                {s.display.showRecentBids && lot.recentBids.length > 0 && (
                  <ol className="space-y-1 text-left text-sm" aria-label="Recent bids">
                    {lot.recentBids.slice(0, 5).map((b) => {
                      const t = s.teams.find((x) => x.id === b.teamId);
                      return (
                        <li key={b.sequence} className="flex items-center gap-2">
                          <span className="tabular w-20 text-right font-bold text-white">{money(b.amount)}</span>
                          <span className="truncate text-slate-300">{t?.shortName ?? ''} {t?.name}</span>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            </section>
          </div>
        ) : s.lastResult ? (
          <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-center">
            <ResultBanner result={s.lastResult} snapshot={s} celebrate={celebrate === s.lastResult.appearanceId} />
          </div>
        ) : s.onDeck ? (
          <StatusScreen icon={<Clock className="size-14 text-emerald-300" />} title="Up next" subtitle="Bidding opens shortly">
            <div className="mt-6 flex flex-col items-center gap-4 animate-slide-up">
              <Avatar name={s.onDeck.playerName} photoUrl={s.onDeck.photoUrl} role={s.onDeck.role} size={200} className="ring-4 ring-emerald-400/50" />
              <div className="display text-5xl font-black uppercase">{s.onDeck.playerName}</div>
              <div className="text-xl text-slate-300">{ROLE_LABELS[s.onDeck.role]} · base {money(s.onDeck.basePrice)}</div>
            </div>
          </StatusScreen>
        ) : (
          <StatusScreen icon={<StadiumArt className="w-72" />} title={status === 'LIVE' ? 'Next player coming up' : 'Welcome to the auction'} subtitle={status === 'LIVE' ? 'The auctioneer is selecting the next player.' : 'The auction will begin shortly. Grab a seat!'} />
        )}

        {s.display.showBudgets && !(showSquads || completed) && <TeamBudgetGrid snapshot={s} />}
      </main>

      {s.display.showSalesTicker && (
        <footer className="relative z-10 border-t border-white/10 bg-navy-950/80">
          <SalesTicker snapshot={s} />
          {s.auction.sponsorText && <div className="border-t border-white/5 px-6 py-1 text-center text-xs text-slate-400">{s.auction.sponsorText}</div>}
        </footer>
      )}
      <p className="sr-only" aria-live="assertive">
        {s.lastResult && !lot ? `${s.lastResult.playerName} ${s.lastResult.outcome.toLowerCase()}${s.lastResult.amount ? ` for ${formatPoints(s.lastResult.amount, s.auction.currencyMode, s.auction.inrPerPoint)}` : ''}` : ''}
      </p>
    </div>
  );
}

function StatusScreen({ icon, title, subtitle, children }: { icon: React.ReactNode; title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center rounded-3xl border border-white/10 bg-navy-900/60 p-8 text-center">
      {icon}
      <h2 className="display mt-4 text-4xl font-black uppercase md:text-6xl">{title}</h2>
      {subtitle && <p className="mt-2 text-lg text-slate-300 md:text-xl">{subtitle}</p>}
      {children}
    </div>
  );
}

export function FinalSquads({ snapshot, rosters }: { snapshot: LiveSnapshot; rosters?: RostersPayload | null }) {
  const money = moneyOf(snapshot);
  return (
    <div className="grid flex-1 gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label="Final squads">
      {snapshot.teams.map((t) => {
        const players = rosters?.rosters.find((r) => r.teamId === t.id)?.players ?? [];
        return (
          <div key={t.id} className="rounded-2xl border border-white/10 bg-navy-900/70 p-4">
            <div className="flex items-center justify-between">
              <TeamChip team={t} />
              <span className="tabular text-sm text-slate-300">
                {t.squadCount} players{t.spent !== null ? ` · ${money(t.spent)}` : ''}
              </span>
            </div>
            <ul className="mt-3 space-y-1.5">
              {players.map((p, i) => (
                <li key={i} className="flex items-center gap-2 text-sm">
                  <Avatar name={p.name} photoUrl={p.photoUrl} role={p.role} size={26} />
                  <span className="flex-1 truncate font-semibold">{p.name}</span>
                  <span className="text-xs text-slate-400">{ROLE_LABELS[p.role]}</span>
                  <span className="tabular w-20 text-right font-bold text-emerald-300">{money(p.amount)}</span>
                </li>
              ))}
              {!players.length && <li className="text-sm text-slate-500">{snapshot.display.showRosters ? 'No players yet' : 'Squads are not published'}</li>}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/** Renders children at 1920×1080 and scales them to the container width. */
export function ScaledPreview({ children }: { children: React.ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.3);
  useEffect(() => {
    const el = outer.current;
    if (!el) return;
    const update = () => setScale(el.clientWidth / 1920);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={outer} className="relative aspect-video w-full overflow-hidden rounded-xl border border-white/10" aria-label="Projector preview">
      <div className="pointer-events-none absolute left-0 top-0 h-[1080px] w-[1920px] origin-top-left" style={{ transform: `scale(${scale})` }} inert>
        {children}
      </div>
    </div>
  );
}
