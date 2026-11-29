import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Image as ImageIcon, Upload } from 'lucide-react';
import { formatDateTime } from '@shared/format';
import { api, errorMessage } from '../../lib/api';
import { usePrefs } from '../../lib/prefs';
import { Badge, Button, Card, CardHeader, Field, InfoNote, Input, LoadingBlock, PageHeader, Table, Td, Th, Toggle } from '../../components/ui';
import { UsersManager } from './Captains';
import { EmailSettingsCard } from './EmailSettings';
import { SystemHealth } from './Overview';

interface AppSettings {
  backgroundId: string | null;
  productName: string;
  companyName: string;
  companyLogoId: string | null;
  defaultTimezone: string;
  sessionHours: number;
}

interface StatusFull {
  appVersion: string;
  environment: string;
  uptimeSec: number;
  memoryMb: number;
  storage: string;
  jobs: Record<string, number>;
  failedJobs: Array<{ id: string; type: string; lastError: string | null; finishedAt: string }>;
  instances: Array<{ id: string; service: string; status: string; appVersion: string; startedAt: string; lastBeatAt: string }>;
  recovery: Array<{ id: string; name: string; recoveryReason: string | null }>;
}

export default function SettingsPage() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['app-settings'], queryFn: () => api.get<AppSettings>('/api/admin/settings') });
  const status = useQuery({ queryKey: ['status-full'], queryFn: () => api.get<StatusFull>('/api/admin/status'), refetchInterval: 10_000 });
  const [f, setF] = useState<AppSettings | null>(null);
  const [prefs, setPrefs] = usePrefs('display');
  useEffect(() => {
    if (settings.data) setF(settings.data);
  }, [settings.data]);
  useEffect(() => {
    document.documentElement.classList.toggle('reduced-motion', prefs.reducedMotion);
  }, [prefs.reducedMotion]);
  return (
    <>
      <PageHeader title="Settings" subtitle="Application settings apply to every event. Event settings live on each auction; per-device preferences stay on this device. Infrastructure secrets are environment configuration, never edited here." />
      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="Application" actions={f && <Button variant="primary" onClick={async () => {
            try {
              await api.put('/api/admin/settings', { productName: f.productName, companyName: f.companyName, defaultTimezone: f.defaultTimezone, sessionHours: f.sessionHours });
              toast.success('Settings saved');
              void qc.invalidateQueries({ queryKey: ['app-settings'] });
            } catch (e) { toast.error(errorMessage(e)); }
          }}>Save</Button>} />
          {!f ? <LoadingBlock /> : (
            <div className="grid gap-4 p-5 md:grid-cols-2">
              <Field label="Product name" htmlFor="pn" className="md:col-span-2"><Input id="pn" value={f.productName} onChange={(e) => setF({ ...f, productName: e.target.value })} /></Field>
              <Field label="Company display name" htmlFor="cn"><Input id="cn" value={f.companyName} onChange={(e) => setF({ ...f, companyName: e.target.value })} /></Field>
              <Field label="Default timezone" htmlFor="tz"><Input id="tz" value={f.defaultTimezone} onChange={(e) => setF({ ...f, defaultTimezone: e.target.value })} /></Field>
              <Field label="Company logo" htmlFor="logo">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-sm font-semibold text-cream-100 hover:bg-white/5">
                  <Upload className="size-4" /> {f.companyLogoId ? 'Replace logo' : 'Upload logo'}
                  <input id="logo" type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      await api.upload('/api/admin/settings/company-logo', file, file.name);
                      toast.success('Logo updated');
                      void qc.invalidateQueries({ queryKey: ['app-settings'] });
                    } catch (err) { toast.error(errorMessage(err)); }
                  }} />
                </label>
              </Field>
              {f.companyLogoId && <img src={`/media/${f.companyLogoId}`} alt="Company logo" className="h-16 w-auto rounded bg-white/5 p-2" />}
              <div className="space-y-2 md:col-span-2">
                <div className="text-sm font-medium text-slate-200">Audience & projector background</div>
                <p className="text-xs text-slate-400">Shown behind the live screen for every event (an event can use its own on Audience Display). JPEG, PNG or WebP, ideally 1920×1080. It is darkened automatically so text stays readable.</p>
                <div className="flex flex-wrap items-center gap-3">
                  {f.backgroundId && (
                    <img src={`/media/${f.backgroundId}`} alt="Current background" className="aspect-video w-48 rounded-xl border border-white/10 object-cover" />
                  )}
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-white/15 px-3 py-2 text-sm font-semibold text-cream-100 hover:bg-white/5">
                    <ImageIcon className="size-4" /> {f.backgroundId ? 'Replace background' : 'Upload background'}
                    <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label="Upload background image" onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      try {
                        await api.upload('/api/admin/settings/background', file, file.name);
                        toast.success('Background updated on all live screens');
                        void qc.invalidateQueries({ queryKey: ['app-settings'] });
                      } catch (err) { toast.error(errorMessage(err)); }
                    }} />
                  </label>
                  {f.backgroundId && (
                    <Button variant="ghost" size="sm" onClick={async () => {
                      try {
                        await api.del('/api/admin/settings/background');
                        toast.success('Background removed');
                        void qc.invalidateQueries({ queryKey: ['app-settings'] });
                      } catch (err) { toast.error(errorMessage(err)); }
                    }}>Remove</Button>
                  )}
                </div>
              </div>
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="This device" />
          <div className="space-y-4 p-5">
            <Toggle checked={prefs.reducedMotion} onChange={(v) => setPrefs({ reducedMotion: v })} label="Reduce motion on this device" description="The system 'reduce motion' setting is always respected as well." />
          </div>
        </Card>
        <EmailSettingsCard />
      </div>
      <h2 className="mb-3 mt-8 text-xl font-bold text-cream-100">Administrators</h2>
      <UsersManager role="ADMIN" />
      <h2 className="mb-3 mt-8 text-xl font-bold text-cream-100">System status</h2>
      <Card>
        <div className="space-y-5 p-5">
          <SystemHealth />
          {status.data && (
            <>
              <div className="flex flex-wrap gap-4 text-sm text-slate-300">
                <span>Version <strong className="text-cream-100">{status.data.appVersion}</strong></span>
                <span>Environment <strong className="text-cream-100">{status.data.environment}</strong></span>
                <span>Uptime <strong className="tabular text-cream-100">{Math.round(status.data.uptimeSec / 60)} min</strong></span>
                <span>Memory <strong className="tabular text-cream-100">{status.data.memoryMb} MB</strong></span>
                <span>Storage <strong className="text-cream-100">{status.data.storage}</strong></span>
                <span>Jobs {Object.entries(status.data.jobs).map(([k, v]) => <Badge key={k} className="ml-1">{k.toLowerCase()} {v}</Badge>)}</span>
              </div>
              {status.data.failedJobs.length > 0 && <InfoNote tone="amber">Failed jobs: {status.data.failedJobs.map((j) => `${j.type}: ${j.lastError}`).join(', ')}</InfoNote>}
              <Table>
                <thead><tr><Th>Service</Th><Th>Instance</Th><Th>Status</Th><Th>Version</Th><Th>Started</Th><Th>Last heartbeat</Th></tr></thead>
                <tbody>
                  {status.data.instances.map((i) => (
                    <tr key={i.id}><Td>{i.service}</Td><Td className="font-mono text-xs">{i.id.slice(0, 32)}</Td><Td><Badge tone={i.status === 'RUNNING' ? 'emerald' : i.status === 'CRASHED' ? 'rose' : 'slate'}>{i.status}</Badge></Td><Td>{i.appVersion}</Td><Td className="text-xs">{formatDateTime(i.startedAt)}</Td><Td className="text-xs">{formatDateTime(i.lastBeatAt)}</Td></tr>
                  ))}
                </tbody>
              </Table>
            </>
          )}
        </div>
      </Card>
    </>
  );
}
