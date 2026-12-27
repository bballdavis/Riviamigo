import React from 'react';
import { AppIcon as Icon } from '../../icons/AppIcon';
import { useEfficiencySummary, useMetricValue, useMetricSeries } from '@riviamigo/hooks';
import { getChartColor, MiniSparkline } from '@riviamigo/ui/charts';
import { Card } from '@riviamigo/ui/primitives';
import { cn, formatMiles, formatDuration, formatEfficiency } from '@riviamigo/ui/lib/utils';
import { StatInfo, StatTitle } from '../sensor/StatInfo';
import { efficiencyReason, loadReason, loadStateOf, metricReason } from '../sensor/missingValueReasons';
import { registerWidget } from '../../registry';
import { readDecimals } from '../decimals';
import type { WidgetInstance, WidgetCtx } from '../../registry';
import {
  useDashboardDataAvailable,
  useDashboardDataSelector,
  useDashboardMetric,
} from '../../dashboardData';
import { resolveIconId } from '../../editor/iconMigration';
import type { SensorIconKey } from '../sensor/sensorDefinitions';
import type { TripRow } from '@riviamigo/ui/tables';
import { useTripSelection, resetTripSelection } from './tripSelectionStore';
import { computeTripStat, formatTripSelectionLabel, formatTripStat, type TripStatKind } from './tripStatMetrics';

type TripStat = TripStatKind;

interface TripStatOptions {
  stat: TripStat;
  metric: string;
  icon: SensorIconKey;
  accentBorder: boolean;
}

function readOptions(instance: WidgetInstance): TripStatOptions {
  const opts = (instance.options ?? {}) as Partial<TripStatOptions>;
  return {
    stat: opts.stat ?? 'count',
    metric: opts.metric ?? 'total_trips',
    icon: opts.icon ?? 'calendar',
    accentBorder: opts.accentBorder ?? false,
  };
}

function formatApiValue(
  value: number | null | undefined,
  unit: string | null | undefined,
  digits: number | undefined,
): string {
  const v = value ?? null;
  if (v === null || !Number.isFinite(v)) return '-';
  if (unit === 'mi') return formatMiles(v, digits);
  if (unit === 'min') return formatDuration(v);
  if (unit === 'Wh/mi') return formatEfficiency(v, digits);
  if (digits !== undefined) return v.toFixed(digits);
  if (!unit && Number.isInteger(v)) return v.toFixed(0);
  return Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1);
}

function aggregateSeriesForStat(stat: TripStat, series: Array<{ value: number | null | undefined }>) {
  const values = series
    .map((point) => point.value)
    .filter((point): point is number => typeof point === 'number' && Number.isFinite(point));
  if (values.length === 0) return null;
  if (stat === 'efficiency' || stat === 'duration') {
    return values.reduce((sum, point) => sum + point, 0) / values.length;
  }
  return values.reduce((sum, point) => sum + point, 0);
}

