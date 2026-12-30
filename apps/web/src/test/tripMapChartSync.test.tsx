import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAP_TILE_LOAD_TIMEOUT_MS,
  MAP_TILE_LOADING_INDICATOR_DELAY_MS,
  TripMapChart,
  type TripMapRoute,
} from '../../../../packages/ui/src/charts/TripMapChart';
import { MAP_CONTEXT_RESTORE_WAIT_MS, MAP_RETRY_DELAYS_MS } from '../../../../packages/ui/src/charts/mapRecovery';
import { applyThemeRuntime } from '@riviamigo/ui/lib/theme';

type MapHandler = (event?: unknown) => void;

class MockMap {
  handlers = new Map<string, MapHandler[]>();
  sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
  layers = new Set<string>();
  fitBounds = vi.fn();
  resize = vi.fn();
  remove = vi.fn();
  addLayer = vi.fn((layer: { id: string }) => {
    this.layers.add(layer.id);
  });
  getLayer = vi.fn((id: string) => this.layers.has(id) ? { id } : undefined);
  removeLayer = vi.fn((id: string) => {
    this.layers.delete(id);
  });
  addSource = vi.fn((id: string, _source?: unknown) => {
    this.sources.set(id, { setData: vi.fn() });
  });
  getSource = vi.fn((id: string) => this.sources.get(id));
  removeSource = vi.fn((id: string) => {
    this.sources.delete(id);
  });
  setPaintProperty = vi.fn();
  getCanvas = vi.fn(() => ({ style: {} as CSSStyleDeclaration }));
  setStyle = vi.fn();
  triggerRepaint = vi.fn();
  setPitch = vi.fn();
  setBearing = vi.fn();
  dragRotate = { enable: vi.fn(), disable: vi.fn() };

  on = vi.fn((event: string, layerIdOrHandler: string | MapHandler, maybeHandler?: MapHandler) => {
    if (typeof layerIdOrHandler === 'function') {
      const list = this.handlers.get(event) ?? [];
      list.push(layerIdOrHandler);
      this.handlers.set(event, list);
      return;
    }
    if (maybeHandler) {
      const list = this.handlers.get(`${event}:${layerIdOrHandler}`) ?? [];
      list.push(maybeHandler);
      this.handlers.set(`${event}:${layerIdOrHandler}`, list);
    }
  });

  off = vi.fn();

  emit(event: string, payload?: unknown) {
    for (const handler of this.handlers.get(event) ?? []) {
      handler(payload);
    }
  }
}

function buildRoutes(count: number): TripMapRoute[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `trip-${index + 1}`,
    track: [
      { lat: index, lng: index },
      { lat: index + 0.1, lng: index + 0.1 },
    ],
  }));
}

const THEMED_STYLE_OPTIONS = expect.objectContaining({ transformStyle: expect.any(Function) });

const VECTOR_CONFIG = {
  enabled: true,
  provider_preference: 'openfreemap' as const,
  resolved_provider: 'openfreemap' as const,
  revision: 'vector-2',
  attributions: [],
  styles: [
    { id: 'follow-theme' as const, label: 'Follow appearance', kind: 'style' as const, light_url: '/v1/external/basemap/openfreemap/styles/positron?v=2', dark_url: '/v1/external/basemap/openfreemap/styles/dark?v=2', perspective_3d: false },
    { id: 'positron' as const, label: 'Positron', kind: 'style' as const, light_url: '/v1/external/basemap/openfreemap/styles/positron?v=2', dark_url: '/v1/external/basemap/openfreemap/styles/positron?v=2', perspective_3d: false },
  ],
};

const RASTER_CONFIG = {
  enabled: true,
  provider_preference: 'carto' as const,
  resolved_provider: 'carto' as const,
  revision: 'raster-1',
  attributions: [],
  styles: [{ id: 'follow-theme' as const, label: 'Follow appearance', kind: 'raster' as const, light_url: '/v1/external/basemap/light/{z}/{x}/{y}.png', dark_url: '/v1/external/basemap/dark/{z}/{x}/{y}.png', perspective_3d: false }],
};

interface StyleFixture { sources: Record<string, unknown>; layers: Array<{ id: string; type: string; source?: string; 'source-layer'?: string; paint?: Record<string, unknown>; layout?: Record<string, unknown> }> }

