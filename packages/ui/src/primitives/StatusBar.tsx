import * as React from 'react';
import {
  BatteryCharging,
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  BatteryWarning,
  CirclePause,
  Loader2,
  TriangleAlert,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { cn, formatMiles } from '../lib/utils';

export type VehicleOnlineState = 'online' | 'offline' | 'connecting' | 'unhealthy' | 'paused' | 'error';

const ONLINE_STATE_LABELS: Record<VehicleOnlineState, string> = {
  online: 'Online',
  connecting: 'Reconnecting...',
  unhealthy: 'Feed unhealthy',
  // Collection was paused on purpose, so it reads as neutral rather than a fault.
  paused: 'Paused',
  error: 'Connection failed',
  offline: 'Offline',
};

const ONLINE_STATE_TONES: Record<VehicleOnlineState, string> = {
  online: 'text-status-positive',
  connecting: 'text-accent',
  unhealthy: 'text-status-danger',
  paused: 'text-fg-secondary',
  error: 'text-status-danger',
  offline: 'text-fg-tertiary',
};

export function getVehicleOnlineStateLabel(onlineState: VehicleOnlineState) {
  return ONLINE_STATE_LABELS[onlineState];
}

/** The status glyph shared by every place that shows the vehicle's connection. */
export function VehicleOnlineStateIcon({
  onlineState,
  className,
}: {
  onlineState: VehicleOnlineState;
  className?: string | undefined;
}) {
  const iconClassName = cn('shrink-0', ONLINE_STATE_TONES[onlineState], className);
  switch (onlineState) {
    case 'connecting':
      return <Loader2 aria-hidden="true" className={cn(iconClassName, 'animate-spin')} />;
    case 'online':
      return <Wifi aria-hidden="true" className={iconClassName} />;
    case 'unhealthy':
      return <TriangleAlert aria-hidden="true" className={iconClassName} />;
    case 'paused':
      return <CirclePause aria-hidden="true" className={iconClassName} />;
    default:
      return <WifiOff aria-hidden="true" className={iconClassName} />;
  }
}

export interface StatusBarProps {
  vehicleName?: string | undefined;
  onlineState: VehicleOnlineState;
  socPercent?: number | undefined;
  isCharging?: boolean | undefined;
  rangeEstimateMi?: number | undefined;
  compact?: boolean | undefined;
  size?: 'default' | 'menu' | undefined;
  className?: string | undefined;
}

/** Lucide offers three fill levels, so charge is bucketed into thirds plus a critical warning. */
export function getBatteryIcon(socPercent: number) {
  if (socPercent > 66) return { Component: BatteryFull, variant: 'full' };
  if (socPercent > 33) return { Component: BatteryMedium, variant: 'medium' };
  if (socPercent > 10) return { Component: BatteryLow, variant: 'low' };
  return { Component: BatteryWarning, variant: 'critical' };
}

export function StatusBar({
  vehicleName,
  onlineState,
  socPercent,
  isCharging,
  rangeEstimateMi,
  compact = false,
  size = 'default',
  className,
}: StatusBarProps) {
  const batteryIcon =
    socPercent !== undefined
      ? isCharging
        ? { Component: BatteryCharging, variant: 'charging' }
        : getBatteryIcon(socPercent)
      : undefined;
  const statusLabel = getVehicleOnlineStateLabel(onlineState);

  const showBattery = socPercent !== undefined && onlineState === 'online';
  const shouldCenterConnection = compact && !showBattery;

  return (
    <div
      className={cn(
        'w-full flex items-center gap-3 px-3 py-2 rounded-lg',
        compact && 'justify-between px-2',
        shouldCenterConnection && 'justify-center',
        className
      )}
    >
      <div
        className={cn('flex items-center gap-1.5', compact && 'gap-0')}
        title={`Vehicle status: ${statusLabel}`}
        aria-label={`Vehicle status: ${statusLabel}`}
      >
        <VehicleOnlineStateIcon onlineState={onlineState} className={size === 'menu' ? 'h-5 w-5' : 'h-4 w-4'} />
        {!compact && (
          <span className={cn('text-sm font-medium', ONLINE_STATE_TONES[onlineState])}>{statusLabel}</span>
        )}
      </div>

      {!compact && vehicleName && (
        <span className="text-sm font-medium text-fg-tertiary truncate max-w-[120px]">{vehicleName}</span>
      )}

      {showBattery && (
        <div
          className={cn('flex items-center gap-1 ml-auto', compact && 'gap-0')}
          title={`Battery status: ${Math.round(socPercent)}%`}
          aria-label={`Battery status: ${Math.round(socPercent)}%`}
        >
          {batteryIcon && (
            <batteryIcon.Component
              className={cn(
                size === 'menu' ? 'h-6 w-6' : 'h-5 w-5',
                'relative top-px',
                'shrink-0',
                isCharging
                  ? 'text-accent'
                  : socPercent > 50
                    ? 'text-status-positive'
                    : socPercent > 20
                      ? 'text-status-warning'
                      : 'text-status-danger'
              )}
              data-battery-icon={`battery-${batteryIcon.variant}`}
            />
          )}
          {!compact && (
            <span className="text-sm font-medium tabular-nums">
              <span className="text-fg">{Math.round(socPercent)}%</span>
              {rangeEstimateMi !== undefined && (
                <span className="text-fg-tertiary">({formatMiles(rangeEstimateMi).replace(' ', '')})</span>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
