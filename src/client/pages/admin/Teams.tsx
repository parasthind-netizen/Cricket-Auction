import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { BookOpen, Coins, Pencil, Plus, Save, Upload } from 'lucide-react';
import { formatDateTime, formatPoints } from '@shared/format';
import { ROLE_LABELS, type PlayerRole } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { sendAdminCommand, commandToast } from '../../lib/admin-hooks';
import type { AuctionDetail, TeamRow, UserRow } from '../../lib/admin-types';
import { TeamChip } from '../../components/live-widgets';
import { Badge, Button, Card, CardHeader, ConfirmButton, EmptyState, ErrorNote, Field, InfoNote, Input, LoadingBlock, Modal, PageHeader, Select, Table, Td, Textarea, Th } from '../../components/ui';
import { RequireAuction } from './AdminApp';

interface Template {
  id: string;
  name: string;
  shortName: string;
  primaryColor: string;
  secondaryColor: string;
  defaultBudget: number | null;
  logoId: string | null;
}

export default function TeamsPage() {
  return (
    <>
      <PageHeader title="Teams" subtitle="Teams belong to one event. Budgets reconcile with the financial ledger; leading bids are shown as commitments, not deductions." />
      <RequireAuction>{(id) => <TeamsBody auctionId={id} />}</RequireAuction>
    </>
  );
}

