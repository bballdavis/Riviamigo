/**
 * AuthGuard bootstrap, redirect, and per-user cache isolation tests.
 */
import React from 'react';
import { render, screen, act } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

const mockNavigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
}));

const mockHydrate = vi.fn();
const mockClearQueryCache = vi.fn();

const mockHasUsableCache = vi.fn().mockReturnValue(false);
const mockQueryClient = vi.hoisted(() => ({
  defaultOptions: {},
  getQueryCache: () => ({ subscribe: () => undefined }),
  clear: () => undefined,
  cancelQueries: () => undefined,
  invalidateQueries: () => Promise.resolve(),
}));

const mockCacheExpiresAt = vi.fn((): number | null => Date.now() + 60 * 60 * 1000);

vi.mock('../queryClient', () => ({
  hydrateQueryCacheForUser: (...args: unknown[]) => mockHydrate(...args),
  clearQueryCacheForUser: (...args: unknown[]) => mockClearQueryCache(...args),
  hasUsableQueryCacheForUser: (...args: unknown[]) => mockHasUsableCache(...args),
  persistedQueryCacheExpiresAt: () => mockCacheExpiresAt(),
  queryClient: mockQueryClient,
}));

type SessionResumeOutcome = 'resumed' | 'signed-out' | 'unreachable';

type AuthState = {
  isAuthenticated: boolean;
  isBootstrapping: boolean;
  accessToken: string | null;
  userId?: string | null;
  offlineUserId?: string | null;
  /** Boolean shorthand: true resumes, false is signed out. */
  resumeSession: () => Promise<boolean>;
  /** Overrides the outcome derived from `resumeSession`. */
  outcome?: () => Promise<SessionResumeOutcome>;
  enterOfflineSession?: (userId: string) => void;
  clearSession: () => void;
};

let authState: AuthState = {
  isAuthenticated: false,
  isBootstrapping: true,
  accessToken: null,
  resumeSession: vi.fn().mockResolvedValue(true),
  clearSession: vi.fn(),
};

// Stable identities, like the real zustand actions.
// Mirrors the store: an unreachable server with an allowed offline fallback
// switches to offline browsing inside the same call.
const resumeSessionOutcome = async (
  options: { allowOffline?: (userId: string) => boolean } = {},
): Promise<SessionResumeOutcome> => {
  const outcome = authState.outcome
    ? await authState.outcome()
    : (await authState.resumeSession()) ? 'resumed' : 'signed-out';
  if (outcome === 'unreachable' && authState.userId && options.allowOffline?.(authState.userId)) {
    authState.enterOfflineSession?.(authState.userId);
  }
  return outcome;
};
const enterOfflineSession = (userId: string) => authState.enterOfflineSession?.(userId);

function fullAuthState() {
  return {
    userId: null,
    offlineUserId: null,
    ...authState,
    resumeSessionOutcome,
    enterOfflineSession,
  };
}

const mockProbeServer = vi.fn().mockResolvedValue('unreachable');
let serverReachable = true;

vi.mock('@riviamigo/hooks', () => {
  const useAuth = (selector?: (state: ReturnType<typeof fullAuthState>) => unknown) => {
    const state = fullAuthState();
    if (typeof selector === 'function') return selector(state);
    return state;
  };
  useAuth.getState = () => fullAuthState();
  useAuth.subscribe = () => () => undefined;
  const useServerReachability = (selector: (state: { reachable: boolean }) => unknown) =>
    selector({ reachable: serverReachable });
  useServerReachability.getState = () => ({ reachable: serverReachable });
  useServerReachability.subscribe = () => () => undefined;
  return {
    useAuth,
    useServerReachability,
    api: { probeServer: () => mockProbeServer() },
  };
});

import { AuthGuard, RETRY_CONNECTION_EVENT, forceLoginRedirect, normalizeLoginRedirectTarget } from '../components/layout/AuthGuard';

