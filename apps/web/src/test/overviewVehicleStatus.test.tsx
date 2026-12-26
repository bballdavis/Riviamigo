import React from 'react';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OverviewVehicleStyle, VehicleStatus } from '@riviamigo/types';
import { api, queryKeys, useAuth } from '@riviamigo/hooks';
import { OverviewVehicleStylePreview } from '@riviamigo/dashboards';
import { OverviewVehicleStatus } from '../../../../packages/dashboards/src/widgets/custom/OverviewVehicleStatus';
import {
  cornerChipRise, labelsForSide, layoutCornerChips, layoutSide, readDoor, SUV_DOOR_SPANS, TRUCK_DOOR_SPANS, type Box,
} from '../../../../packages/dashboards/src/widgets/custom/overviewStatusLayout';
import { OVERVIEW_STYLE_WAIT_MS, useOverviewVehicleStyle } from '../../../../packages/dashboards/src/widgets/custom/useOverviewVehicleStyle';

const DOORS = ['rear_left', 'front_left', 'rear_right', 'front_right'] as const;
const GOOD = {
  door_front_left_closed: true, door_front_right_closed: true, door_rear_left_closed: true, door_rear_right_closed: true,
  door_front_left_locked: true, door_front_right_locked: true, door_rear_left_locked: true, door_rear_right_locked: true,
  window_fl_closed: true, window_fr_closed: true, window_rl_closed: true, window_rr_closed: true,
  tire_fl_psi: 48, tire_fr_psi: 48, tire_rl_psi: 48, tire_rr_psi: 48,
};
/** The frames measured on the Overview: a small phone, phones up to a large one (433 and 440px), the middle panel and the wide one. */
const FRAMES = [
  { width: 212, height: 94, outsideRoom: 73 },
  { width: 279, height: 124, outsideRoom: 58 },
  { width: 302, height: 134, outsideRoom: 53 },
  { width: 320, height: 142, outsideRoom: 49 },
  { width: 326, height: 145, outsideRoom: 47.5 },
  { width: 351, height: 156, outsideRoom: 69 },
  { width: 414, height: 184, outsideRoom: 28 },
  { width: 522, height: 232, outsideRoom: 31 },
];

function show(style: OverviewVehicleStyle, status: Partial<Record<string, unknown>> | null = {}, frame = FRAMES[1]!) {
  return render(
    <OverviewVehicleStatus style={style} status={status && ({ ...GOOD, ...status } as unknown as VehicleStatus)} frame={frame} targetTirePressurePsi={48} />,
  );
}
const chip = (corner: string) => screen.getAllByTestId('overview-corner-chip').find((element) => element.dataset['corner'] === corner)!;
const part = (corner: string, id: string) => chip(corner).querySelector<HTMLElement>(`[data-part="${id}"]`);
const tints = (corner: string) => [...chip(corner).querySelectorAll<HTMLElement>('[data-tint]')].map((element) => element.dataset['tint']);
const border = (corner: string) => chip(corner).querySelector('[data-chip-surface]')!;
const door = (corner: string) => screen.getAllByTestId('overview-door-pill').find((element) => element.dataset['door'] === corner)!;
const line = (corner: string) => door(corner).querySelector<HTMLElement>('[data-door-line]')!;
const words = () => [...document.querySelectorAll('[data-status-label]')].map((element) => element.textContent);

