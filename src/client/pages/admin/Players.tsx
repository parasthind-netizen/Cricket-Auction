import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import Cropper, { type Area } from 'react-easy-crop';
import { toast } from 'sonner';
import { Archive, ArchiveRestore, Trash2, Download, FileSpreadsheet, ImagePlus, Pencil, Plus, Upload } from 'lucide-react';
import { PLAYER_ROLES, ROLE_LABELS, type PlayerRole } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import type { Player } from '../../lib/admin-types';
import { Avatar } from '../../components/live-widgets';
import { Badge, Button, Card, ConfirmButton, EmptyState, ErrorNote, Field, InfoNote, Input, LoadingBlock, Modal, PageHeader, Select, StatusBadge, Table, Td, Textarea, Th, Toggle } from '../../components/ui';
import { useSelectedAuction } from './AdminApp';

interface PlayerList {
  total: number;
  page: number;
  pageSize: number;
  items: Player[];
  departments: string[];
}

export default function PlayersPage() {
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [availability, setAvailability] = useState('');
  const [department, setDepartment] = useState('');
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Player | 'new' | null>(null);
  const [photoFor, setPhotoFor] = useState<Player | null>(null);
  const [importing, setImporting] = useState(false);
  const qc = useQueryClient();
  const params = new URLSearchParams({ q, role, availability, department, archived: String(archived), page: String(page), pageSize: '50' });
  const list = useQuery({ queryKey: ['players', params.toString()], queryFn: () => api.get<PlayerList>(`/api/admin/players?${params}`) });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['players'] });
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;

  return (
    <>
      <PageHeader
        title="Players"
        subtitle="Master employee/player records. Enrollment into an event, sale status and appearances are tracked per auction."
        actions={
          <>
            <Button variant="ghost" icon={<Download className="size-4" />} onClick={() => api.download('/api/admin/players/template?format=xlsx', 'player-import-template.xlsx').catch((e) => toast.error(errorMessage(e)))}>
              XLSX template
            </Button>
            <Button variant="ghost" icon={<Download className="size-4" />} onClick={() => api.download('/api/admin/players/template?format=csv', 'player-import-template.csv').catch((e) => toast.error(errorMessage(e)))}>
              CSV template
            </Button>
            <Button variant="secondary" icon={<Upload className="size-4" />} onClick={() => setImporting(true)}>
              Import
            </Button>
            <Button variant="secondary" icon={<FileSpreadsheet className="size-4" />} onClick={() => api.download(`/api/admin/players/export?format=xlsx&archived=${archived}`, 'players.xlsx').catch((e) => toast.error(errorMessage(e)))}>
              Export
            </Button>
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
              Add player
            </Button>
          </>
        }
      />
      <Card>
        <div className="flex flex-wrap gap-3 p-4">
          <Input placeholder="Search name, employee ID, department" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="max-w-xs" aria-label="Search players" />
          <Select value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }} className="max-w-[11rem]" aria-label="Role">
            <option value="">All roles</option>
            {PLAYER_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </Select>
          <Select value={availability} onChange={(e) => { setAvailability(e.target.value); setPage(1); }} className="max-w-[11rem]" aria-label="Availability">
            <option value="">Any availability</option>
            <option value="AVAILABLE">Available</option>
            <option value="UNAVAILABLE">Unavailable</option>
            <option value="WITHDRAWN">Withdrawn</option>
          </Select>
          <Select value={department} onChange={(e) => { setDepartment(e.target.value); setPage(1); }} className="max-w-[12rem]" aria-label="Department">
            <option value="">All departments</option>
            {list.data?.departments.map((d) => <option key={d} value={d}>{d}</option>)}
          </Select>
          <label className="flex items-center gap-2 text-sm text-slate-300">
            <input type="checkbox" className="size-4 accent-emerald-500" checked={archived} onChange={(e) => { setArchived(e.target.checked); setPage(1); }} /> Archived only
          </label>
          <span className="ml-auto self-center text-sm text-slate-400">{list.data?.total ?? 0} players</span>
        </div>
        {list.isLoading ? (
          <LoadingBlock />
        ) : !list.data?.items.length ? (
          <EmptyState title="No players found" action={<Button variant="primary" onClick={() => setEditing('new')}>Add a player</Button>}>
            Add players one by one or import the CSV/XLSX template.
          </EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Player</Th>
                <Th className="hidden md:table-cell">Employee ID</Th>
                <Th className="hidden lg:table-cell">Department</Th>
                <Th className="hidden md:table-cell">Role</Th>
                <Th className="hidden sm:table-cell">Availability</Th>
                <Th className="hidden lg:table-cell">Base price</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((p) => (
                <tr key={p.id} className="hover:bg-white/[0.03]">
                  <Td>
                    <div className="flex items-center gap-3">
                      <Avatar name={p.fullName} photoUrl={p.photoId ? `/media/${p.photoId}` : null} role={p.role} size={36} />
                      <div>
                        <div className="font-semibold text-white">{p.fullName}</div>
                        {p.gender === 'FEMALE' && <Badge tone="violet">Female</Badge>}
                        {p.category && <Badge tone="gold">{p.category}</Badge>}
                        <div className="text-xs text-slate-400 md:hidden">
                          {p.employeeId} · {ROLE_LABELS[p.role]}
                          {p.department ? ` · ${p.department}` : ''}
                        </div>
                      </div>
                    </div>
                  </Td>
                  <Td className="tabular hidden text-slate-300 md:table-cell">{p.employeeId}</Td>
                  <Td className="hidden lg:table-cell">{p.department ?? '—'}</Td>
                  <Td className="hidden md:table-cell">{ROLE_LABELS[p.role]}</Td>
                  <Td className="hidden sm:table-cell"><StatusBadge status={p.availability} /></Td>
                  <Td className="tabular hidden lg:table-cell">{p.defaultBasePrice ?? <span className="text-slate-500">event default</span>}</Td>
                  <Td className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" icon={<ImagePlus className="size-4" />} onClick={() => setPhotoFor(p)} aria-label={`Photo for ${p.fullName}`}><span className="hidden xl:inline">Photo</span></Button>
                      <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditing(p)} aria-label={`Edit ${p.fullName}`}><span className="hidden xl:inline">Edit</span></Button>
                      {p.archivedAt ? (
                        <Button size="sm" icon={<ArchiveRestore className="size-4" />} aria-label={`Restore ${p.fullName}`} onClick={() => api.post(`/api/admin/players/${p.id}/restore`).then(() => { toast.success('Restored'); refresh(); }, (e) => toast.error(errorMessage(e)))}><span className="hidden xl:inline">Restore</span></Button>
                      ) : (
                        <ConfirmButton size="sm" buttonVariant="ghost" icon={<Archive className="size-4" />} ariaLabel={`Archive ${p.fullName}`} title={`Archive ${p.fullName}?`} description="Archived players are hidden and withdrawn from open events. History is kept." confirmLabel="Archive"
                          onConfirm={() => api.post(`/api/admin/players/${p.id}/archive`).then(() => { toast.success('Archived'); refresh(); }, (e) => toast.error(errorMessage(e)))}>
                          <span className="hidden xl:inline">Archive</span>
                        </ConfirmButton>
                      )}
                      <ConfirmButton
                        size="sm"
                        buttonVariant="ghost"
                        variant="danger"
                        icon={<Trash2 className="size-4 text-rose-300" />}
                        ariaLabel={`Delete ${p.fullName}`}
                        title={`Delete ${p.fullName} permanently?`}
                        description="Removes the player and any queued (not yet auctioned) entries. Only possible if the player was never bid on or auctioned; otherwise archive them so results stay intact."
                        confirmLabel="Delete"
                        onConfirm={() => api.del(`/api/admin/players/${p.id}`).then(() => { toast.success('Player deleted'); refresh(); }, (e) => toast.error(errorMessage(e)))}
                      >
                        <span className="hidden xl:inline">Delete</span>
                      </ConfirmButton>
                    </div>
                  </Td>
                </tr>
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
      {editing && <PlayerEditor player={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} />}
      {photoFor && <PhotoDialog player={photoFor} onClose={() => setPhotoFor(null)} onSaved={refresh} />}
      <ImportDialog open={importing} onOpenChange={setImporting} onDone={refresh} />
    </>
  );
}

function PlayerEditor({ player, onClose, onSaved }: { player: Player | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(() => ({
    employeeId: player?.employeeId ?? '',
    fullName: player?.fullName ?? '',
    department: player?.department ?? '',
    email: player?.email ?? '',
    role: (player?.role ?? 'BATSMAN') as PlayerRole,
    battingStyle: player?.battingStyle ?? '',
    bowlingStyle: player?.bowlingStyle ?? '',
    profile: player?.profile ?? '',
    availability: player?.availability ?? 'AVAILABLE',
    gender: player?.gender ?? '',
    defaultBasePrice: player?.defaultBasePrice?.toString() ?? '',
    category: player?.category ?? '',
    privateNotes: player?.privateNotes ?? '',
  }));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = { ...f, gender: f.gender || null, defaultBasePrice: f.defaultBasePrice ? Number(f.defaultBasePrice) : null };
    try {
      if (player) await api.patch(`/api/admin/players/${player.id}`, body);
      else await api.post('/api/admin/players', body);
      toast.success(player ? 'Player updated' : 'Player added');
      onSaved();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} wide title={player ? `Edit ${player.fullName}` : 'Add player'} description="Later profile edits do not rewrite past auction results: each appearance keeps a snapshot." footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save</Button></>}>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Full name" htmlFor="pn"><Input id="pn" value={f.fullName} onChange={(e) => set('fullName', e.target.value)} /></Field>
        <Field label="Employee ID" htmlFor="pe" hint="Unique. Admin-only, never shown to the audience."><Input id="pe" value={f.employeeId} onChange={(e) => set('employeeId', e.target.value)} /></Field>
        <Field label="Department" htmlFor="pd"><Input id="pd" value={f.department} onChange={(e) => set('department', e.target.value)} /></Field>
        <Field label="Email (admin only)" htmlFor="pm"><Input id="pm" type="email" value={f.email} onChange={(e) => set('email', e.target.value)} /></Field>
        <Field label="Role" htmlFor="pr"><Select id="pr" value={f.role} onChange={(e) => set('role', e.target.value)}>{PLAYER_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}</Select></Field>
        <Field label="Gender" htmlFor="pg" hint="Events can put female players first in the queue."><Select id="pg" value={f.gender} onChange={(e) => set('gender', e.target.value)}><option value="">Not set</option><option value="FEMALE">Female</option><option value="MALE">Male</option></Select></Field>
        <Field label="Availability" htmlFor="pa"><Select id="pa" value={f.availability} onChange={(e) => set('availability', e.target.value)}><option value="AVAILABLE">Available</option><option value="UNAVAILABLE">Unavailable</option><option value="WITHDRAWN">Withdrawn</option></Select></Field>
        <Field label="Category" htmlFor="pc"><Input id="pc" value={f.category} onChange={(e) => set('category', e.target.value)} placeholder="Marquee / A / B" /></Field>
        <Field label="Batting style" htmlFor="pb"><Input id="pb" value={f.battingStyle} onChange={(e) => set('battingStyle', e.target.value)} placeholder="Right-hand bat" /></Field>
        <Field label="Bowling style" htmlFor="pw"><Input id="pw" value={f.bowlingStyle} onChange={(e) => set('bowlingStyle', e.target.value)} placeholder="Right-arm medium" /></Field>
        <Field label="Default base price" htmlFor="pp" hint="Blank = event default. Events can override per player."><Input id="pp" type="number" min={1} value={f.defaultBasePrice} onChange={(e) => set('defaultBasePrice', e.target.value)} /></Field>
        <Field label="Short profile (may be shown publicly)" htmlFor="pf" className="md:col-span-2"><Textarea id="pf" value={f.profile} maxLength={600} onChange={(e) => set('profile', e.target.value)} /></Field>
        <Field label="Private notes (admin only)" htmlFor="pq" className="md:col-span-2"><Textarea id="pq" value={f.privateNotes} maxLength={1000} onChange={(e) => set('privateNotes', e.target.value)} /></Field>
      </div>
      {error && <div className="mt-3"><ErrorNote>{error}</ErrorNote></div>}
    </Modal>
  );
}

async function cropToBlob(src: string, area: Area): Promise<Blob> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = reject;
    i.src = src;
  });
  const size = Math.min(1024, Math.round(area.width));
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, area.x, area.y, area.width, area.height, 0, 0, size, size);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('crop failed'))), 'image/jpeg', 0.92));
}

