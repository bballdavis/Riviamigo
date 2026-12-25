import React from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Eraser, Moon, Plus, Save, Sun, X } from 'lucide-react';
import { LuBadgeInfo } from 'react-icons/lu';
import { PiArrowFatLinesRight } from 'react-icons/pi';
import { api, queryKeys, useAuth, useBasemapConfig, useTrips, useTripMapRoutes, useUpdateTripTagAssignments, useUserPreferences } from '@riviamigo/hooks';
import { useDocumentTheme, useTableFit } from '@riviamigo/ui/hooks';
import { DataTable, createTripColumns, getTableInfo, type TableSort, type TripRow } from '@riviamigo/ui/tables';
import { Badge, Button, SelectPicker, Tooltip } from '@riviamigo/ui/primitives';
import { TripMapChart, type TripMapRoute, type MapStyleMode } from '@riviamigo/ui/charts';
import { formatMiles, formatDuration, formatPercent, formatEfficiency, getEfficiencyDisplay } from '@riviamigo/ui/lib/utils';
import { useUnitPreferencesVersion } from '@riviamigo/ui/lib/useUnitPreferencesVersion';
import type { ListSort, TripSortColumn } from '@riviamigo/types';
import { formatDriveMode, getDriveModeBadgeClass } from '@riviamigo/ui/lib/driveMode';
import { format, parseISO } from 'date-fns';
import { registerWidget } from '../../registry';
import type { WidgetInstance, WidgetCtx } from '../../registry';
import { usePageForSort, useTableView } from '../../tables/useTableView';
import { useMeasuredWidgetHeight } from '../useMeasuredWidgetHeight';
import { deriveCommonTagIds, TripTagBadges, TripTagPicker } from './TripTagPicker';
import { tripPeriodLabel, tripPeriodRange } from './tripPeriodFilter';

// One array: a new one each render would restage the tags, and so render again, for as long as trips load.
const NO_TRIPS: TripRow[] = [];
const TAGS_COLUMN_WIDTH_REM = getTableInfo('trips').columns.find((column) => column.id === 'tags')?.widthRem ?? 0;

/** The API's name for a sort. Efficiency sorts by the figure shown, which depends on Settings > Units. */
function tripListSort(sort: TableSort): ListSort<TripSortColumn> {
  const by = sort.columnId === 'efficiency_wh_mi' && getEfficiencyDisplay() === 'distance_per_energy'
    ? 'efficiency_mi_kwh'
    : sort.columnId as TripSortColumn;
  return { by, direction: sort.desc ? 'desc' : 'asc' };
}

