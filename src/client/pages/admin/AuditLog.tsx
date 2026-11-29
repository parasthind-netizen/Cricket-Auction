import { useQuery } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { formatDateTime } from '@shared/format';
import { api } from '../../lib/api';
import { Button, Card, EmptyState, Input, LoadingBlock, PageHeader, Select, Table, Td, Th } from '../../components/ui';
import { useSelectedAuction } from './AdminApp';

interface AuditRow {
  id: string;
  actorLabel: string;
  action: string;
  auctionId: string | null;
  entityType: string | null;
  entityId: string | null;
  reason: string | null;
  before: unknown;
  after: unknown;
  createdAt: string;
  requestId: string | null;
}

export default function AuditLogPage() {
  const { auctions, auctionId } = useSelectedAuction();
  const [auction, setAuction] = useState<string>(auctionId ?? '');
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const params = new URLSearchParams({ auctionId: auction, action, actor, page: String(page) });
  const q = useQuery({ queryKey: ['audit', params.toString()], queryFn: () => api.get<{ total: number; pageSize: number; items: AuditRow[] }>(`/api/admin/audit?${params}`) });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;
  return (
    <>
      <PageHeader title="Audit Log" subtitle="Who did what and when, with reasons and safe before/after values. Credentials and link tokens are never recorded." />
      <Card>
        <div className="flex flex-wrap gap-3 p-4">
          <Select value={auction} onChange={(e) => { setAuction(e.target.value); setPage(1); }} className="max-w-xs" aria-label="Auction">
            <option value="">All events and system</option>
            {auctions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
          <Input placeholder="Action contains… (e.g. sale, lot, login)" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} className="max-w-xs" aria-label="Action filter" />
          <Input placeholder="Actor" value={actor} onChange={(e) => { setActor(e.target.value); setPage(1); }} className="max-w-[12rem]" aria-label="Actor filter" />
          <span className="ml-auto self-center text-sm text-slate-400">{q.data?.total ?? 0} entries</span>
        </div>
        {q.isLoading ? <LoadingBlock /> : !q.data?.items.length ? <EmptyState title="No audit entries" /> : (
          <Table>
            <thead><tr><Th>Time</Th><Th>Actor</Th><Th>Action</Th><Th>Entity</Th><Th>Reason</Th><Th /></tr></thead>
            <tbody>
              {q.data.items.map((r) => (
                <Fragment key={r.id}>
                  <tr className="hover:bg-white/[0.03]">
                    <Td className="whitespace-nowrap text-xs text-slate-400">{formatDateTime(r.createdAt)}</Td>
                    <Td className="font-mono text-xs">{r.actorLabel}</Td>
                    <Td className="font-semibold text-cream-100">{r.action}</Td>
                    <Td className="text-xs text-slate-400">{r.entityType}{r.entityId ? `, ${r.entityId.slice(0, 8)}` : ''}</Td>
                    <Td className="text-slate-300">{r.reason}</Td>
                    <Td>{(r.before != null || r.after != null) && <Button size="sm" variant="ghost" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Hide' : 'Details'}</Button>}</Td>
                  </tr>
                  {open === r.id && (
                    <tr key={`${r.id}-d`}>
                      <Td colSpan={6}>
                        <div className="grid gap-3 md:grid-cols-2">
                          <pre className="max-h-64 overflow-auto rounded-lg bg-board-950 p-3 text-xs text-slate-300">Before: {JSON.stringify(r.before, null, 2)}</pre>
                          <pre className="max-h-64 overflow-auto rounded-lg bg-board-950 p-3 text-xs text-slate-300">After: {JSON.stringify(r.after, null, 2)}</pre>
                        </div>
                      </Td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </Table>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-end gap-2 p-3">
            <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
            <span className="text-sm text-slate-400">Page {page} / {pages}</span>
            <Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        )}
      </Card>
    </>
  );
}
