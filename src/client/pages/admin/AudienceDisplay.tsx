import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Copy, ExternalLink, KeyRound, RefreshCw, ShieldOff } from 'lucide-react';
import type { AdminSnapshot, DisplaySettings } from '@shared/types';
import { DEFAULT_DISPLAY } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import type { AuctionDetail } from '../../lib/admin-types';
import { ProjectorView, ScaledPreview } from '../../components/projector';
import { Button, Card, CardHeader, ConfirmButton, Field, InfoNote, Input, LoadingBlock, PageHeader, Select, Toggle } from '../../components/ui';
import { RequireAuction } from './AdminApp';

interface LinkInfo {
  active: boolean;
  url?: string;
  qrSvg?: string;
  createdAt?: string;
  pinEnabled: boolean;
}

const FIELD_LABELS: Array<[keyof DisplaySettings, string, string]> = [
  ['showDepartment', 'Player department', 'Shown on the player card and squads.'],
  ['showProfile', 'Player profile text', 'The short public profile line.'],
  ['showBudgets', 'Team budgets', 'Remaining purse and max bid per team.'],
  ['showRosters', 'Published squads', 'Team rosters on the final-squads view.'],
  ['showRecentBids', 'Recent bids', 'The last few accepted bids for the current player.'],
  ['showUpNext', 'Up next', 'The on-deck player before bidding starts.'],
  ['showCaptainNames', 'Captain names', 'Captain display names on team cards.'],
  ['showSalesTicker', 'Sales ticker', 'Scrolling list of recent sales.'],
  ['showFinalSquads', 'Final squads after completion', 'Offer the squads view when the event ends.'],
];

export default function AudienceDisplayPage() {
  return (
    <>
      <PageHeader title="Audience Display" subtitle="The read-only live link for employees and the projector. No login is needed in link-access mode." />
      <RequireAuction>{(id) => <Body auctionId={id} />}</RequireAuction>
    </>
  );
}

