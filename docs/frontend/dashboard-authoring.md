# Dashboard Authoring Guide

## Purpose

Use this guide when adding a dashboard, adding a widget, or extending dashboard editing behavior.

The main goal is to keep future work inside the shared dashboard seams instead of reintroducing route-level duplication.

## Before You Add Code

Decide which layer owns the change.

| Change                                              | Put it here                         |
| --------------------------------------------------- | ----------------------------------- |
| New route path, URL params, route-local composition | `apps/web/src/routes`               |
| Shared page scaffolding, edit flow, common actions  | `apps/web/src/components/dashboard` |
| New dashboard widget or default config              | `packages/dashboards/src`           |
| New API query hook or response normalization        | `packages/hooks/src`                |
| Reusable chart, table, badge, primitive             | `packages/ui/src`                   |

If the change crosses more than one row, start from the lowest reusable layer and move upward.

## Adding a Built-In Dashboard Page

1. Decide whether the page is mostly a dashboard grid or a custom detail page.
2. If it is a dashboard page, use the shared `DashboardPageShell` path instead of creating a new page scaffold.
3. Keep the route wrapper thin. It should only:
   - declare the path
   - read params or search state
   - pass explicit page composition pieces
4. If the page needs a hero panel, tabs, or a summary strip above the grid, render that through a page composition hook such as `renderBeforeDashboard` or a page-local wrapper component.
5. Update the default dashboard config under `packages/dashboards/src/defaults/`, then run `pnpm dashboards:sync-defaults` to generate the backend seed copies. Verify with `pnpm dashboards:sync-defaults --check`.

## Adding a Widget

1. Add or reuse a hook in `packages/hooks/src`.
2. Add or reuse a reusable chart/table/card in `packages/ui/src` if the visual is generic.
3. Create the widget module in `packages/dashboards/src/widgets/`.
4. Register it via the existing widget barrel and registry.
5. Keep the widget focused on one concern.
6. Declare editor capabilities in the widget registry entry.
7. Declare `dataRequirements(instance)` in the registry entry for every dashboard-wide source or metric chip. Return only the sources the widget actually reads; metric entries should state whether they need a latest value, sparkline series, or both.

A widget should usually:

- read a dashboard data selector or call one hook or a small related set of hooks when the data is intentionally widget-specific
- map data into one visual or table
- avoid knowing about route params beyond the provided widget context
- choose its internal layout from its own width with container queries
  (`@container/<name>` plus `@min-[…]/<name>:` variants), not viewport
  breakpoints

`DashboardGrid` picks one of three tiers from its own width (a `dashboard`
container query), not the viewport, because the desktop sidebar takes width
from it:

- Under 34rem it stacks widgets in one column.
- From 34rem it reflows them in reading order (top to bottom, then left to
  right; of widgets starting on the same row the taller comes first, so a
  tall card saved beside chips leads them). Each cell starts at the saved
  height; widgets other than charts grow with their content, and charts keep
  that height.
- From 58rem it uses the saved 12-column layout, with fixed-height cells
  (`layout.h` rows of `DASHBOARD_ROW_HEIGHT`).

Only the widest tier fixes a widget's height, but there a user can make it
as narrow as its `minSize`. A widget whose regions stack on viewport
breakpoints therefore gets clipped. Reserve stacked layouts for the narrowest
container tier, give every wider tier a layout that fits the cell height, and
let content scroll rather than clip when a custom layout is narrower still.
`OverviewVehicleWidget` is the reference example.

A table widget shows its card list instead of its columns whenever it is
narrower than the table needs. Use `useTableFit` from `@riviamigo/ui/hooks`
with that width in rem, and put its `ref` on the widget's root; page tables
outside dashboards use it the same way.