function stockStyleFixture(): StyleFixture {
  return {
    sources: { openmaptiles: { type: 'vector' } },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': 'rgb(12,12,12)' } },
      { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water', paint: { 'fill-color': 'rgb(27,27,29)' } },
      { id: 'highway_minor', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation', paint: { 'line-color': '#181818' } },
      { id: 'label_city', type: 'symbol', source: 'openmaptiles', 'source-layer': 'place', layout: { 'text-field': '{name}' }, paint: { 'text-color': 'rgb(101,101,101)', 'text-halo-width': 1 } },
      { id: 'trip-routes-line', type: 'line', source: 'trip-routes', paint: { 'line-color': ['get', 'color'] } },
    ],
  };
}

describe('TripMapChart', () => {
  // Tests run in the default dark app theme; a light map mode needs a light
  // document for its Follow appearance style to be theme-painted.
  afterEach(() => {
    applyThemeRuntime({ mode: 'dark', palette: 'classic' });
  });

  it('shows a loading indicator instead of tile errors while the first tiles load', async () => {
    const mockMap = Object.assign(new MockMap(), { refreshTiles: vi.fn() });
    mockMap.sources.set('planet', { type: 'vector', setData: vi.fn() } as never);
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        basemapConfig={{ enabled: true, resolved_provider: 'openfreemap', revision: 'vector-1' }}
        mapLoader={mapLoader as never}
      />,
    );

    expect(await screen.findByRole('status')).toHaveTextContent('Loading map');
    // The tile load already waited before showing it, so it fades in at once.
    expect(screen.getByTestId('map-loading')).toHaveClass('animate-assistant-wave-in-now');
    await act(async () => {
      mockMap.emit('error', { error: new Error('tile timed out'), status: 504, sourceId: 'planet', tile: { tileID: { canonical: { x: 1, y: 2, z: 3 } } } });
      mockMap.emit('load');
    });

    // A slow or failed tile during the initial load is logged but is not an outage.
    expect(consoleError).toHaveBeenCalled();
    expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading map');

    await act(async () => mockMap.emit('idle'));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
    consoleError.mockRestore();
  });

  it('carries the route loading state straight into the tile load', async () => {
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    const { rerender } = render(<TripMapChart routes={[]} track={[]} loading mapLoader={mapLoader as never} />);

    const loadingState = screen.getByTestId('map-loading');
    expect(screen.getByRole('status')).toHaveTextContent('Loading map');
    // Route loads have not waited yet, so it holds back 250ms before fading in.
    expect(loadingState).toHaveClass('animate-assistant-wave-in');
    expect(screen.queryByText('No route points in this period')).not.toBeInTheDocument();

    rerender(<TripMapChart routes={buildRoutes(1)} track={[]} loading={false} mapLoader={mapLoader as never} />);
    // The same element stays up, so the wave does not blink out between loads.
    expect(screen.getByTestId('map-loading')).toBe(loadingState);

    await waitFor(() => expect(mockMap.handlers.has('idle')).toBe(true));
    expect(screen.getByTestId('map-loading')).toBe(loadingState);
    await act(async () => {
      mockMap.emit('load');
      mockMap.emit('idle');
    });
    expect(screen.queryByTestId('map-loading')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('drops an old map error when the routes are fetched again', async () => {
    vi.useFakeTimers();
    try {
      const mockMap = new MockMap();
      const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
      const { rerender } = render(<TripMapChart routes={buildRoutes(1)} track={[]} mapLoader={mapLoader as never} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MAP_TILE_LOAD_TIMEOUT_MS);
      });
      expect(screen.getByText('Map tiles unavailable')).toBeInTheDocument();

      rerender(<TripMapChart routes={[]} track={[]} loading mapLoader={mapLoader as never} />);
      // Effects run before the test can look, so watch every node added instead:
      // the first frame with the new routes must not draw the old error.
      const added: Node[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) added.push(...record.addedNodes);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      rerender(<TripMapChart routes={buildRoutes(2)} track={[]} loading={false} mapLoader={mapLoader as never} />);
      for (const record of observer.takeRecords()) added.push(...record.addedNodes);
      observer.disconnect();
      expect(added.some((node) => node.textContent?.includes('Map tiles unavailable'))).toBe(false);
      expect(screen.getByTestId('map-loading')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the empty label when the routes finish loading with none', () => {
    const { rerender } = render(<TripMapChart routes={[]} track={[]} loading />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading map');

    rerender(<TripMapChart routes={[]} track={[]} loading={false} emptyLabel="Route map unavailable" />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText('Route map unavailable')).toBeInTheDocument();
  });

  it('sizes the loading state to the map', () => {
    const { rerender } = render(<TripMapChart routes={[]} track={[]} loading height={200} />);
    expect(screen.getByTestId('assistant-wave')).toHaveClass('h-10');
    expect(screen.getByText('Loading map', { selector: '[aria-hidden="true"]' })).toHaveClass('text-xs');

    rerender(<TripMapChart routes={[]} track={[]} loading height={360} />);
    expect(screen.getByTestId('assistant-wave')).toHaveClass('h-16');
    expect(screen.getByText('Loading map', { selector: '[aria-hidden="true"]' })).toHaveClass('text-sm');
  });

  it('reports tiles unavailable only after the load timeout passes without an idle map', async () => {
    vi.useFakeTimers();
    try {
      const mockMap = new MockMap();
      const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      render(
        <TripMapChart
          routes={buildRoutes(1)}
          track={[]}
          basemapConfig={{ enabled: true, resolved_provider: 'openfreemap', revision: 'vector-1' }}
          mapLoader={mapLoader as never}
        />,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(MAP_TILE_LOAD_TIMEOUT_MS - 1);
        mockMap.emit('error', { error: new Error('style request failed'), status: 503 });
      });
      expect(screen.getByRole('status')).toHaveTextContent('Loading map');
      expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByText('Map tiles unavailable')).toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();

      // Retry restarts the loading state rather than leaving the error up.
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MAP_TILE_LOADING_INDICATOR_DELAY_MS);
      });
      expect(screen.getByRole('status')).toHaveTextContent('Loading map');
      expect(mapLoader).toHaveBeenCalledTimes(2);
      consoleError.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('logs MapLibre failures after loading and retries with a new map', async () => {
    applyThemeRuntime({ mode: 'light', palette: 'classic' });
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const config = {
      enabled: true,
      resolved_provider: 'openfreemap' as const,
      revision: 'vector-1',
      attributions: [],
      styles: [{
        id: 'follow-theme' as const,
        label: 'Follow appearance',
        kind: 'style' as const,
        light_url: '/v1/external/basemap/openfreemap/styles/positron?v=1',
        dark_url: '/v1/external/basemap/openfreemap/styles/dark?v=1',
        perspective_3d: false,
      }],
    };

    render(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        basemapConfig={config}
        mapStyle="light"
        mapLoader={mapLoader as never}
      />,
    );

    await waitFor(() => expect(mapLoader).toHaveBeenCalledTimes(1));
    await act(async () => {
      mockMap.emit('load');
      mockMap.emit('idle');
      mockMap.emit('error', {
        error: new Error('style request failed'),
        status: 503,
        url: '/v1/external/basemap/openfreemap/planet/1/2/3.pbf',
        sourceId: 'planet',
        resourceType: 'Tile',
      });
    });

    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('[riviamigo][ERROR] map: maplibre.error error="Error: style request failed"'),
      expect.objectContaining({
        event: 'maplibre.error',
        status: 503,
        provider: 'openfreemap',
        resourceKind: 'Tile',
        url: '/v1/external/basemap/openfreemap/planet/<tile>.pbf',
      }),
    );
    expect(screen.getByText('Map tiles unavailable')).toBeInTheDocument();

    // MapLibre skips a style it already has, so only a new map asks again.
    mockMap.setStyle.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
    await waitFor(() => expect(mapLoader).toHaveBeenCalledTimes(2));
    expect(mockMap.remove).toHaveBeenCalledTimes(1);
    expect(mockMap.setStyle).toHaveBeenCalledWith('/v1/external/basemap/openfreemap/styles/positron?v=1', THEMED_STYLE_OPTIONS);
    consoleError.mockRestore();
  });

  it('ignores expected resource aborts during a MapLibre style swap', async () => {
    applyThemeRuntime({ mode: 'light', palette: 'classic' });
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        basemapConfig={{
          enabled: true,
          resolved_provider: 'openfreemap',
          revision: 'vector-1',
          attributions: [],
          styles: [{
            id: 'follow-theme',
            label: 'Follow appearance',
            kind: 'style',
            light_url: '/v1/external/basemap/openfreemap/styles/positron?v=1',
            dark_url: '/v1/external/basemap/openfreemap/styles/dark?v=1',
            perspective_3d: false,
          }],
        }}
        mapStyle="light"
        mapLoader={mapLoader as never}
      />,
    );

    await waitFor(() => expect(mapLoader).toHaveBeenCalledTimes(1));
    await act(async () => {
      mockMap.emit('load');
      mockMap.emit('error', { error: new DOMException('The operation was aborted', 'AbortError') });
    });

    expect(consoleError).not.toHaveBeenCalled();
    expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
    consoleError.mockRestore();
  });

  it('shows and retries the map recovery state when MapLibre initialization fails', async () => {
    const mockMap = new MockMap();
    const mapConstructor = vi.fn(function Map() { return mockMap; });
    const mapLoader = vi.fn()
      .mockRejectedValueOnce(new Error('MapLibre failed to load'))
      .mockResolvedValue({ Map: mapConstructor });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        basemapConfig={{ enabled: true, resolved_provider: 'openfreemap', revision: 'vector-1' }}
        mapLoader={mapLoader as never}
      />,
    );

    await waitFor(() => expect(screen.getByText('Map tiles unavailable')).toBeInTheDocument());
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('[riviamigo][ERROR] map: maplibre.initialization_failed error="Error: MapLibre failed to load"'),
      expect.objectContaining({ event: 'maplibre.initialization_failed', area: 'map' }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mapLoader).toHaveBeenCalledTimes(2));
    expect(mapConstructor).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it('keeps configuration failures distinct from tile failures', () => {
    render(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        basemapError="Map configuration unavailable"
        onBasemapRetry={vi.fn()}
      />,
    );

    expect(screen.getByText('Map configuration unavailable')).toBeInTheDocument();
  });

  it('maps Follow appearance to Positron in light mode and Dark in dark mode', async () => {
    applyThemeRuntime({ mode: 'light', palette: 'classic' });
    const mockMap = new MockMap();
    const mapConstructor = vi.fn(function Map(_options: unknown) { return mockMap; });
    const mapLoader = vi.fn(async () => ({ Map: mapConstructor }));
    const config = {
      enabled: true,
      provider_preference: 'openfreemap' as const,
      resolved_provider: 'openfreemap' as const,
      revision: 'vector-theme-1',
      attributions: [],
      styles: [{
        id: 'follow-theme' as const,
        label: 'Follow appearance',
        kind: 'style' as const,
        light_url: '/v1/external/basemap/openfreemap/styles/positron?v=1',
        dark_url: '/v1/external/basemap/openfreemap/styles/dark?v=1',
        perspective_3d: false,
      }],
    };
    const { rerender } = render(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        basemapConfig={config}
        mapStyle="light"
        mapStylePreference="follow-theme"
        mapLoader={mapLoader as never}
      />,
    );

    await waitFor(() => expect(mapConstructor).toHaveBeenCalledTimes(1));
    // Follow appearance is theme-painted, which the constructor cannot do.
    expect(mapConstructor.mock.calls[0]?.[0]).not.toHaveProperty('style');
    expect(mockMap.setStyle).toHaveBeenCalledWith('/v1/external/basemap/openfreemap/styles/positron?v=1', THEMED_STYLE_OPTIONS);
    await act(async () => mockMap.emit('load'));

    // The app theme follows the map mode, as it does in the product.
    act(() => applyThemeRuntime({ mode: 'dark', palette: 'classic' }));
    rerender(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        basemapConfig={config}
        mapStyle="dark"
        mapStylePreference="follow-theme"
        mapLoader={mapLoader as never}
      />,
    );

    await waitFor(() => expect(mockMap.setStyle).toHaveBeenCalledWith(
      '/v1/external/basemap/openfreemap/styles/dark?v=1',
      THEMED_STYLE_OPTIONS,
    ));
    expect(mapConstructor).toHaveBeenCalledTimes(1);
  });

  it('paints Follow appearance from theme tokens and leaves app overlays alone', async () => {
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map(_options: unknown) { return mockMap; }) }));
    render(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={VECTOR_CONFIG} mapStyle="dark" mapLoader={mapLoader as never} />);
    await waitFor(() => expect(mockMap.setStyle).toHaveBeenCalledTimes(1));

    const options = mockMap.setStyle.mock.calls[0]?.[1] as { transformStyle: (previous: unknown, next: unknown) => StyleFixture };
    const stock = stockStyleFixture();
    const themed = options.transformStyle(undefined, stock);
    const paint = (id: string) => themed.layers.find((layer) => layer.id === id)?.paint;
    expect(paint('background')?.['background-color']).not.toBe('rgb(12,12,12)');
    expect(paint('label_city')?.['text-halo-width']).toBeGreaterThan(1);
    expect(themed.layers.find((layer) => layer.id === 'trip-routes-line')).toBe(stock.layers.find((layer) => layer.id === 'trip-routes-line'));
    // The provider JSON itself is not mutated.
    expect(stock.layers[0]?.paint?.['background-color']).toBe('rgb(12,12,12)');
  });

  it('keeps explicitly chosen presets and raster providers on their stock look', async () => {
    const vectorMap = new MockMap();
    const vectorConstructor = vi.fn(function Map(_options: unknown) { return vectorMap; });
    render(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={VECTOR_CONFIG} mapStyle="light" mapStylePreference="positron" mapLoader={vi.fn(async () => ({ Map: vectorConstructor })) as never} />);
    await waitFor(() => expect(vectorConstructor).toHaveBeenCalledTimes(1));
    expect(vectorConstructor.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ style: '/v1/external/basemap/openfreemap/styles/positron?v=2' }));
    expect(vectorMap.setStyle).not.toHaveBeenCalled();

    const rasterMap = new MockMap();
    const rasterConstructor = vi.fn(function Map(_options: unknown) { return rasterMap; });
    render(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={RASTER_CONFIG} mapStyle="light" mapLoader={vi.fn(async () => ({ Map: rasterConstructor })) as never} />);
    await waitFor(() => expect(rasterConstructor).toHaveBeenCalledTimes(1));
    expect(rasterConstructor.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      style: expect.objectContaining({ sources: { 'carto-base': expect.objectContaining({ type: 'raster' }) } }),
    }));
    expect(rasterMap.setStyle).not.toHaveBeenCalled();
  });

  it('loads OpenFreeMap vector styles and applies then resets the 3D camera', async () => {
    const mockMap = new MockMap();
    const mapConstructor = vi.fn(function Map(_options: unknown) { return mockMap; });
    const mapLoader = vi.fn(async () => ({ Map: mapConstructor }));
    const config = {
      enabled: true,
      provider_preference: 'openfreemap' as const,
      resolved_provider: 'openfreemap' as const,
      revision: 'vector-1',
      attributions: [],
      styles: [
        { id: 'follow-theme' as const, label: 'Follow appearance', kind: 'style' as const, light_url: '/v1/external/basemap/openfreemap/styles/positron?v=1', dark_url: '/v1/external/basemap/openfreemap/styles/dark?v=1', perspective_3d: false },
        { id: '3d' as const, label: '3D', kind: 'style' as const, light_url: '/v1/external/basemap/openfreemap/styles/liberty?v=1', dark_url: '/v1/external/basemap/openfreemap/styles/liberty?v=1', perspective_3d: true },
      ],
    };
    const { rerender } = render(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={config} mapStylePreference="3d" mapLoader={mapLoader as never} />);
    await waitFor(() => expect(mapConstructor).toHaveBeenCalledTimes(1));
    expect(mapConstructor.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ style: '/v1/external/basemap/openfreemap/styles/liberty?v=1' }));
    await act(async () => mockMap.emit('load'));
    expect(mockMap.setPitch).toHaveBeenCalledWith(45);
    expect(mockMap.dragRotate.enable).toHaveBeenCalled();

    rerender(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={config} mapStylePreference="follow-theme" mapLoader={mapLoader as never} />);
    await act(async () => mockMap.emit('style.load'));
    expect(mockMap.setPitch).toHaveBeenCalledWith(0);
    expect(mockMap.dragRotate.disable).toHaveBeenCalled();
  });

  it('restores an unchanged active point after a style swap clears map sources', async () => {
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    const activePoint = { lat: 39.7392, lng: -104.9903 };
    const { rerender } = render(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        activePoint={activePoint}
        mapStyle="dark"
        mapLoader={mapLoader as never}
      />,
    );

    await waitFor(() => expect(mapLoader).toHaveBeenCalledTimes(1));
    await act(async () => mockMap.emit('load'));
    expect(mockMap.addSource.mock.calls.filter(([id]) => id === 'trip-active-point')).toHaveLength(1);

    rerender(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        activePoint={activePoint}
        mapStyle="light"
        mapLoader={mapLoader as never}
      />,
    );
    mockMap.sources.clear();
    mockMap.layers.clear();
    await act(async () => mockMap.emit('style.load'));

    expect(mockMap.addSource.mock.calls.filter(([id]) => id === 'trip-active-point')).toHaveLength(2);
    expect(mockMap.addLayer.mock.calls.filter(([layer]) => layer.id === 'trip-active-point-layer')).toHaveLength(2);
  });

  it('syncs the latest routes when the map load event fires after routes changed', async () => {
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));

    const { rerender } = render(
      <TripMapChart routes={buildRoutes(1)} track={[]} height={320} mapLoader={mapLoader as never} />,
    );

    await waitFor(() => {
      expect(mapLoader).toHaveBeenCalledTimes(1);
      expect(mockMap.on).toHaveBeenCalled();
    });

    rerender(
      <TripMapChart routes={buildRoutes(15)} track={[]} height={320} mapLoader={mapLoader as never} />,
    );

    await act(async () => {
      mockMap.emit('load');
    });

    expect(mockMap.addSource).toHaveBeenCalledTimes(1);
    expect(mockMap.sources.has('trip-routes')).toBe(true);
    expect(mockMap.layers.has('trip-routes-line')).toBe(true);
    expect(mockMap.layers.has('trip-routes-hit')).toBe(true);
    expect(mockMap.addSource).toHaveBeenCalledWith(
      'trip-routes',
      expect.objectContaining({ data: expect.objectContaining({ features: expect.any(Array) }) }),
    );
    const sourceCall = mockMap.addSource.mock.calls[0]?.[1] as unknown as { data: { features: unknown[] } };
    expect(sourceCall.data.features).toHaveLength(15);
    expect(mockMap.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('assigns consecutive route colors in order before cycling and preserves explicit colors', async () => {
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    const routeColors = ['#110000', '#002200', '#000033', '#444400', '#550055', '#006666'];
    routeColors.forEach((color, index) => document.documentElement.style.setProperty(`--rm-map-route-${index}`, color));
    const routes = buildRoutes(8);
    routes[2] = { ...routes[2]!, color: '#ABCDEF' };

    render(<TripMapChart routes={routes} track={[]} height={320} mapLoader={mapLoader as never} />);
    await waitFor(() => expect(mapLoader).toHaveBeenCalledTimes(1));
    await act(async () => mockMap.emit('load'));

    const sourceCall = mockMap.addSource.mock.calls.find(([id]) => id === 'trip-routes')?.[1] as unknown as {
      data: { features: Array<{ properties: { color: string } }> };
    };
    expect(sourceCall.data.features.map((feature) => feature.properties.color)).toEqual([
      routeColors[0], routeColors[1], '#ABCDEF', routeColors[3], routeColors[4], routeColors[5], routeColors[0], routeColors[1],
    ]);
    routeColors.forEach((_, index) => document.documentElement.style.removeProperty(`--rm-map-route-${index}`));
  });

  it('shows only selected routes and refits to their bounds when selection changes', async () => {
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    const routes = buildRoutes(2);

    const { rerender } = render(
      <TripMapChart routes={routes} track={[]} height={320} mapLoader={mapLoader as never} />,
    );

    await waitFor(() => {
      expect(mapLoader).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      mockMap.emit('load');
    });

    expect(mockMap.sources.has('trip-routes')).toBe(true);

    rerender(
      <TripMapChart
        routes={routes}
        track={[]}
        selectedRouteIds={['trip-2']}
        height={320}
        mapLoader={mapLoader as never}
      />,
    );

    await waitFor(() => {
      expect(mockMap.sources.has('trip-routes')).toBe(true);
    });

    expect(mockMap.fitBounds).toHaveBeenLastCalledWith(
      [[1, 1], [1.1, 1.1]],
      { padding: 48, animate: false },
    );
  });

  it('authenticates only Riviamigo basemap proxy requests without fetching configuration', async () => {
    const mockMap = new MockMap();
    const mapConstructor = vi.fn(function Map(_options: unknown) { return mockMap; });
    const mapLoader = vi.fn(async () => ({ Map: mapConstructor }));
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    render(<TripMapChart
      routes={buildRoutes(1)}
      track={[]}
      accessToken="first-party-token"
      basemapConfig={{
        enabled: true,
        carto_api_key_missing: false,
        revision: 'first',
        light_url: '/v1/external/basemap/raster/light/{z}/{x}/{y}.png',
        dark_url: '/v1/external/basemap/raster/dark/{z}/{x}/{y}.png',
        attribution: null,
        attribution_url: null,
      }}
      mapLoader={mapLoader as never}
    />);

    await waitFor(() => expect(mapLoader).toHaveBeenCalledTimes(1));
    expect(fetchMock).not.toHaveBeenCalled();

    const mapOptions = mapConstructor.mock.calls[0]?.[0] as unknown as { transformRequest: (url: string) => { url: string; headers?: Record<string, string> } };
    expect(mapOptions.transformRequest('/v1/external/basemap/raster/light/1/2/3.png').headers).toEqual({ Authorization: 'Bearer first-party-token' });
    expect(mapOptions.transformRequest('https://riviamigo.invalid/v1/external/basemap/openfreemap/sprites/ofm_f384/ofm.json?cf=v3')).toEqual({
      url: 'http://localhost:3000/v1/external/basemap/openfreemap/sprites/ofm_f384/ofm.json?cf=v3',
      headers: { Authorization: 'Bearer first-party-token' },
      credentials: 'same-origin',
    });
    expect(mapOptions.transformRequest('https://provider.invalid/1/2/3.png').headers).toBeUndefined();
    fetchMock.mockRestore();
  });

  it('keeps the map interactive without a CARTO missing-key warning', async () => {
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));

    const { queryByRole, queryByText } = render(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        basemapConfig={{
          enabled: true,
          carto_api_key_missing: true,
          revision: 'first',
          light_url: '/v1/external/basemap/raster/light/{z}/{x}/{y}.png',
          dark_url: '/v1/external/basemap/raster/dark/{z}/{x}/{y}.png',
          attribution: null,
          attribution_url: null,
        }}
        mapLoader={mapLoader as never}
      />,
    );

    await waitFor(() => expect(mapLoader).toHaveBeenCalledTimes(1));
    expect(queryByRole('status', { name: /CARTO/i })).not.toBeInTheDocument();
    expect(queryByText(/CARTO Basemap key required/)).not.toBeInTheDocument();
    await act(async () => {
      mockMap.emit('load');
    });
    expect(mockMap.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('does not show the CARTO notice for configured or non-remote basemaps', async () => {
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));

    const { queryByRole, rerender } = render(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        basemapConfig={{
          enabled: true,
          carto_api_key_missing: false,
          revision: 'first',
          light_url: '/v1/external/basemap/raster/light/{z}/{x}/{y}.png',
          dark_url: '/v1/external/basemap/raster/dark/{z}/{x}/{y}.png',
          attribution: null,
          attribution_url: null,
        }}
        mapLoader={mapLoader as never}
      />,
    );

    await waitFor(() => expect(mapLoader).toHaveBeenCalledTimes(1));
    expect(queryByRole('status', { name: /CARTO/i })).not.toBeInTheDocument();

    rerender(
      <TripMapChart
        routes={buildRoutes(1)}
        track={[]}
        basemapConfig={{
          enabled: false,
          carto_api_key_missing: false,
          revision: 'neutral',
          light_url: '',
          dark_url: '',
          attribution: null,
          attribution_url: null,
        }}
        mapLoader={mapLoader as never}
      />,
    );

    expect(queryByRole('status', { name: /CARTO/i })).not.toBeInTheDocument();
  });

  it('replaces MapLibre tile URLs when the non-secret basemap revision changes', async () => {
    const mockMap = new MockMap();
    const mapConstructor = vi.fn(function Map(_options: unknown) { return mockMap; });
    const mapLoader = vi.fn(async () => ({ Map: mapConstructor }));
    const baseConfig = {
      enabled: true,
      carto_api_key_missing: false,
      revision: '1710000000000',
      light_url: '/v1/external/basemap/raster/light/{z}/{x}/{y}.png?v=1710000000000',
      dark_url: '/v1/external/basemap/raster/dark/{z}/{x}/{y}.png?v=1710000000000',
      attribution: null,
      attribution_url: null,
    };
    const { rerender } = render(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={baseConfig} mapLoader={mapLoader as never} />);

    await waitFor(() => expect(mapLoader).toHaveBeenCalledTimes(1));
    const initialStyle = (mapConstructor.mock.calls[0]?.[0] as { style: { sources: Record<string, { tiles: string[] }> } }).style;
    expect(initialStyle.sources['carto-base']?.tiles[0]).toContain('v=1710000000000');
    expect(JSON.stringify(initialStyle)).not.toContain('carto-secret');
    await act(async () => { mockMap.emit('load'); });

    rerender(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={{
      ...baseConfig,
      revision: '1710000000001',
      light_url: '/v1/external/basemap/raster/light/{z}/{x}/{y}.png?v=1710000000001',
      dark_url: '/v1/external/basemap/raster/dark/{z}/{x}/{y}.png?v=1710000000001',
    }} mapLoader={mapLoader as never} />);

    await waitFor(() => expect(mockMap.setStyle).toHaveBeenCalledWith(expect.objectContaining({
      sources: expect.objectContaining({
        'carto-base': expect.objectContaining({ tiles: ['/v1/external/basemap/raster/dark/{z}/{x}/{y}.png?v=1710000000001'] }),
      }),
    })));
  });

  it('renders around a focus point without any routes and follows it as it moves', async () => {
    const mockMap = Object.assign(new MockMap(), { jumpTo: vi.fn() });
    const MapCtor = vi.fn(function Map() { return mockMap; });
    const mapLoader = vi.fn(async () => ({ Map: MapCtor }));

    const { rerender } = render(
      <TripMapChart
        track={[]}
        focusPoint={{ lat: 37.77, lng: -122.42 }}
        basemapConfig={{ enabled: true, resolved_provider: 'openfreemap', revision: 'vector-1' }}
        mapLoader={mapLoader as never}
      />,
    );

    await waitFor(() => expect(MapCtor).toHaveBeenCalledWith(expect.objectContaining({
      center: [-122.42, 37.77],
      zoom: 14,
    })));
    expect(screen.queryByText('No route points in this period')).not.toBeInTheDocument();

    await act(async () => mockMap.emit('load'));
    await waitFor(() => expect(mockMap.layers.has('trip-active-point-layer')).toBe(true));
    expect(mockMap.fitBounds).not.toHaveBeenCalled();

    rerender(
      <TripMapChart
        track={[]}
        focusPoint={{ lat: 37.8, lng: -122.4 }}
        basemapConfig={{ enabled: true, resolved_provider: 'openfreemap', revision: 'vector-1' }}
        mapLoader={mapLoader as never}
      />,
    );
    await waitFor(() => expect(mockMap.jumpTo).toHaveBeenCalledWith({ center: [-122.4, 37.8] }));
  });

  it('shows the empty label when there is neither a route nor a focus point', () => {
    render(<TripMapChart track={[]} focusPoint={null} emptyLabel="Nothing to map" />);
    expect(screen.getByText('Nothing to map')).toBeInTheDocument();
  });

  it('pins custom focus marker content in place of the dot and turns it with the heading', async () => {
    const mockMap = Object.assign(new MockMap(), { jumpTo: vi.fn() });
    const markers: Array<{ element: HTMLElement; setLngLat: ReturnType<typeof vi.fn>; setRotation: ReturnType<typeof vi.fn>; addTo: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }> = [];
    const Marker = vi.fn(function Marker(options: { element: HTMLElement }) {
      const marker = {
        element: options.element,
        setLngLat: vi.fn(() => marker),
        setRotation: vi.fn(() => marker),
        addTo: vi.fn(() => marker),
        remove: vi.fn(),
      };
      markers.push(marker);
      return marker;
    });
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }), Marker }));
    const props = {
      track: [],
      basemapConfig: { enabled: true, resolved_provider: 'openfreemap', revision: 'vector-1' },
      mapLoader: mapLoader as never,
      focusMarker: <span data-testid="custom-marker">car</span>,
    };

    const { rerender, unmount } = render(<TripMapChart {...props} focusPoint={{ lat: 1, lng: 2 }} focusRotation={90} />);
    await waitFor(() => expect(mapLoader).toHaveBeenCalled());
    await act(async () => mockMap.emit('load'));

    await waitFor(() => expect(markers).toHaveLength(1));
    const marker = markers[0]!;
    expect(marker.setLngLat).toHaveBeenCalledWith([2, 1]);
    expect(marker.setRotation).toHaveBeenCalledWith(90);
    expect(marker.addTo).toHaveBeenCalledWith(mockMap);
    expect(within(marker.element).getByTestId('custom-marker')).toHaveTextContent('car');
    // The default dot is not drawn under the custom marker.
    await waitFor(() => expect(mockMap.layers.has('trip-active-point-layer')).toBe(false));

    rerender(<TripMapChart {...props} focusPoint={{ lat: 3, lng: 4 }} focusRotation={180} />);
    await waitFor(() => expect(marker.setLngLat).toHaveBeenLastCalledWith([4, 3]));
    expect(marker.setRotation).toHaveBeenLastCalledWith(180);

    unmount();
    expect(marker.remove).toHaveBeenCalled();
  });

  it('collapses basemap credits behind an info button in compact mode', async () => {
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    render(
      <TripMapChart
        track={[]}
        focusPoint={{ lat: 1, lng: 2 }}
        compactAttribution
        basemapConfig={{
          enabled: true,
          resolved_provider: 'openfreemap',
          revision: 'vector-1',
          attributions: [{ label: 'OpenFreeMap', url: 'https://openfreemap.org' }, { label: 'OpenStreetMap', url: null }],
        }}
        mapLoader={mapLoader as never}
      />,
    );

    expect(screen.queryByText('OpenFreeMap')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show map credits' }));
    expect(screen.getByRole('link', { name: 'OpenFreeMap' })).toHaveAttribute('href', 'https://openfreemap.org');
    expect(screen.getByText(/OpenStreetMap/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide map credits' }));
    expect(screen.queryByText('OpenFreeMap')).not.toBeInTheDocument();
  });
});

describe('TripMapChart forced map mode', () => {
  const DARK_STYLE_URL = '/v1/external/basemap/openfreemap/styles/dark?v=2';

  afterEach(() => {
    applyThemeRuntime({ mode: 'dark', palette: 'classic' });
  });

  it('loads the stock dark style for a dark map in a light app instead of painting it from light tokens', async () => {
    applyThemeRuntime({ mode: 'light', palette: 'classic' });
    const mockMap = new MockMap();
    const mapConstructor = vi.fn(function Map(_options: unknown) { return mockMap; });
    render(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={VECTOR_CONFIG} mapStyle="dark" mapLoader={vi.fn(async () => ({ Map: mapConstructor })) as never} />);

    await waitFor(() => expect(mapConstructor).toHaveBeenCalledTimes(1));
    expect(mapConstructor.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ style: DARK_STYLE_URL }));
    expect(mockMap.setStyle).not.toHaveBeenCalled();
  });

  it('themes a forced map only while the app theme shares its mode', async () => {
    applyThemeRuntime({ mode: 'light', palette: 'classic' });
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map(_options: unknown) { return mockMap; }) }));
    render(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={VECTOR_CONFIG} mapStyle="dark" mapLoader={mapLoader as never} />);
    await waitFor(() => expect(mapLoader).toHaveBeenCalledTimes(1));
    await act(async () => mockMap.emit('load'));

    act(() => applyThemeRuntime({ mode: 'dark', palette: 'classic' }));
    await waitFor(() => expect(mockMap.setStyle).toHaveBeenLastCalledWith(DARK_STYLE_URL, THEMED_STYLE_OPTIONS));

    act(() => applyThemeRuntime({ mode: 'light', palette: 'classic' }));
    await waitFor(() => expect(mockMap.setStyle).toHaveBeenLastCalledWith(DARK_STYLE_URL));
  });

  it('does not repaint a stock style from the app palette after the app theme stops matching', async () => {
    applyThemeRuntime({ mode: 'dark', palette: 'classic' });
    const mockMap = new MockMap();
    mockMap.layers.add('background');
    mockMap.layers.add('label_city');
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map(_options: unknown) { return mockMap; }) }));
    render(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={VECTOR_CONFIG} mapStyle="dark" mapLoader={mapLoader as never} />);
    await waitFor(() => expect(mockMap.setStyle).toHaveBeenCalledTimes(1));
    await act(async () => mockMap.emit('load'));

    // Matching theme: the provider JSON is captured, so a palette change repaints it (control).
    const themedOptions = mockMap.setStyle.mock.calls[0]?.[1] as { transformStyle: (previous: unknown, next: unknown) => unknown };
    themedOptions.transformStyle(undefined, stockStyleFixture());
    mockMap.setPaintProperty.mockClear();
    act(() => applyThemeRuntime({ mode: 'dark', palette: 'rad' }));
    await waitFor(() => expect(mockMap.setPaintProperty).toHaveBeenCalledWith('background', 'background-color', expect.any(String)));

    // The app switches to light while the map stays dark. The stock style is
    // loaded, and a later palette change must not paint dark JSON with light tokens.
    act(() => applyThemeRuntime({ mode: 'light', palette: 'classic' }));
    await waitFor(() => expect(mockMap.setStyle).toHaveBeenLastCalledWith(DARK_STYLE_URL));
    mockMap.setPaintProperty.mockClear();
    act(() => applyThemeRuntime({ mode: 'light', palette: 'rad' }));
    await act(async () => undefined);
    expect(mockMap.setPaintProperty.mock.calls.filter(([layerId]) => layerId === 'background')).toEqual([]);
    expect(mockMap.setPaintProperty.mock.calls.filter(([layerId]) => layerId === 'label_city')).toEqual([]);
  });
});

