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

/** The palette slot for a bar's nth piece. Every bar starts at the first color. */
export function stackedRouteColorSlot(index: number): number {
  return ROUTE_COLOR_ROTATION[index % ROUTE_COLOR_ROTATION.length]!;
}
