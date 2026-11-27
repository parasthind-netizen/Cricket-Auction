import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Music2, Play, RotateCcw, Upload } from 'lucide-react';
import { AUDIO_DEFAULT_LICENSE, DEFAULT_AUDIO_FILES } from '@shared/audio';
import type { AudioSettings, AudioSlot } from '@shared/types';
import { DEFAULT_AUDIO } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { audio } from '../../lib/audio';
import { sendAdminCommand, commandToast } from '../../lib/admin-hooks';
import type { AuctionDetail } from '../../lib/admin-types';
import { SoundControls } from '../../components/live-widgets';
import { Badge, Button, Card, CardHeader, ConfirmButton, Field, InfoNote, Input, LoadingBlock, Modal, PageHeader, Toggle } from '../../components/ui';
import { RequireAuction } from './AdminApp';

interface SlotRow {
  slot: AudioSlot;
  label: string;
  description: string;
  music: boolean;
  enabled: boolean;
  volume: number;
  asset: { id: string; name: string | null; sizeBytes: number; mimeType: string; license: string | null; attribution: string | null; url: string } | null;
}

export default function SoundStudioPage() {
  return (
    <>
      <PageHeader title="Sound Studio" subtitle="Original built-in sounds are bundled. Upload your own music only if your organisation is licensed to use it." />
      <RequireAuction>{(id) => <Body auctionId={id} />}</RequireAuction>
    </>
  );
}

