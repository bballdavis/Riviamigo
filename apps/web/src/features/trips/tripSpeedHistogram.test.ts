import { describe, expect, it } from 'vitest';
import { buildSpeedHistogram, MAX_READING_SECONDS, type SpeedReading } from './tripSpeedHistogram';

const total = (bins: ReturnType<typeof buildSpeedHistogram>) => bins.reduce((sum, bin) => sum + bin.duration_seconds, 0);
const band = (bins: ReturnType<typeof buildSpeedHistogram>, label: string) => bins.find((bin) => bin.label === label);

describe('buildSpeedHistogram', () => {
  it.each([1, 10, 60])('adds up to the trip duration with readings %i s apart', (spacing) => {
    const duration = 1_800;
    const readings: SpeedReading[] = [];
    for (let elapsed_s = 0; elapsed_s < duration; elapsed_s += spacing) {
      readings.push({ elapsed_s, speed_mph: (elapsed_s / spacing) % 70 });
    }
    const seconds = total(buildSpeedHistogram(readings, 1));
    expect(seconds).toBeLessThanOrEqual(duration);
    expect(seconds).toBeGreaterThan(duration * 0.96);
  });

  it('gives each reading the time until the next one', () => {
    const bins = buildSpeedHistogram([
      { elapsed_s: 0, speed_mph: 12 },
      { elapsed_s: 4, speed_mph: 32 },
      { elapsed_s: 34, speed_mph: 12 },
    ], 2);
    expect(band(bins, '10-15')).toMatchObject({ count: 2, duration_seconds: 6, sample_elapsed_s: 0 });
    expect(band(bins, '30-35')).toMatchObject({ count: 1, duration_seconds: 30, sample_elapsed_s: 4 });
  });

  it('does not put a long silence into one band', () => {
    const bins = buildSpeedHistogram([
      { elapsed_s: 0, speed_mph: 62 },
      { elapsed_s: 3 * 3600, speed_mph: 20 },
    ], 1);
    expect(band(bins, '60-65')?.duration_seconds).toBe(MAX_READING_SECONDS);
    expect(total(bins)).toBe(MAX_READING_SECONDS + 1);
  });

  it('counts a stop at a light in full', () => {
    const bins = buildSpeedHistogram([
      { elapsed_s: 0, speed_mph: 0 },
      { elapsed_s: 165, speed_mph: 12 },
    ], 1);
    expect(band(bins, '0-5')?.duration_seconds).toBe(165);
  });

  it('sorts readings and counts the same second once', () => {
    const bins = buildSpeedHistogram([
      { elapsed_s: 20, speed_mph: 22 },
      { elapsed_s: 0, speed_mph: 2 },
      { elapsed_s: 10, speed_mph: 2 },
      { elapsed_s: 10, speed_mph: 12 },
    ], 1);
    expect(bins.map((bin) => bin.duration_seconds)).toEqual([10, 0, 10, 0, 1, 0]);
    expect(total(bins)).toBe(21);
  });

  it('skips rows with no usable speed or time, without losing the time they cover', () => {
    const bins = buildSpeedHistogram([
      { elapsed_s: 0, speed_mph: 42 },
      { elapsed_s: 5, speed_mph: null },
      { elapsed_s: 6, speed_mph: -1 },
      { elapsed_s: Number.NaN, speed_mph: 80 },
      { elapsed_s: 10, speed_mph: 42 },
    ], 1);
    expect(band(bins, '40-45')).toMatchObject({ count: 2, duration_seconds: 11 });
    expect(total(bins)).toBe(11);
  });

  it('has no bands without speed readings', () => {
    expect(buildSpeedHistogram([])).toEqual([]);
    expect(buildSpeedHistogram([{ elapsed_s: 0, speed_mph: null }])).toEqual([]);
  });

  it('uses bands in the display unit', () => {
    const bins = buildSpeedHistogram(
      [{ elapsed_s: 0, speed_mph: 45 }, { elapsed_s: 10, speed_mph: 30 }], 1, (mph) => mph * 1.609344, 10,
    );
    expect(band(bins, '70-80')?.duration_seconds).toBe(10);
    expect(band(bins, '40-50')?.duration_seconds).toBe(1);
  });
});
