import { describe, expect, it } from 'vitest';
import { barsInDrag } from '../../../../packages/ui/src/charts/barZoom';

describe('barsInDrag', () => {
  // Days 10, 11, 12 and 15; nothing was parked on 13 and 14.
  const days = [10, 11, 12, 15];

  it('takes every bar whose slot the drag touched', () => {
    expect(barsInDrag(days, 1, 10.9, 12.1)).toEqual([11, 12]);
    expect(barsInDrag(days, 1, 11.4, 14.6)).toEqual([11, 15]);
  });

  it('takes one bar with empty days around it', () => {
    expect(barsInDrag(days, 1, 13, 15.2)).toEqual([15, 15]);
  });

  it('ignores an unsteady click and a drag over empty days', () => {
    expect(barsInDrag(days, 1, 11, 11.2)).toBeNull();
    expect(barsInDrag(days, 1, 12.6, 14.4)).toBeNull();
  });
});
