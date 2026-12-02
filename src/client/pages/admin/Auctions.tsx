import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Archive, Play, Plus, Rocket, Trash2, Undo2, Upload, UserPlus } from 'lucide-react';
import type { SetupWarning } from '@shared/rules';
import { formatDateTime, formatPoints } from '@shared/format';
import { ROLE_LABELS } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { sendAdminCommand, commandToast, useAdminMutation } from '../../lib/admin-hooks';
import type { AuctionDetail, AuctionSummary, EnrollmentRow, Player } from '../../lib/admin-types';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  ConfirmButton,
  EmptyState,
  ErrorNote,
  Field,
  InfoNote,
  Input,
  LoadingBlock,
  Modal,
  PageHeader,
  Select,
  StatusBadge,
  Table,
  Tabs,
  Td,
  Textarea,
  Th,
  Toggle,
} from '../../components/ui';
import { WarningsList } from './Overview';
import { AssignPlayerDialog } from './AssignPlayerDialog';
import { useSelectedAuction } from './AdminApp';

export default function AuctionsPage() {
  const { auctions, setAuctionId } = useSelectedAuction();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const archived = useQuery({ queryKey: ['auctions', 'archived'], queryFn: () => api.get<AuctionSummary[]>('/api/admin/auctions?archived=true'), enabled: showArchived });
  const list = showArchived ? archived.data ?? [] : auctions;
  return (
    <>
      <PageHeader
        title="Auctions"
        subtitle="Create, configure, activate and archive auction events. Each event's teams, budgets, results and live rooms are fully isolated."
        actions={
          <>
            <Button variant="ghost" onClick={() => setShowArchived((v) => !v)}>
              {showArchived ? 'Hide archived' : 'Show archived'}
            </Button>
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setOpen(true)}>
              New auction
            </Button>
          </>
        }
      />
      <Card>
        {list.length === 0 ? (
          <EmptyState title="No auctions yet" action={<Button variant="primary" onClick={() => setOpen(true)}>Create the first auction</Button>}>
            An auction is one event: its own teams, purses, enrolled players, rounds and audience link.
          </EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Event</Th>
                <Th>Status</Th>
                <Th>Teams</Th>
                <Th>Players</Th>
                <Th>Sold / unsold</Th>
                <Th>Date</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.id} className="hover:bg-white/[0.03]">
                  <Td>
                    <div className="font-semibold text-white">{a.name}</div>
                    {a.season && <div className="text-xs text-slate-400">Season {a.season}</div>}
                  </Td>
                  <Td>
                    <StatusBadge status={a.status} /> {a.recoveryRequired && <Badge tone="amber">Recovery</Badge>}
                  </Td>
                  <Td className="tabular">{a.teams}</Td>
                  <Td className="tabular">{a.players}</Td>
                  <Td className="tabular">
                    {a.sold} / {a.unsold}
                  </Td>
                  <Td className="text-slate-400">{a.eventDate ? formatDateTime(a.eventDate) : '—'}</Td>
                  <Td className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setAuctionId(a.id);
                          navigate(`/admin/auctions/${a.id}`);
                        }}
                      >
                        Configure
                      </Button>
                      <DeleteAuctionButton auction={a} onDeleted={() => void qc.invalidateQueries({ queryKey: ['auctions'] })} />
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <CreateAuctionDialog
        open={open}
        onOpenChange={setOpen}
        sources={auctions}
        onCreated={(id) => {
          void qc.invalidateQueries({ queryKey: ['auctions'] });
          setAuctionId(id);
          navigate(`/admin/auctions/${id}`);
        }}
      />
    </>
  );
}

