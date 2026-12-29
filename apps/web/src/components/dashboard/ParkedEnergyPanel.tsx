import React from 'react';
import { ChevronDown } from 'lucide-react';
import { useAuth, useParkedEnergy } from '@riviamigo/hooks';
import type { ParkedEnergySample, ParkedEnergyWindow } from '@riviamigo/types';
import { Badge, Card, Skeleton } from '@riviamigo/ui/primitives';
import { formatAppDateTime } from '@riviamigo/ui/lib/dateTime';
import { cn, formatDistanceKm } from '@riviamigo/ui/lib/utils';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import { useParkedEnergyOpenPreference } from './useParkedEnergyOpenPreference';

const WINDOWS: Array<{ value: ParkedEnergyWindow; label: string }> = [
  { value: 'since_parked', label: 'Since parked' },
  { value: '8h', label: '8 hours' },
  { value: '24h', label: '24 hours' },
];

const CATEGORIES = [
  { key: 'vehicle_systems_kwh', label: 'Vehicle systems', color: 'bg-accent' },
  { key: 'climate_kwh', label: 'Climate', color: 'bg-status-warning' },
  { key: 'gear_guard_kwh', label: 'Gear Guard', color: 'bg-status-positive' },
  { key: 'outlets_kwh', label: 'Outlets', color: 'bg-fg-tertiary' },
] as const;

