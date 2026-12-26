/**
 * Linked charts (issue #219): a sensor card that opens a chart in a Charts
 * section on the same dashboard.
 *
 * Covers the stored option's sanitizing, the Linked chart editor states, the
 * view-mode activation (which must not touch the section's Default chart or
 * the viewer's favorite), stale links, and edit-mode inertness.
 */
import React from 'react';
import { cleanup, fireEvent, render as baseRender, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDefinitionV1, ChartRecord } from '@riviamigo/types';
import chartSeeds from '../../../../packages/dashboards/src/charts/defaults/defaults.json';
import { DEFAULT_DASHBOARDS, DashboardRenderer, type DashboardConfig, type WidgetInstance } from '@riviamigo/dashboards';
import {
  ChartLinkResolver,
  DashboardChartLinkProvider,
  readLinkedChart,
} from '../../../../packages/dashboards/src/widgets/chart/chartLinks';
import { setTableSort, useTableSort } from '../../../../packages/dashboards/src/tables/tableSortStore';
import { mergeUnitPreferences } from '@riviamigo/ui/lib/utils';
import {
  LinkedChartField,
  NO_CHART_SECTION_NOTE,
} from '../../../../packages/dashboards/src/editor/LinkedChartField';
import { WidgetEditForm } from '../../../../packages/dashboards/src/editor/WidgetEditForm';
import GridEditor from '../../../../packages/dashboards/src/GridEditor';
import { SensorChipCard } from '../../../../packages/dashboards/src/widgets/sensor/SensorChipCard';

const mocks = vi.hoisted(() => ({
  effectiveCalls: [] as Array<string | null>,
  effectiveCharts: null as null | ((placement: string | null) => unknown[]),
  favorites: { chart_favorites: {} as Record<string, string | null> },
  updateFavorite: vi.fn(),
}));