function CreateAuctionDialog({ open, onOpenChange, sources, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; sources: AuctionSummary[]; onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [season, setSeason] = useState(String(new Date().getFullYear()));
  const [eventDate, setEventDate] = useState('');
  const [from, setFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="New auction"
      description="Defaults: 10,000 points per team, 100-point base price, +50 increments, 30-second timer, anti-sniping on."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!name.trim()}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const a = await api.post<{ id: string }>('/api/admin/auctions', {
                  name,
                  season: season || undefined,
                  eventDate: eventDate ? new Date(eventDate).toISOString() : undefined,
                  duplicateFromId: from || undefined,
                });
                toast.success('Auction created');
                onOpenChange(false);
                setName('');
                onCreated(a.id);
              } catch (e) {
                setError(errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Create
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Event name" htmlFor="an">
          <Input id="an" value={name} onChange={(e) => setName(e.target.value)} placeholder="TPL Season 2 — Player Auction" autoFocus />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Season" htmlFor="as">
            <Input id="as" value={season} onChange={(e) => setSeason(e.target.value)} />
          </Field>
          <Field label="Event date & time" htmlFor="ad">
            <Input id="ad" type="datetime-local" value={eventDate} onChange={(e) => setEventDate(e.target.value)} />
          </Field>
        </div>
        <Field label="Copy configuration from" htmlFor="af" hint="Copies rules, display, sound and team setup (names, colours, purses). No players, bids or money move between events.">
          <Select id="af" value={from} onChange={(e) => setFrom(e.target.value)}>
            <option value="">Start fresh with defaults</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        {error && <ErrorNote>{error}</ErrorNote>}
      </div>
    </Modal>
  );
}

export function AuctionDetailPage() {
  const { id = '' } = useParams();
  const q = useQuery({ queryKey: ['auction', id], queryFn: () => api.get<AuctionDetail>(`/api/admin/auctions/${id}`) });
  const warnings = useQuery({ queryKey: ['warnings', id], queryFn: () => api.get<SetupWarning[]>(`/api/admin/auctions/${id}/warnings`) });
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['auction', id] });
    void qc.invalidateQueries({ queryKey: ['auctions'] });
    void qc.invalidateQueries({ queryKey: ['warnings', id] });
    void qc.invalidateQueries({ queryKey: ['enrollments', id] });
  };
  if (q.isLoading) return <LoadingBlock />;
  if (!q.data) return <ErrorNote>Auction not found.</ErrorNote>;
  const a = q.data;
  return (
    <>
      <PageHeader
        title={a.name}
        subtitle={
          <span className="flex items-center gap-2">
            <StatusBadge status={a.status} /> Round {a.currentRound} · version {a.version}
          </span>
        }
        actions={<Lifecycle auction={a} onChange={refresh} hasErrors={!!warnings.data?.some((w) => w.level === 'error')} />}
      />
      <div className="mb-6 grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Setup checks" subtitle="Budgets, available players and squad targets." />
          <div className="p-5">
            <WarningsList warnings={warnings.data} />
          </div>
        </Card>
        <Card>
          <CardHeader title="Lifecycle" />
          <div className="space-y-2 p-5 text-sm text-slate-300">
            <p>
              <strong className="text-white">Draft</strong> → configure freely. <strong className="text-white">Ready</strong> → setup validated, waiting to start.{' '}
              <strong className="text-white">Live / Paused</strong> → run from Live Control. <strong className="text-white">Completed</strong> → results final (corrections still possible).{' '}
              <strong className="text-white">Archived</strong> → read-only history.
            </p>
          </div>
        </Card>
      </div>
      <Tabs
        tabs={[
          { value: 'players', label: 'Enrolled players', content: <EnrollmentPanel auction={a} onChange={refresh} /> },
          { value: 'event', label: 'Event details', content: <EventDetailsForm auction={a} onSaved={refresh} /> },
          { value: 'rules', label: 'Bidding & budget rules', content: <RulesForm auction={a} onSaved={refresh} /> },
        ]}
      />
    </>
  );
}

function Lifecycle({ auction, onChange, hasErrors }: { auction: AuctionDetail; onChange: () => void; hasErrors: boolean }) {
  const navigate = useNavigate();
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast.success(msg);
      onChange();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <>
      {auction.status === 'DRAFT' && (
        <Button variant="primary" icon={<Rocket className="size-4" />} disabled={hasErrors} onClick={() => act(() => api.post(`/api/admin/auctions/${auction.id}/activate`), 'Auction is ready')}>
          Activate (mark ready)
        </Button>
      )}
      {auction.status === 'READY' && (
        <>
          <Button variant="ghost" icon={<Undo2 className="size-4" />} onClick={() => act(() => api.post(`/api/admin/auctions/${auction.id}/revert-draft`), 'Back to draft')}>
            Back to draft
          </Button>
          <ConfirmButton
            buttonVariant="primary"
            variant="primary"
            icon={<Play className="size-4" />}
            title="Start the event?"
            description="The event goes live. You can then put players up for bidding from Live Control."
            confirmLabel="Start event"
            onConfirm={async () => {
              const r = await sendAdminCommand(auction.id, { type: 'AUCTION_START' });
              if (commandToast(r, 'Event is live')) {
                onChange();
                navigate('/admin/live');
              }
            }}
          >
            Start event
          </ConfirmButton>
        </>
      )}
      {(auction.status === 'LIVE' || auction.status === 'PAUSED') && (
        <Button variant="primary" onClick={() => navigate('/admin/live')}>
          Open Live Control
        </Button>
      )}
      {auction.status === 'COMPLETED' && (
        <ConfirmButton
          icon={<Undo2 className="size-4" />}
          title="Reopen this event for corrections?"
          description="The event goes back to paused. You can then change teams, captains, budgets and rules, correct sales, and auction unsold players again. End the event from Live Control when you are done; the reports use the corrected results."
          requireReason
          confirmLabel="Reopen"
          onConfirm={async (reason) => {
            const r = await sendAdminCommand(auction.id, { type: 'AUCTION_REOPEN', reason });
            if (commandToast(r, 'Event reopened for corrections')) onChange();
          }}
        >
          Reopen for corrections
        </ConfirmButton>
      )}
      {['DRAFT', 'READY', 'COMPLETED'].includes(auction.status) && (
        <ConfirmButton
          icon={<Archive className="size-4" />}
          title="Archive this auction?"
          description="Archived events become read-only history and their audience link is revoked. Nothing is deleted."
          confirmLabel="Archive"
          onConfirm={() => act(() => api.post(`/api/admin/auctions/${auction.id}/archive`), 'Archived')}
        >
          Archive
        </ConfirmButton>
      )}
    </>
  );
}

