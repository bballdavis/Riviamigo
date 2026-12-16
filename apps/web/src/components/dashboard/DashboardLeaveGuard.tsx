import * as React from 'react';
import { useBlocker } from '@tanstack/react-router';
import { Pencil, Save, Trash2 } from 'lucide-react';
import { Button, ResponsiveDialog } from '@riviamigo/ui/primitives';

export interface DashboardLeaveGuardProps {
  /** Saves the open draft. Resolves true when saved, false when the save failed (the page shows the error). */
  onSave: () => Promise<boolean>;
}

/** The edit flag a dashboard route keeps in its search (`?edit=1`), if any. */
function editFlag(search: unknown) {
  return (search as { edit?: unknown } | undefined)?.edit ?? null;
}

/**
 * Guards a dashboard that has unsaved edits. Mount it only while the draft is
 * dirty: it blocks in-app navigation away from the page (sidebar links, other
 * links, browser Back and Forward) with a Save / Discard / Continue editing
 * prompt, and turns on the browser's native `beforeunload` warning for refresh
 * and tab close. Unmounting it (clean, or saved) lifts both.
 */
export function DashboardLeaveGuard({ onSave }: DashboardLeaveGuardProps) {
  const [saving, setSaving] = React.useState(false);
  const titleId = React.useId();

  const blocker = useBlocker({
    shouldBlockFn: React.useCallback(({ current, next, action }) => {
      // Signing out ends the session; a save could only fail with 401 there.
      if (next.pathname.startsWith('/login')) return false;
      if (current.pathname !== next.pathname) return true;
      // Back and Forward between the editing URL and the plain one leave edit
      // mode. Saving or discarding in place navigates with PUSH, which the page
      // does itself, so only history traversal counts.
      if (action === 'PUSH' || action === 'REPLACE') return false;
      return editFlag(current.search) !== editFlag(next.search);
    }, []),
    enableBeforeUnload: true,
    withResolver: true,
  });

  if (blocker.status !== 'blocked') return null;
  const { proceed, reset } = blocker;

  const continueEditing = () => reset();
  async function save() {
    setSaving(true);
    let saved: boolean;
    try {
      saved = await onSave();
    } catch {
      saved = false;
    } finally {
      setSaving(false);
    }
    // A failed save stays on the page; the shell shows its save error.
    if (saved) proceed(); else reset();
  }

  return (
    <ResponsiveDialog titleId={titleId} onClose={() => { if (!saving) continueEditing(); }} className="sm:max-w-md">
      <div className="flex flex-1 flex-col gap-2 px-4 pb-4 pt-[max(1.25rem,env(safe-area-inset-top))] sm:p-5">
        <h2 id={titleId} className="text-base font-semibold text-fg">Save your dashboard changes?</h2>
        <p className="text-sm text-fg-secondary">
          You have unsaved edits to this dashboard. Save them before leaving, discard them, or keep editing.
        </p>
      </div>
      <footer className="flex flex-col-reverse gap-2 border-t border-border bg-bg-surface px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:flex-row sm:justify-end sm:p-5">
        <Button
          type="button"
          variant="secondary"
          autoFocus
          disabled={saving}
          iconLeft={<Pencil className="h-4 w-4" aria-hidden="true" />}
          onClick={continueEditing}
        >
          Continue editing
        </Button>
        <Button
          type="button"
          variant="danger"
          disabled={saving}
          iconLeft={<Trash2 className="h-4 w-4" aria-hidden="true" />}
          // Leaving the page drops the draft with it; nothing else to reset.
          onClick={() => proceed()}
        >
          Discard
        </Button>
        <Button
          type="button"
          variant="primary"
          loading={saving}
          iconLeft={<Save className="h-4 w-4" aria-hidden="true" />}
          onClick={() => { void save(); }}
        >
          Save
        </Button>
      </footer>
    </ResponsiveDialog>
  );
}
