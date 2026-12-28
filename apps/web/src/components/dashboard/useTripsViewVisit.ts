import * as React from 'react';
import type { WidgetCtx } from '@riviamigo/dashboards';
import { useVisitState } from '@riviamigo/dashboards/pageVisit';
import type { TripsViewPreference } from '@riviamigo/types';

/**
 * The view the Trips page is on for this visit. It is page state, not saved,
 * and lives here so it outlives the dashboard renderer, which starts over when
 * a unit changes and when edit mode opens or closes. A new visit or another
 * account goes back to null: open on the saved choice.
 */
export function useTripsViewVisit(visitId: string, userId: string | null | undefined) {
  const [tripsView, setTripsView] = useVisitState<TripsViewPreference | null>(visitId, 'trips-view', userId ?? '', null);
  return React.useMemo(() => ({ tripsView, setTripsView }) satisfies Partial<WidgetCtx>, [tripsView, setTripsView]);
}
