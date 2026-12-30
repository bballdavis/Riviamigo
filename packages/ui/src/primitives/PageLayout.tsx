import * as React from 'react';
import { cn } from '../lib/utils';

// ── Page shell ──────────────────────────────────────────────────────────────────

export interface PageLayoutProps {
  title: string;
  /** Inline action rendered next to the title (e.g. a pencil edit button). */
  titleAction?: React.ReactNode | undefined;
  /** Position of titleAction relative to the title. */
  titleActionPosition?: 'left' | 'right' | undefined;
  /** Additional action rendered immediately after the title. */
  titleActionAfter?: React.ReactNode | undefined;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode | undefined;
  /** Extra classes for the actions row, e.g. to give it its own full-width row on phones. */
  actionsClassName?: string | undefined;
  children: React.ReactNode;
  className?: string | undefined;
}

export function PageLayout({ title, titleAction, titleActionPosition = 'right', titleActionAfter, subtitle, actions, actionsClassName, children, className }: PageLayoutProps) {
  return (
    <div className={cn('flex flex-col gap-6', className)}>
      {/* The title block's width for wrapping is its title row alone: the
          subtitle takes no width of its own (w-0 min-w-full), so a long
          location or description wraps beside the actions instead of pushing
          them onto a row of their own. With actions, the block also leaves
          3rem at the right, so one icon button always fits beside even a long
          title; wider actions (pickers) still wrap below a title they don't
          fit beside. */}
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className={cn('min-w-0 flex-1', actions && 'max-w-[calc(100%-3rem)]')}>
          <div className="flex items-center gap-2">
            {titleActionPosition === 'left' && titleAction}
            <h1 className="min-w-0 text-2xl font-semibold font-display text-fg tracking-tight">{title}</h1>
            {titleActionPosition !== 'left' && titleAction}
            {titleActionAfter}
          </div>
          {subtitle ? (
            typeof subtitle === 'string'
              ? <p className="mt-0.5 w-0 min-w-full text-sm text-fg-tertiary">{subtitle}</p>
              : <div className="mt-0.5 w-0 min-w-full">{subtitle}</div>
          ) : null}
        </div>
        {actions && <div className={cn('flex items-center gap-2', actionsClassName)}>{actions}</div>}
      </div>
      {children}
    </div>
  );
}

// ── Stat card grid ────────────────────────────────────────────────────────────────

const CHIPS_PER_ROW = {
  3: 'xl:[&>*]:basis-[calc(33.333%-0.5rem-1px)]',
  4: 'xl:[&>*]:basis-[calc(25%-0.5625rem-1px)]',
  5: 'xl:[&>*]:basis-[calc(20%-0.6rem-1px)]',
} as const;

/**
 * Headline chips in equal columns: one on phones, two from `sm`, all of them
 * in a row from `xl`. Chips on a row they do not fill share it, so one left by
 * itself spans the whole row and no row ends in a gap.
 *
 * `layout="even"` keeps the columns in line instead: the last of an odd number
 * of chips takes all the space left over. Give its chips `evenRow` so their
 * titles line up.
 *
 * Chips on a row are as tall as the tallest. They get that from the row
 * stretching them, never from a percentage height: once the chips wrap, WebKit
 * and Chromium read `h-full` as the height of every row together, so each chip
 * covered whatever came below.
 */
export function ChipRow({
  perRow = 4,
  twoOnPhones = false,
  layout = 'share',
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLDivElement> & { perRow?: keyof typeof CHIPS_PER_ROW; twoOnPhones?: boolean; layout?: 'share' | 'even' }) {
  return (
    <div
      className={cn(
        'flex min-w-0 flex-wrap gap-3 [&>*]:h-auto [&>*]:min-w-0 [&>*]:grow',
        twoOnPhones
          ? '[&>*]:basis-[calc(50%-0.375rem-1px)]'
          : '[&>*]:basis-full sm:[&>*]:basis-[calc(50%-0.375rem-1px)]',
        CHIPS_PER_ROW[perRow],
        layout === 'even' && '[&>*:last-child:nth-child(odd)]:grow-[999]',
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

export function StatCardGrid({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('grid grid-cols-2 gap-4 md:grid-cols-4', className)}>
      {children}
    </div>
  );
}

// ── Chart section ───────────────────────────────────────────────────────────────

export interface ChartSectionProps {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode | undefined;
  children: React.ReactNode;
  className?: string | undefined;
}

export function ChartSection({ title, subtitle, actions, children, className }: ChartSectionProps) {
  return (
    <div className={cn('bg-bg-surface border border-border rounded-xl p-5', className)}>
      <div className="flex items-start justify-between mb-4">
        <div>
          <h2 className="text-sm font-medium text-fg-secondary uppercase tracking-wider">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-fg-tertiary">{subtitle}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}
