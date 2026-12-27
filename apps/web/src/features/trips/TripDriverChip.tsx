import React from 'react';
import { useNavigate } from '@tanstack/react-router';
import { SensorChipSummary, type SensorChipInfo } from '@riviamigo/dashboards';
import type { Trip, VehicleDriver } from '@riviamigo/types';
import { SelectPicker, type SelectPickerOption } from '@riviamigo/ui/primitives';
import { cn } from '@riviamigo/ui/lib/utils';
import { Pencil } from 'lucide-react';
import { SAVE_FAILED, VEHICLE_VALUE, useTripCorrections } from './useTripCorrections';

export const hasDriver = (trip: Trip) => trip.driver_id != null || Boolean(trip.driver_name);

/** Room beside the name for the chevron and the pencil, and for "Add name" too, in rem. */
const PENCIL_ROOM_REM = 3.25;
const ADD_NAME_ROOM_REM = 7.25;

/** The largest size at which the name fits on one line, like the shared chip value. A long name takes two, smaller. */
function nameSize(name: string, room: number) {
  const smallest = name.length > 12 ? 'clamp(0.75rem, 7.5cqi, 0.9375rem)' : '0.9375rem';
  return `clamp(${smallest}, calc((100cqi - ${room}rem) / ${(name.length * 0.6).toFixed(1)}), 1.5rem)`;
}

/** Who drove. Owners and managers can pick someone else once the vehicle has reported its drivers. */
export function TripDriverChip({ trip, vehicleId, drivers, canEdit }: {
  trip: Trip;
  vehicleId: string | null;
  drivers: VehicleDriver[];
  canEdit: boolean;
}) {
  const info: SensorChipInfo | null = trip.driver_source === 'manual'
    ? { value: trip.driver_name ?? 'Not known', meaning: 'Corrected by hand.' }
    : null;
  if (!canEdit || drivers.length === 0) {
    return <SensorChipSummary evenRow title="Driver" value={trip.driver_name ?? 'Not known'} icon="lucide:user-round" info={info} />;
  }
  return <DriverPicker trip={trip} vehicleId={vehicleId} drivers={drivers} info={info} />;
}

function DriverPicker({ trip, vehicleId, drivers, info }: {
  trip: Trip;
  vehicleId: string | null;
  drivers: VehicleDriver[];
  info: SensorChipInfo | null;
}) {
  const navigate = useNavigate();
  const corrections = useTripCorrections(trip, vehicleId);
  // The popup stays away while the menu is open under it.
  const [picking, setPicking] = React.useState(false);
  const name = trip.driver_name ?? 'Set driver';
  const unnamed = drivers.some((driver) => driver.id === trip.driver_id && !driver.name);
  const options: SelectPickerOption[] = [
    ...drivers.map((driver) => ({ value: driver.id, label: driver.label })),
    ...(hasDriver(trip) ? [{ value: 'none', label: 'Not known' }] : []),
    ...(trip.driver_source === 'manual' ? [VEHICLE_VALUE] : []),
  ];

  return (
    <div
      className="relative grid has-[[role=listbox]]:z-30"
      style={{
        '--driver-name-size': nameSize(name, PENCIL_ROOM_REM),
        // "Add name" is spelled out only where the chip is wide.
        '--driver-name-size-wide': nameSize(name, unnamed ? ADD_NAME_ROOM_REM : PENCIL_ROOM_REM),
      } as React.CSSProperties}
      onFocus={(event) => setPicking(event.target.getAttribute('role') === 'option')}
      onBlur={() => setPicking(false)}
      onPointerLeave={() => setPicking(false)}
    >
      <SensorChipSummary
        evenRow
        title="Driver"
        icon="lucide:user-round"
        info={picking ? null : info}
        valueIsControl
        footnote={corrections.isError ? <p role="alert" className="mt-1 text-xs text-status-danger">{SAVE_FAILED}</p> : null}
        value={(
          <SelectPicker
            // Static, so the whole chip is the target and the menu is as wide as the chip.
            className={cn('static max-w-[calc(100cqi-1.75rem)] align-bottom font-sans tracking-normal', unnamed && '@min-[12rem]/chip:max-w-[calc(100cqi-5.75rem)]')}
            triggerClassName={cn(
              'h-auto min-h-8 gap-1.5 rounded-none border-0 bg-transparent p-0 font-mono text-[length:var(--driver-name-size)] font-semibold leading-[1.05] tracking-tight',
              '@min-[12rem]/chip:text-[length:var(--driver-name-size-wide)]',
              'before:absolute before:-inset-3 before:rounded-xl focus:ring-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-accent',
              '[&_span]:whitespace-normal [&_span]:[overflow-wrap:anywhere]',
              hasDriver(trip) ? 'text-accent hover:text-accent' : 'text-fg-tertiary hover:text-fg',
            )}
            menuClassName="-left-3 top-[calc(100%+1rem)] min-w-[max(16rem,calc(100%+1.5rem))] text-sm [&_[role=option]]:min-h-11"
            aria-label={`Driver: ${name}`}
            value={trip.driver_id ?? ''}
            placeholder={name}
            options={options}
            busy={corrections.isPending}
            onChange={(driver) => {
              if (driver !== trip.driver_id) corrections.save({ driver });
            }}
          />
        )}
        valueBadge={(
          <NameDriversButton
            unnamed={unnamed}
            onClick={() => void navigate({ to: '/settings', search: vehicleId ? { edit: vehicleId, focus: 'drivers' } : {} })}
          />
        )}
      />
    </div>
  );
}

/** The way to Settings, where names are set. It stands out while the driver has none. */
function NameDriversButton({ unnamed, onClick }: { unnamed: boolean; onClick: () => void }) {
  const label = unnamed ? 'Add a name for this driver in Settings' : 'Edit driver names in Settings';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        'relative z-10 inline-flex items-center gap-1 rounded-md text-xs font-medium transition-colors before:absolute before:-inset-2.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        unnamed
          ? 'border border-accent/40 bg-accent/10 p-1 text-accent hover:bg-accent/20 @min-[12rem]/chip:px-2'
          : 'p-1 text-fg-tertiary hover:text-fg',
      )}
    >
      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
      {unnamed ? <span className="hidden self-baseline @min-[12rem]/chip:inline">Add name</span> : null}
    </button>
  );
}
