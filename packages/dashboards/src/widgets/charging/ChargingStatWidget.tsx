import React from 'react';
import { AppIcon as Icon } from '../../icons/AppIcon';
import { useChargingSummary } from '@riviamigo/hooks';
import { Card } from '@riviamigo/ui/primitives';
import { cn, formatCurrency, formatKwh, formatNumber, formatPercent } from '@riviamigo/ui/lib/utils';
import { StatInfo, StatTitle } from '../sensor/StatInfo';
import { chargingReason, loadReason, loadStateOf } from '../sensor/missingValueReasons';
import { COUNT_MEANING } from '../sensor/sensorDefinitions';
import { registerWidget } from '../../registry';
import { readDecimals, withExactCycles, type CardDecimals } from '../decimals';
import type { WidgetCtx, WidgetInstance } from '../../registry';
import { useDashboardDataAvailable, useDashboardDataSelector } from '../../dashboardData';
import { ChargingDetails, type ChargingCardDetails, type ChargingCardKind } from './ChargingDetails';

interface ChargingSummarySnapshot {
  session_count: number;
  total_energy_kwh: number | null;
  total_cost_usd: number | null;
  home_kwh: number | null;
  away_kwh: number | null;
  unknown_location_kwh: number | null;
  ac_kwh: number | null;
  dc_kwh: number | null;
  charging_cycles: number | null;
  charging_cycles_exact?: number | null;
  charging_efficiency_pct: number | null;
  max_charge_rate_kw: number | null;
  max_charge_limit_pct: number | null;
}

interface ChargingStatDefinition {
  id: string;
  title: string;
  icon: string;
  accentBorder?: boolean;
  /** Its popup also shows the sessions behind the value. */
  details?: ChargingCardKind;
  /** What the value counts, said in its popup. */
  meaning?: string;
  getValue: (summary: ChargingSummarySnapshot, decimals?: CardDecimals) => string;
  getSecondary?: (summary: ChargingSummarySnapshot, decimals?: CardDecimals) => string | undefined;
}

function fmt(value: number | null | undefined, fn: (v: number) => string): string {
  return value == null ? '—' : fn(value);
}

function fmtKw(value: number | null | undefined, decimals: CardDecimals | undefined): string {
  return value == null ? '—' : `${formatNumber(value, decimals ?? 1)} kW`;
}

const CHARGING_STAT_DEFINITIONS: ChargingStatDefinition[] = [
  {
    id: 'sessions',
    title: 'Sessions',
    icon: 'lucide:calendar-days',
    meaning: COUNT_MEANING,
    getValue: (s) => formatNumber(s.session_count, 0),
  },
  {
    id: 'total_energy',
    title: 'Total Energy',
    icon: 'lucide:bolt',
    accentBorder: true,
    getValue: (s, decimals) => fmt(s.total_energy_kwh, (v) => formatKwh(v, decimals)),
  },
  {
    id: 'total_cost',
    title: 'Total Cost',
    icon: 'lucide:dollar-sign',
    getValue: (s, decimals) => fmt(s.total_cost_usd, (v) => formatCurrency(v, null, decimals)),
  },
  {
    id: 'avg_session',
    details: 'average',
    title: 'Avg / Session',
    icon: 'lucide:zap',
    getValue: (s, decimals) => {
      if (!s.session_count || s.total_energy_kwh == null) return '—';
      return formatKwh(s.total_energy_kwh / s.session_count, decimals);
    },
  },
  {
    id: 'charging_cycles',
    title: 'Charging Cycles',
    icon: 'lucide:refresh-ccw',
    getValue: (s, decimals) => fmt(s.charging_cycles, (v) => formatNumber(v, decimals ?? 0)),
  },
  {
    id: 'charge_efficiency',
    details: 'efficiency',
    title: 'Charge Efficiency',
    icon: 'lucide:activity',
    getValue: (s, decimals) => fmt(s.charging_efficiency_pct, (v) => formatPercent(v, decimals ?? 1)),
  },
  {
    id: 'max_charge_rate',
    details: 'rate',
    title: 'Max Charge Rate',
    icon: 'lucide:gauge',
    getValue: (s, decimals) => fmtKw(s.max_charge_rate_kw, decimals),
  },
  {
    id: 'max_charge_limit',
    details: 'limit',
    title: 'Max Charge Limit',
    icon: 'lucide:battery',
    getValue: (s, decimals) => fmt(s.max_charge_limit_pct, (v) => formatPercent(v, decimals ?? 0)),
  },
  {
    id: 'home_share',
    title: 'Home Charging',
    icon: 'lucide:home',
    getValue: (s, decimals) => {
      const knownEnergy = (s.home_kwh ?? 0) + (s.away_kwh ?? 0) + (s.unknown_location_kwh ?? 0);
      if (!knownEnergy) return '—';
      return formatPercent(((s.home_kwh ?? 0) / knownEnergy) * 100, decimals ?? 0);
    },
    getSecondary: (s, decimals) => {
      const kwh = (v: number) => formatKwh(v, decimals);
      return `Home ${fmt(s.home_kwh, kwh)} / Away ${fmt((s.away_kwh ?? 0) + (s.unknown_location_kwh ?? 0), kwh)}`;
    },
  },
  {
    id: 'dc_share',
    title: 'DC Fast Charging',
    icon: 'lucide:plug-zap',
    getValue: (s, decimals) => {
      const total = s.total_energy_kwh;
      if (!total) return '—';
      return formatPercent(((s.dc_kwh ?? 0) / total) * 100, decimals ?? 0);
    },
    getSecondary: (s, decimals) => {
      const kwh = (v: number) => formatKwh(v, decimals);
      return `AC ${fmt(s.ac_kwh, kwh)} / DC ${fmt(s.dc_kwh, kwh)}`;
    },
  },
];

