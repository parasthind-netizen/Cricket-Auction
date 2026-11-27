import clsx from 'clsx';
import { useEffect, useState } from 'react';
import { Gavel } from 'lucide-react';
import { checkBidAmount, quickBidAmounts } from '@shared/rules';
import type { AnyCommand } from '@shared/schemas';
import type { AdminSnapshot, PublicTeam } from '@shared/types';
import { audio } from '../../lib/audio';
import { moneyOf, TeamChip } from '../../components/live-widgets';
import { Button, Input } from '../../components/ui';

type Run = (command: AnyCommand, ok: string) => Promise<boolean>;

/**
 * Auctioneer mode: record a bid called out in the room for a team.
 * Goes through exactly the same server checks as a captain's bid (minimum,
 * increment steps, the team's budget and squad, no outbidding yourself) and is
 * written to the audit log under the administrator's name.
 */
export function RecordBidPanel({ s, run, canControl }: { s: AdminSnapshot; run: Run; canControl: boolean }) {
  const lot = s.lot!;
  const money = moneyOf(s);
  const [teamId, setTeamId] = useState('');
  const [chosen, setChosen] = useState<number | null>(null);
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);

  // The price changed (new bid, pause, add time): reset the amount so a stale choice is never recorded.
  useEffect(() => {
    setChosen(null);
    setCustom('');
  }, [lot.appearanceId, lot.lotVersion]);
  useEffect(() => setTeamId(''), [lot.appearanceId]);

  const team = s.teams.find((t) => t.id === teamId) ?? null;
  const next = lot.nextBidAmount;
  const live = lot.status === 'LIVE' && s.auction.status === 'LIVE';
  const blockFor = (t: PublicTeam): string | null =>
    t.id === lot.leadingTeamId ? 'leading' : t.squadCount >= t.maxSquadSize ? 'squad full' : (t.maxBid ?? 0) < next ? 'no funds' : null;
  const options = team && !blockFor(team) ? quickBidAmounts(next, team.maxBid ?? 0, s.rules) : [];
  const amount = chosen ?? next;
  const check = team ? checkBidAmount(amount, next, team.maxBid ?? 0, s.rules) : null;

  let problem: string | null = null;
  if (!live) problem = 'Bidding is paused — resume to record bids';
  else if (!team) problem = 'Choose the team that called the bid';
  else if (blockFor(team)) problem = `${team.name}: ${blockFor(team)}`;
  else if (check && !check.ok) {
    problem =
      check.reason === 'INSUFFICIENT_FUNDS'
        ? `${team.name} can bid at most ${money(team.maxBid)}`
        : check.reason === 'INVALID_AMOUNT'
          ? `Use steps of ${money(s.rules.fixedIncrement)}`
          : `Minimum bid is ${money(next)}`;
  }

  const record = async () => {
    if (!team) return;
    setBusy(true);
    const ok = await run(
      { type: 'ADMIN_BID', appearanceId: lot.appearanceId, teamId: team.id, amount, expectedLotVersion: lot.lotVersion },
      `Recorded: ${team.name} ${money(amount)}`,
    );
    setBusy(false);
    if (ok) {
      // Ready for the next call: that team now leads and cannot bid again until outbid.
      setTeamId('');
      setChosen(null);
      setCustom('');
    }
  };

  return (
    <section className="rounded-2xl border border-gold-400/20 bg-gradient-to-br from-gold-400/[0.06] to-transparent p-4" aria-label="Record a bid called out in the room">
      <h3 className="text-sm font-bold uppercase tracking-wide text-slate-400">Record a bid (called out in the room)</h3>
      <p className="mt-1 text-xs text-slate-400">
        Tap the team, then <span className="font-semibold text-slate-200">Record</span>: it records the next bid,{' '}
        <span className="tabular font-bold text-gold-200">{money(next)}</span>
        {lot.highestAmount !== null ? ` (${money(lot.highestAmount)} + ${money(next - lot.highestAmount)} increment)` : ' (opening bid at the base price)'}.
        {s.rules.allowJumpBids ? ` If a higher amount is called, pick or type it first (steps of ${money(s.rules.fixedIncrement)}).` : ''} Same checks as captains&apos; phones; recorded under
        your name in the audit log.
      </p>

      <div className="mt-3 grid grid-cols-1 gap-2 min-[480px]:grid-cols-2 2xl:grid-cols-3" role="radiogroup" aria-label="Team that bid">
        {s.teams.map((t) => {
          const blocked = blockFor(t);
          return (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={teamId === t.id}
              disabled={!!blocked || !live}
              onClick={() => {
                audio.click();
                setTeamId(t.id);
                // Tapping a team always starts from the default: the next bid (highest + increment).
                if (t.id !== teamId) {
                  setChosen(null);
                  setCustom('');
                }
              }}
              className={clsx(
                'flex min-w-0 items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left text-sm transition-all disabled:cursor-not-allowed disabled:opacity-40',
                teamId === t.id ? 'border-emerald-400 bg-emerald-500/15 shadow-[0_0_20px_rgb(16_185_129/0.25)]' : 'border-white/10 bg-white/[0.03] hover:border-white/20 hover:bg-white/[0.06]',
              )}
            >
              <TeamChip team={t} size="sm" wrap className="min-w-0" />
              <span className="tabular shrink-0 text-[11px] text-slate-400">{blocked ?? `max ${money(t.maxBid)}`}</span>
            </button>
          );
        })}
      </div>

      {team && options.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Bid amount to record">
          {options.map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={amount === v}
              onClick={() => {
                audio.click();
                setChosen(v === next ? null : v);
                setCustom('');
              }}
              className={clsx(
                'tabular rounded-lg border px-3 py-1.5 text-sm font-bold',
                amount === v ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200' : 'border-white/15 bg-navy-900 text-slate-200 hover:bg-white/5',
              )}
            >
              {money(v)}
            </button>
          ))}
          {s.rules.allowJumpBids && (
            <Input
              type="number"
              inputMode="numeric"
              aria-label="Other amount to record"
              placeholder="Other amount"
              min={next}
              step={s.rules.fixedIncrement}
              value={custom}
              onChange={(e) => {
                setCustom(e.target.value);
                setChosen(e.target.value === '' ? null : Number(e.target.value));
              }}
              className="h-9 w-36"
            />
          )}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button variant="gold" icon={<Gavel className="size-4" />} disabled={!canControl || !!problem || busy} loading={busy} data-testid="record-bid" onClick={record}>
          {team ? `Record ${team.name} — ${money(amount)}` : `Record bid — ${money(amount)}`}
        </Button>
        {problem && <span className="text-sm text-amber-200">{problem}</span>}
      </div>
    </section>
  );
}
