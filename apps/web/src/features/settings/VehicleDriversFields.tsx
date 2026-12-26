import React from 'react';
import type { VehicleDriver } from '@riviamigo/types';
import { formatAppDate } from '@riviamigo/ui/lib/dateTime';
import { revealElement } from './search/settingsSearchJump';

/** Longest name the API accepts. */
const DRIVER_NAME_MAX_LENGTH = 64;

/** A name for each driver profile the vehicle has used. Rivian sends no names, only that they differ. */
export function VehicleDriversFields({
  drivers,
  names,
  onChange,
  reveal = false,
}: {
  drivers: VehicleDriver[];
  /** Unsaved names by driver id; a driver without one shows the saved name. */
  names: Record<string, string>;
  onChange: (driver: VehicleDriver, name: string) => void;
  /** Scroll to the names, focus the first and ring them once. They mount once the drivers have loaded. */
  reveal?: boolean;
}) {
  const fieldsRef = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    if (reveal && fieldsRef.current) revealElement(fieldsRef.current, { ring: true });
  }, [reveal]);
  return (
    // Not searchable per field: the names are part of the vehicles-drivers entry, which opens the editor.
    <div ref={fieldsRef} data-settings-search="skip" className="grid gap-2">
      <p className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">Drivers</p>
      <div className="flex flex-wrap items-start gap-3">
        {drivers.map((driver, index) => (
          <label key={driver.id} className="grid w-full gap-1 sm:w-52">
            <span className="text-xs text-fg-tertiary">
              {driver.trip_count === 1 ? '1 trip' : `${driver.trip_count} trips`}, last seen {formatAppDate(driver.last_seen_at)}
            </span>
            <input
              value={names[driver.id] ?? driver.name ?? ''}
              onChange={(event) => onChange(driver, event.target.value)}
              maxLength={DRIVER_NAME_MAX_LENGTH}
              placeholder={driver.name ? `Driver ${index + 1}` : driver.label}
              aria-label={`Name for ${driver.label}`}
              className="h-9 w-full rounded-lg border border-border bg-bg-elevated px-3 text-sm text-fg outline-none focus:border-accent"
            />
          </label>
        ))}
      </div>
      <p className="text-xs text-fg-tertiary">
        The vehicle tells Riviamigo which driver profile is in use, but not whose it is. Names stay in Riviamigo.
      </p>
    </div>
  );
}