function Body({ auctionId }: { auctionId: string }) {
  const qc = useQueryClient();
  const slots = useQuery({ queryKey: ['audio', auctionId], queryFn: () => api.get<SlotRow[]>(`/api/admin/auctions/${auctionId}/audio`) });
  const auction = useQuery({ queryKey: ['auction', auctionId], queryFn: () => api.get<AuctionDetail>(`/api/admin/auctions/${auctionId}`) });
  const [settings, setSettings] = useState<AudioSettings>(DEFAULT_AUDIO);
  const [uploadFor, setUploadFor] = useState<SlotRow | null>(null);
  useEffect(() => {
    if (auction.data) setSettings({ ...DEFAULT_AUDIO, ...auction.data.audio });
  }, [auction.data]);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['audio', auctionId] });
  const saveSettings = async (next: AudioSettings) => {
    setSettings(next);
    try {
      await api.put(`/api/admin/auctions/${auctionId}/settings/display`, { audio: next });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const updateSlot = async (slot: AudioSlot, data: { enabled?: boolean; volume?: number }) => {
    try {
      await api.put(`/api/admin/auctions/${auctionId}/audio/${slot}`, data);
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const musicPlaying = !!(auction.data as unknown as { musicPlaying?: boolean })?.musicPlaying;
  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="This device" subtitle="Each device must enable sound itself (browser autoplay rules). The projector is the main audio device; phones start muted." />
          <div className="space-y-3 p-5">
            <SoundControls />
            <InfoNote>Music on different devices is not sample-synchronised; play shared music from the projector only.</InfoNote>
          </div>
        </Card>
        <Card>
          <CardHeader title="Event mix" subtitle="Applies to every device that has sound enabled." />
          <div className="space-y-4 p-5">
            {(['masterVolume', 'musicVolume', 'effectsVolume'] as const).map((k) => (
              <Field key={k} label={`${k === 'masterVolume' ? 'Master' : k === 'musicVolume' ? 'Music' : 'Effects'} volume: ${settings[k]}`} htmlFor={k}>
                <input id={k} type="range" min={0} max={100} value={settings[k]} onChange={(e) => setSettings({ ...settings, [k]: Number(e.target.value) })} onPointerUp={() => saveSettings(settings)} onKeyUp={() => saveSettings(settings)} className="accent-emerald-400" />
              </Field>
            ))}
            <Toggle checked={settings.duckMusic} onChange={(v) => saveSettings({ ...settings, duckMusic: v })} label="Duck music during announcements" description="Lowers music under the player intro, SOLD and UNSOLD stings." />
            <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-4">
              <Button
                variant={musicPlaying ? 'secondary' : 'primary'}
                icon={<Music2 className="size-4" />}
                onClick={async () => {
                  try {
                    const r = await sendAdminCommand(auctionId, { type: 'MUSIC_CUE', playing: !musicPlaying });
                    if (commandToast(r, musicPlaying ? 'Music cue stopped' : 'Music cue started on sound-enabled devices')) void qc.invalidateQueries({ queryKey: ['auction', auctionId] });
                  } catch (e) {
                    toast.error(errorMessage(e));
                  }
                }}
              >
                {musicPlaying ? 'Stop shared music cue' : 'Start shared music cue'}
              </Button>
              <span className="text-xs text-slate-400">Each device still obeys its own unlock and mute state.</span>
            </div>
          </div>
        </Card>
      </div>
      <Card>
        <CardHeader title="Sound slots" subtitle={AUDIO_DEFAULT_LICENSE} />
        {!slots.data ? (
          <LoadingBlock />
        ) : (
          <ul className="divide-y divide-white/5">
            {slots.data.map((s) => (
              <li key={s.slot} className="grid gap-3 px-5 py-4 md:grid-cols-[1.4fr_1fr_auto] md:items-center">
                <div>
                  <div className="flex items-center gap-2 font-semibold text-white">
                    {s.label} {s.asset ? <Badge tone="sky">Custom</Badge> : <Badge>Built-in</Badge>}
                  </div>
                  <p className="text-sm text-slate-400">{s.description}</p>
                  {s.asset && (
                    <p className="mt-1 text-xs text-slate-500">
                      {s.asset.name} · {Math.round(s.asset.sizeBytes / 1024)} KB{s.asset.license ? ` · licence: ${s.asset.license}` : ''}
                      {s.asset.attribution ? ` · ${s.asset.attribution}` : ''}
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <Toggle checked={s.enabled} onChange={(v) => updateSlot(s.slot, { enabled: v })} label="Enabled" />
                  <label className="flex items-center gap-2 text-sm text-slate-300">
                    Volume
                    <input type="range" min={0} max={100} defaultValue={s.volume} aria-label={`${s.label} volume`} onPointerUp={(e) => updateSlot(s.slot, { volume: Number((e.target as HTMLInputElement).value) })} onKeyUp={(e) => updateSlot(s.slot, { volume: Number((e.target as HTMLInputElement).value) })} className="flex-1 accent-emerald-400" />
                  </label>
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    size="sm"
                    icon={<Play className="size-4" />}
                    onClick={async () => {
                      const ok = await audio.preview(s.asset?.url ?? DEFAULT_AUDIO_FILES[s.slot], s.volume);
                      if (!ok) toast.error('Preview failed — check that sound is allowed in this browser');
                    }}
                  >
                    Preview
                  </Button>
                  <Button size="sm" icon={<Upload className="size-4" />} onClick={() => setUploadFor(s)}>
                    {s.asset ? 'Replace' : 'Upload'}
                  </Button>
                  {s.asset && (
                    <ConfirmButton size="sm" buttonVariant="ghost" icon={<RotateCcw className="size-4" />} title="Restore the built-in sound?" description="The uploaded file stays in storage but is no longer used." confirmLabel="Restore default"
                      onConfirm={() => api.post(`/api/admin/auctions/${auctionId}/audio/${s.slot}/restore-default`).then(() => { toast.success('Default restored'); refresh(); }, (e) => toast.error(errorMessage(e)))}>
                      Default
                    </ConfirmButton>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {uploadFor && <UploadDialog auctionId={auctionId} slot={uploadFor} onClose={() => setUploadFor(null)} onDone={refresh} />}
    </div>
  );
}

function UploadDialog({ auctionId, slot, onClose, onDone }: { auctionId: string; slot: SlotRow; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [license, setLicense] = useState('');
  const [attribution, setAttribution] = useState('');
  const [confirmRights, setConfirmRights] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={`Upload — ${slot.label}`} description={`MP3, WAV, OGG or M4A. Up to ${slot.music ? 'the music limit (default 15 MB)' : 'the effect limit (default 3 MB)'}. The server checks the real file type.`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!file || !confirmRights} onClick={async () => {
        if (!file) return;
        setBusy(true);
        try {
          await api.upload(`/api/admin/auctions/${auctionId}/audio/${slot.slot}/upload`, file, file.name, { license, attribution });
          toast.success('Sound uploaded');
          onDone();
          onClose();
        } catch (e) {
          toast.error(errorMessage(e));
        } finally {
          setBusy(false);
        }
      }}>Upload</Button></>}>
      <div className="space-y-4">
        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-white/20 px-4 py-6 text-sm font-semibold text-white hover:border-emerald-400/60">
          <Upload className="size-5 text-emerald-400" /> {file ? `${file.name} (${Math.round(file.size / 1024)} KB)` : 'Choose an audio file'}
          <input type="file" accept="audio/mpeg,audio/wav,audio/x-wav,audio/ogg,audio/mp4,audio/x-m4a,.mp3,.wav,.ogg,.m4a" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <Field label="Licence (optional)" htmlFor="lic"><Input id="lic" value={license} onChange={(e) => setLicense(e.target.value)} placeholder="Company licence #1234 / CC BY 4.0" /></Field>
        <Field label="Attribution (optional)" htmlFor="att"><Input id="att" value={attribution} onChange={(e) => setAttribution(e.target.value)} /></Field>
        <Toggle checked={confirmRights} onChange={setConfirmRights} label="Our organisation has the right to play this audio" description="Do not upload commercial recordings (such as a broadcaster's theme) without a licence." />
      </div>
    </Modal>
  );
}