A table the user can lay out is defined in `TABLE_CATALOG`
(`packages/ui/src/tables/tableCatalog.ts`), which feeds the table, its
right-click Columns menu, and Settings > Tables. Build its columns with
`withCatalog`, read the saved layout with `useTableView`, and spread
`tableProps` onto `DataTable`. Send the sort with a paged request, or run
`sortTableRows` before slicing rows already in the browser, so a sort never
covers only one page. `setTableSort(widgetInstanceId, { columnId, desc })` sorts
a table from elsewhere on the page until the user leaves it.

Do not use one widget to coordinate the rest of a page.

### Sensor Background Graphs

Sensor widgets can render a compact background graph through `options.chartType`.
A `line` or `area` graph has one **Smoothing** setting in the widget editor,
stored as two options:

| Level | `options.timeFilter` | `options.smoothness` | What is drawn |
| --- | --- | --- | --- |
| Off | `raw` | `straight` | Recorded values joined by straight lines |
| Curve | `raw` | `gentle` | Recorded values joined by a rounded line |
| `15 min` to `7 days` | `15m`, `1h`, `6h`, `24h`, `3d`, `7d` | `gentle` | Values averaged over that window, joined by a rounded line |

- New sensor graphs default to `24h`.
- One- and two-point series render straight because there are not enough neighboring points to define a curve.
- `bar` and `daily_delta` graphs are not smoothed. Their editor shows **Time bins**, which stores only `options.timeFilter`: `raw` keeps one bar per reading and any other window sums the readings in each bin.
- The older numeric `options.curveSmoothing` (`0` for straight, any positive value for curved) is still read for saved dashboards. Write `timeFilter` and `smoothness` in new ones.

Smoothing changes only the drawing, never the value shown on the card. Keep
these options on the shared sensor widget contract so edited, imported, and
saved dashboards behave consistently.

### Dashboard Data Requirements

`WidgetDef.dataRequirements` is the declarative request contract for shared dashboard data. `DashboardRenderer` collects it from the visible configuration, deduplicates metrics, and creates one dashboard provider. This applies equally to built-in and user-created dashboards.

```ts
dataRequirements: (instance) => ({
  status: true,
  metrics: [{ metric: 'odometer_mi', include_latest: true, include_series: false }],
})
```

Use `useDashboardDataSelector` or `useDashboardMetric` in the widget to read that data. Keep specialized sources—trip geometry, trip detail samples, table paging/search, and active chart sources—outside the generic metric batch. Unknown or older widget definitions safely contribute no requirements and retain their own data behavior.

### Widget Editor Capabilities

Every widget can declare editor metadata through `WidgetDef.editor`.

Use this for:

- `category` and `description` in the editor palette.
- `fixedSize: true` for composed/custom chips whose layout should not be resized.
- `resizable: false` or `movable: false` for special-case components.
- `maxSize` when a widget can grow but has a meaningful upper bound.
- `deprecated: true` to hide a component from the palette without breaking existing saved dashboards.

Compact source-backed sensor chips should normally stay resizable. Trips summary chips belong here too. Custom visual composites such as vehicle artwork or charging connection cards should opt into fixed size when resizing would break the composition.

## Adding A Table

Prefer the shared table seam before inventing page-local table chrome.

Use the existing shared pieces in this order:

1. `packages/ui/src/tables/DataTable.tsx` for the actual table body, sorting, empty state, and optional column visibility menu.
2. `packages/ui/src/tables/TableControls.tsx` for the standard search, rows-per-page, and pagination chrome.
3. `packages/ui/src/tables/*Columns.tsx` for column definitions that keep widths compact and readable.

Table rules:

