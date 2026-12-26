import React from 'react';
import { useDashboardChartFavorites, useUpdateDashboardChartFavorite } from '@riviamigo/hooks';

interface FavoriteChartSelectionOptions {
  /** Per-user favorite key for this widget on this dashboard config. */
  storageKey: string;
  /** Chart IDs this widget can currently show. */
  chartIds: readonly string[];
  /** Shown only when the user has no usable favorite for this widget. */
  fallbackChartId: string;
}

interface FavoriteChartSelection {
  /** The chart to show: this session's pick, else the favorite, else the fallback. */
  chartId: string;
  /** The chart this widget opens on: the saved favorite, else the fallback. */
  defaultChartId: string;
  /** The chart the user starred, or null while the widget follows its configured default. */
  favoriteChartId: string | null;
  /** False until the favorites request has answered, so no fallback flashes in first. */
  ready: boolean;
  selectChart: (chartId: string) => void;
  setDefault: (chartId: string) => void;
  /** Removes the saved favorite so the widget follows its configured default again. */
  clearDefault: () => void;
}

interface ChartPick {
  key: string;
  chartId: string;
}

/**
 * Charts picked in sections that can leave the page and come back, by storage
 * key. The Trips page provides it, so a trip to the map and back keeps the chart.
 */
export const ChartPickMemoryContext = React.createContext<Map<string, ChartPick> | null>(null);

/**
 * Chart selection for a dashboard chart widget.
 *
 * The shown chart is derived on every render rather than copied into state
 * once, so a favorite that arrives after the chart catalog (or after a failed
 * refetch recovers) still takes effect. Only an explicit pick in this session
 * overrides the favorite.
 */
export function useFavoriteChartSelection({
  storageKey,
  chartIds,
  fallbackChartId,
}: FavoriteChartSelectionOptions): FavoriteChartSelection {
  const favorites = useDashboardChartFavorites();
  const updateFavorite = useUpdateDashboardChartFavorite();
  const memory = React.useContext(ChartPickMemoryContext);
  const [selection, setSelectionState] = React.useState<ChartPick | null>(() => memory?.get(storageKey) ?? null);
  const setSelection = React.useCallback((pick: ChartPick) => {
    memory?.set(pick.key, pick);
    setSelectionState(pick);
  }, [memory]);
  // `chartId: null` is a clear that has been asked for and not yet answered.
  const [pendingDefault, setPendingDefault] = React.useState<{
    key: string;
    chartId: string | null;
  } | null>(null);

  // A failed background refetch keeps the last answer in `data`, so read the
  // favorite from there rather than gating on `isSuccess`.
  const savedFavorite = favorites.data?.chart_favorites?.[storageKey];
  const ready = favorites.data !== undefined || !favorites.isLoading;
  const favoriteValue = pendingDefault?.key === storageKey ? pendingDefault.chartId : savedFavorite;
  const favoriteChartId =
    typeof favoriteValue === 'string' && chartIds.includes(favoriteValue) ? favoriteValue : null;
  const defaultChartId = favoriteChartId ?? fallbackChartId;
  const selectedChartId =
    selection?.key === storageKey && chartIds.includes(selection.chartId)
      ? selection.chartId
      : null;
  const chartId = selectedChartId ?? defaultChartId;

  const selectChart = React.useCallback(
    (next: string) => setSelection({ key: storageKey, chartId: next }),
    [setSelection, storageKey]
  );

  const setDefault = (next: string) => {
    // Marking a default does not switch the chart being looked at.
    setSelection({ key: storageKey, chartId });
    setPendingDefault({ key: storageKey, chartId: next });
    updateFavorite.mutate(
      { key: storageKey, chartId: next },
      { onSettled: () => setPendingDefault(null) }
    );
  };

  const clearDefault = () => {
    // Like marking a default, clearing one doesn't switch the chart being looked at.
    setSelection({ key: storageKey, chartId });
    setPendingDefault({ key: storageKey, chartId: null });
    updateFavorite.mutate(
      { key: storageKey, chartId: null },
      { onSettled: () => setPendingDefault(null) }
    );
  };

  return { chartId, defaultChartId, favoriteChartId, ready, selectChart, setDefault, clearDefault };
}
