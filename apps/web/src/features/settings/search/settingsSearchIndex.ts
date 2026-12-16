import { GENERATED_SETTINGS_SEARCH_INDEX } from '../../../generated/settingsSearchIndex';
import type { SettingsSearchEntry } from './settingsSearchTypes';

/**
 * Every control in Settings that search can jump to. Sections only render
 * while open, so the DOM cannot be searched; instead the index is generated
 * from the `settingsTarget()` declarations that sit on the controls
 * (`pnpm settings:index`), and `pnpm docs:check` fails when it is stale or a
 * control has no declaration. See "Making a setting searchable" in
 * docs/contributing.md.
 */
export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchEntry[] = GENERATED_SETTINGS_SEARCH_INDEX;
