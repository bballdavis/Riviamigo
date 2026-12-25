import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Battery, Car, CheckCircle2, CircleAlert, Gauge, LocateFixed, Lock, Maximize2, Minimize2, Package, PackageOpen, Route, TriangleAlert, Unlock } from 'lucide-react';
import { PiPlugsConnectedFill, PiPlugsFill } from 'react-icons/pi';
import { AuthenticatedVehicleArtwork, resolveVehicleArtwork, useAuth, useCurrentVehicleStatus, useUpdateOverviewMapExpanded, useUpdateOverviewView, useUserPreferences, useVehicleNavigation, useVehicles, useVehicleArtwork } from '@riviamigo/hooks';
import { formatMiles, formatPressure } from '@riviamigo/ui/lib/utils';
import { DEFAULT_TARGET_TIRE_PRESSURE_PSI, formatTireLabel, getTireHealthLegend, getTireHealthTone, tireHealthBorderClass } from '@riviamigo/ui/lib/vehicleTires';
import { AssistantWave, FrunkIcon, InfoMark, LiftgateIcon, Tooltip } from '@riviamigo/ui/primitives';
import { isVehicleCharging } from '@riviamigo/types';
import type { VehicleImages, VehicleNavigation, VehicleStatus } from '@riviamigo/types';
import { StatInfo } from '../sensor/StatInfo';
import { statusReason } from '../sensor/missingValueReasons';
import { registerWidget } from '../../registry';
import type { WidgetCtx, WidgetInstance } from '../../registry';
import { isPlugStateKnown, isVehiclePluggedIn } from '../../dashboardVisibility';
import { getDoorOverlayUrls, getOpenDoorStates } from './imageUtils';
import { resolveOverviewStatIds } from './overviewStats';
import { getOverviewStatRequirements, presentOverviewStat, type OverviewStatData } from './overviewStatDisplay';
import { useOverviewStatData, useUnitPreferencesVersion } from './useOverviewStatData';
import { resolveOverviewMapOptions, resolveVehicleFacingDeg, type OverviewMapOptions, type OverviewView } from './overviewMap';
import { OverviewDoorPill } from './OverviewDoorPill';
import { OverviewRangeStat, hasRangeSummary, type OverviewRange } from './OverviewRangeStat';
import { rangeLabelOf } from '../sensor/rangeSummaryParts';
import { OverviewLocationMap } from './OverviewLocationMap';
import { createMapFrameSource, OverviewDriveWave } from './OverviewDriveWave';
import { DRIVE_WAVE_HEIGHT } from './overviewDriveWaveLayout';
import { resolveVehicleLocks, type VehicleLocks } from './overviewLocks';
import { endBadgeMidpointPct, LARGE_END_BADGE_REM, R2_PICTURE_END_BADGES, resolveVehicleFrame, resolveVehicleUnitTransform, SHARED_END_BADGES, SMALL_END_BADGE_REM, type VehicleEndBadges } from './overviewVehicleLayout';

type AnchorSet = {
  tire: { rl: string; fl: string; rr: string; fr: string };
  doorLocks: { rl: string; fl: string; rr: string; fr: string };
  /** The rear gate and frunk badges. They also decide where the whole unit sits in its panel. */
  endBadges: VehicleEndBadges;
  sideBinLeftCover?: string;
  sideBinRightCover?: string;
};

// The normalized R1T overview asset has a 446px visible cross-axis span versus
// 509px for R1S. Compensate only while the packaged R1T fallback is active.
const R1T_OVERVIEW_FALLBACK_CROSS_AXIS_SCALE = 509 / 446;

const SHARED_OVERVIEW_ANCHORS: AnchorSet = {
  tire: { rl: 'left-[27%] top-[0%]', fl: 'left-[82%] top-[0%]', rr: 'left-[27%] top-[102%]', fr: 'left-[82%] top-[102%]' },
  doorLocks: { rl: 'left-[43%] top-[-0%]', fl: 'left-[60%] top-[-0%]', rr: 'left-[43%] top-[102%]', fr: 'left-[60%] top-[102%]' },
  endBadges: SHARED_END_BADGES,
};

// Rivian's real R2 overview render has more empty canvas behind the tailgate
// than the R1 renders, so the shared rear-gate anchor leaves a visibly wider
// gap than the frunk anchor has at the front. Pull it in to match; the other
// anchors already sit on their parts. Not used for the packaged fallback art.
const R2_REAL_ARTWORK_ANCHORS: AnchorSet = {
  ...SHARED_OVERVIEW_ANCHORS,
  endBadges: R2_PICTURE_END_BADGES,
};

// The end badges read their horizontal position from the frame, which sets
// these properties from the anchor set in use.
const REAR_BADGE_ANCHOR = 'left-[var(--overview-rear-badge-x)] top-1/2';
const FRONT_BADGE_ANCHOR = 'left-[var(--overview-front-badge-x)] top-1/2';

const OVERVIEW_ANCHORS: Record<string, AnchorSet> = {
  default: SHARED_OVERVIEW_ANCHORS,
  R1T: {
    ...SHARED_OVERVIEW_ANCHORS,
    sideBinLeftCover: 'left-[36%] top-[24%]',
    sideBinRightCover: 'left-[36%] top-[76%]',
  },
  R1S: SHARED_OVERVIEW_ANCHORS,
  R2: SHARED_OVERVIEW_ANCHORS,
  R2S: SHARED_OVERVIEW_ANCHORS,
};

