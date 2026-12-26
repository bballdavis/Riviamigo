import type { VehicleStatus } from '@riviamigo/types';
import { VEHICLE_DOORS, type VehicleDoor } from '@riviamigo/ui/lib/vehicleDoors';

/**
 * What the Vehicle Overview says about each door and tire, and where it goes.
 * Both status styles read the doors from here; the measurements are in pixels
 * of the vehicle's frame, because the text and icons do not scale with it.
 */

/** What can be wrong with a door, the least secure first. */
export type DoorProblem = 'door' | 'window' | 'lock';

export interface DoorReading {
  id: VehicleDoor['id'];
  label: string;
  /** On the vehicle's right side, which is the bottom of the picture. */
  right: boolean;
  closed: boolean | null;
  locked: boolean | null;
  windowClosed: boolean | null;
  problems: DoorProblem[];
  /** `good` only when the door, its lock and its window have all been reported and are all fine. */
  state: 'good' | 'attention' | 'unknown';
}

export function readDoor(id: VehicleDoor['id'], status: VehicleStatus | null | undefined): DoorReading {
  const door = VEHICLE_DOORS.find((entry) => entry.id === id)!;
  const closed = status?.[door.closed] ?? null;
  const locked = status?.[door.locked] ?? null;
  const windowClosed = status?.[door.window] ?? null;
  const problems: DoorProblem[] = [];
  if (closed === false) problems.push('door');
  if (windowClosed === false) problems.push('window');
  if (locked === false) problems.push('lock');
  const allGood = closed === true && locked === true && windowClosed === true;
  return {
    id, label: door.label, right: door.right, closed, locked, windowClosed, problems,
    state: problems.length > 0 ? 'attention' : allGood ? 'good' : 'unknown',
  };
}

/** Splits "48 psi" so the unit can be set smaller or left out. A word such as "Low" has no unit. */
export function splitReading(value: string): { amount: string; unit: string | null } {
  const match = /^([\d.,]+) (\S+)$/.exec(value);
  return match ? { amount: match[1]!, unit: match[2]! } : { amount: value, unit: null };
}

// ---------------------------------------------------------------------------
// Corner chips
// ---------------------------------------------------------------------------

export const CORNER_CHIP_HEIGHT_PX = 26;
/** Every divider and tinted edge leans to the right, like "/", above and below the vehicle. */
export const CHIP_SLANT = 'skewX(-22deg)';
/** Half the room between the rear and the front chip. */
const CHIP_HALF_GAP_PX = 6;
/** The tightest frames keep two 44px targets apart, but no more. */
const TIGHT_CHIP_HALF_GAP_PX = 4;
/** Below this frame width no pressure unit fits; the popup still names it. */
const TIGHT_FRAME_PX = 240;
/** From this frame width an open door's part has room for the word "Open". */
const OPEN_WORD_FROM_PX = 250;
/** Below this frame width that word takes the room of the pressure unit. */
const NARROW_FRAME_PX = 320;
/** Between the two doors, in percent of the frame's width. */
const DOORS_MIDDLE_PCT = 54.5;
/** The wheels, in percent of the frame's width. */
export const REAR_WHEEL_PCT = 27;
export const FRONT_WHEEL_PCT = 82;
const MONO_CHARACTER_PX = 6.6;
/** How far a rear chip may reach past the frame. The panel ends about 10px past it. */
const CHIP_REAR_OVERHANG_PX = 8;

export interface CornerChipLayout {
  left: number;
  width: number;
  tireWidth: number;
  /** The lock's part, or that of an open or unreported door in its place. */
  lockWidth: number;
  windowWidth: number;
  showUnit: boolean;
  /** Whether an open door's part has room for the word "Open" beside its icon. */
  showOpenWord: boolean;
}

/** A chip whose top is at least this far down the panel passes below the padlock in its corner. */
const PADLOCK_BOTTOM_PX = 45;
/** How far from the front of the frame a chip beside the padlock must end. */
const PADLOCK_CLEARANCE_PX = 14;

export interface CornerChipContent {
  reading: string;
  doorOpen: boolean;
}

/**
 * The two chips on one side: each over its wheel where there is room, and
 * against the middle of the doors where there is not. The middle gives way to
 * the rear when the front chip would reach the panel's padlock. When that would
 * push the rear chip off the panel, both chips give up their pressure units, or
 * else the word "Open".
 */