describe('TripMapChart route beside a followed focus point', () => {
  const BASEMAP = { enabled: true, resolved_provider: 'openfreemap', revision: 'vector-1' };
  const PADDING = { top: 52, right: 20, bottom: 84, left: 20 };

  function aheadRoute(from: { lat: number; lng: number }): TripMapRoute {
    return { id: 'navigation-ahead', track: [from, { lat: 1.5, lng: 2.5 }], colorVar: '--rm-drive-wave-line', width: 5, opacity: 0.95 };
  }

  function routeSource(mockMap: MockMap) {
    return mockMap.addSource.mock.calls.find(([id]) => id === 'trip-routes')?.[1] as unknown as {
      data: { features: Array<{ properties: Record<string, unknown> }> };
    };
  }

  it('draws the route without leaving the focus point, and frames it only when asked', async () => {
    const mockMap = Object.assign(new MockMap(), { jumpTo: vi.fn(), easeTo: vi.fn(), getZoom: vi.fn(() => 13.5) });
    const MapCtor = vi.fn(function Map() { return mockMap; });
    const mapLoader = vi.fn(async () => ({ Map: MapCtor }));
    document.documentElement.style.setProperty('--rm-drive-wave-line', '#123456');
    const props = { track: [], fitKey: 'route-1', fitPadding: PADDING, fitMaxZoom: 15, basemapConfig: BASEMAP, mapLoader: mapLoader as never };

    const { rerender } = render(
      <TripMapChart {...props} routes={[aheadRoute({ lat: 1, lng: 2 })]} focusPoint={{ lat: 1, lng: 2 }} camera="follow-focus" />,
    );
    // Opens on the vehicle at the follow zoom, not on the route's first point at the route zoom.
    await waitFor(() => expect(MapCtor).toHaveBeenCalledWith(expect.objectContaining({ center: [2, 1], zoom: 14 })));
    await act(async () => mockMap.emit('load'));
    await waitFor(() => expect(routeSource(mockMap)).toBeDefined());
    expect(routeSource(mockMap).data.features[0]!.properties).toMatchObject({
      id: 'navigation-ahead',
      color: '#123456',
      width: 5,
      opacity: 0.95,
    });
    expect(mockMap.fitBounds).not.toHaveBeenCalled();

    // The vehicle moves and the line is redrawn from it: still following.
    rerender(
      <TripMapChart {...props} routes={[aheadRoute({ lat: 1.1, lng: 2.1 })]} focusPoint={{ lat: 1.1, lng: 2.1 }} camera="follow-focus" />,
    );
    await waitFor(() => expect(mockMap.jumpTo).toHaveBeenCalledWith({ center: [2.1, 1.1] }));
    expect(mockMap.fitBounds).not.toHaveBeenCalled();

    // Asked for the whole route: framed once, clear of the overlays.
    rerender(
      <TripMapChart {...props} routes={[aheadRoute({ lat: 1.1, lng: 2.1 })]} focusPoint={{ lat: 1.1, lng: 2.1 }} camera="fit-routes" />,
    );
    await waitFor(() => expect(mockMap.fitBounds).toHaveBeenCalledTimes(1));
    expect(mockMap.fitBounds).toHaveBeenLastCalledWith(
      [[2.1, 1.1], [2.5, 1.5]],
      expect.objectContaining({ padding: PADDING, maxZoom: 15 }),
    );

    // Driving along a framed route redraws the line but does not reframe it.
    rerender(
      <TripMapChart {...props} routes={[aheadRoute({ lat: 1.2, lng: 2.2 })]} focusPoint={{ lat: 1.2, lng: 2.2 }} camera="fit-routes" />,
    );
    await waitFor(() => expect(mockMap.sources.get('trip-routes')!.setData).toHaveBeenCalled());
    expect(mockMap.fitBounds).toHaveBeenCalledTimes(1);

    // A different route is framed afresh.
    rerender(
      <TripMapChart {...props} fitKey="route-2" routes={[aheadRoute({ lat: 1.2, lng: 2.2 })]} focusPoint={{ lat: 1.2, lng: 2.2 }} camera="fit-routes" />,
    );
    await waitFor(() => expect(mockMap.fitBounds).toHaveBeenCalledTimes(2));

    // Back to following, at the zoom it had before the route was framed.
    rerender(
      <TripMapChart {...props} fitKey="route-2" routes={[aheadRoute({ lat: 1.2, lng: 2.2 })]} focusPoint={{ lat: 1.2, lng: 2.2 }} camera="follow-focus" />,
    );
    await waitFor(() => expect(mockMap.easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [2.2, 1.2], zoom: 13.5 })));
    expect(mockMap.fitBounds).toHaveBeenCalledTimes(2);
    document.documentElement.style.removeProperty('--rm-drive-wave-line');
  });

  it('clears the line when the route ends while the focus point keeps the map open', async () => {
    const mockMap = Object.assign(new MockMap(), { jumpTo: vi.fn() });
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    const props = { track: [], focusPoint: { lat: 1, lng: 2 }, camera: 'follow-focus' as const, basemapConfig: BASEMAP, mapLoader: mapLoader as never };

    const { rerender } = render(<TripMapChart {...props} routes={[aheadRoute({ lat: 1, lng: 2 })]} />);
    await waitFor(() => expect(mapLoader).toHaveBeenCalled());
    await act(async () => mockMap.emit('load'));
    await waitFor(() => expect(routeSource(mockMap).data.features).toHaveLength(1));

    rerender(<TripMapChart {...props} routes={[]} />);
    await waitFor(() => expect(mockMap.sources.get('trip-routes')!.setData).toHaveBeenLastCalledWith(
      expect.objectContaining({ features: [] }),
    ));
    expect(mockMap.remove).not.toHaveBeenCalled();
  });

  it('keeps a plain route map framing its routes as before', async () => {
    const mockMap = new MockMap();
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    render(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={BASEMAP} mapLoader={mapLoader as never} />);
    await waitFor(() => expect(mapLoader).toHaveBeenCalled());
    await act(async () => mockMap.emit('load'));
    expect(mockMap.fitBounds).toHaveBeenCalledWith([[0, 0], [0.1, 0.1]], { padding: 48, animate: false });
    // No width or opacity override reaches a route that did not ask for one.
    expect(routeSource(mockMap).data.features[0]!.properties).toEqual({ id: 'trip-1', color: expect.any(String), selected: false });
  });

  it('frames what is left to drive: the route ahead, the pins, and the focus point', async () => {
    const mockMap = Object.assign(new MockMap(), { jumpTo: vi.fn(), easeTo: vi.fn(), getZoom: vi.fn(() => 14) });
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    const props = {
      track: [],
      focusPoint: { lat: 1, lng: 2 },
      fitKey: 'route-1',
      basemapConfig: BASEMAP,
      mapLoader: mapLoader as never,
      routes: [
        // Already driven: drawn, but not part of the frame.
        { id: 'navigation-traveled', track: [{ lat: 0, lng: 0 }, { lat: 1, lng: 2 }], fit: false },
        aheadRoute({ lat: 1, lng: 2 }),
      ],
      // A pin off the line, such as a destination set back from the road.
      markers: [{ id: 'stop-0', point: { lat: 1.8, lng: 2.4 }, content: <span>pin</span> }],
    };

    const { rerender } = render(<TripMapChart {...props} camera="follow-focus" />);
    await waitFor(() => expect(mapLoader).toHaveBeenCalled());
    await act(async () => mockMap.emit('load'));
    await waitFor(() => expect(routeSource(mockMap).data.features).toHaveLength(2));

    rerender(<TripMapChart {...props} camera="fit-routes" />);
    await waitFor(() => expect(mockMap.fitBounds).toHaveBeenCalledTimes(1));
    expect(mockMap.fitBounds.mock.calls[0]![0]).toEqual([[2, 1], [2.5, 1.8]]);
  });

  it('frames the pins when a route has no line to draw', async () => {
    const mockMap = Object.assign(new MockMap(), { jumpTo: vi.fn(), easeTo: vi.fn(), getZoom: vi.fn(() => 14) });
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    const props = {
      track: [],
      routes: [],
      focusPoint: { lat: 1, lng: 2 },
      fitKey: 'route-1',
      basemapConfig: BASEMAP,
      mapLoader: mapLoader as never,
      markers: [{ id: 'stop-0', point: { lat: 3, lng: 4 }, content: <span>pin</span> }],
    };

    const { rerender } = render(<TripMapChart {...props} camera="follow-focus" />);
    await waitFor(() => expect(mapLoader).toHaveBeenCalled());
    await act(async () => mockMap.emit('load'));
    expect(mockMap.fitBounds).not.toHaveBeenCalled();

    rerender(<TripMapChart {...props} camera="fit-routes" />);
    await waitFor(() => expect(mockMap.fitBounds).toHaveBeenCalledTimes(1));
    expect(mockMap.fitBounds.mock.calls[0]![0]).toEqual([[2, 1], [4, 3]]);

    // A different destination is framed afresh.
    rerender(<TripMapChart {...props} camera="fit-routes" fitKey="route-2" markers={[{ id: 'stop-0', point: { lat: 5, lng: 6 }, content: <span>pin</span> }]} />);
    await waitFor(() => expect(mockMap.fitBounds).toHaveBeenCalledTimes(2));
    expect(mockMap.fitBounds.mock.calls[1]![0]).toEqual([[2, 1], [6, 5]]);
  });

  it('reframes a framed route when the room around it changes', async () => {
    const mockMap = Object.assign(new MockMap(), { jumpTo: vi.fn(), easeTo: vi.fn(), getZoom: vi.fn(() => 14) });
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }) }));
    const props = {
      track: [],
      routes: [aheadRoute({ lat: 1, lng: 2 })],
      focusPoint: { lat: 1, lng: 2 },
      fitKey: 'route-1',
      camera: 'fit-routes' as const,
      basemapConfig: BASEMAP,
      mapLoader: mapLoader as never,
    };

    // A map that opens on the whole route is framed as soon as it loads.
    const { rerender } = render(<TripMapChart {...props} fitPadding={PADDING} />);
    await waitFor(() => expect(mapLoader).toHaveBeenCalled());
    await act(async () => mockMap.emit('load'));
    await waitFor(() => expect(mockMap.fitBounds).toHaveBeenCalledTimes(1));
    expect(mockMap.fitBounds).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ padding: PADDING, animate: false }));

    // The panel got narrower: more of the canvas is hidden on each side.
    const narrower = { ...PADDING, left: 102, right: 102 };
    rerender(<TripMapChart {...props} fitPadding={narrower} />);
    await waitFor(() => expect(mockMap.fitBounds).toHaveBeenCalledTimes(2));
    expect(mockMap.fitBounds).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ padding: narrower }));

    // An equal padding object is not a change.
    rerender(<TripMapChart {...props} fitPadding={{ ...narrower }} />);
    await act(async () => undefined);
    expect(mockMap.fitBounds).toHaveBeenCalledTimes(2);
  });

  it('pins extra markers under the focus marker and moves or removes them with their data', async () => {
    const mockMap = Object.assign(new MockMap(), { jumpTo: vi.fn() });
    const created: Array<{ element: HTMLElement; options: { rotationAlignment?: string }; setLngLat: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }> = [];
    const Marker = vi.fn(function Marker(options: { element: HTMLElement; rotationAlignment?: string }) {
      const marker = {
        element: options.element,
        options,
        setLngLat: vi.fn(() => marker),
        setRotation: vi.fn(() => marker),
        addTo: vi.fn(() => marker),
        remove: vi.fn(),
      };
      created.push(marker);
      return marker;
    });
    const mapLoader = vi.fn(async () => ({ Map: vi.fn(function Map() { return mockMap; }), Marker }));
    const props = {
      track: [],
      focusPoint: { lat: 1, lng: 2 },
      focusMarker: <span data-testid="vehicle">car</span>,
      basemapConfig: BASEMAP,
      mapLoader: mapLoader as never,
    };
    const stop = (lat: number) => [{ id: 'stop-0', point: { lat, lng: 6 }, content: <span data-testid="stop">pin</span> }];

    const { rerender } = render(<TripMapChart {...props} markers={stop(5)} />);
    await waitFor(() => expect(mapLoader).toHaveBeenCalled());
    await act(async () => mockMap.emit('load'));
    await waitFor(() => expect(created).toHaveLength(2));
    const pin = created.find((marker) => within(marker.element).queryByTestId('stop'))!;
    const vehicle = created.find((marker) => within(marker.element).queryByTestId('vehicle'))!;
    expect(pin.setLngLat).toHaveBeenCalledWith([6, 5]);
    // A pin stays upright; the vehicle turns with the map.
    expect(pin.options.rotationAlignment).toBe('viewport');
    expect(Number(vehicle.element.style.zIndex)).toBeGreaterThan(Number(pin.element.style.zIndex));

    // Same id, new place: the pin moves rather than being replaced.
    rerender(<TripMapChart {...props} markers={stop(7)} />);
    await waitFor(() => expect(pin.setLngLat).toHaveBeenLastCalledWith([6, 7]));
    expect(created).toHaveLength(2);

    rerender(<TripMapChart {...props} markers={[]} />);
    await waitFor(() => expect(pin.remove).toHaveBeenCalled());
    expect(vehicle.remove).not.toHaveBeenCalled();
  });
});

