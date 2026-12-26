import React from 'react';
import { resolveVehicleGateCapability, type ClosureMotion, type VehicleHealth, type VehicleStatus } from '@riviamigo/types';
import { DoorIcon, FrunkIcon, LiftgateIcon, WindowIcon } from '@riviamigo/ui/primitives';
import { formatAppDateTime } from '@riviamigo/ui/lib/dateTime';
import { closedLabel, lockedLabel, VEHICLE_DOORS, VENTED_WINDOW_NOTE } from '@riviamigo/ui/lib/vehicleDoors';
import { summarizeStatusAvailability } from '@riviamigo/ui/lib/vehicleStatus';
import type { HealthInfo } from './HealthInfoCard';
import type { HealthTileState, HealthTileVariant } from './healthTypes';

/** What the Doors and Windows section shows: one card per opening, each door with its window. */

type StatusField = keyof VehicleStatus & string;
type ClosureField = keyof NonNullable<VehicleHealth['closures']> & StatusField;

/** One reading of a card, such as the door or its window. */
export interface ClosurePart extends HealthTileState {
  kind: 'door' | 'window' | 'lid' | 'glass';
  closed: boolean | null;
}

export interface ClosureCardModel {
  id: string;
  /** The closure's own field, which names its icon. */
  field: ClosureField;
  label: string;
  kind: 'door' | 'gate';
  /** The door, lid, or gate itself. Windows and glass follow it. */
  main: ClosurePart;
  glass: ClosurePart | null;
  /** "Last updated …" when a reading is not from the latest vehicle event. */
  updated: string | null;
  info: HealthInfo;
}

const GATES = {
  frunk: { id: 'frunk', label: 'Frunk', field: 'closure_frunk_closed', locked: 'closure_frunk_locked', what: 'The front trunk under the hood.' },
  liftgate: { id: 'liftgate', label: 'Liftgate', field: 'closure_liftgate_closed', locked: 'closure_liftgate_locked', what: 'The rear hatch that opens upward for cargo.' },
  tailgate: { id: 'tailgate', label: 'Tailgate', field: 'closure_tailgate_closed', locked: 'closure_tailgate_locked', what: 'The gate at the back of the bed.' },
} as const;

export function buildClosureCards(
  model: string | null | undefined,
  status: VehicleStatus | null | undefined,
  /** The health page's own stored readings, for while the live status hasn't loaded. */
  stored: VehicleHealth['closures'] | null | undefined,
): ClosureCardModel[] {
  const capability = resolveVehicleGateCapability(model);
  const read = (field: ClosureField) => status?.[field] ?? stored?.[field] ?? null;
  const seen = (field: StatusField) => status?.field_availability?.[field]?.ever_seen === true;
  // A model we know has its parts whether or not they have reported. For
  // another, only what has reported is certain to be there.
  const has = (field: ClosureField) => capability !== null || read(field) !== null || seen(field);

  const cards: ClosureCardModel[] = [];
  for (const gate of [GATES.frunk, GATES.liftgate, GATES.tailgate]) {
    const isRear = gate.id !== 'frunk';
    if (capability !== null && isRear ? capability !== gate.id : !has(gate.field)) continue;
    // Only the R2's liftgate has glass that drops, so it shows once it reports.
    const rearGlass = gate.id === 'liftgate' && typeof status?.window_rear_closed === 'boolean' ? status.window_rear_closed : null;
    const main = part('lid', read(gate.field), motionOf(status, gate.field));
    const glass = rearGlass === null ? null : part('glass', rearGlass, motionOf(status, 'window_rear_closed'));
    cards.push(card({
      id: gate.id, field: gate.field, label: gate.label, kind: 'gate', main, glass,
      locked: status?.[gate.locked] ?? null, glassField: 'window_rear_closed', what: gate.what, status,
      icon: gate.id === 'frunk' ? <FrunkIcon /> : <LiftgateIcon />,
      glassIcon: <WindowIcon open={glass?.closed === false} />,
    }));
  }
  for (const door of VEHICLE_DOORS) {
    if (!has(door.closed) && status?.[door.window] == null) continue;
    const main = part('door', read(door.closed), motionOf(status, door.closed));
    const glass = part('window', status?.[door.window] ?? null, motionOf(status, door.window));
    cards.push(card({
      id: door.id, field: door.closed, label: door.label, kind: 'door', main, glass,
      locked: status?.[door.locked] ?? null, glassField: door.window, what: null, status,
      icon: <DoorIcon right={door.right} />,
      glassIcon: <WindowIcon open={glass.closed === false} />,
    }));
  }
  return cards;
}

/** The section's badge. Windows are left out: a Rivian locks with its windows vented. */
export function summarizeClosures(cards: ClosureCardModel[]): HealthTileState {
  const open = cards.filter((entry) => entry.main.closed === false).length;
  if (open > 0) return { label: `${open} open`, variant: 'warning' };
  return cards.some((entry) => entry.main.closed !== null)
    ? { label: 'Secured', variant: 'success' }
    : { label: 'Unavailable', variant: 'info' };
}

function motionOf(status: VehicleStatus | null | undefined, field: string): ClosureMotion | null {
  return status?.closure_motion?.[field] ?? null;
}

