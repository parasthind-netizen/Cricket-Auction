import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { formatPoints } from '@shared/format';
import { api } from '../../lib/api';

interface PrintCombinedData {
  events: Array<{ id: string; name: string; season: string | null; companyName: string | null; currencyMode: 'POINTS' | 'INR'; inrPerPoint: number }>;
  rows: Array<Record<string, string | number>>;
  teams: Array<Record<string, string | number>>;
}

/**
 * Print-friendly final squads across several events (same layout as one event's
 * print page): one block per team, each player with the event they were bought in.
 */
export default function PrintCombinedSquadsPage() {
  const [params] = useSearchParams();
  const auctions = params.get('auctions') ?? '';
  const q = useQuery({ queryKey: ['print-combined', auctions], queryFn: () => api.get<PrintCombinedData>(`/api/admin/reports/combined/print?auctions=${encodeURIComponent(auctions)}`) });
  if (q.error) return <p className="p-8 text-rose-600">Could not build the report: {q.error.message}</p>;
  if (!q.data) return <p className="p-8 text-slate-500">Loading…</p>;
  const { events, rows, teams } = q.data;
  const first = events[0];
  const money = (v: number) => formatPoints(v, first?.currencyMode ?? 'POINTS', first?.inrPerPoint ?? 1);
  const num = (v: string | number | undefined) => (v === '' || v === undefined ? null : Number(v));
  return (
    <div className="min-h-screen bg-white p-8 text-slate-900">
      <div className="no-print mb-6 flex gap-3">
        <button className="rounded bg-emerald-600 px-4 py-2 font-semibold text-white" onClick={() => window.print()}>
          Print
        </button>
        <button className="rounded border border-slate-300 px-4 py-2" onClick={() => window.close()}>
          Close
        </button>
      </div>
      <h1 className="text-3xl font-black">Final squads</h1>
      <p className="mb-6 text-slate-600">
        {first?.companyName ?? 'Techsara Solutions'} · combined from {events.map((e) => e.name).join(', ')} · amounts in {first?.currencyMode === 'INR' ? 'virtual INR' : 'auction points'}
      </p>
      <div className="grid gap-6 md:grid-cols-2">
        {teams.map((t) => {
          const players = rows.filter((r) => r.team === t.team);
          const perEvent = events
            .map((e, i) => ({ name: e.name, spent: num(t[`spent_${i}`]), left: num(t[`remaining_${i}`]) }))
            .filter((e) => e.spent !== null);
          return (
            <section key={String(t.team)} className="break-inside-avoid rounded-lg border border-slate-300 p-4" data-testid="print-team">
              <h2 className="flex items-center gap-2 text-xl font-bold">
                <span className="inline-block size-4 rounded" style={{ background: String(t.color ?? '#94a3b8') }} /> {t.team}
              </h2>
              <p className="text-sm text-slate-600">
                Captain: {t.captain || '—'} · Spent {money(Number(t.total_spent))} · {t.players_bought} players
              </p>
              {perEvent.length > 1 && (
                <p className="text-xs text-slate-500">
                  {perEvent.map((e) => `${e.name}: spent ${money(e.spent!)}, left ${money(e.left ?? 0)}`).join(' · ')}
                </p>
              )}
              <table className="mt-3 w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-300 text-left">
                    <th className="py-1">Player</th>
                    <th>Employee ID</th>
                    <th>Dept</th>
                    <th>Role</th>
                    <th>Event</th>
                    <th className="text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {players.map((p, i) => (
                    <tr key={i} className="border-b border-slate-100">
                      <td className="py-1 font-semibold">{p.player}</td>
                      <td>{p.employee_id}</td>
                      <td>{p.department}</td>
                      <td>{p.role}</td>
                      <td>{p.event}</td>
                      <td className="text-right tabular-nums">{p.amount === '' ? '—' : money(Number(p.amount))}</td>
                    </tr>
                  ))}
                  {!players.length && (
                    <tr>
                      <td colSpan={6} className="py-2 text-slate-500">
                        No players
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              {players.some((p) => p.note) && <p className="mt-2 text-xs text-amber-700">A player here was bought in more than one event: check before publishing.</p>}
            </section>
          );
        })}
      </div>
    </div>
  );
}