function Body({ auctionId }: { auctionId: string }) {
  const qc = useQueryClient();
  const link = useQuery({ queryKey: ['audience-link', auctionId], queryFn: () => api.get<LinkInfo>(`/api/admin/auctions/${auctionId}/audience-link`) });
  const auction = useQuery({ queryKey: ['auction', auctionId], queryFn: () => api.get<AuctionDetail>(`/api/admin/auctions/${auctionId}`) });
  const snap = useQuery({ queryKey: ['admin-snapshot', auctionId], queryFn: () => api.get<AdminSnapshot>(`/api/admin/auctions/${auctionId}/snapshot`), refetchInterval: 3000 });
  const [pin, setPin] = useState('');
  const [display, setDisplay] = useState<DisplaySettings>(DEFAULT_DISPLAY);
  useEffect(() => {
    if (auction.data) setDisplay({ ...DEFAULT_DISPLAY, ...auction.data.display });
  }, [auction.data]);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['audience-link', auctionId] });
    void qc.invalidateQueries({ queryKey: ['auction', auctionId] });
  };
  const saveDisplay = async (next: DisplaySettings) => {
    setDisplay(next);
    try {
      await api.put(`/api/admin/auctions/${auctionId}/settings/display`, { display: next });
      toast.success('Display updated on all screens');
      void qc.invalidateQueries({ queryKey: ['admin-snapshot', auctionId] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const l = link.data;
  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_1.2fr]">
      <div className="space-y-6">
        <Card>
          <CardHeader title="Audience link" subtitle="Share with employees and open it on the projector." />
          <div className="space-y-4 p-5">
            {!l ? (
              <LoadingBlock />
            ) : l.active && l.url ? (
              <>
                <div className="flex gap-2">
                  <Input readOnly value={l.url} aria-label="Audience link" onFocus={(e) => e.target.select()} className="font-mono text-xs" />
                  <Button icon={<Copy className="size-4" />} onClick={() => navigator.clipboard.writeText(l.url!).then(() => toast.success('Copied'), () => toast.error('Copy failed'))}>
                    Copy
                  </Button>
                </div>
                <div className="flex flex-wrap items-start gap-5">
                  {l.qrSvg && <div className="w-48 rounded-xl bg-white p-2" aria-label="QR code for the audience link" role="img" dangerouslySetInnerHTML={{ __html: l.qrSvg }} />}
                  <div className="flex flex-col gap-2">
                    <a href={`${l.url}?projector=1`} target="_blank" rel="noreferrer noopener" className="inline-flex h-10 items-center gap-2 rounded-lg bg-emerald-500 px-4 text-sm font-bold text-navy-950 hover:bg-emerald-400">
                      <ExternalLink className="size-4" /> Open projector mode
                    </a>
                    <ConfirmButton icon={<RefreshCw className="size-4" />} title="Rotate the audience link?" description="Everyone using the current link (including the projector) is disconnected immediately and must open the new link." confirmLabel="Rotate link" onConfirm={() => api.post(`/api/admin/auctions/${auctionId}/audience-link/rotate`).then(() => { toast.success('New link generated'); refresh(); }, (e) => toast.error(errorMessage(e)))}>
                      Rotate link
                    </ConfirmButton>
                    <ConfirmButton icon={<ShieldOff className="size-4" />} title="Revoke the audience link?" description="All viewers lose access until you generate a new link." confirmLabel="Revoke" onConfirm={() => api.post(`/api/admin/auctions/${auctionId}/audience-link/revoke`).then(() => { toast.success('Link revoked'); refresh(); }, (e) => toast.error(errorMessage(e)))}>
                      Revoke
                    </ConfirmButton>
                  </div>
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <InfoNote tone="amber">There is no active audience link.</InfoNote>
                <Button variant="primary" onClick={() => api.post(`/api/admin/auctions/${auctionId}/audience-link/rotate`).then(refresh, (e) => toast.error(errorMessage(e)))}>
                  Generate a link
                </Button>
              </div>
            )}
            <InfoNote>
              The link is a <strong>bearer capability</strong>: anyone it is forwarded to can view the fields enabled below. It is not employee-authenticated. For extra protection add a PIN, or restrict the whole
              site to the office network/VPN (see the deployment guide).
            </InfoNote>
          </div>
        </Card>
        <Card>
          <CardHeader title="Optional PIN" subtitle={l?.pinEnabled ? 'A PIN is required to open the link.' : 'No PIN — the link alone gives access.'} />
          <div className="flex flex-wrap items-end gap-3 p-5">
            <Field label="New PIN (4–8 digits)" htmlFor="pin">
              <Input id="pin" inputMode="numeric" pattern="[0-9]*" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} className="w-40" />
            </Field>
            <Button
              variant="primary"
              icon={<KeyRound className="size-4" />}
              disabled={pin.length < 4}
              onClick={() =>
                api.put(`/api/admin/auctions/${auctionId}/audience-pin`, { pin }).then(
                  () => {
                    toast.success('PIN set — viewers must enter it again');
                    setPin('');
                    refresh();
                  },
                  (e) => toast.error(errorMessage(e)),
                )
              }
            >
              Set PIN
            </Button>
            {l?.pinEnabled && (
              <ConfirmButton title="Remove the PIN?" description="The link alone will grant access." confirmLabel="Remove PIN" onConfirm={() => api.put(`/api/admin/auctions/${auctionId}/audience-pin`, { pin: null }).then(refresh)}>
                Remove PIN
              </ConfirmButton>
            )}
          </div>
        </Card>
        <Card>
          <CardHeader title="Published fields" subtitle="Hidden fields are removed from the public data on the server, not just hidden on screen. Employee IDs, emails and notes are never published." />
          <div className="space-y-4 p-5">
            <Field label="Layout" htmlFor="layout">
              <Select id="layout" value={display.layout} onChange={(e) => saveDisplay({ ...display, layout: e.target.value as DisplaySettings['layout'] })}>
                <option value="broadcast">Broadcast (projector)</option>
                <option value="compact">Compact</option>
              </Select>
            </Field>
            {FIELD_LABELS.map(([k, label, desc]) => (
              <Toggle key={k} checked={display[k] as boolean} onChange={(v) => saveDisplay({ ...display, [k]: v })} label={label} description={desc} />
            ))}
          </div>
        </Card>
      </div>
      <Card className="h-fit">
        <CardHeader title="Preview" subtitle="Admin preview of the public screen (refreshes every 3 seconds)." />
        <div className="p-4">{snap.data ? <ScaledPreview><ProjectorView snapshot={{ ...snap.data, display }} remainingMs={snap.data.lot?.remainingMs ?? null} conn="live" preview /></ScaledPreview> : <LoadingBlock />}</div>
      </Card>
    </div>
  );
}
