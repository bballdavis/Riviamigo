import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setUnitPreferences, type UnitPreferences } from '@riviamigo/ui/lib/utils';

const page = vi.hoisted(() => ({
  trip: {} as Record<string, unknown> | undefined,
  loading: false,
  role: 'owner',
  drivers: [] as Array<{ id: string; name: string | null; label: string }>,
  saveFailed: false,
  saving: false,
}));
const mockCorrect = vi.fn();
const mockReset = vi.fn();
const mockNavigate = vi.fn();

// The real picker and row: how they behave in the chips is what is tested here.
vi.mock('@riviamigo/ui/primitives', async () => ({
  ...(await import('../../test/mockPrimitives')),
  SelectPicker: (await import('../../../../../packages/ui/src/primitives/SelectPicker')).SelectPicker,
  ChipRow: (await import('../../../../../packages/ui/src/primitives/PageLayout')).ChipRow,
}));
vi.mock('@riviamigo/ui/hooks', () => ({ useDocumentTheme: () => false, useDocumentPalette: () => 'classic' }));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => mockNavigate,
  useParams: () => ({ tripId: 'trip-1' }),
}));
vi.mock('@riviamigo/ui/charts', () => ({
  DEFAULT_CURVE_SMOOTHING: 0.2,
  DEFAULT_CHART_TIME_FILTER: '15m',
  DEFAULT_SPRITE_TIME_FILTER: '24h',
  getChartColor: () => 'currentColor',
  CHART_COLORS: {},
  TripMapChart: () => null,
  RichTimeSeriesChart: () => null,
  SpeedHistogramChart: () => null,
}));
vi.mock('@riviamigo/hooks', () => ({
  useAuth: () => ({ accessToken: null }),
  useBasemapConfig: () => ({ data: undefined }),
  useUserPreferences: () => ({ data: undefined }),
  useResolvedVehicleSelection: () => ({
    authReady: true, effectiveVehicleId: 'vehicle-1', vehicleSelectionReady: true, vehicles: [{ id: 'vehicle-1', membership_role: page.role }],
  }),
  useVehicleDrivers: () => ({ data: page.drivers }),
  useCorrectTripDriveData: () => ({ isPending: page.saving, isError: page.saveFailed, mutate: mockCorrect, reset: mockReset }),
  useUpdateTripTagAssignments: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useTripTags: () => ({ data: [] }),
  useCreateTripTag: () => ({ mutateAsync: vi.fn() }),
  useTripDetailData: () => ({ data: page.trip ? { trip: page.trip } : undefined, isLoading: page.loading }),
}));
vi.mock('../../components/layout/AppLayout', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import { TripDetailContent } from '../trips.$tripId';

const imperial: UnitPreferences = {
  mode: 'imperial', distance_unit: 'miles', speed_unit: 'mph', temperature_unit: 'fahrenheit', pressure_unit: 'psi',
  altitude_unit: 'feet', place_radius_unit: 'feet', efficiency_display: 'distance_per_energy',
};
const metric: UnitPreferences = {
  ...imperial, mode: 'metric', distance_unit: 'kilometers', speed_unit: 'kmh', temperature_unit: 'celsius',
};
/** A trip from before the vehicle's own report was kept. */
const oldTrip = {
  id: 'trip-1', vehicle_id: 'vehicle-1', started_at: '2024-01-01T12:00:00Z', ended_at: '2024-01-01T13:00:00Z',
  distance_mi: 45, energy_used_kwh: 13.9, efficiency_wh_mi: 312.5, max_speed_mph: 75, soc_start: 81, soc_end: 70, duration_seconds: 3600,
};
const plan = {
  planned_at: '2024-01-01T12:00:00Z', start_soc: 81, arrival_soc: 69, energy_kwh: 15.1, distance_mi: 45, driven_mi: 45, used_kwh: 13.9, reached: true,
};
const reported = {
  driver_id: 'd1', driver_name: 'Alex', driver_source: 'vehicle', trailer_connected: false, trailer_source: 'vehicle',
  pack_temp_avg_c: 14, pack_temp_min_c: 8, pack_temp_max_c: 21,
  regen_limited_cold_seconds: 840, accel_limited_cold_seconds: 0, power_limited_cold_seconds: 20,
};
const drivers = [{ id: 'd1', name: 'Alex', label: 'Alex' }, { id: 'd2', name: null, label: 'Driver 2' }];

function show(overrides: Record<string, unknown> = {}) {
  page.trip = { ...oldTrip, ...overrides };
  return render(<TripDetailContent />);
}
const chips = () => screen.getAllByTestId('sensor-chip');
const titles = () => chips().map((chip) => chip.querySelector('p')?.textContent);
const chip = (title: string) => chips().find((candidate) => candidate.querySelector('p')?.textContent?.startsWith(title))!;
const mark = (title: string) => within(chip(title)).getByTestId('sensor-chip-mark');
function openMark(title: string) {
  fireEvent.click(mark(title));
  return screen.getByRole('tooltip');
}

beforeEach(() => {
  page.trip = undefined;
  page.loading = false;
  page.role = 'owner';
  page.drivers = drivers;
  page.saveFailed = false;
  page.saving = false;
  mockCorrect.mockClear();
  mockReset.mockClear();
  mockNavigate.mockClear();
  setUnitPreferences(imperial, { suppressEvent: true });
});

describe('Trip summary chips', () => {
  it('shows two rows of four when everything was reported', () => {
    show({ ...reported, plan });
    expect(titles()).toEqual(['Distance', 'Avg. Effic.', 'Avg. Speed', 'Duration', 'Driver', 'Battery', 'Energy Used', 'Battery TempBatt. Temp']);
    expect(chip('Battery')).toHaveTextContent('81% to 70%');
    expect(chip('Energy Used')).toHaveTextContent('13.9 kWh');
    expect(chip('Battery Temp')).toHaveTextContent('Limited');
    fireEvent.click(within(chip('Battery Temp')).getByRole('button', { name: 'About Battery Temp' }));
    const popup = screen.getByRole('tooltip');
    expect(popup).toHaveTextContent('Cells46 F to 70 F');
    expect(popup).toHaveTextContent('Regen limited14m');
    expect(popup).toHaveTextContent('Power limitedunder 1m');
    expect(popup).not.toHaveTextContent('Acceleration');
    expect(screen.queryByText('Planned vs Actual')).not.toBeInTheDocument();
  });

  it('keeps an old trip to six chips, none of them empty', () => {
    page.drivers = [];
    show();
    expect(titles()).toEqual(['Distance', 'Avg. Effic.', 'Avg. Speed', 'Duration', 'Battery', 'Energy Used']);
    for (const each of chips()) expect(each).not.toHaveTextContent('—');
    expect(screen.queryByTestId('sensor-chip-mark')).not.toBeInTheDocument();
  });

  it('moves the energy into the battery chip when the count would be odd', () => {
    show();
    expect(titles()).toEqual(['Distance', 'Avg. Effic.', 'Avg. Speed', 'Duration', 'Driver', 'Battery']);
    expect(chip('Driver')).toHaveTextContent('Set driver');
    // It says what it is, since the chip's title doesn't.
    expect(chip('Battery')).toHaveTextContent('Energy used 13.9 kWh');
    expect(within(chip('Battery')).getByTitle('Energy used')).toBeInTheDocument();
    fireEvent.click(within(chip('Battery')).getByRole('button', { name: 'About Battery' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('13.9 kWh used on this trip.');
  });

  it('adds the energy moved into the battery chip to what its plan icon says', () => {
    show({ driver_id: 'd1', driver_name: 'Alex', plan: { ...plan, reached: false } });
    expect(chips()).toHaveLength(6);
    const popup = openMark('Battery');
    expect(popup).toHaveTextContent('Energy used13.9 kWh');
    expect(popup).toHaveTextContent('ended somewhere other than the stop');
  });

  it('keeps the energy chip when it has a plan to show', () => {
    show({ ...reported, pack_temp_avg_c: null, regen_limited_cold_seconds: null, accel_limited_cold_seconds: null, power_limited_cold_seconds: null, plan });
    expect(chips()).toHaveLength(7);
    expect(mark('Energy Used')).toBeInTheDocument();
  });

  it('shows four chips that say they are loading without a trip', () => {
    page.loading = true;
    render(<TripDetailContent />);
    expect(titles()).toEqual(['Distance', 'Avg. Effic.', 'Avg. Speed', 'Duration']);
    fireEvent.click(within(chip('Distance')).getByRole('button', { name: 'About Distance' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('Still loading.');
    expect(screen.queryByRole('button', { name: /railer/ })).not.toBeInTheDocument();
  });

  it('notes a trailer on the efficiency chip', () => {
    show({ ...reported, trailer_connected: true });
    expect(chip('Avg. Effic.')).toHaveTextContent('With trailer');
    fireEvent.click(within(chip('Avg. Effic.')).getByRole('button', { name: 'About Avg. Effic.' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('left out of your average efficiency');
  });

  it('explains what the cold held back, and only that', () => {
    const open = (overrides: object) => {
      const { unmount } = show({ ...reported, ...overrides });
      fireEvent.click(within(chip('Battery Temp')).getByRole('button', { name: 'About Battery Temp' }));
      const text = screen.getByRole('tooltip').textContent!;
      unmount();
      return text;
    };
    const regenAndPower = open({});
    expect(regenAndPower).toContain("A cold battery can't take in or give out as much power");
    expect(regenAndPower).toContain('With less regen, it slows down less');
    expect(regenAndPower).toContain('With less power, it feels slower');
    expect(open({ regen_limited_cold_seconds: 0, accel_limited_cold_seconds: 60 })).toContain('With less acceleration and power, it feels slower');
    const none = open({ regen_limited_cold_seconds: 0, power_limited_cold_seconds: 0 });
    expect(none).toContain("The cold didn't limit anything.");
    expect(none).not.toContain('With less');
  });

  it('uses metric units throughout', () => {
    setUnitPreferences(metric, { suppressEvent: true });
    show({ ...reported, plan: { ...plan, distance_mi: 30 } });
    expect(chip('Distance')).toHaveTextContent('72.4 km');
    expect(chip('Avg. Effic.')).toHaveTextContent('km/kWh');
    expect(chip('Avg. Speed')).toHaveTextContent('Max 121');
    expect(chip('Battery Temp')).toHaveTextContent('14 C');
    expect(openMark('Distance')).toHaveTextContent('Planned48.3 kmActual72.4 kmDifference50% more');
  });
});

describe('The plan on the chips', () => {
  it('is green with its sign when the trip did better', () => {
    show({ ...reported, plan });
    expect(mark('Battery')).toHaveTextContent('+1 pt');
    expect(mark('Battery')).toHaveAttribute('data-tone', 'success');
    expect(mark('Battery')).toHaveAccessibleName('Battery: 1 point higher than planned, better');
    expect(mark('Energy Used')).toHaveTextContent('−8%');
    expect(mark('Energy Used')).toHaveClass('text-status-positive');
    expect(mark('Energy Used')).toHaveAccessibleName('Energy Used: 8% less than planned, better');
    // The distance came out as planned, so it says nothing, and the mark stands in for the "i".
    expect(within(chip('Distance')).queryByTestId('sensor-chip-mark')).not.toBeInTheDocument();
    expect(within(chip('Battery')).queryByTestId('info-mark')).not.toBeInTheDocument();
    expect(openMark('Energy Used')).toHaveTextContent('Planned as the trip started.Planned15.1 kWhActual13.9 kWhDifference8% less');
  });

  it('is red when the trip did worse, and grey for a different distance', () => {
    show({ ...reported, plan: { ...plan, arrival_soc: 75, used_kwh: 18.1, driven_mi: 54 } });
    expect(mark('Battery')).toHaveTextContent('−5 pt');
    expect(mark('Battery')).toHaveClass('text-status-danger');
    expect(mark('Battery')).toHaveAccessibleName('Battery: 5 points lower than planned, worse');
    expect(mark('Energy Used')).toHaveTextContent('+20%');
    expect(mark('Energy Used')).toHaveAttribute('data-tone', 'danger');
    expect(mark('Distance')).toHaveTextContent('+20%');
    expect(mark('Distance')).toHaveAttribute('data-tone', 'neutral');
    expect(mark('Distance')).toHaveAccessibleName('Distance: 20% more than planned');
  });

  it('is grey when it came out as planned', () => {
    show({ ...reported, plan: { ...plan, arrival_soc: 70, used_kwh: 15.1 } });
    expect(mark('Battery')).toHaveTextContent('0 pt');
    expect(mark('Battery')).toHaveAttribute('data-tone', 'neutral');
    expect(mark('Battery')).toHaveAccessibleName('Battery: as planned');
    expect(mark('Energy Used')).toHaveTextContent('0%');
  });

  it.each([0, -13])('leaves out energy the battery level could not measure (%s kWh)', (used_kwh) => {
    show({ ...reported, energy_used_kwh: null, plan: { ...plan, used_kwh } });
    expect(titles()).not.toContain('Energy Used');
    expect(chip('Battery')).not.toHaveTextContent('kWh');
    expect(mark('Battery')).toHaveTextContent('+1 pt');
  });

  it('does not compare that energy when the trip has its own figure', () => {
    show({ ...reported, plan: { ...plan, used_kwh: 0 } });
    expect(chip('Energy Used')).toHaveTextContent('13.9 kWh');
    expect(within(chip('Energy Used')).queryByTestId('sensor-chip-mark')).not.toBeInTheDocument();
  });

  it('says when the plan was made partway', () => {
    show({ ...reported, plan: { ...plan, planned_at: '2024-01-01T12:12:00Z' } });
    expect(openMark('Battery')).toHaveTextContent('Planned 12m into the trip, and counted from there.');
  });

  it('opens on keyboard focus', () => {
    show({ ...reported, plan });
    act(() => mark('Battery').focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('Difference1 point higher');
  });

  it.each([
    [false, 'planned stop not reached', 'ended somewhere other than the stop'],
    [null, 'not compared with the plan', "aren't enough readings to tell"],
  ])('shows one grey icon with the reason when reached is %s', (reached, words, reason) => {
    show({ ...reported, plan: { ...plan, reached } });
    expect(screen.getAllByTestId('sensor-chip-mark')).toHaveLength(1);
    expect(mark('Battery')).toHaveTextContent('');
    expect(mark('Battery')).toHaveAttribute('data-tone', 'neutral');
    expect(mark('Battery')).toHaveAccessibleName(`Battery: ${words}`);
    const popup = openMark('Battery');
    expect(popup).toHaveTextContent(reason);
    expect(popup).toHaveTextContent('Planned energy15.1 kWh');
    expect(popup).not.toHaveTextContent('Difference');
  });
});

describe('Correcting the driver and the trailer', () => {
  it('saves another driver, and goes back to the reported one', () => {
    show({ ...reported, driver_source: 'manual' });
    fireEvent.click(screen.getByRole('button', { name: 'Driver: Alex' }));
    fireEvent.click(screen.getByRole('option', { name: 'Driver 2' }));
    expect(mockCorrect).toHaveBeenLastCalledWith({ tripId: 'trip-1', driver: 'd2' });
    fireEvent.click(screen.getByRole('button', { name: 'Driver: Alex' }));
    fireEvent.click(screen.getByRole('option', { name: 'Not known' }));
    expect(mockCorrect).toHaveBeenLastCalledWith({ tripId: 'trip-1', driver: 'none' });
    fireEvent.click(screen.getByRole('button', { name: 'Driver: Alex' }));
    fireEvent.click(screen.getByRole('option', { name: 'Use what the vehicle reported' }));
    expect(mockCorrect).toHaveBeenLastCalledWith({ tripId: 'trip-1', driver: 'vehicle' });
  });

  it('goes to the driver names in Settings, and asks for one that is missing', () => {
    show({ ...reported, driver_id: 'd2', driver_name: 'Driver 2' });
    const add = screen.getByRole('button', { name: 'Add a name for this driver in Settings' });
    expect(add).toHaveTextContent('Add name');
    fireEvent.click(add);
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/settings', search: { edit: 'vehicle-1', focus: 'drivers' } });
  });

  it('saves the trailer from the flag', () => {
    show(reported);
    const flag = screen.getByRole('button', { name: 'No trailer' });
    expect(flag).toHaveAttribute('title', 'No trailer');
    expect(flag).not.toHaveClass('text-accent');
    fireEvent.click(flag);
    expect(screen.getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['Trailer connected', 'No trailer']);
    expect(screen.getByRole('menuitemradio', { name: 'No trailer' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(screen.getByRole('menuitemradio', { name: 'Trailer connected' })).toHaveFocus();
    fireEvent.click(document.activeElement!);
    expect(mockCorrect).toHaveBeenLastCalledWith({ tripId: 'trip-1', trailer: 'yes' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(flag).toHaveFocus();
  });

  it('saves nothing when the current value is picked again', () => {
    show(reported);
    fireEvent.click(screen.getByRole('button', { name: 'No trailer' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'No trailer' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Driver: Alex' }));
    fireEvent.click(screen.getByRole('option', { name: 'Alex' }));
    expect(mockCorrect).not.toHaveBeenCalled();
  });

  it.each([
    ['No trailer', 'menuitemradio', 'Trailer connected'],
    ['Driver: Alex', 'option', 'Driver 2'],
  ])('keeps the focus on "%s" while it saves, and stays shut', (name, role, choice) => {
    const { rerender } = show(reported);
    const trigger = screen.getByRole('button', { name });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole(role, { name: choice }));
    page.saving = true;
    rerender(<TripDetailContent />);
    expect(trigger).toHaveFocus();
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('says when the trailer was corrected by hand, and can undo it', () => {
    show({ ...reported, trailer_connected: true, trailer_source: 'manual' });
    const flag = screen.getByRole('button', { name: 'Trailer connected, corrected by hand' });
    expect(flag).toHaveClass('text-accent');
    fireEvent.click(flag);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Use what the vehicle reported' }));
    expect(mockCorrect).toHaveBeenLastCalledWith({ tripId: 'trip-1', trailer: 'vehicle' });
  });

  it('lets a trailer be marked on a trip with no report', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Trailer not reported' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('says when a change was not saved', () => {
    page.saveFailed = true;
    show(reported);
    // Each control says so beside itself; here both have failed.
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    for (const alert of alerts) expect(alert).toHaveTextContent('Couldn’t save the change. Try again.');
    expect(chip('Driver')).toContainElement(alerts[1]!);
  });

  it('puts the trailer message away on Escape, a press elsewhere, or a new try', () => {
    page.saveFailed = true;
    show(reported);
    fireEvent.pointerDown(screen.getAllByRole('alert')[0]!);
    expect(mockReset).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(mockReset).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(document.body);
    expect(mockReset).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'No trailer' }));
    expect(mockReset).toHaveBeenCalledTimes(3);
  });

  it('gives a viewer no controls, and the flag only with a trailer', () => {
    page.role = 'viewer';
    const { unmount } = show(reported);
    expect(chip('Driver')).toHaveTextContent('Alex');
    expect(screen.queryByRole('button', { name: /Driver|driver|railer/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /railer/ })).not.toBeInTheDocument();
    unmount();
    show({ trailer_connected: true, trailer_source: 'vehicle' });
    expect(screen.getByRole('img', { name: 'Trailer connected' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /railer/ })).not.toBeInTheDocument();
    expect(titles()).not.toContain('Driver');
  });
});
