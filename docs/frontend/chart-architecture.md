# Chart architecture

Riviamigo charts are first-class persisted resources. A database chart record owns server metadata and a versioned `ChartDefinitionV1` config, and that persisted definition is the runtime source of truth. The stable `slug` is the durable identity used by dashboard favorites, widget display overrides, exports, and assignments; the database UUID is only an internal record identity. Import and export use one versioned `.riviamigo-chart.json` envelope around this same validated record shape; the file is a portability mechanism, not a second runtime definition system.

## Ownership and resolution

The visual compatibility source is the pre-migration hard-coded renderer at
full revision `dbd7ae58be996e6eb5a1b01582ab73f46fb388af`; the current persisted bundled baseline is revision 5.
Database state makes that contract editable; it does not replace the
specialized renderer or alter the canonical appearance of an unedited bundled
chart. See [Chart compatibility testing](./chart-compatibility-testing.md)
for the immutable oracle and release checks.

- Bundled rows have `owner_id = NULL`, `is_default = true`, and a baseline revision.
- After migrations, API startup advances bundled system rows with an older baseline revision in place. Their UUIDs and slugs remain stable; personal rows and account chart favorites are not part of the seed update.
- A personal row with the same slug shadows the bundled row for that user, including when the personal row is disabled or unassigned.
- Reset removes the personal same-slug row. Reset to app default updates the system row from the canonical seed.
- Standalone personal charts use their own slug and can be deleted.

The API resolves ownership before applying `is_enabled` and dashboard placement filters. This prevents a disabled personal override from leaking the system chart back into a dashboard.

Every bundled chart is assigned to one or more runtime page placements. The persisted Overview dashboard remains slugged `dashboard`, but charts are placed on it as `overview`. `@riviamigo/ui/lib/chartPlacement` holds that mapping: the chart section and **Settings > Charts** (tags and the Assigned dashboards window) read the dashboard slug through it, and every chart save writes `overview`. Charts saved with a `dashboard` placement still count: `useEffectiveCharts('overview')` asks the API for both spellings, and the next save of the chart rewrites it. Every page-scoped chart catalog uses this same assignment-backed path; page tags determine dropdown eligibility while the shared host, runtime, and renderer remain identical. The Phantom Drain subpage (`/battery/phantom-drain`) is not a sixth dashboard: `BatteryPhantomDrainPage` renders one `DashboardChartWidget` with a code-defined instance (id `d2000002-0000-0000-0000-000000000010`, `page: 'battery'`, default chart `phantom-drain`), so it resolves the Battery placement. Its favorite key includes that instance id, so it is separate from the Battery page's chart favorite. The Health page (`/vehicle-health`) renders no chart widget and has no placement. Fresh and restored Overview dashboards select `projected-range-mileage`; an account-scoped saved favorite still takes precedence. Battery, Charging, Efficiency, and Trips retain their page-specific defaults.

The first persisted-chart baseline accidentally serialized the two mileage charts as single-curve, numeric-odometer definitions. The shared compatibility adapter recognizes the complete obsolete serialized fingerprint—not merely the slug or curve count—and restores the current bundled timestamp/dual-axis structure before either dashboard rendering or editor initialization. Placement, timeframe, and primary curve color are tolerated by fingerprint matching; repair preserves placement/color and restores the canonical dashboard timeframe so preview and dashboard cannot diverge. Any other curve, source, axis, display, or interaction edit is treated as intentional and is not rewritten. The editor marks an upgraded draft unsaved so the user must review and save before the repaired personal definition replaces its stored value.

## Definition and safety boundary

Definitions are validated with the shared Zod schema in `packages/dashboards/src/charts/schema.ts` and mirrored Rust serde validation in `apps/api/src/services/chart_validation.rs`. V1 accepts only allowlisted source IDs, typed fields, chart marks, bounded transforms, and the safe arithmetic expression parser. SQL, JavaScript, remote URLs, executable renderer imports, arbitrary CSS, and HTML are rejected.

