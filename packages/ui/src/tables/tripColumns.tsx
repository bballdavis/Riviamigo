import * as React from 'react';
import { createColumnHelper, type ColumnDef } from '@tanstack/react-table';
import { Caravan, Tag } from 'lucide-react';
import { FaInfo } from 'react-icons/fa6';
import { LuTags } from 'react-icons/lu';
import { PiArrowFatLinesRight } from 'react-icons/pi';
import { Badge } from '../primitives/Badge';
import { Tooltip } from '../primitives/Tooltip';
import {
  formatMiles,
  formatDuration,
  formatPercent,
  formatEfficiencyValue,
  formatMph,
  formatTemp,
  getEfficiencyDisplay,
  getEfficiencyUnitLabel,
  whPerMileToMiPerKwh,
} from '../lib/utils';
import { formatDriveMode, getDriveModeBadgeClass } from '../lib/driveMode';
import { resolveTripLocation } from '../lib/tripPresentation';
import { formatAppDateTime } from '../lib/dateTime';
import type { Place, TripTag } from '@riviamigo/types';
import { withCatalog } from './columnModel';

export interface TripRow {
  id: string;
  started_at: string;
  ended_at: string | null;
  distance_mi: number;
  duration_min: number;
  energy_used_kwh: number | null;
  efficiency_wh_mi: number | null;
  max_speed_mph?: number | null;
  soc_start: number | null;
  soc_end: number | null;
  drive_mode?: string | null;
  driver_name?: string | null;
  trailer_connected?: boolean | null;
  pack_temp_avg_c?: number | null;
  start_lat?: number | null;
  start_lng?: number | null;
  end_lat?: number | null;
  end_lng?: number | null;
  // Reverse-geocoded labels returned by the API
  start_address?: string | null;
  end_address?: string | null;
  start_place?: string | null;
  end_place?: string | null;
  tags?: TripTag[];
}

const col = createColumnHelper<TripRow>();

interface CreateTripColumnsOptions {
  onInfoClick?: (tripId: string) => void;
  includeTags?: boolean;
}

