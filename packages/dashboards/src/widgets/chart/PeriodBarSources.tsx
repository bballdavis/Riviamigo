import * as React from 'react';
import { useChargingChartSeries, useDrivingDays } from '@riviamigo/hooks';
import type { ChartDefinitionV1, ChargingChartSessionPoint, DrivingDay, DrivingTrip, ThemePalette } from '@riviamigo/types';
import {
  CHART_COLORS,
  PeriodBarChart,
  getChartColor,
  type PeriodBarDatum,
  type PeriodBarSegment,
  type PeriodBarTooltipRow,
} from '@riviamigo/ui/charts';
import { useDocumentPalette, useDocumentTheme } from '@riviamigo/ui/hooks';
import { splitSessionFee } from '@riviamigo/ui/lib/chargeCost';
import { groupByPeriod, type ChartPeriod, type ChartZoom } from '@riviamigo/ui/lib/chartPeriods';
import { formatAppTime } from '@riviamigo/ui/lib/dateTime';
import { resolveDisplayUnit } from '@riviamigo/ui/lib/unitConversion';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import { formatCurrency, formatDuration, formatKwh, formatMph, formatNumber, formatPercent, formatSmartNumber } from '@riviamigo/ui/lib/utils';
import type { DashboardChartDefinition } from '../../charts/catalog';
import { periodGroupingOf } from '../../charts/periodGrouping';
import type { WidgetCtx } from '../../registry';
import { togglePickedBar, tripPeriodStarts } from '../table/chartBarFilter';
import { useShowsChartReset } from '../table/chartResetStore';
import { useTripSelection } from '../table/tripSelectionStore';
import { useViewerPick } from './viewerPick';

export interface PeriodBarSourceProps {
  definition: DashboardChartDefinition;
  chartDefinition: ChartDefinitionV1;
  ctx: WidgetCtx;
  height: number;
  yRange?: [number, number] | undefined;
  interactionMode: 'standard' | 'touch-explore';
}

export function usePeriod(slug: string, definition: ChartDefinitionV1) {
  return useViewerPick<ChartPeriod>('period', slug, periodGroupingOf(definition));
}

export function seriesColor(definition: ChartDefinitionV1, field: string, isDark: boolean) {
  const color = definition.series.find((series) => series.y.field === field)?.color;
  if (!color) return CHART_COLORS.accent;
  return color.mode === 'token' ? getChartColor(color.token) : isDark ? color.dark : color.light;
}

/** Whether a series still has the app's accent, so nobody has picked a color for it. */
function hasDefaultColor(definition: ChartDefinitionV1, field: string) {
  const color = definition.series.find((series) => series.y.field === field)?.color;
  return !color || (color.mode === 'token' && color.token === 'accent');
}

function sum<T>(items: readonly T[], value: (item: T) => number | null | undefined) {
  return items.reduce((total, item) => total + (value(item) ?? 0), 0);
}

function count(value: number, noun: string) {
  return `${value} ${noun}${value === 1 ? '' : 's'}`;
}

// Energy Charged -----------------------------------------------------------

interface EnergyParts {
  battery: number;
  heating: number;
  vehicle: number;
  unsplit: number;
}

/** A session's energy by where it went. What Rivian did not split stays whole. */
export function energyParts(session: ChargingChartSessionPoint): EnergyParts {
  const energy = Math.max(0, session.energy_added_kwh ?? 0);
  if (session.into_battery_kwh == null) return { battery: 0, heating: 0, vehicle: 0, unsplit: energy };
  const battery = Math.max(0, session.into_battery_kwh);
  const heating = Math.max(0, session.thermal_kwh ?? 0);
  const vehicle = Math.max(0, session.vehicle_kwh ?? 0);
  // Rounding between the parts and the total is not a part of its own.
  const rest = energy - battery - heating - vehicle;
  return { battery, heating, vehicle, unsplit: rest > 0.05 ? rest : 0 };
}

const ENERGY_LABELS: Record<keyof EnergyParts, string> = {
  battery: 'Into battery',
  heating: 'Battery heating',
  vehicle: 'Vehicle use',
  unsplit: 'Not split',
};

