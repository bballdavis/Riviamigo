import * as React from 'react';
import { useDrivingCost } from '@riviamigo/hooks';
import type { DrivingCost } from '@riviamigo/types';
import { PeriodBarChart, type PeriodBarDatum, type PeriodBarSegment } from '@riviamigo/ui/charts';
import { useDocumentTheme } from '@riviamigo/ui/hooks';
import type { ChartPeriod } from '@riviamigo/ui/lib/chartPeriods';
import { costByPeriod, type CostPeriod } from '@riviamigo/ui/lib/costPerMile';
import { resolveDisplayUnit } from '@riviamigo/ui/lib/unitConversion';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import { distanceUnitWord, formatCurrency, formatMiles, formatNumber, formatSmartNumber } from '@riviamigo/ui/lib/utils';
import { distanceDrivenLabel } from '../../charts/unitAwareTitle';
import { seriesColor, usePeriod, type PeriodBarSourceProps } from './PeriodBarSources';

type CostPart = 'driving' | 'parked';

const money = (value: number | null) => (value == null ? '—' : formatCurrency(value));

function costNote(item: CostPeriod, parkedIncluded: boolean) {
  if (item.miles <= 0) return item.parkedKwh > 0 ? 'No driving with an energy reading' : 'No energy used';
  if (item.pricePerKwh == null) return 'No charge up to then has a cost';
  const notes = [
    item.earlierPrice ? 'Priced by the last charge before it' : null,
    parkedIncluded ? null : 'Parked energy is left out while a tag filter is on',
  ].filter(Boolean);
  return notes.length > 0 ? notes.join('. ') : undefined;
}

export function buildCostPerMileBars(
  cost: DrivingCost | undefined,
  period: ChartPeriod,
  colors: Record<CostPart, string>,
): { data: PeriodBarDatum[]; segments: PeriodBarSegment[] } {
  const periods = cost ? costByPeriod(cost, period) : [];
  // Without one price and distance there is nothing to plot, only empty slots.
  if (!cost || !periods.some((item) => item.totalPerMile != null)) return { data: [], segments: [] };
  const unit = resolveDisplayUnit('USD/mi');
  const shown = (value: number | null) => (value == null ? null : unit.convert(value));
  const data = periods.map((item): PeriodBarDatum => {
    const driving = shown(item.drivePerMile);
    const parked = shown(item.parkedPerMile);
    const total = shown(item.totalPerMile);
    const active = item.miles > 0 || item.parkedKwh > 0;
    const row = (label: string, perMile: number | null, amount: number | null, kwh: number, color?: string) => ({
      label,
      ...(color ? { color } : {}),
      value: money(perMile),
      cells: [money(amount), formatNumber(kwh, 1)],
    });
    return {
      start: item.start,
      values: { driving: driving ?? 0, parked: parked ?? 0 },
      total: total ?? 0,
      totalLabel: total != null ? formatCurrency(total) : undefined,
      caption: driving != null ? `${formatCurrency(driving)} driving` : undefined,
      tooltip: {
        columns: [`Per ${distanceUnitWord()}`, 'Cost', 'kWh'],
        rows: active
          ? [
              row('Driving', driving, item.driveCost, item.driveKwh, colors.driving),
              ...(cost.parked_included ? [row('Parked', parked, item.parkedCost, item.parkedKwh, colors.parked)] : []),
            ]
          : [],
        summary: active
          ? [
              row(
                'Total',
                total,
                item.driveCost != null && item.parkedCost != null ? item.driveCost + item.parkedCost : null,
                item.driveKwh + item.parkedKwh,
              ),
              { label: distanceDrivenLabel(), value: formatMiles(item.miles) },
              { label: 'Avg price paid', value: item.pricePerKwh == null ? '—' : `${formatCurrency(item.pricePerKwh)}/kWh` },
            ]
          : [],
        note: costNote(item, cost.parked_included),
      },
    };
  });
  return {
    data,
    segments: [
      { key: 'driving', label: 'Driving', color: colors.driving },
      ...(cost.parked_included ? [{ key: 'parked', label: 'Parked', color: colors.parked }] : []),
    ],
  };
}

export function CostPerMileSource({ definition, chartDefinition, ctx, height, yRange, interactionMode }: PeriodBarSourceProps) {
  const unitsVersion = useUnitPreferencesVersion();
  const isDark = useDocumentTheme();
  const [period, setPeriod] = usePeriod(definition.id, chartDefinition);
  const { data, isLoading } = useDrivingCost(ctx.vehicleId, ctx.from, ctx.to, ctx.tripTagFilter);
  const driving = seriesColor(chartDefinition, 'driving_cost_per_mi', isDark);
  const parked = seriesColor(chartDefinition, 'parked_cost_per_mi', isDark);
  const bars = React.useMemo(
    () => buildCostPerMileBars(data, period, { driving, parked }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unit preferences are read while building
    [data, driving, parked, period, unitsVersion],
  );
  const unit = resolveDisplayUnit('USD/mi');
  const hasTagFilter = Boolean(ctx.tripTagFilter?.tagIds?.length || ctx.tripTagFilter?.untagged);
  return (
    <PeriodBarChart
      renderer="cost-per-mile-bars"
      label={`Energy cost per ${distanceUnitWord()}`}
      {...bars}
      period={period}
      onPeriodChange={setPeriod}
      axisLabel={`Energy cost per ${distanceUnitWord()}`}
      formatAxis={(value) => `$${formatSmartNumber(value, 3)}`}
      height={height}
      loading={isLoading}
      emptyTitle={hasTagFilter ? 'No trips with a known price match these tag filters. Clear filters above or choose another range.' : definition.emptyTitle}
      yRange={yRange ? [unit.convert(yRange[0]), unit.convert(yRange[1])] : undefined}
      interactionMode={interactionMode}
    />
  );
}
