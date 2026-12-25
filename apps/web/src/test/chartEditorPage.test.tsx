import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBundledChartDefinition } from '@riviamigo/dashboards';
import { setUnitSystem } from '@riviamigo/ui/lib/utils';
import type { ChartRecord } from '@riviamigo/types';
import { ChartEditorPage } from '../features/charts/editor/ChartEditorPage';
import { jsonbKeyOrder } from './fixtures/jsonbKeyOrder';

function firstBaselineMileageConfig(
  primaryField: string,
  primaryLabel: string,
  primaryUnit: string,
  primaryToken: 'accent' | 'emerald' | 'violet',
  showPoints = false
): ChartRecord['config'] {
  return {
    schemaVersion: 1,
    placements: [{ dashboardSlug: 'overview' }, { dashboardSlug: 'battery' }],
    timeframe: { mode: 'dashboard' },
    sources: [{ id: 'main', sourceId: 'battery.mileage', params: {}, filters: [], inherit: { vehicle: true, timeframe: true } }],
    x: { field: { sourceBindingId: 'main', field: 'odometer_miles' }, kind: 'number' },
    series: [{ id: primaryField, label: primaryLabel, y: { sourceBindingId: 'main', field: primaryField }, mark: 'line', yAxis: 'y', color: { mode: 'token', token: primaryToken }, transforms: [], visibleInLegend: true }],
    axes: { x: { scale: 'linear', domain: { mode: 'auto' } }, y: { scale: 'linear', unit: primaryUnit, domain: { mode: 'auto' } } },
    display: { legend: 'hide', grid: true, tooltip: true, timeFilter: 'raw', curveSmoothness: 'gentle', ...(showPoints ? { showPoints: true } : {}) },
    interaction: { panZoom: true, touchExplore: true, connectGaps: false },
  };
}

