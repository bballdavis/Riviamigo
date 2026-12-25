import React from 'react';
import { ShieldAlert, Droplets, Wrench, Flame, ZapOff, Bell, CheckCircle2, CircleDashed } from 'lucide-react';
import { Skeleton } from '@riviamigo/ui/primitives';
import { useCurrentVehicleStatus, useVehicles } from '@riviamigo/hooks';
import { isThermalEventActive } from '@riviamigo/ui/lib/vehicleStatus';
import { isTireStatusFlagged, normalizeTireWheels, summarizeTireHealth } from '@riviamigo/ui/lib/vehicleTires';
import type { VehicleStatus } from '@riviamigo/types';
import { registerWidget } from '../../registry';
import type { WidgetCtx, WidgetInstance } from '../../registry';

// ── Warning definitions ───────────────────────────────────────────────────────

interface Warning {
  key: string;
  label: string;
  /** Its name in the list of what was checked. */
  checked: string;
  icon: React.ReactNode;
  severity: 'error' | 'warn' | 'info';
  /** Null when the vehicle has not reported it. */
  active: (status: VehicleStatus, targetPsi: number | null | undefined) => boolean | null;
}

const flag = (field: keyof VehicleStatus): Warning['active'] => (status) => {
  const value = status[field];
  return typeof value === 'boolean' ? value : null;
};

const WARNINGS: Warning[] = [
  { key: 'brake_fluid', label: 'Brake Fluid Low', checked: 'brake fluid', icon: <Droplets className="h-3.5 w-3.5" />, severity: 'error', active: flag('brake_fluid_low') },
  { key: 'wiper_fluid', label: 'Wiper Fluid Low', checked: 'wiper fluid', icon: <Droplets className="h-3.5 w-3.5" />, severity: 'warn', active: flag('wiper_fluid_low') },
  { key: 'alarm', label: 'Alarm Active', checked: 'alarm', icon: <Bell className="h-3.5 w-3.5" />, severity: 'error', active: flag('alarm_active') },
  { key: 'charger_derate', label: 'Charger Derate', checked: 'charger derate', icon: <ZapOff className="h-3.5 w-3.5" />, severity: 'warn', active: flag('charger_derate_active') },
  { key: 'hv_thermal', label: 'HV Thermal Event', checked: 'battery thermal', icon: <Flame className="h-3.5 w-3.5" />, severity: 'error', active: (status) => isThermalEventActive(status.hv_thermal_event) },
  { key: 'service_mode', label: 'Service Mode', checked: 'service mode', icon: <Wrench className="h-3.5 w-3.5" />, severity: 'info', active: flag('service_mode') },
  { key: 'tire_pressure', label: 'Tire Pressure', checked: 'tires', icon: <ShieldAlert className="h-3.5 w-3.5" />, severity: 'warn', active: tiresNeedAttention },
];

/** Judged as on the Health page, against the vehicle's target, and by Rivian's own status word. */
function tiresNeedAttention(status: VehicleStatus, targetPsi: number | null | undefined): boolean | null {
  const { tone, tones, hasInvalidSensor } = summarizeTireHealth(normalizeTireWheels(status, null), targetPsi);
  const word = status.tire_pressure_status;
  if (tone === 'warning' || tone === 'danger' || isTireStatusFlagged(word)) return true;
  // One good tire says nothing about the other three.
  const allGood = !hasInvalidSensor && tones.every((each) => each === 'success');
  return allGood || /^(ok|normal|none)$/i.test(word ?? '') ? false : null;
}

const SEVERITY_COLORS: Record<Warning['severity'], string> = {
  error: 'bg-status-danger/10 text-status-danger border-status-danger/20',
  warn:  'bg-status-warning/10 text-status-warning border-status-warning/20',
  info:  'bg-status-info/10 text-status-info border-status-info/20',
};

// ── Component ─────────────────────────────────────────────────────────────────

function ActiveWarningsWidget({
  instance: _instance,
  ctx,
}: {
  instance: WidgetInstance;
  ctx: WidgetCtx;
}) {
  const vehicleId = ctx.vehicleId ?? null;
  const { data: status, isFetching } = useCurrentVehicleStatus(vehicleId);

  const { data: vehicles } = useVehicles();
  const targetPsi = vehicles?.find((vehicle) => vehicle.id === vehicleId)?.target_tire_pressure_psi;

  // "All clear" needs a reading behind every signal. With some missing, the
  // card says what was checked instead.
  const known = status ? WARNINGS.filter((warning) => warning.active(status, targetPsi) !== null) : [];
  const activeWarnings = status ? known.filter((warning) => warning.active(status, targetPsi)) : [];

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      {/* Header */}
      <div className="flex items-center gap-2">
        <ShieldAlert className={`h-4 w-4 ${activeWarnings.length > 0 ? 'text-status-danger' : 'text-fg-tertiary'}`} />
        <span className="text-sm font-medium text-fg">Warnings</span>
        {activeWarnings.length > 0 && (
          <span className="rounded-full bg-status-danger/15 px-2 py-0.5 text-xs font-medium text-status-danger">
            {activeWarnings.length}
          </span>
        )}
      </div>

      {/* Content */}
      {!status && isFetching ? (
        <div className="grid gap-2" role="status" aria-label="Loading warnings">
          <Skeleton className="h-9 rounded-xl" />
          <Skeleton className="h-9 rounded-xl" />
        </div>
      ) : known.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
          <CircleDashed className="h-7 w-7 text-fg-tertiary" aria-hidden="true" />
          <p className="text-sm font-medium text-fg-secondary">Unknown</p>
          <p className="text-xs text-fg-tertiary">
            {status ? 'The vehicle has not reported any warning signals.' : "The vehicle's status hasn't loaded."}
          </p>
        </div>
      ) : activeWarnings.length === 0 && known.length < WARNINGS.length ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
          <CircleDashed className="h-7 w-7 text-fg-tertiary" aria-hidden="true" />
          <p className="text-sm font-medium text-fg-secondary">No warnings in {known.length} of {WARNINGS.length} checks</p>
          <p className="text-xs text-fg-tertiary">Checked: {known.map((warning) => warning.checked).join(', ')}.</p>
        </div>
      ) : activeWarnings.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
          <CheckCircle2 className="h-7 w-7 text-status-positive" />
          <p className="text-sm font-medium text-status-positive">All clear</p>
          <p className="text-xs text-fg-tertiary">No active warnings</p>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {activeWarnings.map((w) => (
            <div
              key={w.key}
              className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 text-sm ${SEVERITY_COLORS[w.severity]}`}
            >
              <span className="shrink-0">{w.icon}</span>
              <span className="font-medium">{w.label}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Registry ──────────────────────────────────────────────────────────────────

registerWidget({
  componentType: 'custom',
  definitionId: 'overview.warnings',
  title: 'Active Warnings',
  defaultSize: { w: 4, h: 4 },
  minSize: { w: 3, h: 3 },
  defaultOptions: {},
  dataRequirements: () => ({ status: true }),
  component: ActiveWarningsWidget,
});
