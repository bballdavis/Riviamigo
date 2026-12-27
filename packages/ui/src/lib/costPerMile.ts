import type { DrivingCost, DrivingCostDay } from '@riviamigo/types';
import { groupByPeriod, type ChartPeriod } from './chartPeriods';

/**
 * What driving cost, from the days `GET /v1/trips/cost-per-mile` returns. The
 * Cost per Mile card, its chart, and custom charts all read these figures, so
 * they cannot disagree. Distances are miles; formatters convert for display.
 */
export interface CostSummary {
  /** Distance of the trips with an energy reading, and the energy they used. */
  miles: number;
  driveKwh: number;
  parkedKwh: number;
  /** Average price paid, or null when no charge up to now has a cost. */
  pricePerKwh: number | null;
  /** The price is an earlier charge's, because none here has a cost. */
  earlierPrice: boolean;
  /** Null without a price. */
  driveCost: number | null;
  parkedCost: number | null;
  /** Null without a price or a distance. */
  drivePerMile: number | null;
  parkedPerMile: number | null;
  totalPerMile: number | null;
}

export interface CostPeriod extends CostSummary {
  /** First day of the period, `YYYY-MM-DD`. */
  start: string;
}

function summarize(miles: number, driveKwh: number, parkedKwh: number, pricePerKwh: number | null, earlierPrice: boolean): CostSummary {
  const driveCost = pricePerKwh == null ? null : driveKwh * pricePerKwh;
  const parkedCost = pricePerKwh == null ? null : parkedKwh * pricePerKwh;
  const perMile = (cost: number | null) => (cost != null && miles > 0 ? cost / miles : null);
  const drivePerMile = perMile(driveCost);
  const parkedPerMile = perMile(parkedCost);
  return {
    miles,
    driveKwh,
    parkedKwh,
    pricePerKwh,
    earlierPrice,
    driveCost,
    parkedCost,
    drivePerMile,
    parkedPerMile,
    totalPerMile: drivePerMile != null && parkedPerMile != null ? drivePerMile + parkedPerMile : null,
  };
}

/** The days' own average price, else the price in force before them. */
function summarizeDays(days: readonly DrivingCostDay[], earlierPrice: number | null): CostSummary {
  const total = (value: (day: DrivingCostDay) => number) => days.reduce((sum, day) => sum + value(day), 0);
  const pricedKwh = total((day) => day.priced_energy_kwh);
  const hasOwnPrice = pricedKwh > 0;
  return summarize(
    total((day) => day.distance_miles),
    total((day) => day.drive_energy_kwh),
    total((day) => day.parked_energy_kwh),
    hasOwnPrice ? total((day) => day.priced_cost_usd) / pricedKwh : earlierPrice,
    !hasOwnPrice && earlierPrice != null,
  );
}

/** The whole range as one period. */
export function costOfRange(cost: DrivingCost): CostSummary {
  return summarizeDays(cost.days, cost.earlier_price_per_kwh);
}

/**
 * Each day, week, or month, oldest first, from the first with any energy used
 * to the last. Quiet periods between them are kept.
 */
export function costByPeriod(cost: DrivingCost, period: ChartPeriod): CostPeriod[] {
  let latestPrice = cost.earlier_price_per_kwh;
  const periods = groupByPeriod(cost.days, period).map(({ start, items }) => {
    const summary = summarizeDays(items, latestPrice);
    latestPrice = items.reduce((price, day) => day.last_price_per_kwh ?? price, latestPrice);
    return { start, ...summary };
  });
  const used = periods.flatMap((item, index) => (item.miles > 0 || item.parkedKwh > 0 ? [index] : []));
  return periods.slice(used[0] ?? 0, (used.at(-1) ?? -1) + 1);
}

/** Selected trips at the range's average price. Parked energy belongs to no trip. */
export function costOfTrips(
  trips: ReadonlyArray<{ distance_mi: number; efficiency_wh_mi?: number | null | undefined }>,
  range: Pick<CostSummary, 'pricePerKwh' | 'earlierPrice'> | null | undefined,
): CostSummary {
  let miles = 0;
  let driveKwh = 0;
  for (const trip of trips) {
    if (trip.efficiency_wh_mi == null || !(trip.distance_mi > 0)) continue;
    miles += trip.distance_mi;
    driveKwh += (trip.distance_mi * trip.efficiency_wh_mi) / 1000;
  }
  return summarize(miles, driveKwh, 0, range?.pricePerKwh ?? null, range?.earlierPrice ?? false);
}
