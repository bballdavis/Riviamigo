import * as React from 'react';
import type { TripPeriodSelection, WidgetCtx } from '@riviamigo/dashboards';
import type { DashboardTimeframe } from '@riviamigo/types';
import type { WidgetInstance } from '@riviamigo/dashboards/schema';

/**
 * The chart bars picked to filter a list on the page. They are page state, not
 * saved: a new vehicle or date range clears them.
 */
export function useChartBarFilters(
  vehicleId: string | null,
  timeframe: DashboardTimeframe,
  slug: string,
  widgets: readonly WidgetInstance[] | undefined,
) {
  const [chargeSessionDayLocal, setChargeSessionDayLocal] = React.useState<string | null>(null);
  const [tripPeriodSelection, setTripPeriodSelection] = React.useState<TripPeriodSelection | null>(null);

  React.useEffect(() => {
    setChargeSessionDayLocal(null);
  }, [vehicleId, timeframe]);
  React.useEffect(() => {
    setTripPeriodSelection(null);
  }, [vehicleId, timeframe, slug]);

  // Only a dashboard with Trip History or Trip Map has anything for a bar to filter.
  const filtersTrips = widgets?.some(
    (widget) => widget.definitionId === 'trips.table' || widget.definitionId === 'trips.map',
  ) ?? false;

  return React.useMemo(
    () =>
      ({
        chargeSessionDayLocal,
        setChargeSessionDayLocal,
        tripPeriodSelection,
        ...(filtersTrips ? { setTripPeriodSelection } : {}),
      }) satisfies Partial<WidgetCtx>,
    [chargeSessionDayLocal, tripPeriodSelection, filtersTrips],
  );
}
