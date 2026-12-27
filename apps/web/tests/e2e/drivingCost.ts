import type { DrivingCost } from '@riviamigo/types';

/** `/v1/trips/cost-per-mile` for a vehicle with nothing to work a cost out from. */
export const NO_DRIVING_COST: DrivingCost = { days: [], earlier_price_per_kwh: null, parked_included: true };
