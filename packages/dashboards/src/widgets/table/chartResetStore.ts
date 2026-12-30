import * as React from 'react';

/**
 * Whether the chart whose bars filter a list is on screen with its own reset
 * button. There is one reset for a filter: the chart's, or while the chart is
 * not shown (Map, or another chart picked) the one on the list's label.
 */
type FilteredList = 'trips' | 'charging' | 'drain';

const shown: Record<FilteredList, number> = { trips: 0, charging: 0, drain: 0 };
const listeners = new Set<() => void>();

function change(list: FilteredList, by: number) {
  shown[list] += by;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called by the chart. Before paint, so the button never shows in both places. */
export function useShowsChartReset(list: FilteredList, shows: boolean) {
  React.useLayoutEffect(() => {
    if (!shows) return undefined;
    change(list, 1);
    return () => change(list, -1);
  }, [list, shows]);
}

export function useChartResetShown(list: FilteredList): boolean {
  return React.useSyncExternalStore(subscribe, () => shown[list] > 0, () => false);
}
