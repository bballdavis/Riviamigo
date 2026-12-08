import type { ChargeCurvePoint, ChargeSessionReadings } from '@riviamigo/types';

/**
 * Builds the session charging trace (GitHub issue 137): the power readings as
 * points, a trend drawn through them, and the battery level on the right
 * axis. Readings keep the measured shape visible; the trend is a weighted
 * local linear fit, so it follows ramps and the taper without the overshoot
 * or plateaus a spline through one-minute buckets produced.
 */

export type ChargeTraceReadingKind = 'measured' | 'graph' | 'estimated';

export interface ChargeTraceSample {
  /** Milliseconds since the epoch. */
  t: number;
  value: number;
}

export interface ChargeSessionTrace {
  kind: ChargeTraceReadingKind | null;
  /** Sorted, unique x positions in milliseconds. */
  xs: number[];
  /** Readings drawn as points, thinned for display; null where none is drawn. */
  readings: Array<number | null>;
  /** The power trend through every reading; null across gaps without readings. */
  trend: Array<number | null>;
  /** Battery level, joined straight between readings; null outside them. */
  battery: Array<number | null>;
  /** A right-axis range that frames the battery change in whole tens. */
  batteryRange: [number, number] | null;
  /** A charge-rate range from 0 kW to just above the highest reading or trend. */
  powerRange: [number, number] | null;
  peakKw: number | null;
}

/** A battery reading this close to a power reading adds no x position of its own. */
const BATTERY_X_MERGE_MS = 90_000;
/** The battery line is not drawn across a gap longer than this. */
const BATTERY_MAX_GAP_MS = 45 * 60_000;
const MIN_SIGMA_MS = 40_000;
const MAX_SIGMA_MS = 10 * 60_000;

function finiteSamples(samples: ChargeTraceSample[]) {
  return samples
    .filter((sample) => Number.isFinite(sample.t) && Number.isFinite(sample.value))
    .sort((left, right) => left.t - right.t);
}

/**
 * Strips non-finite/out-of-range battery readings and transient 0% wake-from-sleep
 * dropouts whenever positive battery readings exist in the session.
 */
export function sanitizeBatterySamples(samples: ChargeTraceSample[]) {
  const valid = finiteSamples(samples).filter(
    (sample) => sample.value >= 0 && sample.value <= 100
  );
  return valid.some((sample) => sample.value > 0)
    ? valid.filter((sample) => sample.value > 0)
    : valid;
}

function medianSpacing(samples: ChargeTraceSample[]) {
  if (samples.length < 2) return null;
  const gaps = samples
    .slice(1)
    .map((sample, index) => sample.t - samples[index]!.t)
    .filter((gap) => gap > 0)
    .sort((left, right) => left - right);
  return gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)]! : null;
}

/**
 * Kernel width for the trend: wide enough to bridge a few readings. Estimates
 * from battery steps are noisier than measured power, so they get a wider one.
 */
export function trendSigmaMs(samples: ChargeTraceSample[], estimated = false) {
  const spacing = medianSpacing(samples) ?? 60_000;
  const sigma = estimated ? Math.max(120_000, spacing * 2.5) : spacing * 1.5;
  return Math.min(MAX_SIGMA_MS, Math.max(MIN_SIGMA_MS, sigma));
}

/**
 * Gaussian-weighted local linear regression of `samples`, evaluated at `xs`.
 * Positions with no sample within three kernel widths get null, so the trend
 * breaks across gaps instead of inventing a value. Negative fits clamp to 0.
 */
export function localLinearTrend(
  samples: ChargeTraceSample[],
  xs: number[],
  sigmaMs: number
): Array<number | null> {
  const sorted = finiteSamples(samples);
  if (sorted.length === 0 || !(sigmaMs > 0)) return xs.map(() => null);
  const reach = sigmaMs * 3;
  let low = 0;
  return xs.map((x) => {
    while (low < sorted.length && sorted[low]!.t < x - reach) low += 1;
    let sw = 0;
    let swx = 0;
    let swy = 0;
    let swxx = 0;
    let swxy = 0;
    for (let index = low; index < sorted.length && sorted[index]!.t <= x + reach; index += 1) {
      const sample = sorted[index]!;
      const dx = (sample.t - x) / sigmaMs;
      const weight = Math.exp(-0.5 * dx * dx);
      sw += weight;
      swx += weight * dx;
      swy += weight * sample.value;
      swxx += weight * dx * dx;
      swxy += weight * dx * sample.value;
    }
    if (sw === 0) return null;
    const denominator = sw * swxx - swx * swx;
    // With one effective sample (or all at one time) fall back to the mean.
    const fit =
      Math.abs(denominator) < 1e-9 * sw * sw
        ? swy / sw
        : (swxx * swy - swx * swxy) / denominator;
    return Math.max(0, fit);
  });
}

