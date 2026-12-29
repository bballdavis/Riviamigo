import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ScheduleEditor } from '@/features/ownership/maintenanceScheduleEditor';

function summaryFor(miles: string, months: string) {
  render(
    <ScheduleEditor
      title="R1S"
      drafts={[{ id: 'item', label: 'Item', category: 'service', miles, months, cost: '100' }]}
      errors={[]}
      builtIn={[]}
      edited={false}
      canReset={false}
      canEdit={false}
      milesPerMonth={1_000}
      startMs={Date.parse('2026-01-01')}
      nowMs={Date.parse('2026-06-01')}
      resetToBuiltIn={false}
      onChange={() => {}}
    />
  );
  return document.querySelector('li p')?.textContent;
}

describe('maintenance interval summary', () => {
  afterEach(cleanup);

  it('says whichever comes first when both intervals are set', () => {
    expect(summaryFor('30000', '72')).toContain('Every 30,000 mi or 6 yr, whichever comes first: about');
  });

  it.each([
    ['75000', '', 'Every 75,000 mi: about'],
    ['', '24', 'Every 2 yr: about'],
  ])('leaves it out with one interval (%s mi, %s months)', (miles, months, expected) => {
    const summary = summaryFor(miles, months);

    expect(summary).toContain(expected);
    expect(summary).not.toContain('whichever');
  });
});
