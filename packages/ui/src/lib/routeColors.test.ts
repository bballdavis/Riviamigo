import { describe, expect, it } from 'vitest';
import { pickRouteColorSlot, rotateRouteColorSlots, ROUTE_COLOR_COUNT, ROUTE_COLOR_ROTATION } from './routeColors';

describe('pickRouteColorSlot', () => {
  it('starts at the first color', () => {
    expect(pickRouteColorSlot([])).toBe(0);
  });

  it('takes the first slot no selected route uses', () => {
    expect(pickRouteColorSlot([0])).toBe(1);
    expect(pickRouteColorSlot([1, 2])).toBe(0);
    expect(pickRouteColorSlot([0, 1, 3])).toBe(2);
  });

  it('reuses the least-used slot once the palette is full', () => {
    const full = Array.from({ length: ROUTE_COLOR_COUNT }, (_, i) => i);
    expect(pickRouteColorSlot(full)).toBe(0);
    expect(pickRouteColorSlot([...full, 0])).toBe(1);
    expect(pickRouteColorSlot([...full, 0, 1, 2, 3, 4, 5])).toBe(0);
  });

  it('ignores slots outside the palette', () => {
    expect(pickRouteColorSlot([-1, 99])).toBe(0);
  });
});

describe('rotateRouteColorSlots', () => {
  it('rotates through every color once before repeating', () => {
    expect([...ROUTE_COLOR_ROTATION].sort()).toEqual(Array.from({ length: ROUTE_COLOR_COUNT }, (_, slot) => slot));
    expect(rotateRouteColorSlots([1, 2, 4])).toEqual([[0], [3, 4], [2, 1, 5, 0]]);
  });

  it('skips a step when a bar would open like the one before it, gaps included', () => {
    expect(rotateRouteColorSlots([6, 0, 1])).toEqual([[0, 3, 4, 2, 1, 5], [], [3]]);
    expect(rotateRouteColorSlots([12, 2])[1]).toEqual([3, 4]);
    expect(rotateRouteColorSlots([7, 6])).toEqual([[0, 3, 4, 2, 1, 5, 0], [3, 4, 2, 1, 5, 0]]);
  });

  const shapes: number[][] = [
    Array(20).fill(1),
    Array(10).fill(6),
    Array(10).fill(7),
    Array(5).fill(12),
    [1, 6, 1, 7, 1, 12, 1],
    [0, 5, 0, 0, 1, 5, 1, 11, 13, 0],
    Array.from({ length: 200 }, (_, index) => (index * 7919) % 14),
  ];

  it.each(shapes.map((shape) => [shape.slice(0, 10).join(','), shape] as const))('never puts a color beside itself: %s', (_, shape) => {
    const bars = rotateRouteColorSlots(shape);
    expect(bars.map((slots) => slots.length)).toEqual(shape);
    for (const slots of bars) slots.slice(1).forEach((slot, index) => expect(slot).not.toBe(slots[index]));
    const firsts = bars.flatMap((slots) => slots.slice(0, 1));
    firsts.slice(1).forEach((slot, index) => expect(slot).not.toBe(firsts[index]));
  });
});
