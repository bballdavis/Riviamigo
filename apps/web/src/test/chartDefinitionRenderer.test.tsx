import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartColorToken, ChartDataset, ChartDefinitionV1 } from '@riviamigo/types';

const richChart = vi.hoisted(() => vi.fn((_props: Record<string, unknown>) => <div data-testid="rich-chart" />));
type CapturedProps = Record<string, unknown> & { points: Array<{ ts: string | number }>; series: Array<{ values: Array<number | null>; color: string; mode?: string; interpolation?: string; dash?: number[] }> };
vi.mock('@riviamigo/ui/charts', () => ({
  getChartColor: (token: string) => `token:${token}`,
  RichTimeSeriesChart: richChart,
}));
vi.mock('@riviamigo/ui/hooks', () => ({ useDocumentTheme: () => false }));

import { ChartDefinitionRenderer } from '../../../../packages/dashboards/src/widgets/chart/ChartDefinitionRenderer';
import { setUnitPreferences } from '@riviamigo/ui/lib/utils';

const imperialUnits = {
  mode: 'imperial' as const, distance_unit: 'miles' as const, speed_unit: 'mph' as const, temperature_unit: 'fahrenheit' as const,
  pressure_unit: 'psi' as const, altitude_unit: 'feet' as const, place_radius_unit: 'feet' as const, efficiency_display: 'distance_per_energy' as const,
};
const metricUnits = {
  ...imperialUnits, mode: 'metric' as const, distance_unit: 'kilometers' as const, speed_unit: 'kmh' as const, temperature_unit: 'celsius' as const,
  pressure_unit: 'kpa' as const, altitude_unit: 'meters' as const, place_radius_unit: 'meters' as const,
};

const definition: ChartDefinitionV1 = {
  schemaVersion: 1,
  placements: [{ dashboardSlug: 'overview' }],
  timeframe: { mode: 'dashboard' },
  sources: [
    { id: 'first', sourceId: 'metrics.series', params: { metric: 'first_value' }, filters: [], inherit: { vehicle: true, timeframe: true } },
    { id: 'second', sourceId: 'metrics.series', params: { metric: 'second_value' }, filters: [], inherit: { vehicle: true, timeframe: true } },
  ],
  x: { field: { sourceBindingId: 'first', field: 'timestamp' }, kind: 'time' },
  series: [
    { id: 'first', label: 'First', y: { sourceBindingId: 'first', field: 'first_value' }, mark: 'area', yAxis: 'y', color: { mode: 'token', token: 'accent' }, transforms: [], visibleInLegend: true },
    { id: 'second', label: 'Second', x: { sourceBindingId: 'second', field: 'timestamp' }, y: { sourceBindingId: 'second', field: 'second_value' }, mark: 'scatter', yAxis: 'y2', color: { mode: 'custom', light: '#123456', dark: '#abcdef' }, transforms: [], visibleInLegend: false },
  ],
  axes: {
    x: { label: 'Recorded at', scale: 'linear', domain: { mode: 'auto' } },
    y: { label: 'Primary', scale: 'linear', domain: { mode: 'fixed', min: 0, max: 10 } },
    y2: { label: 'Secondary', scale: 'linear', domain: { mode: 'fixed', min: 20, max: 40 } },
  },
  display: { legend: 'hide', grid: false, tooltip: false, timeFilter: '6h', curveSmoothness: 'smooth', showPoints: true, emptyTitle: 'Nothing yet', emptyDescription: 'Try another range.' },
  interaction: { panZoom: true, touchExplore: true, connectGaps: false },
};

const datasets: ChartDataset[] = [
  { sourceBindingId: 'first', domain: { kind: 'time', field: 'timestamp', values: ['2026-01-03', '2026-01-01'] }, fields: { first_value: { kind: 'number', values: [3, 1] } }, meta: { sourceId: 'metrics.series', sampled: false, partial: false, sourcePointCount: 2 } },
  { sourceBindingId: 'second', domain: { kind: 'time', field: 'timestamp', values: [Date.parse('2026-01-02') / 1000, Date.parse('2026-01-03') / 1000] }, fields: { timestamp: { kind: 'time', values: [Date.parse('2026-01-02') / 1000, Date.parse('2026-01-03') / 1000] }, second_value: { kind: 'number', values: [20, 30] } }, meta: { sourceId: 'metrics.series', sampled: false, partial: false, sourcePointCount: 2 } },
];

