import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardConfig } from '@riviamigo/dashboards';

const dashboardMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  routeSlug: 'custom-dashboard',
  routeSearch: {} as { edit?: 1; dashboardId?: string },
  updateDashboard: vi.fn(),
  createDashboard: vi.fn(),
  updateAdminDashboard: vi.fn(),
  cloneDashboard: vi.fn(),
  blocker: { status: 'idle' } as Record<string, unknown>,
  blockerOptions: [] as Array<{ enableBeforeUnload?: unknown; shouldBlockFn?: unknown }>,
  proceed: vi.fn(),
  reset: vi.fn(),
}));

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    useNavigate: () => dashboardMocks.navigate,
    useParams: () => ({ slug: dashboardMocks.routeSlug }),
    useSearch: () => dashboardMocks.routeSearch,
    // The router's own blocking is covered by DashboardLeaveGuard.test.tsx; here
    // the shell's wiring to it is what matters.
    useBlocker: (options: { enableBeforeUnload?: unknown }) => {
      dashboardMocks.blockerOptions.push(options);
      return dashboardMocks.blocker;
    },
  };
});

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useQueryClient: () => ({
      getQueryData: vi.fn(),
      refetchQueries: vi.fn(),
      invalidateQueries: vi.fn(),
    }),
  };
});

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/hooks')>();
  const connectedStatus = {
    charger_state: 'Connected',
    charger_status: 'chrgr_sts_connected_no_chrg',
    power_state: 'standby',
  };
  const emptyMetricBatch = { values: [], series: [] };
  return {
    ...actual,
    useAuth: () => ({
      defaultVehicleId: 'vehicle-1',
      activeVehicleId: null,
      setActiveVehicleId: vi.fn(),
    }),
    useVehicles: () => ({
      data: [{ id: 'vehicle-1', display_name: 'Demo R1T', model: 'R1T' }],
    }),
    useResolvedVehicleSelection: () => ({
      authReady: true,
      effectiveVehicleId: 'vehicle-1',
      vehicleSelectionReady: true,
      vehicles: [{ id: 'vehicle-1', display_name: 'Demo R1T', model: 'R1T' }],
    }),
    useMe: () => ({ data: { role: 'user' } }),
    useUserPreferences: () => ({ data: {} }),
    useUpdateTripsView: () => ({ mutate: vi.fn() }),
    useMetricCatalog: () => ({ data: [] }),
    useMetricBatch: () => ({ data: emptyMetricBatch, isFetching: false }),
    useCurrentVehicleStatus: () => ({
      data: connectedStatus,
      isFetching: false,
    }),
    useBatteryHealth: () => ({ data: null, isFetching: false }),
    useChargingSummary: () => ({ data: null, isFetching: false }),
    useEfficiencySummary: () => ({ data: null, isFetching: false }),
    // A sensor card's Linked chart setting lists its Charts section's charts.
    useEffectiveCharts: () => ({ data: [], isError: false, isLoading: false }),
  };
});

vi.mock('../../../../packages/dashboards/src/WidgetHost', () => ({
  WidgetHost: ({ instance }: { instance: { id: string; title?: string; definitionId: string } }) => (
    <div data-testid={`widget-host-${instance.id}`}>{instance.title ?? instance.definitionId}</div>
  ),
}));

vi.mock('@riviamigo/dashboards', async () => {
  const actual = await vi.importActual<typeof import('@riviamigo/dashboards')>('@riviamigo/dashboards');
  const overview = actual.getDefaultBySlug('dashboard');
  const customDashboard: DashboardConfig = {
    ...overview!,
    id: 'c0000000-0000-4000-8000-000000000002',
    slug: 'custom-dashboard',
    name: 'Custom Dashboard',
    isDefault: false,
    isLocked: false,
    ownerId: 'c0000000-0000-4000-8000-000000000003',
    widgets: [
      {
        id: 'c0000000-0000-4000-8000-000000000001',
        componentType: 'sensor',
        definitionId: 'total_miles',
        title: 'Custom miles',
        layout: { x: 0, y: 0, w: 3, h: 2 },
        options: {},
      },
    ],
  };

  function configForSlug(slug: string) {
    const config = slug === 'custom-dashboard' ? customDashboard : actual.getDefaultBySlug(slug);
    return config;
  }

  return {
    ...actual,
    getDefaultBySlug: configForSlug,
    useDashboardBySlug: (slug: string) => ({
      data: configForSlug(slug),
      isLoading: false,
    }),
    useDashboardById: (id: string | null) => ({
      data: id ? customDashboard : undefined,
      isLoading: false,
    }),
    useUpdateDashboard: () => ({ mutateAsync: dashboardMocks.updateDashboard, isPending: false }),
    useCreateDashboard: () => ({ mutateAsync: dashboardMocks.createDashboard, isPending: false }),
    useUpdateAdminDashboard: () => ({ mutateAsync: dashboardMocks.updateAdminDashboard, isPending: false }),
    useCloneDashboard: () => ({ mutateAsync: dashboardMocks.cloneDashboard, isPending: false }),
  };
});

