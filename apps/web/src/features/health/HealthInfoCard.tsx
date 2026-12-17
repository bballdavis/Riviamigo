import React from 'react';
import { AlertTriangle, ArrowRight, CircleCheck, Info, Lightbulb } from 'lucide-react';
import { cn } from '@riviamigo/ui/lib/utils';
import type { HealthFact, HealthTileVariant } from './healthTileReasons';
import { SoftwareProgressBar } from './SoftwareProgressBar';

/**
 * The content of every rich explanation on the Health page: the status tiles,
 * the diagnostics rows, and the status panels' info marks. A header with the
 * item's icon and its state, what it means, the readings behind the state, why
 * it is not normal, what to do about it, and a footer with when it was updated
 * and where selecting it leads.
 */
export type HealthInfo = {
  title: string;
  icon: React.ReactNode;
  state: { label: string; variant: HealthTileVariant };
  meaning: string;
  facts?: HealthFact[];
  /** A determinate progress bar under the facts, such as an update's download percent. */
  progress?: { label: string; percent: number } | null;
  reasons?: string[];
  actions?: string[];
  /** Background worth knowing, such as what the signal cannot tell. */
  notes?: string[] | undefined;
  /** "Updated 4 min ago", or null when nothing has been reported. */
  updated?: string | null;
  /** A prompt shown after a first tap on touch, such as "Tap again to open Tire Pressure". */
  hint?: string | null;
};

export const HEALTH_INFO_WIDTH = 'w-80 max-w-[calc(100vw-1rem)]';

const TONE_TEXT: Record<HealthTileVariant, string> = {
  default: 'text-fg-secondary',
  accent: 'text-accent',
  success: 'text-status-positive',
  info: 'text-status-info',
  warning: 'text-status-warning',
  danger: 'text-status-danger',
};

const TONE_TILE: Record<HealthTileVariant, string> = {
  default: 'border-border bg-bg-elevated text-fg-secondary',
  accent: 'border-accent/30 bg-accent-muted text-accent',
  success: 'border-status-positive/30 bg-status-positive/10 text-status-positive',
  info: 'border-status-info/30 bg-status-info/10 text-status-info',
  warning: 'border-status-warning/30 bg-status-warning/10 text-status-warning',
  danger: 'border-status-danger/30 bg-status-danger/10 text-status-danger',
};

export function healthToneText(variant: HealthTileVariant) {
  return TONE_TEXT[variant];
}

export function HealthInfoCard({ info }: { info: HealthInfo }) {
  const { title, icon, state, meaning, facts = [], progress, reasons = [], actions = [], notes = [], updated, hint } = info;
  const flagged = state.variant === 'warning' || state.variant === 'danger';
  return (
    <span className="grid gap-2.5 text-xs leading-[1.125rem] text-fg-secondary" data-testid="health-info-card">
      <span className="flex items-center gap-2.5">
        <span
          aria-hidden
          className={cn('inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border [&_svg]:h-4 [&_svg]:w-4', TONE_TILE[state.variant])}
        >
          {icon}
        </span>
        <span className="min-w-0 flex-1 text-sm font-semibold text-fg">{title}</span>
        <span
          className={cn(
            'shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide',
            TONE_TILE[state.variant],
          )}
        >
          {state.label}
        </span>
      </span>

      <span className="block">{meaning}</span>

      {facts.length > 0 ? (
        <span className="grid gap-1 rounded-lg border border-border bg-bg-elevated/60 px-2.5 py-2">
          {facts.map((fact) => (
            <span key={fact.label} className="flex items-baseline justify-between gap-3">
              <span className="text-fg-tertiary">{fact.label}</span>
              <span className={cn('min-w-0 truncate text-right font-mono tabular-nums', fact.tone ? TONE_TEXT[fact.tone] : 'text-fg')}>
                {fact.value}
              </span>
            </span>
          ))}
        </span>
      ) : null}

      {progress ? <SoftwareProgressBar label={progress.label} percent={progress.percent} /> : null}

      {reasons.length > 0 ? (
        <Section
          icon={<AlertTriangle />}
          title="Why"
          tone={flagged ? state.variant : 'default'}
          items={reasons}
        />
      ) : null}

      {actions.length > 0 ? (
        <Section icon={<Lightbulb />} title="What to do" tone="accent" items={actions} />
      ) : !flagged && reasons.length === 0 && state.variant === 'success' ? (
        <span className="flex items-center gap-1.5 text-status-positive">
          <CircleCheck aria-hidden className="h-3.5 w-3.5" />
          Nothing to do.
        </span>
      ) : null}

      {notes.length > 0 ? <Section icon={<Info />} title="Good to know" tone="default" items={notes} /> : null}

      {updated || hint ? (
        <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border pt-2 text-[11px]">
          {updated ? <span className="text-fg-tertiary">{updated}</span> : <span />}
          {hint ? (
            <span className="inline-flex items-center gap-1 font-medium text-accent">
              {hint}
              <ArrowRight aria-hidden className="h-3 w-3" />
            </span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

function Section({
  icon,
  title,
  tone,
  items,
}: {
  icon: React.ReactNode;
  title: string;
  tone: HealthTileVariant;
  items: string[];
}) {
  return (
    <span className="grid gap-1">
      <span className={cn('inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide [&_svg]:h-3.5 [&_svg]:w-3.5', TONE_TEXT[tone])}>
        <span aria-hidden className="inline-flex">{icon}</span>
        {title}
      </span>
      <span className="grid gap-1">
        {items.map((item) => (
          <span key={item} className="grid grid-cols-[0.75rem_minmax(0,1fr)] gap-1">
            <span aria-hidden className={cn('mt-[0.4rem] h-1 w-1 rounded-full bg-current', TONE_TEXT[tone])} />
            <span className="text-fg-secondary">{item}</span>
          </span>
        ))}
      </span>
    </span>
  );
}