const definitionById = new Map(CHARGING_STAT_DEFINITIONS.map((d) => [d.id, d]));

export function ChargingStatWidget({ instance, ctx }: { instance: WidgetInstance; ctx: WidgetCtx }) {
  const definition = definitionById.get(instance.definitionId);
  const dashboardDataAvailable = useDashboardDataAvailable();
  const dashboardSummary = useDashboardDataSelector((snapshot) => snapshot.chargingSummary);
  const dashboardRefreshing = useDashboardDataSelector((snapshot) => snapshot.isRefreshing) ?? false;
  const { data: fetchedSummary, isLoading: fetchedLoading } = useChargingSummary(
    dashboardDataAvailable ? null : ctx.vehicleId,
    ctx.from,
    ctx.to,
  );
  const summary = dashboardDataAvailable ? dashboardSummary : fetchedSummary;
  // Show the placeholder only until a summary exists. The shared dashboard
  // refresh flag also covers other widgets' background polls (vehicle status
  // every 30 seconds while the connection card is shown), which must not
  // blank values that are already on screen.
  const isLoading = dashboardDataAvailable ? dashboardRefreshing && !summary : fetchedLoading;
  const title = instance.title ?? definition?.title ?? instance.definitionId;
  const accentBorder = definition?.accentBorder ?? false;

  if (!definition) {
    return (
      <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-border text-xs text-fg-tertiary">
        Unknown stat: {instance.definitionId}
      </div>
    );
  }

  const snap = summary as ChargingSummarySnapshot | undefined;
  const decimals = readDecimals(instance.options);
  const figures = withExactCycles(snap, decimals);
  const value = isLoading ? '…' : (figures ? definition.getValue(figures, decimals) : '—');
  const secondary = !isLoading && figures ? definition.getSecondary?.(figures, decimals) : undefined;

  const load = loadStateOf(Boolean(snap), isLoading);
  const reason = value === '—' || isLoading ? (snap ? chargingReason(snap) : loadReason(load)) : null;

  const renderCard = (details?: ChargingCardDetails, onOpenChange?: (open: boolean) => void) => (
    <StatInfo
      title={title}
      icon={definition.icon}
      value={value}
      reason={reason}
      details={details ?? (definition.meaning ? { meaning: definition.meaning } : null)}
      onOpenChange={onOpenChange}
    >
      <Card
        padding="none"
        className={cn(
          'relative flex h-full min-h-[72px] flex-col overflow-hidden border p-3',
          accentBorder
            ? 'border-accent/60 shadow-[inset_0_0_0_1px_var(--rm-border-accent)]'
            : 'border-border',
        )}
        data-testid="charging-stat-chip"
      >
        <div className="flex items-start justify-between gap-3">
          <StatTitle>
            {title}
          </StatTitle>
          <Icon icon={definition.icon} className="h-4 w-4 shrink-0 text-accent" />
        </div>

        <div className="mt-1.5 flex items-baseline gap-1">
          <span
            className={cn(
              'font-mono text-2xl font-semibold tabular-nums tracking-tight',
              accentBorder ? 'text-accent' : 'text-fg',
            )}
          >
            {value}
          </span>
        </div>

        {secondary ? (
          <p className="mt-0.5 truncate text-xs text-fg-tertiary">{secondary}</p>
        ) : null}
      </Card>
    </StatInfo>
  );

  if (!definition.details) return renderCard();
  return (
    <ChargingDetails kind={definition.details} ctx={ctx} hasReason={reason !== null}>
      {renderCard}
    </ChargingDetails>
  );
}

for (const definition of CHARGING_STAT_DEFINITIONS) {
  registerWidget({
    componentType: 'charging',
    definitionId: definition.id,
    title: definition.title,
    defaultSize: { w: 3, h: 2 },
    minSize: { w: 2, h: 2 },
    dataRequirements: () => ({ chargingSummary: true }),
    // The session count is all the Sessions card shows.
    supportsDecimals: () => definition.id !== 'sessions',
    component: ChargingStatWidget,
  });
}
