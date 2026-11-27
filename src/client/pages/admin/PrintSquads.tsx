import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { formatPoints } from '@shared/format';
import { api } from '../../lib/api';
import type { TeamRow } from '../../lib/admin-types';

interface PrintData {
  auction: { name: string; season: string | null; companyName: string | null; currencyMode: 'POINTS' | 'INR'; inrPerPoint: number };
  rows: Array<Record<string, string | number>>;
  teams: TeamRow[];
}

/** Print-friendly final squads (white background, one team block each). */
export default function PrintSquadsPage() {
  const { auctionId = '' } = useParams();
  const q = useQuery({ queryKey: ['print', auctionId], queryFn: () => api.get<PrintData>(`/api/admin/auctions/${auctionId}/print/final-squads`) });
  if (!q.data) return <p className="p-8 text-slate-500">Loading…</p>;
  const { auction, rows, teams } = q.data;
  const money = (v: number) => formatPoints(v, auction.currencyMode, auction.inrPerPoint);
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
      <h1 className="text-3xl font-black">{auction.name} — Final squads</h1>
      <p className="mb-6 text-slate-600">
        {auction.companyName ?? 'Techsara Solutions'} {auction.season ? `· Season ${auction.season}` : ''} · amounts in {auction.currencyMode === 'INR' ? 'virtual INR' : 'auction points'}
      </p>
      <div className="grid gap-6 md:grid-cols-2">
        {teams.map((t) => {
          const players = rows.filter((r) => r.team === t.name);
          return (
            <section key={t.id} className="break-inside-avoid rounded-lg border border-slate-300 p-4">
              <h2 className="flex items-center gap-2 text-xl font-bold">
                <span className="inline-block size-4 rounded" style={{ background: t.primaryColor }} /> {t.name}
              </h2>
              <p className="text-sm text-slate-600">
                Captain: {t.captain?.displayName ?? '—'} · Spent {money(t.spent)} · Remaining {money(t.remaining)} · {t.squadCount} players
              </p>
              <table className="mt-3 w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-300 text-left">
                    <th className="py-1">Player</th>
                    <th>Employee ID</th>
                    <th>Dept</th>
                    <th>Role</th>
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
                      <td className="text-right tabular-nums">{p.amount === '' ? '—' : money(Number(p.amount))}</td>
                    </tr>
                  ))}
                  {!players.length && (
                    <tr>
                      <td colSpan={5} className="py-2 text-slate-500">
                        No players
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </section>
          );
        })}
      </div>
    </div>
  );
}