export function buildEnergyBars(
  sessions: readonly ChargingChartSessionPoint[],
  period: ChartPeriod,
  palette: Record<keyof EnergyParts, string>,
): { data: PeriodBarDatum[]; segments: PeriodBarSegment[] } {
  const keys = Object.keys(ENERGY_LABELS) as Array<keyof EnergyParts>;
  const used = new Set<keyof EnergyParts>();
  // With no split anywhere, the bar is simply the energy, in the chart's color.
  const anySplit = sessions.some((session) => session.into_battery_kwh != null);
  const colors = anySplit ? palette : { ...palette, unsplit: palette.battery };
  const labels = anySplit ? ENERGY_LABELS : { ...ENERGY_LABELS, unsplit: 'Energy charged' };
  const data = groupByPeriod(sessions, period).map(({ start, items }) => {
    const parts = items.map(energyParts);
    const values = Object.fromEntries(keys.map((key) => [key, sum(parts, (part) => part[key])])) as Record<keyof EnergyParts, number>;
    const total = sum(keys, (key) => values[key]);
    const present = keys.filter((key) => values[key] > 0);
    present.forEach((key) => used.add(key));
    // The same sessions the Charge Efficiency card uses: those with both figures.
    const measured = items.filter((item) => item.delivered_kwh != null && item.delivered_kwh > 0 && item.into_battery_kwh != null);
    const delivered = sum(measured, (item) => item.delivered_kwh);
    const efficiency = delivered > 0 ? Math.min(100, (sum(measured, (item) => item.into_battery_kwh) / delivered) * 100) : null;
    return {
      start,
      values: { ...values },
      total,
      totalLabel: total > 0 ? formatSmartNumber(total, total >= 100 ? 0 : 1) : undefined,
      tooltip: {
        columns: ['Energy', 'Share'],
        rows: present.map((key) => ({
          label: labels[key],
          color: colors[key],
          value: formatKwh(values[key]),
          cells: [formatPercent((values[key] / total) * 100, 0)],
        })),
        summary: items.length > 0
          ? [
              { label: 'Delivered', value: formatKwh(total), cells: [total > 0 ? '100%' : '—'] },
              { label: 'Sessions', value: String(items.length) },
              ...(efficiency != null ? [{ label: 'Charge efficiency', value: formatPercent(efficiency, 0) }] : []),
            ]
          : [],
        ...(items.length === 0 ? { note: 'No charging' } : {}),
      },
    } satisfies PeriodBarDatum;
  });
  return {
    data,
    segments: keys.filter((key) => used.has(key)).map((key) => ({ key, label: labels[key], color: colors[key] })),
  };
}

export function EnergyChargedSource({ definition, chartDefinition, ctx, height, yRange, interactionMode }: PeriodBarSourceProps) {
  const isDark = useDocumentTheme();
  const [period, setPeriod] = usePeriod(definition.id, chartDefinition);
  const { data, isLoading } = useChargingChartSeries(ctx.vehicleId, ctx.from, ctx.to);
  const battery = seriesColor(chartDefinition, 'total_energy_kwh', isDark);
  const bars = React.useMemo(
    () =>
      buildEnergyBars(data?.daily_sessions ?? [], period, {
        // The Energy breakdown card's colors, so a part looks the same in both places.
        battery,
        heating: CHART_COLORS.rose,
        vehicle: CHART_COLORS.violet,
        unsplit: CHART_COLORS.muted,
      }),
    [battery, data, period],
  );
  return (
    <PeriodBarChart
      renderer="daily-energy-bars"
      label="Energy charged"
      {...bars}
      period={period}
      onPeriodChange={setPeriod}
      axisLabel="kWh"
      height={height}
      loading={isLoading}
      emptyTitle={definition.emptyTitle}
      yRange={yRange}
      interactionMode={interactionMode}
    />
  );
}

// Charging Cost ------------------------------------------------------------

const COST_GROUPS = [
  { key: 'home', field: 'home_cost_usd', label: 'Home' },
  { key: 'away_ac', field: 'away_ac_cost_usd', label: 'Away AC' },
  { key: 'dc', field: 'dc_cost_usd', label: 'DC fast' },
  { key: 'unknown', field: 'unknown_cost_usd', label: 'Unknown' },
] as const;
type CostGroupKey = (typeof COST_GROUPS)[number]['key'];