export function layoutCornerChips(
  frame: { width: number; outsideRoom: number },
  side: { rear: CornerChipContent; front: CornerChipContent },
): { rear: CornerChipLayout; front: CornerChipLayout } {
  for (const without of [{}, { unit: true }, { openWord: true }] satisfies LeftOut[]) {
    const placed = placeCornerChips(frame, side, without);
    if (placed.rear.left >= -CHIP_REAR_OVERHANG_PX) return placed;
  }
  return placeCornerChips(frame, side, { unit: true, openWord: true });
}

/** What the chips of a side leave out to fit. */
interface LeftOut { unit?: boolean; openWord?: boolean }

function placeCornerChips(
  { width: frameWidth, outsideRoom }: { width: number; outsideRoom: number },
  { rear, front }: { rear: CornerChipContent; front: CornerChipContent },
  without: LeftOut,
): { rear: CornerChipLayout; front: CornerChipLayout } {
  const tight = frameWidth < TIGHT_FRAME_PX;
  const halfGap = tight ? TIGHT_CHIP_HALF_GAP_PX : CHIP_HALF_GAP_PX;
  const rearSize = sizeCornerChip(frameWidth, rear, without);
  const frontSize = sizeCornerChip(frameWidth, front, without);
  const belowPadlock = outsideRoom - CORNER_CHIP_HEIGHT_PX / 2 >= PADLOCK_BOTTOM_PX;
  const frontEnd = belowPadlock ? Infinity : frameWidth - PADLOCK_CLEARANCE_PX;
  const middle = Math.min((frameWidth * DOORS_MIDDLE_PCT) / 100, frontEnd - frontSize.width - halfGap);
  // The rounded end needs a little more room than the inner edge, so the reading sits just inside its part's middle.
  const overRearWheel = (frameWidth * REAR_WHEEL_PCT) / 100 - rearSize.tireWidth / 2 - 5;
  const overFrontWheel = (frameWidth * FRONT_WHEEL_PCT) / 100 + frontSize.tireWidth / 2 + 5 - frontSize.width;
  return {
    rear: { ...rearSize, left: Math.round(Math.min(overRearWheel, middle - halfGap - rearSize.width)) },
    front: { ...frontSize, left: Math.round(Math.min(Math.max(overFrontWheel, middle + halfGap), frontEnd - frontSize.width)) },
  };
}

function sizeCornerChip(frameWidth: number, { reading, doorOpen }: CornerChipContent, without: LeftOut): Omit<CornerChipLayout, 'left'> {
  const { amount, unit } = splitReading(reading);
  const showOpenWord = doorOpen && !without.openWord && frameWidth >= OPEN_WORD_FROM_PX;
  const short = without.unit || frameWidth < TIGHT_FRAME_PX || (showOpenWord && frameWidth < NARROW_FRAME_PX);
  const showUnit = unit !== null && !short;
  const extraDigits = unit === null ? 0 : Math.max(0, amount.length - 2);
  const tireWidth = Math.ceil((short ? 47 : 67) + extraDigits * MONO_CHARACTER_PX * (short ? 0.5 : 1));
  const lockWidth = showOpenWord ? 57 : 26;
  const windowWidth = 28;
  return { width: tireWidth + lockWidth + windowWidth, tireWidth, lockWidth, windowWidth, showUnit, showOpenWord };
}

/**
 * How far a chip's middle sits outside its row, so it stays clear of the R1T's
 * side bin badges, which come closer as the frame gets smaller.
 */
export function cornerChipRise(frameHeight: number): number {
  const sideBinMiddle = frameHeight * 0.24;
  return Math.max(0, SIDE_BIN_BADGE_PX / 2 + 1.5 + CORNER_CHIP_HEIGHT_PX / 2 - sideBinMiddle);
}
const SIDE_BIN_BADGE_PX = 24;

// ---------------------------------------------------------------------------
// Labels when needed
// ---------------------------------------------------------------------------

/** Where a side's two doors are along the vehicle, in percent of the frame's width. */
export interface DoorSpans {
  rear: readonly [number, number];
  front: readonly [number, number];
}

/** Fits the R1S and R2 pictures. */
export const SUV_DOOR_SPANS: DoorSpans = { rear: [35, 50], front: [52, 64.5] };
/** The R1T's cab sits further forward, ahead of the bed. */
export const TRUCK_DOOR_SPANS: DoorSpans = { rear: [40.5, 54.5], front: [56.5, 68] };

