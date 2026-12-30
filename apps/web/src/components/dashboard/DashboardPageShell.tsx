import React, { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth, useMe, useResolvedVehicleSelection } from '@riviamigo/hooks';
import { DateRangePicker, EfficiencyDisplayToggle, PageLayout, SelectPicker } from '@riviamigo/ui/primitives';
import { getUnitPreferences } from '@riviamigo/ui/lib/utils';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import { useAppTimezone } from '@riviamigo/ui/lib/useAppTimezone';
import {
  DashboardRenderer,
  getDefaultBySlug,
  useCreateDashboard,
  useDashboardById,
  useDashboardBySlug,
  useUpdateAdminDashboard,
  useUpdateDashboard,
} from '@riviamigo/dashboards';
import type { DashboardConfig, WidgetCtx } from '@riviamigo/dashboards';
import { useChartBarFilters } from './useChartBarFilters';
import { usePageScroll, usePageVisit } from './usePageVisit';
import { useTripsViewVisit } from './useTripsViewVisit';
import { Edit2, Save, Trash2 } from 'lucide-react';
import { AppLayout } from '../layout/AppLayout';
import { NoVehicleState } from '../layout/NoVehicleState';
import {
  DEFAULT_TIMEFRAME,
  getTimeframeRange,
  loadDashboardTimeframe,
  saveDashboardTimeframe,
  timeframeToQuery,
  type DateRange,
  type DashboardTimeframe,
} from '../../lib/dates';
import { useDashboardEditDraft } from './useDashboardEditDraft';
import { useDashboardEditButtonPreference } from './useDashboardEditButtonPreference';
import { DashboardDraftNotice } from './DashboardDraftNotice';
import { DashboardLeaveGuard } from './DashboardLeaveGuard';
import { httpStatusOf, saveDashboardDraft, type DashboardEditMutations } from './saveDashboardDraft';
import type { HelpPageId } from '../../lib/helpLinks';

export type { DashboardEditMutations } from './saveDashboardDraft';

export interface DashboardPageShellRenderState {
  activeConfig: DashboardConfig | undefined;
  savedConfig: DashboardConfig | undefined;
  localConfig: DashboardConfig | null;
  setLocalConfig: React.Dispatch<React.SetStateAction<DashboardConfig | null>>;
  /** Opens edit mode with an imported layout as the unsaved draft. False when the dashboard has not loaded. */
  importLayout: (imported: DashboardConfig) => boolean;
  isEditMode: boolean;
  isDirty: boolean;
  isLoading: boolean;
  saveError: string | null;
  setSaveError: React.Dispatch<React.SetStateAction<string | null>>;
  vehicleId: string | null;
  ctx: WidgetCtx;
  timeframe: DashboardTimeframe;
  range: DateRange | null;
  setTimeframe: React.Dispatch<React.SetStateAction<DashboardTimeframe>>;
  enterEdit: () => void;
  exitEdit: () => void;
}

export interface DashboardPageShellProps {
  navKey: string;
  /** Help page for pages the nav key does not name on its own (custom dashboards). Edit mode always links to the editing guide. */
  helpPageId?: HelpPageId;
  slug: string;
  dashboardId?: string | undefined;
  title?: string | undefined;
  isEditMode?: boolean;
  onEditModeChange?: (isEditMode: boolean) => void;
  /** Edits to a dashboard opened by id were saved as a new one, because it no longer exists. */
  onSavedAsNew?: (created: DashboardConfig) => void;
  renderTitleAction?: (state: DashboardPageShellRenderState) => React.ReactNode;
  /** Optional compact action rendered before the vehicle selector. */
  renderLeadingActions?: (state: DashboardPageShellRenderState) => React.ReactNode;
  renderActions?: (state: DashboardPageShellRenderState) => React.ReactNode;
  renderBeforeDashboard?: (state: DashboardPageShellRenderState) => React.ReactNode;
  renderDashboard?: (state: DashboardPageShellRenderState) => boolean;
  enableDashboardEditing?: boolean | undefined;
  showEfficiencyDisplayToggle?: boolean;
  /** Page-scoped values consumed by a subset of widgets. */
  widgetCtx?: Pick<WidgetCtx, 'tripTagFilter' | 'canManageTripTags'>;
}

