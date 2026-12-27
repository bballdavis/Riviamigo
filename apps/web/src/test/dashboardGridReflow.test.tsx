import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DashboardGrid,
  orderWidgetsForReading,
  reflowColumnSpan,
  reflowColumnSpans,
} from '../../../../packages/dashboards/src/DashboardGrid';
import { useTableFit } from '@riviamigo/ui/hooks';
import type { WidgetInstance } from '@riviamigo/dashboards';
import { registerWidget } from '../../../../packages/dashboards/src/registry';

vi.mock('../../../../packages/dashboards/src/WidgetHost', () => ({
  WidgetHost: ({ instance }: { instance: { id: string; definitionId: string } }) => (
    <div data-testid={`widget-host-${instance.id}`}>{instance.definitionId}</div>
  ),
}));

const CTX = {
  vehicleId: 'vehicle-1',
  from: '2026-06-01T00:00:00Z',
  to: '2026-06-10T00:00:00Z',
};

function widget(
  id: string,
  componentType: WidgetInstance['componentType'],
  layout: WidgetInstance['layout'],
): WidgetInstance {
  return { id, componentType, definitionId: `${id}-definition`, layout, options: {} } as WidgetInstance;
}

describe('reflowColumnSpan', () => {
  it.each([
    [{ w: 1, h: 2 }, 4],
    [{ w: 2, h: 4 }, 4],
    [{ w: 3, h: 2 }, 6],
    [{ w: 4, h: 8 }, 6],
    [{ w: 6, h: 2 }, 6],
    [{ w: 6, h: 3 }, 6],
    [{ w: 6, h: 4 }, 12],
    [{ w: 5, h: 8 }, 12],
    [{ w: 8, h: 2 }, 12],
    [{ w: 12, h: 7 }, 12],
  ])('gives a %o widget %i of 12 columns', (size, span) => {
    expect(reflowColumnSpan(size)).toBe(span);
  });
});

describe('reflowColumnSpans', () => {
  const row = (...widths: number[]) => widths.map((w, index) => widget(String(index), 'sensor', { x: 0, y: index, w, h: 2 }));

  it.each([
    ['five half-width chips leave the last one the whole row', row(4, 4, 6, 4, 6), [6, 6, 6, 6, 12]],
    ['the Trips cards, three over two, leave the fifth the whole row', row(4, 4, 4, 6, 6), [6, 6, 6, 6, 12]],
    ['a lone chip above a full-width widget fills its row', row(4, 12, 4, 4), [12, 12, 6, 6]],
    ['an uneven row is shared equally', row(2, 2, 12, 2, 4), [6, 6, 12, 6, 6]],
    ['full rows stay as they are', row(2, 2, 2, 4, 4), [4, 4, 4, 6, 6]],
    ['nothing to lay out', [], []],
  ])('%s', (_name, widgets, spans) => {
    expect(reflowColumnSpans(widgets)).toEqual(spans);
  });
});

describe('DashboardGrid', () => {
  const widgets = [
    widget('chart', 'chart', { x: 0, y: 9, w: 12, h: 10 }),
    widget('right', 'sensor', { x: 6, y: 7, w: 6, h: 2 }),
    widget('left', 'sensor', { x: 0, y: 7, w: 6, h: 2 }),
    widget('top', 'custom', { x: 0, y: 0, w: 12, h: 7 }),
  ];

  it('puts widgets in reading order, top to bottom and then left to right', () => {
    expect(orderWidgetsForReading(widgets).map((item) => item.id)).toEqual(['top', 'left', 'right', 'chart']);

    const { container } = render(<DashboardGrid widgets={widgets} ctx={CTX} />);
    const cells = Array.from(container.querySelectorAll('[data-widget-id]'));
    expect(cells.map((cell) => cell.getAttribute('data-widget-id'))).toEqual(['top', 'left', 'right', 'chart']);
  });

  it('puts a tall card ahead of the chips that start on its row', () => {
    const chargingLike = [
      widget('sessions', 'sensor', { x: 0, y: 0, w: 3, h: 2 }),
      widget('energy', 'sensor', { x: 3, y: 0, w: 3, h: 2 }),
      widget('cost', 'sensor', { x: 3, y: 2, w: 3, h: 2 }),
      widget('cycles', 'sensor', { x: 0, y: 2, w: 3, h: 2 }),
      widget('card', 'custom', { x: 6, y: 0, w: 6, h: 6 }),
      widget('chart', 'chart', { x: 0, y: 6, w: 12, h: 11 }),
    ];
    expect(orderWidgetsForReading(chargingLike).map((item) => item.id)).toEqual([
      'card', 'sessions', 'energy', 'cycles', 'cost', 'chart',
    ]);
  });

  it('gives every cell its saved placement, its reflow span and its heights', () => {
    const { container } = render(<DashboardGrid widgets={widgets} ctx={CTX} />);
    const grid = container.querySelector('[data-dashboard-grid="view"]') as HTMLElement;
    expect(grid.parentElement?.className).toContain('@container/dashboard');
    expect(grid.style.getPropertyValue('--dashboard-row-height')).toBe('40px');

    const right = container.querySelector('[data-widget-id="right"]') as HTMLElement;
    expect(right.style.getPropertyValue('--dashboard-layout-column')).toBe('7 / span 6');
    expect(right.style.getPropertyValue('--dashboard-layout-row')).toBe('8 / span 2');
    expect(right.style.getPropertyValue('--dashboard-reflow-span')).toBe('6');
    expect(right.style.getPropertyValue('--dashboard-stack-height')).toBe('80px');
    expect(right.style.getPropertyValue('--dashboard-cell-height')).toBe('96px');

    const chart = container.querySelector('[data-widget-id="chart"]') as HTMLElement;
    expect(chart.style.getPropertyValue('--dashboard-reflow-span')).toBe('12');
    expect(chart.style.getPropertyValue('--dashboard-stack-height')).toBe('400px');
    expect(chart.style.getPropertyValue('--dashboard-cell-height')).toBe('544px');
  });

  it('gives charts a definite height and lets other widgets grow below the layout tier', () => {
    const { container } = render(<DashboardGrid widgets={widgets} ctx={CTX} />);
    const chart = container.querySelector('[data-widget-id="chart"]') as HTMLElement;
    const sensor = container.querySelector('[data-widget-id="left"]') as HTMLElement;

    expect(chart.className).toContain('h-[var(--dashboard-stack-height)]');
    expect(chart.className).toContain('@min-[58rem]/dashboard:h-auto');
    expect(sensor.className).toContain('min-h-[var(--dashboard-cell-height)]');
    expect(sensor.className).not.toContain(' h-[var(');
    expect(screen.getByTestId('widget-host-left')).toBeInTheDocument();
  });
});

