import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyImportedDashboard, type DashboardConfig, type DashboardConfigChange } from '@riviamigo/dashboards';

export interface UseDashboardEditDraftArgs {
  savedConfig: DashboardConfig | undefined;
  slug: string;
  /** Set when the page shows one exact dashboard instead of the active one for its slug. */
  dashboardId?: string | undefined;
  controlledEditMode?: boolean | undefined;
  onEditModeChange?: ((isEditMode: boolean) => void) | undefined;
}

interface Draft {
  config: DashboardConfig;
  /** The draft as it was before the user changed anything. */
  untouched: DashboardConfig;
  /** The saved dashboard the draft was started from. */
  source: DashboardConfig;
}

function draftOf(saved: DashboardConfig | undefined): Draft | null {
  return saved ? { config: saved, untouched: saved, source: saved } : null;
}

function sameJson(a: unknown, b: unknown) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function withWidgetHeight(config: DashboardConfig, widgetId: string, height: number): DashboardConfig {
  if (!config.widgets.some((widget) => widget.id === widgetId && widget.layout.h !== height)) return config;
  return {
    ...config,
    widgets: config.widgets.map((widget) => (
      widget.id === widgetId ? { ...widget, layout: { ...widget.layout, h: height } } : widget
    )),
  };
}

/**
 * The page's unsaved draft. Until the user changes something it follows the
 * saved dashboard, which can be replaced while the page is open: a page starts
 * from the copy saved in the browser and then hears from the server, and
 * another tab can save. A draft with edits is only dropped by leaving edit
 * mode or the page.
 */
export function useDashboardEditDraft({
  savedConfig,
  slug,
  dashboardId,
  controlledEditMode,
  onEditModeChange,
}: UseDashboardEditDraftArgs) {
  const [internalEditMode, setInternalEditMode] = useState(false);
  const isEditMode = controlledEditMode ?? internalEditMode;
  const [draft, setDraft] = useState<Draft | null>(() => (isEditMode ? draftOf(savedConfig) : null));
  const [saveError, setSaveError] = useState<string | null>(null);
  const pageKey = `${slug}:${dashboardId ?? ''}`;
  const previousEditModeRef = useRef(isEditMode);
  const previousPageKeyRef = useRef(pageKey);
  // An import reads a file first, so it needs the saved dashboard of that later moment.
  const latestSavedRef = useRef(savedConfig);
  useEffect(() => {
    latestSavedRef.current = savedConfig;
  }, [savedConfig]);

  const localConfig = draft?.config ?? null;

  const setLocalConfig = useCallback<React.Dispatch<React.SetStateAction<DashboardConfig | null>>>(
    (next) => {
      setSaveError(null);
      setDraft((current) => {
        const config = typeof next === 'function' ? next(current?.config ?? null) : next;
        if (!config) return null;
        const base = current ?? draftOf(savedConfig);
        return base ? { ...base, config } : { config, untouched: config, source: config };
      });
    },
    [savedConfig],
  );

  /** A change from the editor. The grid closing gaps by itself is not an edit, so it does not start one. */
  const changeConfig = useCallback((next: DashboardConfig, change?: DashboardConfigChange) => {
    if (!change?.automatic) {
      setLocalConfig(next);
      return;
    }
    setDraft((current) => {
      const base = current ?? draftOf(savedConfig);
      if (!base) return current;
      // Once there are edits the grid's positions include them, so they stay out of the untouched copy.
      const edited = !sameJson(base.config, base.untouched);
      return { ...base, config: next, untouched: edited ? base.untouched : next };
    });
  }, [savedConfig, setLocalConfig]);

  /** A card fitting its height to its content. It happens by itself, so it does not count as an edit. */
  const updateWidgetLayout = useCallback((widgetId: string, nextHeight: number) => {
    if (!Number.isFinite(nextHeight)) return;
    const height = Math.max(1, Math.min(20, Math.round(nextHeight)));
    setDraft((current) => {
      const base = current ?? draftOf(savedConfig);
      if (!base) return current;
      const config = withWidgetHeight(base.config, widgetId, height);
      const untouched = withWidgetHeight(base.untouched, widgetId, height);
      return config === base.config && untouched === base.untouched ? current : { ...base, config, untouched };
    });
  }, [savedConfig]);

  const setEditMode = useCallback((next: boolean) => {
    if (onEditModeChange) {
      onEditModeChange(next);
      return;
    }
    setInternalEditMode(next);
  }, [onEditModeChange]);

  const enterEdit = useCallback(() => {
    setSaveError(null);
    setDraft(draftOf(savedConfig));
    setEditMode(true);
  }, [savedConfig, setEditMode]);

  const exitEdit = useCallback(() => {
    setSaveError(null);
    setDraft(null);
    setEditMode(false);
  }, [setEditMode]);

  const importLayout = useCallback((imported: DashboardConfig) => {
    const saved = latestSavedRef.current;
    if (!saved) return false;
    setSaveError(null);
    setDraft({ config: applyImportedDashboard(saved, imported), untouched: saved, source: saved });
    setEditMode(true);
    return true;
  }, [setEditMode]);

  const hasEdits = useMemo(() => draft !== null && !sameJson(draft.config, draft.untouched), [draft]);

  useEffect(() => {
    const wasEditMode = previousEditModeRef.current;
    const pageChanged = pageKey !== previousPageKeyRef.current;
    previousEditModeRef.current = isEditMode;
    previousPageKeyRef.current = pageKey;

    const leftEditMode = wasEditMode && !isEditMode;
    // An import fills the draft before the page is in edit mode, so entering keeps edits too.
    const followsSaved = !hasEdits
      && (draft !== null || isEditMode)
      && ((isEditMode && !wasEditMode) || !sameJson(draft?.source, savedConfig));
    if (!pageChanged && !leftEditMode && !followsSaved) return;
    setSaveError(null);
    setDraft(isEditMode ? draftOf(savedConfig) : null);
  }, [draft, hasEdits, isEditMode, pageKey, savedConfig]);

  const isDirty = useMemo(() => {
    if (!isEditMode || !hasEdits) return false;
    return !sameJson(localConfig, savedConfig);
  }, [hasEdits, isEditMode, localConfig, savedConfig]);

  /** There are edits, and the page's saved dashboard or its layout is no longer the one they were made on. */
  const savedLayoutChanged = useMemo(() => {
    if (!isDirty || !hasEdits || !draft || !savedConfig) return false;
    return !sameJson(
      [draft.source.id, draft.source.ownerId, draft.source.controls, draft.source.widgets],
      [savedConfig.id, savedConfig.ownerId, savedConfig.controls, savedConfig.widgets],
    );
  }, [draft, hasEdits, isDirty, savedConfig]);

  return {
    localConfig,
    setLocalConfig,
    changeConfig,
    updateWidgetLayout,
    importLayout,
    savedLayoutChanged,
    isEditMode,
    isDirty,
    saveError,
    setSaveError,
    enterEdit,
    exitEdit,
  };
}
