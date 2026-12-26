import * as React from 'react';
import type { PeriodBarDatum } from './periodBarShape';
import type { ChartPeriod } from '../lib/chartPeriods';

interface Span {
  from: string;
  to: string;
}

/** How far a press may travel and still be a click rather than a drag. */
const CLICK_SLOP = 8;

/**
 * Dragging across the bars zooms to them. A press is one or the other, never
 * both: `endPress` says whether it was a click.
 */
export function usePeriodZoom(data: PeriodBarDatum[], period: ChartPeriod) {
  const pressRef = React.useRef<{ x: number; zoomed: boolean } | null>(null);
  const [zoom, setZoom] = React.useState<Span | null>(null);
  const [drag, setDrag] = React.useState<Span | null>(null);

  // A zoom names periods of one grouping and range; it means nothing in another.
  const rangeKey = `${period}:${data[0]?.start ?? ''}:${data.at(-1)?.start ?? ''}`;
  React.useEffect(() => {
    setZoom(null);
    setDrag(null);
  }, [rangeKey]);

  const visible = React.useMemo(
    () => (zoom ? data.filter((datum) => datum.start >= zoom.from && datum.start <= zoom.to) : data),
    [data, zoom],
  );
  const span = drag && drag.from !== drag.to ? drag : null;

  return {
    visible,
    zoomed: zoom != null,
    resetZoom: () => setZoom(null),
    /** The bars being dragged across, once there is more than one. */
    span,
    startPress: (x: number) => {
      pressRef.current = { x, zoomed: false };
    },
    endPress: (x: number) => {
      const press = pressRef.current;
      pressRef.current = null;
      return !press || (!press.zoomed && Math.abs(x - press.x) <= CLICK_SLOP);
    },
    startDrag: (start: string) => setDrag({ from: start, to: start }),
    moveDrag: (to: string) => setDrag((current) => (current && current.to !== to ? { ...current, to } : current)),
    cancelDrag: () => setDrag(null),
    finishDrag: () => {
      if (span) {
        const [from, to] = [span.from, span.to].sort() as [string, string];
        setZoom({ from, to });
        if (pressRef.current) pressRef.current.zoomed = true;
      }
      setDrag(null);
    },
  };
}

export type PeriodZoom = ReturnType<typeof usePeriodZoom>;
