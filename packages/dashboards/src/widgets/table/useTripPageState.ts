import React from 'react';
import type { WidgetCtx } from '../../registry';
import { resetTripSelection } from './tripSelectionStore';
import { resetTripTableState } from './tripTableStateStore';

/**
 * Drops the selected trips, search and table page when the dashboard, vehicle
 * or date range changes and when the dashboard closes. It belongs to the dashboard, not
 * to Trip Map or Trip History, because the map comes and goes while they stay.
 *
 * Clearing in a layout-effect cleanup runs before the table registers its rows
 * for the new range, which clearing any later would throw away.
 */
export function useTripPageState(
  dashboardId: string,
  { vehicleId, from, to }: Pick<WidgetCtx, 'vehicleId' | 'from' | 'to'>,
) {
  React.useLayoutEffect(() => {
    const contextKey = `${dashboardId}::${vehicleId}::${from}::${to}`;
    return () => {
      resetTripSelection(contextKey, { force: true });
      resetTripTableState(contextKey, { force: true });
    };
  }, [dashboardId, vehicleId, from, to]);
}