function EventDetailsForm({ auction, onSaved }: { auction: AuctionDetail; onSaved: () => void }) {
  const [f, setF] = useState(() => ({
    name: auction.name,
    season: auction.season ?? '',
    description: auction.description ?? '',
    eventDate: auction.eventDate ? auction.eventDate.slice(0, 16) : '',
    timezone: auction.timezone,
    companyName: auction.companyName ?? '',
    sponsorText: auction.sponsorText ?? '',
    theme: auction.theme,
    currencyMode: auction.currencyMode,
    inrPerPoint: auction.inrPerPoint,
    resultDisplaySec: auction.resultDisplaySec,
    advanceMode: auction.advanceMode,
    holdAtTimerEnd: auction.holdAtTimerEnd,
    femaleFirst: auction.femaleFirst,
  }));
  const [busy, setBusy] = useState(false);
  const archived = auction.status === 'ARCHIVED';
  const save = async () => {
    setBusy(true);
    try {
      await api.put(`/api/admin/auctions/${auction.id}/settings/display`, {
        ...f,
        season: f.season || null,
        description: f.description || null,
        companyName: f.companyName || null,
        sponsorText: f.sponsorText || null,
        eventDate: f.eventDate ? new Date(f.eventDate).toISOString() : null,
      });
      toast.success('Event details saved — connected screens update immediately');
      onSaved();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Card>
      <CardHeader title="Event details" subtitle="Cosmetic settings can be changed at any time, even during bidding." actions={<Button variant="primary" loading={busy} disabled={archived} onClick={save}>Save</Button>} />
      <div className="grid gap-4 p-5 md:grid-cols-2">
        <Field label="Event name" htmlFor="en"><Input id="en" value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Season" htmlFor="es"><Input id="es" value={f.season} onChange={(e) => set('season', e.target.value)} /></Field>
        <Field label="Date & time" htmlFor="ed"><Input id="ed" type="datetime-local" value={f.eventDate} onChange={(e) => set('eventDate', e.target.value)} /></Field>
        <Field label="Display timezone" htmlFor="tz" hint="Times are stored in UTC and shown in this zone."><Input id="tz" value={f.timezone} onChange={(e) => set('timezone', e.target.value)} /></Field>
        <Field label="Company display name" htmlFor="cn" hint="Overrides the application default for this event."><Input id="cn" value={f.companyName} onChange={(e) => set('companyName', e.target.value)} placeholder="Techsara Solutions" /></Field>
        <Field label="Sponsor text" htmlFor="sp"><Input id="sp" value={f.sponsorText} onChange={(e) => set('sponsorText', e.target.value)} placeholder="Refreshments by the Facilities team" /></Field>
        <Field label="Description" htmlFor="de" className="md:col-span-2"><Textarea id="de" value={f.description} onChange={(e) => set('description', e.target.value)} /></Field>
        <div className="grid grid-cols-3 gap-3 md:col-span-2">
          {(['primary', 'accent', 'highlight'] as const).map((k) => (
            <Field key={k} label={`Theme ${k}`} htmlFor={`th-${k}`}>
              <Input id={`th-${k}`} type="color" value={f.theme[k]} onChange={(e) => set('theme', { ...f.theme, [k]: e.target.value })} className="h-10 p-1" />
            </Field>
          ))}
        </div>
        <Field label="Currency display" htmlFor="cm" hint="All money is virtual auction points; INR mode only changes how numbers are shown.">
          <Select id="cm" value={f.currencyMode} onChange={(e) => set('currencyMode', e.target.value as 'POINTS' | 'INR')}>
            <option value="POINTS">Auction points</option>
            <option value="INR">Virtual INR display</option>
          </Select>
        </Field>
        <Field label="INR per point (display only)" htmlFor="ir"><Input id="ir" type="number" min={1} value={f.inrPerPoint} onChange={(e) => set('inrPerPoint', Number(e.target.value))} /></Field>
        <Field label="Result display duration (seconds)" htmlFor="rd"><Input id="rd" type="number" min={0} max={120} value={f.resultDisplaySec} onChange={(e) => set('resultDisplaySec', Number(e.target.value))} /></Field>
        <Field label="Next-player advance" htmlFor="am" hint="Automatic starts the next queued player after the result display time.">
          <Select id="am" value={f.advanceMode} onChange={(e) => set('advanceMode', e.target.value as 'MANUAL' | 'AUTO')}>
            <option value="MANUAL">Manual (admin presses Next)</option>
            <option value="AUTO">Automatic after result display</option>
          </Select>
        </Field>
        <Toggle
          checked={f.holdAtTimerEnd}
          onChange={(v) => set('holdAtTimerEnd', v)}
          label="Wait for me when the timer runs out"
          description={
            f.holdAtTimerEnd
              ? 'Bidding closes and the player stays on screen until you decide in Live Control: sell to the highest bidder, Mark sold to any team at your price, or Mark unsold. +10s reopens bidding.'
              : 'The highest bidder buys the player automatically; with no bids the player goes unsold.'
          }
        />
        <Toggle
          checked={f.femaleFirst}
          onChange={(v) => set('femaleFirst', v)}
          label="Female players first"
          description="Players marked Female (Players page) always come first in the queue, also after Shuffle and when players are added. Each group keeps its own order."
        />
        <div className="md:col-span-2">
          <CompanyLogoUpload auctionId={auction.id} hasLogo={!!auction.companyLogoId} onSaved={onSaved} />
        </div>
      </div>
    </Card>
  );
}

function CompanyLogoUpload({ auctionId, hasLogo, onSaved }: { auctionId: string; hasLogo: boolean; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="text-sm font-medium text-slate-200">Event company logo</span>
      <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-sm font-semibold text-white hover:bg-white/5">
        <Upload className="size-4" /> {hasLogo ? 'Replace logo' : 'Upload logo'}
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          disabled={busy}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            setBusy(true);
            try {
              await api.upload(`/api/admin/auctions/${auctionId}/company-logo`, file, file.name);
              toast.success('Logo updated');
              onSaved();
            } catch (err) {
              toast.error(errorMessage(err));
            } finally {
              setBusy(false);
              e.target.value = '';
            }
          }}
        />
      </label>
      {hasLogo && (
        <Button
          size="sm"
          variant="ghost"
          onClick={async () => {
            const form = new FormData();
            await api.post(`/api/admin/auctions/${auctionId}/company-logo`, form).then(onSaved, (e) => toast.error(errorMessage(e)));
          }}
        >
          Use application logo
        </Button>
      )}
    </div>
  );
}