function TripCard({
  trip,
  isSelected,
  onClick,
  onInfoClick,
}: {
  trip: TripRow;
  isSelected: boolean;
  onClick: () => void;
  onInfoClick: () => void;
}) {
  const startLabel = trip.start_place ?? trip.start_address;
  const endLabel   = trip.end_place   ?? trip.end_address;

  return (
    <div
      className={`relative w-full rounded-xl border px-3 py-2.5 transition-colors ${
        isSelected
          ? 'border-accent/50 bg-accent/10 ring-1 ring-inset ring-accent/30'
          : 'border-border bg-bg-elevated/60 hover:bg-bg-elevated'
      }`}
    >
      <button
        type="button"
        onClick={onInfoClick}
        className="absolute right-2 top-2 inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-bg-surface text-fg-tertiary transition-colors hover:border-border-strong hover:text-fg"
        aria-label="Open trip details"
      >
        <LuBadgeInfo className="h-4 w-4" />
      </button>
      <button type="button" onClick={onClick} className="w-full text-left">
      {/* Only this line sits beside the details button, so only it leaves room. */}
      <div className="mb-1.5 flex min-h-6 items-center justify-between gap-2 pr-9">
        <span className="text-xs text-fg-tertiary">
          {format(parseISO(trip.started_at), 'MMM d, h:mm a')}
        </span>
        {trip.drive_mode && (
          <Badge size="sm" className={getDriveModeBadgeClass(trip.drive_mode)}>
            {formatDriveMode(trip.drive_mode)}
          </Badge>
        )}
      </div>
      {(startLabel || endLabel) && (
        <div className="flex min-w-0 items-center gap-1 mb-2 text-sm font-medium text-fg">
          {startLabel && <span className="truncate">{startLabel}</span>}
          {startLabel && endLabel && <PiArrowFatLinesRight className="h-3.5 w-3.5 shrink-0 text-fg-tertiary" />}
          {endLabel && <span className="truncate">{endLabel}</span>}
        </div>
      )}
      {/* The dots go on the smallest phones, so the battery range keeps its place here. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-secondary">
        <span className="font-mono font-medium text-fg">{formatMiles(trip.distance_mi)}</span>
        <span className="text-fg-tertiary max-[359px]:hidden">·</span>
        <span>{formatDuration(trip.duration_min)}</span>
        {trip.efficiency_wh_mi != null && (
          <>
            <span className="text-fg-tertiary max-[359px]:hidden">·</span>
            <span className="font-mono">{formatEfficiency(trip.efficiency_wh_mi)}</span>
          </>
        )}
        {trip.soc_start != null && trip.soc_end != null && (
          <span data-testid="trip-card-soc" className="ml-auto inline-flex items-center gap-0.5 min-[360px]:gap-1 whitespace-nowrap font-mono text-sm font-semibold text-accent">
            {formatPercent(trip.soc_start)}
            <PiArrowFatLinesRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span className="sr-only"> to </span>
            {formatPercent(trip.soc_end)}
          </span>
        )}
      </div>
      <TripTagBadges tags={trip.tags} />
      </button>
    </div>
  );
}
import {
  useTripSelection,
  toggleTripSelection,
  clearTripSelection,
  resetTripSelection,
  registerTripsInStore,
} from './tripSelectionStore';
import {
  resetTripTableState,
  setTripTablePage,
  setTripTablePageSize,
  setTripTableSearch,
  useTripTableState,
} from './tripTableStateStore';

const ROWS_PER_PAGE_OPTIONS = [15, 25, 50, 100] as const;

export function TripsMapWidget({ ctx }: { instance: WidgetInstance; ctx: WidgetCtx }) {
  const navigate = useNavigate();
  const { selectedIds, colorSlots } = useTripSelection();
  const { search } = useTripTableState();
  const isDark = useDocumentTheme();
  const accessToken = useAuth((state) => state.accessToken);
  const mapStyle: MapStyleMode = isDark ? 'dark' : 'light';
  const [mapStyleOverride, setMapStyleOverride] = React.useState<MapStyleMode | null>(null);
  const effectiveMapStyle: MapStyleMode = mapStyleOverride ?? mapStyle;
  const deferredSearch = React.useDeferredValue(search);
  const shown = tripPeriodRange(ctx.tripPeriodSelection, ctx.from, ctx.to);
  const mapQuery = useTripMapRoutes(ctx.vehicleId, shown.from, shown.to, deferredSearch, ctx.tripTagFilter);
  const routes = React.useMemo(
    () => (mapQuery.data?.routes ?? []).map((route) => ({
      id: route.trip_id,
      track: route.coordinates.map(([lng, lat]) => ({ lat, lng })),
      // A selected trip keeps the palette color it was given when selected.
      ...(colorSlots?.[route.trip_id] === undefined ? {} : { colorIndex: colorSlots[route.trip_id] }),
    }) satisfies TripMapRoute),
    [mapQuery.data, colorSlots],
  );
  const routeIds = React.useMemo(() => new Set(routes.map((route) => route.id)), [routes]);
  const { ref, height } = useMeasuredWidgetHeight(360, 180);
  const basemap = useBasemapConfig();
  const userPreferences = useUserPreferences();

  React.useEffect(() => {
    resetTripSelection(`${ctx.vehicleId}::${ctx.from}::${ctx.to}`, { force: true });
    resetTripTableState(`${ctx.vehicleId}::${ctx.from}::${ctx.to}`, { force: true });
  }, [ctx.vehicleId, ctx.from, ctx.to]);

  const selectedRouteIds = React.useMemo(
    () => selectedIds.filter((id) => routeIds.has(id)),
    [selectedIds, routeIds],
  );
  const selectedTripId = selectedRouteIds[0];

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div ref={ref} className="relative min-h-0 flex-1">
        <div className="relative overflow-hidden rounded-lg border border-border bg-bg-surface" style={{ height }}>
          <TripMapChart
            track={[]}
            routes={routes}
            loading={mapQuery.isLoading}
            emptyLabel={mapQuery.isError ? 'Route map unavailable' : undefined}
            selectedRouteIds={selectedRouteIds}
            onRouteClick={toggleTripSelection}
            height={height}
            mapStyle={effectiveMapStyle}
            mapStylePreference={userPreferences.data?.map_style ?? 'follow-theme'}
            className="h-full w-full"
            accessToken={accessToken}
            basemapConfig={basemap.data}
            basemapError={basemap.isError ? 'Map configuration unavailable' : null}
            onBasemapRetry={() => void basemap.refetch()}
          />
          <button
            onClick={() => setMapStyleOverride((s) => (s ?? mapStyle) === 'dark' ? 'light' : 'dark')}
            aria-label={effectiveMapStyle === 'dark' ? 'Switch to light map' : 'Switch to dark map'}
            className="absolute bottom-2 right-2 z-10 flex h-8 w-8 items-center justify-center rounded-lg border border-accent bg-bg-surface text-accent shadow-lg transition-colors hover:bg-bg-elevated"
          >
            {effectiveMapStyle === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {selectedRouteIds.length > 0 ? (
        <div className="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-xs text-fg-secondary">
          {selectedRouteIds.length === 1 ? (
            <button
              type="button"
              className="group flex w-full items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-accent transition-colors hover:bg-accent/15"
              onClick={() => navigate({ to: '/trips/$tripId', params: { tripId: selectedTripId! } })}
            >
              Open trip
              <PiArrowFatLinesRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </button>
          ) : (
            <>
              <span>{selectedRouteIds.length} routes selected.</span>
              <button className="font-medium text-accent hover:underline" onClick={clearTripSelection}>Show all</button>
            </>
          )}
        </div>
      ) : mapQuery.isError ? (
        <div className="shrink-0 rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-fg-secondary">
          Unable to load route map data.
        </div>
      ) : mapQuery.isLoading ? null : routes.length === 0 ? (
        <div className="shrink-0 rounded-lg border border-border bg-bg-elevated px-3 py-2 text-xs text-fg-tertiary">
          {mapQuery.data?.total_trips
            ? 'No GPS route points in this timeframe.'
            : 'No trips in this timeframe.'}
        </div>
      ) : mapQuery.data?.missing_route_count ? (
        <div className="shrink-0 rounded-lg border border-border bg-bg-elevated px-3 py-2 text-xs text-fg-tertiary">
          {mapQuery.data.missing_route_count} trip{mapQuery.data.missing_route_count === 1 ? '' : 's'} have no GPS route.
        </div>
      ) : null}
    </div>
  );
}

export function TripsTableWidget({ instance, ctx }: { instance: WidgetInstance; ctx: WidgetCtx }) {
  const navigate = useNavigate();
  const { page: storedPage, pageSize, search } = useTripTableState();
  const view = useTableView('trips', instance.id);
  const page = usePageForSort(storedPage, setTripTablePage, view.sortId);
  // Cells and the efficiency sort follow the unit choice.
  useUnitPreferencesVersion();
  const deferredSearch = React.useDeferredValue(search);
  const { selectedIds, tripRegistry } = useTripSelection();
  const [batchTagIds, setBatchTagIds] = React.useState<string[]>([]);
  const [pendingBatchAction, setPendingBatchAction] = React.useState<'clear' | 'add' | 'save' | null>(null);
  const periodSelection = ctx.tripPeriodSelection ?? null;
  const periodText = periodSelection ? tripPeriodLabel(periodSelection) : null;
  const shown = tripPeriodRange(periodSelection, ctx.from, ctx.to);
  const tripsQuery = useTrips(view.ready ? ctx.vehicleId : null, shown.from, shown.to, page, pageSize, deferredSearch.trim(), ctx.tripTagFilter, tripListSort(view.sort));
  const { data } = tripsQuery;
  const isLoading = tripsQuery.isLoading || !view.ready;
  const updateAssignments = useUpdateTripTagAssignments(ctx.vehicleId);
  const placesQuery = useQuery({
    queryKey: queryKeys.places.all,
    queryFn: () => api.listPlaces(),
    staleTime: 5 * 60 * 1000,
  });
  const totalPages = data ? Math.ceil(data.total / data.per_page) : 1;
  const trips = (data?.items ?? NO_TRIPS) as TripRow[];
  const hasVisibleTags = trips.some((trip) => (trip.tags?.length ?? 0) > 0);
  // The Tags column takes no room on a page without tags, unless it is all the user kept.
  const includeTags = hasVisibleTags
    || Object.entries(view.columnVisibility).every(([id, visible]) => id === 'tags' || !visible);
  const absentTagsWidth = includeTags ? 0 : TAGS_COLUMN_WIDTH_REM;
  const { ref: layoutRef, showCards, phone } = useTableFit(view.cardsBelowRem - absentTagsWidth);
  const columns = React.useMemo(
    () => createTripColumns(placesQuery.data ?? [], {
      includeTags,
      onInfoClick: (tripId) => {
        navigate({ to: '/trips/$tripId', params: { tripId } });
      },
    }),
    [includeTags, navigate, placesQuery.data],
  );

  React.useEffect(() => {
    resetTripTableState(`${ctx.vehicleId}::${ctx.from}::${ctx.to}`, { force: true });
  }, [ctx.from, ctx.to, ctx.vehicleId]);

  // Picking or clearing a bar starts at the first page, keeping search and checked trips.
  React.useEffect(() => {
    setTripTablePage(1);
  }, [periodSelection?.period, periodSelection?.start]);

  const selectedTrips = React.useMemo(
    () => selectedIds
      .map((id) => tripRegistry[id] ?? trips.find((trip) => trip.id === id))
      .filter((trip): trip is TripRow => Boolean(trip)),
    [selectedIds, tripRegistry, trips],
  );
  const allSelectedTripsLoaded = selectedTrips.length === selectedIds.length;
  const commonTagIds = React.useMemo(() => allSelectedTripsLoaded ? deriveCommonTagIds(selectedTrips) : [], [allSelectedTripsLoaded, selectedTrips]);
  const hasMixedTags = allSelectedTripsLoaded && selectedTrips.length > 1 && selectedTrips.some((trip) => {
    const ids = new Set((trip.tags ?? []).map((tag) => tag.id));
    return ids.size !== commonTagIds.length || commonTagIds.some((id) => !ids.has(id));
  });
  const stagedAddTagIds = React.useMemo(
    () => batchTagIds.filter((id) => !commonTagIds.includes(id)),
    [batchTagIds, commonTagIds],
  );

  const runBatchTagAction = React.useCallback(async (action: 'clear' | 'add' | 'save', mode: 'add' | 'replace', tagIds: string[]) => {
    setPendingBatchAction(action);
    try {
      await updateAssignments.mutateAsync({ trip_ids: selectedIds, tag_ids: tagIds, mode });
      setBatchTagIds([]);
      clearTripSelection();
    } catch {
      // The mutation's error state is rendered below while keeping the staged selection intact.
    } finally {
      setPendingBatchAction(null);
    }
  }, [selectedIds, updateAssignments]);

  React.useEffect(() => {
    setBatchTagIds(commonTagIds);
  }, [commonTagIds, ctx.vehicleId, selectedIds.join('|')]);

  React.useEffect(() => {
    if (trips.length > 0) registerTripsInStore(trips);
  }, [trips]);

  const pagination = data ? (
    <div className="flex shrink-0 items-center justify-between border-t border-border pt-3">
      <p className="text-xs text-fg-tertiary">
        Page {page} of {Math.max(totalPages, 1)} · {data.total} trip{data.total === 1 ? '' : 's'}
      </p>
      <div className="flex gap-2">
        <button
          disabled={page <= 1}
          onClick={() => setTripTablePage(page - 1)}
          className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-bg-elevated disabled:opacity-40"
        >
          Prev
        </button>
        <button
          disabled={page >= totalPages || totalPages <= 1}
          onClick={() => setTripTablePage(page + 1)}
          className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-bg-elevated disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </div>
  ) : null;

  return (
    <div ref={layoutRef} className="flex !h-auto min-h-full flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <label className="relative min-w-0 flex-1 sm:min-w-[14rem]">
          <span className="sr-only">Search trips</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setTripTableSearch(event.target.value)}
            placeholder="Search start, destination, or tag"
            className="h-9 w-full rounded-lg border border-border bg-bg-surface px-3 text-sm text-fg outline-none placeholder:text-fg-tertiary focus:border-accent focus:ring-0"
          />
        </label>
        <div className="flex min-h-9 flex-wrap items-center gap-3">
          {periodText ? (
            <div className="inline-flex h-9 items-center gap-1 rounded-lg border border-accent/30 bg-accent/10 pl-3 text-xs text-fg-secondary">
              <span>{periodText}</span>
              <button
                type="button"
                onClick={() => ctx.setTripPeriodSelection?.(null)}
                aria-label={`Clear ${periodText} filter`}
                title="Show all trips in the date range"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-accent transition-colors hover:bg-accent/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ) : null}
          {selectedIds.length > 0 ? (
            <div className="inline-flex h-9 items-center gap-2 rounded-lg border border-accent/30 bg-accent/10 px-3 text-xs text-fg-secondary">
              <span>{selectedIds.length} selected</span>
              <button className="font-medium text-accent hover:underline" onClick={clearTripSelection}>
                Clear
              </button>
            </div>
          ) : null}
          {!phone && (
            <label className="flex h-9 items-center gap-2 text-xs text-fg-tertiary">
              Rows
              <SelectPicker
                className="min-w-[4.5rem]"
                value={String(pageSize)}
                onChange={(value) => {
                  const next = Number(value);
                  if (ROWS_PER_PAGE_OPTIONS.includes(next as (typeof ROWS_PER_PAGE_OPTIONS)[number])) {
                    setTripTablePageSize(next);
                  }
                }}
                aria-label="Trips per page"
                size="md"
                options={ROWS_PER_PAGE_OPTIONS.map((option) => ({ value: String(option), label: String(option) }))}
              />
            </label>
          )}
        </div>
      </div>

      {selectedIds.length > 0 && ctx.canManageTripTags ? (
        <div className="rounded-xl border border-accent/30 bg-accent/10 p-3">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <TripTagPicker
                vehicleId={ctx.vehicleId}
                canManage
                selectedIds={batchTagIds}
                onChange={setBatchTagIds}
                label="Add tags to selected trips"
                mode="inline"
                mixed={hasMixedTags}
                disabled={updateAssignments.isPending}
              />
            </div>
            {[
              { key: 'clear' as const, label: `Clear tags from ${selectedIds.length} selected trips`, tooltip: 'Clear all tags from selected trips', icon: <Eraser className="h-4 w-4" />, tagIds: [], mode: 'replace' as const, disabled: false },
              { key: 'add' as const, label: `Add staged tags to ${selectedIds.length} selected trips`, tooltip: 'Add staged tags without overwriting existing tags', icon: <Plus className="h-4 w-4" />, tagIds: stagedAddTagIds, mode: 'add' as const, disabled: stagedAddTagIds.length === 0 },
              { key: 'save' as const, label: `Replace tags on ${selectedIds.length} selected trips`, tooltip: 'Replace all selected-trip tags with the staged tags', icon: <Save className="h-4 w-4" />, tagIds: batchTagIds, mode: 'replace' as const, disabled: batchTagIds.length === 0 },
            ].map((action) => (
              <Tooltip key={action.key} content={action.tooltip}>
                <Button
                  type="button"
                  variant={action.key === 'save' ? 'primary' : action.key === 'clear' ? 'danger' : 'secondary'}
                  size="md"
                  className="h-11 w-11 shrink-0 px-0"
                  aria-label={action.label}
                  disabled={action.disabled || pendingBatchAction !== null || updateAssignments.isPending}
                  loading={pendingBatchAction === action.key}
                  onClick={() => void runBatchTagAction(action.key, action.mode, action.tagIds)}
                >
                  {action.icon}
                </Button>
              </Tooltip>
            ))}
          </div>
          {updateAssignments.isError ? <p role="alert" className="mt-2 text-sm text-status-danger">Couldn’t update trip tags. Try again.</p> : null}
        </div>
      ) : null}

      {showCards ? (
        <div className="flex flex-col gap-2">
          {isLoading
            ? Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-20 animate-pulse rounded-xl border border-border bg-bg-elevated/60" />
              ))
            : trips.length === 0
            ? <p className="py-8 text-center text-sm text-fg-tertiary">No trips found</p>
            : trips.map((trip) => (
                <TripCard
                  key={trip.id}
                  trip={trip}
                  isSelected={selectedIds.includes(trip.id)}
                  onClick={() => toggleTripSelection(trip.id)}
                  onInfoClick={() => navigate({ to: '/trips/$tripId', params: { tripId: trip.id } })}
                />
              ))
          }
        </div>
      ) : (
        <DataTable
          data={trips}
          columns={columns}
          loading={isLoading}
          loadingRows={pageSize}
          onRowClick={(row) => toggleTripSelection(row.original.id)}
          getRowIsSelected={(row) => selectedIds.includes(row.original.id)}
          emptyTitle="No trips found"
          emptyDescription={deferredSearch.trim() ? 'No trips match that start, destination, or tag.' : 'Trips will appear here once your vehicle has been driven.'}
          fixedLayout
          columnVisibilityMenu
          {...view.tableProps}
          minWidthRem={view.tableProps.minWidthRem - (view.columnVisibility.tags === false ? 0 : absentTagsWidth)}
        />
      )}

      {pagination}
    </div>
  );
}

registerWidget({
  componentType: 'custom',
  definitionId: 'trips.map',
  title: 'Trip Map',
  defaultSize: { w: 12, h: 10 },
  minSize: { w: 6, h: 6 },
  defaultOptions: {},
  component: TripsMapWidget,
});

registerWidget({
  componentType: 'custom',
  definitionId: 'trips.table',
  title: 'Trip History',
  defaultSize: { w: 12, h: 12 },
  minSize: { w: 6, h: 6 },
  defaultOptions: {},
  growsToFit: true,
  component: TripsTableWidget,
});
