import React from 'react';
import { AppIcon as Icon } from '../../icons/AppIcon';
import { useBatteryHealth, useCurrentVehicleStatus } from '@riviamigo/hooks';
import { Card } from '@riviamigo/ui/primitives';
import { cn, formatKwh, formatMiles, formatNumber, formatPercent } from '@riviamigo/ui/lib/utils';
import type { BatteryHealthSummary } from '@riviamigo/types';
import type { VehicleStatus } from '@riviamigo/types';
import { StatInfo, StatTitle } from '../sensor/StatInfo';
import { batteryHealthReason, loadReason, loadStateOf } from '../sensor/missingValueReasons';
import { COUNT_MEANING } from '../sensor/sensorDefinitions';
import { registerWidget } from '../../registry';
import { readDecimals, withExactCycles, type CardDecimals } from '../decimals';
import type { WidgetCtx, WidgetInstance } from '../../registry';

type StatCtx = { health: BatteryHealthSummary; status: VehicleStatus | null | undefined };

interface BatteryStatDefinition {
  id: string;
  title: string;
  icon: string;
  accentBorder?: boolean;
  labelSuffix?: string;
  /** The readings the value uses, so a missing one can be named. */
  needs?: string;
  /** What the value counts, said in its popup. */
  meaning?: string;
  getValue: (ctx: StatCtx, decimals?: CardDecimals) => string;
  getInlineSecondary?: (ctx: StatCtx, decimals?: CardDecimals) => string | undefined;
  getSecondary?: (ctx: StatCtx, decimals?: CardDecimals) => string | undefined;
}

function fmt(value: number | null | undefined, fn: (v: number) => string): string {
  return value == null ? '—' : fn(value);
}

const BATTERY_STAT_DEFINITIONS: BatteryStatDefinition[] = [
  {
    id: 'health_pct',
    needs: 'battery_health_pct',
    title: 'Battery Health',
    icon: 'lucide:shield-check',
    accentBorder: true,
    getValue: ({ health }, decimals) => fmt(health.battery_health_pct, (v) => formatPercent(v, decimals ?? 1)),
  },
  {
    id: 'estimated_degradation_pct',
    needs: 'estimated_degradation_pct',
    title: 'Estimated Degradation',
    icon: 'lucide:trending-down',
    getValue: ({ health }, decimals) => fmt(health.estimated_degradation_pct, (v) => formatPercent(v, decimals ?? 1)),
  },
  {
    id: 'usable_capacity',
    needs: 'usable_now_kwh',
    title: 'Capacity',
    icon: 'lucide:battery',
    labelSuffix: 'now/new',
    getValue: ({ health }, decimals) => fmt(health.usable_now_kwh, (v) => formatKwh(v, decimals)),
    getInlineSecondary: ({ health }, decimals) =>
      health.usable_new_kwh != null ? `/${formatKwh(health.usable_new_kwh, decimals)}` : undefined,
  },
  {
    id: 'max_range',
    needs: 'status.range_miles status.battery_level',
    title: 'Max Range',
    icon: 'lucide:route',
    labelSuffix: 'now/new',
    getValue: ({ status }, decimals) => {
      const range = status?.range_miles ?? null;
      const level = status?.battery_level ?? null;
      if (range == null || level == null || level <= 0) return '—';
      return formatMiles(range / level * 100, decimals);
    },
    getInlineSecondary: ({ health, status }, decimals) => {
      const range = status?.range_miles ?? null;
      const level = status?.battery_level ?? null;
      if (range == null || level == null || level <= 0) return undefined;
      const maxNow = range / level * 100;
      const healthPct = health.battery_health_pct;
      if (healthPct == null || healthPct <= 0) return undefined;
      return `/${formatMiles(maxNow / healthPct * 100, decimals)}`;
    },
  },
  {
    id: 'charge_count',
    title: 'Charges',
    icon: 'lucide:refresh-cw',
    meaning: COUNT_MEANING,
    getValue: ({ health }) => formatNumber(health.charge_count, 0),
    getSecondary: ({ health }, decimals) =>
      health.charging_cycles != null
        ? `${formatNumber(health.charging_cycles, decimals ?? 0)} cycles`
        : undefined,
  },
  {
    id: 'charging_cycles',
    title: 'Charging Cycles',
    icon: 'lucide:refresh-ccw',
    getValue: ({ health }, decimals) => {
      if (decimals && health.charging_cycles != null) return formatNumber(health.charging_cycles, decimals);
      const cycles = health.charging_cycles || health.charge_count;
      return formatNumber(cycles, 0);
    },
  },
  {
    id: 'energy_added',
    needs: 'total_energy_added_kwh',
    title: 'Energy Added',
    icon: 'lucide:bolt',
    getValue: ({ health }, decimals) => fmt(health.total_energy_added_kwh, (v) => formatKwh(v, decimals)),
  },
  {
    id: 'charge_efficiency',
    needs: 'charging_efficiency_pct',
    title: 'Charge Efficiency',
    icon: 'lucide:zap',
    getValue: ({ health }, decimals) => fmt(health.charging_efficiency_pct, (v) => formatPercent(v, decimals ?? 1)),
  },
];

