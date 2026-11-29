/**
 * Results reveal controls, shown in Live Control once the event has ended.
 * Each click shows the next slide on the projector and every phone at the same
 * moment. The outline below contains spoilers and is only ever sent to admins.
 * Presenter clickers work too: → / Page Down = next, ← / Page Up = back.
 */
import clsx from 'clsx';
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Crown, EyeOff, Flame, Sparkles, Trophy, Users } from 'lucide-react';
import type { AnyCommand } from '@shared/schemas';
import type { AdminSnapshot, RevealKind } from '@shared/types';
import { Badge, Button, Card, CardHeader } from '../../components/ui';

type Run = (command: AnyCommand, ok: string) => Promise<boolean>;

const KIND_ICON: Record<RevealKind, typeof Sparkles> = {
  INTRO: Sparkles,
  BIDDING_WAR: Flame,
  TOP_BUY: Crown,
  TEAM: Users,
  STANDINGS: Trophy,
};

export function RevealPanel({ s, run, canControl }: { s: AdminSnapshot; run: Run; canControl: boolean }) {
  const outline = s.revealOutline;
  const step = s.reveal?.step ?? null;
  const last = outline.length - 1;
  const [busy, setBusy] = useState(false);

  const go = async (next: number | null) => {
    if (busy) return;
    setBusy(true);
    const label = next === null ? 'Reveal hidden from the live screens' : `On screen: ${outline[next]?.label ?? 'slide'}`;
    await run({ type: 'RESULTS_REVEAL', step: next }, label);
    setBusy(false);
  };
  const goRef = useRef(go);
  goRef.current = go;

  // Keyboard / presenter clicker (ignored while typing or when a button has focus).
  useEffect(() => {
    if (!canControl || step === null) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(el.tagName))) return;
      if ((e.key === 'ArrowRight' || e.key === 'PageDown') && step < last) {
        e.preventDefault();
        void goRef.current(step + 1);
      } else if ((e.key === 'ArrowLeft' || e.key === 'PageUp') && step > 0) {
        e.preventDefault();
        void goRef.current(step - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canControl, step, last]);

  return (
    <Card className="border-gold-400/25" aria-label="Results reveal controls">
      <CardHeader
        title={
          <span className="inline-flex items-center gap-2">
            <Trophy className="size-5 text-gold-300" /> Results reveal
          </span>
        }
        subtitle="Build the excitement: each click shows the next result on the projector and on every phone at the same moment."
        actions={step !== null ? <Badge tone="gold">Slide {step + 1} of {outline.length} on screen</Badge> : <Badge>Not started</Badge>}
      />
      <div className="space-y-4 p-4 sm:p-5">
        {step === null ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="gold" size="lg" icon={<Sparkles className="size-5" />} disabled={!canControl || busy || outline.length === 0} onClick={() => void go(0)} data-testid="reveal-start">
              Start the results reveal
            </Button>
            <Button variant="outline" icon={<Trophy className="size-4" />} disabled={!canControl || busy || outline.length === 0} onClick={() => void go(last)}>
              Show final standings now
            </Button>
            <span className="text-sm text-slate-400">Awards first, then every team from last place up to #1.</span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="gold" size="lg" icon={<ChevronRight className="size-5" />} disabled={!canControl || busy || step >= last} onClick={() => void go(step + 1)} data-testid="reveal-next" className="min-w-0 max-w-full">
              <span className="truncate">{step >= last ? 'Everything is revealed' : `Reveal next: ${outline[step + 1]!.label}`}</span>
            </Button>
            <Button variant="outline" icon={<ChevronLeft className="size-4" />} disabled={!canControl || busy || step === 0} onClick={() => void go(step - 1)}>
              Back
            </Button>
            {step < last && (
              <Button variant="ghost" icon={<Trophy className="size-4" />} disabled={!canControl || busy} onClick={() => void go(last)}>
                Skip to final standings
              </Button>
            )}
            <Button variant="ghost" icon={<EyeOff className="size-4" />} disabled={!canControl || busy} onClick={() => void go(null)}>
              Stop reveal
            </Button>
          </div>
        )}

        <ol className="grid gap-1.5 md:grid-cols-2" aria-label="Reveal order">
          {outline.map((o) => {
            const Icon = KIND_ICON[o.kind];
            const current = o.step === step;
            const done = step !== null && o.step < step;
            return (
              <li key={o.step}>
                <button
                  type="button"
                  disabled={!canControl || busy}
                  onClick={() => void go(o.step)}
                  aria-current={current ? 'step' : undefined}
                  className={clsx(
                    'flex w-full min-w-0 items-center gap-3 rounded-xl border px-3 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed',
                    current
                      ? 'border-gold-400/70 bg-gold-400/15 text-white shadow-[0_0_24px_rgb(245_197_66/0.2)]'
                      : done
                        ? 'border-white/5 bg-white/[0.02] text-slate-500 hover:bg-white/[0.05]'
                        : 'border-white/10 bg-white/[0.03] text-slate-200 hover:bg-white/[0.07]',
                  )}
                >
                  <span className="tabular w-5 shrink-0 text-right text-xs text-slate-500">{o.step + 1}</span>
                  <Icon className={clsx('size-4 shrink-0', current ? 'text-gold-300' : 'text-slate-400')} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {current && <Badge tone="gold">On screen</Badge>}
                </button>
              </li>
            );
          })}
        </ol>
        <p className="text-xs text-slate-400">
          Click any line to jump to it. A presenter clicker or the → / ← keys move forward and back. This list shows the results in advance; only administrators can see it.
        </p>
      </div>
    </Card>
  );
}
