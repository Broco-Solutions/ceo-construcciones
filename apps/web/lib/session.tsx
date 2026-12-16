'use client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useRef,
} from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useNavigation } from './navigation';
import { api, ApiError, onUnauthorized, type Schemas } from './api';
import { can, type Perm } from './permissions';

type User = Omit<Schemas['LoginSession'], 'sessionExpiresAt'>;
type SessionResponse<T extends { sessionExpiresAt: string }> = {
  data: Omit<T, 'sessionExpiresAt'> & { sessionExpiresAt?: string };
};
export type LoginResponse = SessionResponse<Schemas['LoginSession']>;

type SessionState = {
  user: User | null;
  expiresAt: number | null;
  expired: boolean;
  loading: boolean;
  error: ApiError | null;
};
type SessionCtx = SessionState & {
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  can: (perm: Perm) => boolean;
  startSession: (data: LoginResponse['data']) => void;
};

const Ctx = createContext<SessionCtx | null>(null);
const signedOut: SessionState = {
  user: null, expiresAt: null, expired: false, loading: false, error: null,
};
const expiryKey = 'ceo.sessionExpiresAt';

// On a cold start, the browser may already have removed the HttpOnly cookie.
// Keep only the deadline as a hint for the message after a 401.
function previousSessionExpired() {
  try {
    const deadline = localStorage.getItem(expiryKey);
    return deadline !== null && Number(deadline) <= Date.now();
  } catch {
    return false;
  }
}

function rememberDeadline(expiresAt: number | null) {
  try {
    if (expiresAt === null) localStorage.removeItem(expiryKey);
    else localStorage.setItem(expiryKey, String(expiresAt));
  } catch {
    // Storage may be unavailable. The current session still has its timer.
  }
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<SessionState>({
    ...signedOut,
    loading: true,
  });
  const router = useRouter();
  const navigation = useNavigation();
  const pathname = usePathname();
  const loggingOut = useRef(false);
  const pendingRefresh = useRef<AbortController | null>(null);

  const startSession = useCallback(({ sessionExpiresAt, ...user }: LoginResponse['data']) => {
    pendingRefresh.current?.abort();
    loggingOut.current = false;
    const deadline = Date.parse(sessionExpiresAt ?? '');
    const expiresAt = Number.isFinite(deadline) ? deadline : null;
    rememberDeadline(expiresAt);
    if (expiresAt !== null && expiresAt <= Date.now()) {
      setState({ ...signedOut, expired: true });
      return;
    }
    setState({ ...signedOut, user, expiresAt });
  }, []);

  const refresh = useCallback(async () => {
    if (loggingOut.current) return;
    pendingRefresh.current?.abort();
    const controller = new AbortController();
    pendingRefresh.current = controller;
    try {
      const { data } = await api.get<SessionResponse<Schemas['CurrentSession']>>(
        '/auth/me', undefined, controller.signal,
      );
      if (!controller.signal.aborted) startSession(data);
    } catch (e) {
      if (controller.signal.aborted) return;
      const err =
        e instanceof ApiError ? e : new ApiError(0, 'NETWORK', 'Sin conexión');
      setState({ ...signedOut, error: err });
    } finally {
      if (pendingRefresh.current === controller) pendingRefresh.current = null;
    }
  }, [startSession]);

  useEffect(
    () =>
      onUnauthorized(() => {
        if (loggingOut.current) return;
        pendingRefresh.current?.abort();
        const expired = previousSessionExpired();
        setState((current) => ({
          ...signedOut,
          expired: current.expired || current.user !== null || expired,
        }));
      }),
    [],
  );

  useEffect(() => {
    refresh();
    return () => pendingRefresh.current?.abort();
  }, [refresh]);

  const deadline = state.expiresAt;
  useEffect(() => {
    if (deadline === null) return;
    let timer: ReturnType<typeof setTimeout>;
    const checkDeadline = () => {
      clearTimeout(timer);
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        pendingRefresh.current?.abort();
        setState((current) => current.expiresAt === deadline
          ? { ...signedOut, expired: true }
          : current);
      } else {
        timer = setTimeout(checkDeadline, remaining);
      }
    };
    function onVisibilityChange() {
      if (document.visibilityState === 'visible') checkDeadline();
    }
    checkDeadline();
    window.addEventListener('focus', checkDeadline);
    window.addEventListener('pageshow', checkDeadline);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', checkDeadline);
      window.removeEventListener('pageshow', checkDeadline);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [deadline]);

  useEffect(() => {
    if (
      !loggingOut.current &&
      !state.loading &&
      !state.user &&
      !state.error &&
      !pathname.startsWith('/login')
    ) {
      const next = encodeURIComponent(pathname);
      router.replace(`/login?next=${next}${state.expired ? '&expired=1' : ''}`);
    }
  }, [state, pathname, router]);

  const logout = useCallback(async () => {
    navigation.request(async () => {
      loggingOut.current = true;
      pendingRefresh.current?.abort();
      try {
        await api.post('/auth/logout');
      } finally {
        rememberDeadline(null);
        setState(signedOut);
        router.replace('/login');
      }
    });
  }, [router, navigation.request]);

  return (
    <Ctx.Provider
      value={{
        ...state,
        refresh,
        logout,
        can: (p) => can(state.user?.role, p),
        startSession,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useSession() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useSession fuera de SessionProvider');
  return ctx;
}