/**
 * Only sessions with both a cost and an energy reading count: one without a cost
 * would make the rest look cheap, and one without energy would make it look dear.
 */
function pricePerKwh(sessions: readonly ChargingChartSessionPoint[]) {
  const priced = sessions.filter((session) => session.cost_usd != null && (session.energy_added_kwh ?? 0) > 0);
  const energy = sum(priced, (session) => session.energy_added_kwh);
  return energy > 0 ? sum(priced, (session) => session.cost_usd) / energy : null;
}

/**
 * The session fees inside a period's total. A fee is charged once per plug-in,
 * to one of its sessions, so the sessions with a fee are the plug-ins.
 */
function feesIncluded(sessions: readonly ChargingChartSessionPoint[]) {
  const fees = sessions.flatMap((session) => splitSessionFee(session)?.fee ?? []);
  if (fees.length === 0) return undefined;
  return `Includes ${formatCurrency(sum(fees, (fee) => fee))} in session fees (${count(fees.length, 'plug-in')})`;
}

/** The tooltip columns after the cost: energy, price per kWh, and sessions. */
function costCells(sessions: readonly ChargingChartSessionPoint[]) {
  const perKwh = pricePerKwh(sessions);
  return [
    formatNumber(sum(sessions, (session) => session.energy_added_kwh), 1),
    perKwh != null ? formatCurrency(perKwh) : '—',
    String(sessions.length),
  ];
}

export function buildCostBars(
  sessions: readonly ChargingChartSessionPoint[],
  period: ChartPeriod,
  colors: Record<CostGroupKey, string>,
): { data: PeriodBarDatum[]; segments: PeriodBarSegment[] } {
  const used = new Set<CostGroupKey>();
  const data = groupByPeriod(sessions, period).map(({ start, items }) => {
    const priced = items.filter((item) => item.cost_usd != null);
    const total = sum(priced, (item) => item.cost_usd);
    const perKwh = pricePerKwh(items);
    const missing = items.length - priced.length;
    const rows: PeriodBarTooltipRow[] = [];
    const values: Record<string, number> = {};
    for (const group of COST_GROUPS) {
      const members = items.filter((item) => item.cost_group === group.key);
      if (members.length === 0) continue;
      used.add(group.key);
      const known = members.some((item) => item.cost_usd != null);
      const cost = sum(members, (item) => item.cost_usd);
      values[group.key] = cost;
      rows.push({
        label: group.label,
        color: colors[group.key],
        value: known ? formatCurrency(cost) : '—',
        cells: costCells(members),
      });
    }
    return {
      start,
      values,
      total,
      totalLabel: priced.length > 0 ? formatCurrency(total) : undefined,
      caption: perKwh != null ? `${formatCurrency(perKwh)}/kWh` : undefined,
      tooltip: {
        columns: ['Cost', 'kWh', 'Per kWh', 'Sessions'],
        rows,
        summary: priced.length > 0 ? [{ label: 'Total', value: formatCurrency(total), cells: costCells(items) }] : [],
        detail: feesIncluded(items),
        ...(items.length === 0
          ? { note: 'No charging' }
          : missing > 0
            ? { note: `${count(missing, 'session')} with no cost recorded` }
            : {}),
      },
    } satisfies PeriodBarDatum;
  });
  return {
    data,
    segments: COST_GROUPS.filter((group) => used.has(group.key)).map(({ key, label }) => ({ key, label, color: colors[key] })),
  };
}

