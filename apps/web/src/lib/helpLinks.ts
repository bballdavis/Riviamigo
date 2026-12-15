import { HELP_LINKS, type HelpLink, type HelpPageId } from '../generated/helpLinks';

export type { HelpPageId };

/** Where the published guides live. Self-hosters can point `VITE_DOCS_BASE_URL` at their own copy. */
export const DEFAULT_DOCS_BASE_URL = 'https://riviamigo.com/docs';

export function docsBaseUrl(override: string | undefined = import.meta.env.VITE_DOCS_BASE_URL): string {
  const base = override?.trim() || DEFAULT_DOCS_BASE_URL;
  return base.replace(/\/+$/, '');
}

/** The guide URL for an app page. Paths and anchors come from the docs' own front matter (`pnpm docs:links`). */
export function helpUrl(pageId: HelpPageId, base: string = docsBaseUrl()): string {
  const link: HelpLink = HELP_LINKS[pageId];
  return `${base}${link.path}${link.anchor ? `#${link.anchor}` : ''}`;
}

/** Sidebar navigation keys that identify one page on their own. Dashboards, settings, and other shared keys name their page explicitly. */
const PAGE_FOR_NAV_KEY: Readonly<Record<string, HelpPageId>> = {
  dashboard: 'overview',
  battery: 'battery',
  'battery.phantom-drain': 'battery.phantom-drain',
  charging: 'charging',
  trips: 'trips',
  efficiency: 'efficiency',
  health: 'health',
  ownership: 'ownership',
  users: 'users',
};

export function helpPageIdForNavKey(navKey: string): HelpPageId | null {
  return PAGE_FOR_NAV_KEY[navKey] ?? null;
}

/** The help page for a Settings section id (`vehicles`, `appearance`, ...), or null for a section without one. */
export function helpPageIdForSettingsSection(section: string): HelpPageId | null {
  const id = `settings.${section}`;
  return id in HELP_LINKS ? (id as HelpPageId) : null;
}
