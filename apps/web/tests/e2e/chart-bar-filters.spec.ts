import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { chartPickStore } from './chartPicks';
import { UNSIGNED_TOKEN } from './infoPopupHelpers';
import { NO_DRIVING_COST } from './drivingCost';

/**
 * Picking a chart bar filters the list below it (issues #278, #279). A real
 * browser is needed: jsdom neither retargets a captured click nor lays out bars.
 */

const trips = readJson<{ widgets: Array<{ id: string; layout: { y: number } }> }>('../../../../packages/dashboards/src/defaults/trips.json');
const charging = readJson<object>('../../../../packages/dashboards/src/defaults/charging.json');
const chartSeeds = readJson<Array<{
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  definition: { placements: Array<{ dashboardSlug: string }> };
}>>('../../../../packages/dashboards/src/charts/defaults/defaults.json');

/** Plain 64px map tiles with a grid line on two edges. */
const LIGHT_TILE = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAWElEQVR42u3PMQ0AIAwAwfoXVQeshLkjKooJhiaX/Au4yHVGF+9dd24AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/2tRUgM2ICQ+xAAAAABJRU5ErkJggg==';
const DARK_TILE = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAWUlEQVR42u3PMQ0AIAwAwcroxMjEWAH4V1VMMDS55F/Axak7unjn2nMDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA+F8DI13iCP5dXeMAAAAASUVORK5CYII=';

/** A custom dashboard with the widgets and charts of Trips. */
const CUSTOM = 'my-trips';
const TIMEZONE = 'America/Chicago';
/** `YYYY-MM-DD`, this many days before today. */
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const DAYS = [6, 5, 4, 3].map(daysAgo);

test('a mouse click on a charging bar filters the sessions, and a drag filters them to its days', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installMocks(page);
  await page.goto('/charging');
  // The mock counts one session for a picked day and four without one.
  const table = page.getByText(/^Page 1 of 1 · \d+ sessions?$/);
  const bars = page.getByTestId('daily-charge-sessions-chart').getByRole('button');
  await expect(bars).toHaveCount(4);
  await bars.first().scrollIntoViewIfNeeded();
  await expect(table).toHaveText('Page 1 of 1 · 4 sessions');

  await bars.nth(1).click();
  await expect(table).toHaveText('Page 1 of 1 · 1 session');
  await bars.nth(1).click();
  await expect(table).toHaveText('Page 1 of 1 · 4 sessions');

  const from = (await bars.nth(1).boundingBox())!;
  const to = (await bars.nth(2).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height - 4);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height - 4, { steps: 8 });
  // Down past the dates and into the table, which a drag must not select as text.
  await page.mouse.move(to.x + to.width / 2, to.y + to.height + 160, { steps: 6 });
  expect(await page.evaluate(() => String(window.getSelection()))).toBe('');
  await page.mouse.up();
  // Zoomed to the two days, and the table with them.
  await expect(bars).toHaveCount(2);
  await expect(table).toHaveText('Page 1 of 1 · 2 sessions');
  const label = page.getByTestId('bar-filter-label');
  await expect(label).toHaveText(/ to /);
  // The chart has the one reset button.
  await expect(label.getByRole('button')).toHaveCount(0);
  // No outline is left on the bar the drag began at.
  await expect(page.getByTestId('daily-charge-sessions-chart').locator(':focus')).toHaveCount(0);
  // A bar narrows it further, and letting go of the bar goes back to the days dragged across.
  await bars.first().click();
  await expect(table).toHaveText('Page 1 of 1 · 1 session');
  await bars.first().click();
  await expect(table).toHaveText('Page 1 of 1 · 2 sessions');
  // The reset clears both.
  await bars.first().click();
  await page.getByRole('button', { name: 'Reset zoom' }).click();
  await expect(bars).toHaveCount(4);
  await expect(table).toHaveText('Page 1 of 1 · 4 sessions');
  await bars.first().click();
  // With another chart in its place, the label has the button instead.
  await page.getByRole('button', { name: 'Chart', exact: true }).click();
  await page.getByRole('option', { name: /Energy Charged/ }).first().click();
  await expect(bars).toHaveCount(0);
  await label.getByRole('button', { name: /^Clear .+ filter$/ }).click();
  await expect(label).toHaveCount(0);
  await expect(table).toHaveText('Page 1 of 1 · 4 sessions');
  await expect(page.getByRole('button', { name: /^Clear / })).toHaveCount(0);
});