function PhotoDialog({ player, onClose, onSaved }: { player: Player; onClose: () => void; onSaved: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [area, setArea] = useState<Area | null>(null);
  const [busy, setBusy] = useState(false);
  const onComplete = useCallback((_: Area, px: Area) => setArea(px), []);
  const upload = async () => {
    if (!src || !area) return;
    setBusy(true);
    try {
      const blob = await cropToBlob(src, area);
      await api.upload(`/api/admin/players/${player.id}/photo`, blob, 'photo.jpg');
      toast.success('Photo saved');
      onSaved();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={`Photo — ${player.fullName}`} description="JPEG, PNG or WebP. The server checks the file signature and size, re-encodes it and strips metadata."
      footer={<>
        {player.photoId && <ConfirmButton buttonVariant="ghost" title="Remove photo?" description="An initials avatar will be shown instead." confirmLabel="Remove" onConfirm={() => api.del(`/api/admin/players/${player.id}/photo`).then(() => { onSaved(); onClose(); })}>Remove photo</ConfirmButton>}
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={!src} onClick={upload}>Save photo</Button>
      </>}>
      {!src ? (
        <div className="flex flex-col items-center gap-4">
          <Avatar name={player.fullName} photoUrl={player.photoId ? `/media/${player.photoId}` : null} role={player.role} size={140} />
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-navy-950 hover:bg-emerald-400">
            <ImagePlus className="size-4" /> {player.photoId ? 'Choose a replacement' : 'Choose a photo'}
            <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) setSrc(URL.createObjectURL(f));
            }} />
          </label>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="relative h-72 overflow-hidden rounded-xl bg-black">
            <Cropper image={src} crop={crop} zoom={zoom} aspect={1} cropShape="round" onCropChange={setCrop} onZoomChange={setZoom} onCropComplete={onComplete} />
          </div>
          <Field label="Zoom" htmlFor="zoom"><input id="zoom" type="range" min={1} max={3} step={0.05} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="accent-emerald-400" /></Field>
        </div>
      )}
    </Modal>
  );
}

