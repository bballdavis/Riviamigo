import React from 'react';

const STORAGE_PREFIX = 'rm-parked-energy-open';

function storageKey(userId: string | null | undefined) {
  return `${STORAGE_PREFIX}:${userId ?? 'anonymous'}`;
}

function readPreference(userId: string | null | undefined): boolean | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = window.localStorage.getItem(storageKey(userId));
    return saved === null ? null : saved === 'true';
  } catch {
    return null;
  }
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
    try {
      window.localStorage.setItem(storageKey(userId), String(next));
    } catch {
      // Without storage the panel still opens and closes; it is just not remembered.
    }
  }, [userId]);

  return [open, updateOpen] as const;
}
