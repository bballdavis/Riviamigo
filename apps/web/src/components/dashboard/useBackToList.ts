import * as React from 'react';
import { useNavigate } from '@tanstack/react-router';

/**
 * Leaves a trip or session for its list. When the list is where it was opened
 * from, this goes back to it as it was left; otherwise it opens a new one.
 */
export function useBackToList(list: 'trips' | 'charging') {
  const navigate = useNavigate();
  const leaving = React.useRef<unknown>(null);
  return () => {
    const { openedFrom, __TSR_key: entry } = (window.history.state ?? {}) as { openedFrom?: string; __TSR_key?: string };
    if (openedFrom === list) {
      // A double click would go back twice.
      if (entry && leaving.current === entry) return;
      leaving.current = entry;
      window.history.back();
    } else void navigate({ to: `/${list}` });
  };
}
