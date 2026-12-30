import type React from 'react';
import { useChargingChartSeries } from '@riviamigo/hooks';
import { formatCurrency } from '@riviamigo/ui/lib/utils';
import type { WidgetCtx } from '../../registry';
import { pricePerKwh } from '../chart/pricePerKwh';

/**
 * The range's average price per kWh, for the Total Cost card. It reads the
 * sessions the Charging Cost chart reads and does the same math, so the two
 * agree. The line is null when there is nothing to average.
 */
export function ChargingAveragePrice({
  ctx,
  children,
}: {
  ctx: WidgetCtx;
  children: (line: string | null) => React.ReactNode;
}) {
  const { data, isPlaceholderData } = useChargingChartSeries(ctx.vehicleId, ctx.from, ctx.to);
  // While a new range or vehicle loads, the data is still the last one's.
  const price = isPlaceholderData ? null : pricePerKwh(data?.daily_sessions ?? []);
  return <>{children(price == null ? null : `${formatCurrency(price)}/kWh avg`)}</>;
}