function RulesForm({ auction, onSaved }: { auction: AuctionDetail; onSaved: () => void }) {
  const [f, setF] = useState(() => ({
    defaultBasePrice: auction.defaultBasePrice,
    defaultTeamBudget: auction.defaultTeamBudget,
    incrementMode: auction.incrementMode,
    fixedIncrement: auction.fixedIncrement,
    allowJumpBids: auction.allowJumpBids,
    incrementBands: auction.incrementBands,
    playerTimerSec: auction.playerTimerSec,
    antiSnipeEnabled: auction.antiSnipeEnabled,
    antiSnipeWindowSec: auction.antiSnipeWindowSec,
    antiSnipeResetSec: auction.antiSnipeResetSec,
    minSquadSize: auction.minSquadSize,
    maxSquadSize: auction.maxSquadSize,
    reserveForMinSquad: auction.reserveForMinSquad,
    captainInSquad: auction.captainInSquad,
    shuffleOrder: auction.shuffleOrder,
    roleTargets: auction.roleTargets ?? {},
  }));
  const [busy, setBusy] = useState(false);
  const locked = !['DRAFT', 'READY', 'PAUSED'].includes(auction.status);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const num = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => set(k, Number(e.target.value) as never);
  const save = async () => {
    setBusy(true);
    try {
      await api.put(`/api/admin/auctions/${auction.id}/settings/rules`, f);
      toast.success('Rules saved');
      onSaved();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader title="Bidding & budget rules" subtitle="Integer auction points. Validated on the server before they apply." actions={<Button variant="primary" loading={busy} disabled={locked} onClick={save}>Save rules</Button>} />
      <div className="space-y-5 p-5">
        {locked && (
          <InfoNote tone="amber">
            Financial and bidding rules are locked while the event is {auction.status.toLowerCase()}. Pause the auction from Live Control to change them. Changes are validated so they cannot invalidate the active lot or
            existing squads; the active player keeps its base price and the new timer applies from the next player.
          </InfoNote>
        )}
        <fieldset disabled={locked} className="grid gap-4 md:grid-cols-3">
          <Field label="Default base price" htmlFor="bp" hint="Used when a player has no own or event-specific price."><Input id="bp" type="number" min={1} value={f.defaultBasePrice} onChange={num('defaultBasePrice')} /></Field>
          <Field label="Default team purse" htmlFor="tb" hint="For newly created teams."><Input id="tb" type="number" min={0} value={f.defaultTeamBudget} onChange={num('defaultTeamBudget')} /></Field>
          <Field label="Player timer (seconds)" htmlFor="pt"><Input id="pt" type="number" min={5} max={600} value={f.playerTimerSec} onChange={num('playerTimerSec')} /></Field>
          <Field label="Increment mode" htmlFor="im">
            <Select id="im" value={f.incrementMode} onChange={(e) => set('incrementMode', e.target.value as 'FIXED' | 'BANDS')}>
              <option value="FIXED">Fixed increment</option>
              <option value="BANDS">Increment bands</option>
            </Select>
          </Field>
          <Field label={f.incrementMode === 'BANDS' ? 'Increment below the first band' : 'Fixed increment'} htmlFor="fi"><Input id="fi" type="number" min={1} value={f.fixedIncrement} onChange={num('fixedIncrement')} /></Field>
          <div />
          {f.incrementMode === 'BANDS' && (
            <div className="space-y-2 md:col-span-3">
              <p className="text-sm text-slate-300">When the current highest bid is at least <em>from</em>, the next bid adds <em>increment</em>.</p>
              {f.incrementBands.map((b, i) => (
                <div key={i} className="flex items-end gap-2">
                  <Field label="From amount" htmlFor={`bf${i}`}><Input id={`bf${i}`} type="number" min={0} value={b.fromAmount} onChange={(e) => set('incrementBands', f.incrementBands.map((x, j) => (j === i ? { ...x, fromAmount: Number(e.target.value) } : x)))} /></Field>
                  <Field label="Increment" htmlFor={`bi${i}`}><Input id={`bi${i}`} type="number" min={1} value={b.increment} onChange={(e) => set('incrementBands', f.incrementBands.map((x, j) => (j === i ? { ...x, increment: Number(e.target.value) } : x)))} /></Field>
                  <Button variant="ghost" onClick={() => set('incrementBands', f.incrementBands.filter((_, j) => j !== i))}>Remove</Button>
                </div>
              ))}
              <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => set('incrementBands', [...f.incrementBands, { fromAmount: (f.incrementBands.at(-1)?.fromAmount ?? 0) + 1000, increment: f.fixedIncrement * 2 }])}>Add band</Button>
            </div>
          )}
          <div className="md:col-span-3">
            <Toggle
              checked={f.allowJumpBids}
              onChange={(v) => set('allowJumpBids', v)}
              label="Allow jump bids"
              description={f.allowJumpBids ? `Captains may bid the next amount or more, in steps of ${f.fixedIncrement} (e.g. 250 → 300 / 400 / 500), up to their budget.` : 'Captains can only bid the exact next amount (base price, then + increment).'}
            />
          </div>
          <div className="md:col-span-3">
            <Toggle checked={f.antiSnipeEnabled} onChange={(v) => set('antiSnipeEnabled', v)} label="Anti-sniping" description={`A valid bid with ${f.antiSnipeWindowSec}s or less remaining resets the timer to ${f.antiSnipeResetSec}s.`} />
          </div>
          <Field label="Anti-snipe window (seconds)" htmlFor="aw"><Input id="aw" type="number" min={0} value={f.antiSnipeWindowSec} onChange={num('antiSnipeWindowSec')} /></Field>
          <Field label="Reset remaining time to (seconds)" htmlFor="ar"><Input id="ar" type="number" min={1} value={f.antiSnipeResetSec} onChange={num('antiSnipeResetSec')} /></Field>
          <div />
          <Field label="Minimum squad target" htmlFor="mn"><Input id="mn" type="number" min={0} value={f.minSquadSize} onChange={num('minSquadSize')} /></Field>
          <Field label="Maximum squad size" htmlFor="mx" hint="Purchases are rejected once a squad is full."><Input id="mx" type="number" min={1} value={f.maxSquadSize} onChange={num('maxSquadSize')} /></Field>
          <div />
          <div className="md:col-span-3">
            <Toggle
              checked={f.reserveForMinSquad}
              onChange={(v) => set('reserveForMinSquad', v)}
              label="Reserve funds for remaining minimum-squad slots"
              description={`Off by default. When on: max bid = remaining − max(0, ${f.minSquadSize} − (squad + 1)) × ${f.defaultBasePrice}. The same formula runs on server and client.`}
            />
          </div>
          <div className="md:col-span-3">
            <Toggle
              checked={f.captainInSquad}
              onChange={(v) => set('captainInSquad', v)}
              label="Playing captain counts as a squad member"
              description={f.captainInSquad ? `Each team's captain fills one squad place: with a maximum of ${f.maxSquadSize}, a team can buy ${Math.max(0, f.maxSquadSize - 1)} players. The captain also counts toward the minimum squad and is listed in the roster.` : 'Captains do not play; squads are made only of bought players.'}
            />
          </div>
          <div className="md:col-span-3">
            <Toggle checked={f.shuffleOrder} onChange={(v) => set('shuffleOrder', v)} label="Shuffle player order on activation" description="You can also shuffle or reorder the queue any time from Live Control." />
          </div>
          <div className="md:col-span-3">
            <p className="mb-2 text-sm font-medium text-slate-200">Role targets (informational only — not enforced)</p>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {(Object.keys(ROLE_LABELS) as Array<keyof typeof ROLE_LABELS>).map((r) => (
                <Field key={r} label={ROLE_LABELS[r]} htmlFor={`rt-${r}`}>
                  <Input id={`rt-${r}`} type="number" min={0} value={f.roleTargets[r] ?? 0} onChange={(e) => set('roleTargets', { ...f.roleTargets, [r]: Number(e.target.value) })} />
                </Field>
              ))}
            </div>
          </div>
        </fieldset>
      </div>
    </Card>
  );
}

