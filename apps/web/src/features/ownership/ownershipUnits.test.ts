import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OwnershipMaintenanceItem, OwnershipSettings } from '@riviamigo/types';
import { setUnitPreferences, type UnitPreferences } from '@riviamigo/ui/lib/utils';
import { formToSettings, settingsToForm } from './OwnershipCostsFields';
import { describeInterval } from './maintenanceScheduleMath';
import { draftsToSchedule, toDraft, type ItemDraft } from './maintenanceScheduleDrafts';
import { formatWholeDistance, inputToMiles, milesToInput } from './ownershipUnits';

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
  mode: 'metric',
  distance_unit: 'kilometers',
  speed_unit: 'kmh',
  temperature_unit: 'celsius',
  pressure_unit: 'kpa',
  altitude_unit: 'meters',
  place_radius_unit: 'meters',
  efficiency_display: 'distance_per_energy',
};

const savedSettings = {
  purchase_price_usd: 84_000,
  purchase_date: '2024-01-01',
  purchase_odometer_mi: 1000,
  resale_value_usd: null,
  insurance_monthly_usd: null,
  tire_set_cost_usd: null,
  gas_price_usd_per_gallon: null,
  projection_years: null,
  comparisons: {},
} as unknown as OwnershipSettings;

const oilChange: OwnershipMaintenanceItem = {
  id: 'tire-rotation',
  label: 'Tire rotation',
  category: 'tires',
  interval_mi: 7500,
  interval_months: 12,
  cost_usd: 60,
} as OwnershipMaintenanceItem;

beforeEach(() => {
  window.localStorage.clear();
  setUnitPreferences(imperialPreferences, { suppressEvent: true });
});

afterEach(() => {
  window.localStorage.clear();
});

describe('ownership distances follow the unit preference', () => {
  it('shows stored miles in miles under imperial preferences', () => {
    expect(formatWholeDistance(1000)).toBe('1,000 mi');
    expect(milesToInput(1000)).toBe('1000');
  });

  it('shows stored miles in whole kilometers under metric preferences', () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    expect(formatWholeDistance(1000)).toBe('1,609 km');
    expect(milesToInput(1000)).toBe('1609');
    expect(inputToMiles(1609.344)).toBeCloseTo(1000, 6);
  });

  it('describes a maintenance interval in the distance unit', () => {
    expect(describeInterval(oilChange)).toBe('7,500 mi or 1 yr');
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    expect(describeInterval(oilChange)).toBe('12,070 km or 1 yr');
  });
});

describe('odometer at purchase round trip', () => {
  it('shows the stored odometer in kilometers and keeps stored miles on an unchanged save', () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    const form = settingsToForm(savedSettings);
    expect(form.purchaseOdometer).toBe('1609');

    const result = formToSettings(form, savedSettings, new Date('2026-12-01T12:00:00Z'));
    expect(result.errors).toEqual({});
    expect(result.settings?.purchase_odometer_mi).toBe(1000);
  });

  it('stores a typed kilometer odometer as miles', () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    const form = { ...settingsToForm(savedSettings), purchaseOdometer: '3219' };

    const result = formToSettings(form, savedSettings, new Date('2026-12-01T12:00:00Z'));
    expect(result.settings?.purchase_odometer_mi).toBeCloseTo(2000, 0);
  });
});

describe('maintenance interval drafts', () => {
  it('shows and stores an edited interval in the distance unit', () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    const draft = toDraft(oilChange);
    expect(draft.miles).toBe('12070');

    const unchanged = draftsToSchedule([draft], [oilChange]);
    expect(unchanged.schedule?.[0]?.interval_mi).toBe(7500);

    const edited: ItemDraft = { ...draft, miles: '10000' };
    const changed = draftsToSchedule([edited], [oilChange]);
    expect(changed.schedule?.[0]?.interval_mi).toBeCloseTo(6213.71, 1);
  });

  it('explains the limit in the distance unit', () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    const draft: ItemDraft = { ...toDraft(oilChange), miles: '100' };
    const result = draftsToSchedule([draft]);
    expect(result.schedule).toBeNull();
    expect(result.errors[0]?.miles).toBe('Enter 161 to 804,672 kilometers.');
  });
});