describe('ChartDefinitionRenderer', () => {
  beforeEach(() => {
    richChart.mockClear();
    setUnitPreferences(imperialUnits, { suppressEvent: true });
  });

  it('aligns sources by a sorted domain and forwards the saved display contract', () => {
    render(<ChartDefinitionRenderer definition={definition} datasets={datasets} height={280} />);
    const props = richChart.mock.calls[0]![0] as CapturedProps;
    expect(props.points.map((point) => typeof point.ts === 'number' ? new Date(point.ts * 1000).toISOString().slice(0, 10) : point.ts)).toEqual(['2026-01-01', '2026-01-02', '2026-01-03']);
    expect(props.series[0]!.values).toEqual([1, null, 3]);
    expect(props.series[1]!.values).toEqual([null, 20, 30]);
    expect(props.series[1]!.color).toBe('#123456');
    expect(props).toMatchObject({ xAxisLabel: 'Recorded at', yAxisLabel: 'Primary', yRightAxisLabel: 'Secondary', yRange: [0, 10], yRightRange: [20, 40], timeFilter: '6h', smoothness: 'smooth', showLegend: false, showGrid: false, showTooltip: false, showPoints: true, emptyTitle: 'Nothing yet', emptyDescription: 'Try another range.' });
  });

  it('distinguishes failed, partial, and refreshing data states', () => {
    const failed = render(<ChartDefinitionRenderer definition={definition} datasets={[]} height={280} error />);
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to load chart data');
    failed.unmount();

    const partial = render(<ChartDefinitionRenderer definition={definition} datasets={datasets} height={280} partial />);
    expect(screen.getByRole('status')).toHaveTextContent('Some data is unavailable');
    partial.unmount();

    render(<ChartDefinitionRenderer definition={definition} datasets={datasets} height={280} refreshing />);
    expect(screen.getByRole('status')).toHaveTextContent('Updating chart');
  });

  it('translates fill metadata into area mode without changing step interpolation', () => {
    const filledLine = { ...definition.series[0]!, mark: 'line' as const, fill: true };
    const unfilledStep = { ...definition.series[1]!, mark: 'step' as const };
    render(<ChartDefinitionRenderer definition={{ ...definition, series: [filledLine, unfilledStep] }} datasets={datasets} height={280} />);
    const props = richChart.mock.calls[0]![0] as CapturedProps;
    expect(props.series.map((series) => ({ mode: series.mode, interpolation: series.interpolation }))).toEqual([
      { mode: 'area', interpolation: undefined },
      { mode: 'line', interpolation: 'step' },
    ]);

    richChart.mockClear();
    const filledStep = { ...definition.series[0]!, mark: 'step' as const, fill: true };
    render(<ChartDefinitionRenderer definition={{ ...definition, series: [filledStep] }} datasets={[datasets[0]!]} height={280} />);
    expect((richChart.mock.calls[0]![0] as CapturedProps).series[0]).toMatchObject({ mode: 'area', interpolation: 'step' });
  });

  it('adds a non-color line pattern after the sixteen theme slots are exhausted', () => {
    const manySeries = Array.from({ length: 17 }, (_, index) => ({
      ...definition.series[0]!,
      id: `series-${index + 1}`,
      label: `Series ${index + 1}`,
      color: { mode: 'token' as const, token: `series-${String(index % 16 + 1).padStart(2, '0')}` as ChartColorToken },
    }));
    render(<ChartDefinitionRenderer definition={{ ...definition, series: manySeries }} datasets={[datasets[0]!]} height={280} />);
    const props = richChart.mock.calls[0]![0] as CapturedProps;
    expect(props.series[0]!.dash).toBeUndefined();
    expect(props.series[16]!.dash).toEqual([8, 4]);
  });

  describe('unit preferences', () => {
    const rangeDefinition: ChartDefinitionV1 = {
      ...definition,
      series: [
        { ...definition.series[0]!, y: { sourceBindingId: 'first', field: 'range_miles' } },
        { ...definition.series[1]!, y: { sourceBindingId: 'second', field: 'outside_temp_c' } },
      ],
      axes: {
        ...definition.axes,
        y: { ...definition.axes.y, unit: 'mi', domain: { mode: 'fixed', min: 0, max: 100 } },
        y2: { ...definition.axes.y2!, unit: 'C', domain: { mode: 'fixed', min: 0, max: 20 } },
      },
      annotations: [{ kind: 'horizontal_reference_line', value: 50, color: { mode: 'token', token: 'accent' } }],
    };
    const unitDatasets: ChartDataset[] = [
      { ...datasets[0]!, fields: { range_miles: { kind: 'number', unit: 'mi', values: [100, 10] } } },
      { ...datasets[1]!, fields: { ...datasets[1]!.fields, outside_temp_c: { kind: 'number', unit: 'C', values: [0, 10] } } },
    ];

    it('converts stored miles to kilometers and keeps Celsius for metric', () => {
      setUnitPreferences(metricUnits, { suppressEvent: true });
      render(<ChartDefinitionRenderer definition={rangeDefinition} datasets={unitDatasets} height={280} />);
      const props = richChart.mock.calls[0]![0] as CapturedProps & { yRange: [number, number]; referenceLines: Array<{ value: number }> };
      expect(props.yUnit).toBe('km');
      expect(props.yRightUnit).toBe('°C');
      expect(props.series[0]!.values[0]).toBeCloseTo(16.09344);
      expect(props.series[0]!.values[2]).toBeCloseTo(160.9344);
      expect(props.series[1]!.values).toEqual([null, 0, 10]);
      expect(props.yRange[1]).toBeCloseTo(160.9344);
      expect(props.referenceLines[0]!.value).toBeCloseTo(80.4672);
    });

    it('converts stored Celsius to Fahrenheit for imperial and keeps miles', () => {
      render(<ChartDefinitionRenderer definition={rangeDefinition} datasets={unitDatasets} height={280} />);
      const props = richChart.mock.calls[0]![0] as CapturedProps & { yRightRange: [number, number] };
      expect(props.yUnit).toBe('mi');
      expect(props.yRightUnit).toBe('°F');
      expect(props.series[0]!.values).toEqual([10, null, 100]);
      expect(props.series[1]!.values).toEqual([null, 32, 50]);
      expect(props.yRightRange).toEqual([32, 68]);
    });

    it('re-renders when the preference changes', () => {
      render(<ChartDefinitionRenderer definition={rangeDefinition} datasets={unitDatasets} height={280} />);
      expect((richChart.mock.calls.at(-1)![0] as CapturedProps).yUnit).toBe('mi');
      act(() => setUnitPreferences(metricUnits));
      expect((richChart.mock.calls.at(-1)![0] as CapturedProps).yUnit).toBe('km');
    });
  });
});
