import React from 'react';
import { renderHook as renderHookBase, act } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { VehicleStatus } from '@riviamigo/types';
import {
  notifyVehicleCredentialsRefreshed,
  useVehicleStatus,
  useCurrentVehicleStatus,
  useLiveStatusStore,
  useAuth,
  api,
} from '@riviamigo/hooks';

// ---------------------------------------------------------------------------
// Manual WebSocket mock — controls open/message/close from the test
// ---------------------------------------------------------------------------

class MockWS {
  static instances: MockWS[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  url: string;
  protocols: string[];
  readyState: number = 0; // CONNECTING
  sentMessages: string[] = [];

  onopen: ((ev: Event) => unknown) | null = null;
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  onclose: ((ev: CloseEvent) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = Array.isArray(protocols) ? protocols : protocols ? [protocols] : [];
    MockWS.instances.push(this);
  }

  // Called by hook cleanup — should silence handlers
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: '', wasClean: true } as CloseEvent);
  }

  // ---- test helpers ----

  _open() {
    this.readyState = 1; // OPEN
    this.onopen?.({} as Event);
  }

  send(data: string) {
    this.sentMessages.push(data);
  }

  _message(data: string) {
    this.onmessage?.({ data } as MessageEvent);
  }

  _close(code = 1006) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason: '', wasClean: code === 1000 } as CloseEvent);
  }

  _error() {
    this.onerror?.({} as Event);
    this._close(1006);
  }
}

const renderHook: typeof renderHookBase = (callback, options) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHookBase(callback, { wrapper: ({ children }) => React.createElement(QueryClientProvider, { client }, children), ...options });
};

function wsAt(index: number) {
  const ws = MockWS.instances[index];
  if (!ws) throw new Error(`Missing MockWS instance ${index}`);
  return ws;
}

