import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const overviewMocks = vi.hoisted(() => ({
  model: 'R1T' as 'R1T' | 'R1S' | 'R2',
  chargerState: 'Disconnected' as 'Disconnected' | 'Standby' | 'Connected' | 'Charging' | 'Done',
  batteryLevel: 64,
  hasApiArtwork: true,
  isDemo: false,
  extra: {} as Record<string, unknown>,
}));

const overheadImageFixtures = {
  all: [
    { placement: 'overhead', design: 'light', size: 'large', resolution: '@3x', url: '/rivian/overhead-light.webp' },
    { placement: 'overhead', design: 'dark', size: 'large', resolution: '@3x', url: '/rivian/overhead-dark.webp' },
  ],
  overhead: {
    light: '/rivian/overhead-light.webp',
    dark: '/rivian/overhead-dark.webp',
  },
};

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/hooks')>();
  return {
    ...actual,
    useUpdateOverviewView: () => ({ mutate: vi.fn() }),
    useUpdateOverviewMapExpanded: () => ({ mutate: vi.fn() }),
    useAuth: () => ({ defaultVehicleId: 'vehicle-1' }),
    useResolvedVehicleSelection: () => ({
      authReady: true,
      effectiveVehicleId: 'vehicle-1',
      vehicleSelectionReady: true,
      vehicles: [{ id: 'vehicle-1', model: overviewMocks.model, images: overviewMocks.hasApiArtwork ? overheadImageFixtures : undefined }],
    }),
    useCurrentVehicleStatus: () => ({
      data: {
        vehicle_id: 'vehicle-1',
        battery_level: overviewMocks.batteryLevel,
        range_miles: 188,
        battery_limit: 80,
        power_state: 'ready',
        charger_state: overviewMocks.chargerState,
        charger_status:
          overviewMocks.chargerState === 'Charging'
            ? 'chrgr_sts_connected_charging'
            : overviewMocks.chargerState === 'Connected' || overviewMocks.chargerState === 'Done'
              ? 'chrgr_sts_connected_no_chrg'
              : 'chrgr_sts_not_connected',
        time_to_end_of_charge_min: overviewMocks.chargerState === 'Charging' ? 95 : null,
        speed_mph: 0,
        latitude: null,
        longitude: null,
        is_online: true,
        last_updated: '2026-05-12T12:00:00Z',
        tire_rl_psi: 31,
        tire_fl_psi: 32,
        tire_rr_psi: 33,
        tire_fr_psi: 34,
        door_rear_left_locked: true,
        door_front_left_locked: true,
        door_rear_right_locked: true,
        door_front_right_locked: true,
        closure_tailgate_locked: true,
        closure_liftgate_locked: true,
        closure_frunk_locked: true,
        closure_frunk_closed: false,
        closure_liftgate_closed: true,
        tonneau_locked: true,
        side_bin_left_locked: false,
        side_bin_right_locked: true,
        side_bin_left_closed: true,
        side_bin_right_closed: false,
        ...overviewMocks.extra,
      },
    }),
    useVehicles: () => ({ data: [{ id: 'vehicle-1', model: overviewMocks.model, images: overviewMocks.hasApiArtwork ? overheadImageFixtures : undefined, is_demo: overviewMocks.isDemo, target_tire_pressure_psi: 48 }] }),
  };
});

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useQuery: () => ({ data: undefined, isLoading: false, isFetching: false }),
    useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  };
});

import { DashboardRenderer } from '@riviamigo/dashboards';
import type { DashboardConfig } from '@riviamigo/dashboards';

const config: DashboardConfig = {
  schemaVersion: 2,
  id: 'overview-anchor-test',
  slug: 'overview-anchor-test',
  name: 'Overview Anchor Test',
  isDefault: false,
  isLocked: false,
  ownerId: null,
  controls: { dateRange: true },
  widgets: [
    {
      id: 'overview-vehicle',
      componentType: 'custom',
      definitionId: 'overview.vehicle',
      title: 'Vehicle Overview',
      options: {},
      layout: { x: 0, y: 0, w: 12, h: 7 },
    },
  ],
};

