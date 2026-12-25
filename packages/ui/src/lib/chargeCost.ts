export interface ChargeCostFields {
  cost_usd: number | null;
  session_fee_usd?: number | null | undefined;
}

/** Whole cents, rounded as `formatCurrency` rounds, so parts add up to what is shown. */
function cents(value: number) {
  return Math.round(Number(value.toFixed(2)) * 100);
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
