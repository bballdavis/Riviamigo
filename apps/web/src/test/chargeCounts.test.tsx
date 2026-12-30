import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardRenderer, type DashboardConfig, type WidgetCtx } from '@riviamigo/dashboards';
import { setUnitSystem } from '@riviamigo/ui/lib/utils';

/** Every card that counts charges says which sessions count (issue #351). */

const data = vi.hoisted(() => ({ charging: {} as Record<string, unknown> }));

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/hooks')>();
  return {
    ...actual,
    useChargingSummary: () => ({ data: data.charging, isLoading: false }),
    useBatteryHealth: () => ({ data: { charge_count: 10, charging_cycles: 2 }, isLoading: false, isFetching: false }),
    useCurrentVehicleStatus: () => ({ data: undefined, isLoading: false }),
    useMetricBatch: () => ({ data: undefined, isFetching: false }),
    useEfficiencySummary: () => ({ data: undefined, isFetching: false }),
  };
});

const COUNTS = 'Counts charging sessions that added energy to the battery. Sessions that added none are left out, but still appear in the Charging Sessions table.';
const CTX: WidgetCtx = {
  vehicleId: 'vehicle-1',
  timeframe: { kind: 'preset', preset: '30d' },
  from: '2026-11-25T00:00:00Z',
  to: '2026-12-25T23:59:59Z',
};

function show(componentType: 'sensor' | 'charging' | 'battery', definitionId: string, options: Record<string, unknown> = {}) {
  const config: DashboardConfig = {
    schemaVersion: 2, id: 'counts', slug: 'counts', name: 'Counts', isDefault: false, isLocked: false, ownerId: null, controls: { dateRange: true },
    widgets: [{ id: definitionId, componentType, definitionId, options, layout: { x: 0, y: 0, w: 3, h: 2 } }],
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DashboardRenderer config={config} ctx={CTX} />
    </QueryClientProvider>,
  );
}

function popup() {
  fireEvent.pointerEnter(document.querySelector<HTMLElement>('[data-info-popup]')!, { pointerType: 'mouse' });
  return screen.getByRole('tooltip');
}

beforeEach(() => {
  setUnitSystem('imperial');
  data.charging = { session_count: 10, total_energy_kwh: 200, charging_cycles: 1 };
});

describe('what counts as a charge', () => {
  it.each([
    ['sensor', 'charge_count'],
    ['sensor', 'charging_sessions_summary'],
    ['sensor', 'charging_cycles_summary'],
    ['sensor', 'charging_sessions'],
    ['battery', 'charge_count'],
    ['charging', 'sessions'],
  ] as const)('is said by the %s %s card', (componentType, definitionId) => {
    show(componentType, definitionId);
    expect(popup()).toHaveTextContent(COUNTS);
  });

  it('comes before the cycles explanation a card stored when it was added', () => {
    const stored = "One cycle is one full battery's worth of energy. For example, four charges of 25% each make one cycle. The total includes every charge Riviamigo has recorded in the date range shown on the page.";
    show('sensor', 'charging_cycles_summary', { helpText: stored });
    expect(popup()).toHaveTextContent(`${COUNTS} ${stored}`);
  });

  it.each(['sensor', 'charging'] as const)('gives the %s Avg / Session card no average when nothing counts', (componentType) => {
    data.charging = { session_count: 0, total_energy_kwh: 0.005 };
    show(componentType, componentType === 'sensor' ? 'charging_avg_session' : 'avg_session');
    expect(popup()).toHaveTextContent('There are no charging sessions that added energy in the selected date range.');
    expect(document.body).not.toHaveTextContent('Infinity');
  });
});