function EnrollmentPanel({ auction, onChange }: { auction: AuctionDetail; onChange: () => void }) {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const q = useQuery({
    queryKey: ['enrollments', auction.id, status, search],
    queryFn: () => api.get<EnrollmentRow[]>(`/api/admin/auctions/${auction.id}/enrollments?status=${status}&q=${encodeURIComponent(search)}`),
  });
  const closed = ['COMPLETED', 'ARCHIVED'].includes(auction.status);
  const preStart = ['DRAFT', 'READY'].includes(auction.status);
  const money = (v: number) => formatPoints(v, auction.currencyMode, auction.inrPerPoint);
  const enrollAll = useAdminMutation(() => api.post<{ added: number }>(`/api/admin/auctions/${auction.id}/enrollments/all-available`), {
    success: (r) => `Enrolled ${r.added} players`,
    invalidate: [['enrollments', auction.id], ['warnings', auction.id], ['auctions']],
  });
  return (
    <Card>
      <CardHeader
        title="Enrolled players"
        subtitle="Master player records are enrolled per event. Each time a player goes up for bidding is a separate appearance, so unsold history is kept across rounds."
        actions={
          !closed && (
            <>
              <Button variant="secondary" icon={<UserPlus className="size-4" />} onClick={() => setAdding(true)}>
                Add players
              </Button>
              <Button variant="ghost" loading={enrollAll.isPending} onClick={() => enrollAll.mutate(undefined)}>
                Enroll all available
              </Button>
            </>
          )
        }
      />
      <div className="flex flex-wrap gap-3 px-5 pt-4">
        <Input placeholder="Search name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-xs" aria-label="Search enrolled players" />
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="max-w-xs" aria-label="Filter by status">
          <option value="">All statuses</option>
          {['PENDING', 'ACTIVE', 'SOLD', 'UNSOLD', 'UNAVAILABLE', 'WITHDRAWN'].map((s) => (
            <option key={s} value={s}>
              {s.charAt(0) + s.slice(1).toLowerCase()}
            </option>
          ))}
        </Select>
      </div>
      {q.isLoading ? (
        <LoadingBlock />
      ) : !q.data?.length ? (
        <EmptyState title="No players enrolled">Add players from the master list, or import a CSV/XLSX on the Players page and enroll them during import.</EmptyState>
      ) : (
        <Table className="mt-3">
          <thead>
            <tr>
              <Th>Player</Th>
              <Th>Role</Th>
              <Th>Status</Th>
              <Th>Base price</Th>
              <Th>History</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </thead>
          <tbody>
            {q.data.map((e) => (
              <EnrollmentRowView key={e.id} e={e} money={money} preStart={preStart} closed={closed} auctionId={auction.id} canAssign={['LIVE', 'PAUSED', 'COMPLETED'].includes(auction.status)} onChange={() => { void q.refetch(); onChange(); }} />
            ))}
          </tbody>
        </Table>
      )}
      <AddPlayersDialog open={adding} onOpenChange={setAdding} auctionId={auction.id} onAdded={() => { void q.refetch(); onChange(); }} />
    </Card>
  );
}

