import type uPlot from 'uplot';
import { holdTextSelection } from '../lib/holdTextSelection';

/** The x values of the first and last bar a chart is zoomed to. */
export type BarZoom = readonly [first: number, last: number];

/**
 * The first and last bar whose slot a drag from `min` to `max` touched, which
 * may be one bar with empty days around it. Null when there is none, and for a
 * drag under half a slot, which is a click with an unsteady hand.
 */
export function barsInDrag(xs: ArrayLike<number>, slot: number, min: number, max: number): BarZoom | null {
  if (max - min < slot / 2) return null;
  let first: number | null = null;
  let last: number | null = null;
  for (let index = 0; index < xs.length; index += 1) {
    const x = xs[index]!;
    if (x + slot / 2 <= min || x - slot / 2 >= max) continue;
    first ??= x;
    last = x;
  }
  return first != null && last != null ? [first, last] : null;
}

/**
 * Makes a drag pick whole bars instead of zooming to the exact pixels. The
 * chart's owner passes the zoom back in, so it survives new data and a rebuild.
 *
 * It does not use uPlot's own drag, which jumps to the edge of the plot, or
 * loses the drag, when the pointer strays below it.
 */
export function barZoomOptions(getSlot: () => number, report: () => ((bars: BarZoom | null) => void) | undefined): {
  drag: uPlot.Cursor.Drag;
  bind: uPlot.Cursor.Bind;
  destroy: () => void;
} {
  let stop: (() => void) | null = null;

  const start = (chart: uPlot, event: MouseEvent) => {
    if (event.button !== 0) return;
    stop?.();
    holdTextSelection();
    const position = ({ clientX }: MouseEvent) => {
      const bounds = chart.over.getBoundingClientRect();
      return Math.max(0, Math.min(bounds.width, clientX - bounds.left));
    };
    const origin = position(event);
    const barsTo = (end: number) => barsInDrag(
      chart.data[0] as ArrayLike<number>,
      getSlot(),
      chart.posToVal(Math.min(origin, end), 'x'),
      chart.posToVal(Math.max(origin, end), 'x'),
    );
    const highlight = (bars: BarZoom | null) => {
      const half = getSlot() / 2;
      const left = bars ? Math.max(0, chart.valToPos(bars[0] - half, 'x')) : 0;
      const right = bars ? Math.min(chart.over.clientWidth, chart.valToPos(bars[1] + half, 'x')) : 0;
      chart.setSelect({ left, top: 0, width: right - left, height: bars ? chart.over.clientHeight : 0 }, false);
    };
    const move = (next: MouseEvent) => highlight(barsTo(position(next)));
    const finish = (last: MouseEvent) => {
      if (last.button !== 0) return;
      stop?.();
      const bars = barsTo(position(last));
      if (bars) report()?.(bars);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', finish);
    stop = () => {
      stop = null;
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', finish);
      highlight(null);
    };
  };

  return {
    drag: { x: false, y: false, setScale: false },
    bind: {
      mousedown: (chart) => (event) => { start(chart, event); return null; },
      // uPlot's own double-click zooms out without telling anyone.
      dblclick: () => () => { report()?.(null); return null; },
    },
    destroy: () => stop?.(),
  };
}
