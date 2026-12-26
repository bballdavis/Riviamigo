import React from 'react';
import { DoorIcon } from '@riviamigo/ui/primitives';
import { CHIP_SLANT, CORNER_CHIP_HEIGHT_PX, type CornerChipLayout, type DoorReading } from './overviewStatusLayout';
import { DoorPopup, LockStateIcon, TirePopup, TireValue, WindowStateIcon, type TireReading } from './OverviewStatusParts';

interface CornerChipProps {
  door: DoorReading;
  tire: TireReading;
  loaded: boolean;
  layout: CornerChipLayout;
  /** The chip's middle, in pixels from the top of the frame. */
  middle: number;
  targetTirePressurePsi?: number | null | undefined;
}

type PartId = 'tire' | 'door' | 'lock' | 'window';

const PART_TINT = {
  attention: { fill: 'bg-accent/20', edge: 'border-accent' },
  warning: { fill: 'bg-status-warning/15', edge: 'border-status-warning' },
  danger: { fill: 'bg-status-danger/15', edge: 'border-status-danger' },
} as const;

/** 44px for a finger, taken from the vehicle's side, away from the panel's padlock. */
const TOUCH_TARGET = "before:absolute before:inset-x-0 before:content-['']";
const TOUCH_REACH = {
  above: 'before:-bottom-[18px] before:top-0',
  below: 'before:-top-[18px] before:bottom-0',
} as const;

/**
 * One corner of the vehicle: its tire and the door beside it in one chip, with
 * the tire on the outside and the window towards the middle, so the front
 * chips mirror the rear ones. Only a part that needs attention is tinted. An
 * open door takes the lock's part, since a lock says little about it, and so
 * does a door that is not reported, unless its lock is known to be unlocked: a
 * green lock there would read as a closed door. The popup still lists all three.
 */
export function OverviewCornerChip({ door, tire, loaded, layout, middle, targetTirePressurePsi }: CornerChipProps) {
  const front = door.id.startsWith('front');
  const doorOpen = door.closed === false;
  const doorUnknown = door.closed === null && door.locked !== false;
  const touchTarget = `${TOUCH_TARGET} ${TOUCH_REACH[door.right ? 'below' : 'above']}`;
  const lockPart = doorOpen
    ? { id: 'door' as PartId, width: layout.lockWidth, tint: 'attention' as const }
    : { id: (doorUnknown ? 'door' : 'lock') as PartId, width: layout.lockWidth, tint: door.locked === false ? 'attention' as const : null };
  const outsideIn = [
    { id: 'tire' as PartId, width: layout.tireWidth, tint: tire.tone === 'warning' || tire.tone === 'danger' ? tire.tone : null },
    lockPart,
    { id: 'window' as PartId, width: layout.windowWidth, tint: door.windowClosed === false ? 'attention' as const : null },
  ];
  const parts = front ? [...outsideIn].reverse() : outsideIn;
  const starts = parts.map((_, index) => parts.slice(0, index).reduce((sum, part) => sum + part.width, 0));

  const tirePart = (
    <TirePopup
      key="tire"
      tire={tire}
      right={door.right}
      targetTirePressurePsi={targetTirePressurePsi}
      wrapperClassName="h-full shrink-0"
      className={`relative flex h-full items-center justify-center rounded-full ${front ? 'pl-0.5 pr-2' : 'pl-2 pr-0.5'} ${touchTarget}`}
      style={{ width: layout.tireWidth }}
    >
      <TireValue tire={tire} showUnit={layout.showUnit} />
    </TirePopup>
  );
  const lock = (
    <span
      key="lock"
      data-part={lockPart.id}
      className={`flex shrink-0 items-center justify-center gap-[3px] ${partTone(doorOpen ? false : doorUnknown ? null : door.locked)}`}
      style={{ width: lockPart.width }}
    >
      {doorOpen ? (
        <>
          <DoorIcon right={door.right} className="h-3.5 w-3.5 shrink-0" />
          {layout.showOpenWord ? <span className="text-[11px] font-semibold leading-none">Open</span> : null}
        </>
      ) : doorUnknown ? <DoorIcon right={door.right} unknown className="h-3.5 w-3.5" /> : <LockStateIcon locked={door.locked} className="h-[12.5px] w-[12.5px]" />}
    </span>
  );
  const window = (
    <span
      key="window"
      data-part="window"
      className={`flex shrink-0 items-center justify-center ${front ? 'pl-1' : 'pr-1'} ${partTone(door.windowClosed)}`}
      style={{ width: layout.windowWidth }}
    >
      <WindowStateIcon closed={door.windowClosed} className="h-3.5 w-3.5" />
    </span>
  );
  const doorPart = (
    <DoorPopup
      key="door"
      door={door}
      loaded={loaded}
      wrapperClassName="h-full shrink-0"
      className={`relative flex h-full items-center rounded-full ${touchTarget}`}
    >
      {front ? [window, lock] : [lock, window]}
    </DoorPopup>
  );

  return (
    <div
      data-testid="overview-corner-chip"
      data-corner={door.id}
      className="absolute z-30 flex"
      style={{ left: layout.left, top: middle - CORNER_CHIP_HEIGHT_PX / 2, width: layout.width, height: CORNER_CHIP_HEIGHT_PX }}
    >
      <span
        aria-hidden="true"
        data-chip-surface=""
        className={`absolute inset-0 overflow-hidden rounded-full border bg-bg-elevated/90 shadow-sm backdrop-blur ${door.problems.length > 0 ? 'border-accent/60' : 'border-border-strong'}`}
      >
        {/* The parts are placed inside the 1px border. An end part's tint runs on past the rounded end, which clips it. */}
        {parts.map((part, index) => part.tint ? (
          <span
            key={part.id}
            data-tint={part.id}
            className={`absolute -inset-y-px ${PART_TINT[part.tint].fill}`}
            style={{
              left: starts[index]! - 1 - (index === 0 ? 20 : 0),
              width: part.width + (index === 0 || index === parts.length - 1 ? 20 : 0),
              transform: CHIP_SLANT,
            }}
          />
        ) : null)}
        {parts.slice(1).map((part, index) => {
          const tint = part.tint ?? parts[index]!.tint;
          return (
            <span
              key={part.id}
              data-divider=""
              className={`absolute -inset-y-px w-0 border-l ${tint ? PART_TINT[tint].edge : 'border-border-strong'}`}
              style={{ left: starts[index + 1]! - 1.5, transform: CHIP_SLANT }}
            />
          );
        })}
      </span>
      {front ? [doorPart, tirePart] : [tirePart, doorPart]}
    </div>
  );
}

function partTone(good: boolean | null) {
  return good === null ? 'text-fg-tertiary' : good ? 'text-status-positive' : 'text-accent';
}
