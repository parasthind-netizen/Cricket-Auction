import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Activity, AlertTriangle, CheckCircle2, MonitorPlay, Users } from 'lucide-react';
import type { SetupWarning } from '@shared/rules';
import type { AdminSnapshot } from '@shared/types';
import { formatDateTime } from '@shared/format';
import { api } from '../../lib/api';
import { Badge, Card, CardHeader, EmptyState, LoadingBlock, PageHeader, Stat, StatusBadge } from '../../components/ui';
import { moneyOf, TeamBudgetGrid } from '../../components/live-widgets';
import { RequireAuction, useSelectedAuction } from './AdminApp';

interface StatusInfo {
  appVersion: string;
  database: { ok: boolean; latencyMs: number };
  services: { api: { healthy: boolean; ageMs: number | null }; worker: { healthy: boolean; ageMs: number | null } };
  outbox: { unpublished: number };
  overdueJobs: number;
  sockets: number;
}

export function SystemHealth() {
  const q = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusInfo>('/api/admin/status'), refetchInterval: 5000 });
  if (!q.data) return <LoadingBlock />;
  const s = q.data;
  const ok = (v: boolean) => (v ? <Badge tone="emerald">OK</Badge> : <Badge tone="rose">Problem</Badge>);
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-3">
      <div className="flex items-center justify-between rounded-lg bg-board-950/50 px-3 py-2">
        <dt className="text-slate-400">Database</dt>
        <dd className="flex items-center gap-2">
          {ok(s.database.ok)} <span className="tabular text-slate-400">{s.database.latencyMs} ms</span>
        </dd>
      </div>
      <div className="flex items-center justify-between rounded-lg bg-board-950/50 px-3 py-2">
        <dt className="text-slate-400">API heartbeat</dt>
        <dd>{ok(s.services.api.healthy)}</dd>
      </div>
      <div className="flex items-center justify-between rounded-lg bg-board-950/50 px-3 py-2">
        <dt className="text-slate-400">Deadline worker</dt>
        <dd>{ok(s.services.worker.healthy)}</dd>
      </div>
      <div className="flex items-center justify-between rounded-lg bg-board-950/50 px-3 py-2">
        <dt className="text-slate-400">Live connections</dt>
        <dd className="tabular font-bold text-cream-100">{s.sockets}</dd>
      </div>
      <div className="flex items-center justify-between rounded-lg bg-board-950/50 px-3 py-2">
        <dt className="text-slate-400">Unpublished events</dt>
        <dd className="tabular font-bold text-cream-100">{s.outbox.unpublished}</dd>
      </div>
      <div className="flex items-center justify-between rounded-lg bg-board-950/50 px-3 py-2">
        <dt className="text-slate-400">Overdue jobs</dt>
        <dd className="tabular font-bold text-cream-100">{s.overdueJobs}</dd>
      </div>
    </dl>
  );
}

export function WarningsList({ warnings }: { warnings: SetupWarning[] | undefined }) {
  if (!warnings) return <LoadingBlock />;
  if (!warnings.length)
    return (
      <p className="flex items-center gap-2 text-sm text-cream-300">
        <CheckCircle2 className="size-4" /> Setup looks feasible.
      </p>
    );
  return (
    <ul className="space-y-2">
      {warnings.map((w, i) => (
        <li key={i} className="flex items-start gap-2 text-sm">
          <AlertTriangle className={w.level === 'error' ? 'mt-0.5 size-4 shrink-0 text-rose-400' : w.level === 'warning' ? 'mt-0.5 size-4 shrink-0 text-amber-400' : 'mt-0.5 size-4 shrink-0 text-sky-400'} />
          <span className="text-slate-200">{w.message}</span>
        </li>
      ))}
    </ul>
  );
}