test('the DC Fast Charging card opens the DC charging curve chart', async ({ page }) => {
  await installMocks(page);
  await page.goto('/charging');
  await page.getByRole('button', { name: 'Show DC Charging Curve Trend chart in Charging Charts' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Chart', exact: true })).toContainText('DC Charging Curve Trend');
});

for (const viewport of [
  { name: 'desktop', width: 1280, height: 900, touch: false },
  { name: 'phone', width: 375, height: 812, touch: true },
]) {
  test.describe(`Daily Driving (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.touch, isMobile: viewport.touch });

    test('picking a bar filters Trip History, and the chart and cards stay', async ({ page }) => {
      const requests = await installMocks(page);
      await page.goto('/trips');
      const plot = page.getByRole('group', { name: / by day\./ });
      await expect(plot.getByRole('button')).toHaveCount(4);
      await plot.scrollIntoViewIfNeeded();
      const bars = plot.getByRole('button');
      const press = async (index: number, part = 0.5) => {
        await bars.nth(index).scrollIntoViewIfNeeded();
        const box = (await bars.nth(index).boundingBox())!;
        const x = box.x + box.width / 2;
        const y = box.y + box.height * part;
        if (viewport.touch) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
      };
      const range = (list: URLSearchParams[]) => [list.at(-1)!.get('from')!, list.at(-1)!.get('to')!];
      // The table loads once it is near the screen.
      await page.locator('[data-widget-id="d5000005-0000-0000-0000-000000000006"]').scrollIntoViewIfNeeded();
      await expect.poll(() => requests.trips.length).toBeGreaterThan(0);
      const pageRange = range(requests.trips);
      const dailyCount = requests.daily.length;
      const cards = () => page.locator('[data-testid="sensor-chip"]').allInnerTexts();
      const cardsBefore = await cards();
      const dayRange = (index: number) => [
        expect.stringMatching(new RegExp(`^${DAYS[index]}T0[56]:00:00\\.000Z$`)),
        expect.stringMatching(/T0[56]:59:59\.999999Z$/),
      ];
      const pressed = () => bars.evaluateAll((items) => items.map((item) => item.getAttribute('aria-pressed') === 'true'));

      await press(1);
      await expect.poll(() => range(requests.trips)).toEqual(dayRange(1));
      expect(await pressed()).toEqual([false, true, false, false]);
      const label = page.getByTestId('bar-filter-label');
      const clear = page.getByRole('button', { name: 'Clear selection' });
      await expect(label).toBeVisible();
      await expect(clear).toBeVisible();

      // Another bar switches; the same bar again clears.
      await press(2);
      await expect.poll(() => range(requests.trips)).toEqual(dayRange(2));
      await press(2);
      await expect(clear).toHaveCount(0);
      expect(await pressed()).toEqual([false, false, false, false]);

      // The empty room above a short bar belongs to it too.
      await plot.evaluate((element) => element.scrollIntoView({ block: 'center' }));
      const plotBox = (await plot.boundingBox())!;
      const barBox = (await bars.nth(0).boundingBox())!;
      if (viewport.touch) await page.touchscreen.tap(barBox.x + barBox.width / 2, plotBox.y + 8);
      else await page.mouse.click(barBox.x + barBox.width / 2, plotBox.y + 8);
      await expect.poll(() => range(requests.trips)).toEqual(dayRange(0));
      await clear.click();
      await expect(clear).toHaveCount(0);
      await expect(label).toHaveCount(0);

      // Keyboard.
      await bars.nth(3).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => range(requests.trips)).toEqual(dayRange(3));
      await expect(bars.nth(3)).toBeFocused();
      await page.keyboard.press(' ');
      await expect(clear).toHaveCount(0);

      // Changing the grouping clears the pick, and a week clips to the page's range.
      await press(1);
      await expect(clear).toBeVisible();
      await page.getByRole('button', { name: 'Week', exact: true }).click();
      await expect(clear).toHaveCount(0);
      const weeks = page.getByRole('group', { name: / by week\./ }).getByRole('button');
      await weeks.last().press('Enter');
      await expect(page.getByText(/^Week of /)).toBeVisible();
      await expect.poll(() => Date.parse(range(requests.trips)[1]!)).toBeLessThanOrEqual(Date.parse(pageRange[1]!));

      // Neither the chart's data nor the cards moved.
      expect(requests.daily.slice(dailyCount).every((query) => query.get('from') === pageRange[0])).toBe(true);
      expect(await cards()).toEqual(cardsBefore);

      // A new date range clears the pick.
      await page.getByRole('button', { name: 'Last 30 days' }).click();
      await page.getByRole('button', { name: 'Last 90 days' }).click();
      await expect(clear).toHaveCount(0);
      if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/driving-${viewport.width}.png`, fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });
  });
}

