/**
 * The `decimals` card option: how many places a card's figures show. Without
 * it each figure keeps its own automatic form.
 */
export type CardDecimals = 0 | 1 | 2 | 3;

export const DECIMAL_CHOICES: readonly CardDecimals[] = [0, 1, 2, 3];

/** Options are stored untyped, so anything but a listed choice counts as unset. */
export function readDecimals(options: Record<string, unknown> | undefined): CardDecimals | undefined {
  return DECIMAL_CHOICES.find((choice) => choice === options?.decimals);
}

const COUNT_METRICS: ReadonlySet<string> = new Set(['total_trips', 'charging_sessions']);

/** A metric or value path that counts things, such as sessions or trips. */
export function isCountFigure(name: string) {
  return name.endsWith('_count') || COUNT_METRICS.has(name);
}

/** The decimals for the figure called `name`; a count stays a whole number. */
export function figureDigits(name: string, decimals: CardDecimals | undefined) {
  return isCountFigure(name) ? undefined : decimals;
}

/**
 * `charging_cycles` arrives rounded down. A card that shows decimals reads the
 * exact figure in its place, or keeps the rounded one if the API has no other.
 */
export function withExactCycles<T extends { charging_cycles?: number | null; charging_cycles_exact?: number | null }>(
  summary: T | null | undefined,
  decimals: CardDecimals | undefined,
): T | null | undefined {
  const exact = summary?.charging_cycles_exact;
  if (!summary || !decimals || typeof exact !== 'number' || !Number.isFinite(exact)) return summary;
  return { ...summary, charging_cycles: exact };
}