describe('DashboardGrid rows that grow to fit', () => {
  registerWidget({
    componentType: 'custom',
    definitionId: 'grows-definition',
    title: 'Grows',
    defaultSize: { w: 12, h: 12 },
    minSize: { w: 6, h: 6 },
    growsToFit: true,
    component: () => null,
  });

  const widgets = [
    widget('chart', 'chart', { x: 0, y: 0, w: 12, h: 4 }),
    widget('sensor', 'sensor', { x: 0, y: 4, w: 12, h: 2 }),
    widget('grows', 'custom', { x: 0, y: 6, w: 12, h: 12 }),
  ];

  it('lets the layout-tier rows grow past their saved height', () => {
    const { container } = render(<DashboardGrid widgets={widgets} ctx={CTX} />);
    const grid = container.querySelector('[data-dashboard-grid="view"]') as HTMLElement;

    expect(grid.className).toContain('@min-[58rem]/dashboard:auto-rows-[minmax(var(--dashboard-row-height),auto)]');
  });

  it('lets only a widget that grows to fit set the height of the rows it spans', () => {
    const { container } = render(<DashboardGrid widgets={widgets} ctx={CTX} />);
    const cell = (id: string) => container.querySelector(`[data-widget-id="${id}"]`) as HTMLElement;

    // A table with a long page of rows needs its rows to grow, or it runs
    // past its cell over the widgets and the page footer below it.
    expect(cell('grows')).toHaveAttribute('data-grows-to-fit', 'true');
    expect(cell('grows').className).not.toContain('contain:size');

    // Every other cell fills the rows it spans, as it did with fixed rows.
    for (const id of ['chart', 'sensor']) {
      expect(cell(id)).not.toHaveAttribute('data-grows-to-fit');
      expect(cell(id).className).toContain('@min-[58rem]/dashboard:[contain:size]');
    }
  });

  it('never lets a chart grow its rows, whatever its definition says', () => {
    registerWidget({
      componentType: 'chart',
      definitionId: 'grows-chart-definition',
      title: 'Grows chart',
      defaultSize: { w: 12, h: 4 },
      minSize: { w: 4, h: 3 },
      growsToFit: true,
      component: () => null,
    });
    const { container } = render(
      <DashboardGrid widgets={[widget('grows-chart', 'chart', { x: 0, y: 0, w: 12, h: 4 })]} ctx={CTX} />,
    );
    const cell = container.querySelector('[data-widget-id="grows-chart"]') as HTMLElement;

    expect(cell).not.toHaveAttribute('data-grows-to-fit');
    expect(cell.className).toContain('@min-[58rem]/dashboard:[contain:size]');
  });
});

function TableFitProbe({ minRem }: { minRem: number }) {
  const { ref, showCards, phone } = useTableFit(minRem);
  return <div ref={ref} data-testid="probe" data-cards={String(showCards)} data-phone={String(phone)} />;
}

function stubWidth(width: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width, height: 100, top: 0, left: 0, right: width, bottom: 100, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
}

function stubPhone(matches: boolean) {
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as MediaQueryList);
}

describe('useTableFit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows cards when the widget is narrower than its table, whatever the viewport', () => {
    stubPhone(false);
    stubWidth(624);
    render(<TableFitProbe minRem={56} />);
    expect(screen.getByTestId('probe')).toHaveAttribute('data-cards', 'true');
    expect(screen.getByTestId('probe')).toHaveAttribute('data-phone', 'false');
  });

  it('shows the table once the widget is wide enough for it', () => {
    stubPhone(false);
    stubWidth(965);
    render(<TableFitProbe minRem={56} />);
    expect(screen.getByTestId('probe')).toHaveAttribute('data-cards', 'false');
  });

  it('decides again when the width the table needs changes', () => {
    // 920px holds a 56rem (896px) table but not a 59rem (944px) one, as when
    // the trips table gains its Tags column.
    stubPhone(false);
    stubWidth(920);
    const { rerender } = render(<TableFitProbe minRem={56} />);
    expect(screen.getByTestId('probe')).toHaveAttribute('data-cards', 'false');
    rerender(<TableFitProbe minRem={59} />);
    expect(screen.getByTestId('probe')).toHaveAttribute('data-cards', 'true');
  });

  it('falls back to the phone viewport until the widget has a width', () => {
    stubWidth(0);
    stubPhone(true);
    const { unmount } = render(<TableFitProbe minRem={56} />);
    expect(screen.getByTestId('probe')).toHaveAttribute('data-cards', 'true');
    unmount();

    stubPhone(false);
    render(<TableFitProbe minRem={56} />);
    expect(screen.getByTestId('probe')).toHaveAttribute('data-cards', 'false');
  });
});
