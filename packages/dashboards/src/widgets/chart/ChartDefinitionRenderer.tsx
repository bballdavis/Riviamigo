import React from 'react';
import type { ChartDataset, ChartDefinitionV1 } from '@riviamigo/types';
import { getChartColor, RichTimeSeriesChart } from '@riviamigo/ui/charts';
import { useDocumentTheme } from '@riviamigo/ui/hooks';
import type { RichSeries } from '@riviamigo/ui/charts';
import { resolveDisplayUnit, type DisplayUnit } from '@riviamigo/ui/lib/unitConversion';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';

export interface ChartDefinitionRendererProps {
  definition: ChartDefinitionV1;
  datasets: ChartDataset[];
  height: number;
  loading?: boolean;
  partial?: boolean;
  refreshing?: boolean;
  error?: boolean;
  presentation?: 'embedded' | 'mobile-viewer';
}

function domainKey(value: string | number, kind: ChartDefinitionV1['x']['kind']): string {
  if (kind === 'time') {
    const parsed = typeof value === 'number' ? value : Date.parse(value);
    if (Number.isFinite(parsed)) return `t:${parsed > 10_000_000_000 ? parsed : parsed * 1000}`;
  }
  if (kind === 'number') {
    const parsed = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(parsed)) return `n:${parsed}`;
  }
  return `${typeof value === 'number' ? 'n' : 's'}:${value}`;
}

function compareDomainValues(left: string | number, right: string | number, kind: ChartDefinitionV1['x']['kind']) {
  if (kind === 'category') return 0;
  const normalize = (value: string | number) => {
    const parsed = typeof value === 'number' ? value : Date.parse(value);
    if (!Number.isFinite(parsed)) return parsed;
    if (kind === 'time') return parsed > 10_000_000_000 ? parsed / 1000 : parsed;
    return parsed;
  };
  const leftValue = normalize(left);
  const rightValue = normalize(right);
  return Number.isFinite(leftValue) && Number.isFinite(rightValue) ? leftValue - rightValue : String(left).localeCompare(String(right));
}

function numericValuesForDomain(dataset: ChartDataset, fieldName: string, domain: Array<string | number>, xField: string | undefined, display: DisplayUnit) {
  const field = dataset.fields[fieldName];
  if (!field) return [];
  const sourceDomain = xField ? dataset.fields[xField]?.values : dataset.domain.values;
  const byX = new Map((sourceDomain ?? []).flatMap((value, index) => value == null ? [] : [[domainKey(value, dataset.domain.kind), field.values[index]] as const]));
  return domain.map((value) => {
    const candidate = byX.get(domainKey(value, dataset.domain.kind));
    return typeof candidate === 'number' && Number.isFinite(candidate) ? display.convert(candidate) : null;
  });
}

type AxisKey = 'x' | 'y' | 'y2';

/**
 * Picks the stored unit for an axis: the axis's own unit, else the unit of the
 * first field plotted on it. Chart data and definitions use stored units
 * (mi, mph, Wh/mi, psi, C, m); the renderer converts them to the user's units.
 */
function storedAxisUnit(definition: ChartDefinitionV1, datasets: ChartDataset[], axis: AxisKey): string | undefined {
  const declared = definition.axes[axis]?.unit;
  if (declared) return declared;
  if (axis === 'x') {
    if (definition.x.unit) return definition.x.unit;
    const dataset = datasets.find((candidate) => candidate.sourceBindingId === definition.x.field.sourceBindingId);
    return dataset?.fields[definition.x.field.field]?.unit;
  }
  for (const series of definition.series) {
    if (series.yAxis !== axis) continue;
    const dataset = datasets.find((candidate) => candidate.sourceBindingId === series.y.sourceBindingId);
    const unit = dataset?.fields[series.y.field]?.unit;
    if (unit) return unit;
  }
  return undefined;
}

