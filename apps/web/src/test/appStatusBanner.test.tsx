import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authState = vi.hoisted(() => ({ offlineUserId: null as string | null }));
const reachability = vi.hoisted(() => ({ reachable: true, gatewaySignInRequired: false }));
const swState = vi.hoisted(() => ({ updateReady: false, applyingUpdate: false }));
const applyUpdate = vi.hoisted(() => vi.fn());

vi.mock('@riviamigo/hooks', () => ({
  useAuth: (selector: (state: typeof authState) => unknown) => selector(authState),
  useServerReachability: (selector: (state: typeof reachability) => unknown) => selector(reachability),
}));
vi.mock('../pwa/serviceWorkerRegistration', () => ({
  useServiceWorkerState: () => swState,
  applyServiceWorkerUpdate: () => applyUpdate(),
}));
vi.mock('../components/layout/AuthGuard', () => ({
  RETRY_CONNECTION_EVENT: 'riviamigo:retry-connection',
}));

import { AppStatusBanner } from '../components/layout/AppStatusBanner';

describe('AppStatusBanner', () => {
  beforeEach(() => {
    authState.offlineUserId = null;
    reachability.reachable = true;
    reachability.gatewaySignInRequired = false;
    swState.updateReady = false;
    swState.applyingUpdate = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders nothing while online and current', () => {
    const { container } = render(<AppStatusBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('explains offline browsing and retries on demand', () => {
    authState.offlineUserId = 'user-1';
    const retry = vi.fn();
    window.addEventListener('riviamigo:retry-connection', retry);
    render(<AppStatusBanner />);

    expect(screen.getByRole('status')).toHaveTextContent('Can’t reach the Riviamigo server');
    expect(screen.getByRole('status')).toHaveTextContent('Showing data saved on this device');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /retry now/i }));
    });
    expect(retry).toHaveBeenCalledTimes(1);
    window.removeEventListener('riviamigo:retry-connection', retry);
  });

  it('says the device is offline when the browser has no network', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    render(<AppStatusBanner />);
    expect(screen.getByRole('status')).toHaveTextContent('You’re offline');
  });

  it('offers to reload into a waiting update', () => {
    swState.updateReady = true;
    render(<AppStatusBanner />);
    expect(screen.getByRole('status')).toHaveTextContent('A new version of Riviamigo is ready');
    fireEvent.click(screen.getByRole('button', { name: /reload/i }));
    expect(applyUpdate).toHaveBeenCalledTimes(1);
  });

  it('prioritises the offline notice over an update', () => {
    swState.updateReady = true;
    reachability.reachable = false;
    render(<AppStatusBanner />);
    expect(screen.queryByText('A new version of Riviamigo is ready')).not.toBeInTheDocument();
  });

  it('asks for a gateway sign-in ahead of other notices', () => {
    reachability.gatewaySignInRequired = true;
    reachability.reachable = false;
    swState.updateReady = true;
    render(<AppStatusBanner />);
    expect(screen.getByRole('status')).toHaveTextContent('Sign in again to reach Riviamigo');
    expect(screen.getByRole('button', { name: /reload/i })).toBeInTheDocument();
  });
});