interface Preview {
  batchId: string;
  summary: { totalRows: number; create: number; update: number; unchanged: number; errors: number };
  rows: Array<{ row: number; action: string; data: { employeeId: string; fullName: string; role: PlayerRole; department: string | null } }>;
  errors: Array<{ row: number; field?: string; message: string }>;
}

function ImportDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const { auctions, auctionId } = useSelectedAuction();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updateExisting, setUpdateExisting] = useState(true);
  const [enroll, setEnroll] = useState<string>('');
  const reset = () => {
    setPreview(null);
    setError(null);
  };
  const close = () => {
    if (preview) void api.post(`/api/admin/players/import/${preview.batchId}/discard`);
    reset();
    onOpenChange(false);
  };
  return (
    <Modal open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())} wide title="Import players"
      description="Upload the CSV or XLSX template. Nothing is saved until you confirm; the whole file is committed in one transaction."
      footer={preview ? (
        <>
          <Button variant="ghost" onClick={reset}>Choose another file</Button>
          <Button variant="primary" loading={busy} disabled={preview.summary.errors > 0} onClick={async () => {
            setBusy(true);
            try {
              const r = await api.post<{ imported: number; enrolled: { added: number } | null }>(`/api/admin/players/import/${preview.batchId}/commit`, { updateExisting, enrollAuctionId: enroll || null });
              toast.success(`Imported ${r.imported} rows${r.enrolled ? `, enrolled ${r.enrolled.added}` : ''}`);
              reset();
              onOpenChange(false);
              onDone();
            } catch (e) {
              setError(errorMessage(e));
            } finally {
              setBusy(false);
            }
          }}>Confirm import</Button>
        </>
      ) : undefined}>
      {!preview ? (
        <div className="space-y-4">
          <InfoNote>Columns: employee_id, full_name, department, email, role (Batsman / Bowler / All-rounder / Wicketkeeper), gender (Female / Male, optional: a blank cell keeps what is set), batting_style, bowling_style, profile, availability, default_base_price, category.</InfoNote>
          <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-white/15 px-6 py-10 text-center hover:border-emerald-400/60">
            <Upload className="size-8 text-emerald-400" />
            <span className="font-semibold text-white">{busy ? 'Reading file…' : 'Choose a CSV or XLSX file'}</span>
            <input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" disabled={busy} onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              setBusy(true);
              setError(null);
              try {
                setPreview(await api.upload<Preview>('/api/admin/players/import', f, f.name));
              } catch (err) {
                setError(errorMessage(err));
              } finally {
                setBusy(false);
              }
            }} />
          </label>
          {error && <ErrorNote>{error}</ErrorNote>}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2 text-sm">
            <Badge tone="emerald">{preview.summary.create} new</Badge>
            <Badge tone="sky">{preview.summary.update} changed</Badge>
            <Badge>{preview.summary.unchanged} unchanged</Badge>
            <Badge tone={preview.summary.errors ? 'rose' : 'slate'}>{preview.summary.errors} errors</Badge>
          </div>
          {preview.errors.length > 0 && (
            <div className="max-h-48 overflow-y-auto rounded-lg border border-rose-400/30 bg-rose-500/5 p-3 text-sm">
              <p className="mb-2 font-semibold text-rose-200">Fix these rows and upload again:</p>
              <ul className="space-y-1 text-rose-100">
                {preview.errors.map((e, i) => <li key={i}>Row {e.row}{e.field ? ` · ${e.field}` : ''}: {e.message}</li>)}
              </ul>
            </div>
          )}
          <div className="max-h-64 overflow-y-auto rounded-lg border border-white/10">
            <Table>
              <thead><tr><Th>Row</Th><Th>Action</Th><Th>Employee ID</Th><Th>Name</Th><Th>Role</Th><Th>Department</Th></tr></thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.row}><Td className="tabular">{r.row}</Td><Td><Badge tone={r.action === 'create' ? 'emerald' : r.action === 'update' ? 'sky' : 'slate'}>{r.action}</Badge></Td><Td>{r.data.employeeId}</Td><Td>{r.data.fullName}</Td><Td>{ROLE_LABELS[r.data.role]}</Td><Td>{r.data.department ?? '—'}</Td></tr>
                ))}
              </tbody>
            </Table>
          </div>
          <Toggle checked={updateExisting} onChange={setUpdateExisting} label="Update existing players with changed details" description="Matched by employee ID. Private notes are never overwritten by imports." />
          <Field label="Also enroll these players into" htmlFor="ie">
            <Select id="ie" value={enroll} onChange={(e) => setEnroll(e.target.value)}>
              <option value="">Do not enroll</option>
              {auctions.filter((a) => !['COMPLETED', 'ARCHIVED'].includes(a.status)).map((a) => <option key={a.id} value={a.id}>{a.name}{a.id === auctionId ? ' (selected)' : ''}</option>)}
            </Select>
          </Field>
          {error && <ErrorNote>{error}</ErrorNote>}
        </div>
      )}
    </Modal>
  );
}
