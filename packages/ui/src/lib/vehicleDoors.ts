import type { VehicleStatus } from '@riviamigo/types';

type DoorId = 'front_left' | 'front_right' | 'rear_left' | 'rear_right';

/** The four doors, each with its lock and its window. */
export const VEHICLE_DOORS = [
  { id: 'front_left', label: 'Front left', closed: 'door_front_left_closed', locked: 'door_front_left_locked', window: 'window_fl_closed', right: false },
  { id: 'front_right', label: 'Front right', closed: 'door_front_right_closed', locked: 'door_front_right_locked', window: 'window_fr_closed', right: true },
  { id: 'rear_left', label: 'Rear left', closed: 'door_rear_left_closed', locked: 'door_rear_left_locked', window: 'window_rl_closed', right: false },
  { id: 'rear_right', label: 'Rear right', closed: 'door_rear_right_closed', locked: 'door_rear_right_locked', window: 'window_rr_closed', right: true },
] as const satisfies ReadonlyArray<{
  id: DoorId; label: string; closed: keyof VehicleStatus; locked: keyof VehicleStatus; window: keyof VehicleStatus; right: boolean;
}>;

export type VehicleDoor = (typeof VEHICLE_DOORS)[number];

/** Rivian has no separate state for a vented window. */
export const VENTED_WINDOW_NOTE = 'Rivian reports a vented window as \u201copen\u201d.';

export const NO_DATA = 'No data';

export function closedLabel(closed: boolean | null | undefined): string {
  return closed == null ? NO_DATA : closed ? 'Closed' : 'Open';
}

export function lockedLabel(locked: boolean | null | undefined): string {
  return locked == null ? NO_DATA : locked ? 'Locked' : 'Unlocked';
}