The canonical bundled inventory is `packages/dashboards/src/charts/defaults/defaults.json`. TypeScript imports and validates that file directly; there is no parallel authoring catalog. Run `pnpm charts:sync-defaults` after changing the JSON seed, and `pnpm charts:sync-defaults --check` in CI. Personal rows are never rewritten by seed synchronization.

The canonical allowlisted source capability manifest is `packages/dashboards/src/charts/sources/sources.json`. The frontend registry and API `/v1/chart-sources` response consume that same manifest. The editor capability resolver expands `metrics.series` from every `/v1/metrics/catalog` item with `supports_series=true`, while preserving specialized source fields. Rust validation requires the metric parameter to name the same known series-capable metric used by the field binding.

## Runtime data flow

The chart host resolves every page-scoped catalog from assigned database records and passes the active record into one shared chart frame. Overview, Battery, Charging, Efficiency, and Trips therefore (and the Phantom Drain subpage, through its Battery-placement widget) use the same picker, settings panel, measured plot, mobile viewer, focus restoration, favorite behavior, and renderer; only their placement-filtered dropdown contents differ. Explicit fixed catalogs remain available for non-page embedded uses. Assignment metadata such as `placements` only controls eligibility. A known bundled slug always selects its established specialized renderer, whether the record is the system baseline, a saved customization, or an unsaved editor draft. Custom slugs use the registered definition renderer.

The portable bundled-renderer manifest fixes each slug's renderer family, trusted X encoding, supported curve fields, and editing profile. Editing is declared per slug rather than inferred from the underlying chart primitive: most rich time-series slugs consume editable series/display inputs, while Charging Curve Analysis is fixed-geometry even though it uses the rich primitive internally. Fixed-geometry aggregate, pill-bar, charging-curve, phantom-drain, and tire-timeline renderers expose only curve color. The phantom-drain renderer labels its Y axis with the percent sign alone; its stored unit (`% SoC lost`) describes the data but is too long for every tick, and the chart title already names the measure. All bundled charts inherit the active dashboard timeframe. The frontend compares a draft with the bundled definition by value, ignoring object key order, because a definition read back from Postgres `jsonb` has the bundled content in a different key order; comparing serialized text would flag every untouched app default and keep Save disabled. Frontend and API validation reject changes to ignored curve structure, marks, axes, display, interaction, sources, timeframe, units, empty copy, renderer ID, and X encodings. This closed capability boundary prevents a valid saved definition from becoming an empty, divergent, or visually unchanged chart.

`packages/dashboards/src/charts/defaults/defaults.json` is the single serialized installation/reset baseline. The TypeScript catalog imports and validates those definitions instead of reconstructing them. Renderer routing and widget dimensions remain code metadata because they select an existing component and layout; they are not a second visual chart definition. `apps/api/charts/defaults.json` is a synchronized installation artifact generated from that baseline, while database rows are authoritative after installation.

`packages/hooks/src/chartSources.ts` executes trusted adapters through one `useQueries` call and normalizes endpoint-specific responses into `ChartDataset`. Normalization materializes the global X field plus any per-curve X fields, removes rows without a usable shared-domain value, and preserves value alignment. The capability manifest pins every bundled X kind, binding, and field before a definition reaches its specialized adapter. Rich time-series adapters map marks, fill, interpolation, concrete theme colors, legends, grid, tooltip, points, curve settings, empty copy, both axes, and visible axis titles into the established production component. Line or step plus `fill: true` maps to that component's existing area mode. Specialized aggregate source calculations and geometry remain component-owned; imported definitions cannot supply executable query code or ignored presentation settings.

The normal rich/custom editor is curve-first. It combines series-capable metric catalog entries with specialized manifest fields into one searchable curve catalog and derives the compatible X domain automatically from the selected data groups. Incompatible choices remain visible but disabled with an explanation. Rich-editable bundled slugs expose the curve fields their established renderer can consume; independent custom charts use the complete compatible catalog. Fixed-geometry bundled renderers show canonical curves read-only except for supported color. Bundled timeframe is visibly inherited from the active dashboard; relative/lifetime policies are custom-chart features. Advanced JSON is validated against the same boundary and cannot bypass it. Every unsaved draft is previewed through the same adapter and renderer path as a saved record.