describe('corner chips', () => {
  it('are plain when all is well: neutral border and dividers, green icons, no tint', () => {
    show('chips');
    for (const corner of DOORS) {
      expect(tints(corner)).toEqual([]);
      expect(border(corner)).toHaveClass('border-border-strong');
      expect(part(corner, 'lock')).toHaveClass('text-status-positive');
      expect(part(corner, 'window')).toHaveClass('text-status-positive');
      for (const divider of chip(corner).querySelectorAll('[data-divider]')) expect(divider).toHaveClass('border-border-strong');
    }
  });

  it('put the tire outside and the window inside, so front mirrors rear', () => {
    show('chips');
    const order = (corner: string) => [...chip(corner).querySelectorAll<HTMLElement>('[data-part], [data-testid="overview-tire-label"]')].map((element) => element.dataset['part'] ?? 'tire');
    expect(order('rear_left')).toEqual(['tire', 'lock', 'window']);
    expect(order('rear_right')).toEqual(['tire', 'lock', 'window']);
    expect(order('front_left')).toEqual(['window', 'lock', 'tire']);
    expect(order('front_right')).toEqual(['window', 'lock', 'tire']);
  });

  it('lean every divider and tint the same way, to the right, above and below', () => {
    show('chips', { window_fl_closed: false, door_rear_left_locked: false, window_rr_closed: false, door_front_right_closed: false, tire_fr_psi: 40 });
    const slanted = [...document.querySelectorAll<HTMLElement>('[data-divider], [data-tint]')];
    expect(document.querySelectorAll('[data-divider]')).toHaveLength(8);
    expect(document.querySelectorAll('[data-tint]')).toHaveLength(5);
    // A negative skew moves the top edge to the right: "/".
    for (const element of slanted) expect(element.style.transform).toBe('skewX(-22deg)');
  });

  it('tint only the part that needs attention, and its chip border', () => {
    show('chips', { window_fl_closed: false, door_front_right_locked: false });
    expect(tints('front_left')).toEqual(['window']);
    expect(part('front_left', 'window')).toHaveClass('text-accent');
    expect(part('front_left', 'lock')).toHaveClass('text-status-positive');
    expect(border('front_left')).toHaveClass('border-accent/60');
    expect(tints('front_right')).toEqual(['lock']);
    expect(part('front_right', 'lock')!.querySelector('[data-lock]')).toHaveAttribute('data-lock', 'unlocked');
    expect(tints('rear_left')).toEqual([]);
    expect(border('rear_left')).toHaveClass('border-border-strong');
  });

  it('say "Open" in the lock part when the door is open, and keep the window', () => {
    show('chips', { door_rear_right_closed: false, window_rr_closed: false });
    expect(tints('rear_right')).toEqual(['door', 'window']);
    expect(part('rear_right', 'door')).toHaveTextContent('Open');
    expect(part('rear_right', 'lock')).toBeNull();
    expect(door('rear_right')).toHaveAccessibleName('Rear right: door open, lock locked, window open');
  });

  it('keep what is not reported muted, and never draw it closed or locked', () => {
    show('chips', { door_rear_left_locked: null, window_rl_closed: null, door_rear_left_closed: null, tire_rl_psi: null });
    expect(tints('rear_left')).toEqual([]);
    expect(part('rear_left', 'lock')).toBeNull();
    expect(part('rear_left', 'door')).toHaveClass('text-fg-tertiary');
    expect(part('rear_left', 'door')!.querySelector('svg')).toHaveAttribute('data-door-icon', 'unknown');
    expect(part('rear_left', 'window')).toHaveClass('text-fg-tertiary');
    expect(part('rear_left', 'window')!.querySelector('svg')).toHaveAttribute('data-window', 'unknown');
    expect(screen.getByRole('button', { name: 'Rear left tire: not reported' })).toHaveAttribute('data-tone', 'neutral');
  });

  it('show a door that is not reported in place of its lock, and still say all three', () => {
    show('chips', { door_front_left_closed: null });
    expect(tints('front_left')).toEqual([]);
    expect(border('front_left')).toHaveClass('border-border-strong');
    expect(part('front_left', 'lock')).toBeNull();
    expect(part('front_left', 'door')).toHaveClass('text-fg-tertiary');
    expect(part('front_left', 'door')!.querySelector('svg')).toHaveAttribute('data-door-icon', 'unknown');
    expect(part('front_left', 'door')).toHaveTextContent('');
    expect(part('front_left', 'window')).toHaveClass('text-status-positive');
    expect(door('front_left')).toHaveAccessibleName('Front left: door not reported, lock locked, window closed');
    fireEvent.pointerEnter(door('front_left').parentElement!, { pointerType: 'mouse' });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Front leftDoorNo dataLockLockedWindowClosed');
    // The other doors still show their locks.
    for (const corner of ['rear_left', 'rear_right', 'front_right']) expect(part(corner, 'lock')).toHaveClass('text-status-positive');
  });

  it('keep an unlocked lock orange when its door is not reported', () => {
    show('chips', { door_front_left_closed: null, door_front_left_locked: false });
    expect(tints('front_left')).toEqual(['lock']);
    expect(part('front_left', 'lock')).toHaveClass('text-accent');
    expect(door('front_left')).toHaveAccessibleName('Front left: door not reported, lock unlocked, window closed');
  });

  it('show a low tire in its health color on the tire part, and leave the border alone', () => {
    show('chips', { tire_fl_psi: 44, tire_rr_psi: 40 });
    expect(tints('front_left')).toEqual(['tire']);
    expect(chip('front_left').querySelector('[data-tint="tire"]')).toHaveClass('bg-status-warning/15');
    expect(screen.getByRole('button', { name: 'Front left tire: 44 psi, needs attention' }).querySelector('svg')).toHaveClass('text-status-warning');
    expect(chip('rear_right').querySelector('[data-tint="tire"]')).toHaveClass('bg-status-danger/15');
    expect(border('front_left')).toHaveClass('border-border-strong');
  });
});