function EnrollmentRowView({
  e,
  money,
  preStart,
  closed,
  auctionId,
  canAssign,
  onChange,
}: {
  e: EnrollmentRow;
  money: (v: number) => string;
  preStart: boolean;
  closed: boolean;
  auctionId: string;
  canAssign: boolean;
  onChange: () => void;
}) {
  const [price, setPrice] = useState(e.basePriceOverride?.toString() ?? '');
  const [assigning, setAssigning] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
      onChange();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <tr className="hover:bg-white/[0.03]">
      <Td>
        <div className="font-semibold text-white">{e.player.fullName}</div>
        <div className="text-xs text-slate-400">
          {e.player.employeeId} · {e.player.department ?? '—'}
        </div>
      </Td>
      <Td>{ROLE_LABELS[e.player.role]}</Td>
      <Td>
        <StatusBadge status={e.status} />
        {e.sale && (
          <div className="mt-1 text-xs text-emerald-300">
            {e.sale.teamName} · {money(e.sale.amount)}
          </div>
        )}
      </Td>
      <Td>
        <div className="flex items-center gap-2">
          <Input
            type="number"
            min={1}
            className="h-8 w-24"
            placeholder={String(e.effectiveBasePrice)}
            value={price}
            aria-label={`Event base price for ${e.player.fullName}`}
            disabled={closed || e.status === 'SOLD'}
            onChange={(ev) => setPrice(ev.target.value)}
            onBlur={() => {
              const v = price === '' ? null : Number(price);
              if (v === e.basePriceOverride) return;
              void run(() => api.patch(`/api/admin/enrollments/${e.id}`, { basePriceOverride: v }), 'Base price updated for queued appearances');
            }}
          />
        </div>
      </Td>
      <Td className="text-xs text-slate-400">
        {e.appearances.map((a) => (
          <span key={a.id} className="mr-2 whitespace-nowrap">
            R{a.round}: {a.status.toLowerCase()}
            {a.highestAmount ? ` @${a.highestAmount}` : ''}
          </span>
        ))}
      </Td>
      <Td className="text-right">
        <div className="flex justify-end gap-1">
          {canAssign && ['PENDING', 'UNSOLD'].includes(e.status) && (
            <>
              <Button size="sm" variant="primary" onClick={() => setAssigning(true)} aria-label={`Assign ${e.player.fullName} to a team`}>
                Assign
              </Button>
              <AssignPlayerDialog open={assigning} onOpenChange={setAssigning} auctionId={auctionId} enrollmentId={e.id} playerName={e.player.fullName} basePrice={e.effectiveBasePrice} onDone={onChange} />
            </>
          )}
          {['PENDING', 'UNSOLD'].includes(e.status) && !closed && (
            <ConfirmButton size="sm" title={`Withdraw ${e.player.fullName}?`} description="Queued appearances are cancelled; history is kept." requireReason confirmLabel="Withdraw" onConfirm={(reason) => run(() => api.post(`/api/admin/enrollments/${e.id}/withdraw`, { reason }), 'Withdrawn')}>
              Withdraw
            </ConfirmButton>
          )}
          {['WITHDRAWN', 'UNAVAILABLE'].includes(e.status) && !closed && (
            <Button size="sm" onClick={() => run(() => api.post(`/api/admin/enrollments/${e.id}/restore`), 'Restored to the queue')}>
              Restore
            </Button>
          )}
          {preStart && e.appearances.every((a) => ['QUEUED', 'CANCELLED'].includes(a.status)) && (
            <ConfirmButton size="sm" buttonVariant="ghost" title="Remove from event?" description="This player has no auction history in this event, so the enrollment is removed." confirmLabel="Remove" onConfirm={() => run(() => api.del(`/api/admin/enrollments/${e.id}`), 'Removed')}>
              Remove
            </ConfirmButton>
          )}
        </div>
      </Td>
    </tr>
  );
}