function makeToken(sub: string) {
  const header = btoa(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = btoa(JSON.stringify({ sub, iat: 0, exp: 9999999999 }));
  return `${header}.${payload}.sig`;
}

function setAuth(overrides: Partial<AuthState>) {
  authState = { ...authState, ...overrides };
}

describe('AuthGuard bootstrap', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    mockHydrate.mockClear();
    mockClearQueryCache.mockClear();

    authState = {
      isAuthenticated: false,
      isBootstrapping: true,
      accessToken: null,
      resumeSession: vi.fn().mockResolvedValue(true),
      clearSession: vi.fn(),
    };
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing while bootstrapping', () => {
    setAuth({ isBootstrapping: true, isAuthenticated: false });
    const { container } = render(
      <AuthGuard><span data-testid="protected">content</span></AuthGuard>,
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('protected')).not.toBeInTheDocument();
  });

  it('renders children once authenticated and no longer bootstrapping', () => {
    setAuth({ isBootstrapping: false, isAuthenticated: true, accessToken: makeToken('user-1') });
    render(<AuthGuard><span data-testid="protected">content</span></AuthGuard>);
    expect(screen.getByTestId('protected')).toBeInTheDocument();
  });

  it('navigates to /login when not authenticated and not bootstrapping', async () => {
    setAuth({ isBootstrapping: false, isAuthenticated: false });
    render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {});
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/login', search: { redirect: '/' } });
  });

  it('calls resumeSession() on mount when not authenticated', async () => {
    const resumeSession = vi.fn().mockResolvedValue(false);
    setAuth({ isBootstrapping: true, isAuthenticated: false, resumeSession });
    render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {});
    expect(resumeSession).toHaveBeenCalledTimes(1);
  });

  it('clears session after bootstrap resume failure', async () => {
    const resumeSession = vi.fn().mockResolvedValue(false);
    const clearSession = vi.fn();
    setAuth({ isBootstrapping: true, isAuthenticated: false, resumeSession, clearSession });
    render(<AuthGuard><span>content</span></AuthGuard>);

    await act(async () => {
      await Promise.resolve();
    });

    expect(resumeSession).toHaveBeenCalledTimes(1);
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it('does not call resumeSession() when already authenticated', () => {
    const resumeSession = vi.fn().mockResolvedValue(true);
    setAuth({ isBootstrapping: false, isAuthenticated: true, accessToken: makeToken('user-1'), resumeSession });
    render(<AuthGuard><span>content</span></AuthGuard>);
    expect(resumeSession).not.toHaveBeenCalled();
  });
});

describe('AuthGuard cache hydration', () => {
  beforeEach(() => {
    mockHydrate.mockClear();
    mockClearQueryCache.mockClear();
    mockNavigate.mockClear();
  });

  it('calls hydrateQueryCacheForUser with the token sub on first auth', async () => {
    setAuth({ isBootstrapping: false, isAuthenticated: true, accessToken: makeToken('user-42') });
    render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {});
    expect(mockHydrate).toHaveBeenCalledOnce();
    expect(mockHydrate).toHaveBeenCalledWith('user-42');
  });

  it('does not call hydrateQueryCacheForUser a second time for the same user', async () => {
    const token = makeToken('user-42');
    setAuth({ isBootstrapping: false, isAuthenticated: true, accessToken: token });
    const { rerender } = render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {});

    rerender(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {});

    expect(mockHydrate).toHaveBeenCalledOnce();
  });

  it('does not hydrate when the access token is null', async () => {
    setAuth({ isBootstrapping: false, isAuthenticated: true, accessToken: null });
    render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {});
    expect(mockHydrate).not.toHaveBeenCalled();
  });
});

