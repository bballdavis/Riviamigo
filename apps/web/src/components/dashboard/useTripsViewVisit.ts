import * as React from 'react';
import type { WidgetCtx } from '@riviamigo/dashboards';
import type { TripsViewPreference } from '@riviamigo/types';

/**
 * The view the Trips page is on for this visit. It is page state, not saved,
 * and lives here so it outlives the dashboard renderer, which starts over when
 * a unit changes and when edit mode opens or closes. Leaving the page, another
 * dashboard, or another account goes back to null: open on the saved choice.
 */
export function useTripsViewVisit(userId: string | null | undefined, slug: string) {
  const owner = `${userId ?? ''}:${slug}`;
  const [visit, setVisit] = React.useState<{ owner: string; view: TripsViewPreference | null }>({ owner, view: null });
  if (visit.owner !== owner) setVisit({ owner, view: null });
  const tripsView = visit.owner === owner ? visit.view : null;
  const setTripsView = React.useCallback((view: TripsViewPreference) => setVisit({ owner, view }), [owner]);
  return React.useMemo(() => ({ tripsView, setTripsView }) satisfies Partial<WidgetCtx>, [tripsView, setTripsView]);
}
