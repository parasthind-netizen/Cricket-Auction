import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { NavLink, Route, Routes, useLocation, useNavigate } from 'react-router';
import {
  Activity,
  BarChart3,
  CalendarDays,
  ClipboardList,
  Gauge,
  KeyRound,
  LogOut,
  Menu,
  MonitorPlay,
  Music,
  Settings as SettingsIcon,
  Shield,
  Users,
  UserSquare2,
  X,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { audio } from '../../lib/audio';
import { getLocal, setLocal } from '../../lib/prefs';
import type { AuctionSummary } from '../../lib/admin-types';
import { Wordmark } from '../../components/brand';
import { Badge, Button, Select, StatusBadge } from '../../components/ui';
import OverviewPage from './Overview';
import AuctionsPage, { AuctionDetailPage } from './Auctions';
import PlayersPage from './Players';
import TeamsPage from './Teams';
import CaptainsPage from './Captains';
import LiveControlPage from './LiveControl';
import AudienceDisplayPage from './AudienceDisplay';
import SoundStudioPage from './SoundStudio';
import ReportsPage from './Reports';
import AuditLogPage from './AuditLog';
import SettingsPage from './Settings';

interface SelectedAuctionCtx {
  auctions: AuctionSummary[];
  auctionId: string | null;
  auction: AuctionSummary | null;
  setAuctionId(id: string | null): void;
  loading: boolean;
}

const Ctx = createContext<SelectedAuctionCtx | null>(null);

export function useSelectedAuction() {
  const c = useContext(Ctx);
  if (!c) throw new Error('outside admin');
  return c;
}

const NAV = [
  { to: '/admin', label: 'Overview', icon: Gauge, end: true },
  { to: '/admin/auctions', label: 'Auctions', icon: CalendarDays },
  { to: '/admin/players', label: 'Players', icon: UserSquare2 },
  { to: '/admin/teams', label: 'Teams', icon: Shield },
  { to: '/admin/captains', label: 'Captains', icon: Users },
  { to: '/admin/live', label: 'Live Control', icon: Activity },
  { to: '/admin/audience', label: 'Audience Display', icon: MonitorPlay },
  { to: '/admin/sound', label: 'Sound Studio', icon: Music },
  { to: '/admin/reports', label: 'Reports', icon: BarChart3 },
  { to: '/admin/audit', label: 'Audit Log', icon: ClipboardList },
  { to: '/admin/settings', label: 'Settings', icon: SettingsIcon },
];

function AuctionPicker() {
  const { auctions, auctionId, setAuctionId } = useSelectedAuction();
  if (!auctions.length) return <span className="text-sm text-slate-400">No auctions yet</span>;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
      <label htmlFor="auction-picker" className="hidden text-xs font-semibold uppercase tracking-wide text-slate-400 md:block">
        Event
      </label>
      <Select id="auction-picker" value={auctionId ?? ''} onChange={(e) => setAuctionId(e.target.value || null)} className="h-9 w-full truncate sm:w-72">
        {auctions.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} · {a.status.toLowerCase()}
          </option>
        ))}
      </Select>
    </div>
  );
}

