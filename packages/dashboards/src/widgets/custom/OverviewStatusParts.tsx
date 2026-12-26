import React from 'react';
import { CheckCircle2, CircleAlert, Lock, TriangleAlert, Unlock } from 'lucide-react';
import { formatPressure } from '@riviamigo/ui/lib/utils';
import { DEFAULT_TARGET_TIRE_PRESSURE_PSI, getTireHealthLegend, type getTireHealthTone } from '@riviamigo/ui/lib/vehicleTires';
import { closedLabel, lockedLabel, NO_DATA, VENTED_WINDOW_NOTE } from '@riviamigo/ui/lib/vehicleDoors';
import { DoorIcon, InfoCard, InfoPopup, InfoPopupTrigger, TireIcon, WindowIcon, type InfoTone } from '@riviamigo/ui/primitives';
import { splitReading, type DoorReading } from './overviewStatusLayout';

/**
 * What the two status styles on the Vehicle Overview picture share: the popups
 * behind a door and a tire, and how a tire's reading is written.
 */

export type VehicleCorner = 'rear_left' | 'front_left' | 'rear_right' | 'front_right';

export interface TireReading {
  /** Such as "Rear left". */
  label: string;
  value: string;
  tone: ReturnType<typeof getTireHealthTone>;
}

type TriggerProps = Omit<React.ComponentProps<typeof InfoPopupTrigger>, 'aria-label'>;

const TRIGGER_FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent';

export function doorName(door: DoorReading): string {
  return `${door.label}: door ${spoken(closedLabel(door.closed))}, lock ${spoken(lockedLabel(door.locked))}, window ${spoken(closedLabel(door.windowClosed))}`;
}

/** One door's button and its popup, which lists the door, its lock and its window. */
export function DoorPopup({ door, loaded, className, wrapperClassName, children, ...trigger }: TriggerProps & {
  door: DoorReading;
  /** Whether the vehicle's status has loaded at all. */
  loaded: boolean;
  wrapperClassName: string;
}) {
  const unreported = door.closed === null && door.locked === null && door.windowClosed === null;
  const note = door.windowClosed === false
    ? VENTED_WINDOW_NOTE
    : !loaded ? "The vehicle's status hasn't loaded." : unreported ? 'No report from your Rivian yet.' : null;
  return (
    <InfoPopup
      label={door.label}
      side={door.right ? 'bottom' : 'top'}
      surfaceClassName="w-56"
      className={wrapperClassName}
      content={(
        <InfoCard
          info={{
            title: door.label,
            facts: [
              { label: 'Door', value: closedLabel(door.closed), tone: tone(door.closed), icon: <DoorIcon right={door.right} unknown={door.closed === null} /> },
              { label: 'Lock', value: lockedLabel(door.locked), tone: tone(door.locked), icon: <LockStateIcon locked={door.locked} /> },
              { label: 'Window', value: closedLabel(door.windowClosed), tone: tone(door.windowClosed), icon: <WindowStateIcon closed={door.windowClosed} /> },
            ],
            caveat: note,
          }}
        />
      )}
    >
      <InfoPopupTrigger
        {...trigger}
        data-testid="overview-door-pill"
        data-door={door.id}
        data-door-state={door.state}
        aria-label={doorName(door)}
        className={`${TRIGGER_FOCUS} ${className ?? ''}`}
      >
        {children}
      </InfoPopupTrigger>
    </InfoPopup>
  );
}

/** One tire's button and its popup, which explains the health colors. */
export function TirePopup({ tire, right, targetTirePressurePsi, className, wrapperClassName, children, ...trigger }: TriggerProps & {
  tire: TireReading;
  right: boolean;
  targetTirePressurePsi?: number | null | undefined;
  wrapperClassName: string;
}) {
  return (
    <InfoPopup
      label={`${tire.label} tire`}
      side={right ? 'bottom' : 'top'}
      surfaceClassName="w-64"
      className={wrapperClassName}
      content={<TireHealthPopupContent tire={tire} targetTirePressurePsi={targetTirePressurePsi} />}
    >
      <InfoPopupTrigger
        {...trigger}
        data-testid="overview-tire-label"
        data-tone={tire.tone}
        aria-label={`${tire.label} tire: ${tire.value === '-' ? 'not reported' : tire.value}${TIRE_TONE_NAME[tire.tone]}`}
        className={`${TRIGGER_FOCUS} ${className ?? ''}`}
      >
        {children}
      </InfoPopupTrigger>
    </InfoPopup>
  );
}