vi.mock('../components/layout/AppLayout', () => ({
  AppLayout: ({ children, helpPageId }: { children: React.ReactNode; helpPageId?: string | null }) => (
    <div data-testid="app-layout" data-help-page={helpPageId ?? ''}>{children}</div>
  ),
}));

vi.mock('../components/layout/ProtectedRoute', () => ({
  ProtectedRoute: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../components/layout/NoVehicleState', () => ({
  NoVehicleState: () => null,
}));

vi.mock('@riviamigo/ui/primitives', async () => {
  const { Button, InfoPopupsOff, ResponsiveDialog, SegmentedControl } = await import('./mockPrimitives');
  return {
  SegmentedControl,
  InfoPopupsOff,
  Button,
  ResponsiveDialog,
  PageLayout: ({
    title,
    titleAction,
    actions,
    children,
  }: {
    title: string;
    titleAction?: React.ReactNode;
    actions?: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <div>
      <h1>{title}</h1>
      {titleAction}
      {actions}
      {children}
    </div>
  ),
  DateRangePicker: () => <div data-testid="date-range-picker" />,
  SelectPicker: ({ value, options, onChange, ...props }: {
    value: string;
    options: Array<{ value: string; label: React.ReactNode }>;
    onChange: (value: string) => void;
  }) => (
    <select value={value} onChange={(event) => onChange(event.target.value)} {...props}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  ),
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  };
});

import { DashboardPageShell } from '../components/dashboard/DashboardPageShell';
import { exportDashboardYaml, getDefaultBySlug } from '@riviamigo/dashboards';
import { userDashboardRoute } from '../routes/d.$slug';

const RouteComponent = userDashboardRoute.options.component as React.ComponentType;

async function expectEditableDashboard(widgetId: string, widgetCount: number, editableWidgetCount = widgetCount) {
  expect(screen.queryByTestId(`widget-overlay-right-${widgetId}`)).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: 'Edit dashboard' }));

  const editOverlay = await screen.findByTestId(`widget-overlay-right-${widgetId}`);
  const editButton = within(editOverlay).getByRole('button', { name: 'Edit widget settings' });
  const host = screen.getByTestId(`widget-host-${widgetId}`);
  const gridItem = host.closest('.react-grid-item');
  const editFrames = document.querySelectorAll('[data-widget-frame="edit"]');

  expect(editFrames).toHaveLength(widgetCount);
  expect(screen.getAllByRole('button', { name: 'Edit widget settings' })).toHaveLength(editableWidgetCount);
  expect(host.closest('[data-widget-frame="edit"]')).toHaveAttribute('data-widget-id', widgetId);
  expect(host.closest('[data-widget-frame="edit"]')).toHaveAttribute('data-widget-resizable', 'true');
  expect(editOverlay).toHaveAttribute('data-widget-edit-control', 'true');
  expect(gridItem?.querySelector('.react-resizable-handle')).not.toBeNull();

  await userEvent.click(editButton);

  expect(await screen.findByText('Editing')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Remove component' })).toBeInTheDocument();
}