vi.mock('uplot', () => {
  const UPlot = class {
    constructor(_opts: unknown, _data: unknown, _root: HTMLElement) {}
    destroy() {}
    setData() {}
    setSize() {}
    cursor = { idx: null, left: 0, top: 0 };
    width = 400;
  };
  (UPlot as unknown as Record<string, unknown>).paths = { bars: () => () => null };
  return { default: UPlot };
});

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/hooks')>();
  const empty = { data: undefined, isLoading: false, isFetching: false };
  return {
    ...actual,
    useEffectiveCharts: (placement: string | null) => {
      mocks.effectiveCalls.push(placement);
      if (!placement) return { data: undefined, isLoading: false, isError: false };
      return { data: mocks.effectiveCharts?.(placement) ?? [], isLoading: false, isError: false };
    },
    useDashboardChartFavorites: () => ({ data: mocks.favorites, isSuccess: true, isLoading: false }),
    useUpdateDashboardChartFavorite: () => ({ mutate: mocks.updateFavorite }),
    useChartDatasets: () => ({
      datasets: [],
      isLoading: false,
      isFetching: false,
      isPartial: false,
      errors: [],
    }),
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

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  return baseRender(ui, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

const DASHBOARD_ID = '11111111-1111-4111-8111-111111111111';
const CARD_ID = '22222222-2222-4222-8222-222222222222';
const BATTERY_SECTION_ID = '33333333-3333-4333-8333-333333333333';
const CHARGING_SECTION_ID = '44444444-4444-4444-8444-444444444444';
const MISSING_SECTION_ID = '55555555-5555-4555-8555-555555555555';

function chartRecord(
  slug: string,
  overrides: Partial<Pick<ChartRecord, 'name' | 'ownerId' | 'isEnabled'>> & { placements?: string[] } = {}
): ChartRecord {
  const seed = chartSeeds.find((candidate) => candidate.slug === slug) ?? chartSeeds[0]!;
  const config = seed.definition as ChartDefinitionV1;
  return {
    id: `chart-${slug}`,
    ownerId: overrides.ownerId ?? null,
    slug,
    name: overrides.name ?? seed.name,
    description: seed.description,
    isDefault: overrides.ownerId == null,
    isLocked: false,
    isEnabled: overrides.isEnabled ?? true,
    config: {
      ...config,
      placements: (overrides.placements ?? config.placements.map((placement) => placement.dashboardSlug)).map(
        (dashboardSlug) => ({ dashboardSlug })
      ),
    },
  } as ChartRecord;
}

/** Bundled charts by placement, plus a personal chart assigned to Battery and a disabled one. */
function effectiveChartsFor(placement: string | null) {
  const bundled = chartSeeds
    .filter((seed) => seed.definition.placements.some((entry) => entry.dashboardSlug === placement))
    .map((seed) => chartRecord(seed.slug));
  if (placement !== 'battery') return bundled;
  return [
    ...bundled,
    chartRecord('my-pack-temps', { name: 'My Pack Temperatures', ownerId: 'user-1', placements: ['battery'] }),
    chartRecord('retired-chart', { name: 'Retired Chart', isEnabled: false, placements: ['battery'] }),
  ];
}

function sensorCard(options: Record<string, unknown> = {}): WidgetInstance {
  return {
    id: CARD_ID,
    componentType: 'sensor',
    definitionId: 'battery_health_pct',
    title: 'Battery Health',
    layout: { x: 0, y: 0, w: 3, h: 2 },
    options,
  };
}

function chartSection(id: string, page: 'battery' | 'charging', title: string, y = 2): WidgetInstance {
  return {
    id,
    componentType: 'chart',
    definitionId: 'catalog',
    title,
    layout: { x: 0, y, w: 12, h: 8 },
    options: { page, chartId: page === 'battery' ? 'projected-range-mileage' : 'charge-level', showPicker: true },
  };
}

function dashboard(widgets: WidgetInstance[]): DashboardConfig {
  return {
    schemaVersion: 2,
    id: DASHBOARD_ID,
    slug: 'battery',
    name: 'Battery',
    isDefault: true,
    isLocked: false,
    ownerId: null,
    controls: { dateRange: true },
    widgets,
  };
}

const CTX = {
  vehicleId: 'vehicle-1',
  dashboardSlug: 'battery',
  dashboardConfigId: DASHBOARD_ID,
  from: '2026-05-01T00:00:00Z',
  to: '2026-05-07T00:00:00Z',
};

const FAVORITE_KEY = `battery:${DASHBOARD_ID}:${BATTERY_SECTION_ID}`;
const originalMatchMedia = window.matchMedia;
const originalScrollIntoView = Element.prototype.scrollIntoView;

function setReducedMotion(reduce: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reduce : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

beforeEach(() => {
  mocks.effectiveCalls.length = 0;
  mocks.effectiveCharts = effectiveChartsFor;
  mocks.favorites.chart_favorites = {};
  mocks.updateFavorite.mockClear();
  setReducedMotion(false);
});

afterEach(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: originalMatchMedia });
  Element.prototype.scrollIntoView = originalScrollIntoView;
  vi.restoreAllMocks();
});

describe('linked chart option', () => {
  it('reads a well-formed link and trims the chart slug', () => {
    expect(
      readLinkedChart({ linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: ' soc-history ' } })
    ).toEqual({ sectionWidgetId: BATTERY_SECTION_ID, chartSlug: 'soc-history' });
  });

  it.each([
    ['no options', undefined],
    ['no link', {}],
    ['a string link', { linkedChart: 'soc-history' }],
    ['a section that is not a widget id', { linkedChart: { sectionWidgetId: 'charts', chartSlug: 'soc-history' } }],
    ['an empty chart', { linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: '  ' } }],
    ['a missing chart', { linkedChart: { sectionWidgetId: BATTERY_SECTION_ID } }],
    ['a numeric chart', { linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: 7 } }],
  ])('treats %s as no link', (_name, options) => {
    expect(readLinkedChart(options)).toBeNull();
  });
});

