import React from 'react';
import { RichTimeSeriesChart, type RichSeries, type RichTimeSeriesChartProps } from '@riviamigo/ui/charts';
import { convertFromDisplay, resolveDisplayUnit, type DisplayUnit } from '@riviamigo/ui/lib/unitConversion';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';

type AxisRanges = { y?: [number, number]; y2?: [number, number] };

function convertRange(range: [number, number] | undefined, display: DisplayUnit): [number, number] | undefined {
  return range ? [display.convert(range[0]), display.convert(range[1])] : undefined;
}

function toStoredRange(range: [number, number] | undefined, storedUnit: string | undefined, display: DisplayUnit) {
  if (!range || !storedUnit || display.quantity === null) return range;
  return [convertFromDisplay(range[0], storedUnit), convertFromDisplay(range[1], storedUnit)] as [number, number];
}

/**
 * Dashboard chart renderers pass values, ranges and units in stored units
 * (mi, mph, Wh/mi, psi, C, m). This converts them to the user's units before
 * drawing, and reports resolved axis ranges back in stored units so saved
 * manual ranges stay valid when the preference changes. A unit that already
 * matches the preference converts as identity, so pre-converted callers pass
 * through unchanged.
 */
export function UnitAwareRichTimeSeriesChart(props: RichTimeSeriesChartProps) {
  useUnitPreferencesVersion();
  const { yUnit, yRightUnit, xUnit, xTime = true, onResolvedAxisRanges } = props;
  const yDisplay = resolveDisplayUnit(yUnit);
  const y2Display = resolveDisplayUnit(yRightUnit);
  const xDisplay = resolveDisplayUnit(xTime ? undefined : xUnit);

  const series: RichSeries[] = props.series.map((item) => {
    const display = item.yScale === 'y2' ? y2Display : yDisplay;
    if (display.quantity === null) return item;
    return { ...item, values: item.values.map((value) => (value == null || !Number.isFinite(value) ? value : display.convert(value))) };
  });
  const points = xDisplay.quantity === null
    ? props.points
    : props.points.map((point) => (typeof point.ts === 'number' ? { ...point, ts: xDisplay.convert(point.ts) } : point));

  const reportRanges = React.useMemo(() => {
    if (!onResolvedAxisRanges) return undefined;
    return (ranges: AxisRanges) => {
      const y = toStoredRange(ranges.y, yUnit, yDisplay);
      const y2 = toStoredRange(ranges.y2, yRightUnit, y2Display);
      onResolvedAxisRanges({ ...(y ? { y } : {}), ...(y2 ? { y2 } : {}) });
    };
    // yDisplay/y2Display derive from the units and the preference version.
  }, [onResolvedAxisRanges, yUnit, yRightUnit, yDisplay.unit, y2Display.unit]);

  return (
    <RichTimeSeriesChart
      {...props}
      points={points}
      series={series}
      yUnit={yDisplay.unit}
      yRightUnit={y2Display.unit}
      xUnit={xTime ? xUnit : xDisplay.unit}
      yRange={convertRange(props.yRange, yDisplay)}
      yRightRange={convertRange(props.yRightRange, y2Display)}
      xRange={convertRange(props.xRange, xDisplay)}
      referenceLines={props.referenceLines?.map((line) => ({ ...line, value: yDisplay.convert(line.value) }))}
      onResolvedAxisRanges={reportRanges}
    />
  );
}
