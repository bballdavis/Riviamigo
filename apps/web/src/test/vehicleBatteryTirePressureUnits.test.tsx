import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Vehicle } from '@riviamigo/types';
import { setUnitPreferences, type UnitPreferences } from '@riviamigo/ui/lib/utils';

const draft = vi.hoisted(() => ({
  save: null as null | (() => Promise<void>),
}));
const mutateAsync = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useQueryClient: () => ({}),
    useMutation: () => ({ mutateAsync, isPending: false }),
  };
});

vi.mock('@riviamigo/hooks', () => ({
  api: { updateVehicleSettings: vi.fn(), updateVehicleName: vi.fn() },
  invalidateVehicleCapacityData: vi.fn(),
  queryKeys: {},
}));

vi.mock('../features/settings/drafts/SettingsDraftProvider', () => ({
  useSettingsDraft: (_id: string, options: { save: () => Promise<void> }) => {
    draft.save = options.save;
  },
  useSettingsLeaveGuard: () => (action: () => void) => action(),
  useSettingsSaving: () => false,
}));

import { VehicleBatteryEditor } from '../features/settings/VehicleBatteryEditor';

const imperialPreferences: UnitPreferences = {
  mode: 'imperial',
  distance_unit: 'miles',
  speed_unit: 'mph',
  temperature_unit: 'fahrenheit',
  pressure_unit: 'psi',
  altitude_unit: 'feet',
  place_radius_unit: 'feet',
  efficiency_display: 'distance_per_energy',
};

const metricPreferences: UnitPreferences = {
  ...imperialPreferences,
  mode: 'metric',
  distance_unit: 'kilometers',
  speed_unit: 'kmh',
  temperature_unit: 'celsius',
  pressure_unit: 'kpa',
  altitude_unit: 'meters',
  place_radius_unit: 'meters',
};

const vehicle = {
  id: 'vehicle-1',
  display_name: 'My R2',
  model: 'R2',
  battery_capacity_kwh: 82,
  target_tire_pressure_psi: 40,
} as unknown as Vehicle;

function targetInput() {
  return screen.getByLabelText(/Target Tire Pressure/) as HTMLInputElement;
}

beforeEach(() => {
  window.localStorage.clear();
  mutateAsync.mockClear();
  draft.save = null;
});

afterEach(() => {
  window.localStorage.clear();
});

describe('target tire pressure input units', () => {
  it('shows the stored psi target in psi under imperial preferences', () => {
    setUnitPreferences(imperialPreferences, { suppressEvent: true });
    render(<VehicleBatteryEditor vehicle={vehicle} onDone={vi.fn()} />);
    expect(screen.getByLabelText('Target Tire Pressure')).toBeInTheDocument();
    expect(screen.getByText('psi')).toBeInTheDocument();
    expect(targetInput().value).toBe('40');
  });

  it('shows the target in kPa and saves an unchanged target without drift', async () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    render(<VehicleBatteryEditor vehicle={vehicle} onDone={vi.fn()} />);
    expect(targetInput().value).toBe('276');

    await act(async () => {
      await draft.save?.();
    });
    expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ targetTirePressurePsi: 40 }));
  });

  it('converts a typed kPa target back to psi on save', async () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    render(<VehicleBatteryEditor vehicle={vehicle} onDone={vi.fn()} />);

    fireEvent.change(targetInput(), { target: { value: '290' } });
    await act(async () => {
      await draft.save?.();
    });

    const call = mutateAsync.mock.calls[0] as unknown as [{ targetTirePressurePsi: number }];
    expect(call[0].targetTirePressurePsi).toBeCloseTo(290 / 6.894757293168361, 6);
  });

  it('explains the allowed range in the display unit', async () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    render(<VehicleBatteryEditor vehicle={vehicle} onDone={vi.fn()} />);

    fireEvent.change(targetInput(), { target: { value: '10' } });
    await expect(draft.save?.()).rejects.toThrow('Enter a target tire pressure between 138 and 551 kPa.');
    expect(mutateAsync).not.toHaveBeenCalled();
  });
});
