import React from 'react';
import type { ChargeSession } from '@riviamigo/types';
import { Card, CardContent, CardHeader, CardTitle } from '@riviamigo/ui/primitives';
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

/** The headline Delivered and Into Battery chips of a charging session. */
export function ChargeSessionEnergyChips({ session }: { session: ChargeSession | undefined }) {
  const active = session?.ended_at == null;
  const delivered = session ? deliveredEnergy(session) : null;
  const battery = session ? batteryEnergy(session) : null;
  const liveRange = session?.live_range_added_km ?? null;
  const rangeLine = liveRange != null
    ? `Range added: ${formatDistanceKm(liveRange)} · Live`
    : session?.range_added_km != null ? `Range added: ${formatDistanceKm(session.range_added_km)}` : undefined;
  const pending = session && active ? 'Pending' : '-';
  const efficiency = session?.charge_efficiency_pct;
  const batteryLine = battery?.estimated
    ? ESTIMATE_HINT
    : efficiency != null ? `Charge efficiency ${formatPercent(efficiency, 1)}` : undefined;
  return (
    <>
      <SensorChipSummary
        definitionId="charging_total_delivered"
        title="Delivered"
        value={delivered?.kwh != null ? formatKwh(delivered.kwh) : pending}
        secondary={rangeLine ?? (delivered?.live ? 'Live' : undefined)}
      />
      <SensorChipSummary
        definitionId="charging_total_into_battery"
        title="Into Battery"
        value={battery?.kwh != null ? formatEnergyFigure(battery, formatKwh) : pending}
        secondary={batteryLine}
      />
    </>
  );
}

const PART_COLOR: Record<ChargeEnergyBreakdownPart['key'], string> = {
  battery: 'var(--rm-series-01)',
  thermal: 'var(--rm-series-02)',
  vehicle: 'var(--rm-series-05)',
};

const PART_DESCRIPTION: Record<ChargeEnergyBreakdownPart['key'], string> = {
  battery: 'Stored in the battery',
  thermal: 'Battery and cabin heating',
  vehicle: 'Used by the vehicle while charging',
};

/**
 * Where the delivered energy went, as Rivian reports it: one row per share,
 * each with its amount, its share of the total and a proportion track.
 */
export function ChargeEnergyBreakdownCard({ session }: { session: ChargeSession }) {
  const parts = energyBreakdown(session);
  const delivered = deliveredEnergy(session).kwh;
  if (parts.length === 0 || delivered == null || delivered <= 0) return null;
  const source = session.energy_source ? CHARGE_ENERGY_SOURCE_LABEL[session.energy_source] : null;
  return (
    <Card>
      <CardHeader>
        <div className="min-w-0">
          <CardTitle>Energy breakdown</CardTitle>
          <p className="mt-1 text-sm text-fg-tertiary">
            {formatKwh(delivered)} delivered{source ? ` · ${source}` : ''}
          </p>
        </div>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-3" aria-label="Energy breakdown">
          {parts.map((part) => {
            const share = Math.min(100, Math.max(0, (part.kwh / delivered) * 100));
            return (
              <li key={part.key} className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: PART_COLOR[part.key] }}
                    />
                    <span className="text-sm font-medium text-fg">{part.label}</span>
                    <span className="hidden truncate text-xs text-fg-tertiary sm:inline">
                      {PART_DESCRIPTION[part.key]}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-sm text-fg">
                    {formatKwh(part.kwh)}
                    <span className="ml-2 text-fg-tertiary">{formatPercent(share, 0)}</span>
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-elevated ring-1 ring-inset ring-border" aria-hidden="true">
                  <div className="h-full rounded-full" style={{ width: `${share}%`, backgroundColor: PART_COLOR[part.key] }} />
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