describe('labels when needed', () => {
  it('say nothing when all is well: green lines and plain tires', () => {
    show('labels');
    expect(words()).toEqual([]);
    for (const corner of DOORS) expect(line(corner)).toHaveClass('bg-status-positive/75');
    expect(screen.queryByTestId('overview-corner-chip')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('overview-tire-label')).toHaveLength(4);
  });

  it.each([
    [{ window_fl_closed: false }, 'Window open'],
    [{ door_front_left_locked: false }, 'Unlocked'],
    [{ door_front_left_closed: false }, 'Door open'],
  ])('name one problem in words, on a stem from its door: %o', (status, text) => {
    show('labels', status);
    expect(words()).toEqual([text]);
    expect(line('front_left')).toHaveClass('bg-accent');
    expect(line('rear_left')).toHaveClass('bg-status-positive/75');
    expect(door('front_left').querySelector('[data-stem]')).toBeInTheDocument();
  });

  it.each([
    [{ door_front_left_locked: false, door_rear_left_locked: false }, 'Both unlocked', 'Left side: both unlocked'],
    [{ window_fr_closed: false, window_rr_closed: false }, 'Both windows open', 'Right side: both windows open'],
    [{ door_front_left_closed: false, door_rear_left_closed: false }, 'Both doors open', 'Left side: both doors open'],
  ])('use one label when both doors on a side have the same problem: %o', (status, text, name) => {
    show('labels', status);
    expect(words()).toEqual([text]);
    const label = screen.getByRole('button', { name });
    fireEvent.pointerEnter(label.parentElement!, { pointerType: 'mouse' });
    expect(within(screen.getByRole('tooltip')).getAllByText(/^(Front|Rear) (left|right)$/)).toHaveLength(2);
  });

  it('use a label per door for two different problems, and icons for a door with several', () => {
    show('labels', { door_rear_left_locked: false, window_fl_closed: false, door_front_right_closed: false, window_fr_closed: false, door_front_right_locked: false });
    expect(words()).toEqual(['Unlocked', 'Window open', 'Door open']);
    const several = door('front_right').querySelector('[data-status-label]')!;
    expect(several.querySelector('[data-window="open"]')).toBeInTheDocument();
    expect(several.querySelector('[data-lock="unlocked"]')).toBeInTheDocument();
  });

  it('mute a door that is not fully reported, and never show it green', () => {
    show('labels', { window_rl_closed: null, door_front_left_closed: null, door_front_left_locked: null, window_fl_closed: null });
    expect(line('rear_left')).toHaveClass('bg-fg-tertiary/40');
    expect(line('front_left')).toHaveClass('bg-fg-tertiary/40');
    expect(words()).toEqual([]);
  });

  it('show a low tire in its health color', () => {
    show('labels', { tire_rl_psi: 40 });
    expect(screen.getByRole('button', { name: 'Rear left tire: 40 psi, needs attention now' }).querySelector('svg')).toHaveClass('text-status-danger');
  });
});

/** One fact missing, with each of the other two good and bad. */
const ONE_MISSING = (['closed', 'locked', 'window'] as const).flatMap((missing) => [true, false].flatMap((first) => [true, false].map((second) => {
  const [a, b] = (['closed', 'locked', 'window'] as const).filter((fact) => fact !== missing);
  return { missing, facts: { closed: null, locked: null, window: null, [a!]: first, [b!]: second } as Record<'closed' | 'locked' | 'window', boolean | null> };
})));

