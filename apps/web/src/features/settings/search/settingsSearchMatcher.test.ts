import { describe, expect, it } from 'vitest';
import { Car, Lock, Ruler } from 'lucide-react';
import type { SettingsSectionInfo } from '../settingsSections';
import { flattenGroups, isEntryVisible, scoreEntries, searchSettings } from './settingsSearchMatcher';
import { entry, type SettingsSearchAccess } from './settingsSearchTypes';

const sections: SettingsSectionInfo[] = [
  { id: 'vehicles', label: 'Vehicles', icon: Car },
  { id: 'units', label: 'Units', icon: Ruler },
  { id: 'authentication', label: 'Authentication', icon: Lock },
];

const entries = [
  entry('units', 'units-timezone', 'Application time zone', 'Dates, charts and backups use this clock.', ['timezone', 'tz']),
  entry('units', 'units-speed', 'Speed unit', 'Miles per hour or kilometers per hour.', ['mph', 'time']),
  entry('vehicles', 'vehicles-pause', 'Pause data collection', 'Stop collecting from Rivian.', ['halt', 'resume']),
  entry('vehicles', 'vehicles-demo', 'Add a demo vehicle', 'Sample data.', ['fake'], { requires: 'backups' }),
  entry('authentication', 'auth-enable', 'Enable SSO', 'OIDC sign-in.', ['oidc'], { requires: 'authentication' }),
];

const everyone: SettingsSearchAccess = { backups: false, authentication: false, systemAdmin: false, passwordLogin: true };
const superUser: SettingsSearchAccess = { backups: true, authentication: true, systemAdmin: true, passwordLogin: true };
const labels = new Map(sections.map((section) => [section.id, section.label] as const));

describe('scoreEntries', () => {
  it('matches case-insensitively and requires every word', () => {
    expect(scoreEntries('TIME ZONE', entries, labels).map((item) => item.entry.id)).toEqual(['units-timezone']);
    expect(scoreEntries('time banana', entries, labels)).toEqual([]);
  });

  it('matches a keyword, the description and the section name', () => {
    expect(scoreEntries('tz', entries, labels)[0]?.entry.id).toBe('units-timezone');
    expect(scoreEntries('rivian', entries, labels).map((item) => item.entry.id)).toEqual(['vehicles-pause']);
    expect(scoreEntries('units', entries, labels).map((item) => item.entry.id).sort()).toEqual(['units-speed', 'units-timezone']);
  });

  it('ranks a label match above a keyword match', () => {
    // "time" is in the first entry's label and only a keyword of the second.
    const ranked = searchSettings('time', entries, sections, everyone);
    expect(flattenGroups(ranked).map((item) => item.id)).toEqual(['units-timezone', 'units-speed']);
  });

  it('ranks a label that starts with the query above a label that merely contains it', () => {
    const list = [
      entry('units', 'a', 'Preferred speed', '', []),
      entry('units', 'b', 'Speed unit', '', []),
    ];
    expect(flattenGroups(searchSettings('speed', list, sections, everyone)).map((item) => item.id)).toEqual(['b', 'a']);
  });

  it('returns nothing for a blank query', () => {
    expect(scoreEntries('   ', entries, labels)).toEqual([]);
  });

  it('does not treat regular expression characters in the query as syntax', () => {
    expect(() => scoreEntries('(', entries, labels)).not.toThrow();
    expect(scoreEntries('[a-z', entries, labels)).toEqual([]);
  });
});

describe('visibility', () => {
  const visible = new Set(sections.map((section) => section.id));

  it('hides an entry whose requirement the user does not meet', () => {
    const demo = entries[3]!;
    expect(isEntryVisible(demo, visible, everyone)).toBe(false);
    expect(isEntryVisible(demo, visible, superUser)).toBe(true);
  });

  it('hides every entry of a section the user cannot see, whatever the access flags', () => {
    const noAuthSection = new Set(sections.filter((section) => section.id !== 'authentication').map((section) => section.id));
    expect(isEntryVisible(entries[4]!, noAuthSection, superUser)).toBe(false);
  });

  it('never returns a result for a hidden section or requirement', () => {
    const userSections = sections.filter((section) => section.id !== 'authentication');
    expect(flattenGroups(searchSettings('sso', entries, userSections, everyone))).toEqual([]);
    expect(flattenGroups(searchSettings('demo', entries, userSections, everyone))).toEqual([]);
    expect(flattenGroups(searchSettings('sso', entries, sections, superUser)).map((item) => item.id)).toEqual(['auth-enable']);
  });
});

describe('searchSettings grouping', () => {
  it('groups results by section and orders groups by their best result', () => {
    const groups = searchSettings('time', entries, sections, everyone);
    expect(groups.map((group) => group.section.id)).toEqual(['units']);
    const multi = searchSettings('data', entries, sections, superUser);
    expect(multi.map((group) => group.section.id)).toEqual(['vehicles']);
    expect(multi[0]?.results.map((item) => item.id)).toEqual(['vehicles-pause', 'vehicles-demo']);
  });
});