describe('dashboard editability', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.body.className = '';
    dashboardMocks.navigate.mockReset();
    dashboardMocks.updateDashboard.mockReset();
    dashboardMocks.updateDashboard.mockResolvedValue({});
    dashboardMocks.createDashboard.mockResolvedValue({});
    dashboardMocks.updateAdminDashboard.mockResolvedValue({});
    dashboardMocks.cloneDashboard.mockResolvedValue({ slug: 'custom-dashboard' });
    dashboardMocks.routeSlug = 'custom-dashboard';
    dashboardMocks.routeSearch = {};
    dashboardMocks.blocker = { status: 'idle' };
    dashboardMocks.blockerOptions = [];
    dashboardMocks.proceed.mockReset();
    dashboardMocks.reset.mockReset();
    localStorage.setItem('rm-show-dashboard-edit-button:anonymous', 'true');
  });

  it.each([
    ['dashboard', 'd1000001-0000-0000-0000-000000000002', 6, 5],
    ['battery', 'd2000002-0000-0000-0000-000000000001', 9, 9],
    ['charging', 'd4000004-0000-0000-0000-000000000001', 9, 9],
    ['efficiency', 'd3000003-0000-0000-0000-000000000001', 7, 7],
    ['trips', 'd5000005-0000-0000-0000-000000000005', 7, 7],
  ] as const)('opens widget editing from the shared shell for %s', async (slug, widgetId, widgetCount, editableWidgetCount) => {
    render(<DashboardPageShell navKey={slug} slug={slug} title={slug} />);

    await expectEditableDashboard(widgetId, widgetCount, editableWidgetCount);
  });

  it('opens the same edit overlay path for /d/$slug custom dashboards', async () => {
    dashboardMocks.routeSearch = { edit: 1 };

    render(<RouteComponent />);

    const editButton = await screen.findByRole('button', { name: 'Edit widget settings' });
    expect(screen.getByTestId('widget-host-c0000000-0000-4000-8000-000000000001').closest('[data-widget-frame="edit"]')).toHaveAttribute(
      'data-widget-id',
      'c0000000-0000-4000-8000-000000000001',
    );

    fireEvent.click(editButton);

    expect(await screen.findByText('Editing')).toBeInTheDocument();
  });

  it('routes the /d/$slug toolbar edit action through the URL-controlled edit mode', async () => {
    render(<RouteComponent />);

    await userEvent.click(screen.getByRole('button', { name: 'Edit dashboard' }));

    expect(dashboardMocks.navigate).toHaveBeenCalledWith({
      to: '/d/$slug',
      params: { slug: 'custom-dashboard' },
      search: { edit: 1 },
    });
  });

  it('points the help footer at the dashboard guides, and at the editing guide in edit mode', () => {
    const { unmount } = render(<RouteComponent />);
    expect(screen.getByTestId('app-layout')).toHaveAttribute('data-help-page', 'dashboard.view');
    unmount();

    dashboardMocks.routeSearch = { edit: 1 };
    render(<RouteComponent />);
    expect(screen.getByTestId('app-layout')).toHaveAttribute('data-help-page', 'dashboard.edit');
  });

  it('leaves a nav-keyed page to the layout until edit mode starts', async () => {
    render(<DashboardPageShell navKey="charging" slug="charging" title="Charging" />);
    expect(screen.getByTestId('app-layout')).toHaveAttribute('data-help-page', '');

    await userEvent.click(screen.getByRole('button', { name: 'Edit dashboard' }));
    expect(screen.getByTestId('app-layout')).toHaveAttribute('data-help-page', 'dashboard.edit');
  });

  it('hides the page edit shortcut when the dashboard setting is off', () => {
    localStorage.removeItem('rm-show-dashboard-edit-button:anonymous');

    render(<RouteComponent />);

    expect(screen.queryByRole('button', { name: 'Edit dashboard' })).toBeNull();
  });

  it('keeps dashboard utilities separate from the shared edit action', () => {
    render(<RouteComponent />);

    expect(screen.getByRole('button', { name: 'Edit dashboard' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Duplicate' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Customize' })).toBeNull();
  });

  describe('Import from YAML', () => {
    const PAGE_ID = 'c0000000-0000-4000-8000-000000000002';
    const fileOf = (text: string) => new File([text], 'layout.yaml', { type: 'text/yaml' });
    const input = () => screen.getByLabelText<HTMLInputElement>('Import from YAML');

    function exportedLayout(title: string) {
      return exportDashboardYaml({
        ...getDefaultBySlug('battery')!,
        id: 'd0000000-0000-4000-8000-000000000009',
        name: 'Someone else\'s page',
        widgets: [{
          id: 'd0000000-0000-4000-8000-000000000001',
          componentType: 'sensor',
          definitionId: 'total_miles',
          title,
          layout: { x: 3, y: 0, w: 3, h: 2 },
          options: {},
        }],
      });
    }

    function renderRoute() {
      const view = render(<RouteComponent />);
      dashboardMocks.navigate.mockImplementation(({ search }: { search: typeof dashboardMocks.routeSearch }) => {
        dashboardMocks.routeSearch = search;
        view.rerender(<RouteComponent />);
      });
      return view;
    }

    it('opens the file as an unsaved draft and saves it to this page', async () => {
      dashboardMocks.routeSearch = { dashboardId: PAGE_ID };
      renderRoute();
      await userEvent.upload(input(), fileOf(exportedLayout('Imported miles')));

      expect(await screen.findByText('Unsaved')).toBeInTheDocument();
      expect(screen.getByText('Imported miles')).toBeInTheDocument();
      expect(screen.queryByText('Custom miles')).toBeNull();
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Custom Dashboard');
      expect(dashboardMocks.routeSearch).toEqual({ edit: 1, dashboardId: PAGE_ID });
      expect(dashboardMocks.updateDashboard).not.toHaveBeenCalled();

      await userEvent.click(screen.getByRole('button', { name: 'Save dashboard changes' }));
      expect(dashboardMocks.updateDashboard).toHaveBeenCalledTimes(1);
      expect(dashboardMocks.updateDashboard.mock.calls[0]?.[0]).toMatchObject({
        id: PAGE_ID,
        slug: 'custom-dashboard',
        name: 'Custom Dashboard',
        isDefault: false,
        isLocked: false,
        ownerId: 'c0000000-0000-4000-8000-000000000003',
        widgets: [expect.objectContaining({ title: 'Imported miles' })],
      });
      expect(dashboardMocks.createDashboard).not.toHaveBeenCalled();
    });

    it('goes back to the saved layout on Discard', async () => {
      renderRoute();
      await userEvent.upload(input(), fileOf(exportedLayout('Imported miles')));
      await screen.findByText('Unsaved');
      await userEvent.click(screen.getByRole('button', { name: 'Discard dashboard changes' }));

      expect(await screen.findByText('Custom miles')).toBeInTheDocument();
      expect(screen.queryByText('Imported miles')).toBeNull();
      expect(dashboardMocks.updateDashboard).not.toHaveBeenCalled();
    });

    it('reports a bad file, changes nothing, and takes the same file again', async () => {
      const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
      renderRoute();
      await userEvent.upload(input(), fileOf('widgets: nope'));

      await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringContaining('Import failed')));
      expect(input().value).toBe('');
      expect(dashboardMocks.navigate).not.toHaveBeenCalled();
      expect(screen.getByText('Custom miles')).toBeInTheDocument();
      alert.mockRestore();
    });

    it('is off until the dashboard has loaded', () => {
      dashboardMocks.routeSlug = 'not-loaded';
      render(<RouteComponent />);
      expect(input()).toBeDisabled();
    });
  });

  describe('leaving with unsaved edits', () => {
    async function makeUnsavedEdit() {
      dashboardMocks.routeSearch = { edit: 1 };
      const view = render(<RouteComponent />);
      fireEvent.click(await screen.findByRole('button', { name: 'Edit widget settings' }));
      const title = await screen.findByLabelText('Title');
      fireEvent.change(title, { target: { value: 'Renamed miles' } });
      await screen.findByText('Unsaved');
      return view;
    }

    function blockNavigation() {
      dashboardMocks.blocker = {
        status: 'blocked',
        proceed: dashboardMocks.proceed,
        reset: dashboardMocks.reset,
      };
    }

    it('does not guard the page until there are unsaved edits', async () => {
      dashboardMocks.routeSearch = { edit: 1 };
      render(<RouteComponent />);
      await screen.findByRole('button', { name: 'Edit widget settings' });

      expect(screen.getByText('Dashboard')).toBeInTheDocument();
      expect(dashboardMocks.blockerOptions).toHaveLength(0);
    });

    it('guards navigation and the browser unload warning once the draft is dirty', async () => {
      await makeUnsavedEdit();

      const options = dashboardMocks.blockerOptions.at(-1);
      expect(options).toMatchObject({ enableBeforeUnload: true, withResolver: true });
    });

    it('saves through the page save path, then lets the navigation continue', async () => {
      const { rerender } = await makeUnsavedEdit();
      blockNavigation();
      rerender(<RouteComponent />);

      fireEvent.click(await screen.findByRole('button', { name: 'Save' }));

      await waitFor(() => expect(dashboardMocks.proceed).toHaveBeenCalledTimes(1));
      expect(dashboardMocks.updateDashboard).toHaveBeenCalledTimes(1);
      expect(dashboardMocks.updateDashboard.mock.calls[0]?.[0]).toMatchObject({
        widgets: [expect.objectContaining({ id: 'c0000000-0000-4000-8000-000000000001', title: 'Renamed miles' })],
      });
      expect(dashboardMocks.reset).not.toHaveBeenCalled();
    });

    it('keeps the user on the page and shows the save error when the save fails', async () => {
      dashboardMocks.updateDashboard.mockRejectedValue(new Error('boom'));
      const { rerender } = await makeUnsavedEdit();
      blockNavigation();
      rerender(<RouteComponent />);

      fireEvent.click(await screen.findByRole('button', { name: 'Save' }));

      await waitFor(() => expect(dashboardMocks.reset).toHaveBeenCalledTimes(1));
      expect(dashboardMocks.proceed).not.toHaveBeenCalled();
      expect(await screen.findByRole('alert')).toHaveTextContent('Dashboard save failed: boom');
    });

    it('discards without saving, and Continue editing keeps the edits', async () => {
      const { rerender } = await makeUnsavedEdit();
      blockNavigation();
      rerender(<RouteComponent />);

      fireEvent.click(await screen.findByRole('button', { name: 'Continue editing' }));
      expect(dashboardMocks.reset).toHaveBeenCalledTimes(1);
      expect(dashboardMocks.proceed).not.toHaveBeenCalled();
      expect(screen.getByText('Unsaved')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(dashboardMocks.proceed).toHaveBeenCalledTimes(1);
      expect(dashboardMocks.updateDashboard).not.toHaveBeenCalled();
    });
  });
});