export function createTripColumns(places: Place[] = [], options: CreateTripColumnsOptions = {}) {
  const includeTags = options.includeTags ?? true;
  const columns: ColumnDef<TripRow, any>[] = [
    col.accessor('started_at', {
      header: () => <span>Date</span>,
      meta: {
        headerClassName: 'w-[10.75rem]',
        cellClassName: 'w-[10.75rem]',
      },
      cell: (info) => (
        <span className="font-medium text-fg whitespace-nowrap">
          {formatAppDateTime(info.getValue())}
        </span>
      ),
    }),
    locationColumn('start', 'Start', places),
    locationColumn('end', 'Destination', places),
    col.accessor('duration_min', {
      header: 'Duration',
      meta: {
        headerClassName: 'w-[5.75rem] px-1',
        cellClassName: 'w-[5.75rem] whitespace-nowrap text-center',
        headerContentClassName: 'w-full justify-center',
      },
      cell: (info) => formatDuration(info.getValue()),
    }),
    col.accessor('distance_mi', {
      header: 'Distance',
      meta: {
        headerClassName: 'w-[5.5rem] px-1',
        cellClassName: 'w-[5.5rem] whitespace-nowrap text-center',
        headerContentClassName: 'w-full justify-center',
      },
      cell: (info) => (
        <span className="font-mono text-fg">{formatMiles(info.getValue())}</span>
      ),
    }),
    speedColumn('avg_speed_mph', 'Avg. Speed', 'w-[8.25rem]', tripAverageSpeedMph),
    speedColumn('max_speed_mph', 'Top Speed', 'w-[7.75rem]', (trip) => recordedSpeed(trip.max_speed_mph)),
    col.accessor('soc_start', {
      id: 'soc_range',
      header: 'SoC',
      meta: {
        headerClassName: 'w-[5.25rem]',
        cellClassName: 'w-[5.25rem] whitespace-nowrap text-center',
        headerContentClassName: 'w-full justify-center',
      },
      cell: (info) => {
        const row = info.row.original;
        if (row.soc_start === null || row.soc_end === null) return <span className="text-fg-tertiary">-</span>;
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-mono text-fg">
            {formatPercent(row.soc_start)}
            <PiArrowFatLinesRight className="h-3.5 w-3.5 text-fg-tertiary" />
            {formatPercent(row.soc_end)}
          </span>
        );
      },
    }),
    col.accessor('efficiency_wh_mi', {
      header: () => <span className="whitespace-nowrap">Avg. Eff.</span>,
      meta: {
        // Distance per energy runs the other way from the stored Wh/mi.
        sortValue: ({ efficiency_wh_mi: value }: TripRow) =>
          getEfficiencyDisplay() === 'distance_per_energy' ? whPerMileToMiPerKwh(value) : value,
        headerClassName: 'w-[7.75rem]',
        cellClassName: 'w-[7.75rem] whitespace-nowrap text-center',
        headerContentClassName: 'w-full justify-center',
      },
      cell: (info) => {
        const v = info.getValue();
        return v !== null ? (
          <span className="inline-flex items-baseline justify-center gap-1 whitespace-nowrap font-mono text-fg">
            <span>{formatEfficiencyValue(v)}</span>
            <span className="text-[11px] font-normal text-fg-tertiary">{getEfficiencyUnitLabel()}</span>
          </span>
        ) : (
          <span className="text-fg-tertiary">-</span>
        );
      },
    }),
    col.accessor('drive_mode', {
      header: 'Mode',
      meta: {
        headerClassName: 'w-[6.5rem]',
        cellClassName: 'w-[6.5rem] text-center',
        headerContentClassName: 'w-full justify-center',
      },
      cell: (info) => {
        const mode = info.getValue();
        const trailer = info.row.original.trailer_connected === true;
        if (!mode && !trailer) return <span className="text-fg-tertiary">-</span>;
        return (
          <span className="mx-auto flex max-w-[6.5rem] items-center justify-center gap-1">
            {mode ? (
              <Badge size="sm" className={`min-w-0 truncate ${getDriveModeBadgeClass(mode)}`} title={formatDriveMode(mode)}>
                {formatDriveMode(mode)}
              </Badge>
            ) : null}
            {trailer ? <TrailerMark /> : null}
          </span>
        );
      },
    }),
    col.accessor('driver_name', {
      header: 'Driver',
      meta: {
        headerClassName: 'w-[7rem]',
        cellClassName: 'w-[7rem]',
      },
      cell: (info) => {
        const name = info.getValue();
        return name
          ? <span className="block truncate text-fg" title={name}>{name}</span>
          : <span className="text-fg-tertiary">-</span>;
      },
    }),
    col.accessor('pack_temp_avg_c', {
      header: 'Battery Temp.',
      meta: {
        headerClassName: 'w-[7rem]',
        cellClassName: 'w-[7rem] whitespace-nowrap text-center',
        headerContentClassName: 'w-full justify-center',
      },
      cell: (info) => {
        const value = info.getValue();
        return value == null
          ? <span className="text-fg-tertiary">-</span>
          : <span className="font-mono text-fg">{formatTemp(value)}</span>;
      },
    }),
  ];

  if (includeTags) {
    columns.push(
      col.accessor('tags', {
        header: 'Tags',
        meta: {
          headerClassName: 'w-[3.25rem] text-center',
          cellClassName: 'w-[3.25rem] text-center',
          headerContentClassName: 'w-full justify-center',
        },
        cell: (info) => {
          const tags: TripTag[] = info.getValue() ?? [];
          if (tags.length === 0) return <span className="text-fg-tertiary">—</span>;
          return (
            <Tooltip
              align="end"
              content={(
                <div className="space-y-2">
                  <p className="font-medium text-fg">Trip tags</p>
                  <div className="flex flex-wrap gap-1">
                    {tags.map((tag) => <TripTagBadge key={tag.id} tag={tag} />)}
                  </div>
                </div>
              )}
              contentClassName="w-64"
            >
              <button
                type="button"
                aria-label={`Show ${tags.length} tag${tags.length === 1 ? '' : 's'} for trip`}
                onClick={(event) => event.stopPropagation()}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-bg-surface p-1 text-fg-tertiary transition-colors hover:border-border-strong hover:text-fg"
              >
                <LuTags className="h-4 w-4" />
              </button>
            </Tooltip>
          );
        },
      }),
    );
  }

  if (options.onInfoClick) {
    columns.push(
      col.display({
        id: 'details',
        header: '',
        meta: {
          headerClassName: 'w-[3.25rem] text-center',
          cellClassName: 'w-[3.25rem] text-center',
          headerContentClassName: 'w-full justify-center',
        },
        cell: (info) => (
          <div className="ml-auto mr-1 h-7 w-7">
            <button
              type="button"
              aria-label="Open trip details"
              title="Open trip details"
              onClick={(event) => {
                event.stopPropagation();
                options.onInfoClick?.(info.row.original.id);
              }}
              className="inline-flex h-full w-full items-center justify-center rounded-md border border-border bg-bg-surface p-1 text-fg-tertiary transition-colors hover:border-border-strong hover:text-fg"
            >
              <FaInfo className="h-full w-full" />
            </button>
          </div>
        ),
      }),
    );
  }

  return withCatalog('trips', columns);
}

