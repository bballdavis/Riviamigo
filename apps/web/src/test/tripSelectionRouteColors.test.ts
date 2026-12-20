import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearTripSelection,
  getTripSelectionSnapshot,
  resetTripSelection,
  toggleTripSelection,
} from '../../../../packages/dashboards/src/widgets/table/tripSelectionStore';
import { pickRouteColorSlot, ROUTE_COLOR_COUNT } from '../../../../packages/ui/src/lib/routeColors';

const trips = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'];

function slots() {
  return { ...getTripSelectionSnapshot().colorSlots };
}

describe('trip route color assignment', () => {
  beforeEach(() => {
    resetTripSelection('test', { force: true });
  });

  it('assigns colors top-down in order', () => {
    trips.slice(0, 6).forEach((id) => toggleTripSelection(id));
    expect(slots()).toEqual({ t1: 0, t2: 1, t3: 2, t4: 3, t5: 4, t6: 5 });
  });

  it('keeps colors fixed when selecting bottom-up', () => {
    const order = ['t6', 't5', 't4', 't3', 't2', 't1'];
    const seen: Array<Record<string, number>> = [];
    order.forEach((id) => {
      toggleTripSelection(id);
      seen.push(slots());
    });
    expect(seen[0]).toEqual({ t6: 0 });
    // Every route's color never changes once assigned.
    for (let i = 1; i < seen.length; i += 1) {
      for (const [id, slot] of Object.entries(seen[i - 1]!)) expect(seen[i]![id]).toBe(slot);
    }
    expect(slots()).toEqual({ t6: 0, t5: 1, t4: 2, t3: 3, t2: 4, t1: 5 });
  });

  it('keeps colors fixed in random order and never repeats one up to the palette size', () => {
    const order = ['t2', 't4', 't6', 't5', 't3', 't1'];
    let previous: Record<string, number> = {};
    for (const id of order) {
      toggleTripSelection(id);
      const next = slots();
      for (const [key, slot] of Object.entries(previous)) expect(next[key]).toBe(slot);
      expect(new Set(Object.values(next)).size).toBe(Object.keys(next).length);
      previous = next;
    }
  });

  it('leaves other routes alone on deselect and hands the freed color to the next pick', () => {
    ['t1', 't2', 't3'].forEach((id) => toggleTripSelection(id));
    toggleTripSelection('t2');
    expect(slots()).toEqual({ t1: 0, t3: 2 });
    toggleTripSelection('t7');
    expect(slots()).toEqual({ t1: 0, t3: 2, t7: 1 });
  });

  it('resets to the first color on clear', () => {
    ['t1', 't2', 't3'].forEach((id) => toggleTripSelection(id));
    clearTripSelection();
    expect(slots()).toEqual({});
    toggleTripSelection('t5');
    expect(slots()).toEqual({ t5: 0 });
  });

  it('reuses colors past the palette size without recoloring drawn routes', () => {
    const before: Record<string, number> = {};
    trips.slice(0, ROUTE_COLOR_COUNT).forEach((id) => {
      toggleTripSelection(id);
      before[id] = slots()[id]!;
    });
    toggleTripSelection('t7');
    toggleTripSelection('t8');
    const after = slots();
    for (const [id, slot] of Object.entries(before)) expect(after[id]).toBe(slot);
    expect(after.t7).toBe(pickRouteColorSlot(Object.values(before)));
    expect(after.t7).toBe(0);
    expect(after.t8).toBe(1);
  });
});