describe.each(['chips', 'labels'] as const)('%s', (style) => {
  it.each(ONE_MISSING)('never look all well with $missing missing: $facts', ({ missing, facts }) => {
    show(style, { door_rear_left_closed: facts.closed, door_rear_left_locked: facts.locked, window_rl_closed: facts.window });
    const troubled = Object.values(facts).includes(false);
    expect(door('rear_left')).toHaveAttribute('data-door-state', troubled ? 'attention' : 'unknown');
    expect(door('rear_left').getAttribute('aria-label')).toContain(`${{ closed: 'door', locked: 'lock', window: 'window' }[missing]} not reported`);
    if (style === 'labels') {
      expect(line('rear_left')).toHaveClass(troubled ? 'bg-accent' : 'bg-fg-tertiary/40');
      expect(words()).toHaveLength(troubled ? 1 : 0);
      return;
    }
    expect(border('rear_left')).toHaveClass(troubled ? 'border-accent/60' : 'border-border-strong');
    const middle = facts.closed === false ? 'door' : facts.locked === false ? 'lock' : null;
    expect(tints('rear_left')).toEqual([middle, facts.window === false ? 'window' : null].filter(Boolean));
    // Nothing missing is drawn green, and no green part stands in for it.
    const green = [...chip('rear_left').querySelectorAll<HTMLElement>('[data-part].text-status-positive')].map((element) => element.dataset['part']);
    expect(green).toEqual([facts.closed && facts.locked ? 'lock' : null, facts.window ? 'window' : null].filter(Boolean));
    if (!troubled) expect(chip('rear_left').querySelectorAll('[data-part].text-fg-tertiary')).toHaveLength(1);
  });

  it('keep the door and tire popups', () => {
    show(style, { window_fl_closed: false });
    fireEvent.pointerEnter(door('front_left').parentElement!, { pointerType: 'mouse' });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Front leftDoorClosedLockLockedWindowOpen');
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Rear right tire: 48 psi' }).parentElement!, { pointerType: 'mouse' });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Tire Pressure Health');
  });

  it('say the status has not loaded, in muted parts', () => {
    show(style, null);
    fireEvent.pointerEnter(door('rear_left').parentElement!, { pointerType: 'mouse' });
    expect(screen.getByRole('tooltip')).toHaveTextContent("The vehicle's status hasn't loaded.");
    expect(door('rear_left')).toHaveAttribute('data-door-state', 'unknown');
  });

  it('draw a preview that cannot be focused or read out', () => {
    const { container } = render(<QueryClientProvider client={new QueryClient()}><OverviewVehicleStylePreview style={style} /></QueryClientProvider>);
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect(container.firstElementChild).toHaveAttribute('inert');
  });
});

