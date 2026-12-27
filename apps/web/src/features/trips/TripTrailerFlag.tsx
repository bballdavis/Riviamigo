import React from 'react';
import type { Trip, TripDriveDataCorrection } from '@riviamigo/types';
import { cn } from '@riviamigo/ui/lib/utils';
import { Caravan, Check } from 'lucide-react';
import { SAVE_FAILED, VEHICLE_VALUE, useTripCorrections } from './useTripCorrections';

type TrailerValue = NonNullable<TripDriveDataCorrection['trailer']>;

const ITEM = '[role="menuitemradio"]';

function describeTrailer(trip: Trip) {
  const state = trip.trailer_connected == null ? 'Trailer not reported' : trip.trailer_connected ? 'Trailer connected' : 'No trailer';
  return trip.trailer_source === 'manual' ? `${state}, corrected by hand` : state;
}

/**
 * Whether a trailer was on, beside the page title. Owners and managers can
 * correct it from here; others see it only on a trip with a trailer.
 */
export function TripTrailerFlag({ trip, vehicleId, canEdit, className }: {
  trip: Trip;
  vehicleId: string | null;
  canEdit: boolean;
  /** The look of the icon buttons it sits beside. */
  className: string;
}) {
  const label = describeTrailer(trip);
  if (canEdit) return <TrailerMenu trip={trip} vehicleId={vehicleId} label={label} className={className} />;
  if (!trip.trailer_connected) return null;
  return (
    <span role="img" aria-label={label} title={label} className="inline-flex h-11 w-11 items-center justify-center text-accent">
      <Caravan className="h-5 w-5" aria-hidden="true" />
    </span>
  );
}

function TrailerMenu({ trip, vehicleId, label, className }: { trip: Trip; vehicleId: string | null; label: string; className: string }) {
  const { save, isPending, isError, dismissError } = useTripCorrections(trip, vehicleId);
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const items = () => Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>(ITEM) ?? []);

  React.useEffect(() => {
    if (!open) return;
    (rootRef.current?.querySelector<HTMLButtonElement>(`${ITEM}[aria-checked="true"]`) ?? rootRef.current?.querySelector<HTMLButtonElement>(ITEM))?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  // The message lies over the page, so it goes at the next press elsewhere or Escape.
  React.useEffect(() => {
    if (!isError) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) dismissError();
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismissError();
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [isError, dismissError]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  const current = trip.trailer_connected == null ? null : trip.trailer_connected ? 'yes' : 'no';
  const options: Array<{ value: TrailerValue; label: string }> = [
    { value: 'yes', label: 'Trailer connected' },
    { value: 'no', label: 'No trailer' },
    ...(trip.trailer_source === 'manual' ? [VEHICLE_VALUE] : []),
  ];

  return (
    <div
      ref={rootRef}
      className="relative"
      onKeyDown={(event) => {
        if (!open) return;
        if (event.key === 'Escape') close();
        if (event.key === 'Tab') setOpen(false);
        const all = items();
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        const next = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        all[next]?.focus();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        // Not `disabled`, which would take the focus away while it saves.
        aria-disabled={isPending || undefined}
        onClick={() => {
          if (isPending) return;
          if (isError) dismissError();
          setOpen((shown) => !shown);
        }}
        className={cn(className, 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50', trip.trailer_connected && 'text-accent hover:text-accent')}
      >
        <Caravan className="h-5 w-5" aria-hidden="true" />
      </button>
      {open ? (
        <div role="menu" aria-label="Trailer" className="absolute right-0 top-full z-50 mt-1 w-max min-w-52 rounded-lg border border-border bg-bg-elevated p-1 shadow-lg">
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={option.value === current}
              onClick={() => {
                if (option.value !== current) save({ trailer: option.value });
                close();
              }}
              className={cn(
                'flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-bg-surface focus:bg-bg-surface focus:outline-none focus-visible:ring-1 focus-visible:ring-accent',
                option.value === current ? 'text-accent' : 'text-fg',
              )}
            >
              {option.label}
              {option.value === current ? <Check className="h-4 w-4 shrink-0" aria-hidden="true" /> : null}
            </button>
          ))}
        </div>
      ) : isError ? (
        <p role="alert" className="absolute right-0 top-full z-40 mt-1 w-max rounded-lg border border-status-danger/30 bg-bg-elevated px-3 py-2 text-xs text-status-danger shadow-lg">{SAVE_FAILED}</p>
      ) : null}
    </div>
  );
}
