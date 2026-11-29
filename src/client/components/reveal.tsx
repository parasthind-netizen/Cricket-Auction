/**
 * Results reveal on the live screens (projector, audience phones, captains).
 * The admin steps through the slides from Live Control; this renders the
 * current one with a short build-up: heading first, then the answer.
 * The server only ever sends the slide being shown, never the ones to come.
 */
import clsx from 'clsx';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Crown, Flame, Sparkles, Trophy } from 'lucide-react';
import type { LiveSnapshot, PlayerRole, PublicTeam, RevealSlide, RevealTeam } from '@shared/types';
import { ROLE_LABELS } from '@shared/types';
import { Avatar, Confetti, moneyOf, TeamChip } from './live-widgets';

type Money = (v: number | null | undefined) => string;

const at = (seconds: number): CSSProperties => ({ animationDelay: `${seconds}s` });

function reducedMotion() {
  if (typeof window === 'undefined') return true;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('reduced-motion');
}

/** Count up to `value` after `delayMs` (immediately with reduced motion). */
function CountUp({ value, format, delayMs = 0, ms = 1300 }: { value: number; format?: (v: number) => string; delayMs?: number; ms?: number }) {
  const [shown, setShown] = useState(() => (reducedMotion() ? value : 0));
  useEffect(() => {
    if (reducedMotion()) {
      setShown(value);
      return;
    }
    let raf = 0;
    let start = 0;
    const timer = window.setTimeout(() => {
      const tick = (t: number) => {
        start ||= t;
        const p = Math.min(1, (t - start) / ms);
        setShown(Math.round(value * (1 - (1 - p) ** 3)));
        if (p < 1) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [value, delayMs, ms]);
  return <>{format ? format(shown) : shown.toLocaleString('en-IN')}</>;
}

export function RevealStage({ snapshot: s, celebrate }: { snapshot: LiveSnapshot; celebrate?: boolean }) {
  const r = s.reveal;
  if (!r) return null;
  const money = moneyOf(s);
  const teamOf = (id: string) => s.teams.find((t) => t.id === id);
  const slide = r.slide;
  const highlightTeam = slide.kind === 'TEAM' ? teamOf(slide.team.teamId) : slide.kind === 'TOP_BUY' ? teamOf(slide.teamId) : undefined;
  return (
    <section
      key={r.step}
      aria-label="Results reveal"
      data-testid="reveal-stage"
      data-kind={slide.kind}
      className="glass relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-3xl"
      style={{ padding: 'clamp(0.9rem, 2.6vh, 2.25rem)' }}
    >
      {highlightTeam && (
        <div
          className="pointer-events-none absolute inset-0 opacity-60"
          style={{ background: `radial-gradient(ellipse at 50% 0%, ${highlightTeam.primaryColor}55, transparent 65%)` }}
          aria-hidden
        />
      )}
      {celebrate && <Confetti colors={[highlightTeam?.primaryColor ?? '#10b981', highlightTeam?.secondaryColor ?? '#f5c542', '#ffffff']} />}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col">
        <Slide slide={slide} s={s} money={money} teamOf={teamOf} />
      </div>
      <Steps step={r.step} total={r.total} />
    </section>
  );
}

function Slide({ slide, s, money, teamOf }: { slide: RevealSlide; s: LiveSnapshot; money: Money; teamOf: (id: string) => PublicTeam | undefined }) {
  switch (slide.kind) {
    case 'INTRO':
      return (
        <div className="flex flex-1 flex-col justify-center">
          <Heading icon={<Sparkles className="size-4" />} eyebrow={`${s.auction.name} · auction complete`} title="The results are in" teaser="Here is how the auction played out…" />
          <div className="mx-auto mt-[4vh] grid w-full max-w-5xl grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Players sold" delay={1}>
              <CountUp value={slide.playersSold} delayMs={1000} />
            </Stat>
            <Stat label="Total spent" delay={1.3} highlight>
              <CountUp value={slide.totalSpent} format={money} delayMs={1300} />
            </Stat>
            <Stat label="Teams" delay={1.6}>
              {slide.teamCount}
            </Stat>
            <Stat label="Highest bid" delay={1.9}>
              {slide.highestSale !== null ? money(slide.highestSale) : '—'}
            </Stat>
          </div>
          {slide.unsold > 0 && (
            <p className="reveal-in mt-[2.5vh] text-center text-slate-400" style={at(2.3)}>
              {slide.unsold} {slide.unsold === 1 ? 'player' : 'players'} went unsold.
            </p>
          )}
        </div>
      );

    case 'BIDDING_WAR':
      return (
        <div className="flex flex-1 flex-col justify-center">
          <Heading icon={<Flame className="size-4" />} eyebrow="Award" title="Biggest bidding war" teaser={`${slide.bidCount} bids for one player…`} />
          <div className="reveal-in mt-[3vh] flex flex-col items-center gap-[1.4vh] text-center" style={at(1.6)}>
            <Avatar name={slide.player.name} photoUrl={slide.player.photoUrl} role={slide.player.role ?? undefined} size={avatarSize(0.13)} className="ring-4 ring-orange-400/60 shadow-[0_0_60px_rgb(251_146_60/0.35)]" />
            <PlayerName name={slide.player.name} role={slide.player.role} />
            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 text-slate-300" style={{ fontSize: 'clamp(1rem, 2.4vh, 1.5rem)' }}>
              won by <TeamChip team={teamOf(slide.teamId)} size={chipSize()} /> for
              <span className="tabular display font-black text-gold-300" style={{ fontSize: 'clamp(1.6rem, 5vh, 3.25rem)' }}>
                {money(slide.amount)}
              </span>
            </div>
            <div className="text-slate-400">
              {slide.bidCount} bids · base price {money(slide.basePrice)}
            </div>
          </div>
        </div>
      );

    case 'TOP_BUY':
      return (
        <div className="flex flex-1 flex-col justify-center">
          <Heading icon={<Crown className="size-4" />} eyebrow="Award" title="Most expensive player" teaser="The biggest bid of the auction goes to…" />
          <div className="mt-[2.5vh] flex flex-col items-center gap-[1.2vh] text-center">
            <div className="reveal-in" style={at(1.5)}>
              <Avatar name={slide.player.name} photoUrl={slide.player.photoUrl} role={slide.player.role ?? undefined} size={avatarSize(0.13)} className="ring-4 ring-gold-400/70 shadow-[0_0_70px_rgb(245_197_66/0.4)]" />
            </div>
            <div className="reveal-in" style={at(1.8)}>
              <PlayerName name={slide.player.name} role={slide.player.role} />
            </div>
            <div className="reveal-in" style={at(2.1)}>
              <TeamChip team={teamOf(slide.teamId)} size={chipSize()} />
            </div>
            <div className="reveal-in tabular display text-gold-shine font-black leading-none" style={{ fontSize: 'clamp(2.5rem, min(10vh, 13vw), 7rem)', ...at(2.4) }}>
              <CountUp value={slide.amount} format={money} delayMs={2400} />
            </div>
            {slide.amount > slide.basePrice && slide.basePrice > 0 && (
              <div className="reveal-in text-slate-300" style={at(3)}>
                {(slide.amount / slide.basePrice).toFixed(1)}× the base price of {money(slide.basePrice)}
              </div>
            )}
          </div>
        </div>
      );

    case 'TEAM':
      return <TeamSlide rt={slide.team} teamCount={slide.teamCount} team={teamOf(slide.team.teamId)} money={money} />;

    case 'STANDINGS':
      return <Standings teams={slide.teams} money={money} teamOf={teamOf} />;
  }
}

function TeamSlide({ rt, teamCount, team, money }: { rt: RevealTeam; teamCount: number; team: PublicTeam | undefined; money: Money }) {
  const champion = rt.rank === 1;
  return (
    <div className="grid min-h-0 flex-1 gap-[2.5vh] lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-8">
      {/* Left: the rank and the team. */}
      <div className="flex min-w-0 flex-col items-center justify-center text-center">
        <Eyebrow icon={champion ? <Trophy className="size-4" /> : undefined}>{champion ? 'Most valuable squad' : 'Squad value ranking'}</Eyebrow>
        <div className={clsx('rank-slam display mt-[1vh] font-black leading-none', champion ? 'text-gold-shine' : 'text-gradient')} style={{ fontSize: champion ? 'clamp(4rem, 16vh, 11rem)' : 'clamp(3.25rem, 13vh, 8.5rem)' }}>
          #{rt.rank}
        </div>
        <div className="text-slate-400" style={{ fontSize: 'clamp(0.85rem, 1.9vh, 1.15rem)' }}>
          {champion ? `top of ${teamCount} teams` : `of ${teamCount} teams`}
        </div>
        <div className="reveal-in mt-[2vh] flex flex-col items-center gap-[1vh]" style={at(1.1)}>
          <TeamBadge team={team} size={avatarSize(champion ? 0.13 : 0.11)} />
          <div className="display font-black uppercase leading-tight text-white" style={{ fontSize: 'clamp(1.6rem, min(5.5vh, 8vw), 3.5rem)' }}>
            {team?.name ?? 'Team'}
          </div>
          {team?.captainName && <div className="text-sm text-slate-400">Captain: {team.captainName}</div>}
        </div>
      </div>
      {/* Right: the numbers, then the squad. */}
      <div className="flex min-h-0 min-w-0 flex-col justify-center gap-[1.8vh]">
        <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
          <Stat label="Squad value" delay={1.6} highlight>
            <CountUp value={rt.squadValue} format={money} delayMs={1600} />
          </Stat>
          <Stat label="Players" delay={1.8}>
            {rt.squadCount}
          </Stat>
          <Stat label="Star buy" delay={2} sub={rt.topBuy ? money(rt.topBuy.amount) : undefined}>
            <span className="text-[0.62em]">{rt.topBuy?.playerName ?? '—'}</span>
          </Stat>
          <Stat label="Budget left" delay={2.2}>
            {rt.remaining !== null ? money(rt.remaining) : '—'}
          </Stat>
        </div>
        <SquadList rt={rt} team={team} money={money} />
      </div>
    </div>
  );
}

function SquadList({ rt, team, money }: { rt: RevealTeam; team: PublicTeam | undefined; money: Money }) {
  // Shrinks (and clips very long squads) before anything else on the slide does.
  return (
    <div className="reveal-in flex min-h-0 min-w-0 flex-col" style={at(2.4)}>
        <div className="mb-2 text-xs font-bold uppercase tracking-[0.25em] text-slate-400">Squad</div>
        <ul className="grid min-h-0 auto-rows-min grid-cols-1 content-start gap-1.5 overflow-hidden sm:grid-cols-2" aria-label={`${team?.name ?? 'Team'} squad`}>
          {rt.players.map((p, i) => (
            <li key={`${p.name}-${i}`} className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-white/[0.04] px-3 py-[0.7vh]" style={{ fontSize: 'clamp(0.8rem, 1.75vh, 1.05rem)' }}>
              <span className="flex min-w-0 items-center gap-2">
                {p.isCaptain && <span className="rounded bg-gold-400/20 px-1.5 text-[0.75em] font-black text-gold-200">C</span>}
                <span className="truncate font-semibold text-white">{p.name}</span>
              </span>
              <span className="tabular shrink-0 text-slate-300">{p.isCaptain ? 'Captain' : money(p.amount)}</span>
            </li>
          ))}
          {rt.players.length === 0 && <li className="text-slate-400">No players bought.</li>}
        </ul>
    </div>
  );
}

function Standings({ teams, money, teamOf }: { teams: RevealTeam[]; money: Money; teamOf: (id: string) => PublicTeam | undefined }) {
  const max = Math.max(1, ...teams.map((t) => t.squadValue));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Heading icon={<Trophy className="size-4" />} eyebrow="Final standings" title="Most valuable squads" />
      <ol className="mx-auto mt-[2.5vh] flex min-h-0 w-full max-w-5xl flex-1 flex-col justify-center gap-[1vh]">
        {teams.map((rt, i) => {
          const team = teamOf(rt.teamId);
          const fromBottom = teams.length - 1 - i; // last place appears first, #1 last
          const champion = rt.rank === 1;
          return (
            <li
              key={rt.teamId}
              className={clsx(
                'reveal-in flex min-w-0 items-center gap-3 rounded-2xl border px-3 py-[0.9vh]',
                champion ? 'border-gold-400/60 bg-gold-400/10 shadow-[0_0_40px_rgb(245_197_66/0.25)]' : 'border-white/10 bg-white/[0.04]',
              )}
              style={at(0.6 + fromBottom * 0.4)}
            >
              <span className={clsx('display w-10 shrink-0 text-center font-black', champion ? 'text-gold-300' : 'text-slate-300')} style={{ fontSize: 'clamp(1.1rem, 3vh, 1.9rem)' }}>
                {champion ? <Trophy className="mx-auto size-[1.2em]" aria-label="1" /> : `#${rt.rank}`}
              </span>
              <TeamChip team={team} className="min-w-0 flex-1 sm:w-60 sm:flex-none" />
              <div className="relative hidden h-3 flex-1 overflow-hidden rounded-full bg-white/5 sm:block" aria-hidden>
                <div
                  className="bar-grow absolute inset-y-0 left-0 rounded-full"
                  style={{ width: `${(rt.squadValue / max) * 100}%`, background: `linear-gradient(90deg, ${team?.primaryColor ?? '#10b981'}, ${team?.secondaryColor ?? '#f5c542'})`, ...at(0.9 + fromBottom * 0.4) }}
                />
              </div>
              <span className={clsx('tabular shrink-0 text-right font-black', champion ? 'text-gold-200' : 'text-white')} style={{ fontSize: 'clamp(0.95rem, 2.4vh, 1.5rem)' }}>
                {money(rt.squadValue)}
              </span>
              <span className="hidden w-24 shrink-0 text-right text-sm text-slate-400 md:block">{rt.squadCount} {rt.squadCount === 1 ? 'player' : 'players'}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Heading({ icon, eyebrow, title, teaser }: { icon: ReactNode; eyebrow: string; title: string; teaser?: string }) {
  return (
    <div className="text-center">
      <Eyebrow icon={icon}>{eyebrow}</Eyebrow>
      <h2 className="reveal-in display text-gradient mt-[1.2vh] font-black uppercase leading-none" style={{ fontSize: 'clamp(1.9rem, min(7vh, 9vw), 5rem)', ...at(0.15) }}>
        {title}
      </h2>
      {teaser && (
        <p className="teaser mt-[1.2vh] text-slate-300" style={{ fontSize: 'clamp(1rem, 2.4vh, 1.6rem)' }}>
          {teaser}
        </p>
      )}
    </div>
  );
}

function Eyebrow({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="reveal-in inline-flex max-w-full items-center gap-2 rounded-full border border-gold-400/30 bg-gold-400/10 px-3 py-1 text-xs font-bold uppercase tracking-[0.25em] text-gold-200">
      {icon}
      <span className="truncate">{children}</span>
    </div>
  );
}

function Stat({ label, children, sub, delay, highlight }: { label: string; children: ReactNode; sub?: string; delay: number; highlight?: boolean }) {
  return (
    <div className={clsx('reveal-in min-w-0 rounded-2xl border px-3 py-[1.2vh] text-center', highlight ? 'border-gold-400/40 bg-gold-400/10' : 'border-white/10 bg-white/[0.04]')} style={at(delay)}>
      <div className="text-[11px] font-bold uppercase tracking-[0.2em] text-slate-400">{label}</div>
      <div className="tabular display mt-0.5 truncate font-black text-white" style={{ fontSize: 'clamp(1.1rem, min(3.6vh, 5.5vw), 2.3rem)' }}>
        {children}
      </div>
      {sub && <div className="tabular text-sm text-gold-200">{sub}</div>}
    </div>
  );
}

function PlayerName({ name, role }: { name: string; role: PlayerRole | null }) {
  return (
    <div>
      <div className="display font-black uppercase leading-tight text-white" style={{ fontSize: 'clamp(1.8rem, min(6vh, 9vw), 4rem)' }}>
        {name}
      </div>
      {role && <div className="text-slate-300">{ROLE_LABELS[role]}</div>}
    </div>
  );
}

function TeamBadge({ team, size }: { team: PublicTeam | undefined; size: number }) {
  if (!team) return null;
  const style = { width: size, height: size };
  return team.logoUrl ? (
    <img src={team.logoUrl} alt="" className="rounded-2xl object-contain p-1 shadow-[0_0_50px_rgb(255_255_255/0.15)]" style={{ ...style, background: team.primaryColor }} />
  ) : (
    <span className="flex items-center justify-center rounded-2xl font-black shadow-[0_0_50px_rgb(255_255_255/0.15)]" style={{ ...style, background: team.primaryColor, color: team.secondaryColor, fontSize: size * 0.34 }} aria-hidden>
      {team.shortName}
    </span>
  );
}

function Steps({ step, total }: { step: number; total: number }) {
  return (
    <div className="relative z-10 mt-[1.5vh] flex items-center justify-center gap-1.5" aria-label={`Slide ${step + 1} of ${total}`}>
      {total <= 16 ? (
        Array.from({ length: total }, (_, i) => (
          <span key={i} className={clsx('h-1.5 rounded-full transition-all duration-500', i === step ? 'w-7 bg-gold-300' : i < step ? 'w-1.5 bg-white/50' : 'w-1.5 bg-white/15')} />
        ))
      ) : (
        <span className="tabular text-xs text-slate-400">
          {step + 1} / {total}
        </span>
      )}
    </div>
  );
}

/** Avatar/badge size from the viewport height, so slides fit short (display-scaled) screens. */
function avatarSize(ratio: number) {
  const h = typeof window === 'undefined' ? 1080 : window.innerHeight;
  return Math.round(Math.max(64, Math.min(200, h * ratio)));
}

/** Team chips step down a size on short screens so award slides fit. */
function chipSize(): 'md' | 'lg' {
  return typeof window !== 'undefined' && window.innerHeight < 820 ? 'md' : 'lg';
}
