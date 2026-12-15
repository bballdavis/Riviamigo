import React from 'react';

const STORAGE_PREFIX = 'rm-show-help-links';
const CHANGE_EVENT = 'rm-help-links-preference-change';

function storageKey(userId: string | null | undefined) {
  return `${STORAGE_PREFIX}:${userId ?? 'anonymous'}`;
}

function readPreference(userId: string | null | undefined) {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(storageKey(userId)) === 'true';
}

/**
 * Whether to show the "Help with this page" footer. Off by default and kept in
 * this browser, per user, like the dashboard edit-button preference.
 */
export function useHelpLinksPreference(userId: string | null | undefined) {
  const [showHelpLinks, setShowHelpLinks] = React.useState(() => readPreference(userId));

  React.useEffect(() => {
    setShowHelpLinks(readPreference(userId));
  }, [userId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleChange = () => setShowHelpLinks(readPreference(userId));
    window.addEventListener('storage', handleChange);
    window.addEventListener(CHANGE_EVENT, handleChange);
    return () => {
      window.removeEventListener('storage', handleChange);
      window.removeEventListener(CHANGE_EVENT, handleChange);
    };
  }, [userId]);

  const updateShowHelpLinks = React.useCallback((next: boolean) => {
    setShowHelpLinks(next);
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(storageKey(userId), String(next));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, [userId]);

  return [showHelpLinks, updateShowHelpLinks] as const;
}
