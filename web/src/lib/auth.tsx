import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { LoginResponse, MeResponse, PublicConfig, SessionUser } from '../../../shared/types';
import { leaveAccountHref, openedAccountId } from './acting';
import { ApiError, get, onAuthError, post } from './api';

type Status = 'loading' | 'unreachable' | 'signed-out' | 'needs-code' | 'signed-in';

interface AuthValue {
  status: Status;
  user: SessionUser | null;
  /** Set when the app owner has opened this account: who is really using it. */
  owner: MeResponse['owner'];
  login(username: string, password: string): Promise<void>;
  verifyCode(code: string): Promise<void>;
  /** Signs out. In an account the owner opened: back to the owner console. */
  logout(): Promise<void>;
  refresh(): Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<MeResponse | null>(null);
  const queryClient = useQueryClient();

  const refresh = useCallback(async () => {
    try {
      setMe(await get<MeResponse>('/api/auth/me'));
      setStatus('signed-in');
    } catch (err) {
      const { status: code, code: reason } = err instanceof ApiError ? err : { status: 0, code: '' };
      if (code === 0 || code === 429 || code >= 500) {
        // No answer does not mean signed out: a worker with a weak signal must not have to find their password.
        setStatus((s) => (s === 'signed-in' ? s : 'unreachable'));
      } else if (openedAccountId !== null && code !== 401) {
        // Not the owner's browser, or the account is gone: on to this person's own app.
        window.location.replace('/');
      } else {
        setMe(null);
        setStatus(reason === 'MFA_REQUIRED' ? 'needs-code' : 'signed-out');
      }
    }
  }, []);

  /** After signing in. In an opened account the server first has to say whether this person may be there. */
  const enter = useCallback(
    async (user: SessionUser) => {
      if (openedAccountId !== null) return refresh();
      setMe({ user, owner: null });
      setStatus('signed-in');
    },
    [refresh],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(
    () =>
      onAuthError((err) => {
        setMe(null);
        setStatus(err.code === 'MFA_REQUIRED' ? 'needs-code' : 'signed-out');
        queryClient.clear();
      }),
    [queryClient],
  );

  const value = useMemo<AuthValue>(
    () => ({
      status,
      user: me?.user ?? null,
      owner: me?.owner ?? null,
      async login(username, password) {
        const res = await post<LoginResponse>('/api/auth/login', { username, password }, { asSelf: true });
        queryClient.clear();
        if (res.needsTotp) setStatus('needs-code');
        else await enter(res.user!);
      },
      async verifyCode(code) {
        const res = await post<LoginResponse>('/api/auth/totp', { code }, { asSelf: true });
        await enter(res.user!);
      },
      async logout() {
        if (openedAccountId !== null) {
          window.location.assign(leaveAccountHref);
          return;
        }
        await post('/api/auth/logout').catch(() => undefined);
        queryClient.clear();
        setMe(null);
        setStatus('signed-out');
      },
      refresh,
    }),
    [status, me, enter, refresh, queryClient],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}

/** The signed-in user (only use below the sign-in gate). */
export function useUser(): SessionUser {
  const { user } = useAuth();
  if (!user) throw new Error('No user');
  return user;
}

export function usePublicConfig(): PublicConfig | undefined {
  return useQuery({
    queryKey: ['config'],
    queryFn: () => get<PublicConfig>('/api/config'),
    staleTime: Infinity,
  }).data;
}
