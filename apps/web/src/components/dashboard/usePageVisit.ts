import * as React from 'react';

const MAX_VISITS = 100;
const visits = new Map<string, string>();
const scrollPositions = new Map<string, number>();
let lastVisit = 0;

function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_VISITS) map.delete(map.keys().next().value!);
}

/** The browser history entry on screen, which going back returns to. */
function historyEntry(slug: string): string | null {
  const key = (window.history.state as { __TSR_key?: string } | null)?.__TSR_key;
  return key ? `${slug}:${key}` : null;
}

/**
 * Names this visit to a page. Going back gives the same name as before, and
 * opening the page anew another, so what is kept under it (`useVisitState`)
 * comes back only when the user does.
 */
export function usePageVisit(slug: string): string {
  const current = React.useRef<{ slug: string; id: string } | null>(null);
  if (current.current?.slug !== slug) {
    const entry = historyEntry(slug);
    current.current = { slug, id: (entry && visits.get(entry)) || `visit-${(lastVisit += 1)}` };
  }
  const { id } = current.current;
  // Every render: filtering by tag replaces the history entry under a page that stays.
  React.useEffect(() => {
    const entry = historyEntry(slug);
    if (entry) remember(visits, entry, id);
  });
  return id;
}

/** How long a page may take to grow back to its old height. */
const RESTORE_LIMIT_MS = 4000;

/** Puts a page back where it was scrolled to, once enough of it has loaded. */
export function usePageScroll(visitId: string) {
  React.useEffect(() => {
    const target = scrollPositions.get(visitId) ?? 0;
    let stopRestoring = () => {};
    if (target > 0) {
      const restore = () => {
        if (document.documentElement.scrollHeight - window.innerHeight < target) return;
        window.scrollTo(0, target);
      };
      // The router goes to the top of every page it shows, which can be after this.
      const undoRouterReset = () => {
        if (window.scrollY > 0) return;
        window.removeEventListener('scroll', undoRouterReset);
        restore();
      };
      const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(restore);
      const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
      const timer = window.setTimeout(() => stopRestoring(), RESTORE_LIMIT_MS);
      stopRestoring = () => {
        stopRestoring = () => {};
        observer?.disconnect();
        window.clearTimeout(timer);
        window.removeEventListener('scroll', undoRouterReset);
        for (const input of inputs) window.removeEventListener(input, stop);
      };
      const stop = () => stopRestoring();
      // Whoever starts scrolling is already where they want to be.
      for (const input of inputs) window.addEventListener(input, stop, { passive: true });
      window.addEventListener('scroll', undoRouterReset, { passive: true });
      observer?.observe(document.body);
      restore();
    }
    const save = () => remember(scrollPositions, visitId, window.scrollY);
    // Not on scroll: a page that is still loading, or already leaving, scrolls by itself.
    const inputs = ['click', 'keydown'] as const;
    for (const input of inputs) window.addEventListener(input, save, { capture: true });
    return () => {
      stopRestoring();
      for (const input of inputs) window.removeEventListener(input, save, { capture: true });
    };
  }, [visitId]);
}