- Keep page-local wrappers `min-w-0` and avoid horizontal scrolling as the default fix.
- Use fixed or explicit widths for dense tables before adding more columns.
- Collapse related values into one cell when the table is getting too wide, like `SoC start -> end`.
- Default-hide secondary columns instead of widening the table for rarely used data.
- Use tooltip headers for domain-specific labels so the cell text can stay compact.
- If a new table is not a good fit for `DataTable` plus `TableControls`, document why in the code and reuse the nearest shared seam rather than creating a one-off chrome block.
- If a table shows inferred vehicle behavior, define the canonical metric, exclusion rules, and evidence thresholds before wiring the UI. Do not render low-confidence derived values as if they are first-class facts.
- Prefer nullable secondary metrics over forced placeholders when the underlying evidence is weak. Phantom Drain is the model here: SoC-backed drain is canonical, range loss is derived, and state-based sleep share is hidden when coverage is weak.
- When behavior is inferred from vehicle lifecycle events, keep the source-of-truth hierarchy explicit: completed trips and charge sessions are canonical facts, while state periods and raw telemetry are overlays that annotate or validate those facts. Do not let noisy state data become a first-class session builder unless the feature is explicitly about state history itself.

When adding a new table page, make the search box and pagination semantics match the existing site patterns first. Only diverge when the data shape makes the shared controls genuinely misleading.

## Sensor Chip Language

Use `componentType: "sensor"` for compact stat chips unless the card owns a genuinely custom interaction or visual. The reusable sensor chip supports:

- Metric catalog values through `metric`, `valueMode`, and optional background graphs.
- Direct page data through `dataSource`: `batteryHealth`, `chargingSummary`, or `vehicleStatus`.
- Simple math through formulas such as `([home_kwh] / [total_energy_kwh]) * 100`.
- Composite display pieces through paths, formulas, and templates such as `/[usable_new_kwh:kWh]` or `Home [home_kwh:kWh] / Away [away_kwh:kWh]`.
- Theme-owned data-category color through `dataAccent` and `valueColor: "data"`.
  The active theme resolves the automatic series slot; explicit `curveColor`
  and style choices remain user overrides. Charging and Battery definitions
  should use the shared category mapping instead of route-local colors.

For `vehicleStatus` chips, the definition also owns the semantic availability behavior.

- `current` fields render the live semantic value.
- `historical` fields render the last known semantic value plus a small `Last updated ...` line.
- `never_seen` fields render the shared blue `Unavailable` chip with tooltip context when available.
- Composite status chips such as windows or tonneau should treat any current subfield as current, otherwise fall back to historical if any constituent field has been seen before.

For source-backed chips, define the canonical behavior in `packages/dashboards/src/widgets/sensor/sensorDefinitions.ts`. Keep default dashboard JSON minimal when a definition already owns the source, unit, formula, inline secondary, label suffix, icon, value color, and graph defaults. Use widget `options` only for presentation overrides such as an accent border. Conditional visibility belongs in the typed `visibility` field, not widget options.

For `timeframeScope: "range"`, the chip value is the server-calculated aggregate for the dashboard's selected dates; its sparkline is context only and must not replace that aggregate. Derived measures should aggregate their components directly (for example, distance-weighted consumption), and expose coverage or a tooltip when incomplete source data affects confidence.

The editor exposes the same language under the sensor settings:

- `Data source` chooses the backing object or metric catalog.
- `Value path`, `Fallback path`, `Formula`, and `Unit` define the primary value.
- `Label suffix`, inline fields, and `Secondary line` define compact composites while preserving the existing chip layout.

Example usable-capacity definition:

```json
{
  "dataSource": "batteryHealth",
  "valuePath": "usable_now_kwh",
  "unit": "kWh",
  "inlineSecondaryTemplate": "/[usable_new_kwh:kWh]",
  "labelSuffix": "now/new",
  "valueColor": "default"
}
```

## Adding Page-Level Composition

Page-level composition is for content that should not live inside the dashboard grid.

Use it for:

- Overview hero content
- page-level tabs
- CTA banners
- detail summaries

Do not implement this by branching on dashboard slug inside the shell or renderer. Pass it in explicitly from the route or route-local wrapper.

## Editing Flow Rules

Default dashboards and user dashboards should share the same basic behaviors:

- edit mode
- save/cancel
- lock handling
- clone/customize
- import/export

### Conditional Visibility

Every widget can opt into shared conditional visibility:

```json
{
  "visibility": [
    { "type": "vehicle-connection", "value": "plugged" }
  ]
}
```

