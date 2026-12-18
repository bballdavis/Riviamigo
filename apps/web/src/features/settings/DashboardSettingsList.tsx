import React from 'react';
import {
  Copy,
  Download,
  ExternalLink,
  Lock,
  Pencil,
  RotateCcw,
  Trash2,
  Unlock,
  UserRoundPen,
  type LucideIcon,
} from 'lucide-react';
import { Badge, Button, Tooltip } from '@riviamigo/ui/primitives';
import { downloadDashboardYaml, getDefaultBySlug } from '@riviamigo/dashboards';
import type {
  DashboardConfig,
  useCloneDashboard,
  useCreateDashboard,
  useDeleteDashboard,
  useRestoreAdminDashboardDefault,
  useSetAdminDashboardLock,
} from '@riviamigo/dashboards';
import { SettingsConfirmationDialog, type SettingsConfirmation } from './SettingsConfirmationDialog';
import {
  appDefaultResetCopy,
  RESET_TO_APP_DEFAULT_ICON,
  ResetToAppDefaultDialog,
  ResetToAppDefaultTooltip,
} from './ResetToAppDefault';
import { defineSettingsTargets } from '@/features/settings/search/settingsTarget';

/**
 * Search metadata for anchors this section renders through props and lookup tables. The row
 * actions pass their `anchor` through `DashboardActionButton`, so the JSX spells the id and
 * this block describes it.
 */
defineSettingsTargets({
  'dashboards-system-defaults': {
    label: 'System default dashboards',
    description: 'Dashboards shared across this installation.',
    keywords: ['defaults', 'app default', 'shared', 'admin'],
  },
  'dashboards-my-dashboards': {
    label: 'My dashboards',
    description: 'Your private dashboards and personal copies of defaults.',
    keywords: ['personal', 'custom', 'mine', 'private'],
  },
  'dashboards-open': {
    label: 'Open a dashboard',
    description: 'Go to a dashboard from the list.',
    keywords: ['view', 'launch', 'go to'],
  },
  'dashboards-edit': {
    label: 'Edit a dashboard',
    description: 'Open a dashboard in edit mode.',
    keywords: ['layout', 'widgets', 'rearrange', 'customize layout'],
  },
  'dashboards-customize': {
    label: 'Customize a default dashboard',
    description: 'Create your own copy of a system default.',
    keywords: ['personal copy', 'clone', 'override', 'my version'],
  },
  'dashboards-duplicate': {
    label: 'Duplicate a dashboard',
    description: 'Make a copy of one of your dashboards.',
    keywords: ['copy', 'clone'],
  },
  'dashboards-export': {
    label: 'Export a dashboard',
    description: 'Download a dashboard as a YAML file.',
    keywords: ['yaml', 'download', 'backup', 'share', 'save as file'],
  },
  'dashboards-lock': {
    label: 'Lock or unlock a default dashboard',
    description: 'Stop or allow people from customizing a system default.',
    keywords: ['prevent edits', 'protect', 'admin'],
    requires: 'systemAdmin',
  },
  'dashboards-reset-app-default': {
    label: 'Reset a default dashboard to the app default',
    description: 'Replace any changes to a system default with the app default that ships with Riviamigo.',
    keywords: ['restore', 'factory', 'revert', 'original', 'admin'],
    requires: 'systemAdmin',
  },
  'dashboards-delete': {
    label: 'Reset to default or delete a personal dashboard',
    description: 'Remove your copy of a default, or delete a dashboard you made.',
    keywords: ['remove', 'discard', 'revert', 'trash'],
  },
});

export type DashboardActionKey =
  | 'open'
  | 'edit'
  | 'customize'
  | 'duplicate'
  | 'export'
  | 'lock'
  | 'unlock'
  | 'reset'
  | 'delete';

/**
 * Every row action is icon-only, so each one owns a glyph no other action shares; the rich
 * tooltip and the accessible name carry what the icon cannot.
 */
export const DASHBOARD_ACTION_ICONS: Record<DashboardActionKey, LucideIcon> = {
  open: ExternalLink,
  edit: Pencil,
  customize: UserRoundPen,
  duplicate: Copy,
  export: Download,
  lock: Lock,
  unlock: Unlock,
  reset: RotateCcw,
  delete: Trash2,
};

interface DashboardActionCopy {
  label: string;
  description: string;
  note?: string;
}

const CONFIRMS_FIRST = 'Asks you to confirm first.';

