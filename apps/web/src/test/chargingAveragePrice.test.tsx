import React from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChargingChartSessionPoint } from '@riviamigo/types';
import { pricePerKwh } from '../../../../packages/dashboards/src/widgets/chart/pricePerKwh';
import { ChargingAveragePrice } from '../../../../packages/dashboards/src/widgets/sensor/ChargingAveragePrice';

const mocks = vi.hoisted(() => ({ sessions: [] as unknown[], placeholder: false, calls: [] as unknown[][] }));

vi.mock('@riviamigo/hooks', () => ({
  useChargingChartSeries: (...args: unknown[]) => {
    mocks.calls.push(args);
    return { data: { daily: [], daily_sessions: mocks.sessions }, isPlaceholderData: mocks.placeholder };
  },
}));

const session = (cost_usd: number | null, energy_added_kwh: number | null) =>
  ({ cost_usd, energy_added_kwh }) as ChargingChartSessionPoint;

const renderLine = () => render(
  <ChargingAveragePrice ctx={{ vehicleId: 'vehicle-1', from: '2026-05-01', to: '2026-05-12' }}>
    {(line) => <p data-testid="line">{line}</p>}
  </ChargingAveragePrice>,
);

beforeEach(() => {
  mocks.sessions = [];
  mocks.placeholder = false;
  mocks.calls = [];
});

describe('average price per kWh', () => {
  it('counts only sessions with both a cost and an energy reading, free ones included', () => {
    expect(pricePerKwh([session(10, 20), session(0, 20), session(99, null), session(99, 0), session(null, 50)])).toBeCloseTo(0.25);
  });

  it('is null when there is nothing to average', () => {
    expect(pricePerKwh([])).toBeNull();
    expect(pricePerKwh([session(null, 40), session(5, 0)])).toBeNull();
  });

  it('words the line for the selected range', () => {
    mocks.sessions = [session(12.6, 30)];
    renderLine();
    expect(screen.getByTestId('line')).toHaveTextContent('$0.42/kWh avg');
    expect(mocks.calls[0]).toEqual(['vehicle-1', '2026-05-01', '2026-05-12']);
  });

  it('leaves the line out while the last range still stands in for the new one', () => {
    mocks.sessions = [session(12.6, 30)];
    mocks.placeholder = true;
    renderLine();
    expect(screen.getByTestId('line')).toBeEmptyDOMElement();
  });

  it('leaves the line out with nothing to average', () => {
    mocks.sessions = [session(null, 30)];
    renderLine();
    expect(screen.getByTestId('line')).toBeEmptyDOMElement();
  });
});
