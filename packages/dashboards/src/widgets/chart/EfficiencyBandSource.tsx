import { efficiencyBandUnits, useEfficiencyBands } from '@riviamigo/hooks';
import type { ChartDefinitionV1, EfficiencyBand, EfficiencyBandDimension } from '@riviamigo/types';
import { EfficiencyBandChart, getChartColor, type EfficiencyBandDatum } from '@riviamigo/ui/charts';
import { useDocumentTheme } from '@riviamigo/ui/hooks';
import { resolveDisplayUnit } from '@riviamigo/ui/lib/unitConversion';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import type { DashboardChartDefinition } from '../../charts/catalog';
import type { WidgetCtx } from '../../registry';
import { convertEfficiency, getEfficiencyUnit } from './efficiencyDisplay';

const BAND_TITLES: Record<EfficiencyBandDimension, string> = {
  speed: 'Avg speed',
  'trip-length': 'Trip length',
};

function formatEdge(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** `10–20`, `80+`, and `<1` for a trip-length band that starts at zero. */
export function efficiencyBandLabel(band: Pick<EfficiencyBand, 'band_low' | 'band_high'>, dimension: EfficiencyBandDimension) {
  if (band.band_high == null) return `${formatEdge(band.band_low)}+`;
  if (dimension === 'trip-length' && band.band_low === 0) return `<${formatEdge(band.band_high)}`;
  return `${formatEdge(band.band_low)}–${formatEdge(band.band_high)}`;
}

/** Maps API bands to display units. Empty bands keep a null efficiency so the line breaks. */
export function toEfficiencyBandData(
  bands: readonly EfficiencyBand[],
  dimension: EfficiencyBandDimension,
  convertDistance: (miles: number) => number,
): EfficiencyBandDatum[] {
  return bands.map((band) => ({
    label: efficiencyBandLabel(band, dimension),
    distance: convertDistance(band.total_miles),
    efficiency: band.trip_count > 0 ? convertEfficiency(band.avg_efficiency_wh_mi) : null,
    trips: band.trip_count,
  }));
}

function configuredColor(definition: ChartDefinitionV1, seriesId: string, defaultToken: string, isDark: boolean) {
  const color = definition.series.find((series) => series.id === seriesId)?.color;
  if (!color || (color.mode === 'token' && color.token === defaultToken)) return undefined;
  return color.mode === 'token' ? getChartColor(color.token) : isDark ? color.dark : color.light;
}

export function EfficiencyBandSource({
  dimension,
  definition,
  chartDefinition,
  ctx,
  height,
}: {
  dimension: EfficiencyBandDimension;
  definition: DashboardChartDefinition;
  chartDefinition: ChartDefinitionV1;
  ctx: WidgetCtx;
  height: number;
}) {
  useUnitPreferencesVersion();
  const isDark = useDocumentTheme();
  const units = efficiencyBandUnits(dimension);
  const { data = [], isLoading } = useEfficiencyBands(
    ctx.vehicleId,
    dimension,
    units,
    ctx.from,
    ctx.to,
    ctx.tripTagFilter
  );
  const distanceDisplay = resolveDisplayUnit('mi');
  const bandUnit = data[0]?.unit ?? (dimension === 'speed' ? resolveDisplayUnit('mph').unit : distanceDisplay.unit) ?? '';
  const hasTagFilter = Boolean(ctx.tripTagFilter?.tagIds.length || ctx.tripTagFilter?.untagged);
  return (
    <EfficiencyBandChart
      // A hover on one chart must not carry over to the other's bands.
      key={dimension}
      data={toEfficiencyBandData(data, dimension, distanceDisplay.convert)}
      loading={isLoading}
      height={height}
      emptyTitle={hasTagFilter ? 'No trips match these tag filters. Clear filters above or choose another range.' : definition.emptyTitle}
      bandTitle={`${BAND_TITLES[dimension]} (${bandUnit})`}
      bandUnit={bandUnit}
      distanceUnit={distanceDisplay.unit ?? 'mi'}
      efficiencyUnit={getEfficiencyUnit()}
      distanceColor={configuredColor(chartDefinition, 'total_miles', 'muted', isDark)}
      efficiencyColor={configuredColor(chartDefinition, 'avg_efficiency_wh_mi', 'accent', isDark)}
    />
  );
}