/**
 * Largest-triangle-three-buckets downsampling: keeps the points that carry
 * the most visual shape, plus the first, last and highest reading.
 */
export function thinForDisplay(samples: ChargeTraceSample[], target: number): ChargeTraceSample[] {
  const sorted = finiteSamples(samples);
  if (target < 3 || sorted.length <= target) return sorted;
  const kept: ChargeTraceSample[] = [sorted[0]!];
  const bucketSize = (sorted.length - 2) / (target - 2);
  let anchor = sorted[0]!;
  for (let bucket = 0; bucket < target - 2; bucket += 1) {
    const start = Math.floor(bucket * bucketSize) + 1;
    const end = Math.min(Math.floor((bucket + 1) * bucketSize) + 1, sorted.length - 1);
    const nextStart = end;
    const nextEnd = Math.min(Math.floor((bucket + 2) * bucketSize) + 1, sorted.length);
    let avgT = 0;
    let avgV = 0;
    const nextCount = Math.max(1, nextEnd - nextStart);
    for (let index = nextStart; index < nextStart + nextCount && index < sorted.length; index += 1) {
      avgT += sorted[index]!.t;
      avgV += sorted[index]!.value;
    }
    avgT /= nextCount;
    avgV /= nextCount;
    let best = sorted[start]!;
    let bestArea = -1;
    for (let index = start; index < end; index += 1) {
      const candidate = sorted[index]!;
      const area = Math.abs(
        (anchor.t - avgT) * (candidate.value - anchor.value) -
          (anchor.t - candidate.t) * (avgV - anchor.value)
      );
      if (area > bestArea) {
        bestArea = area;
        best = candidate;
      }
    }
    kept.push(best);
    anchor = best;
  }
  kept.push(sorted[sorted.length - 1]!);
  const peak = sorted.reduce((highest, sample) => (sample.value > highest.value ? sample : highest));
  if (!kept.includes(peak)) {
    kept.push(peak);
    kept.sort((left, right) => left.t - right.t);
  }
  return kept;
}

/** Straight-line battery level at each x, null outside the readings or across long gaps. */
export function interpolateBattery(
  samples: ChargeTraceSample[],
  xs: number[]
): Array<number | null> {
  const sorted = finiteSamples(samples);
  if (sorted.length === 0) return xs.map(() => null);
  let index = 0;
  return xs.map((x) => {
    if (x < sorted[0]!.t || x > sorted[sorted.length - 1]!.t) return null;
    while (index < sorted.length - 1 && sorted[index + 1]!.t < x) index += 1;
    const left = sorted[index]!;
    if (left.t === x) return left.value;
    const right = sorted[index + 1];
    if (!right) return left.t === x ? left.value : null;
    if (right.t === x) return right.value;
    if (right.t - left.t > BATTERY_MAX_GAP_MS) return null;
    const share = (x - left.t) / (right.t - left.t);
    return left.value + (right.value - left.value) * share;
  });
}

/** Frames the battery change in whole tens, at least 10 points tall, within 0–100. */
export function batteryAxisRange(values: Array<number | null>): [number, number] | null {
  const finite = values.filter((value): value is number => value != null && Number.isFinite(value));
  if (finite.length === 0) return null;
  let low = Math.max(0, Math.floor((Math.min(...finite) - 2) / 10) * 10);
  let high = Math.min(100, Math.ceil((Math.max(...finite) + 2) / 10) * 10);
  if (high - low < 10) {
    if (high + 10 <= 100) high = low + 10;
    else low = high - 10;
  }
  return [low, high];
}

/** A round axis top a little above `highest`: 12 → 14, 207 → 220. */
export function powerAxisMax(highest: number) {
  const padded = highest * 1.05;
  const magnitude = 10 ** Math.floor(Math.log10(padded));
  const step = padded / magnitude > 5 ? magnitude : magnitude / 5;
  return Math.ceil(padded / step) * step;
}

