import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { LogIn, KeyRound, Mail } from 'lucide-react';
import type { MeResponse } from '@shared/types';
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
  const { me, login, adopt, loading } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'captain' | 'admin'>(params.get('admin') ? 'admin' : 'captain');
  if (!loading && me) return <Navigate to={me.user.mustChangePassword ? '/change-password' : params.get('next') ?? '/'} replace />;

  const go = (m: MeResponse) => {
    const next = params.get('next');
    navigate(m.user.mustChangePassword ? '/change-password' : next && next.startsWith('/') && !next.startsWith('//') ? next : '/', { replace: true });
  };

  return (
    <AuthShell
      title={mode === 'captain' ? 'Captain sign-in' : 'Organiser sign-in'}
      subtitle={mode === 'captain' ? 'No password needed: we email you a 6-digit code.' : 'HR administrators sign in with their password.'}
    >
      {mode === 'captain' ? (
        <CaptainCodeLogin
          onSignedIn={(m) => {
            adopt(m);
            go(m);
          }}
        />
      ) : (
        <PasswordLogin login={login} onSignedIn={go} />
      )}
      <div className="mt-5 border-t border-white/10 pt-4 text-center text-sm">
        {mode === 'captain' ? (
          <button type="button" className="font-semibold text-slate-300 hover:text-white hover:underline" onClick={() => setMode('admin')}>
            Organiser? Sign in with password
          </button>
        ) : (
          <button type="button" className="font-semibold text-emerald-300 hover:underline" onClick={() => setMode('captain')}>
            Captain? Sign in with your email
          </button>
        )}
      </div>
    </AuthShell>
  );
}

const CAPTAIN_EMAIL_KEY = 'tsa_captain_email';

/** Captains: type your email, get a 6-digit code by email, type the code. */
function CaptainCodeLogin({ onSignedIn }: { onSignedIn: (m: MeResponse) => void }) {
  const [email, setEmail] = useState(() => (typeof localStorage === 'undefined' ? '' : (localStorage.getItem(CAPTAIN_EMAIL_KEY) ?? '')));
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (step !== 'code') return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [step]);
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!validEmail) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/auth/code/request', { email: email.trim() });
      localStorage.setItem(CAPTAIN_EMAIL_KEY, email.trim());
      setStep('code');
      setCode('');
      setResendAt(Date.now() + 30_000);
      setNow(Date.now());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (value: string) => {
    if (value.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await api.post<MeResponse>('/api/auth/code/verify', { email: email.trim(), code: value }));
    } catch (err) {
      setError(errorMessage(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  if (step === 'email') {
    return (
      <form onSubmit={send} className="space-y-4" noValidate>
        <Field label="Your email" htmlFor="captain-email">
          <Input
            id="captain-email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="name@techsarasolutions.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="h-12 text-base"
            autoFocus
          />
        </Field>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} icon={<Mail className="size-4" />} disabled={!validEmail}>
          Email me a code
        </Button>
      </form>
    );
  }

  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void verify(code);
      }}
      className="space-y-4"
      noValidate
    >
      <p className="text-sm text-slate-300">
        We sent a 6-digit code to <b className="break-all text-white">{email.trim()}</b>. It works once and expires in 10 minutes. Check spam if you don't see it.
      </p>
      <Input
        aria-label="6-digit code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={6}
        placeholder="••••••"
        value={code}
        onChange={(e) => {
          const v = e.target.value.replace(/\D/g, '').slice(0, 6);
          setCode(v);
          if (v.length === 6) void verify(v);
        }}
        className="tabular h-16 text-center text-3xl font-bold tracking-[0.5em]"
        autoFocus
      />
      {error && <ErrorNote>{error}</ErrorNote>}
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} icon={<LogIn className="size-4" />} disabled={code.length !== 6}>
        Sign in
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <button type="button" className="font-semibold text-emerald-300 hover:underline disabled:cursor-not-allowed disabled:text-slate-500 disabled:no-underline" disabled={wait > 0 || busy} onClick={() => void send()}>
          {wait > 0 ? `Resend code in ${wait}s` : 'Resend code'}
        </button>
        <button
          type="button"
          className="text-slate-400 hover:text-white hover:underline"
          onClick={() => {
            setStep('email');
            setError(null);
          }}
        >
          Use a different email
        </button>
      </div>
    </form>
  );
}

/** Organisers (HR administrators): email/username and password. */
function PasswordLogin({ login, onSignedIn }: { login: (u: string, p: string) => Promise<MeResponse>; onSignedIn: (m: MeResponse) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await login(username, password));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <Field label="Username" htmlFor="username">
        <Input id="username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </Field>
      {error && <ErrorNote>{error}</ErrorNote>}
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} icon={<LogIn className="size-4" />} disabled={!username || !password}>
        Sign in
      </Button>
      <p className="text-xs text-slate-400">Forgot your password? Ask another administrator for a reset link.</p>
    </form>
  );
}

/** One-time sign-in link from the organiser (fallback when email is not available). */
export function LinkLoginPage() {
  const { adopt } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const token = window.location.hash.replace(/^#/, '');
    // Drop the token from the address bar and history straight away.
    window.history.replaceState(null, '', '/login/link');
    if (!token) {
      setError('This sign-in link is incomplete. Open the full link, or ask the organiser for a new one.');
      return;
    }
    api
      .post<MeResponse>('/api/auth/link', { token })
      .then((m) => {
        adopt(m);
        navigate('/captain', { replace: true });
      })
      .catch((err) => setError(errorMessage(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <AuthShell title="Signing you in…">
      {error ? (
        <div className="space-y-4">
          <ErrorNote>{error}</ErrorNote>
          <Link to="/login" className="font-semibold text-emerald-300 hover:underline">
            Sign in with your email instead
          </Link>
        </div>
      ) : (
        <p className="text-sm text-slate-300">One moment…</p>
      )}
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