for (const viewport of [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'small phone', width: 320, height: 700 },
]) {
  test(`Daily Driving holds its period control and marks a selected trip's day (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await installMocks(page, { tripRows: true });
    await page.goto('/trips');
    const plot = page.getByRole('group', { name: / by day\./ });
    const bars = plot.getByRole('button');
    await expect(bars).toHaveCount(4);

    // Inside the plot's top right corner, clear of the last bars, which are the tallest.
    const control = page.getByRole('group', { name: 'Group by' });
    const clear = async () => {
      const [frame, place] = [(await plot.boundingBox())!, (await control.boundingBox())!];
      const marks = [...await bars.all(), ...await plot.getByTestId('period-total-label').all()];
      const boxes = await Promise.all(marks.map(async (mark) => (await mark.boundingBox())!));
      return Math.abs(place.y - frame.y) < 1
        && Math.abs(place.x + place.width - frame.x - frame.width) < 1
        && boxes.every((box) => box.x + box.width <= place.x || box.y >= place.y + place.height);
    };
    await expect.poll(clear).toBe(true);

    const history = page.locator(`[data-widget-id="${CARD.table}"]`);
    await history.scrollIntoViewIfNeeded();
    const trip = history.getByText('Sample Stop 1').first();
    await trip.click();
    const marker = plot.getByTestId('period-marker');
    await expect(marker).toHaveCount(1);
    await expect(bars.nth(1)).toHaveAttribute('aria-label', /, includes the selected trip$/);
    // Marking is not picking: Trip History keeps every trip.
    await expect(bars.nth(1)).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('bar-filter-label')).toHaveCount(0);
    const [column, bar] = [(await marker.boundingBox())!, (await bars.nth(1).boundingBox())!];
    expect(Math.abs(column.x + column.width / 2 - bar.x - bar.width / 2)).toBeLessThan(2);
    expect(Math.abs(column.y + column.height - bar.y - bar.height)).toBeLessThan(2);

    await trip.click();
    await expect(marker).toHaveCount(0);
  });
}

test('dragging across Daily Driving bars filters the trips to them', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const requests = await installMocks(page);
  await page.goto('/trips');
  const bars = page.getByRole('group', { name: / by day\./ }).getByRole('button');
  await expect(bars).toHaveCount(4);
  await bars.first().scrollIntoViewIfNeeded();
  const from = (await bars.nth(1).boundingBox())!;
  const to = (await bars.nth(2).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height - 4);
  // Recharts follows the pointer a frame behind.
  await page.waitForTimeout(100);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height - 4, { steps: 8 });
  await page.waitForTimeout(100);
  await page.mouse.up();
  await expect(bars).toHaveCount(2);
  const label = page.getByTestId('bar-filter-label');
  await expect(label).toHaveText(/ to /);
  await label.scrollIntoViewIfNeeded();
  // The table and the map both ask for the two days alone.
  const asked = (list: URLSearchParams[]) => [list.at(-1)?.get('from')?.slice(0, 10), list.at(-1)?.get('to')?.slice(0, 10)];
  const days = [DAYS[1], daysAfter(DAYS[2]!, 1)];
  await expect.poll(() => asked(requests.trips)).toEqual(days);
  await page.getByRole('button', { name: 'Map', exact: true }).press('Enter');
  await expect.poll(() => asked(requests.map)).toEqual(days);
  // No chart to reset, so the label has the button.
  await expect(label.getByRole('button', { name: /^Clear .+ filter$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Charts', exact: true }).press('Enter');
  await expect(bars).toHaveCount(2);
  await expect(label.getByRole('button')).toHaveCount(0);

  // The chart was just drawn again, and its buttons are replaced once it has measured itself.
  await page.waitForTimeout(400);
  await bars.first().press('Enter');
  await expect.poll(() => asked(requests.trips)).toEqual([DAYS[1], DAYS[2]]);
  await page.getByRole('button', { name: 'Reset zoom' }).click();
  await expect(label).toHaveCount(0);
  await expect(bars).toHaveCount(4);
  await expect(page.getByRole('button', { name: /^(Clear|Reset)/ })).toHaveCount(0);
});

test('a custom dashboard keeps its filter through edit mode', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1100 });
  // The edit button is a choice in Settings.
  await page.addInitScript(() => localStorage.setItem('rm-show-dashboard-edit-button:e2e-user', 'true'));
  await installMocks(page);
  await page.goto(`/d/${CUSTOM}`);
  const bars = page.getByRole('group', { name: / by day\./ }).getByRole('button');
  await expect(bars).toHaveCount(4);
  await bars.nth(1).press('Enter');
  const label = page.getByTestId('bar-filter-label');
  await expect(label).toBeVisible();
  await page.getByRole('button', { name: 'Edit dashboard' }).click();
  await page.waitForURL(/edit=1/);
  await page.getByRole('button', { name: 'Discard dashboard changes' }).click();
  await page.waitForURL(/my-trips$/);
  await expect(bars.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(label).toBeVisible();
});

/** `YYYY-MM-DD`, this many days later. */
function daysAfter(day: string, days: number) {
  return new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
}

for (const viewport of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]) {
  test.describe(`going back from a trip or session (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    for (const way of ['page', 'browser'] as const) {
      test(`finds Trips as it was left, with the ${way}'s back button`, async ({ page }) => {
        const requests = await installMocks(page, { tripRows: true, pages: 3 });
        await page.goto('/trips');
        await page.getByRole('button', { name: 'Week', exact: true }).click();
        const weeks = page.getByRole('group', { name: / by week\./ }).getByRole('button');
        await weeks.last().press('Enter');
        const search = page.getByPlaceholder('Search start, destination, or tag');
        await search.fill('Sample');
        await page.getByRole('button', { name: 'Next' }).click();
        await expect(page.getByText(/^Page 2 of 3/)).toBeVisible();
        await expect.poll(() => requests.trips.at(-1)?.get('page')).toBe('2');
        const sort = page.getByRole('columnheader', { name: /distance/i });
        if (viewport.width >= 1024) {
          await sort.click();
          await expect(page.getByText(/^Page 1 of 3/)).toBeVisible();
          await page.getByRole('button', { name: 'Next' }).click();
          await expect.poll(() => requests.trips.at(-1)?.get('sort_by') ?? requests.trips.at(-1)?.get('sort')).toMatch(/distance/);
          await expect.poll(() => requests.trips.at(-1)?.get('page')).toBe('2');
        }
        const asked = String(requests.trips.at(-1));
        const open = page.getByRole('button', { name: 'Open trip details' }).first();
        await open.scrollIntoViewIfNeeded();
        const scrolled = await page.evaluate(() => window.scrollY);
        expect(scrolled).toBeGreaterThan(100);
        await open.click();
        await page.waitForURL(/\/trips\/.+/);
        const back = page.getByRole('button', { name: 'Back to trips' });
        await expect(back).toBeVisible();
        requests.trips.length = 0;

        if (way === 'page') await back.click();
        else await page.goBack();
        await page.waitForURL(/\/trips$/);
        await expect(weeks.last()).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByTestId('bar-filter-label')).toHaveText(/^Week of /);
        await expect(search).toHaveValue('Sample');
        await expect(page.getByText(/^Page 2 of 3/)).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(scrolled, -1);
        // Straight to that page, never by way of the first.
        expect(new Set(requests.trips.map(String))).toEqual(new Set([asked]));

        // Opened anew, it starts with nothing picked.
        await page.evaluate(() => window.scrollTo(0, 0));
        for (const name of ['Charging', 'Trips']) {
          if (viewport.width < 1024) await page.getByRole('button', { name: 'Toggle navigation' }).click();
          await page.getByRole('navigation').getByText(name, { exact: true }).first().click();
          await page.waitForURL(new RegExp(`/${name.toLowerCase()}$`));
        }
        await expect(weeks.last()).toHaveAttribute('aria-pressed', 'false');
        await expect(page.getByTestId('bar-filter-label')).toHaveCount(0);
        await expect(search).toHaveValue('');
        expect(await page.evaluate(() => window.scrollY)).toBeLessThan(scrolled);
      });
    }

    test('finds a session far down a long Charging list, after one or two clicks on back', async ({ page }) => {
      await installMocks(page, { sessionRows: 15 });
      await page.goto('/charging');
      const last = page.getByText('Sample Charger').last();
      // The list loads only once it is near the screen.
      await expect(async () => {
        await page.mouse.wheel(0, 600);
        await expect(page.getByText('Sample Charger')).toHaveCount(15, { timeout: 300 });
      }).toPass();
      await last.scrollIntoViewIfNeeded();
      const scrolled = await page.evaluate(() => window.scrollY);
      expect(scrolled).toBeGreaterThan(1000);
      await last.click();
      await page.waitForURL(/\/charging\/.+/);
      await page.getByRole('button', { name: 'Back to charging' }).dblclick();
      await page.waitForURL(/\/charging$/);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(scrolled, -1);
      await expect(last).toBeInViewport();
    });

    test('finds Charging as it was left', async ({ page }) => {
      await installMocks(page, { sessionRows: true });
      await page.goto('/charging');
      const bars = page.getByTestId('daily-charge-sessions-chart').getByRole('button');
      await bars.nth(1).press('Enter');
      await page.getByText('Sample Charger').first().click();
      await page.waitForURL(/\/charging\/.+/);
      await page.getByRole('button', { name: 'Back to charging' }).click();
      await page.waitForURL(/\/charging$/);
      await expect(page.getByTestId('bar-filter-label')).toBeVisible();
      await expect(page.getByText('Page 1 of 1 · 1 session')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Clear selection' })).toBeVisible();
      await page.getByRole('button', { name: 'Clear selection' }).click();
      await expect(page.getByText('Page 1 of 1 · 4 sessions')).toBeVisible();
    });
  });
}

