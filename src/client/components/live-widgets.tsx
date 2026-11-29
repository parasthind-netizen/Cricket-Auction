import clsx from 'clsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pause, Volume2, VolumeX, Wifi, WifiOff, Loader2, Square } from 'lucide-react';
import { formatCountdown, formatPoints, initials } from '@shared/format';
import type { CurrencyMode, LiveSnapshot, LotResult, PlayerRole, PublicLot, PublicTeam } from '@shared/types';
import { ROLE_LABELS } from '@shared/types';
import { audio, useAudioState } from '../lib/audio';
import type { ConnState } from '../lib/live';
import { Button } from './ui';

export function Money({ value, mode, rate, className }: { value: number | null | undefined; mode?: CurrencyMode; rate?: number; className?: string }) {
  return <span className={clsx('tabular', className)}>{formatPoints(value ?? null, mode, rate)}</span>;
}

export function moneyOf(s: LiveSnapshot | null) {
  return (v: number | null | undefined) => formatPoints(v ?? null, s?.auction.currencyMode, s?.auction.inrPerPoint);
}

// Flat painted colours per role, chosen to sit on scoreboard green.
const ROLE_COLORS: Record<PlayerRole, string> = {
  BATSMAN: 'bg-[#2f5d77]',
  BOWLER: 'bg-[#8b3a2e]',
  ALL_ROUNDER: 'bg-board-500',
  WICKETKEEPER: 'bg-straw-500',
};

export function Avatar({ name, photoUrl, role, size = 48, className }: { name: string; photoUrl?: string | null; role?: PlayerRole; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [photoUrl]);
  const style = { width: size, height: size, fontSize: Math.max(12, size * 0.36) };
  if (photoUrl && !failed) {
    return <img src={photoUrl} alt="" width={size} height={size} onError={() => setFailed(true)} className={clsx('shrink-0 rounded-full object-cover ring-2 ring-white/20', className)} style={style} />;
  }
  return (
    <div className={clsx('display flex shrink-0 items-center justify-center rounded-full font-black text-cream-100 ring-2 ring-cream-300/20', ROLE_COLORS[role ?? 'ALL_ROUNDER'], className)} style={style} aria-hidden>
      {initials(name)}
    </div>
  );
}

export function TeamChip({ team, size = 'md', className, wrap }: { team: Pick<PublicTeam, 'name' | 'shortName' | 'primaryColor' | 'secondaryColor' | 'logoUrl'> | undefined | null; size?: 'sm' | 'md' | 'lg'; className?: string; wrap?: boolean }) {
  if (!team) return <span className="text-slate-400">—</span>;
  const dim = size === 'lg' ? 'size-14 text-lg' : size === 'sm' ? 'size-6 text-[10px]' : 'size-9 text-xs';
  return (
    <span className={clsx('inline-flex min-w-0 items-center gap-2', className)}>
      {team.logoUrl ? (
        <img src={team.logoUrl} alt="" className={clsx('shrink-0 rounded-lg object-contain', dim)} style={{ background: team.primaryColor }} />
      ) : (
        <span className={clsx('flex shrink-0 items-center justify-center rounded-lg font-black', dim)} style={{ background: team.primaryColor, color: team.secondaryColor }} aria-hidden>
          {team.shortName}
        </span>
      )}
      <span className={clsx('min-w-0 font-bold leading-tight', wrap ? 'break-words' : 'truncate', size === 'lg' ? 'text-2xl' : size === 'sm' ? 'text-xs' : 'text-sm')}>{team.name}</span>
    </span>
  );
}

