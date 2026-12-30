import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLayout } from '../components/layout/AppLayout';

const navigate = vi.fn();
const logout = vi.fn();
const { updateThemePreferences } = vi.hoisted(() => ({
  updateThemePreferences: vi.fn(async (...args: unknown[]) => ({ preferences: args[0], etag: 'theme-etag-2' })),
}));
const releaseCheck = vi.hoisted(() => ({
  updateAvailable: false,
  status: { latestVersion: null as string | null },
  version: { data: { version: '2026.10.1+dev' } },
}));
let currentStatusData: Record<string, unknown> | null = null;
let liveConnected = true;
let liveConnectionState = 'online';
let vehicleCollectionPaused = false;

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
}));

const appLayoutOwnership = vi.hoisted(() => ({ enabled: true }));
const appLayoutPageOrder = vi.hoisted(() => ({ pageOrder: null as string[] | null, pending: false }));

vi.mock('@riviamigo/hooks', () => ({
  themeClient: {
    getPreferences: vi.fn(async () => ({
      preferences: { schemaVersion: 2, mode: 'dark', selection: { kind: 'builtin', themeId: 'classic' } },
      etag: 'theme-etag-1',
    })),
    updatePreferences: updateThemePreferences,
  },
  useAuth: (
    selector?: (state: {
      accessToken: string;
      defaultVehicleId: string;
      logout: typeof logout;
    }) => unknown
  ) => {
    const state = {
      accessToken: 'token',
      defaultVehicleId: 'vehicle-1',
      logout,
    };
    return selector ? selector(state) : state;
  },
  useResolvedVehicleSelection: () => ({
    effectiveVehicleId: 'vehicle-1',
    vehicleSelectionReady: true,
    vehicles: [{ id: 'vehicle-1', model: 'R1S', collection_paused: vehicleCollectionPaused }],
  }),
  useOwnershipEnabled: () => appLayoutOwnership.enabled,
  useSidebarPageOrder: () => appLayoutPageOrder,
  useServerReachability: (selector: (state: { reachable: boolean }) => unknown) => selector({ reachable: true }),
  useMe: () => ({
    data: { role: 'user' },
  }),
  useCurrentVehicleStatus: () => ({ data: currentStatusData }),
  useVehicleStatus: () => ({
    status: null,
    connected: liveConnected,
    connectionState: liveConnectionState,
  }),
}));

vi.mock('../hooks/useThemePreferenceController', () => ({
  useThemePreferenceController: () => ({
    mode: 'dark',
    isPending: false,
    error: null,
    onModeChange: (mode: string) => updateThemePreferences({ schemaVersion: 2, mode, selection: { kind: 'builtin', themeId: 'classic' } }, 'theme-etag-1'),
  }),
}));

vi.mock('../hooks/useGithubReleaseCheck', () => ({
  useGithubReleaseCheck: () => releaseCheck,
}));

