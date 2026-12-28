import * as React from 'react';
import type { WidgetCtx } from './registry';

/**
 * What a page is showing on one visit: its picked bars, table page and search.
 * Going back to the page is the same visit, so everything is still there;
 * opening it from the sidebar is a new one. Nothing here outlives a reload.
 */
interface Entry {
  /** What the value was chosen for, such as the vehicle and date range. */
  context: string;
  value: unknown;
}

const MAX_ENTRIES = 200;
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

// The next account to sign in starts with nothing.
if (typeof window !== 'undefined') {
  window.addEventListener('riviamigo:session-cleared', () => {
    entries.clear();
    for (const listener of [...listeners]) listener();
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function write(slot: string, entry: Entry | null) {
  entries.delete(slot);
  if (entry) entries.set(slot, entry);
  // Oldest first: a Map keeps the order things were written in.
  for (const key of entries.keys()) {
    if (entries.size <= MAX_ENTRIES) break;
    entries.delete(key);
  }
  for (const listener of [...listeners]) listener();
}

/**
 * State that belongs to a visit. Another context drops it for good, so coming
 * back to an earlier date range does not bring an old pick back. A null context
 * is not known yet: the initial value shows and nothing is dropped. `initial`
 * must be a constant.
 */
export function useVisitState<T>(
  visitId: string | undefined,
  name: string,
  context: string | null,
  initial: T,
): [T, (next: T) => void] {
  const ownId = React.useId();
  const slot = `${visitId ?? ownId}:${name}`;
  const snapshot = () => entries.get(slot);
  const entry = React.useSyncExternalStore(subscribe, snapshot, snapshot);
  const outdated = entry !== undefined && context !== null && entry.context !== context;
  React.useEffect(() => {
    if (outdated) write(slot, null);
  }, [outdated, slot]);
  const set = React.useCallback(
    (next: T) => {
      if (context === null) return;
      const current = entries.get(slot);
      if (current?.context === context && Object.is(current.value, next)) return;
      write(slot, { context, value: next });
    },
    [context, slot],
  );
  return [entry && entry.context === context ? (entry.value as T) : initial, set];
}

/** The vehicle and date range a page's picks were made for; null until there is a vehicle. */
export function visitContext({ vehicleId, timeframe, from, to }: Pick<WidgetCtx, 'vehicleId' | 'timeframe' | 'from' | 'to'>) {
  return vehicleId ? JSON.stringify([vehicleId, timeframe ?? [from, to]]) : null;
}
