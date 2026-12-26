import React from 'react';
import { useDrivingCost } from '@riviamigo/hooks';
import { costOfRange, costOfTrips, type CostSummary } from '@riviamigo/ui/lib/costPerMile';
import { distanceUnitWord, formatCostPerMile, formatCurrency, formatKwh, formatMiles } from '@riviamigo/ui/lib/utils';
import type { TripRow } from '@riviamigo/ui/tables';
import type { WidgetCtx } from '../../registry';
import { distanceDrivenLabel } from '../../charts/unitAwareTitle';
import { loadReason, type LoadState } from './missingValueReasons';
import { SummaryBox, SummaryRow } from './rangeSummaryParts';
import type { SensorChipInfo } from './SensorChipCard';

/** The Cost per Mile card's figures, for the range or for the trips selected on the page. */
export interface CostPerMileCard {
  summary: CostSummary | null;
  /** False when parked energy was left out, for a tag filter or a trip selection. */
  parkedIncluded: boolean;
  loaded: boolean;
  refreshing: boolean;
}

export type CostPerMileCardOf = (selectedTrips: readonly TripRow[]) => CostPerMileCard;

/** Loads what the card needs, so only that card asks for it. */
export function CostPerMileData({ ctx, children }: { ctx: WidgetCtx; children: (cardOf: CostPerMileCardOf) => React.ReactNode }) {
  const { data, isFetching } = useDrivingCost(ctx.vehicleId, ctx.from, ctx.to, ctx.tripTagFilter);
  const range = React.useMemo(() => (data ? costOfRange(data) : null), [data]);
  return children((selectedTrips) => ({
    summary: range && selectedTrips.length > 0 ? costOfTrips(selectedTrips, range) : range,
    parkedIncluded: selectedTrips.length === 0 && data?.parked_included === true,
    loaded: data !== undefined,
    refreshing: isFetching,
  }));
}

function missingReason(summary: CostSummary, selected: boolean, tagFiltered: boolean): string | null {
  if (summary.drivePerMile != null) return null;
  if (summary.miles <= 0) {
    if (selected) return 'None of the trips you selected has a usable energy reading.';
    return `There are no trips with a usable energy reading in this period${tagFiltered ? ' that match the tag filter' : ''}.`;
  }
  return 'No charge in this period or before it has a recorded cost, so there is no price to use.';
}

export function costPerMileInfo({ card, load, selectedTrips, tagFiltered }: {
  card: CostPerMileCard;
  load: LoadState;
  selectedTrips: number;
  tagFiltered: boolean;
}): Omit<SensorChipInfo, 'value'> {
  const { summary, parkedIncluded } = card;
  const unit = distanceUnitWord();
  const reason = summary ? missingReason(summary, selectedTrips > 0, tagFiltered) : loadReason(load);
  const notes = [
    summary?.earlierPrice && summary.drivePerMile != null ? 'No charge in this period has both a cost and an energy reading, so this uses the last one before it.' : null,
    summary && !parkedIncluded
      ? `Parked energy belongs to no trip, so it is left out while ${selectedTrips > 0 ? 'trips are selected' : 'a tag filter is on'}.`
      : null,
  ].filter((note): note is string => note !== null);
  return {
    meaning: `Energy used driving × average price paid ÷ ${unit === 'km' ? 'kilometers' : 'miles'} driven${selectedTrips > 0 ? ', for the trips you selected' : ''}.`,
    detail: summary && summary.miles > 0 ? (
      <SummaryBox>
        <SummaryRow label={distanceDrivenLabel()} value={formatMiles(summary.miles)} />
        <SummaryRow label="Energy used driving" value={formatKwh(summary.driveKwh)} />
        <SummaryRow label="Average price paid" value={summary.pricePerKwh == null ? '-' : `${formatCurrency(summary.pricePerKwh)} per kWh`} />
        {parkedIncluded ? (
          <SummaryRow label="Including energy used while parked" value={formatCostPerMile(summary.totalPerMile)} />
        ) : null}
      </SummaryBox>
    ) : null,
    ...(reason ? { reasons: [reason] } : {}),
    ...(notes.length > 0 ? { notes } : {}),
    caveat: 'Trips with no usable energy reading are left out of both the energy and the distance.',
  };
}
