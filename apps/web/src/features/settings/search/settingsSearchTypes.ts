import type { SettingsSection } from '../settingsSections';

/**
 * Visibility rules an entry can depend on, beyond its section being shown.
 * They mirror the flags SettingsContent uses to decide what to render.
 */
export type SettingsRequirement = 'backups' | 'authentication' | 'systemAdmin' | 'passwordLogin';

/** What the signed-in user is allowed to see. Built from the same flags that choose the section list. */
export interface SettingsSearchAccess {
  /** Admin or super user: Backups, installation-wide jobs and connection policy. */
  backups: boolean;
  /** Super user: Authentication (SSO) settings. */
  authentication: boolean;
  /** Admin or super user: shared dashboard and chart defaults, vehicle artwork, collector diagnostics. */
  systemAdmin: boolean;
  /** The account has a password, so the change-password form is shown. */
  passwordLogin: boolean;
}

/** One searchable control (or card) in a Settings section. */
export interface SettingsSearchEntry {
  /** Unique across the index. Defaults to the anchor id. */
  id: string;
  sectionId: SettingsSection;
  label: string;
  description?: string;
  /** Extra words a user might type: synonyms, units, vendor names. */
  keywords: string[];
  /** Value of the `data-settings-anchor` attribute on the control in its section component. */
  anchorId: string;
  /** Hidden from users who do not satisfy the requirement. */
  requires?: SettingsRequirement;
  /** Anchor of a control to activate first when the target is not on screen (for example a list item that swaps the detail pane). */
  reveal?: string;
  /** Anchor to land on when the control is not shown (a mode that is off, no data yet). Falls back to the section top. */
  fallbackAnchorId?: string;
}

export interface SettingsSearchEntryOptions {
  id?: string;
  requires?: SettingsRequirement;
  reveal?: string;
  fallback?: string;
}

/** Compact constructor so the index files stay readable. */
export function entry(
  sectionId: SettingsSection,
  anchorId: string,
  label: string,
  description: string,
  keywords: string[],
  options: SettingsSearchEntryOptions = {},
): SettingsSearchEntry {
  return {
    id: options.id ?? anchorId,
    sectionId,
    label,
    description,
    keywords,
    anchorId,
    ...(options.requires ? { requires: options.requires } : {}),
    ...(options.reveal ? { reveal: options.reveal } : {}),
    ...(options.fallback ? { fallbackAnchorId: options.fallback } : {}),
  };
}
