import type { DrivingCost } from '@riviamigo/types';
import { buildTimeframeParams, buildTripTagFilterParams, transport } from './transport';

/** What the Cost per Mile card and chart are worked out from. */
export const drivingCostClient = {
  async get(
    vehicleId: string,
    from: string | null,
    to: string | null,
    filters?: { tagIds?: string[]; tagMatch?: 'all' | 'any'; untagged?: boolean },
    signal?: AbortSignal,
  ): Promise<DrivingCost> {
    const response = await transport.requestResponse('GET', '/v1/trips/cost-per-mile', undefined, {
      vehicle_id: vehicleId,
      ...buildTimeframeParams(from, to, !from && !to),
      ...buildTripTagFilterParams(filters),
    }, true, true, undefined, signal);
    return response.json() as Promise<DrivingCost>;
  },
};
