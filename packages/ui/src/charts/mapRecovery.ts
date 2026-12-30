/** Waits before each automatic retry of a map that failed to load. */
export const MAP_RETRY_DELAYS_MS = [2_000, 6_000, 15_000] as const;
/** How long a visible map waits for the browser to hand back a lost drawing context. */
export const MAP_CONTEXT_RESTORE_WAIT_MS = 1_000;
/** Retries count together until this much time passes without one. */
const RETRY_WINDOW_MS = 60_000;
/** Asking again does not change these answers. */
const PERMANENT_STATUSES = new Set([400, 403, 404]);

interface TileCoordinate { x: number; y: number; z: number }

interface RefreshableMap {
  getSource(id: string): unknown;
  refreshTiles?(sourceId: string, tiles: TileCoordinate[]): void;
}

/**
 * Only a vector tile can be asked for again on its own. MapLibre fails to draw a
 * raster tile refreshed before it ever loaded, and refreshing a whole vector
 * source never asks for its failed tiles.
 */
function canRefreshTiles(map: RefreshableMap, sourceId: string) {
  const source = map.getSource(sourceId) as { type?: string } | undefined;
  return map.refreshTiles !== undefined && source?.type === 'vector';
}

export interface MapResourceFailure {
  /** HTTP status, 0 when the request never got an answer, undefined when the answer could not be read. */
  status?: number | undefined;
  sourceId?: string | undefined;
  url?: string | undefined;
  /** Set when one tile failed and not its whole source. */
  tile?: TileCoordinate | undefined;
}

interface MapRecoveryActions {
  /** Replaces the map with a new one. */
  rebuild(): void;
  /** The map is waiting to be drawn again. */
  onWaiting(): void;
  /** Nothing is left to try. */
  onGiveUp(): void;
}

/**
 * Brings back a map that would otherwise stay blank. MapLibre asks for a style,
 * a source, or a tile once, so one that fails while the map loads stays missing.
 * A browser can also take away the WebGL context (iOS does so for a page in the
 * background or when memory is short) and never give it back.
 */
export function createMapRecovery({ rebuild, onWaiting, onGiveUp }: MapRecoveryActions) {
  let attempts = 0;
  let lastAttemptAt = Number.NEGATIVE_INFINITY;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let contextTimer: ReturnType<typeof setTimeout> | null = null;
  let rebuildPending = false;
  let failedTiles = new Map<string, TileCoordinate[]>();
  /** A tile that only a new map can ask for again. */
  let fixedTileFailed = false;
  let tileDrawn = false;
  let gaveUp = false;
  let contextLost = false;

  const retriedRecently = () => attempts > 0 && Date.now() - lastAttemptAt < RETRY_WINDOW_MS;
  const nextDelay = () => MAP_RETRY_DELAYS_MS[retriedRecently() ? attempts : 0];
  const countAttempt = () => {
    attempts = retriedRecently() ? attempts + 1 : 1;
    lastAttemptAt = Date.now();
  };

  /** A map that shows most of its tiles is worth more than one that starts over. */
  const needsRebuild = () => rebuildPending || (fixedTileFailed && !tileDrawn);

  function retry(map: RefreshableMap) {
    retryTimer = null;
    const tiles = [...failedTiles].filter(([sourceId]) => canRefreshTiles(map, sourceId));
    failedTiles = new Map();
    // Getting the context back loads everything again.
    if (contextLost) return;
    if (needsRebuild()) {
      countAttempt();
      rebuild();
      return;
    }
    fixedTileFailed = false;
    if (tiles.length === 0) return;
    countAttempt();
    for (const [sourceId, coordinates] of tiles) map.refreshTiles?.(sourceId, coordinates);
  }

  function rebuildForContext() {
    contextTimer = null;
    if (nextDelay() === undefined) {
      onGiveUp();
      return;
    }
    countAttempt();
    rebuild();
  }

  // A hidden page may not get a context at all, so wait until it is looked at.
  function waitForContext() {
    if (!contextLost || contextTimer !== null || document.visibilityState === 'hidden') return;
    contextTimer = setTimeout(rebuildForContext, MAP_CONTEXT_RESTORE_WAIT_MS);
  }

  function stopWaitingForContext() {
    contextLost = false;
    document.removeEventListener('visibilitychange', waitForContext);
    if (contextTimer !== null) clearTimeout(contextTimer);
    contextTimer = null;
  }

  return {
    retriedRecently,
    /** The map on screen is about to be replaced, so it is still loading. */
    rebuildPending: needsRebuild,
    /** The basemap is missing and retrying did not help. */
    gaveUp: () => gaveUp,
    /**
     * One basemap tile is in, so a missing one leaves a hole and not a blank map.
     * Returns whether the map had been given up on.
     */
    tileDrawn(): boolean {
      const recovered = gaveUp;
      tileDrawn = true;
      gaveUp = false;
      return recovered;
    },
    /** Plans a retry for a failed request. Returns false when the map stays blank without it. */
    resourceFailed(map: RefreshableMap, { status, sourceId, url, tile }: MapResourceFailure): boolean {
      // Not a failed request, but a complaint about the style itself.
      if (status === undefined && sourceId === undefined) return true;
      // Icons go missing without their sprite; the map does not.
      if (!tile && url?.includes('/sprites/')) return true;
      const delay = status !== undefined && PERMANENT_STATUSES.has(status) ? undefined : nextDelay();
      if (delay === undefined && retryTimer === null) {
        if (tile ? tileDrawn : sourceId === undefined) return true;
        gaveUp = true;
        return false;
      }
      if (tile && sourceId && canRefreshTiles(map, sourceId)) failedTiles.set(sourceId, [...failedTiles.get(sourceId) ?? [], tile]);
      else if (tile) fixedTileFailed = true;
      else rebuildPending = true;
      retryTimer ??= setTimeout(() => retry(map), delay);
      return true;
    },
    /** The basemap comes from somewhere else now, so tiles drawn before do not count. */
    basemapReplaced() {
      tileDrawn = false;
    },
    contextLost() {
      contextLost = true;
      tileDrawn = false;
      onWaiting();
      document.addEventListener('visibilitychange', waitForContext);
      waitForContext();
    },
    /** `usable` is false when the map was lost before it had anything to restore. */
    contextRestored(usable: boolean) {
      stopWaitingForContext();
      if (!usable) rebuildForContext();
    },
    /** The map is gone. Its retries still count toward the next one. */
    stop() {
      stopWaitingForContext();
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
      rebuildPending = false;
      fixedTileFailed = false;
      failedTiles = new Map();
      tileDrawn = false;
      gaveUp = false;
    },
    /** Someone asked for another try, so the count starts over. */
    reset() {
      attempts = 0;
    },
  };
}