/** One label: a door's problems, or the ones both doors on a side share. */
export interface ProblemLabel {
  /** The doors it speaks for, rear first. */
  doors: DoorReading[];
  /** Said in words. */
  lead: DoorProblem;
  /** Shown as icons after the words. */
  others: DoorProblem[];
}

/** The labels a side needs: none, one per door with a problem, or one for both when they have the same problems. */
export function labelsForSide(rear: DoorReading, front: DoorReading): ProblemLabel[] {
  const label = (doors: DoorReading[]): ProblemLabel => {
    const [lead, ...others] = doors[0]!.problems;
    return { doors, lead: lead!, others };
  };
  const troubled = [rear, front].filter((door) => door.problems.length > 0);
  if (troubled.length === 2 && rear.problems.join() === front.problems.join()) return [label(troubled)];
  return troubled.map((door) => label([door]));
}

const ONE_DOOR_WORDS: Record<DoorProblem, { text: string; width: number }> = {
  door: { text: 'Door open', width: 57 },
  window: { text: 'Window open', width: 74 },
  lock: { text: 'Unlocked', width: 52 },
};
const BOTH_DOORS_WORDS: Record<DoorProblem, { text: string; width: number }> = {
  door: { text: 'Both doors open', width: 91 },
  window: { text: 'Both windows open', width: 107 },
  lock: { text: 'Both unlocked', width: 79 },
};
/** For two labels in the tightest frames. The orange icon beside the word shows it open. */
const SHORT_WORDS: Record<DoorProblem, { text: string; width: number }> = {
  door: { text: 'Door', width: 27 },
  window: { text: 'Window', width: 44 },
  lock: ONE_DOOR_WORDS.lock,
};

const LABEL_HEIGHT_PX = 22;
/** Border, padding, the first icon and its gap. */
const LABEL_CHROME_PX = 36;
const SHORT_LABEL_CHROME_PX = 30;
const LABEL_EXTRA_ICON_PX = 17;
const LABEL_GAP_PX = 6;
/** Below this frame width two full labels do not fit side by side. */
const SHORT_WORDS_BELOW_PX = 262;
/** How far labels may reach past the rear of the frame, and how much they leave free for the panel's padlock at the front. */
const LABEL_REAR_OVERHANG_PX = 8;
const LABEL_FRONT_CLEARANCE_PX = 15;
/** A stem stays off its label's rounded ends. */
const STEM_INSET_PX = 9;
/** A finger needs this much. */
const TOUCH_PX = 44;

/** A rectangle in the frame. */
export interface Box { left: number; top: number; width: number; height: number }

export interface PlacedLabel extends ProblemLabel {
  text: string;
  box: Box;
  /** From the label to its door's line. A label for both doors sits between them and needs none. */
  stem: Box | null;
}

export interface SideLayout {
  /** Where each door answers: from its line, over the door on the picture. */
  doors: { rear: Box; front: Box };
  lines: { rear: Box; front: Box };
  tires: { rear: Box; front: Box };
  /** From the top of a tire's box to the middle of its reading. */
  tireReadingMiddle: number;
  labels: PlacedLabel[];
}

const LINE_PX = 3.5;

/**
 * Places one side of the vehicle: the line along each door, the tire readings
 * beside the wheels, and any labels in a row of their own outside them. Two
 * labels move apart from each other rather than overlap, and stay clear of the
 * padlock in the panel's corner.
 */
