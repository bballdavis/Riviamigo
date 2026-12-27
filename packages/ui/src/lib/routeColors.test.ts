import { describe, expect, it } from 'vitest';
import { pickRouteColorSlot, stackedRouteColorSlot, ROUTE_COLOR_COUNT } from './routeColors';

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

describe('stackedRouteColorSlot', () => {
  const slots = Array.from({ length: 14 }, (_, index) => stackedRouteColorSlot(index));

  it('uses every color once before repeating', () => {
    expect(slots.slice(0, 7)).toEqual([0, 3, 4, 2, 1, 5, 0]);
    expect(new Set(slots.slice(0, ROUTE_COLOR_COUNT)).size).toBe(ROUTE_COLOR_COUNT);
  });

  it('never puts a color beside itself', () => {
    slots.slice(1).forEach((slot, index) => expect(slot).not.toBe(slots[index]));
  });
});