export function canManageSystemDashboards(role: string | null | undefined) {
  return role === 'admin' || role === 'super_user';
}

export function createDefaultDashboardEditActions(mutations: DashboardEditMutations) {
  const { updateDashboard, updateAdminDashboard, createDashboard } = mutations;
  return function renderDefaultDashboardEditActions(state: DashboardPageShellRenderState) {
    const { isEditMode, isDirty, exitEdit } = state;
    if (!isEditMode) return undefined;
    const isPending = updateDashboard.isPending || updateAdminDashboard.isPending || createDashboard.isPending;

    function handleSave() {
      return saveDashboardDraft(state, mutations);
    }

    return (
      <>
        <span className="text-[11px] font-medium text-fg-tertiary">{isDirty ? 'Unsaved' : 'Dashboard'}</span>
        <button
          type="button"
          onClick={() => { void handleSave(); }}
          disabled={isPending}
          title="Save changes"
          aria-label="Save dashboard changes"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-fg-on-accent transition-colors hover:bg-accent/90 disabled:opacity-40"
        >
          <Save className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={exitEdit}
          title="Discard changes"
          aria-label="Discard dashboard changes"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border text-fg-tertiary transition-colors hover:bg-bg-elevated hover:text-fg"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </>
    );
  };
}

export function DashboardPageShell(props: DashboardPageShellProps) {
  return <DashboardPageShellContent {...props} />;
}