const definitionById = new Map(BATTERY_STAT_DEFINITIONS.map((d) => [d.id, d]));

export function BatteryStatWidget({ instance, ctx }: { instance: WidgetInstance; ctx: WidgetCtx }) {
  const definition = definitionById.get(instance.definitionId);
  const { data: health, isLoading: healthLoading } = useBatteryHealth(ctx.vehicleId);
  const { data: status, isLoading: statusLoading } = useCurrentVehicleStatus(ctx.vehicleId);
  const isLoading = healthLoading || (definition?.id === 'max_range' && statusLoading);
  const title = instance.title ?? definition?.title ?? instance.definitionId;
  const accentBorder = definition?.accentBorder ?? false;

  if (!definition) {
    return (
      <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-border text-xs text-fg-tertiary">
        Unknown stat: {instance.definitionId}
      </div>
    );
  }

  const decimals = readDecimals(instance.options);
  const statCtx: StatCtx = { health: withExactCycles(health, decimals) ?? {} as BatteryHealthSummary, status };
  const value = isLoading ? '…' : (health ? definition.getValue(statCtx, decimals) : '—');
  const inlineSecondary = !isLoading && health ? definition.getInlineSecondary?.(statCtx, decimals) : undefined;
  const secondary = !isLoading && health ? definition.getSecondary?.(statCtx, decimals) : undefined;

  const reason = value === '—' || isLoading
    ? loadReason(loadStateOf(Boolean(health), isLoading)) ?? batteryHealthReason(definition.needs ?? '', statCtx.health, status)
    : null;

  return (
    <StatInfo
      title={title}
      icon={definition.icon}
      value={value}
      reason={reason}
      details={definition.meaning ? { meaning: definition.meaning } : null}
    >
      <Card
        padding="none"
        className={cn(
          'relative flex h-full min-h-[72px] flex-col overflow-hidden border p-3',
          accentBorder
            ? 'border-accent/60 shadow-[inset_0_0_0_1px_var(--rm-border-accent)]'
            : 'border-border',
        )}
        data-testid="battery-stat-chip"
      >
        <div className="flex items-start justify-between gap-3">
          <StatTitle>
            {title}
            {definition.labelSuffix ? (
              <span className="ml-1 text-[10px] font-normal normal-case tracking-normal">
                ({definition.labelSuffix})
              </span>
            ) : null}
          </StatTitle>
          <Icon icon={definition.icon} className="h-4 w-4 shrink-0 text-accent" />
        </div>

        <div className="mt-1.5 flex items-baseline gap-1.5">
          <span
            className={cn(
              'font-mono text-2xl font-semibold tabular-nums tracking-tight',
              accentBorder ? 'text-accent' : 'text-fg',
            )}
          >
            {value}
          </span>
          {inlineSecondary ? (
            <span className="font-mono text-sm tabular-nums text-fg-tertiary">
              {inlineSecondary}
            </span>
          ) : null}
        </div>

        {secondary ? (
          <p className="mt-0.5 truncate text-xs text-fg-tertiary">{secondary}</p>
        ) : null}
      </Card>
    </StatInfo>
  );
}

for (const definition of BATTERY_STAT_DEFINITIONS) {
  registerWidget({
    componentType: 'battery',
    definitionId: definition.id,
    title: definition.title,
    defaultSize: { w: 3, h: 2 },
    minSize: { w: 2, h: 2 },
    dataRequirements: () => ({
      batteryHealth: true,
      ...(definition.id === 'max_range' ? { status: true } : {}),
    }),
    supportsDecimals: () => true,
    component: BatteryStatWidget,
  });
}