const CARD = { charts: 'd5000005-0000-0000-0000-000000000008', map: 'd5000005-0000-0000-0000-000000000005', table: 'd5000005-0000-0000-0000-000000000006' };

for (const viewport of [
  { name: 'desktop', width: 1280, height: 900, touch: false },
  { name: 'tablet', width: 900, height: 1000, touch: false },
  { name: 'phone', width: 390, height: 844, touch: true },
  { name: 'small phone', width: 360, height: 740, touch: true },
]) {
  test.describe(`Trips view toggle (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.touch, isMobile: viewport.touch });

    test('swaps the charts and the map in one place and remembers the choice', async ({ page }) => {
      const requests = await installMocks(page);
      await page.goto('/trips');
      const card = (name: keyof typeof CARD) => page.locator(`[data-widget-id="${CARD[name]}"]`);
      const toggle = page.getByRole('group', { name: 'Trips view' });
      const option = (name: string) => toggle.getByRole('button', { name, exact: true });
      const bars = page.getByRole('group', { name: / by day\./ }).getByRole('button');

      await expect(option('Charts')).toHaveAttribute('aria-pressed', 'true');
      await expect(card('map')).toHaveCount(0);
      await expect(bars).toHaveCount(4);
      expect(requests.map).toHaveLength(0);
      if (viewport.touch) {
        for (const name of ['Charts', 'Map']) {
          const box = (await option(name).boundingBox())!;
          expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
        }
      }
      // The table starts right under the card, and no control sits on another.
      const cellBefore = (await card('charts').boundingBox())!;
      const tableBefore = (await card('table').boundingBox())!;
      expect(tableBefore.y - (cellBefore.y + cellBefore.height)).toBeCloseTo(16, 0);
      const toggleBefore = (await toggle.boundingBox())!;
      // The toggle is the first thing in the card, level with the search field.
      expect([toggleBefore.x, toggleBefore.y]).toEqual([cellBefore.x, cellBefore.y]);
      const search = (await page.getByPlaceholder('Search charts').boundingBox())!;
      expect([search.y, search.height]).toEqual([toggleBefore.y, toggleBefore.height]);
      expect(search.x).toBeGreaterThanOrEqual(toggleBefore.x + toggleBefore.width);
      expect(search.width).toBeGreaterThanOrEqual(128);
      const picker = (await page.getByRole('button', { name: 'Chart', exact: true }).boundingBox())!;
      if (viewport.touch) expect(picker.y).toBeGreaterThanOrEqual(toggleBefore.y + toggleBefore.height);
      else expect(picker.x).toBeGreaterThanOrEqual(search.x + search.width);

      await bars.nth(1).press('Enter');
      const clear = page.getByRole('button', { name: /^Clear .+ filter$/ });
      await expect(page.getByTestId('bar-filter-label')).toBeVisible();
      await expect(clear).toHaveCount(0);

      const scroll = await page.evaluate(() => window.scrollY);
      const toggleScrolled = await toggle.boundingBox();
      await option('Map').press('Enter');
      await expect(option('Map')).toHaveAttribute('aria-pressed', 'true');
      await expect(option('Map')).toBeFocused();
      await expect(card('charts')).toHaveCount(0);
      expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
      expect(await toggle.boundingBox()).toEqual(toggleScrolled);
      const mapCell = (await card('map').boundingBox())!;
      expect([mapCell.width, mapCell.height]).toEqual([cellBefore.width, cellBefore.height]);
      // The map opens on the picked day, which the table's chip still clears.
      await expect.poll(() => requests.map.at(-1)?.get('from')?.slice(0, 10)).toBe(DAYS[1]);
      await clear.click();
      await expect(clear).toHaveCount(0);
      await expect.poll(() => requests.map.at(-1)?.get('from')?.slice(0, 10)).not.toBe(DAYS[1]);
      expect(requests.saved).toEqual(['map']);

      await page.reload();
      await expect(option('Map')).toHaveAttribute('aria-pressed', 'true');
      await expect(card('charts')).toHaveCount(0);

      // The card's link shows the charts for this visit only.
      await page.getByRole('button', { name: 'Show Daily Driving chart in Trip Charts' }).press('Enter');
      await expect(option('Charts')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('button', { name: 'Chart', exact: true })).toContainText('Daily Driving');
      await expect(card('charts')).toBeInViewport();
      // Changing the efficiency units starts the dashboard over, but not the visit.
      await page.getByRole('button', { name: /^Toggle efficiency units/ }).click();
      await expect(option('Charts')).toHaveAttribute('aria-pressed', 'true');
      expect(requests.saved).toEqual(['map']);
      await page.reload();
      await expect(option('Map')).toHaveAttribute('aria-pressed', 'true');

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });
  });
}

test('Trips opens on the map for an account that has not chosen', async ({ page }) => {
  await installMocks(page, { tripsView: null });
  await page.goto('/trips');
  await expect(page.getByRole('button', { name: 'Map', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator(`[data-widget-id="${CARD.charts}"]`)).toHaveCount(0);
});

for (const width of [390, 834, 1280]) {
  test(`a Trips page saved before it had charts still switches to them (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    // The layout such a copy has: the map right under the chips, and no charts.
    const tripsPage = {
      ...trips,
      id: 'personal-trips', ownerId: 'e2e-user', isDefault: false, isLocked: false,
      widgets: trips.widgets.filter(({ id }) => id !== CARD.charts).map((widget) => ({
        ...widget,
        layout: { ...widget.layout, y: widget.layout.y >= 12 ? widget.layout.y - 10 : widget.layout.y },
      })),
    };
    const requests = await installMocks(page, { tripsView: null, tripsPage });
    await page.goto('/trips');
    const option = (name: string) => page.getByRole('button', { name, exact: true });
    await expect(option('Map')).toHaveAttribute('aria-pressed', 'true');
    const place = (await page.locator('[data-widget-slot]').boundingBox())!;
    await option('Charts').click();
    const bars = page.getByRole('group', { name: / by day\./ }).getByRole('button');
    await expect(bars).toHaveCount(4);
    const charts = (await page.locator('[data-widget-slot]').boundingBox())!;
    expect([charts.width, charts.height]).toEqual([place.width, place.height]);
    await bars.nth(1).press('Enter');
    await expect(page.getByTestId('bar-filter-label')).toBeVisible();
    await page.reload();
    await expect(option('Charts')).toHaveAttribute('aria-pressed', 'true');
    expect(requests.saved).toEqual(['charts']);
  });
}

