import type { Vehicle } from '@riviamigo/types';
import { Switch } from '@riviamigo/ui/primitives';
import { settingsTarget } from '@/features/settings/search/settingsTarget';

/** What the details grid shows for the vehicle's Rivian account role. */
export function rivianAccountLabel(vehicle: Vehicle): string {
  const reported = vehicle.rivian_access_reported ?? null;
  if (reported === 'owner') return 'Owner';
  if (reported === 'driver') return 'Authorized Driver';
  if (vehicle.rivian_driver_declared) return 'Authorized Driver (set here)';
  return 'Role not reported by Rivian';
}

interface VehicleRivianAccountControlProps {
  vehicle: Vehicle;
  pending: boolean;
  onChange: (driverDeclared: boolean) => void;
}

/**
 * Lets a vehicle's owner or manager say the Rivian account Riviamigo signs in
 * with is an Authorized Driver's. Rivian refuses even the role read to a
 * keyless driver account, so without this the reads it refuses drivers keep
 * being reported as failures. Hidden once Rivian reports the role itself,
 * unless a declaration it overrides is still set and can be withdrawn.
 */
export function VehicleRivianAccountControl({ vehicle, pending, onChange }: VehicleRivianAccountControlProps) {
  const reported = vehicle.rivian_access_reported ?? null;
  const declared = vehicle.rivian_driver_declared === true;
  if (reported !== null && !declared) return null;

  const switchId = `rivian-driver-declared-${vehicle.id}`;
  const help = reported === 'owner'
    ? 'Rivian lists this account as the owner, so this setting is ignored.'
    : reported === 'driver'
      ? 'Rivian lists this account as an Authorized Driver too, so this setting is no longer needed.'
      : declared
        ? 'Charge history, home chargers and the charging schedule are checked once a day instead of reported as errors, and Charging explains what Rivian doesn’t share.'
        : vehicle.rivian_access_refused
          ? 'Rivian didn’t say which role this account has. Turn this on if Riviamigo signs in with an Authorized Driver account, so the reads Rivian refuses drivers stop being reported as errors.'
          : 'Turn this on if Riviamigo signs in with an Authorized Driver account (invited by the owner) and Rivian hasn’t reported its role.';

  return (
    <div
      {...settingsTarget('vehicles-rivian-driver-account', {
        label: 'Authorized Driver account',
        description: 'Say that Riviamigo signs in with an Authorized Driver Rivian account when Rivian does not report the role.',
        keywords: ['driver account', 'authorized driver', 'keyless', 'rivian role', 'charge history missing', 'wallboxes', 'charging schedule', 'user is unauthenticated'],
        fallback: 'vehicles-rivian-account',
      })}
      className="mt-2 flex max-w-[65ch] items-start gap-3"
    >
      <Switch
        id={switchId}
        checked={declared}
        disabled={pending}
        aria-describedby={`${switchId}-help`}
        aria-label={`Authorized Driver account for ${vehicle.display_name}`}
        onChange={onChange}
        className="mt-0.5"
      />
      <div className="min-w-0 text-sm">
        <label htmlFor={switchId} className="cursor-pointer font-medium text-fg">
          Authorized Driver account
        </label>
        <p id={`${switchId}-help`} className="leading-5 text-fg-secondary">{help}</p>
      </div>
    </div>
  );
}