function AddPlayersDialog({ open, onOpenChange, auctionId, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; auctionId: string; onAdded: () => void }) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ['players-pick', search], queryFn: () => api.get<{ items: Player[] }>(`/api/admin/players?pageSize=200&availability=AVAILABLE&q=${encodeURIComponent(search)}`), enabled: open });
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      wide
      title="Add players to this event"
      description="Already-enrolled players are skipped automatically."
      footer={
        <>
          <span className="mr-auto text-sm text-slate-400">{selected.size} selected</span>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!selected.size}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await api.post<{ added: number; skipped: number }>(`/api/admin/auctions/${auctionId}/enrollments`, { playerIds: [...selected] });
                toast.success(`Added ${r.added}${r.skipped ? `, skipped ${r.skipped} already enrolled` : ''}`);
                setSelected(new Set());
                onOpenChange(false);
                onAdded();
              } catch (e) {
                toast.error(errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Enroll selected
          </Button>
        </>
      }
    >
      <Input placeholder="Search players" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search players" />
      <div className="mt-3 max-h-[50vh] overflow-y-auto rounded-lg border border-white/10">
        {q.data?.items.map((p) => (
          <label key={p.id} className="flex cursor-pointer items-center gap-3 border-b border-white/5 px-3 py-2 text-sm hover:bg-white/5">
            <input
              type="checkbox"
              className="size-4 accent-emerald-500"
              checked={selected.has(p.id)}
              onChange={(e) => {
                const next = new Set(selected);
                if (e.target.checked) next.add(p.id);
                else next.delete(p.id);
                setSelected(next);
              }}
            />
            <span className="font-semibold text-white">{p.fullName}</span>
            <span className="text-slate-400">{p.employeeId}</span>
            <span className="ml-auto text-slate-400">{ROLE_LABELS[p.role]}</span>
          </label>
        ))}
        {q.data && !q.data.items.length && <p className="p-4 text-sm text-slate-400">No available players match. Add players on the Players page.</p>}
      </div>
      <p className="mt-2 text-xs text-slate-400">
        Need more? <Link to="/admin/players" className="text-emerald-300 hover:underline">Manage players</Link>
      </p>
    </Modal>
  );
}


