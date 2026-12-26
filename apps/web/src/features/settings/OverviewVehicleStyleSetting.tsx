import { Check } from 'lucide-react';
import { OverviewVehicleStylePreview } from '@riviamigo/dashboards';
import type { OverviewVehicleStyle } from '@riviamigo/types';
import { cn } from '@riviamigo/ui/lib/utils';
import { settingsTarget } from '@/features/settings/search/settingsTarget';

const CHOICES: ReadonlyArray<{ value: OverviewVehicleStyle; name: string; description: string }> = [
  { value: 'chips', name: 'Corner chips', description: 'Every tire, lock, and window, always in view.' },
  { value: 'labels', name: 'Labels when needed', description: 'A line along each door, and words only when something needs attention.' },
];

/** How the Overview shows the doors and tires. The value is staged by the Appearance draft; this control does not save. */
export function OverviewVehicleStyleSetting({ value, onChange, disabled }: {
  value: OverviewVehicleStyle;
  onChange: (next: OverviewVehicleStyle) => void;
  disabled: boolean;
}) {
  return (
    <div
      {...settingsTarget('appearance-overview-vehicle-style', {
        label: 'Doors and tires on Overview',
        description: 'Show them as corner chips, or as labels when needed.',
        keywords: ['vehicle status', 'chips', 'labels', 'locks', 'windows', 'tire pressure', 'hero', 'pills'],
      })}
      className="grid gap-3 rounded-xl border border-border bg-bg-elevated/35 p-4"
    >
      <div>
        <p className="text-sm font-medium text-fg">Doors and tires on Overview</p>
        <p className="mt-0.5 text-xs text-fg-tertiary">Choose how the picture of your vehicle shows its doors, locks, windows, and tires. This setting follows your account.</p>
      </div>
      <div className="grid gap-3 lg:grid-cols-2" role="radiogroup" aria-label="Doors and tires on Overview">
        {CHOICES.map((choice) => {
          const active = choice.value === value;
          return (
            <div key={choice.value} className={cn('relative rounded-xl border bg-bg-elevated/30 p-3 transition-colors', active ? 'border-accent ring-1 ring-accent' : 'border-border hover:border-border-strong')}>
              <OverviewVehicleStylePreview style={choice.value} />
              <span className="mt-3 flex items-center justify-between gap-3">
                <span>
                  <span className="block text-sm font-semibold text-fg">{choice.name}</span>
                  <span id={`overview-vehicle-style-${choice.value}`} className="mt-1 block text-xs text-fg-tertiary">{choice.description}</span>
                </span>
                {active ? <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent text-fg-on-accent"><Check className="h-4 w-4" /></span> : null}
              </span>
              {/* Over the whole card rather than around it: the preview holds buttons of its own. */}
              <button
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={choice.name}
                aria-describedby={`overview-vehicle-style-${choice.value}`}
                disabled={disabled}
                onClick={() => onChange(choice.value)}
                className="absolute inset-0 z-40 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