// Grid columns for the three-column tiers. Each set is chosen whole, since
// conflicting utilities at the same breakpoint resolve by stylesheet order.
const DEFAULT_LAYOUT_COLUMNS = '@min-[34rem]/overview:grid-cols-[11.25rem_minmax(0,1fr)_8.75rem] @min-[58rem]/overview:grid-cols-[16rem_minmax(22rem,1fr)_18rem]';
// The SoC column shrinks to its battery rail (rail width plus panel padding)
// and the map column takes the freed width; the vehicle column keeps `1fr`.
const EXPANDED_LAYOUT_COLUMNS = '@min-[34rem]/overview:grid-cols-[3.75rem_minmax(0,1fr)_16.25rem] @min-[58rem]/overview:grid-cols-[5.75rem_minmax(22rem,1fr)_28.25rem]';
// The map canvas always keeps the expanded map column's width (the last
// track above) and sits centered in its panel, which clips the overflow.
// Expanding then only reveals more of a map that is already drawn, instead of
// resizing and redrawing the WebGL canvas on every frame of the transition.
const MAP_CANVAS_WIDTH = 'w-full @min-[34rem]/overview:w-[16.25rem] @min-[58rem]/overview:w-[28.25rem]';
// Edge overlays drawn by the map (its credits) shift in by the clipped
// overflow so they stay inside the panel. `100cqw` is the panel's width.
const MAP_CANVAS_STYLE = { '--rm-map-overlay-inset-x': 'calc((100% - 100cqw) / 2)' } as React.CSSProperties;
// The split tier: the card is at least 34rem wide inside a dashboard grid
// narrower than 58rem. Only there does the dashboard let the card's cell grow
// to fit (see DashboardGrid), so the map or stat rows can drop to a full-width
// second row instead of squeezing three columns into one. A narrow card in a
// wider grid sits in a fixed-height cell and keeps the one-row tier. Every
// class here also carries the card's 34rem query, so it lands after the
// one-row tier's classes in the stylesheet and replaces them.
const SPLIT_LAYOUT = '@max-[58rem]/dashboard:@min-[34rem]/overview:mx-0 @max-[58rem]/dashboard:@min-[34rem]/overview:grid-cols-[12.5rem_minmax(0,1fr)]';
// With the map on its own row, expanding only makes it taller: the SoC panel
// keeps its details and every panel keeps its full border and rounding.
const SPLIT_SOC_PANEL = '@max-[58rem]/dashboard:@min-[34rem]/overview:rounded-l-2xl @max-[58rem]/dashboard:@min-[34rem]/overview:border-l @max-[58rem]/dashboard:@min-[34rem]/overview:grid-cols-[2.25rem_minmax(0,1fr)]';
const SPLIT_SOC_DETAILS = '@max-[58rem]/dashboard:@min-[34rem]/overview:flex';
// The split SoC column has room for a label and its value on one line, so its
// rows read like the plug-state row instead of stacking as the narrower
// one-row tier must. A value too long for the line (ten hours or more to the
// limit) wraps below its label rather than cutting the label short.
const SPLIT_SOC_DATUM = '@max-[58rem]/dashboard:@min-[34rem]/overview:flex-row @max-[58rem]/dashboard:@min-[34rem]/overview:flex-wrap @max-[58rem]/dashboard:@min-[34rem]/overview:items-center @max-[58rem]/dashboard:@min-[34rem]/overview:gap-x-1 @max-[58rem]/dashboard:@min-[34rem]/overview:gap-y-1 @max-[58rem]/dashboard:@min-[34rem]/overview:px-2';
const SPLIT_SOC_DATUM_LABEL = '@max-[58rem]/dashboard:@min-[34rem]/overview:shrink-0';
const SPLIT_CHARGING_STATUS = '@max-[58rem]/dashboard:@min-[34rem]/overview:gap-2 @max-[58rem]/dashboard:@min-[34rem]/overview:px-2';
const SPLIT_CHARGING_STATUS_TEXT = '@max-[58rem]/dashboard:@min-[34rem]/overview:text-sm';
const SPLIT_CHARGING_STATUS_ICON = '@max-[58rem]/dashboard:@min-[34rem]/overview:h-4 @max-[58rem]/dashboard:@min-[34rem]/overview:w-4';
const SPLIT_IMAGE_STAGE = '@max-[58rem]/dashboard:@min-[34rem]/overview:min-h-60';
const SPLIT_SECOND_ROW = '@max-[58rem]/dashboard:@min-[34rem]/overview:col-span-full';
const SPLIT_MAP_PANEL = '@max-[58rem]/dashboard:@min-[34rem]/overview:rounded-r-xl @max-[58rem]/dashboard:@min-[34rem]/overview:border-r';
const SPLIT_MAP_HEIGHT = '@max-[58rem]/dashboard:@min-[34rem]/overview:min-h-60';
const SPLIT_EXPANDED_MAP_HEIGHT = '@max-[58rem]/dashboard:@min-[34rem]/overview:min-h-96';
// Each row takes the width its name and "i" need, and wraps rather than cuts them.
const SPLIT_STATS = '@max-[58rem]/dashboard:@min-[34rem]/overview:flex @max-[58rem]/dashboard:@min-[34rem]/overview:flex-wrap';
const SPLIT_STAT_ROW = '@max-[58rem]/dashboard:@min-[34rem]/overview:rounded-r-xl @max-[58rem]/dashboard:@min-[34rem]/overview:flex-auto @max-[58rem]/dashboard:@min-[34rem]/overview:border-r';
const SOC_DEFAULT_COLUMNS = '@min-[34rem]/overview:grid-cols-[2.25rem_minmax(0,1fr)] @min-[58rem]/overview:grid-cols-[3.75rem_minmax(0,1fr)]';
const SOC_RAIL_ONLY_COLUMNS = '@min-[34rem]/overview:grid-cols-[minmax(0,1fr)]';
// One tab in the map panel's top-right corner. The group they sit in carries
// the shared glass and the rounded inside corner.
const MAP_TAB_BUTTON = 'inline-flex h-11 w-11 items-center justify-center text-accent transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent @min-[34rem]/overview:h-8 @min-[34rem]/overview:w-8';
const MAP_TAB_IDLE = 'hover:bg-bg-elevated/85 focus-visible:bg-bg-elevated/85';
// A tab that is switched on keeps its accent wash under the pointer, so its state never disappears on hover.
const MAP_TAB_ON = 'bg-accent/25 hover:bg-accent/35 focus-visible:bg-accent/35';
// Room a framed route keeps clear of the corner tabs (44px on phones) and the panel edges.
const ROUTE_FIT_TOP = 52;
const ROUTE_FIT_EDGE = 20;

function OverviewVehicleWidget({ instance, ctx }: { instance: WidgetInstance; ctx: WidgetCtx }) {
  const { defaultVehicleId } = useAuth();
  const vehicleId = ctx.vehicleId ?? defaultVehicleId;
  const { data: status } = useCurrentVehicleStatus(vehicleId);
  const navigation = useVehicleNavigation(vehicleId);
  const { data: vehicles } = useVehicles();
  const activeVehicle = vehicles?.find((vehicle) => vehicle.id === vehicleId);
  const statIds = resolveOverviewStatIds(instance.options?.stats);
  const statData = useOverviewStatData(statIds, vehicleId ?? null);
  useUnitPreferencesVersion();
  // The cluster/map choice and the map's expansion are saved to the account so
  // they follow the user across sessions and devices. Local copies keep the
  // controls instant while a save is in flight or if it fails.
  const preferences = useUserPreferences().data;
  const savedView = preferences?.overview_view === 'map' ? 'map' : 'cluster';
  const savedMapExpanded = preferences?.overview_map_expanded === true;
  const updateOverviewView = useUpdateOverviewView();
  const updateOverviewMapExpanded = useUpdateOverviewMapExpanded();
  const [chosenView, setChosenView] = useState<OverviewView | null>(null);
  const [chosenMapExpanded, setChosenMapExpanded] = useState<boolean | null>(null);
  const changeView = (next: OverviewView) => {
    setChosenView(next);
    updateOverviewView.mutate(next);
  };
  const changeMapExpanded = (next: boolean) => {
    setChosenMapExpanded(next);
    updateOverviewMapExpanded.mutate(next);
  };

  return (
    <CurrentVehicleStatePanel
      status={status}
      navigation={navigation}
      images={activeVehicle?.images}
      vehicleName={activeVehicle?.display_name}
      vehicleModel={activeVehicle?.model}
      isDemoVehicle={activeVehicle?.is_demo ?? activeVehicle?.rivian_vehicle_id?.startsWith('demo-') ?? false}
      targetTirePressurePsi={activeVehicle?.target_tire_pressure_psi}
      statIds={statIds}
      statData={statData}
      range={vehicleId ? { vehicleId, from: ctx.from, to: ctx.to, label: rangeLabelOf(ctx) } : undefined}
      mapOptions={resolveOverviewMapOptions(instance.options)}
      view={chosenView ?? savedView}
      onViewChange={changeView}
      mapExpanded={chosenMapExpanded ?? savedMapExpanded}
      onMapExpandedChange={changeMapExpanded}
    />
  );
}

