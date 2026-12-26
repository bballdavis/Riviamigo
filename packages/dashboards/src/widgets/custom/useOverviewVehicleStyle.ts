import { useEffect, useState } from 'react';
import { useUserPreferences } from '@riviamigo/hooks';
import type { OverviewVehicleStyle } from '@riviamigo/types';

/** How long the doors and tires may stay away for the saved style before showing in the default one. */
export const OVERVIEW_STYLE_WAIT_MS = 3_000;

/** Older servers do not send the field; they mean the chips. */
export function resolveOverviewVehicleStyle(value: unknown): OverviewVehicleStyle {
  return value === 'labels' ? 'labels' : 'chips';
}

/**
 * How the signed-in user wants the doors and tires shown on the Overview, or
 * null while that is loading for the first time, so one style never flashes
 * before the other.
 */
export function useOverviewVehicleStyle(): OverviewVehicleStyle | null {
  const { data, isLoading } = useUserPreferences();
  const waiting = data === undefined && isLoading;
  const [waitedOut, setWaitedOut] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setWaitedOut(true), OVERVIEW_STYLE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  return waiting && !waitedOut ? null : resolveOverviewVehicleStyle(data?.overview_vehicle_style);
}