describe('Linked chart editor', () => {
  function renderField(widgets: WidgetInstance[], options: Record<string, unknown> = {}) {
    const onChange = vi.fn();
    render(
      <LinkedChartField options={options} dashboardWidgets={widgets} dashboardSlug="battery" onChange={onChange} />
    );
    return onChange;
  }

  function openChartList() {
    fireEvent.click(screen.getByRole('button', { name: 'Linked chart' }));
    return within(screen.getByRole('listbox', { name: 'Linked chart' }))
      .getAllByRole('option')
      .map((option) => option.textContent);
  }

  it('is disabled and says why when the dashboard has no Charts section', () => {
    renderField([sensorCard()]);
    expect(screen.getByRole('button', { name: 'Linked chart section' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Linked chart' })).toBeDisabled();
    expect(screen.getByText(NO_CHART_SECTION_NOTE)).toBeInTheDocument();
    expect(NO_CHART_SECTION_NOTE).toBe('Add a Charts widget to this dashboard to link a chart.');
    // Nothing to list, so no chart catalog is fetched.
    expect(mocks.effectiveCalls).toEqual([]);
  });

  it('preselects the only Charts section and lists its charts, including personal ones', () => {
    const onChange = renderField([sensorCard(), chartSection(BATTERY_SECTION_ID, 'battery', 'Battery Charts')]);
    expect(screen.getByRole('button', { name: 'Linked chart section' })).toHaveTextContent('Battery Charts');
    const charts = openChartList();
    expect(charts).toEqual(
      expect.arrayContaining(['No linked chart', 'Battery Health', 'State of Charge', 'My Pack Temperatures'])
    );
    // Disabled charts and other groups' charts are not offered.
    expect(charts).not.toContain('Retired Chart');
    expect(charts).not.toContain('Charge Level');

    fireEvent.click(screen.getByRole('option', { name: 'Battery Health' }));
    expect(onChange).toHaveBeenLastCalledWith({
      sectionWidgetId: BATTERY_SECTION_ID,
      chartSlug: 'battery-degradation',
    });
  });

  it('offers a fixed section only its Available charts', () => {
    const fixed: WidgetInstance = {
      ...chartSection(BATTERY_SECTION_ID, 'battery', 'Picked Charts'),
      options: { chartIds: ['soc-history', 'phantom-drain'], chartId: 'soc-history', showPicker: true },
    };
    renderField([sensorCard(), fixed]);
    expect(openChartList()).toEqual(['No linked chart', 'Daily Phantom Drain', 'State of Charge']);
  });

  it('with several sections, lists the charts of the section chosen', () => {
    const onChange = renderField([
      sensorCard(),
      chartSection(BATTERY_SECTION_ID, 'battery', 'Battery Charts', 2),
      chartSection(CHARGING_SECTION_ID, 'charging', 'Charging Charts', 10),
    ]);
    expect(screen.getByRole('button', { name: 'Linked chart section' })).toHaveTextContent('Choose a section');
    expect(screen.getByRole('button', { name: 'Linked chart' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Linked chart section' }));
    fireEvent.click(screen.getByRole('option', { name: 'Charging Charts' }));
    let charts = openChartList();
    expect(charts).toContain('Charge Level');
    expect(charts).not.toContain('Battery Health');
    fireEvent.click(screen.getByRole('option', { name: 'Charge Level' }));
    expect(onChange).toHaveBeenLastCalledWith({ sectionWidgetId: CHARGING_SECTION_ID, chartSlug: 'charge-level' });

    fireEvent.click(screen.getByRole('button', { name: 'Linked chart section' }));
    fireEvent.click(screen.getByRole('option', { name: 'Battery Charts' }));
    charts = openChartList();
    expect(charts).toContain('Battery Health');
    expect(charts).not.toContain('Charge Level');
  });

  it('shows a link to a removed section as missing and can remove it', () => {
    const onChange = renderField([sensorCard(), chartSection(BATTERY_SECTION_ID, 'battery', 'Battery Charts')], {
      linkedChart: { sectionWidgetId: MISSING_SECTION_ID, chartSlug: 'soc-history' },
    });
    expect(screen.getByTestId('linked-chart-field')).toHaveAttribute('data-state', 'missing');
    expect(screen.getByRole('button', { name: 'Linked chart section' })).toHaveTextContent('Missing section');
    expect(screen.getByTestId('linked-chart-missing')).toHaveTextContent(
      'The linked Charts section is no longer on this dashboard.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove link' }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('shows a link to a chart the section no longer offers as missing', () => {
    renderField([sensorCard(), chartSection(BATTERY_SECTION_ID, 'battery', 'Battery Charts')], {
      linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: 'retired-chart' },
    });
    expect(screen.getByTestId('linked-chart-field')).toHaveAttribute('data-state', 'missing');
    expect(screen.getByRole('button', { name: 'Linked chart' })).toHaveTextContent('Missing chart');
    expect(screen.getByTestId('linked-chart-missing')).toHaveTextContent(
      'The linked chart is no longer offered by this section.'
    );
  });

  it('writes the link into the card options from the widget settings form', () => {
    const onChange = vi.fn();
    render(
      <WidgetEditForm
        widget={sensorCard()}
        onChange={onChange}
        onClose={() => undefined}
        dashboardWidgets={[sensorCard(), chartSection(BATTERY_SECTION_ID, 'battery', 'Battery Charts')]}
        dashboardSlug="battery"
      />
    );
    expect(screen.getByText('Linked chart')).toBeInTheDocument();
    openChartList();
    fireEvent.click(screen.getByRole('option', { name: 'State of Charge' }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: 'soc-history' },
        }),
      })
    );
  });

  it('clears the option when "No linked chart" is chosen', () => {
    const onChange = vi.fn();
    const card = sensorCard({ linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: 'soc-history' } });
    render(
      <WidgetEditForm
        widget={card}
        onChange={onChange}
        onClose={() => undefined}
        dashboardWidgets={[card, chartSection(BATTERY_SECTION_ID, 'battery', 'Battery Charts')]}
        dashboardSlug="battery"
      />
    );
    openChartList();
    fireEvent.click(screen.getByRole('option', { name: 'No linked chart' }));
    expect(onChange.mock.lastCall?.[0].options).not.toHaveProperty('linkedChart');
  });
});

describe('linked card in view mode', () => {
  function renderDashboard(cardOptions: Record<string, unknown>, widgets?: WidgetInstance[]) {
    const updateWidgetOptions = vi.fn();
    const config = dashboard(
      widgets ?? [sensorCard(cardOptions), chartSection(BATTERY_SECTION_ID, 'battery', 'Battery Charts')]
    );
    render(<DashboardRenderer config={config} ctx={{ ...CTX, updateWidgetOptions }} />);
    return { config, updateWidgetOptions };
  }

  const LINK = { linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: 'battery-degradation' } };

  function sectionChart() {
    const cell = document.querySelector<HTMLElement>(`[data-widget-id="${BATTERY_SECTION_ID}"]`)!;
    return within(cell).getByRole('button', { name: 'Chart' });
  }

  it('switches the section to the linked chart without touching its default or the favorite', () => {
    mocks.favorites.chart_favorites[FAVORITE_KEY] = 'soc-history';
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const { config, updateWidgetOptions } = renderDashboard(LINK);
    const before = JSON.stringify(config);

    expect(sectionChart()).toHaveTextContent('State of Charge');
    const link = screen.getByRole('button', { name: 'Show Battery Health chart in Battery Charts' });
    expect(link.tagName).toBe('BUTTON');
    expect(screen.getByTestId('sensor-chip')).toHaveAttribute('data-linked-chart', 'true');
    expect(screen.getByTestId('sensor-chip-link-icon')).toBeInTheDocument();

    fireEvent.click(link);

    expect(sectionChart()).toHaveTextContent('Battery Health');
    expect(mocks.updateFavorite).not.toHaveBeenCalled();
    expect(mocks.favorites.chart_favorites[FAVORITE_KEY]).toBe('soc-history');
    expect(updateWidgetOptions).not.toHaveBeenCalled();
    expect(JSON.stringify(config)).toBe(before);
    // The favorite's star still marks State of Charge, not the linked chart.
    fireEvent.click(sectionChart());
    expect(
      screen.getByRole('button', { name: 'Clear State of Charge as your default chart' })
    ).toBeInTheDocument();
  });

  it('opens Efficiency by Speed from Avg Speed on the built-in Efficiency page', () => {
    const efficiency = DEFAULT_DASHBOARDS.find((item) => item.slug === 'efficiency')!;
    render(<DashboardRenderer config={efficiency} ctx={{ ...CTX, dashboardSlug: 'efficiency' }} />);
    const section = efficiency.widgets.find((widget) => widget.componentType === 'chart')!;
    const picker = () => within(document.querySelector<HTMLElement>(`[data-widget-id="${section.id}"]`)!).getByRole('button', { name: 'Chart' });

    expect(picker()).not.toHaveTextContent('Efficiency by Speed');
    fireEvent.click(screen.getByRole('button', { name: 'Show Efficiency by Speed chart in Efficiency Charts' }));
    expect(picker()).toHaveTextContent('Efficiency by Speed');
  });

  it('opens from the keyboard with Enter and Space', async () => {
    const user = userEvent.setup();
    renderDashboard(LINK);
    const link = screen.getByRole('button', { name: 'Show Battery Health chart in Battery Charts' });

    link.focus();
    await user.keyboard('{Enter}');
    expect(sectionChart()).toHaveTextContent('Battery Health');

    // A manual pick, then Space on the card, switches back to the linked chart.
    fireEvent.click(sectionChart());
    fireEvent.click(screen.getByRole('option', { name: /^State of Charge/ }));
    expect(sectionChart()).toHaveTextContent('State of Charge');
    link.focus();
    await user.keyboard(' ');
    expect(sectionChart()).toHaveTextContent('Battery Health');
  });

  it('opens a personal chart assigned to the section group', () => {
    renderDashboard({ linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: 'my-pack-temps' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show My Pack Temperatures chart in Battery Charts' }));
    expect(sectionChart()).toHaveTextContent('My Pack Temperatures');
  });

  it('scrolls an off-screen section into view, instantly under reduced motion', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const offScreen = this.dataset.widgetId === BATTERY_SECTION_ID;
      return {
        top: offScreen ? 2000 : 0,
        bottom: offScreen ? 2400 : 100,
        height: offScreen ? 400 : 100,
        left: 0,
        right: 100,
        width: 100,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    });
    renderDashboard(LINK);
    const link = screen.getByRole('button', { name: 'Show Battery Health chart in Battery Charts' });

    fireEvent.click(link);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'nearest' });

    setReducedMotion(true);
    fireEvent.click(link);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'auto', block: 'nearest' });
  });

  it('does not scroll a section that is already on screen', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      bottom: 500,
      height: 400,
      left: 0,
      right: 100,
      width: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    renderDashboard(LINK);
    fireEvent.click(screen.getByRole('button', { name: 'Show Battery Health chart in Battery Charts' }));
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(sectionChart()).toHaveTextContent('Battery Health');
  });

  it.each([
    ['its section was removed', { linkedChart: { sectionWidgetId: MISSING_SECTION_ID, chartSlug: 'soc-history' } }],
    ['its chart was disabled', { linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: 'retired-chart' } }],
    ['its chart is not in the section group', { linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: 'charge-level' } }],
    ['the link is malformed', { linkedChart: { sectionWidgetId: 'nope', chartSlug: 'soc-history' } }],
    ['it has no link', {}],
  ])('renders a plain card when %s', (_name, options) => {
    renderDashboard(options);
    expect(screen.getByTestId('sensor-chip')).not.toHaveAttribute('data-linked-chart');
    expect(screen.queryByTestId('sensor-chip-link')).toBeNull();
    expect(screen.queryByTestId('sensor-chip-link-icon')).toBeNull();
    fireEvent.click(screen.getByTestId('sensor-chip'));
    expect(sectionChart()).toHaveTextContent('Projected Range by Mileage');
  });

  it('falls back when the chart was unassigned from the group after linking', () => {
    mocks.effectiveCharts = (placement) =>
      effectiveChartsFor(placement).filter((chart) => (chart as ChartRecord).slug !== 'battery-degradation');
    renderDashboard(LINK);
    expect(screen.queryByTestId('sensor-chip-link')).toBeNull();
  });

  it('does not query a chart catalog for an unlinked card', () => {
    renderDashboard({}, [sensorCard()]);
    expect(mocks.effectiveCalls.filter(Boolean)).toEqual([]);
  });
});

