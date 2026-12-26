export type ColdLimit = 'regen' | 'acceleration' | 'power';

/** Why the cold makes the vehicle hold back. */
export const COLD_LIMIT_REASON = "A cold battery can't take in or give out as much power";

/** What each limit feels like from the driver's seat. Acceleration and power feel the same, so they share a line. */
export function coldLimitEffects(limits: readonly ColdLimit[]): string[] {
  const slower = limits.filter((limit) => limit !== 'regen');
  return [
    ...(limits.includes('regen') ? ['With less regen, it slows down less when you lift off the pedal, so you may need the brake more.'] : []),
    ...(slower.length ? [`With less ${slower.join(' and ')}, it feels slower when you press the pedal hard.`] : []),
  ];
}

export const COLD_LIMIT_TIP = 'It clears as the battery warms up. Preconditioning before you leave helps.';
