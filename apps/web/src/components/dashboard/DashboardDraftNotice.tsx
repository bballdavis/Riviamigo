import React from 'react';
import type { DashboardConfig } from '@riviamigo/dashboards';

export interface DashboardDraftNoticeProps {
  draft: DashboardConfig;
  saved: DashboardConfig | undefined;
  /** The server said the dashboard being edited is gone or off limits. */
  refused: 'deleted' | 'forbidden' | null;
  /** The person's own page could not load, so the draft began as the bundled default. */
  notLoaded: boolean;
  isAdmin: boolean;
}

/** Says what Save and Discard do now that the saved dashboard is not the one the edits were made on. */
function noticeText({ draft, saved, refused, notLoaded, isAdmin }: DashboardDraftNoticeProps) {
  if (notLoaded && !draft.ownerId) {
    return isAdmin
      ? 'Your saved dashboard could not be loaded. Save changes the default for everyone.'
      : 'Your saved dashboard could not be loaded. Save replaces your copy if you have one.';
  }
  if (refused === 'forbidden') return 'You no longer have access to this dashboard. Your edits are still here, but they may not save.';
  if (refused === 'deleted') return 'This dashboard was deleted while you were editing. Save makes a new copy with your edits. Discard drops them.';
  if (draft.ownerId && !saved?.ownerId) {
    return 'Your copy of this dashboard was removed while you were editing. Save makes a new copy for you. Discard shows the default.';
  }
  if (!draft.ownerId && saved?.ownerId && isAdmin) {
    return 'You now have your own copy of this dashboard. Save still changes the default for everyone. Discard shows your copy.';
  }
  return 'The saved layout changed while you were editing. Save replaces it with yours. Discard shows it.';
}

export function DashboardDraftNotice(props: DashboardDraftNoticeProps) {
  return (
    <p role="status" className="mb-3 rounded-lg border border-border bg-bg-elevated px-3 py-2 text-xs text-fg-secondary">
      {noticeText(props)}
    </p>
  );
}
