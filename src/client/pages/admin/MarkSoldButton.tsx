/**
 * "Mark sold": the auctioneer sells the current player straight away to a team
 * at a price, even if nobody recorded a bid yet. If the team is not already
 * leading at that price, the server records it as the final bid first (same
 * checks as any bid: minimum, increments, budget, squad) and then settles —
 * one command, one transaction.
 */
import clsx from 'clsx';
import { useEffect, useState } from 'react';
import { AlertDialog } from 'radix-ui';
import { BadgeCheck } from 'lucide-react';
import { checkBidAmount } from '@shared/rules';
import type { AnyCommand } from '@shared/schemas';
import type { AdminSnapshot, PublicTeam } from '@shared/types';
import { audio } from '../../lib/audio';
import { moneyOf, TeamChip } from '../../components/live-widgets';
import { Button, Input } from '../../components/ui';

type Run = (command: AnyCommand, ok: string) => Promise<boolean>;

export function MarkSoldButton({ s, run, canControl }: { s: AdminSnapshot; run: Run; canControl: boolean }) {
  const lot = s.lot!;
  const money = moneyOf(s);
  const [open, setOpen] = useState(false);
  const [teamId, setTeamId] = useState('');
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);

  // Opening the dialog starts from the current leader (if any) at their bid.
  useEffect(() => {
    if (open) {
      setTeamId(lot.leadingTeamId ?? '');
      setCustom('');
    }
  }, [open, lot.leadingTeamId]);

  const next = lot.nextBidAmount;
  const team = s.teams.find((t) => t.id === teamId) ?? null;
  const isLeader = !!team && team.id === lot.leadingTeamId && lot.highestAmount !== null;
  const amount = isLeader ? lot.highestAmount! : custom ? Number(custom) : next;
  const paused = s.auction.status !== 'LIVE' || lot.status !== 'LIVE';

  const blockFor = (t: PublicTeam): string | null => {
    if (t.squadCount >= t.maxSquadSize) return 'squad full';
    if (t.id === lot.leadingTeamId) return null; // sells at their current bid
    if ((t.maxBid ?? 0) < next) return 'not enough budget';
    if (paused) return 'resume to sell';
    return null;
  };

  let problem: string | null = null;
  if (!team) problem = 'Choose the team that bought the player';
  else if (blockFor(team)) problem = `${team.name}: ${blockFor(team)}`;
  else if (!isLeader) {
    const check = checkBidAmount(amount, next, team.maxBid ?? 0, s.rules);
    if (!check.ok) {
      problem =
        check.reason === 'INSUFFICIENT_FUNDS'
          ? `${team.name} can pay at most ${money(team.maxBid)}`
          : check.reason === 'INVALID_AMOUNT'
            ? `Use steps of ${money(s.rules.fixedIncrement)}`
            : `The price must be at least ${money(next)}`;
    }
  }

  const confirm = async () => {
    if (!team || problem) return;
    setBusy(true);
    const ok = await run(
      { type: 'LOT_SELL', appearanceId: lot.appearanceId, teamId: team.id, amount, expectedLotVersion: lot.lotVersion },
      `SOLD: ${lot.playerName} to ${team.name} for ${money(amount)}`,
    );
    setBusy(false);
    if (ok) setOpen(false);
  };

  return (
    <AlertDialog.Root open={open} onOpenChange={setOpen}>
      <AlertDialog.Trigger asChild>
        <Button variant="primary" icon={<BadgeCheck className="size-4" />} disabled={!canControl} data-testid="mark-sold">
          Mark sold
        </Button>
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm" />
        <AlertDialog.Content className="glass fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl bg-navy-900/95 p-5 shadow-2xl">
          <AlertDialog.Title className="text-lg font-bold text-white">Mark {lot.playerName} sold</AlertDialog.Title>
          <AlertDialog.Description className="mt-1 text-sm text-slate-300">
            Pick the team that bought the player and confirm the price. The SOLD screen shows on the projector and every phone straight away.
          </AlertDialog.Description>

          <div className="mt-4 grid grid-cols-1 gap-2 min-[480px]:grid-cols-2" role="radiogroup" aria-label="Team that bought the player">
            {s.teams.map((t) => {
              const blocked = blockFor(t);
              const leading = t.id === lot.leadingTeamId;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={teamId === t.id}
                  disabled={!!blocked}
                  onClick={() => {
                    audio.click();
                    setTeamId(t.id);
                    setCustom('');
                  }}
                  className={clsx(
                    'flex min-w-0 items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left text-sm transition-all disabled:cursor-not-allowed disabled:opacity-40',
                    teamId === t.id ? 'border-emerald-400 bg-emerald-500/15 shadow-[0_0_20px_rgb(16_185_129/0.25)]' : 'border-white/10 bg-white/[0.03] hover:border-white/20 hover:bg-white/[0.06]',
                  )}
                >
                  <TeamChip team={t} size="sm" wrap className="min-w-0" />
                  <span className={clsx('tabular shrink-0 text-[11px]', leading ? 'font-bold text-gold-300' : 'text-slate-400')}>
                    {blocked ?? (leading ? `leading ${money(lot.highestAmount)}` : `max ${money(t.maxBid)}`)}
                  </span>
                </button>
              );
            })}
          </div>

          {team && !blockFor(team) && (
            <div className="mt-4 rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-400">Sale price</div>
              {isLeader ? (
                <p className="mt-1 text-sm text-slate-300">
                  <span className="tabular text-lg font-black text-gold-300">{money(amount)}</span> — {team.name}&apos;s current bid.
                </p>
              ) : (
                <div className="mt-1 flex flex-wrap items-center gap-3">
                  <span className="tabular text-lg font-black text-gold-300">{money(amount)}</span>
                  {s.rules.allowJumpBids && (
                    <Input
                      type="number"
                      inputMode="numeric"
                      aria-label="Sale price"
                      placeholder={`Other (min ${next})`}
                      min={next}
                      step={s.rules.fixedIncrement}
                      value={custom}
                      onChange={(e) => setCustom(e.target.value)}
                      className="h-9 w-40"
                    />
                  )}
                  <span className="text-xs text-slate-400">
                    {lot.highestAmount === null ? 'Opening price (base price) unless you type another.' : `Next legal bid; type a higher amount if one was called.`}
                  </span>
                </div>
              )}
            </div>
          )}

          {problem && <p className="mt-3 text-sm text-amber-200">{problem}</p>}

          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="ghost">Cancel</Button>
            </AlertDialog.Cancel>
            <Button variant="gold" icon={<BadgeCheck className="size-4" />} loading={busy} disabled={!!problem || busy || !canControl} onClick={() => void confirm()} data-testid="confirm-mark-sold">
              {team && !problem ? `Sell to ${team.name} for ${money(amount)}` : 'Sell'}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
