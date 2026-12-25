import { expect, test, type Page } from '@playwright/test';
import { expectInside, hoverAt, installApiMocks, NARROW_ID, NARROW_TITLE, tap } from './infoPopupHelpers';

/**
 * Info popups (issues #281 and #284) in a browser, with a mouse, a finger, and
 * the keyboard on one device: the rules follow the input in use, not the
 * screen, so each width runs all three.
 */

test.use({ hasTouch: true });

for (const { width, height, theme } of [
  { width: 1280, height: 800, theme: 'dark' },
  { width: 1280, height: 800, theme: 'light' },
  { width: 375, height: 740, theme: 'dark' },
  { width: 375, height: 740, theme: 'light' },
  { width: 320, height: 640, theme: 'dark' },
  { width: 320, height: 640, theme: 'light' },
] as const) {
  test.describe(`${width}px ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height });
      await installApiMocks(page, theme);
    });

    test('mouse: hover anywhere on a card explains it, and a click keeps its job', async ({ page }, info) => {
      await page.goto('/efficiency');
      const overall = widget(page, 'd3000003-0000-0000-0000-000000000006');
      await expect(overall).toContainText('mi/kWh');
      // On the value, not the icon.
      await hoverAt(page, overall, 0.3, 0.7);
      const popup = page.getByRole('tooltip');
      await expect(popup).toContainText('Miles driven for all the energy that left the battery');
      await expect(popup.getByTestId('info-card-numbers')).toHaveText('78.0 kWh used over 57 mi');
      await expectInside(page, popup);
      await page.screenshot({ path: info.outputPath('overall.png') });

      const average = widget(page, 'd3000003-0000-0000-0000-000000000001');
      await hoverAt(page, average, 0.4, 0.6);
      await expect(popup).toHaveCount(1);
      await expect(popup).toContainText('Based on 57 mi of 57 mi driven');
      await expect(popup.getByTestId('info-popup-link')).toContainText('Click to show Efficiency Trend chart');
      await page.screenshot({ path: info.outputPath('average.png') });
      await average.getByTestId('sensor-chip-link').click();
      await expect(popup).toHaveCount(0);
      await expect(page.locator('[data-widget-id="d3000003-0000-0000-0000-000000000005"]')
        .getByRole('button', { name: 'Chart', exact: true })).toContainText('Efficiency Trend');
    });

    test('touch: the "i" explains, the last line goes there, and scrolling closes', async ({ page }, info) => {
      await page.goto('/trips');
      const average = widget(page, 'd5000005-0000-0000-0000-000000000003');
      await expect(average).toContainText('mi/kWh');
      const mark = average.getByRole('button', { name: 'About Avg Efficiency' });
      await tap(page, mark);
      const popup = page.getByRole('dialog', { name: 'Avg Efficiency' });
      await expect(popup).toContainText('across all trips in this range.');
      const go = popup.getByRole('button', { name: 'Open Trip History' });
      expect((await go.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expectInside(page, popup);
      await page.screenshot({ path: info.outputPath('trips-touch.png') });

      // The rest of the popup does nothing.
      await tap(page, popup.getByTestId('info-card-numbers'));
      await expect(popup).toBeVisible();

      // Outside the card and the popup closes it.
      await page.touchscreen.tap(width / 2, 4);
      await expect(popup).toHaveCount(0);

      // Scrolling the card closes it.
      await tap(page, mark);
      await expect(popup).toBeVisible();
      await average.evaluate((element) => {
        let scroller: Element | null = element;
        while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 200 && getComputedStyle(scroller).overflowY !== 'visible' && getComputedStyle(scroller).overflowY !== 'hidden')) scroller = scroller.parentElement;
        (scroller ?? document.scrollingElement!).scrollBy(0, 120);
      });
      await expect(popup).toHaveCount(0);

      // The button follows the link.
      await tap(page, mark);
      await tap(page, go);
      await expect(popup).toHaveCount(0);
      await expect(widget(page, 'd5000005-0000-0000-0000-000000000006')).toBeInViewport();
    });

    test('touch: a card without a link opens from anywhere; a linked one follows its link', async ({ page }) => {
      await page.goto('/efficiency');
      const overall = widget(page, 'd3000003-0000-0000-0000-000000000006');
      await expect(overall).toContainText('mi/kWh');
      await overall.scrollIntoViewIfNeeded();
      const box = (await overall.boundingBox())!;
      await page.touchscreen.tap(box.x + box.width * 0.3, box.y + box.height * 0.7);
      await expect(page.getByRole('tooltip')).toContainText('driving and parked');
      await page.keyboard.press('Escape');

      const average = widget(page, 'd3000003-0000-0000-0000-000000000001');
      await average.scrollIntoViewIfNeeded();
      const linked = (await average.boundingBox())!;
      await page.touchscreen.tap(linked.x + linked.width * 0.4, linked.y + linked.height * 0.6);
      await expect(page.getByTestId('info-card')).toHaveCount(0);
      await expect(page.locator('[data-widget-id="d3000003-0000-0000-0000-000000000005"]')
        .getByRole('button', { name: 'Chart', exact: true })).toContainText('Efficiency Trend');
    });

    test('keyboard: Tab reaches a card, focus explains it, Escape closes', async ({ page }) => {
      await page.goto('/efficiency');
      const average = widget(page, 'd3000003-0000-0000-0000-000000000001');
      await expect(average).toContainText('mi/kWh');
      const link = average.getByTestId('sensor-chip-link');
      for (let presses = 0; presses < 80 && !(await link.evaluate((node) => node === document.activeElement)); presses += 1) {
        await page.keyboard.press('Tab');
      }
      await expect(link).toBeFocused();
      await expect(page.getByRole('tooltip')).toContainText('Select to show Efficiency Trend chart');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await page.keyboard.press('Tab');
      await expect(average.getByRole('button', { name: 'About Avg Consumption (net)' })).toBeFocused();
      await expect(page.getByRole('tooltip')).toBeVisible();
    });

    test('a narrow card keeps its icons and says why it has no value', async ({ page }, info) => {
      await page.goto('/efficiency');
      const card = widget(page, NARROW_ID).getByTestId('sensor-chip');
      await card.scrollIntoViewIfNeeded();
      const mark = card.getByRole('button', { name: `About ${NARROW_TITLE}` });
      const outer = (await card.boundingBox())!;
      for (const icon of [mark, card.getByTestId('sensor-chip-link-icon')]) {
        const box = (await icon.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(10);
        expect(box.x).toBeGreaterThanOrEqual(outer.x);
        expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width);
      }
      await tap(page, mark);
      const popup = page.getByRole('dialog', { name: NARROW_TITLE });
      await expect(popup).toContainText(NARROW_TITLE);
      await expect(popup).toContainText('No charging session has both the energy delivered');
      await expectInside(page, popup);
      await page.screenshot({ path: info.outputPath('narrow.png') });
    });

    test('Health: tiles explain on the first tap and go on the second; rows explain on hover', async ({ page }, info) => {
      await page.goto('/vehicle-health');
      const tile = page.getByTestId('health-tile-tires');
      await expect(tile).toContainText('Normal');
      await tap(page, tile);
      const popup = page.getByRole('dialog', { name: 'Tire pressure' });
      await expect(popup.getByRole('button', { name: 'Tap again to open Tire Pressure' })).toBeVisible();
      await expectInside(page, popup);
      await page.screenshot({ path: info.outputPath('health-tile.png') });
      await tap(page, tile);
      await expect(popup).toHaveCount(0);
      await expect(page.locator('#health-tire-pressure')).toBeFocused();

      const row = page.locator('[data-info-popup]', { hasText: 'Vehicle mass' }).last();
      await row.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await row.hover();
      await expect(page.getByRole('tooltip')).toContainText("Rivian hasn't sent a mass estimate yet.");
      await expectInside(page, page.getByRole('tooltip'));
      await page.screenshot({ path: info.outputPath('health-line.png') });
      await page.mouse.move(0, 0);

      const panel = page.locator('[data-info-popup]', { has: page.getByText('HV Thermal Activity', { exact: true }) }).last();
      await panel.scrollIntoViewIfNeeded();
      await panel.hover();
      await expect(page.getByRole('tooltip')).toBeVisible();
      await page.screenshot({ path: info.outputPath('health-panel.png') });
    });

    test('Overview: a stat row without a reading says why', async ({ page }, info) => {
      await page.goto('/');
      const row = page.locator('[data-info-popup]', { hasText: /12V|Outside|Cabin/ }).first();
      await row.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await row.hover();
      await expect(page.getByRole('tooltip')).toContainText('Why');
      await expectInside(page, page.getByRole('tooltip'));
      await page.screenshot({ path: info.outputPath('overview.png') });
    });
  });
}

test('edit mode has no info popups', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installApiMocks(page, 'dark');
  await page.goto('/efficiency');
  await expect(page.getByTestId('info-mark').first()).toBeVisible();
  await page.getByRole('button', { name: /edit/i }).first().click();
  const frame = page.locator('[data-widget-frame="edit"][data-widget-id="d3000003-0000-0000-0000-000000000006"]');
  await expect(frame).toBeVisible();
  await expect(frame.getByTestId('info-mark')).toHaveCount(0);
  await frame.hover();
  await expect(page.getByTestId('info-card')).toHaveCount(0);
});

function widget(page: Page, id: string) {
  return page.locator(`[data-widget-id="${id}"]`);
}
