import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { DailyChargeSessionsChart, DailyChargingBarChart, DailyEnergyBarChart, topRoundedBarPath } from '../../../../packages/ui/src/charts/DailyChargeSessionsChart';
import { CHART_BAR_STYLE } from '../../../../packages/ui/src/charts/ChartProvider';

function makeDays(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const day = new Date('2024-01-01T00:00:00Z');
    day.setUTCDate(day.getUTCDate() + index);
    const dayLocal = day.toISOString().slice(0, 10);
    return {
      day_local: dayLocal,
      day_start: `${dayLocal}T00:00:00Z`,
      total_energy_kwh: index === count - 1 ? 999 : 10 + (index % 70),
      session_count: 1,
    };
  });
}

describe('topRoundedBarPath', () => {
  it('rounds the top corners and keeps the bottom flat on the axis', () => {
    expect(topRoundedBarPath(10, 20, 30, 50, 8)).toBe('M10,70 V28 Q10,20 18,20 H32 Q40,20 40,28 V70 Z');
  });

  it('never rounds more than half the width or the full height', () => {
    expect(topRoundedBarPath(0, 0, 6, 2, 8)).toBe('M0,2 V2 Q0,0 2,0 H4 Q6,0 6,2 V2 Z');
  });
});

describe('DailyChargeSessionsChart', () => {
  it('groups sessions into stable legend categories and rounds the top of the outer stack shape', () => {
    const { container } = render(
      <DailyChargeSessionsChart
        daily={[
          {
            day_local: '2024-01-01',
            day_start: '2024-01-01T00:00:00Z',
            total_energy_kwh: 0,
            session_count: 3,
          },
          {
            day_local: '2024-01-02',
            day_start: '2024-01-02T00:00:00Z',
            total_energy_kwh: 70,
            session_count: 1,
          },
        ]}
        dailySessions={[
          {
            session_id: 's1',
            day_local: '2024-01-01',
            day_start: '2024-01-01T00:00:00Z',
            started_at: '2024-01-01T10:00:00Z',
            energy_added_kwh: 10,
            cost_usd: 1.25,
            charger_type: 'ac',
            location_name: 'Home',
          },
          {
            session_id: 's2',
            day_local: '2024-01-01',
            day_start: '2024-01-01T00:00:00Z',
            started_at: '2024-01-01T12:00:00Z',
            energy_added_kwh: 20,
            cost_usd: 4.5,
            charger_type: 'dc',
            location_name: 'Office',
          },
          {
            session_id: 's3',
            day_local: '2024-01-01',
            day_start: '2024-01-01T00:00:00Z',
            started_at: '2024-01-01T13:00:00Z',
            energy_added_kwh: 5,
            cost_usd: 0.75,
            charger_type: 'ac',
            location_name: 'Home',
          },
          {
            session_id: 's4',
            day_local: '2024-01-02',
            day_start: '2024-01-02T00:00:00Z',
            started_at: '2024-01-02T09:00:00Z',
            energy_added_kwh: 70,
            cost_usd: 3.25,
            charger_type: 'ac',
            location_name: 'Fast Charger',
          },
        ]}
      />,
    );

    expect(screen.getByText('AC')).toBeTruthy();
    expect(screen.getByText('DC')).toBeTruthy();
    expect(screen.queryByText('Unknown')).toBeNull();

    const segments = container.querySelectorAll('[data-testid="daily-charge-segment"]');
    expect(segments).toHaveLength(3);
    segments.forEach((segment) => {
      expect(segment.getAttribute('rx')).toBeNull();
    });

    const hitArea = container.querySelector('rect[role="button"]');
    const hitAreaY = Number(hitArea?.getAttribute('y'));
    const hitAreaHeight = Number(hitArea?.getAttribute('height'));
    expect(hitAreaY).toBeGreaterThan(0);
    expect(hitAreaHeight).toBeGreaterThan(0);
    expect(hitAreaY + hitAreaHeight).toBeCloseTo(216, 3);

    // The stack is rounded at the top and stands flat on the axis.
    const clipShape = container.querySelector('clipPath path');
    const outline = clipShape?.getAttribute('d') ?? '';
    expect(outline).toMatch(/^M[\d.]+,216 V/);
    expect(outline.match(/Q/g)).toHaveLength(2);
    expect(container.querySelector('clipPath rect')).toBeNull();
  });

  it('shows hover details for the active day stack', () => {
    render(
      <DailyChargeSessionsChart
        daily={[
          {
            day_local: '2024-01-01',
            day_start: '2024-01-01T00:00:00Z',
            total_energy_kwh: 0,
            session_count: 2,
          },
        ]}
        dailySessions={[
          {
            session_id: 's1',
            day_local: '2024-01-01',
            day_start: '2024-01-01T00:00:00Z',
            started_at: '2024-01-01T10:00:00Z',
            energy_added_kwh: 24,
            cost_usd: 2.4,
            charger_type: 'ac',
            location_name: 'Home',
          },
          {
            session_id: 's2',
            day_local: '2024-01-01',
            day_start: '2024-01-01T00:00:00Z',
            started_at: '2024-01-01T17:00:00Z',
            energy_added_kwh: 16,
            cost_usd: 5.6,
            charger_type: 'dc',
            location_name: 'Office',
          },
        ]}
      />,
    );

    fireEvent.mouseEnter(screen.getByRole('button', { name: /40 kWh across 2 sessions/i }));

    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.textContent ?? '').toContain('40 kWh total');
    expect(tooltip.textContent ?? '').toContain('AC');
    expect(tooltip.textContent ?? '').toContain('DC');
    expect(tooltip.textContent ?? '').toContain('$2.40');
    expect(tooltip.textContent ?? '').toContain('$5.60');
    expect(tooltip.textContent ?? '').toContain('2 sessions');
  });

  it('leaves a session that added nothing out of the count, and keeps its cost', () => {
    const at = { day_local: '2024-01-01', day_start: '2024-01-01T00:00:00Z', location_name: null };
    render(
      <DailyChargeSessionsChart
        daily={[{ ...at, total_energy_kwh: 24, session_count: 1 }]}
        dailySessions={[
          { ...at, session_id: 's1', started_at: '2024-01-01T10:00:00Z', energy_added_kwh: 24, cost_usd: null, charger_type: 'ac' },
          { ...at, session_id: 's2', started_at: '2024-01-01T17:00:00Z', energy_added_kwh: 0, counts_as_charge: false, cost_usd: 5.6, charger_type: 'dc' },
        ]}
      />,
    );

    fireEvent.mouseEnter(screen.getByRole('button', { name: /24 kWh across 1 session$/i }));

    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.textContent ?? '').toContain('0 sessions');
    expect(tooltip.textContent ?? '').toContain('$5.60');
  });

  it('renders total-energy bars with the shared filled treatment and hover copy', () => {
    const { container } = render(
      <DailyEnergyBarChart
        daily={[
          {
            day_local: '2024-01-01',
            day_start: '2024-01-01T00:00:00Z',
            total_energy_kwh: 40,
            session_count: 2,
          },
        ]}
      />,
    );

    const bar = container.querySelector('[data-testid="daily-energy-bar"]');
    expect(bar).toBeTruthy();
    expect(screen.getByTestId('daily-energy-chart')).toBeTruthy();
    expect(bar?.getAttribute('fill')).not.toBe('transparent');

    fireEvent.mouseEnter(screen.getByRole('button', { name: /40 kWh energy charged/i }));

    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.textContent ?? '').toContain('Energy Charged: 40 kWh');
  });

  it('formats the chart day from the local start-date key', () => {
    render(
      <DailyEnergyBarChart
        daily={[{
          day_local: '2024-01-01',
          // The label must not be derived by converting UTC midnight to browser time.
          day_start: '2024-01-02T00:00:00Z',
          total_energy_kwh: 40,
          session_count: 1,
        }]}
      />,
    );

    expect(screen.getByText('Jan 1')).toBeTruthy();
  });

  it('calls day-click callback and toggles when clicked again', () => {
    function TestHarness() {
      const [selectedDay, setSelectedDay] = useState<string | null>(null);
      return (
        <>
          <DailyChargeSessionsChart
            daily={[
              {
                day_local: '2024-01-01',
                day_start: '2024-01-01T00:00:00Z',
                total_energy_kwh: 12,
                session_count: 1,
              },
            ]}
            dailySessions={[
              {
                session_id: 's1',
                day_local: '2024-01-01',
                day_start: '2024-01-01T00:00:00Z',
                started_at: '2024-01-01T10:00:00Z',
                energy_added_kwh: 12,
                cost_usd: null,
                charger_type: 'ac',
                location_name: 'Home',
              },
            ]}
            selectedDayLocal={selectedDay}
            onDayClick={(day) => setSelectedDay((current) => (current === day ? null : day))}
          />
          <p data-testid="selected-day">{selectedDay ?? 'none'}</p>
        </>
      );
    }

    render(<TestHarness />);
    const bar = screen.getByRole('button', { name: /12 kWh across 1 session/i });
    fireEvent.click(bar);
    expect(screen.getByTestId('selected-day').textContent).toBe('2024-01-01');
    fireEvent.click(bar);
    expect(screen.getByTestId('selected-day').textContent).toBe('none');
  });

  it('zooms a dragged day range and restores the full chart from the icon control', () => {
    render(
      <DailyEnergyBarChart
        daily={Array.from({ length: 4 }, (_, index) => ({
          day_local: `2024-01-0${index + 1}`,
          day_start: `2024-01-0${index + 1}T00:00:00Z`,
          total_energy_kwh: 10 + index,
          session_count: 1,
        }))}
      />,
    );

    const chart = screen.getByTestId('daily-energy-chart');
    Object.defineProperty(chart, 'getBoundingClientRect', {
      value: () => ({ left: 0, width: 960 }),
    });

    const pointerEvent = (type: string, clientX: number) => {
      const event = new MouseEvent(type, { bubbles: true, clientX });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      fireEvent(chart, event);
    };
    pointerEvent('pointerdown', 90);
    pointerEvent('pointermove', 700);
    pointerEvent('pointerup', 700);

    const reset = screen.getByRole('button', { name: 'Reset zoom' });
    expect(reset.querySelector('svg')).toBeTruthy();
    fireEvent.click(reset);
    expect(screen.queryByRole('button', { name: 'Reset zoom' })).toBeNull();
  });

  it('leaves a press uncaptured until the drag reaches a second day, so a click reaches its bar', () => {
    const onDayClick = vi.fn();
    const daily = makeDays(4);
    render(
      <DailyChargeSessionsChart
        daily={daily}
        dailySessions={daily.map((day) => ({
          session_id: day.day_local,
          day_local: day.day_local,
          day_start: day.day_start,
          started_at: `${day.day_local}T12:00:00Z`,
          energy_added_kwh: day.total_energy_kwh,
          cost_usd: null,
          charger_type: 'ac',
          location_name: 'Home',
        }))}
        onDayClick={onDayClick}
      />,
    );
    const chart = screen.getByTestId('daily-charge-sessions-chart');
    const capture = vi.fn();
    Object.defineProperty(chart, 'getBoundingClientRect', { value: () => ({ left: 0, width: 960 }) });
    Object.defineProperty(chart, 'setPointerCapture', { value: capture });
    // jsdom does not retarget a captured click, so the capture itself is what is checked.
    const bar = screen.getByRole('button', { name: /^Jan 1:/ });
    const pointerEvent = (type: string, clientX: number, target: Element = chart) => {
      const event = new MouseEvent(type, { bubbles: true, clientX });
      Object.defineProperty(event, 'pointerId', { value: 3 });
      fireEvent(target, event);
    };

    pointerEvent('pointerdown', 90, bar);
    pointerEvent('pointermove', 100, bar);
    pointerEvent('pointerup', 100, bar);
    fireEvent.click(bar);
    expect(capture).not.toHaveBeenCalled();
    expect(onDayClick).toHaveBeenLastCalledWith('2024-01-01');

    onDayClick.mockClear();
    pointerEvent('pointerdown', 90, bar);
    pointerEvent('pointermove', 700);
    expect(capture).toHaveBeenCalledWith(3);
    pointerEvent('pointerup', 700);
    expect(onDayClick).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeTruthy();

    // The drag's click went to the svg; the next click on a bar still counts.
    const zoomedBar = screen.getByRole('button', { name: /^Jan 2:/ });
    pointerEvent('pointerdown', 200, zoomedBar);
    pointerEvent('pointerup', 200, zoomedBar);
    fireEvent.click(zoomedBar);
    expect(onDayClick).toHaveBeenLastCalledWith('2024-01-02');
  });

  it('maps a drag to the bars under it when the chart is wider than its drawing', () => {
    render(<DailyEnergyBarChart daily={makeDays(9)} height={528} />);
    const chart = screen.getByTestId('daily-energy-chart');
    // The drawing is 960 wide and centered, so 123 px stay empty on each side.
    Object.defineProperty(chart, 'getBoundingClientRect', { value: () => ({ left: 0, width: 1206, height: 528 }) });
    const middleOfBar = (bar: number) => 123 + 70 + ((960 - 70 - 24) / 9) * (bar - 0.5);
    const pointerEvent = (type: string, clientX: number) => {
      const event = new MouseEvent(type, { bubbles: true, clientX });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      fireEvent(chart, event);
    };
    const box = () => chart.querySelector('rect[stroke-dasharray]');

    pointerEvent('pointerdown', middleOfBar(1));
    pointerEvent('pointermove', middleOfBar(1) + 5);
    expect(box()).toBeNull();
    pointerEvent('pointermove', middleOfBar(4));
    expect(Number(box()!.getAttribute('x'))).toBe(70);
    pointerEvent('pointerup', middleOfBar(4));
    expect(screen.getAllByRole('button', { name: /energy charged/ }).map((bar) => bar.getAttribute('aria-label')!.split(':')[0]))
      .toEqual(['Jan 1', 'Jan 2', 'Jan 3', 'Jan 4']);
  });

  it('dims the days outside the filter, and none while no shown day is picked', () => {
    const daily = makeDays(3);
    const opacities = () => screen.getAllByTestId('daily-energy-bar').map((bar) => Number(bar.parentElement!.getAttribute('opacity')));
    const { rerender } = render(<DailyChargingBarChart variant="total" daily={daily} selectedDayLocal="2024-01-02" />);
    expect(opacities()).toEqual([CHART_BAR_STYLE.unselectedOpacity, CHART_BAR_STYLE.activeOpacity, CHART_BAR_STYLE.unselectedOpacity]);
    rerender(<DailyChargingBarChart variant="total" daily={daily} selectedDayLocal="2023-12-31" />);
    expect(new Set(opacities())).toEqual(new Set([CHART_BAR_STYLE.fillOpacity]));
  });

  it('keeps every sparse label and adaptively bounds dense labels without removing bars or details', () => {
    const { rerender, container } = render(<DailyEnergyBarChart daily={makeDays(7)} />);
    expect(screen.getAllByTestId('daily-charge-axis-label')).toHaveLength(7);
    expect(screen.getAllByTestId('daily-charge-value-label')).toHaveLength(7);

    const denseDays = makeDays(120);
    rerender(<DailyEnergyBarChart daily={denseDays} />);
    const axisLabels = screen.getAllByTestId('daily-charge-axis-label');
    const valueLabels = screen.getAllByTestId('daily-charge-value-label');
    expect(axisLabels.length).toBeLessThan(denseDays.length);
    expect(valueLabels.length).toBeLessThan(denseDays.length);
    expect(valueLabels.some((label) => label.textContent === '999')).toBe(true);
    expect(container.querySelectorAll('[data-testid="daily-energy-bar"]')).toHaveLength(120);
    expect(screen.getAllByRole('button')).toHaveLength(120);
    expect(screen.getByRole('button', { name: /999 kWh energy charged/i })).toHaveAttribute('tabindex', '0');
  });

  it('recalculates dense labels after drag zoom and restores them with the full domain', () => {
    render(<DailyEnergyBarChart daily={makeDays(120)} />);
    const chart = screen.getByTestId('daily-energy-chart');
    Object.defineProperty(chart, 'getBoundingClientRect', {
      value: () => ({ left: 0, width: 960 }),
    });
    const fullLabelCount = screen.getAllByTestId('daily-charge-axis-label').length;
    const pointerEvent = (type: string, clientX: number) => {
      const event = new MouseEvent(type, { bubbles: true, clientX });
      Object.defineProperty(event, 'pointerId', { value: 2 });
      fireEvent(chart, event);
    };

    pointerEvent('pointerdown', 75);
    pointerEvent('pointermove', 145);
    pointerEvent('pointerup', 145);
    expect(screen.getAllByTestId('daily-charge-axis-label')).toHaveLength(
      screen.getAllByTestId('daily-energy-bar').length,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    expect(screen.getAllByTestId('daily-charge-axis-label')).toHaveLength(fullLabelCount);
  });

  it('uses the same adaptive policy for stacked session totals', () => {
    const daily = makeDays(105);
    const dailySessions = daily.map((day, index) => ({
      session_id: `session-${index}`,
      day_local: day.day_local,
      day_start: day.day_start,
      started_at: `${day.day_local}T12:00:00Z`,
      energy_added_kwh: day.total_energy_kwh,
      cost_usd: null,
      charger_type: 'ac',
      location_name: 'Home',
    }));
    const { container } = render(<DailyChargeSessionsChart daily={daily} dailySessions={dailySessions} />);

    expect(screen.getAllByTestId('daily-charge-axis-label').length).toBeLessThan(daily.length);
    expect(screen.getAllByTestId('daily-charge-value-label').length).toBeLessThan(daily.length);
    expect(container.querySelectorAll('[data-testid="daily-charge-stack"]')).toHaveLength(daily.length);
    expect(screen.getByRole('button', { name: /999 kWh across 1 session/i })).toHaveAttribute('tabindex', '0');
  });
});