export default function AdminApp() {
  const { me, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const auctionsQ = useQuery({ queryKey: ['auctions'], queryFn: () => api.get<AuctionSummary[]>('/api/admin/auctions'), refetchInterval: 15_000 });
  const [auctionId, setAuctionIdState] = useState<string | null>(() => getLocal('tsa-admin-auction'));
  const auctions = useMemo(() => auctionsQ.data ?? [], [auctionsQ.data]);

  useEffect(() => {
    audio.setScope('admin');
  }, []);

  useEffect(() => {
    if (!auctions.length) return;
    if (!auctionId || !auctions.some((a) => a.id === auctionId)) {
      const preferred = auctions.find((a) => a.status === 'LIVE' || a.status === 'PAUSED') ?? auctions[0]!;
      setAuctionIdState(preferred.id);
      setLocal('tsa-admin-auction', preferred.id);
    }
  }, [auctions, auctionId]);

  const ctx = useMemo<SelectedAuctionCtx>(
    () => ({
      auctions,
      auctionId,
      auction: auctions.find((a) => a.id === auctionId) ?? null,
      setAuctionId: (id) => {
        setAuctionIdState(id);
        setLocal('tsa-admin-auction', id);
      },
      loading: auctionsQ.isLoading,
    }),
    [auctions, auctionId, auctionsQ.isLoading],
  );
  const recovery = auctions.filter((a) => a.recoveryRequired);

  return (
    <Ctx.Provider value={ctx}>
      <div className="stadium min-h-screen lg:flex">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-gold-400 focus:px-3 focus:py-2 focus:text-navy-950">
          Skip to content
        </a>
        <aside className={clsx('fixed inset-y-0 left-0 z-40 w-64 shrink-0 transform overflow-y-auto border-r border-white/[0.08] bg-navy-950/80 backdrop-blur-xl transition-transform duration-300 lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0', navOpen ? 'translate-x-0' : '-translate-x-full')} aria-label="Admin navigation">
          <div className="flex items-center justify-between px-4 py-5">
            <Wordmark compact />
            <button className="rounded p-1 text-slate-300 lg:hidden" onClick={() => setNavOpen(false)} aria-label="Close menu">
              <X className="size-5" />
            </button>
          </div>
          <nav className="space-y-0.5 px-2 pb-6">
            {NAV.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                onClick={() => setNavOpen(false)}
                className={({ isActive }) =>
                  clsx(
                    'group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition-all duration-200',
                    isActive
                      ? 'bg-gradient-to-r from-emerald-500/20 via-emerald-500/10 to-transparent text-emerald-200 shadow-[inset_0_0_0_1px_rgb(52_211_153/0.25)]'
                      : 'text-slate-300 hover:translate-x-0.5 hover:bg-white/[0.05] hover:text-white',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && <span className="absolute inset-y-2 left-0 w-1 rounded-full bg-gradient-to-b from-emerald-300 to-teal-500 shadow-[0_0_12px_rgb(52_211_153/0.8)]" aria-hidden />}
                    <Icon className={clsx('size-4 transition-colors', isActive ? 'text-emerald-300' : 'text-slate-400 group-hover:text-white')} aria-hidden />
                    {label}
                  </>
                )}
              </NavLink>
            ))}
          </nav>
        </aside>
        {navOpen && <div className="fixed inset-0 z-30 bg-black/60 backdrop-blur-sm lg:hidden" onClick={() => setNavOpen(false)} aria-hidden />}
        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-20 flex items-center gap-2 border-b border-white/[0.08] bg-navy-950/70 px-3 py-2.5 backdrop-blur-xl sm:gap-3 sm:px-4">
            <button className="shrink-0 rounded-lg p-1.5 text-slate-200 hover:bg-white/10 lg:hidden" onClick={() => setNavOpen(true)} aria-label="Open menu">
              <Menu className="size-5" />
            </button>
            <AuctionPicker />
            {ctx.auction && (
              <span className="hidden shrink-0 sm:inline-flex">
                <StatusBadge status={ctx.auction.status} />
              </span>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
              <span className="hidden max-w-40 truncate text-sm text-slate-300 xl:inline">{me?.user.displayName}</span>
              <Button variant="ghost" size="sm" icon={<KeyRound className="size-4" />} aria-label="Change password" title="Change password" onClick={() => navigate('/change-password')}>
                <span className="hidden md:inline">Password</span>
              </Button>
              <Button variant="ghost" size="sm" icon={<LogOut className="size-4" />} aria-label="Sign out" title="Sign out" onClick={() => void logout().then(() => navigate('/login'))}>
                <span className="hidden md:inline">Sign out</span>
              </Button>
            </div>
          </header>
          {recovery.length > 0 && (
            <div role="alert" className="border-b border-amber-400/40 bg-gradient-to-r from-amber-500/20 to-amber-500/5 px-4 py-2 text-sm text-amber-100">
              <strong>Recovery review needed:</strong> {recovery.map((r) => r.name).join(', ')} was paused automatically after a service interruption. Open Live Control to review the
              current lot, then resume or settle. <Badge tone="amber">No player was sold during the interruption</Badge>
            </div>
          )}
          <main id="main" key={location.pathname} className="page-enter mx-auto max-w-[1600px] px-3 py-5 sm:px-6 sm:py-6">
            <Routes>
              <Route index element={<OverviewPage />} />
              <Route path="auctions" element={<AuctionsPage />} />
              <Route path="auctions/:id" element={<AuctionDetailPage />} />
              <Route path="players" element={<PlayersPage />} />
              <Route path="teams" element={<TeamsPage />} />
              <Route path="captains" element={<CaptainsPage />} />
              <Route path="live" element={<LiveControlPage />} />
              <Route path="audience" element={<AudienceDisplayPage />} />
              <Route path="sound" element={<SoundStudioPage />} />
              <Route path="reports" element={<ReportsPage />} />
              <Route path="audit" element={<AuditLogPage />} />
              <Route path="settings" element={<SettingsPage />} />
            </Routes>
          </main>
        </div>
      </div>
    </Ctx.Provider>
  );
}

export function RequireAuction({ children }: { children: (auctionId: string) => ReactNode }) {
  const { auctionId, loading } = useSelectedAuction();
  const navigate = useNavigate();
  if (loading) return null;
  if (!auctionId)
    return (
      <div className="rounded-2xl border border-white/10 bg-navy-900/70 p-8 text-center">
        <h2 className="text-lg font-bold text-white">Create an auction first</h2>
        <p className="mt-1 text-sm text-slate-400">Most pages work on the event selected at the top. Create your first event to get started.</p>
        <Button variant="primary" className="mt-4" onClick={() => navigate('/admin/auctions')}>
          Go to Auctions
        </Button>
      </div>
    );
  return <>{children(auctionId)}</>;
}