const expectedAnchors = {
  R1T: {
    tires: {
      rl: 'left-[27%] top-[0%]',
      fl: 'left-[82%] top-[0%]',
      rr: 'left-[27%] top-[102%]',
      fr: 'left-[82%] top-[102%]',
    },
    locks: {
      rl: 'left-[43%] top-[-0%]',
      fl: 'left-[60%] top-[-0%]',
      rr: 'left-[43%] top-[102%]',
      fr: 'left-[60%] top-[102%]',
      rearGate: '4%',
      frunk: '102%',
      sideBinLeft: 'left-[36%] top-[24%]',
      sideBinRight: 'left-[36%] top-[76%]',
    },
  },
  R2: {
    tires: {
      rl: 'left-[27%] top-[0%]',
      fl: 'left-[82%] top-[0%]',
      rr: 'left-[27%] top-[102%]',
      fr: 'left-[82%] top-[102%]',
    },
    locks: {
      rl: 'left-[43%] top-[-0%]',
      fl: 'left-[60%] top-[-0%]',
      rr: 'left-[43%] top-[102%]',
      fr: 'left-[60%] top-[102%]',
      // Real R2 artwork has more canvas behind the rear gate.
      rearGate: '8.8%',
      frunk: '102%',
    },
  },
} as const;

function renderOverviewForModel(model: 'R1T' | 'R1S' | 'R2') {
  overviewMocks.model = model;
  render(
    <DashboardRenderer
      config={config}
      ctx={{ vehicleId: 'vehicle-1', from: '2026-05-01', to: '2026-05-12' }}
    />
  );
}

const pill = (door: string) => screen.getByRole('button', { name: new RegExp(`^${door}: door`) });
const half = (door: string, which: 'lock' | 'window') => pill(door).querySelector(`[data-half="${which}"]`)!;

