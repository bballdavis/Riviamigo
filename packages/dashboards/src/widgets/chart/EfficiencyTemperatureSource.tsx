import * as React from 'react';
import { useEfficiencyVsTemp } from '@riviamigo/hooks';
import type { ChartDefinitionV1 } from '@riviamigo/types';
import { EfficiencyBandChart, EfficiencyPillBarChart, getChartColor, type EfficiencyBandDatum } from '@riviamigo/ui/charts';
import { useDocumentTheme } from '@riviamigo/ui/hooks';
import { resolveDisplayUnit } from '@riviamigo/ui/lib/unitConversion';
import { formatTemp } from '@riviamigo/ui/lib/utils';
import type { DashboardChartDefinition } from '../../charts/catalog';
import { chartViewOf } from '../../charts/chartView';
import type { WidgetCtx } from '../../registry';
import { ChartViewContext } from './ChartViewSwitch';
import { convertEfficiency, getEfficiencyUnit } from './efficiencyDisplay';

interface TemperatureBand {
  temp_c_low: number;
  temp_c_high: number;
  avg_efficiency_wh_mi: number | null;
  trip_count?: number;
  total_miles?: number | null;
  avg_speed_mph?: number | null;
}

/** The bands with an efficiency, warmest first, in display units. Both views are drawn from these. */
function toDisplayBands(data: readonly TemperatureBand[]) {
  const distance = resolveDisplayUnit('mi');
  const speed = resolveDisplayUnit('mph');
  return [...data]
    .sort((left, right) => right.temp_c_low - left.temp_c_low)
    .flatMap((band) => {
      const value = convertEfficiency(band.avg_efficiency_wh_mi);
      if (value == null) return [];
      return [{
        low: band.temp_c_low,
        high: band.temp_c_high,
        trips: band.trip_count ?? 0,
        label: formatTemp(band.temp_c_low),
        value,
        distance: typeof band.total_miles === 'number' ? Math.round(distance.convert(band.total_miles)) : null,
        speed: typeof band.avg_speed_mph === 'number' ? speed.convert(band.avg_speed_mph) : null,
      }];
    });
}

/**
 * The same bands from cold to warm for the bar + line view. The API leaves out
 * a band without trips; its slot is put back, so the line breaks there instead
 * of joining the bands on either side.
 */
export function toTemperatureBandData(data: readonly TemperatureBand[]): EfficiencyBandDatum[] {
  const bands = toDisplayBands(data).reverse();
  return bands.flatMap((band, index) => {
    const datum: EfficiencyBandDatum = {
      label: band.label,
      distance: band.distance ?? 0,
      efficiency: band.value,
      trips: band.trips,
      speed: band.speed,
    };
    const next = bands[index + 1];
    const width = band.high - band.low;
    const missing = next && width > 0 ? Math.round((next.low - band.high) / width) : 0;
    const gaps = Array.from({ length: Math.max(0, missing) }, (_, gap) => ({
      label: formatTemp(band.high + gap * width),
      distance: 0,
      efficiency: null,
      trips: 0,
    }));
    return [datum, ...gaps];
  });
}

/** The color picked for the efficiency curve; none keeps the theme accent. */
function editedColor(definition: ChartDefinitionV1, isDark: boolean) {
  const color = definition.series[0]?.color;
  if (!color || (color.mode === 'token' && color.token === 'accent')) return undefined;
  return color.mode === 'token' ? getChartColor(color.token) : isDark ? color.dark : color.light;
}

export function EfficiencyTemperatureSource({
  definition,
  chartDefinition,
  ctx,
  height,
}: {
  definition: DashboardChartDefinition;
  chartDefinition: ChartDefinitionV1;
  ctx: WidgetCtx;
  height: number;
}) {
  const isDark = useDocumentTheme();
  const view = React.useContext(ChartViewContext) ?? chartViewOf(chartDefinition);
  const { data = [], isLoading } = useEfficiencyVsTemp(ctx.vehicleId, ctx.from, ctx.to, ctx.tripTagFilter);
  const seriesColor = editedColor(chartDefinition, isDark);
  const distanceUnit = resolveDisplayUnit('mi').unit;
  const speedUnit = resolveDisplayUnit('mph').unit;

  if (view === 'bar-line') {
    return (
      <EfficiencyBandChart
        data={toTemperatureBandData(data)}
        loading={isLoading}
        height={height}
        emptyTitle={definition.emptyTitle}
        bandTitle="Outside temperature"
        // The labels already carry the degree unit.
        bandUnit=""
        distanceUnit={distanceUnit ?? 'mi'}
        efficiencyUnit={getEfficiencyUnit()}
        speedUnit={speedUnit}
        // Rounded as the bar view rounds, so both read the same.
        efficiencyDecimals={1}
        efficiencyColor={seriesColor}
      />
    );
  }
  return (
    <EfficiencyPillBarChart
      data={toDisplayBands(data).map(({ label, value, distance, speed }) => ({ label, value, distance, speed }))}
      loading={isLoading}
      emptyTitle={definition.emptyTitle}
      height={height}
      valueUnit={getEfficiencyUnit()}
      {...(distanceUnit ? { distanceUnit } : {})}
      {...(speedUnit ? { speedUnit } : {})}
      {...(seriesColor ? { seriesColor } : {})}
    />
  );
}