describe('layout', () => {
  const overlap = (a: Box, b: Box) => a.left < b.left + b.width - 0.01 && b.left < a.left + a.width - 0.01 && a.top < b.top + b.height - 0.01 && b.top < a.top + a.height - 0.01;

  it.each(FRAMES)('keeps the chips of a side apart, with 44px parts, in a $width px frame', ({ width, outsideRoom }) => {
    for (const reading of ['48 psi', '331 kPa', 'Invalid Sensor', '-']) for (const rearOpen of [false, true]) for (const frontOpen of [false, true]) {
      const { rear, front } = layoutCornerChips({ width, outsideRoom }, { rear: { reading, doorOpen: rearOpen }, front: { reading, doorOpen: frontOpen } });
      expect(front.left - (rear.left + rear.width)).toBeGreaterThanOrEqual(8 - 1);
      expect(rear.left).toBeGreaterThanOrEqual(-10);
      expect(front.left + front.width).toBeLessThanOrEqual(width + 18);
      for (const layout of [rear, front]) {
        expect(layout.tireWidth).toBeGreaterThanOrEqual(44);
        expect(layout.lockWidth + layout.windowWidth).toBeGreaterThanOrEqual(44);
      }
    }
  });

  it('keeps a side on the panel at every frame width, giving up the pressure units together, or else the word "Open"', () => {
    for (let width = 212; width <= 420; width += 1) for (const reading of ['48 psi', '331 kPa']) for (const rearOpen of [false, true]) for (const frontOpen of [false, true]) {
      const outsideRoom = (240 - width / 2.25) / 2;
      const { rear, front } = layoutCornerChips({ width, outsideRoom }, { rear: { reading, doorOpen: rearOpen }, front: { reading, doorOpen: frontOpen } });
      expect(rear.left).toBeGreaterThanOrEqual(-8);
      expect(front.left - (rear.left + rear.width)).toBeGreaterThanOrEqual(7);
      if (width >= 320) expect(rear.showUnit).toBe(front.showUnit);
    }
    const both = (width: number, reading: string) => layoutCornerChips({ width, outsideRoom: (240 - width / 2.25) / 2 }, { rear: { reading, doorOpen: true }, front: { reading, doorOpen: true } });
    expect(both(326, '331 kPa').rear.showUnit).toBe(false);
    expect(both(326, '48 psi').rear.showUnit).toBe(true);
    expect(both(414, '331 kPa').rear.showUnit).toBe(true);
    // A 393px phone: the word goes, and the unit has its room back.
    expect(both(282, '331 kPa')).toMatchObject({ rear: { showOpenWord: false, showUnit: true }, front: { showOpenWord: false, showUnit: true } });
    expect(both(300, '331 kPa').rear.showOpenWord).toBe(true);
  });

  it('moves the chips off the side bin badges only where the frame is small', () => {
    expect(cornerChipRise(94)).toBeGreaterThan(0);
    for (const height of [124, 156, 184, 232]) expect(cornerChipRise(height)).toBe(0);
  });

  it.each(FRAMES)('never overlaps labels, tires or doors, whatever is wrong, in a $width px frame', (frame) => {
    const cases = [0, 1, 2, 3, 4, 5, 6, 7].map((bits) => ({ closed: !(bits & 1), window: !(bits & 2), locked: !(bits & 4) }));
    for (const spans of [SUV_DOOR_SPANS, TRUCK_DOOR_SPANS]) for (const right of [false, true]) for (const rear of cases) for (const front of cases) {
      const side = right ? 'right' : 'left';
      const letter = right ? 'r' : 'l';
      const status = {
        [`door_rear_${side}_closed`]: rear.closed, [`door_rear_${side}_locked`]: rear.locked, [`window_r${letter}_closed`]: rear.window,
        [`door_front_${side}_closed`]: front.closed, [`door_front_${side}_locked`]: front.locked, [`window_f${letter}_closed`]: front.window,
      } as unknown as VehicleStatus;
      const layout = layoutSide({
        frameWidth: frame.width, frameHeight: frame.height, outsideRoom: frame.outsideRoom, right, spans,
        labels: labelsForSide(readDoor(`rear_${side}`, status), readDoor(`front_${side}`, status)),
      });
      const boxes = [layout.tires.rear, layout.doors.rear, layout.doors.front, layout.tires.front, ...layout.labels.map((label) => label.box)];
      boxes.forEach((box, index) => boxes.slice(index + 1).forEach((other) => {
        if (overlap(box, other)) throw new Error(`${JSON.stringify(box)} overlaps ${JSON.stringify(other)} (${JSON.stringify({ right, rear, front })})`);
      }));
      for (const box of boxes.slice(0, 4)) {
        expect(box.width).toBeGreaterThanOrEqual(43.99);
        expect(box.height).toBeGreaterThanOrEqual(43.99);
      }
      for (const label of layout.labels) {
        expect(label.box.top).toBeGreaterThanOrEqual(-frame.outsideRoom + 1);
        expect(label.box.top + label.box.height).toBeLessThanOrEqual(frame.height + frame.outsideRoom - 1);
        expect(label.box.left).toBeGreaterThanOrEqual(-8);
        expect(label.box.left + label.box.width).toBeLessThanOrEqual(frame.width - 15 + 0.01);
        if (!label.stem) continue;
        // The stem meets its own door's line.
        const lineBox = label.doors[0]!.id.startsWith('rear') ? layout.lines.rear : layout.lines.front;
        expect(label.stem.left).toBeGreaterThanOrEqual(lineBox.left);
        expect(label.stem.left).toBeLessThanOrEqual(lineBox.left + lineBox.width);
      }
    }
  });
});

describe('useOverviewVehicleStyle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    act(() => useAuth.setState({ isAuthenticated: false, accessToken: null } as never));
  });

  function setup(cached?: Record<string, unknown>) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    if (cached) client.setQueryData(queryKeys.unitPreferences.current, cached);
    return renderHook(() => useOverviewVehicleStyle(), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
  }

  it.each([[{}, 'chips'], [{ overview_vehicle_style: 'labels' }, 'labels'], [{ overview_vehicle_style: 'later' }, 'chips']])('reads %o as %s', (cached, style) => {
    expect(setup(cached).result.current).toBe(style);
  });

  it('shows neither style while the first answer is on its way, then the saved one', async () => {
    let answer = (_value: unknown) => {};
    vi.spyOn(api, 'apiFetch').mockImplementation(() => new Promise((resolve) => { answer = resolve; }) as never);
    signIn();
    const { result } = setup();
    expect(result.current).toBeNull();
    await act(async () => answer({ overview_vehicle_style: 'labels' }));
    await vi.waitFor(() => expect(result.current).toBe('labels'));
  });

  it('shows the default after a while when no answer comes', () => {
    vi.useFakeTimers();
    vi.spyOn(api, 'apiFetch').mockImplementation(() => new Promise(() => {}) as never);
    signIn();
    const { result } = setup();
    expect(result.current).toBeNull();
    act(() => vi.advanceTimersByTime(OVERVIEW_STYLE_WAIT_MS));
    expect(result.current).toBe('chips');
  });
});

function signIn() {
  act(() => useAuth.setState({ isAuthenticated: true, isBootstrapping: false, accessToken: 'token' } as never));
}
