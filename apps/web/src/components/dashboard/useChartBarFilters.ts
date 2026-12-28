import * as React from 'react';
import type { ChartBarFilter, WidgetCtx } from '@riviamigo/dashboards';
import { useVisitState, visitContext } from '@riviamigo/dashboards/pageVisit';
import type { DashboardTimeframe } from '@riviamigo/types';
import type { WidgetInstance } from '@riviamigo/dashboards/schema';

/**
 * The chart bars picked, or dragged across, to filter a list on the page. They
 * belong to the visit and are not saved: a new vehicle, date range or dashboard
 * clears them, and going back to the page brings them back.
 */
export function useChartBarFilters(
  visitId: string,
  vehicleId: string | null,
  timeframe: DashboardTimeframe,
  widgets: readonly WidgetInstance[] | undefined,
) {
  const context = visitContext({ vehicleId, timeframe, from: null, to: null });
  const [chargeBarFilter, setChargeBarFilter] = useVisitState<ChartBarFilter | null>(visitId, 'charge-bars', context, null);
  const [tripBarFilter, setTripBarFilter] = useVisitState<ChartBarFilter | null>(visitId, 'trip-bars', context, null);

  // Only a dashboard with Trip History or Trip Map has anything for a bar to filter.
  const filtersTrips = widgets?.some(
    (widget) => widget.definitionId === 'trips.table' || widget.definitionId === 'trips.map',
  ) ?? false;

  return React.useMemo(
    () =>
      ({
        chargeBarFilter,
        setChargeBarFilter,
        tripBarFilter,
        ...(filtersTrips ? { setTripBarFilter } : {}),
      }) satisfies Partial<WidgetCtx>,
    [chargeBarFilter, setChargeBarFilter, tripBarFilter, setTripBarFilter, filtersTrips],
  );
}
