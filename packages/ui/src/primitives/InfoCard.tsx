import * as React from 'react';
import { AlertTriangle, CircleCheck, Info, Lightbulb } from 'lucide-react';
import { cn } from '../lib/utils';

export type InfoTone = 'default' | 'accent' | 'success' | 'info' | 'warning' | 'danger';

/** One reading behind the value, such as "Rivian sign-in: Authorized". */
export interface InfoFact {
  label: string;
  value: string;
  tone?: InfoTone | undefined;
  /** A small glyph before the value. */
  icon?: React.ReactNode;
}

/**
 * What an info popup says, in the order it is read: the item's icon, name, and
 * current value or state; what it means; the numbers behind it on their own
 * line; why it is missing or not normal; what to do; and quieter background.
 * Every part but the title is optional, so an item says only what it knows.
 */
export interface InfoCardContent {
  /** The item's full name, also where the item itself cuts it short. */
  title: string;
  icon?: React.ReactNode;
  /** The value the item shows, such as "0.7 mi/kWh". With a `state` too, it goes under the title. */
  value?: string | null | undefined;
  /** A one- or two-word status, such as "Check". */
  state?: { label: string; variant: InfoTone } | undefined;
  meaning?: React.ReactNode;
  /** The numbers behind the value, with `InfoNumber` around each figure. */
  numbers?: React.ReactNode;
  facts?: InfoFact[] | undefined;
  /** Anything richer under the facts, such as a progress bar or a small table. */
  detail?: React.ReactNode;
  reasons?: string[] | undefined;
  actions?: string[] | undefined;
  /**
   * The green line that says nothing needs doing. "Nothing to do." by itself for
   * a success state without reasons or actions; null leaves it out there, and a
   * sentence of its own shows whatever the state.
   */
  allGood?: string | null | undefined;
  /** Background worth knowing, such as what the signal cannot tell. */
  notes?: string[] | undefined;
  /** One quiet line on how far to trust the value. */
  caveat?: React.ReactNode;
  /** "Updated 4 min ago", or null when nothing has been reported. */
  updated?: string | null | undefined;
}

const TONE_TEXT: Record<InfoTone, string> = {
  default: 'text-fg-secondary',
  accent: 'text-accent',
  success: 'text-status-positive',
  info: 'text-status-info',
  warning: 'text-status-warning',
  danger: 'text-status-danger',
};

const TONE_TILE: Record<InfoTone, string> = {
  default: 'border-border bg-bg-elevated text-fg-secondary',
  accent: 'border-accent/30 bg-accent-muted text-accent',
  success: 'border-status-positive/30 bg-status-positive/10 text-status-positive',
  info: 'border-status-info/30 bg-status-info/10 text-status-info',
  warning: 'border-status-warning/30 bg-status-warning/10 text-status-warning',
  danger: 'border-status-danger/30 bg-status-danger/10 text-status-danger',
};

export function infoToneText(tone: InfoTone) {
  return TONE_TEXT[tone];
}

/** A figure inside `numbers`. */
export function InfoNumber({ children }: { children: React.ReactNode }) {
  return <span className="font-mono font-semibold tabular-nums text-fg">{children}</span>;
}

/** The layout every info popup shares. */
export function InfoCard({ info }: { info: InfoCardContent }) {
  const { title, icon, value, state, meaning, numbers, facts = [], detail, reasons = [], actions = [], allGood, notes = [], caveat, updated } = info;
  const allGoodText = allGood !== undefined ? allGood : reasons.length === 0 && state?.variant === 'success' ? 'Nothing to do.' : null;
  const flagged = state?.variant === 'warning' || state?.variant === 'danger';
  return (
    <span className="grid gap-2.5 text-xs leading-[1.125rem] text-fg-secondary" data-testid="info-card">
      <span className="flex items-center gap-2.5">
        {icon ? (
          <span
            aria-hidden
            className={cn('inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border [&_svg]:h-4 [&_svg]:w-4', TONE_TILE[state?.variant ?? 'accent'])}
          >
            {icon}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 text-sm font-semibold text-fg">
          {title}
          {state && value ? (
            <span className="block font-mono text-xs font-medium tabular-nums text-fg-secondary" data-testid="info-card-value">{value}</span>
          ) : null}
        </span>
        {state ? (
          <span
            className={cn(
              'max-w-[50%] shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide',
              TONE_TILE[state.variant],
            )}
          >
            {state.label}
          </span>
        ) : value ? (
          <span className="max-w-[50%] shrink-0 text-right font-mono text-sm font-semibold tabular-nums text-fg">{value}</span>
        ) : null}
      </span>

      {meaning ? <span className="block">{meaning}</span> : null}

      {numbers ? (
        <span className="block rounded-lg border border-border bg-bg-elevated/60 px-2.5 py-2" data-testid="info-card-numbers">
          {numbers}
        </span>
      ) : null}

      {facts.length > 0 ? (
        <span className="grid gap-1 rounded-lg border border-border bg-bg-elevated/60 px-2.5 py-2">
          {facts.map((fact) => (
            <span key={fact.label} className={cn('flex justify-between gap-3', fact.icon ? 'items-center' : 'items-baseline')}>
              <span className="text-fg-tertiary">{fact.label}</span>
              <span className={cn('flex min-w-0 items-center gap-1.5 text-right font-mono tabular-nums [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:shrink-0', fact.tone ? TONE_TEXT[fact.tone] : 'text-fg')}>
                {fact.icon}
                <span className="min-w-0 truncate">{fact.value}</span>
              </span>
            </span>
          ))}
        </span>
      ) : null}

      {detail}

      {reasons.length > 0 ? (
        <Section icon={<AlertTriangle />} title="Why" tone={flagged ? state.variant : 'default'} items={reasons} />
      ) : null}

      {actions.length > 0 ? (
        <Section icon={<Lightbulb />} title="What to do" tone="accent" items={actions} />
      ) : allGoodText ? (
        <span className="flex items-center gap-1.5 text-status-positive">
          <CircleCheck aria-hidden className="h-3.5 w-3.5 shrink-0" />
          {allGoodText}
        </span>
      ) : null}

      {notes.length > 0 ? <Section icon={<Info />} title="Good to know" tone="default" items={notes} /> : null}

      {caveat ? <span className="block text-[11px] leading-4 text-fg-tertiary">{caveat}</span> : null}

      {updated ? <span className="block border-t border-border pt-2 text-[11px] text-fg-tertiary">{updated}</span> : null}
    </span>
  );
}

function Section({ icon, title, tone, items }: { icon: React.ReactNode; title: string; tone: InfoTone; items: string[] }) {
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
