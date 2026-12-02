import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, Download, FileSpreadsheet, Printer, XCircle } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import type { AuctionSummary } from '../../lib/admin-types';
import { Button, Card, CardHeader, EmptyState, LoadingBlock, PageHeader, Select, StatusBadge, Table, Td, Th } from '../../components/ui';
import { RequireAuction } from './AdminApp';
import { AssignPlayerDialog } from './AssignPlayerDialog';

const KINDS = [
  { value: 'final-squads', label: 'Final squads' },
  { value: 'budget-summary', label: 'Team budget summary & reconciliation' },
  { value: 'ledger', label: 'Financial ledger' },
  { value: 'players', label: 'Sold / unsold / pending players' },
  { value: 'rounds', label: 'Round history' },
  { value: 'bids', label: 'Bid history' },
  { value: 'sales', label: 'Sales & corrections' },
];

interface SheetJson {
  name: string;
  columns: Array<{ key: string; header: string }>;
  rows: Array<Record<string, unknown>>;
  allReconcile?: boolean;
}

export default function ReportsPage() {
  return (
    <>
      <PageHeader title="Reports" subtitle="All figures come from committed database state. Exports neutralise spreadsheet formulas." />
      <RequireAuction>{(id) => <Body auctionId={id} />}</RequireAuction>
      <CombinedReports />
    </>
  );
}

