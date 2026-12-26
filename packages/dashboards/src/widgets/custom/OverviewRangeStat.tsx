import React, { useState } from 'react';
import { useOverviewRangeSummary } from '@riviamigo/hooks';
import type { InstalledSoftwareVersion, OverviewRangeSummary } from '@riviamigo/types';
import { formatAppDate } from '@riviamigo/ui/lib/dateTime';
import { formatDriveMode } from '@riviamigo/ui/lib/driveMode';
import { shortGitHash } from '@riviamigo/ui/lib/ota';
import {
  formatAltitude,
  formatDuration,
  formatMiles,
  formatMph,
  formatPercent,
  formatTemp,
} from '@riviamigo/ui/lib/utils';
import { StatInfo } from '../sensor/StatInfo';
import { RangeBlock, SummaryBox, SummaryRow } from '../sensor/rangeSummaryParts';

/** The page's date range, for the rows whose popup summarizes it. */
export interface OverviewRange {
  vehicleId: string;
  from: string | null;
  to: string | null;
  /** The range's name, such as "Last 30 days". */
  label: string;
}

type Section = (summary: OverviewRangeSummary, label: string) => React.ReactNode;

function noData(label: string, text: string) {
  return <RangeBlock label={label}>{text}</RangeBlock>;
}

function share(pct: number) {
  return pct > 0 && pct < 1 ? '<1%' : formatPercent(pct, 0);
}

function DriveModeTable({ modes }: { modes: OverviewRangeSummary['drive_modes'] }) {
  return (
    <table className="w-full border-collapse text-[11px] leading-4">
      <thead>
        <tr className="text-left text-fg-tertiary">
          <th scope="col" className="pb-1 font-medium">Mode</th>
          {['Distance', 'Time', 'Share'].map((heading) => (
            <th key={heading} scope="col" className="pb-1 pl-2 text-right font-medium">{heading}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {modes.map((mode) => (
          <tr key={mode.drive_mode}>
            <th scope="row" className="py-0.5 text-left font-normal text-fg-secondary">{formatDriveMode(mode.drive_mode)}</th>
            {[formatMiles(mode.distance_miles), formatDuration(mode.duration_seconds / 60), share(mode.distance_pct)].map((cell, index) => (
              <td key={index} className="whitespace-nowrap py-0.5 pl-2 text-right font-mono tabular-nums text-fg">{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Rivian reports when a version was installed, except for the oldest one on record. */
function installedText(software: InstalledSoftwareVersion) {
  if (!software.installed_at) return 'Install date not recorded';
  return `${software.first_recorded ? 'First seen' : 'Installed'} ${formatAppDate(software.installed_at)}`;
}

function softwareRows(current: InstalledSoftwareVersion | null, others: InstalledSoftwareVersion[]) {
  const versions = [current, ...others].flatMap((software) => software?.version ?? []);
  return others.map((software) => {
    // Two builds can share a version number; without a word it reads as a mistake.
    const repeated = versions.filter((version) => version === software.version).length > 1;
    const hash = shortGitHash(software.git_hash);
    const build = software.version === current?.version ? 'earlier build' : 'build';
    return (
      // The date goes under the version: side by side, one of them breaks on a phone.
      <span key={`${software.version}-${software.git_hash ?? ''}-${software.installed_at ?? ''}`} className="block [overflow-wrap:anywhere]">
        <span className="block font-mono tabular-nums text-fg">
          {repeated ? `${software.version} (${build}${hash ? ` ${hash}` : ''})` : software.version}
        </span>
        <span className="block text-[11px] leading-4 text-fg-tertiary">{installedText(software)}</span>
      </span>
    );
  });
}

/** The five default rows. A row swapped in by editing the dashboard has no summary. */
const SECTIONS: Readonly<Record<string, Section>> = {
  driver_mode: ({ drive_modes }, label) => (drive_modes.length === 0
    ? noData(label, 'No trips in this range.')
    : (
      <RangeBlock label={label} note="Each trip counts whole, as its most-used mode. Time includes stops.">
        <DriveModeTable modes={drive_modes} />
      </RangeBlock>
    )),
  altitude: ({ altitude }, label) => (!altitude
    ? noData(label, 'No altitude readings in this range.')
    : (
      <RangeBlock label={label}>
        <SummaryRow label="Lowest" value={formatAltitude(altitude.lowest_m)} />
        <SummaryRow label="Highest" value={formatAltitude(altitude.highest_m)} />
      </RangeBlock>
    )),
  cabin_temp: ({ cabin }, label) => (!cabin
    ? noData(label, 'No cabin temperature readings in this range.')
    : (
      <RangeBlock label={label} note="Covers only the time the vehicle was awake and reporting.">
        <SummaryRow label="Lowest" value={formatTemp(cabin.lowest_c)} />
        <SummaryRow label="Highest" value={formatTemp(cabin.highest_c)} />
        <SummaryRow label="Average" value={formatTemp(cabin.average_c)} />
      </RangeBlock>
    )),
  speed: ({ speed }, label) => (!speed
    ? noData(label, 'No driving speed for this range.')
    : (
      <RangeBlock label={label} note="Average is distance over trip time, stops included.">
        <SummaryRow label="Top speed" value={speed.top_mph === null ? 'Not recorded' : formatMph(speed.top_mph)} />
        <SummaryRow label="Average driving speed" value={speed.average_mph === null ? 'Not recorded' : formatMph(speed.average_mph)} />
      </RangeBlock>
    )),
  software: ({ software: { current, others } }, label) => (
    <>
      {current ? (
        <SummaryBox>
          <SummaryRow label="Current version" value={current.version} sub={installedText(current)} />
        </SummaryBox>
      ) : null}
      <RangeBlock label={label}>
        {others.length > 0 ? (
          <>
            <span className="text-fg-tertiary">Other versions</span>
            {softwareRows(current, others)}
          </>
        ) : current ? 'No other version was installed in this range.' : 'No software version has been recorded.'}
      </RangeBlock>
    </>
  ),
};

export function hasRangeSummary(statId: string) {
  return Object.hasOwn(SECTIONS, statId);
}

/**
 * A stat row whose popup also says what happened over the page's date range.
 * Nothing is requested until a popup opens, and the rows share one request.
 */
export function OverviewRangeStat({
  statId,
  range,
  ...row
}: Omit<React.ComponentProps<typeof StatInfo>, 'details' | 'onOpenChange'> & { statId: string; range: OverviewRange }) {
  const [open, setOpen] = useState(false);
  const { data, isError } = useOverviewRangeSummary(range.vehicleId, range.from, range.to, open);
  const section = SECTIONS[statId]!;
  return (
    <StatInfo
      {...row}
      onOpenChange={setOpen}
      details={{
        detail: data ? section(data, range.label) : (
          <RangeBlock label={range.label}>
            {isError
              ? "The summary couldn't be loaded. Close this and open it again to retry."
              : 'Loading the summary…'}
          </RangeBlock>
        ),
      }}
    />
  );
}