describe('overview vehicle anchors', () => {
  beforeEach(() => {
    overviewMocks.model = 'R1T';
    overviewMocks.chargerState = 'Disconnected';
    overviewMocks.batteryLevel = 64;
    overviewMocks.hasApiArtwork = true;
    overviewMocks.isDemo = false;
    overviewMocks.extra = {};
  });

  it.each([
    ['R1T'],
    ['R2'],
  ] as const)('keeps tire and lock overlays aligned for %s', (model) => {
    renderOverviewForModel(model);

    const anchors = expectedAnchors[model];

    expect(screen.getByText('31 psi').parentElement?.parentElement).toHaveClass(anchors.tires.rl);
    expect(screen.getByText('32 psi').parentElement?.parentElement).toHaveClass(anchors.tires.fl);
    expect(screen.getByText('33 psi').parentElement?.parentElement).toHaveClass(anchors.tires.rr);
    expect(screen.getByText('34 psi').parentElement?.parentElement).toHaveClass(anchors.tires.fr);
    expect(screen.getByText('31 psi')).toHaveClass('border-status-danger/70');
    expect(screen.getByText('32 psi')).toHaveClass('border-status-danger/70');
    expect(screen.getByText('33 psi')).toHaveClass('border-status-danger/70');
    expect(screen.getByText('34 psi')).toHaveClass('border-status-danger/70');
    expect(screen.getByTestId('overview-vehicle-art-frame')).toHaveStyle({ containerType: 'inline-size' });
    for (const label of screen.getAllByTestId('overview-tire-label')) {
      expect(label).toHaveClass('whitespace-nowrap');
      expect(label).toHaveStyle({
        fontSize: 'clamp(0.5625rem, 2.125cqw, 0.6875rem)',
        paddingInline: 'clamp(0.25rem, 1.54cqw, 0.5rem)',
      });
    }
    expect(screen.queryByText('To Limit')).not.toBeInTheDocument();

    expect(pill('Rear left').parentElement).toHaveClass(anchors.locks.rl);
    expect(pill('Front left').parentElement).toHaveClass(anchors.locks.fl);
    expect(pill('Rear right').parentElement).toHaveClass(anchors.locks.rr);
    expect(pill('Front right').parentElement).toHaveClass(anchors.locks.fr);
    // The two end badges read their position from the frame, which also centers the unit by them.
    const frame = screen.getByTestId('overview-vehicle-art-frame');
    expect(frame.style.getPropertyValue('--overview-rear-badge-x')).toBe(anchors.locks.rearGate);
    expect(frame.style.getPropertyValue('--overview-front-badge-x')).toBe(anchors.locks.frunk);
    const rearGateTitle = model === 'R1T' ? 'Tailgate lock' : 'Liftgate: closed';
    expect((model === 'R1T' ? screen.getByTitle(rearGateTitle) : screen.getByLabelText(rearGateTitle).closest('[class*="left-["]'))).toHaveClass('left-[var(--overview-rear-badge-x)]', 'top-1/2');
    expect(screen.getByLabelText('Frunk: open').closest('[class*="left-["]')).toHaveClass('left-[var(--overview-front-badge-x)]', 'top-1/2');
    expect(screen.queryByTitle('Tonneau lock')).not.toBeInTheDocument();
    expect(half('Rear left', 'lock')).toHaveClass('text-status-positive');
    expect(half('Front left', 'lock')).toHaveClass('text-status-positive');
    expect(half('Rear right', 'lock')).toHaveClass('text-status-positive');
    expect(half('Front right', 'lock')).toHaveClass('text-status-positive');

    if (model === 'R1T') {
      expect(screen.getByTitle('Left side bin cover: closed')).toHaveClass('left-[36%]', 'top-[24%]', 'text-status-positive');
      expect(screen.getByTitle('Right side bin cover: open')).toHaveClass('left-[36%]', 'top-[76%]', 'text-accent');
    } else {
      expect(screen.queryByTitle('Left side bin cover: closed')).not.toBeInTheDocument();
      expect(screen.queryByTitle('Right side bin cover: open')).not.toBeInTheDocument();
    }
  });

  it('shows a pill per door with its lock and window, whatever they are', () => {
    overviewMocks.extra = {
      window_fl_closed: false, window_rl_closed: true, door_front_right_locked: false, window_fr_closed: false,
      door_rear_right_locked: null, door_front_left_closed: true,
    };
    renderOverviewForModel('R1S');
    expect(screen.getAllByTestId('overview-door-pill')).toHaveLength(4);
    expect(pill('Front left')).toHaveAccessibleName('Front left: door closed, lock locked, window open');
    expect(half('Front left', 'lock')).toHaveClass('text-status-positive');
    expect(half('Front left', 'window')).toHaveClass('text-accent');
    expect(half('Front left', 'window').querySelector('svg')).toHaveAttribute('data-window', 'open');
    expect(half('Rear left', 'window')).toHaveClass('text-status-positive');
    expect(half('Rear left', 'window').querySelector('svg')).toHaveAttribute('data-window', 'closed');
    expect(half('Front right', 'lock')).toHaveClass('text-accent');
    // Nothing reported for either half: gray, not closed.
    expect(half('Rear right', 'lock')).toHaveClass('text-fg-tertiary');
    expect(half('Rear right', 'window')).toHaveClass('text-fg-tertiary');

    fireEvent.pointerEnter(pill('Front left').parentElement!, { pointerType: 'mouse' });
    const popup = screen.getByRole('tooltip');
    expect(popup).toHaveTextContent('Front leftDoorClosedLockLockedWindowOpen');
    expect(popup).toHaveTextContent('Rivian reports a vented window as \u201copen\u201d.');
    fireEvent.pointerEnter(pill('Rear right').parentElement!, { pointerType: 'mouse' });
    expect(screen.getByRole('tooltip')).toHaveTextContent('No report from your Rivian yet.');
  });

  it.each([{ charger_state: null, charger_status: null }, { charger_state: 'unknown', charger_status: null }])('does not say "Unplugged" when the plug is unknown', (extra) => {
    overviewMocks.extra = extra;
    renderOverviewForModel('R1S');
    const chip = screen.getByTestId('overview-charging-status');
    expect(chip).toHaveAttribute('data-charging-state', 'unknown');
    expect(chip).not.toHaveTextContent('Unplugged');
    expect(within(chip).getByRole('button', { name: 'About Charger' })).toBeInTheDocument();
  });

  it('shows time to limit only while charging', () => {
    overviewMocks.chargerState = 'Charging';

    renderOverviewForModel('R1T');

    expect(screen.getByText('To Limit')).toBeInTheDocument();
    expect(screen.getByText('1h 35m')).toBeInTheDocument();
  });

  it.each([
    ['Disconnected', 'disconnected', 'Unplugged', 'text-fg-tertiary'],
    ['Standby', 'standby', 'Standby', 'color-mix'],
    ['Connected', 'connected', 'Connected', 'color-mix'],
    ['Done', 'complete', 'Complete', 'color-mix'],
    ['Charging', 'charging', 'Charging', 'text-status-positive'],
  ] as const)('says the %s plug state in words', (chargerState, expectedState, text, tone) => {
    overviewMocks.chargerState = chargerState;

    renderOverviewForModel('R1T');

    // The state is visible text, not only a tooltip, so touch screens and
    // screen readers get it too.
    const status = screen.getByTestId('overview-charging-status');
    expect(status).toHaveAttribute('data-charging-state', expectedState);
    expect(status).toHaveTextContent(text);
    expect(status.className).toContain(tone);
    expect(within(status).queryByRole('img')).not.toBeInTheDocument();
  });

  it('keeps plugged in softer than charging: a mixed green, then the full positive green', () => {
    overviewMocks.chargerState = 'Connected';
    renderOverviewForModel('R1T');
    expect(screen.getByTestId('overview-charging-status').className).toContain('color-mix(in_oklab,var(--rm-status-positive)');
    expect(screen.getByTestId('overview-charging-status')).not.toHaveClass('text-status-positive');
    cleanup();

    overviewMocks.chargerState = 'Charging';
    renderOverviewForModel('R1T');
    expect(screen.getByTestId('overview-charging-status')).toHaveClass('text-status-positive');
  });

  it('puts the state on the left like the row labels above it, with the plug on the right', () => {
    overviewMocks.chargerState = 'Disconnected';

    renderOverviewForModel('R1T');

    const status = screen.getByTestId('overview-charging-status');
    // A flex line with items-center keeps the icon on the text's center; a bare
    // inline icon sits on the baseline and rides above it.
    expect(status).toHaveClass('flex', 'items-center', 'justify-between');
    const [text, icon] = Array.from(status.children);
    expect(text).toHaveTextContent('Unplugged');
    expect(icon?.tagName.toLowerCase()).toBe('svg');
    // Unplugged takes the same grey as the "Range" and "Limit" labels.
    expect(screen.getByText('Range').parentElement).toHaveClass('text-fg-tertiary');
    expect(status).toHaveClass('text-fg-tertiary');
  });

  it('sets each SoC row on one line in the split tier, where the column has room', () => {
    overviewMocks.chargerState = 'Disconnected';

    renderOverviewForModel('R1T');

    const split = '@max-[58rem]/dashboard:@min-[34rem]/overview:';
    expect(screen.getByTestId('overview-layout').className).toContain(`${split}grid-cols-[12.5rem_minmax(0,1fr)]`);
    // The label and, when the value is missing, its "i".
    const range = screen.getByText('Range').parentElement!;
    // The one-row tier still stacks label over value; the split tier undoes it
    // and lets a value too long for the line wrap instead of truncating the label.
    expect(range.parentElement).toHaveClass('@min-[34rem]/overview:flex-col', `${split}flex-row`, `${split}flex-wrap`);
    expect(range).toHaveClass(`${split}shrink-0`);
  });

  it('renders seeded overhead demo art for the overview stage', () => {
    renderOverviewForModel('R1T');
    expect(screen.getAllByRole('img').map((image) => image.getAttribute('src'))).toEqual(
      expect.arrayContaining(['/rivian/overhead-light.webp', '/rivian/overhead-dark.webp']),
    );
  });

  it.each(['R1T', 'R2'] as const)('keeps Rivian-provided %s demo artwork on its original coordinates', (model) => {
    overviewMocks.isDemo = true;
    renderOverviewForModel(model);
    const anchors = expectedAnchors[model];
    // A demo vehicle never takes the real-R2 anchors, so its end badges stay at 4% and 102%.
    expect(screen.getByTestId('overview-vehicle-art-frame').style.getPropertyValue('--overview-rear-badge-x')).toBe('4%');
    for (const image of Array.from(document.querySelectorAll('img[src^="/rivian/overhead"]'))) {
      expect(image).toHaveStyle({ left: '50%' });
    }
    expect(screen.getByText('31 psi').parentElement?.parentElement).toHaveClass(anchors.tires.rl);
    expect(pill('Rear left').parentElement).toHaveClass(anchors.locks.rl);
  });

  it.each([
    ['R1T', true],
    ['R2', true],
    ['R1T', false],
    ['R2', false],
  ] as const)('centers the packaged %s fallback between the lock anchors (demo=%s)', (model, isDemo) => {
    overviewMocks.isDemo = isDemo;
    overviewMocks.hasApiArtwork = false;
    renderOverviewForModel(model);

    const fallbackImages = Array.from(document.querySelectorAll('img[data-artwork-fallback]'));
    expect(fallbackImages).toHaveLength(2);
    for (const image of fallbackImages) {
      expect(image).toHaveStyle({ left: '53%' });
    }
  });

  it('sizes the overview layout from the widget container, not the viewport', () => {
    // From 640px the dashboard gives this widget a fixed-height cell. Viewport
    // breakpoints stacked the regions inside it and clipped the vehicle, so
    // every multi-column tier must key off the widget's own width.
    renderOverviewForModel('R1T');
    const layout = screen.getByTestId('overview-layout');
    expect(layout.closest('section')).toHaveClass('@container/overview');
    expect(layout.className).toContain('@min-[34rem]/overview:grid-cols-[11.25rem_minmax(0,1fr)_8.75rem]');
    expect(layout.className).toContain('@min-[58rem]/overview:grid-cols-[16rem_minmax(22rem,1fr)_18rem]');
    for (const element of [layout, ...Array.from(layout.querySelectorAll('*'))].filter((node) => !node.closest('[data-testid="overview-vehicle-art-frame"]'))) {
      expect(element.getAttribute('class') ?? '').not.toMatch(/(^|\s)(sm|md|lg|xl):/);
    }
  });

  it.each([
    // The end badges sit at 4% and 102% of the frame: their midpoint is 3% right of its middle.
    ['R1S', true, false, 'translateX(-3%)'],
    // The R1T's rear badge is the 24px padlock against the 36px frunk badge: 3px more.
    ['R1T', true, false, 'translateX(calc(-3% - 0.1875rem))'],
    // Rivian's own R2 picture moves the rear badge in to 8.8%.
    ['R2', true, false, 'translateX(-5.4%)'],
    ['R2', true, true, 'translateX(-3%)'],
    // Packaged pictures use the shared badge positions.
    ['R1S', false, false, 'translateX(-3%)'],
    ['R1T', false, false, 'translateX(calc(-3% - 0.1875rem))'],
    ['R2', false, false, 'translateX(-3%)'],
  ] as const)('centers the %s unit across its end badges (api art=%s, demo=%s)', (model, hasApiArtwork, isDemo, transform) => {
    overviewMocks.hasApiArtwork = hasApiArtwork;
    overviewMocks.isDemo = isDemo;
    renderOverviewForModel(model);
    expect(screen.getByTestId('overview-vehicle-art-frame').style.transform).toBe(transform);
  });

  it('shows the lock state as an icon and lists every lock of the model in its tooltip', () => {
    renderOverviewForModel('R1T');
    const badge = screen.getByTestId('overview-lock-badge');
    // The left side bin is unlocked, so the truck is not locked even though its doors are.
    expect(badge).toHaveAttribute('data-lock-state', 'unlocked');
    expect(badge).toHaveAccessibleName('Vehicle locks: unlocked');
    expect(badge).toHaveTextContent('');
    expect(badge).toHaveClass('text-accent');
    expect(screen.queryByTestId('overview-lock-tooltip')).not.toBeInTheDocument();

    act(() => badge.focus());
    const tooltip = screen.getByTestId('overview-lock-tooltip');
    expect(within(tooltip).getAllByTestId('overview-lock-row').map((row) => row.textContent)).toEqual([
      'Front left doorLocked',
      'Front right doorLocked',
      'Rear left doorLocked',
      'Rear right doorLocked',
      'FrunkLocked',
      'TailgateLocked',
      'Tonneau coverLocked',
      'Left side binUnlocked',
      'Right side binLocked',
    ]);
    expect(tooltip).toHaveTextContent(/^Unlocked/);
    expect(badge).toHaveAttribute('aria-describedby');
  });

  it('ignores locks the model does not have', () => {
    // The fixture reports an unlocked side bin, which only an R1T has.
    renderOverviewForModel('R2');
    const badge = screen.getByTestId('overview-lock-badge');
    expect(badge).toHaveAttribute('data-lock-state', 'locked');
    expect(badge).toHaveClass('text-status-positive');
    act(() => badge.focus());
    expect(within(screen.getByTestId('overview-lock-tooltip')).getAllByTestId('overview-lock-row').map((row) => row.textContent)).toEqual([
      'Front left doorLocked',
      'Front right doorLocked',
      'Rear left doorLocked',
      'Rear right doorLocked',
      'FrunkLocked',
      'LiftgateLocked',
    ]);
  });

  it('scales only the packaged R1T overview fallback across its short axis', () => {
    overviewMocks.hasApiArtwork = false;
    renderOverviewForModel('R1T');

    const fallbackImages = Array.from(document.querySelectorAll<HTMLImageElement>('img[src="/vehicle-images/fallbacks/r1t/overview.webp"]'));
    expect(fallbackImages).toHaveLength(2);
    for (const image of fallbackImages) {
      expect(image).toHaveAttribute('data-artwork-fallback');
      expect(image.style.transform).toContain('translate(-50%, -50%) rotate(90deg) scaleX(');
      expect(Number(image.style.transform.match(/scaleX\(([^)]+)\)/)?.[1])).toBeCloseTo(509 / 446);
    }
  });

  it('does not scale API overhead artwork or other-model fallbacks', () => {
    renderOverviewForModel('R1T');
    for (const image of Array.from(document.querySelectorAll('img[src^="/rivian/overhead"]'))) {
      expect(image).toHaveStyle({ transform: 'translate(-50%, -50%) rotate(90deg)' });
    }

    overviewMocks.hasApiArtwork = false;
    renderOverviewForModel('R2');
    for (const image of Array.from(document.querySelectorAll('img[src="/vehicle-images/fallbacks/r2s/overview.webp"]'))) {
      expect(image).toHaveStyle({ transform: 'translate(-50%, -50%) rotate(90deg)' });
    }
  });

  it.each([0, 40, 42, 50, 51, 75, 100])('reveals exactly %s%% of the full-height SOC rail through clip-path', (batteryLevel) => {
    overviewMocks.batteryLevel = batteryLevel;

    renderOverviewForModel('R1T');

    const rail = screen.getByTestId('overview-soc-rail');
    const fill = screen.getByTestId('overview-soc-fill');

    expect(rail).toHaveClass('absolute', 'inset-1', 'flex', 'items-end', 'overflow-hidden', 'rounded-xl', 'p-1');
    expect(fill.parentElement).toBe(rail);
    expect(fill).toHaveClass('h-full', 'w-full', 'rounded-lg', 'transition-[clip-path]');
    expect(fill).not.toHaveClass('transition-all');
    expect(fill.style.background).toBe('linear-gradient(to top, var(--rm-status-danger) 0%, var(--rm-chart-rose) 10%, var(--rm-chart-orange) 20%, var(--rm-chart-amber) 32%, var(--rm-chart-amber) 42%, var(--rm-chart-emerald) 62%, var(--rm-status-positive) 78%, var(--rm-status-positive) 100%)');
    expect(fill.style.clipPath).toBe(`inset(${100 - batteryLevel}% 0 0 round 0.5rem)`);
    expect(fill.style.height).toBe('');
    expect(fill.style.backgroundSize).toBe('');
    expect(fill.style.backgroundPosition).toBe('');
    expect(fill.style.backgroundRepeat).toBe('');
  });
});
