import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import clsx from 'clsx';
import { Clock, Pause, Trophy } from 'lucide-react';
import type { LiveSnapshot, RostersPayload } from '@shared/types';
import { ROLE_LABELS } from '@shared/types';
import { formatPoints } from '@shared/format';
import { LogoMark, StadiumArt } from './brand';
import { Avatar, Countdown, moneyOf, PlayerCard, ResultBanner, SalesTicker, StartCountdown, TeamBudgetGrid, TeamChip } from './live-widgets';
import { RevealStage } from './reveal';
import { Bump } from './ui';
import type { ConnState } from '../lib/live';

export interface ProjectorProps {
  snapshot: LiveSnapshot;
  remainingMs: number | null;
  conn: ConnState;
  rosters?: RostersPayload | null;
  celebrate?: string | null;
  showSquads?: boolean;
  preview?: boolean;
  /**
   * Display controls (sound, squads, fullscreen). On large screens they sit in
   * the bottom bar beside the sales ticker so they never cover team budgets.
   */
  controls?: ReactNode;
  /** Start-of-event countdown still running (ms), from useStartCountdown. */
  countdownMs?: number | null;
}

/** 16:9 broadcast layout (1920×1080 target) that also reflows for phones. */
export function ProjectorView({ snapshot: s, remainingMs, conn, rosters, celebrate, showSquads, preview, controls, countdownMs }: ProjectorProps) {
  const money = moneyOf(s);
  const lot = s.lot;
  const leader = s.teams.find((t) => t.id === lot?.leadingTeamId);
  const status = s.auction.status;
  const completed = status === 'COMPLETED';
  const paused = status === 'PAUSED';
  const done = s.progress.sold + s.progress.unsold;
  const vh = useViewportHeight(preview ? 1080 : undefined);
  const avatarSize = Math.round(Math.max(110, Math.min(220, vh * 0.22)));
  const timerSize = Math.round(Math.max(96, Math.min(180, vh * 0.17)));
  const counting = !!countdownMs && !completed;
  const showcase = !counting && status === 'LIVE' && !lot && !s.onDeck && !s.lastResult && !showSquads;
  const sideTeams = s.display.showBudgets && !(showSquads || completed) && !counting && !showcase;
  return (
    <div className={clsx('stadium pitch-lines relative flex flex-col overflow-hidden text-white', preview ? 'h-full' : 'min-h-dvh lg:h-dvh')}>
      {s.auction.backgroundUrl && <BackgroundImage url={s.auction.backgroundUrl} dim={s.display.backgroundDim ?? 60} />}
      {/* Header */}
      <header className="relative z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-white/[0.08] bg-navy-950/60 px-4 py-3 backdrop-blur-xl sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          {s.auction.companyLogoUrl ? <img src={s.auction.companyLogoUrl} alt="" className="h-12 w-auto max-w-40 object-contain" /> : <LogoMark className="size-12" />}
          <div className="min-w-0 leading-tight">
            <div className="display truncate text-lg font-black uppercase tracking-tight sm:text-xl md:text-2xl">{s.auction.name}</div>
            <div className="text-xs font-semibold uppercase tracking-[0.2em] text-gold-400">
              {s.auction.companyName} · {s.auction.productName.split('—')[0]?.trim()}
              {s.auction.season ? ` · ${s.auction.season}` : ''}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span className="rounded-full border border-white/10 bg-white/10 px-3 py-1 font-bold">Round {s.auction.currentRound}</span>
          <span className="tabular font-semibold text-slate-300">
            {done}/{s.progress.total} auctioned · <span className="text-emerald-300">{s.progress.sold} sold</span> · <span className="text-rose-300">{s.progress.unsold} unsold</span>
          </span>
          {conn !== 'live' && <span className="rounded-full bg-amber-500/20 px-3 py-1 text-xs font-bold text-amber-200">{conn === 'offline' ? 'Offline' : 'Reconnecting…'}</span>}
        </div>
        <div className="absolute inset-x-0 bottom-0 h-1 bg-white/5">
          <div className="h-full bg-gradient-to-r from-emerald-400 to-gold-400 shadow-[0_0_12px_rgb(245_197_66/0.6)] transition-all duration-700" style={{ width: `${s.progress.total ? (done / s.progress.total) * 100 : 0}%` }} />
        </div>
      </header>

      {/* Main stage. On large screens the teams sit in a column on the right. */}
      <main
        className={clsx(
          'relative z-10 flex min-h-0 flex-1 flex-col gap-3 p-3 sm:gap-4 sm:p-4 lg:p-5',
          sideTeams && 'lg:grid lg:grid-cols-[minmax(0,1fr)_var(--teams-col)] lg:grid-rows-[minmax(0,1fr)] lg:gap-5',
        )}
        style={sideTeams ? ({ '--teams-col': s.teams.length > 6 ? 'clamp(20rem, 30vw, 40rem)' : 'clamp(17rem, 22vw, 27rem)' } as CSSProperties) : undefined}
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 sm:gap-4">
        {s.auction.recoveryRequired || paused ? (
          <StatusScreen icon={<Pause className="size-16 text-amber-300" />} title="Auction paused" subtitle={s.auction.recoveryRequired ? 'A short technical pause — bidding resumes shortly.' : s.auction.pauseReason ?? 'Bidding will resume shortly.'}>
            {lot && <div className="mt-6"><PlayerCard lot={lot} money={money} /></div>}
            {lot && <div className="mt-4 text-2xl">Current bid <span className="tabular font-black text-gold-300">{lot.highestAmount !== null ? money(lot.highestAmount) : '—'}</span> {leader && <TeamChip team={leader} />}</div>}
          </StatusScreen>
        ) : counting ? (
          <StartCountdown ms={countdownMs!} />
        ) : completed && s.reveal && !showSquads ? (
          <RevealStage snapshot={s} celebrate={celebrate === `reveal:${s.reveal.step}`} />
        ) : completed && !showSquads ? (
          <StatusScreen icon={<Trophy className="size-16 text-gold-300" />} title="Auction complete" subtitle={`${s.progress.sold} players sold. Thank you for joining!`} />
        ) : showSquads || completed ? (
          <FinalSquads snapshot={s} rosters={rosters} />
        ) : lot ? (
          // Player on top; price and timer underneath (teams have the right-hand column).
          <div className="flex min-h-0 flex-1 flex-col gap-3 sm:gap-4">
            <section className="glass flex min-h-0 min-w-0 flex-1 flex-col justify-center overflow-hidden rounded-3xl p-5 md:p-7" aria-label="Current player">
              <PlayerCard lot={lot} money={money} large avatarSize={avatarSize} />
            </section>
            <section className="grid shrink-0 gap-3 sm:gap-4 md:grid-cols-[minmax(0,1fr)_auto]" aria-label="Bidding">
              <div className={clsx('flex min-w-0 flex-col items-center justify-center rounded-3xl p-4 text-center lg:p-5', leader ? 'glass ring-animated bg-gradient-to-b from-gold-400/15 to-transparent' : 'glass')}>
                <div className="text-xs font-bold uppercase tracking-[0.3em] text-slate-300 sm:text-sm">{lot.highestAmount !== null ? 'Highest bid' : 'Opening at base price'}</div>
                <div className="tabular display mt-1 max-w-full font-black leading-none text-[clamp(2.5rem,min(9vh,5.5vw),7.5rem)]" aria-live="polite">
                  <Bump value={lot.highestAmount}>
                    <span className="text-gold-shine">{money(lot.highestAmount ?? lot.basePrice)}</span>
                  </Bump>
                </div>
                <div className="mt-2 min-h-10">{leader ? <Bump value={leader.id}><TeamChip team={leader} size={vh < 820 ? 'md' : 'lg'} wrap /></Bump> : <span className="text-lg text-slate-400 sm:text-xl">Waiting for the first bid</span>}</div>
                {lot.status === 'LIVE' && s.rules.holdAtTimerEnd && remainingMs !== null && remainingMs <= 0 ? (
                  <div className="mt-2 text-base font-bold text-gold-300" data-testid="bidding-closed">Bidding closed. The auctioneer decides.</div>
                ) : (
                  <div className="mt-2 text-sm text-slate-400">{s.rules.allowJumpBids ? 'Next bid from' : 'Next bid'} {money(lot.nextBidAmount)} · {lot.bidCount} bids</div>
                )}
              </div>
              <div className="glass flex flex-wrap items-center justify-center gap-4 rounded-3xl p-3 sm:gap-6 sm:p-4">
                <Countdown remainingMs={remainingMs} total={Math.max(s.rules.playerTimerSec, Math.ceil((lot.remainingMs ?? 0) / 1000))} status={lot.status} size={timerSize} />
                {s.display.showRecentBids && lot.recentBids.length > 0 && (
                  <ol className="hidden space-y-1 text-left text-sm sm:block lg:hidden xl:block" aria-label="Recent bids">
                    {lot.recentBids.slice(0, 5).map((b) => {
                      const t = s.teams.find((x) => x.id === b.teamId);
                      return (
                        <li key={b.sequence} className="flex items-center gap-2">
                          <span className="tabular w-24 shrink-0 text-right font-bold text-white">{money(b.amount)}</span>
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
          <div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col justify-center">
            <ResultBanner result={s.lastResult} snapshot={s} celebrate={celebrate === s.lastResult.appearanceId} fitHeight={vh} />
          </div>
        ) : s.onDeck ? (
          <StatusScreen icon={<Clock className="size-14 text-emerald-300" />} title="Up next" subtitle="Bidding opens shortly">
            <div className="mt-6 flex flex-col items-center gap-4 animate-slide-up">
              <Avatar name={s.onDeck.playerName} photoUrl={s.onDeck.photoUrl} role={s.onDeck.role} size={avatarSize} className="ring-4 ring-emerald-400/50 shadow-[0_0_60px_rgb(16_185_129/0.35)]" />
              <div className="display text-center text-[clamp(2rem,6vh,3.5rem)] font-black uppercase leading-none">{s.onDeck.playerName}</div>
              <div className="text-xl text-slate-300">{ROLE_LABELS[s.onDeck.role]} · base {money(s.onDeck.basePrice)}</div>
            </div>
          </StatusScreen>
        ) : showcase ? (
          <TeamsShowcase s={s} />
        ) : (
          <StatusScreen icon={<StadiumArt className="w-72" />} title={status === 'LIVE' ? 'Next player coming up' : 'Welcome to the auction'} subtitle={status === 'LIVE' ? 'The auctioneer is selecting the next player.' : 'The auction will begin shortly. Grab a seat!'} />
        )}

        </div>

        {sideTeams && (
          <>
            {/* Large screens: every team in a column on the right. */}
            <aside className="hidden min-h-0 min-w-0 flex-col lg:flex" aria-label="Team budgets">
              <TeamBudgetGrid snapshot={s} variant="column" />
            </aside>
            {/* Phones and tablets: a strip under the stage that never shrinks. */}
            <div className="shrink-0 lg:hidden">
              <TeamBudgetGrid snapshot={s} variant="strip" />
            </div>
          </>
        )}
      </main>

      {(s.display.showSalesTicker || controls) && (
        <footer className="relative z-10 shrink-0 border-t border-white/[0.08] bg-navy-950/70 backdrop-blur-xl">
          <div className="flex items-center">
            <div className="min-w-0 flex-1">{s.display.showSalesTicker && <SalesTicker snapshot={s} />}</div>
            {controls && <div className="hidden shrink-0 py-1 pr-3 pl-2 lg:block">{controls}</div>}
          </div>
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
    <div className="glass page-enter flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden rounded-3xl p-6 text-center sm:p-8">
      {icon}
      <h2 className="display text-gradient mt-4 text-3xl font-black uppercase sm:text-4xl md:text-6xl">{title}</h2>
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
          <div key={t.id} className="glass min-w-0 rounded-2xl p-4">
            <div className="flex items-center justify-between">
              <TeamChip team={t} />
              <span className="tabular text-sm text-slate-300">
                {t.squadCount} players{t.spent !== null ? ` · ${money(t.spent)}` : ''}
              </span>
            </div>
            <ul className="mt-3 space-y-1.5">
              {players.map((p, i) => (
                <li key={i} className="flex items-center gap-2 text-sm">
                  <Avatar name={p.name} photoUrl={p.photoUrl} role={p.role ?? undefined} size={26} className={p.isCaptain ? 'ring-gold-400/70' : ''} />
                  <span className="flex-1 truncate font-semibold">{p.name}</span>
                  {p.isCaptain ? <span className="rounded-full bg-gold-400/20 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-gold-300">Captain</span> : <span className="text-xs text-slate-400">{p.role ? ROLE_LABELS[p.role] : ''}</span>}
                  <span className="tabular w-20 text-right font-bold text-emerald-300">{p.isCaptain ? '—' : money(p.amount)}</span>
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

/** Current viewport height (or a fixed value for scaled previews). */
function useViewportHeight(fixed?: number) {
  const [h, setH] = useState(() => fixed ?? (typeof window === 'undefined' ? 1080 : window.innerHeight));
  useEffect(() => {
    if (fixed) return;
    const on = () => setH(window.innerHeight);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [fixed]);
  return fixed ?? h;
}

/** Uploaded background image, darkened by the event's "darken" setting so text stays readable. */
function BackgroundImage({ url, dim }: { url: string; dim: number }) {
  const a = (v: number) => Math.max(0, Math.min(95, v)) / 100;
  return (
    <>
      <div className="pointer-events-none absolute inset-0 bg-cover bg-center" style={{ backgroundImage: `url("${url}")` }} aria-hidden />
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: `linear-gradient(180deg, rgb(3 9 22 / ${a(dim + 15)}) 0%, rgb(3 9 22 / ${a(dim)}) 35%, rgb(3 9 22 / ${a(dim)}) 65%, rgb(3 9 22 / ${a(dim + 20)}) 100%)` }}
        aria-hidden
      />
    </>
  );
}

/**
 * "Meet the teams": every team in a card (logo, name, captain, purse, squad),
 * shown after the start countdown and whenever the stage is waiting for the
 * next player.
 */
function TeamsShowcase({ s }: { s: LiveSnapshot }) {
  const money = moneyOf(s);
  const n = s.teams.length;
  const cols = n <= 4 ? Math.max(n, 1) : n <= 6 ? 3 : 4;
  const compact = n > 8;
  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Meet the teams" data-testid="teams-showcase">
      <div className="text-center">
        <div className="reveal-in text-xs font-bold uppercase tracking-[0.35em] text-gold-300 sm:text-sm">{s.auction.name}</div>
        <h2 className="reveal-in display text-gradient mt-1 font-black uppercase leading-none" style={{ fontSize: 'clamp(2rem, 6.5vh, 4.25rem)', animationDelay: '0.1s' }}>
          Meet the teams
        </h2>
        <p className="reveal-in mt-1.5 text-slate-300" style={{ animationDelay: '0.2s' }}>
          Next player coming up…
        </p>
      </div>
      <div
        className="mt-[3vh] grid min-h-0 flex-1 grid-cols-1 content-center gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(var(--cols),minmax(0,1fr))] lg:gap-4"
        style={{ '--cols': cols } as CSSProperties}
      >
        {s.teams.map((t, i) => (
          <article
            key={t.id}
            data-testid="team-card"
            className="reveal-in glass relative min-w-0 overflow-hidden rounded-3xl border border-white/10"
            style={{ animationDelay: `${0.3 + i * 0.12}s`, padding: compact ? '0.9rem' : 'clamp(1rem, 2.4vh, 1.6rem)' }}
          >
            <div className="pointer-events-none absolute inset-0 opacity-60" style={{ background: `radial-gradient(circle at 12% 0%, ${t.primaryColor}70, transparent 62%)` }} aria-hidden />
            <span className="absolute inset-x-0 top-0 h-1" style={{ background: `linear-gradient(90deg, ${t.primaryColor}, ${t.secondaryColor})` }} aria-hidden />
            <div className="relative flex min-w-0 items-center gap-3">
              {t.logoUrl ? (
                <img src={t.logoUrl} alt="" className="shrink-0 rounded-2xl object-contain p-1" style={{ width: compact ? 48 : 'clamp(52px, 8vh, 84px)', height: compact ? 48 : 'clamp(52px, 8vh, 84px)', background: t.primaryColor }} />
              ) : (
                <span className="flex shrink-0 items-center justify-center rounded-2xl font-black" style={{ width: compact ? 48 : 'clamp(52px, 8vh, 84px)', height: compact ? 48 : 'clamp(52px, 8vh, 84px)', background: t.primaryColor, color: t.secondaryColor, fontSize: compact ? 16 : 'clamp(18px, 2.6vh, 26px)' }} aria-hidden>
                  {t.shortName}
                </span>
              )}
              <div className="min-w-0">
                <div className="display truncate font-black uppercase leading-tight text-white" style={{ fontSize: compact ? '1.05rem' : 'clamp(1.15rem, 2.8vh, 1.8rem)' }}>
                  {t.name}
                </div>
                {t.captainName && <div className="truncate text-sm text-slate-300">Captain · {t.captainName}</div>}
              </div>
            </div>
            <div className="relative mt-3 grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-white/10 bg-white/[0.05] px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-400">Purse</div>
                <div className="tabular truncate font-extrabold text-emerald-300" style={{ fontSize: compact ? '0.95rem' : 'clamp(1rem, 2.2vh, 1.4rem)' }}>{t.remaining === null ? '—' : money(t.remaining)}</div>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.05] px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-400">Squad</div>
                <div className="tabular font-extrabold text-white" style={{ fontSize: compact ? '0.95rem' : 'clamp(1rem, 2.2vh, 1.4rem)' }}>
                  {t.squadCount}/{t.maxSquadSize}
                </div>
              </div>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
