import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { Copy, KeyRound, LogOut, Mail, Plus, Trash2, UserCheck, UserX } from 'lucide-react';
import { PRIMARY_ADMIN_USERNAME } from '@shared/accounts';
import { useAuth } from '../../lib/auth';
import { formatDateTime } from '@shared/format';
import { api, errorMessage } from '../../lib/api';
import type { TeamRow, UserRow } from '../../lib/admin-types';
import { Badge, Button, Card, ConfirmButton, EmptyState, ErrorNote, Field, InfoNote, Input, LoadingBlock, Modal, PageHeader, Select, Table, Td, Th, Toggle } from '../../components/ui';
import { useEmailSettings } from './EmailSettings';
import { useSelectedAuction } from './AdminApp';

async function copy(text: string, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(label);
  } catch {
    toast.error('Copy failed — select the text and copy it manually');
  }
}

export function SecretReveal({ title, value, note, onClose }: { title: string; value: string; note: string; onClose: () => void }) {
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={title} description={note} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all rounded-lg bg-navy-950 px-3 py-2 font-mono text-sm text-gold-300" data-testid="secret-value">{value}</code>
        <Button icon={<Copy className="size-4" />} onClick={() => copy(value)}>Copy</Button>
      </div>
    </Modal>
  );
}

export function UsersManager({ role }: { role: 'ADMIN' | 'CAPTAIN' }) {
  const qc = useQueryClient();
  const { auctionId, auction } = useSelectedAuction();
  const { me } = useAuth();
  const users = useQuery({ queryKey: ['users', role], queryFn: () => api.get<UserRow[]>(`/api/admin/users?role=${role}`) });
  const teams = useQuery({ queryKey: ['teams', auctionId], queryFn: () => api.get<TeamRow[]>(`/api/admin/auctions/${auctionId}/teams`), enabled: role === 'CAPTAIN' && !!auctionId });
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<{ title: string; value: string; note: string } | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['users'] });
    void qc.invalidateQueries({ queryKey: ['teams', auctionId] });
  };
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast.success(msg);
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const live = auction?.status === 'LIVE';
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>Add {role === 'ADMIN' ? 'administrator' : 'captain'}</Button>
        {role === 'CAPTAIN' && live && <InfoNote tone="amber">Pause the auction to change captain assignments.</InfoNote>}
      </div>
      <Card>
        {users.isLoading ? <LoadingBlock /> : !users.data?.length ? (
          <EmptyState title={`No ${role === 'ADMIN' ? 'administrators' : 'captains'} yet`} />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Name</Th><Th>Username</Th><Th>Status</Th>{role === 'CAPTAIN' && <Th>Team in selected event</Th>}<Th>Last sign-in</Th><Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {users.data.map((u) => {
                const team = teams.data?.find((t) => t.captainUserId === u.id);
                return (
                  <tr key={u.id} className="hover:bg-white/[0.03]">
                    <Td><div className="font-semibold text-white">{u.displayName}</div>{u.email && <div className="text-xs text-slate-400">{u.email}</div>}</Td>
                    <Td className="font-mono text-slate-300">{u.username}</Td>
                    <Td>
                      {u.isActive ? <Badge tone="emerald">Active</Badge> : <Badge tone="rose">Deactivated</Badge>}{' '}
                      {u.mustChangePassword && <Badge tone="amber">Temporary password</Badge>}
                    </Td>
                    {role === 'CAPTAIN' && (
                      <Td>
                        <Select aria-label={`Team for ${u.displayName}`} className="h-8 max-w-[14rem]" value={team?.id ?? ''} disabled={live || !u.isActive || !teams.data}
                          onChange={(e) => {
                            const next = e.target.value;
                            void act(async () => {
                              if (team) await api.patch(`/api/admin/teams/${team.id}`, { captainUserId: null });
                              if (next) await api.patch(`/api/admin/teams/${next}`, { captainUserId: u.id });
                            }, next ? 'Captain assigned' : 'Captain unassigned');
                          }}>
                          <option value="">Not assigned</option>
                          {teams.data?.map((t) => <option key={t.id} value={t.id} disabled={!!t.captainUserId && t.captainUserId !== u.id}>{t.name}{t.captainUserId && t.captainUserId !== u.id ? ` (${t.captain?.displayName})` : ''}</option>)}
                        </Select>
                        {u.teams.filter((t) => t.auctionId !== auctionId).length > 0 && <div className="mt-1 text-xs text-slate-500">Also: {u.teams.filter((t) => t.auctionId !== auctionId).map((t) => `${t.name} (${t.auction.name})`).join(', ')}</div>}
                      </Td>
                    )}
                    <Td className="text-xs text-slate-400">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : 'Never'}</Td>
                    <Td className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" icon={<KeyRound className="size-4" />} onClick={async () => {
                          try {
                            const r = await api.post<{ url: string }>(`/api/admin/users/${u.id}/reset-link`);
                            setSecret({ title: `Password reset link for ${u.displayName}`, value: r.url, note: 'Valid for 24 hours, one use. Share it privately (chat or in person). Using it signs out all existing sessions.' });
                          } catch (e) { toast.error(errorMessage(e)); }
                        }}>Reset link</Button>
                        {role === 'CAPTAIN' && u.isActive && (u.email || looksLikeEmail(u.username)) && (
                          <ConfirmButton
                            size="sm"
                            buttonVariant="ghost"
                            variant="primary"
                            icon={<Mail className="size-4" />}
                            ariaLabel={`Email login to ${u.displayName}`}
                            title={`Email ${u.displayName} their login?`}
                            description={`Sends a new temporary password, their login ID (${u.username}) and the app link to ${u.email ?? u.username}. Their current password stops working once the email has been sent.`}
                            confirmLabel="Send email"
                            onConfirm={() => act(() => api.post(`/api/admin/users/${u.id}/email-login`), `Login emailed to ${u.email ?? u.username}`)}
                          >
                            <span className="hidden xl:inline">Email login</span>
                          </ConfirmButton>
                        )}
                        <ConfirmButton size="sm" buttonVariant="ghost" icon={<LogOut className="size-4" />} title={`Sign out ${u.displayName} everywhere?`} description="All their sessions and live connections end now." confirmLabel="Sign out"
                          onConfirm={() => act(() => api.post(`/api/admin/users/${u.id}/revoke-sessions`), 'Sessions revoked')}>Sign out</ConfirmButton>
                        {u.isActive ? (
                          <ConfirmButton size="sm" buttonVariant="ghost" icon={<UserX className="size-4" />} title={`Deactivate ${u.displayName}?`} description="They can no longer sign in; live sessions end immediately. History is kept." confirmLabel="Deactivate"
                            onConfirm={() => act(() => api.patch(`/api/admin/users/${u.id}`, { isActive: false }), 'Deactivated')}>Deactivate</ConfirmButton>
                        ) : (
                          <Button size="sm" variant="ghost" icon={<UserCheck className="size-4" />} onClick={() => act(() => api.patch(`/api/admin/users/${u.id}`, { isActive: true }), 'Reactivated')}>Reactivate</Button>
                        )}
                        {u.id !== me?.user.id && u.username !== PRIMARY_ADMIN_USERNAME && (
                          <ConfirmButton
                            size="sm"
                            buttonVariant="ghost"
                            variant="danger"
                            icon={<Trash2 className="size-4 text-rose-300" />}
                            ariaLabel={`Delete ${u.displayName}`}
                            title={`Delete ${u.displayName} permanently?`}
                            description={`The account is removed and unassigned from its teams. Only possible if ${role === 'CAPTAIN' ? 'this captain has never bid' : 'this admin never recorded a bid'}; otherwise use Deactivate so the auction history stays intact.`}
                            confirmLabel="Delete"
                            onConfirm={() => act(() => api.del(`/api/admin/users/${u.id}`), 'Account deleted')}
                          >
                            <span className="hidden xl:inline">Delete</span>
                          </ConfirmButton>
                        )}
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
      {creating && (
        <CreateUserDialog
          role={role}
          onClose={() => setCreating(false)}
          onCreated={(r) => {
            refresh();
            setCreating(false);
            if (r.email?.sent) toast.success(`Login details emailed to ${r.email.to}`);
            if (r.temporaryPassword) {
              const emailNote = r.email ? (r.email.sent ? `Emailed to ${r.email.to} with the app link. ` : `The email was NOT sent: ${r.email.error} Share these details yourself. `) : '';
              setSecret({ title: r.email && !r.email.sent ? `Email failed — temporary password for ${r.user.displayName}` : `Temporary password for ${r.user.displayName}`, value: r.temporaryPassword, note: `${emailNote}Login ID: ${r.user.username}. Shown once only. They choose a new password at first sign-in.` });
            }
          }}
        />
      )}
      {secret && <SecretReveal {...secret} onClose={() => setSecret(null)} />}
    </>
  );
}

type CreatedUser = { user: UserRow; temporaryPassword?: string; email?: { sent: boolean; to?: string; error?: string } };

const looksLikeEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

function CreateUserDialog({ role, onClose, onCreated }: { role: 'ADMIN' | 'CAPTAIN'; onClose: () => void; onCreated: (r: CreatedUser) => void }) {
  const emailSettings = useEmailSettings();
  const mailOn = !!emailSettings.data?.enabled;
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [sendLoginEmail, setSendLoginEmail] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const captain = role === 'CAPTAIN';
  const willEmail = captain && mailOn && sendLoginEmail && looksLikeEmail(email);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Add ${captain ? 'captain' : 'administrator'}`}
      description={captain ? 'A temporary password is created. The captain can get it by email together with the app link.' : 'A temporary password is generated and shown once.'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!username || !displayName || (captain && sendLoginEmail && mailOn && !looksLikeEmail(email))}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                onCreated(await api.post<CreatedUser>('/api/admin/users', { username, displayName, email, role, sendLoginEmail: willEmail }));
              } catch (e) {
                setError(errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {willEmail ? 'Create & email login' : 'Create account'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" htmlFor="ud"><Input id="ud" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="e.g. Rahul Sharma" /></Field>
        <Field label={captain ? 'Email' : 'Email (optional)'} htmlFor="ue" hint={captain ? 'Login details are sent here.' : undefined}>
          <Input
            id="ue"
            type="email"
            value={email}
            onChange={(e) => {
              const v = e.target.value.trim();
              setEmail(v);
              if (!usernameTouched) setUsername(v.toLowerCase());
            }}
            placeholder="name@techsarasolutions.com"
          />
        </Field>
        <Field label="Login ID" htmlFor="uu" hint="What they type to sign in. Defaults to the email address.">
          <Input id="uu" value={username} onChange={(e) => { setUsernameTouched(true); setUsername(e.target.value.toLowerCase()); }} autoComplete="off" />
        </Field>
        {captain && (
          mailOn ? (
            <Toggle checked={sendLoginEmail} onChange={setSendLoginEmail} label="Email the login details" description="Sends the login ID, temporary password and the auction app link with a short welcome message." />
          ) : (
            <InfoNote tone="sky">To email login details automatically, set up email in Settings → Email (SMTP). You can still copy the password after creating the account.</InfoNote>
          )
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
      </div>
    </Modal>
  );
}

export default function CaptainsPage() {
  return (
    <>
      <PageHeader title="Captains" subtitle="Captain accounts bid only for the team they are assigned to in each event. Team membership is checked on the server for every bid." />
      <UsersManager role="CAPTAIN" />
    </>
  );
}
