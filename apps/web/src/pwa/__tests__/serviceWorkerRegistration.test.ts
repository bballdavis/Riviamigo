import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyServiceWorkerUpdate,
  registerServiceWorker,
  resetServiceWorkerStateForTests,
  useServiceWorkerState,
} from '../serviceWorkerRegistration';

class FakeWorker extends EventTarget {
  state: ServiceWorkerState = 'installed';
  postMessage = vi.fn();
}

function installContainer(options: { controlled: boolean; waiting?: FakeWorker }) {
  const container = new EventTarget() as EventTarget & Record<string, unknown>;
  container.controller = options.controlled ? {} : null;
  const registration = Object.assign(new EventTarget(), {
    waiting: options.waiting ?? null,
    installing: null,
    update: vi.fn().mockResolvedValue(undefined),
  });
  container.register = vi.fn().mockResolvedValue(registration);
  container.getRegistrations = vi.fn().mockResolvedValue([]);
  Object.defineProperty(navigator, 'serviceWorker', { value: container, configurable: true });
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  return container;
}

describe('service worker updates', () => {
  const reload = vi.fn();

  beforeEach(() => {
    reload.mockReset();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location);
    resetServiceWorkerStateForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetServiceWorkerStateForTests();
  });

  it('offers a waiting build and activates it only in the tab that asked', async () => {
    const waiting = new FakeWorker();
    const container = installContainer({ controlled: true, waiting });
    const { result } = renderHook(() => useServiceWorkerState());
    await act(async () => registerServiceWorker({ enabled: true }));
    expect(result.current.updateReady).toBe(true);

    act(() => applyServiceWorkerUpdate());
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'riviamigo:skip-waiting' });
    act(() => {
      container.dispatchEvent(new Event('controllerchange'));
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('keeps another tab working after an update elsewhere, and its Reload just reloads', async () => {
    const waiting = new FakeWorker();
    const container = installContainer({ controlled: true, waiting });
    const { result } = renderHook(() => useServiceWorkerState());
    await act(async () => registerServiceWorker({ enabled: true }));

    waiting.state = 'activated';
    act(() => {
      container.dispatchEvent(new Event('controllerchange'));
    });
    expect(reload).not.toHaveBeenCalled();
    expect(result.current.updateReady).toBe(true);

    act(() => applyServiceWorkerUpdate());
    expect(waiting.postMessage).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not announce an update when the first install claims the page', async () => {
    const container = installContainer({ controlled: false });
    const { result } = renderHook(() => useServiceWorkerState());
    await act(async () => registerServiceWorker({ enabled: true }));
    act(() => {
      container.dispatchEvent(new Event('controllerchange'));
    });
    expect(result.current.updateReady).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