function TeamsBody({ auctionId }: { auctionId: string }) {
  const qc = useQueryClient();
  const auction = useQuery({ queryKey: ['auction', auctionId], queryFn: () => api.get<AuctionDetail>(`/api/admin/auctions/${auctionId}`) });
  const teams = useQuery({ queryKey: ['teams', auctionId], queryFn: () => api.get<TeamRow[]>(`/api/admin/auctions/${auctionId}/teams`), refetchInterval: 10_000 });
  const captains = useQuery({ queryKey: ['users', 'CAPTAIN'], queryFn: () => api.get<UserRow[]>('/api/admin/users?role=CAPTAIN') });
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => api.get<Template[]>('/api/admin/team-templates') });
  const [editing, setEditing] = useState<TeamRow | 'new' | null>(null);
  const [adjusting, setAdjusting] = useState<TeamRow | null>(null);
  const [ledgerFor, setLedgerFor] = useState<TeamRow | null>(null);
  const [fromTemplates, setFromTemplates] = useState(false);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['teams', auctionId] });
    void qc.invalidateQueries({ queryKey: ['warnings', auctionId] });
    void qc.invalidateQueries({ queryKey: ['auctions'] });
  };
  const a = auction.data;
  if (!a || teams.isLoading) return <LoadingBlock />;
  const money = (v: number) => formatPoints(v, a.currencyMode, a.inrPerPoint);
  const canStructure = ['DRAFT', 'READY', 'PAUSED'].includes(a.status);
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <Button variant="primary" icon={<Plus className="size-4" />} disabled={!canStructure} onClick={() => setEditing('new')}>Add team</Button>
        <Button variant="secondary" icon={<BookOpen className="size-4" />} disabled={!canStructure || !templates.data?.length} onClick={() => setFromTemplates(true)}>Add from templates</Button>
        {!canStructure && <InfoNote tone="amber">Pause the auction to add teams, change captains, limits or budgets. Names and colours can change any time.</InfoNote>}
      </div>
      <Card>
        {!teams.data?.length ? (
          <EmptyState title="No teams yet">Add at least two teams with captains before activating the event.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Team</Th><Th>Captain</Th><Th>Initial / adjusted</Th><Th>Spent</Th><Th>Remaining</Th><Th>Max next bid</Th><Th>Squad</Th><Th>Roles</Th><Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {teams.data.map((t) => (
                <tr key={t.id} className="hover:bg-white/[0.03]">
                  <Td><TeamChip team={{ ...t, logoUrl: t.logoId ? `/media/${t.logoId}` : null }} /></Td>
                  <Td>{t.captain ? t.captain.displayName : <Badge tone="amber">No captain</Badge>}</Td>
                  <Td className="tabular">{money(t.initialBudget)}{t.budgetTotal !== t.initialBudget && <div className="text-xs text-sky-300">adjusted {money(t.budgetTotal)}</div>}</Td>
                  <Td className="tabular">{money(t.spent)}</Td>
                  <Td className="tabular font-bold text-emerald-300">{money(t.remaining)}</Td>
                  <Td className="tabular">{money(t.maxBid)}</Td>
                  <Td className="tabular">{t.squadTotal} / {t.maxSquadSize ?? a.maxSquadSize}<div className="text-xs text-slate-400">min {t.minSquadSize ?? a.minSquadSize}{t.captainCounted ? ' · incl. captain' : ''}</div></Td>
                  <Td className="text-xs text-slate-300">
                    {(Object.keys(ROLE_LABELS) as PlayerRole[]).map((r) => <span key={r} className="mr-2 whitespace-nowrap">{ROLE_LABELS[r].slice(0, 3)} {t.composition[r] ?? 0}{a.roleTargets?.[r] ? `/${a.roleTargets[r]}` : ''}</span>)}
                  </Td>
                  <Td className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditing(t)}>Edit</Button>
                      <Button size="sm" variant="ghost" icon={<Coins className="size-4" />} onClick={() => setAdjusting(t)}>Adjust</Button>
                      <Button size="sm" variant="ghost" onClick={() => setLedgerFor(t)}>Ledger</Button>
                      {['DRAFT', 'READY', 'PAUSED'].includes(a.status) && (
                        <ConfirmButton size="sm" buttonVariant="ghost" variant="danger" title={`Remove ${t.name}?`} description="Possible in draft/ready, or while the auction is paused, when the team has no bids and no bought players. Its captain is unassigned. The record is archived, not erased." confirmLabel="Remove"
                          onConfirm={() => api.post(`/api/admin/teams/${t.id}/archive`).then(() => { toast.success('Team removed'); refresh(); }, (e) => toast.error(errorMessage(e)))}>Remove</ConfirmButton>
                      )}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <TemplatesCard templates={templates.data ?? []} onChange={() => void qc.invalidateQueries({ queryKey: ['templates'] })} teams={teams.data ?? []} />
      {editing && <TeamEditor auction={a} team={editing === 'new' ? null : editing} captains={captains.data ?? []} onClose={() => setEditing(null)} onSaved={refresh} />}
      {adjusting && <AdjustDialog auction={a} team={adjusting} onClose={() => setAdjusting(null)} onSaved={refresh} />}
      {ledgerFor && <LedgerDialog team={ledgerFor} money={money} timezone={a.timezone} onClose={() => setLedgerFor(null)} />}
      {fromTemplates && <FromTemplatesDialog auctionId={auctionId} templates={templates.data ?? []} onClose={() => setFromTemplates(false)} onSaved={refresh} />}
    </>
  );
}

function TeamEditor({ auction, team, captains, onClose, onSaved }: { auction: AuctionDetail; team: TeamRow | null; captains: UserRow[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(() => ({
    name: team?.name ?? '',
    shortName: team?.shortName ?? '',
    primaryColor: team?.primaryColor ?? '#1d4ed8',
    secondaryColor: team?.secondaryColor ?? '#f5c542',
    initialBudget: String(team?.initialBudget ?? auction.defaultTeamBudget),
    minSquadSize: team?.minSquadSize?.toString() ?? '',
    maxSquadSize: team?.maxSquadSize?.toString() ?? '',
    captainUserId: team?.captainUserId ?? '',
  }));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [logo, setLogo] = useState<File | null>(null);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const preStart = ['DRAFT', 'READY'].includes(auction.status);
  const live = auction.status === 'LIVE';
  const save = async () => {
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = { name: f.name, shortName: f.shortName, primaryColor: f.primaryColor, secondaryColor: f.secondaryColor };
    if (!live) {
      body.captainUserId = f.captainUserId || null;
      body.minSquadSize = f.minSquadSize ? Number(f.minSquadSize) : null;
      body.maxSquadSize = f.maxSquadSize ? Number(f.maxSquadSize) : null;
    }
    if (!team || preStart) body.initialBudget = Number(f.initialBudget);
    try {
      const saved = team ? await api.patch<{ id: string }>(`/api/admin/teams/${team.id}`, body) : await api.post<{ id: string }>(`/api/admin/auctions/${auction.id}/teams`, body);
      if (logo) await api.upload(`/api/admin/teams/${saved.id}/logo`, logo, logo.name);
      toast.success(team ? 'Team updated' : 'Team created');
      onSaved();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const assigned = new Set(captains.filter((c) => c.teams.some((t) => t.auctionId === auction.id && t.id !== team?.id)).map((c) => c.id));
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={team ? `Edit ${team.name}` : 'Add team'} wide footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save</Button></>}>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Team name" htmlFor="tn"><Input id="tn" value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Short name (max 6)" htmlFor="ts"><Input id="ts" value={f.shortName} maxLength={6} onChange={(e) => set('shortName', e.target.value.toUpperCase())} /></Field>
        <Field label="Primary colour" htmlFor="tp"><Input id="tp" type="color" className="h-10 p-1" value={f.primaryColor} onChange={(e) => set('primaryColor', e.target.value)} /></Field>
        <Field label="Secondary colour" htmlFor="tc"><Input id="tc" type="color" className="h-10 p-1" value={f.secondaryColor} onChange={(e) => set('secondaryColor', e.target.value)} /></Field>
        <Field label="Captain" htmlFor="tcap" hint={live ? 'Pause the auction to change captains.' : 'Captains bid for this team. Removing a captain disconnects their live session immediately.'}>
          <Select id="tcap" value={f.captainUserId} disabled={live} onChange={(e) => set('captainUserId', e.target.value)}>
            <option value="">No captain</option>
            {captains.filter((c) => c.isActive).map((c) => <option key={c.id} value={c.id} disabled={assigned.has(c.id)}>{c.displayName} ({c.username}){assigned.has(c.id) ? ' — already a captain here' : ''}</option>)}
          </Select>
        </Field>
        <Field label="Initial purse" htmlFor="tb" hint={preStart || !team ? 'Recorded as a ledger allocation.' : 'After the event starts, use Adjust (with a reason) instead.'}>
          <Input id="tb" type="number" min={0} value={f.initialBudget} disabled={!!team && !preStart} onChange={(e) => set('initialBudget', e.target.value)} />
        </Field>
        <Field label="Min squad (blank = event default)" htmlFor="tmin"><Input id="tmin" type="number" min={0} value={f.minSquadSize} disabled={live} onChange={(e) => set('minSquadSize', e.target.value)} placeholder={String(auction.minSquadSize)} /></Field>
        <Field label="Max squad (blank = event default)" htmlFor="tmax"><Input id="tmax" type="number" min={1} value={f.maxSquadSize} disabled={live} onChange={(e) => set('maxSquadSize', e.target.value)} placeholder={String(auction.maxSquadSize)} /></Field>
        <Field label="Logo" htmlFor="tl" hint="PNG/JPEG/WebP. Re-encoded on the server.">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-sm font-semibold text-white hover:bg-white/5">
            <Upload className="size-4" /> {logo ? logo.name : team?.logoId ? 'Replace logo' : 'Choose logo'}
            <input id="tl" type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => setLogo(e.target.files?.[0] ?? null)} />
          </label>
        </Field>
      </div>
      {error && <div className="mt-3"><ErrorNote>{error}</ErrorNote></div>}
    </Modal>
  );
}

function AdjustDialog({ auction, team, onClose, onSaved }: { auction: AuctionDetail; team: TeamRow; onClose: () => void; onSaved: () => void }) {
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const allowed = ['DRAFT', 'READY', 'PAUSED'].includes(auction.status);
  const d = Number(delta) || 0;
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={`Adjust budget — ${team.name}`} description="Approved adjustments are written to the ledger with your reason. Funds cannot go below zero or below an active leading bid."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!allowed || !d || reason.trim().length < 3} onClick={async () => {
        setBusy(true);
        try {
          const r = await sendAdminCommand(auction.id, { type: 'TEAM_ADJUST_BUDGET', teamId: team.id, delta: d, reason });
          if (commandToast(r, 'Budget adjusted')) { onSaved(); onClose(); }
        } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
      }}>Apply adjustment</Button></>}>
      {!allowed && <InfoNote tone="amber">Pause the auction before adjusting budgets.</InfoNote>}
      <div className="mt-3 grid gap-4">
        <Field label="Change (use a minus sign to deduct)" htmlFor="ad"><Input id="ad" type="number" value={delta} onChange={(e) => setDelta(e.target.value)} placeholder="500 or -250" /></Field>
        <p className="tabular text-sm text-slate-300">Remaining {team.remaining} → <strong className={team.remaining + d < 0 ? 'text-rose-300' : 'text-emerald-300'}>{team.remaining + d}</strong></p>
        <Field label="Reason" htmlFor="ar"><Textarea id="ar" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Sponsor bonus approved by HR" /></Field>
      </div>
    </Modal>
  );
}

