import * as React from 'react';
import { useUpdateChartPick, useUserPreferences } from '@riviamigo/hooks';

/**
 * A chart's current period or view: what the user last picked on the chart's
 * own switch, saved to their account, else the chart's saved default. A pick
 * stands only while that default is the one it was made over, so changing the
 * default in the chart editor shows it.
 */
export function useViewerPick<T extends string>(kind: 'period' | 'view', slug: string, authored: T) {
  const { data: preferences } = useUserPreferences();
  const { mutate: save } = useUpdateChartPick();
  // Stands in until the account's preferences have loaded.
  const [early, setEarly] = React.useState<{ authored: T; value: T } | null>(null);
  const key = `${kind}:${slug}`;
  const pick = preferences ? preferences.chart_picks?.[key] : early;
  const setPick = (value: T) => {
    setEarly({ authored, value });
    save({ key, authored, value });
  };
  return [pick?.authored === authored ? (pick.value as T) : authored, setPick] as const;
}