describe('AuthGuard auth-expired handling', () => {
  beforeEach(() => {
    mockHydrate.mockClear();
    mockClearQueryCache.mockClear();
    mockNavigate.mockClear();
  });

  it('clears the query cache for the user when riviamigo:auth-expired fires', async () => {
    const clearSession = vi.fn();
    setAuth({
      isBootstrapping: false,
      isAuthenticated: true,
      accessToken: makeToken('user-7'),
      resumeSession: vi.fn().mockResolvedValue(false),
      clearSession,
    });
    render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {});

    await act(async () => {
      window.dispatchEvent(new CustomEvent('riviamigo:auth-expired'));
    });

    expect(mockClearQueryCache).toHaveBeenCalledWith('user-7');
    expect(clearSession).toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/login', search: { redirect: '/' } });
  });

  it('keeps the protected route when auth-expired recovery succeeds', async () => {
    const clearSession = vi.fn();
    const resumeSession = vi.fn().mockResolvedValue(true);
    setAuth({
      isBootstrapping: false,
      isAuthenticated: true,
      accessToken: makeToken('user-8'),
      clearSession,
      resumeSession,
    });
    render(<AuthGuard><span>content</span></AuthGuard>);

    await act(async () => { window.dispatchEvent(new CustomEvent('riviamigo:auth-expired')); });

    expect(resumeSession).toHaveBeenCalledTimes(1);
    expect(clearSession).not.toHaveBeenCalled();
    expect(mockClearQueryCache).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it.each([
    ['returns false', false],
    ['rejects', 'rejects'],
  ])('clears and redirects when auth-expired recovery %s', async (_label, result) => {
    const clearSession = vi.fn();
    const resumeSession = vi.fn().mockImplementation(() => result === 'rejects'
      ? Promise.reject(new Error('bootstrap failed'))
      : Promise.resolve(result));
    setAuth({
      isBootstrapping: false,
      isAuthenticated: true,
      accessToken: makeToken('user-9'),
      clearSession,
      resumeSession,
    });
    render(<AuthGuard><span>content</span></AuthGuard>);

    await act(async () => { window.dispatchEvent(new CustomEvent('riviamigo:auth-expired')); });

    expect(resumeSession).toHaveBeenCalledTimes(1);
    expect(mockClearQueryCache).toHaveBeenCalledWith('user-9');
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/login', search: { redirect: '/' } });
  });

  it('coalesces duplicate auth-expired events during recovery', async () => {
    let resolveRecovery!: (value: boolean) => void;
    const resumeSession = vi.fn().mockImplementation(() => new Promise<boolean>((resolve) => { resolveRecovery = resolve; }));
    const clearSession = vi.fn();
    setAuth({ isBootstrapping: false, isAuthenticated: true, accessToken: makeToken('user-10'), resumeSession, clearSession });
    render(<AuthGuard><span>content</span></AuthGuard>);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('riviamigo:auth-expired'));
      window.dispatchEvent(new CustomEvent('riviamigo:auth-expired'));
    });
    expect(resumeSession).toHaveBeenCalledTimes(1);

    await act(async () => { resolveRecovery(false); });
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it('does not redirect from an auth state transition while recovery is pending', async () => {
    let resolveRecovery!: (value: boolean) => void;
    const resumeSession = vi.fn().mockImplementation(() => new Promise<boolean>((resolve) => { resolveRecovery = resolve; }));
    const clearSession = vi.fn();
    setAuth({ isBootstrapping: false, isAuthenticated: true, accessToken: makeToken('user-11'), resumeSession, clearSession });
    const view = render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => { window.dispatchEvent(new CustomEvent('riviamigo:auth-expired')); });

    setAuth({ isAuthenticated: false, isBootstrapping: false });
    view.rerender(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {});
    expect(mockNavigate).not.toHaveBeenCalled();

    await act(async () => { resolveRecovery(true); });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(clearSession).not.toHaveBeenCalled();
  });

  it('does not call clearQueryCacheForUser if the user was never hydrated', async () => {
    setAuth({ isBootstrapping: true, isAuthenticated: false });
    render(<AuthGuard><span>content</span></AuthGuard>);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('riviamigo:auth-expired'));
    });

    expect(mockClearQueryCache).not.toHaveBeenCalled();
  });

  it('removes the auth-expired listener on unmount', async () => {
    const clearSession = vi.fn();
    setAuth({
      isBootstrapping: false,
      isAuthenticated: true,
      accessToken: makeToken('user-3'),
      clearSession,
    });
    const { unmount } = render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {});

    unmount();
    mockClearQueryCache.mockClear();
    mockNavigate.mockClear();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('riviamigo:auth-expired'));
    });

    expect(mockClearQueryCache).not.toHaveBeenCalled();
  });
});

