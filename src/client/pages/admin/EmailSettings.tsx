/**
 * Settings → Email (SMTP): the mailbox that sends captains their login details.
 * Works with Google Workspace / Gmail (app password), Microsoft 365, Amazon SES
 * or any SMTP relay. The saved password is never sent back to the browser.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Mail, Send } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { Badge, Button, Card, CardHeader, Field, InfoNote, Input, Toggle } from '../../components/ui';

export interface EmailSettings {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  from: string;
  hasPassword: boolean;
}

/** Suggested starting point (the company's Google Workspace mailbox); the admin adds the app password. */
const SUGGESTED = {
  host: 'smtp.gmail.com',
  port: 587,
  secure: false,
  user: 'nishtha.arora@techsarasolutions.com',
  from: 'Techsara Premier League <nishtha.arora@techsarasolutions.com>',
};

export function useEmailSettings() {
  return useQuery({ queryKey: ['email-settings'], queryFn: () => api.get<EmailSettings>('/api/admin/settings/email') });
}

export function EmailSettingsCard() {
  const qc = useQueryClient();
  const q = useEmailSettings();
  const [f, setF] = useState<EmailSettings | null>(null);
  const [password, setPassword] = useState('');
  const [testTo, setTestTo] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!q.data) return;
    // Nothing saved yet: start from the suggested mailbox so only the app password is missing.
    const blank = !q.data.host && !q.data.user && !q.data.from;
    setF(blank ? { ...q.data, ...SUGGESTED } : q.data);
  }, [q.data]);

  if (!f) return null;
  const set = (patch: Partial<EmailSettings>) => setF({ ...f, ...patch });

  const save = async (patch: Partial<EmailSettings> = {}) => {
    const next = { ...f, ...patch };
    setSaving(true);
    try {
      const saved = await api.put<EmailSettings>('/api/admin/settings/email', {
        enabled: next.enabled,
        host: next.host,
        port: Number(next.port),
        secure: next.secure,
        user: next.user,
        from: next.from,
        ...(password ? { password } : {}),
      });
      setPassword('');
      setF(saved);
      qc.setQueryData(['email-settings'], saved);
      toast.success('Email settings saved');
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    setTestResult(null);
    // Unsaved changes are saved first so the test uses exactly what is on screen.
    if (password || JSON.stringify({ ...f, hasPassword: undefined }) !== JSON.stringify({ ...q.data, hasPassword: undefined })) {
      if (!(await save())) return;
    }
    setTesting(true);
    try {
      const r = await api.post<{ to: string }>('/api/admin/settings/email/test', { to: testTo });
      setTestResult({ ok: true, text: `Test email sent to ${r.to}. Check the inbox (and the spam folder).` });
    } catch (e) {
      setTestResult({ ok: false, text: errorMessage(e) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title={
          <span className="inline-flex items-center gap-2">
            <Mail className="size-5 text-cream-300" /> Email (SMTP)
          </span>
        }
        subtitle="Sends captains their login ID, password and the app link. Works with Google Workspace / Gmail, Microsoft 365, Amazon SES or any SMTP relay."
        actions={q.data?.enabled ? <Badge tone="emerald">On</Badge> : <Badge>Off</Badge>}
      />
      <div className="space-y-4 p-5">
        <Toggle checked={f.enabled} onChange={(v) => set({ enabled: v })} label="Send emails" description="When off, nothing is emailed; you can still copy login details from the Captains page." />
        <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
          <Field label="SMTP host" htmlFor="smtp-host">
            <Input id="smtp-host" value={f.host} onChange={(e) => set({ host: e.target.value.trim() })} placeholder="smtp.gmail.com" autoComplete="off" />
          </Field>
          <Field label="Port" htmlFor="smtp-port">
            <Input id="smtp-port" type="number" inputMode="numeric" value={f.port} onChange={(e) => set({ port: Number(e.target.value) })} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="SMTP username" htmlFor="smtp-user">
            <Input id="smtp-user" value={f.user} onChange={(e) => set({ user: e.target.value.trim() })} autoComplete="off" />
          </Field>
          <Field label="SMTP password / app password" htmlFor="smtp-pass" hint={f.hasPassword ? 'Saved. Leave blank to keep it.' : 'For Gmail: Google Account → Security → App passwords.'}>
            <Input id="smtp-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={f.hasPassword ? '•••••••• (saved)' : '16-character app password'} autoComplete="new-password" />
          </Field>
        </div>
        <Toggle
          checked={f.secure}
          onChange={(v) => set({ secure: v, port: v && f.port === 587 ? 465 : !v && f.port === 465 ? 587 : f.port })}
          label="Use SSL/TLS from the start (port 465)"
          description="Leave off for port 587 (STARTTLS). The connection is encrypted either way."
        />
        <Field label="“From” address" htmlFor="smtp-from" hint="What captains see as the sender, e.g. Techsara Premier League <name@company.com>.">
          <Input id="smtp-from" value={f.from} onChange={(e) => set({ from: e.target.value })} autoComplete="off" />
        </Field>
        <div className="flex justify-end">
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            Save email settings
          </Button>
        </div>

        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
          <div className="text-sm font-semibold text-cream-100">Send a test email</div>
          <p className="mt-0.5 text-xs text-slate-400">Saves the settings above, then sends a short test message.</p>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <Field label="Send the test to" htmlFor="smtp-test-to">
                <Input id="smtp-test-to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@techsarasolutions.com" />
              </Field>
            </div>
            <Button variant="secondary" icon={<Send className="size-4" />} loading={testing} disabled={!testTo.includes('@') || !f.enabled} onClick={() => void sendTest()}>
              Send test email
            </Button>
          </div>
          {!f.enabled && <p className="mt-2 text-xs text-amber-200">Switch on “Send emails” first.</p>}
          {testResult && (
            <div className="mt-3">
              <InfoNote tone={testResult.ok ? 'emerald' : 'amber'}>{testResult.text}</InfoNote>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