describe('TripMapChart touch gestures', () => {
  afterEach(() => vi.restoreAllMocks());

  async function mapOptionsFor(coarsePointer: boolean) {
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query === '(pointer: coarse)' ? coarsePointer : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }) as MediaQueryList);
    const mockMap = new MockMap();
    const MapConstructor = vi.fn(function Map() { return mockMap; });
    const mapLoader = vi.fn(async () => ({ Map: MapConstructor }));
    const { unmount } = render(<TripMapChart routes={buildRoutes(1)} track={[]} mapLoader={mapLoader as never} />);
    await waitFor(() => expect(MapConstructor).toHaveBeenCalled());
    const options = (MapConstructor.mock.calls[0] as unknown[])[0] as { cooperativeGestures?: boolean };
    unmount();
    return options;
  }

  it('needs two fingers to move the map on a touch screen, so one finger scrolls the page', async () => {
    expect((await mapOptionsFor(true)).cooperativeGestures).toBe(true);
  });

  it('keeps the usual drag and wheel zoom with a mouse or trackpad', async () => {
    expect((await mapOptionsFor(false)).cooperativeGestures).toBe(false);
  });
});

describe('TripMapChart recovery from a blank map', () => {
  const setup = () => {
    vi.useFakeTimers();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const maps: Array<MockMap & { refreshTiles: ReturnType<typeof vi.fn> }> = [];
    const mapLoader = vi.fn(async () => ({
      Map: vi.fn(function Map() {
        const map = Object.assign(new MockMap(), { refreshTiles: vi.fn() });
        map.sources.set('openmaptiles', { type: 'vector', setData: vi.fn() } as never);
        maps.push(map);
        return map;
      }),
    }));
    const view = render(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={VECTOR_CONFIG} mapLoader={mapLoader as never} />);
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const emit = (event: string, payload?: unknown) => act(async () => { maps.at(-1)!.emit(event, payload); });
    const update = (props: Partial<React.ComponentProps<typeof TripMapChart>>) => view.rerender(<TripMapChart routes={buildRoutes(1)} track={[]} basemapConfig={VECTOR_CONFIG} mapLoader={mapLoader as never} {...props} />);
    const addRoutes = () => update({ routes: buildRoutes(2) });
    return { maps, advance, emit, update, addRoutes, consoleError, unmount: view.unmount };
  };
  const setVisibility = (state: 'hidden' | 'visible') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const SOURCE_FAILURE = { error: Object.assign(new Error('Too Many Requests'), { status: 429, url: '/v1/external/basemap/openfreemap/planet' }), sourceId: 'openmaptiles' };
  const tileFailure = (x: number) => ({ error: Object.assign(new Error('Bad Gateway'), { status: 502 }), sourceId: 'openmaptiles', tile: { tileID: { canonical: { x, y: 2, z: 3 } } } });

  afterEach(() => {
    setVisibility('visible');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('builds the map again when a source failed while it loaded, and keeps showing that it loads', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    await emit('error', SOURCE_FAILURE);
    await emit('load');
    await emit('idle');
    await advance(MAP_TILE_LOADING_INDICATOR_DELAY_MS);
    expect(screen.getByRole('status')).toHaveTextContent('Loading map');

    await advance(MAP_RETRY_DELAYS_MS[0]);
    expect(maps).toHaveLength(2);
    expect(maps[0]!.remove).toHaveBeenCalledTimes(1);
    await emit('load');
    await emit('idle');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
    await advance(60_000);
    expect(maps).toHaveLength(2);
  });

  it('says the map is unavailable after the last retry, and starts over on Retry', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    for (const delay of MAP_RETRY_DELAYS_MS) {
      await emit('error', SOURCE_FAILURE);
      await emit('load');
      await emit('idle');
      expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
      await advance(delay);
    }
    expect(maps).toHaveLength(4);
    await emit('error', SOURCE_FAILURE);
    await emit('load');
    await emit('idle');
    expect(screen.getByText('Map tiles unavailable')).toBeInTheDocument();
    await advance(60_000);
    expect(maps).toHaveLength(4);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await advance(0);
    expect(maps).toHaveLength(5);
    await emit('error', SOURCE_FAILURE);
    await advance(MAP_RETRY_DELAYS_MS[0]);
    expect(maps).toHaveLength(6);
  });

  it('asks again for just the vector tiles that failed, and leaves a hole when they stay missing', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    await emit('sourcedata', { sourceId: 'openmaptiles', tile: { state: 'loaded' } });
    await emit('error', tileFailure(1));
    await emit('error', tileFailure(2));
    await emit('load');
    await emit('idle');
    for (const delay of MAP_RETRY_DELAYS_MS) {
      await advance(delay);
      await emit('error', tileFailure(1));
    }
    expect(maps).toHaveLength(1);
    expect(maps[0]!.refreshTiles).toHaveBeenCalledTimes(3);
    expect(maps[0]!.refreshTiles).toHaveBeenNthCalledWith(1, 'openmaptiles', [{ x: 1, y: 2, z: 3 }, { x: 2, y: 2, z: 3 }]);
    expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
  });

  it('builds the map again for a failed raster tile, which MapLibre cannot refresh', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    maps[0]!.sources.set('carto-base', { type: 'raster', setData: vi.fn() } as never);
    await emit('error', { ...tileFailure(1), sourceId: 'carto-base' });
    await advance(MAP_RETRY_DELAYS_MS[0]);
    expect(maps[0]!.refreshTiles).not.toHaveBeenCalled();
    expect(maps).toHaveLength(2);
  });

  it('retries a source whose answer could not be read', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    await emit('error', { error: new SyntaxError('Unexpected token <'), sourceId: 'openmaptiles' });
    await emit('load');
    await emit('idle');
    await advance(MAP_RETRY_DELAYS_MS[0]);
    expect(maps).toHaveLength(2);
  });

  it('ignores a complaint about the style itself', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    await emit('error', { error: new Error('Unknown source layer') });
    await emit('load');
    await emit('idle');
    await advance(60_000);
    expect(maps).toHaveLength(1);
    expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
  });

  it('takes the error down when a tile arrives after all, and starts fresh on a new style', async () => {
    const { maps, advance, emit, update } = setup();
    await advance(0);
    const failEveryTime = async () => {
      await emit('error', tileFailure(1));
      await emit('load');
      await emit('idle');
      for (const delay of MAP_RETRY_DELAYS_MS) {
        await advance(delay);
        await emit('error', tileFailure(1));
      }
      expect(screen.getByText('Map tiles unavailable')).toBeInTheDocument();
    };
    await failEveryTime();
    await emit('sourcedata', { sourceId: 'openmaptiles', tile: { state: 'loaded' } });
    await emit('idle');
    expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();

    await advance(60_000);
    update({ mapStylePreference: 'positron' });
    await advance(0);
    expect(maps).toHaveLength(1);
    await emit('error', { error: Object.assign(new Error('Forbidden'), { status: 403 }), sourceId: 'openmaptiles' });
    await emit('idle');
    expect(screen.getByText('Map tiles unavailable')).toBeInTheDocument();
    update({ mapStylePreference: 'follow-theme' });
    await advance(0);
    expect(maps).toHaveLength(2);
    expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
  });

  it('centers on where the vehicle is now when the context comes back', async () => {
    const { maps, advance, emit, update } = setup();
    const at = (lat: number) => ({ routes: [], focusPoint: { lat, lng: 2 }, camera: 'follow-focus' as const });
    await advance(0);
    update(at(1));
    await advance(0);
    const map = Object.assign(maps.at(-1)!, { jumpTo: vi.fn() });
    await emit('load');
    await emit('idle');
    await emit('webglcontextlost');
    update(at(5));
    expect(map.jumpTo).not.toHaveBeenCalled();
    await emit('webglcontextrestored');
    await emit('style.load');
    expect(map.jumpTo).toHaveBeenLastCalledWith({ center: [2, 5] });
  });

  it('says the map is unavailable when no tile ever arrived, even with a dot on it', async () => {
    const { advance, emit } = setup();
    await advance(0);
    await emit('sourcedata', { sourceId: 'trip-active-point', tile: { state: 'loaded' } });
    await emit('sourcedata', { sourceId: 'trip-routes', tile: { state: 'loaded' } });
    await emit('error', tileFailure(1));
    await emit('load');
    await emit('idle');
    for (const delay of MAP_RETRY_DELAYS_MS) {
      await advance(delay);
      await emit('error', tileFailure(1));
    }
    expect(screen.getByText('Map tiles unavailable')).toBeInTheDocument();
  });

  it('builds the map again when the browser does not give its context back', async () => {
    const { maps, advance, emit, addRoutes } = setup();
    await advance(0);
    await emit('load');
    await emit('idle');
    await emit('webglcontextlost');
    // The map has no style now, so new routes must not be drawn on it.
    maps[0]!.getSource.mockImplementation(() => { throw new Error('no style'); });
    maps[0]!.getLayer.mockImplementation(() => { throw new Error('no style'); });
    addRoutes();
    await advance(MAP_CONTEXT_RESTORE_WAIT_MS);
    expect(maps).toHaveLength(2);
    await emit('load');
    await emit('idle');
    expect(maps[1]!.sources.has('trip-routes')).toBe(true);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('waits for a hidden page to be looked at before building the map again', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    await emit('load');
    await emit('idle');
    setVisibility('hidden');
    await emit('webglcontextlost');
    await advance(3 * MAP_TILE_LOAD_TIMEOUT_MS);
    expect(maps).toHaveLength(1);
    expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
    await act(async () => setVisibility('visible'));
    await advance(MAP_CONTEXT_RESTORE_WAIT_MS);
    expect(maps).toHaveLength(2);
  });

  it('keeps the map when its context comes back, and draws routes that arrived meanwhile', async () => {
    const { maps, advance, emit, addRoutes } = setup();
    await advance(0);
    await emit('load');
    await emit('idle');
    const source = maps[0]!.sources.get('trip-routes')!;
    await emit('webglcontextlost');
    addRoutes();
    source.setData.mockClear();
    await emit('webglcontextrestored');
    await emit('style.load');
    await emit('idle');
    await advance(60_000);
    expect(maps).toHaveLength(1);
    expect(source.setData.mock.calls.at(-1)![0].features).toHaveLength(2);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('builds a new map when the context was lost before the first one loaded', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    await emit('webglcontextlost');
    await emit('webglcontextrestored');
    await advance(0);
    expect(maps).toHaveLength(2);
  });

  it('leaves a tile retry that comes due without a context to the context', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    await emit('error', tileFailure(1));
    await emit('load');
    await emit('idle');
    setVisibility('hidden');
    await emit('webglcontextlost');
    await advance(MAP_RETRY_DELAYS_MS[0]);
    expect(maps[0]!.refreshTiles).not.toHaveBeenCalled();
    expect(maps).toHaveLength(1);
    await act(async () => setVisibility('visible'));
    await advance(MAP_CONTEXT_RESTORE_WAIT_MS);
    expect(maps).toHaveLength(2);
  });

  it('does not reuse a map that was about to be built again when its context went', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    await emit('error', tileFailure(1));
    await emit('load');
    await emit('idle');
    await advance(MAP_RETRY_DELAYS_MS[0]);
    await emit('error', { error: Object.assign(new Error('Bad gateway'), { status: 502 }), sourceId: 'openmaptiles' });
    await emit('webglcontextlost');
    await emit('webglcontextrestored');
    await advance(MAP_CONTEXT_RESTORE_WAIT_MS);
    expect(maps).toHaveLength(2);
  });

  it('leaves a hole for a raster tile that keeps failing beside tiles that loaded', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    maps[0]!.sources.set('carto-base', { type: 'raster', setData: vi.fn() } as never);
    await emit('error', { ...tileFailure(1), sourceId: 'carto-base' });
    await emit('sourcedata', { sourceId: 'carto-base', tile: { state: 'loaded' } });
    await emit('load');
    await emit('idle');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await advance(60_000);
    expect(maps).toHaveLength(1);
    expect(screen.queryByText('Map tiles unavailable')).not.toBeInTheDocument();
  });

  it.each([
    ['its context came back', async ({ emit }: ReturnType<typeof setup>) => {
      await emit('webglcontextlost');
      await emit('webglcontextrestored');
      await emit('style.load');
    }],
    ['its basemap changed', async ({ update }: ReturnType<typeof setup>) => {
      update({ basemapConfig: { ...VECTOR_CONFIG, resolved_provider: 'custom' as never, revision: 'other' } });
    }],
  ])('does not count tiles drawn before %s', async (_name, change) => {
    const view = setup();
    const { advance, emit } = view;
    await advance(0);
    await emit('sourcedata', { sourceId: 'openmaptiles', tile: { state: 'loaded' } });
    await emit('load');
    await emit('idle');
    await change(view);
    await emit('error', tileFailure(1));
    await emit('idle');
    for (const delay of MAP_RETRY_DELAYS_MS) {
      await advance(delay);
      await emit('error', tileFailure(1));
    }
    expect(screen.getByText('Map tiles unavailable')).toBeInTheDocument();
  });

  it('keeps a map whose failed tile belonged to a basemap that is gone', async () => {
    const { maps, advance, emit } = setup();
    await advance(0);
    await emit('error', tileFailure(1));
    await emit('load');
    await emit('idle');
    maps[0]!.sources.delete('openmaptiles');
    await advance(60_000);
    expect(maps).toHaveLength(1);
    expect(maps[0]!.refreshTiles).not.toHaveBeenCalled();
  });

  it('plans nothing once the map is gone', async () => {
    const { maps, advance, emit, unmount } = setup();
    await advance(0);
    await emit('error', SOURCE_FAILURE);
    await emit('webglcontextlost');
    unmount();
    await advance(60_000);
    expect(maps).toHaveLength(1);
  });
});
