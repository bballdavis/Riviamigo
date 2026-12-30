/**
 * A Charts section's Available charts when it has a Group: the dropdown lists
 * only the ticked charts, and a list saved before that worked still lists all.
 */
import React from 'react';
import { fireEvent, render as baseRender, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDefinitionV1, ChartRecord } from '@riviamigo/types';
import {
  DEFAULT_DASHBOARDS,
  DashboardRenderer,
  exportDashboardYaml,
  importDashboardYaml,
  type DashboardConfig,
  type WidgetInstance,
} from '@riviamigo/dashboards';
import chartSeeds from '../../../../packages/dashboards/src/charts/defaults/defaults.json';
import { WidgetEditForm } from '../../../../packages/dashboards/src/editor/WidgetEditForm';

const mocks = vi.hoisted(() => ({
  charts: (() => []) as (placement: string) => unknown[],
  query: {} as Record<string, unknown>,
  favorites: {} as Record<string, string>,
}));

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/hooks')>();
  const empty = { data: undefined, isLoading: false, isFetching: false };
  return {
    ...actual,
    useEffectiveCharts: (placement: string | null) => ({
      data: placement ? mocks.charts(placement) : undefined,
      isLoading: false,
      isError: false,
      ...mocks.query,
    }),
    useDashboardChartFavorites: () => ({
      data: { chart_favorites: mocks.favorites },
      isSuccess: true,
      isLoading: false,
    }),
    useUpdateDashboardChartFavorite: () => ({ mutate: vi.fn() }),
    useChartDatasets: () => ({ datasets: [], isLoading: false, isFetching: false, isPartial: false, errors: [] }),
    useVehicles: () => ({ data: [] }),
    useMetricCatalog: () => ({ data: [] }),
    useMetricValue: () => empty,
    useMetricSeries: () => ({ data: [] }),
    useMetricBatch: () => ({ data: { values: [], series: [] }, isFetching: false }),
    useBatteryHealth: () => ({ data: { battery_health_pct: 92 }, isLoading: false }),
    useChargingSummary: () => empty,
    useEfficiencySummary: () => empty,
    useCurrentVehicleStatus: () => empty,
  };
});

const DASHBOARD_ID = '11111111-1111-4111-8111-111111111111';
const SECTION_ID = '33333333-3333-4333-8333-333333333333';
const CARD_ID = '22222222-2222-4222-8222-222222222222';
const BATTERY = [
  'Battery Capacity by Mileage',
  'Battery Health',
  'Daily Phantom Drain',
  'Projected Range by Mileage',
  'State of Charge',
];
/** What the built-in Battery page has always saved: three of the group's five charts. */
const OLD_LIST = {
  page: 'battery',
  chartId: 'projected-range-mileage',
  chartIds: ['phantom-drain', 'battery-capacity-mileage', 'projected-range-mileage'],
  showPicker: true,
};

function record(slug: string, overrides: Partial<ChartRecord> = {}): ChartRecord {
  const seed = chartSeeds.find((candidate) => candidate.slug === slug) ?? chartSeeds[0]!;
  return {
    id: `chart-${slug}`,
    ownerId: null,
    slug,
    name: seed.name,
    description: seed.description,
    isDefault: true,
    isLocked: false,
    isEnabled: true,
    config: seed.definition as ChartDefinitionV1,
    ...overrides,
  };
}

function groupCharts(placement: string) {
  return chartSeeds
    .filter((seed) => seed.definition.placements.some((entry) => entry.dashboardSlug === placement))
    .map((seed) => record(seed.slug));
}

const personal = () => record('my-pack-temps', { name: 'My Pack Temperatures', ownerId: 'user-1' });

function section(options: Record<string, unknown>): WidgetInstance {
  return {
    id: SECTION_ID,
    componentType: 'chart',
    definitionId: 'catalog',
    title: 'Battery Charts',
    layout: { x: 0, y: 2, w: 12, h: 8 },
    options,
  };
}

