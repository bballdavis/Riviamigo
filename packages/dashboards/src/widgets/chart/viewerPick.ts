import * as React from 'react';

/**
 * What a viewer last picked on each chart's own switch, kept
 * until the page reloads. The saved default stays the chart's own.
 */
const picks = new Map<string, { authored: string; value: string }>();

/**
 * A chart's current period or view: the viewer's pick, else the chart's saved
 * default. A pick stands only while that default is the one it was made over,
 * so changing the default in the chart editor shows it.
 */
export function useViewerPick<T extends string>(kind: 'period' | 'view', slug: string, authored: T) {
  const [, refresh] = React.useReducer((count: number) => count + 1, 0);
  const key = `${kind}:${slug}`;
  const pick = picks.get(key);
  const setPick = (value: T) => {
    picks.set(key, { authored, value });
    refresh();
  };
  return [pick?.authored === authored ? (pick.value as T) : authored, setPick] as const;
}

/** Test seam: forgets every pick. */
export function resetViewerPicks() {
  picks.clear();
}
