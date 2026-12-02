import React from 'react';
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setUnitPreferences, type UnitPreferences } from '@riviamigo/ui/lib/utils';

const richChart = vi.hoisted(() => vi.fn((_props: Record<string, unknown>) => <div data-testid="rich-chart" />));
vi.mock('@riviamigo/ui/charts', () => ({ RichTimeSeriesChart: richChart }));

import { UnitAwareRichTimeSeriesChart } from '../../../../packages/dashboards/src/widgets/chart/UnitAwareRichTimeSeriesChart';

const imperial: UnitPreferences = {
  mode: 'imperial', distance_unit: 'miles', speed_unit: 'mph', temperature_unit: 'fahrenheit',
  pressure_unit: 'psi', altitude_unit: 'feet', place_radius_unit: 'feet', efficiency_display: 'distance_per_energy',
};
const metric: UnitPreferences = {
  ...imperial, mode: 'metric', distance_unit: 'kilometers', speed_unit: 'kmh', temperature_unit: 'celsius',
  pressure_unit: 'kpa', altitude_unit: 'meters', place_radius_unit: 'meters',
};

type Captured = {
  points: Array<{ ts: number | string }>;
  series: Array<{ values: Array<number | null> }>;
  yUnit?: string; yRightUnit?: string; xUnit?: string;
  yRange?: [number, number]; xRange?: [number, number];
  onResolvedAxisRanges?: (ranges: { y?: [number, number]; y2?: [number, number] }) => void;
};

describe('UnitAwareRichTimeSeriesChart', () => {
  beforeEach(() => {
    richChart.mockClear();
    setUnitPreferences(metric, { suppressEvent: true });
  });

  it('converts stored mileage on y2 and an odometer x axis, leaving kWh alone', () => {
    render(
      <UnitAwareRichTimeSeriesChart
        points={[{ ts: 1000 }, { ts: 2000 }]}
        series={[
          { key: 'capacity', label: 'Capacity', values: [130, 129], yScale: 'y' },
          { key: 'odometer', label: 'Mileage', values: [1000, null], yScale: 'y2' },
        ]}
        xTime={false}
        xUnit="mi"
        yUnit="kWh"
        yRightUnit="mi"
        xRange={[0, 100]}
        yRange={[120, 140]}
      />,
    );
    const props = richChart.mock.calls[0]![0] as Captured;
    expect(props.xUnit).toBe('km');
    expect(props.points[0]!.ts).toBeCloseTo(1609.344);
    expect(props.xRange![1]).toBeCloseTo(160.9344);
    expect(props.yUnit).toBe('kWh');
    expect(props.yRange).toEqual([120, 140]);
    expect(props.series[0]!.values).toEqual([130, 129]);
    expect(props.yRightUnit).toBe('km');
    expect(props.series[1]!.values[0]).toBeCloseTo(1609.344);
    expect(props.series[1]!.values[1]).toBeNull();
  });

  it('reports resolved axis ranges back in stored units', () => {
    const onResolved = vi.fn();
    render(
      <UnitAwareRichTimeSeriesChart
        points={[{ ts: '2026-01-01' }]}
        series={[{ key: 'speed', label: 'Speed', values: [60] }]}
        yUnit="mph"
        onResolvedAxisRanges={onResolved}
      />,
    );
    const props = richChart.mock.calls[0]![0] as Captured;
    expect(props.series[0]!.values[0]).toBeCloseTo(96.56, 1);
    props.onResolvedAxisRanges!({ y: [0, 160.9344] });
    expect(onResolved.mock.calls[0]![0].y[1]).toBeCloseTo(100);
  });

  it('passes already-converted units through unchanged', () => {
    render(
      <UnitAwareRichTimeSeriesChart
        points={[{ ts: '2026-01-01' }]}
        series={[{ key: 'eff', label: 'Efficiency', values: [5.1] }]}
        yUnit="km/kWh"
        yRange={[0, 8]}
      />,
    );
    const props = richChart.mock.calls[0]![0] as Captured;
    expect(props.series[0]!.values).toEqual([5.1]);
    expect(props.yRange).toEqual([0, 8]);
    expect(props.yUnit).toBe('km/kWh');
  });

  it('leaves time axes and imperial preferences untouched', () => {
    setUnitPreferences(imperial, { suppressEvent: true });
    render(
      <UnitAwareRichTimeSeriesChart
        points={[{ ts: 1700000000 }]}
        series={[{ key: 'range', label: 'Range', values: [250] }]}
        xUnit="mi"
        yUnit="mi"
      />,
    );
    const props = richChart.mock.calls[0]![0] as Captured;
    expect(props.points[0]!.ts).toBe(1700000000);
    expect(props.series[0]!.values).toEqual([250]);
    expect(props.yUnit).toBe('mi');
  });
});
