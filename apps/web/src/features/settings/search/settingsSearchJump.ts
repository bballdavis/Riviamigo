import type { SettingsSearchEntry } from './settingsSearchTypes';

/** Attribute section components put on a control so search can find it. */
export const ANCHOR_ATTRIBUTE = 'data-settings-anchor';
/** Marks the element search is pointing at; `index.css` draws the token-based ring. */
export const HIGHLIGHT_ATTRIBUTE = 'data-settings-highlight';
const SECTION_ROOT_SELECTOR = '[data-settings-section-root]';
const FOCUSABLE_SELECTOR = [
  'input:not([type="hidden"]):not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  'button:not(:disabled)',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export const HIGHLIGHT_MS = 2200;
const POLL_MS = 60;
/** How long to wait for a section to mount and its data to load before settling for a fallback. */
const SETTLE_MS = 2500;
/** Extra wait after activating a `reveal` control, before settling for a fallback. */
const REVEAL_SETTLE_MS = 900;

export interface JumpOutcome {
  /** The control itself was found and shown. */
  exact: boolean;
  element: HTMLElement | null;
}

function escapeAttribute(value: string): string {
  return value.replace(/["\\]/g, '\\$&');
}

/** Elements the page keeps in the DOM but does not show (Tailwind `hidden`, the `hidden` attribute). */
function isShown(element: Element): boolean {
  return !element.closest('[hidden], .hidden, [aria-hidden="true"]');
}

export function findAnchor(anchorId: string, root: ParentNode = document): HTMLElement | null {
  const matches = root.querySelectorAll<HTMLElement>(`[${ANCHOR_ATTRIBUTE}="${escapeAttribute(anchorId)}"]`);
  for (const element of matches) {
    if (isShown(element)) return element;
  }
  return null;
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function focusTarget(element: HTMLElement): HTMLElement {
  if (element.matches(FOCUSABLE_SELECTOR)) return element;
  const inner = Array.from(element.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).find(isShown);
  if (inner) return inner;
  if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
  return element;
}

let highlightTimer: number | undefined;
let highlighted: HTMLElement | null = null;

function clearHighlight() {
  window.clearTimeout(highlightTimer);
  highlighted?.removeAttribute(HIGHLIGHT_ATTRIBUTE);
  highlighted = null;
}

/** Ring `element` briefly. A new highlight replaces any earlier one. */
export function highlight(element: HTMLElement) {
  clearHighlight();
  element.setAttribute(HIGHLIGHT_ATTRIBUTE, '');
  highlighted = element;
  highlightTimer = window.setTimeout(clearHighlight, HIGHLIGHT_MS);
}

const RESCROLL_MS = 600;

/** Near the middle of the viewport, where the first scroll meant to put it. */
function isNearCenter(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  const middle = rect.top + rect.height / 2;
  return Math.abs(middle - window.innerHeight / 2) <= window.innerHeight / 4;
}

/** Scroll `element` into view (smoothly unless reduced motion is requested), focus it and ring it. */
export function revealElement(element: HTMLElement, options: { ring: boolean }) {
  const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
  element.scrollIntoView?.({ behavior, block: 'center' });
  // A section that just opened can still be loading, and content above the
  // control pushes it down mid-scroll. Once things settle, center it again
  // if it has drifted away from the middle.
  window.setTimeout(() => {
    if (!element.isConnected || isNearCenter(element)) return;
    element.scrollIntoView?.({ behavior, block: 'center' });
  }, RESCROLL_MS);
  const target = focusTarget(element);
  target.focus({ preventScroll: true });
  if (options.ring) highlight(element);
}

/**
 * Find the control for `entry` in the section that is now open, waiting for it
 * to mount and load. Clicks `entry.reveal` once when the control is missing.
 * Settles for the fallback anchor and then the section top. Returns a cancel function.
 */
export function locateEntry(entry: SettingsSearchEntry, onDone: (outcome: JumpOutcome) => void): () => void {
  const startedAt = Date.now();
  let revealedAt: number | null = null;
  let timer: number | undefined;
  let cancelled = false;

  const finish = (element: HTMLElement | null, exact: boolean) => {
    if (cancelled) return;
    cancelled = true;
    window.clearTimeout(timer);
    onDone({ exact, element });
  };

  const attempt = () => {
    if (cancelled) return;
    const found = findAnchor(entry.anchorId);
    if (found) {
      finish(found, true);
      return;
    }
    if (entry.reveal && revealedAt === null) {
      const trigger = findAnchor(entry.reveal);
      if (trigger) {
        trigger.click();
        revealedAt = Date.now();
      }
    }
    const deadline = revealedAt !== null ? Math.min(startedAt + SETTLE_MS, revealedAt + REVEAL_SETTLE_MS) : startedAt + SETTLE_MS;
    if (Date.now() >= deadline) {
      const fallback = entry.fallbackAnchorId ? findAnchor(entry.fallbackAnchorId) : null;
      finish(fallback ?? document.querySelector<HTMLElement>(SECTION_ROOT_SELECTOR), false);
      return;
    }
    timer = window.setTimeout(attempt, POLL_MS);
  };

  attempt();
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
  };
}
