import { act, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HELP_LINKS } from '../generated/helpLinks';
import {
  DEFAULT_DOCS_BASE_URL,
  docsBaseUrl,
  helpPageIdForNavKey,
  helpPageIdForSettingsSection,
  helpUrl,
} from '../lib/helpLinks';

const session = vi.hoisted(() => ({ userId: 'user-1' as string | null }));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));

vi.mock('@riviamigo/hooks', () => ({
  themeClient: { getPreferences: vi.fn(), updatePreferences: vi.fn() },
  useAuth: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = { accessToken: 'token', userId: session.userId, defaultVehicleId: 'vehicle-1', logout: vi.fn() };
    return selector ? selector(state) : state;
  },
  useResolvedVehicleSelection: () => ({
    effectiveVehicleId: 'vehicle-1',
    vehicleSelectionReady: true,
    vehicles: [{ id: 'vehicle-1', model: 'R1S' }],
  }),
  useOwnershipEnabled: () => true,
  useSidebarPageOrder: () => ({ pageOrder: null, pending: false }),
  useServerReachability: (selector: (state: { reachable: boolean }) => unknown) => selector({ reachable: true }),
  useMe: () => ({ data: { role: 'user' } }),
  useCurrentVehicleStatus: () => ({ data: null }),
  useVehicleStatus: () => ({ status: null, connected: true, connectionState: 'online' }),
}));

vi.mock('../hooks/useThemePreferenceController', () => ({
  useThemePreferenceController: () => ({ mode: 'dark', isPending: false, error: null, onModeChange: vi.fn() }),
}));

vi.mock('../hooks/useGithubReleaseCheck', () => ({
  useGithubReleaseCheck: () => ({
    updateAvailable: false,
    status: { latestVersion: null },
    version: { data: { version: '2026.10.1+dev' } },
  }),
}));

import { AppLayout } from '../components/layout/AppLayout';
import { HelpFooter } from '../components/layout/HelpFooter';
import { useHelpLinksPreference } from '../components/layout/useHelpLinksPreference';

const STORAGE_KEY = (userId: string) => `rm-show-help-links:${userId}`;
const LINK_NAME = /Help with this page/;