const TIRE_TONE_NAME: Record<TireReading['tone'], string> = {
  success: '', neutral: '', warning: ', needs attention', danger: ', needs attention now',
};
const TIRE_ICON_TONE: Record<TireReading['tone'], string> = {
  success: 'text-status-positive',
  warning: 'text-status-warning',
  danger: 'text-status-danger',
  neutral: 'text-fg-tertiary',
};

/** A tire's icon and pressure, in its health color once it is not healthy. */
export function TireValue({ tire, showUnit }: { tire: TireReading; showUnit: boolean }) {
  const { amount, unit } = splitReading(tire.value);
  const color = TIRE_ICON_TONE[tire.tone];
  const flagged = tire.tone === 'warning' || tire.tone === 'danger';
  return (
    <span className="flex min-w-0 max-w-full items-center justify-center gap-[5px] leading-none">
      <TireIcon className={`h-3 w-3 shrink-0 ${color}`} />
      <span className={`min-w-0 truncate whitespace-nowrap ${unit || amount === '-' ? 'font-mono text-[11px] tabular-nums' : 'text-[10px]'} ${flagged ? `font-semibold ${color}` : tire.tone === 'neutral' ? 'text-fg-tertiary' : 'text-fg'}`}>
        {amount}
        {unit && showUnit ? <span className="ml-0.5 text-[9.5px] font-normal text-fg-tertiary">{unit}</span> : null}
      </span>
    </span>
  );
}

/** Dashed when the lock has not been reported, so it never reads as locked. */
export function LockStateIcon({ locked, className }: { locked: boolean | null; className?: string }) {
  const Icon = locked === false ? Unlock : Lock;
  return <Icon aria-hidden="true" data-lock={locked === null ? 'unknown' : locked ? 'locked' : 'unlocked'} className={className} {...(locked === null ? { strokeDasharray: '2.5 3' } : {})} />;
}

export function WindowStateIcon({ closed, className }: { closed: boolean | null; className?: string }) {
  return <WindowIcon open={closed === null ? null : !closed} className={className} />;
}

export function tone(good: boolean | null): InfoTone {
  return good === null ? 'default' : good ? 'success' : 'accent';
}

export function spoken(label: string) {
  return label === NO_DATA ? 'not reported' : label.toLowerCase();
}

function TireHealthPopupContent({ tire, targetTirePressurePsi }: { tire: TireReading; targetTirePressurePsi?: number | null | undefined }) {
  const entries = getTireHealthLegend(targetTirePressurePsi);
  return (
    <div className="grid gap-2">
      <div className="grid gap-0.5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-fg-tertiary">Tire Pressure Health</p>
        <p className="text-sm font-medium text-fg">{tire.label}: {tire.value === '-' ? NO_DATA : tire.value}</p>
        <p className="text-fg-secondary">Target: {formatPressure(targetTirePressurePsi ?? DEFAULT_TARGET_TIRE_PRESSURE_PSI)}</p>
      </div>
      {entries.map((entry) => (
        <div key={entry.tone} className="flex items-start gap-2 rounded-lg border border-border/70 bg-bg-surface/65 px-2.5 py-2">
          <span className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
            entry.tone === 'success'
              ? 'bg-status-positive/12 text-status-positive'
              : entry.tone === 'warning'
                ? 'bg-status-warning/12 text-status-warning'
                : 'bg-status-danger/12 text-status-danger'
          }`}>
            {entry.tone === 'success' ? <CheckCircle2 className="h-3.5 w-3.5" /> : entry.tone === 'warning' ? <TriangleAlert className="h-3.5 w-3.5" /> : <CircleAlert className="h-3.5 w-3.5" />}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-medium text-fg">{entry.label}</span>
              <span className="font-mono text-[11px] text-fg-tertiary">{entry.rangeLabel}</span>
            </div>
            <p className="text-[11px] text-fg-secondary">{entry.detail}</p>
          </div>
        </div>
      ))}
    </div>
  );
}
