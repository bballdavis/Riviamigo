import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Vehicle, VehicleDriver } from '@riviamigo/types';
import { setUnitPreferences, type UnitPreferences } from '@riviamigo/ui/lib/utils';

const draft = vi.hoisted(() => ({
  save: null as null | (() => Promise<void>),
}));
const mutateAsync = vi.hoisted(() => vi.fn(async () => undefined));
const mocks = vi.hoisted(() => ({ drivers: [] as VehicleDriver[] }));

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
  useVehicleDrivers: () => ({ data: mocks.drivers }),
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

describe('VehicleBatteryEditor driver names', () => {
  const driver = (id: string, name: string | null, label: string): VehicleDriver => ({
    id, name, label, last_seen_at: '2026-12-01T12:00:00Z', trip_count: 3,
  });

  afterEach(() => { mocks.drivers = []; });

  it('has no driver fields until the vehicle has reported one', () => {
    render(<VehicleBatteryEditor vehicle={vehicle} onDone={vi.fn()} />);
    expect(screen.queryByText('Drivers')).not.toBeInTheDocument();
  });

  it('saves only the names that changed', async () => {
    mocks.drivers = [driver('d1', 'Alex', 'Alex'), driver('d2', null, 'Driver 2')];
    render(<VehicleBatteryEditor vehicle={vehicle} onDone={vi.fn()} />);
    expect(screen.getByLabelText('Name for Alex')).toHaveValue('Alex');
    fireEvent.change(screen.getByLabelText('Name for Driver 2'), { target: { value: ' Sam ' } });
    await act(async () => {
      await draft.save?.();
    });
    const renames = mutateAsync.mock.calls.filter((call) => 'driverId' in (call as unknown as [object])[0]);
    expect(renames).toEqual([[{ driverId: 'd2', name: 'Sam' }]]);
  });

  it('keeps the saved names when another field was edited before the drivers loaded', async () => {
    const { rerender } = render(<VehicleBatteryEditor vehicle={vehicle} onDone={vi.fn()} />);
    fireEvent.change(targetInput(), { target: { value: '42' } });
    mocks.drivers = [driver('d1', 'Alex', 'Alex')];
    rerender(<VehicleBatteryEditor vehicle={vehicle} onDone={vi.fn()} />);
    expect(screen.getByLabelText('Name for Alex')).toHaveValue('Alex');
    await act(async () => {
      await draft.save?.();
    });
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ targetTirePressurePsi: 42 }));
  });

  it('puts the driver names in view once they load, and not the tire pressure', () => {
    const { rerender } = render(<VehicleBatteryEditor vehicle={vehicle} onDone={vi.fn()} reveal="drivers" />);
    expect(document.querySelector('[data-settings-highlight]')).toBeNull();
    mocks.drivers = [driver('d1', 'Alex', 'Alex'), driver('d2', null, 'Driver 2')];
    rerender(<VehicleBatteryEditor vehicle={vehicle} onDone={vi.fn()} reveal="drivers" />);
    expect(screen.getByLabelText('Name for Alex')).toHaveFocus();
    expect(document.querySelector('[data-settings-highlight]')).toContainElement(screen.getByLabelText('Name for Driver 2'));
    expect(targetInput().closest('[data-settings-highlight]')).toBeNull();
  });

  it('clears a name when its field is emptied', async () => {
    mocks.drivers = [driver('d1', 'Alex', 'Alex')];
    render(<VehicleBatteryEditor vehicle={vehicle} onDone={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Name for Alex'), { target: { value: '' } });
    await act(async () => {
      await draft.save?.();
    });
    expect(mutateAsync).toHaveBeenCalledWith({ driverId: 'd1', name: '' });
  });
});