/** Marks a trip driven with a trailer. */
export function TrailerMark() {
  return (
    <span role="img" aria-label="Trailer connected" title="Trailer connected" className="inline-flex shrink-0 text-fg-secondary">
      <Caravan className="h-4 w-4" aria-hidden="true" />
    </span>
  );
}

export function TripTagBadge({ tag }: { tag: Pick<TripTag, 'name' | 'color_token'> }) {
  const variant = tag.color_token === 'neutral' ? 'default' : tag.color_token;
  const name = formatTripTagName(tag.name);
  return (
    <Badge size="sm" variant={variant} className="max-w-[8rem] truncate" title={name}>
      <Tag className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="truncate">{name}</span>
    </Badge>
  );
}

export function formatTripTagName(value: string) {
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized ? `${normalized.charAt(0).toLocaleUpperCase()}${normalized.slice(1)}` : normalized;
}

export const tripColumns = createTripColumns();

/** A speed of zero means none was recorded. */
function recordedSpeed(value: number | null | undefined) {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

/** Distance over duration, as on the trip's own page. */
export function tripAverageSpeedMph(trip: Pick<TripRow, 'distance_mi' | 'duration_min'>) {
  return trip.duration_min > 0 ? recordedSpeed(trip.distance_mi / (trip.duration_min / 60)) : null;
}

function speedColumn(id: string, header: string, width: string, speed: (trip: TripRow) => number | null) {
  return col.accessor(speed, {
    id,
    header,
    meta: {
      headerClassName: width,
      cellClassName: `${width} whitespace-nowrap text-center`,
      headerContentClassName: 'w-full justify-center',
    },
    cell: (info) => {
      const value = info.getValue();
      return value === null
        ? <span className="text-fg-tertiary">—</span>
        : <span className="font-mono text-fg">{formatMph(value)}</span>;
    },
  });
}

function locationColumn(kind: 'start' | 'end', header: string, places: Place[]) {
  return col.accessor(kind === 'start' ? 'started_at' : 'ended_at', {
    id: kind,
    header,
    meta: {
      // Start/Destination are the flexible columns and absorb width pressure.
      // The header clips to its column so a squeezed one never paints over
      // its neighbor.
      headerClassName: 'min-w-0 overflow-hidden',
      cellClassName: 'min-w-0',
    },
    cell: (info) => {
      const trip = info.row.original as unknown as Record<string, unknown>;
      const location = resolveTripLocation(trip, kind, places);
      return (
        <span className="block w-full min-w-0 max-w-full truncate font-medium text-fg text-sm" title={location.title}>
          {location.label}
        </span>
      );
    },
  });
}
