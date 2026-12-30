import * as React from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';
import type { BasemapStyleDescriptor, MapStylePreference } from '@riviamigo/types';
import { CHART_COLORS } from './ChartProvider';
import { cn } from '../lib/utils';
import { MapLoadingState } from './MapLoadingState';
import { createMapRecovery } from './mapRecovery';
import { useDocumentPalette } from '../hooks/useDocumentPalette';
import { useDocumentTheme } from '../hooks/useDocumentTheme';
import { resolveBasemapThemeColors, themeBasemapStyle, type BasemapStyleLike } from '../lib/basemapTheme';
import { isAbortError, reportClientError } from '../lib/clientDiagnostics';
import { useThemeRevision } from '../lib/themeRuntime';
import mapLibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

export interface LatLng { lat: number; lng: number; }

export interface TripMapRoute {
  id: string;
  track: LatLng[];
  color?: string;
  /**
   * A CSS custom property (such as `--rm-drive-wave-line`) to take the color
   * from instead of `color`. It is read again when the theme changes.
   */
  colorVar?: string;
  /**
   * Palette slot (`--rm-map-route-N`) to draw the route with when no `color` or
   * `colorVar` is set. Without it, the color follows the route's position in
   * the list, which shifts as other routes appear or disappear.
   */
  colorIndex?: number;
  /** Line width in pixels; defaults to the standard route width. */
  width?: number;
  /** Line opacity from 0 to 1; defaults to the standard route opacity. */
  opacity?: number;
  /** Set to false to draw the route without framing it. */
  fit?: boolean;
}

/** Content pinned to a map location, such as a stop along a route. */
export interface TripMapMarker {
  id: string;
  point: LatLng;
  content: React.ReactNode;
}

/**
 * What the camera frames. `fit-routes` frames the routes, the pinned markers,
 * and the focus point; `follow-focus` keeps the focus point centered and
 * draws the rest without reframing.
 */
export type TripMapCamera = 'fit-routes' | 'follow-focus';

export interface TripMapFitPadding { top: number; right: number; bottom: number; left: number }

export type MapStyleMode = 'dark' | 'light';

/** Resolved by the application data layer before the chart is rendered. */
export interface BasemapConfig {
  enabled: boolean;
  provider_preference?: string;
  resolved_provider?: string;
  revision: string;
  styles?: BasemapStyleDescriptor[];
  attributions?: Array<{ label: string; url?: string | null }>;
  // Legacy fields are retained for consumers upgrading alongside the API.
  carto_api_key_missing?: boolean;
  light_url?: string;
  dark_url?: string;
  attribution?: string | null;
  attribution_url?: string | null;
}

export interface TripMapChartProps {
  track: LatLng[];
  routes?: TripMapRoute[];
  selectedRouteIds?: string[];
  onRouteClick?: (routeId: string) => void;
  /**
   * Called with the map's canvas right after each frame is drawn, while the
   * drawing buffer is still intact, so an overlay can copy what is beneath it.
   */
  onRenderFrame?: ((canvas: HTMLCanvasElement) => void) | undefined;
  activePoint?: LatLng | null;
  /**
   * Keeps the map centered on one marked point, such as the vehicle's current
   * location. With a focus point the map renders even when there are no
   * routes; routes, when present, still decide the initial fit.
   */
  focusPoint?: LatLng | null;
  /** Zoom used when centering on `focusPoint` without routes. */
  focusZoom?: number;
  /**
   * Custom marker content drawn at `focusPoint` instead of the default dot,
   * for example a small vehicle image. It is pinned to the map, so it stays
   * on the location while the map is panned.
   */
  focusMarker?: React.ReactNode;
  /** Clockwise degrees from north applied to `focusMarker` (a compass heading). */
  focusRotation?: number | null | undefined;
  /**
   * Camera behavior. Left unset, routes are framed when there are any and the
   * focus point is followed otherwise. With neither routes nor markers there
   * is nothing to frame, so the focus point is always followed.
   */
  camera?: TripMapCamera | undefined;
  /**
   * Reframes fitted routes when it changes, instead of whenever their
   * geometry does. Use it for a route that is redrawn as the vehicle moves.
   */
  fitKey?: string | undefined;
  /** Space kept clear around fitted routes, for overlays drawn over the map. */
  fitPadding?: number | TripMapFitPadding | undefined;
  /** Closest zoom a fit may reach, so a short route does not fill the map. */
  fitMaxZoom?: number | undefined;
  /** Extra content pinned to map locations. Drawn beneath `focusMarker`. */
  markers?: TripMapMarker[] | undefined;
  /** Copy shown when there is neither a route nor a focus point. */
  emptyLabel?: string | undefined;
  /**
   * The routes are still being fetched. Shows the loading state in place of
   * `emptyLabel`, and keeps it up until the first tiles are drawn, so it does
   * not blink out between fetching the routes and drawing the map.
   */
  loading?: boolean | undefined;
  /**
   * Collapse the basemap credits behind a small info button, for maps too
   * narrow to show the full line without covering the map.
   */
  compactAttribution?: boolean;
  /**
   * Corner for the compact credits button. Top-left keeps the bottom edge free
   * for an overlay drawn along it.
   */
  compactAttributionPlacement?: 'bottom-right' | 'top-left';
  startPoint?: LatLng;
  endPoint?: LatLng;
  height?: number;
  className?: string;
  mapStyle?: MapStyleMode;
  mapStylePreference?: MapStylePreference;
  /** Bearer token used only for Riviamigo's same-origin basemap proxy. */
  accessToken?: string | null;
  /** Resolved basemap policy. UI never performs API requests. */
  basemapConfig?: BasemapConfig | null | undefined;
  /** Optional connected-wrapper error copy. */
  basemapError?: string | null;
  /** Retries configuration in the connected wrapper, not in this presentation component. */
  onBasemapRetry?: () => void;
  mapLoader?: typeof loadMapLibre;
}

interface MarkerApi {
  setLngLat(lngLat: [number, number]): MarkerApi;
  setRotation(rotation: number): MarkerApi;
  addTo(map: unknown): MarkerApi;
  remove(): void;
}

type MarkerConstructor = new (options: {
  element: HTMLElement;
  anchor?: 'center';
  rotationAlignment?: 'map' | 'viewport';
  pitchAlignment?: 'map' | 'viewport';
}) => MarkerApi;

interface MapSourceApi {
  setData(data: unknown): void;
}

interface MapApi {
  remove(): void;
  on(event: string, cb: (event?: unknown) => void): void;
  on(event: string, layerId: string, cb: (event?: unknown) => void): void;
  off(event: string, cb: (event?: unknown) => void): void;
  resize(): void;
  fitBounds(bounds: [[number, number], [number, number]], options?: { padding?: number | TripMapFitPadding; animate?: boolean; maxZoom?: number }): void;
  jumpTo?(options: { center: [number, number]; zoom?: number }): void;
  easeTo?(options: { center: [number, number]; zoom?: number; duration?: number }): void;
  getZoom?(): number;
  addSource(id: string, source: unknown): void;
  getSource(id: string): MapSourceApi | undefined;
  removeSource(id: string): void;
  addLayer(layer: unknown): void;
  getLayer(id: string): unknown;
  removeLayer(id: string): void;
  setPaintProperty(layerId: string, name: string, value: unknown): void;
  getCanvas(): HTMLCanvasElement;
  setStyle(style: unknown, options?: BasemapStyleOptions): void;
  triggerRepaint?(): void;
  refreshTiles?(sourceId: string, tiles: Array<{ x: number; y: number; z: number }>): void;
  setPitch?(pitch: number): void;
  setBearing?(bearing: number): void;
  dragRotate?: { enable(): void; disable(): void };
}

