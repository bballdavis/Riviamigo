import { exportChartJson } from '@riviamigo/dashboards';
import { normalizeChartPlacements } from '@riviamigo/ui/lib/chartPlacement';
import type { ChartManagerEntry, ChartRecord } from '@riviamigo/types';

/** Pure helpers for the Charts settings section: staged draft shape, comparison and file download. */
export type ChartFilter = 'all' | 'defaults' | 'mine' | 'customized' | 'disabled' | 'unassigned';

/** Staged state for one chart: whether it is enabled, and the dashboards it is assigned to (placement slugs, sorted). */
export interface ChartDraftEntry {
  enabled: boolean;
  placements: string[];
}

export type ChartDraft = Record<string, ChartDraftEntry>;

export function downloadText(filename: string, contents: string) {
  const blob = new Blob([contents], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function recordExport(record: ChartRecord) {
  return exportChartJson(record);
}

export function sortedSlugs(placements: Array<{ dashboardSlug: string }>) {
  return placements.map((placement) => placement.dashboardSlug).sort();
}

/** Whether the saved record spells its placements differently from what would be saved now. */
export function hasOldPlacements(entry: ChartManagerEntry, placements: string[]) {
  return sortedSlugs(entry.effective.config.placements).join('\n') !== placements.join('\n');
}

export function savedEntryDraft(entry: ChartManagerEntry): ChartDraftEntry {
  return { enabled: entry.effective.isEnabled, placements: sortedSlugs(normalizeChartPlacements(entry.effective.config.placements)) };
}

export function sameEntryDraft(left: ChartDraftEntry, right: ChartDraftEntry) {
  return left.enabled === right.enabled && left.placements.join('\n') === right.placements.join('\n');
}

/**
 * Staged edits are kept sparse (only charts the user touched) and compared with
 * the current server data, so charts that load, appear, or are replaced by a
 * saved override later can never hide or invent a change.
 */
export function hasChartEdits(edits: ChartDraft, saved: ChartDraft) {
  return Object.entries(edits).some(([id, edit]) => {
    const current = saved[id];
    return current !== undefined && !sameEntryDraft(edit, current);
  });
}
