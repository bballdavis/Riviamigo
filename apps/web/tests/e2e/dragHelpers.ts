import type { Locator, Page } from '@playwright/test';

export interface Point { x: number; y: number }

export async function centerOf(locator: Locator): Promise<Point> {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * A real finger, sent through the browser's input pipeline (CDP), so
 * `touch-action`, scrolling and pointer events behave as they do on a phone.
 * Needs a `hasTouch` context.
 */
export async function finger(page: Page) {
  const client = await page.context().newCDPSession(page);
  let at: Point = { x: 0, y: 0 };
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: Point[]) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  return {
    async down(point: Point) { at = point; await send('touchStart', [point]); },
    async move(to: Point, steps = 12) {
      const from = at;
      for (let step = 1; step <= steps; step += 1) {
        await send('touchMove', [{ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }]);
      }
      at = to;
    },
    async up() { await send('touchEnd', []); },
    async cancel() { await send('touchCancel', []); },
  };
}
