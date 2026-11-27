import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { LogIn, KeyRound } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { StadiumArt, Wordmark } from '../components/brand';
import { Button, Card, ErrorNote, Field, Input } from '../components/ui';

function AuthShell({ children, title, subtitle }: { children: React.ReactNode; title: string; subtitle?: string }) {
  return (
    <main className="stadium relative flex min-h-dvh items-center justify-center overflow-hidden px-4 py-10">
      <StadiumArt className="pointer-events-none absolute bottom-0 left-1/2 w-[900px] max-w-none -translate-x-1/2 opacity-60" />
      <div className="relative w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <Wordmark />
        </div>
        <Card className="page-enter p-6 shadow-[0_30px_80px_-20px_rgb(16_185_129/0.25)] sm:p-7">
          <h1 className="text-gradient text-2xl font-extrabold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-slate-400">{subtitle}</p>}
          <div className="mt-5">{children}</div>
        </Card>
        <p className="mt-4 text-center text-xs text-slate-500">Internal office event · virtual auction points only · not affiliated with any professional league</p>
      </div>
    </main>
  );
}

export function LoginPage() {
  const { me, login, loading } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!loading && me) return <Navigate to={me.user.mustChangePassword ? '/change-password' : params.get('next') ?? '/'} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const m = await login(username, password);
      const next = params.get('next');
      navigate(m.user.mustChangePassword ? '/change-password' : next && next.startsWith('/') && !next.startsWith('//') ? next : '/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Sign in" subtitle="HR administrators and team captains sign in here. Spectators use the live link shared by the organiser.">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Username or email" htmlFor="username">
          <Input id="username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
        </Field>
        <Field label="Password" htmlFor="password">
          <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} icon={<LogIn className="size-4" />} disabled={!username || !password}>
          Sign in
        </Button>
        <p className="text-xs text-slate-400">Forgot your password? Ask the HR administrator for a reset link.</p>
      </form>
    </AuthShell>
  );
}

export function ChangePasswordPage() {
  const { me, loading, refresh } = useAuth();
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!loading && !me) return <Navigate to="/login" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (next !== repeat) return setError('The new passwords do not match');
    setBusy(true);
    try {
      await api.post('/api/auth/change-password', { currentPassword: current, newPassword: next });
      await refresh();
      toast.success('Password changed');
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title={me?.user.mustChangePassword ? 'Choose a new password' : 'Change password'} subtitle={me?.user.mustChangePassword ? 'Your account uses a temporary password. Choose your own to continue.' : undefined}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Current password" htmlFor="cur">
          <Input id="cur" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        </Field>
        <Field label="New password" htmlFor="new" hint="At least 10 characters with letters and a number.">
          <Input id="new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={10} />
        </Field>
        <Field label="Repeat new password" htmlFor="rep">
          <Input id="rep" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required />
        </Field>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} icon={<KeyRound className="size-4" />}>
          Save password
        </Button>
        {!me?.user.mustChangePassword && (
          <Link to="/" className="block text-center text-sm text-slate-400 hover:text-white">
            Cancel
          </Link>
        )}
      </form>
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const [info, setInfo] = useState<{ username: string; displayName: string } | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ username: string; displayName: string }>(`/api/auth/reset/${encodeURIComponent(token)}`)
      .then(setInfo)
      .catch((e) => setInvalid(errorMessage(e)));
  }, [token]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (next !== repeat) return setError('The passwords do not match');
    setBusy(true);
    try {
      await api.post(`/api/auth/reset/${encodeURIComponent(token)}`, { newPassword: next });
      toast.success('Password updated. Sign in with your new password.');
      navigate('/login', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Reset password" subtitle={info ? `Set a new password for ${info.displayName} (${info.username}).` : undefined}>
      {invalid ? (
        <div className="space-y-4">
          <ErrorNote>{invalid}</ErrorNote>
          <Link to="/login" className="text-sm text-emerald-300 hover:underline">
            Back to sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Field label="New password" htmlFor="new" hint="At least 10 characters with letters and a number.">
            <Input id="new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required disabled={!info} />
          </Field>
          <Field label="Repeat password" htmlFor="rep">
            <Input id="rep" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required disabled={!info} />
          </Field>
          {error && <ErrorNote>{error}</ErrorNote>}
          <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} disabled={!info}>
            Set password
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

export function NotFoundPage() {
  return (
    <AuthShell title="Page not found" subtitle="That page does not exist or the link has expired.">
      <Link to="/" className="text-sm font-semibold text-emerald-300 hover:underline">
        Go to the start page
      </Link>
    </AuthShell>
  );
}
