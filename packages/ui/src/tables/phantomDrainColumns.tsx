import * as React from 'react';
import { createColumnHelper } from '@tanstack/react-table';
import { PiArrowFatLinesRight } from 'react-icons/pi';
import { Tooltip } from '../primitives/Tooltip';
import { formatKwh, formatMiles, formatPercent, formatSmartNumber } from '../lib/utils';
import { formatAppDateTime } from '../lib/dateTime';

export interface PhantomDrainRow {
  period_start: string | null;
  period_end: string | null;
  duration_hours: number | null;
  sleep_share_pct: number | null;
  state_coverage_pct: number | null;
  soc_start: number | null;
  soc_end: number | null;
  soc_lost_pct: number | null;
  drain_pct_per_hour: number | null;
  range_start_mi: number | null;
  range_end_mi: number | null;
  range_lost_mi: number | null;
  range_lost_per_hour_mi: number | null;
  energy_drained_kwh: number | null;
  avg_power_w: number | null;
  has_reduced_range: boolean | null;
  validation_status: 'validated' | 'excluded';
  validation_reason: string | null;
  sample_count: number;
  start_sample_at: string | null;
  end_sample_at: string | null;
  movement_detected: boolean;
  overlaps_trip: boolean;
  overlaps_charge: boolean;
}

const col = createColumnHelper<PhantomDrainRow>();

function formatDateTime(value: string | null) {
  if (!value) return '-';
  return formatAppDateTime(value);
}

function formatDurationHours(value: number | null) {
  if (value == null || Number.isNaN(value)) return '-';
  return `${formatSmartNumber(value, 1)} h`;
}

function formatPowerWatts(value: number | null) {
  if (value == null || Number.isNaN(value)) return '-';
  if (Math.abs(value) >= 1000) {
    return `${formatSmartNumber(value / 1000, 2)} kW`;
  }
  return `${formatSmartNumber(value, 0)} W`;
}

function formatRatioPercent(value: number | null, decimals = 0) {
  if (value == null || Number.isNaN(value)) return '-';
  return formatPercent(value * 100, decimals);
}

function infoHeader(label: string, description: string) {
  return (
    <span className="inline-flex items-center gap-1">
      <span>{label}</span>
      <Tooltip content={description}>
        <span
          aria-label={`${label} info`}
          className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-border text-[10px] text-fg-tertiary"
        >
          i
        </span>
      </Tooltip>
    </span>
  );
}

function ReducedRangeMark() {
  return (
    <span
      role="img"
      aria-label="Reduced range conditions"
      title="Estimated range loss may be impacted by reduced-range conditions."
      className="text-accent"
    >
      {'\u2744'}
    </span>
  );
}

function reasonLabel(value: string | null) {
  if (!value) return '-';
  return value.replaceAll('_', ' ');
}

/**
 * Width the default columns need, padding included: every column except the
 * ones `PHANTOM_DRAIN_DEFAULT_HIDDEN_COLUMNS` hides. Each column is as wide as
 * its header (label, info mark and sort arrow) or its widest value. Narrower
 * than this, show `PhantomDrainPeriodCard`s instead of scrolling the table
 * sideways.
 */
export const PHANTOM_DRAIN_TABLE_MIN_WIDTH_REM = 56;

/**
 * Columns the table starts without, so the rest fit a desktop page beside the
 * sidebar. Start and Dur already give the end of a period, and Power follows
 * from kWh over Dur; the rest are detail most readers skip. All stay in the
 * column menu, and the cards show End and Power.
 */
export const PHANTOM_DRAIN_DEFAULT_HIDDEN_COLUMNS = [
  'period_end',
  'avg_power_w',
  'range_lost_per_hour_mi',
  'state_coverage_pct',
  'validation_reason',
];

