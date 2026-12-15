import { afterEach, describe, expect, it } from 'vitest';
import {
  appDatePartsToDate,
  setAppTimezone,
  shiftAppCalendarDays,
  startOfAppDay,
} from '../../../../packages/ui/src/lib/dateTime';

afterEach(() => {
  window.localStorage.clear();
});

describe('app wall times across daylight-saving changes', () => {
  it('starts a day at 01:00 where daylight saving skips its midnight', () => {
    // Chile moves 00:00 to 01:00 on 6 September 2026 (UTC-4 to UTC-3).
    setAppTimezone('America/Santiago');
    const sep5 = startOfAppDay(new Date('2026-09-05T16:00:00Z'));
    expect(sep5.toISOString()).toBe('2026-09-05T04:00:00.000Z');
    expect(startOfAppDay(new Date('2026-09-06T16:00:00Z')).toISOString()).toBe('2026-09-06T04:00:00.000Z');
    expect(startOfAppDay(shiftAppCalendarDays(sep5, 1)).toISOString()).toBe('2026-09-06T04:00:00.000Z');
    // Clocks go back at midnight on 4 April 2027; the day starts after that.
    expect(startOfAppDay(new Date('2027-04-04T16:00:00Z')).toISOString()).toBe('2027-04-04T04:00:00.000Z');
  });

  it('moves a skipped wall time forward and leaves real ones alone', () => {
    setAppTimezone('America/Denver');
    const at = (month: number, day: number, hour: number) =>
      appDatePartsToDate({ year: 2026, month, day, hour, minute: 30, second: 0 }).toISOString();
    expect(at(3, 8, 1)).toBe('2026-03-08T08:30:00.000Z');
    expect(at(3, 8, 2)).toBe('2026-03-08T09:30:00.000Z'); // 02:30 doesn't exist: 03:30
    expect(at(3, 8, 3)).toBe('2026-03-08T09:30:00.000Z');
    expect(at(11, 1, 1)).toBe('2026-11-01T07:30:00.000Z'); // the first of the two 01:30s
    expect(at(7, 1, 12)).toBe('2026-07-01T18:30:00.000Z');
  });
});
