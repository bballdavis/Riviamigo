import { expect, test } from '@playwright/test';
import { installApiMocks } from './infoPopupHelpers';

/** Each tire's warning sits at the right end of its reading's row, whole and lined up with the others. */
// The sample vehicle's target is 40 psi.
const CASES = {
  low: { status: { tire_fl_psi: 37, tire_fr_psi: 37, tire_rl_psi: 37.3, tire_rr_psi: 36.6 }, flagged: 4 },
  mixed: { status: { tire_fl_psi: 40, tire_fr_psi: 33.2, tire_rl_psi: 39.6, tire_rr_psi: 36.6 }, flagged: 2 },
} as const;

const SEEN = { ever_seen: true, last_seen_at: '2026-12-01T14:00:00Z', latest_event_at: null, availability: 'current', reason_code: null };
const field_availability = Object.fromEntries(
  ['fl', 'fr', 'rl', 'rr'].flatMap((wheel) => ['psi', 'status', 'valid'].map((field) => [`tire_${wheel}_${field}`, SEEN])),
);

for (const theme of ['light', 'dark'] as const) {
  for (const pressureUnit of ['psi', 'kpa'] as const) {
    for (const [name, { status, flagged }] of Object.entries(CASES)) {
      test(`${name} tires in ${pressureUnit}, ${theme}`, async ({ page }, info) => {
        await installApiMocks(page, theme, { model: 'R1S', pressureUnit, status: { ...status, field_availability } });
        await page.goto('/vehicle-health');
        const card = page.locator('#health-tire-pressure');
        const badges = card.getByTestId('tire-badge');
        await expect(badges).toHaveCount(4);
        await expect(badges.filter({ hasText: / low$/ })).toHaveCount(flagged);
        // The badge says it in the same color as the reading above it.
        expect(await card.getByTestId('sensor-chip').evaluateAll((chips) => chips.every((chip) => {
          const tone = (node: Element) => [...node.classList].find((name) => name.startsWith('text-status-'));
          const value = tone(chip.querySelector('[data-testid="sensor-chip-amount"]')!.parentElement!);
          return value !== undefined && value !== 'text-status-info'
            && value === tone(chip.querySelector('[data-testid="tire-badge"]')!.firstElementChild!);
        }))).toBe(true);
        await expect(card.getByTestId('tire-target-note')).not.toContainText('below target');
        for (const width of [320, 360, 375, 390, 470, 768, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          await expect.poll(() => card.evaluate((root) => {
            const chips = [...root.querySelectorAll('[data-testid="sensor-chip"]')];
            const tops = chips.map((chip) => chip.querySelector('[data-testid="tire-badge"]')!.getBoundingClientRect().top);
            const inside = chips.every((chip) => {
              const outer = chip.getBoundingClientRect();
              const badge = chip.querySelector('[data-testid="tire-badge"]')!.firstElementChild!.getBoundingClientRect();
              const value = chip.querySelector('[data-testid="sensor-chip-amount"]')!.getBoundingClientRect();
              // Only the narrowest phones put it under the reading.
              const placed = innerWidth < 375
                ? badge.top >= value.bottom - 4
                : badge.left >= value.right && badge.top >= value.top - 4 && badge.bottom <= value.bottom + 4
                  && Math.abs(outer.right - badge.right - 13) < 2;
              return placed && badge.right <= outer.right - 8 && badge.bottom <= outer.bottom - 8 && badge.height < 30;
            });
            return inside && Math.abs(tops[0]! - tops[1]!) < 1 && Math.abs(tops[2]! - tops[3]!) < 1;
          }), { message: `${width}px` }).toBe(true);
          // No gap under the tires when the section beside them is taller.
          expect(await card.evaluate((root) =>
            root.getBoundingClientRect().bottom - root.querySelector('[data-testid="tire-grid"]')!.getBoundingClientRect().bottom,
          )).toBeLessThan(26);
          if (width === 320 || width === 375 || width === 390 || width === 470 || width === 1280) await card.screenshot({ path: info.outputPath(`${width}.png`) });
        }
      });
    }
  }
}