function LedgerDialog({ team, money, timezone, onClose }: { team: TeamRow; money: (v: number) => string; timezone: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['ledger', team.id], queryFn: () => api.get<Array<{ id: string; type: string; amount: number; balanceAfter: number; reason: string | null; createdAt: string }>>(`/api/admin/teams/${team.id}/ledger`) });
  const total = q.data?.reduce((s, e) => s + e.amount, 0);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} wide title={`Ledger — ${team.name}`} description={total !== undefined ? `Ledger balance ${money(total)} · team remaining ${money(team.remaining)} · ${total === team.remaining ? 'reconciles ✓' : 'MISMATCH'}` : undefined}>
      {!q.data ? <LoadingBlock /> : (
        <Table>
          <thead><tr><Th>Time</Th><Th>Type</Th><Th>Amount</Th><Th>Balance after</Th><Th>Reason</Th></tr></thead>
          <tbody>
            {q.data.map((e) => (
              <tr key={e.id}><Td className="text-xs text-slate-400">{formatDateTime(e.createdAt, timezone)}</Td><Td><Badge tone={e.type === 'PURCHASE' ? 'rose' : e.type === 'REVERSAL' ? 'sky' : e.type === 'ADJUSTMENT' ? 'amber' : 'emerald'}>{e.type}</Badge></Td><Td className={`tabular font-bold ${e.amount < 0 ? 'text-rose-300' : 'text-emerald-300'}`}>{e.amount > 0 ? '+' : ''}{e.amount}</Td><Td className="tabular">{e.balanceAfter}</Td><Td className="text-slate-300">{e.reason}</Td></tr>
            ))}
          </tbody>
        </Table>
      )}
    </Modal>
  );
}

