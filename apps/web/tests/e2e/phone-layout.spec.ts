import { expect, test, type Page } from '@playwright/test';
import { response } from '../../src/features/ownership/testFixtures';
import { installApiMocks } from './infoPopupHelpers';

/**
 * Layout on a phone: headline cards that stay clear of what follows them
 * (issue #332), a menu that holds every page (#338), the Parked Energy title
 * row (#339) and the Ownership month slider's prompt (#343).
 */

test.use({ viewport: { width: 390, height: 664 }, hasTouch: true });

async function mock(page: Page) {
  await installApiMocks(page, 'dark');
  const json = (body: unknown) => (route: import('@playwright/test').Route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/v1/auth/me', json({ user_id: 'e2e-user', email: 'admin@riviamigo.test', role: 'admin', default_vehicle_id: 'vehicle-1' }));
  await page.route('**/v1/auth/preferences', json({ ownership_enabled: true }));
  await page.route('**/v1/vehicles/vehicle-1/ownership', json(response()));
  await page.route('**/v1/vehicles/vehicle-1/health', json({ vehicle_id: 'vehicle-1', extended_telemetry: { collector: { running: true } } }));
  await page.route('**/v1/charging/charge-1?**', json({
    id: 'charge-1', vehicle_id: 'vehicle-1', started_at: '2026-05-01T08:00:00Z', ended_at: '2026-05-01T12:00:00Z', location_name: 'Home',
    energy_added_kwh: 36.6, soc_start: 30, soc_end: 70, cost_usd: 12.5, duration_min: 240,
  }));
  await page.route('**/v1/vehicles/vehicle-1/idle-drain**', json({ vehicle_id: 'vehicle-1', periods: [] }));
  const sample = (window: string) => ({
    window, source_at: '2026-05-01T20:00:00Z', received_at: new Date().toISOString(), parked_started_at: '2026-05-01T08:00:00Z',
    duration_minutes: 720, total_kwh: 2.4, vehicle_systems_kwh: 1.2, outlets_kwh: 0, climate_kwh: 0.8, gear_guard_kwh: 0.4,
    total_range_impact_km: 8,
  });
  await page.route('**/v1/vehicles/vehicle-1/parked-energy**', json({ vehicle_id: 'vehicle-1', samples: ['since_parked', '8h', '24h'].map(sample) }));
}

/** Every headline card sits inside its row, and no taller than the cards beside it. */
async function expectCardsClear(page: Page, count: number) {
  await expect(page.getByTestId('sensor-chip')).toHaveCount(count);
  const cards = await page.getByTestId('sensor-chip').evaluateAll((nodes) => nodes.map((node) => {
    const card = node.getBoundingClientRect();
    let row = node.parentElement!;
    while (!row.classList.contains('flex-wrap')) row = row.parentElement!;
    const box = row.getBoundingClientRect();
    return { top: card.top, bottom: card.bottom, height: card.height, rowTop: box.top, rowBottom: box.bottom };
  }));
  for (const card of cards) {
    expect(card.height).toBeLessThan(130);
    expect(card.top).toBeGreaterThanOrEqual(card.rowTop - 1);
    expect(card.bottom).toBeLessThanOrEqual(card.rowBottom + 1);
    for (const other of cards.filter((entry) => Math.abs(entry.top - card.top) < 1)) {
      expect(Math.abs(other.height - card.height)).toBeLessThan(1);
    }
  }
}

for (const [width, height] of [[390, 664], [750, 340], [1280, 800]] as const) {
  test(`headline cards keep to their rows at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mock(page);
    await page.goto('/ownership');
    await expectCardsClear(page, 5);
    await page.goto('/battery/phantom-drain');
    await expectCardsClear(page, 4);
    await page.goto('/charging/charge-1');
    await expectCardsClear(page, 4);
  });
}

test('the phone menu shows every page, Users included, without scrolling', async ({ page }) => {
  await mock(page);
  // A live connection, so the footer shows the battery reading.
  await page.routeWebSocket(/\/v1\/vehicles\/live/, (socket) => socket.onMessage(() => socket.send(JSON.stringify({ type: 'pong' }))));
  await page.goto('/');
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  const menu = page.getByRole('dialog', { name: 'Navigation' });
  const list = menu.getByRole('navigation', { name: 'Primary navigation' });
  await expect(menu.getByRole('button', { name: 'Users' })).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Ownership' })).toBeVisible();
  expect(await list.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(0);
  for (const name of ['Overview', 'Battery', 'Charging', 'Trips', 'Efficiency', 'Health', 'Ownership', 'Users', 'Open settings', 'Sign out']) {
    expect((await menu.getByRole('button', { name }).boundingBox())!.height, name).toBeGreaterThanOrEqual(44);
  }
  const settings = (await menu.getByRole('button', { name: 'Open settings' }).boundingBox())!;
  const signOut = (await menu.getByRole('button', { name: 'Sign out' }).boundingBox())!;
  expect(signOut.y).toBe(settings.y);
  // Sign out ends where the battery reading above it does.
  const range = (await menu.getByText(/^\(\d+\s*mi\)$/).boundingBox())!;
  const signOutText = (await menu.getByText('Sign out', { exact: true }).boundingBox())!;
  expect(Math.abs(range.x + range.width - signOutText.x - signOutText.width)).toBeLessThanOrEqual(1);

  // A shorter screen still reaches the last page by scrolling.
  await page.setViewportSize({ width: 390, height: 520 });
  expect(await list.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0);
  await menu.getByRole('button', { name: 'Users' }).scrollIntoViewIfNeeded();
  await expect(menu.getByRole('button', { name: 'Users' })).toBeInViewport();
});

test('the Parked Energy arrow stays put, and the title row works by mouse and keyboard', async ({ page }) => {
  await mock(page);
  await page.goto('/battery/phantom-drain');
  const title = page.getByRole('button', { name: /Parked Energy/ });
  const arrow = title.locator('svg').last();
  await expect(title).toHaveAttribute('aria-expanded', 'true');
  const open = (await arrow.boundingBox())!;

  await title.click();
  await expect(title).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('parked-energy-metrics')).toHaveCount(0);
  await expect.poll(async () => (await arrow.boundingBox())!.x).toBeCloseTo(open.x, 0);
  expect((await arrow.boundingBox())!.y).toBeCloseTo(open.y, 0);

  await title.focus();
  await page.keyboard.press('Enter');
  await expect(title).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Space');
  await expect(title).toHaveAttribute('aria-expanded', 'false');

  await page.reload();
  await expect(title).toHaveAttribute('aria-expanded', 'false');
});

for (const width of [1280, 390, 320]) {
  test(`the month slider and chart hold still when its prompt changes at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await mock(page);
    await page.goto('/ownership');
    const slider = page.getByRole('slider', { name: 'Drag to see costs for any month' });
    const prompt = page.getByTestId('ownership-month-prompt');
    const hint = prompt.getByText('Drag to see costs for any month');
    await slider.scrollIntoViewIfNeeded();
    const places = async () => [await slider.boundingBox(), await prompt.boundingBox()];
    const before = await places();

    const [track, text] = [(await slider.boundingBox())!, (await hint.boundingBox())!];
    expect(text.x + text.width / 2).toBeCloseTo(track.x + track.width / 2, 0);

    await slider.press('ArrowLeft');
    const back = page.getByRole('button', { name: 'Back to today' });
    await expect(back).toBeVisible();
    expect(await places()).toEqual(before);
    const button = (await back.boundingBox())!;
    expect(button.x + button.width / 2).toBeCloseTo(track.x + track.width / 2, 0);

    await back.click();
    await expect(back).toHaveCount(0);
    await expect(hint).toBeVisible();
  });
}