describe('forceLoginRedirect', () => {
  it('falls back to a hard redirect when router navigation leaves the user off /login', () => {
    const navigate = vi.fn();
    const replace = vi.fn();
    const locationLike = { pathname: '/', search: '?tab=overview', hash: '#card', replace };
    const scheduleRedirect = (callback: () => void) => {
      callback();
      return 0;
    };

    forceLoginRedirect(navigate, locationLike, scheduleRedirect);

    expect(navigate).toHaveBeenCalledWith({ to: '/login', search: { redirect: '/?tab=overview#card' } });
    expect(replace).toHaveBeenCalledWith('/login?redirect=%2F%3Ftab%3Doverview%23card');
  });

  it('does not hard redirect when already on /login', () => {
    const navigate = vi.fn();
    const replace = vi.fn();
    const locationLike = { pathname: '/login', replace };
    const scheduleRedirect = (callback: () => void) => {
      callback();
      return 0;
    };

    forceLoginRedirect(navigate, locationLike, scheduleRedirect);

    expect(navigate).toHaveBeenCalledWith({ to: '/login' });
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('normalizeLoginRedirectTarget', () => {
  it('keeps relative in-app paths', () => {
    expect(normalizeLoginRedirectTarget('/charging?view=table#curve')).toBe('/charging?view=table#curve');
  });

  it('rejects external or protocol-relative redirects', () => {
    expect(normalizeLoginRedirectTarget('https://example.com')).toBeNull();
    expect(normalizeLoginRedirectTarget('//example.com')).toBeNull();
    expect(normalizeLoginRedirectTarget('charging')).toBeNull();
    expect(normalizeLoginRedirectTarget('/login?redirect=%2Fdashboard')).toBeNull();
  });
});

describe('AuthGuard offline browsing', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    mockHydrate.mockClear();
    mockClearQueryCache.mockClear();
    mockHasUsableCache.mockReset().mockReturnValue(false);
    mockProbeServer.mockReset().mockResolvedValue('unreachable');
    mockCacheExpiresAt.mockReset().mockImplementation(() => Date.now() + 60 * 60 * 1000);
    serverReachable = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('enters read-only offline browsing when the server is unreachable and saved data exists', async () => {
    const enterOffline = vi.fn((userId: string) => {
      setAuth({ isBootstrapping: false, offlineUserId: userId });
    });
    const clearSession = vi.fn();
    mockHasUsableCache.mockReturnValue(true);
    authState = {
      isAuthenticated: false,
      isBootstrapping: true,
      accessToken: null,
      userId: 'user-offline',
      resumeSession: vi.fn(),
      outcome: vi.fn().mockResolvedValue('unreachable'),
      enterOfflineSession: enterOffline,
      clearSession,
    };

    const view = render(<AuthGuard><span data-testid="protected">content</span></AuthGuard>);
    await act(async () => {});
    view.rerender(<AuthGuard><span data-testid="protected">content</span></AuthGuard>);
    await act(async () => {});

    expect(mockHasUsableCache).toHaveBeenCalledWith('user-offline');
    expect(enterOffline).toHaveBeenCalledWith('user-offline');
    expect(clearSession).not.toHaveBeenCalled();
    expect(mockHydrate).toHaveBeenCalledWith('user-offline');
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('protected')).toBeInTheDocument();
  });

  it('falls back to sign-in when the server is unreachable and nothing is saved', async () => {
    const enterOffline = vi.fn();
    const clearSession = vi.fn();
    authState = {
      isAuthenticated: false,
      isBootstrapping: true,
      accessToken: null,
      userId: 'user-empty',
      resumeSession: vi.fn(),
      outcome: vi.fn().mockResolvedValue('unreachable'),
      enterOfflineSession: enterOffline,
      clearSession,
    };

    render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {});

    expect(enterOffline).not.toHaveBeenCalled();
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it('never offers offline browsing when the server says there is no session', async () => {
    const enterOffline = vi.fn();
    const clearSession = vi.fn();
    mockHasUsableCache.mockReturnValue(true);
    authState = {
      isAuthenticated: false,
      isBootstrapping: true,
      accessToken: null,
      userId: 'user-signed-out',
      resumeSession: vi.fn(),
      outcome: vi.fn().mockResolvedValue('signed-out'),
      enterOfflineSession: enterOffline,
      clearSession,
    };

    render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {});

    expect(enterOffline).not.toHaveBeenCalled();
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it('resumes the real session once the server answers again', async () => {
    vi.useFakeTimers();
    const outcome = vi.fn().mockResolvedValue('resumed');
    authState = {
      isAuthenticated: false,
      isBootstrapping: false,
      accessToken: null,
      userId: 'user-back',
      offlineUserId: 'user-back',
      resumeSession: vi.fn(),
      outcome,
      clearSession: vi.fn(),
    };
    serverReachable = false;
    mockProbeServer.mockResolvedValue('reachable');

    render(<AuthGuard><span data-testid="protected">content</span></AuthGuard>);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(mockProbeServer).toHaveBeenCalled();
    expect(outcome).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('ends offline browsing at sign-in when the reconnected server has no session', async () => {
    vi.useFakeTimers();
    const clearSession = vi.fn();
    authState = {
      isAuthenticated: false,
      isBootstrapping: false,
      accessToken: null,
      userId: 'user-expired',
      offlineUserId: 'user-expired',
      resumeSession: vi.fn(),
      outcome: vi.fn().mockResolvedValue('signed-out'),
      clearSession,
    };
    serverReachable = false;
    mockProbeServer.mockResolvedValue('reachable');

    render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it('retries immediately when asked and keeps waiting while still unreachable', async () => {
    vi.useFakeTimers();
    const outcome = vi.fn();
    authState = {
      isAuthenticated: false,
      isBootstrapping: false,
      accessToken: null,
      userId: 'user-wait',
      offlineUserId: 'user-wait',
      resumeSession: vi.fn(),
      outcome,
      clearSession: vi.fn(),
    };
    serverReachable = false;

    render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {
      window.dispatchEvent(new Event(RETRY_CONNECTION_EVENT));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mockProbeServer).toHaveBeenCalledTimes(1);
    expect(outcome).not.toHaveBeenCalled();
  });

  it('ends offline browsing when the saved data reaches its 24-hour limit', async () => {
    vi.useFakeTimers();
    const clearSession = vi.fn();
    mockCacheExpiresAt.mockImplementation(() => Date.now() + 30_000);
    authState = {
      isAuthenticated: false,
      isBootstrapping: false,
      accessToken: null,
      userId: 'user-old',
      offlineUserId: 'user-old',
      resumeSession: vi.fn(),
      clearSession,
    };

    render(<AuthGuard><span>content</span></AuthGuard>);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000);
    });
    expect(clearSession).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(mockClearQueryCache).toHaveBeenCalledWith('user-old');
    expect(clearSession).toHaveBeenCalledTimes(1);
  });
});
