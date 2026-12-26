import React from 'react';
import { useCorrectTripDriveData, useVehicleDrivers } from '@riviamigo/hooks';
import type { Trip, TripDriveDataCorrection } from '@riviamigo/types';
import { SelectPicker, type SelectPickerOption } from '@riviamigo/ui/primitives';
import { formatDuration, formatTemp } from '@riviamigo/ui/lib/utils';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';

/** `formatDuration` starts at a minute; a limit can be shorter than that. */
function formatSeconds(seconds: number) {
  return seconds < 60 ? 'under 1m' : formatDuration(seconds / 60);
}

/** "Regen for 12m, power for 3m", "None", or null when the vehicle reported none of the three. */
export function describeColdLimits(trip: Trip): string | null {
  const limits = [
    ['regen', trip.regen_limited_cold_seconds],
    ['acceleration', trip.accel_limited_cold_seconds],
    ['power', trip.power_limited_cold_seconds],
  ] as const;
  if (limits.every(([, seconds]) => seconds == null)) return null;
  const limited = limits.flatMap(([name, seconds]) => (seconds ? [`${name} for ${formatSeconds(seconds)}`] : []));
  if (limited.length === 0) return 'None';
  const text = limited.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function describeTrailer(trip: Trip) {
  if (trip.trailer_connected == null) return null;
  return trip.trailer_connected ? 'Connected' : 'None';
}

function Condition({ label, note, children }: { label: string; note?: string | null; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-fg-tertiary">{label}</dt>
      <dd className="mt-1 text-sm text-fg">
        {children}
        {note ? <span className="mt-1 block text-xs text-fg-tertiary">{note}</span> : null}
      </dd>
    </div>
  );
}

function Value({ text }: { text: string | null }) {
  return text == null ? <span className="text-fg-tertiary">Not reported</span> : <span>{text}</span>;
}

/** Offered once a value was corrected, to go back to what the vehicle said. */
const VEHICLE_OPTION: SelectPickerOption = { value: 'vehicle', label: 'Use what the vehicle reported' };

/**
 * Who drove, whether a trailer was on, and what the battery was like. An owner
 * or manager can correct the driver and the trailer.
 */
export function TripConditions({
  trip,
  vehicleId,
  canEdit,
  wide,
}: {
  trip: Trip;
  vehicleId: string | null;
  canEdit: boolean;
  /** The card has the whole row to itself. */
  wide: boolean;
}) {
  useUnitPreferencesVersion();
  const drivers = useVehicleDrivers(vehicleId);
  const correct = useCorrectTripDriveData(vehicleId);
  const save = (change: TripDriveDataCorrection) => correct.mutate({ tripId: trip.id, ...change });

  const knownDrivers = drivers.data ?? [];
  const driverOptions: SelectPickerOption[] = [
    ...knownDrivers.map((driver) => ({ value: driver.id, label: driver.label })),
    { value: 'none', label: 'Not known' },
    ...(trip.driver_source === 'manual' ? [VEHICLE_OPTION] : []),
  ];
  const trailerOptions: SelectPickerOption[] = [
    { value: 'yes', label: 'Connected' },
    { value: 'no', label: 'None' },
    ...(trip.trailer_source === 'manual' ? [VEHICLE_OPTION] : []),
  ];
  const packTemperature = trip.pack_temp_avg_c == null ? null : `${formatTemp(trip.pack_temp_avg_c)} average`;
  const packRange = trip.pack_temp_min_c == null || trip.pack_temp_max_c == null
    ? null
    : `Cells from ${formatTemp(trip.pack_temp_min_c)} to ${formatTemp(trip.pack_temp_max_c)}`;
  const coldLimits = describeColdLimits(trip);
  const trailerNote = [
    trip.trailer_connected ? 'Left out of your average efficiency' : null,
    trip.trailer_source === 'manual' ? 'Corrected by hand' : null,
  ].filter(Boolean).join('. ');

  return (
    <section aria-labelledby="trip-conditions" className="rounded-xl border border-border bg-bg-surface p-4">
      <h3 id="trip-conditions" className="mb-3 text-sm font-semibold text-fg">Drive Conditions</h3>
      <dl className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${wide ? 'xl:grid-cols-4' : ''}`}>
        <Condition label="Driver" note={trip.driver_source === 'manual' ? 'Corrected by hand' : null}>
          {canEdit && knownDrivers.length > 0 ? (
            <SelectPicker
              className="w-full"
              aria-label="Driver"
              value={trip.driver_id ?? 'none'}
              options={driverOptions}
              disabled={correct.isPending}
              onChange={(driver) => save({ driver })}
            />
          ) : <Value text={trip.driver_name ?? null} />}
        </Condition>
        <Condition label="Trailer" note={trailerNote}>
          {canEdit ? (
            <SelectPicker
              className="w-full"
              aria-label="Trailer"
              value={trip.trailer_connected == null ? '' : trip.trailer_connected ? 'yes' : 'no'}
              placeholder="Not reported"
              options={trailerOptions}
              disabled={correct.isPending}
              onChange={(trailer) => save({ trailer: trailer as NonNullable<TripDriveDataCorrection['trailer']> })}
            />
          ) : <Value text={describeTrailer(trip)} />}
        </Condition>
        <Condition label="Battery temperature" note={packRange}><Value text={packTemperature} /></Condition>
        <Condition label="Limited by the cold"><Value text={coldLimits} /></Condition>
      </dl>
      {correct.isError ? (
        <p role="alert" className="mt-3 text-sm text-status-danger">Couldn’t save the change. Try again.</p>
      ) : null}
    </section>
  );
}