function dashboard(options: Record<string, unknown>, linkedSlug = 'battery-degradation'): DashboardConfig {
  return {
    schemaVersion: 2,
    id: DASHBOARD_ID,
    slug: 'battery',
    name: 'Battery',
    isDefault: false,
    isLocked: false,
    ownerId: null,
    controls: { dateRange: true },
    widgets: [
      {
        id: CARD_ID,
        componentType: 'sensor',
        definitionId: 'battery_health_pct',
        title: 'Battery Health',
        layout: { x: 0, y: 0, w: 3, h: 2 },
        options: { linkedChart: { sectionWidgetId: SECTION_ID, chartSlug: linkedSlug } },
      },
      section(options),
    ],
  };
}

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  return baseRender(ui, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

/** Renders the widget's settings and keeps what they save. */
function openSettings(options: Record<string, unknown>) {
  const saved = { options };
  function Settings() {
    const [widget, setWidget] = React.useState(section(options));
    return (
      <WidgetEditForm
        widget={widget}
        onClose={() => undefined}
        dashboardSlug="battery"
        onChange={(next) => {
          saved.options = next.options ?? {};
          setWidget(next);
        }}
      />
    );
  }
  const view = render(<Settings />);
  return { saved, close: view.unmount, rerender: () => view.rerender(<Settings />) };
}

function checkbox(name: string) {
  return screen
    .getAllByRole<HTMLInputElement>('checkbox')
    .find((box) => box.closest('label')?.querySelector('.font-medium')?.textContent === name)!;
}

function boxes(ticked: boolean) {
  return screen
    .getAllByRole<HTMLInputElement>('checkbox')
    .filter((box) => box.checked === ticked)
    .map((box) => box.closest('label')!.querySelector('.font-medium')!.textContent)
    .sort();
}

function pick(field: string, option: string) {
  fireEvent.click(screen.getByRole('button', { name: field }));
  fireEvent.click(screen.getByRole('option', { name: option }));
}

/** The section's chart on screen and its dropdown, on the saved page. */
function viewPage(options: Record<string, unknown>, config = dashboard(options)) {
  const view = render(
    <DashboardRenderer
      config={config}
      ctx={{
        vehicleId: 'vehicle-1',
        dashboardSlug: config.slug,
        dashboardConfigId: config.id,
        from: '2026-05-01T00:00:00Z',
        to: '2026-05-07T00:00:00Z',
      }}
    />
  );
  const id = config.widgets.find((widget) => widget.componentType === 'chart')!.id;
  const cell = view.container.querySelector<HTMLElement>(`[data-widget-id="${id}"]`)!;
  const picker = within(cell).queryByRole('button', { name: 'Chart' });
  if (!picker) {
    // With one chart there is nothing to pick, so there is no dropdown.
    view.unmount();
    return { shown: null, listed: [], linked: false };
  }
  const shown = picker.textContent;
  fireEvent.click(picker);
  const listed = screen
    .getAllByRole('option')
    .map((option) => option.textContent)
    .sort();
  const linked = screen.queryAllByTestId('sensor-chip-link').length > 0;
  view.unmount();
  return { shown, listed, linked };
}

beforeEach(() => {
  mocks.charts = groupCharts;
  mocks.query = {};
  mocks.favorites = {};
});

describe('Available charts with a Group', () => {
  it('lists only the ticked charts once one is unticked', () => {
    const { saved, close } = openSettings(OLD_LIST);
    fireEvent.click(checkbox('State of Charge'));
    expect(boxes(false)).toEqual(['State of Charge']);
    close();

    expect(saved.options.chartIdsNarrowed).toBe(true);
    expect(viewPage(saved.options).listed).toEqual(BATTERY.filter((name) => name !== 'State of Charge'));
  });

  it('ticks and lists every chart for a partial list saved before it applied', () => {
    const { close } = openSettings(OLD_LIST);
    expect(boxes(true)).toEqual(BATTERY);
    expect(screen.getByText('5 selected')).toBeInTheDocument();
    close();
    expect(viewPage(OLD_LIST)).toEqual({ shown: 'Projected Range by Mileage', listed: BATTERY, linked: true });
  });

  it('does not start narrowing an old page when another setting is saved', () => {
    const { saved, close } = openSettings(OLD_LIST);
    pick('Default chart', 'State of Charge');
    fireEvent.click(screen.getByRole('switch', { name: 'Show chart dropdown inside widget' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Show chart dropdown inside widget' }));
    close();
    expect(saved.options).not.toHaveProperty('chartIdsNarrowed');
    expect(viewPage(saved.options)).toEqual({ shown: 'State of Charge', listed: BATTERY, linked: true });
  });

  it.each(DEFAULT_DASHBOARDS.filter((page) => page.widgets.some((widget) => widget.componentType === 'chart')))(
    'ticks every chart of its group on the built-in $slug page',
    (page) => {
      const chart = page.widgets.find((widget) => widget.componentType === 'chart')!;
      const names = groupCharts(chart.options!.page as string).map((item) => item.name).sort();
      const { close } = openSettings(chart.options!);
      expect(boxes(true)).toEqual(names);
      expect(boxes(false)).toEqual([]);
      close();
      expect(viewPage({}, { ...page, widgets: [chart] }).listed).toEqual(names);
    }
  );

  it('offers personal charts, ticked, and one can be the default', () => {
    mocks.charts = (placement) => [...groupCharts(placement), personal()];
    const { saved, close } = openSettings(OLD_LIST);
    expect(boxes(true)).toContain('My Pack Temperatures');
    pick('Default chart', 'My Pack Temperatures');
    close();
    expect(viewPage(saved.options).shown).toContain('My Pack Temperatures');
  });

  it('leaves a chart added after narrowing unticked, and follows the group again once all are ticked', () => {
    const first = openSettings(OLD_LIST);
    fireEvent.click(checkbox('State of Charge'));
    first.close();

    mocks.charts = (placement) => [...groupCharts(placement), personal()];
    expect(viewPage(first.saved.options).listed).not.toContain('My Pack Temperatures');
    const second = openSettings(first.saved.options);
    expect(boxes(false)).toEqual(['My Pack Temperatures', 'State of Charge']);
    fireEvent.click(checkbox('My Pack Temperatures'));
    expect(second.saved.options.chartIdsNarrowed).toBe(true);
    fireEvent.click(checkbox('State of Charge'));
    second.close();
    expect(second.saved.options).not.toHaveProperty('chartIds');
    expect(second.saved.options).not.toHaveProperty('chartIdsNarrowed');
  });

  it('keeps a ticked chart that is disabled for now', () => {
    const narrowed = { ...OLD_LIST, chartIds: ['soc-history', 'phantom-drain', 'battery-degradation'], chartIdsNarrowed: true };
    mocks.charts = (placement) =>
      groupCharts(placement).map((chart) => (chart.slug === 'soc-history' ? { ...chart, isEnabled: false } : chart));
    const { saved, close } = openSettings(narrowed);
    expect(checkbox('State of Charge')).toBeUndefined();
    fireEvent.click(checkbox('Battery Health'));
    close();
    mocks.charts = groupCharts;
    expect(viewPage(saved.options).listed).toEqual(['Daily Phantom Drain', 'State of Charge']);
  });

  it('moves the default when it is unticked, and always keeps one chart', () => {
    const { saved, close } = openSettings(OLD_LIST);
    fireEvent.click(checkbox('Projected Range by Mileage'));
    expect(saved.options.chartId).not.toBe('projected-range-mileage');
    const shown = screen.getByRole('button', { name: 'Default chart' }).textContent;
    for (const name of BATTERY) if (name !== shown && checkbox(name).checked) fireEvent.click(checkbox(name));
    fireEvent.click(checkbox(shown!));
    expect(boxes(true)).toEqual([shown]);
    close();
    expect(saved.options.chartIds).toEqual([saved.options.chartId]);
    expect(viewPage(saved.options).listed).toEqual([]);
  });

  it('lists the whole group when none of the chosen charts are available to the viewer', () => {
    expect(viewPage({ ...OLD_LIST, chartIds: ['someone-elses-chart'], chartIdsNarrowed: true }).listed).toEqual(BATTERY);
  });

  it('starts over with every chart when the Group changes or is cleared', () => {
    const narrowed = { ...OLD_LIST, chartIds: ['soc-history'], chartIdsNarrowed: true };
    const { saved, close } = openSettings(narrowed);
    pick('Chart group', 'Battery');
    expect(saved.options).toEqual(narrowed);
    pick('Chart group', 'Charging');
    expect(boxes(true)).toEqual(groupCharts('charging').map((chart) => chart.name).sort());
    pick('Chart group', 'All charts');
    close();
    expect(saved.options).toEqual({ chartId: OLD_LIST.chartId, showPicker: true });
    expect(viewPage(saved.options).listed).toHaveLength(chartSeeds.length);
  });

  it('waits for the new group before offering its charts', () => {
    mocks.query = { isPlaceholderData: true };
    openSettings(OLD_LIST);
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    expect(screen.getByText('Loading charts…')).toBeInTheDocument();
  });

  it('treats a card link and a starred chart that are unticked as absent until they are ticked again', () => {
    mocks.favorites = { [`battery:${DASHBOARD_ID}:${SECTION_ID}`]: 'battery-degradation' };
    expect(viewPage(OLD_LIST)).toMatchObject({ shown: 'Battery Health', linked: true });
    const { saved, close } = openSettings(OLD_LIST);
    fireEvent.click(checkbox('Battery Health'));
    expect(saved.options.chartId).toBe('projected-range-mileage');
    close();
    expect(viewPage(saved.options)).toMatchObject({ shown: 'Projected Range by Mileage', linked: false });
  });

  it('keeps old and chosen lists apart through export and import', () => {
    const narrowed = { ...OLD_LIST, chartIdsNarrowed: true };
    for (const options of [OLD_LIST, narrowed]) {
      const imported = importDashboardYaml(exportDashboardYaml(dashboard(options)));
      expect(imported.widgets[1]!.options).toEqual(options);
    }
    expect(viewPage(narrowed)).toMatchObject({ listed: BATTERY.filter((name) => name !== 'Battery Health' && name !== 'State of Charge'), linked: false });
  });
});
