import React from 'react';
import { Gauge } from 'lucide-react';
import type { VehicleHealth } from '@riviamigo/types';
import { Badge, InfoMark, InfoPopup, type BadgeProps } from '@riviamigo/ui/primitives';
import { formatAppDate } from '@riviamigo/ui/lib/dateTime';
import { formatEfficiencyFromWhPerKm } from '@riviamigo/ui/lib/utils';
import { HealthInfoCard, type HealthInfo } from './HealthInfoCard';

/** An explanation for a line or cell, which brings the title, the icon, and, unless one is given, the value. */
type LineInfo = Omit<HealthInfo, 'title' | 'icon'>;

/** One labelled reading with its icon. With `info`, the whole line opens an explanation. */
export function HealthLine({
  icon,
  label,
  value,
  detail,
  info,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  detail?: React.ReactNode;
  info?: LineInfo | null | undefined;
}) {
  return (
    <InfoPopup
      label={label}
      content={info ? <HealthInfoCard info={{ value, ...info, title: label, icon }} /> : null}
      className="grid w-full min-w-0 grid-cols-[2.125rem_minmax(0,1fr)] items-start gap-x-2"
    >
      <div className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg border border-border bg-bg-elevated text-accent">
        {icon}
      </div>
      <div className="grid h-[34px] min-w-0 grid-rows-[14px_20px]">
        <div className="relative -top-px flex min-w-0 items-center gap-1 text-[13px] font-semibold uppercase leading-[14px] tracking-wider text-fg-tertiary">
          <p className="min-w-0 truncate">{label}</p>
          <InfoMark />
        </div>
        <p className="self-end truncate font-mono text-[15px] leading-5 text-fg">{value}</p>
      </div>
      {detail ? <p className="col-start-2 mt-1 text-[11px] leading-3 text-fg-tertiary">{detail}</p> : null}
    </InfoPopup>
  );
}

export function ConnectivityMetric({
  icon,
  iconLabel,
  label,
  value,
  valueVariant,
  detail,
  info,
}: {
  icon: React.ReactNode;
  iconLabel?: string;
  label: string;
  value: string;
  valueVariant?: BadgeProps['variant'];
  detail?: string | undefined;
  info?: LineInfo | null | undefined;
}) {
  return (
    <InfoPopup
      label={label}
      content={info ? <HealthInfoCard info={{ value, ...info, title: label, icon }} /> : null}
      className="min-w-0 rounded-lg border border-border bg-bg-elevated/45 p-1.5"
    >
      <div className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-bg-elevated text-accent">
        {iconLabel ? <span role="img" aria-label={iconLabel}>{icon}</span> : icon}
      </div>
      <div className="mt-1.5 flex min-w-0 items-center gap-1 text-[10px] font-semibold uppercase tracking-normal sm:tracking-wider text-fg-tertiary">
        <p className="min-w-0 truncate">{label}</p>
        <InfoMark />
      </div>
      {valueVariant ? (
        <Badge variant={valueVariant} size="sm" className="mt-0.5 max-w-full truncate">
          {value}
        </Badge>
      ) : (
        <p className="mt-0.5 truncate font-mono text-[12px] text-fg">{value}</p>
      )}
      {detail ? <p className="mt-0.5 truncate text-[10px] text-fg-secondary">{detail}</p> : null}
    </InfoPopup>
  );
}

export function EfficiencyEstimateLine({
  efficiency,
}: {
  efficiency: VehicleHealth['extended_telemetry']['efficiency'] | undefined;
}) {
  const learned = efficiency?.learned_wh_per_km;
  const reference = efficiency?.reference_wh_per_km;
  const referenceValue = reference == null ? null : formatEfficiencyFromWhPerKm(reference);
  const referenceText = referenceValue ? `Rivian reference: ${referenceValue}` : null;
  // The learned value comes from the newest frame that carried one, which can
  // be older than the newest frame. Say when, so an old value isn't read as current.
  const learnedAt = efficiency?.learned_source_at;
  const learnedIsOlder =
    learned != null && learnedAt != null && efficiency != null && Date.parse(learnedAt) < Date.parse(efficiency.source_at);
  const learnedDate = learnedIsOlder ? formatAppDate(learnedAt) : null;
  const reasons = learned == null
    ? [referenceValue
        ? "Rivian hasn't sent a learned efficiency yet."
        : "Rivian hasn't sent a learned or reference efficiency yet."]
    : learnedDate
      ? [`Last sent ${learnedDate}; Rivian's newer updates haven't included one.`]
      : [];

  return (
    <HealthLine
      icon={<Gauge className="h-4 w-4" />}
      label="Est. Efficiency"
      value={learned != null ? formatEfficiencyFromWhPerKm(learned) : 'Not reported yet'}
      detail={learnedDate ? `Last sent ${learnedDate}` : (referenceText ?? undefined)}
      info={{
        meaning: "Rivian's learned efficiency, estimated from this vehicle's driving.",
        facts: referenceValue || learned != null ? [{ label: 'Rivian reference', value: referenceValue ?? 'Not sent' }] : [],
        reasons,
      }}
    />
  );
}