const chartDatasetMock = vi.hoisted(() => vi.fn());
const managerDataMock = vi.hoisted(() => ({ value: [] as unknown[] }));
const managedRuntimeMock = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('@riviamigo/hooks', () => ({
  useAuth: (selector: (state: { userId: string }) => unknown) => selector({ userId: 'user-1' }),
  useChartManager: () => ({ data: managerDataMock.value }),
  useChartSources: () => ({ data: undefined }),
  useChartDatasets: chartDatasetMock,
  useMetricCatalog: () => ({ data: [] }),
  useResolvedVehicleSelection: () => ({ effectiveVehicleId: 'vehicle-1' }),
  useCreateChart: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useUpdateChart: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

vi.mock('@riviamigo/dashboards', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/dashboards')>();
  return {
    ...actual,
    ManagedChartRuntime: ({ chart, height, ctx }: { chart: { slug: string; config: { series: unknown[] } }; height: number; ctx: { from: string | null; to: string | null } }) => {
      managedRuntimeMock({ chart, height, ctx });
      return <div data-testid="managed-chart-runtime" data-chart-height={height} data-series={JSON.stringify(chart.config.series)}>{chart.slug}</div>;
    },
  };
});

describe('ChartEditorPage preview data flow', () => {
  beforeEach(() => {
    chartDatasetMock.mockReset();
    chartDatasetMock.mockReturnValue({ datasets: [], isLoading: false, errors: [] });
    managedRuntimeMock.mockReset();
    managerDataMock.value = [];
  });

  it('shows the chart editor guide link only when help links are turned on', () => {
    localStorage.clear();
    const { unmount } = render(<ChartEditorPage mode="new" />);
    expect(screen.queryByRole('link', { name: /Help with this page/ })).toBeNull();
    unmount();

    localStorage.setItem('rm-show-help-links:user-1', 'true');
    render(<ChartEditorPage mode="new" />);
    expect(screen.getByRole('link', { name: /Help with this page/ })).toHaveAttribute(
      'href',
      'https://riviamigo.com/docs/guides/chart-customization/#editor',
    );
    localStorage.clear();
  });

  it('keeps custom preview ranges stable across ordinary rerenders', () => {
    const view = render(<ChartEditorPage mode="new" />);
    const firstContext = managedRuntimeMock.mock.calls[0]?.[0].ctx;

    view.rerender(<ChartEditorPage mode="new" />);

    expect(managedRuntimeMock.mock.calls.length).toBeGreaterThan(1);
    for (const call of managedRuntimeMock.mock.calls.slice(1)) {
      expect(call[0].ctx).toEqual(expect.objectContaining({
        from: firstContext.from,
        to: firstContext.to,
      }));
    }
  });

  it('passes color and fill edits directly into the unsaved preview record', () => {
    render(<ChartEditorPage mode="new" />);
    fireEvent.click(screen.getByRole('button', { name: 'curves' }));

    expect(screen.queryByText('Plotted over')).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Fill under curve' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Emerald' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Fill under curve' }));

    const series = JSON.parse(screen.getByTestId('managed-chart-runtime').getAttribute('data-series') ?? '[]');
    expect(series[0]).toEqual(expect.objectContaining({
      mark: 'step',
      fill: false,
      color: { mode: 'token', token: 'emerald' },
    }));
  });

  it('shows and saves fixed axis ranges in the user units', async () => {
    const config = firstBaselineMileageConfig('range_mi', 'Range', 'mi', 'accent');
    config.axes.y.domain = { mode: 'fixed', min: 0, max: 100 };
    const chart = {
      id: 'custom-range',
      ownerId: 'user-1',
      slug: 'custom-range',
      name: 'Range',
      isDefault: false,
      isLocked: false,
      isEnabled: true,
      baselineRevision: null,
      config,
    };
    managerDataMock.value = [{
      effective: chart,
      personalOverride: null,
      systemBase: null,
      origin: 'personal',
      permissions: { read: true, edit: true, duplicate: true, reset: false, restore: false, delete: true, lock: false },
    }];
    setUnitSystem('metric');
    try {
      render(<ChartEditorPage mode="edit" chartId="custom-range" />);
      fireEvent.click(await screen.findByRole('button', { name: 'display' }));

      // Both the odometer X axis and the range Y axis are distances.
      expect(screen.getAllByText('(km)')).toHaveLength(2);
      const maximum = screen.getAllByLabelText('Maximum')[0] as HTMLInputElement;
      expect(Number(maximum.value)).toBeCloseTo(160.9344, 3);

      fireEvent.change(maximum, { target: { value: '200' } });
      const preview = managedRuntimeMock.mock.calls.at(-1)?.[0].chart;
      expect(preview.config.axes.y.domain.max).toBeCloseTo(124.274, 2);
    } finally {
      setUnitSystem('imperial');
    }
  });

  it('renders the live preview at double height inside a 95 percent-width wrapper', () => {
    render(<ChartEditorPage mode="new" />);

    const chart = screen.getByTestId('managed-chart-runtime');
    expect(chart).toHaveAttribute('data-chart-height', '520');
    expect(chart.parentElement).toHaveClass('mx-auto', 'w-[95%]');
  });

  it('offers the Efficiency Trend rolling window, 7 days when none is saved, as a source parameter', () => {
    const bundled = getBundledChartDefinition('efficiency-trend');
    if (!bundled) throw new Error('efficiency-trend default is missing');
    const { slug, title, description, ...config } = bundled;
    const personal: ChartRecord = {
      id: 'personal-trend', ownerId: 'user-1', slug, name: title, description,
      isDefault: false, isLocked: false, isEnabled: true, baselineRevision: 5, config,
    };
    managerDataMock.value = [{
      effective: personal, personalOverride: personal,
      systemBase: { ...personal, id: 'system-trend', ownerId: null, isDefault: true },
      origin: 'override',
      permissions: { read: true, edit: true, duplicate: true, reset: true, restore: false, delete: true, lock: false },
    }];
    render(<ChartEditorPage mode="edit" chartId="personal-trend" />);
    fireEvent.click(screen.getByRole('button', { name: 'curves' }));

    const select = screen.getByRole('combobox', { name: /^Rolling average/ }) as HTMLSelectElement;
    expect(select.value).toBe('7d');
    expect([...select.options].map((option) => option.textContent)).toEqual([
      '24 hours',
      '7 days (default)',
      '30 days',
    ]);

    fireEvent.change(select, { target: { value: '30d' } });
    const preview = managedRuntimeMock.mock.calls.at(-1)?.[0].chart;
    expect(preview.config.sources[0].params).toEqual({ window: '30d' });
  });

  it('shows no rolling window for charts without the efficiency trend source', () => {
    render(<ChartEditorPage mode="new" />);
    fireEvent.click(screen.getByRole('button', { name: 'curves' }));
    expect(screen.queryByRole('combobox', { name: /^Rolling average/ })).toBeNull();
  });

  it('upgrades the incomplete persisted battery baseline before previewing or editing it', async () => {
    const bundled = getBundledChartDefinition('battery-capacity-mileage');
    if (!bundled) throw new Error('battery-capacity-mileage default is missing');
    const { slug, title, description, ...canonical } = bundled;
    const legacyConfig = firstBaselineMileageConfig('usable_kwh', 'Usable Capacity', 'kWh', 'violet', true);
    const personal = {
      id: 'personal-battery',
      ownerId: 'user-1',
      slug,
      name: title,
      description,
      isDefault: false,
      isLocked: false,
      isEnabled: true,
      baselineRevision: null,
      config: legacyConfig,
    };
    managerDataMock.value = [
      {
        effective: personal,
        personalOverride: personal,
        systemBase: { ...personal, id: 'system-battery', ownerId: null, baselineRevision: 4, config: canonical },
        origin: 'override',
        permissions: { read: true, edit: true, duplicate: true, reset: true, restore: false, delete: true, lock: false },
      },
    ];

    render(<ChartEditorPage mode="edit" chartId="personal-battery" />);

    await waitFor(() => {
      const preview = managedRuntimeMock.mock.calls.at(-1)?.[0].chart;
      expect(preview.config.x).toEqual({
        field: { sourceBindingId: 'main', field: 'timestamp' },
        kind: 'time',
      });
      expect(preview.config.series).toHaveLength(2);
    });
    const preview = managedRuntimeMock.mock.calls.at(-1)?.[0].chart;
    expect(preview.config.series).toEqual([
      expect.objectContaining({
        y: expect.objectContaining({ field: 'usable_kwh' }),
        fill: true,
        yAxis: 'y',
        color: { mode: 'token', token: 'violet' },
      }),
      expect.objectContaining({
        y: expect.objectContaining({ field: 'odometer_miles' }),
        fill: false,
        yAxis: 'y2',
        color: { mode: 'token', token: 'emerald' },
      }),
    ]);
    expect(screen.getByText(/legacy chart draft was upgraded/i)).toBeInTheDocument();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  });

  it('upgrades the incomplete persisted projected-range baseline in the editor', async () => {
    const bundled = getBundledChartDefinition('projected-range-mileage');
    if (!bundled) throw new Error('projected-range-mileage default is missing');
    const { slug, title, description, ...canonical } = bundled;
    const personal: ChartRecord = {
      id: 'personal-projected',
      ownerId: 'user-1',
      slug,
      name: title,
      description,
      isDefault: false,
      isLocked: false,
      isEnabled: true,
      baselineRevision: null,
      config: firstBaselineMileageConfig('projected_max_range_mi', 'Projected Range', 'mi', 'emerald'),
    };
    managerDataMock.value = [{
      effective: personal,
      personalOverride: personal,
      systemBase: { ...personal, id: 'system-projected', ownerId: null, baselineRevision: 4, config: canonical },
      origin: 'override',
      permissions: { read: true, edit: true, duplicate: true, reset: true, restore: false, delete: true, lock: false },
    }];

    render(<ChartEditorPage mode="edit" chartId="personal-projected" />);

    await waitFor(() => {
      const preview = managedRuntimeMock.mock.calls.at(-1)?.[0].chart;
      expect(preview.config.x.kind).toBe('time');
      expect(preview.config.series.map((series: { y: { field: string } }) => series.y.field)).toEqual([
        'projected_max_range_mi',
        'odometer_miles',
      ]);
    });
    expect(screen.getByText(/legacy chart draft was upgraded/i)).toBeInTheDocument();
  });

  it('defaults the add-curve list to available curves and allows showing all', () => {
    render(<ChartEditorPage mode="new" />);

    fireEvent.click(screen.getByRole('button', { name: 'curves' }));
    fireEvent.click(screen.getByText('Add curve'));

    const filter = screen.getByRole('button', { name: 'Showing available curves only' });
    expect(filter).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(filter);
    expect(screen.getByRole('button', { name: 'Showing all curves' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('sets the default view of Efficiency by Temperature', () => {
    const bundled = getBundledChartDefinition('efficiency-temperature');
    if (!bundled) throw new Error('efficiency-temperature default is missing');
    const { slug, title, description, ...config } = bundled;
    const personal: ChartRecord = {
      id: 'personal-temperature', ownerId: 'user-1', slug, name: title, description,
      isDefault: false, isLocked: false, isEnabled: true, baselineRevision: 5, config,
    };
    managerDataMock.value = [{
      effective: personal, personalOverride: personal,
      systemBase: { ...personal, id: 'system-temperature', ownerId: null, isDefault: true },
      origin: 'override',
      permissions: { read: true, edit: true, duplicate: true, reset: true, restore: false, delete: true, lock: false },
    }];
    render(<ChartEditorPage mode="edit" chartId="personal-temperature" />);
    fireEvent.click(screen.getByRole('button', { name: 'curves' }));
    const select = screen.getByLabelText(/Default view/);
    expect(select).toHaveValue('bar');
    fireEvent.change(select, { target: { value: 'bar-line' } });
    expect(select).toHaveValue('bar-line');
  });

  describe('Daily Phantom Drain park colors', () => {
    function renderPhantomDrainEditor() {
      const bundled = getBundledChartDefinition('phantom-drain');
      if (!bundled) throw new Error('phantom-drain default is missing');
      const { slug, title, description, ...config } = bundled;
      const personal: ChartRecord = {
        id: 'personal-phantom', ownerId: 'user-1', slug, name: title, description,
        isDefault: false, isLocked: false, isEnabled: true, baselineRevision: 5, config,
      };
      managerDataMock.value = [{
        effective: personal, personalOverride: personal,
        systemBase: { ...personal, id: 'system-phantom', ownerId: null, isDefault: true },
        origin: 'override',
        permissions: { read: true, edit: true, duplicate: true, reset: true, restore: false, delete: true, lock: false },
      }];
      render(<ChartEditorPage mode="edit" chartId="personal-phantom" />);
      fireEvent.click(screen.getByRole('button', { name: 'curves' }));
    }
    const previewSeries = () =>
      JSON.parse(screen.getByTestId('managed-chart-runtime').getAttribute('data-series') ?? '[]')[0];

    it('offers a color for each alternating park, both on the default pair at first', () => {
      renderPhantomDrainEditor();

      expect(screen.getByText('Park color A')).toBeInTheDocument();
      expect(screen.getByText('Park color B')).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: 'Default violet' })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('radio', { name: 'Default sky' })).toHaveAttribute('aria-checked', 'true');
      expect(previewSeries().alternateColor).toBeUndefined();
    });

    it('stores each park color on the curve and restores the defaults from the default options', () => {
      renderPhantomDrainEditor();
      const emerald = screen.getAllByRole('button', { name: 'Emerald' });
      const rose = screen.getAllByRole('button', { name: 'Rose' });

      fireEvent.click(rose[1]!);
      expect(previewSeries().color).toEqual({ mode: 'token', token: 'accent' });
      expect(previewSeries().alternateColor).toEqual({ mode: 'token', token: 'rose' });

      fireEvent.click(emerald[0]!);
      expect(previewSeries().color).toEqual({ mode: 'token', token: 'emerald' });
      expect(screen.getByRole('radio', { name: 'Default violet' })).toHaveAttribute('aria-checked', 'false');

      fireEvent.click(screen.getByRole('radio', { name: 'Default violet' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Default sky' }));
      expect(previewSeries().color).toEqual({ mode: 'token', token: 'accent' });
      expect('alternateColor' in previewSeries()).toBe(false);
    });

    it('lets the stored app default be saved once a park color changes', () => {
      const bundled = getBundledChartDefinition('phantom-drain');
      if (!bundled) throw new Error('phantom-drain default is missing');
      const { slug, title, description, ...config } = bundled;
      // The app default as the database returns it: same content, jsonb key order.
      const system: ChartRecord = jsonbKeyOrder({
        id: 'system-phantom', ownerId: null, slug, name: title, description,
        isDefault: true, isLocked: false, isEnabled: true, baselineRevision: 5, config,
      });
      managerDataMock.value = [{
        effective: system, personalOverride: null, systemBase: system, origin: 'system',
        permissions: { read: true, edit: false, duplicate: true, reset: false, restore: false, delete: false, lock: false },
      }];
      render(<ChartEditorPage mode="edit" chartId="system-phantom" />);
      fireEvent.click(screen.getByRole('button', { name: 'curves' }));

      // Nothing was edited, so nothing is wrong with it.
      expect(screen.queryByText(/This bundled renderer owns/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();

      fireEvent.click(screen.getAllByRole('button', { name: 'Rose' })[1]!);
      expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    it('names the second default as a shade of the first once the first is customized', () => {
      renderPhantomDrainEditor();

      fireEvent.click(screen.getAllByRole('button', { name: 'Emerald' })[0]!);

      expect(screen.getByRole('radio', { name: 'Shade of color A' })).toHaveAttribute('aria-checked', 'true');
      expect(screen.queryByRole('radio', { name: 'Default sky' })).not.toBeInTheDocument();
    });

    it('keeps the single curve color field for other bundled charts', () => {
      const bundled = getBundledChartDefinition('battery-capacity-mileage');
      if (!bundled) throw new Error('battery-capacity-mileage default is missing');
      const { slug, title, description, ...config } = bundled;
      const personal: ChartRecord = {
        id: 'personal-battery', ownerId: 'user-1', slug, name: title, description,
        isDefault: false, isLocked: false, isEnabled: true, baselineRevision: 5, config,
      };
      managerDataMock.value = [{
        effective: personal, personalOverride: personal,
        systemBase: { ...personal, id: 'system-battery', ownerId: null, isDefault: true },
        origin: 'override',
        permissions: { read: true, edit: true, duplicate: true, reset: true, restore: false, delete: true, lock: false },
      }];
      render(<ChartEditorPage mode="edit" chartId="personal-battery" />);
      fireEvent.click(screen.getByRole('button', { name: 'curves' }));

      expect(screen.queryByText('Park color A')).not.toBeInTheDocument();
    });
  });

  it('blocks unsupported advanced properties instead of previewing and saving a false bundled contract', async () => {
    const bundled = getBundledChartDefinition('battery-capacity-mileage');
    if (!bundled) throw new Error('battery-capacity-mileage default is missing');
    const { slug, title, description, ...config } = bundled;
    const personal: ChartRecord = {
      id: 'personal-battery', ownerId: 'user-1', slug, name: title, description,
      isDefault: false, isLocked: false, isEnabled: true, baselineRevision: 5, config,
    };
    managerDataMock.value = [{
      effective: personal, personalOverride: personal,
      systemBase: { ...personal, id: 'system-battery', ownerId: null, isDefault: true },
      origin: 'override',
      permissions: { read: true, edit: true, duplicate: true, reset: true, restore: false, delete: true, lock: false },
    }];

    render(<ChartEditorPage mode="edit" chartId="personal-battery" />);
    fireEvent.click(screen.getByRole('button', { name: 'advanced' }));
    const textarea = document.querySelector('textarea');
    if (!textarea) throw new Error('advanced definition textarea is missing');
    const edited = structuredClone(config);
    edited.series[0]!.transforms = [{ kind: 'scale', factor: 2 }];
    fireEvent.change(textarea, { target: { value: JSON.stringify(edited) } });

    await waitFor(() => {
      expect(screen.getByText(/Transforms are not supported by bundled production renderers/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});
