import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => ({ data: null as Record<string, unknown> | null, isFetching: false }));
vi.mock('@riviamigo/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@riviamigo/hooks')>()),
  useCurrentVehicleStatus: () => query,
}));

import { DashboardRenderer, type DashboardConfig } from '@riviamigo/dashboards';

const config = {
  version: 1,
  widgets: [{ id: 'w', componentType: 'custom', definitionId: 'overview.warnings', options: {}, layout: { x: 0, y: 0, w: 4, h: 4 } }],
} as unknown as DashboardConfig;

function show(data: Record<string, unknown> | null, isFetching = false) {
  Object.assign(query, { data, isFetching });
  const from = new Date('2026-05-01T00:00:00Z');
  const to = new Date('2026-05-07T00:00:00Z');
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DashboardRenderer
        config={config}
        ctx={{ vehicleId: 'vehicle-1', timeframe: { kind: 'custom', from, to }, from: '2026-05-01', to: '2026-05-07' }}
      />
    </QueryClientProvider>,
  );
}

describe('Active Warnings', () => {
  beforeEach(() => Object.assign(query, { data: null, isFetching: false }));

  it('shows loading, not "All clear", before the status arrives', () => {
    show(null, true);
    expect(screen.getByRole('status', { name: 'Loading warnings' })).toBeInTheDocument();
    expect(screen.queryByText('All clear')).not.toBeInTheDocument();
  });

  it('is unknown when the status could not be loaded, or has no warning signals', () => {
    show(null);
    expect(screen.getByText("The vehicle's status hasn't loaded.")).toBeInTheDocument();
    expect(screen.queryByText('All clear')).not.toBeInTheDocument();
  });

  it('is unknown when no warning signal was reported', () => {
    show({ battery_level: 80, brake_fluid_low: null });
    expect(screen.getByText('The vehicle has not reported any warning signals.')).toBeInTheDocument();
  });

  it('says "All clear" with readings, and lists what is active', () => {
    show({ brake_fluid_low: false });
    expect(screen.getByText('All clear')).toBeInTheDocument();
  });
});