/**
 * Edge overlays (the credits) sit 0.25rem in from the visible edge. A host that
 * draws the map wider than the frame showing it, and clips the overflow, sets
 * `--rm-map-overlay-inset-x` to the clipped width on each side.
 */
const OVERLAY_EDGE_INSET = 'calc(var(--rm-map-overlay-inset-x, 0px) + 0.25rem)';
const OVERLAY_MAX_WIDTH = 'calc(100% - 2 * var(--rm-map-overlay-inset-x, 0px) - 0.5rem)';

const FALLBACK_ROUTE_COLORS = [
  CHART_COLORS.sky,
  CHART_COLORS.emerald,
  CHART_COLORS.violet,
  CHART_COLORS.rose,
  CHART_COLORS.amber,
  CHART_COLORS.danger,
];
const FALLBACK_ACTIVE_POINT_COLOR = CHART_COLORS.warning;
const ACTIVE_POINT_SOURCE_ID = 'trip-active-point';
const ACTIVE_POINT_LAYER_ID = 'trip-active-point-layer';
const ROUTE_SOURCE_ID = 'trip-routes';
const ROUTE_LAYER_ID = 'trip-routes-line';
const ROUTE_HIT_LAYER_ID = 'trip-routes-hit';
const BASEMAP_PROXY_PLACEHOLDER_ORIGIN = 'https://riviamigo.invalid';
const MAP_TILES_UNAVAILABLE = 'Map tiles unavailable';
/**
 * Slow upstream tiles can legitimately take several seconds. Resource errors
 * raised while a style is still loading are only surfaced once this deadline
 * passes without MapLibre reaching `idle`.
 */
export const MAP_TILE_LOAD_TIMEOUT_MS = 20_000;
/** Avoid flashing the loading indicator for fast loads and cached style swaps. */
export const MAP_TILE_LOADING_INDICATOR_DELAY_MS = 250;
/** Maps shorter than this, such as the Overview card, get the compact loading state. */
const COMPACT_LOADING_BELOW_PX = 300;
const DEFAULT_FOCUS_ZOOM = 14;
const DEFAULT_FIT_PADDING = 48;
const CAMERA_EASE_MS = 600;

export const NEUTRAL_BASEMAP_CONFIG: BasemapConfig = {
  enabled: false,
  revision: 'neutral',
  dark_url: '',
  light_url: '',
  attribution: null,
  attribution_url: null,
};

function resolveStyleDescriptor(basemap: BasemapConfig, preference: MapStylePreference, mode: MapStyleMode) {
  const descriptors = basemap.styles ?? [];
  const follow = descriptors.find((descriptor) => descriptor.id === 'follow-theme');
  const selected = descriptors.find((descriptor) => descriptor.id === preference) ?? follow;
  if (selected) return { descriptor: selected, url: mode === 'dark' ? selected.dark_url : selected.light_url };
  return { descriptor: undefined, url: mode === 'dark' ? basemap.dark_url ?? '' : basemap.light_url ?? '' };
}

function buildMapLibreStyle(mode: MapStyleMode, basemap: BasemapConfig, preference: MapStylePreference = 'follow-theme') {
  if (!basemap.enabled) {
    return {
      version: 8 as const,
      sources: {},
      layers: [{
        id: 'neutral-background',
        type: 'background' as const,
        paint: { 'background-color': getCssColor('--rm-bg-elevated', CHART_COLORS.muted) },
      }],
    };
  }
  const { descriptor, url } = resolveStyleDescriptor(basemap, preference, mode);
  if (descriptor?.kind === 'style' && url) return url;
  return {
    version: 8 as const,
    sources: {
      'carto-base': {
        type: 'raster' as const,
        tiles: [url],
        tileSize: 256,
        attribution: basemap.attributions?.map((item) => item.label).join(' | ') ?? basemap.attribution ?? '',
      },
    },
    layers: [{ id: 'background', type: 'raster' as const, source: 'carto-base' }],
  };
}

interface BasemapStyleOptions {
  transformStyle: (previous: unknown, next: BasemapStyleLike) => BasemapStyleLike;
}

/**
 * "Follow appearance" on a vector provider is repainted from the active
 * theme's tokens. Explicitly chosen presets keep the provider's stock look,
 * and raster providers (Carto) cannot be recolored per layer.
 *
 * The tokens describe the document's own theme, so a forced map mode that
 * differs from it (the Overview's dark map in a light app) keeps the stock
 * style for the mode it asked for instead of painting a light ground.
 */
function isThemedBasemap(basemap: BasemapConfig, preference: MapStylePreference, mode: MapStyleMode, documentMode: MapStyleMode) {
  if (!basemap.enabled || mode !== documentMode) return false;
  const { descriptor, url } = resolveStyleDescriptor(basemap, preference, mode);
  return descriptor?.id === 'follow-theme' && descriptor.kind === 'style' && Boolean(url);
}

/** The provider style JSON a themed basemap was painted from. */
interface StockBasemapStyle {
  url: string;
  mode: MapStyleMode;
  style: BasemapStyleLike;
}

type StockBasemapListener = (stock: StockBasemapStyle) => void;

function basemapStyleOptions(
  basemap: BasemapConfig,
  preference: MapStylePreference,
  mode: MapStyleMode,
  documentMode: MapStyleMode,
  onStockStyle: StockBasemapListener,
): BasemapStyleOptions | undefined {
  if (!isThemedBasemap(basemap, preference, mode, documentMode)) return undefined;
  const { url } = resolveStyleDescriptor(basemap, preference, mode);
  // Tokens are read when the style JSON arrives, so the transform always
  // paints from the theme that is active at that moment. The stock JSON is
  // kept so later palette changes can repaint without reloading the style.
  return {
    transformStyle: (_previous, next) => {
      onStockStyle({ url, mode, style: structuredClone(next) });
      return themeBasemapStyle(next, resolveBasemapThemeColors(mode), mode);
    },
  };
}

function applyBasemapStyle(
  map: MapApi,
  mode: MapStyleMode,
  basemap: BasemapConfig,
  preference: MapStylePreference,
  documentMode: MapStyleMode,
  onStockStyle: StockBasemapListener,
) {
  const style = buildMapLibreStyle(mode, basemap, preference);
  const options = basemapStyleOptions(basemap, preference, mode, documentMode, onStockStyle);
  if (options) map.setStyle(style, options);
  else map.setStyle(style);
}

/**
 * Repaints the loaded basemap from the current tokens in place. Palette and
 * custom-theme changes keep the same provider style, so reloading it would
 * only drop and re-add the route overlays. A stock (forced-mismatch) style is
 * never repainted, because the tokens do not describe its mode.
 */
function repaintThemedBasemap(
  map: MapApi,
  stock: StockBasemapStyle | null,
  basemap: BasemapConfig,
  preference: MapStylePreference,
  mode: MapStyleMode,
  documentMode: MapStyleMode,
) {
  if (!stock || stock.mode !== mode || !isThemedBasemap(basemap, preference, mode, documentMode)) return;
  if (stock.url !== resolveStyleDescriptor(basemap, preference, mode).url) return;
  const themed = themeBasemapStyle(stock.style, resolveBasemapThemeColors(mode), mode);
  for (const layer of themed.layers ?? []) {
    if (!layer.paint || !map.getLayer(layer.id)) continue;
    for (const [property, value] of Object.entries(layer.paint)) {
      map.setPaintProperty(layer.id, property, value);
    }
  }
}

