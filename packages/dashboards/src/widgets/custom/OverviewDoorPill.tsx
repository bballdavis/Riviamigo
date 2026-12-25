import React from 'react';
import { Lock, Unlock } from 'lucide-react';
import type { VehicleStatus } from '@riviamigo/types';
import { DoorIcon, InfoCard, InfoPopup, InfoPopupTrigger, WindowIcon, type InfoTone } from '@riviamigo/ui/primitives';
import { closedLabel, lockedLabel, NO_DATA, VEHICLE_DOORS, VENTED_WINDOW_NOTE, type VehicleDoor } from '@riviamigo/ui/lib/vehicleDoors';

const HALF_TONE = {
  good: 'border-status-positive/60 bg-bg-elevated/90 text-status-positive',
  open: 'border-accent/60 bg-bg-elevated/90 text-accent',
  unknown: 'border-border bg-bg-elevated/60 text-fg-tertiary',
} as const;

/**
 * One door on the Vehicle Overview picture: its lock on the left and its window
 * on the right, always both, so a missing half never has to be guessed at. Its
 * popup adds the door itself.
 */
export function OverviewDoorPill({ doorId, status, className, edge }: {
  doorId: VehicleDoor['id'];
  status: VehicleStatus | null | undefined;
  /** Where the pill sits on the picture. */
  className: string;
  /** The side of the picture it is on. */
  edge: 'top' | 'bottom';
}) {
  const door = VEHICLE_DOORS.find((entry) => entry.id === doorId)!;
  const closed = status?.[door.closed];
  const locked = status?.[door.locked];
  const windowClosed = status?.[door.window];
  const LockIcon = locked === false ? Unlock : Lock;
  const unreported = [closed, locked, windowClosed].every((value) => value == null);
  const note = windowClosed === false
    ? VENTED_WINDOW_NOTE
    : !status ? "The vehicle's status hasn't loaded." : unreported ? 'No report from your Rivian yet.' : null;
  // 44px for a finger. In a row of its own the pill takes the room from outside, away from the tire labels.
  const target = edge === 'top'
    ? 'before:-top-[var(--overview-door-reach-out)] before:-bottom-[var(--overview-door-reach-in)]'
    : 'before:-top-[var(--overview-door-reach-in)] before:-bottom-[var(--overview-door-reach-out)]';
  return (
    <InfoPopup
      label={door.label}
      side={edge}
      surfaceClassName="w-56"
      className={`absolute z-30 -translate-x-1/2 -translate-y-1/2 ${className} ${doorId.startsWith('rear') ? '-ml-[var(--overview-door-spread)]' : 'ml-[var(--overview-door-spread)]'} ${edge === 'top' ? '-mt-[var(--overview-door-rise)]' : 'mt-[var(--overview-door-rise)]'}`}
      content={(
        <InfoCard
          info={{
            title: door.label,
            facts: [
              { label: 'Door', value: closedLabel(closed), tone: tone(closed), icon: <DoorIcon right={door.right} /> },
              { label: 'Lock', value: lockedLabel(locked), tone: tone(locked), icon: <LockIcon aria-hidden="true" /> },
              { label: 'Window', value: closedLabel(windowClosed), tone: tone(windowClosed), icon: <WindowIcon open={windowClosed === false} /> },
            ],
            caveat: note,
          }}
        />
      )}
    >
      <InfoPopupTrigger
        data-testid="overview-door-pill"
        data-door={doorId}
        aria-label={`${door.label}: door ${spoken(closedLabel(closed))}, lock ${spoken(lockedLabel(locked))}, window ${spoken(closedLabel(windowClosed))}`}
        className={`relative flex h-6 rounded-full shadow-sm backdrop-blur before:absolute before:-inset-x-0.5 ${target} before:content-[''] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent`}
      >
        <span data-half="lock" className={`flex w-[1.375rem] items-center justify-center rounded-l-full border pl-0.5 ${halfTone(locked)}`}>
          <LockIcon aria-hidden="true" className="h-3 w-3" />
        </span>
        <span data-half="window" className={`-ml-px flex w-[1.375rem] items-center justify-center rounded-r-full border pr-0.5 ${halfTone(windowClosed)}`}>
          <WindowIcon open={windowClosed === false} className="h-3.5 w-3.5" />
        </span>
      </InfoPopupTrigger>
    </InfoPopup>
  );
}

function halfTone(good: boolean | null | undefined) {
  return HALF_TONE[good == null ? 'unknown' : good ? 'good' : 'open'];
}

function tone(good: boolean | null | undefined): InfoTone {
  return good == null ? 'default' : good ? 'success' : 'accent';
}

function spoken(label: string) {
  return label === NO_DATA ? 'not reported' : label.toLowerCase();
}
