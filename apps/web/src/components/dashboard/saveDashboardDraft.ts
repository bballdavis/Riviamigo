import type { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@riviamigo/hooks';
import {
  fetchDashboardBySlug,
  findOwnedDashboardBySlug,
  isSystemDefaultDashboard,
  materializeSystemDashboardDraft,
  materializeUserDashboardDraft,
  type DashboardConfig,
  type useCreateDashboard,
  type useUpdateAdminDashboard,
  type useUpdateDashboard,
} from '@riviamigo/dashboards';

export interface DashboardEditMutations {
  updateDashboard: ReturnType<typeof useUpdateDashboard>;
  updateAdminDashboard: ReturnType<typeof useUpdateAdminDashboard>;
  createDashboard: ReturnType<typeof useCreateDashboard>;
  qc: ReturnType<typeof useQueryClient>;
  isAdmin: boolean;
  /** The draft's own dashboard was gone, so it was saved as this new one. */
  onSavedAsNew?: ((created: DashboardConfig) => void) | undefined;
}

export interface DashboardDraftToSave {
  localConfig: DashboardConfig | null;
  savedConfig: DashboardConfig | undefined;
  exitEdit: () => void;
  setSaveError: (message: string | null) => void;
}

export function httpStatusOf(error: unknown) {
  return Number((error as { status?: unknown } | null | undefined)?.status);
}

/**
 * Saves the open draft through the same routing the Save button uses. The
 * target is the dashboard the draft was started from, never whichever one the
 * page shows by now: another tab can reset, delete, or create a personal copy
 * while this one has edits, and a personal layout must not reach the default
 * that everyone sees.
 *
 * Resolves true when the draft was saved (and edit mode closed); on a failure
 * it records the page's save error, keeps the edits open, and resolves false.
 * The leave prompt awaits this so a failed save keeps the user on the page.
 */
export async function saveDashboardDraft(
  { localConfig, savedConfig, exitEdit, setSaveError }: DashboardDraftToSave,
  mutations: DashboardEditMutations,
): Promise<boolean> {
  setSaveError(null);
  if (!localConfig) { exitEdit(); return true; }
  try {
    let replacement: DashboardConfig | null = null;
    if (localConfig.ownerId != null) {
      replacement = await updatePersonalCopy(localConfig, localConfig, savedConfig, mutations);
    } else if (isSystemDefaultDashboard(localConfig) && mutations.isAdmin) {
      const current = savedConfig?.id === localConfig.id ? savedConfig : localConfig;
      await mutations.updateAdminDashboard.mutateAsync(materializeSystemDashboardDraft(localConfig, current));
    } else {
      await savePersonalCopyOfDefault(localConfig, savedConfig, mutations);
    }
    exitEdit();
    if (replacement) mutations.onSavedAsNew?.(replacement);
    return true;
  } catch (error) {
    setSaveError(dashboardSaveErrorMessage(error));
    return false;
  }
}

/**
 * Updates a personal copy. When it no longer exists, creates one and returns
 * it. The API's create overwrites a copy of the same page, so a newer one is
 * only replaced when the page shows it, with the note that Save replaces it.
 */
async function updatePersonalCopy(
  draft: DashboardConfig,
  copy: DashboardConfig,
  shown: DashboardConfig | undefined,
  { updateDashboard, createDashboard, qc }: DashboardEditMutations,
): Promise<DashboardConfig | null> {
  try {
    await updateDashboard.mutateAsync(materializeUserDashboardDraft(draft, copy));
    return null;
  } catch (error) {
    if (httpStatusOf(error) !== 404) throw error;
    const newer = await personalCopyOnServer(qc, draft.slug);
    if (newer && newer.id !== shown?.id) {
      throw new Error('You have a newer copy of this dashboard. Your edits are still open here.', { cause: error });
    }
    if (newer) {
      await updateDashboard.mutateAsync(materializeUserDashboardDraft(draft, newer));
      return newer.id === copy.id ? null : newer;
    }
    return createDashboard.mutateAsync(materializeUserDashboardDraft(draft));
  }
}

/** Null when the server has no personal copy of the page. Any other failure is thrown. */
async function personalCopyOnServer(qc: DashboardEditMutations['qc'], slug: string): Promise<DashboardConfig | null> {
  try {
    const current = await fetchDashboardBySlug(qc, slug);
    return current.ownerId != null ? current : null;
  } catch (error) {
    if (httpStatusOf(error) === 404) return null;
    throw error;
  }
}

/** Someone who cannot change a default saves their edits to their own copy of it. */
async function savePersonalCopyOfDefault(
  draft: DashboardConfig,
  savedConfig: DashboardConfig | undefined,
  mutations: DashboardEditMutations,
) {
  const { createDashboard, qc } = mutations;
  const ownedInList = () => findOwnedDashboardBySlug(qc.getQueryData<DashboardConfig[]>(queryKeys.dashboards.all), draft.slug);
  const ownedCopy = savedConfig?.ownerId != null ? savedConfig : ownedInList();
  if (ownedCopy) {
    // The list can still hold a copy that was deleted in another tab.
    await updatePersonalCopy(draft, ownedCopy, savedConfig, mutations);
    return;
  }
  try {
    await createDashboard.mutateAsync(materializeUserDashboardDraft(draft));
  } catch {
    await qc.refetchQueries({ queryKey: queryKeys.dashboards.bySlug(draft.slug) });
    const refreshed = qc.getQueryData<DashboardConfig>(queryKeys.dashboards.bySlug(draft.slug));
    const refreshedOwned = refreshed?.ownerId != null ? refreshed : ownedInList();
    if (!refreshedOwned) throw new Error('Could not find owned dashboard after refetch');
    await mutations.updateDashboard.mutateAsync(materializeUserDashboardDraft(draft, refreshedOwned));
  }
}

function dashboardSaveErrorMessage(error: unknown) {
  if (error instanceof Error && error.message) {
    return `Dashboard save failed: ${error.message}`;
  }
  return 'Dashboard save failed. Your unsaved edits are still open.';
}
