import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { authenticationSection, backupSection, baseSections, type SettingsSection } from '../settingsSections';
import { SETTINGS_SEARCH_INDEX } from './settingsSearchIndex';
import { flattenGroups, searchSettings } from './settingsSearchMatcher';

/** `vitest` runs with apps/web as the working directory. */
const WEB = process.cwd();
const REPO_ROOT = resolve(WEB, '../..');

const allSections = [...baseSections, backupSection, authenticationSection];

/**
 * The index is generated from the `settingsTarget()` declarations on the
 * controls (scripts/generate-settings-search-index.mjs). Declaration, coverage
 * and staleness rules are tested against the generator in
 * scripts/generate-settings-search-index.test.mjs; these tests check the
 * generated index the app ships.
 */
describe('settings search index', () => {
  it('covers the whole page', () => {
    expect(SETTINGS_SEARCH_INDEX.length).toBeGreaterThanOrEqual(233);
    expect(SETTINGS_SEARCH_INDEX.some((item) => item.id === 'appearance-help-links')).toBe(true);
    for (const section of allSections) {
      expect(SETTINGS_SEARCH_INDEX.some((item) => item.sectionId === section.id), `${section.label} has no entries`).toBe(true);
    }
  });

  it('is exactly what the Settings controls declare', () => {
    // Fails when a control was added or changed without `pnpm settings:index`, or when a form control has no target.
    expect(() => execFileSync('node', ['scripts/generate-settings-search-index.mjs', '--check'], { cwd: REPO_ROOT, stdio: 'pipe' })).not.toThrow();
  });

  it('still finds the delivery fields by their old purchase wording', () => {
    for (const [query, id] of [['purchase date', 'ownership-purchaseDate'], ['odometer at purchase', 'ownership-purchaseOdometer']] as const) {
      const sections = allSections.filter((section) => section.id === 'ownership');
      const found = flattenGroups(searchSettings(query, SETTINGS_SEARCH_INDEX, sections, { backups: false, authentication: false, systemAdmin: false, passwordLogin: true }));
      expect(found.map((item) => item.id), query).toContain(id);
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

  it('points reveal and fallback anchors at anchors in the same section', () => {
    const anchorSections = new Map(SETTINGS_SEARCH_INDEX.map((item) => [item.anchorId, item.sectionId] as const));
    const wrong = SETTINGS_SEARCH_INDEX.flatMap((item) => [item.reveal, item.fallbackAnchorId]
      .filter((anchor): anchor is string => Boolean(anchor))
      .filter((anchor) => anchorSections.get(anchor) !== item.sectionId)
      .map((anchor) => `${item.id}: ${anchor}`));
    expect(wrong).toEqual([]);
  });

  it('prefixes every anchor with its section so two sections can never claim the same one', () => {
    const prefix = (section: SettingsSection) => (section === 'authentication' ? 'auth-' : `${section}-`);
    const wrong = SETTINGS_SEARCH_INDEX.filter((item) => !item.anchorId.startsWith(prefix(item.sectionId))).map((item) => item.id);
    expect(wrong).toEqual([]);
  });

  it('marks the section top so a missing control can fall back to it', () => {
    expect(readFileSync(resolve(WEB, 'src/features/settings/SettingsPage.tsx'), 'utf8')).toContain('data-settings-section-root');
  });
});
