import React from 'react';

const PHONE_QUERY = '(max-width: 639px)';

function matchesPhone() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia(PHONE_QUERY).matches;
}

function remToPx(rem: number) {
  const root = typeof document !== 'undefined'
    ? Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
    : Number.NaN;
  return rem * (Number.isFinite(root) && root > 0 ? root : 16);
}

/**
 * Decides whether a table shows its card list instead of its columns.
 *
 * The cards take over whenever the element behind `ref` is narrower than
 * `minTableWidthRem`, the width the table needs to show its columns without
 * squeezing them or scrolling sideways. A dashboard cell or page section on
 * a foldable, a tablet or a narrow desktop window can be that narrow on a
 * viewport far wider than a phone. Until the element has a measured width
 * (its first render, or a test DOM without layout) the phone viewport
 * decides.
 *
 * Only the decision is kept in state, so resizing re-renders the table only
 * when it flips between cards and columns.
 *
 * `phone` reports the phone viewport on its own, for controls that only
 * phones drop.
 */
export function useTableFit<T extends HTMLElement = HTMLDivElement>(minTableWidthRem: number) {
  // A callback ref, so the measurement follows the element even when the
  // caller mounts it late or swaps it for another.
  const [element, setElement] = React.useState<T | null>(null);
  const ref = React.useCallback((node: T | null) => setElement(node), []);
  const [narrow, setNarrow] = React.useState<boolean | null>(null);
  const [phone, setPhone] = React.useState(matchesPhone);

  React.useLayoutEffect(() => {
    if (!element) {
      setNarrow(null);
      return undefined;
    }
    const update = () => {
      const width = element.getBoundingClientRect().width;
      setNarrow(width > 0 ? width < remToPx(minTableWidthRem) : null);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, minTableWidthRem]);

  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(PHONE_QUERY);
    setPhone(media.matches);
    const handler = (event: MediaQueryListEvent) => setPhone(event.matches);
    media.addEventListener('change', handler);
    return () => media.removeEventListener('change', handler);
  }, []);

  return { ref, showCards: narrow ?? phone, phone };
}
