import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ChartPick,
  DismissibleNotice,
  MapStylePreference,
  OverviewVehicleStyle,
  OverviewViewPreference,
  TableLayout,
  TripsViewPreference,
  UserPreferencesResponse,
} from '@riviamigo/types';
import { api } from './api';
import { useAuthReady } from './useAuthState';
import { queryKeys } from './queryKeys';

/**
 * The combined preference endpoint deliberately shares the long-standing
 * unit-preference key so existing callers continue to receive fresh data.
 */
export function useUserPreferences() {
  const authReady = useAuthReady();
  return useQuery({
    queryKey: queryKeys.unitPreferences.current,
    queryFn: (): Promise<UserPreferencesResponse> => api.apiFetch('GET', '/v1/auth/preferences'),
    enabled: authReady,
    staleTime: 5 * 60 * 1000,
  });
}

export function useUpdateMapStyle() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (mapStyle: MapStylePreference) => api.apiFetch<{ map_style: MapStylePreference }>('PUT', '/v1/auth/preferences/map-style', { map_style: mapStyle }),
    onMutate: async (mapStyle) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.unitPreferences.current });
      const previous = queryClient.getQueryData<UserPreferencesResponse>(queryKeys.unitPreferences.current);
      if (previous) queryClient.setQueryData(queryKeys.unitPreferences.current, { ...previous, map_style: mapStyle });
      return { previous };
    },
    onError: (_error, _mapStyle, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.unitPreferences.current, context.previous);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.unitPreferences.current });
    },
  });
}

/** Show or hide the Ownership dashboard for the signed-in user. */
export function useUpdateOwnershipPreference() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      api.apiFetch<{ ownership_enabled: boolean }>('PUT', '/v1/auth/preferences/ownership', {
        ownership_enabled: enabled,
      }),
    onMutate: async (enabled) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.unitPreferences.current });
      const previous = queryClient.getQueryData<UserPreferencesResponse>(queryKeys.unitPreferences.current);
      if (previous) {
        queryClient.setQueryData(queryKeys.unitPreferences.current, { ...previous, ownership_enabled: enabled });
      }
      return { previous };
    },
    onError: (_error, _enabled, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.unitPreferences.current, context.previous);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.unitPreferences.current });
    },
  });
}

/** Remember the Vehicle Overview view (cluster or map) for the signed-in user. */
export function useUpdateOverviewView() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (view: OverviewViewPreference) =>
      api.apiFetch<{ overview_view: OverviewViewPreference }>('PUT', '/v1/auth/preferences/overview-view', {
        overview_view: view,
      }),
    onMutate: async (view) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.unitPreferences.current });
      const previous = queryClient.getQueryData<UserPreferencesResponse>(queryKeys.unitPreferences.current);
      if (previous) {
        queryClient.setQueryData(queryKeys.unitPreferences.current, { ...previous, overview_view: view });
      }
      return { previous };
    },
    onError: (_error, _view, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.unitPreferences.current, context.previous);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.unitPreferences.current });
    },
  });
}

/** Remember whether the Trips page shows its charts or its map for the signed-in user. */
export function useUpdateTripsView() {
  const queryClient = useQueryClient();
  return useMutation({
    // One save at a time, so quick taps back and forth end on the last one.
    scope: { id: 'trips-view' },
    mutationFn: (view: TripsViewPreference) =>
      api.apiFetch<{ trips_view: TripsViewPreference }>('PUT', '/v1/auth/preferences/trips-view', {
        trips_view: view,
      }),
    onMutate: async (view) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.unitPreferences.current });
      const previous = queryClient.getQueryData<UserPreferencesResponse>(queryKeys.unitPreferences.current);
      if (previous) {
        queryClient.setQueryData(queryKeys.unitPreferences.current, { ...previous, trips_view: view });
      }
      return { previous };
    },
    onError: (_error, _view, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.unitPreferences.current, context.previous);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.unitPreferences.current });
    },
  });
}

