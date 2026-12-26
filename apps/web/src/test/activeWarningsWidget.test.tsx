import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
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

  const quiet = {
    brake_fluid_low: false, wiper_fluid_low: false, alarm_active: false, charger_derate_active: false,
    hv_thermal_event: 'off', service_mode: false, tire_pressure_status: 'normal',
  };

  it('says "All clear" only when every signal was reported', () => {
    show(quiet);
    expect(screen.getByText('All clear')).toBeInTheDocument();
    expect(screen.getByText('No active warnings')).toBeInTheDocument();
  });

  it('says what was checked when some signals are unknown', () => {
    show({ brake_fluid_low: false, tire_pressure_status: 'unknown' });
    expect(screen.queryByText('All clear')).not.toBeInTheDocument();
    expect(screen.getByText('No warnings in 1 of 7 checks')).toBeInTheDocument();
    expect(screen.getByText('Checked: brake fluid.')).toBeInTheDocument();
  });

  it.each(['off', 'undefined', 'none', 'idle'])('does not call thermal state "%s" active', (hv_thermal_event) => {
    show({ ...quiet, hv_thermal_event });
    expect(screen.queryByText('HV Thermal Event')).not.toBeInTheDocument();
  });

  it.each(['normal', 'OK', 'unknown', 'invalid_sensor'])('does not call tire status "%s" a warning', (tire_pressure_status) => {
    show({ ...quiet, tire_pressure_status });
    expect(screen.queryByText('Tire Pressure')).not.toBeInTheDocument();
  });

  it('does not count the tires as checked from one good reading, or a failed sensor', () => {
    const { tire_pressure_status: _word, ...others } = quiet;
    show({ ...others, tire_fl_psi: 48 });
    expect(screen.getByText('No warnings in 6 of 7 checks')).toBeInTheDocument();
    cleanup();
    show({ ...others, tire_fl_psi: 48, tire_fr_psi: 48, tire_rl_psi: 48, tire_rr_psi: 48, tire_rr_valid: false });
    expect(screen.queryByText('All clear')).not.toBeInTheDocument();
    cleanup();
    show({ ...others, tire_fl_psi: 48, tire_fr_psi: 48, tire_rl_psi: 48, tire_rr_psi: 48 });
    expect(screen.getByText('All clear')).toBeInTheDocument();
  });

  it('lists what is active', () => {
    show({ ...quiet, brake_fluid_low: true, hv_thermal_event: 'thermal_runaway', tire_pressure_status: 'low' });
    for (const label of ['Brake Fluid Low', 'HV Thermal Event', 'Tire Pressure']) expect(screen.getByText(label)).toBeInTheDocument();
  });
});
