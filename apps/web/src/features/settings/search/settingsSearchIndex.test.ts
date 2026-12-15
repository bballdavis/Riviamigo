import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { authenticationSection, backupSection, baseSections, type SettingsSection } from '../settingsSections';
import { SETTINGS_SEARCH_INDEX } from './settingsSearchIndex';

/** `vitest` runs with apps/web as the working directory. */
const FEATURES = resolve(process.cwd(), 'src/features');

/** Source files that render each section. An entry's anchor must appear in one of them. */
const SECTION_SOURCES: Record<SettingsSection, string[]> = {
  vehicles: ['settings/VehiclesSection.tsx'],
  dashboards: ['settings/SettingsPage.tsx', 'settings/DashboardSettingsList.tsx'],
  charts: ['settings/charts/ChartManagerSection.tsx'],
  units: ['settings/UnitsSection.tsx'],
  places: ['../components/settings/PlacesSection.tsx'],
  charging: ['../components/settings/ChargingSection.tsx'],
  ownership: [
    'ownership/OwnershipSettingsSection.tsx',
    'ownership/OwnershipCostsFields.tsx',
    'ownership/MaintenanceSchedulesSection.tsx',
    'ownership/maintenanceScheduleEditor.tsx',
  ],
  external: ['../components/settings/ExternalConnectionsSection.tsx'],
  api: ['settings/ApiAccessSection.tsx'],
  jobs: ['../components/settings/JobsSection.tsx'],
  imports: [
    '../components/settings/HistoryImportSection.tsx',
    '../components/settings/HistoryImportForms.tsx',
    '../components/settings/HistoryImportFileCard.tsx',
  ],
  raw: ['settings/IngestionCaptureSection.tsx', '../components/settings/RawTelemetryExplorer.tsx'],
  backup: ['../components/settings/BackupSection.tsx'],
  appearance: [
    'settings/AppearanceSection.tsx',
    'settings/AppearanceSettings.tsx',
    'settings/HelpLinksPreference.tsx',
    'settings/InstallAppCard.tsx',
    'settings/ThemeGallery.tsx',
  ],
  account: ['../components/settings/AccountIdentitySection.tsx', 'settings/SettingsPage.tsx'],
  authentication: ['../components/settings/AuthenticationSection.tsx'],
};

const sourceCache = new Map<string, string>();
function sourceOf(section: SettingsSection): string {
  return SECTION_SOURCES[section]
    .map((relative) => {
      const path = resolve(FEATURES, relative);
      if (!sourceCache.has(path)) sourceCache.set(path, readFileSync(path, 'utf8'));
      return sourceCache.get(path)!;
    })
    .join('\n');
}

/** An anchor is "in" a source when it appears as a quoted string literal there (attribute, prop or lookup table). */
function hasAnchor(source: string, anchorId: string): boolean {
  return ['"', "'", '`'].some((quote) => source.includes(`${quote}${anchorId}${quote}`));
}

/** Anchors written directly as `data-settings-anchor="x"`, `anchor="x"` or `anchor: 'x'`. */
function declaredAnchors(source: string): string[] {
  const found = new Set<string>();
  for (const pattern of [/data-settings-anchor="([^"]+)"/g, /\banchor="([^"]+)"/g, /\banchor: '([^']+)'/g]) {
    for (const match of source.matchAll(pattern)) found.add(match[1]!);
  }
  return [...found];
}

const allSections = [...baseSections, backupSection, authenticationSection];

describe('settings search index', () => {
  it('covers the whole page', () => {
    expect(SETTINGS_SEARCH_INDEX.length).toBeGreaterThanOrEqual(100);
    for (const section of allSections) {
      expect(SETTINGS_SEARCH_INDEX.some((item) => item.sectionId === section.id), `${section.label} has no entries`).toBe(true);
    }
  });

  it('has unique ids and no empty text', () => {
    const ids = SETTINGS_SEARCH_INDEX.map((item) => item.id);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
    for (const item of SETTINGS_SEARCH_INDEX) {
      expect(item.label.trim(), item.id).not.toBe('');
      expect(item.keywords.length, `${item.id} needs keywords`).toBeGreaterThan(0);
    }
  });

  it('points every entry at an anchor that exists in its section', () => {
    const missing = SETTINGS_SEARCH_INDEX
      .filter((item) => !hasAnchor(sourceOf(item.sectionId), item.anchorId))
      .map((item) => `${item.sectionId}: ${item.anchorId}`);
    expect(missing, 'anchors missing from the section source').toEqual([]);
  });

  it('points reveal and fallback anchors at anchors that exist in the same section', () => {
    const missing = SETTINGS_SEARCH_INDEX.flatMap((item) => [item.reveal, item.fallbackAnchorId]
      .filter((anchor): anchor is string => Boolean(anchor))
      .filter((anchor) => !hasAnchor(sourceOf(item.sectionId), anchor))
      .map((anchor) => `${item.id}: ${anchor}`));
    expect(missing).toEqual([]);
  });

  it('indexes every anchor a section declares, so a new control cannot be forgotten', () => {
    const indexed = new Set(SETTINGS_SEARCH_INDEX.flatMap((item) => [item.anchorId, item.reveal, item.fallbackAnchorId]));
    const unindexed = allSections.flatMap((section) => declaredAnchors(sourceOf(section.id))
      .filter((anchor) => !indexed.has(anchor))
      .map((anchor) => `${section.id}: ${anchor}`));
    expect([...new Set(unindexed)]).toEqual([]);
  });

  it('prefixes every anchor with its section so two sections can never claim the same one', () => {
    const prefix = (section: SettingsSection) => (section === 'authentication' ? 'auth-' : `${section}-`);
    const wrong = SETTINGS_SEARCH_INDEX.filter((item) => !item.anchorId.startsWith(prefix(item.sectionId))).map((item) => item.id);
    expect(wrong).toEqual([]);
  });

  it('marks the section top so a missing control can fall back to it', () => {
    expect(readFileSync(resolve(FEATURES, 'settings/SettingsPage.tsx'), 'utf8')).toContain('data-settings-section-root');
  });
});