/** Save how the Overview shows the vehicle's doors and tires for the signed-in user. */
export function useUpdateOverviewVehicleStyle() {
  const queryClient = useQueryClient();
  return useMutation({
    scope: { id: 'overview-vehicle-style' },
    mutationFn: (style: OverviewVehicleStyle) =>
      api.apiFetch<{ overview_vehicle_style: OverviewVehicleStyle }>('PUT', '/v1/auth/preferences/overview-vehicle-style', {
        overview_vehicle_style: style,
      }),
    onMutate: async (style) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.unitPreferences.current });
      const previous = queryClient.getQueryData<UserPreferencesResponse>(queryKeys.unitPreferences.current);
      if (previous) {
        queryClient.setQueryData(queryKeys.unitPreferences.current, { ...previous, overview_vehicle_style: style });
      }
      return { previous };
    },
    onError: (_error, _style, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.unitPreferences.current, context.previous);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.unitPreferences.current });
    },
  });
}

/** Remember whether the Vehicle Overview's location map is expanded for the signed-in user. */
export function useUpdateOverviewMapExpanded() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (expanded: boolean) =>
      api.apiFetch<{ overview_map_expanded: boolean }>('PUT', '/v1/auth/preferences/overview-map-expanded', {
        overview_map_expanded: expanded,
      }),
    onMutate: async (expanded) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.unitPreferences.current });
      const previous = queryClient.getQueryData<UserPreferencesResponse>(queryKeys.unitPreferences.current);
      if (previous) {
        queryClient.setQueryData(queryKeys.unitPreferences.current, { ...previous, overview_map_expanded: expanded });
      }
      return { previous };
    },
    onError: (_error, _expanded, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.unitPreferences.current, context.previous);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.unitPreferences.current });
    },
  });
}

/** The key a hidden notice is stored under: one notice, for one vehicle. */
export function dismissedNoticeKey(notice: DismissibleNotice, vehicleId: string): string {
  return `${notice}:${vehicleId}`;
}

/**
 * Hide a notice for good for the signed-in user, on every device. Takes a
 * {@link dismissedNoticeKey}. The notice disappears at once and comes back if
 * the server refuses.
 */
export function useDismissNotice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (key: string) =>
      api.apiFetch<{ dismissed_notices: Record<string, string> }>('PUT', '/v1/auth/preferences/dismissed-notices', {
        notice: key,
        dismissed: true,
      }),
    onMutate: async (key) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.unitPreferences.current });
      const previous = queryClient.getQueryData<UserPreferencesResponse>(queryKeys.unitPreferences.current);
      if (previous) {
        queryClient.setQueryData(queryKeys.unitPreferences.current, {
          ...previous,
          dismissed_notices: { ...previous.dismissed_notices, [key]: new Date().toISOString() },
        });
      }
      return { previous };
    },
    onError: (_error, _key, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.unitPreferences.current, context.previous);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.unitPreferences.current });
    },
  });
}

/** Save a table's columns, order and default sort for the signed-in user; a null layout goes back to the app default. */
export function useUpdateTableLayout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tableId, layout }: { tableId: string; layout: TableLayout | null }) =>
      api.apiFetch<{ table_layouts: Record<string, TableLayout> }>('PUT', '/v1/auth/preferences/table-layouts', {
        table_id: tableId,
        layout,
      }),
    onSuccess: async ({ table_layouts }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.unitPreferences.current });
      queryClient.setQueryData<UserPreferencesResponse>(queryKeys.unitPreferences.current, (current) =>
        current ? { ...current, table_layouts } : current);
      void queryClient.invalidateQueries({ queryKey: queryKeys.unitPreferences.current });
    },
  });
}

/** Remember what the signed-in user picked on a chart's own switch. */
export function useUpdateChartPick() {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.unitPreferences.current;
  return useMutation({
    // One save at a time, so quick taps back and forth end on the last one.
    scope: { id: 'chart-picks' },
    mutationFn: (pick: ChartPick & { key: string }) =>
      api.apiFetch<{ chart_picks: Record<string, ChartPick> }>('PUT', '/v1/auth/preferences/chart-picks', pick),
    onMutate: async ({ key, authored, value }) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<UserPreferencesResponse>(queryKey);
      if (previous) {
        queryClient.setQueryData(queryKey, {
          ...previous,
          chart_picks: { ...previous.chart_picks, [key]: { authored, value } },
        });
      }
      return { previous };
    },
    onError: (_error, _pick, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
  });
}

/** Whether the signed-in user shows the Ownership dashboard. Off until they turn it on, while it is in preview. */
export function useOwnershipEnabled(): boolean {
  return useUserPreferences().data?.ownership_enabled === true;
}
