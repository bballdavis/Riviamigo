import React from 'react';
import { Settings2 } from 'lucide-react';
import { Badge, Button, InfoCard, InfoMark, InfoPopup, InfoPopupTrigger, type BadgeProps } from '@riviamigo/ui/primitives';
import type { TireExplanation } from './healthTileReasons';

/**
 * A card badge that explains its state: hover, focus, or tap it for the
 * reasons. With no reasons it is the plain badge, without an "i".
 */
export function ReasonBadge({
  title,
  label,
  variant,
  reasons,
  dot = false,
}: {
  /** The card the badge belongs to. */
  title: string;
  label: string;
  variant: NonNullable<BadgeProps['variant']>;
  reasons: string[];
  dot?: boolean;
}) {
  const explained = reasons.length > 0;
  const badge = (
    <Badge variant={variant} dot={dot}>
      {label}
      <InfoMark decorative className="text-current" />
    </Badge>
  );
  return (
    <InfoPopup
      label={`${title}: ${label}`}
      content={explained ? <InfoCard info={{ title, state: { label, variant }, reasons }} /> : null}
      className="inline-flex shrink-0"
    >
      {explained ? (
        <InfoPopupTrigger
          aria-label={`${label}: ${reasons.join(', ')}`}
          className="relative rounded-md before:absolute before:-inset-x-1 before:-inset-y-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {badge}
        </InfoPopupTrigger>
      ) : (
        badge
      )}
    </InfoPopup>
  );
}

/**
 * Under the Tire Pressure title: a full-width chip with the target the tires are
 * judged against, a button to change it in Settings when the viewer may, and
 * which tires are off it.
 */
export function TireTargetNote({
  explanation,
  onChangeTarget,
}: {
  explanation: TireExplanation;
  /** Opens the vehicle's editor in Settings. Omitted for viewers who cannot edit the vehicle. */
  onChangeTarget?: (() => void) | undefined;
}) {
  return (
    <div data-testid="tire-target-note" className="mb-3 grid gap-2 text-xs leading-5 text-fg-secondary">
      <div
        data-testid="tire-target-chip"
        className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-border bg-bg-elevated px-3 py-1.5"
      >
        <p className="min-w-0">
          Target pressure <span className="ml-1 font-mono text-sm font-semibold text-fg">{explanation.targetLabel}</span>
        </p>
        {onChangeTarget ? (
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0 gap-1.5"
            onClick={onChangeTarget}
            aria-label="Change the target tire pressure in Settings"
          >
            <Settings2 aria-hidden className="h-3.5 w-3.5" />
            Change
          </Button>
        ) : (
          <span className="shrink-0 text-fg-tertiary">Settings &gt; Vehicles</span>
        )}
      </div>
      {explanation.findings.length > 0 ? (
        <ul className="grid gap-0.5 text-status-warning">
          {explanation.findings.map((finding) => (
            <li key={finding.position}>{finding.line}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
