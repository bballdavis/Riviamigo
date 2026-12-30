/**
 * Which bar series stack on each other, and how far their stacks reach. uPlot
 * ranges a Y scale from single series values, so a stacked chart has to widen
 * that range to its totals.
 */

export type StackMember = {
  key: string;
  mode?: string | undefined;
  stackId?: string | undefined;
  yScale?: 'y' | 'y2' | undefined;
  tooltipOnly?: boolean | undefined;
};

/** Whether `other` is a bar in the same stack as `item`: same `stackId`, same Y axis. */
export function sharesBarStack(item: StackMember, other: StackMember, chartMode: string): boolean {
  return !!item.stackId
    && other.stackId === item.stackId
    && (other.yScale ?? 'y') === (item.yScale ?? 'y')
    && (other.mode ?? chartMode) === 'bar';
}

/** Whether a Y axis draws any stacked bars. */
export function hasStackedBars(series: readonly StackMember[], scale: 'y' | 'y2', chartMode: string): boolean {
  return series.some((item) => (item.yScale ?? 'y') === scale && sharesBarStack(item, item, chartMode));
}

/**
 * The lowest and highest totals the drawn stacks of one Y axis reach between
 * two x indices, adding positive and negative pieces separately. A hidden piece
 * still counts when a drawn one sits above it, as the bars leave room for it.
 * `data` is uPlot's aligned data: x first, then one array per series. Null when
 * no stacked bar is drawn there.
 */
export function getStackedBarExtent(
  data: ArrayLike<ArrayLike<number | null | undefined>>,
  series: readonly StackMember[],
  { scale, chartMode, hiddenKeys, from, to }: {
    scale: 'y' | 'y2';
    chartMode: string;
    hiddenKeys: ReadonlySet<string>;
    from: number;
    to: number;
  },
): [number, number] | null {
  let low = 0;
  let high = 0;
  let drawn = false;
  for (let index = from; index <= to; index += 1) {
    const totals = new Map<string, { positive: number; negative: number }>();
    series.forEach((item, seriesIndex) => {
      if ((item.yScale ?? 'y') !== scale || !sharesBarStack(item, item, chartMode)) return;
      const value = data[seriesIndex + 1]?.[index];
      if (value == null || !Number.isFinite(value)) return;
      const total = totals.get(item.stackId!) ?? { positive: 0, negative: 0 };
      if (value > 0) total.positive += value;
      else total.negative += value;
      totals.set(item.stackId!, total);
      if (hiddenKeys.has(item.key) || item.tooltipOnly) return;
      drawn = true;
      low = Math.min(low, total.negative);
      high = Math.max(high, total.positive);
    });
  }
  return drawn ? [low, high] : null;
}
