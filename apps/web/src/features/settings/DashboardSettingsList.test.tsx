import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DashboardConfig } from '@riviamigo/dashboards';
import {
  DASHBOARD_ACTION_ICONS,
  DashboardSettingsList,
  dashboardActionCopy,
  type DashboardActionKey,
} from './DashboardSettingsList';

vi.mock('@riviamigo/dashboards', async () => {
  const actual = await vi.importActual<typeof import('@riviamigo/dashboards')>('@riviamigo/dashboards');
  return { ...actual, downloadDashboardYaml: vi.fn(), getDefaultBySlug: () => undefined };
});

function dashboard(overrides: Partial<DashboardConfig>): DashboardConfig {
  return {
    id: 'dash-1',
    slug: 'dashboard',
    name: 'Overview',
    description: null,
    isDefault: false,
    isLocked: false,
    ownerId: 'u1',
    widgets: [],
    ...overrides,
  } as DashboardConfig;
}

function idleMutation<T extends object>(extra: T = {} as T) {
  return { isPending: false, variables: undefined, mutate: vi.fn(), mutateAsync: vi.fn(), ...extra };
}

function renderList(dashboards: DashboardConfig[], canManageDefaults: boolean) {
  const defaults = dashboards.filter((entry) => entry.isDefault);
  const owned = dashboards.filter((entry) => !entry.isDefault);
  return render(
    <DashboardSettingsList
      title="Dashboards"
      dashboards={dashboards}
      canManageDefaults={canManageDefaults}
      cloneDashboard={idleMutation() as never}
      deleteDashboard={idleMutation() as never}
      setDashboardLock={idleMutation() as never}
      restoreDefaultDashboard={idleMutation() as never}
      createDashboard={idleMutation() as never}
      userBySlug={new Map(owned.map((entry) => [entry.slug, entry]))}
      defaultBySlug={new Map(defaults.map((entry) => [entry.slug, entry]))}
      onCustomize={vi.fn().mockResolvedValue(undefined)}
      onDuplicate={vi.fn()}
      onEdit={vi.fn()}
    />,
  );
}

function iconNames(row: HTMLElement) {
  return within(row)
    .getAllByRole('button')
    .map((button) => {
      const svg = button.querySelector('svg');
      return [...(svg?.classList ?? [])].find((name) => name !== 'lucide' && name.startsWith('lucide-'));
    });
}

describe('dashboard row actions', () => {
  it('gives every action its own icon', () => {
    const icons = Object.values(DASHBOARD_ACTION_ICONS);
    expect(new Set(icons).size).toBe(icons.length);
  });

  it('describes every action for the tooltip', () => {
    for (const key of Object.keys(DASHBOARD_ACTION_ICONS) as DashboardActionKey[]) {
      for (const isDefault of [true, false]) {
        const copy = dashboardActionCopy(key, isDefault);
        expect(copy.label).not.toBe('');
        expect(copy.description.length).toBeGreaterThan(10);
      }
    }
  });

  it('renders icon-only buttons with distinct icons and no visible text', () => {
    const system = dashboard({ id: 'sys', isDefault: true, ownerId: null, isLocked: true });
    renderList([system], true);

    const row = screen.getByText('Overview').closest('div.grid') as HTMLElement;
    const buttons = within(row).getAllByRole('button');
    // Open, Edit, Customize, Export, Unlock, Reset to app default.
    expect(buttons).toHaveLength(6);
    for (const button of buttons) {
      expect(button.textContent).toBe('');
      expect(button).toHaveAttribute('aria-label');
    }
    const icons = iconNames(row);
    expect(icons.every(Boolean)).toBe(true);
    expect(new Set(icons).size).toBe(icons.length);
  });

  it('keeps a personal row distinct too, with Duplicate and Delete', () => {
    renderList([dashboard({ id: 'mine', name: 'My Charging', slug: 'my-charging' })], false);

    const row = screen.getByText('My Charging').closest('div.grid') as HTMLElement;
    const labels = within(row).getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(labels).toEqual([
      'Open: My Charging',
      'Edit: My Charging',
      'Duplicate: My Charging',
      'Export: My Charging',
      'Delete: My Charging',
    ]);
    const icons = iconNames(row);
    expect(new Set(icons).size).toBe(icons.length);
  });

  it('shows a rich tooltip on hover and on keyboard focus', async () => {
    const user = userEvent.setup();
    renderList([dashboard({ id: 'mine', name: 'My Charging', slug: 'my-charging' })], false);

    await user.hover(screen.getByRole('button', { name: 'Export: My Charging' }));
    const hovered = await screen.findByRole('tooltip');
    expect(within(hovered).getByText('Export')).toBeInTheDocument();
    expect(within(hovered).getByText('Download this dashboard as a YAML file.')).toBeInTheDocument();

    await user.unhover(screen.getByRole('button', { name: 'Export: My Charging' }));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    const focused = await screen.findByRole('tooltip');
    expect(screen.getByRole('button', { name: 'Export: My Charging' })).toHaveFocus();
    expect(focused).toHaveTextContent('Download this dashboard as a YAML file.');
  });

  it('warns that destructive actions ask first', async () => {
    const user = userEvent.setup();
    renderList([dashboard({ id: 'mine', name: 'My Charging', slug: 'my-charging' })], false);

    await user.hover(screen.getByRole('button', { name: 'Delete: My Charging' }));
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('Remove this dashboard from your account.');
    expect(tooltip).toHaveTextContent('Asks you to confirm first.');
  });

  it('labels a system row "App default" and resets it with the shared popup and dialog', async () => {
    const user = userEvent.setup();
    const restore = idleMutation({ mutateAsync: vi.fn().mockResolvedValue(undefined) });
    const system = dashboard({ id: 'sys', isDefault: true, ownerId: null });
    render(
      <DashboardSettingsList
        title="Dashboards"
        dashboards={[system]}
        canManageDefaults
        cloneDashboard={idleMutation() as never}
        deleteDashboard={idleMutation() as never}
        setDashboardLock={idleMutation() as never}
        restoreDefaultDashboard={restore as never}
        createDashboard={idleMutation() as never}
        userBySlug={new Map()}
        defaultBySlug={new Map([[system.slug, system]])}
        onCustomize={vi.fn().mockResolvedValue(undefined)}
        onDuplicate={vi.fn()}
        onEdit={vi.fn()}
      />,
    );
    expect(screen.getByText('App default')).toBeInTheDocument();
    expect(screen.queryByText('Default')).not.toBeInTheDocument();

    const button = screen.getByRole('button', { name: 'Reset Overview to app default' });
    await user.hover(button);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('Reset to app default');
    expect(tooltip).toHaveTextContent(
      "Replace any changes to this system dashboard with the app default that ships with this version of Riviamigo. Your personal copies aren't changed.",
    );
    expect(tooltip).toHaveTextContent('Asks you to confirm first.');

    await user.click(button);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Reset Overview to the app default?' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Close confirmation' })).toBeInTheDocument();
    expect(restore.mutateAsync).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Reset' }));
    expect(restore.mutateAsync).toHaveBeenCalledWith('sys');
  });
});
