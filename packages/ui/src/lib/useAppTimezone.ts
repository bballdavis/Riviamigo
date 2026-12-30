import { useSyncExternalStore } from 'react';
import { APP_TIMEZONE_CHANGE_EVENT, getAppTimezone } from './dateTime';

function subscribeToTimezone(onChange: () => void) {
  window.addEventListener(APP_TIMEZONE_CHANGE_EVENT, onChange);
  return () => window.removeEventListener(APP_TIMEZONE_CHANGE_EVENT, onChange);
}

/**
 * The app timezone, which a new browser only learns once the server answers.
 * Anything that keeps a day or range worked out from it must follow this.
 */
export function useAppTimezone() {
  return useSyncExternalStore(subscribeToTimezone, getAppTimezone, () => 'UTC');
}