function curveTimestamp(startMs: number, point: ChargeCurvePoint) {
  return point.minutes_elapsed == null ? Number.NaN : startMs + point.minutes_elapsed * 60_000;
}

function powerFromCurve(curve: ChargeCurvePoint[], startMs: number | null) {
  if (startMs == null) return { samples: [] as ChargeTraceSample[], kind: null };
  const timed = curve.filter(
    (point) => point.minutes_elapsed != null && Number.isFinite(point.power_kw)
  );
  const recorded = timed.filter((point) => point.power_method === 'recorded').length;
  return {
    samples: timed.map((point) => ({
      t: curveTimestamp(startMs, point),
      value: Math.abs(point.power_kw),
    })),
    kind: (recorded * 2 >= timed.length ? 'measured' : 'estimated') as ChargeTraceReadingKind,
  };
}

export function buildChargeSessionTrace({
  curve,
  readings,
  startedAt,
  displayPoints,
}: {
  curve: ChargeCurvePoint[];
  readings: ChargeSessionReadings | null | undefined;
  startedAt: string | null;
  displayPoints: number;
}): ChargeSessionTrace {
  const startMs = startedAt ? Date.parse(startedAt) : Number.NaN;
  const start = Number.isFinite(startMs) ? startMs : null;

  let kind: ChargeTraceReadingKind | null;
  let power: ChargeTraceSample[];
  const measured = finiteSamples(
    (readings?.power ?? []).map((reading) => ({
      t: Date.parse(reading.ts),
      value: Math.abs(reading.kw),
    }))
  );
  if (measured.length >= 3) {
    power = measured;
    kind = readings?.power_source === 'charge_graph' ? 'graph' : 'measured';
  } else {
    const fromCurve = powerFromCurve(curve, start);
    power = finiteSamples(fromCurve.samples);
    kind = power.length > 0 ? fromCurve.kind : null;
  }

  let battery = sanitizeBatterySamples(
    (readings?.battery ?? []).map((reading) => ({ t: Date.parse(reading.ts), value: reading.soc }))
  );
  if (battery.length < 2 && start != null) {
    battery = sanitizeBatterySamples(
      curve
        .filter((point) => point.minutes_elapsed != null && Number.isFinite(point.soc_pct))
        .map((point) => ({ t: curveTimestamp(start, point), value: point.soc_pct }))
    );
  }

  const xSet = new Set(power.map((sample) => sample.t));
  let cursor = 0;
  for (const sample of battery) {
    while (cursor < power.length - 1 && power[cursor + 1]!.t <= sample.t) cursor += 1;
    const near =
      power.length > 0 &&
      [power[cursor], power[cursor + 1]].some(
        (candidate) => candidate && Math.abs(candidate.t - sample.t) <= BATTERY_X_MERGE_MS
      );
    if (!near) xSet.add(sample.t);
  }
  const xs = [...xSet].sort((left, right) => left - right);

  const sigma = trendSigmaMs(power, kind === 'estimated');
  const trend = localLinearTrend(power, xs, sigma);
  const shown = thinForDisplay(power, displayPoints);
  const shownAt = new Map(shown.map((sample) => [sample.t, sample.value]));
  const readingValues = xs.map((x) => shownAt.get(x) ?? null);
  const batteryValues = interpolateBattery(battery, xs);
  const trendPeak = trend.reduce<number | null>(
    (highest, value) => (value != null && (highest == null || value > highest) ? value : highest),
    null
  );

  const highest = Math.max(trendPeak ?? 0, ...power.map((sample) => sample.value));
  return {
    kind,
    xs,
    readings: readingValues,
    trend,
    battery: batteryValues,
    batteryRange: batteryAxisRange(batteryValues),
    powerRange: highest > 0 ? [0, powerAxisMax(highest)] : null,
    peakKw: trendPeak,
  };
}

export function chargeTraceReadingLabel(kind: ChargeTraceReadingKind | null) {
  switch (kind) {
    case 'measured':
      return 'Power readings';
    case 'graph':
      return 'Charge graph points';
    case 'estimated':
      return 'Estimated from battery level';
    default:
      return 'Readings';
  }
}