/**
 * Permanently delete an event that is not running. Events with results
 * (completed, archived or any sales) ask for the exact event name.
 */
function DeleteAuctionButton({ auction, onDeleted }: { auction: AuctionSummary; onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = auction.status === 'LIVE' || auction.status === 'PAUSED';
  const hasResults = auction.status === 'COMPLETED' || auction.status === 'ARCHIVED' || auction.sold > 0 || auction.unsold > 0;
  const close = () => {
    setOpen(false);
    setTyped('');
    setError(null);
  };
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        icon={<Trash2 className="size-4 text-rose-300" />}
        disabled={running}
        title={running ? 'End the event in Live Control before deleting it' : undefined}
        aria-label={`Delete ${auction.name}`}
        onClick={() => setOpen(true)}
      >
        <span className="hidden xl:inline">Delete</span>
      </Button>
      <Modal
        open={open}
        onOpenChange={(o) => (o ? setOpen(true) : close())}
        title={`Delete “${auction.name}”?`}
        description={
          hasResults
            ? 'This permanently erases the event and all its results: teams, squads, sales and bids. Players and captain accounts are kept. This cannot be undone.'
            : 'This event never started. Its teams, enrolled players and settings are removed. Players and captain accounts are kept.'
        }
        footer={
          <>
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={hasResults && typed.trim() !== auction.name.trim()}
              data-testid="confirm-delete-auction"
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await api.post(`/api/admin/auctions/${auction.id}/delete`, { confirmName: typed });
                  toast.success(`“${auction.name}” deleted`);
                  close();
                  onDeleted();
                } catch (e) {
                  setError(errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Delete permanently
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-slate-300">
            {auction.teams} teams · {auction.players} players · {auction.sold} sold · {auction.unsold} unsold
          </p>
          {hasResults && (
            <Field label="Type the event name to confirm" htmlFor={`del-${auction.id}`} hint={auction.name}>
              <Input id={`del-${auction.id}`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" placeholder={auction.name} />
            </Field>
          )}
          {error && <ErrorNote>{error}</ErrorNote>}
        </div>
      </Modal>
    </>
  );
}
