/** Maintenance schedule drafts: the text rows the editor holds, their validation, and the staged-edit bookkeeping. */
import type { OwnershipMaintenanceCategory, OwnershipMaintenanceItem } from '@riviamigo/types';
import { convertForDisplay } from '@riviamigo/ui/lib/unitConversion';
import type { ScheduleTarget } from './model';
import { ownershipLabelError } from './ownershipLabels';
import { distanceWord, inputToMiles, milesToInput } from './ownershipUnits';

/** Interval limits the API enforces, in miles. */
const MIN_INTERVAL_MI = 100;
const MAX_INTERVAL_MI = 500_000;

/** One schedule row held as text while it is edited. */
export interface ItemDraft {
  id: string;
  label: string;
  category: OwnershipMaintenanceCategory;
  miles: string;
  months: string;
  cost: string;
}

export type ItemErrors = Partial<Record<'label' | 'miles' | 'months' | 'cost', string>>;

export const toDraft = (item: OwnershipMaintenanceItem): ItemDraft => ({
  id: item.id,
  label: item.label,
  category: item.category,
  miles: milesToInput(item.interval_mi),
  months: item.interval_months == null ? '' : String(item.interval_months),
  cost: String(item.cost_usd),
});

/** An unsaved change to one vehicle's schedule, staged until the Settings page is saved. */
export interface ScheduleEdit {
  drafts: ItemDraft[];
  /** The user chose "Reset to built-in"; saving clears the stored schedule if the rows still match it. */
  resetToBuiltIn: boolean;
}

export type ScheduleEdits = Record<string, ScheduleEdit>;
export type ScheduleErrors = Record<string, ItemErrors[]>;

const sameDrafts = (left: ItemDraft[], right: ItemDraft[]) => JSON.stringify(left) === JSON.stringify(right);

/** Drop edits that no longer change anything, so an undone edit is not "unsaved". */
export function normalizeScheduleEdits(edits: ScheduleEdits, targets: ScheduleTarget[]): ScheduleEdits {
  const next: ScheduleEdits = {};
  for (const [key, edit] of Object.entries(edits)) {
    const target = targets.find((entry) => entry.key === key);
    if (!target) continue;
    const savedDrafts = target.schedule.map(toDraft);
    const builtInDrafts = target.builtIn.map(toDraft);
    const unchanged = edit.resetToBuiltIn
      ? !target.edited && sameDrafts(edit.drafts, builtInDrafts)
      : sameDrafts(edit.drafts, savedDrafts);
    if (!unchanged) next[key] = edit;
  }
  return next;
}

/**
 * Apply staged schedule edits to the stored maintenance map. Returns per-target
 * field errors instead of a map when any edited row is invalid.
 */
export function applyScheduleEdits(
  stored: Record<string, OwnershipMaintenanceItem[]> | null | undefined,
  edits: ScheduleEdits,
  targets: ScheduleTarget[],
): { maintenance: Record<string, OwnershipMaintenanceItem[]> | null; errors: ScheduleErrors } {
  const maintenance = { ...(stored ?? {}) };
  const errors: ScheduleErrors = {};
  for (const [key, edit] of Object.entries(edits)) {
    const target = targets.find((entry) => entry.key === key);
    if (edit.resetToBuiltIn && target && sameDrafts(edit.drafts, target.builtIn.map(toDraft))) {
      delete maintenance[key];
      continue;
    }
    const result = draftsToSchedule(edit.drafts, target?.schedule);
    if (result.schedule) maintenance[key] = result.schedule;
    else errors[key] = result.errors;
  }
  return { maintenance: Object.keys(errors).length ? null : maintenance, errors };
}

/**
 * The stored interval in miles for a draft whose text is `text`. A row whose
 * text still shows the saved interval keeps the saved value, so a save does not
 * drift it through display rounding.
 */
function draftMiles(draft: ItemDraft, saved: OwnershipMaintenanceItem[], text: string): number {
  const previous = saved.find((item) => item.id === draft.id);
  if (previous?.interval_mi != null && text === milesToInput(previous.interval_mi)) return previous.interval_mi;
  return inputToMiles(Number(text.replace(/[$,\s]/g, '')));
}

/**
 * Validate drafts against the limits the API enforces. Intervals are typed in
 * the user's distance unit and stored in miles; `saved` holds the stored items
 * the drafts came from, so unchanged intervals are kept exactly.
 */
export function draftsToSchedule(drafts: ItemDraft[], saved: OwnershipMaintenanceItem[] = []): {
  schedule: OwnershipMaintenanceItem[] | null;
  errors: ItemErrors[];
} {
  const number = (raw: string) => Number(raw.trim().replace(/[$,\s]/g, ''));
  const minLabel = Math.round(convertForDisplay(MIN_INTERVAL_MI, 'mi') ?? MIN_INTERVAL_MI).toLocaleString('en-US');
  const maxLabel = Math.round(convertForDisplay(MAX_INTERVAL_MI, 'mi') ?? MAX_INTERVAL_MI).toLocaleString('en-US');
  const errors = drafts.map((draft) => {
    const found: ItemErrors = {};
    const labelError = ownershipLabelError(draft.label, 60);
    if (labelError) found.label = labelError;
    const miles = draft.miles.trim();
    const months = draft.months.trim();
    if (!miles && !months) found.miles = 'Enter miles, months, or both.';
    if (miles) {
      const stored = inputToMiles(number(miles));
      if (!(stored >= MIN_INTERVAL_MI && stored <= MAX_INTERVAL_MI)) {
        found.miles = `Enter ${minLabel} to ${maxLabel} ${distanceWord()}.`;
      }
    }
    if (months && !(Number.isInteger(number(months)) && number(months) >= 1 && number(months) <= 240)) {
      found.months = 'Enter 1 to 240 months.';
    }
    if (!(number(draft.cost) >= 0 && number(draft.cost) <= 100_000)) found.cost = 'Enter $0 to $100,000.';
    return found;
  });
  if (errors.some((found) => Object.keys(found).length > 0)) return { schedule: null, errors };
  return {
    errors,
    schedule: drafts.map((draft) => ({
      id: draft.id,
      label: draft.label.trim(),
      category: draft.category,
      interval_mi: draft.miles.trim() ? draftMiles(draft, saved, draft.miles.trim()) : null,
      interval_months: draft.months.trim() ? number(draft.months) : null,
      cost_usd: number(draft.cost),
    })),
  };
}
