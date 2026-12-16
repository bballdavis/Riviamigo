import type { SettingsSection, SettingsSectionInfo } from '../settingsSections';
import type { SettingsSearchAccess, SettingsSearchEntry } from './settingsSearchTypes';

export interface SettingsSearchGroup {
  section: SettingsSectionInfo;
  results: SettingsSearchEntry[];
}

/**
 * An entry is visible only when its section is in the user's section list and
 * the user satisfies the entry's own requirement. This is the single place the
 * search applies the page's visibility rules.
 */
export function isEntryVisible(
  entry: SettingsSearchEntry,
  visibleSections: ReadonlySet<SettingsSection>,
  access: SettingsSearchAccess,
): boolean {
  if (!visibleSections.has(entry.sectionId)) return false;
  return !entry.requires || access[entry.requires];
}

function terms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function wordStart(text: string, term: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(term)}`).test(text);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Points for one term in one entry, or 0 when it appears nowhere. Label beats keyword beats description. */
function termScore(entry: SettingsSearchEntry, sectionLabel: string, term: string): { score: number; inLabel: boolean } {
  const label = entry.label.toLowerCase();
  if (label.startsWith(term)) return { score: 100, inLabel: true };
  if (wordStart(label, term)) return { score: 80, inLabel: true };
  if (label.includes(term)) return { score: 60, inLabel: true };
  const keywords = entry.keywords.map((keyword) => keyword.toLowerCase());
  if (keywords.some((keyword) => keyword === term || wordStart(keyword, term))) return { score: 40, inLabel: false };
  if (keywords.some((keyword) => keyword.includes(term))) return { score: 30, inLabel: false };
  if ((entry.description ?? '').toLowerCase().includes(term)) return { score: 15, inLabel: false };
  if (sectionLabel.toLowerCase().includes(term)) return { score: 10, inLabel: false };
  return { score: 0, inLabel: false };
}

export interface ScoredEntry {
  entry: SettingsSearchEntry;
  score: number;
  /** Every query word appears in the label. */
  labelMatch: boolean;
}

/**
 * Case-insensitive, multi-word search: every word must match somewhere in the
 * label, keywords, description or section name. Entries whose label covers
 * the whole query rank above ones that match through keywords.
 */
export function scoreEntries(
  query: string,
  entries: readonly SettingsSearchEntry[],
  sectionLabels: ReadonlyMap<SettingsSection, string>,
): ScoredEntry[] {
  const words = terms(query);
  if (words.length === 0) return [];
  const phrase = words.join(' ');
  const scored: ScoredEntry[] = [];
  for (const entry of entries) {
    const sectionLabel = sectionLabels.get(entry.sectionId) ?? '';
    let score = 0;
    let labelMatch = true;
    let matched = true;
    for (const word of words) {
      const result = termScore(entry, sectionLabel, word);
      if (result.score === 0) {
        matched = false;
        break;
      }
      score += result.score;
      labelMatch &&= result.inLabel;
    }
    if (!matched) continue;
    const label = entry.label.toLowerCase();
    if (label.startsWith(phrase)) score += 60;
    else if (label.includes(phrase)) score += 30;
    scored.push({ entry, score, labelMatch });
  }
  return scored;
}

/**
 * Visible, matching entries grouped by section. Groups are ordered by their
 * best result (label matches first); sections with equal rank keep the order
 * of the section list.
 */
export function searchSettings(
  query: string,
  entries: readonly SettingsSearchEntry[],
  sections: readonly SettingsSectionInfo[],
  access: SettingsSearchAccess,
): SettingsSearchGroup[] {
  const visibleSections = new Set(sections.map((section) => section.id));
  const sectionLabels = new Map(sections.map((section) => [section.id, section.label] as const));
  const visible = entries.filter((candidate) => isEntryVisible(candidate, visibleSections, access));
  const scored = scoreEntries(query, visible, sectionLabels);
  const order = new Map(sections.map((section, index) => [section.id, index] as const));
  const rank = (item: ScoredEntry) => (item.labelMatch ? 1 : 0) * 10_000 + item.score;
  scored.sort((a, b) => rank(b) - rank(a) || (order.get(a.entry.sectionId) ?? 0) - (order.get(b.entry.sectionId) ?? 0) || a.entry.label.localeCompare(b.entry.label));

  const groups = new Map<SettingsSection, SettingsSearchGroup>();
  for (const item of scored) {
    const section = sections.find((candidate) => candidate.id === item.entry.sectionId);
    if (!section) continue;
    const group = groups.get(section.id) ?? { section, results: [] };
    group.results.push(item.entry);
    groups.set(section.id, group);
  }
  return [...groups.values()];
}

/** Results in the order they are shown, for arrow-key navigation. */
export function flattenGroups(groups: readonly SettingsSearchGroup[]): SettingsSearchEntry[] {
  return groups.flatMap((group) => group.results);
}
