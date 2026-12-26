import React from 'react';
import type { ChargeSession } from '@riviamigo/types';
import { Card } from '@riviamigo/ui/primitives';
import { SensorChipSummary } from '@riviamigo/dashboards';
import { formatDistanceKm, formatKwh, formatPercent } from '@riviamigo/ui/lib/utils';
import {
  batteryEnergy,
  CHARGE_ENERGY_SOURCE_LABEL,
  deliveredEnergy,
  energyBreakdown,
  ESTIMATE_HINT,
  formatEnergyFigure,
  type ChargeEnergyBreakdownPart,
} from '@riviamigo/ui/lib/chargeEnergy';

/** Why a chip of a running session says Pending. */
export const PENDING_REASON = "The session is still in progress, and this hasn't been reported yet.";

/**
 * The session's one Energy chip: the energy Rivian delivered (or, without
 * Rivian's figure, the battery-level estimate marked with "≈"), and under it
 * what went into the battery. Nothing is shown when there is no figure at all
 * and the session is over.
 */
export function ChargeSessionEnergyChip({ session }: { session: ChargeSession }) {
  const active = session.ended_at == null;
  const delivered = deliveredEnergy(session);
  const battery = batteryEnergy(session);
  const intoBattery = session.into_battery_kwh ?? null;
  const share = session.charge_efficiency_pct ?? null;

  let value: string | null = null;
  if (delivered.kwh != null) value = formatKwh(delivered.kwh);
  else if (battery.kwh != null) value = formatEnergyFigure(battery, formatKwh);
  else if (active) value = 'Pending';
  if (value == null) return null;

  const liveRange = session.live_range_added_km ?? null;
  const rangeLine = liveRange != null
    ? `Range added: ${formatDistanceKm(liveRange)} · Live`
    : session.range_added_km != null ? `Range added: ${formatDistanceKm(session.range_added_km)}` : null;
  const batteryLine = intoBattery != null
    ? `into battery ${formatKwh(intoBattery)}${share != null ? ` · ${formatPercent(share, 0)}` : ''}`
    : null;
  const estimateLine = delivered.kwh == null && battery.estimated ? ESTIMATE_HINT : null;
  const liveLine = delivered.live && delivered.kwh != null ? 'Live' : null;

  // One short line under the value. Whatever does not fit on it is in the
  // chip's info popup, so nothing is lost.
  const lines = [batteryLine, estimateLine, rangeLine, liveLine].filter((line): line is string => line != null);
  const [first, ...rest] = lines;
  return (
    <SensorChipSummary
      definitionId="charging_total_delivered"
      title="Energy"
      value={value}
      secondary={first}
      info={value === 'Pending'
        ? { value, reasons: [PENDING_REASON] }
        : rest.length > 0
          ? { value, detail: <span className="grid gap-1">{lines.map((line) => <span key={line}>{line}</span>)}</span> }
          : null}
    />
  );
}

const PART_COLOR: Record<ChargeEnergyBreakdownPart['key'], string> = {
  battery: 'var(--rm-chart-accent)',
  thermal: 'var(--rm-chart-rose)',
  vehicle: 'var(--rm-chart-violet)',
};

const PART_DESCRIPTION: Record<ChargeEnergyBreakdownPart['key'], string> = {
  battery: 'Stored in the battery',
  thermal: 'Battery and cabin heating',
  vehicle: 'Used by the vehicle while charging',
};

/**
 * Where the delivered energy went, as Rivian reports it. Shown only when
 * Rivian sent a split. One row per share: its name, a thin proportion bar,
 * and its amount and percentage right-aligned.
 */
export function ChargeEnergyBreakdownCard({ session }: { session: ChargeSession }) {
  const parts = energyBreakdown(session);
  const delivered = deliveredEnergy(session).kwh;
  if (parts.length === 0 || delivered == null || delivered <= 0) return null;
  const source = session.energy_source ? CHARGE_ENERGY_SOURCE_LABEL[session.energy_source] : null;
  return (
    <Card padding="sm">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h3 className="text-xs font-medium uppercase tracking-wider text-fg-secondary" title={source ?? undefined}>
          Energy breakdown
        </h3>
        <span className="text-xs text-fg-tertiary">{formatKwh(delivered)} delivered</span>
      </div>
      <ul className="flex flex-col gap-1.5" aria-label="Energy breakdown">
        {parts.map((part) => {
          const share = Math.min(100, Math.max(0, (part.kwh / delivered) * 100));
          return (
            <li
              key={part.key}
              className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[5rem_minmax(0,1fr)_9rem]"
              title={PART_DESCRIPTION[part.key]}
            >
              <span className="flex min-w-0 items-center gap-2 text-sm text-fg">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: PART_COLOR[part.key] }}
                />
                <span className="truncate">{part.label}</span>
              </span>
              <span className="h-1 overflow-hidden rounded-full bg-bg-elevated" aria-hidden="true">
                <span className="block h-full rounded-full" style={{ width: `${share}%`, backgroundColor: PART_COLOR[part.key] }} />
              </span>
              <span className="text-right font-mono text-sm tabular-nums text-fg">
                {formatKwh(part.kwh)}
                <span className="ml-2 inline-block w-9 text-right text-fg-tertiary">{formatPercent(share, 0)}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
