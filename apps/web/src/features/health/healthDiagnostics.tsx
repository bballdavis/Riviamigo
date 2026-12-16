import React from 'react';
import { Activity, AlertTriangle, Bell, Droplets, Plug, Shield, Snowflake, Wrench } from 'lucide-react';
import { resolveGearGuardCableCapability, type VehicleStatus } from '@riviamigo/types';
import type { BadgeProps } from '@riviamigo/ui/primitives';
import { presentVehicleStatusDefinition, type StatusTone } from '@riviamigo/ui/lib/vehicleStatus';
import { diagnosticGuidance, type DiagnosticKey } from './healthDiagnosticGuide';
import type { HealthInfo } from './HealthInfoCard';

type BadgeVariant = NonNullable<BadgeProps['variant']>;

export type DiagnosticState = {
  label: string;
  variant: BadgeVariant;
  isMissing?: boolean;
  /** The row doesn't apply to this model: shown greyed out and left out of the overall badge. */
  notApplicable?: boolean;
  tooltip?: string | null;
  lastUpdatedLabel?: string | null;
};

export type DiagnosticRowSummary = {
  key: DiagnosticKey;
  label: string;
  icon: React.ReactNode;
  /** What the row reports, for a label that doesn't say it on its own. */
  hint?: string;
  state: DiagnosticState;
};

export type DiagnosticsOverall = DiagnosticState & {
  /** The rows behind a Check or Attention badge, as "Label: value". */
  causes: string[];
};

const GEAR_GUARD_CABLE_HINT =
  'Lock state of the Gear Guard cable in the truck bed. Not related to the alarm or the Gear Guard cameras.';

export function summarizeDiagnostics(
  status: VehicleStatus | null | undefined,
  model: string | null | undefined
): { rows: DiagnosticRowSummary[]; overall: DiagnosticsOverall } {
  const hasGearGuardCable = resolveGearGuardCableCapability(model);
  const rows: DiagnosticRowSummary[] = [
    {
      key: 'brake_fluid',
      label: 'Brake Fluid',
      icon: <Droplets className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('brake_fluid_warning', status)),
    },
    {
      key: 'wiper_fluid',
      label: 'Wiper Fluid',
      icon: <Droplets className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('wiper_fluid_warning', status)),
    },
    {
      key: 'service_mode',
      label: 'Service Mode',
      icon: <Wrench className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('service_mode', status)),
    },
    {
      key: 'alarm',
      label: 'Alarm',
      icon: <Bell className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('alarm_status', status)),
    },
    {
      key: 'gear_guard_cable',
      label: 'Gear Guard Cable',
      icon: <Shield className="h-4 w-4" />,
      hint:
        hasGearGuardCable === false
          ? `${GEAR_GUARD_CABLE_HINT} This vehicle has no cable port.`
          : GEAR_GUARD_CABLE_HINT,
      state:
        hasGearGuardCable === false
          ? {
              label: 'N/A',
              variant: 'default',
              notApplicable: true,
              tooltip: 'Not applicable: this vehicle has no Gear Guard cable port.',
              lastUpdatedLabel: 'No cable port on this model',
            }
          : asDiagnosticState(presentVehicleStatusDefinition('gear_guard_locked', status)),
    },
    {
      key: 'charge_port',
      label: 'Charge Port',
      icon: <Plug className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('charge_port_open', status)),
    },
    {
      key: 'charger_derate',
      label: 'Charger Derate',
      icon: <AlertTriangle className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('charger_derate_active', status)),
    },
    {
      key: 'defrost',
      label: 'Defrost',
      icon: <Snowflake className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('defrost_active', status)),
    },
    {
      key: 'cabin_precondition',
      label: 'Cabin Precondition',
      icon: <Activity className="h-4 w-4" />,
      state: asDiagnosticState(presentVehicleStatusDefinition('cabin_precon', status)),
    },
  ];

  const applicable = rows.filter((row) => !row.state.notApplicable);
  const known = applicable.filter((row) => !row.state.isMissing);
  const states = (known.length > 0 ? known : applicable).map((row) => row.state);
  const causesFor = (variant: BadgeVariant) =>
    known.filter((row) => row.state.variant === variant).map((row) => `${row.label}: ${row.state.label}`);

  const overall: DiagnosticsOverall =
    known.length === 0
      ? { label: 'Unavailable', variant: 'info', causes: [] }
      : states.some((state) => state.variant === 'danger')
        ? { label: 'Attention', variant: 'danger', causes: [...causesFor('danger'), ...causesFor('warning')] }
        : states.some((state) => state.variant === 'warning')
          ? { label: 'Check', variant: 'warning', causes: causesFor('warning') }
          : states.some((state) => state.variant === 'info')
            ? { label: 'Active', variant: 'info', causes: [] }
            : states.some((state) => state.variant === 'success')
              ? { label: 'All clear', variant: 'success', causes: [] }
              : { label: 'Unavailable', variant: 'info', causes: [] };

  return { rows, overall };
}

function asDiagnosticState(presented: ReturnType<typeof presentVehicleStatusDefinition>): DiagnosticState {
  return {
    label: presented.renderUnavailableChip ? 'Unavailable' : presented.label,
    variant: asBadgeVariant(presented.renderUnavailableChip ? 'info' : presented.variant),
    isMissing: presented.renderUnavailableChip,
    tooltip: presented.tooltip,
    lastUpdatedLabel: presented.lastUpdatedLabel,
  };
}

function asBadgeVariant(tone: StatusTone): BadgeVariant {
  if (tone === 'danger') return 'danger';
  if (tone === 'warning') return 'warning';
  if (tone === 'success') return 'success';
  if (tone === 'info') return 'info';
  return 'default';
}

/** The rich explanation behind one Diagnostics row: meaning, reading, why, and what to do. */
export function diagnosticInfo(row: DiagnosticRowSummary): HealthInfo {
  const { state } = row;
  const flagged = !state.isMissing && (state.variant === 'warning' || state.variant === 'danger');
  const guidance = diagnosticGuidance(row.key, state.isMissing || state.notApplicable ? 'default' : state.variant);
  const meaning = row.hint ?? guidance.meaning;
  return {
    title: row.label,
    icon: row.icon,
    state: { label: state.label, variant: state.variant },
    meaning: !flagged && guidance.now ? `${meaning} ${guidance.now}` : meaning,
    reasons: state.isMissing
      ? [state.tooltip?.trim() || 'Rivian has not reported this reading yet.']
      : flagged && guidance.now
        ? [guidance.now]
        : [],
    actions: guidance.actions,
    updated: state.notApplicable ? null : state.lastUpdatedLabel ?? null,
  };
}
