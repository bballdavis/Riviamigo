import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwnershipFuelPrices } from '@riviamigo/types';

const emitToast = vi.hoisted(() => vi.fn());
vi.mock('../components/feedback/toast', () => ({ emitToast }));

import { useFuelPriceRefreshToast } from '../features/ownership/useFuelPriceRefreshToast';

const fuel = (overrides: Partial<OwnershipFuelPrices>): OwnershipFuelPrices => ({
  connection_enabled: true,
  months: [],
  last_updated_at: '2026-12-07T17:35:11Z',
  refresh_failed: false,
  refresh_pending: false,
  ...overrides,
});

describe('useFuelPriceRefreshToast', () => {
  beforeEach(() => window.sessionStorage.clear());
  afterEach(() => emitToast.mockReset());

  it('says nothing while the refresh is running or after it worked', () => {
    const { rerender } = renderHook(({ value }) => useFuelPriceRefreshToast(value), {
      initialProps: { value: fuel({ refresh_pending: true }) },
    });
    rerender({ value: fuel({}) });
    expect(emitToast).not.toHaveBeenCalled();
  });

  it('warns once when the refresh failed, naming the stored copy', () => {
    const { rerender } = renderHook(({ value }) => useFuelPriceRefreshToast(value), {
      initialProps: { value: fuel({ refresh_pending: true }) },
    });
    rerender({ value: fuel({ refresh_failed: true }) });
    rerender({ value: fuel({ refresh_failed: true }) });

    expect(emitToast).toHaveBeenCalledTimes(1);
    expect(emitToast.mock.calls[0]?.[0]).toMatchObject({
      variant: 'warning',
      title: 'Fuel prices could not be updated',
    });
    expect(emitToast.mock.calls[0]?.[0].message).toContain('Showing prices last updated');
  });

  it('does not repeat the notice on another visit in the same session', () => {
    renderHook(() => useFuelPriceRefreshToast(fuel({ refresh_failed: true }))).unmount();
    renderHook(() => useFuelPriceRefreshToast(fuel({ refresh_failed: true })));
    expect(emitToast).toHaveBeenCalledTimes(1);
  });
});