test('the map under the toggle still pans, and nothing on it is covered', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installMocks(page, { tripsView: 'map', routes: true });
  await page.goto('/trips');
  const map = page.locator(`[data-widget-id="${CARD.map}"]`);
  await expect(map.locator('canvas')).toBeVisible();
  await expect(map.getByRole('status')).toHaveCount(0);
  const toggle = (await page.getByRole('group', { name: 'Trips view' }).boundingBox())!;
  // Just past the toggle, right and below, the map itself takes the pointer.
  for (const [x, y] of [[toggle.x + toggle.width + 6, toggle.y + 8], [toggle.x + 12, toggle.y + toggle.height + 6]] as const) {
    expect(await page.evaluate(([px, py]) => document.elementFromPoint(px!, py!)?.tagName, [x, y])).toBe('CANVAS');
  }
  const style = (await map.getByRole('button', { name: /^Switch to (light|dark) map$/ }).boundingBox())!;
  const credit = (await map.getByText('Test tiles').boundingBox())!;
  for (const box of [style, credit]) {
    expect(box.x > toggle.x + toggle.width || box.y > toggle.y + toggle.height).toBe(true);
  }
  expect(style.y + style.height).toBeLessThanOrEqual(credit.y);
});

test('the first row of other chart sections has no toggle', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installMocks(page);
  await page.goto('/charging');
  const search = page.getByPlaceholder('Search charts');
  await search.scrollIntoViewIfNeeded();
  const [field, card] = [(await search.boundingBox())!, (await page.locator('[data-widget-type="chart"]').first().boundingBox())!];
  expect(field.x).toBe(card.x);
  await expect(page.getByRole('group', { name: 'Trips view' })).toHaveCount(0);
});