export function ChartDefinitionRenderer({ definition, datasets, height, loading = false, partial = false, refreshing = false, error = false, presentation = 'embedded' }: ChartDefinitionRendererProps) {
  const isDark = useDocumentTheme();
  // Formatting reads unit preferences at render time; re-render when they change.
  useUnitPreferencesVersion();
  const primary = datasets[0];
  const axisDisplay = {
    x: resolveDisplayUnit(storedAxisUnit(definition, datasets, 'x')),
    y: resolveDisplayUnit(storedAxisUnit(definition, datasets, 'y')),
    y2: resolveDisplayUnit(storedAxisUnit(definition, datasets, 'y2')),
  };
  // Keep one shared X domain for uPlot, retaining samples from every source and
  // filling gaps rather than pairing values by array index.
  const domain = Array.from(new Map(datasets.flatMap((dataset) => dataset.domain.values).map((value) => [domainKey(value, definition.x.kind), value])).values());
  if (definition.x.kind !== 'category') domain.sort((left, right) => compareDomainValues(left, right, definition.x.kind));
  const convertX = definition.x.kind === 'number' ? axisDisplay.x.convert : undefined;
  const points = domain.map((value) => ({
    ts: convertX && typeof value === 'number' && Number.isFinite(value) ? convertX(value) : value,
  }));
  const series = definition.series.flatMap((definitionSeries, seriesIndex) => {
    const dataset = datasets.find((candidate) => candidate.sourceBindingId === definitionSeries.y.sourceBindingId);
    const field = dataset?.fields[definitionSeries.y.field];
    if (!dataset || !field) return [];
    const xField = definitionSeries.x?.sourceBindingId === dataset.sourceBindingId ? definitionSeries.x.field : undefined;
    // Convert each field from its own stored unit; fall back to its axis's unit.
    const display = field.unit ? resolveDisplayUnit(field.unit) : axisDisplay[definitionSeries.yAxis];
    return [{
      key: definitionSeries.id,
      label: definitionSeries.label,
      color: definitionSeries.color.mode === 'token' ? getChartColor(definitionSeries.color.token) : isDark ? definitionSeries.color.dark : definitionSeries.color.light,
      values: numericValuesForDomain(dataset, definitionSeries.y.field, domain, xField, display),
      mode: definitionSeries.mark === 'histogram' ? 'bar' as const : definitionSeries.mark === 'scatter' ? 'scatter' as const : definitionSeries.mark === 'bar' ? 'bar' as const : definitionSeries.mark === 'area' || ((definitionSeries.mark === 'line' || definitionSeries.mark === 'step') && definitionSeries.fill === true) ? 'area' as const : 'line' as const,
      pointSize: definitionSeries.pointSize,
      strokeWidth: definitionSeries.strokeWidth,
      yScale: definitionSeries.yAxis,
      stackId: definitionSeries.stackId,
      showInLegend: definitionSeries.visibleInLegend,
      interpolation: definitionSeries.mark === 'step' ? 'step' as const : undefined,
      dash: seriesIndex < 16 ? undefined : [[8, 4], [3, 3], [10, 3, 2, 3]][Math.floor(seriesIndex / 16 - 1) % 3],
    }];
  }) as unknown as RichSeries[];
  if (!primary || series.length === 0) {
    return <div role={error ? 'alert' : 'status'} className="flex items-center justify-center rounded-lg border border-dashed border-border text-xs text-fg-tertiary" style={{ height }}>{loading ? 'Loading chart data…' : error ? 'Unable to load chart data.' : definition.display.emptyTitle ?? 'No chart data available'}</div>;
  }
  // Fixed axis ranges are authored in stored units; every conversion is increasing, so order holds.
  const numericRange = (axis: ChartDefinitionV1['axes'][keyof ChartDefinitionV1['axes']], display: DisplayUnit) => (
    axis?.domain.mode === 'fixed' ? [display.convert(axis.domain.min), display.convert(axis.domain.max)] as [number, number] : undefined
  );
  return <div className="relative"><RichTimeSeriesChart
    points={points}
    series={series}
    height={height}
    loading={loading}
    mode="line"
    xTime={definition.x.kind === 'time'}
    xUnit={definition.axes.x.unit || axisDisplay.x.quantity ? axisDisplay.x.unit : undefined}
    xAxisLabel={definition.axes.x.label}
    yAxisLabel={definition.axes.y.label}
    yRightAxisLabel={definition.axes.y2?.label}
    // Label an axis whenever it declares a unit or plots a converted quantity.
    yUnit={definition.axes.y.unit || axisDisplay.y.quantity ? axisDisplay.y.unit : undefined}
    yRightUnit={definition.axes.y2 && (definition.axes.y2.unit || axisDisplay.y2.quantity) ? axisDisplay.y2.unit : undefined}
    xRange={numericRange(definition.axes.x, axisDisplay.x)}
    yRange={numericRange(definition.axes.y, axisDisplay.y)}
    yRightRange={definition.axes.y2 ? numericRange(definition.axes.y2, axisDisplay.y2) : undefined}
    timeFilter={definition.display.timeFilter}
    smoothness={definition.display.curveSmoothness}
    showLegend={definition.display.legend !== 'hide'}
    showGrid={definition.display.grid}
    showTooltip={definition.display.tooltip}
    showPoints={definition.display.showPoints ?? false}
    emptyTitle={definition.display.emptyTitle}
    emptyDescription={definition.display.emptyDescription}
    connectGaps={definition.interaction.connectGaps}
    referenceLines={(definition.annotations ?? []).filter((item) => item.kind === 'horizontal_reference_line').map((item) => ({
      value: axisDisplay.y.convert(item.value),
      ...(item.label ? { label: item.label } : {}),
      color: item.color.mode === 'token' ? getChartColor(item.color.token) : isDark ? item.color.dark : item.color.light,
    }))}
    interactionMode={presentation === 'mobile-viewer' ? 'touch-explore' : 'standard'}
  />{partial || refreshing ? <div role="status" className="pointer-events-none absolute right-2 top-2 rounded-md border border-border bg-bg-surface/90 px-2 py-1 text-[11px] text-fg-tertiary shadow-sm">{partial ? 'Some data is unavailable' : 'Updating chart…'}</div> : null}</div>;
}
