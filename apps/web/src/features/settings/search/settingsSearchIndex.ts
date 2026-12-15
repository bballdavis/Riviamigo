import { accountEntries } from './entries/accountEntries';
import { connectionEntries } from './entries/connectionEntries';
import { dataEntries } from './entries/dataEntries';
import { fleetEntries } from './entries/fleetEntries';
import { toolsEntries } from './entries/toolsEntries';
import type { SettingsSearchEntry } from './settingsSearchTypes';

/**
 * Every control in Settings that search can jump to. It is kept by hand
 * because sections only render while open, so the DOM cannot be searched.
 * `settingsSearchIndex.test.ts` fails when an entry's anchor is missing from
 * its section's source, so the index cannot drift from the page.
 */
export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchEntry[] = [
  ...fleetEntries,
  ...dataEntries,
  ...connectionEntries,
  ...toolsEntries,
  ...accountEntries,
];