/** The tooltip and accessible-name copy for an action. Open and Edit differ between a system default and a personal row. */
export function dashboardActionCopy(key: DashboardActionKey, isDefault: boolean): DashboardActionCopy {
  switch (key) {
    case 'open':
      return isDefault
        ? { label: 'Open default', description: 'View the shared system version, even if you have your own copy.' }
        : { label: 'Open', description: 'View this dashboard.' };
    case 'edit':
      return isDefault
        ? { label: 'Edit default', description: 'Change the shared layout for everyone who has not made their own copy.' }
        : { label: 'Edit', description: 'Rearrange widgets and change this dashboard\'s settings.' };
    case 'customize':
      return {
        label: 'Customize',
        description: 'Create your own copy of this default. It becomes active for you; the shared version stays as it is.',
      };
    case 'duplicate':
      return { label: 'Duplicate', description: 'Make an independent copy of this dashboard and open it for editing.' };
    case 'export':
      return { label: 'Export', description: 'Download this dashboard as a YAML file.' };
    case 'lock':
      return { label: 'Lock', description: 'Only administrators can change this default.' };
    case 'unlock':
      return { label: 'Unlock', description: 'Let other people customize this default again.' };
    case 'reset':
      return {
        label: 'Reset to default',
        description: 'Remove your personal copy so the system default is active for you again.',
        note: CONFIRMS_FIRST,
      };
    case 'delete':
      return { label: 'Delete', description: 'Remove this dashboard from your account.', note: CONFIRMS_FIRST };
  }
}

function DashboardActionButton({
  action,
  dashboard,
  danger = false,
  loading,
  anchor,
  onClick,
}: {
  action: DashboardActionKey;
  dashboard: DashboardConfig;
  danger?: boolean;
  loading?: boolean;
  anchor: string;
  onClick: () => void;
}) {
  const Icon = DASHBOARD_ACTION_ICONS[action];
  const { label, description, note } = dashboardActionCopy(action, dashboard.isDefault);
  return (
    <Tooltip
      contentClassName="w-64"
      content={
        <span className="grid gap-1.5">
          <span className="flex items-center gap-2">
            <span
              className={[
                'grid h-6 w-6 shrink-0 place-items-center rounded-md',
                danger ? 'bg-status-danger/15 text-status-danger' : 'bg-accent/15 text-accent',
              ].join(' ')}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <span className="text-xs font-semibold text-fg">{label}</span>
          </span>
          <span className="leading-4 text-fg-secondary">{description}</span>
          {note ? <span className="leading-4 text-fg-tertiary">{note}</span> : null}
        </span>
      }
    >
      <Button
        variant={danger ? 'danger' : 'secondary'}
        size="sm"
        className="h-11 w-11 px-0 sm:h-8 sm:w-8"
        aria-label={`${label}: ${dashboard.name}`}
        data-settings-anchor={anchor}
        loading={loading ?? false}
        iconLeft={<Icon className="h-4 w-4 sm:h-3.5 sm:w-3.5" aria-hidden="true" />}
        onClick={onClick}
      />
    </Tooltip>
  );
}

export function dashboardActionId(dashboard: DashboardConfig) {
  if (!dashboard.isDefault) return dashboard.id;
  return getDefaultBySlug(dashboard.slug)?.id ?? dashboard.id;
}

