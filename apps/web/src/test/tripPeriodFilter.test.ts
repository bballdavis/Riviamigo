import { afterEach, describe, expect, it } from 'vitest';
import { setAppTimezone } from '@riviamigo/ui/lib/dateTime';
import { tripPeriodLabel, tripPeriodRange } from '../../../../packages/dashboards/src/widgets/table/tripPeriodFilter';

describe('the range a picked Daily Driving bar narrows to', () => {
  afterEach(() => localStorage.clear());

  it('leaves the page range alone with nothing picked', () => {
    expect(tripPeriodRange(null, 'from', 'to')).toEqual({ from: 'from', to: 'to' });
  });

  it.each([
    // Spring forward is a 23 hour day, fall back a 25 hour one.
    ['2026-03-08', '2026-03-08T06:00:00.000Z', '2026-03-09T04:59:59.999999Z'],
    ['2026-11-01', '2026-11-01T05:00:00.000Z', '2026-11-02T05:59:59.999999Z'],
  ])('covers the whole local day %s across a clock change', (start, from, to) => {
    setAppTimezone('America/Chicago');
    expect(tripPeriodRange({ period: 'day', start }, null, null)).toEqual({ from, to });
  });

  it('starts at the first instant of a day whose midnight does not exist', () => {
    setAppTimezone('America/Santiago');
    expect(tripPeriodRange({ period: 'day', start: '2026-09-06' }, null, null).from).toBe('2026-09-06T04:00:00.000Z');
  });

  it('covers a week from Sunday and a calendar month', () => {
    setAppTimezone('UTC');
    expect(tripPeriodRange({ period: 'week', start: '2026-12-27' }, null, null)).toEqual({
      from: '2026-12-27T00:00:00.000Z',
      to: '2027-01-02T23:59:59.999999Z',
    });
    expect(tripPeriodRange({ period: 'month', start: '2026-02-01' }, null, null)).toEqual({
      from: '2026-02-01T00:00:00.000Z',
      to: '2026-02-28T23:59:59.999999Z',
    });
  });

  it("cuts a partial first or last period to the page's own bounds", () => {
    setAppTimezone('America/Chicago');
    const from = '2026-12-02T00:00:00-06:00';
    const to = '2026-12-19T23:59:59-06:00';
    expect(tripPeriodRange({ period: 'week', start: '2026-11-29' }, from, to).from).toBe(from);
    expect(tripPeriodRange({ period: 'week', start: '2026-12-13' }, from, to)).toEqual({
      from: '2026-12-13T06:00:00.000Z',
      to,
    });
  });

  it('names the picked period, and the year when it is not this one', () => {
    const today = new Date('2026-12-24T12:00:00Z');
    expect(tripPeriodLabel({ period: 'day', start: '2026-12-19' }, today)).toBe('Dec 19');
    expect(tripPeriodLabel({ period: 'week', start: '2026-12-13' }, today)).toBe('Week of Dec 13');
    expect(tripPeriodLabel({ period: 'month', start: '2026-12-01' }, today)).toBe('December 2026');
    expect(tripPeriodLabel({ period: 'day', start: '2025-12-19' }, today)).toBe('Dec 19, 2025');
  });
});
