import React from 'react';
import { useOwnershipEnabled, useSidebarPageOrder, useUpdateSidebarPageOrder } from '@riviamigo/hooks';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, DEFAULT_NAV_ITEMS } from '@riviamigo/ui/primitives';
import { defineSettingsTargets } from '@/features/settings/search/settingsTarget';
import { moveShownPage, resolvePageOrder } from '@/lib/pageOrder';
import { saveFailure } from './drafts/saveFailure';
import { useSettingsDraft } from './drafts/SettingsDraftProvider';
import { useStagedValue } from './drafts/useStagedValue';
import { ReorderableList } from './ReorderableList';
import { appDefaultResetCopy, RESET_TO_APP_DEFAULT_ICON, ResetToAppDefaultDialog, ResetToAppDefaultTooltip } from './ResetToAppDefault';

defineSettingsTargets({
  'dashboards-page-order': {
    label: 'Page order',
    description: 'Change the order of the pages in the sidebar and phone menu, for everyone.',
    keywords: ['sidebar', 'menu', 'navigation', 'reorder', 'move pages', 'rearrange'],
    requires: 'systemAdmin',
  },
  'dashboards-page-order-reset': {
    label: 'Reset the page order to the app default',
    description: 'Put the sidebar pages back in the order that ships with Riviamigo.',
    keywords: ['restore', 'revert', 'original', 'sidebar', 'menu'],
    requires: 'systemAdmin',
    fallback: 'dashboards-page-order',
  },
});

const RESET_NAME = 'page order';

const PAGE_NOTES: Record<string, string> = {
  dashboard: 'Stays the page that opens first.',
  battery: 'Phantom Drain moves with it.',
};

/** Settings > Dashboards, admins only: the sidebar's page order, held until the Settings bar saves it. */
export function PageOrderSection() {
  const { pageOrder, loaded, isError, refetch } = useSidebarPageOrder();
  const update = useUpdateSidebarPageOrder();
  const ownershipEnabled = useOwnershipEnabled();
  const draft = useStagedValue<string[]>(resolvePageOrder(pageOrder));
  const [confirming, setConfirming] = React.useState(false);
  const [resetError, setResetError] = React.useState<string | null>(null);

  const { saving } = useSettingsDraft('sidebar-page-order', {
    isDirty: draft.isDirty,
    save: async () => {
      const next = draft.value;
      try {
        const saved = await update.mutateAsync(next);
        draft.commit(resolvePageOrder(saved.page_order), next);
      } catch (error) {
        throw saveFailure(error, 'The page order could not be saved. Try again.');
      }
    },
    discard: draft.reset,
  });

  async function confirmReset() {
    try {
      await update.mutateAsync(null);
      draft.commit(resolvePageOrder(null));
      setResetError(null);
    } catch {
      setResetError('The page order could not be reset. Try again.');
    } finally {
      setConfirming(false);
    }
  }

  const pages = draft.value.flatMap((key) => {
    const item = DEFAULT_NAV_ITEMS.find((entry) => entry.key === key);
    if (!item || (key === 'ownership' && !ownershipEnabled)) return [];
    return [{ id: key, label: item.label, icon: item.icon }];
  });
  const ResetIcon = RESET_TO_APP_DEFAULT_ICON;

  return (
    <Card data-settings-anchor="dashboards-page-order">
      <CardHeader>
        <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>Page order</CardTitle>
              {loaded ? <Badge variant={pageOrder ? 'default' : 'info'} size="sm">{pageOrder ? 'Customized' : 'App default'}</Badge> : null}
              {draft.isDirty ? <Badge variant="accent" size="sm">Unsaved</Badge> : null}
            </div>
            <p className="mt-1 text-sm text-fg-tertiary">
              The order of the pages in the sidebar and phone menu, for everyone on this installation. Users, Settings and Sign out stay at the bottom.
              {ownershipEnabled ? '' : ' Ownership keeps its place while you have it turned off.'}
            </p>
          </div>
          {pageOrder ? (
            <ResetToAppDefaultTooltip kind="page-order" name={RESET_NAME}>
              <Button
                variant="secondary"
                size="sm"
                className="h-11 w-11 px-0 sm:h-8 sm:w-8"
                aria-label={appDefaultResetCopy('page-order', RESET_NAME).ariaLabel}
                data-settings-anchor="dashboards-page-order-reset"
                disabled={saving}
                iconLeft={<ResetIcon className="h-4 w-4 sm:h-3.5 sm:w-3.5" aria-hidden="true" />}
                onClick={() => setConfirming(true)}
              />
            </ResetToAppDefaultTooltip>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="grid gap-3">
        {loaded ? (
          <ReorderableList
            items={pages}
            disabled={saving}
            onMove={(from, to) => draft.setValue((order) => moveShownPage(order, pages.map((page) => page.id), from, to))}
            rowProps={(page) => ({ 'data-page-key': page.id })}
            renderContent={(page) => (
              <div className="flex min-w-0 items-center gap-3">
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center text-fg-secondary" aria-hidden="true">{page.icon}</span>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-fg">{page.label}</p>
                  {PAGE_NOTES[page.id] ? <p className="text-xs text-fg-tertiary">{PAGE_NOTES[page.id]}</p> : null}
                </div>
              </div>
            )}
          />
        ) : isError ? (
          <>
            <p className="text-sm text-fg-secondary">The page order could not be loaded.</p>
            <Button variant="secondary" size="sm" className="justify-self-start" onClick={() => { void refetch(); }}>Retry</Button>
          </>
        ) : (
          <div className="h-40 animate-pulse rounded-xl bg-bg-elevated" />
        )}
        {resetError ? <p role="alert" className="rounded-lg border border-status-danger/40 bg-status-danger/10 px-3 py-2 text-sm text-status-danger">{resetError}</p> : null}
      </CardContent>
      {confirming ? (
        <ResetToAppDefaultDialog
          kind="page-order"
          name={RESET_NAME}
          pending={update.isPending}
          onCancel={() => { if (!update.isPending) setConfirming(false); }}
          onConfirm={() => { void confirmReset(); }}
        />
      ) : null}
    </Card>
  );
}