function latestWs() {
  return wsAt(MockWS.instances.length - 1);
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('useVehicleStatus', () => {
  beforeEach(() => {
    MockWS.instances = [];
    vi.stubGlobal('WebSocket', MockWS);
    useLiveStatusStore.setState(useLiveStatusStore.getInitialState());
    useAuth.setState({ accessToken: 'tok', isAuthenticated: true, activeVehicleId: null, defaultVehicleId: null });
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // ---- connection setup ----

  // ---- locks across live frames and stored status ----

  const LOCK_START = Date.parse('2026-01-01T00:00:00.000Z');
  const allDoors = (locked: boolean) => ({
    door_front_left_locked: locked,
    door_front_right_locked: locked,
    door_rear_left_locked: locked,
    door_rear_right_locked: locked,
  });

  /** Both hooks on one page, with a server whose stored status the test sets. */
  function renderLiveAndStored(initial: Partial<VehicleStatus>, browserAheadMs = 0) {
    vi.setSystemTime(LOCK_START + browserAheadMs);
    useAuth.setState({ isBootstrapping: false });
    const at = (ms: number) => new Date(LOCK_START + ms).toISOString();
    const server = { status: { vehicle_id: 'vid-1', is_online: true, ...initial } as VehicleStatus, replyMs: 0 };
    // Like the real one, it reads the status first and answers later.
    const requests = vi.spyOn(api, 'vehicleStatus').mockImplementation(() => {
      const read = { ...server.status };
      return server.replyMs ? new Promise((resolve) => setTimeout(() => resolve(read), server.replyMs)) : Promise.resolve(read);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['vehicles', 'status', 'vid-1'], server.status);
    const { result } = renderHook(() => {
      useVehicleStatus('vid-1', 'tok');
      return useCurrentVehicleStatus('vid-1').data;
    }, { wrapper: ({ children }) => React.createElement(QueryClientProvider, { client }, children) });
    act(() => { latestWs()._open(); });
    return {
      at,
      server,
      requests,
      wait: (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }),
      current: () => result.current,
      frame: (ms: number, data: Partial<VehicleStatus>) =>
        act(() => { latestWs()._message(JSON.stringify({ type: 'telemetry', ts: at(ms), data })); }),
      refetch: () => act(async () => {
        void client.refetchQueries({ queryKey: ['vehicles', 'status', 'vid-1'] });
        await vi.advanceTimersByTimeAsync(0);
      }),
      reconnect: () => {
        act(() => { latestWs()._close(); });
        act(() => { vi.advanceTimersByTime(1_000); });
        act(() => { latestWs()._open(); });
      },
    };
  }

  it.each([2_000, 15_000])('never shows Locked again when the vehicle was unlocked while the socket was down (%i ms)', async (gap) => {
    const page = renderLiveAndStored({ ...allDoors(true), doors_locked: true, last_updated: new Date(LOCK_START).toISOString() });
    page.frame(100, { ...allDoors(true), closure_frunk_locked: true, tire_fl_psi: 36 });
    page.reconnect();
    act(() => { vi.advanceTimersByTime(gap - 1_000); });
    page.server.status = {
      ...page.server.status, ...allDoors(true), door_front_left_locked: false, closure_frunk_locked: false,
      doors_locked: false, last_updated: page.at(gap - 500),
    } as VehicleStatus;
    await page.refetch();
    expect(page.current()?.doors_locked).toBe(false);

    // Makes the retained live status the newest, though it says nothing of locks.
    page.frame(gap + 1_000, { cabin_temp_c: 21 });
    expect(page.current()).toMatchObject({
      door_front_left_locked: false,
      door_front_right_locked: true,
      closure_frunk_locked: false,
      doors_locked: false,
      // Other live fields stay.
      tire_fl_psi: 36,
      cabin_temp_c: 21,
    });

    // A live lock report settles it again, ahead of the older stored status.
    page.frame(gap + 2_000, allDoors(true));
    expect(page.current()?.doors_locked).toBe(true);
  });

  it('takes a stored lock read well after the last live report', async () => {
    const page = renderLiveAndStored({ ...allDoors(true), doors_locked: true, last_updated: new Date(LOCK_START).toISOString() });
    page.frame(100, { door_front_left_locked: false });
    expect(page.current()?.doors_locked).toBe(false);
    act(() => { vi.advanceTimersByTime(20_000); });
    page.server.status = { ...page.server.status, last_updated: page.at(19_000) };
    await page.refetch();
    expect(page.current()?.doors_locked).toBe(true);
  });

  it('keeps a live unlock over a stored response that may have been read before it', async () => {
    const page = renderLiveAndStored({ ...allDoors(true), doors_locked: true, last_updated: new Date(LOCK_START + 900).toISOString() });
    page.frame(500, { door_front_left_locked: false });
    act(() => { vi.advanceTimersByTime(300); });
    await page.refetch();
    expect(page.current()?.doors_locked).toBe(false);
  });

  const lockedAt = (ms: number) => ({ ...allDoors(true), doors_locked: true, last_updated: new Date(LOCK_START + ms).toISOString() });

  it('keeps a live unlock over a slow response that read the locks before it', async () => {
    const page = renderLiveAndStored(lockedAt(0));
    page.server.status = { ...page.server.status, last_updated: page.at(900) };
    page.server.replyMs = 25_000;
    await page.wait(1_000);
    await page.refetch();
    await page.wait(1_000);
    page.frame(500, { door_front_left_locked: false });
    await page.wait(24_500);
    expect(page.requests).toHaveBeenCalledTimes(1);
    expect(page.current()).toMatchObject({ door_front_left_locked: false, doors_locked: false });
  });

  it.each([[9_999, false], [10_000, true]])('believes a stored lock requested %i ms after a live unlock: %s', async (gap, locked) => {
    const page = renderLiveAndStored(lockedAt(0));
    page.frame(0, { door_front_left_locked: false });
    page.server.status = { ...page.server.status, last_updated: page.at(gap) };
    page.server.replyMs = 500;
    await page.wait(gap);
    await page.refetch();
    await page.wait(501);
    expect(page.current()?.doors_locked).toBe(locked);
  });

  it.each([[4_999, false], [5_000, true]])('believes a stored lock last updated at %i ms after a live unlock dated 5000 ms: %s', async (storedAt, locked) => {
    const page = renderLiveAndStored(lockedAt(0));
    await page.wait(5_000);
    page.frame(5_000, { door_front_left_locked: false });
    // The server has not stored that unlock yet if its status is older.
    page.server.status = { ...page.server.status, last_updated: page.at(storedAt) };
    await page.wait(20_000);
    await page.refetch();
    expect(page.current()?.doors_locked).toBe(locked);
  });

  describe.each([120_000, -120_000])('with the browser clock off by %i ms', (off) => {
    it('keeps a live unlock the server has not stored', async () => {
      const page = renderLiveAndStored(lockedAt(0), off);
      await page.wait(60_000);
      page.frame(60_000, { door_front_left_locked: false });
      page.server.status = { ...page.server.status, last_updated: page.at(59_000) };
      await page.wait(15_000);
      await page.refetch();
      expect(page.current()?.doors_locked).toBe(false);
    });

    it('follows newer stored locks both ways', async () => {
      const page = renderLiveAndStored(lockedAt(0), off);
      page.frame(100, allDoors(true));
      await page.wait(15_000);
      page.server.status = { ...page.server.status, door_front_left_locked: false, doors_locked: false, last_updated: page.at(14_000) };
      await page.refetch();
      page.frame(15_100, { cabin_temp_c: 21 });
      expect(page.current()?.doors_locked).toBe(false);
      page.frame(16_000, { door_front_left_locked: false });
      await page.wait(12_000);
      page.server.status = { ...page.server.status, ...allDoors(true), doors_locked: true, last_updated: page.at(26_000) };
      await page.refetch();
      expect(page.current()?.doors_locked).toBe(true);
    });
  });

  // ---- doors, windows, and other closures across live frames and stored status ----

  /** A stored status whose closures were last reported at the given time. */
  const storedClosures = (values: Record<string, boolean>, seenMs: number | null, updatedMs = seenMs ?? 0) => ({
    ...values,
    last_updated: new Date(LOCK_START + updatedMs).toISOString(),
    field_availability: Object.fromEntries(Object.keys(values).map((field) => [field, {
      ever_seen: seenMs !== null,
      last_seen_at: seenMs === null ? null : new Date(LOCK_START + seenMs).toISOString(),
      latest_event_at: null,
      availability: seenMs === null ? 'never_seen' : 'current',
      reason_code: null,
    }])),
  }) as Partial<VehicleStatus>;
  const CLOSURES = {
    door_front_left_closed: true,
    window_rr_closed: true,
    closure_frunk_closed: true,
    closure_liftgate_closed: true,
    closure_tailgate_closed: true,
    window_rear_closed: true,
  };
  const opened = Object.fromEntries(Object.keys(CLOSURES).map((field) => [field, false]));

  it.each([
    ['opened', CLOSURES, opened],
    ['closed', opened, CLOSURES],
  ])('shows closures %s while the socket was down, also after an unrelated frame', async (_what, before, after) => {
    const page = renderLiveAndStored(storedClosures(before, 0));
    page.frame(100, before);
    page.reconnect();
    page.server.status = { ...page.server.status, ...storedClosures(after, 1_500, 2_000) } as VehicleStatus;
    await page.wait(3_000);
    await page.refetch();
    expect(page.current()).toMatchObject(after);
    // Makes the retained live status the newest, though it says nothing of closures.
    page.frame(5_000, { cabin_temp_c: 21 });
    expect(page.current()).toMatchObject({ ...after, cabin_temp_c: 21 });
    // A newer live report settles it again.
    page.frame(6_000, before);
    expect(page.current()).toMatchObject(before);
  });

  it.each([[4_999, false], [5_000, false], [5_001, true]])('believes a stored closed window reported at %i ms over a live open one at 5000 ms: %s', async (seen, closed) => {
    const page = renderLiveAndStored(storedClosures({ window_fl_closed: true }, 0));
    await page.wait(5_000);
    page.frame(5_000, { window_fl_closed: false });
    page.server.status = { ...page.server.status, ...storedClosures({ window_fl_closed: true }, seen, 20_000) } as VehicleStatus;
    await page.wait(20_000);
    await page.refetch();
    expect(page.current()?.window_fl_closed).toBe(closed);
  });

  it('shows open while the order of the reports is unknown', async () => {
    const page = renderLiveAndStored(storedClosures({ window_fl_closed: true, window_fr_closed: false }, null));
    page.frame(5_000, { window_fl_closed: false, window_fr_closed: true });
    expect(page.current()).toMatchObject({ window_fl_closed: false, window_fr_closed: false });
  });

  it('shows open when the server moved past a live closed report and still says open', async () => {
    // An opening learned from a re-sent snapshot is stored without its own time.
    const page = renderLiveAndStored(storedClosures({ door_front_left_closed: true }, 0));
    page.frame(100, { door_front_left_closed: true });
    page.server.status = { ...page.server.status, ...storedClosures({ door_front_left_closed: false }, 0, 9_000) } as VehicleStatus;
    await page.wait(10_000);
    await page.refetch();
    expect(page.current()?.door_front_left_closed).toBe(false);
  });

  it.each([0, 120_000, -120_000])('shows a live closing at once, before the server stores it (browser clock off by %i ms)', async (off) => {
    const page = renderLiveAndStored(storedClosures({ door_front_left_closed: false }, 0), off);
    await page.wait(5_000);
    page.frame(4_000, { door_front_left_closed: false });
    page.frame(5_000, { door_front_left_closed: true });
    expect(page.current()?.door_front_left_closed).toBe(true);
    await page.refetch();
    expect(page.current()?.door_front_left_closed).toBe(true);
  });

  it('does not let a delayed frame undo a newer closure report', async () => {
    const page = renderLiveAndStored(storedClosures({ window_rl_closed: true, door_rear_left_closed: false }, 0));
    await page.wait(6_000);
    page.frame(5_000, { window_rl_closed: false, door_rear_left_closed: true });
    page.frame(3_000, { window_rl_closed: true, door_rear_left_closed: false, cabin_temp_c: 20 });
    expect(page.current()).toMatchObject({ window_rl_closed: false, door_rear_left_closed: true, cabin_temp_c: 20 });
  });

  it('does not let an impossible time hold off later reports', async () => {
    const page = renderLiveAndStored(storedClosures({ window_rl_closed: false }, 0));
    page.frame(86_400_000, { window_rl_closed: true });
    page.frame(1_000, { window_rl_closed: false });
    expect(page.current()?.window_rl_closed).toBe(false);
  });

  it('keeps the list of open closures and any movement in step with the settled readings', async () => {
    const page = renderLiveAndStored({ ...storedClosures({ closure_frunk_closed: true, window_fl_closed: true }, 0), open_closures: [] });
    page.frame(100, { closure_frunk_closed: true, closure_motion: { closure_frunk_closed: 'opening' } });
    page.frame(200, { window_fl_closed: false });
    expect(page.current()?.open_closures).toEqual(['Front left window']);
    page.server.status = {
      ...page.server.status, ...storedClosures({ closure_frunk_closed: false, window_fl_closed: true }, 9_000), open_closures: ['Frunk'],
    } as VehicleStatus;
    await page.wait(10_000);
    await page.refetch();
    expect(page.current()?.open_closures).toEqual(['Frunk']);
    expect(page.current()?.closure_motion?.closure_frunk_closed).toBeUndefined();
  });

  it('forgets a movement when the connection drops, since its end can be missed', async () => {
    const page = renderLiveAndStored(storedClosures({ closure_frunk_closed: false }, 100));
    page.frame(100, { closure_frunk_closed: false, closure_motion: { closure_frunk_closed: 'opening' } });
    expect(page.current()?.closure_motion?.closure_frunk_closed).toBe('opening');
    act(() => useLiveStatusStore.getState().setConnected('vid-1', false));
    expect(page.current()?.closure_motion?.closure_frunk_closed).toBeUndefined();
    expect(page.current()?.closure_frunk_closed).toBe(false);
  });

  it('dates a reading by the live report the stored history does not have yet', async () => {
    const page = renderLiveAndStored(storedClosures({ window_fl_closed: true }, 0));
    page.frame(5_000, { window_fl_closed: false });
    expect(page.current()?.field_availability?.window_fl_closed?.last_seen_at).toBe(page.at(5_000));
  });

  it('never settles one vehicle\'s closures with another\'s reports', async () => {
    const page = renderLiveAndStored(storedClosures({ window_fl_closed: true }, 0));
    act(() => useLiveStatusStore.getState().setStatus('vid-2', { vehicle_id: 'vid-2', window_fl_closed: false, last_updated: page.at(5_000) }));
    page.frame(100, { cabin_temp_c: 21 });
    expect(page.current()?.window_fl_closed).toBe(true);
  });

  it('fetches the stored status once when the socket comes back', async () => {
    const page = renderLiveAndStored(lockedAt(0));
    await page.wait(0);
    expect(page.requests).not.toHaveBeenCalled();
    page.frame(100, allDoors(true));
    page.server.status = {
      ...page.server.status, door_front_left_locked: false, doors_locked: false, last_updated: page.at(500),
    };
    page.reconnect();
    await page.wait(1);
    expect(page.requests).toHaveBeenCalledTimes(1);
    expect(page.current()?.doors_locked).toBe(false);
  });

  it('spaces out those fetches when the socket keeps dropping', async () => {
    const page = renderLiveAndStored(lockedAt(0));
    for (let drop = 0; drop < 8; drop += 1) {
      page.reconnect();
      await page.wait(1);
    }
    expect(page.requests).toHaveBeenCalledTimes(1);
    // The last reconnect still gets its own.
    await page.wait(10_000);
    expect(page.requests).toHaveBeenCalledTimes(2);
    await page.wait(8_000);
    expect(page.requests).toHaveBeenCalledTimes(2);
  });

  it('never shows one vehicle the stored status of another', async () => {
    useAuth.setState({ isBootstrapping: false });
    vi.setSystemTime(LOCK_START);
    const status = (id: string, locked: boolean) => ({ vehicle_id: id, is_online: true, ...allDoors(locked), doors_locked: locked, last_updated: new Date(LOCK_START).toISOString() }) as VehicleStatus;
    vi.spyOn(api, 'vehicleStatus').mockImplementation((id) => new Promise((resolve) => setTimeout(() => resolve(status(id, id === 'vid-1')), 500)));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const { result, rerender } = renderHook(({ id }) => useCurrentVehicleStatus(id).data, {
      initialProps: { id: 'vid-1' },
      wrapper: ({ children }) => React.createElement(QueryClientProvider, { client }, children),
    });
    await wait(501);
    expect(result.current?.doors_locked).toBe(true);

    rerender({ id: 'vid-2' });
    expect(result.current).toBeNull();
    // One live door does not borrow the other three.
    act(() => useLiveStatusStore.getState().setStatus('vid-2', { vehicle_id: 'vid-2', door_front_right_locked: true, last_updated: new Date().toISOString() }));
    expect(result.current?.door_front_right_locked).toBe(true);
    expect(result.current?.door_front_left_locked).toBeUndefined();
    expect(result.current?.doors_locked).toBeUndefined();
    await wait(501);
    expect(result.current).toMatchObject({ vehicle_id: 'vid-2', doors_locked: false });

    // Back to a vehicle already loaded, and through its refetch, without a gap.
    rerender({ id: 'vid-1' });
    expect(result.current?.doors_locked).toBe(true);
    act(() => { void client.refetchQueries({ queryKey: ['vehicles', 'status', 'vid-1'] }); });
    expect(result.current?.doors_locked).toBe(true);
    await wait(501);
    expect(result.current?.doors_locked).toBe(true);
  });

  it('does not move the live time back for a delayed frame', () => {
    const page = renderLiveAndStored({ ...allDoors(true), doors_locked: true, battery_level: 70, last_updated: new Date(LOCK_START + 5_000).toISOString() });
    act(() => { vi.advanceTimersByTime(12_000); });
    page.frame(10_000, { door_front_left_locked: false, battery_level: 69 });
    // Older than the stored status; the server took its stale lock out.
    page.frame(1_000, { gear_status: 'park' });
    expect(page.current()).toMatchObject({ last_updated: page.at(10_000), battery_level: 69, gear_status: 'park', doors_locked: false });

    // An impossible time does not pin it either.
    page.frame(86_400_000, { battery_level: 68 });
    page.frame(12_000, { battery_level: 67 });
    expect(page.current()?.last_updated).toBe(page.at(12_000));
  });

  it('does not connect when vehicleId is null', () => {
    renderHook(() => useVehicleStatus(null, 'tok'));
    expect(MockWS.instances).toHaveLength(0);
  });

  it('does not connect when accessToken is null', () => {
    renderHook(() => useVehicleStatus('vid-1', null));
    expect(MockWS.instances).toHaveLength(0);
  });

  it('returns idle state when not connected', () => {
    const { result } = renderHook(() => useVehicleStatus(null, null));
    expect(result.current.connectionState).toBe('idle');
    expect(result.current.connected).toBe(false);
    expect(result.current.status).toBeNull();
  });

  it('opens WS with correct URL and JWT subprotocol', () => {
    renderHook(() => useVehicleStatus('vid-abc', 'my-jwt'));
    expect(MockWS.instances).toHaveLength(1);
    const ws = wsAt(0);
    expect(ws.url).toContain('/v1/vehicles/live?vehicle_id=vid-abc');
    expect(ws.protocols).toContain('bearer');
    expect(ws.protocols).toContain('bearer.my-jwt');
  });

  it('waits for a server frame before reporting the transport online', () => {
    const { result } = renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => {
      wsAt(0)._open();
    });
    expect(result.current.connectionState).toBe('connecting');
    expect(result.current.connected).toBe(false);

    act(() => wsAt(0)._message(JSON.stringify({ type: 'keepalive' })));
    expect(result.current.connectionState).toBe('online');
    expect(result.current.connected).toBe(true);
  });

  it('sends a probe on open and accepts a keepalive response', () => {
    const { result } = renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => wsAt(0)._open());

    expect(wsAt(0).sentMessages).toContain(JSON.stringify({ type: 'probe' }));
    expect(result.current.connected).toBe(false);

    act(() => wsAt(0)._message(JSON.stringify({ type: 'keepalive' })));

    expect(result.current.connectionState).toBe('online');
    expect(result.current.connected).toBe(true);
  });

  // ---- message handling ----

  it('updates store status on message', () => {
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => {
      wsAt(0)._open();
      wsAt(0)._message(
        JSON.stringify({ type: 'status', ts: '2026-01-01T00:00:00Z', data: { battery_level: 80 } })
      );
    });
    const status = useLiveStatusStore.getState().status['vid-1'];
    expect(status).toMatchObject({
      vehicle_id: 'vid-1',
      is_online: true,
      last_updated: '2026-01-01T00:00:00Z',
      battery_level: 80,
    });
  });

  it('logs a structured warning and does not update state for non-JSON messages', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => {
      wsAt(0)._open();
      wsAt(0)._message('not-json');
    });
    expect(result.current.status).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[riviamigo][WARN] websocket: live.websocket_message_invalid'),
      expect.objectContaining({
        event: 'live.websocket_message_invalid',
        area: 'websocket',
        operation: 'message-parse',
        error: expect.objectContaining({ name: 'SyntaxError' }),
      }),
    );
    warn.mockRestore();
  });

  // ---- null / partial message robustness ----

  it('does not overwrite a good value when a later partial update sends null for that field', () => {
    // Simulates the server alternating between two partial update streams,
    // where each stream sends null for the fields it doesn't own.
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => {
      wsAt(0)._open();
      // First message establishes battery_level and tire pressure.
      wsAt(0)._message(
        JSON.stringify({
          type: 'telemetry',
          ts: '2026-01-01T00:00:00Z',
          data: { battery_level: 80, tire_fl_psi: 36.5 },
        })
      );
      // Second message is from a different field group; it sends null for battery_level
      // because it doesn't know the value — should NOT overwrite the 80 we just stored.
      wsAt(0)._message(
        JSON.stringify({
          type: 'telemetry',
          ts: '2026-01-01T00:00:01Z',
          data: { cabin_temp_c: 22.0, battery_level: null, tire_fl_psi: null },
        })
      );
    });
    const status = useLiveStatusStore.getState().status['vid-1'];
    expect(status?.battery_level).toBe(80);
    expect(status?.tire_fl_psi).toBe(36.5);
    expect(status?.cabin_temp_c).toBe(22.0);
  });

  it('accumulates fields from sequential partial updates without losing any', () => {
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => {
      wsAt(0)._open();
      wsAt(0)._message(
        JSON.stringify({
          ts: '2026-01-01T00:00:00Z',
          data: { battery_level: 75, range_miles: 200 },
        })
      );
      wsAt(0)._message(JSON.stringify({ ts: '2026-01-01T00:00:01Z', data: { speed_mph: 60 } }));
      wsAt(0)._message(
        JSON.stringify({ ts: '2026-01-01T00:00:02Z', data: { cabin_temp_c: 21.5 } })
      );
    });
    const status = useLiveStatusStore.getState().status['vid-1'];
    expect(status?.battery_level).toBe(75);
    expect(status?.range_miles).toBe(200);
    expect(status?.speed_mph).toBe(60);
    expect(status?.cabin_temp_c).toBe(21.5);
  });

  it('applies a full status snapshot as-is, including null fields', () => {
    // Full snapshots (with vehicle_id at the top level) are authoritative —
    // nulls in them mean the field is genuinely unknown right now.
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => {
      wsAt(0)._open();
      // Seed with good data from a partial update.
      wsAt(0)._message(
        JSON.stringify({
          ts: '2026-01-01T00:00:00Z',
          data: { battery_level: 80, cabin_temp_c: 22.0 },
        })
      );
      // Full snapshot with null cabin_temp_c — should overwrite.
      wsAt(0)._message(
        JSON.stringify({
          vehicle_id: 'vid-1',
          is_online: true,
          battery_level: 79,
          cabin_temp_c: null,
          last_updated: '2026-01-01T00:00:01Z',
        })
      );
    });
    const status = useLiveStatusStore.getState().status['vid-1'];
    expect(status?.battery_level).toBe(79);
    expect(status?.cabin_temp_c).toBeNull();
  });

  it('ignores heartbeat / control frames that have no data or vehicle_id', () => {
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => {
      wsAt(0)._open();
      // Seed with known good status.
      wsAt(0)._message(JSON.stringify({ ts: '2026-01-01T00:00:00Z', data: { battery_level: 80 } }));
      // Heartbeat — should not touch the store at all.
      wsAt(0)._message(JSON.stringify({ type: 'ping' }));
      wsAt(0)._message(JSON.stringify({ type: 'keepalive', ts: '2026-01-01T00:00:01Z' }));
    });
    const status = useLiveStatusStore.getState().status['vid-1'];
    expect(status?.battery_level).toBe(80);
  });

  it('replaces an open socket after 90 seconds without a server frame', async () => {
    const { result } = renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => {
      wsAt(0)._open();
      wsAt(0)._message(JSON.stringify({ type: 'keepalive' }));
    });

    await act(async () => {
      vi.advanceTimersByTime(90_000);
    });

    expect(result.current.connectionState).toBe('connecting');
    expect(result.current.connected).toBe(false);
    expect(MockWS.instances).toHaveLength(1);

    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(MockWS.instances).toHaveLength(2);
  });

  it('probes a healthy socket when the page regains focus', () => {
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => {
      wsAt(0)._open();
      wsAt(0)._message(JSON.stringify({ type: 'keepalive' }));
    });

    const probesBeforeFocus = wsAt(0).sentMessages.filter(
      (message) => message === JSON.stringify({ type: 'probe' })
    ).length;
    act(() => window.dispatchEvent(new Event('focus')));
    const probesAfterFocus = wsAt(0).sentMessages.filter(
      (message) => message === JSON.stringify({ type: 'probe' })
    ).length;

    expect(probesAfterFocus).toBe(probesBeforeFocus + 1);
  });

  it('pauses reconnect attempts while offline and reconnects on the online event', () => {
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => {
      wsAt(0)._open();
      wsAt(0)._message(JSON.stringify({ type: 'keepalive' }));
    });

    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
    act(() => window.dispatchEvent(new Event('offline')));

    expect(useLiveStatusStore.getState().connected['vid-1']).toBe(false);
    expect(MockWS.instances).toHaveLength(1);

    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    act(() => window.dispatchEvent(new Event('online')));

    expect(MockWS.instances).toHaveLength(2);
  });

  it('resolves range_miles from distance_to_empty_mi alias in partial updates', () => {
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => {
      wsAt(0)._open();
      wsAt(0)._message(
        JSON.stringify({
          ts: '2026-01-01T00:00:00Z',
          data: { battery_level: 78, distance_to_empty_mi: 205 },
        })
      );
    });
    const status = useLiveStatusStore.getState().status['vid-1'];
    expect(status?.range_miles).toBe(205);
  });

  // ---- reconnect & backoff ----

  it('reconnects after close with initial 1 s delay', async () => {
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => wsAt(0)._open());

    act(() => wsAt(0)._close());
    expect(MockWS.instances).toHaveLength(1); // no immediate reconnect

    await act(async () => {
      vi.advanceTimersByTime(999);
    });
    expect(MockWS.instances).toHaveLength(1); // still waiting

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(MockWS.instances).toHaveLength(2); // reconnected
  });

  it('doubles the backoff on each failed attempt', async () => {
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => wsAt(0)._open());

    // Attempt 1 → fires after 1000 ms, next delay will be 2000 ms
    act(() => wsAt(0)._close());
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(MockWS.instances).toHaveLength(2);

    // Attempt 2 → fires after 2000 ms
    act(() => wsAt(1)._close());
    await act(async () => {
      vi.advanceTimersByTime(1999);
    });
    expect(MockWS.instances).toHaveLength(2); // still waiting

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(MockWS.instances).toHaveLength(3);
  });

  it('grows backoff up to the 5th attempt (32 s)', async () => {
    // Sequence: 1s → 2s → 4s → 8s → 16s; 5th timer fires at 32s
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    const delays = [1000, 2000, 4000, 8000, 16000];
    for (let i = 0; i < 5; i++) {
      act(() => wsAt(i)._close());
      // Advance to just before the next reconnect fires to confirm it hasn't happened yet
      await act(async () => {
        vi.advanceTimersByTime(delays[i]! - 1);
      });
      expect(MockWS.instances).toHaveLength(i + 1);
      // Now fire it
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      expect(MockWS.instances).toHaveLength(i + 2);
    }
  });

  it('sets connectionState to "failed" after MAX_RECONNECT_ATTEMPTS (5) but keeps retrying', async () => {
    const { result } = renderHook(() => useVehicleStatus('vid-1', 'tok'));
    // 5 reconnects exhaust the limit; 6th close sets "failed"
    for (let i = 0; i <= 5; i++) {
      act(() => wsAt(i)._close());
      if (i < 5) {
        await act(async () => {
          vi.advanceTimersByTime(60_000);
        });
      }
    }
    expect(result.current.connectionState).toBe('failed');

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(MockWS.instances).toHaveLength(7);
  });

  it('resets reconnect counter and backoff on successful open', async () => {
    const { result } = renderHook(() => useVehicleStatus('vid-1', 'tok'));

    // Burn 3 attempts
    for (let i = 0; i < 3; i++) {
      act(() => wsAt(i)._close());
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
    }

    // Fourth WS opens cleanly → resets counter
    act(() => {
      wsAt(3)._open();
      wsAt(3)._message(JSON.stringify({ type: 'keepalive' }));
    });
    expect(result.current.connectionState).toBe('online');

    // Close again — should restart from attempt 1, not hit "failed" immediately
    act(() => wsAt(3)._close());
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current.connectionState).toBe('connecting');
    expect(MockWS.instances).toHaveLength(5);
  });

  it('resets reconnect counter when the access token changes after failure', async () => {
    const { result, rerender } = renderHook(({ token }) => useVehicleStatus('vid-1', token), {
      initialProps: { token: 'expired-token' },
    });

    for (let i = 0; i <= 5; i++) {
      act(() => wsAt(i)._close());
      if (i < 5) {
        await act(async () => {
          vi.advanceTimersByTime(60_000);
        });
      }
    }
    expect(result.current.connectionState).toBe('failed');

    rerender({ token: 'fresh-token' });
    expect(latestWs().protocols).toContain('bearer.fresh-token');

    act(() => latestWs()._close());
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    expect(result.current.connectionState).toBe('connecting');
    expect(latestWs().protocols).toContain('bearer.fresh-token');
  });

  it('reconnects the active live socket after that vehicle refreshes Rivian credentials', async () => {
    renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => wsAt(0)._open());

    act(() => notifyVehicleCredentialsRefreshed('another-vehicle'));
    expect(MockWS.instances).toHaveLength(1);

    act(() => notifyVehicleCredentialsRefreshed('vid-1'));
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    expect(MockWS.instances).toHaveLength(2);
  });

  it('clears removed-vehicle data and selection without reconnecting on 4403', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['vehicles'], [{ id: 'vid-1' }, { id: 'vid-2' }]);
    client.setQueryData(['vehicles', 'status', 'vid-1'], { battery_level: 80 });
    client.setQueryData(['trips', 'detail', 'trip-1', 'vid-1'], { id: 'trip-1' });
    client.setQueryData(['metrics', 'vid-1', 'battery_level'], [80]);
    client.setQueryData(['metrics', 'vid-2', 'battery_level'], [70]);
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    useAuth.setState({ activeVehicleId: 'vid-1', defaultVehicleId: 'vid-1' });
    const { result } = renderHook(() => useVehicleStatus('vid-1', 'tok'), {
      wrapper: ({ children }) => React.createElement(QueryClientProvider, { client }, children),
    });
    act(() => {
      wsAt(0)._open();
      wsAt(0)._message(JSON.stringify({ type: 'status', data: { battery_level: 80 } }));
      wsAt(0)._close(4403);
    });
    await act(async () => { vi.advanceTimersByTime(120_000); });
    expect(MockWS.instances).toHaveLength(1);
    expect(result.current.connectionState).toBe('idle');
    expect(useLiveStatusStore.getState().status['vid-1']).toBeUndefined();
    expect(useAuth.getState().activeVehicleId).toBeNull();
    expect(useAuth.getState().defaultVehicleId).toBeNull();
    expect(client.getQueryData(['vehicles', 'status', 'vid-1'])).toBeUndefined();
    expect(client.getQueryData(['trips', 'detail', 'trip-1', 'vid-1'])).toBeUndefined();
    expect(client.getQueryData(['metrics', 'vid-1', 'battery_level'])).toBeUndefined();
    expect(client.getQueryData(['metrics', 'vid-2', 'battery_level'])).toEqual([70]);
    expect(client.getQueryData(['vehicles'])).toEqual([{ id: 'vid-2' }]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['vehicles'] });
    expect(useAuth.getState().isAuthenticated).toBe(true);
  });

  it('retries renewal after transient 4401 failure, then clears a rejected session', async () => {
    const refresh = vi.spyOn(api, 'refresh')
      .mockRejectedValueOnce({ status: 0, code: 'NETWORK_ERROR' })
      .mockRejectedValueOnce({ status: 401 });
    const { result } = renderHook(() => useVehicleStatus('vid-1', 'tok'));
    await act(async () => { wsAt(0)._close(4401); });
    expect(result.current.connectionState).toBe('failed');
    expect(useAuth.getState().isAuthenticated).toBe(true);
    expect(MockWS.instances).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(1_000); });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(useAuth.getState().isAuthenticated).toBe(false);
    await act(async () => { vi.advanceTimersByTime(120_000); });
    expect(MockWS.instances).toHaveLength(1);
  });

  it('does not reconnect with an expired JWT while renewal is pending', async () => {
    vi.spyOn(api, 'refresh').mockImplementation(() => new Promise(() => {}));
    renderHook(() => useVehicleStatus('vid-1', 'expired-token'));
    await act(async () => { wsAt(0)._close(4401); });
    await act(async () => { vi.advanceTimersByTime(120_000); });
    act(() => window.dispatchEvent(new Event('focus')));
    act(() => notifyVehicleCredentialsRefreshed('vid-1'));
    expect(MockWS.instances).toHaveLength(1);
    expect(useAuth.getState().isAuthenticated).toBe(true);
  });

  it('cancels a pending renewal retry on unmount', async () => {
    const refresh = vi.spyOn(api, 'refresh').mockRejectedValue({ status: 0 });
    const { unmount } = renderHook(() => useVehicleStatus('vid-1', 'tok'));
    await act(async () => { wsAt(0)._close(4401); });
    unmount();
    await act(async () => { vi.advanceTimersByTime(120_000); });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(MockWS.instances).toHaveLength(1);
  });

  // ---- cleanup ----

  it('closes the socket and stops reconnecting on unmount', () => {
    const { unmount } = renderHook(() => useVehicleStatus('vid-1', 'tok'));
    const ws = wsAt(0);
    act(() => ws._open());

    unmount();

    // After unmount, handlers are nulled — even if the server fires onclose, no reconnect
    act(() => {
      // Simulate a server-side close arriving after we've already unmounted
      if (ws.onclose) ws.onclose({ code: 1001 } as CloseEvent);
    });
    vi.runAllTimers();
    expect(MockWS.instances).toHaveLength(1);
  });

  it('cancels a pending reconnect timer on unmount', async () => {
    const { unmount } = renderHook(() => useVehicleStatus('vid-1', 'tok'));
    act(() => wsAt(0)._close());
    // Reconnect is scheduled but not fired yet
    unmount();
    await act(async () => {
      vi.runAllTimers();
    });
    expect(MockWS.instances).toHaveLength(1); // no reconnect happened
  });
});