describe('help links', () => {
  beforeEach(() => {
    localStorage.clear();
    session.userId = 'user-1';
    vi.unstubAllEnvs();
  });

  describe('URLs', () => {
    it('joins the base URL, the generated path, and the heading anchor', () => {
      expect(helpUrl('trips')).toBe('https://riviamigo.com/docs/using-riviamigo/trips/');
      expect(helpUrl('charging.session')).toBe('https://riviamigo.com/docs/using-riviamigo/charging/#session-details');
      expect(helpUrl('dashboard.edit')).toBe(
        'https://riviamigo.com/docs/using-riviamigo/edit-dashboards/#move-resize-and-remove-widgets',
      );
    });

    it('lets a self-hoster point at their own docs with VITE_DOCS_BASE_URL', () => {
      expect(docsBaseUrl()).toBe(DEFAULT_DOCS_BASE_URL);
      vi.stubEnv('VITE_DOCS_BASE_URL', ' https://docs.example.home/riviamigo// ');
      expect(docsBaseUrl()).toBe('https://docs.example.home/riviamigo');
      expect(helpUrl('health')).toBe('https://docs.example.home/riviamigo/using-riviamigo/vehicle-health/');
      vi.stubEnv('VITE_DOCS_BASE_URL', '   ');
      expect(docsBaseUrl()).toBe(DEFAULT_DOCS_BASE_URL);
    });

    it('maps nav keys and settings sections to a generated help page', () => {
      expect(helpPageIdForNavKey('dashboard')).toBe('overview');
      expect(helpPageIdForNavKey('battery.phantom-drain')).toBe('battery.phantom-drain');
      expect(helpPageIdForNavKey('settings')).toBeNull();
      expect(helpPageIdForSettingsSection('appearance')).toBe('settings.appearance');
      expect(helpPageIdForSettingsSection('nonsense')).toBeNull();
      // Every nav key and Settings section the app registers resolves to a guide.
      for (const key of ['dashboard', 'battery', 'charging', 'trips', 'efficiency', 'health', 'ownership', 'users']) {
        expect(HELP_LINKS[helpPageIdForNavKey(key)!]).toBeDefined();
      }
    });
  });

  describe('HelpFooter', () => {
    it('renders nothing by default', () => {
      render(<HelpFooter pageId="trips" />);
      expect(screen.queryByRole('link', { name: LINK_NAME })).toBeNull();
    });

    it('shows a new-tab link to the page guide once the preference is on', () => {
      localStorage.setItem(STORAGE_KEY('user-1'), 'true');
      render(<HelpFooter pageId="charging.session" />);

      const link = screen.getByRole('link', { name: LINK_NAME });
      expect(link).toHaveAttribute('href', 'https://riviamigo.com/docs/using-riviamigo/charging/#session-details');
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      expect(link).toHaveAccessibleName(/^Help with this page\s*\(opens in a new tab\)$/);
      // A 44 px tap target on phones, and a muted, centered line rather than a bar.
      expect(link).toHaveClass('min-h-11', 'text-xs', 'text-fg-tertiary');
      expect(screen.getByTestId('help-footer')).toHaveClass('flex', 'justify-center');
      expect(screen.getByTestId('help-footer')).not.toHaveClass('sticky', 'fixed');
    });

    it('renders nothing when the page has no help page, even with the preference on', () => {
      localStorage.setItem(STORAGE_KEY('user-1'), 'true');
      render(<HelpFooter pageId={null} />);
      expect(screen.queryByRole('link', { name: LINK_NAME })).toBeNull();
    });

    it('keeps the preference per user in this browser', () => {
      localStorage.setItem(STORAGE_KEY('user-1'), 'true');
      session.userId = 'user-2';
      render(<HelpFooter pageId="trips" />);
      expect(screen.queryByRole('link', { name: LINK_NAME })).toBeNull();
    });

    it('follows a change made elsewhere in the app without a reload', () => {
      render(<HelpFooter pageId="trips" />);
      expect(screen.queryByRole('link', { name: LINK_NAME })).toBeNull();

      const { result } = renderHook(() => useHelpLinksPreference('user-1'));
      act(() => result.current[1](true));
      expect(localStorage.getItem(STORAGE_KEY('user-1'))).toBe('true');
      expect(screen.getByRole('link', { name: LINK_NAME })).toBeInTheDocument();

      act(() => result.current[1](false));
      expect(screen.queryByRole('link', { name: LINK_NAME })).toBeNull();
    });
  });

  describe('AppLayout', () => {
    function renderLayout(props: { activeKey: string; helpPageId?: Parameters<typeof AppLayout>[0]['helpPageId'] }) {
      return render(<AppLayout {...props}><p>Page body</p></AppLayout>);
    }

    it('adds nothing while the preference is off', () => {
      renderLayout({ activeKey: 'trips' });
      expect(screen.queryByRole('link', { name: LINK_NAME })).toBeNull();
    });

    it('links each nav-keyed page to its own guide at the end of the content', () => {
      localStorage.setItem(STORAGE_KEY('user-1'), 'true');
      const { unmount } = renderLayout({ activeKey: 'efficiency' });

      const link = screen.getByRole('link', { name: LINK_NAME });
      expect(link).toHaveAttribute('href', 'https://riviamigo.com/docs/using-riviamigo/efficiency/');
      // After the page content, inside the same flow.
      const body = screen.getByText('Page body');
      expect(body.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(link.closest('.rm-app-content')).not.toBeNull();
      unmount();

      renderLayout({ activeKey: 'dashboard' });
      expect(screen.getByRole('link', { name: LINK_NAME })).toHaveAttribute(
        'href',
        'https://riviamigo.com/docs/using-riviamigo/vehicle-overview/',
      );
    });

    it('lets a page name its own guide, such as a Settings section', () => {
      localStorage.setItem(STORAGE_KEY('user-1'), 'true');
      renderLayout({ activeKey: 'settings', helpPageId: 'settings.units' });
      expect(screen.getByRole('link', { name: LINK_NAME })).toHaveAttribute(
        'href',
        'https://riviamigo.com/docs/overview/features/#units',
      );
    });

    it('shows no link for a shared nav key without a named page, or when a page opts out', () => {
      localStorage.setItem(STORAGE_KEY('user-1'), 'true');
      const { unmount } = renderLayout({ activeKey: 'settings' });
      expect(screen.queryByRole('link', { name: LINK_NAME })).toBeNull();
      unmount();

      renderLayout({ activeKey: 'trips', helpPageId: null });
      expect(screen.queryByRole('link', { name: LINK_NAME })).toBeNull();
    });
  });

  it('picks up a change made in another tab through the storage event', () => {
    const { result } = renderHook(() => useHelpLinksPreference('user-9'));
    expect(result.current[0]).toBe(false);
    act(() => {
      localStorage.setItem(STORAGE_KEY('user-9'), 'true');
      window.dispatchEvent(new Event('storage'));
    });
    expect(result.current[0]).toBe(true);
  });
});