Chart data, definitions, axis units, fixed domains, reference lines, and saved manual axis ranges all use stored units (`mi`, `mph`, `Wh/mi`, `psi`, `C`, `m`). Rendering converts them to the user's **Settings > Units** in one place per renderer family: `ChartDefinitionRenderer` converts each series by its field unit (falling back to its axis unit), numeric X domains, fixed ranges, reference lines, and axis labels, and every bundled rich renderer in `DashboardChartWidget` draws through `UnitAwareRichTimeSeriesChart`, which converts by `yUnit`, `yRightUnit`, and a non-time `xUnit` and reports resolved axis ranges back in stored units. Conversion of a unit that already matches the preference is the identity, so renderers that pre-convert (the efficiency charts, which follow the efficiency display choice) pass through unchanged. The chart settings panel and the chart editor's fixed ranges show and accept values in the user's unit and save them in the stored unit; the editor resolves an axis's stored unit from the source manifests through `chartAxisStoredUnit`, the same rule the renderer applies to dataset fields. Both renderers and the editor subscribe to unit changes. Unknown units such as `%`, `kW`, and `kWh` are never converted.

`RichTimeSeriesChart` fits an automatic Y axis to the totals of stacked bars (`charts/stackedBars.ts`): bars stack when they share a `stackId` and an axis, and positive and negative pieces add up separately. Explicit ranges are used as given.

A source field marked `calendarDay` in the source manifest is a date without a time of day, sent as UTC midnight (`day_start`). When every source of a custom chart has such an X field, the chart places and names its dates in UTC, like the period charts, so the app timezone cannot move a bar to the day before. Other time fields are moments and follow the app timezone. Mark any new day field.

The precedence for display behavior is transient preview state, dashboard/widget overrides keyed by stable slug, chart-definition defaults, then renderer fallbacks. Dashboard-specific settings do not mutate the chart definition.

Which charts a Charts section (`chart/catalog` widget) lists is decided in one place, `widgets/chart/chartSectionCatalog.ts`: an assigned section lists the viewer's effective records for its placement (its `page`, else the dashboard slug) that are enabled or required, and a fixed or legacy section lists its bundled `chartIds`. A section with a Group lists that minus `options.hiddenChartIds`, the charts someone unticked in **Available charts**. Saving only what is hidden matters because one built-in page is shared by people with different charts: a chart the editor could not see (another person's, disabled only for them, or added later) is never hidden by their choice, and hidden entries they cannot see are kept when they change other boxes. An entry is the chart's slug, or `slug@id` for a personal chart (`hiddenChartKey`), because slugs are unique only per owner. A Group's `chartIds` are ignored: older sections and the bundled defaults hold partial lists that never hid anything. Changing the Group removes both options. A viewer whose charts are all hidden gets the whole group. The section widget, the sensor card's **Linked chart** editor, and the card's view-mode link all read it through `useChartSectionCharts`, so a card can only link to a chart its section would offer. A linked card stores `options.linkedChart = { sectionWidgetId, chartSlug }` (validated by `LinkedChartOptionSchema`; anything else is no link). In view mode `DashboardGrid` provides a dashboard-scoped channel (`DashboardChartLinkProvider` in `widgets/chart/chartLinks.tsx`); the card posts a request on it and the section applies it through `useFavoriteChartSelection`'s session `selectChart`, so the section's configured default and the viewer's saved favorite are never written. A request waits while a deferred section has not mounted and is dropped once the section has applied it or cannot list the chart. `GridEditor` renders no channel, so cards are never links while editing. A link whose section or chart is gone renders a plain card; the API stores widget options as opaque JSON, so the link needs no migration.

Chart color tokens are theme-independent persisted names. The shared registry
contains Classic, RAD, and inherited custom values for every legacy token plus
sixteen ordered series slots. Recharts and SVG consumers use runtime variables;
Canvas, uPlot, and MapLibre consume concrete snapshot colors and subscribe to
revision changes. Literal custom light/dark colors do not change with the active
theme. Existing definitions, defaults, slugs, and bundled renderer assignments
remain unchanged.

## Period bar charts