Multiple rules use AND semantics. An absent or empty rule list means Always. The shared widget editor exposes Always, Vehicle plugged in, and Vehicle unplugged. In dashboard edit mode, the editor drawer provides a prominent scenario preview switch and labels the active state, such as `Previewing: Vehicle plugged in`. This is transient editor state and is never saved or exported. When a visibility edit would hide the selected widget, the editor switches its temporary preview to keep that widget selected. A manual preview change that hides it closes the form.

Condition definitions, labels, values, live-state resolvers, and legacy normalization live in `packages/dashboards/src/dashboardVisibility.ts`. Add future condition types there and extend the schema; do not branch on dashboard slug. The editor canvas and data manifest use only preview-visible widgets, but mutations always apply to the full draft so overlapping state-specific layouts cannot erase one another.

## Bundled Baseline Contract

The five system dashboards (Overview, Battery, Efficiency, Charging, and
Trips) are authored in `packages/dashboards/src/defaults/`. The matching files
under `apps/api/dashboards/` are generated seed copies for the Rust binary; do
not hand-edit them. `pnpm dashboards:sync-defaults --check` enforces parity in
CI.

Startup creates a missing system dashboard but does not overwrite an existing
admin-managed layout. The explicit admin restore action is the only path that
applies the bundled baseline to an existing system dashboard. User-owned
dashboard copies retain their saved widgets, positions, titles, visibility, and
settings; the only upgrade exception is an additive compatibility patch for
widgets explicitly marked `managed` with a stable `managedKey`. That patch may
add a missing fixed-composition widget or mark a canonical legacy instance, but
it never replaces the personal layout. Do not add client-side widget injection
to redefine a saved dashboard at render time; keep persistence in the explicit
server-side compatibility migration.

If you need to change one of those flows, change the shared shell or the shared action wiring. Do not add a second implementation for one route family.

`DashboardPageShell` owns the page-level edit entry and the save/discard actions for grid-backed dashboards. Route wrappers may add adjacent utilities such as import, export, or duplicate, but they should not provide their own edit-mode toggle or save controls.

Dashboard configs are sanitized at the dashboard package boundary before render, import, and save. Sanitization clamps grid positions, enforces fixed-size widgets, and keeps restored/imported JSON from violating current editor capabilities.

Use the dashboard model helpers for shared editing behavior:

- `dashboardKey` scopes drafts to the active dashboard identity.
- `materializeUserDashboardDraft` saves a user-owned copy without leaking system-default metadata.
- `materializeSystemDashboardDraft` preserves system-default identity for admin/super-user edits.
- `applyWidgetLayout` is the shared layout patch path for drag and resize changes.
- `resolveDashboardViewWidgets` owns view-only visibility transforms such as plugged/unplugged charging widgets.

In edit mode, widget chrome is split by purpose:

- move and edit affordances remain visibly present on every widget, with hover, focus, drag, and selected states increasing their emphasis
- resize handles remain subtly visible only for resizable widgets and increase emphasis during interaction
- fixed-size widgets show a lock indicator instead of a resize handle while keeping their move and edit controls
- destructive removal lives in the right-side widget editor and requires confirmation

`WidgetChrome` owns the shared frame and edit overlay. Do not add per-widget or per-route hover edit buttons. `GridEditor` should only decide selection, layout, palette, and drawer state, then delegate frame rendering to `WidgetChrome`.

The editor owns the overlay's placement, stacking, and pointer behavior through its package CSS. The web app must explicitly scan `packages/dashboards/src` from its Tailwind CSS entrypoint; do not make widget editing depend only on utility discovery from a consuming route or a long-running dev-server cache.

The editor drawer is a full-height right panel on desktop. At mobile breakpoints it becomes a bounded bottom panel and reserves matching page space so the grid remains scrollable and widget controls cannot be covered by the editor surface.

Dashboard layout persistence remains explicit-save:

