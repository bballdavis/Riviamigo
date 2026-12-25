import React, { useState } from 'react';
import { useChargingSummaryDetails } from '@riviamigo/hooks';
import type { ChargingSummaryDetails, SummarySession, SummarySessionEnergy } from '@riviamigo/types';
import type { InfoCardContent } from '@riviamigo/ui/primitives';
import { formatAppDate } from '@riviamigo/ui/lib/dateTime';
import { formatKwh, formatNumber, formatPercent } from '@riviamigo/ui/lib/utils';
import type { WidgetCtx } from '../../registry';
import { RangeBlock, SummaryBox, SummaryRow, rangeLabelOf } from '../sensor/rangeSummaryParts';

/** The charging cards whose popup says where the number came from. */
export type ChargingCardKind = 'limit' | 'efficiency' | 'rate' | 'average';

const MEANING: Record<ChargingCardKind, string> = {
  limit: "This comes from past charging sessions, not from the vehicle's setting now.",
  efficiency: 'Energy into the battery ÷ energy delivered, over the sessions where Rivian reported both.',
  rate: 'The fastest charge rate of any session in this range.',
  average: 'Total energy ÷ the number of charging sessions in this range.',
};

const location = (session: SummarySession) => session.location_name ?? 'Unknown location';
const when = (session: SummarySession) => formatAppDate(session.started_at);

function SessionEnergyRow({ label, item }: { label: string; item: SummarySessionEnergy }) {
  return <SummaryRow label={label} value={formatKwh(item.energy_kwh)} sub={`${location(item.session)}, ${when(item.session)}`} />;
}

interface Body {
  /** What the range holds. Null when it holds nothing for this card. */
  rows: React.ReactNode;
  /** Said when `rows` is null and the card gives no reason of its own. */
  empty: string;
  note?: string | undefined;
}

function bodyOf(kind: ChargingCardKind, details: ChargingSummaryDetails): Body {
  if (kind === 'limit') {
    const limit = details.max_charge_limit;
    return {
      empty: 'No session in this range recorded a charge limit.',
      rows: limit ? (
        <span>
          The highest charge limit used in this range: {formatPercent(limit.limit_pct)}, on {when(limit.session)},{' '}
          {limit.session.location_name ? `at ${limit.session.location_name}` : 'at an unknown location'}.
        </span>
      ) : null,
    };
  }
  if (kind === 'efficiency') {
    const efficiency = details.charge_efficiency;
    return {
      empty: 'No session in this range has both the energy delivered and the energy into the battery.',
      rows: efficiency ? (
        <>
          <SummaryRow label="Energy delivered" value={formatKwh(efficiency.delivered_kwh)} />
          <SummaryRow label="Into the battery" value={formatKwh(efficiency.into_battery_kwh)} />
          <SummaryRow label="Difference" value={formatKwh(efficiency.difference_kwh)} />
        </>
      ) : null,
      note: efficiency
        ? `From ${efficiency.session_count} ${efficiency.session_count === 1 ? 'session' : 'sessions'} with both figures.`
        : undefined,
    };
  }
  if (kind === 'rate') {
    const rate = details.max_charge_rate;
    return {
      empty: 'No session in this range recorded a charge rate.',
      rows: rate ? (
        <>
          <SummaryRow label="Rate" value={`${formatNumber(rate.rate_kw, 1)} kW`} />
          <SummaryRow label="AC or DC" value={rate.current_type?.toUpperCase() ?? 'Not recorded'} />
          <SummaryRow label="Session" value={location(rate.session)} sub={when(rate.session)} />
        </>
      ) : null,
    };
  }
  const { session_count: count, energy_session_count: counted, smallest, largest } = details.sessions;
  const missing = count - counted;
  return {
    empty: 'There are no charging sessions in this range.',
    rows: count > 0 ? (
      <>
        <SummaryRow label="Sessions" value={formatNumber(count, 0)} />
        {smallest ? <SessionEnergyRow label="Smallest" item={smallest} /> : null}
        {largest ? <SessionEnergyRow label="Largest" item={largest} /> : null}
      </>
    ) : null,
    note: missing > 0
      ? `${missing} of ${count} sessions had no energy recorded. The average counts ${missing === 1 ? 'it' : 'them'} as 0 kWh.`
      : undefined,
  };
}

export interface ChargingCardDetails {
  meaning: string;
  detail: InfoCardContent['detail'];
}

/**
 * Loads what is behind a charging card once its popup opens. The cards share
 * one request, and nothing is fetched while their popups are closed.
 */
export function ChargingDetails({
  kind,
  ctx,
  hasReason,
  children,
}: {
  kind: ChargingCardKind;
  ctx: Pick<WidgetCtx, 'vehicleId' | 'from' | 'to' | 'timeframe'>;
  /** The card already says why it has no value, so an empty range is not said twice. */
  hasReason: boolean;
  children: (details: ChargingCardDetails, onOpenChange: (open: boolean) => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { data, isError } = useChargingSummaryDetails(ctx.vehicleId, ctx.from, ctx.to, open);
  const label = rangeLabelOf(ctx);
  const body = data ? bodyOf(kind, data) : null;

  let range: React.ReactNode = null;
  if (body) {
    if (body.rows) range = <RangeBlock label={label} note={body.note}>{body.rows}</RangeBlock>;
    else if (!hasReason) range = <RangeBlock label={label}>{body.empty}</RangeBlock>;
  } else if (isError) {
    range = <RangeBlock label={label}>The details couldn&apos;t be loaded. Close this and open it again to retry.</RangeBlock>;
  } else if (!hasReason) {
    range = <RangeBlock label={label}>Loading the details…</RangeBlock>;
  }

  const current = data?.current_charge_limit;
  return children({
    meaning: MEANING[kind],
    detail: (
      <>
        {range}
        {kind === 'limit' && data ? (
          <SummaryBox>
            <span>
              {current ? `Your current limit is ${formatPercent(current.limit_pct)}.` : "Your current limit hasn't been recorded."}
            </span>
          </SummaryBox>
        ) : null}
      </>
    ),
  }, setOpen);
}