test.describe('the first row of Trips has room for a chart with a view switch', () => {
  test.use({ hasTouch: true });
  const box = async (locator: Locator) => (await locator.boundingBox())!;

  for (const width of [320, 360, 390, 430]) {
    test(`one chart, ${width}px: every control is in the card and the toggle stays put`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await installMocks(page, { tripsCharts: ['efficiency-temperature'] });
      await page.goto('/trips');
      const toggle = page.getByRole('group', { name: 'Trips view' });
      const card = page.locator(`[data-widget-id="${CARD.charts}"]`);
      await expect(card.getByRole('group', { name: 'Chart view' })).toBeVisible();
      await expect(card.getByPlaceholder('Search charts')).toHaveCount(0);
      const frame = await box(card);
      const before = await box(toggle);
      expect([before.x, before.y]).toEqual([frame.x, frame.y]);
      const controls = [
        card.getByRole('group', { name: 'Chart view' }),
        card.getByRole('button', { name: 'Chart settings' }),
        card.getByRole('button', { name: 'Expand chart' }),
      ];
      for (const control of controls) {
        const place = await box(control);
        expect(place.x).toBeGreaterThanOrEqual(frame.x);
        expect(place.x + place.width).toBeLessThanOrEqual(frame.x + frame.width + 0.5);
        expect(place.x >= before.x + before.width || place.y >= before.y + before.height).toBe(true);
      }
      const title = card.getByText('Efficiency by Temperature', { exact: true }).first();
      expect(await title.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await toggle.getByRole('button', { name: 'Map', exact: true }).click();
      await expect(page.locator(`[data-widget-id="${CARD.map}"]`)).toBeVisible();
      expect(await box(toggle)).toEqual(before);
    });
  }

  for (const width of [640, 700, 767, 768, 1024]) {
    test(`several charts, ${width}px: the chart's name has room`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await installMocks(page, { tripsCharts: ['daily-driving', 'efficiency-temperature'] });
      await page.goto('/trips');
      const picker = page.getByRole('button', { name: 'Chart', exact: true });
      await picker.click();
      await page.getByRole('option', { name: /^Efficiency by Temperature/ }).click();
      await expect(page.getByRole('group', { name: 'Chart view' })).toBeVisible();
      const toggle = await box(page.getByRole('group', { name: 'Trips view' }));
      const search = await box(page.getByPlaceholder('Search charts'));
      expect([search.y, search.height]).toEqual([toggle.y, toggle.height]);
      expect(await picker.locator('span').evaluate((element) => element.clientWidth)).toBeGreaterThanOrEqual(150);
      const place = await box(picker);
      if (width < 768) expect(place.y).toBeGreaterThanOrEqual(toggle.y + toggle.height);
      else expect(place.y).toBe(toggle.y);
      await page.getByRole('button', { name: 'Map', exact: true }).click();
      await expect(page.locator(`[data-widget-id="${CARD.map}"]`)).toBeVisible();
      expect(await box(page.getByRole('group', { name: 'Trips view' }))).toEqual(toggle);
    });
  }

  test('a picker without a toggle keeps its one row at 640px', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 900 });
    await installMocks(page);
    await page.goto('/charging');
    const search = await box(page.getByPlaceholder('Search charts'));
    expect((await box(page.getByRole('button', { name: 'Chart', exact: true }))).y).toBe(search.y);
  });
});

