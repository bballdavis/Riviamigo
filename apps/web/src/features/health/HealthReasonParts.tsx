import React from 'react';
import { Badge, Tooltip, type BadgeProps } from '@riviamigo/ui/primitives';
import type { TireExplanation } from './healthTileReasons';

/**
 * A card badge that lists the reasons behind its state on hover, focus, or tap.
 * With no reasons it is the plain badge.
 */
export function ReasonBadge({
  label,
  variant,
  reasons,
  dot = false,
}: {
  label: string;
  variant: NonNullable<BadgeProps['variant']>;
  reasons: string[];
  dot?: boolean;
}) {
  const badge = (
    <Badge variant={variant} dot={dot}>
      {label}
    </Badge>
  );
  if (reasons.length === 0) return badge;
  return (
    <Tooltip
      content={
        <span className="grid gap-0.5">
          {reasons.map((reason) => (
            <span key={reason}>{reason}</span>
          ))}
        </span>
      }
    >
      <button type="button" aria-label={`${label}: ${reasons.join(', ')}`}>
        {badge}
      </button>
    </Tooltip>
  );
}

/** Under the Tire Pressure title: the target the tires are judged against and which tires are off it. */
export function TireTargetNote({ explanation }: { explanation: TireExplanation }) {
  return (
    <div data-testid="tire-target-note" className="mb-3 grid gap-1 text-xs leading-5 text-fg-secondary">
      <p>
        Target pressure <span className="font-mono text-fg">{explanation.targetLabel}</span>
        <span className="text-fg-tertiary"> (Settings &gt; Vehicles)</span>
      </p>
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
