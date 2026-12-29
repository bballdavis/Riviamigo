import React from 'react';

const STORAGE_PREFIX = 'rm-parked-energy-open';

function storageKey(userId: string | null | undefined) {
  return `${STORAGE_PREFIX}:${userId ?? 'anonymous'}`;
}

function readPreference(userId: string | null | undefined): boolean | null {
  if (typeof window === 'undefined') return null;
  const saved = window.localStorage.getItem(storageKey(userId));
  return saved === null ? null : saved === 'true';
}

/**
 * Whether the viewer last left the Parked Energy panel open or closed; null
 * until they have done either. Kept in this browser, per user, like the
 * dashboard edit-button preference.
 */
export function useParkedEnergyOpenPreference(userId: string | null | undefined) {
  const [open, setOpen] = React.useState(() => readPreference(userId));

  React.useEffect(() => {
    setOpen(readPreference(userId));
  }, [userId]);

  const updateOpen = React.useCallback((next: boolean) => {
    setOpen(next);
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(storageKey(userId), String(next));
  }, [userId]);

  return [open, updateOpen] as const;
}
