import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let chart!: typeof import('../../../../packages/ui/src/charts/RichTimeSeriesChart');
let drain!: typeof import('../../../../packages/dashboards/src/widgets/chart/PhantomDrainChart');
let dateTime!: typeof import('../../../../packages/ui/src/lib/dateTime');

beforeAll(async () => {
  chart = await import('../../../../packages/ui/src/charts/RichTimeSeriesChart');
  drain = await import('../../../../packages/dashboards/src/widgets/chart/PhantomDrainChart');
  dateTime = await import('../../../../packages/ui/src/lib/dateTime');
  // Days split at the app time zone's midnight, whatever the browser's.
  dateTime.setAppTimezone('America/Denver');
});

afterAll(() => {
  window.localStorage.clear();
});

/** A Denver wall-clock time in December (UTC-7). */
function local(day: number, hour: number, minute = 0) {
  return new Date(Date.UTC(2026, 11, day, hour + 7, minute)).toISOString();
}

function period(start: string, end: string, socLost: number) {
  return {
    period_start: start,
    period_end: end,
    soc_lost_pct: socLost,
    validation_status: 'validated',
  } as Parameters<typeof drain.buildPhantomDrainDailySeries>[0][number];
}

describe('Phantom drain tooltip', () => {
  it('names each session by its parked time range and where it continues', () => {
    const days = drain.buildPhantomDrainDailySeries([
      period(local(12, 22, 2), local(13, 7, 13), 0.4),
      period(local(13, 7, 13), local(13, 21, 31), 0.3),
      period(local(13, 21, 55), local(14, 7, 10), 0.2),
    ]);
    expect(days).toHaveLength(3);
    const dec13 = days[1]!;
    expect(dec13.ts).toBe(local(13, 0));
    const labels = dec13.sessions.map((session) => session.label);
    expect(labels).toHaveLength(3);
    // From the day before: the start carries its date.
    expect(labels[0]).toMatch(/^Parked Dec 12, .*10:02.*–.*7:13/);
    // Entirely on this day: times only.
    expect(labels[1]).toMatch(/^Parked [^,]*7:13[^,]*–[^,]*9:31/);
    // Into the next day: the end carries its date.
    expect(labels[2]).toMatch(/^Parked .*9:55.*–Dec 14, .*7:10/);
  });

  it('keeps parks on a day whose midnight daylight saving skips', () => {
    // Chile moves 00:00 to 01:00 on 6 September 2026.
    dateTime.setAppTimezone('America/Santiago');
    try {
      const days = drain.buildPhantomDrainDailySeries([
        // 20:00 on the 5th (UTC-4) to 08:00 on the 6th (UTC-3): 11 hours.
        period('2026-09-06T00:00:00Z', '2026-09-06T11:00:00Z', 1.1),
      ]);
      expect(days.map((day) => day.ts)).toEqual(['2026-09-05T04:00:00.000Z', '2026-09-06T04:00:00.000Z']);
      expect(days.map((day) => day.parkedHours)).toEqual([4, 7]);
    } finally {
      dateTime.setAppTimezone('America/Denver');
    }
  });

  it('leaves a series out on a point without a label and keeps summaries swatchless', () => {
    const session = { label: 'Parked period 2', tooltipLabels: ['Parked 7:13 AM–9:31 PM', null] };
    expect(chart.richTooltipLabel(session, 0)).toBe('Parked 7:13 AM–9:31 PM');
    expect(chart.richTooltipLabel(session, 1)).toBeNull();
    expect(chart.richTooltipLabel({ label: 'Parked time' }, 1)).toBe('Parked time');

    expect(chart.richTooltipSwatch({ tooltipOnly: true }, 3)).toBeNull();
    expect(chart.richTooltipSwatch({ tooltipOnly: true, color: 'red' }, 3)).toBe('red');
    expect(chart.richTooltipSwatch({ color: 'blue' }, 0)).toBe('blue');
    expect(chart.richTooltipSwatch({}, 1)).not.toBeNull();
  });
});
