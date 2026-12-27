import { useVehicleDrivers } from '@riviamigo/hooks';
import { SensorChipSummary, type SensorChipInfo } from '@riviamigo/dashboards';
import type { Trip } from '@riviamigo/types';
import { ChipRow } from '@riviamigo/ui/primitives';
import {
  formatDuration, formatEfficiencyValue, formatKwh, formatMiles, formatMph, formatPercent, getEfficiencyUnitLabel,
} from '@riviamigo/ui/lib/utils';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import { ArrowRight, Caravan } from 'lucide-react';
import { TripBatteryTempChip, hasBatteryTemp } from './TripBatteryTempChip';
import { TripDriverChip, hasDriver } from './TripDriverChip';
import { planNotes, plannedFromStart, type PlanNote } from './tripPlanComparison';

export interface TripSummaryChipsProps {
  /** Undefined while it loads, and when it failed to. */
  trip: Trip | undefined;
  loading: boolean;
  vehicleId: string | null;
  canEdit: boolean;
  avgSpeed: number | null;
  topSpeed: number | null;
  durationMin: number | undefined;
}

const quiet = (text: string) => <span className="text-xs text-fg-tertiary">{text}</span>;

/** A plan's mark and popup, for the chip that carries it. */
const noted = (note: PlanNote | undefined) => (note ? { mark: note.mark, info: note.info } : {});

/** The energy used, on the battery chip. Without its own title it has to say what it is. */
function FoldedEnergy({ kwh }: { kwh: number }) {
  return (
    <span title="Energy used" className="text-xs text-fg-tertiary">
      <span className="sr-only">Energy used </span>
      {formatKwh(kwh)}
      <span aria-hidden="true" className="hidden @min-[14rem]/chip:inline"> used</span>
    </span>
  );
}

function foldedEnergyInfo(kwh: number, note: PlanNote | undefined): SensorChipInfo {
  return note
    ? { ...note.info, facts: [...(note.info.facts ?? []), { label: 'Energy used', value: formatKwh(kwh) }] }
    : { meaning: `${formatKwh(kwh)} used on this trip.` };
}

function SocChange({ start, end }: { start: number | null; end: number }) {
  return (
    <span className="whitespace-nowrap">
      <span className="sr-only">{start == null ? formatPercent(end) : `${formatPercent(start)} to ${formatPercent(end)}`}</span>
      <span aria-hidden="true" className="select-none">
        {start == null ? null : <>{Math.round(start)}<ArrowRight className="mx-0.5 inline h-[0.7em] w-[0.7em] align-baseline text-fg-tertiary" /></>}
        {Math.round(end)}
        <span className="ml-0.5 text-[0.6em] font-medium text-fg-tertiary">%</span>
      </span>
    </span>
  );
}

/** The trip's headline figures, and what the vehicle reported about the drive. */
export function TripSummaryChips({ trip, loading, vehicleId, canEdit, avgSpeed, topSpeed, durationMin }: TripSummaryChipsProps) {
  useUnitPreferencesVersion();
  const drivers = useVehicleDrivers(vehicleId).data ?? [];
  // Why a chip shows a dash, for its popup.
  const missing = (reason: string): SensorChipInfo => ({
    value: '—',
    reasons: [trip ? reason : loading ? 'Still loading.' : "This trip hasn't loaded."],
  });

  const socEnd = trip?.soc_end ?? null;
  // The plan's own count covers the whole trip only when it was there from the start.
  const planKwh = trip?.plan && plannedFromStart(trip.plan, trip.started_at) ? trip.plan.used_kwh : null;
  const usedKwh = trip?.energy_used_kwh ?? (planKwh != null && planKwh > 0 ? planKwh : null);
  const plan = trip ? planNotes(trip, { battery: socEnd != null, energy: usedKwh != null }) : {};
  const showDriver = trip != null && (hasDriver(trip) || (canEdit && drivers.length > 0));
  const showTemp = trip != null && hasBatteryTemp(trip);

  // Rows come out even. When they wouldn't, energy moves into the battery chip,
  // unless either of them has a difference from the plan to show.
  const count = 4 + [showDriver, socEnd != null, usedKwh != null, showTemp].filter(Boolean).length;
  const foldEnergy = count % 2 === 1 && socEnd != null && usedKwh != null && !plan.energy && !plan.battery?.mark.text;
  const chips = foldEnergy ? count - 1 : count;

  return (
    <ChipRow twoOnPhones layout="even" perRow={chips === 5 ? 5 : chips === 6 ? 3 : 4}>
      <SensorChipSummary
        evenRow
        title="Distance"
        value={trip ? formatMiles(trip.distance_mi) : '—'}
        icon="lucide:map-pin"
        dataAccent="series-03"
        valueColor="data"
        info={trip ? null : missing('')}
        {...noted(plan.distance)}
      />
      <SensorChipSummary
        evenRow
        title="Avg. Effic."
        value={trip?.efficiency_wh_mi != null ? `${formatEfficiencyValue(trip.efficiency_wh_mi)} ${getEfficiencyUnitLabel()}` : '—'}
        icon="lucide:gauge"
        dataAccent="series-04"
        valueColor="data"
        valueBadge={trip?.trailer_connected ? (
          <span className="inline-flex items-center text-xs text-fg-tertiary">
            <Caravan className="h-3.5 w-3.5 @min-[12rem]/chip:hidden" aria-hidden="true" />
            <span className="sr-only self-baseline @min-[12rem]/chip:not-sr-only">With trailer</span>
          </span>
        ) : null}
        info={trip?.efficiency_wh_mi == null
          ? missing("This trip doesn't have an efficiency figure.")
          : trip.trailer_connected ? { meaning: 'A trailer was connected, so this trip is left out of your average efficiency.' } : null}
      />
      <SensorChipSummary
        evenRow
        title="Avg. Speed"
        value={avgSpeed != null ? formatMph(avgSpeed) : '—'}
        icon="lucide:car"
        // The unit is beside the average already.
        valueBadge={topSpeed != null ? quiet(`Max ${formatMph(topSpeed).split(' ')[0]}`) : null}
        info={avgSpeed == null ? missing('This trip has no recorded duration to work out a speed from.') : null}
      />
      <SensorChipSummary
        evenRow
        title="Duration"
        value={durationMin !== undefined ? formatDuration(durationMin) : '—'}
        icon="lucide:clock-3"
        info={durationMin === undefined ? missing('This trip has no recorded duration.') : null}
      />
      {trip && showDriver ? (
        <TripDriverChip trip={trip} vehicleId={vehicleId} drivers={drivers} canEdit={canEdit} />
      ) : null}
      {trip && socEnd != null ? (
        <SensorChipSummary
          evenRow
          title="Battery"
          value={<SocChange start={trip.soc_start} end={socEnd} />}
          icon="lucide:battery"
          dataAccent="series-05"
          valueColor="data"
          {...noted(plan.battery)}
          {...(foldEnergy ? { valueBadge: <FoldedEnergy kwh={usedKwh} />, info: foldedEnergyInfo(usedKwh, plan.battery) } : {})}
        />
      ) : null}
      {usedKwh != null && !foldEnergy ? (
        <SensorChipSummary
          evenRow
          title="Energy Used"
          value={formatKwh(usedKwh)}
          icon="lucide:bolt"
          dataAccent="series-01"
          valueColor="data"
          {...noted(plan.energy)}
        />
      ) : null}
      {trip && showTemp ? <TripBatteryTempChip trip={trip} /> : null}
    </ChipRow>
  );
}
