/** The sums behind `ReorderableList`'s dragging, for rows of any height. */

/** A row's place, measured from the list's top. */
export interface Slot {
  top: number;
  height: number;
}

/** How far the row from `from` moves to sit at `to`. */
export function slotOffset(slots: Slot[], from: number, to: number): number {
  const moved = slots[from];
  const target = slots[to];
  if (!moved || !target) return 0;
  return to > from ? target.top + target.height - moved.top - moved.height : target.top - moved.top;
}

/** Where a row dragged by `offset` would drop: past each row whose middle its leading edge has crossed. */
export function targetIndex(slots: Slot[], from: number, offset: number): number {
  const moved = slots[from];
  if (!moved) return from;
  const top = moved.top + offset;
  const middle = (slot: Slot) => slot.top + slot.height / 2;
  let to = from;
  slots.forEach((slot, index) => {
    if (index > from && top + moved.height > middle(slot)) to = Math.max(to, index);
    if (index < from && top < middle(slot)) to = Math.min(to, index);
  });
  return to;
}

/** The position a row that is not being dragged is drawn at. */
export function shiftedPosition(from: number, to: number, index: number): number {
  if (index > from && index <= to) return index - 1;
  if (index < from && index >= to) return index + 1;
  return index;
}

/** How far a row that is not being dragged slides out of the way. */
export function rowShift(slots: Slot[], from: number, to: number, index: number): number {
  return (shiftedPosition(from, to, index) - index) * (slots[from]?.height ?? 0);
}

/** The element whose scrolling moves `element`: a scrolling ancestor, else the page. */
export function findScroller(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) return node;
  }
  return (document.scrollingElement ?? document.documentElement) as HTMLElement;
}

export interface Bounds {
  top: number;
  bottom: number;
}

/** The part of the screen the scroller shows. */
export function visibleBounds(scroller: HTMLElement): Bounds {
  if (scroller === document.scrollingElement || scroller === document.documentElement) return { top: 0, bottom: window.innerHeight };
  const rect = scroller.getBoundingClientRect();
  return { top: Math.max(rect.top, 0), bottom: Math.min(rect.bottom, window.innerHeight) };
}

/** Deep enough to clear the phone header at the top and the Unsaved bar at the bottom. */
const EDGE = 112;
const FASTEST = 14;

/**
 * Pixels to scroll this frame for a pointer at `y`: faster the nearer the edge,
 * and only while that side still has some of the list to bring into view.
 */
export function autoScrollStep(y: number, bounds: Bounds, list: Bounds): number {
  const edge = Math.min(EDGE, (bounds.bottom - bounds.top) / 4);
  const speed = (depth: number) => Math.ceil(Math.min(depth / edge, 1) * FASTEST);
  const above = bounds.top + edge;
  const below = bounds.bottom - edge;
  if (y < above && list.top < above) return -speed(above - y);
  if (y > below && list.bottom > below) return speed(y - below);
  return 0;
}
