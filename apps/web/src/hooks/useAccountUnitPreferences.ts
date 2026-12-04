import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, queryKeys, useAuth, useAuthReady } from '@riviamigo/hooks';
import type { UnitPreferences } from '@riviamigo/types';
import { getUnitPreferences, setUnitPreferences, setUnitSystem } from '@riviamigo/ui/lib/utils';

/** Which account the device's copy of the unit preferences belongs to. */
export const UNIT_PREFERENCES_OWNER_KEY = 'rm-unit-preferences-owner';

function readOwner(): string | null {
  try {
    return window.localStorage.getItem(UNIT_PREFERENCES_OWNER_KEY);
  } catch {
    return null;
  }
}

function writeOwner(userId: string | null) {
  try {
    if (userId) window.localStorage.setItem(UNIT_PREFERENCES_OWNER_KEY, userId);
    else window.localStorage.removeItem(UNIT_PREFERENCES_OWNER_KEY);
  } catch {
    // Storage unavailable: units still apply for this page load.
  }
}

function sameUnits(left: UnitPreferences, right: UnitPreferences) {
  return (Object.keys(left) as Array<keyof UnitPreferences>).every((key) => left[key] === right[key]);
}

/**
 * Unit preferences belong to the account, not the device. Formatters read a
 * device copy (`rm-unit-preferences`), so this keeps that copy in step with the
 * signed-in account (or the saved account while browsing offline):
 *
 * - On every device, the account's saved units load at sign-in, not only when
 *   Settings opens.
 * - When the account changes, the previous account's units are dropped at once
 *   (back to the defaults) until this account's units arrive, from its
 *   per-account offline cache or the server.
 * - The efficiency display is the exception: the page toggle saves it on this
 *   device only, so the account's value applies only when the device first takes
 *   this account's units.
 */
export function useAccountUnitPreferences() {
  const authReady = useAuthReady();
  const accessToken = useAuth((state) => state.accessToken);
  const userId = useAuth((state) => state.userId);
  const offlineUserId = useAuth((state) => state.offlineUserId);
  const accountId = userId ?? offlineUserId ?? null;

  const preferences = useQuery({
    queryKey: queryKeys.unitPreferences.current,
    queryFn: () => api.getUnitPreferences(),
    enabled: authReady && !!accessToken,
  });

  // A layout effect, so the previous account's units are never painted for this one.
  React.useLayoutEffect(() => {
    if (!accountId || readOwner() === accountId) return;
    writeOwner(null);
    setUnitSystem('imperial');
  }, [accountId]);

  React.useEffect(() => {
    const units = preferences.data?.units;
    if (!units || !accountId) return;
    const current = getUnitPreferences();
    // The efficiency toggle on pages saves only on this device, and outside Custom
    // mode the server always reports distance per energy. Once this device holds
    // this account's units, keep the device's efficiency choice.
    const next = readOwner() === accountId ? { ...units, efficiency_display: current.efficiency_display } : units;
    // Only announce a real change: each announcement re-renders every unit-aware surface.
    if (!sameUnits(next, current)) setUnitPreferences(next);
    writeOwner(accountId);
    // The query cache is cleared and re-hydrated per account on a switch, so new
    // data always belongs to the current account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferences.data]);
}