export function ConnectionPill({ conn, synced }: { conn: ConnState; synced: boolean }) {
  const map: Record<ConnState, { label: string; cls: string; icon: React.ReactNode }> = {
    live: { label: synced ? 'Live' : 'Syncing', cls: 'bg-cream-500/15 text-cream-300 ring-cream-400/40', icon: <Wifi className="size-3.5" /> },
    connecting: { label: 'Connecting', cls: 'bg-sky-500/15 text-sky-300 ring-sky-400/40', icon: <Loader2 className="size-3.5 animate-spin" /> },
    reconnecting: { label: 'Reconnecting', cls: 'bg-amber-500/15 text-amber-300 ring-amber-400/40', icon: <Loader2 className="size-3.5 animate-spin" /> },
    offline: { label: 'Offline', cls: 'bg-rose-500/15 text-rose-300 ring-rose-400/40', icon: <WifiOff className="size-3.5" /> },
    error: { label: 'Disconnected', cls: 'bg-rose-500/15 text-rose-300 ring-rose-400/40', icon: <WifiOff className="size-3.5" /> },
    revoked: { label: 'Access revoked', cls: 'bg-rose-500/15 text-rose-300 ring-rose-400/40', icon: <WifiOff className="size-3.5" /> },
  };
  const m = map[conn];
  return (
    <span role="status" aria-live="polite" className={clsx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold ring-1 ring-inset', m.cls)}>
      {m.icon}
      {m.label}
    </span>
  );
}

/** Countdown ring. Plays the final-five-seconds tick only while LIVE on a sound-enabled device. */
/** Font scale so the countdown text always fits inside its ring. */
function fitScale(text: string) {
  return text.length <= 2 ? 0.38 : text.length <= 4 ? 0.27 : 0.22;
}

export function Countdown({ remainingMs, total, status, size = 160, tick = true }: { remainingMs: number | null; total: number; status: string | undefined; size?: number; tick?: boolean }) {
  const secs = remainingMs === null ? null : Math.ceil(remainingMs / 1000);
  const last = useRef<number | null>(null);
  useEffect(() => {
    if (!tick || status !== 'LIVE' || secs === null) {
      last.current = null;
      return;
    }
    if (secs <= 5 && secs >= 1 && last.current !== secs) audio.play('TICK');
    last.current = secs;
  }, [secs, status, tick]);
  const pct = remainingMs === null ? 0 : Math.max(0, Math.min(1, remainingMs / (total * 1000)));
  const urgent = status === 'LIVE' && secs !== null && secs <= 5;
  const r = 44;
  const c = 2 * Math.PI * r;
  return (
    <div className={clsx('relative shrink-0 rounded-full', urgent && '', status === 'LIVE' && !urgent && '')} style={{ width: size, height: size }} role="timer" aria-label={status === 'PAUSED' ? 'Paused' : `${secs ?? 0} seconds remaining`}>
      <svg viewBox="0 0 100 100" className="size-full -rotate-90">
        <circle cx="50" cy="50" r={r} stroke="rgb(255 255 255 / 0.1)" strokeWidth="8" fill="none" />
        <circle
          cx="50"
          cy="50"
          r={r}
          stroke={status === 'PAUSED' ? '#c8a24e' : urgent ? '#cf4136' : '#f1e6c8'}
          strokeWidth="8"
          strokeLinecap="round"
          fill="none"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct)}
          style={{ transition: 'stroke-dashoffset 0.15s linear' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        {status === 'PAUSED' ? (
          <>
            <Pause className="text-amber-300" style={{ width: size * 0.22, height: size * 0.22 }} />
            <span className="tabular font-black text-amber-200" style={{ fontSize: size * 0.16 }}>
              {formatCountdown(remainingMs)}
            </span>
          </>
        ) : (
          <span className={clsx('tabular display font-black leading-none', urgent ? 'text-rose-300' : 'text-cream-100')} style={{ fontSize: size * fitScale(formatCountdown(remainingMs)) }}>
            {formatCountdown(remainingMs)}
          </span>
        )}
      </div>
    </div>
  );
}

export function RoleBadge({ role }: { role: PlayerRole }) {
  return <span className={clsx('inline-flex rounded-full px-3 py-1 text-xs font-black text-cream-100', ROLE_COLORS[role])}>{ROLE_LABELS[role]}</span>;
}

export function PlayerCard({ lot, money, large, avatarSize }: { lot: Pick<PublicLot, 'playerName' | 'role' | 'department' | 'photoUrl' | 'battingStyle' | 'bowlingStyle' | 'profile' | 'basePrice' | 'category'>; money: (v: number) => string; large?: boolean; avatarSize?: number }) {
  return (
    <div className={clsx('flex items-center gap-4 sm:gap-5', large && 'flex-col text-center lg:flex-row lg:text-left')}>
      <Avatar name={lot.playerName} photoUrl={lot.photoUrl} role={lot.role} size={avatarSize ?? (large ? 220 : 88)} className={large ? 'ring-4 ring-straw-400/60' : ''} />
      <div className="min-w-0 space-y-1.5 sm:space-y-2">
        <div className="flex flex-wrap items-center gap-2" style={{ justifyContent: large ? 'inherit' : undefined }}>
          <RoleBadge role={lot.role} />
          {lot.category && <span className="rounded-full bg-white/10 px-2.5 py-1 text-xs font-bold text-straw-300">{lot.category}</span>}
        </div>
        <h2 className={clsx('display break-words font-black uppercase leading-none text-cream-100', large ? 'text-[clamp(2rem,6.2vh,4.25rem)]' : 'text-xl sm:text-2xl')}>{lot.playerName}</h2>
        {lot.department && <p className={clsx('font-semibold text-slate-300', large ? 'text-xl' : 'text-sm')}>{lot.department}</p>}
        <p className={clsx('text-slate-400', large ? 'text-lg' : 'text-sm')}>{[lot.battingStyle, lot.bowlingStyle].filter(Boolean).join(', ')}</p>
        {lot.profile && <p className={clsx('italic text-slate-300', large ? 'text-lg' : 'text-sm')}>“{lot.profile}”</p>}
        <p className={clsx('font-semibold text-slate-300', large ? 'text-xl' : 'text-sm')}>
          Base price <span className="tabular font-black text-straw-300">{money(lot.basePrice)}</span>
        </p>
      </div>
    </div>
  );
}

export function TeamBudgetGrid({ snapshot, highlightTeamId, compact, variant = 'grid' }: { snapshot: LiveSnapshot; highlightTeamId?: string | null; compact?: boolean; variant?: 'grid' | 'strip' | 'column' }) {
  const money = moneyOf(snapshot);
  if (variant === 'column') return <TeamBudgetColumn snapshot={snapshot} money={money} />;
  return (
    <div className={clsx('grid gap-2', compact ? 'grid-cols-2 sm:grid-cols-3' : variant === 'strip' ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6' : 'grid-cols-2 sm:grid-cols-3')}>
      {snapshot.teams.map((t) => {
        const leading = snapshot.lot?.leadingTeamId === t.id;
        return (
          <div
            key={t.id}
            data-testid="team-budget"
            className={clsx(
              'relative min-w-0 overflow-hidden rounded-xl border px-3 py-2 transition-all duration-500',
              leading ? 'border-straw-400/70 bg-straw-400/10' : highlightTeamId === t.id ? 'border-cream-400/50 bg-cream-500/10' : 'border-white/[0.08] bg-white/[0.03]',
            )}
          >
            <span className="absolute inset-x-0 top-0 h-0.5 opacity-80" style={{ background: `linear-gradient(90deg, ${t.primaryColor}, transparent)` }} aria-hidden />
            <TeamChip team={t} size="sm" />
            <div className="mt-1.5 flex items-end justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs text-slate-400">Remaining</div>
                <div data-testid="team-remaining" className="tabular truncate text-sm font-extrabold text-cream-100 sm:text-base">{t.remaining === null ? '—' : money(t.remaining)}</div>
              </div>
              <div className="text-right">
                <div className="text-xs text-slate-400">Squad</div>
                <div className="tabular text-base font-extrabold text-cream-100">
                  {t.squadCount}/{t.maxSquadSize}
                </div>
              </div>
            </div>
            {t.maxBid !== null && !compact && <div className="tabular mt-0.5 text-[11px] text-slate-400">Max bid {money(t.maxBid)}</div>}
            {leading && <div className="mt-1 text-xs font-bold text-straw-300">Leading at {money(t.commitment)}</div>}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Projector side column: every team stacked vertically (two columns above six
 * teams). Rows share the available height and never exceed a comfortable size,
 * so 2 teams or 10 teams both fit without scrolling.
 */
function TeamBudgetColumn({ snapshot, money }: { snapshot: LiveSnapshot; money: (v: number | null | undefined) => string }) {
  const n = snapshot.teams.length;
  const cols = n > 6 ? 2 : 1;
  const rows = Math.max(1, Math.ceil(n / cols));
  const compact = n > 5 || (typeof window !== 'undefined' && window.innerHeight < 760);
  const lot = snapshot.lot;
  // During a lot the team that bid last rises to the top (the leader), then the
  // other teams that bid on this player (most recent first), then everyone else.
  const lastBid = new Map<string, { sequence: number; amount: number }>();
  for (const b of lot?.recentBids ?? []) if (!lastBid.has(b.teamId)) lastBid.set(b.teamId, { sequence: b.sequence, amount: b.amount });
  const rank = (t: PublicTeam) => (lot && t.id === lot.leadingTeamId ? Number.MAX_SAFE_INTEGER : (lastBid.get(t.id)?.sequence ?? -1));
  const ordered = lot ? snapshot.teams.map((t, i) => ({ t, i })).sort((a, b) => rank(b.t) - rank(a.t) || a.i - b.i).map((x) => x.t) : snapshot.teams;
  const flip = useFlip(ordered.map((t) => t.id).join('|'));
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 justify-between px-1 text-xs font-bold text-slate-400">
        <span>Teams</span>
        <span>Purse left and squad</span>
      </div>
      <div className="grid min-h-0 flex-1 content-center gap-2" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 7.5rem))` }}>
        {ordered.map((t) => {
          const leading = !!lot && lot.leadingTeamId === t.id;
          const bid = leading ? lot.highestAmount : (lastBid.get(t.id)?.amount ?? null);
          return (
            <div
              key={t.id}
              ref={flip(t.id)}
              data-testid="team-budget"
              data-leading={leading || undefined}
              className={clsx(
                'relative flex min-h-0 min-w-0 flex-col justify-center overflow-hidden rounded-xl border py-1.5 pl-3.5 pr-3 transition-[background-color,border-color,box-shadow] duration-500',
                leading ? 'border-straw-400/80 bg-straw-400/15' : 'border-white/[0.08] bg-white/[0.04]',
              )}
            >
              <span className="absolute inset-y-0 left-0 w-1" style={{ background: t.primaryColor }} aria-hidden />
              <div className="flex min-w-0 items-center justify-between gap-2">
                <TeamChip team={t} size={compact ? 'sm' : 'md'} className="min-w-0" />
                <span className="tabular shrink-0 text-sm font-extrabold text-cream-100" title="Squad">
                  {t.squadCount}/{t.maxSquadSize}
                </span>
              </div>
              {leading && bid !== null ? (
                // The bidding team: its bid in gold, with what it has left alongside.
                <div className="mt-0.5 flex min-w-0 items-baseline justify-between gap-2">
                  <span key={bid} className="bump tabular truncate font-black text-straw-300" style={{ fontSize: 'clamp(1rem, 2.4vh, 1.6rem)' }}>
                    Bid {money(bid)}
                  </span>
                  <span className="tabular shrink-0 text-xs text-slate-200">
                    <span data-testid="team-remaining" className="font-bold">{t.remaining === null ? '—' : money(t.remaining)}</span> left
                  </span>
                </div>
              ) : (
                <div className="mt-0.5 flex min-w-0 items-baseline justify-between gap-2">
                  <span data-testid="team-remaining" className="tabular truncate font-extrabold text-cream-100" style={{ fontSize: 'clamp(0.95rem, 2.2vh, 1.45rem)' }}>
                    {t.remaining === null ? '—' : money(t.remaining)}
                  </span>
                  <span className="tabular shrink-0 text-[11px] text-slate-400">
                    {bid !== null ? `last bid ${money(bid)}` : t.maxBid !== null && cols === 1 ? `max ${money(t.maxBid)}` : ''}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * FLIP animation for a reordered list: when the order key changes, each item
 * slides from where it was to where it is now. Respects reduced motion.
 */
function useFlip(orderKey: string) {
  const nodes = useRef(new Map<string, HTMLElement>());
  const last = useRef<{ key: string; rects: Map<string, DOMRect> }>({ key: orderKey, rects: new Map() });
  useLayoutEffect(() => {
    const rects = new Map<string, DOMRect>();
    for (const [id, el] of nodes.current) rects.set(id, el.getBoundingClientRect());
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('reduced-motion');
    if (last.current.key !== orderKey && !reduce) {
      for (const [id, el] of nodes.current) {
        const before = last.current.rects.get(id);
        const after = rects.get(id);
        if (!before || !after) continue;
        const dx = before.left - after.left;
        const dy = before.top - after.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], { duration: 600, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
      }
    }
    last.current = { key: orderKey, rects };
  });
  return (id: string) => (el: HTMLElement | null) => {
    if (el) nodes.current.set(id, el);
    else nodes.current.delete(id);
  };
}

export function SalesTicker({ snapshot }: { snapshot: LiveSnapshot }) {
  const money = moneyOf(snapshot);
  const teams = new Map(snapshot.teams.map((t) => [t.id, t]));
  if (!snapshot.recentSales.length) return <div className="px-4 py-2 text-sm text-slate-400">No sales yet — the auction is just getting started.</div>;
  const items = snapshot.recentSales.map((s, i) => (
    <span key={i} className="mx-6 inline-flex items-center gap-2 whitespace-nowrap text-sm">
      <span className="font-bold text-straw-300">SOLD</span>
      <span className="font-semibold text-cream-100">{s.playerName}</span>
      <span className="text-slate-400">to</span>
      <span className="font-semibold" style={{ color: teams.get(s.teamId)?.secondaryColor }}>
        {teams.get(s.teamId)?.name ?? 'Team'}
      </span>
      <span className="tabular font-black text-cream-300">{money(s.amount)}</span>
    </span>
  ));
  return (
    <div className="ticker-fade overflow-hidden py-2" aria-label="Recent sales">
      <div className="ticker-track inline-flex">
        {items}
        <span aria-hidden className="inline-flex">
          {items}
        </span>
      </div>
    </div>
  );
}

/**
 * SOLD / UNSOLD banner. On the projector pass `fitHeight` (viewport height in
 * CSS px): sizes then scale with the screen so the banner never pushes the team
 * budgets off short or display-scaled screens (e.g. a laptop at 150 %).
 */
export function ResultBanner({ result, snapshot, fitHeight }: { result: LotResult; snapshot: LiveSnapshot; celebrate?: boolean; fitHeight?: number }) {
  const team = snapshot.teams.find((t) => t.id === result.teamId);
  const money = moneyOf(snapshot);
  const fit = fitHeight ? (ratio: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, fitHeight * ratio))) : null;
  return (
    <div
      data-testid="result-banner"
      className={clsx('glass relative overflow-hidden rounded-2xl text-center', !fit && 'p-6 sm:p-8')}
      style={fit ? { padding: fit(0.03, 16, 32) } : undefined}
    >
      <div
        className={clsx('display font-black uppercase', fit ? 'leading-none' : 'text-5xl sm:text-6xl md:text-8xl', result.outcome === 'SOLD' ? 'stamp text-leather-400' : result.outcome === 'CANCELLED' ? 'text-amber-300' : 'text-slate-300')}
        style={fit ? { fontSize: `min(${fit(0.095, 40, 112)}px, 13vw)` } : undefined}
      >
        {result.outcome === 'SOLD' ? 'Sold!' : result.outcome === 'CANCELLED' ? 'Lot cancelled' : 'Unsold'}
      </div>
      <div className={clsx('flex flex-col items-center', !fit && 'mt-6 gap-4')} style={fit ? { marginTop: fit(0.022, 8, 24), gap: fit(0.014, 6, 16) } : undefined}>
        <Avatar name={result.playerName} photoUrl={result.photoUrl} role={result.role} size={fit ? fit(0.13, 64, 140) : 120} />
        <div className={clsx('display font-black uppercase text-cream-100', fit ? 'leading-tight' : 'text-3xl md:text-4xl')} style={fit ? { fontSize: fit(0.04, 20, 44) } : undefined}>
          {result.playerName}
        </div>
        {result.outcome === 'SOLD' && (
          <div className="flex flex-col items-center" style={{ gap: fit ? fit(0.01, 4, 12) : 12 }}>
            <TeamChip team={team} size={fitHeight && fitHeight < 820 ? 'md' : 'lg'} />
            <ScorePlates text={money(result.amount)} tone="leading" className={fit ? undefined : 'text-5xl md:text-6xl'} style={fit ? { fontSize: `min(${fit(0.065, 30, 72)}px, 12vw)` } : undefined} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Retired: the scoreboard celebrates with a SOLD stamp, not confetti. Kept so callers stay simple. */
export function Confetti(_props: { colors: string[] }) {
  return null;
}

/** Per-device sound controls: Enable sound (unlock in gesture), mute, volume, stop all. */
export function SoundControls({ compact }: { compact?: boolean }) {
  const s = useAudioState();
  if (!s.unlocked) {
    return (
      <Button variant="gold" size={compact ? 'sm' : 'md'} icon={<Volume2 className="size-4" />} onClick={() => void audio.unlock()} clickSound={false}>
        {s.blocked ? 'Sound blocked — retry' : compact ? <><span className="sm:hidden">Sound</span><span className="hidden sm:inline">Enable sound</span></> : 'Enable sound'}
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Button variant="ghost" size="sm" aria-pressed={s.muted} aria-label={s.muted ? 'Unmute' : 'Mute'} onClick={() => audio.setMuted(!s.muted)} icon={s.muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}>
        {compact ? null : s.muted ? 'Muted' : 'Sound on'}
      </Button>
      <label className="sr-only" htmlFor={`vol-${s.scope}`}>
        Volume
      </label>
      <input id={`vol-${s.scope}`} type="range" min={0} max={100} value={s.volume} onChange={(e) => audio.setVolume(Number(e.target.value))} className="w-24 accent-cream-400" />
      {!compact && (
        <Button variant="ghost" size="sm" onClick={() => audio.stopAll()} icon={<Square className="size-3.5" />} aria-label="Stop all sounds">
          Stop
        </Button>
      )}
    </div>
  );
}

/** Big start-of-event countdown ("The auction starts in 10 … 9 …"); ticks for the last 5 seconds. */
export function StartCountdown({ ms, compact }: { ms: number; compact?: boolean }) {
  const secs = Math.max(1, Math.ceil(ms / 1000));
  const last = useRef<number | null>(null);
  useEffect(() => {
    if (secs <= 5 && last.current !== secs) audio.play('TICK');
    last.current = secs;
  }, [secs]);
  return (
    <div className="flex flex-1 flex-col items-center justify-center py-6 text-center" data-testid="start-countdown" role="timer" aria-label={`The auction starts in ${secs} seconds`}>
      <div className="text-sm font-bold text-straw-300 sm:text-base">The auction starts in</div>
      <div key={secs} className="rank-slam tabular display text-cream-100 font-black leading-none" style={{ fontSize: compact ? 'clamp(6rem, 30vw, 9rem)' : 'clamp(7rem, 36vh, 22rem)' }}>
        {secs}
      </div>
      <div className="mt-6 text-base text-slate-300 sm:text-lg">Get ready, captains!</div>
    </div>
  );
}

/**
 * A number on scoreboard plates: each digit painted on its own plate, with the
 * currency sign, commas and units small between them. Only digits that change
 * swing in (they get a new key), like plates being rehung on a manual board.
 */
export function ScorePlates({ text, tone, className, style }: { text: string; tone?: 'leading'; className?: string; style?: React.CSSProperties }) {
  const chars = [...text];
  const digits = chars.filter((c) => /\d/.test(c)).length;
  let seen = 0;
  const parts: React.ReactNode[] = [];
  let buffer = '';
  const flush = (i: number) => {
    if (buffer) parts.push(<span key={`s${i}`} className="plate-sep">{buffer}</span>);
    buffer = '';
  };
  chars.forEach((c, i) => {
    if (/\d/.test(c)) {
      flush(i);
      const fromRight = digits - seen - 1;
      seen += 1;
      parts.push(<span key={`d${fromRight}:${c}`} className="plate">{c}</span>);
    } else buffer += c;
  });
  flush(chars.length);
  // Plates are for the eye; screen readers (and live regions) get the plain number.
  return (
    <span className={clsx('inline-block', className)} style={style}>
      <span className="sr-only">{text}</span>
      <span className="plates tabular" data-tone={tone} aria-hidden>
        {parts}
      </span>
    </span>
  );
}