describe('linked card info popup', () => {
  it('opens on hover anywhere, says where a click goes, and a click follows the link', () => {
    const onActivate = vi.fn();
    render(
      <SensorChipCard
        title="Battery Health"
        icon="battery"
        accentBorder={false}
        value={<span>94%</span>}
        info={{ value: '94%', meaning: 'Estimated from charging sessions' }}
        link={{ label: 'Show Battery Health chart in Battery Charts', openLabel: 'Open Battery Health chart', onActivate }}
      />
    );
    const link = screen.getByTestId('sensor-chip-link');
    // The popup says it, so the browser's own label would only repeat it.
    expect(link).not.toHaveAttribute('title');

    fireEvent.pointerEnter(screen.getByText('94%'), { pointerType: 'mouse' });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Estimated from charging sessions');
    expect(screen.getByRole('tooltip')).toHaveTextContent('Click to show Battery Health chart in Battery Charts');

    fireEvent.click(link, { detail: 1 });
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('keeps the browser label on a linked card without a popup', () => {
    render(
      <SensorChipCard
        title="Battery Health"
        icon="battery"
        accentBorder={false}
        value={<span>94%</span>}
        link={{ label: 'Show Battery Health chart in Battery Charts', onActivate: vi.fn() }}
      />
    );
    expect(screen.getByTestId('sensor-chip-link')).toHaveAttribute('title', 'Show Battery Health chart in Battery Charts');
    expect(screen.queryByTestId('info-mark')).not.toBeInTheDocument();
  });
});

describe('linked card in edit mode', () => {
  it('is not a link while editing, and its settings list the section charts', () => {
    const card = sensorCard({ linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: 'battery-degradation' } });
    render(
      <GridEditor
        config={dashboard([card, chartSection(BATTERY_SECTION_ID, 'battery', 'Battery Charts')])}
        ctx={CTX}
        onConfigChange={() => undefined}
      />
    );

    expect(screen.queryByTestId('sensor-chip-link')).toBeNull();
    expect(screen.queryByRole('button', { name: /Show .* chart in/ })).toBeNull();
    expect(screen.getByTestId('sensor-chip')).not.toHaveAttribute('data-linked-chart');

    const cardFrame = document.querySelector<HTMLElement>(`[data-widget-frame="edit"][data-widget-id="${CARD_ID}"]`)!;
    fireEvent.click(within(cardFrame).getByRole('button', { name: 'Edit widget settings' }));
    expect(screen.getByRole('button', { name: 'Linked chart section' })).toHaveTextContent('Battery Charts');
    expect(screen.getByRole('button', { name: 'Linked chart' })).toHaveTextContent('Battery Health');
  });
});

describe('card linked to a table', () => {
  const TABLE_ID = '66666666-6666-4666-8666-666666666666';
  const table: WidgetInstance = {
    id: TABLE_ID,
    componentType: 'custom',
    definitionId: 'trips.table',
    title: 'Trip History',
    layout: { x: 0, y: 2, w: 12, h: 8 },
    options: {},
  };

  beforeEach(() => setTableSort(TABLE_ID, null));

  function TableSortProbe() {
    const sort = useTableSort(TABLE_ID);
    return <output data-testid="table-sort">{sort ? `${sort.columnId}:${sort.desc}` : 'default'}</output>;
  }

  function renderLinked(sort?: { columnId: string; desc: boolean }, widgets?: WidgetInstance[]) {
    const card = sensorCard({ linkedTable: { tableWidgetId: TABLE_ID, ...(sort ? { sort } : {}) } });
    render(
      <DashboardChartLinkProvider widgets={widgets ?? [card, table]} dashboardSlug="trips" rootRef={{ current: document.body }}>
        <TableSortProbe />
        <ChartLinkResolver instance={card}>
          {(link) => (link ? <button type="button" onClick={link.activate}>{link.label}</button> : <span>plain</span>)}
        </ChartLinkResolver>
      </DashboardChartLinkProvider>
    );
  }

  it('sorts the table and says so', () => {
    renderLinked({ columnId: 'duration_min', desc: true });
    expect(screen.getByTestId('table-sort')).toHaveTextContent('default');
    fireEvent.click(screen.getByRole('button', { name: 'Sort Trip History by Duration, longest first' }));
    expect(screen.getByTestId('table-sort')).toHaveTextContent('duration_min:true');
  });

  it('puts the least efficient trips first in either efficiency unit', () => {
    for (const [display, desc] of [['distance_per_energy', false], ['energy_per_distance', true]] as const) {
      mergeUnitPreferences({ efficiency_display: display });
      renderLinked({ columnId: 'efficiency_wh_mi', desc: true });
      fireEvent.click(screen.getByRole('button', { name: 'Sort Trip History by Average Efficiency, least efficient first' }));
      expect(screen.getByTestId('table-sort')).toHaveTextContent(`efficiency_wh_mi:${desc}`);
      cleanup();
    }
    mergeUnitPreferences({ efficiency_display: 'distance_per_energy' });
  });

  it('keeps the current sort when the link has none, or names a column the table lacks', () => {
    renderLinked();
    fireEvent.click(screen.getByRole('button', { name: 'Show Trip History' }));
    expect(screen.getByTestId('table-sort')).toHaveTextContent('default');
    cleanup();
    renderLinked({ columnId: 'gone', desc: true });
    fireEvent.click(screen.getByRole('button', { name: 'Show Trip History' }));
    expect(screen.getByTestId('table-sort')).toHaveTextContent('default');
  });

  it('is a plain card when the table is gone or is not a table', () => {
    renderLinked(undefined, []);
    expect(screen.getByText('plain')).toBeInTheDocument();
    cleanup();
    renderLinked(undefined, [{ ...table, definitionId: 'trips.map' }]);
    expect(screen.getByText('plain')).toBeInTheDocument();
  });

  it('replaces a chart link in the card settings, and offers a sort', () => {
    const onChange = vi.fn();
    const card = sensorCard({ color: 'kept', linkedChart: { sectionWidgetId: BATTERY_SECTION_ID, chartSlug: 'soc-history' } });
    const form = (widget: WidgetInstance) => (
      <WidgetEditForm widget={widget} onChange={onChange} onClose={() => undefined} dashboardWidgets={[widget, table]} dashboardSlug="trips" />
    );
    render(form(card));
    fireEvent.click(screen.getByRole('button', { name: 'Linked table' }));
    fireEvent.click(screen.getByRole('option', { name: 'Trip History' }));
    expect(onChange.mock.lastCall?.[0].options).toEqual({ color: 'kept', linkedTable: { tableWidgetId: TABLE_ID } });
    cleanup();
    render(form(onChange.mock.lastCall![0]));
    fireEvent.click(screen.getByRole('button', { name: 'Linked table sort' }));
    fireEvent.click(screen.getByRole('option', { name: 'Average Efficiency: Least efficient first' }));
    expect(onChange.mock.lastCall?.[0].options.linkedTable).toEqual({
      tableWidgetId: TABLE_ID,
      sort: { columnId: 'efficiency_wh_mi', desc: true },
    });
  });

  it('is not offered on a dashboard without a table', () => {
    render(<WidgetEditForm widget={sensorCard()} onChange={vi.fn()} onClose={() => undefined} dashboardWidgets={[sensorCard()]} dashboardSlug="battery" />);
    expect(screen.queryByText('Linked table')).not.toBeInTheDocument();
  });
});
