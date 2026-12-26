import React from 'react';
import { DoorIcon, InfoCard, InfoPopup, InfoPopupTrigger } from '@riviamigo/ui/primitives';
import { labelsForSide, layoutSide, type Box, type DoorProblem, type DoorReading, type DoorSpans, type PlacedLabel } from './overviewStatusLayout';
import { DoorPopup, LockStateIcon, TirePopup, TireValue, tone, WindowStateIcon, type TireReading } from './OverviewStatusParts';

const LINE_TONE: Record<DoorReading['state'], string> = {
  good: 'bg-status-positive/75',
  attention: 'bg-accent',
  unknown: 'bg-fg-tertiary/40',
};
const LABEL_SURFACE = 'flex items-center justify-center gap-1 whitespace-nowrap rounded-full border border-accent/60 bg-bg-elevated/90 text-[11px] font-semibold leading-none text-accent shadow-sm backdrop-blur';
/** In a frame this narrow only the number fits; the popup names the unit. */
const UNIT_FROM_FRAME_PX = 240;

/**
 * One side of the vehicle: a thin line along each door, a plain reading at each
 * wheel, and words only for what needs attention. Pressing a door on the
 * picture, its line or its label opens that door's popup.
 */
export function OverviewStatusSide({ rear, front, rearTire, frontTire, loaded, frameWidth, frameHeight, outsideRoom, spans, targetTirePressurePsi }: {
  rear: DoorReading;
  front: DoorReading;
  rearTire: TireReading;
  frontTire: TireReading;
  loaded: boolean;
  frameWidth: number;
  frameHeight: number;
  outsideRoom: number;
  spans: DoorSpans;
  targetTirePressurePsi?: number | null | undefined;
}) {
  const right = rear.right;
  const layout = layoutSide({ frameWidth, frameHeight, outsideRoom, right, spans, labels: labelsForSide(rear, front) });
  const shared = layout.labels.find((label) => label.doors.length > 1);
  const tire = (reading: TireReading, box: Box) => (
    <div className="absolute z-30" style={box}>
      <TirePopup
        tire={reading}
        right={right}
        targetTirePressurePsi={targetTirePressurePsi}
        wrapperClassName="absolute inset-0"
        className="absolute inset-0 rounded-lg"
      >
        {/* Wider than its box when the unit is long; the box is the least a finger needs. */}
        <span
          data-tire-reading=""
          className="absolute left-1/2 flex w-[4.25rem] -translate-x-1/2 -translate-y-1/2 justify-center"
          style={{ top: layout.tireReadingMiddle }}
        >
          <TireValue tire={reading} showUnit={frameWidth >= UNIT_FROM_FRAME_PX} />
        </span>
      </TirePopup>
    </div>
  );
  const door = (reading: DoorReading, box: Box, line: Box) => {
    const label = layout.labels.find((entry) => entry.doors.length === 1 && entry.doors[0] === reading);
    return (
      <div className="absolute z-30" style={box}>
        <DoorPopup door={reading} loaded={loaded} wrapperClassName="absolute inset-0" className="absolute inset-0 rounded-lg">
          <span data-door-line={reading.state} className={`absolute rounded-full ${LINE_TONE[reading.state]}`} style={within(line, box)} />
          {label?.stem ? <span data-stem="" className="absolute bg-accent" style={within(label.stem, box)} /> : null}
          {label ? (
            <span data-status-label="" className={`absolute ${LABEL_SURFACE}`} style={within(label.box, box)}>
              <LabelContent label={label} right={right} />
            </span>
          ) : null}
        </DoorPopup>
      </div>
    );
  };
  return (
    <>
      {tire(rearTire, layout.tires.rear)}
      {door(rear, layout.doors.rear, layout.lines.rear)}
      {door(front, layout.doors.front, layout.lines.front)}
      {tire(frontTire, layout.tires.front)}
      {shared ? <SharedLabel label={shared} right={right} /> : null}
    </>
  );
}

/** The one label for both doors. Its popup lists what each needs; each door still has its own. */
function SharedLabel({ label, right }: { label: PlacedLabel; right: boolean }) {
  const side = right ? 'Right side' : 'Left side';
  return (
    <div className="absolute z-30" style={label.box}>
      <InfoPopup
        label={side}
        side={right ? 'bottom' : 'top'}
        surfaceClassName="w-56"
        className="absolute inset-0"
        content={(
          <InfoCard
            info={{
              title: side,
              facts: [...label.doors].reverse().flatMap((door) => door.problems.map((problem) => ({
                label: door.label,
                value: PROBLEM_NAME[problem],
                tone: tone(false),
                icon: <ProblemIcon problem={problem} right={right} />,
              }))),
            }}
          />
        )}
      >
        <InfoPopupTrigger
          data-testid="overview-side-label"
          data-status-label=""
          aria-label={`${side}: ${[label.lead, ...label.others].map((problem) => BOTH_NAME[problem]).join(', ')}`}
          // The room for a finger comes from outside, away from the doors and the tires.
          className={`absolute inset-0 ${LABEL_SURFACE} before:absolute before:-inset-x-px before:content-[''] ${right ? 'before:-bottom-[23px] before:-top-px' : 'before:-bottom-px before:-top-[23px]'} focus:outline-none focus-visible:ring-2 focus-visible:ring-accent`}
        >
          <LabelContent label={label} right={right} />
        </InfoPopupTrigger>
      </InfoPopup>
    </div>
  );
}

const PROBLEM_NAME: Record<DoorProblem, string> = { door: 'Door open', window: 'Window open', lock: 'Unlocked' };
const BOTH_NAME: Record<DoorProblem, string> = { door: 'both doors open', window: 'both windows open', lock: 'both unlocked' };

function LabelContent({ label, right }: { label: PlacedLabel; right: boolean }) {
  return (
    <>
      <ProblemIcon problem={label.lead} right={right} />
      {label.text}
      {label.others.map((problem) => <ProblemIcon key={problem} problem={problem} right={right} />)}
    </>
  );
}

function ProblemIcon({ problem, right }: { problem: DoorProblem; right: boolean }) {
  const size = 'h-[13px] w-[13px] shrink-0';
  if (problem === 'door') return <DoorIcon right={right} className={size} />;
  if (problem === 'window') return <WindowStateIcon closed={false} className={size} />;
  return <LockStateIcon locked={false} className={size} />;
}

function within(inner: Box, outer: Box): Box {
  return { left: inner.left - outer.left, top: inner.top - outer.top, width: inner.width, height: inner.height };
}