export default function OverviewPage() {
  const { auctions } = useSelectedAuction();
  return (
    <>
      <PageHeader title="Overview" subtitle="Event status, setup checks and system health at a glance." />
      <RequireAuction>
        {(auctionId) => <OverviewBody auctionId={auctionId} />}
      </RequireAuction>
      {auctions.length > 1 && (
        <Card className="mt-6">
          <CardHeader title="All events" />
          <ul className="divide-y divide-white/5">
            {auctions.map((a) => (
              <li key={a.id} className="flex items-center justify-between px-5 py-3 text-sm">
                <span className="font-semibold text-cream-100">{a.name}</span>
                <span className="flex items-center gap-3 text-slate-400">
                  {a.sold}/{a.players} sold <StatusBadge status={a.status} />
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

function OverviewBody({ auctionId }: { auctionId: string }) {
  const snap = useQuery({ queryKey: ['admin-snapshot', auctionId], queryFn: () => api.get<AdminSnapshot>(`/api/admin/auctions/${auctionId}/snapshot`), refetchInterval: 5000 });
  const warnings = useQuery({ queryKey: ['warnings', auctionId], queryFn: () => api.get<SetupWarning[]>(`/api/admin/auctions/${auctionId}/warnings`) });
  const s = snap.data;
  if (!s) return <LoadingBlock />;
  const money = moneyOf(s);
  const spent = s.teams.reduce((acc, t) => acc + (t.spent ?? 0), 0);
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        <Stat label="Status" value={<StatusBadge status={s.auction.status} />} hint={`Round ${s.auction.currentRound}`} />
        <Stat label="Players" value={s.progress.total} />
        <Stat label="Sold" value={s.progress.sold} tone="emerald" />
        <Stat label="Unsold" value={s.progress.unsold} tone="rose" />
        <Stat label="Pending" value={s.progress.pending + s.progress.live} tone="gold" />
        <Stat label="Points spent" value={money(spent)} />
      </div>
      <div className="flex flex-wrap gap-3">
        <Link to="/admin/live" className="inline-flex items-center gap-2 rounded-lg bg-cream-500 px-4 py-2.5 text-sm font-bold text-board-950 hover:bg-cream-400">
          <Activity className="size-4" /> Open Live Control
        </Link>
        <Link to="/admin/audience" className="inline-flex items-center gap-2 rounded-lg border border-white/15 px-4 py-2.5 text-sm font-bold text-cream-100 hover:bg-white/5">
          <MonitorPlay className="size-4" /> Audience link & projector
        </Link>
        <Link to="/admin/captains" className="inline-flex items-center gap-2 rounded-lg border border-white/15 px-4 py-2.5 text-sm font-bold text-cream-100 hover:bg-white/5">
          <Users className="size-4" /> Captains
        </Link>
      </div>
      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Team budgets" subtitle="Remaining purse, squad size and maximum legal next bid." />
          <div className="p-4">{s.teams.length ? <TeamBudgetGrid snapshot={s} /> : <EmptyState title="No teams yet">Add teams on the Teams page.</EmptyState>}</div>
        </Card>
        <Card>
          <CardHeader title="Setup checks" />
          <div className="p-5">
            <WarningsList warnings={warnings.data} />
          </div>
        </Card>
      </div>
      <Card>
        <CardHeader title="System health" subtitle="Refreshes every 5 seconds." />
        <div className="p-5">
          <SystemHealth />
        </div>
      </Card>
      {s.completedSales.length > 0 && (
        <Card>
          <CardHeader title="Latest sales" />
          <ul className="divide-y divide-white/5">
            {s.completedSales.slice(0, 8).map((x) => (
              <li key={x.saleId} className="flex items-center justify-between px-5 py-2.5 text-sm">
                <span className="font-semibold text-cream-100">{x.playerName}</span>
                <span className="text-slate-300">{x.teamName}</span>
                <span className="tabular font-bold text-cream-300">{money(x.amount)}</span>
                <span className="text-xs text-slate-500">{formatDateTime(x.at, s.auction.timezone)}</span>
                {x.reversed && <Badge tone="rose">Reversed</Badge>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
