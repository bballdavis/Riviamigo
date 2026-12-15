import React from 'react';
import { ChevronDown } from 'lucide-react';
import { useParkedEnergy } from '@riviamigo/hooks';
import type { ParkedEnergySample, ParkedEnergyWindow } from '@riviamigo/types';
import { Badge, Card, CardContent, CardHeader, CardTitle, Skeleton } from '@riviamigo/ui/primitives';
import { formatAppDateTime } from '@riviamigo/ui/lib/dateTime';
import { formatDistanceKm } from '@riviamigo/ui/lib/utils';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';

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

  // With nothing used and no range lost there is nothing to read, so the panel
  // rests as a thin strip. A click opens it; once it has data it stays open.
  const idle = !isLoading && isIdleSample(sample);
  const [expandedWhenIdle, setExpandedWhenIdle] = React.useState(false);
  const windowLabel = WINDOWS.find((option) => option.value === window)?.label.toLowerCase() ?? '';

  if (idle && !expandedWhenIdle) {
    return (
      <button
        type="button"
        data-testid="parked-energy-collapsed"
        aria-expanded={false}
        aria-controls="parked-energy-panel"
        onClick={() => setExpandedWhenIdle(true)}
        className="group flex min-h-11 w-full items-center gap-3 rounded-xl border border-border bg-bg-surface px-4 py-2 text-left transition-colors hover:border-accent/40 hover:bg-bg-elevated/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-status-positive" aria-hidden="true" />
        <span className="shrink-0 text-sm font-semibold text-fg">Parked Energy</span>
        <span className="min-w-0 flex-1 truncate text-xs text-fg-tertiary">
          {sample ? `Nothing used ${windowLabel === 'since parked' ? 'since parked' : `in the last ${windowLabel}`}` : 'No Rivian data yet'}
        </span>
        <Badge variant="accent" className="hidden shrink-0 sm:inline-flex">Rivian reported</Badge>
        <ChevronDown className="h-4 w-4 shrink-0 text-fg-tertiary transition-colors group-hover:text-accent" aria-hidden="true" />
      </button>
    );
  }

  return (
    <Card id="parked-energy-panel" data-testid="parked-energy-panel">
      {/* Phones stack the window switch under the title; wider screens keep it
          beside the title at full width and wrap the description instead. */}
      <CardHeader className="flex-col items-start gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>Parked Energy</CardTitle>
            <Badge variant="accent">Rivian reported</Badge>
            {idle ? (
              <button
                type="button"
                aria-expanded
                aria-controls="parked-energy-panel"
                aria-label="Collapse Parked Energy"
                onClick={() => setExpandedWhenIdle(false)}
                className="ml-1 rounded-md p-1 text-fg-tertiary transition-colors hover:bg-bg-elevated hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <ChevronDown className="h-4 w-4 rotate-180" aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-fg-tertiary">
            Vehicle-reported energy use by system. This is separate from Riviamigo&apos;s battery-change estimate below.
          </p>
        </div>
        <div className="flex max-w-full shrink-0 gap-1 overflow-x-auto rounded-lg border border-border bg-bg-elevated p-1">
          {WINDOWS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setWindow(option.value)}
              disabled={!samples.some((candidate) => candidate.window === option.value)}
              className={`shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-35 ${
                window === option.value
                  ? 'bg-accent text-fg-on-accent'
                  : 'text-fg-secondary hover:bg-bg-surface hover:text-fg'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent>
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
              {sample.parked_started_at ? ` · Parked since ${formatAppDateTime(sample.parked_started_at)}` : ''}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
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