/** Where the tiles come from. Vector styles of one provider share their tiles. */
function basemapTileSource(basemap: BasemapConfig, mode: MapStyleMode, preference: MapStylePreference) {
  const { descriptor, url } = resolveStyleDescriptor(basemap, preference, mode);
  return descriptor?.kind === 'style' ? `style|${basemap.resolved_provider ?? ''}` : `raster|${url}`;
}

function basemapSignature(basemap: BasemapConfig, mode: MapStyleMode, preference: MapStylePreference, documentMode: MapStyleMode) {
  const resolved = resolveStyleDescriptor(basemap, preference, mode);
  const themed = isThemedBasemap(basemap, preference, mode, documentMode) ? 'themed' : 'stock';
  return `${mode}|${preference}|${basemap.enabled}|${basemap.revision}|${resolved.url}|${resolved.descriptor?.kind ?? 'raster'}|${themed}`;
}

/**
 * Whether the main pointer is a finger. Such a device gets cooperative
 * gestures: one finger scrolls the page past the map and two pan or zoom it.
 */
export function prefersTouchMapGestures(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches;
}

export async function loadMapLibre() {
  const maplibregl = await import('maplibre-gl');
  maplibregl.setWorkerUrl(mapLibreWorkerUrl);
  await import('maplibre-gl/dist/maplibre-gl.css');
  return maplibregl;
}

/**
 * Lazy-loads MapLibre GL to avoid bundling it in SSR/test contexts.
 * The map renders one or more trip polylines.
 */
