import { expect, test, type Page } from '@playwright/test';
import { expectInside, hoverAt, installApiMocks, tap } from './infoPopupHelpers';

/**
 * Doors and windows (issue #287) in a browser: whichever way the user has the
 * doors and tires around the vehicle on Overview, they must never touch a badge
 * or each other, and the Health page shows each door with its window.
 */

const SEEN_AT = '2026-12-01T14:00:00Z';
const CLOSED = [
  'door_front_left_closed', 'door_front_right_closed', 'door_rear_left_closed', 'door_rear_right_closed',
  'closure_frunk_closed', 'closure_liftgate_closed', 'closure_tailgate_closed',
  'window_fl_closed', 'window_fr_closed', 'window_rl_closed', 'window_rr_closed',
];
const LOCKED = [
  'door_front_left_locked', 'door_front_right_locked', 'door_rear_left_locked', 'door_rear_right_locked',
  'closure_frunk_locked', 'closure_liftgate_locked', 'closure_tailgate_locked',
];
const STATUS = {
  ...Object.fromEntries([...CLOSED, ...LOCKED].map((field) => [field, true])),
  window_fl_closed: false,
  door_front_right_locked: false,
  window_rr_closed: null,
  door_rear_right_locked: null,
  field_availability: Object.fromEntries(CLOSED.map((field) => [field, {
    ever_seen: true, last_seen_at: SEEN_AT, latest_event_at: null, availability: 'historical', reason_code: 'missing_recent_payload',
  }])),
};

/** Everything wrong at once, and two different problems on a side: the most the picture ever has to hold. */
const WORST = {
  ...STATUS,
  door_front_left_closed: false, door_rear_right_closed: false, door_front_right_closed: false,
  door_front_left_locked: false, door_rear_left_locked: false, door_rear_right_locked: false,
  window_rl_closed: false, window_rr_closed: false, window_fr_closed: false,
  tire_fl_psi: 33,
};
const STYLES = ['chips', 'labels'] as const;

test.use({ hasTouch: true });

