/**
 * Number of route colors in the map palette (`--rm-map-route-0` through
 * `--rm-map-route-5`).
 */
export const ROUTE_COLOR_COUNT = 6;

/**
 * Picks the palette slot for a newly selected route. It takes the first slot
 * no other selected route uses. When every slot is taken it reuses the
 * least-used slot (the first on a tie), so routes already drawn keep theirs.
 */
export function pickRouteColorSlot(usedSlots: readonly number[], paletteSize: number = ROUTE_COLOR_COUNT): number {
  const counts = new Array<number>(paletteSize).fill(0);
  for (const slot of usedSlots) {
    if (slot >= 0 && slot < paletteSize) counts[slot] = (counts[slot] ?? 0) + 1;
  }
  let best = 0;
  for (let slot = 1; slot < paletteSize; slot += 1) {
    if (counts[slot]! < counts[best]!) best = slot;
  }
  return best;
}

/**
 * The order to use the palette in where colors touch. In map order two
 * neighbors (amber, coral) look alike in Classic; this order keeps neighbors
 * apart in every theme.
 */
export const ROUTE_COLOR_ROTATION = [0, 3, 4, 2, 1, 5] as const;

/**
 * Palette slots for the pieces of consecutive bars, given each bar's piece
 * count. The rotation carries on from bar to bar, and a bar that would open in
 * the same color as the last one with pieces skips a step.
 */
export function rotateRouteColorSlots(pieceCounts: readonly number[]): number[][] {
  const slotAt = (step: number) => ROUTE_COLOR_ROTATION[step % ROUTE_COLOR_ROTATION.length]!;
  let step = 0;
  let previousFirst: number | undefined;
  return pieceCounts.map((count) => {
    if (count <= 0) return [];
    if (slotAt(step) === previousFirst) step += 1;
    previousFirst = slotAt(step);
    return Array.from({ length: count }, () => slotAt(step++));
  });
}