export function TripMapChart({
  track,
  routes,
  selectedRouteIds = [],
  onRouteClick,
  onRenderFrame,
  activePoint,
  focusPoint = null,
  focusZoom = DEFAULT_FOCUS_ZOOM,
  focusMarker,
  focusRotation = null,
  camera,
  fitKey,
  fitPadding,
  fitMaxZoom,
  markers,
  emptyLabel = 'No route points in this period',
  loading = false,
  compactAttribution = false,
  compactAttributionPlacement = 'bottom-right',
  height = 320,
  className,
  mapStyle = 'dark',
  mapStylePreference = 'follow-theme',
  accessToken = null,
  basemapConfig,
  basemapError = null,
  onBasemapRetry,
  mapLoader = loadMapLibre,
}: TripMapChartProps) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const mapRef = React.useRef<MapApi | null>(null);
  const isLoadedRef = React.useRef(false);
  const lastRouteSignatureRef = React.useRef<string>('');
  const onRouteClickRef = React.useRef(onRouteClick);
  const onRenderFrameRef = React.useRef(onRenderFrame);
  const latestRoutesRef = React.useRef<TripMapRoute[]>([]);
  const latestSelectedRouteIdsRef = React.useRef<string[]>([]);
  const markerConstructorRef = React.useRef<MarkerConstructor | null>(null);
  const focusMarkerRef = React.useRef<MarkerApi | null>(null);
  const [focusMarkerElement] = React.useState<HTMLDivElement | null>(
    () => (typeof document === 'undefined' ? null : document.createElement('div')),
  );
  const [mapLoaded, setMapLoaded] = React.useState(false);
  const [attributionOpen, setAttributionOpen] = React.useState(false);
  const [customFocusMarkerShown, setCustomFocusMarkerShown] = React.useState(false);
  const hasFocusMarker = focusMarker !== undefined && focusMarker !== null;
  // A focus point is drawn with the same dot as a scrubbed active point unless
  // custom marker content is pinned there instead.
  const markerPoint = activePoint ?? (customFocusMarkerShown ? null : focusPoint);
  const latestActivePointRef = React.useRef<LatLng | null | undefined>(markerPoint);
  const focusPointRef = React.useRef<LatLng | null>(focusPoint);
  const focusZoomRef = React.useRef(focusZoom);
  const focusRotationRef = React.useRef(0);
  focusRotationRef.current = typeof focusRotation === 'number' && Number.isFinite(focusRotation) ? focusRotation : 0;
  const fitRef = React.useRef({ key: fitKey, padding: fitPadding, maxZoom: fitMaxZoom });
  fitRef.current = { key: fitKey, padding: fitPadding, maxZoom: fitMaxZoom };
  const markersRef = React.useRef(markers);
  markersRef.current = markers;
  /** Zoom the map had while following, restored when a fit is left. */
  const followZoomRef = React.useRef<number | null>(null);
  // What a keyed framing depends on: the route (by its key) and the room kept
  // clear around it, so a changed overlay reframes as a changed route does.
  const fitSignature = fitKey === undefined ? undefined : `${fitKey}|${serializePadding(fitPadding)}`;
  const fitSignatureRef = React.useRef(fitSignature);
  fitSignatureRef.current = fitSignature;
  /** The `fitSignature` the camera last framed. */
  const lastFitKeyRef = React.useRef<string | undefined>(undefined);
  const latestVisibleRouteSignatureRef = React.useRef<string>('');
  const activePointFrameRef = React.useRef<number | null>(null);
  const lastActivePointRef = React.useRef<LatLng | null>(null);
  const accessTokenRef = React.useRef<string | null>(accessToken);
  const basemap = basemapConfig ?? NEUTRAL_BASEMAP_CONFIG;
  const basemapRef = React.useRef<BasemapConfig>(basemap);
  const mapStyleRef = React.useRef<MapStyleMode>(mapStyle);
  const mapStylePreferenceRef = React.useRef<MapStylePreference>(mapStylePreference);
  const appliedBasemapSignatureRef = React.useRef('');
  const tileSource = basemapTileSource(basemap, mapStyle, mapStylePreference);
  const tileSourceRef = React.useRef(tileSource);
  const [mapError, setMapError] = React.useState<string | null>(null);
  const [mapRetryVersion, setMapRetryVersion] = React.useState(0);
  // Tiles are "loading" from map creation (and every style swap or retry)
  // until MapLibre reports `idle`: style, sources, and visible tiles rendered.
  const tilesLoadingRef = React.useRef(true);
  const tileLoadTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [tilesLoading, setTilesLoading] = React.useState(true);
  const [showTilesLoading, setShowTilesLoading] = React.useState(false);
  // Set while the routes load and kept until the first tiles finish (or
  // fail), so one loading state covers both waits.
  const [loadingCarried, setLoadingCarried] = React.useState(false);
  const palette = useDocumentPalette();
  const isDark = useDocumentTheme();
  const themeRevision = useThemeRevision();
  // The mode the document's theme tokens describe; a themed basemap needs it to match `mapStyle`.
  const documentMode: MapStyleMode = isDark ? 'dark' : 'light';
  const documentModeRef = React.useRef<MapStyleMode>(documentMode);
  const stockBasemapRef = React.useRef<StockBasemapStyle | null>(null);
  const rememberStockBasemap = React.useCallback<StockBasemapListener>((stock) => {
    stockBasemapRef.current = stock;
  }, []);
  // A forced-mode map is themed only while the document shares its mode, so
  // this flips (and the style is re-applied) when the app theme changes.
  const themedAppearance = isThemedBasemap(basemap, mapStylePreference, mapStyle, documentMode);

  React.useEffect(() => {
    accessTokenRef.current = accessToken;
  }, [accessToken]);

  React.useEffect(() => {
    basemapRef.current = basemap;
  }, [basemap]);

  React.useEffect(() => {
    mapStyleRef.current = mapStyle;
    mapStylePreferenceRef.current = mapStylePreference;
    documentModeRef.current = documentMode;
  }, [documentMode, mapStyle, mapStylePreference]);

  const routeList = React.useMemo(
    () => (routes?.length ? routes : [{ id: 'trip', track }]).filter((route) => route.track.length > 1),
    [routes, track],
  );
  const hasMapContent = routeList.length > 0 || focusPoint !== null;
  const routesLoading = loading && !hasMapContent;
  if (routesLoading && !loadingCarried) setLoadingCarried(true);
  else if (loadingCarried && !loading && !hasMapContent) setLoadingCarried(false);
  // With nothing to frame, the focus point is all there is to follow.
  const hasFitTargets = routeList.length > 0 || (markers?.length ?? 0) > 0;
  const effectiveCamera: TripMapCamera = hasFitTargets
    ? camera ?? (routeList.length > 0 ? 'fit-routes' : 'follow-focus')
    : 'follow-focus';
  const cameraRef = React.useRef<TripMapCamera>(effectiveCamera);
  cameraRef.current = effectiveCamera;
  const selectedRouteIdSet = React.useMemo(() => new Set(selectedRouteIds), [selectedRouteIds]);
  const visibleRoutes = React.useMemo(
    () => (selectedRouteIds.length > 0
      ? routeList.filter((route) => selectedRouteIdSet.has(route.id))
      : routeList),
    [routeList, selectedRouteIdSet, selectedRouteIds.length],
  );
  const visibleRouteSignature = React.useMemo(
    () => visibleRoutes.map((route) => `${route.id}:${route.track.length}:${serializePoint(route.track[0])}:${serializePoint(route.track.at(-1))}`).join('|'),
    [visibleRoutes],
  );

  React.useEffect(() => {
    onRouteClickRef.current = onRouteClick;
  }, [onRouteClick]);

  React.useEffect(() => {
    onRenderFrameRef.current = onRenderFrame;
  }, [onRenderFrame]);

  React.useEffect(() => {
    latestRoutesRef.current = visibleRoutes;
    latestSelectedRouteIdsRef.current = selectedRouteIds;
    latestActivePointRef.current = markerPoint;
    latestVisibleRouteSignatureRef.current = visibleRouteSignature;
    focusPointRef.current = focusPoint;
    focusZoomRef.current = focusZoom;
  }, [focusPoint, focusZoom, markerPoint, selectedRouteIds, visibleRouteSignature, visibleRoutes]);

  const clearTileLoadTimeout = React.useCallback(() => {
    if (tileLoadTimeoutRef.current !== null) {
      clearTimeout(tileLoadTimeoutRef.current);
      tileLoadTimeoutRef.current = null;
    }
  }, []);

  const beginTileLoad = React.useCallback(() => {
    clearTileLoadTimeout();
    tilesLoadingRef.current = true;
    setTilesLoading(true);
    setMapError(null);
    const giveUp = () => {
      tileLoadTimeoutRef.current = null;
      if (!tilesLoadingRef.current) return;
      // A hidden page draws nothing, so time spent hidden says nothing about the tiles.
      if (document.visibilityState === 'hidden') {
        tileLoadTimeoutRef.current = setTimeout(giveUp, MAP_TILE_LOAD_TIMEOUT_MS);
        return;
      }
      tilesLoadingRef.current = false;
      setTilesLoading(false);
      setLoadingCarried(false);
      setMapError(MAP_TILES_UNAVAILABLE);
    };
    tileLoadTimeoutRef.current = setTimeout(giveUp, MAP_TILE_LOAD_TIMEOUT_MS);
  }, [clearTileLoadTimeout]);

  const finishTileLoad = React.useCallback(() => {
    if (!tilesLoadingRef.current) return;
    clearTileLoadTimeout();
    tilesLoadingRef.current = false;
    setTilesLoading(false);
    setLoadingCarried(false);
    // Transient resource errors during the load were deferred; the map
    // reached a complete render, so none of them should block it now.
    setMapError(null);
  }, [clearTileLoadTimeout]);

  const failTileLoad = React.useCallback(() => {
    clearTileLoadTimeout();
    tilesLoadingRef.current = false;
    setTilesLoading(false);
    setLoadingCarried(false);
    setMapError(MAP_TILES_UNAVAILABLE);
  }, [clearTileLoadTimeout]);

  React.useEffect(() => clearTileLoadTimeout, [clearTileLoadTimeout]);

  const recovery = React.useMemo(() => createMapRecovery({
    rebuild: () => setMapRetryVersion((version) => version + 1),
    onWaiting: beginTileLoad,
    onGiveUp: failTileLoad,
  }), [beginTileLoad, failTileLoad]);

  React.useEffect(() => {
    if (!tilesLoading) {
      setShowTilesLoading(false);
      return;
    }
    const timer = setTimeout(() => setShowTilesLoading(true), MAP_TILE_LOADING_INDICATOR_DELAY_MS);
    return () => clearTimeout(timer);
  }, [tilesLoading]);

  // ── Map creation — runs once when the first routes become available ─────────
  // The map instance is kept alive for the lifetime of the component.  Style
  // changes (dark↔light) are applied via setStyle() on the existing instance
  // rather than destroying and recreating the map, which avoids losing the
  // in-GPU tile cache and triggering a "WebGL context was lost" error.
  React.useEffect(() => {
    if (!containerRef.current || !hasMapContent || mapRef.current) return;

    let cancelled = false;
    beginTileLoad();

    (async () => {
      try {
        const maplibregl = await mapLoader();

        if (cancelled || !containerRef.current) return;
        markerConstructorRef.current = (maplibregl as { Marker?: MarkerConstructor }).Marker ?? null;

        const routeStart = routeList[0]?.track[0];
        const following = cameraRef.current === 'follow-focus' && focusPointRef.current !== null;
        const firstPoint = following ? focusPointRef.current : routeStart ?? focusPointRef.current;
        if (!firstPoint) return;

        const initialBasemap = basemapRef.current;
        const initialMapStyle = mapStyleRef.current;
        const initialMapStylePreference = mapStylePreferenceRef.current;
        const initialDocumentMode = documentModeRef.current;
        appliedBasemapSignatureRef.current = basemapSignature(initialBasemap, initialMapStyle, initialMapStylePreference, initialDocumentMode);
        // The constructor cannot transform a fetched style, so a themed
        // basemap is applied through setStyle() right after construction.
        const initialStyleOptions = basemapStyleOptions(
          initialBasemap,
          initialMapStylePreference,
          initialMapStyle,
          initialDocumentMode,
          rememberStockBasemap,
        );
        const initialStyle = buildMapLibreStyle(initialMapStyle, initialBasemap, initialMapStylePreference);
        const map = new maplibregl.Map({
          container: containerRef.current!,
          ...(initialStyleOptions ? {} : { style: initialStyle }),
          center: [firstPoint.lng, firstPoint.lat],
          zoom: routeStart && !following ? 12 : focusZoomRef.current,
          // trackResize (default on) keeps the canvas in step with its container, even if it is replaced.
          attributionControl: false,
          transformRequest: (url: string) => {
            try {
              const requestUrl = new URL(url, window.location.origin);
              const placeholderProxyRequest = requestUrl.origin === BASEMAP_PROXY_PLACEHOLDER_ORIGIN
                && requestUrl.pathname.startsWith('/v1/external/basemap/');
              const sameOriginProxyRequest = requestUrl.origin === window.location.origin
                && requestUrl.pathname.startsWith('/v1/external/basemap/');
              if (placeholderProxyRequest || sameOriginProxyRequest) {
                const token = accessTokenRef.current;
                const firstPartyUrl = placeholderProxyRequest
                  ? `${window.location.origin}${requestUrl.pathname}${requestUrl.search}${requestUrl.hash}`
                  : url;
                return token ? { url: firstPartyUrl, headers: { Authorization: `Bearer ${token}` }, credentials: 'same-origin' } : { url: firstPartyUrl, credentials: 'same-origin' };
              }
            } catch {
              // MapLibre will surface malformed source URLs through its normal error event.
            }
            return { url };
          },
          // Keep more tiles in the GPU cache to survive style swaps.
          maxTileCacheSize: 512,
          // On a touch screen one finger scrolls the page and two move the
          // map, so a map in a scrolling page does not trap the scroll. Mouse
          // and trackpad keep their usual drag and wheel zoom.
          cooperativeGestures: prefersTouchMapGestures(),
        }) as MapApi;

        mapRef.current = map;
        if (initialStyleOptions) map.setStyle(initialStyle, initialStyleOptions);

        map.on('error', (event) => {
          const details = mapLibreErrorDetails(event);
          // MapLibre aborts in-flight resources during an intentional style
          // replacement. Those requests must not leave a stale failure overlay.
          if (isAbortError(details.error)) return;
          reportClientError(details.error, {
            event: 'maplibre.error',
            area: 'map',
            operation: 'map-resource-load',
            status: details.status,
            provider: basemapRef.current.resolved_provider,
            style: mapStylePreferenceRef.current,
            resourceKind: details.resourceKind,
            sourceId: details.sourceId,
            url: details.url,
            severity: 'error',
          });
          // While the style and its first tiles are still loading, a single
          // slow or failed resource is not an outage. Keep the loading state;
          // the load timeout decides if the map never becomes usable.
          const loading = tilesLoadingRef.current;
          if (loading || recovery.retriedRecently()) {
            if (recovery.resourceFailed(map, details) || loading) return;
          }
          if (basemapRef.current.enabled) setMapError(MAP_TILES_UNAVAILABLE);
        });

        map.on('sourcedata', (event) => {
          if (!isRecord(event) || !isRecord(event.tile) || event.tile.state !== 'loaded') return;
          if (event.sourceId === ROUTE_SOURCE_ID || event.sourceId === ACTIVE_POINT_SOURCE_ID) return;
          if (recovery.tileDrawn()) setMapError(null);
        });

        map.on('idle', () => {
          if (recovery.rebuildPending()) return;
          finishTileLoad();
          if (recovery.gaveUp() && basemapRef.current.enabled) setMapError(MAP_TILES_UNAVAILABLE);
        });

        // A map without its context has no style to update until it is back.
        let completeWhenLost = false;
        let cameraWhenLost = cameraRef.current;
        map.on('webglcontextlost', () => {
          completeWhenLost = isLoadedRef.current && !tilesLoadingRef.current && !recovery.rebuildPending();
          cameraWhenLost = cameraRef.current;
          isLoadedRef.current = false;
          recovery.contextLost();
        });
        map.on('webglcontextrestored', () => {
          const signature = basemapSignature(basemapRef.current, mapStyleRef.current, mapStylePreferenceRef.current, documentModeRef.current);
          // MapLibre can only give back what it had finished loading.
          const usable = completeWhenLost
            && signature === appliedBasemapSignatureRef.current
            && cameraWhenLost === cameraRef.current;
          recovery.contextRestored(usable);
          if (!usable) return;
          // MapLibre puts the map back as it was; catch up on what changed meanwhile.
          const onRestored = () => {
            map.off('style.load', onRestored);
            isLoadedRef.current = true;
            syncRoutes(map, latestRoutesRef.current, latestSelectedRouteIdsRef.current, onRouteClickRef, latestVisibleRouteSignatureRef.current);
            lastActivePointRef.current = null;
            syncActivePoint(map, latestActivePointRef.current, lastActivePointRef);
            repaintThemedBasemap(map, stockBasemapRef.current, basemapRef.current, mapStylePreferenceRef.current, mapStyleRef.current, documentModeRef.current);
            const point = focusPointRef.current;
            if (cameraRef.current === 'follow-focus' && point) map.jumpTo?.({ center: [point.lng, point.lat] });
          };
          map.on('style.load', onRestored);
        });

        map.on('render', () => {
          onRenderFrameRef.current?.(map.getCanvas());
        });

        map.on('load', () => {
          if (!mapRef.current) return;

          isLoadedRef.current = true;
          setMapLoaded(true);
          lastRouteSignatureRef.current = '';
          syncRoutes(
            mapRef.current,
            latestRoutesRef.current,
            latestSelectedRouteIdsRef.current,
            onRouteClickRef,
            latestVisibleRouteSignatureRef.current,
          );
          syncActivePoint(mapRef.current, latestActivePointRef.current, lastActivePointRef);
          applyPerspective(map, basemapRef.current, mapStylePreferenceRef.current);
          // Configuration can arrive after the map is constructed but before
          // its initial style loads. Reapply it after route sync; the regular
          // style-load handler below restores the route source after the swap.
          const currentSignature = basemapSignature(
            basemapRef.current,
            mapStyleRef.current,
            mapStylePreferenceRef.current,
            documentModeRef.current,
          );
          if (currentSignature !== appliedBasemapSignatureRef.current) {
            appliedBasemapSignatureRef.current = currentSignature;
            const restoreAfterInitialSwap = () => {
              map.off('style.load', restoreAfterInitialSwap);
              lastRouteSignatureRef.current = '';
              syncRoutes(
                map,
                latestRoutesRef.current,
                latestSelectedRouteIdsRef.current,
                onRouteClickRef,
                latestVisibleRouteSignatureRef.current,
              );
              lastActivePointRef.current = null;
              syncActivePoint(map, latestActivePointRef.current, lastActivePointRef);
              applyPerspective(map, basemapRef.current, mapStylePreferenceRef.current);
            };
            map.on('style.load', restoreAfterInitialSwap);
            beginTileLoad();
            applyBasemapStyle(map, mapStyleRef.current, basemapRef.current, mapStylePreferenceRef.current, documentModeRef.current, rememberStockBasemap);
            map.triggerRepaint?.();
          } else {
            // The theme can change while the first style is still loading.
            repaintThemedBasemap(map, stockBasemapRef.current, basemapRef.current, mapStylePreferenceRef.current, mapStyleRef.current, documentModeRef.current);
          }
          requestAnimationFrame(() => {
            mapRef.current?.resize();
          });
        });
      } catch (error) {
        if (cancelled) return;
        reportClientError(error, {
          event: 'maplibre.initialization_failed',
          area: 'map',
          operation: 'map-initialize',
          provider: basemapRef.current.resolved_provider,
          style: mapStylePreferenceRef.current,
          severity: 'error',
        });
        failTileLoad();
      }
    })();

    return () => {
      cancelled = true;
      recovery.stop();
      clearTileLoadTimeout();
      isLoadedRef.current = false;
      setMapLoaded(false);
      lastRouteSignatureRef.current = '';
      // A rebuilt map has to be framed again, even for the same route.
      lastFitKeyRef.current = undefined;
      focusMarkerRef.current?.remove();
      focusMarkerRef.current = null;
      setCustomFocusMarkerShown(false);
      // A removed map's error must not flash over the next one.
      setMapError(null);
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
    // Only run when the first routes (or focus point) arrive — NOT on mapStyle
    // change so that toggling dark/light doesn't destroy the map instance.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapLoader, mapRetryVersion, !hasMapContent]);

  // Follow the focus point unless routes are being framed instead.
  const focusLat = focusPoint?.lat;
  const focusLng = focusPoint?.lng;
  React.useEffect(() => {
    if (!isLoadedRef.current || !mapRef.current) return;
    if (focusLat === undefined || focusLng === undefined || effectiveCamera !== 'follow-focus') return;
    mapRef.current.jumpTo?.({ center: [focusLng, focusLat] });
  }, [focusLat, focusLng, effectiveCamera]);

  // Switching between following and framing moves the camera once. The zoom
  // in use while following is kept, so leaving a fit returns to it.
  const previousCameraRef = React.useRef<TripMapCamera>(effectiveCamera);
  React.useEffect(() => {
    const previous = previousCameraRef.current;
    previousCameraRef.current = effectiveCamera;
    const map = mapRef.current;
    if (!isLoadedRef.current || !map || previous === effectiveCamera) return;
    const animate = !prefersReducedMotion();
    if (effectiveCamera === 'fit-routes') {
      followZoomRef.current = map.getZoom?.() ?? null;
      lastFitKeyRef.current = fitSignatureRef.current;
      fitCamera(map, latestRoutesRef.current, animate);
      return;
    }
    const point = focusPointRef.current;
    if (!point) return;
    const target = { center: [point.lng, point.lat] as [number, number], zoom: followZoomRef.current ?? focusZoomRef.current };
    if (animate && map.easeTo) map.easeTo({ ...target, duration: CAMERA_EASE_MS });
    else map.jumpTo?.(target);
  }, [effectiveCamera]);

  // A map with a `fitKey` reframes when the key or the padding changes while
  // it is framing, not whenever its routes are redrawn.
  React.useEffect(() => {
    const map = mapRef.current;
    if (!mapLoaded || !map || fitSignature === undefined || effectiveCamera !== 'fit-routes') return;
    const previous = lastFitKeyRef.current;
    if (previous === fitSignature) return;
    lastFitKeyRef.current = fitSignature;
    // A new map opens already framed; after that the camera moves to the new frame.
    fitCamera(map, latestRoutesRef.current, previous !== undefined && !prefersReducedMotion());
  }, [mapLoaded, fitSignature, effectiveCamera]);

  // Pin custom focus marker content. DOM markers live outside the map style,
  // so they survive light/dark and basemap swaps without re-adding.
  const hasFocusPoint = focusLat !== undefined && focusLng !== undefined;
  React.useEffect(() => {
    const MarkerCtor = markerConstructorRef.current;
    const map = mapRef.current;
    const point = focusPointRef.current;
    if (!mapLoaded || !map || !hasFocusMarker || !hasFocusPoint || !point || !focusMarkerElement || !MarkerCtor) return;
    const marker = new MarkerCtor({
      element: focusMarkerElement,
      anchor: 'center',
      rotationAlignment: 'map',
      pitchAlignment: 'map',
    });
    marker.setLngLat([point.lng, point.lat]);
    marker.setRotation(focusRotationRef.current);
    marker.addTo(map);
    // Above any pinned `markers`, whenever those are added.
    focusMarkerElement.style.zIndex = '2';
    focusMarkerRef.current = marker;
    setCustomFocusMarkerShown(true);
    return () => {
      marker.remove();
      if (focusMarkerRef.current === marker) focusMarkerRef.current = null;
      setCustomFocusMarkerShown(false);
    };
  }, [focusMarkerElement, hasFocusMarker, hasFocusPoint, mapLoaded]);

  React.useEffect(() => {
    const marker = focusMarkerRef.current;
    if (!marker || focusLat === undefined || focusLng === undefined) return;
    marker.setLngLat([focusLng, focusLat]);
    marker.setRotation(focusRotationRef.current);
  }, [customFocusMarkerShown, focusLat, focusLng, focusRotation]);

  React.useEffect(() => {
    if (tileSourceRef.current === tileSource) return;
    tileSourceRef.current = tileSource;
    recovery.basemapReplaced();
  }, [recovery, tileSource]);

  // ── Style swap — update tiles in place without destroying the map ─────────
  // setStyle() clears all sources/layers, so we re-sync routes once the new
  // style has loaded.  We register the handler here and clean it up if the
  // effect re-fires (rapid dark/light toggle) before it fires.
  React.useEffect(() => {
    if (!isLoadedRef.current || !mapRef.current) return;
    // Two styles can share a source, and MapLibre keeps one that failed.
    if (recovery.gaveUp() || recovery.rebuildPending()) {
      recovery.reset();
      setMapRetryVersion((version) => version + 1);
      return;
    }

    const map = mapRef.current;

    function onStyleLoad() {
      isLoadedRef.current = true;
      lastRouteSignatureRef.current = '';
      syncRoutes(
        map,
        latestRoutesRef.current,
        latestSelectedRouteIdsRef.current,
        onRouteClickRef,
        latestVisibleRouteSignatureRef.current,
      );
      lastActivePointRef.current = null;
      syncActivePoint(map, latestActivePointRef.current, lastActivePointRef);
      applyPerspective(map, basemap, mapStylePreference);
    }

    map.on('style.load', onStyleLoad);
    // `themedAppearance` (not the document mode itself) decides whether the
    // style must be swapped, so a theme change never reloads a stock style.
    appliedBasemapSignatureRef.current = basemapSignature(basemap, mapStyle, mapStylePreference, documentModeRef.current);
    beginTileLoad();
    applyBasemapStyle(map, mapStyle, basemap, mapStylePreference, documentModeRef.current, rememberStockBasemap);
    // An unchanged style diff may not schedule a frame; force one so `idle`
    // always follows and the loading state cannot wait for the timeout.
    map.triggerRepaint?.();

    return () => {
      map.off('style.load', onStyleLoad);
    };
  }, [basemap, beginTileLoad, mapStyle, mapStylePreference, recovery, rememberStockBasemap, themedAppearance]);

  // Palette and custom-theme changes repaint a themed basemap in place.
  React.useEffect(() => {
    if (!isLoadedRef.current || !mapRef.current) return;
    repaintThemedBasemap(mapRef.current, stockBasemapRef.current, basemapRef.current, mapStylePreferenceRef.current, mapStyleRef.current, documentModeRef.current);
  }, [palette, themeRevision]);

  // A new map, because MapLibre skips a style it already has and so would not
  // ask again for whatever failed.
  const retryMap = React.useCallback(() => {
    recovery.reset();
    setMapError(null);
    setMapRetryVersion((version) => version + 1);
  }, [recovery]);

  // Sync routes whenever routes or selection changes
  React.useEffect(() => {
    if (!isLoadedRef.current || !mapRef.current) return;

    const map = mapRef.current;
    if (map.getLayer('neutral-background')) {
      map.setPaintProperty('neutral-background', 'background-color', getCssColor('--rm-bg-elevated', CHART_COLORS.muted));
    }
    // A map kept open by its focus point clears a route that has ended.
    if (routeList.length === 0 && !map.getSource(ROUTE_SOURCE_ID)) return;
    syncRoutes(map, visibleRoutes, selectedRouteIds, onRouteClickRef, visibleRouteSignature);
  }, [palette, themeRevision, selectedRouteIds, visibleRouteSignature, visibleRoutes]);

  React.useEffect(() => {
    if (!isLoadedRef.current || !mapRef.current) return;
    if (activePointFrameRef.current !== null) {
      cancelAnimationFrame(activePointFrameRef.current);
    }

    activePointFrameRef.current = requestAnimationFrame(() => {
      activePointFrameRef.current = null;
      const map = mapRef.current;
      if (!map) return;
      syncActivePoint(map, markerPoint, lastActivePointRef);
    });

    return () => {
      if (activePointFrameRef.current !== null) {
        cancelAnimationFrame(activePointFrameRef.current);
      }
    };
  }, [markerPoint, isDark, palette, themeRevision]);

  function syncRoutes(
    map: MapApi,
    nextRoutes: TripMapRoute[],
    nextSelectedRouteIds: string[],
    routeClickRef: React.MutableRefObject<TripMapChartProps['onRouteClick']>,
    nextRouteSignature: string,
  ) {
    const routeColors = getRouteColors();
    const paletteColor = (route: TripMapRoute, index: number) => {
      const slot = route.colorIndex ?? index;
      return routeColors[((slot % routeColors.length) + routeColors.length) % routeColors.length]!;
    };
    const geojson = {
      type: 'FeatureCollection' as const,
      features: nextRoutes.map((route, index) => ({
        type: 'Feature' as const,
        geometry: {
          type: 'LineString' as const,
          coordinates: route.track.map((point) => [point.lng, point.lat]),
        },
        properties: {
          id: route.id,
          color: route.color?.trim()
            || (route.colorVar ? getCssColor(route.colorVar, paletteColor(route, index)) : paletteColor(route, index)),
          selected: nextSelectedRouteIds.includes(route.id),
          ...(route.width === undefined ? {} : { width: route.width }),
          ...(route.opacity === undefined ? {} : { opacity: route.opacity }),
        },
      })),
    };

    const source = map.getSource(ROUTE_SOURCE_ID);
    if (source) {
      source.setData(geojson);
    } else {
      map.addSource(ROUTE_SOURCE_ID, { type: 'geojson', data: geojson });
    }

    if (!map.getLayer(ROUTE_LAYER_ID)) {
      map.addLayer({
        id: ROUTE_LAYER_ID,
        type: 'line',
        source: ROUTE_SOURCE_ID,
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['coalesce', ['get', 'width'], ['case', ['boolean', ['get', 'selected'], false], 5, 3]],
          'line-opacity': ['coalesce', ['get', 'opacity'], 0.9],
        },
      });
    }

    if (!map.getLayer(ROUTE_HIT_LAYER_ID)) {
      map.addLayer({
        id: ROUTE_HIT_LAYER_ID,
        type: 'line',
        source: ROUTE_SOURCE_ID,
        paint: {
          'line-color': 'transparent',
          'line-width': 18,
          'line-opacity': 0,
        },
      });

      map.on('click', ROUTE_HIT_LAYER_ID, (event) => {
        const id = (event as { features?: Array<{ properties?: { id?: unknown } }> } | undefined)
          ?.features?.[0]?.properties?.id;
        if (typeof id === 'string') routeClickRef.current?.(id);
      });
      map.on('mouseenter', ROUTE_HIT_LAYER_ID, () => {
        map.getCanvas().style.cursor = routeClickRef.current ? 'pointer' : '';
      });
      map.on('mouseleave', ROUTE_HIT_LAYER_ID, () => {
        map.getCanvas().style.cursor = '';
      });
    }

    if (nextRoutes.length === 0) {
      lastRouteSignatureRef.current = nextRouteSignature;
      return;
    }

    // A map with a `fitKey` is framed by its own effect when the key changes,
    // so a route redrawn as the vehicle moves along it does not reframe here.
    if (fitRef.current.key !== undefined) return;
    const shouldRefit = lastRouteSignatureRef.current !== nextRouteSignature;
    if (shouldRefit) {
      if (cameraRef.current === 'fit-routes') {
        fitCamera(map, nextRoutes, false);
        map.resize();
      }
      lastRouteSignatureRef.current = nextRouteSignature;
    }

  }

  /** Frames the routes, the pinned markers, and the focus point when there is one. */
  function fitCamera(map: MapApi, routesToFit: TripMapRoute[], animate: boolean) {
    const points = routesToFit.filter((route) => route.fit !== false).flatMap((route) => route.track);
    for (const marker of markersRef.current ?? []) points.push(marker.point);
    if (focusPointRef.current) points.push(focusPointRef.current);
    if (points.length === 0) return;
    const { padding, maxZoom } = fitRef.current;
    map.fitBounds(getPointBounds(points), {
      padding: padding ?? DEFAULT_FIT_PADDING,
      animate,
      ...(maxZoom === undefined ? {} : { maxZoom }),
    });
  }

  const attributionId = React.useId();
  const attributionLinks = (
    <>
      {basemap.attributions?.map((item, index) => <React.Fragment key={`${item.label}-${index}`}>{index > 0 ? ' · ' : ''}{item.url ? <a href={item.url} target="_blank" rel="noopener noreferrer" className="hover:text-fg">{item.label}</a> : item.label}</React.Fragment>)}
      {!basemap.attributions?.length && (basemap.attribution_url ? <a href={basemap.attribution_url} target="_blank" rel="noopener noreferrer" className="hover:text-fg">{basemap.attribution}</a> : basemap.attribution)}
    </>
  );

  const mapFailed = Boolean(mapError || basemapError);
  // Routes loading, then tiles loading; the same element stays mounted
  // across the hand-off so the wave keeps running instead of restarting.
  const showMapLoading = hasMapContent ? !mapFailed && (loadingCarried || showTilesLoading) : routesLoading;
  // The default map is rounded; a caller's className leaves clipping to its parent.
  const overlayRounding = className === undefined ? 'rounded-xl' : undefined;

  return (
    <div className="relative">
      {hasMapContent ? (
        <>
          {focusMarkerElement && hasFocusMarker ? <MapPortal target={focusMarkerElement}>{focusMarker}</MapPortal> : null}
          {mapLoaded && mapRef.current && markerConstructorRef.current
            ? markers?.map((marker) => (
              <PinnedMarker key={marker.id} map={mapRef.current!} Marker={markerConstructorRef.current!} point={marker.point}>
                {marker.content}
              </PinnedMarker>
            ))
            : null}
          <div
            ref={containerRef}
            style={{ height }}
            className={className ?? 'w-full rounded-xl overflow-hidden'}
          />
          {basemap.enabled && ((basemap.attributions?.length ?? 0) > 0 || basemap.attribution) ? (
            compactAttribution ? (
              <div
                className={compactAttributionPlacement === 'top-left'
                  ? 'absolute top-1 flex flex-row-reverse items-start justify-end gap-1'
                  : 'absolute bottom-1 flex items-end justify-end gap-1'}
                style={compactAttributionPlacement === 'top-left'
                  ? { left: OVERLAY_EDGE_INSET, maxWidth: OVERLAY_MAX_WIDTH }
                  : { right: OVERLAY_EDGE_INSET, maxWidth: OVERLAY_MAX_WIDTH }}
              >
                {attributionOpen ? (
                  <div id={attributionId} className="rounded bg-bg/90 px-1.5 py-0.5 text-right text-[10px] leading-snug text-fg-tertiary">
                    {attributionLinks}
                  </div>
                ) : null}
                <button
                  type="button"
                  aria-label={attributionOpen ? 'Hide map credits' : 'Show map credits'}
                  aria-expanded={attributionOpen}
                  aria-controls={attributionOpen ? attributionId : undefined}
                  onClick={() => setAttributionOpen((open) => !open)}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-bg/80 text-fg-tertiary hover:text-fg focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                >
                  <Info className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <div className="absolute bottom-1 rounded bg-bg/80 px-1.5 py-0.5 text-right text-[10px] text-fg-tertiary" style={{ right: OVERLAY_EDGE_INSET, maxWidth: OVERLAY_MAX_WIDTH }}>
                {attributionLinks}
              </div>
            )
          ) : null}
        </>
      ) : (
        <div
          style={{ height }}
          className={cn(
            'flex items-center justify-center p-4 text-center text-sm text-fg-tertiary',
            className ?? 'w-full rounded-xl border border-border bg-bg-elevated',
          )}
        >
          {routesLoading ? null : emptyLabel}
        </div>
      )}
      {showMapLoading ? (
        <MapLoadingState
          compact={height < COMPACT_LOADING_BELOW_PX}
          // Tile loads already waited before showing it; route loads have not.
          delayed={!hasMapContent}
          className={overlayRounding}
        />
      ) : null}
      {hasMapContent && mapFailed ? (
        <div className={cn('absolute inset-0 flex items-center justify-center bg-bg/70 p-4 text-center', overlayRounding)}>
          <div className="rounded-lg border border-border bg-bg-elevated px-3 py-2 text-xs text-fg-secondary shadow-lg">
            <p>{basemapError ?? mapError}</p>
            {(basemapError ? onBasemapRetry : mapError ? retryMap : undefined) ? (
              <button
                type="button"
                onClick={() => {
                  if (basemapError) onBasemapRetry?.();
                  else retryMap();
                }}
                className="mt-1 font-medium text-accent hover:underline"
              >
                Retry
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The one place map content is portalled into a MapLibre marker element. */
function MapPortal({ target, children }: { target: HTMLElement; children: React.ReactNode }) {
  return createPortal(children, target);
}

/**
 * Pins content to a map location with a DOM marker. It stays upright and the
 * same size however the map is turned or zoomed.
 */
function PinnedMarker({ map, Marker, point, children }: {
  map: MapApi;
  Marker: MarkerConstructor;
  point: LatLng;
  children: React.ReactNode;
}) {
  const [element] = React.useState(() => {
    const created = document.createElement('div');
    created.style.zIndex = '1';
    return created;
  });
  const markerRef = React.useRef<MarkerApi | null>(null);
  const pointRef = React.useRef(point);
  pointRef.current = point;
  React.useEffect(() => {
    const marker = new Marker({ element, anchor: 'center', rotationAlignment: 'viewport', pitchAlignment: 'viewport' });
    marker.setLngLat([pointRef.current.lng, pointRef.current.lat]);
    marker.addTo(map);
    markerRef.current = marker;
    return () => {
      marker.remove();
      markerRef.current = null;
    };
  }, [Marker, element, map]);
  React.useEffect(() => {
    markerRef.current?.setLngLat([point.lng, point.lat]);
  }, [point.lat, point.lng]);
  return <MapPortal target={element}>{children}</MapPortal>;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

function mapLibreErrorDetails(event: unknown): {
  error: unknown;
  status?: number | undefined;
  resourceKind?: string | undefined;
  sourceId?: string | undefined;
  url?: string | undefined;
  tile?: { x: number; y: number; z: number } | undefined;
} {
  if (!isRecord(event)) return { error: event };

  const nestedError = isRecord(event.error) ? event.error : undefined;
  const status = finiteNumber(event.status) ?? (nestedError ? finiteNumber(nestedError.status) : undefined);
  const url = firstString(event.url, nestedError?.url, event.resource, event.source);
  const sourceId = firstString(event.sourceId, nestedError?.sourceId);
  const resourceKind = firstString(event.resourceType, nestedError?.resourceType, event.type);
  const tileId = isRecord(event.tile) && isRecord(event.tile.tileID) ? event.tile.tileID.canonical : undefined;

  return {
    error: nestedError ?? event.error ?? event,
    status,
    resourceKind,
    sourceId,
    url,
    tile: isRecord(tileId) ? { x: Number(tileId.x), y: Number(tileId.y), z: Number(tileId.z) } : undefined,
  };
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && value.length > 0);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function syncActivePoint(
  map: MapApi,
  point: LatLng | null | undefined,
  lastPointRef: React.MutableRefObject<LatLng | null>,
) {
  if (!point) {
    lastPointRef.current = null;
    if (map.getLayer(ACTIVE_POINT_LAYER_ID)) map.removeLayer(ACTIVE_POINT_LAYER_ID);
    if (map.getSource(ACTIVE_POINT_SOURCE_ID)) map.removeSource(ACTIVE_POINT_SOURCE_ID);
    return;
  }

  const previousPoint = lastPointRef.current;
  if (
    previousPoint
    && previousPoint.lat === point.lat
    && previousPoint.lng === point.lng
    && map.getLayer(ACTIVE_POINT_LAYER_ID)
  ) {
    map.setPaintProperty(ACTIVE_POINT_LAYER_ID, 'circle-color', getCssColor('--rm-accent', FALLBACK_ACTIVE_POINT_COLOR));
    map.setPaintProperty(ACTIVE_POINT_LAYER_ID, 'circle-stroke-color', getCssColor('--rm-bg-surface', CHART_COLORS.muted));
    return;
  }

  lastPointRef.current = point;

  const geojson = {
    type: 'Feature' as const,
    geometry: {
      type: 'Point' as const,
      coordinates: [point.lng, point.lat],
    },
    properties: {},
  };

  const source = map.getSource(ACTIVE_POINT_SOURCE_ID);
  if (source) {
    source.setData(geojson);
  } else {
    map.addSource(ACTIVE_POINT_SOURCE_ID, { type: 'geojson', data: geojson });
  }

  if (!map.getLayer(ACTIVE_POINT_LAYER_ID)) {
    map.addLayer({
      id: ACTIVE_POINT_LAYER_ID,
      type: 'circle',
      source: ACTIVE_POINT_SOURCE_ID,
      paint: {
        'circle-radius': 6,
        'circle-color': getCssColor('--rm-accent', FALLBACK_ACTIVE_POINT_COLOR),
        'circle-stroke-width': 2,
        'circle-stroke-color': getCssColor('--rm-bg-surface', CHART_COLORS.muted),
      },
    });
  }
}

function applyPerspective(map: MapApi, basemap: BasemapConfig, preference: MapStylePreference) {
  const perspective = resolveStyleDescriptor(basemap, preference, 'light').descriptor?.perspective_3d === true;
  if (perspective) {
    map.setPitch?.(45);
    map.setBearing?.(-15);
    map.dragRotate?.enable();
  } else {
    map.setPitch?.(0);
    map.setBearing?.(0);
    map.dragRotate?.disable();
  }
}

function getRouteColors(): string[] {
  return FALLBACK_ROUTE_COLORS.map((fallbackColor, i) => getCssColor(`--rm-map-route-${i}`, fallbackColor));
}

function getCssColor(variableName: string, fallbackColor: string) {
  if (typeof document === 'undefined') return fallbackColor;

  const color = getComputedStyle(document.documentElement).getPropertyValue(variableName).trim();
  return color || fallbackColor;
}

function getPointBounds(allPoints: LatLng[]) {
  const first = allPoints[0]!;

  return allPoints.reduce(
    (bounds, point) => [[Math.min(bounds[0][0], point.lng), Math.min(bounds[0][1], point.lat)],
      [Math.max(bounds[1][0], point.lng), Math.max(bounds[1][1], point.lat)]] as [[number, number], [number, number]],
    [[first.lng, first.lat], [first.lng, first.lat]] as [[number, number], [number, number]],
  );
}

function serializePadding(padding: number | TripMapFitPadding | undefined) {
  if (padding === undefined) return '';
  return typeof padding === 'number' ? String(padding) : `${padding.top},${padding.right},${padding.bottom},${padding.left}`;
}

function serializePoint(point: LatLng | undefined) {
  return point ? `${point.lat.toFixed(5)},${point.lng.toFixed(5)}` : 'none';
}
