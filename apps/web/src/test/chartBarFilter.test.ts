import { afterEach, describe, expect, it } from 'vitest';
import { setAppTimezone } from '@riviamigo/ui/lib/dateTime';
import type { ChartPeriod } from '@riviamigo/ui/lib/chartPeriods';
import { chartBarFilterKey, chartBarFilterLabel, chartBarFilterRange, overlapsBarFilter, togglePickedBar } from '../../../../packages/dashboards/src/widgets/table/chartBarFilter';

const picked = (period: ChartPeriod, start: string) => ({ period, picked: start, zoom: null });
const zoomed = (period: ChartPeriod, from: string, to: string) => ({ period, picked: null, zoom: { from, to } });

describe('the bars that filter a list', () => {
  afterEach(() => localStorage.clear());

  it('leaves the page range alone with nothing picked', () => {
    expect(chartBarFilterRange(null, 'from', 'to')).toEqual({ from: 'from', to: 'to' });
  });

  it.each([
    // Spring forward is a 23 hour day, fall back a 25 hour one.
    ['2026-03-08', '2026-03-08T06:00:00.000Z', '2026-03-09T04:59:59.999999Z'],
    ['2026-11-01', '2026-11-01T05:00:00.000Z', '2026-11-02T05:59:59.999999Z'],
  ])('covers the whole local day %s across a clock change', (start, from, to) => {
    setAppTimezone('America/Chicago');
    expect(chartBarFilterRange(picked('day', start), null, null)).toEqual({ from, to });
  });

  it('keeps a park that touches any part of the days, and no other', () => {
    setAppTimezone('America/Chicago');
    const days = zoomed('day', '2026-12-14', '2026-12-15');
    const keeps = (start: string | null, end: string | null) => overlapsBarFilter(days, start, end);
    expect(keeps('2026-12-14T03:00:00Z', '2026-12-14T12:00:00Z')).toBe(true);
    expect(keeps('2026-12-10T00:00:00Z', '2026-12-20T00:00:00Z')).toBe(true);
    // The days run from 6:00 UTC to 6:00 UTC; touching an end is not being in it.
    expect(keeps('2026-12-13T20:00:00Z', '2026-12-14T06:00:00Z')).toBe(false);
    expect(keeps('2026-12-16T06:00:00Z', '2026-12-16T09:00:00Z')).toBe(false);
    expect(keeps(null, null)).toBe(false);
    expect(overlapsBarFilter(null, null, null)).toBe(true);
  });

  it('starts at the first instant of a day whose midnight does not exist', () => {
    setAppTimezone('America/Santiago');
    expect(chartBarFilterRange(picked('day', '2026-09-06'), null, null).from).toBe('2026-09-06T04:00:00.000Z');
  });

  it('covers a week from Sunday and a calendar month', () => {
    setAppTimezone('UTC');
    expect(chartBarFilterRange(picked('week', '2026-12-27'), null, null)).toEqual({
      from: '2026-12-27T00:00:00.000Z',
      to: '2027-01-02T23:59:59.999999Z',
    });
    expect(chartBarFilterRange(picked('month', '2026-02-01'), null, null)).toEqual({
      from: '2026-02-01T00:00:00.000Z',
      to: '2026-02-28T23:59:59.999999Z',
    });
  });

  it("cuts a partial first or last period to the page's own bounds", () => {
    setAppTimezone('America/Chicago');
    const from = '2026-12-02T00:00:00-06:00';
    const to = '2026-12-19T23:59:59-06:00';
    expect(chartBarFilterRange(picked('week', '2026-11-29'), from, to).from).toBe(from);
    expect(chartBarFilterRange(picked('week', '2026-12-13'), from, to)).toEqual({
      from: '2026-12-13T06:00:00.000Z',
      to,
    });
  });

  it('names the picked period, and the year when it is not this one', () => {
    const today = new Date('2026-12-24T12:00:00Z');
    expect(chartBarFilterLabel(picked('day', '2026-12-19'), today)).toBe('Dec 19');
    expect(chartBarFilterLabel(picked('week', '2026-12-13'), today)).toBe('Week of Dec 13');
    expect(chartBarFilterLabel(picked('month', '2026-12-01'), today)).toBe('December 2026');
    expect(chartBarFilterLabel(picked('day', '2025-12-19'), today)).toBe('Dec 19, 2025');
  });

  it('covers every bar dragged across, and only the picked one of them', () => {
    setAppTimezone('America/Chicago');
    expect(chartBarFilterRange(zoomed('day', '2026-12-14', '2026-12-17'), null, null)).toEqual({
      from: '2026-12-14T06:00:00.000Z',
      to: '2026-12-18T05:59:59.999999Z',
    });
    expect(chartBarFilterRange(zoomed('month', '2026-11-01', '2026-12-01'), null, null).to).toBe('2027-01-01T05:59:59.999999Z');
    const both = { ...zoomed('day', '2026-12-14', '2026-12-17'), picked: '2026-12-15' };
    expect(chartBarFilterRange(both, null, null)).toEqual(chartBarFilterRange(picked('day', '2026-12-15'), null, null));
  });

  it('names a dragged range by its first and last day', () => {
    const today = new Date('2026-12-24T12:00:00Z');
    expect(chartBarFilterLabel(zoomed('day', '2026-12-14', '2026-12-17'), today)).toBe('Dec 14 to Dec 17');
    expect(chartBarFilterLabel(zoomed('week', '2026-11-29', '2026-12-13'), today)).toBe('Nov 29 to Dec 19');
    expect(chartBarFilterLabel(zoomed('month', '2026-11-01', '2026-12-01'), today)).toBe('November 2026 to December 2026');
    expect(chartBarFilterLabel(zoomed('day', '2025-12-30', '2026-01-02'), today)).toBe('Dec 30, 2025 to Jan 2');
  });

  it('picks a bar inside a zoom, goes back to the zoom, and starts over in another period', () => {
    const zoom = zoomed('day', '2026-12-14', '2026-12-17');
    const both = togglePickedBar(zoom, 'day', '2026-12-15');
    expect(both).toEqual({ ...zoom, picked: '2026-12-15' });
    expect(togglePickedBar(both, 'day', '2026-12-15')).toEqual(zoom);
    expect(togglePickedBar(picked('day', '2026-12-15'), 'day', '2026-12-15')).toBeNull();
    expect(togglePickedBar(both, 'week', '2026-12-13')).toEqual(picked('week', '2026-12-13'));
    expect(new Set([null, zoom, both].map(chartBarFilterKey)).size).toBe(3);
  });
});