export function TripStatWidget({ instance, ctx }: { instance: WidgetInstance; ctx: WidgetCtx }) {
  const options = readOptions(instance);
  const { selectedIds, tripRegistry } = useTripSelection();
  const dashboardDataAvailable = useDashboardDataAvailable();
  const dashboardMetric = useDashboardMetric(options.metric);
  const dashboardEfficiency = useDashboardDataSelector((snapshot) => snapshot.efficiencySummary);
  const metricsLoaded = useDashboardDataSelector((snapshot) => snapshot.metricsLoaded) ?? false;
  const refreshing = useDashboardDataSelector((snapshot) => snapshot.isRefreshing) ?? false;
  const { data: fetchedValue } = useMetricValue(
    dashboardDataAvailable ? null : ctx.vehicleId,
    dashboardDataAvailable ? null : options.metric,
  );
  const { data: fetchedSeries = [] } = useMetricSeries(
    dashboardDataAvailable ? null : ctx.vehicleId,
    dashboardDataAvailable ? null : options.metric,
    ctx.from,
    ctx.to,
  );
  const { data: fetchedEfficiencySummary } = useEfficiencySummary(
    !dashboardDataAvailable && options.stat === 'efficiency' ? ctx.vehicleId : null,
    ctx.from,
    ctx.to,
    ctx.tripTagFilter,
  );
  const value = dashboardDataAvailable ? dashboardMetric?.value : fetchedValue;
  const series = dashboardDataAvailable ? dashboardMetric?.series ?? [] : fetchedSeries;
  const efficiencySummary = dashboardDataAvailable ? dashboardEfficiency : fetchedEfficiencySummary;

  React.useEffect(() => {
    resetTripSelection(`${ctx.vehicleId}::${ctx.from}::${ctx.to}`, { force: true });
  }, [ctx.vehicleId, ctx.from, ctx.to]);

  const title = instance.title ?? options.metric;
  const iconId = resolveIconId(options.icon);
  const selectedTrips = selectedIds.map((id) => tripRegistry[id]).filter((t): t is TripRow => Boolean(t));
  const hasSelection = selectedTrips.length > 0;
  const isLifetime = ctx.timeframe?.kind === 'lifetime';
  const aggregatedValue = aggregateSeriesForStat(options.stat, series);
  const fallbackValue = isLifetime ? value?.value : null;
  const summaryValue = options.stat === 'efficiency' ? efficiencySummary?.avg ?? null : null;
  const decimals = options.stat === 'count' ? undefined : readDecimals(instance.options);

  const displayValue = hasSelection
    ? formatTripStat(options.stat, computeTripStat(options.stat, selectedTrips), decimals)
    : options.stat === 'efficiency'
      ? formatApiValue(summaryValue ?? aggregatedValue ?? fallbackValue, value?.unit, decimals)
      : formatApiValue(aggregatedValue ?? fallbackValue, value?.unit, decimals);

  const spriteData = series.filter(
    (p): p is { ts: string; value: number } =>
      typeof p.ts === 'string' && typeof p.value === 'number' && Number.isFinite(p.value),
  );

  const tagFiltered = Boolean(ctx.tripTagFilter?.tagIds?.length || ctx.tripTagFilter?.untagged);
  const reason = displayValue !== '-'
    ? null
    : hasSelection
      ? "The trips you selected don't have the data for this figure."
      : loadReason(loadStateOf(dashboardDataAvailable ? metricsLoaded : fetchedValue !== undefined, refreshing))
        ?? (options.stat === 'efficiency' && efficiencySummary ? efficiencyReason(efficiencySummary, tagFiltered) : null)
        ?? metricReason({ metric: options.metric, seriesRequested: true, range: !isLifetime, tagFiltered });

  return (
    <StatInfo title={title} icon={iconId} value={displayValue} reason={reason}>
      <Card
        padding="none"
        className={cn(
          'relative flex h-full min-h-[72px] flex-col overflow-hidden border p-3',
          options.accentBorder
            ? 'border-accent/60 shadow-[inset_0_0_0_1px_var(--rm-border-accent)]'
            : 'border-border',
        )}
        data-testid="sensor-chip"
      >
        {!hasSelection && spriteData.length > 0 ? (
          <div
            className="pointer-events-none absolute h-9"
            style={{ left: 0, right: 0, bottom: 0, zIndex: 0, opacity: 0.82 }}
            data-testid="sensor-sprite-layer"
          >
            <MiniSparkline
              data={spriteData}
              type="line"
              height={36}
              color={getChartColor('accent')}
              showFallback
              timeFilter="24h"
            />
            <div className="absolute inset-x-0 bottom-[2px] h-px bg-accent/35" aria-hidden="true" />
          </div>
        ) : null}

        <div className={cn('relative z-10 flex flex-col', !hasSelection && spriteData.length === 0 && 'flex-1 justify-center')}>
          <div className="flex items-start justify-between gap-3">
            <StatTitle>
              {title}
            </StatTitle>
            <Icon icon={iconId} className="h-4 w-4 shrink-0 text-accent" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span
              className="text-2xl font-mono font-semibold tabular-nums tracking-tight text-accent"
              style={{ textShadow: 'var(--rm-value-halo)' }}
            >
              {displayValue}
            </span>
          </div>
          {hasSelection ? (
            <p className="mt-0.5 text-[10px] text-fg-tertiary">
              {formatTripSelectionLabel(selectedTrips.length)}
            </p>
          ) : null}
        </div>
      </Card>
    </StatInfo>
  );
}

registerWidget({
  componentType: 'custom',
  definitionId: 'trips.stat',
  title: 'Trip Stat',
  defaultSize: { w: 3, h: 2 },
  minSize: { w: 2, h: 2 },
  defaultOptions: {},
  editor: {
    category: 'Trips',
    fixedSize: true,
    deprecated: true,
    description: 'Legacy fixed-size trip stat chip retained for imported dashboards.',
  },
  dataRequirements: (instance) => {
    const options = readOptions(instance);
    return {
      metrics: [{ metric: options.metric, include_latest: true, include_series: true }],
      ...(options.stat === 'efficiency' ? { efficiencySummary: true } : {}),
    };
  },
  supportsDecimals: (instance) => {
    const { stat } = readOptions(instance);
    return stat === 'miles' || stat === 'efficiency';
  },
  component: TripStatWidget,
});
