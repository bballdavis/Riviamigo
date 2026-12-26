import type { WidgetCtx } from '../../registry';
import { BarFilterChip } from './BarFilterChip';
import { tripPeriodLabel } from './tripPeriodFilter';

/** Names the picked Daily Driving bar and clears it; nothing while no bar is picked. */
export function TripPeriodChip({ ctx }: { ctx: WidgetCtx }) {
  if (!ctx.tripPeriodSelection) return null;
  return (
    <BarFilterChip
      text={tripPeriodLabel(ctx.tripPeriodSelection)}
      title="Show all trips in the date range"
      onClear={() => ctx.setTripPeriodSelection?.(null)}
    />
  );
}