function DashboardPageShellContent({
  navKey,
  helpPageId,
  slug,
  dashboardId,
  title,
  isEditMode: controlledEditMode,
  onEditModeChange,
  onSavedAsNew,
  renderTitleAction,
  renderLeadingActions,
  renderActions,
  renderBeforeDashboard,
  renderDashboard,
  enableDashboardEditing = true,
  showEfficiencyDisplayToggle = false,
  widgetCtx,
}: DashboardPageShellProps) {
  const { setActiveVehicleId, userId } = useAuth();
  const setSessionVehicleId = setActiveVehicleId ?? (() => {});
  const {
    authReady,
    effectiveVehicleId,
    vehicleSelectionReady,
    vehicles: availableVehicles,
  } = useResolvedVehicleSelection();
  const updateDashboard = useUpdateDashboard();
  const updateAdminDashboard = useUpdateAdminDashboard();
  const createDashboard = useCreateDashboard();
  const qc = useQueryClient();
  const me = useMe();
  const [showEditButton] = useDashboardEditButtonPreference(me.data?.user_id);
  const isAdmin = canManageSystemDashboards(me.data?.role);
  const storedTimeframe = useMemo(() => loadDashboardTimeframe(), []);
  const [timeframe, setTimeframe] = useState<DashboardTimeframe>(
    () => storedTimeframe ?? DEFAULT_TIMEFRAME,
  );
  const [unitMode, setUnitMode] = useState(() => getUnitPreferences().mode);
  // Widgets format numbers at render time; re-render on any unit change.
  const unitsVersion = useUnitPreferencesVersion();
  // "Today" is a day in this timezone, so the range follows it.
  const appTimezone = useAppTimezone();
  const range = useMemo(() => getTimeframeRange(timeframe), [timeframe, appTimezone]);
  const { from, to } = useMemo(() => timeframeToQuery(timeframe), [timeframe, appTimezone]);

  const hasVehicleChoices = availableVehicles.length > 1;
  const bySlug = useDashboardBySlug(dashboardId ? null : slug);
  const byId = useDashboardById(dashboardId ?? null);
  // While another id loads, the query still holds the previous dashboard.
  const exactConfig = byId.isPlaceholderData ? undefined : byId.data;
  const apiConfig = dashboardId ? exactConfig : bySlug.data;
  const apiConfigForSlug = apiConfig?.slug === slug ? apiConfig : undefined;
  const localDefault = getDefaultBySlug(slug);
  const savedConfig: DashboardConfig | undefined = dashboardId
    ? apiConfigForSlug
    : apiConfigForSlug ?? localDefault;
  // A failed check on a dashboard we hold a copy of keeps showing the copy,
  // unless the server said it is gone or off limits.
  const check = dashboardId ? byId : bySlug;
  const dashboardIsLoading = check.isLoading || Boolean(check.isPlaceholderData);
  // Until the server answers, the bundled default only stands in for the page:
  // edits made on it could be saved over the default instead of a personal copy.
  const editableConfig = dashboardIsLoading && !apiConfigForSlug ? undefined : savedConfig;
  const checkStatus = check.isError ? httpStatusOf(check.error) : null;
  // The bundled default is being shown because the person's own page could not load.
  const notLoaded = check.isError && !apiConfigForSlug && Boolean(localDefault) && !dashboardId;
  const refused = checkStatus === 404 ? 'deleted' : checkStatus === 403 ? 'forbidden' : null;

  const {
    localConfig,
    setLocalConfig,
    changeConfig,
    updateWidgetLayout,
    importLayout,
    savedLayoutChanged,
    isEditMode: currentEditMode,
    isDirty,
    saveError,
    setSaveError,
    enterEdit,
    exitEdit,
  } = useDashboardEditDraft({
    savedConfig: editableConfig,
    slug,
    dashboardId,
    controlledEditMode,
    onEditModeChange,
  });
  const activeConfig = localConfig ?? savedConfig;
  // Unsaved edits stay in the editor even when their dashboard is gone.
  const exactDashboardUnavailable = Boolean(
    dashboardId && !dashboardIsLoading && !isDirty && (refused || !apiConfigForSlug),
  );

  useEffect(() => {
    const handleUnits = () => {
      setUnitMode(getUnitPreferences().mode);
    };
    window.addEventListener('rm-units-change', handleUnits as EventListener);
    window.addEventListener('storage', handleUnits);
    return () => {
      window.removeEventListener('rm-units-change', handleUnits as EventListener);
      window.removeEventListener('storage', handleUnits);
    };
  }, []);

  const dashboardConfigId = activeConfig?.id ?? savedConfig?.id;
  const visitId = usePageVisit(slug);
  usePageScroll(visitId);
  const barFilters = useChartBarFilters(visitId, effectiveVehicleId, timeframe, activeConfig?.widgets);
  const tripsViewVisit = useTripsViewVisit(visitId, userId);
  const ctx = useMemo<WidgetCtx>(
    () => ({
      vehicleId: effectiveVehicleId,
      dashboardSlug: slug,
      visitId,
      ...(dashboardConfigId === undefined ? {} : { dashboardConfigId }),
      timeframe,
      from,
      to,
      ...barFilters,
      ...tripsViewVisit,
      updateWidgetLayout,
      ...widgetCtx,
    }),
    [
      effectiveVehicleId,
      slug,
      visitId,
      dashboardConfigId,
      timeframe,
      activeConfig?.id,
      savedConfig?.id,
      from,
      to,
      barFilters,
      tripsViewVisit,
      updateWidgetLayout,
      widgetCtx,
    ],
  );

  useEffect(() => {
    saveDashboardTimeframe(timeframe);
  }, [timeframe]);

  const shellState: DashboardPageShellRenderState = {
    activeConfig,
    savedConfig,
    localConfig,
    setLocalConfig,
    importLayout,
    isEditMode: currentEditMode,
    isDirty,
    isLoading: dashboardIsLoading,
    saveError,
    setSaveError,
    vehicleId: effectiveVehicleId,
    ctx,
    timeframe,
    range,
    setTimeframe,
    enterEdit,
    exitEdit,
  };
  const shouldRenderDashboard = renderDashboard?.(shellState) ?? true;
  const canEditDashboard = enableDashboardEditing
    && shouldRenderDashboard
    && Boolean(localConfig ?? editableConfig)
    && Boolean(effectiveVehicleId);

  const dateRangeAction = activeConfig?.controls?.dateRange && !currentEditMode ? (
    <DateRangePicker
      timeframe={timeframe}
      onChange={setTimeframe}
      triggerClassName="h-9"
    />
  ) : null;
  const vehicleAction = hasVehicleChoices && !currentEditMode ? (
    <SelectPicker
      className="min-w-[11rem]"
      value={effectiveVehicleId ?? ''}
      onChange={(vehicleId) => setSessionVehicleId(vehicleId || null)}
      aria-label="Select vehicle"
      options={availableVehicles.map((vehicle) => ({
        value: vehicle.id,
        label: vehicle.display_name || vehicle.model,
        description: vehicle.display_name && vehicle.model !== vehicle.display_name ? vehicle.model : undefined,
      }))}
    />
  ) : null;
  const efficiencyDisplayAction = showEfficiencyDisplayToggle && !currentEditMode && unitMode !== 'custom' ? (
    <EfficiencyDisplayToggle />
  ) : null;
  const editMutations: DashboardEditMutations = { updateDashboard, updateAdminDashboard, createDashboard, qc, isAdmin, onSavedAsNew };
  const dashboardEditActions = currentEditMode && canEditDashboard
    ? createDefaultDashboardEditActions(editMutations)(shellState)
    : undefined;
  const pageExtraActions = currentEditMode ? undefined : renderActions?.(shellState);
  const pageLeadingActions = currentEditMode ? undefined : renderLeadingActions?.(shellState);
  const defaultTitleAction = !currentEditMode && canEditDashboard && showEditButton ? (
    <button
      type="button"
      onClick={enterEdit}
      className="inline-flex h-8 w-8 items-center justify-center rounded-md text-fg-tertiary/80 transition-colors hover:text-fg hover:bg-bg-elevated"
      title="Edit dashboard"
      aria-label="Edit dashboard"
    >
      <Edit2 className="h-4 w-4" />
    </button>
  ) : null;
  const pageActions = pageLeadingActions || vehicleAction || efficiencyDisplayAction || dateRangeAction || pageExtraActions ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {pageLeadingActions}
      {vehicleAction}
      {efficiencyDisplayAction}
      {dateRangeAction}
      {pageExtraActions}
    </div>
  ) : undefined;

  return (
    <AppLayout activeKey={navKey} helpPageId={currentEditMode ? 'dashboard.edit' : helpPageId}>
      {currentEditMode && isDirty ? (
        <DashboardLeaveGuard onSave={() => saveDashboardDraft(shellState, editMutations)} />
      ) : null}
      <PageLayout
        title={title ?? activeConfig?.name ?? slug}
        titleAction={renderTitleAction?.(shellState) ?? defaultTitleAction}
        actions={pageActions}
      >
        {exactDashboardUnavailable ? (
          <div role="alert" className="rounded-xl border border-status-danger/30 bg-status-danger/10 p-4 text-sm text-status-danger">
            <p>This dashboard could not be opened. It may no longer exist or you may not have access to it.</p>
            <button
              type="button"
              onClick={() => window.history.back()}
              className="mt-3 rounded-lg border border-status-danger/40 px-3 py-1.5 text-xs font-medium transition-colors hover:bg-status-danger/10"
            >
              Back to Dashboards
            </button>
          </div>
        ) : !authReady || !vehicleSelectionReady ? (
          <div className="text-xs text-fg-tertiary p-4">Loading...</div>
        ) : !effectiveVehicleId ? (
          <NoVehicleState />
        ) : dashboardIsLoading && !activeConfig ? (
          <div className="text-xs text-fg-tertiary p-4">Loading...</div>
        ) : activeConfig ? (
          <>
            {renderBeforeDashboard?.(shellState)}
            {currentEditMode && saveError ? (
              <div
                role="alert"
                className="mb-3 rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
              >
                {saveError}
              </div>
            ) : null}
            {localConfig && (savedLayoutChanged || notLoaded || (isDirty && refused)) ? (
              <DashboardDraftNotice draft={localConfig} saved={savedConfig} refused={refused} notLoaded={notLoaded} isAdmin={isAdmin} />
            ) : null}
            {shouldRenderDashboard ? (
              <DashboardRenderer
                key={unitsVersion}
                config={activeConfig}
                ctx={ctx}
                mode={currentEditMode && localConfig ? 'edit' : 'view'}
                onConfigChange={changeConfig}
                editActions={dashboardEditActions}
              />
            ) : null}
          </>
        ) : null}
      </PageLayout>
    </AppLayout>
  );
}
