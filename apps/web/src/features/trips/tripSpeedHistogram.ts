import type { SpeedHistogramBin } from '@riviamigo/ui/charts';

export interface SpeedReading {
  /** Seconds since the trip started. */
  elapsed_s: number;
  speed_mph: number | null;
}

/**
 * Longest time one reading can stand for. Readings come 5 to 10 seconds apart while
 * driving; the longer gaps are nearly all stops, where the speed stays at 0. A stop of
 * 5 minutes ends the trip (`STOPPED_DURATION_SECS` in the API's trip detector), so up to
 * that counts in full, and a longer silence means the vehicle stopped reporting.
 */
export const MAX_READING_SECONDS = 300;

/**
 * Time spent in each speed band, in the display speed unit. Each reading counts until
 * the next one. `toDisplaySpeed` converts the stored mph value, so band edges and
 * labels are whole numbers in mph or km/h.
 */
export function buildSpeedHistogram(
  timeline: SpeedReading[],
  sampleIntervalSeconds = 10,
  toDisplaySpeed: (speedMph: number) => number = (speedMph) => speedMph,
  binSize = 5,
): SpeedHistogramBin[] {
  // Keyed by time, so of two readings at the same second the later one counts.
  const speedByTime = new Map<number, number>();
  for (const { elapsed_s, speed_mph } of timeline) {
    if (speed_mph == null || !Number.isFinite(speed_mph) || speed_mph < 0 || !Number.isFinite(elapsed_s)) continue;
    speedByTime.set(elapsed_s, toDisplaySpeed(speed_mph));
  }
  const readings = [...speedByTime]
    .map(([elapsed_s, speed]) => ({ elapsed_s, speed }))
    .sort((left, right) => left.elapsed_s - right.elapsed_s);
  if (readings.length === 0) return [];

  const maxSpeed = Math.max(...readings.map((reading) => reading.speed));
  const maxEdge = Math.ceil(maxSpeed / binSize) * binSize + binSize;
  const bins: SpeedHistogramBin[] = [];
  for (let min = 0; min < maxEdge; min += binSize) {
    bins.push({
      label: `${min}-${min + binSize}`,
      min,
      max: min + binSize,
      count: 0,
      duration_seconds: 0,
      sample_elapsed_s: null,
    });
  }

  readings.forEach((reading, index) => {
    const bin = bins[Math.min(bins.length - 1, Math.floor(reading.speed / binSize))];
    if (!bin) return;
    const next = readings[index + 1];
    bin.count += 1;
    // Nothing follows the last reading, so it counts for one sample interval.
    bin.duration_seconds += next ? Math.min(next.elapsed_s - reading.elapsed_s, MAX_READING_SECONDS) : sampleIntervalSeconds;
    bin.sample_elapsed_s ??= reading.elapsed_s;
  });

  return bins;
}
