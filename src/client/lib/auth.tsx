import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { MeResponse } from '@shared/types';
import { api, ApiError, setAuthErrorHandler, setCsrfToken } from './api';

interface AuthState {
  me: MeResponse | null;
  loading: boolean;
  login(username: string, password: string): Promise<MeResponse>;
  /** Use a session started another way (emailed code or sign-in link). */
  adopt(me: MeResponse): void;
  logout(): Promise<void>;
  refresh(): Promise<MeResponse | null>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const apply = useCallback((m: MeResponse | null) => {
    setMe(m);
    setCsrfToken(m?.csrfToken ?? null);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const m = await api.get<MeResponse>('/api/auth/me');
      apply(m);
      return m;
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) apply(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [apply]);

  useEffect(() => {
    void refresh();
    setAuthErrorHandler((e) => {
      if (e.code === 'UNAUTHENTICATED') apply(null);
      if (e.code === 'PASSWORD_CHANGE_REQUIRED') void refresh();
    });
    return () => setAuthErrorHandler(null);
  }, [refresh, apply]);

  const login = useCallback(
    async (username: string, password: string) => {
      const m = await api.post<MeResponse>('/api/auth/login', { username, password });
      apply(m);
      return m;
    },
    [apply],
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout');
    } finally {
      apply(null);
    }
  }, [apply]);

  const adopt = useCallback((m: MeResponse) => apply(m), [apply]);

  const value = useMemo(() => ({ me, loading, login, adopt, logout, refresh }), [me, loading, login, adopt, logout, refresh]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
