export interface ChargeCostFields {
  cost_usd: number | null;
  session_fee_usd?: number | null | undefined;
}

/**
 * Whole cents, rounded by the same Intl rules as `formatCurrency`, so parts add
 * up to what is shown. `toFixed` differs on some half cents, such as 1.005.
 */
function cents(value: number) {
  const shown = value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    useGrouping: false,
  });
  return Math.round(Number(shown) * 100);
}

/**
 * A cost split into energy and session fee, or null when there is no fee to
 * show. The energy part is what the shown fee leaves of the shown cost, so the
 * two always add up to it.
 */
export function splitSessionFee(session: ChargeCostFields): { energy: number; fee: number } | null {
  const { cost_usd: cost, session_fee_usd: fee } = session;
  if (cost == null || fee == null || cents(fee) <= 0 || cents(fee) > cents(cost)) return null;
  return { energy: (cents(cost) - cents(fee)) / 100, fee: cents(fee) / 100 };
}