export function layoutSide({ frameWidth, frameHeight, outsideRoom, right, spans, labels }: {
  frameWidth: number;
  frameHeight: number;
  /** From the frame to the panel's edge, above and below. */
  outsideRoom: number;
  /** The vehicle's right side, at the bottom of the picture. */
  right: boolean;
  spans: DoorSpans;
  labels: ProblemLabel[];
}): SideLayout {
  const x = (pct: number) => (frameWidth * pct) / 100;
  const tight = frameWidth < TIGHT_FRAME_PX;
  // Everything is measured outward from the vehicle's side and mirrored for the other one.
  const edge = frameHeight * (right ? 0.875 : 0.125);
  const outward = right ? 1 : -1;
  const row = (distance: number, height: number) => {
    const middle = edge + outward * distance;
    return { top: middle - height / 2, height };
  };
  const roomOutsideEdge = outsideRoom + frameHeight * 0.125;
  const labelDistance = Math.min(
    frameHeight * (right ? 0.145 : 0.125) + (tight ? 28 : 14),
    roomOutsideEdge - LABEL_HEIGHT_PX / 2 - 3,
  );
  const tireDistance = Math.min(frameHeight * (right ? 0.145 : 0.125) - (tight ? -2 : 6), labelDistance - LABEL_HEIGHT_PX / 2 - 8);

  // The doors meet here; each reaches at least a finger's width from it.
  const meet = x((spans.rear[1] + spans.front[0]) / 2);
  const rearDoorLeft = Math.min(x(spans.rear[0]), meet - TOUCH_PX);
  const frontDoorRight = Math.max(x(spans.front[1]), meet + TOUCH_PX);
  const doorRow = row(-6, TOUCH_PX);
  const lineRow = row(0, LINE_PX);
  const line = ([from, to]: readonly [number, number]): Box => ({ left: x(from), width: x(to - from), ...lineRow });

  // A tire answers over its wheel, clear of the labels. In the tightest frames
  // it moves off the door beside it and off the badge at the vehicle's end.
  const tireInset = tight ? 8 : 14;
  const tireRow = row(tireDistance - tireInset, TOUCH_PX);
  const rearTireLeft = Math.min(x(REAR_WHEEL_PCT) - TOUCH_PX / 2, rearDoorLeft - TOUCH_PX);
  const frontTireLeft = Math.max(x(FRONT_WHEEL_PCT) - TOUCH_PX / 2, frontDoorRight);

  const short = labels.length > 1 && frameWidth < SHORT_WORDS_BELOW_PX;
  const min = -LABEL_REAR_OVERHANG_PX;
  const max = frameWidth - LABEL_FRONT_CLEARANCE_PX;
  const middleOf = (door: DoorReading) => {
    const [from, to] = door.id.startsWith('rear') ? spans.rear : spans.front;
    return x((from + to) / 2);
  };
  const drafts = labels.map((label) => {
    const words = (label.doors.length > 1 ? BOTH_DOORS_WORDS : short ? SHORT_WORDS : ONE_DOOR_WORDS)[label.lead];
    const width = (short ? SHORT_LABEL_CHROME_PX : LABEL_CHROME_PX) + words.width + label.others.length * LABEL_EXTRA_ICON_PX;
    const target = label.doors.reduce((sum, door) => sum + middleOf(door), 0) / label.doors.length;
    return { label, text: words.text, width, target, left: target - width / 2 };
  });
  const [first, second] = drafts;
  if (first && second && first.left + first.width + LABEL_GAP_PX > second.left) {
    first.left = meet - LABEL_GAP_PX / 2 - first.width;
    second.left = meet + LABEL_GAP_PX / 2;
  }
  const last = drafts[drafts.length - 1];
  if (last) {
    last.left = Math.min(last.left, max - last.width);
    if (first && second) first.left = Math.min(first.left, second.left - LABEL_GAP_PX - first.width);
    if (first && first.left < min) {
      first.left = min;
      if (second) second.left = Math.max(second.left, first.left + first.width + LABEL_GAP_PX);
    }
  }
  const labelRow = row(labelDistance, LABEL_HEIGHT_PX);
  const stemLength = labelDistance - LABEL_HEIGHT_PX / 2 - LINE_PX / 2;

  return {
    doors: {
      rear: { left: rearDoorLeft, width: meet - rearDoorLeft, ...doorRow },
      front: { left: meet, width: frontDoorRight - meet, ...doorRow },
    },
    lines: { rear: line(spans.rear), front: line(spans.front) },
    tires: {
      rear: { left: rearTireLeft, width: TOUCH_PX, ...tireRow },
      front: { left: frontTireLeft, width: TOUCH_PX, ...tireRow },
    },
    tireReadingMiddle: TOUCH_PX / 2 + outward * tireInset,
    labels: drafts.map(({ label, text, width, target, left }) => ({
      ...label,
      text,
      box: { left, width, ...labelRow },
      stem: label.doors.length > 1 ? null : {
        left: Math.min(Math.max(target, left + STEM_INSET_PX), left + width - STEM_INSET_PX) - 0.5,
        width: 1,
        ...row((stemLength + LINE_PX) / 2, stemLength),
      },
    })),
  };
}
