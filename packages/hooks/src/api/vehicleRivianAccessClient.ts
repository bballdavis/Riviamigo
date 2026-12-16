import type { RivianAccountAccess } from '@riviamigo/types';
import { transport } from './transport';

export interface VehicleRivianAccessResult {
  ok: boolean;
  rivian_driver_declared: boolean;
  /** The role background reads go by: the one Rivian reported, else Authorized Driver when declared. */
  rivian_access: RivianAccountAccess | null;
  /** The role Rivian itself reported, if it did. */
  rivian_access_reported: RivianAccountAccess | null;
}

/** Settings > Vehicles > Edit vehicle. Shares the authenticated transport. */
export const vehicleRivianAccessClient = {
  /**
   * Declare (or withdraw) that the vehicle's Rivian account is an Authorized
   * Driver's. Applies only while Rivian has not reported the role itself.
   */
  async update(vehicleId: string, driverDeclared: boolean): Promise<VehicleRivianAccessResult> {
    const response = await transport.requestResponse(
      'PUT',
      `/v1/vehicles/${encodeURIComponent(vehicleId)}/rivian-access`,
      { driver_declared: driverDeclared },
    );
    return response.json() as Promise<VehicleRivianAccessResult>;
  },
};
