import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_DASHBOARDS, getAllWidgets, getWidgetEditorMeta, normalizeDashboardConfig, sanitizeDashboardConfig } from '@riviamigo/dashboards';

describe('dashboard component registry', () => {
  it('keeps default dashboards on the current component model', () => {
    const registered = new Set(getAllWidgets().map((widget) => `${widget.componentType}:${widget.definitionId}`));

    for (const dashboard of DEFAULT_DASHBOARDS) {
      expect(dashboard.schemaVersion).toBe(2);

      for (const widget of dashboard.widgets) {
        expect(['custom', 'sensor', 'chart', 'battery', 'charging', 'table']).toContain(widget.componentType);
        expect(registered.has(`${widget.componentType}:${widget.definitionId}`)).toBe(true);
      }
    }
  });

  it('uses reusable sensor chips for default page stats outside overview too', () => {
    for (const slug of ['battery', 'charging'] as const) {
      const dashboard = DEFAULT_DASHBOARDS.find((item) => item.slug === slug);
      expect(dashboard).toBeTruthy();
      const topStats = dashboard?.widgets.filter((widget) => widget.layout.y === 0 || widget.layout.y === 2 || widget.layout.y === 4) ?? [];
      expect(topStats.some((widget) => widget.componentType === 'sensor')).toBe(true);
      expect(topStats.some((widget) => widget.componentType === 'battery' || widget.componentType === 'charging')).toBe(false);
      expect(topStats.some((widget) => widget.definitionId === 'trips.stat')).toBe(false);
    }
  });

  it('uses reusable sensor chips for the trips dashboard summary row', () => {
    const dashboard = DEFAULT_DASHBOARDS.find((item) => item.slug === 'trips');
    expect(dashboard).toBeTruthy();

    const topStats = dashboard?.widgets.filter((widget) => widget.componentType === 'sensor') ?? [];
    expect(topStats).toHaveLength(5);
    expect(topStats.every((widget) => widget.options?.['tripSelectionAware'] === true)).toBe(true);
    expect(topStats.map((widget) => widget.definitionId)).toEqual([
      'trip_miles',
      'total_trips',
      'avg_trip_duration',
      'avg_efficiency',
      'cost_per_mile',
    ]);
    // Three over two, each row filling the width.
    expect(topStats.map(({ layout: { x, y, w } }) => [x, y, w])).toEqual([[0, 0, 4], [4, 0, 4], [8, 0, 4], [0, 2, 6], [6, 2, 6]]);
    const below = dashboard?.widgets.filter((widget) => widget.componentType !== 'sensor') ?? [];
    expect(Math.min(...below.map((widget) => widget.layout.y))).toBe(4);
    expect(topStats.some((widget) => widget.definitionId === 'trips.stat')).toBe(false);
  });

  it('gives Efficiency two even rows of three cards, with speed beside distance', () => {
    const widgets = DEFAULT_DASHBOARDS.find((item) => item.slug === 'efficiency')?.widgets ?? [];
    const row = (y: number) => widgets
      .filter((widget) => widget.layout.y === y)
      .sort((a, b) => a.layout.x - b.layout.x)
      .map((widget) => [widget.definitionId, widget.layout.x, widget.layout.w, widget.layout.h]);
    expect(row(0)).toEqual([['avg_efficiency', 0, 4, 2], ['overall_efficiency', 4, 4, 2], ['avg_gross_efficiency', 8, 4, 2]]);
    expect(row(2)).toEqual([['trip_miles', 0, 4, 2], ['avg_trip_speed_mph', 4, 4, 2], ['avg_outside_temp_c', 8, 4, 2]]);
  });

  it('keeps the API trips seed aligned with the frontend default layout', () => {
    const apiTrips = JSON.parse(
      readFileSync(
        resolve(process.cwd(), '../api/dashboards/trips.json'),
        'utf8'
      )
    ) as { widgets: Array<{ id: string; layout: unknown }> };
    const frontendTrips = DEFAULT_DASHBOARDS.find((dashboard) => dashboard.slug === 'trips');

    expect(apiTrips.widgets).toEqual(frontendTrips?.widgets);
  });

  it('normalizes persisted legacy Trips stat chips into reusable sensors', () => {
    const normalized = normalizeDashboardConfig({
      schemaVersion: 2,
      id: '11111111-1111-1111-1111-111111111111',
      slug: 'trips',
      name: 'Trips',
      isDefault: true,
      isLocked: true,
      ownerId: null,
      controls: { dateRange: true },
      widgets: [
        {
          id: '22222222-2222-2222-2222-222222222222',
          componentType: 'custom',
          definitionId: 'trips.stat',
          title: 'Miles Driven',
          options: { stat: 'miles', metric: 'trip_miles', icon: 'map', accentBorder: true },
          layout: { x: 0, y: 0, w: 3, h: 2 },
        },
      ],
    });

    expect(normalized.widgets[0]).toMatchObject({
      componentType: 'sensor',
      definitionId: 'trip_miles',
      options: {
        metric: 'trip_miles',
        icon: 'map',
        accentBorder: true,
        valueMode: 'sum',
        tripSelectionAware: true,
      },
    });
  });

  it('does not register outdated dashboard component names', () => {
    const registeredNames = getAllWidgets().map((widget) => `${widget.componentType}:${widget.definitionId}`.toLowerCase());

    expect(registeredNames.some((name) => name.includes('legacy'))).toBe(false);
    expect(registeredNames.some((name) => name.includes('widgetid'))).toBe(false);
  });

  it('declares fixed-size metadata for compact custom chips while keeping sensor chips resizable', () => {
    const registered = new Map(getAllWidgets().map((widget) => [`${widget.componentType}:${widget.definitionId}`, widget]));

    expect(getWidgetEditorMeta(registered.get('custom:trips.stat'))).toMatchObject({
      deprecated: true,
      fixedSize: true,
      resizable: false,
    });
    expect(getWidgetEditorMeta(registered.get('custom:charging.connection'))).toMatchObject({
      fixedSize: true,
      resizable: false,
    });
    expect(getWidgetEditorMeta(registered.get('sensor:total_miles'))).toMatchObject({
      fixedSize: false,
      resizable: true,
    });
  });

  it('sanitizes restored/imported layouts using widget editor capabilities', () => {
    const sanitized = sanitizeDashboardConfig({
      schemaVersion: 2,
      id: '11111111-1111-1111-1111-111111111111',
      slug: 'layout-test',
      name: 'Layout Test',
      isDefault: false,
      isLocked: false,
      ownerId: null,
      controls: { dateRange: true },
      widgets: [
        {
          id: '22222222-2222-2222-2222-222222222222',
          componentType: 'custom',
          definitionId: 'trips.stat',
          title: 'Trips',
          layout: { x: 10, y: 1, w: 12, h: 9 },
          options: {},
        },
        {
          id: '33333333-3333-3333-3333-333333333333',
          componentType: 'sensor',
          definitionId: 'total_miles',
          title: 'Miles',
          layout: { x: 10, y: 2, w: 12, h: 2 },
          options: {},
        },
      ],
    });

    expect(sanitized.widgets[0]?.layout).toEqual({ x: 9, y: 1, w: 3, h: 2 });
    expect(sanitized.widgets[1]?.layout).toEqual({ x: 0, y: 2, w: 12, h: 2 });
  });

  it('keeps the API overview seed aligned with the frontend default layout', () => {
    const apiOverview = JSON.parse(
      readFileSync(
        resolve(process.cwd(), '../api/dashboards/dashboard.json'),
        'utf8'
      )
    ) as { widgets: Array<{ id: string; layout: unknown }> };
    const frontendOverview = DEFAULT_DASHBOARDS.find((dashboard) => dashboard.slug === 'dashboard');

    expect(apiOverview.widgets).toEqual(frontendOverview?.widgets);
  });

  it('keeps only intended fixed page composition charts in bundled dashboards', () => {
    const overview = DEFAULT_DASHBOARDS.find((dashboard) => dashboard.slug === 'dashboard');
    const trips = DEFAULT_DASHBOARDS.find((dashboard) => dashboard.slug === 'trips');

    expect(overview?.widgets.find((widget) => widget.managedKey === 'overview.chart-catalog')).toMatchObject({
      managed: true,
      componentType: 'chart',
    });
    expect(trips?.widgets.some((widget) => widget.managedKey === 'trips.tire-pressure-timeline')).toBe(false);
    expect(trips?.widgets.find((widget) => widget.componentType === 'chart')?.layout).toEqual({ x: 0, y: 4, w: 12, h: 10 });
    expect(trips?.widgets.find((widget) => widget.definitionId === 'trips.map')?.layout).toEqual({ x: 0, y: 14, w: 12, h: 10 });
    expect(trips?.widgets.find((widget) => widget.definitionId === 'trips.table')?.layout).toEqual({ x: 0, y: 24, w: 12, h: 14 });
  });

  it('reshapes the charging summary around the connected charging custom chip', () => {
    const charging = DEFAULT_DASHBOARDS.find((dashboard) => dashboard.slug === 'charging');
    expect(charging).toBeTruthy();

    const widgets = charging?.widgets ?? [];
    const connectedChip = widgets.find((widget) => widget.definitionId === 'charging.connection');
    // Connection chip fills the top-right of the compact six-row summary. When plugged in
    // it replaces the hide-when-unplugged sensor chips that share the same coordinates.
    expect(connectedChip).toMatchObject({
      componentType: 'custom',
      layout: { x: 6, y: 0, w: 6, h: 6 },
      visibility: [{ type: 'vehicle-connection', value: 'plugged' }],
    });

    expect(widgets.find((widget) => widget.definitionId === 'charging_total_cost')?.layout).toMatchObject({ x: 3, y: 2, w: 3, h: 2 });

    expect(widgets.find((widget) => widget.definitionId === 'charging_efficiency_summary')).toMatchObject({
      componentType: 'sensor',
      visibility: [{ type: 'vehicle-connection', value: 'unplugged' }],
      layout: { x: 9, y: 0, w: 3, h: 2 },
    });
    expect(widgets.find((widget) => widget.definitionId === 'charging_max_limit')).toMatchObject({
      componentType: 'sensor',
      visibility: [{ type: 'vehicle-connection', value: 'unplugged' }],
      layout: { x: 6, y: 0, w: 3, h: 2 },
    });
    expect(widgets.find((widget) => widget.definitionId === 'charging_max_rate')).toMatchObject({
      componentType: 'sensor',
      visibility: [{ type: 'vehicle-connection', value: 'unplugged' }],
      layout: { x: 6, y: 2, w: 3, h: 2 },
    });
    expect(widgets.find((widget) => widget.definitionId === 'charging_avg_session')).toMatchObject({
      componentType: 'sensor',
      visibility: [{ type: 'vehicle-connection', value: 'unplugged' }],
      layout: { x: 9, y: 2, w: 3, h: 2 },
    });

    expect(widgets.find((widget) => widget.id === 'd4000004-0000-0000-0000-000000000009')).toMatchObject({
      componentType: 'sensor',
      definitionId: 'charging_home_share',
      options: {},
      layout: { x: 0, y: 4, w: 3, h: 2 },
    });
    expect(widgets.find((widget) => widget.id === 'd4000004-0000-0000-0000-000000000010')).toMatchObject({
      componentType: 'sensor',
      definitionId: 'charging_dc_share',
      options: {},
      layout: { x: 3, y: 4, w: 3, h: 2 },
    });
    expect(widgets.some((widget) => widget.definitionId === 'charging_free_sessions')).toBe(false);
    expect(widgets.some((widget) => widget.definitionId === 'charging_range_added')).toBe(false);
  });
});