function TemplatesCard({ templates, onChange, teams }: { templates: Template[]; onChange: () => void; teams: TeamRow[] }) {
  return (
    <Card className="mt-6">
      <CardHeader title="Team templates" subtitle="Reusable names, colours and purses that can be copied into a new event. Templates never share financial state." />
      <div className="flex flex-wrap gap-2 p-4">
        {templates.map((t) => (
          <span key={t.id} className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-navy-950/50 px-2 py-1">
            <TeamChip team={{ ...t, logoUrl: t.logoId ? `/media/${t.logoId}` : null }} size="sm" />
            <ConfirmButton size="sm" buttonVariant="ghost" title={`Delete template ${t.name}?`} description="Teams already created from it are not affected." confirmLabel="Delete" onConfirm={() => api.del(`/api/admin/team-templates/${t.id}`).then(onChange)}>×</ConfirmButton>
          </span>
        ))}
        {!templates.length && <span className="text-sm text-slate-400">No templates yet.</span>}
      </div>
      {teams.length > 0 && (
        <div className="border-t border-white/10 p-4">
          <Button size="sm" icon={<Save className="size-4" />} onClick={async () => {
            let n = 0;
            for (const t of teams) {
              if (templates.some((x) => x.name === t.name)) continue;
              await api.post('/api/admin/team-templates', { name: t.name, shortName: t.shortName, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, defaultBudget: t.initialBudget, logoId: t.logoId }).then(() => n++, () => {});
            }
            toast.success(`Saved ${n} template${n === 1 ? '' : 's'}`);
            onChange();
          }}>Save this event's teams as templates</Button>
        </div>
      )}
    </Card>
  );
}

function FromTemplatesDialog({ auctionId, templates, onClose, onSaved }: { auctionId: string; templates: Template[]; onClose: () => void; onSaved: () => void }) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title="Add teams from templates" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!sel.size} onClick={async () => {
      setBusy(true);
      try {
        await api.post(`/api/admin/auctions/${auctionId}/teams/from-templates`, { templateIds: [...sel] });
        toast.success('Teams added');
        onSaved();
        onClose();
      } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
    }}>Add {sel.size} teams</Button></>}>
      <div className="space-y-1">
        {templates.map((t) => (
          <label key={t.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-white/5">
            <input type="checkbox" className="size-4 accent-emerald-500" checked={sel.has(t.id)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(t.id); else n.delete(t.id); setSel(n); }} />
            <TeamChip team={{ ...t, logoUrl: t.logoId ? `/media/${t.logoId}` : null }} size="sm" />
          </label>
        ))}
      </div>
    </Modal>
  );
}