for (const { width, height, theme } of [
  { width: 1280, height: 800, theme: 'dark' },
  { width: 1280, height: 800, theme: 'light' },
  { width: 390, height: 844, theme: 'dark' },
  { width: 390, height: 844, theme: 'light' },
  { width: 320, height: 640, theme: 'dark' },
  { width: 320, height: 640, theme: 'light' },
] as const) {
  test.describe(`${width}px ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height });
    });

    for (const vehicleStyle of STYLES) {
      test(`Overview ${vehicleStyle}: every door and tire is clear of everything, with a popup by mouse, finger, and keyboard`, async ({ page }, info) => {
        await installApiMocks(page, theme, { model: 'R1S', status: STATUS, vehicleStyle });
        await page.goto('/');
        await expectClearStatus(page);
        await expect(page.getByTestId('overview-corner-chip')).toHaveCount(vehicleStyle === 'chips' ? 4 : 0);
        const stage = page.getByTestId('overview-image-stage');
        await stage.screenshot({ path: info.outputPath('status.png') });
        if (vehicleStyle === 'labels') {
          await expect(stage.locator('[data-status-label]')).toHaveText(['Window open', 'Unlocked']);
          await expect(door(page, 'rear_right').locator('[data-door-line]')).toHaveAttribute('data-door-line', 'unknown');
        }

        const popup = page.getByRole('tooltip');
        await hoverAt(page, door(page, 'front_left'), 0.5, 0.5);
        await expect(popup).toContainText('Front left');
        await expect(popup).toContainText('Rivian reports a vented window as “open”.');
        await expectInside(page, popup);
        await page.screenshot({ path: info.outputPath('door-popup.png') });
        await page.mouse.move(1, 1);
        await expect(popup).toHaveCount(0);

        await tap(page, door(page, 'rear_right'));
        await expect(popup).toContainText('Rear right');
        await expect(popup).toContainText('No data');
        await expectInside(page, popup);
        await page.keyboard.press('Escape');
        await expect(popup).toHaveCount(0);

        await tap(page, page.getByRole('button', { name: /^Rear left tire: / }));
        await expect(popup).toContainText('Tire Pressure Health');
        await expectInside(page, popup);
        await page.keyboard.press('Escape');
        await expect(popup).toHaveCount(0);

        await page.keyboard.press('Tab');
        await door(page, 'front_right').focus();
        await expect(popup).toContainText('Unlocked');
        await page.getByRole('button', { name: /^Front left tire: / }).focus();
        await expect(popup).toContainText('Target: ');
      });
    }

    test('Health: each card explains itself, and open windows leave Secured alone', async ({ page }, info) => {
      await installApiMocks(page, theme, { model: 'R2', status: { ...STATUS, window_rear_closed: true }, health: { extended_telemetry: extended() } });
      await page.goto('/vehicle-health');
      const grid = page.getByTestId('closure-grid');
      await expect(grid.getByRole('button')).toHaveCount(6);
      await expect(page.getByText('Secured')).toBeVisible();
      await expect(page.getByTestId('closure-card-liftgate')).toContainText('Glass closed');
      for (const id of ['frunk', 'liftgate', 'front_left', 'front_right', 'rear_left', 'rear_right']) {
        const card = page.getByTestId(`closure-card-${id}`);
        expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
        await hoverAt(page, card, 0.5, 0.3);
        await page.mouse.move(2 + (await card.boundingBox())!.x + 10, (await card.boundingBox())!.y + 12);
        const popup = page.getByRole('tooltip');
        await expect(popup).toContainText('Last updated');
        await expectInside(page, popup);
        if (id === 'front_left') await page.screenshot({ path: info.outputPath('card-popup.png') });
      }
      await page.mouse.move(1, 1);
      await grid.screenshot({ path: info.outputPath('cards.png') });
      await tap(page, page.getByTestId('closure-card-front_left'));
      await expect(page.getByRole('tooltip')).toContainText('Nothing to do if you vented it on purpose.');
      await page.keyboard.press('Escape');

      for (const [name, says] of [['Wi-Fi signal', 'Software downloads should run'], ['Last vehicle event', 'check-in with nothing new'], ['Acquisition', 'Connected. Riviamigo is listening']] as const) {
        await tap(page, page.getByRole('button', { name: `About ${name}` }));
        const popup = page.getByRole('tooltip');
        await expect(popup).toContainText(says);
        await expect(popup).toContainText('Nothing to do.');
        await expectInside(page, popup);
        await page.screenshot({ path: info.outputPath(`${name.replaceAll(' ', '-')}.png`) });
        await page.keyboard.press('Escape');
        await expect(popup).toHaveCount(0);
      }
    });
  });
}

for (const vehicleStyle of STYLES) {
  for (const model of ['R1T', 'R1S', 'R2']) {
    test(`${model} ${vehicleStyle}: stays clear at every width with everything wrong and longer pressures`, async ({ page }) => {
      await installApiMocks(page, 'dark', { model, pressureUnit: 'kpa', status: WORST, vehicleStyle });
      await page.goto('/');
      for (const width of [320, 360, 390, 393, 400, 414, 433, 440, 560, 640, 768, 900, 1024, 1180, 1366, 1600, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await expectClearStatus(page);
      }
    });
  }
}

/** Every door state with every window state, one pair to a door. */
const PART_STATES = { closed: true, open: false, 'no data': null, 'opening…': 'opening', 'closing…': 'closing' } as const;
const PART_WORDS = Object.keys(PART_STATES) as (keyof typeof PART_STATES)[];
const PAIRS = PART_WORDS.flatMap((door) => PART_WORDS.map((window) => [door, window] as const));
const DOOR_FIELDS = [
  ['door_front_left_closed', 'window_fl_closed'], ['door_front_right_closed', 'window_fr_closed'],
  ['door_rear_left_closed', 'window_rl_closed'], ['door_rear_right_closed', 'window_rr_closed'],
] as const;

// A fresh page for each group: the app keeps the last status it saw.
for (let start = 0; start < PAIRS.length; start += DOOR_FIELDS.length) {
  const group = PAIRS.slice(start, start + DOOR_FIELDS.length);
  test(`Health: door and window share a row at every width (${group.map((pair) => pair.join(' + ')).join(', ')})`, async ({ page }) => {
    const status: Record<string, unknown> = { ...STATUS };
    const motion: Record<string, string> = {};
    const expected: string[] = [];
    group.forEach((pair, index) => pair.forEach((word, side) => {
      const field = DOOR_FIELDS[index]![side]!;
      const state = PART_STATES[word];
      status[field] = typeof state === 'string' ? false : state;
      if (typeof state === 'string') motion[field] = state;
      expected.push(`${side ? 'Window' : 'Door'}${state === null ? ':' : ''} ${word}`);
    }));
    await installApiMocks(page, 'dark', { model: 'R1S', status: { ...status, closure_motion: motion }, health: { extended_telemetry: extended() } });
    await page.goto('/vehicle-health');
    for (const text of expected) await expect(page.getByTestId('closure-grid')).toContainText(text);
    for (const width of [320, 360, 390, 640, 768, 1024, 1280, 1366, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      const faults = () => page.getByTestId('closure-parts').evaluateAll((rows) => rows.flatMap((row) => {
        const chips = [...row.children].map((chip) => chip.getBoundingClientRect());
        const cut = [...row.querySelectorAll('span')].some((part) => part.scrollWidth > part.clientWidth + 1);
        const apart = chips.length !== 2 || Math.abs(chips[0]!.top - chips[1]!.top) > 1;
        return cut || apart || chips[1]!.right > row.getBoundingClientRect().right + 0.5 ? [row.textContent] : [];
      }));
      // The layout settles a moment after the resize.
      await expect.poll(faults, { message: `${width}px` }).toEqual([]);
    }
  });
}

test('one label speaks for both doors on a side, and answers a finger', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installApiMocks(page, 'dark', { model: 'R1S', vehicleStyle: 'labels', status: { ...STATUS, window_fl_closed: true, door_front_left_locked: false, door_rear_left_locked: false } });
  await page.goto('/');
  await expectClearStatus(page);
  const label = page.getByRole('button', { name: 'Left side: both unlocked' });
  await expect(label).toHaveText('Both unlocked');
  await tap(page, label);
  await expect(page.getByRole('tooltip')).toContainText('Front leftUnlockedRear leftUnlocked');
});

test('Appearance: pick a look, save it, and the Overview follows', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installApiMocks(page, 'dark', { model: 'R1S', status: STATUS });
  let saved: string | null = null;
  await page.route('**/v1/auth/preferences/overview-vehicle-style', async (route) => {
    saved = (route.request().postDataJSON() as { overview_vehicle_style: string }).overview_vehicle_style;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ overview_vehicle_style: saved }) });
  });
  await page.route('**/v1/auth/preferences', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      units: {
        mode: 'imperial', distance_unit: 'miles', speed_unit: 'mph', temperature_unit: 'fahrenheit', pressure_unit: 'psi',
        altitude_unit: 'feet', place_radius_unit: 'feet', efficiency_display: 'distance_per_energy',
      },
      ...(saved ? { overview_vehicle_style: saved } : {}),
    }) });
  });
  await page.goto('/settings?section=appearance');
  const labels = page.getByRole('radio', { name: 'Labels when needed' });
  await expect(page.getByRole('radio', { name: 'Corner chips' })).toHaveAttribute('aria-checked', 'true');
  await labels.click();
  expect(saved).toBeNull();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saved).toBe('labels');
  await expect(page.getByRole('region', { name: 'Unsaved changes' })).toHaveCount(0);
  await page.goto('/');
  await expectClearStatus(page);
  await expect(page.getByTestId('overview-corner-chip')).toHaveCount(0);
});

test('a popup taller than the window can be read to its end, by mouse and by keyboard', async ({ page }, info) => {
  await page.setViewportSize({ width: 850, height: 450 });
  await installApiMocks(page, 'dark', { status: { tire_fl_psi: 38, tire_fr_psi: 39, tire_rl_psi: 38, tire_rr_psi: 37 } });
  await page.goto('/vehicle-health');
  const tile = page.getByRole('button', { name: /^Tires/ });
  await hoverAt(page, tile, 0.5, 0.5);
  await page.mouse.move((await tile.boundingBox())!.x + 12, (await tile.boundingBox())!.y + 12);
  const popup = page.getByRole('tooltip');
  await expect(popup).toContainText('What to do');
  expect(await popup.evaluate((surface) => surface.scrollHeight > surface.clientHeight)).toBe(true);
  await page.screenshot({ path: info.outputPath('tall-popup.png') });
  await expectInside(page, popup);
  await expect(popup.getByTestId('info-popup-link')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('tall-popup-end.png') });

  await page.mouse.move(1, 449);
  await expect(popup).toHaveCount(0);
  await page.keyboard.press('Tab');
  await tile.focus();
  await expect(popup).toContainText('Press the down arrow for more');
  await expectInside(page, popup);
});

test('scrolling a card grid under a still mouse opens nothing', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await installApiMocks(page, 'dark', { model: 'R1S', status: STATUS });
  await page.goto('/vehicle-health');
  await expect(page.getByTestId('closure-grid')).toBeVisible();
  await page.evaluate(() => {
    const seen = { count: 0 };
    (window as unknown as { popups: typeof seen }).popups = seen;
    new MutationObserver((changes) => {
      for (const change of changes) for (const node of change.addedNodes) if (node instanceof HTMLElement && node.getAttribute('role') === 'tooltip') seen.count += 1;
    }).observe(document.body, { childList: true });
  });
  await page.mouse.move(4, 400);
  await page.mouse.wheel(0, 10);
  await page.mouse.move(180, 400);
  for (let step = 0; step < 25; step += 1) {
    await page.mouse.wheel(0, 60);
    await page.waitForTimeout(30);
  }
  // One may open where the mouse comes to rest, never one per card passed.
  expect(await page.evaluate(() => (window as unknown as { popups: { count: number } }).popups.count)).toBeLessThanOrEqual(1);
});

function door(page: Page, id: string) {
  return page.locator(`[data-testid="overview-door-pill"][data-door="${id}"]`);
}

/**
 * Checks what is drawn (chips, readings, labels, badges) and, separately, what
 * answers a finger: every target is at least 44px, answers wherever the panel
 * does not clip it, and shares none of it with another.
 */
async function expectClearStatus(page: Page) {
  await expect(page.getByTestId('overview-door-pill')).toHaveCount(4);
  await page.getByTestId('overview-image-stage').scrollIntoViewIfNeeded();
  await expect(async () => {
    const problems = await page.evaluate(() => {
      type Rect = { left: number; top: number; right: number; bottom: number };
      const stage = document.querySelector('[data-testid="overview-image-stage"]')!;
      const all = (selector: string) => [...stage.querySelectorAll<HTMLElement>(selector)];
      const name = (element: Element) => element.getAttribute('aria-label') ?? element.getAttribute('title') ?? element.textContent ?? '';
      const bounds = stage.getBoundingClientRect();
      const found: string[] = [];
      const touches = (a: Rect, b: Rect, room: number) => a.left < b.right + room && b.left < a.right + room && a.top < b.bottom + room && b.top < a.bottom + room;
      const chips = all('[data-testid="overview-corner-chip"]');
      const labels = all('[data-status-label]');
      const readings = all('[data-tire-reading] > span');
      const badges = all('[role="img"][aria-label^="Frunk"], [role="img"][aria-label^="Liftgate"], [title$=" lock"], [title*="side bin"], [data-testid="overview-lock-badge"]');
      if (badges.length < 3) found.push(`only ${badges.length} badges`);
      if (chips.length + readings.length !== 4) found.push(`${chips.length} chips and ${readings.length} readings`);

      const drawn = [...chips, ...labels, ...readings];
      drawn.forEach((element, index) => {
        const a = element.getBoundingClientRect();
        if (a.left < bounds.left || a.right > bounds.right || a.top < bounds.top || a.bottom > bounds.bottom) found.push(`${name(element)} leaves the panel`);
        for (const other of [...drawn.slice(index + 1), ...badges]) {
          if (touches(a, other.getBoundingClientRect(), 1)) found.push(`${name(element)} touches ${name(other)}`);
        }
      });
      for (const element of [...labels, ...readings, ...all('[data-part]')]) {
        if (element.scrollWidth > element.clientWidth + 1) found.push(`${name(element)} is cut off`);
      }

      // The box itself, or the larger area its ::before takes.
      const targets = all('[data-testid="overview-door-pill"], [data-testid="overview-tire-label"], [data-testid="overview-side-label"], [data-testid="overview-lock-badge"]').map((element) => {
        const box = element.getBoundingClientRect();
        const before = getComputedStyle(element, '::before');
        const grow = before.content === 'none' ? { top: 0, bottom: 0, left: 0, right: 0 } : { top: -parseFloat(before.top) - element.clientTop, bottom: -parseFloat(before.bottom) - element.clientTop, left: -parseFloat(before.left) - element.clientLeft, right: -parseFloat(before.right) - element.clientLeft };
        return { element, left: box.left - grow.left, right: box.right + grow.right, top: box.top - grow.top, bottom: box.bottom + grow.bottom };
      });
      targets.forEach((target, index) => {
        if (target.right - target.left < 43.5 || target.bottom - target.top < 43.5) found.push(`${name(target.element)} target is ${target.right - target.left} by ${target.bottom - target.top}`);
        for (const other of targets.slice(index + 1)) if (touches(target, other, -0.5)) found.push(`the targets of ${name(target.element)} and ${name(other.element)} overlap`);
        const middle = { x: (target.left + target.right) / 2, y: (target.top + target.bottom) / 2 };
        for (const [x, y] of [[middle.x, middle.y], [target.left + 1, middle.y], [target.right - 1, middle.y], [middle.x, target.top + 1], [middle.x, target.bottom - 1]] as const) {
          // The panel clips what reaches past the inside of its border.
          if (y < bounds.top + stage.clientTop || y > bounds.bottom - stage.clientTop || y < 0 || y > innerHeight) continue;
          const hit = document.elementFromPoint(x, y);
          if (!target.element.contains(hit)) found.push(`${name(target.element)} does not answer at ${Math.round(x)},${Math.round(y)}: ${hit?.outerHTML.slice(0, 160)} (${innerWidth}px)`);
        }
      });
      return found;
    });
    expect(problems).toEqual([]);
  }).toPass({ timeout: 5_000 });
}

function extended() {
  const now = new Date().toISOString();
  return {
    collector: { status: 'connected', running: true, connected_at: now, last_event_at: now, last_error: null, updated_at: now },
    parallax: {
      status: 'connected', last_frame_at: now, last_meaningful_frame_at: now, last_vehicle_reported_at: now,
      reconnect_count: 2, resubscribe_count: 1, decode_error_count: 0, empty_frame_count: 4, ambiguity_count: 0, last_error: null,
    },
    legacy_charging_session: null, session_repair: null,
    network: {
      source_at: now, wifi_connected: true, wifi_rssi_dbm: -61, wifi_link_speed_mbps: 117, wifi_frequency_mhz: 5200,
      wifi_channel_width_mhz: 80, cellular_access_technology: null, cellular_signal_dbm: null,
    },
    efficiency: null, mass: null, cold_weather: null,
  };
}
