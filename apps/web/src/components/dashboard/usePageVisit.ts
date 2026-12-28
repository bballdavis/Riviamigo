import * as React from 'react';

const MAX_VISITS = 100;
const visits = new Map<string, string>();
const scrollPositions = new Map<string, number>();
let lastVisit = 0;

// The next account to sign in starts with nothing.
if (typeof window !== 'undefined') {
  window.addEventListener('riviamigo:session-cleared', () => {
    visits.clear();
    scrollPositions.clear();
  });
}

function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_VISITS) map.delete(map.keys().next().value!);
}

function isEditing() {
  return new URLSearchParams(window.location.search).has('edit');
}

/** The browser history entry on screen, which going back returns to. */
function historyEntry(slug: string) {
  const state = window.history.state as { __TSR_key?: string; __TSR_index?: number } | null;
  const search = new URLSearchParams(window.location.search);
  search.delete('edit');
  return {
    /** The page without edit mode, which has an entry of its own on a custom dashboard. */
    page: `${window.location.pathname}?${search}`,
    name: state?.__TSR_key ? `${slug}:${state.__TSR_key}` : null,
    index: state?.__TSR_index,
    editing: isEditing(),
    path: window.location.pathname,
  };
}

/**
 * Names this visit to a page. Going back gives the same name as before, and
 * opening the page anew another, so what is kept under it (`useVisitState`)
 * comes back only when the user does.
 */
export function usePageVisit(slug: string): string {
  const current = React.useRef<{ slug: string; id: string; entry: ReturnType<typeof historyEntry> } | null>(null);
  const entry = historyEntry(slug);
  const shown = current.current;
  if (shown?.slug !== slug) {
    current.current = { slug, id: (entry.name && visits.get(entry.name)) || newVisit(), entry };
  } else if (entry.name !== shown.entry.name && entry.path === shown.entry.path) {
    // Another entry for this same page. Filtering by tag replaces the entry, and
    // edit mode adds one; both are still the same visit. (Another path is a page
    // about to take over.)
    const same = entry.index === shown.entry.index || (entry.page === shown.entry.page && entry.editing !== shown.entry.editing);
    current.current = { slug, id: (entry.name && visits.get(entry.name)) || (same ? shown.id : newVisit()), entry };
  }
  const { id, entry: { name } } = current.current!;
  React.useEffect(() => {
    if (name) remember(visits, name, id);
  }, [name, id]);
  return id;
}

function newVisit() {
  return `visit-${(lastVisit += 1)}`;
}

/** How long a page may take to grow back to its old height. */
const RESTORE_LIMIT_MS = 4000;

/** Where the page is scrolled to, also while a full-screen chart holds the page still. */
function scrolledTo() {
  const { position, top } = document.body.style;
  return position === 'fixed' ? -Number.parseFloat(top) || 0 : window.scrollY;
}

/** Puts a page back where it was scrolled to, going further down as it loads. */
export function usePageScroll(visitId: string) {
  React.useEffect(() => {
    const target = scrollPositions.get(visitId) ?? 0;
    let stopRestoring = () => {};
    if (target > 0) {
      const restore = () => {
        // As far as there is for now: a table loads only once it is near the screen.
        window.scrollTo(0, Math.min(target, document.documentElement.scrollHeight - window.innerHeight));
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
    const save = () => remember(scrollPositions, visitId, scrolledTo());
    // Not on scroll: a page that is still loading, or already leaving, scrolls by itself.
    const inputs = ['click', 'keydown'] as const;
    for (const input of inputs) window.addEventListener(input, save, { capture: true });
    return () => {
      stopRestoring();
      for (const input of inputs) window.removeEventListener(input, save, { capture: true });
    };
  }, [visitId]);
}
