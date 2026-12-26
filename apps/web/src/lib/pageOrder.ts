import { DEFAULT_NAV_ITEMS } from '@riviamigo/ui/primitives';

/**
 * Every page key in the order to show them: the saved order, then any page it
 * does not list (one added by a later release) in its app default order. Keys
 * this version does not know are kept, so saving again does not drop them.
 */
export function resolvePageOrder(saved: readonly string[] | null): string[] {
  const listed = [...new Set(saved ?? [])];
  const unlisted = DEFAULT_NAV_ITEMS.map((item) => item.key).filter((key) => !listed.includes(key));
  return [...listed, ...unlisted];
}

/** The sidebar's pages in the saved order. */
export function orderPages<TItem extends { key: string }>(items: readonly TItem[], saved: readonly string[] | null): TItem[] {
  const order = resolvePageOrder(saved);
  return [...items].sort((left, right) => order.indexOf(left.key) - order.indexOf(right.key));
}

/**
 * Takes the shown page at `from` to `to`. Positions count shown pages only; a
 * page that is not shown, such as Ownership while it is off, keeps its slot.
 */
export function moveShownPage(order: string[], shown: readonly string[], from: number, to: number): string[] {
  const next = [...shown];
  const moved = next[from];
  if (moved === undefined || to < 0 || to >= next.length || from === to) return order;
  next.splice(from, 1);
  next.splice(to, 0, moved);
  let index = 0;
  return order.map((key) => (shown.includes(key) ? next[index++]! : key));
}