function Body({ auctionId }: { auctionId: string }) {
  const [kind, setKind] = useState('final-squads');
  const q = useQuery({ queryKey: ['report', auctionId, kind], queryFn: () => api.get<SheetJson>(`/api/admin/auctions/${auctionId}/reports/${kind}?format=json`) });
  const dl = (format: 'csv' | 'xlsx') => api.download(`/api/admin/auctions/${auctionId}/reports/${kind}?format=${format}`, `${kind}.${format}`).catch((e) => toast.error(errorMessage(e)));
  return (
    <Card>
      <CardHeader
        title={
          <div className="flex items-center gap-3">
            <label htmlFor="kind" className="sr-only">
              Report
            </label>
            <Select id="kind" value={kind} onChange={(e) => setKind(e.target.value)} className="w-80">
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </Select>
          </div>
        }
        actions={
          <>
            <Button icon={<Download className="size-4" />} onClick={() => dl('csv')}>
              CSV
            </Button>
            <Button icon={<FileSpreadsheet className="size-4" />} onClick={() => dl('xlsx')}>
              XLSX
            </Button>
            <Button variant="secondary" onClick={() => api.download(`/api/admin/auctions/${auctionId}/reports-all.xlsx`, 'all-reports.xlsx').catch((e) => toast.error(errorMessage(e)))}>
              All reports (XLSX)
            </Button>
            <a href={`/admin/print/${auctionId}`} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-lg bg-emerald-500 px-4 text-sm font-semibold text-navy-950 hover:bg-emerald-400">
              <Printer className="size-4" /> Print final squads
            </a>
          </>
        }
      />
      {kind === 'budget-summary' && q.data && (
        <div className={`mx-5 mt-4 flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold ${q.data.allReconcile ? 'bg-emerald-500/10 text-emerald-200' : 'bg-rose-500/10 text-rose-200'}`}>
          {q.data.allReconcile ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
          {q.data.allReconcile ? 'Every team reconciles: ledger balance = adjusted budget − spent, and squads match sales.' : 'A team does not reconcile — investigate before publishing results.'}
        </div>
      )}
      {q.isLoading ? <LoadingBlock /> : !q.data?.rows.length ? <EmptyState title="Nothing to show yet" /> : <SheetTable sheet={q.data} />}
    </Card>
  );
}

function SheetTable({ sheet, action }: { sheet: SheetJson; action?: { label: string; onClick: (row: Record<string, unknown>) => void } }) {
  return (
    <Table className="mt-2 max-h-[70vh]">
      <thead>
        <tr>
          {sheet.columns.map((c) => (
            <Th key={c.key}>{c.header}</Th>
          ))}
          {action && <Th className="text-right">Action</Th>}
        </tr>
      </thead>
      <tbody>
        {sheet.rows.map((r, i) => (
          <tr key={i} className="hover:bg-white/[0.03]">
            {sheet.columns.map((c) => (
              <Td key={c.key} className="tabular">
                {String(r[c.key] ?? '')}
              </Td>
            ))}
            {action && (
              <Td className="text-right">
                <Button size="sm" variant="primary" onClick={() => action.onClick(r)} aria-label={`${action.label} ${String(r.player ?? '')}`}>
                  {action.label}
                </Button>
              </Td>
            )}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

/**
 * One report across several events, e.g. the main auction and a later event for
 * the players left unsold. Teams with the same name are put together.
 */
function CombinedReports() {
  const qc = useQueryClient();
  const auctions = useQuery({ queryKey: ['auctions', 'with-archived'], queryFn: () => api.get<AuctionSummary[]>('/api/admin/auctions?archived=true') });
  const [picked, setPicked] = useState<string[]>([]);
  const [kind, setKind] = useState<'squads' | 'summary' | 'unsold'>('squads');
  const [assigning, setAssigning] = useState<Record<string, unknown> | null>(null);
  const ids = encodeURIComponent(picked.join(','));
  const ready = picked.length >= 2;
  const q = useQuery({
    queryKey: ['combined-report', picked.join(','), kind],
    enabled: ready,
    queryFn: () => api.get<SheetJson>(`/api/admin/reports/combined?auctions=${ids}&kind=${kind}&format=json`),
  });
  const dl = (k: string, format: 'csv' | 'xlsx') =>
    api.download(`/api/admin/reports/combined?auctions=${ids}&kind=${k}&format=${format}`, `combined-${k}.${format}`).catch((e) => toast.error(errorMessage(e)));
  const events = (auctions.data ?? []).filter((a) => a.status !== 'DRAFT');
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <Card className="mt-6" data-testid="combined-reports">
      <CardHeader
        title="Combined report (several events)"
        subtitle="For example the main auction and a second event for players left unsold. Teams with the same name are put together; each player shows the event they were bought in."
        actions={
          <>
            <Select value={kind} onChange={(e) => setKind(e.target.value as 'squads' | 'summary' | 'unsold')} className="w-60" aria-label="Combined report">
              <option value="squads">Combined squads</option>
              <option value="summary">Combined team summary</option>
              <option value="unsold">Still unsold players</option>
            </Select>
            <Button icon={<Download className="size-4" />} disabled={!ready} onClick={() => dl(kind, 'csv')}>
              CSV
            </Button>
            <Button icon={<FileSpreadsheet className="size-4" />} disabled={!ready} onClick={() => dl(kind, 'xlsx')}>
              XLSX
            </Button>
            <Button variant="secondary" disabled={!ready} onClick={() => dl('all', 'xlsx')}>
              All sheets (XLSX)
            </Button>
            {ready ? (
              <a
                href={`/admin/print-combined?auctions=${ids}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-emerald-500 px-4 text-sm font-semibold text-navy-950 hover:bg-emerald-400"
              >
                <Printer className="size-4" /> Print final squads
              </a>
            ) : (
              <Button icon={<Printer className="size-4" />} disabled>
                Print final squads
              </Button>
            )}
          </>
        }
      />
      <fieldset className="flex flex-wrap gap-2 px-5 pt-4">
        <legend className="sr-only">Events to combine</legend>
        {auctions.isLoading && <LoadingBlock />}
        {events.map((a) => (
          <label key={a.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-sm hover:bg-white/[0.06]">
            <input type="checkbox" className="size-4 accent-emerald-500" checked={picked.includes(a.id)} onChange={() => toggle(a.id)} />
            <span className="font-semibold text-white">{a.name}</span>
            <StatusBadge status={a.status} />
          </label>
        ))}
        {!auctions.isLoading && events.length < 2 && <p className="text-sm text-slate-400">At least two events are needed.</p>}
      </fieldset>
      {!ready ? (
        <EmptyState title="Choose two or more events">Tick the events to combine, for example your main auction and the event for unsold players.</EmptyState>
      ) : q.isLoading ? (
        <LoadingBlock />
      ) : q.error ? (
        <EmptyState title="Could not build the report">{errorMessage(q.error)}</EmptyState>
      ) : !q.data?.rows.length ? (
        <EmptyState title={kind === 'unsold' ? 'No players left unsold' : 'Nothing to show yet'} />
      ) : (
        <>
          {kind === 'unsold' && (
            <p className="px-5 pt-3 text-sm text-slate-300">Players not bought in any of these events. Assign puts a player straight into a team at a price; the combined squads and summary include them.</p>
          )}
          <SheetTable sheet={q.data} action={kind === 'unsold' ? { label: 'Assign', onClick: setAssigning } : undefined} />
        </>
      )}
      {assigning && (
        <AssignPlayerDialog
          open
          onOpenChange={(o) => !o && setAssigning(null)}
          auctionId={String(assigning.auction_id)}
          enrollmentId={String(assigning.enrollment_id)}
          playerName={String(assigning.player)}
          basePrice={Number(assigning.base_price)}
          onDone={() => void qc.invalidateQueries({ queryKey: ['combined-report'] })}
        />
      )}
    </Card>
  );
}