Energy Charged, Charging Cost, Daily Driving, and Energy Cost per Mile draw one bar per
day, week, or month through the shared `PeriodBarChart`. The API always returns daily or
per-session rows; `packages/ui/src/lib/chartPeriods.ts` groups them in the
browser, so switching the period makes no request. The period a chart opens with
is the `grouping` parameter of its source, allowed only for sources and
renderers with the `periodGrouping` capability and validated by the API. A
viewer's pick is kept in memory (`useViewerPick`) and never saved.

A source can make bars selectable with `selectedStart` and `onSelectPeriod`, and
hand its zoom to the page with `zoom` and `onZoomChange`, as Daily Driving does
on a dashboard with Trip History or Trip Map. Both live in one `ChartBarFilter`
(`WidgetCtx.tripBarFilter`, and `chargeBarFilter` for Daily Charge Sessions): a
bar picked, the bars dragged across, or a bar picked among those. The tables and
the map narrow their own `from`/`to` with `chartBarFilterRange`, so the cards and
chart keep the page's range. A chart without `onZoomChange` keeps its own zoom,
which filters nothing. `markedStarts` lights up periods without picking them. Daily
Driving fills it from the trips selected in `tripSelectionStore`.

`PeriodBarChart` only puts its parts together. In `packages/ui/src/charts`:

- `periodBarLayout.ts`: the measurements, as plain functions.
- `usePeriodBarLayout.ts`: measures the plot and places everything in it.
- `usePeriodZoom.ts`: dragging to zoom, kept here or by the page, and telling a drag from a click.
- `PeriodBarControls.tsx`: the Day, Week, Month control and the legend.
- `PeriodBarPlot.tsx`: the Recharts drawing.
- `periodBarShape.tsx`: one bar, its data type, and how it is picked or marked.
  A datum's `pieces` color parts of the one bar inside its rounded shape; they
  are not separate `Bar`s, so the bar stays one control.
- `PeriodTooltip.tsx`: the tooltip table.

Recharts 3 remounts every rectangle whenever a `Bar` renders again, which drops
the click or keyboard focus on a bar. In these files keep the `Bar`
elements and axis props memoized, use a path string for `dataKey`, and pass
anything that changes per render to the shapes through context.

## Chart views

Efficiency by Temperature is one chart with two views, for renderers with the
`viewSwitch` capability. `DashboardChartFrame` draws `ChartViewSwitch`, keeps
the viewer's pick with `useViewerPick`, and passes the view to the plot through
`ChartViewContext`. The view a chart opens with is the `view` parameter of its
source, validated by the API; a chart without one opens as bars, so the bundled
definition and its baseline revision did not change. The chart editor's preview
has no frame and always draws the saved default. Both views read one list of
bands, so their figures cannot differ.

## Compatibility and verification

The production renderer contract is tested against a hand-authored oracle from
`dbd7ae58be996e6eb5a1b01582ab73f46fb388af`, never against the current seed. The matrix covers all 19 active
bundled slugs (Efficiency by Speed, Efficiency by Trip Length, Charging Cost,
Daily Driving, and Energy Cost per Mile were added after the migration and record their own contract), including renderer family, axes, domains, series semantics,
units, legend, smoothing, connection gaps, and empty copy. The editor preview
uses the same `ManagedChartRuntime` adapter as dashboard assignments, so a
saved record and its unsaved draft follow the same production renderer and
runtime contract for the same effective definition. Rich-editable slugs
serialize through the same rich-chart props, while fixed-geometry slugs retain
their component-owned geometry. Reset returns to the bundled seed; duplicate
creates an independent slug; import/export round-trip the validated portable
definition; save/reload preserves intentional edits. Run the commands in
[Chart compatibility testing](./chart-compatibility-testing.md) before
publishing renderer or seed changes.

## Extension procedure

To add a source, add its capability manifest, curve-catalog metadata, trusted adapter, normalized dataset fixture, and API validation coverage. To add a renderer, register an explicit `rendererId` plugin with a typed input contract and compatibility predicate, plus a justification for why the shared rich-series renderer cannot express the semantics. Keep manager rows free of chart-data queries and preserve the shared frame and mobile viewer behavior.