export const phantomDrainColumns = [
  col.accessor('period_start', {
    header: 'Start',
    meta: {
      headerClassName: 'w-[11.25rem] px-2',
      cellClassName: 'w-[11.25rem] px-2',
      columnLabel: 'Start',
    },
    cell: (info) => {
      const value = info.getValue();
      return (
        <span className="whitespace-nowrap text-fg" title={value ? formatAppDateTime(value) : undefined}>
          {formatDateTime(value)}
        </span>
      );
    },
  }),
  col.accessor('period_end', {
    header: 'End',
    meta: {
      headerClassName: 'w-[11.25rem] px-2',
      cellClassName: 'w-[11.25rem] px-2',
      columnLabel: 'End',
    },
    cell: (info) => {
      const value = info.getValue();
      return (
        <span className="whitespace-nowrap text-fg" title={value ? formatAppDateTime(value) : undefined}>
          {formatDateTime(value)}
        </span>
      );
    },
  }),
  col.accessor('duration_hours', {
    header: 'Dur',
    meta: {
      headerClassName: 'w-[4.75rem] px-2 text-center',
      cellClassName: 'w-[4.75rem] px-2 whitespace-nowrap text-center',
      headerContentClassName: 'w-full justify-center',
      columnLabel: 'Duration',
    },
    cell: (info) => <span className="font-mono text-fg-secondary">{formatDurationHours(info.getValue())}</span>,
  }),
  col.accessor('sleep_share_pct', {
    header: () => infoHeader(
      'Sleep',
      'Share of this validated parked session covered by sleep state. Shows a dash when state coverage is too incomplete to trust.',
    ),
    meta: {
      headerClassName: 'w-[5.75rem] px-2 text-center',
      cellClassName: 'w-[5.75rem] px-2 whitespace-nowrap text-center',
      headerContentClassName: 'w-full justify-center',
      columnLabel: 'Sleep',
    },
    cell: (info) => {
      const value = info.getValue();
      if (value == null || Number.isNaN(value)) return <span className="text-fg-tertiary">Unknown</span>;
      return <span className="font-mono text-fg-secondary">{formatRatioPercent(value, 0)}</span>;
    },
  }),
  col.accessor('state_coverage_pct', {
    header: () => infoHeader(
      'State Cov',
      'How much of this session has usable vehicle-state coverage. Low coverage means sleep share is hidden instead of guessed.',
    ),
    meta: {
      headerClassName: 'w-[7.75rem] px-2 text-center',
      cellClassName: 'w-[7.75rem] px-2 whitespace-nowrap text-center',
      headerContentClassName: 'w-full justify-center',
      columnLabel: 'State Coverage',
    },
    cell: (info) => {
      const value = info.getValue();
      if (value == null || Number.isNaN(value)) return <span className="text-fg-tertiary">-</span>;
      return <span className="font-mono text-fg-secondary">{formatRatioPercent(value, 0)}</span>;
    },
  }),
  col.accessor('soc_start', {
    id: 'soc_range',
    header: 'SoC',
    enableSorting: false,
    meta: {
      headerClassName: 'w-[6.5rem] px-2 text-center',
      cellClassName: 'w-[6.5rem] px-2 whitespace-nowrap text-center',
      headerContentClassName: 'w-full justify-center',
      columnLabel: 'SoC',
    },
    cell: (info) => {
      const row = info.row.original;
      if (row.soc_start == null || row.soc_end == null) return <span className="text-fg-tertiary">-</span>;
      return (
        <span className="inline-flex items-center gap-1 whitespace-nowrap font-mono text-fg">
          {formatPercent(row.soc_start, 0)}
          <PiArrowFatLinesRight className="h-3.5 w-3.5 shrink-0 text-fg-tertiary" />
          {formatPercent(row.soc_end, 0)}
        </span>
      );
    },
  }),
  col.accessor('soc_lost_pct', {
    header: () => infoHeader('SoC Diff', 'Battery percentage dropped during this validated parked session.'),
    meta: {
      headerClassName: 'w-[7rem] px-2 text-center',
      cellClassName: 'w-[7rem] px-2 whitespace-nowrap text-center',
      headerContentClassName: 'w-full justify-center',
      columnLabel: 'SoC Diff',
    },
    cell: (info) => {
      const value = info.getValue();
      if (value == null || Number.isNaN(value)) return <span className="text-fg-tertiary">-</span>;
      return <span className="font-mono text-fg">-{formatPercent(value, 2)}</span>;
    },
  }),
  col.accessor('drain_pct_per_hour', {
    header: () => infoHeader('Drain / h', 'Validated battery percentage lost per parked hour during this session.'),
    meta: {
      headerClassName: 'w-[7.25rem] px-2 text-center',
      cellClassName: 'w-[7.25rem] px-2 whitespace-nowrap text-center',
      headerContentClassName: 'w-full justify-center',
      columnLabel: 'Drain / h',
    },
    cell: (info) => {
      const value = info.getValue();
      if (value == null || Number.isNaN(value)) return <span className="text-fg-tertiary">-</span>;
      return <span className="font-mono text-fg">{formatPercent(value, 2)} / h</span>;
    },
  }),
  col.accessor('range_lost_mi', {
    header: () => infoHeader(
      'Range',
      'Validated range loss from boundary samples. Values are hidden when the range anchors do not agree with the SoC-backed drain math.',
    ),
    meta: {
      headerClassName: 'w-[6.25rem] px-2 text-center',
      cellClassName: 'w-[6.25rem] px-2 whitespace-nowrap text-center',
      headerContentClassName: 'w-full justify-center',
      columnLabel: 'Range',
    },
    cell: (info) => {
      const value = info.getValue();
      if (value == null || Number.isNaN(value)) return <span className="text-fg-tertiary">-</span>;
      return <span className="font-mono text-fg">{formatMiles(value)}</span>;
    },
  }),
  col.accessor('range_lost_per_hour_mi', {
    header: () => infoHeader('Range / h', 'Estimated range lost per hour over this validated parked session.'),
    meta: {
      headerClassName: 'w-[7.5rem] px-2 text-center',
      cellClassName: 'w-[7.5rem] px-2 whitespace-nowrap text-center',
      headerContentClassName: 'w-full justify-center',
      columnLabel: 'Range / h',
    },
    cell: (info) => {
      const value = info.getValue();
      if (value == null || Number.isNaN(value)) return <span className="text-fg-tertiary">-</span>;
      return <span className="font-mono text-fg-secondary">{`${formatMiles(value)} / h`}</span>;
    },
  }),
  col.accessor('energy_drained_kwh', {
    header: 'kWh',
    meta: {
      headerClassName: 'w-[5.25rem] px-2 text-center',
      cellClassName: 'w-[5.25rem] px-2 whitespace-nowrap text-center',
      headerContentClassName: 'w-full justify-center',
      columnLabel: 'kWh',
    },
    cell: (info) => <span className="font-mono text-fg">{formatKwh(info.getValue())}</span>,
  }),
  col.accessor('avg_power_w', {
    header: () => infoHeader(
      'Power',
      'Average power draw inferred from validated SoC loss and estimated battery capacity during this session.',
    ),
    meta: {
      headerClassName: 'w-[6.25rem] px-2 text-center',
      cellClassName: 'w-[6.25rem] px-2 whitespace-nowrap text-center',
      headerContentClassName: 'w-full justify-center',
      columnLabel: 'Power',
    },
    cell: (info) => <span className="font-mono text-fg-secondary">{formatPowerWatts(info.getValue())}</span>,
  }),
  col.accessor('validation_reason', {
    header: 'Reason',
    meta: {
      headerClassName: 'w-[8rem] px-2',
      cellClassName: 'w-[8rem] px-2 whitespace-nowrap',
      columnLabel: 'Reason',
    },
    cell: (info) => <span className="text-fg-secondary capitalize">{reasonLabel(info.getValue())}</span>,
  }),
  col.accessor('has_reduced_range', {
    header: ' ',
    meta: {
      headerClassName: 'w-8 px-2 text-center',
      cellClassName: 'w-8 px-2 text-center',
      headerContentClassName: 'w-full justify-center',
      columnLabel: 'Reduced range',
    },
    cell: (info) => {
      if (!info.getValue()) return <span className="text-fg-tertiary"> </span>;
      return <ReducedRangeMark />;
    },
  }),
];

