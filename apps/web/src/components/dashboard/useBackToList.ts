import { useNavigate } from '@tanstack/react-router';

/**
 * Leaves a trip or session for its list. When the list is where it was opened
 * from, this goes back to it as it was left; otherwise it opens a new one.
 */
export function useBackToList(list: 'trips' | 'charging') {
  const navigate = useNavigate();
  return () => {
    const { openedFrom } = (window.history.state ?? {}) as { openedFrom?: string };
    if (openedFrom === list) window.history.back();
    else void navigate({ to: `/${list}` });
  };
}