export function ChargingCostSource({ definition, chartDefinition, ctx, height, yRange, interactionMode }: PeriodBarSourceProps) {
  const isDark = useDocumentTheme();
  const [period, setPeriod] = usePeriod(definition.id, chartDefinition);
  const { data, isLoading } = useChargingChartSeries(ctx.vehicleId, ctx.from, ctx.to);
  const bars = React.useMemo(() => {
    const colors = Object.fromEntries(
      COST_GROUPS.map(({ key, field }) => [key, seriesColor(chartDefinition, field, isDark)]),
    ) as Record<CostGroupKey, string>;
    // Without a single known cost there is nothing to plot, only empty slots.
    const sessions = data?.daily_sessions ?? [];
    return buildCostBars(sessions.some((session) => session.cost_usd != null) ? sessions : [], period, colors);
  }, [chartDefinition, data, isDark, period]);
  return (
    <PeriodBarChart
      renderer="charging-cost-bars"
      label="Charging cost"
      {...bars}
      period={period}
      onPeriodChange={setPeriod}
      axisLabel="Cost"
      formatAxis={(value) => `$${formatSmartNumber(value, Math.abs(value) >= 10 ? 0 : 2)}`}
      height={height}
      loading={isLoading}
      emptyTitle={definition.emptyTitle}
      yRange={yRange}
      interactionMode={interactionMode}
    />
  );
}

// Daily Driving ------------------------------------------------------------

/** How many trips a day's tooltip lists. With its figures it has to fit inside the chart, which is short on a phone. */
const tripRowsThatFit = (height: number) => (height >= 400 ? 8 : 4);

/**
 * The colors a day's trips take, in order: the theme's own brand colors first,
 * then brighter ones for busier days. Picked by hand per theme, so that no two
 * neighbors look alike in light or dark. RAD has three brand colors, Classic one.
 */
export const TRIP_COLORS: Record<ThemePalette, readonly string[]> = {
  classic: [getChartColor('accent'), routeColor(0), routeColor(3), routeColor(1), routeColor(2)],
  rad: [getChartColor('series-01'), getChartColor('series-03'), getChartColor('series-02'), getChartColor('series-05'), getChartColor('series-13')],
};

function routeColor(slot: number) {
  return `var(--rm-map-route-${slot})`;
}

type ColoredTrip = DrivingTrip & { color: string };

/** A row per trip. Past the limit, the longest ones and the rest together. */
function tripRows(trips: readonly ColoredTrip[], formatDistance: (miles: number) => string, maxRows: number): PeriodBarTooltipRow[] {
  const row = (trip: ColoredTrip) => ({ label: formatAppTime(trip.started_at), color: trip.color, value: formatDistance(trip.distance_miles) });
  if (trips.length <= maxRows) return trips.map(row);
  const longest = new Set([...trips].sort((a, b) => b.distance_miles - a.distance_miles).slice(0, maxRows - 1));
  const rest = trips.filter((trip) => !longest.has(trip));
  return [
    ...trips.filter((trip) => longest.has(trip)).map(row),
    { label: `${rest.length} more`, value: formatDistance(sum(rest, (trip) => trip.distance_miles)) },
  ];
}

export function buildDrivingBars(
  days: readonly DrivingDay[],
  period: ChartPeriod,
  color: string,
  /** Cuts each day's bar into its trips, in these colors. A week or month has too many to tell apart. */
  tripColors?: readonly string[],
  maxTripRows = 8,
): { data: PeriodBarDatum[]; segments: PeriodBarSegment[] } {
  const distance = resolveDisplayUnit('mi');
  const unit = distance.unit ?? 'mi';
  const formatDistance = (miles: number) => {
    const value = distance.convert(miles) ?? 0;
    return `${formatSmartNumber(value, value >= 100 ? 0 : 1)} ${unit}`;
  };
  const groups = groupByPeriod(days, period);
  const groupTrips = groups.map(({ items }) =>
    tripColors && period === 'day' ? items.flatMap((item) => item.trips ?? []).filter((trip) => trip.distance_miles > 0) : [],
  );
  const data = groups.map(({ start, items }, index) => {
    const dayTrips = groupTrips[index]!.map((trip, at) => ({ ...trip, color: tripColors![at % tripColors!.length]! }));
    // One trip needs no list: the Distance row is that trip.
    const listed = dayTrips.length > 1;
    const miles = sum(items, (item) => item.distance_miles);
    const trips = sum(items, (item) => item.trip_count);
    const seconds = sum(items, (item) => item.duration_seconds);
    const topSpeed = Math.max(0, ...items.map((item) => item.max_speed_mph ?? 0));
    const value = distance.convert(miles) ?? 0;
    const figures: PeriodBarTooltipRow[] = trips > 0
      ? [
          // Under a list of trips the two are its total, on one line.
          ...(listed
            ? [{ label: count(trips, 'trip'), value: formatDistance(miles) }]
            : [
                { label: 'Distance', color: dayTrips[0]?.color ?? color, value: formatDistance(miles) },
                { label: 'Trips', value: String(trips) },
              ]),
          { label: 'Time driving', value: formatDuration(seconds / 60) },
          { label: 'Avg trip length', value: formatDistance(miles / trips) },
          { label: 'Avg speed', value: seconds > 0 ? formatMph(miles / (seconds / 3600)) : '—' },
          { label: 'Top speed', value: topSpeed > 0 ? formatMph(topSpeed) : '—' },
        ]
      : [];
    return {
      start,
      values: { distance: value },
      total: value,
      ...(dayTrips.length > 0
        ? { pieces: dayTrips.map((trip) => ({ value: trip.distance_miles, color: trip.color })) }
        : {}),
      totalLabel: value > 0 ? formatSmartNumber(value, value >= 100 ? 0 : 1) : undefined,
      tooltip: {
        rows: listed ? tripRows(dayTrips, formatDistance, maxTripRows) : figures,
        summary: listed ? figures : [],
        ...(trips === 0 ? { note: 'No trips' } : {}),
      },
    } satisfies PeriodBarDatum;
  });
  return { data, segments: [{ key: 'distance', label: 'Distance', color }] };
}

