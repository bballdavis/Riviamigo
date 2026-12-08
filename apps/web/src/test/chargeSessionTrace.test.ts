import { describe, expect, it } from 'vitest';
import {
  batteryAxisRange,
  buildChargeSessionTrace,
  interpolateBattery,
  localLinearTrend,
  thinForDisplay,
  trendSigmaMs,
} from '../../../../packages/dashboards/src/widgets/chart/chargeSessionTrace';

const T0 = Date.parse('2026-11-20T08:00:00Z');
const at = (seconds: number) => T0 + seconds * 1000;

describe('charge session trace', () => {
  it('follows a straight ramp exactly and clamps below zero', () => {
    const ramp = Array.from({ length: 20 }, (_, index) => ({ t: at(index * 15), value: index * 5 }));
    const trend = localLinearTrend(ramp, [at(60), at(150)], 40_000);
    expect(trend[0]).toBeCloseTo(20, 6);
    expect(trend[1]).toBeCloseTo(50, 6);

    const falling = [
      { t: at(0), value: 10 },
      { t: at(15), value: 5 },
      { t: at(30), value: 0 },
    ];
    expect(localLinearTrend(falling, [at(45)], 40_000)[0]).toBe(0);
  });

  it('breaks the trend across gaps without readings', () => {
    const samples = [
      { t: at(0), value: 10 },
      { t: at(15), value: 10 },
      { t: at(3600), value: 10 },
    ];
    expect(localLinearTrend(samples, [at(1800)], 40_000)).toEqual([null]);
  });

  it('widens the trend for sparse readings', () => {
    const dense = Array.from({ length: 5 }, (_, index) => ({ t: at(index * 15), value: 1 }));
    const sparse = Array.from({ length: 5 }, (_, index) => ({ t: at(index * 300), value: 1 }));
    expect(trendSigmaMs(dense)).toBe(40_000);
    expect(trendSigmaMs(sparse)).toBe(450_000);
  });

  it('thins readings for display but keeps both ends and the peak', () => {
    const samples = Array.from({ length: 1000 }, (_, index) => ({
      t: at(index * 15),
      value: index === 437 ? 250 : 100 + Math.sin(index / 20) * 20,
    }));
    const kept = thinForDisplay(samples, 80);
    expect(kept.length).toBeGreaterThanOrEqual(80);
    expect(kept.length).toBeLessThanOrEqual(81);
    expect(kept[0]!.t).toBe(at(0));
    expect(kept[kept.length - 1]!.t).toBe(at(999 * 15));
    expect(kept.some((sample) => sample.value === 250)).toBe(true);
  });

  it('joins battery readings straight and leaves long gaps open', () => {
    const battery = [
      { t: at(0), value: 20 },
      { t: at(600), value: 30 },
      { t: at(600 + 3600), value: 40 },
    ];
    expect(interpolateBattery(battery, [at(-60), at(300), at(1800), at(4200)])).toEqual([
      null,
      25,
      null,
      40,
    ]);
  });

  it('frames the battery axis in tens', () => {
    expect(batteryAxisRange([22, 61.4])).toEqual([20, 70]);
    expect(batteryAxisRange([99, 100])).toEqual([90, 100]);
    expect(batteryAxisRange([null])).toBeNull();
  });

  it('prefers measured readings and adds battery-only positions away from them', () => {
    const trace = buildChargeSessionTrace({
      curve: [],
      readings: {
        started_at: '2026-11-20T08:00:00Z',
        ended_at: '2026-11-20T08:10:00Z',
        power_source: 'parallax_breakdown',
        power: [
          { ts: '2026-11-20T08:00:30Z', kw: 100 },
          { ts: '2026-11-20T08:01:00Z', kw: 110 },
          { ts: '2026-11-20T08:01:30Z', kw: 120 },
        ],
        battery: [
          { ts: '2026-11-20T08:01:00Z', soc: 50 },
          { ts: '2026-11-20T08:09:00Z', soc: 60 },
        ],
        thinned: false,
      },
      startedAt: '2026-11-20T08:00:00Z',
      displayPoints: 100,
    });
    expect(trace.kind).toBe('measured');
    expect(trace.xs).toEqual([at(30), at(60), at(90), at(540)]);
    expect(trace.readings).toEqual([100, 110, 120, null]);
    expect(trace.battery[3]).toBe(60);
    expect(trace.trend[3]).toBeNull();
  });

  it('drops transient 0% wake-from-sleep battery glitches from the trace and axis', () => {
    const trace = buildChargeSessionTrace({
      curve: [],
      readings: {
        started_at: '2026-11-20T08:00:00Z',
        ended_at: '2026-11-20T08:30:00Z',
        power_source: 'parallax_power',
        power: [
          { ts: '2026-11-20T08:00:30Z', kw: 50 },
          { ts: '2026-11-20T08:14:45Z', kw: 150 },
          { ts: '2026-11-20T08:29:00Z', kw: 50 },
          { ts: '2026-11-20T08:29:05Z', kw: 0 },
        ],
        battery: [
          { ts: '2026-11-20T08:00:30Z', soc: 19.3 },
          { ts: '2026-11-20T08:29:00Z', soc: 84.9 },
          { ts: '2026-11-20T08:40:00Z', soc: 0 },
        ],
        thinned: false,
      },
      startedAt: '2026-11-20T08:00:00Z',
      displayPoints: 100,
    });
    expect(trace.xs[trace.xs.length - 1]).toBe(at(29 * 60 + 5));
    const battery = trace.battery.filter((value): value is number => value != null);
    expect(battery).toHaveLength(3);
    expect(battery[0]).toBeCloseTo(19.3, 6);
    expect(battery[1]).toBeCloseTo(52.1, 6);
    expect(battery[2]).toBeCloseTo(84.9, 6);
    expect(trace.batteryRange).toEqual([10, 90]);
  });
});
