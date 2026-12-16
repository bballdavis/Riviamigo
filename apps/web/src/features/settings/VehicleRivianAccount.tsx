import type { Vehicle } from '@riviamigo/types';
import { Info } from 'lucide-react';
import { Switch, Tooltip } from '@riviamigo/ui/primitives';

/** The vehicle collects through an Authorized Driver account, reported by Rivian or declared here. */
export function isAuthorizedDriverAccount(vehicle: Vehicle): boolean {
  return vehicle.rivian_access === 'driver';
}

/**
 * Whether the vehicle editor should offer the Authorized Driver switch: only
 * while Rivian has not named the account's role, and either refused to (so the
 * reads it refuses drivers keep failing) or a declaration is already set and
 * can be withdrawn. Once Rivian reports a role its answer wins, so there is
 * nothing left to declare.
 */
export function rivianDriverControlNeeded(vehicle: Vehicle): boolean {
  if (vehicle.is_demo ?? vehicle.rivian_vehicle_id?.startsWith('demo-') ?? false) return false;
  if ((vehicle.rivian_access_reported ?? null) !== null) return false;
  return vehicle.rivian_driver_declared === true || vehicle.rivian_access_refused === true;
}

/** The explanation behind the info icon: what the switch is for and what it changes. */
function RivianDriverHelp() {
  return (
    <>
      <span className="block text-sm font-bold text-fg">Authorized Driver account</span>
      <span className="mt-1.5 block leading-snug text-fg-secondary">
        Rivian didn’t say which role this account has. Turn this on if Riviamigo signs in with an Authorized Driver
        account (invited by the owner), so the reads Rivian refuses drivers stop being reported as errors.
      </span>
      <span className="mt-2 block border-t border-border pt-2 leading-snug text-fg-secondary">
        While it’s on, Riviamigo stops asking Rivian for charge history, home chargers and the charging schedule
        instead of reporting errors, and Charging explains what Rivian doesn’t share.
      </span>
    </>
  );
}

interface VehicleRivianAccountControlProps {
  vehicleId: string;
  checked: boolean;
  onChange: (driverDeclared: boolean) => void;
}

/**
 * Lets a vehicle's owner or manager say the Rivian account Riviamigo signs in
 * with is an Authorized Driver's. Rivian refuses even the role read to a
 * keyless driver account, so without this the reads it refuses drivers keep
 * being reported as failures. A staged field of the vehicle editor, so the page's
 * Save bar applies it with the other edits; the caller decides when it is needed
 * ({@link rivianDriverControlNeeded}).
 */
export function VehicleRivianAccountControl({ vehicleId, checked, onChange }: VehicleRivianAccountControlProps) {
  const switchId = `rivian-driver-declared-${vehicleId}`;
  return (
    // Not searchable on its own: the vehicle editor opens from the vehicles-edit entry, which "Authorized Driver account" shares.
    <div data-settings-search="skip" className="flex items-center gap-2">
      <Switch
        id={switchId}
        checked={checked}
        aria-label="Authorized Driver"
        onChange={onChange}
      />
      <label htmlFor={switchId} className="cursor-pointer text-sm font-medium text-fg">
        Authorized Driver
      </label>
      <Tooltip content={<RivianDriverHelp />} contentClassName="w-72 text-xs">
        <button
          type="button"
          aria-label="About the Authorized Driver setting"
          className="-m-2 inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-fg-secondary transition-colors hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:min-h-8 sm:min-w-8"
        >
          <Info className="h-4 w-4" />
        </button>
      </Tooltip>
    </div>
  );
}