describe('AppLayout sidebar collapse', () => {
  beforeEach(() => {
    appLayoutOwnership.enabled = true;
    appLayoutPageOrder.pageOrder = null;
    appLayoutPageOrder.pending = false;
    localStorage.clear();
    navigate.mockClear();
    logout.mockClear();
    currentStatusData = null;
    liveConnected = true;
    liveConnectionState = 'online';
    vehicleCollectionPaused = false;
    releaseCheck.updateAvailable = false;
    releaseCheck.status.latestVersion = null;
  });

  it('lists the pages in the saved order, in the sidebar and the phone menu', () => {
    appLayoutPageOrder.pageOrder = ['trips', 'battery', 'dashboard'];
    render(
      <AppLayout activeKey="battery">
        <div>Battery content</div>
      </AppLayout>
    );

    const expected = ['Trips', 'Battery', 'Phantom Drain', 'Overview', 'Charging', 'Efficiency', 'Health', 'Ownership'];
    const names = (nav: HTMLElement) => within(nav).getAllByRole('button').map((button) => button.textContent);
    expect(names(screen.getByRole('navigation')).slice(0, expected.length)).toEqual(expected);
    fireEvent.click(screen.getByRole('button', { name: 'Toggle navigation' }));
    expect(names(screen.getByRole('navigation', { name: 'Primary navigation' }))).toEqual(expected);
  });

  it('holds the pages hidden, never in another order, while the saved order is loading', () => {
    appLayoutPageOrder.pending = true;
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    expect(screen.getByRole('button', { name: 'Trips' }).closest('.invisible')).not.toBeNull();
  });

  it('shows no release link when the build is not behind a newer release', () => {
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    expect(screen.queryByRole('link', { name: /GitHub Releases/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Collapse sidebar'));
    expect(screen.queryByRole('link', { name: /GitHub Releases/ })).not.toBeInTheDocument();
  });

  it('shows the warning release link beside Settings in expanded and collapsed footers when an update exists', () => {
    releaseCheck.updateAvailable = true;
    releaseCheck.status.latestVersion = '2026.10.2';
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    const expandedLink = screen.getByRole('link', { name: /GitHub Releases/ });
    expect(expandedLink).toHaveAttribute('href', 'https://github.com/bballdavis/Riviamigo/releases');
    expect(expandedLink).toHaveAttribute('target', '_blank');
    expect(expandedLink).toHaveClass('text-status-warning');
    expect(screen.getByRole('button', { name: 'Open settings' }).parentElement).toContainElement(expandedLink);

    fireEvent.click(screen.getByLabelText('Collapse sidebar'));
    const collapsedLink = screen.getByRole('link', { name: /GitHub Releases/ });
    expect(collapsedLink.closest('[class*="grid-cols-[24px_24px]"]')).toBeInTheDocument();
  });

  it('shows a versioned update marker on the keyboard-accessible link in the mobile drawer', () => {
    releaseCheck.updateAvailable = true;
    releaseCheck.status.latestVersion = '2026.10.1';
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Toggle navigation' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Navigation' }));
    const releases = sheet.getByRole('link', { name: 'New release 2026.10.1 available. View GitHub Releases' });
    expect(releases).toHaveAttribute('href', 'https://github.com/bballdavis/Riviamigo/releases');
    expect(releases).toHaveAttribute('target', '_blank');
    expect(releases).toHaveClass('h-12', 'w-12');
    expect(releases.querySelector('svg')).toHaveClass('h-5', 'w-5');
    expect(releases).toHaveClass('text-status-warning');
    act(() => releases.focus());
    expect(releases).toHaveFocus();
    expect(screen.getByRole('tooltip')).toHaveTextContent('2026.10.1+dev');
    expect(screen.getByRole('tooltip')).toHaveTextContent('Latest2026.10.1');
  });

  it('keeps the main content centered inside the current sidebar width', () => {
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    const main = document.querySelector('main.rm-app-main');

    expect(main).toHaveClass('lg:pl-64');
    expect(main).not.toHaveClass('lg:pl-[72px]');

    fireEvent.click(screen.getByLabelText('Collapse sidebar'));

    expect(main).toHaveClass('lg:pl-[72px]');
    expect(main).not.toHaveClass('lg:pl-64');

    fireEvent.click(screen.getByLabelText('Expand sidebar'));

    expect(main).toHaveClass('lg:pl-64');
    expect(main).not.toHaveClass('lg:pl-[72px]');
  });

  it('paints no fixed decoration behind the page', () => {
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    // The page wrapper's opaque background paints over a fixed layer at a
    // negative z-index everywhere except below content that overflows the
    // page, where the layer used to show as a tinted rectangle in the corner.
    expect(document.querySelector('.fixed.-z-10')).toBeNull();
  });

  it('keeps the sidebar collapsed after navigating from a collapsed nav item', () => {
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    const main = document.querySelector('main.rm-app-main');

    fireEvent.click(screen.getByLabelText('Collapse sidebar'));
    expect(main).toHaveClass('lg:pl-[72px]');

    fireEvent.click(screen.getByRole('button', { name: 'Battery' }));

    expect(navigate).toHaveBeenCalledWith({ to: '/battery' });
    expect(main).toHaveClass('lg:pl-[72px]');
    expect(localStorage.getItem('rm-sidebar-collapsed')).toBe('true');
  });

  it('uses the full battery icon for the main battery nav item', () => {
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    const batteryButton = screen.getByRole('button', { name: 'Battery' });

    expect(batteryButton.querySelector('[data-nav-icon="battery-full"]')).toBeInTheDocument();
  });

  it('navigates to the vehicle health dashboard from the Health nav item', () => {
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Health' }));

    expect(navigate).toHaveBeenCalledWith({ to: '/vehicle-health' });
  });

  it('lists Ownership only while the user has it turned on', () => {
    const { unmount } = render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );
    expect(screen.getByRole('button', { name: 'Ownership' })).toBeInTheDocument();
    unmount();

    appLayoutOwnership.enabled = false;
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );
    expect(screen.queryByRole('button', { name: 'Ownership' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Health' })).toBeInTheDocument();
  });

  it('centers the collapsed vehicle status when the battery indicator is unavailable', () => {
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    fireEvent.click(screen.getByLabelText('Collapse sidebar'));

    const statusRow = document.querySelector('[data-collapsed-status-row]');

    expect(statusRow).toHaveClass('justify-center');
    expect(statusRow).not.toHaveClass('grid-cols-[24px_24px]');
  });

  it('shows an unhealthy feed and rate-limits repeated failure toasts', () => {
    currentStatusData = {
      auth_state: 'needs_reauth',
      auth_reason_code: 'credentials_missing',
      worker_health: 'error',
      worker_health_msg: 'Rivian credentials are missing; reconnect the vehicle',
      telemetry_stale: true,
    };
    const toast = vi.fn();
    window.addEventListener('riviamigo:toast', toast as EventListener);

    const first = render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    expect(screen.getByLabelText('Vehicle status: Feed unhealthy')).toBeInTheDocument();
    expect(toast).toHaveBeenCalledTimes(1);
    expect((toast.mock.calls[0]?.[0] as CustomEvent).detail).toMatchObject({
      title: 'Rivian feed disconnected',
      variant: 'error',
    });

    first.unmount();
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    expect(toast).toHaveBeenCalledTimes(1);
    window.removeEventListener('riviamigo:toast', toast as EventListener);
  });

  it('leaves a gap between the fixed mobile header and the page content', () => {
    const { container } = render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    // The header is 3.5rem plus the top inset; the content clears it and then
    // pads like its other sides, so the page title never touches the header.
    const content = container.querySelector('.rm-app-content');
    expect(content).toHaveClass('pt-[calc(4.5rem+env(safe-area-inset-top,0px))]');
    expect(content).toHaveClass('sm:pt-[calc(5rem+env(safe-area-inset-top,0px))]');
  });

  it('shows a paused vehicle as paused and raises no feed warning', () => {
    vehicleCollectionPaused = true;
    currentStatusData = {
      worker_health: 'stale',
      telemetry_stale: true,
      telemetry_stale_reason: 'ws_silent',
    };
    const toast = vi.fn();
    window.addEventListener('riviamigo:toast', toast as EventListener);

    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    expect(screen.getByLabelText('Vehicle status: Paused')).toBeInTheDocument();
    expect(screen.queryByLabelText('Vehicle status: Feed unhealthy')).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
    window.removeEventListener('riviamigo:toast', toast as EventListener);
  });

  it('shows the paused glyph in the collapsed sidebar', () => {
    vehicleCollectionPaused = true;
    currentStatusData = { worker_health: 'stale', telemetry_stale: true };
    localStorage.setItem('rm-sidebar-collapsed', 'true');

    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    expect(screen.getAllByTitle('Vehicle status: Paused').length).toBeGreaterThan(0);
  });

  it('shows browser reconnecting before an old upstream feed error', () => {
    currentStatusData = {
      worker_health: 'error',
      worker_health_msg: 'Old upstream failure',
    };
    liveConnected = false;
    liveConnectionState = 'connecting';

    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    expect(screen.getByLabelText('Vehicle status: Reconnecting...')).toBeInTheDocument();
    expect(screen.queryByLabelText('Vehicle status: Feed unhealthy')).not.toBeInTheDocument();
  });

  it('keeps a connected feed online when only telemetry freshness is stale', () => {
    currentStatusData = {
      worker_health: 'connected',
      telemetry_stale: true,
      telemetry_stale_reason: 'battery_stale',
    };
    const toast = vi.fn();
    window.addEventListener('riviamigo:toast', toast as EventListener);

    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    expect(screen.getByLabelText('Vehicle status: Online')).toBeInTheDocument();
    expect(screen.queryByLabelText('Vehicle status: Feed unhealthy')).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();

    window.removeEventListener('riviamigo:toast', toast as EventListener);
  });

  it('shows an advisory Rivian renewal action without marking a healthy feed unhealthy', () => {
    currentStatusData = {
      worker_health: 'connected',
      renewal_state: 'renewal_soon',
      expected_renewal_at: '2027-02-23T12:00:00Z',
    };

    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    expect(screen.getByLabelText('Vehicle status: Online')).toBeInTheDocument();
    const renewalAction = screen.getByRole('button', { name: /renew rivian by/i });
    expect(renewalAction).toBeInTheDocument();
    fireEvent.click(renewalAction);
    expect(navigate).toHaveBeenCalledWith({ to: '/settings' });
  });

  it('shows a degraded collector as an unhealthy feed', () => {
    currentStatusData = {
      worker_health: 'degraded',
      worker_health_msg: 'Rivian subscription has no active subscriptions',
    };

    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    expect(screen.getByLabelText('Vehicle status: Feed unhealthy')).toBeInTheDocument();
  });

  it('shows phantom drain as a battery child item and navigates to it', () => {
    render(
      <AppLayout activeKey="battery.phantom-drain">
        <div>Battery content</div>
      </AppLayout>
    );

    expect(screen.getByText('Phantom Drain')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Phantom Drain'));

    expect(navigate).toHaveBeenCalledWith({ to: '/battery/phantom-drain' });
  });

  it('does not show battery child nav outside battery section', () => {
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    expect(screen.queryByText('Phantom Drain')).not.toBeInTheDocument();
  });

  describe('collapsed sidebar flyout', () => {
    function renderCollapsed(activeKey = 'dashboard') {
      localStorage.setItem('rm-sidebar-collapsed', 'true');
      return render(
        <AppLayout activeKey={activeKey}>
          <div>Content</div>
        </AppLayout>
      );
    }

    function batteryTrigger() {
      return screen.getByRole('button', { name: 'Battery', expanded: false });
    }

    it('opens on hover with text labels for the parent and its child, then navigates', () => {
      renderCollapsed();
      expect(screen.queryByRole('group', { name: 'Battery pages' })).not.toBeInTheDocument();

      fireEvent.mouseEnter(batteryTrigger());

      const flyout = within(screen.getByRole('group', { name: 'Battery pages' }));
      expect(flyout.getByRole('button', { name: 'Battery' })).toBeInTheDocument();
      expect(flyout.getByRole('button', { name: 'Phantom Drain' })).toHaveTextContent('Phantom Drain');

      fireEvent.click(flyout.getByRole('button', { name: 'Phantom Drain' }));
      expect(navigate).toHaveBeenCalledWith({ to: '/battery/phantom-drain' });
      expect(screen.queryByRole('group', { name: 'Battery pages' })).not.toBeInTheDocument();
      expect(document.querySelector('main.rm-app-main')).toHaveClass('lg:pl-[72px]');
    });

    it('lists the parent so Battery itself is still reachable', () => {
      renderCollapsed();
      fireEvent.mouseEnter(batteryTrigger());
      fireEvent.click(within(screen.getByRole('group', { name: 'Battery pages' })).getByRole('button', { name: 'Battery' }));
      expect(navigate).toHaveBeenCalledWith({ to: '/battery' });
    });

    it('opens on keyboard focus, and a click on the icon still navigates to Battery', () => {
      renderCollapsed();
      act(() => batteryTrigger().focus());
      expect(screen.getByRole('group', { name: 'Battery pages' })).toBeInTheDocument();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('group', { name: 'Battery pages' })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Battery' }));
      expect(navigate).toHaveBeenCalledWith({ to: '/battery' });
      expect(screen.queryByRole('group', { name: 'Battery pages' })).not.toBeInTheDocument();
    });

    it('closes on Escape and returns focus to the icon without reopening', () => {
      renderCollapsed();
      act(() => batteryTrigger().focus());
      const phantom = within(screen.getByRole('group', { name: 'Battery pages' })).getByRole('button', { name: 'Phantom Drain' });
      act(() => phantom.focus());
      expect(phantom).toHaveFocus();

      fireEvent.keyDown(phantom, { key: 'Escape' });

      expect(screen.queryByRole('group', { name: 'Battery pages' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Battery' })).toHaveFocus();
    });

    it('moves between the icon and the flyout entries with the arrow keys', () => {
      renderCollapsed();
      act(() => batteryTrigger().focus());
      const trigger = screen.getByRole('button', { name: 'Battery', expanded: true });
      fireEvent.keyDown(trigger, { key: 'ArrowRight' });
      expect(within(screen.getByRole('group', { name: 'Battery pages' })).getByRole('button', { name: 'Battery' })).toHaveFocus();
      act(() => trigger.focus());
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      const flyout = within(screen.getByRole('group', { name: 'Battery pages' }));
      expect(flyout.getByRole('button', { name: 'Battery' })).toHaveFocus();
      fireEvent.keyDown(flyout.getByRole('button', { name: 'Battery' }), { key: 'ArrowDown' });
      expect(flyout.getByRole('button', { name: 'Phantom Drain' })).toHaveFocus();
      fireEvent.keyDown(flyout.getByRole('button', { name: 'Phantom Drain' }), { key: 'ArrowUp' });
      expect(flyout.getByRole('button', { name: 'Battery' })).toHaveFocus();
    });

    it('closes after a grace delay when the pointer leaves, but not while it moves into the flyout', () => {
      vi.useFakeTimers();
      try {
        renderCollapsed();
        const trigger = batteryTrigger();
        fireEvent.mouseEnter(trigger);
        const flyoutEl = screen.getByRole('group', { name: 'Battery pages' });

        fireEvent.mouseLeave(trigger.parentElement!);
        act(() => { vi.advanceTimersByTime(100); });
        expect(screen.getByRole('group', { name: 'Battery pages' })).toBeInTheDocument();
        fireEvent.mouseEnter(flyoutEl.parentElement!);
        act(() => { vi.advanceTimersByTime(500); });
        expect(screen.getByRole('group', { name: 'Battery pages' })).toBeInTheDocument();

        fireEvent.mouseLeave(flyoutEl.parentElement!);
        act(() => { vi.advanceTimersByTime(500); });
        expect(screen.queryByRole('group', { name: 'Battery pages' })).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the parent icon highlighted on a child route and marks the current flyout entry', () => {
      renderCollapsed('battery.phantom-drain');
      const trigger = screen.getByRole('button', { name: 'Battery' });
      expect(trigger).toHaveAttribute('aria-current', 'page');
      expect(trigger).toHaveClass('bg-accent-muted', 'text-accent');

      fireEvent.mouseEnter(trigger);
      const flyout = within(screen.getByRole('group', { name: 'Battery pages' }));
      expect(flyout.getByRole('button', { name: 'Phantom Drain' })).toHaveAttribute('aria-current', 'page');
      expect(flyout.getByRole('button', { name: 'Battery' })).not.toHaveAttribute('aria-current');
    });

    it('keeps the tooltip title and no flyout on items without children', () => {
      renderCollapsed();
      const charging = screen.getByTitle('Charging');
      fireEvent.mouseEnter(charging);
      expect(screen.queryByRole('group')).not.toBeInTheDocument();
    });

    it('leaves expanded mode and the mobile drawer as they were', () => {
      render(
        <AppLayout activeKey="dashboard">
          <div>Content</div>
        </AppLayout>
      );
      fireEvent.mouseEnter(screen.getByRole('button', { name: 'Battery' }));
      expect(screen.queryByRole('group', { name: 'Battery pages' })).not.toBeInTheDocument();
      expect(screen.queryByText('Phantom Drain')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Toggle navigation' }));
      const sheet = within(screen.getByRole('dialog', { name: 'Navigation' }));
      expect(sheet.queryByText('Phantom Drain')).not.toBeInTheDocument();
    });

    it('lists Phantom Drain inline in the mobile drawer while on the battery section', () => {
      render(
        <AppLayout activeKey="battery">
          <div>Content</div>
        </AppLayout>
      );
      fireEvent.click(screen.getByRole('button', { name: 'Toggle navigation' }));
      const sheet = within(screen.getByRole('dialog', { name: 'Navigation' }));
      expect(sheet.getByText('Phantom Drain')).toBeInTheDocument();
    });
  });

  it('opens a full-screen mobile navigation sheet with touch-safe destinations and utilities', async () => {
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    const trigger = screen.getByRole('button', { name: 'Toggle navigation' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(trigger);

    const sheet = screen.getByRole('dialog', { name: 'Navigation' });
    const sheetControls = within(sheet);
    await waitFor(() => expect(sheetControls.getByRole('button', { name: 'Close navigation' })).toHaveFocus());
    const overview = sheetControls.getByRole('button', { name: 'Overview' });
    const battery = sheetControls.getByRole('button', { name: 'Battery' });
    const settings = sheetControls.getByRole('button', { name: 'Open settings' });
    const signOut = sheetControls.getByRole('button', { name: 'Sign out' });

    expect(sheet).toHaveAttribute('data-mobile-navigation', 'true');
    expect(sheet).toHaveClass('inset-0');
    expect(overview).toHaveAttribute('aria-current', 'page');
    expect(overview).toHaveClass('min-h-12');
    expect(battery).toHaveClass('min-h-12');
    expect(settings.parentElement).toBe(signOut.parentElement);
    expect(sheetControls.getByLabelText('Vehicle status: Online').parentElement).toHaveClass(
      'h-12'
    );
    expect(sheetControls.getByLabelText('Vehicle status: Online').querySelector('svg')).toHaveClass(
      'h-5',
      'w-5'
    );
    const theme = sheetControls.getByRole('button', { name: /Theme options/i });
    expect(theme).toHaveClass('h-11', 'w-11');
    fireEvent.click(theme);
    expect(await screen.findByRole('menuitemradio', { name: /dark/i })).toHaveFocus();
    expect(screen.getByRole('menu', { name: 'Theme options' })).toHaveClass('z-[70]');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menuitemradio', { name: /dark/i })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeInTheDocument();
    expect(theme).toHaveFocus();
    fireEvent.click(theme);
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /system/i }));
    expect(updateThemePreferences).toHaveBeenCalledWith(expect.objectContaining({ mode: 'system' }), 'theme-etag-1');
    expect(theme).toHaveFocus();
    expect(settings).toHaveClass('h-12');
    expect(signOut).toHaveClass('h-12');

    fireEvent.click(battery);

    expect(navigate).toHaveBeenCalledWith({ to: '/battery' });
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle navigation' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Navigation' })).getByRole('button', {
        name: 'Open settings',
      })
    );
    expect(navigate).toHaveBeenCalledWith({ to: '/settings' });
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle navigation' }));
    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Toggle navigation' })).toHaveFocus()
    );
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).not.toBeInTheDocument();
  });

  it('routes a selected mode through the account preference controller', async () => {
    render(
      <AppLayout activeKey="dashboard">
        <div>Dashboard content</div>
      </AppLayout>
    );

    fireEvent.click(screen.getAllByRole('button', { name: /Theme options/i })[0]!);
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /light/i }));

    await waitFor(() => {
      expect(updateThemePreferences).toHaveBeenCalledWith(
        { schemaVersion: 2, mode: 'light', selection: { kind: 'builtin', themeId: 'classic' } },
        'theme-etag-1'
      );
    });
  });
});
