import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, Download, FileSpreadsheet, Printer, XCircle } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { Button, Card, CardHeader, EmptyState, LoadingBlock, PageHeader, Select, Table, Td, Th } from '../../components/ui';
import { RequireAuction } from './AdminApp';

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
      {q.isLoading ? (
        <LoadingBlock />
      ) : !q.data?.rows.length ? (
        <EmptyState title="Nothing to show yet" />
      ) : (
        <Table className="mt-2 max-h-[70vh]">
          <thead>
            <tr>
              {q.data.columns.map((c) => (
                <Th key={c.key}>{c.header}</Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {q.data.rows.map((r, i) => (
              <tr key={i} className="hover:bg-white/[0.03]">
                {q.data!.columns.map((c) => (
                  <Td key={c.key} className="tabular">
                    {String(r[c.key] ?? '')}
                  </Td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}
