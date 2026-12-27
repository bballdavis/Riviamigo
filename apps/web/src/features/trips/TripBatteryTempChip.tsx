import { SensorChipSummary, type SensorChipInfo } from '@riviamigo/dashboards';
import type { Trip } from '@riviamigo/types';
import { formatDuration, formatTemp } from '@riviamigo/ui/lib/utils';
import { Snowflake } from 'lucide-react';
import { COLD_LIMIT_REASON, COLD_LIMIT_TIP, coldLimitEffects } from '../../lib/coldLimits';

const coldLimits = (trip: Trip) => [
  { limit: 'regen', label: 'Regen', seconds: trip.regen_limited_cold_seconds },
  { limit: 'acceleration', label: 'Acceleration', seconds: trip.accel_limited_cold_seconds },
  { limit: 'power', label: 'Power', seconds: trip.power_limited_cold_seconds },
] as const;

export const hasBatteryTemp = (trip: Trip) => trip.pack_temp_avg_c != null || coldLimits(trip).some(({ seconds }) => seconds != null);

/** `formatDuration` starts at a minute; a limit can be shorter than that. */
const formatSeconds = (seconds: number) => (seconds < 60 ? 'under 1m' : formatDuration(seconds / 60));

/** How warm the battery was, and whether the cold held the vehicle back. */
export function TripBatteryTempChip({ trip }: { trip: Trip }) {
  const limits = coldLimits(trip);
  const limited = limits.flatMap(({ limit, label, seconds }) => (seconds ? [{ limit, label, seconds }] : []));
  const temperature = trip.pack_temp_avg_c == null ? null : formatTemp(trip.pack_temp_avg_c);
  const range = trip.pack_temp_min_c == null || trip.pack_temp_max_c == null
    ? null
    : `${formatTemp(trip.pack_temp_min_c)} to ${formatTemp(trip.pack_temp_max_c)}`;
  const info: SensorChipInfo = {
    value: temperature,
    ...(limited.length ? { state: { label: 'Limited by cold', variant: 'info' as const } } : {}),
    meaning: [
      temperature ? 'The average over the trip.' : null,
      limited.length
        ? `${COLD_LIMIT_REASON}, so the vehicle held some back for part of the drive.`
        : limits.some(({ seconds }) => seconds != null) ? "The cold didn't limit anything." : null,
    ].filter(Boolean).join(' '),
    facts: [
      ...(range ? [{ label: 'Cells', value: range }] : []),
      ...limited.map(({ label, seconds }) => ({ label: `${label} limited`, value: formatSeconds(seconds), tone: 'info' as const })),
    ],
    ...(limited.length ? { notes: [...coldLimitEffects(limited.map(({ limit }) => limit)), COLD_LIMIT_TIP] } : {}),
  };
  return (
    <SensorChipSummary
      evenRow
      title="Battery Temp"
      shortTitle="Batt. Temp"
      value={temperature ?? (limited.length ? 'Limited' : 'Not limited')}
      icon="lucide:thermometer"
      dataAccent="series-06"
      valueColor="data"
      valueBadge={limited.length && temperature ? (
        <span className="inline-flex items-center gap-1 rounded-md border border-status-info/30 bg-status-info/10 p-1 text-xs font-medium text-status-info @min-[8.5rem]/chip:px-1.5">
          <Snowflake className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only self-baseline @min-[8.5rem]/chip:not-sr-only">Limited</span>
          <span className="sr-only self-baseline @min-[12rem]/chip:not-sr-only">by cold</span>
        </span>
      ) : null}
      info={info}
    />
  );
}