- Dragging, resizing, adding, deleting, and configuring widgets update the shell's local draft.
- Save writes the whole sanitized dashboard config through the dashboard mutation hooks.
- Cancel discards the local draft and returns to the last saved config.
- Successful mutations update the dashboard list and by-slug caches immediately, then invalidate for server truth.
- Exact Settings actions also populate and invalidate by-ID caches; `/d/$slug?dashboardId=<uuid>` must fail inline rather than silently resolving a same-slug copy.
- Failed saves keep edit mode open and surface an in-page error so the user's draft is not lost.

Use Settings > Dashboards for durable dashboard management:

- open or edit an exact system or personal dashboard row
- customize a system default into a same-slug personal override
- export YAML
- reset a same-slug personal override to fall back to its system default
- delete standalone personal dashboards
- admin/super-user lock, unlock, and restore bundled defaults

Normal routing selects a same-slug personal dashboard before the system default. Settings marks that row Active for you. System defaults remain installation-wide and admin-managed; Reset to app default is distinct from personal Reset to default. Managed page-composition additions do not require users to reset a personal dashboard.

## Data and Adapter Rules

If several widgets on one page need shared derived data, create a page-specific hook or adapter instead of duplicating fetch logic in the route and widgets.

Good examples:

- an overview hook that returns live state, last drive, and last charge together
- a costs summary hook used by several cost widgets

Bad examples:

- multiple widgets each reimplementing the same response normalization
- route wrappers doing heavy transformation that should live in hooks

When a chart is presented on both a dashboard and a dedicated detail page, share the typed chart component and data transform. Both surfaces should consume the same validated source rows and timeframe rather than maintaining separate chart-only aggregation paths.

Chart authoring is curve-first for rich time-series and independent charts. The standard editor exposes **Basics**, **Curves**, **Display**, and **Advanced**; it derives a compatible shared domain from selected data groups while incompatible curves remain visible with an explanation. Fixed-geometry bundled renderers expose only controls their production component consumes. Their X encoding, curve structure, mark, axes, display, and interaction contract are validated as immutable; use a custom slug when different geometry is required. A chart may combine up to four compatible data groups. Imported mixed-domain custom definitions remain unchanged and are edited through Advanced rather than silently normalized.

Preview the unsaved definition through `ManagedChartRuntime`, the same production registry and runtime adapter used by assignment-driven dashboard catalogs. A bundled slug always retains its established specialized renderer. Rich renderers receive supported series/display edits; fixed-geometry renderers receive only their declared capability subset, and frontend/API validation rejects everything else. Placement metadata only controls where the chart is eligible. Database definitions are authoritative; portable import and export serialize that same validated structure. Keep explicit regressions for renderer-family routing, required X encoding, preview/dashboard parity, and rejected no-op edits.

## File Placement Checklist

### New built-in dashboard page

- route file in `apps/web/src/routes/`
- optional page-local composition component in `apps/web/src/components/dashboard/` or a page-specific route folder
- default config in `packages/dashboards/src/defaults/`
- new widgets in `packages/dashboards/src/widgets/`
- new hooks in `packages/hooks/src/`

### New user-dashboard capability

- shared shell behavior in `apps/web/src/components/dashboard/`
- dashboard framework support in `packages/dashboards/src/`
- avoid putting framework behavior directly in `apps/web/src/routes/d.$slug.tsx`

## Review Checklist

Before merging dashboard frontend work, verify:

1. The route stayed thin.
2. Shared shell behavior was reused where possible.
3. No new slug-based branching was added to the shell or renderer.
4. Generic UI stayed in `packages/ui`.
5. Data access stayed in `packages/hooks`.
6. Default and user dashboards still follow the same edit/lock mental model.
7. Empty, loading, and error states still exist.

## When To Introduce a New Abstraction

Introduce a new shared abstraction only when at least two dashboards or routes need it.

Preferred order:

1. reusable UI primitive
2. reusable hook
3. shell-level composition prop
4. framework-level abstraction

Do not jump straight to a new framework primitive if a page-local component or hook is enough.