// ---------------------------------------------------------------------------
// useCurrentVehicleStatus — data precedence & REST isolation
// ---------------------------------------------------------------------------

function makeWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
}

function seedStore(vehicleId: string, partial: Partial<VehicleStatus>) {
  useLiveStatusStore.getState().setStatus(vehicleId, partial);
}

describe('useCurrentVehicleStatus', () => {
  beforeEach(() => {
    useLiveStatusStore.setState(useLiveStatusStore.getInitialState());
  });

  it('merges REST status with liveStatus and lets liveStatus win per field', () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    queryClient.setQueryData(['vehicles', 'status', 'vid-1'], {
      vehicle_id: 'vid-1',
      is_online: true,
      battery_level: 72,
      battery_capacity_kwh: 135,
      tire_fl_psi: 34.2,
      last_updated: '2026-01-01T00:00:00Z',
    } satisfies Partial<VehicleStatus>);
    const queryWrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: queryClient }, children);

    seedStore('vid-1', {
      vehicle_id: 'vid-1',
      is_online: true,
      battery_level: 88,
      last_updated: '2026-01-01T00:00:00Z',
    });
    const { result } = renderHook(() => useCurrentVehicleStatus('vid-1'), {
      wrapper: queryWrapper,
    });

    expect(result.current.data?.battery_level).toBe(88);
    expect(result.current.data?.battery_capacity_kwh).toBe(135);
    expect(result.current.data?.tire_fl_psi).toBe(34.2);
  });

  it('lets fresher stored status win over older live status without blanking good fields', () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    queryClient.setQueryData(['vehicles', 'status', 'vid-1'], {
      vehicle_id: 'vid-1',
      is_online: true,
      battery_level: 72,
      range_miles: 221,
      battery_capacity_kwh: null,
      last_updated: '2026-01-01T00:05:00Z',
    } satisfies Partial<VehicleStatus>);
    const queryWrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: queryClient }, children);

    seedStore('vid-1', {
      vehicle_id: 'vid-1',
      is_online: true,
      battery_level: 88,
      range_miles: 140,
      battery_capacity_kwh: 135,
      last_updated: '2026-01-01T00:00:00Z',
    });
    const { result } = renderHook(() => useCurrentVehicleStatus('vid-1'), {
      wrapper: queryWrapper,
    });

    expect(result.current.data?.battery_level).toBe(72);
    expect(result.current.data?.range_miles).toBe(221);
    expect(result.current.data?.battery_capacity_kwh).toBe(135);
  });

  it('keeps the combined door lock in step with live door reports', () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const queryWrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: queryClient }, children);
    const doors = (locked: boolean) => ({
      door_front_left_locked: locked,
      door_front_right_locked: locked,
      door_rear_left_locked: locked,
      door_rear_right_locked: locked,
    });
    const live = (ts: string, patch: Partial<VehicleStatus>) =>
      act(() => useLiveStatusStore.getState().setStatus('vid-1', { vehicle_id: 'vid-1', last_updated: ts, ...patch }));
    queryClient.setQueryData(['vehicles', 'status', 'vid-1'], {
      vehicle_id: 'vid-1',
      is_online: true,
      ...doors(true),
      doors_locked: true,
      last_updated: '2026-01-01T00:00:00.000Z',
    } satisfies Partial<VehicleStatus>);
    const { result } = renderHook(() => useCurrentVehicleStatus('vid-1'), { wrapper: queryWrapper });
    expect(result.current.data?.doors_locked).toBe(true);

    // Park says nothing about locks.
    live('2026-01-01T00:00:01.250Z', { gear_status: 'park' });
    expect(result.current.data?.doors_locked).toBe(true);

    // Live frames carry the doors, not the server's combined value.
    live('2026-01-01T00:00:01.200Z', { door_front_left_locked: false });
    expect(result.current.data?.door_front_left_locked).toBe(false);
    expect(result.current.data?.doors_locked).toBe(false);

    // The other three doors do not confirm the one that was unlocked.
    live('2026-01-01T00:00:02.000Z', {
      door_front_right_locked: true,
      door_rear_left_locked: true,
      door_rear_right_locked: true,
    });
    expect(result.current.data?.doors_locked).toBe(false);

    // Four fresh reports do.
    live('2026-01-01T00:00:03.000Z', doors(true));
    expect(result.current.data?.doors_locked).toBe(true);
  });

  it('does NOT write REST query data back into the Zustand store', async () => {
    // Regression test for the root cause of sensor dropouts.
    // Previously a useEffect called setStatus(vehicleId, apiData) on every
    // React Query refetch, merging REST-snapshot nulls over live WS values.
    // That effect is removed; the store should never be touched by REST.
    seedStore('vid-1', {
      vehicle_id: 'vid-1',
      is_online: true,
      battery_level: 95,
      tire_fl_psi: 36.5,
      last_updated: '2026-01-01T00:00:00Z',
    });

    const { result } = renderHook(() => useCurrentVehicleStatus('vid-1'), {
      wrapper: makeWrapper(),
    });
    await act(async () => {});

    const storeAfter = useLiveStatusStore.getState().status['vid-1'];
    expect(storeAfter?.battery_level).toBe(95);
    expect(storeAfter?.tire_fl_psi).toBe(36.5);
    expect(result.current.data?.battery_level).toBe(95);
  });

  it('returns liveStatus alone when REST status has not loaded yet', () => {
    seedStore('vid-1', {
      vehicle_id: 'vid-1',
      is_online: true,
      battery_level: 77,
      last_updated: '2026-01-01T00:00:00Z',
    });
    const { result } = renderHook(() => useCurrentVehicleStatus('vid-1'), {
      wrapper: makeWrapper(),
    });
    expect(result.current.data?.battery_level).toBe(77);
  });

  it('returns null data when vehicleId is null', () => {
    const { result } = renderHook(() => useCurrentVehicleStatus(null), { wrapper: makeWrapper() });
    expect(result.current.data).toBeNull();
  });
});
