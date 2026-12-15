import type { SettingsRequirement } from './settingsSearchTypes';

/**
 * What a searchable control tells Settings search about itself. The index is
 * generated from these literals (`pnpm settings:index`), so they must be plain
 * string, array and object literals the generator can read without running code.
 */
export interface SettingsTargetMeta {
  /** The name a user would type to find the control. */
  label: string;
  description?: string;
  /** Extra words a user might type: synonyms, units, vendor names. At least one. */
  keywords: readonly string[];
  /** Hidden from users who do not satisfy the requirement. */
  requires?: SettingsRequirement;
  /** Anchor of a control to activate first when this one is not on screen (a list item that swaps the detail pane). */
  reveal?: string;
  /** Anchor to land on when this control is not shown (a mode that is off, no data yet). Falls back to the section top. */
  fallback?: string;
  /** More results that jump to this same control, each with its own id, label and keywords. */
  also?: readonly SettingsTargetAlias[];
}

/** A further search result for the control a target describes. */
export interface SettingsTargetAlias extends Omit<SettingsTargetMeta, 'also'> {
  /** Unique across the index; starts with the section prefix like an anchor id. */
  id: string;
}

export interface SettingsTargetProps<TAnchor extends string = string> {
  'data-settings-anchor': TAnchor;
}

/**
 * Marks an element as a Settings search target. Spread it onto the control (or
 * the label or card that wraps it) it describes:
 *
 *   <Switch {...settingsTarget('appearance-help-links', { label: 'Show help links', keywords: ['docs'] })} />
 *
 * The anchor id starts with its section id (`auth-` for Authentication). The
 * generator reads the literal arguments from source; at runtime only the
 * anchor attribute is used.
 */
export function settingsTarget<const TAnchor extends string>(anchorId: TAnchor, meta: SettingsTargetMeta): SettingsTargetProps<TAnchor> {
  void meta;
  return { 'data-settings-anchor': anchorId };
}

/**
 * Declares several targets in one module-level literal, for anchors the JSX
 * cannot spell inline: lookup tables (`FIELD_ANCHORS[key]`), props forwarded
 * through a helper component (`<Field anchor="x">`), or an anchor rendered by
 * more than one element. The JSX still carries the anchor id; this holds the
 * metadata. Each id must also appear as a string literal elsewhere in the code.
 */
export function defineSettingsTargets<const TTargets extends Record<string, SettingsTargetMeta>>(
  targets: TTargets,
): { [TAnchor in keyof TTargets & string]: SettingsTargetProps<TAnchor> } {
  return Object.fromEntries(Object.keys(targets).map((anchorId) => [anchorId, { 'data-settings-anchor': anchorId }])) as {
    [TAnchor in keyof TTargets & string]: SettingsTargetProps<TAnchor>;
  };
}
