// Floodlit scoreboard type: a tall signage face for names and numbers, a hyper-legible text face.
import '@fontsource/big-shoulders-display/700';
import '@fontsource/big-shoulders-display/800';
import '@fontsource/big-shoulders-display/900';
import '@fontsource/atkinson-hyperlegible-next/400';
import '@fontsource/atkinson-hyperlegible-next/500';
import '@fontsource/atkinson-hyperlegible-next/700';
import '@fontsource/atkinson-hyperlegible-next/800';
import './styles.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { Toaster } from 'sonner';
import { ApiError } from './lib/api';
import { AuthProvider, useAuth } from './lib/auth';
import { LoadingBlock } from './components/ui';
import { ChangePasswordPage, LinkLoginPage, LoginPage, NotFoundPage, ResetPasswordPage } from './pages/auth-pages';

const AdminApp = lazy(() => import('./pages/admin/AdminApp'));
const PrintSquadsPage = lazy(() => import('./pages/admin/PrintSquads'));
const CaptainApp = lazy(() => import('./pages/captain/CaptainApp'));
const AudiencePage = lazy(() => import('./pages/live/AudiencePage'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
      refetchOnWindowFocus: false,
      staleTime: 5_000,
    },
  },
});

function Splash() {
  return (
    <div className="stadium grid min-h-screen place-items-center">
      <div className="w-80">
        <LoadingBlock />
      </div>
    </div>
  );
}

function RequireRole({ role, children }: { role: 'ADMIN' | 'CAPTAIN'; children: ReactNode }) {
  const { me, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Splash />;
  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  if (me.user.mustChangePassword) return <Navigate to="/change-password" replace />;
  if (me.user.role !== role) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function Home() {
  const { me, loading } = useAuth();
  if (loading) return <Splash />;
  if (!me) return <Navigate to="/login" replace />;
  if (me.user.mustChangePassword) return <Navigate to="/change-password" replace />;
  return <Navigate to={me.user.role === 'ADMIN' ? '/admin' : '/captain'} replace />;
}

function App() {
  return (
    <Suspense fallback={<Splash />}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/login/link" element={<LinkLoginPage />} />
        <Route path="/change-password" element={<ChangePasswordPage />} />
        <Route path="/reset/:token" element={<ResetPasswordPage />} />
        <Route path="/live/:token" element={<AudiencePage />} />
        <Route
          path="/admin/print/:auctionId"
          element={
            <RequireRole role="ADMIN">
              <PrintSquadsPage />
            </RequireRole>
          }
        />
        <Route
          path="/admin/*"
          element={
            <RequireRole role="ADMIN">
              <AdminApp />
            </RequireRole>
          }
        />
        <Route
          path="/captain/*"
          element={
            <RequireRole role="CAPTAIN">
              <CaptainApp />
            </RequireRole>
          }
        />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <App />
          <Toaster theme="dark" position="top-center" closeButton toastOptions={{ duration: 3500, style: { background: '#1c4236', color: '#f4ebd2', border: '1px solid rgb(241 230 200 / 0.16)', fontFamily: 'var(--font-sans)' } }} />
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);
