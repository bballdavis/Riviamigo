import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getAppTimezone, setAppTimezone } from '@riviamigo/ui/lib/dateTime';
import { tripPeriodStarts } from '../../../../packages/dashboards/src/widgets/table/tripPeriodFilter';

describe('tripPeriodStarts', () => {
  const before = getAppTimezone();
  beforeEach(() => setAppTimezone('America/Chicago'));
  afterEach(() => setAppTimezone(before));

  it('places trips by the day they started in the app timezone, once per period', () => {
    // 2:28 AM UTC on December 10 is still December 9 in Chicago.
    const trips = ['2026-12-10T02:28:00Z', '2026-12-09T15:00:00Z', undefined];
    expect(tripPeriodStarts(trips, 'day')).toEqual(['2026-12-09']);
    expect(tripPeriodStarts(trips, 'week')).toEqual(['2026-12-06']);
    expect(tripPeriodStarts(trips, 'month')).toEqual(['2026-12-01']);
  });
});
