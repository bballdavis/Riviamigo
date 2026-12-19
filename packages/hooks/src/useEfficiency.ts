import { useQuery } from '@tanstack/react-query';
import type { EfficiencyBandDimension, EfficiencyBandUnits } from '@riviamigo/types';
import { getUnitPreferences, type UnitPreferences } from '@riviamigo/ui/lib/utils';
import { api } from './api';
import { queryKeys } from './queryKeys';
import { useAuthReady } from './useAuthState';
import type { TripTagFilters } from './useTrips';

function normalizeTagFilters(filters?: TripTagFilters) {
  const tagIds = [...new Set(filters?.tagIds ?? [])].sort();
  return {
    tagIds,
    tagMatch: filters?.tagMatch === 'any' ? 'any' as const : 'all' as const,
    untagged: Boolean(filters?.untagged) && tagIds.length === 0,
  };
}

export function useEfficiencySummary(vehicleId: string | null, from: string | null, to: string | null, filters?: TripTagFilters) {
  const authReady = useAuthReady();
  const lifetime = !from && !to;
  const tagFilters = normalizeTagFilters(filters);
  return useQuery({
    queryKey: ['efficiency', 'summary', vehicleId, from, to, lifetime, tagFilters],
    queryFn: () => api.getEfficiencySummary(vehicleId!, from, to, lifetime, tagFilters),
    enabled: authReady && !!vehicleId,
    staleTime: 5 * 60 * 1000,
    refetchOnMount: 'always',
    placeholderData: (previous) => previous,
  });
}

export function useEfficiencyByMode(vehicleId: string | null, from: string | null, to: string | null, filters?: TripTagFilters) {
  const authReady = useAuthReady();
  const lifetime = !from && !to;
  const tagFilters = normalizeTagFilters(filters);
  return useQuery({
    queryKey: ['efficiency', 'by-mode', vehicleId, from, to, lifetime, tagFilters],
    queryFn: () => api.getEfficiencyByMode(vehicleId!, from, to, lifetime, tagFilters),
    enabled: authReady && !!vehicleId,
    staleTime: 5 * 60 * 1000,
    refetchOnMount: 'always',
    placeholderData: (previous) => previous,
  });
}

/** `window` is the rolling average's trailing window (`24h`, `7d` or `30d`); the API defaults to `7d`. */
export function useEfficiencyTrend(vehicleId: string | null, from: string | null, to: string | null, filters?: TripTagFilters, window?: string) {
  const authReady = useAuthReady();
  const lifetime = !from && !to;
  const tagFilters = normalizeTagFilters(filters);
  return useQuery({
    queryKey: ['efficiency', 'trend', vehicleId, from, to, lifetime, tagFilters, window ?? null],
    queryFn: () => api.getEfficiencyTrend(vehicleId!, from, to, lifetime, tagFilters, window),
    enabled: authReady && !!vehicleId,
    staleTime: 5 * 60 * 1000,
    refetchOnMount: 'always',
    placeholderData: (previous) => previous,
  });
}

export function useEfficiencyVsTemp(vehicleId: string | null, from: string | null, to: string | null, filters?: TripTagFilters) {
  const authReady = useAuthReady();
  const lifetime = !from && !to;
  const tagFilters = normalizeTagFilters(filters);
  return useQuery({
    queryKey: ['efficiency', 'vs-temp', vehicleId, from, to, lifetime, tagFilters],
    queryFn: () => api.getEfficiencyVsTemp(vehicleId!, from, to, lifetime, tagFilters),
    enabled: authReady && !!vehicleId,
    staleTime: 10 * 60 * 1000,
    refetchOnMount: 'always',
    placeholderData: (previous) => previous,
  });
}

export function useEfficiencyByTag(vehicleId: string | null, from: string | null, to: string | null, filters?: TripTagFilters) {
  const authReady = useAuthReady();
  const lifetime = !from && !to;
  const tagFilters = normalizeTagFilters(filters);
  return useQuery({
    queryKey: ['efficiency', 'by-tag', vehicleId, from, to, lifetime, tagFilters],
    queryFn: () => api.getEfficiencyByTag(vehicleId!, from, to, lifetime, tagFilters),
    enabled: authReady && !!vehicleId,
    staleTime: 5 * 60 * 1000,
    refetchOnMount: 'always',
    placeholderData: (previous) => previous,
  });
}

/** Speed bands follow the speed unit and trip-length bands the distance unit, so a Custom mix applies. */
export function efficiencyBandUnits(
  dimension: EfficiencyBandDimension,
  prefs: UnitPreferences = getUnitPreferences(),
): EfficiencyBandUnits {
  const metric = dimension === 'speed' ? prefs.speed_unit === 'kmh' : prefs.distance_unit === 'kilometers';
  return metric ? 'metric' : 'imperial';
}

export function useEfficiencyBands(
  vehicleId: string | null,
  dimension: EfficiencyBandDimension,
  units: EfficiencyBandUnits,
  from: string | null,
  to: string | null,
  filters?: TripTagFilters,
) {
  const authReady = useAuthReady();
  const lifetime = !from && !to;
  const tagFilters = normalizeTagFilters(filters);
  return useQuery({
    queryKey: queryKeys.efficiency.bands(vehicleId, dimension, units, from, to, lifetime, tagFilters),
    queryFn: () => api.getEfficiencyBands(vehicleId!, dimension, units, from, to, lifetime, tagFilters),
    enabled: authReady && !!vehicleId,
    staleTime: 10 * 60 * 1000,
    refetchOnMount: 'always',
    placeholderData: (previous) => previous,
  });
}
