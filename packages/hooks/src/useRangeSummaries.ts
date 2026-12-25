import { useQuery } from '@tanstack/react-query';
import { rangeSummaryClient } from './api';
import { queryKeys } from './queryKeys';
import { useAuthReady } from './useAuthState';

/**
 * The numbers behind the Overview stat rows for the page's range. Pass
 * whether a popup that shows them is open: nothing is fetched until then, and
 * every popup of the group shares one request. The previous range's values are
 * not kept while a new range loads, since a popup names its range. A request
 * nobody waits for any more is aborted, which stops its read on the server.
 */
export function useOverviewRangeSummary(
  vehicleId: string | null,
  from: string | null,
  to: string | null,
  enabled: boolean,
) {
  const authReady = useAuthReady();
  return useQuery({
    queryKey: queryKeys.overview.rangeSummary(vehicleId, from, to),
    queryFn: ({ signal }) => rangeSummaryClient.getOverview(vehicleId!, from, to, signal),
    enabled: authReady && !!vehicleId && enabled,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

/** The sessions and energy behind the charging cards; fetched as above. */
export function useChargingSummaryDetails(
  vehicleId: string | null,
  from: string | null,
  to: string | null,
  enabled: boolean,
) {
  const authReady = useAuthReady();
  return useQuery({
    queryKey: queryKeys.charging.summaryDetails(vehicleId, from, to),
    queryFn: ({ signal }) => rangeSummaryClient.getCharging(vehicleId!, from, to, signal),
    enabled: authReady && !!vehicleId && enabled,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}