function PeriodStat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-[11px] uppercase tracking-wider text-fg-tertiary">{label}</dt>
      <dd className="truncate font-mono text-xs text-fg">{children}</dd>
    </div>
  );
}

/**
 * One parked period as a card, for widths where the periods table cannot
 * show its columns. Carries the same figures as the default table columns.
 */
export function PhantomDrainPeriodCard({ period }: { period: PhantomDrainRow }) {
  const sleep = formatRatioPercent(period.sleep_share_pct, 0);
  return (
    <article className="rounded-xl border border-border bg-bg-elevated/60 px-3 py-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-fg">{formatDateTime(period.period_start)}</p>
          <p className="truncate text-xs text-fg-tertiary">to {formatDateTime(period.period_end)}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end">
          <span className="inline-flex items-center gap-1.5 font-mono text-xs text-fg-secondary">
            {period.has_reduced_range ? <ReducedRangeMark /> : null}
            {formatDurationHours(period.duration_hours)}
          </span>
          <span className="text-xs text-fg-tertiary">{sleep === '-' ? 'Sleep unknown' : `${sleep} asleep`}</span>
        </div>
      </div>
      <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5">
        <PeriodStat label="SoC">
          {period.soc_start == null || period.soc_end == null
            ? '-'
            : `${formatPercent(period.soc_start, 0)} \u2192 ${formatPercent(period.soc_end, 0)}`}
        </PeriodStat>
        <PeriodStat label="SoC Diff">
          {period.soc_lost_pct == null || Number.isNaN(period.soc_lost_pct) ? '-' : `-${formatPercent(period.soc_lost_pct, 2)}`}
        </PeriodStat>
        <PeriodStat label="Drain / h">
          {period.drain_pct_per_hour == null || Number.isNaN(period.drain_pct_per_hour)
            ? '-'
            : `${formatPercent(period.drain_pct_per_hour, 2)} / h`}
        </PeriodStat>
        <PeriodStat label="Range">
          {period.range_lost_mi == null || Number.isNaN(period.range_lost_mi) ? '-' : formatMiles(period.range_lost_mi)}
        </PeriodStat>
        <PeriodStat label="kWh">{formatKwh(period.energy_drained_kwh)}</PeriodStat>
        <PeriodStat label="Power">{formatPowerWatts(period.avg_power_w)}</PeriodStat>
      </dl>
    </article>
  );
}