export function CurrentVehicleStatePanel({
  status,
  navigation,
  images,
  vehicleName,
  vehicleModel,
  isDemoVehicle = false,
  targetTirePressurePsi,
  statIds,
  statData,
  range,
  mapOptions,
  view: controlledView,
  onViewChange,
  mapExpanded: controlledMapExpanded,
  onMapExpandedChange,
}: {
  status: VehicleStatus | null | undefined;
  /** The route the vehicle is navigating and its arrival time, while it has one. */
  navigation?: VehicleNavigation | null | undefined;
  images?: VehicleImages | null | undefined;
  vehicleName?: string | undefined;
  vehicleModel?: string | undefined;
  isDemoVehicle?: boolean;
  targetTirePressurePsi?: number | null | undefined;
  /** Saved `stats` option: which sensors fill the five stat rows. Defaults apply when absent. */
  statIds?: unknown;
  /** Metric and summary values for rows that read more than live vehicle status. */
  statData?: OverviewStatData;
  /** The page's date range. With it the default rows' popups summarize the range. */
  range?: OverviewRange | undefined;
  /** Location map settings. Omitted or disabled, the panel offers no cluster/map toggle. */
  mapOptions?: OverviewMapOptions | undefined;
  /** Controlled cluster/map view (the widget saves it per user); uncontrolled starts on the cluster. */
  view?: OverviewView | undefined;
  onViewChange?: ((view: OverviewView) => void) | undefined;
  /** Controlled map expansion (the widget saves it per user); uncontrolled starts collapsed. */
  mapExpanded?: boolean | undefined;
  onMapExpandedChange?: ((expanded: boolean) => void) | undefined;
}) {
  const [uncontrolledView, setUncontrolledView] = useState<OverviewView>('cluster');
  const view = controlledView ?? uncontrolledView;
  const setView = (next: OverviewView) => {
    if (onViewChange) onViewChange(next);
    else setUncontrolledView(next);
  };
  const mapAvailable = mapOptions?.enabled === true;
  const showMap = mapAvailable && view === 'map';
  const [uncontrolledMapExpanded, setUncontrolledMapExpanded] = useState(false);
  const mapExpandedPreference = controlledMapExpanded ?? uncontrolledMapExpanded;
  const setMapExpanded = (next: boolean) => {
    if (onMapExpandedChange) onMapExpandedChange(next);
    else setUncontrolledMapExpanded(next);
  };
  // Expansion only applies while the map is showing; the cluster always uses
  // the normal three-column layout, and the map reopens at the saved size.
  const mapExpanded = showMap && mapExpandedPreference;
  // The map follows the vehicle unless the whole route is asked for. Each new
  // trip starts out following again.
  const navigating = navigation != null;
  const [wholeRouteChosen, setWholeRouteChosen] = useState(false);
  useEffect(() => {
    if (!navigating) setWholeRouteChosen(false);
  }, [navigating]);
  const showWholeRoute = navigating && wholeRouteChosen;
  const batteryLevel = clamp(status?.battery_level ?? 0, 0, 100);
  const resolvedOverhead = resolveVehicleArtwork(images, vehicleModel, 'overview');
  const baseOverheadLight = resolvedOverhead.light;
  const baseOverheadDark = resolvedOverhead.dark;
  const apiOverheadFallback = baseOverheadLight ?? baseOverheadDark;
  const localOverheadFallback = resolvedOverhead.fallback;
  const overheadArtworkAvailable = Boolean(apiOverheadFallback ?? localOverheadFallback);
  // Anchors follow the picture that is actually drawn: the R2 set fits only
  // Rivian's own R2 picture, not the packaged one shown while that picture is
  // missing or being restored.
  const overheadArtwork = useVehicleArtwork(apiOverheadFallback);
  const isR2RealArtwork = (vehicleModel === 'R2' || vehicleModel === 'R2S') && !isDemoVehicle && Boolean(overheadArtwork.src);
  const anchors = isR2RealArtwork
    ? R2_REAL_ARTWORK_ANCHORS
    : OVERVIEW_ANCHORS[vehicleModel ?? ''] ?? SHARED_OVERVIEW_ANCHORS;
  // The R1T's rear badge is the small tailgate padlock; every other end badge is the large closure badge.
  const unitTransform = resolveVehicleUnitTransform(
    anchors.endBadges,
    vehicleModel === 'R1T' ? SMALL_END_BADGE_REM : LARGE_END_BADGE_REM,
    LARGE_END_BADGE_REM,
  );
  const packagedArtCenterPct = endBadgeMidpointPct(anchors.endBadges);
  const locks = resolveVehicleLocks(status, vehicleModel);
  const openDoorStates = getOpenDoorStates(status);
  const overlaysLight = getDoorOverlayUrls(images?.all, openDoorStates, 'light');
  const overlaysDark = getDoorOverlayUrls(images?.all, openDoorStates, 'dark');
  const imageStageRef = useRef<HTMLDivElement | null>(null);
  const [locationPanelRef, locationPanel] = useObservedSize();
  const [mapCanvasRef, mapCanvas] = useObservedSize();
  // The canvas is wider than the panel that clips it, so a framed route has
  // to stay clear of the hidden margins as well as the tabs and the wave.
  // Settled, so the expand transition reframes once rather than every frame.
  const clippedMargin = useSettledValue(Math.max(0, Math.round((mapCanvas.width - locationPanel.width) / 2)), 350);
  const routeFitPadding = useMemo(() => ({
    top: ROUTE_FIT_TOP,
    right: ROUTE_FIT_EDGE + clippedMargin,
    bottom: DRIVE_WAVE_HEIGHT + ROUTE_FIT_EDGE,
    left: ROUTE_FIT_EDGE + clippedMargin,
  }), [clippedMargin]);
  const [mapFrames] = useState(createMapFrameSource);
  const [imageStageHeight, setImageStageHeight] = useState(0);
  const [imageStageWidth, setImageStageWidth] = useState(0);
  const tires = {
    fl: makeTireDisplay(status?.tire_fl_psi, status?.tire_fl_status, targetTirePressurePsi),
    fr: makeTireDisplay(status?.tire_fr_psi, status?.tire_fr_status, targetTirePressurePsi),
    rl: makeTireDisplay(status?.tire_rl_psi, status?.tire_rl_status, targetTirePressurePsi),
    rr: makeTireDisplay(status?.tire_rr_psi, status?.tire_rr_status, targetTirePressurePsi),
  };
  const stats = resolveOverviewStatIds(statIds).map((id) => ({ id, ...presentOverviewStat(id, status, statData) }));
  const rearGateLock = vehicleModel === 'R1T'
    ? status?.closure_tailgate_locked
    : status?.closure_liftgate_locked ?? status?.closure_tailgate_locked;
  const rearGateLockTitle = vehicleModel === 'R1T' ? 'Tailgate lock' : 'Rear gate lock';
  useEffect(() => {
    const element = imageStageRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const bounds = element.getBoundingClientRect();
      setImageStageHeight(bounds.height);
      setImageStageWidth(bounds.width);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <section
      className="@container/overview flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-border p-4 shadow-sm"
      style={{ background: 'var(--rm-bg-surface)' }}
    >
      <div className="mb-4 flex shrink-0 items-center justify-between gap-3">
        <p className="text-xs font-medium uppercase tracking-[0.18em] text-fg-tertiary">Vehicle overview</p>
        <div className="flex items-center gap-2">
          {mapAvailable ? <OverviewViewToggle view={view} onChange={setView} /> : null}
        </div>
      </div>
      {/* Tiers follow the widget's own width, not the viewport. The dashboard
          gives this widget a fixed-height cell only once its grid is 58rem
          wide (see DashboardGrid); narrower grids give it a cell that grows
          to fit. There the card splits from 34rem: the SoC panel and vehicle
          share the first row and the map or stats take the full second row.
          A custom layout can still place it at 8 of 12 columns in a
          fixed-height cell of a wider grid, so the 34rem tier keeps all three
          regions on one row there. The stacked and split tiers only render in
          growing cells, and the vertical overflow guard keeps a narrow custom
          layout scrollable rather than silently clipped. */}
      <div
        data-testid="overview-layout"
        data-map-expanded={mapExpanded || undefined}
        className={`grid flex-1 min-h-0 content-stretch gap-4 overflow-y-auto transition-[grid-template-columns] duration-300 ease-out motion-reduce:transition-none @min-[34rem]/overview:-mx-4 @min-[34rem]/overview:gap-3 @min-[58rem]/overview:gap-4 ${mapExpanded ? EXPANDED_LAYOUT_COLUMNS : DEFAULT_LAYOUT_COLUMNS} ${SPLIT_LAYOUT}`}
      >
        <div
          data-testid="overview-soc-panel"
          data-collapsed={mapExpanded || undefined}
          className={`grid min-h-60 grid-cols-[3.75rem_minmax(0,1fr)] gap-4 rounded-2xl border p-4 @min-[34rem]/overview:min-h-0 @min-[34rem]/overview:rounded-l-none @min-[34rem]/overview:border-l-0 @min-[34rem]/overview:gap-3 @min-[34rem]/overview:p-3 @min-[58rem]/overview:min-h-60 @min-[58rem]/overview:gap-4 @min-[58rem]/overview:p-4 ${mapExpanded ? SOC_RAIL_ONLY_COLUMNS : SOC_DEFAULT_COLUMNS} ${SPLIT_SOC_PANEL}`}
          style={{
            backgroundColor: 'color-mix(in srgb, var(--rm-accent) 8%, var(--rm-bg-surface))',
            borderColor: 'color-mix(in srgb, var(--rm-accent) 28%, var(--rm-border-default))',
          }}
        >
          <div
            className="relative h-full min-h-48 overflow-hidden rounded-2xl border bg-bg-surface @min-[34rem]/overview:min-h-0"
            style={{ borderColor: 'color-mix(in srgb, var(--rm-accent) 32%, var(--rm-border-default))' }}
          >
            <div
              data-testid="overview-soc-rail"
              role="img"
              aria-label={`State of charge ${formatPercent(status?.battery_level)}`}
              title={mapExpanded ? `SoC ${formatPercent(status?.battery_level)}` : undefined}
              className="absolute inset-1 flex items-end overflow-hidden rounded-xl p-1"
            >
              <div
                data-testid="overview-soc-fill"
                className="h-full w-full rounded-lg transition-[clip-path]"
                style={{
                  background: 'linear-gradient(to top, var(--rm-status-danger) 0%, var(--rm-chart-rose) 10%, var(--rm-chart-orange) 20%, var(--rm-chart-amber) 32%, var(--rm-chart-amber) 42%, var(--rm-chart-emerald) 62%, var(--rm-status-positive) 78%, var(--rm-status-positive) 100%)',
                  clipPath: `inset(${100 - batteryLevel}% 0 0 round 0.5rem)`,
                }}
              />
            </div>
            <Battery className="absolute left-1/2 top-3 h-4 w-4 -translate-x-1/2 text-fg/80" />
          </div>
          <div
            data-testid="overview-soc-details"
            className={`min-w-0 flex-col justify-between gap-4 @min-[34rem]/overview:gap-3 @min-[58rem]/overview:gap-4 ${mapExpanded ? 'flex @min-[34rem]/overview:hidden' : 'flex'} ${SPLIT_SOC_DETAILS}`}
          >
            <StatInfo title="State of charge" icon={<Battery />} value="-" reason={statusReason('State of charge', status, [], status?.battery_level != null)} className="min-w-0">
              <span className="flex items-center gap-1.5 text-xs uppercase tracking-[0.16em] text-fg-tertiary">SoC<InfoMark /></span>
              <p className="mt-1 font-mono text-4xl font-semibold tabular-nums text-fg @min-[34rem]/overview:text-3xl @min-[58rem]/overview:text-4xl">{formatPercent(status?.battery_level)}</p>
            </StatInfo>
            <div className="grid gap-2 text-sm @min-[34rem]/overview:gap-1.5 @min-[58rem]/overview:gap-2">
              <SocDatum label="Range" value={formatMiles(status?.range_miles)} reason={statusReason('Range', status, [], status?.range_miles != null)} />
              <SocDatum label="Limit" value={formatPercent(status?.battery_limit)} reason={statusReason('Charge limit', status, [], status?.battery_limit != null)} />
              <ChargingStatus status={status} />
              {isCharging(status) ? (
                <SocDatum label="To Limit" value={formatTimeToFull(status?.time_to_end_of_charge_min)} reason={statusReason('Time to limit', status, [], Boolean(status?.time_to_end_of_charge_min))} />
              ) : null}
            </div>
          </div>
        </div>
        <div ref={imageStageRef} data-testid="overview-image-stage" className={`relative min-h-60 overflow-hidden rounded-2xl border border-border bg-bg-surface/70 p-1 @min-[34rem]/overview:min-h-0 @min-[58rem]/overview:min-h-60 ${SPLIT_IMAGE_STAGE}`}>
          <VehicleLockBadge locks={locks} />
          <div className="absolute inset-1 z-10 flex items-center justify-center">
            {overheadArtworkAvailable ? (
              <VehicleArtFrame artwork={overheadArtwork} fallbackSource={localOverheadFallback} heightPx={imageStageHeight} widthPx={imageStageWidth} endBadges={anchors.endBadges} unitTransform={unitTransform}>
                <VehicleOverheadLayers base={baseOverheadLight ?? apiOverheadFallback} fallbackBase={localOverheadFallback} overlays={overlaysLight} darkClassName="dark:hidden" vehicleName={vehicleName} isR1tFallback={vehicleModel === 'R1T'} packagedArtCenterPct={packagedArtCenterPct} />
                <VehicleOverheadLayers base={baseOverheadDark ?? apiOverheadFallback} fallbackBase={localOverheadFallback} overlays={overlaysDark} darkClassName="hidden dark:block" isR1tFallback={vehicleModel === 'R1T'} packagedArtCenterPct={packagedArtCenterPct} />
                <VehicleLabel className={anchors.tire.rl} value={tires.rl.value} tone={tires.rl.tone} targetTirePressurePsi={targetTirePressurePsi} />
                <VehicleLabel className={anchors.tire.fl} value={tires.fl.value} tone={tires.fl.tone} targetTirePressurePsi={targetTirePressurePsi} />
                <VehicleLabel className={anchors.tire.rr} value={tires.rr.value} tone={tires.rr.tone} targetTirePressurePsi={targetTirePressurePsi} />
                <VehicleLabel className={anchors.tire.fr} value={tires.fr.value} tone={tires.fr.tone} targetTirePressurePsi={targetTirePressurePsi} />
                <OverviewDoorPill doorId="rear_left" edge="top" status={status} className={anchors.doorLocks.rl} />
                <OverviewDoorPill doorId="front_left" edge="top" status={status} className={anchors.doorLocks.fl} />
                <OverviewDoorPill doorId="rear_right" edge="bottom" status={status} className={anchors.doorLocks.rr} />
                <OverviewDoorPill doorId="front_right" edge="bottom" status={status} className={anchors.doorLocks.fr} />
                {vehicleModel === 'R1T' ? (
                  <LockLabel className={REAR_BADGE_ANCHOR} locked={rearGateLock} title={rearGateLockTitle} />
                ) : (
                  <ClosureLabel className={REAR_BADGE_ANCHOR} closed={status?.closure_liftgate_closed} locked={status?.closure_liftgate_locked} title="Liftgate" icon={LiftgateIcon} description="The rear hatch that opens upward for cargo access." />
                )}
                <ClosureLabel className={FRONT_BADGE_ANCHOR} closed={status?.closure_frunk_closed} locked={status?.closure_frunk_locked} title="Frunk" icon={FrunkIcon} description="The front trunk under the hood." />
                {vehicleModel === 'R1T' && anchors.sideBinLeftCover && (
                  <ClosureLabel className={anchors.sideBinLeftCover} closed={status?.side_bin_left_closed} title="Left side bin cover" />
                )}
                {vehicleModel === 'R1T' && anchors.sideBinRightCover && (
                  <ClosureLabel className={anchors.sideBinRightCover} closed={status?.side_bin_right_closed} title="Right side bin cover" />
                )}
              </VehicleArtFrame>
            ) : (
              <div className="flex h-28 w-64 items-center justify-center rounded-[2rem] border border-dashed border-border bg-bg-elevated text-fg-tertiary">
                <Car className="h-10 w-10" />
              </div>
            )}
          </div>
        </div>
        {showMap && mapOptions ? (
          <div
            ref={locationPanelRef}
            data-testid="overview-location-panel"
            // `clip`, not `hidden`: the canvas is wider than this panel, and a
            // hidden overflow can still be scrolled (find-in-page landing on a
            // pin's name, a scroll-into-view), which would slide the map off-center.
            className={`@container relative overflow-clip rounded-xl border border-border bg-bg-surface @min-[34rem]/overview:min-h-0 @min-[34rem]/overview:rounded-r-none @min-[34rem]/overview:border-r-0 ${SPLIT_SECOND_ROW} ${SPLIT_MAP_PANEL} ${mapExpanded ? `min-h-96 ${SPLIT_EXPANDED_MAP_HEIGHT}` : `min-h-60 ${SPLIT_MAP_HEIGHT}`}`}
          >
            <div className="absolute right-0 top-0 z-20 inline-flex overflow-hidden rounded-bl-xl border-b border-l border-border/60 bg-bg-elevated/50 backdrop-blur-sm @min-[34rem]/overview:rounded-bl-lg">
              {navigating ? (
                <button
                  type="button"
                  data-testid="overview-map-route"
                  aria-label="Show whole route"
                  aria-pressed={showWholeRoute}
                  title={showWholeRoute ? 'Follow vehicle' : 'Show whole route'}
                  onClick={() => setWholeRouteChosen(!showWholeRoute)}
                  className={`${MAP_TAB_BUTTON} border-r border-border/60 ${showWholeRoute ? MAP_TAB_ON : MAP_TAB_IDLE}`}
                >
                  <Route className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
              <button
                type="button"
                data-testid="overview-map-expand"
                aria-label={mapExpanded ? 'Collapse map' : 'Expand map'}
                aria-pressed={mapExpanded}
                title={mapExpanded ? 'Collapse map' : 'Expand map'}
                onClick={() => setMapExpanded(!mapExpanded)}
                className={`${MAP_TAB_BUTTON} ${MAP_TAB_IDLE}`}
              >
                {/* Both glyphs stay mounted. Inserting one into this panel
                    (itself a size container) in the same frame as the panel
                    grows leaves Chrome's dashboard row at its old height, so
                    the growing tiers would scroll inside the card until the
                    next resize. */}
                <Maximize2 className={`h-4 w-4 ${mapExpanded ? 'hidden' : ''}`} aria-hidden="true" />
                <Minimize2 className={`h-4 w-4 ${mapExpanded ? '' : 'hidden'}`} aria-hidden="true" />
              </button>
            </div>
            <div ref={mapCanvasRef} data-testid="overview-map-canvas" className={`absolute inset-y-0 left-1/2 min-w-full -translate-x-1/2 ${MAP_CANVAS_WIDTH}`} style={MAP_CANVAS_STYLE}>
              <OverviewLocationMap
                latitude={status?.latitude}
                longitude={status?.longitude}
                headingDeg={resolveVehicleFacingDeg(status)}
                artwork={resolvedOverhead}
                options={mapOptions}
                heightPx={locationPanel.height - 2}
                onRenderFrame={mapFrames.publish}
                route={navigation?.route}
                showWholeRoute={showWholeRoute}
                routeFitPadding={routeFitPadding}
              />
            </div>
            <OverviewDriveWave status={status} mapFrames={mapFrames} arrivalAt={navigation?.destination_eta} />
          </div>
        ) : (
        <div data-testid="overview-stats" className={`grid auto-rows-fr gap-2 @min-[34rem]/overview:gap-1.5 @min-[58rem]/overview:gap-2 ${SPLIT_SECOND_ROW} ${SPLIT_STATS}`}>
          {stats.map((stat) => {
            const row = {
              title: stat.label,
              icon: stat.icon,
              value: stat.value,
              reason: stat.reason,
              className: `flex min-h-10 min-w-0 items-center justify-between gap-2 rounded-xl border border-border bg-bg-surface px-3 py-2 text-sm @min-[34rem]/overview:min-h-0 @min-[34rem]/overview:rounded-r-none @min-[34rem]/overview:border-r-0 @min-[34rem]/overview:flex-col @min-[34rem]/overview:items-start @min-[34rem]/overview:justify-center @min-[34rem]/overview:gap-0.5 @min-[34rem]/overview:px-2.5 @min-[34rem]/overview:py-1.5 @min-[58rem]/overview:min-h-10 @min-[58rem]/overview:flex-row @min-[58rem]/overview:items-center @min-[58rem]/overview:justify-between @min-[58rem]/overview:gap-3 @min-[58rem]/overview:px-3 @min-[58rem]/overview:py-2 ${SPLIT_STAT_ROW}`,
            };
            const content = (
              <>
                <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 truncate text-fg-tertiary @min-[34rem]/overview:gap-1.5 @min-[34rem]/overview:text-[11px] @min-[58rem]/overview:gap-2 @min-[58rem]/overview:text-sm">
                  {stat.icon}
                  <span className="truncate">{stat.label}</span>
                  <InfoMark />
                </span>
                <span
                  className="max-w-full shrink-0 truncate font-mono font-medium tabular-nums text-fg"
                  title={typeof stat.value === 'string' && !stat.reason ? stat.value : undefined}
                >
                  {stat.value}
                </span>
              </>
            );
            return range && hasRangeSummary(stat.id) ? (
              <OverviewRangeStat key={stat.id} {...row} statId={stat.id} range={range}>{content}</OverviewRangeStat>
            ) : (
              <StatInfo key={stat.id} {...row}>{content}</StatInfo>
            );
          })}
        </div>
        )}
      </div>
    </section>
  );
}

/** Tracks an element's border-box size through a callback ref, so it also works for elements that mount later. */
function useObservedSize(): [(element: HTMLDivElement | null) => void, { width: number; height: number }] {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const { width, height } = element.getBoundingClientRect();
      setSize((previous) => (previous.width === width && previous.height === height ? previous : { width, height }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, size];
}

/** A value once it has stopped changing for `delayMs`. The first value is used at once. */
function useSettledValue<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

const OVERVIEW_VIEW_CHOICES: ReadonlyArray<{ value: OverviewView; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { value: 'cluster', label: 'Vehicle cluster', icon: Gauge },
  { value: 'map', label: 'Current location map', icon: LocateFixed },
];

function OverviewViewToggle({ view, onChange }: { view: OverviewView; onChange: (view: OverviewView) => void }) {
  return (
    <div role="group" aria-label="Overview view" className="inline-flex h-11 items-center gap-0.5 rounded-lg border border-border bg-bg-elevated p-0.5 @min-[34rem]/overview:h-8">
      {OVERVIEW_VIEW_CHOICES.map(({ value, label, icon: Icon }) => {
        const selected = view === value;
        return (
          <button
            key={value}
            type="button"
            aria-label={label}
            aria-pressed={selected}
            title={label}
            onClick={() => onChange(value)}
            className={`inline-flex h-full w-10 items-center @min-[34rem]/overview:w-7 justify-center rounded-md border transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
              selected ? 'border-accent/60 bg-accent/10 text-accent' : 'border-transparent text-fg-tertiary hover:text-fg'
            }`}
          >
            <Icon className="h-4 w-4" />
          </button>
        );
      })}
    </div>
  );
}

function SocDatum({ label, value, reason }: { label: string; value: React.ReactNode; reason: string | null }) {
  return (
    <StatInfo title={label} icon={<Battery />} value={value} reason={reason} className={`flex min-h-10 min-w-0 items-center justify-between gap-2 rounded-lg border border-accent/15 bg-bg-surface/55 px-3 py-2 leading-none @min-[34rem]/overview:min-h-0 @min-[34rem]/overview:flex-col @min-[34rem]/overview:items-start @min-[34rem]/overview:gap-1 @min-[34rem]/overview:px-2.5 @min-[34rem]/overview:py-1.5 @min-[58rem]/overview:min-h-10 @min-[58rem]/overview:flex-row @min-[58rem]/overview:items-center @min-[58rem]/overview:gap-2 @min-[58rem]/overview:px-3 @min-[58rem]/overview:py-2 ${SPLIT_SOC_DATUM}`}>
      <span className={`inline-flex min-w-0 max-w-full items-center gap-1.5 text-sm text-fg-tertiary ${SPLIT_SOC_DATUM_LABEL}`}>
        <span className="min-w-0 truncate">{label}</span>
        <InfoMark />
      </span>
      <span className="shrink-0 font-mono text-sm font-medium tabular-nums text-fg">{value}</span>
    </StatInfo>
  );
}

type ChargingState = 'unknown' | 'charging' | 'complete' | 'standby' | 'connected' | 'disconnected';

// The words carry the state, so it reads at a glance and on touch screens,
// where a hover tooltip never shows. Green means plugged in: a softer green
// (the positive token eased toward the text color, so it stays readable on
// both themes) while connected, the full token while power is flowing.
const CONNECTED_TONE = 'text-[color-mix(in_oklab,var(--rm-status-positive)_60%,var(--rm-text-primary))]';
const CHARGING_STATE_COPY: Record<Exclude<ChargingState, 'unknown'>, { text: string; tone: string }> = {
  charging: { text: 'Charging', tone: 'text-status-positive' },
  complete: { text: 'Complete', tone: CONNECTED_TONE },
  // Rivian's own word for plugged in and waiting, such as for a charging schedule.
  standby: { text: 'Standby', tone: CONNECTED_TONE },
  connected: { text: 'Connected', tone: CONNECTED_TONE },
  disconnected: { text: 'Unplugged', tone: 'text-fg-tertiary' },
};

function resolveChargingState(status: VehicleStatus | null | undefined): ChargingState {
  if (isCharging(status)) return 'charging';
  if (!isPlugStateKnown(status)) return 'unknown';
  if (!isVehiclePluggedIn(status)) return 'disconnected';
  const chargerState = status?.charger_state?.toLowerCase();
  if (chargerState === 'done') return 'complete';
  return chargerState === 'standby' ? 'standby' : 'connected';
}

/**
 * The plug's state in words, in a chip of its own: the state on the left, set
 * like the labels of the rows above it, and the plug on the right where those
 * rows put their values. A row of its own, since a state word has no room
 * beside a label in the narrow tiers.
 */
function ChargingStatus({ status }: { status: VehicleStatus | null | undefined }) {
  const state = resolveChargingState(status);
  if (state === 'unknown') {
    return (
      <div data-testid="overview-charging-status" data-charging-state={state}>
        <SocDatum label="Charger" value="-" reason={statusReason('The charger state', status, [], false)} />
      </div>
    );
  }
  const { text, tone } = CHARGING_STATE_COPY[state];
  const Icon = state === 'disconnected' ? PiPlugsFill : PiPlugsConnectedFill;
  return (
    <div
      data-testid="overview-charging-status"
      data-charging-state={state}
      // Sized to the narrowest tier: where all three regions share one row
      // between 34rem and 58rem the details column is a fixed 107px, so there
      // the chip trades the icon's gap, its padding, and the text size down
      // until the longest word ("Connected") fits on a line. The split tier's
      // wider column keeps the full text size.
      className={`flex min-h-10 min-w-0 items-center justify-between gap-2 rounded-lg border border-accent/15 bg-bg-surface/55 px-3 py-2 @min-[34rem]/overview:min-h-0 @min-[34rem]/overview:gap-1.5 @min-[34rem]/overview:px-2.5 @min-[34rem]/overview:py-1.5 @min-[58rem]/overview:min-h-10 @min-[58rem]/overview:gap-2 @min-[58rem]/overview:px-3 @min-[58rem]/overview:py-2 ${SPLIT_CHARGING_STATUS} ${tone}`}
    >
      <span className={`min-w-0 text-sm leading-tight @min-[34rem]/overview:text-xs @min-[58rem]/overview:text-sm ${SPLIT_CHARGING_STATUS_TEXT}`}>{text}</span>
      <Icon aria-hidden="true" className={`block h-4 w-4 shrink-0 @min-[34rem]/overview:h-3.5 @min-[34rem]/overview:w-3.5 @min-[58rem]/overview:h-4 @min-[58rem]/overview:w-4 ${SPLIT_CHARGING_STATUS_ICON}`} />
    </div>
  );
}

function VehicleLabel({
  className,
  value,
  tone,
  targetTirePressurePsi,
}: {
  className: string;
  value: string;
  tone: ReturnType<typeof getTireHealthTone>;
  targetTirePressurePsi?: number | null | undefined;
}) {
  return (
    <Tooltip
      className={`absolute z-30 -translate-x-1/2 -translate-y-1/2 ${className}`}
      content={<TireHealthTooltipContent targetTirePressurePsi={targetTirePressurePsi} />}
      contentClassName="w-64 rounded-xl border-border/80 bg-bg-elevated/95 px-3 py-3 text-xs shadow-2xl backdrop-blur"
    >
      <span
        data-testid="overview-tire-label"
        className={`inline-flex whitespace-nowrap rounded-lg border bg-bg-elevated/90 py-1 font-mono leading-none text-fg shadow-sm backdrop-blur ${tireHealthBorderClass(tone)}`}
        style={{
          fontSize: 'clamp(0.5625rem, 2.125cqw, 0.6875rem)',
          paddingInline: 'clamp(0.25rem, 1.54cqw, 0.5rem)',
        }}
      >
        {value}
      </span>
    </Tooltip>
  );
}

function LockLabel({ className, locked, title }: { className: string; locked: boolean | null | undefined; title?: string }) {
  const known = locked !== null && locked !== undefined;
  const unlocked = known && locked === false;
  const Icon = unlocked ? Unlock : Lock;
  // `h-6 w-6` is SMALL_END_BADGE_REM: the unit is centered by this width when the badge sits at an end.
  return (
    <span
      title={title}
      className={`absolute z-30 inline-flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border shadow-sm backdrop-blur ${unlocked ? 'border-accent/60 bg-bg-elevated/90 text-accent' : known ? 'border-status-positive/60 bg-bg-elevated/90 text-status-positive' : 'border-border bg-bg-elevated/60 text-fg-tertiary'} ${className}`}
    >
      <Icon className="h-3.5 w-3.5" />
    </span>
  );
}

function ClosureLabel({ className, closed, locked, title, icon, description }: {
  className: string;
  closed: boolean | null | undefined;
  locked?: boolean | null | undefined;
  title: string;
  icon?: React.ComponentType<{ className?: string }> | undefined;
  description?: string | undefined;
}) {
  const known = closed !== null && closed !== undefined;
  const open = known && closed === false;
  const Icon = icon ?? (open ? PackageOpen : Package);
  const stateLabel = known ? (open ? 'open' : 'closed') : 'unavailable';
  // Custom closure glyphs carry more detail than the stock icons, so they get a larger badge.
  // `h-9 w-9` is LARGE_END_BADGE_REM: the unit is centered by this width when the badge sits at an end.
  const size = icon ? 'h-9 w-9' : 'h-6 w-6';
  const tone = open
    ? icon ? 'border-status-danger bg-status-danger text-fg-on-accent' : 'border-accent/60 bg-bg-elevated/90 text-accent'
    : known ? 'border-status-positive/60 bg-bg-elevated/90 text-status-positive' : 'border-border bg-bg-elevated/60 text-fg-tertiary';
  const badge = (
    <span
      role="img"
      aria-label={`${title}: ${stateLabel}`}
      tabIndex={icon ? 0 : undefined}
      className={`inline-flex ${size} items-center justify-center rounded-full border shadow-sm backdrop-blur focus:outline-none focus-visible:ring-1 focus-visible:ring-accent ${tone}`}
    >
      <Icon className={icon ? 'h-6 w-6' : 'h-3.5 w-3.5'} />
    </span>
  );
  const positioned = `absolute z-30 -translate-x-1/2 -translate-y-1/2 ${className}`;
  if (!icon) {
    return (
      <span
        title={`${title}: ${stateLabel}`}
        className={`${positioned} inline-flex ${size} items-center justify-center rounded-full border shadow-sm backdrop-blur ${tone}`}
      >
        <Icon className="h-3.5 w-3.5" />
      </span>
    );
  }
  const meaning = !known
    ? 'No report from the vehicle yet.'
    : open
      ? `Open. Close it before driving.`
      : 'Closed and secure.';
  const lockKnown = locked !== null && locked !== undefined;
  return (
    <Tooltip
      className={positioned}
      contentClassName="w-60 rounded-xl border-border/80 bg-bg-elevated/95 px-3 py-3 text-xs shadow-2xl backdrop-blur"
      content={(
        <div className="space-y-1.5" data-testid="closure-tooltip">
          <div className="flex items-center gap-2 font-medium text-fg">
            <span
              className={`inline-block h-2 w-2 rounded-full ${open ? 'bg-status-danger' : known ? 'bg-status-positive' : 'bg-fg-tertiary'}`}
              aria-hidden="true"
            />
            {title} {stateLabel}
          </div>
          <p className="text-fg-secondary">{description} {meaning}</p>
          {lockKnown ? (
            <p className="flex items-center gap-1.5 text-fg-tertiary">
              {locked ? <Lock className="h-3 w-3" aria-hidden="true" /> : <Unlock className="h-3 w-3" aria-hidden="true" />}
              {locked ? 'Locked' : 'Unlocked'}
            </p>
          ) : null}
        </div>
      )}
    >
      {badge}
    </Tooltip>
  );
}

const LOCK_STATE_COPY: Record<VehicleLocks['state'], { headline: string; badge: string; dot: string }> = {
  locked: { headline: 'Locked', badge: 'border-status-positive/60 bg-bg-elevated/90 text-status-positive', dot: 'bg-status-positive' },
  unlocked: { headline: 'Unlocked', badge: 'border-accent/60 bg-bg-elevated/90 text-accent', dot: 'bg-accent' },
  unknown: { headline: 'Waiting for lock state', badge: 'border-border bg-bg-elevated/60 text-fg-tertiary', dot: 'bg-fg-tertiary' },
};

/**
 * Whether the vehicle is locked, as one icon in the panel's corner. Its
 * tooltip lists every lock the model has, so the icon needs no caption.
 */
function VehicleLockBadge({ locks }: { locks: VehicleLocks }) {
  const copy = LOCK_STATE_COPY[locks.state];
  const Icon = locks.state === 'unlocked' ? Unlock : Lock;
  return (
    <Tooltip
      side="bottom"
      align="end"
      className="absolute right-3 top-3 z-30"
      contentClassName="w-56 rounded-xl border-border/80 bg-bg-elevated/95 px-3 py-3 text-xs shadow-2xl backdrop-blur"
      content={(
        <div className="grid gap-2" data-testid="overview-lock-tooltip">
          <div className="flex items-center gap-2 font-medium text-fg">
            <span className={`inline-block h-2 w-2 rounded-full ${copy.dot}`} aria-hidden="true" />
            {copy.headline}
          </div>
          <div className="grid gap-1">
            {locks.parts.map((part) => (
              <div key={part.id} data-testid="overview-lock-row" data-locked={part.locked ?? 'unknown'} className="flex items-center justify-between gap-3">
                <span className="min-w-0 truncate text-fg-secondary">{part.label}</span>
                {part.locked === null ? (
                  <span className="shrink-0 text-fg-tertiary">No report</span>
                ) : (
                  <span className={`inline-flex shrink-0 items-center gap-1 ${part.locked ? 'text-fg-tertiary' : 'font-medium text-accent'}`}>
                    {part.locked ? <Lock className="h-3 w-3" aria-hidden="true" /> : <Unlock className="h-3 w-3" aria-hidden="true" />}
                    {part.locked ? 'Locked' : 'Unlocked'}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    >
      {/* The pseudo-element widens the touch target to 44px without growing the badge. */}
      <span
        data-testid="overview-lock-badge"
        data-lock-state={locks.state}
        role="img"
        aria-label={`Vehicle locks: ${copy.headline.toLowerCase()}`}
        tabIndex={0}
        className={`relative inline-flex h-7 w-7 items-center justify-center rounded-lg border shadow-sm backdrop-blur before:absolute before:-inset-2 before:content-[''] focus:outline-none focus-visible:ring-1 focus-visible:ring-accent ${copy.badge}`}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    </Tooltip>
  );
}

function VehicleArtFrame({
  artwork,
  fallbackSource,
  heightPx,
  widthPx,
  endBadges,
  unitTransform,
  children,
}: {
  /** The vehicle's own overhead picture, loaded once by the panel, which also picks the anchors from it. */
  artwork: ReturnType<typeof useVehicleArtwork>;
  fallbackSource?: string | null | undefined;
  heightPx: number;
  widthPx: number;
  /** Where the rear gate and frunk badges sit along the frame. */
  endBadges: VehicleEndBadges;
  /** Slides the frame so the unit, measured across those two badges, is centered in its panel. */
  unitTransform: string;
  children: React.ReactNode;
}) {
  const fallbackArtwork = useVehicleArtwork(fallbackSource);
  // Wait for the real artwork rather than flashing the packaged fallback; the
  // fallback is only for vehicles whose own artwork is missing or broken.
  const loading = artwork.isLoading;
  const frameArtworkSrc = loading ? null : artwork.src ?? fallbackArtwork.src;
  const [rotatedAspectRatio, setRotatedAspectRatio] = useState(2.25);
  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        setRotatedAspectRatio(image.naturalHeight / image.naturalWidth);
      }
    };
    if (frameArtworkSrc) image.src = frameArtworkSrc;
  }, [frameArtworkSrc]);
  const frame = resolveVehicleFrame(widthPx, heightPx, rotatedAspectRatio);
  return (
    <div
      data-testid="overview-vehicle-art-frame"
      className="relative"
      style={{
        containerType: 'inline-size',
        height: frame.height,
        width: frame.width,
        transform: unitTransform,
        '--vehicle-frame-height': `${frame.height}px`,
        '--vehicle-frame-width': `${frame.width}px`,
        '--overview-door-rise': `${frame.doorRise}px`,
        '--overview-door-spread': `${frame.doorSpread}px`,
        '--overview-door-reach-out': frame.doorRise > 0 ? '16px' : '10px',
        '--overview-door-reach-in': frame.doorRise > 0 ? '4px' : '10px',
        '--overview-rear-badge-x': `${endBadges.rearPct}%`,
        '--overview-front-badge-x': `${endBadges.frontPct}%`,
      } as React.CSSProperties}
    >
      {loading ? (
        <div className="absolute inset-0 flex items-center">
          <AssistantWave label="Loading vehicle picture" />
        </div>
      ) : frameArtworkSrc ? children : null}
    </div>
  );
}

function VehicleOverheadLayers({
  base,
  fallbackBase,
  overlays,
  darkClassName,
  vehicleName,
  isR1tFallback,
  packagedArtCenterPct,
}: {
  base: string | null | undefined;
  fallbackBase?: string | null | undefined;
  overlays: string[];
  darkClassName: string;
  vehicleName?: string | undefined;
  isR1tFallback: boolean;
  /** The frame position, in percent of its width, midway between the two end badges. */
  packagedArtCenterPct: number;
}) {
  const imageStyle = {
    height: 'var(--vehicle-frame-width)',
    width: 'var(--vehicle-frame-height)',
    left: '50%',
    transform: 'translate(-50%, -50%) rotate(90deg)',
  } as React.CSSProperties;
  const fallbackProps = {
    style: {
      ...imageStyle,
      // The packaged pictures are drawn centered on their canvas, so center
      // them midway between the rear and front badges whenever one is
      // displayed, for real and demo vehicles alike. Rivian artwork and all
      // annotations stay on their established coordinates.
      left: `${packagedArtCenterPct}%`,
      transform: isR1tFallback
        ? `translate(-50%, -50%) rotate(90deg) scaleX(${R1T_OVERVIEW_FALLBACK_CROSS_AXIS_SCALE})`
        : imageStyle.transform,
    },
  };
  const [usingFallback, setUsingFallback] = useState(false);
  return (
    <div className={`absolute inset-0 ${darkClassName}`}>
      <AuthenticatedVehicleArtwork
        source={base}
        fallbackSource={fallbackBase}
        alt={vehicleName ?? 'Rivian vehicle'}
        className="absolute left-1/2 top-1/2 max-w-none object-contain object-center"
        style={imageStyle}
        fallbackProps={fallbackProps}
        onFallbackChange={setUsingFallback}
      />
      {!usingFallback
        ? overlays.map((overlayUrl) => (
            <AuthenticatedVehicleArtwork
              key={overlayUrl}
              source={overlayUrl}
              alt=""
              className="absolute left-1/2 top-1/2 max-w-none object-contain object-center"
              style={imageStyle}
            />
          ))
        : null}
    </div>
  );
}

function formatPercent(value: number | null | undefined) {
  return value === null || value === undefined ? '-' : `${Math.round(value)}%`;
}

function formatTimeToFull(minutes: number | null | undefined) {
  if (minutes === null || minutes === undefined || minutes <= 0) return '-';
  const hours = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  if (hours === 0) return `${mins}m`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

function isCharging(status: VehicleStatus | null | undefined) {
  return isVehicleCharging(status);
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function makeTireDisplay(psi: number | null | undefined, status: string | null | undefined, targetTirePressurePsi?: number | null) {
  return {
    value: formatTireLabel(psi, status),
    tone: getTireHealthTone({ psi, status, targetPsi: targetTirePressurePsi }),
  };
}

function TireHealthTooltipContent({ targetTirePressurePsi }: { targetTirePressurePsi?: number | null | undefined }) {
  const entries = getTireHealthLegend(targetTirePressurePsi);
  return (
    <div className="grid gap-2">
      <div className="grid gap-0.5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-fg-tertiary">Tire Pressure Health</p>
        <p className="text-sm font-medium text-fg">Target: {formatPressure(targetTirePressurePsi ?? DEFAULT_TARGET_TIRE_PRESSURE_PSI)}</p>
      </div>
      {entries.map((entry) => (
        <div key={entry.tone} className="flex items-start gap-2 rounded-lg border border-border/70 bg-bg-surface/65 px-2.5 py-2">
          <span className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
            entry.tone === 'success'
              ? 'bg-status-positive/12 text-status-positive'
              : entry.tone === 'warning'
                ? 'bg-status-warning/12 text-status-warning'
                : 'bg-status-danger/12 text-status-danger'
          }`}>
            {entry.tone === 'success' ? <CheckCircle2 className="h-3.5 w-3.5" /> : entry.tone === 'warning' ? <TriangleAlert className="h-3.5 w-3.5" /> : <CircleAlert className="h-3.5 w-3.5" />}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-medium text-fg">{entry.label}</span>
              <span className="font-mono text-[11px] text-fg-tertiary">{entry.rangeLabel}</span>
            </div>
            <p className="text-[11px] text-fg-secondary">{entry.detail}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

registerWidget({
  componentType: 'custom',
  definitionId: 'overview.vehicle',
  title: 'Vehicle Overview',
  defaultSize: { w: 12, h: 7 },
  minSize: { w: 8, h: 6 },
  defaultOptions: {},
  dataRequirements: (instance) => getOverviewStatRequirements(resolveOverviewStatIds(instance.options?.stats)),
  component: OverviewVehicleWidget,
});
