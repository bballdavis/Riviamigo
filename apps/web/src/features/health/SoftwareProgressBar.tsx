import React from 'react';
import { cn } from '@riviamigo/ui/lib/utils';
import type { HealthTileVariant } from './healthTypes';

const BAR_TONE: Record<HealthTileVariant, string> = {
  default: 'bg-fg-tertiary',
  accent: 'bg-accent',
  success: 'bg-status-positive',
  info: 'bg-status-info',
  warning: 'bg-status-warning',
  danger: 'bg-status-danger',
};

/**
 * A slim determinate bar for an update's download or install percent. Shared
 * by the Software popup and the Software card.
 */
export function SoftwareProgressBar({
  label,
  percent,
  variant = 'info',
  className,
}: {
  label: string;
  percent: number;
  variant?: HealthTileVariant;
  className?: string;
}) {
  return (
    <span className={cn('grid gap-1', className)}>
      <span className="flex items-baseline justify-between gap-3 text-[11px] leading-4">
        <span className="text-fg-secondary">{label}</span>
        <span className="font-mono tabular-nums text-fg">{percent}%</span>
      </span>
      <span
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="block h-1.5 overflow-hidden rounded-full bg-bg-elevated ring-1 ring-inset ring-border"
      >
        <span
          className={cn('block h-full rounded-full transition-[width] duration-500', BAR_TONE[variant])}
          style={{ width: `${percent}%` }}
        />
      </span>
    </span>
  );
}