/** Pictures only: set `E2E_SCREENSHOTS` to a folder. */
for (const mode of ['dark', 'light'] as const) {
  for (const width of [360, 390, 900, 1280]) {
    test(`Trips pictures, ${mode}, ${width}px`, async ({ page }) => {
      test.skip(!process.env.E2E_SCREENSHOTS, 'no folder for the pictures');
      await page.setViewportSize({ width, height: width < 600 ? 1000 : 900 });
      await installMocks(page, { tripsView: 'map', routes: true, mode });
      await page.goto('/trips');
      const cell = page.locator('[data-widget-slot]');
      await expect(cell.locator('canvas')).toBeVisible();
      await expect(cell.getByRole('status')).toHaveCount(0);
      await cell.scrollIntoViewIfNeeded();
      const picture = (name: string) => page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/${mode}-${width}-${name}.png` });
      await picture('map');
      await page.getByRole('button', { name: 'Charts', exact: true }).click();
      await expect(page.getByRole('group', { name: / by day\./ }).getByRole('button')).toHaveCount(4);
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);
      await picture('charts');
    });
  }
}

test('Trips holds the place empty until the saved view is known', async ({ page }) => {
  const requests = await installMocks(page, { tripsView: 'map', holdPreferences: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/trips');
  const slot = page.locator(`[data-widget-slot~="${CARD.map}"]`);
  await expect(slot).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByRole('group', { name: 'Trips view' })).toHaveCount(0);
  const before = (await slot.boundingBox())!;
  expect(requests.daily).toHaveLength(0);
  requests.releasePreferences();
  await expect(page.getByRole('button', { name: 'Map', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect((await slot.boundingBox())!.height).toBeCloseTo(before.height, 0);
  expect(requests.daily).toHaveLength(0);
});

for (const chart of [
  { path: '/charging', bars: (page: Page) => page.getByTestId('daily-charge-sessions-chart').getByRole('button'), titles: /Charge Sessions/ },
  { path: '/trips', bars: (page: Page) => page.getByRole('group', { name: / by day\./ }).getByRole('button'), titles: /Driving/ },
]) {
  test(`the expanded chart on ${chart.path} keeps its reset clear of Close`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // Full screen, the window could not be turned below. An iPhone has none anyway.
    await page.addInitScript(() => { Reflect.deleteProperty(Element.prototype, 'requestFullscreen'); });
    await installMocks(page, { sessionRows: true });
    await page.goto(chart.path);
    await chart.bars(page).nth(1).press('Enter');
    await page.getByRole('button', { name: 'Expand chart' }).click();
    await page.setViewportSize({ width: 844, height: 390 });
    const viewer = page.locator('[data-mobile-chart-viewer="true"]');
    await expect(viewer.getByRole('button', { name: 'Clear selection' })).toBeVisible();
    if (process.env.PICS) await page.screenshot({ path: `${process.env.PICS}/viewer${chart.path.replace('/', '-')}.png` });
    // Every one of the chart's own controls can be pressed.
    if (chart.path === '/trips') await viewer.getByRole('button', { name: 'Month', exact: true }).click({ trial: true });
    const boxes = await Promise.all(['Close expanded chart', 'Clear selection'].map((name) => viewer.getByRole('button', { name }).boundingBox()));
    const [close, reset] = boxes as [NonNullable<(typeof boxes)[0]>, NonNullable<(typeof boxes)[0]>];
    expect(reset.x + reset.width <= close.x || reset.y >= close.y + close.height).toBe(true);
    await viewer.getByRole('button', { name: 'Close expanded chart' }).click();
    await expect(viewer).toHaveCount(0);
  });
}

async function installMocks(page: Page, options: {
  /** Null leaves the field out, as an older API does. */
  tripsView?: string | null;
  holdPreferences?: boolean;
  /** Draw invented routes, in open ocean, over plain tiles. */
  routes?: boolean;
  mode?: 'dark' | 'light';
  /** The charts assigned to Trips, in place of the usual ones. */
  tripsCharts?: string[];
  /** List one trip for each day of the chart. */
  tripRows?: boolean;
  /** How many pages of trips to claim. */
  pages?: number;
  /** List the charging sessions, one a day or this many. */
  sessionRows?: boolean | number;
  /** The Trips page to serve, in place of the default. */
  tripsPage?: object;
} = {}) {
  const tripsPage = options.tripsPage ?? trips;
  let tripsView = options.tripsView === undefined ? 'charts' : options.tripsView;
  let releasePreferences = () => {};
  const preferencesReady = options.holdPreferences
    ? new Promise<void>((resolve) => { releasePreferences = resolve; })
    : Promise.resolve();
  const requests = {
    trips: [] as URLSearchParams[],
    map: [] as URLSearchParams[],
    daily: [] as URLSearchParams[],
    saved: [] as string[],
    releasePreferences: () => releasePreferences(),
  };
  await page.routeWebSocket('**/v1/vehicles/live**', (socket) => socket.close());
  await page.route('**/v2/auth/preferences/theme', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { etag: '"theme-dark"' },
    body: JSON.stringify({ schemaVersion: 2, mode: options.mode ?? 'dark', selection: { kind: 'builtin', themeId: 'classic' } }),
  }));
  const chartPicks = chartPickStore();
  await page.route('**/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    if (path === '/v1/auth/bootstrap') {
      return json(route, {
        access_token: UNSIGNED_TOKEN,
        expires_in: 3600,
        default_vehicle_id: 'vehicle-1',
      });
    }
    if (path === '/v1/auth/me') {
      return json(route, { user_id: 'e2e-user', email: 'editor@riviamigo.test', role: 'user', default_vehicle_id: 'vehicle-1' });
    }
    if (path === '/v1/auth/preferences/chart-favorites') {
      return json(route, { chart_favorites: {} });
    }
    if (path === '/v1/auth/preferences/chart-picks') return json(route, chartPicks.save(request));
    if (path === '/v1/auth/preferences/trips-view') {
      tripsView = (request.postDataJSON() as { trips_view: string }).trips_view;
      requests.saved.push(tripsView);
      return json(route, { trips_view: tripsView });
    }
    if (path === '/v1/auth/preferences') {
      await preferencesReady;
      return json(route, {
        chart_picks: chartPicks.picks,
        ...(tripsView === null ? {} : { trips_view: tripsView }),
        units: {
          mode: 'imperial',
          distance_unit: 'miles',
          speed_unit: 'mph',
          temperature_unit: 'fahrenheit',
          pressure_unit: 'psi',
          altitude_unit: 'feet',
          place_radius_unit: 'feet',
          efficiency_display: 'distance_per_energy',
        },
      });
    }
    if (path === '/v1/external/basemap/config' && options.routes) {
      const tiles = (tone: string) => `/v1/external/basemap/${tone}/{z}/{x}/{y}.png`;
      return json(route, {
        enabled: true,
        provider_preference: 'carto',
        resolved_provider: 'carto',
        revision: 'e2e',
        attributions: [{ label: 'Test tiles', url: null }],
        styles: [{ id: 'follow-theme', label: 'Follow appearance', kind: 'raster', light_url: tiles('light'), dark_url: tiles('dark'), perspective_3d: false }],
      });
    }
    const tile = /^\/v1\/external\/basemap\/(light|dark)\//.exec(path);
    if (tile) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from(tile[1] === 'light' ? LIGHT_TILE : DARK_TILE, 'base64') });
    }
    if (path === '/v1/vehicles') {
      return json(route, {
        vehicles: [{
          id: 'vehicle-1',
          user_id: 'e2e-user',
          rivian_vehicle_id: 'rivian-vehicle-1',
          vin: null,
          model: 'R1T',
          year: 2025,
          trim: 'Adventure',
          color: 'Forest Green',
          battery_capacity_kwh: 135,
          display_name: 'Test R1T',
          created_at: '2026-01-01T00:00:00Z',
          images: null,
          membership_role: 'owner',
        }],
      });
    }
    if (/^\/v1\/vehicles\/[^/]+\/images$/.test(path)) return json(route, { all: [] });
    if (path === '/v1/settings/timezone') return json(route, { timezone: TIMEZONE });
    if (path === '/v1/dashboards' && method === 'GET') return json(route, [tripsPage, charging]);
    if (path.startsWith('/v1/dashboards')) return json(route, url.pathname.includes('charging') ? charging : url.pathname.endsWith(CUSTOM) ? { ...tripsPage, slug: CUSTOM, isOwned: true } : tripsPage);
    if (path === '/v1/charts/effective') {
      const slug = url.searchParams.get('dashboard_slug');
      const dashboardSlug = slug === CUSTOM ? 'trips' : slug;
      return json(route, chartSeeds
        .filter((chart) => (options.tripsCharts && dashboardSlug === 'trips'
          ? options.tripsCharts.includes(chart.slug)
          : chart.enabled && chart.definition.placements.some((placement) => placement.dashboardSlug === dashboardSlug)))
        .map((chart, index) => ({
          id: `chart-${index + 1}`,
          ownerId: null,
          slug: chart.slug,
          name: chart.name,
          description: chart.description,
          isDefault: true,
          isLocked: false,
          isEnabled: true,
          baselineRevision: 5,
          config: chart.definition,
        })));
    }
    if (path === '/v1/chart-sources') return json(route, readJson('../../../../packages/dashboards/src/charts/sources/sources.json'));
    if (path === '/v1/trips/daily') {
      requests.daily.push(url.searchParams);
      return json(route, DAYS.map((day, index) => ({
        day_local: day, day_start: `${day}T00:00:00Z`, trip_count: index + 1, distance_miles: 20 + index * 10,
        duration_seconds: 3600, max_speed_mph: 60,
      })));
    }
    if (path === '/v1/trips/map') {
      requests.map.push(url.searchParams);
      if (!options.routes) return json(route, { routes: [], total_trips: 0, missing_route_count: 0 });
      return json(route, {
        routes: [0, 1, 2].map((trip) => ({
          trip_id: `trip-${trip}`,
          started_at: `${DAYS[trip]}T18:00:00Z`,
          coordinates: Array.from({ length: 40 }, (_, step) => [
            -140 + step * 0.01 + trip * 0.05,
            -40 + Math.sin(step / 5 + trip) * 0.06 + trip * 0.05,
          ]),
        })),
        total_trips: 3,
        missing_route_count: 0,
      });
    }
    if (path === '/v1/trips') {
      requests.trips.push(url.searchParams);
      const items = options.tripRows
        ? DAYS.flatMap((day, index) => (`${day}T18:00:00Z` < url.searchParams.get('from')! || `${day}T18:00:00Z` > url.searchParams.get('to')! ? [] : [{
            id: `trip-${index}`, vehicle_id: 'vehicle-1', started_at: `${day}T18:00:00Z`, ended_at: `${day}T19:00:00Z`,
            distance_mi: 20 + index * 10, duration_min: 60, energy_used_kwh: 10, efficiency_wh_mi: 450, max_speed_mph: 60,
            soc_start: 80, soc_end: 70, start_place: 'Sample Home', end_place: `Sample Stop ${index}`, tags: [],
          }]))
        : [];
      return json(route, { items, total: options.pages ? options.pages * 15 : items.length, page: 1, per_page: 15 });
    }
    if (path === '/v1/charging/chart-series') {
      return json(route, {
        sessions: [],
        daily: DAYS.map((day, index) => ({ day_local: day, day_start: `${day}T00:00:00Z`, total_energy_kwh: 30 + index * 5, session_count: 1 })),
        daily_sessions: DAYS.map((day, index) => ({
          session_id: day, day_local: day, day_start: `${day}T00:00:00Z`, started_at: `${day}T12:00:00Z`,
          energy_added_kwh: 30 + index * 5, cost_usd: 4, charger_type: 'ac', location_name: null, cost_group: 'home',
        })),
      });
    }
    if (path === '/v1/charging') {
      const [from, to] = ['from', 'to'].map((end) => url.searchParams.get(end)!);
      const picked = url.searchParams.get('session_day_local');
      const days = DAYS.filter((day) => (picked ? day === picked : `${day}T12:00:00Z` >= from && `${day}T12:00:00Z` <= to));
      const items = options.sessionRows
        ? (typeof options.sessionRows === 'number' ? Array.from({ length: options.sessionRows }, (_, row) => ({ day: DAYS[0]!, id: `session-${row}` })) : days.map((day) => ({ day, id: day }))).map(({ day, id }) => ({
            id, vehicle_id: 'vehicle-1', started_at: `${day}T12:00:00Z`, ended_at: `${day}T13:00:00Z`, session_day_local: day,
            duration_minutes: 60, kwh_added: 30, soc_start: 40, soc_end: 60, charger_type: 'ac', location_name: 'Sample Charger',
          }))
        : [];
      return json(route, { items, total: days.length, page: 1, per_page: 15 });
    }
    if (path === '/v1/places') return json(route, []);
    if (path.endsWith('/trip-tags')) return json(route, []);
    if (path === '/v1/metrics/catalog') return json(route, { metrics: [] });
    if (path === '/v1/charging/summary') return json(route, {});
    if (path === '/v1/efficiency/vs-temp') return json(route, []);
    if (path === '/v1/trips/cost-per-mile') return json(route, NO_DRIVING_COST);
    return json(route, {});
  });
  return requests;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;
}

function json(route: Route, body: unknown) {
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
}