export function ParkedEnergyPanel({
  vehicleId,
  from,
  to,
}: {
  vehicleId: string | null;
  from: string | null;
  to: string | null;
}) {
  // Range and other distances format at render time; re-render on unit changes.
  useUnitPreferencesVersion();
  const { data, isLoading } = useParkedEnergy(vehicleId, from, to);
  const samples = data?.samples ?? [];
  const preferred = chooseDefaultWindow(samples);
  const [window, setWindow] = React.useState<ParkedEnergyWindow>(preferred);

  React.useEffect(() => {
    if (!samples.some((sample) => sample.window === window)) setWindow(preferred);
  }, [preferred, samples, window]);

  const sample = samples.find((candidate) => candidate.window === window) ?? null;
  const categoryTotal = CATEGORIES.reduce(
    (sum, category) => sum + Math.max(0, sample?.[category.key] ?? 0),
    0,
  );

  // Every window is reported in one message. Only its since-parked sample says
  // when the vehicle parked: the others hold the start of their own window. A
  // since-parked sample from another message may be from an earlier stop.
  const sinceParked = samples.find((candidate) => candidate.window === 'since_parked');
  const parkedStartedAt =
    sample && sinceParked?.source_at === sample.source_at ? sinceParked.parked_started_at : null;

  // Until the viewer opens or closes it, the panel starts closed when nothing
  // was used and open otherwise. That is decided once, when the data arrives,
  // so picking another window never moves it.
  const userId = useAuth((state) => state.userId);
  const [savedOpen, setSavedOpen] = useParkedEnergyOpenPreference(userId);
  const [startsOpen, setStartsOpen] = React.useState<boolean | null>(null);
  if (startsOpen === null && samples.length > 0) {
    setStartsOpen(!isIdleSample(sample ?? samples.find((candidate) => candidate.window === preferred) ?? null));
  }
  const open = savedOpen ?? startsOpen ?? false;

  return (
    <Card id="parked-energy-panel" data-testid="parked-energy-panel" padding="none" className="overflow-hidden">
      {/* The title row is the same closed or open, so the arrow never moves. */}
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="parked-energy-body"
          onClick={() => setSavedOpen(!open)}
          className="group flex min-h-11 w-full items-center gap-3 px-4 text-left transition-colors hover:bg-bg-elevated/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          <span
            className={cn('h-2 w-2 shrink-0 rounded-full', !sample ? 'bg-fg-tertiary' : isIdleSample(sample) ? 'bg-status-positive' : 'bg-accent')}
            aria-hidden="true"
          />
          <span className="shrink-0 text-sm font-semibold text-fg">Parked Energy</span>
          <span className="min-w-0 flex-1 truncate text-xs font-normal text-fg-tertiary">
            {open ? '' : closedSummary(sample, isLoading)}
          </span>
          <Badge variant="accent" className={cn('shrink-0', !open && 'hidden sm:inline-flex')}>Rivian reported</Badge>
          <ChevronDown
            className={cn('h-4 w-4 shrink-0 text-fg-tertiary transition-colors group-hover:text-accent', open && 'rotate-180')}
            aria-hidden="true"
          />
        </button>
      </h2>
      <div id="parked-energy-body" hidden={!open}>
        {open ? (
          <div className="grid gap-4 px-4 pb-4 pt-1">
            {/* Phones stack the window switch under the description, filling the width. */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="min-w-0 text-xs text-fg-tertiary">
                Vehicle-reported energy use by system. This is separate from Riviamigo&apos;s battery-change estimate below.
              </p>
              <div role="group" aria-label="Parked energy window" className="flex shrink-0 gap-1 rounded-lg border border-border bg-bg-elevated p-1">
                {WINDOWS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={window === option.value}
                    onClick={() => setWindow(option.value)}
                    disabled={!samples.some((candidate) => candidate.window === option.value)}
                    className={cn(
                      'min-h-9 flex-1 rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-35 sm:min-h-8 sm:flex-none',
                      window === option.value
                        ? 'bg-accent text-fg-on-accent'
                        : 'text-fg-secondary hover:bg-bg-surface hover:text-fg',
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            {isLoading ? (
              <div className="grid gap-3 sm:grid-cols-3">
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
              </div>
            ) : !sample ? (
              <div className="rounded-xl border border-dashed border-border p-5 text-sm text-fg-secondary">
                Start the optional Parallax collector to populate Rivian&apos;s parked-energy breakdown.
              </div>
            ) : (
              <div className="grid gap-5">
                <div className="grid gap-3 sm:grid-cols-3" data-testid="parked-energy-metrics">
                  <Metric label="Energy used" value={formatEnergy(sample.total_kwh)} />
                  <Metric label="Duration" value={formatDuration(sample.duration_minutes)} />
                  <Metric label="Range impact" value={formatRange(sample.total_range_impact_km)} />
                </div>

                <div>
                  <div className="flex h-4 overflow-hidden rounded-full bg-bg-elevated" aria-label="Parked energy category breakdown">
                    {CATEGORIES.map((category) => {
                      const value = Math.max(0, sample[category.key] ?? 0);
                      const width = categoryTotal > 0 ? (value / categoryTotal) * 100 : 0;
                      return (
                        <div
                          key={category.key}
                          className={category.color}
                          style={{ width: `${width}%` }}
                          title={`${category.label}: ${formatEnergy(value)}`}
                        />
                      );
                    })}
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                    {CATEGORIES.map((category) => (
                      // The value follows its own label; spread to the cell edge it
                      // read as the next category's.
                      <div key={category.key} className="flex items-center gap-2 text-xs">
                        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${category.color}`} />
                        <span className="text-fg-secondary">{category.label}</span>
                        <span className="font-medium tabular-nums text-fg">{formatEnergy(sample[category.key])}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <p className="text-xs text-fg-tertiary">
                  Updated {formatAppDateTime(sample.source_at)}
                  {parkedStartedAt ? ` · Parked since ${formatAppDateTime(parkedStartedAt)}` : ''}
                </p>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

/** What the closed title row says about the picked window. */
function closedSummary(sample: ParkedEnergySample | null, isLoading: boolean) {
  if (isLoading) return 'Loading…';
  if (!sample) return 'No Rivian data yet';
  const span = sample.window === 'since_parked'
    ? ' since parked'
    : `, last ${sample.window === '8h' ? '8' : '24'} hours`;
  if (isIdleSample(sample)) return `Nothing used${span}`;
  return sample.total_kwh == null ? '' : `${formatEnergy(sample.total_kwh)} used${span}`;
}

function isIdleSample(sample: ParkedEnergySample | null) {
  if (!sample) return true;
  return (sample.total_kwh ?? 0) < 0.005 && (sample.total_range_impact_km ?? 0) < 0.05;
}

function chooseDefaultWindow(samples: ParkedEnergySample[]): ParkedEnergyWindow {
  const sinceParked = samples.find((sample) => sample.window === 'since_parked');
  if (
    sinceParked &&
    Date.now() - new Date(sinceParked.received_at).getTime() <= 6 * 60 * 60 * 1000
  ) {
    return 'since_parked';
  }
  if (samples.some((sample) => sample.window === '24h')) return '24h';
  return samples[0]?.window ?? 'since_parked';
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border bg-bg-elevated/40 p-3">
      <p className="text-xs text-fg-tertiary">{label}</p>
      <p className="mt-1 text-xl font-semibold text-fg">{value}</p>
    </div>
  );
}

function formatEnergy(value: number | null) {
  return value == null ? '—' : `${value.toFixed(2)} kWh`;
}

function formatRange(value: number | null) {
  return value == null ? '—' : formatDistanceKm(value);
}

function formatDuration(value: number | null) {
  if (value == null) return '—';
  if (value < 60) return `${value} min`;
  return `${(value / 60).toFixed(value % 60 === 0 ? 0 : 1)} h`;
}