export function DailyDrivingSource({ definition, chartDefinition, ctx, height, yRange, interactionMode }: PeriodBarSourceProps) {
  const unitsVersion = useUnitPreferencesVersion();
  const isDark = useDocumentTheme();
  const [period, setPeriod] = usePeriod(definition.id, chartDefinition);
  const select = ctx.setTripBarFilter;
  // Another grouping has other bars, so a pick made in one means nothing in the next.
  const filter = ctx.tripBarFilter?.period === period ? ctx.tripBarFilter : null;
  useShowsChartReset('trips', Boolean(select && filter));
  const { selectedIds, tripStarts } = useTripSelection();
  // Only a dashboard with Trip History or Trip Map has trips to select.
  const markedStarts = select ? tripPeriodStarts(selectedIds.map((id) => tripStarts[id]), period) : [];
  const changePeriod = (next: ChartPeriod) => {
    if (next !== period) select?.(null);
    setPeriod(next);
  };
  const { data, isLoading } = useDrivingDays(ctx.vehicleId, ctx.from, ctx.to, ctx.tripTagFilter);
  const color = seriesColor(chartDefinition, 'distance_miles', isDark);
  const palette = useDocumentPalette();
  const tripColors = hasDefaultColor(chartDefinition, 'distance_miles') ? TRIP_COLORS[palette] : undefined;
  const maxTripRows = tripRowsThatFit(height);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- unit preferences are read while building
  const bars = React.useMemo(() => buildDrivingBars(data ?? [], period, color, tripColors, maxTripRows), [color, data, maxTripRows, period, tripColors, unitsVersion]);
  const distance = resolveDisplayUnit('mi');
  const hasTagFilter = Boolean(ctx.tripTagFilter?.tagIds.length || ctx.tripTagFilter?.untagged);
  return (
    <PeriodBarChart
      renderer="daily-driving-bars"
      label="Distance driven"
      {...bars}
      period={period}
      onPeriodChange={changePeriod}
      selectedStart={filter?.picked ?? null}
      markedStarts={markedStarts}
      markedLabel={selectedIds.length === 1 ? 'includes the selected trip' : 'includes a selected trip'}
      onSelectPeriod={select ? (start) => select(togglePickedBar(filter, period, start)) : undefined}
      {...(select ? {
        zoom: filter?.zoom ?? null,
        onZoomChange: (zoom: ChartZoom | null) => select(zoom && { period, picked: null, zoom }),
      } : {})}
      axisLabel={distance.unit ?? 'mi'}
      height={height}
      loading={isLoading}
      emptyTitle={hasTagFilter ? 'No trips match these tag filters. Clear filters above or choose another range.' : definition.emptyTitle}
      yRange={yRange ? [distance.convert(yRange[0]) ?? 0, distance.convert(yRange[1]) ?? 0] : undefined}
      interactionMode={interactionMode}
    />
  );
}