function part(kind: ClosurePart['kind'], closed: boolean | null, motion: ClosureMotion | null): ClosurePart {
  if (motion) return { kind, closed, label: motion === 'opening' ? 'Opening…' : 'Closing…', variant: 'info' };
  return { kind, closed, label: closedLabel(closed), variant: toneOf(closed) };
}

function toneOf(good: boolean | null): HealthTileVariant {
  return good === null ? 'default' : good ? 'success' : 'warning';
}

function card({ locked, glassField, what, status, icon, glassIcon, ...base }: Pick<ClosureCardModel, 'id' | 'field' | 'label' | 'kind' | 'main' | 'glass'> & {
  locked: boolean | null;
  glassField: StatusField;
  what: string | null;
  status: VehicleStatus | null | undefined;
  icon: React.ReactNode;
  glassIcon: React.ReactNode;
}): ClosureCardModel {
  const { main, glass, label } = base;
  const mainName = main.kind === 'door' ? 'Door' : 'Lid';
  const glassName = glass?.kind === 'glass' ? 'Rear glass' : 'Window';
  const glassStands = glass?.closed === false && main.closed !== false && main.variant !== 'info';
  const settled = main.variant !== 'info' && glass?.variant !== 'info';
  const allClosed = main.closed === true && glass?.closed !== false;
  const complete = main.closed !== null && locked !== null && (glass === null || glass.closed !== null);

  const times = [base.field, ...(glass ? [glassField] : [])].map((field) => {
    const availability = summarizeStatusAvailability(status, [field]);
    return { historical: availability.availability === 'historical', at: availability.lastSeenAt };
  });
  const dated = times.filter((entry): entry is { historical: boolean; at: string } => entry.at !== null);
  // The older of the two, so the card never makes a reading look newer than it is.
  const oldest = dated.map((entry) => entry.at).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;

  const missing = [
    main.closed === null ? mainName.toLowerCase() : null,
    locked === null ? 'lock' : null,
    glass?.closed === null ? glassName.toLowerCase() : null,
  ].filter((name): name is string => name !== null);

  return {
    ...base,
    updated: dated.some((entry) => entry.historical) ? lastUpdated(oldest) : null,
    info: {
      title: label,
      icon: glassStands ? glassIcon : icon,
      state: glassStands
        ? { label: `${glassName} open`, variant: 'warning' }
        : main.closed === false && glass && settled ? { label: `${mainName} open`, variant: 'warning' } : { label: main.label, variant: main.variant },
      meaning: [what, sentence(base, locked)].filter(Boolean).join(' ') || null,
      facts: [
        { label: mainName, value: main.label, tone: main.variant },
        { label: 'Lock', value: lockedLabel(locked), tone: toneOf(locked) },
        ...(glass ? [{ label: glassName, value: glass.label, tone: glass.variant }] : []),
      ],
      reasons: !status
        ? [main.closed === null
            ? "The vehicle's status hasn't loaded."
            : "The vehicle's status hasn't loaded, so this is the last stored reading, without the lock."]
        : missing.length > 0 ? [`Rivian has not reported the ${joinWords(missing)} yet.`] : [],
      actions: [
        ...(main.closed === false && settled ? ['Close it before driving.'] : []),
        ...(main.closed === true && locked === false && settled ? ['Lock the vehicle before you leave it.'] : []),
      ],
      // Said only when every reading is in and none of them needs anything.
      allGood: !settled || !complete || !status || locked === false || main.closed !== true
        ? null
        : allClosed ? 'Nothing to do.' : 'Nothing to do if you vented it on purpose.',
      updated: updatedLine(mainName, glassName, times.map((entry) => entry.at)),
    },
  };
}

/** The state in a sentence. What is unknown is left to the reason under it. */
function sentence({ main, glass }: Pick<ClosureCardModel, 'main' | 'glass'>, locked: boolean | null): string {
  if (main.variant === 'info') return `It is ${main.label === 'Opening…' ? 'opening' : 'closing'} now.`;
  if (main.closed === null) return '';
  const lock = locked === null ? '' : locked ? ' and locked' : ' but unlocked';
  if (main.kind === 'lid') {
    const lid = main.closed ? `It is closed${lock}.` : 'It is open.';
    return glass?.closed === false ? `${lid} Its rear glass is open.` : lid;
  }
  if (!main.closed) return glass?.closed === false ? 'The door and its window are open.' : 'The door is open.';
  if (glass?.closed === true) {
    return `The door and its window are closed${locked === null ? '' : `, ${locked ? 'and the door is locked' : 'but the door is unlocked'}`}.`;
  }
  return `The door is closed${lock}.${glass?.closed === false ? ` ${VENTED_WINDOW_NOTE}` : ''}`;
}

function lastUpdated(at: string | null) {
  return at ? `Last updated ${formatAppDateTime(at)}` : null;
}

function updatedLine(mainName: string, glassName: string, times: Array<string | null>): string | null {
  const [main, glass] = times.map((at) => (at ? formatAppDateTime(at) : null));
  if (!main || !glass || main === glass) return main || glass ? `Last updated ${main ?? glass}` : null;
  return `Last updated: ${mainName.toLowerCase()} ${main}, ${glassName.toLowerCase()} ${glass}`;
}

function joinWords(words: string[]) {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;
}
