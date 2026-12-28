import type { useNavigate } from '@tanstack/react-router';
import type { WidgetCtx } from '../registry';

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** The dashboard a trip or charging session was opened from, for its back button. */
    openedFrom?: string;
  }
}

type Navigate = ReturnType<typeof useNavigate>;

const from = ({ dashboardSlug }: WidgetCtx) => (dashboardSlug ? { state: { openedFrom: dashboardSlug } } : {});

export function openTrip(navigate: Navigate, ctx: WidgetCtx, tripId: string) {
  void navigate({ to: '/trips/$tripId', params: { tripId }, ...from(ctx) });
}

export function openChargeSession(navigate: Navigate, ctx: WidgetCtx, sessionId: string) {
  void navigate({ to: '/charging/$sessionId', params: { sessionId }, ...from(ctx) });
}
