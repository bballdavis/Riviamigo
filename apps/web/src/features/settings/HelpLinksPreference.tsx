import { Switch } from '@riviamigo/ui/primitives';
import { settingsTarget } from '@/features/settings/search/settingsTarget';

/** The "Show help links on pages" switch. The value is staged by the Appearance draft; this control does not save. */
export function HelpLinksPreference({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <div
      {...settingsTarget('appearance-help-links', {
        label: 'Show help links on pages',
        description: 'Add a link at the end of each page to its guide.',
        keywords: ['help', 'docs', 'documentation', 'guide', 'manual', 'footer'],
      })}
      className="flex min-h-11 items-center justify-between gap-4 rounded-xl border border-border bg-bg-elevated/35 p-4"
    >
      <div className="min-w-0">
        <p className="text-sm font-medium text-fg">Show help links on pages</p>
        <p className="mt-0.5 text-xs text-fg-tertiary">
          Adds a Help link to the end of each page that opens its guide on riviamigo.com in a new tab.
        </p>
      </div>
      <Switch checked={checked} onChange={onChange} aria-label="Show help links on pages" />
    </div>
  );
}
