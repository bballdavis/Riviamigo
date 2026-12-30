import { expect, test } from '@playwright/test';
import { installApiMocks } from './infoPopupHelpers';

/** Dragging across Daily Phantom Drain narrows the parked periods below it. */

const DAY = 86_400_000;
const today = new Date();
today.setUTCHours(0, 0, 0, 0);
/** An ISO time this many days before today, at an hour that is the same day across the US. */
const at = (daysAgo: number, hour: number) => new Date(today.getTime() - daysAgo * DAY + hour * 3_600_000).toISOString();

const park = (start: string, end: string, soc_lost_pct: number) => ({
  period_start: start, period_end: end, duration_hours: (Date.parse(end) - Date.parse(start)) / 3_600_000,
  validation_status: 'validated', soc_lost_pct, energy_drained_kwh: soc_lost_pct * 1.3,
});

const periods = [
  park(at(6, 14), at(6, 22), 1.2),
  park(at(5, 14), at(5, 22), 0.8),
  // Overnight: a piece in each day's bar.
  park(at(4, 16), at(3, 18), 1.6),
  park(at(2, 14), at(2, 22), 1),
];

test('dragging across days filters the parked periods, and the reset brings them back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await installApiMocks(page, 'dark');
  await page.route('**/v1/vehicles/vehicle-1/idle-drain**', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ vehicle_id: 'vehicle-1', periods }),
  }));
  await page.goto('/battery/phantom-drain');
  const table = page.getByTestId('phantom-drain-periods-table');
  const count = table.getByText(/^Page \d+ of \d+ \| \d+ periods?$/);
  const label = page.getByTestId('bar-filter-label');
  const reset = page.getByRole('button', { name: 'Reset zoom' });
  await expect(count).toHaveText('Page 1 of 1 | 4 periods');
  await expect(label).toHaveCount(0);
  const cards = await page.getByTestId('sensor-chip').allInnerTexts();

  const plot = page.getByTestId('phantom-drain-chart-section').locator('.u-over');
  await plot.scrollIntoViewIfNeeded();
  // Five bars, a fifth of the plot each: from the first one asked for to the last.
  const drag = async (first: number, last: number) => {
    const box = (await plot.boundingBox())!;
    const x = (bar: number) => box.x + (box.width * (bar + 0.5)) / 5;
    await page.mouse.move(x(first), box.y + box.height / 2);
    await page.mouse.down();
    // Down over the dates, as a hand does, and then well past them.
    await page.mouse.move(x(last), box.y + box.height + 20, { steps: 8 });
    await page.mouse.move(x(last), box.y + box.height + 120, { steps: 4 });
    expect(await page.evaluate(() => String(window.getSelection()))).toBe('');
    await page.mouse.up();
  };

  // The second and third day: a park of its own, and the start of the overnight one.
  await drag(1, 2);
  await expect(count).toHaveText('Page 1 of 1 | 2 periods');
  await expect(label).toHaveText(/ to /);
  await expect(label.getByRole('button')).toHaveCount(0);
  await expect(reset).toHaveCount(1);
  expect(await page.getByTestId('sensor-chip').allInnerTexts()).toEqual(cards);

  // Going away and back keeps it.
  await page.getByRole('button', { name: 'Trips', exact: true }).first().click();
  await expect(page).toHaveURL(/\/trips/);
  await page.goBack();
  await expect(count).toHaveText('Page 1 of 1 | 2 periods');

  await reset.click();
  await expect(count).toHaveText('Page 1 of 1 | 4 periods');
  await expect(label).toHaveCount(0);
  await expect(reset).toHaveCount(0);

  // A double-click resets it too.
  await drag(3, 4);
  await expect(count).toHaveText('Page 1 of 1 | 2 periods');
  await plot.dblclick();
  await expect(count).toHaveText('Page 1 of 1 | 4 periods');
});
