import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setAppTimezone } from '@riviamigo/ui/lib/dateTime';
import { useAppTimezone } from '@riviamigo/ui/lib/useAppTimezone';
import { timeframeToQuery } from '../lib/dates';

function Range() {
  const timezone = useAppTimezone();
  const { to } = React.useMemo(() => timeframeToQuery({ kind: 'preset', preset: '30d' }), [timezone]);
  return <p data-testid="to">{Date.parse(to!)}</p>;
}

beforeEach(() => {
  localStorage.clear();
  // 10:15 pm in Chicago, already the next day in UTC.
  vi.useFakeTimers({ now: new Date('2026-12-30T04:15:00Z') });
});
afterEach(() => vi.useRealTimers());

it('ends the range on today in the app timezone once a new browser learns it', () => {
  render(<Range />);
  act(() => setAppTimezone('America/Chicago'));
  expect(Math.floor(Number(screen.getByTestId('to').textContent) / 1000)).toBe(Date.parse('2026-12-30T05:59:59Z') / 1000);
});