export function DashboardSettingsList({
  title,
  dashboards,
  canManageDefaults,
  cloneDashboard,
  deleteDashboard,
  setDashboardLock,
  restoreDefaultDashboard,
  createDashboard,
  userBySlug,
  defaultBySlug,
  onCustomize,
  onDuplicate,
  onEdit,
}: {
  title: string;
  dashboards: DashboardConfig[];
  canManageDefaults: boolean;
  cloneDashboard: ReturnType<typeof useCloneDashboard>;
  deleteDashboard: ReturnType<typeof useDeleteDashboard>;
  setDashboardLock: ReturnType<typeof useSetAdminDashboardLock>;
  restoreDefaultDashboard: ReturnType<typeof useRestoreAdminDashboardDefault>;
  createDashboard: ReturnType<typeof useCreateDashboard>;
  userBySlug: Map<string, DashboardConfig>;
  defaultBySlug: Map<string, DashboardConfig>;
  onCustomize: (dashboard: DashboardConfig) => Promise<void>;
  onDuplicate: (dashboard: DashboardConfig) => void;
  onEdit: (dashboard: DashboardConfig, edit: boolean) => void;
}) {
  const [confirmation, setConfirmation] = React.useState<SettingsConfirmation | null>(null);
  const [resetTarget, setResetTarget] = React.useState<DashboardConfig | null>(null);
  async function confirmReset(target: DashboardConfig) {
    try {
      await restoreDefaultDashboard.mutateAsync(dashboardActionId(target));
    } catch {
      // The mutation records its own failure; the dialog only has to close.
    } finally {
      setResetTarget(null);
    }
  }
  const ResetIcon = RESET_TO_APP_DEFAULT_ICON;
  return (
    <section className="grid gap-2" data-settings-anchor={title === 'System Defaults' ? 'dashboards-system-defaults' : 'dashboards-my-dashboards'}>
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-medium uppercase tracking-wider text-fg-tertiary">{title}</h3>
        <span className="text-xs text-fg-tertiary">{dashboards.length}</span>
      </div>
      <div className="overflow-hidden rounded-xl border border-border">
        {dashboards.length === 0 ? (
          <div className="p-4 text-sm text-fg-tertiary">No dashboards here yet.</div>
        ) : (
          dashboards.map((dashboard) => {
            const isUserOwned = dashboard.ownerId != null;
            const canEdit = isUserOwned || (dashboard.isDefault && canManageDefaults);
            const personalCopy = userBySlug.get(dashboard.slug);
            const systemDefault = defaultBySlug.get(dashboard.slug);
            const isActive = isUserOwned || !personalCopy;
            return (
              <div
                key={dashboard.id}
                className="grid gap-3 border-b border-border bg-bg last:border-0 p-3 md:grid-cols-[minmax(0,1fr)_auto]"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-medium text-fg">{dashboard.name}</p>
                    <Badge variant={dashboard.isDefault ? 'info' : 'default'} size="sm">
                      {dashboard.isDefault ? 'App default' : 'User'}
                    </Badge>
                    {dashboard.isLocked ? <Badge variant="warning" size="sm">Locked</Badge> : null}
                    {isActive ? <Badge variant="success" size="sm">Active for you</Badge> : null}
                  </div>
                  <p className="mt-1 text-xs text-fg-tertiary">
                    {dashboard.slug} &middot; {dashboard.widgets.length} widgets
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <DashboardActionButton
                    action="open"
                    dashboard={dashboard}
                    anchor="dashboards-open"
                    onClick={() => onEdit(dashboard, false)}
                  />
                  {canEdit ? (
                    <DashboardActionButton
                      action="edit"
                      dashboard={dashboard}
                      anchor="dashboards-edit"
                      onClick={() => onEdit(dashboard, true)}
                    />
                  ) : null}
                  {dashboard.isDefault ? (
                    personalCopy ? null : (
                      <DashboardActionButton
                        action="customize"
                        dashboard={dashboard}
                        anchor="dashboards-customize"
                        loading={createDashboard.isPending}
                        onClick={() => { void onCustomize(dashboard); }}
                      />
                    )
                  ) : (
                    <DashboardActionButton
                      action="duplicate"
                      dashboard={dashboard}
                      anchor="dashboards-duplicate"
                      loading={cloneDashboard.isPending && cloneDashboard.variables === dashboard.id}
                      onClick={() => { void onDuplicate(dashboard); }}
                    />
                  )}
                  <DashboardActionButton
                    action="export"
                    dashboard={dashboard}
                    anchor="dashboards-export"
                    onClick={() => downloadDashboardYaml(dashboard)}
                  />
                  {dashboard.isDefault && canManageDefaults ? (
                    <>
                      <DashboardActionButton
                        action={dashboard.isLocked ? 'unlock' : 'lock'}
                        dashboard={dashboard}
                        anchor="dashboards-lock"
                        loading={setDashboardLock.isPending && setDashboardLock.variables?.id === dashboardActionId(dashboard)}
                        onClick={() => setDashboardLock.mutate({ id: dashboardActionId(dashboard), locked: !dashboard.isLocked })}
                      />
                      <ResetToAppDefaultTooltip kind="dashboard" name={dashboard.name}>
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-11 w-11 px-0 sm:h-8 sm:w-8"
                          aria-label={appDefaultResetCopy('dashboard', dashboard.name).ariaLabel}
                          data-settings-anchor="dashboards-reset-app-default"
                          loading={restoreDefaultDashboard.isPending && restoreDefaultDashboard.variables === dashboardActionId(dashboard)}
                          iconLeft={<ResetIcon className="h-4 w-4 sm:h-3.5 sm:w-3.5" aria-hidden="true" />}
                          onClick={() => setResetTarget(dashboard)}
                        />
                      </ResetToAppDefaultTooltip>
                    </>
                  ) : null}
                  {isUserOwned ? (
                    <DashboardActionButton
                      action={systemDefault ? 'reset' : 'delete'}
                      dashboard={dashboard}
                      danger
                      anchor="dashboards-delete"
                      loading={deleteDashboard.isPending && deleteDashboard.variables === dashboard.id}
                      onClick={() => setConfirmation({
                        title: systemDefault
                          ? `Reset "${dashboard.name}" to the system default? This removes your personal dashboard copy.`
                          : `Delete "${dashboard.name}"? This removes your saved dashboard.`,
                        confirmLabel: systemDefault ? 'Reset to default' : 'Delete',
                        run: () => deleteDashboard.mutateAsync(dashboard.id),
                      })}
                    />
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>
      {resetTarget ? (
        <ResetToAppDefaultDialog
          kind="dashboard"
          name={resetTarget.name}
          pending={restoreDefaultDashboard.isPending}
          onCancel={() => { if (!restoreDefaultDashboard.isPending) setResetTarget(null); }}
          onConfirm={() => { void confirmReset(resetTarget); }}
        />
      ) : null}
      {confirmation ? (
        <SettingsConfirmationDialog confirmation={confirmation} onClose={() => setConfirmation(null)} />
      ) : null}
    </section>
  );
}
