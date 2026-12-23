import { describe, expect, it } from 'vitest';
import { efficiencyAxisTicks } from '@riviamigo/ui/charts';

const labels = (values: Array<number | null>) =>
  efficiencyAxisTicks(values).map((tick) => tick.toFixed(Math.abs(tick) >= 10 ? 0 : 1));

describe('efficiencyAxisTicks', () => {
  it.each([
    [[1.12, 1.18, 1.27], ['1.1', '1.2', '1.3']],
    [[1.2], ['1.1', '1.2', '1.3']],
    [[1.13, null, 1.36], ['1.1', '1.2', '1.3', '1.4']],
    [[0.8, 3.1], ['0.5', '1.0', '1.5', '2.0', '2.5', '3.0', '3.5']],
    [[312.2, 312.9], ['312', '313']],
  ])('labels %j without repeats', (values, expected) => {
    expect(labels(values)).toEqual(expected);
    expect(new Set(labels(values)).size).toBe(expected.length);
  });

  it('covers every reading and has no ticks without one', () => {
    const ticks = efficiencyAxisTicks([9.6, 10.4]);
    expect(ticks[0]).toBeLessThanOrEqual(9.6);
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(10.4);
    expect(efficiencyAxisTicks([null])).toEqual([]);
  });
});
