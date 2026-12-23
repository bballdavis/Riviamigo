import * as React from 'react';
import type { TableSort } from '@riviamigo/ui/tables';

/**
 * How each table on screen is sorted right now, when that differs from its
 * saved default. Header clicks land here, and so can anything else on the
 * page: `setTableSort(instance.id, { columnId: 'distance_mi', desc: true })`.
 * Nothing is saved, and the entry goes away with the table.
 */
const sorts = new Map<string, TableSort>();
const mounted = new Map<string, number>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/**
 * Sort a table until the user leaves it. `key` is the widget's instance id,
 * or the table id for a table that is not a widget. Works before the table
 * has mounted, since dashboards mount tables as they near the screen. Null
 * goes back to the saved default.
 */
export function setTableSort(key: string, sort: TableSort | null) {
  if (sort) sorts.set(key, sort);
  else if (!sorts.delete(key)) return;
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The sort set for a table on screen, or null while it follows its default. */
export function useTableSort(key: string): TableSort | null {
  React.useEffect(() => {
    mounted.set(key, (mounted.get(key) ?? 0) + 1);
    return () => {
      mounted.set(key, (mounted.get(key) ?? 1) - 1);
      // Wait a tick, so a remount in the same commit keeps its sort.
      window.setTimeout(() => {
        if (mounted.get(key)) return;
        mounted.delete(key);
        sorts.delete(key);
      }, 0);
    };
  }, [key]);
  return React.useSyncExternalStore(subscribe, () => sorts.get(key) ?? null, () => null);
}
