# Riviamigo Brand And Visual System

## Audience

Frontend contributors and reviewers making shared UI decisions.

## Source Of Truth

This document is the canonical visual system reference for Riviamigo. Update it when reusable patterns, tokens, icon usage, spacing, page composition, or copy conventions change.

## Adjacent Docs

- [`./index.md`](./index.md)
- [`./frontend/dashboard-architecture.md`](./frontend/dashboard-architecture.md)
- [`./contributing.md`](./contributing.md)

## Identity

| Item        | Guidance                                        |
| ----------- | ----------------------------------------------- |
| Name        | Riviamigo                                       |
| Tagline     | _Your Rivian, deeply understood._               |
| Personality | Precise, premium, technical                     |
| Visual mood | More instrument cluster than generic SaaS admin |

## Tokens

Token values live in `packages/ui/src/tokens/globals.css`.

Rules:

- Use semantic tokens only.
- Do not add raw hex, named colors, `rgb()`, or arbitrary Tailwind palette colors.
- If a needed color does not exist, add a token first and then use it semantically.
- `scripts/local-ci.mjs` enforces this rule across production web, UI, dashboard,
  and hook code. Its allowlist is limited to token definitions, approved palette
  tables, CSS variable reads, chart token seams, and test fixtures.

## Account-backed appearance and themes

Appearance mode and theme selection are independent account settings. V2 reads
and writes use `/v2/auth/preferences/theme` with an ETag; `/v1/auth/preferences`
continues to project `theme_mode` and the classic/RAD base for compatibility.
The selected value is either a built-in theme ID or an exact, published custom
revision. Publishing a newer revision never silently changes an account's
selection.

Settings → Appearance is the theme-selection surface, with a gallery of built-in
and owned custom themes. Light/Dark/System is also available from the desktop
sidebar (expanded or collapsed) and mobile navigation. The desktop mode
control is icon-only, right-aligned beside Sign out; mobile keeps an icon-only
header shortcut, visible both with navigation closed and inside the open menu. All mode controls update the
same account preference and preserve the selected theme and custom revision.
Footer status, battery percentage, range, Settings, and Sign out share 14px
labels with the same UI font and weight. Status and utility icons share a 16px
box on desktop and a 20px box on mobile. Numeric telemetry uses tabular figures
without switching font families. All connection states use this same sizing.
Theme Studio owns custom interface and chart overrides plus the brand-asset
status surface. Trusted brand-paint editing remains locked until the runtime can apply
validated paint slots to the inherited artwork.
Draft previews are scoped unless the user explicitly enters the visibly labeled,
memory-only full-app preview. No theme state is stored in `localStorage`.
Classic-dark is applied before authentication and after logout/account changes.

The theme runtime writes the effective mode to `<html>` as the class `light`
or `dark`, resolving System mode from `prefers-color-scheme` and re-applying
when the OS scheme changes. Tailwind's `dark:` variant is bound to that class
in `apps/web/src/index.css`, so `dark:` utilities follow the app's selected mode,
never the OS directly. Do not add `@media (prefers-color-scheme)` rules to app
styles; prefer semantic tokens, and reserve `dark:` for paired assets such as
light/dark vehicle artwork.

`packages/themes` owns the semantic catalog, Classic and RAD definitions,
inheritance validation, all sixteen ordered chart-series slots, legacy aliases,
brand manifests, deterministic generated artifacts, and registry hash. Run
`pnpm themes:generate` after source changes and `pnpm themes:check` in review.
Production components consume semantic tokens; raw colors and named utility
colors are rejected by `pnpm colors:check` outside the documented owner files.

The RAD built-in is app-specific visual direction inspired by Rivian's white,
gold, orange, teal, and green RAD identity. Its saturated gold, vermilion,
teal, and white treatment includes sixteen unrepeated chart-series colors in
each mode. Dark mode uses gold controls on teal surfaces; light mode uses a
near-white canvas with concentrated gold, red-orange, teal, and blue accents.
Its values are accessible Riviamigo choices,
not a claim about exact Rivian brand colors. Both modes cover surfaces, text,
borders, states, charging and drive modes, overlays, shadows, focus treatments,
charts, and maps.
RAD light mode uses `#FCFCFA` for the page, white elevated surfaces, and
`#F8FAF9` for secondary surfaces so gold, red-orange, teal, and blue remain
distinct without tinting the whole interface. Automatic dashboard sensor chips
use stable data-category slots. Energy uses `series-01`, counts use `series-02`,
range and miles use `series-03`, and efficiency uses `series-04`; adjacent cycle
summaries use a later slot when they sit beside a count card;
battery health, degradation, capacity, cost, share, rate, and limit categories
continue through the later series slots in their shared sensor definitions. The
RAD light slots are intentionally vivid: gold, red-orange, teal, and blue lead the
primary dashboard categories. Their light-mode numeric values use a readable
companion derived from the same slot, while icons, sprites, and decorative
borders keep the vivid series color. These are data categories, not status
indicators: Classic keeps automatic sensor chips monochrome, and Success,
Warning, Danger, and Info remain independent semantic tokens.
Ordered series alternate hue families, and consecutive trip routes consume the
six map colors in order before repeating. Explicit route colors still take
precedence.

Chart definitions persist theme-independent tokens or literal light/dark custom
colors. New categorical series use `series-01` through `series-16`; legacy names
remain valid. The shared color field groups theme series in a swatch-bearing
accent picker alongside semantic colors, and opens the controlled ColorPicker
for visual OKLCH authoring plus Hex, RGB, HSL, and
OKLCH inputs. Edited colors persist as deterministic sRGB hex. After sixteen
series, renderers cycle colors and add distinct line/point patterns.

Application brand consumers resolve through the runtime asset snapshot backed by
the theme registry. The generated asset manifest records every variant and its
checksum. RAD masters live in `packages/themes/src/rad-assets.mjs` and generate
self-contained SVG logo, wordmark, compact icon, and small-size favicon assets.
The lettering is outlined; no fonts, raster images, or external files are needed.
`pnpm themes:generate` regenerates them and `pnpm themes:check` detects drift.
Classic retains its original raster-backed artwork. Custom brand-paint editing
remains locked; new geometry alone does not add runtime paint-slot support.
Review RAD artwork at favicon, sidebar, login, and high-resolution sizes.
The favicon is also the source of the iOS home-screen icon, which is drawn from
it (`apps/web/src/pwa/touchIcon.ts`, see `docs/frontend/pwa.md`). Keep favicon
artwork a self-contained tile so the icon ends flush at the edges.
The documentation site remains static Classic and account-independent.

## Typography

- Display and headings: Space Grotesk
- Body and UI copy: Inter
- Monospace: JetBrains Mono

Common usage:

- Page title: `text-2xl font-bold font-display`
- Section title: `text-base font-semibold`
- Card label: `text-[11px] font-semibold uppercase tracking-widest text-fg-tertiary`
- Body: `text-sm`
- Meta or hint: `text-xs text-fg-tertiary`

## Core Layout Rules

- Preserve shared shell behavior through `PageLayout`, `AppLayout`, and dashboard shell seams.
- Prefer existing primitives and shared dashboard widgets over route-local card systems.
- Keep route files thin; visual composition belongs in components and shared seams, not branching routes.
- Use consistent card radius, padding, and surface hierarchy across pages.
- The Settings page shows the running version as a right-aligned title/subtitle pair mirroring the page heading: the monospaced version, with “Up to date”, the newer version in the warning color, or the update-check state beneath it. Keep it exclusive to Settings and link it to GitHub Releases in a new tab; missing build metadata reads “Unknown version.”

## Icon And Control Rules

- Preserve icon family consistency inside a page and within shared admin/dashboard surfaces.
- Use the full battery glyph for the shared Battery main-navigation destination; reserve level-specific battery glyphs for live status indicators.
- Prefer icon-plus-label patterns already established by shared primitives instead of inventing one-off controls.
- The sidebar footer places the GitHub Releases download icon at the far right of the Settings row, at the Settings icon's size. Keep both icons together when collapsed and in the mobile navigation drawer; preserve touch-sized link targets and visible keyboard focus. The icon renders only while a newer release exists, in the warning color with a rich tooltip showing the current and latest versions; otherwise the footer shows Settings alone.
- Keep control order stable when editing existing flows unless the redesign intentionally updates the documented pattern.
- Text inputs and textareas use the active theme surface for normal, focused, selected, and browser-autofilled values. The caret and selection use the accent token; browser-default autofill colors are not part of the product palette.
- New-password inputs keep their real requirement directly below the field. Start neutral, show unmet requirements while the user types, and use the positive status treatment only once every displayed rule is satisfied; do not make users discover password policy through a failed submission.
- Dashboard toolbar controls use the elevated surface consistently across vehicle selection, efficiency toggles, date-range triggers, and compact leading filters. Keep neighboring controls on the same 36px height, preserve a 44px minimum hit target when a control is used in a dense content panel, and place page-specific leading actions before vehicle selection.
- Compact Health telemetry uses the same card, line, icon, and efficiency-toggle language as dashboard surfaces. Group the top panel under Connectivity with separate Wi-Fi signal, throughput, and Wi-Fi status metrics; use the shared Material Wi-Fi statusbar icon series, expose numeric dBm and throughput values, and let selected unit preferences control efficiency and mass values.
- Dashboard management rows use matching secondary icon-plus-label buttons for Open, Edit, and Export. Action groups wrap on small screens without shrinking below touch-safe targets; destructive Reset, Delete, and Restore actions remain visually distinct.
- Long-running destructive operations use a confirmation dialog with explicit impact copy and a typed phrase, followed by one viewport-bounded progress surface. Run compatibility or safety preflight before enabling the destructive action and summarize blockers in the dialog. Report byte progress only when measurable and use named phases for server work; keep validation failures, rollback state, and recovery actions visible instead of implying false precision.
- User-facing choice menus use the shared `SelectPicker` surface with a checkmarked selected state, keyboard navigation, and in-app dismissal; native browser select menus are not part of the product UI. Lists long enough to need scanning (the Vehicle Overview stat rows, which offer every current vehicle reading and show it in the user's unit settings) turn on `SelectPicker`'s `searchable` mode: a search box at the top of the menu that takes focus on open, matches every typed term against the label, `keywords` and value, and shows `group` headings; Enter picks the first match and the arrow keys move into the list.
- Settings edits are staged, never saved per control or per card. Every editable field, select, and switch in a Settings section registers a draft with `SettingsDraftProvider` (`useSettingsDraft`, `useStagedValue`), and one shared `UnsavedChangesBar` (bottom of the viewport, safe-area aware, full width on phones) offers **Save** (save icon, primary) and **Discard** (trash icon, ghost) for the whole page; Cmd/Ctrl+S saves. Do not add per-section Save buttons or "Saved." text. Validation and server errors appear in the bar and next to the affected fields, and the bar stays open until the save succeeds. Switching sections or the vehicle/row being edited, or leaving the page, with unsaved changes asks Save / Discard / Stay. One-shot actions (create, delete, run, upload, test, sign out, change password) stay immediate. Appearance changes preview live and revert on Discard.
- Settings has one full-width search box above the section picker (`features/settings/search/SettingsSearch.tsx`), a combobox with a grouped listbox: each group is headed by its section's icon and name, each option is at least 44px tall, and the list scrolls inside `max-h-[min(26rem,60dvh)]` so it fits a 375px screen. Up and Down move through results, Enter or a tap jumps, Esc clears, and `/` focuses the box outside text fields. The result count is announced through a live region without `role="status"`. A jump goes through the page's own section switch (so `?section=` and the unsaved-changes guard still apply), then scrolls (smoothly unless `prefers-reduced-motion`), focuses the control and rings it with `data-settings-highlight`, an accent `--rm-accent` outline defined once in `index.css`; never add a raw color for it. The search index is generated from the controls (`apps/web/src/generated/settingsSearchIndex.ts`): every new Settings control spreads `{...settingsTarget('<section>-<name>', { label, description, keywords })}` onto the control or its wrapper (which renders the `data-settings-anchor` attribute that `Input`, `Button`, `Switch`, and `CardTitle` forward), and an entry that is only for some roles carries a `requires` flag that mirrors the rule that shows the control. Anchors the JSX cannot spell inline (lookup tables, props forwarded through a helper, an anchor rendered by more than one element) are declared in a module-level `defineSettingsTargets({...})` literal beside the component. `pnpm settings:index` regenerates the index, and `pnpm docs:check` fails when it is stale or when a form control in a Settings section file has no target; a control that is deliberately not searchable (a confirmation field, a viewer option) opts out with `data-settings-search="skip"` and a comment saying why. See "Making a setting searchable" in `docs/contributing.md`. A link from elsewhere in the app can open one vehicle's editor with `/settings?edit=<vehicle id>` (a malformed id is ignored): `VehiclesSection` opens it once the list loads, only for an owner or manager, and `VehicleBatteryEditor` reveals the **Target Tire Pressure** field the same way a search jump does. Vehicle Health's tire target chip uses it.
- Boolean settings use the compact shared `Switch` primitive with native button keyboard behavior and `role="switch"`; do not substitute oversized route-local toggles or checkboxes.
- Forms that take a self-hosted server address (such as Settings > Import history > Home Assistant URL) use a text input with `inputMode="url"`, `autoComplete="off"`, and no spell check, not `type="url"`, so a bare `192.168.1.20:8123` that the API completes itself is not blocked by the browser. Their placeholder is an IP-address example, because mDNS names rarely resolve from inside Docker. A one-of-two form choice such as the import Mode uses a full-width `SegmentedControl`, and an on/off option such as long-term statistics uses a `Switch` row (label and description on the left, switch on the right, wrapping with the text on phones) rather than a checkbox. Multi-select groups, such as import metric groups, remain checkboxes.
- Authentication settings lead with sign-in options (SSO, password login, and automatic SSO), followed by provider connection, account access, and advanced provider options. Show environment ownership where it explains a disabled control; omit repeated saved-state badges. Client-secret replacement or removal stays pending until the page-level Save bar succeeds.
- Account invitations show the site's available sign-in methods beside the invited email, default to all currently available methods, and explain the selected account policy before the administrator creates the one-time link. Activation shows only methods permitted by the invitation and currently available on the site.
- Chart-assignment badges use the shared tag icon and deterministic token colors. Keep the assignment editor icon-only, chip-height, and immediately adjacent to the badge group; enabled state belongs at the bottom-right of the chart card, apart from ordinary actions.
- Dashboard edit mode uses compact icon controls directly on each widget. Keep edit and move controls visibly present with subdued default contrast, strengthen them on hover/focus/selection, and never make pointer hover the only way to discover or activate them.
- Resizable dashboard widgets use a persistent subtle corner handle in edit mode. Fixed-size widgets use a lock indicator and must not expose a resize hit target.
- Theme selection is an account-backed Settings → Appearance interaction, not a
  shell/sidebar toggle. Keep mode and theme as separate responsive controls,
  show loading/conflict/rollback/error states, and pin custom selections to an
  immutable published revision.

## Responsive Control Surfaces

- Shared control surfaces must be mobile-friendly by default. Validate the real interaction at small-screen breakpoints in the same change.
- On desktop, compact settings surfaces should anchor to their trigger instead of covering unrelated content.
- On mobile, the same shared surface should fall back to a bottom sheet or modal with safe-area padding, clear dismissal, and stacked full-width controls.
- Chart assignment and chart confirmation dialogs are opaque portalled surfaces: constrained dialogs on desktop and full-viewport, safe-area-aware dialogs on mobile. They trap and restore focus, lock background scrolling, keep the heading/actions reachable, and scroll only the choice or content region.
- A page with edits the user has not saved (dashboard edit mode, Settings drafts) asks before leaving, using one pattern: `ResponsiveDialog` with a heading, one sentence of copy, and a footer of three buttons. On a phone the buttons stack full width with the primary action on top (`flex-col-reverse` over DOM order Continue/Stay, Discard, Save) and on `sm` and up they sit in a row aligned right. The safe choice (**Continue editing** on a dashboard, **Stay** in Settings) comes first in the DOM, takes initial focus, and is what Escape and a tap outside the dialog do; **Discard** is `danger`, **Save** is `primary` and shows loading while it runs. A failed save closes the prompt and leaves the user on the page with the page's own error. The dashboard version is `DashboardLeaveGuard`, which is mounted only while the draft is dirty and wires the prompt to TanStack Router's `useBlocker` (`withResolver: true`, `enableBeforeUnload: true`) so sidebar links, other in-app links, and browser Back and Forward are covered; refresh and tab close get the browser's native warning, which cannot be restyled.
- The chart editor places its wide production preview before a narrower single-column form on desktop and stacks preview before controls on mobile. Section navigation may scroll horizontally, but form content and save actions must remain viewport-reachable.
- The chart editor is curve-first. Its ordinary sections are Basics, Curves, Display, and Advanced; source bindings and raw domain fields are implementation details, not primary navigation. The editor derives a compatible shared domain from the chosen curves, keeps incompatible curves searchable with a plain explanation, and puts uncommon data controls in progressive disclosure inside the affected curve. Every curve uses the same card and offers independent mark, fill, color, axis, order, legend, removal, and data controls; changes must update the production preview immediately.
- Chart settings use one centered, viewport-bounded modal on desktop and mobile. Keep its sections scrollable inside the dialog, keep the header visible, and group display/curve controls and per-axis range controls in collapsible sections. Lay paired numeric range fields out as two distinct columns. Entering Manual range mode seeds empty fields from the chart's currently rendered axis range.
- Mobile primary navigation is a full-screen sheet, not a scaled-down desktop rail. Keep destination navigation at the top and vehicle/account utilities at the bottom; use an explicit close control, preserve focus on dismissal, and provide at least 44px touch targets (56px for primary destinations).
- The app is installable and draws edge to edge (`viewport-fit=cover`). Anything fixed to a viewport edge — the mobile header, bottom bars, sheets, and full-screen dialogs — pads for the matching `env(safe-area-inset-*)` value, and page content offsets below the header by the header height plus the top inset, then adds the same padding as its other sides (1rem, 1.5rem from `sm`) so the page title never sits against the header. Do not hard-code a 56px header offset. `theme-color` follows the active `--rm-bg-surface` token so the status bar blends with the header; never set it to a literal color outside `index.html`'s pre-theme fallback.
- In the collapsed desktop sidebar, center the vehicle connection indicator when no live battery indicator is available; use the two-column status layout only when both indicators are present.
- The dashboard editor follows this rule as a bounded bottom panel on mobile and must reserve enough document space to keep widget controls scrollable above it.
- The dashboard view grid picks its tier from its own width (a `dashboard` container query), never the viewport, because the desktop sidebar takes width from it. Under 34rem it stacks widgets in one column. From 34rem it reflows them in reading order: the narrowest widgets take a third of the row, quarter- and third-width widgets and short half-width ones (such as sensor chips) take half, and everything else takes the full width; every widget starts at its saved height, and widgets other than charts grow to fit, so nothing clips. Only from 58rem does it use the saved 12-column layout with fixed row heights, except that a table (a widget registered with `growsToFit`) makes the rows under it grow to hold every row it shows, so it never runs past its cell over the widgets or the page footer below it; every other cell is size-contained and keeps its saved height. This middle tier is what foldables, tablets, phones in landscape, and narrow desktop windows see; check it at about 670px (a foldable's open screen) and 1024px with the sidebar, not only at phone and full desktop widths.
- Widgets size themselves from their own width as well. A table switches to its card list whenever its container is narrower than the table needs (`useTableFit` from `@riviamigo/ui/hooks`), so no table is squeezed or scrolled sideways at an in-between width. This applies to dashboard table widgets and page tables (Phantom Drain periods, the Ownership cost breakdown) alike. Size the switch from the columns the table shows by default, each as wide as its header (label, info mark, sort arrow) or its widest value, never from a viewport breakpoint, which ignores the sidebar.
- Sensor chip values take the largest size between their type-scale step and the step below at which the text fits the chip on one line (`valueWidthEm` against the chip's `cqi`). A short reading such as "38 psi" stays full size in a narrow chip, and "1,211.3 kWh" shrinks just enough not to wrap onto the sparkline. A trailing unit is set at 0.6em in `text-fg-tertiary` and never wraps away from its number, and assistive technology reads the value as one phrase. Percentages, money, durations and words stay whole.
- In chips narrower than 15rem, the title tightens its tracking and its gap before the icon. A title that still does not fit truncates and shows in full on hover.
- A sensor chip is a size container (`@container/chip`), so it has no content width of its own. Never put it where its width comes from its content, such as an `inline-flex` wrapper or a shrink-to-fit cell; it collapses to its padding. A `Tooltip` around a chip needs `className="w-full min-w-0"` and `triggerClassName="grid w-full min-w-0"`.
- Conditional dashboard previews use a compact labeled segmented control in the shared editor drawer. The selected state uses the existing accent treatment, while both choices remain readable and touch-safe on mobile.
- Compact controls still need touch-safe hit targets, readable labels, and enough spacing for numeric inputs, segmented toggles, and sliders.
- Reusable settings panels should stay within shared seams such as `packages/ui`, dashboard widgets, or shared shell controls rather than route-local popovers.

## Shared Component Patterns

### Cards

- Standard cards use the existing surface, border, and radius system.
- Prominent cards should still look like part of Riviamigo, not a special-case microsite.
- Compact card badges should use the shared `Badge` primitive instead of ad hoc border pills. `Badge` never wraps its label; give it room rather than squeezing it into a narrow table column.
- Settings lists of jobs or tasks use stacked rows, not wide tables: title and a one-line description on the left, a muted meta line below (`schedule · Last run … · result`, errors in `text-status-danger`), and the status badge plus action button on the right, moving below the text on phones. Never-run items show a neutral `Not run yet` badge without a dot; `Running`, `Done`, `Failed`, and `Paused` use the info, success, danger, and warning variants with a dot.
- Only show timeframe badges when the timeframe itself adds meaning. For battery and charging summary cards, omit `Current` labels and use a small `Lifetime` badge only on lifetime-scoped history cards.
- Multi-day time-series axes use concise calendar-date labels with no repeated dates. Preserve exact timestamps in the hover tooltip; only intraday axes show clock times.
- Range-scoped sensor cards must display a server-calculated value for the selected dashboard timeframe, never the last point from their background sparkline. Use the shared tooltip trigger beside a compact domain-specific label when a derived value needs a short explanation.
- A card linked to a chart (`SensorChipCard`'s `link`) is one real `<button>` spread across the whole card under its content, so a click, tap, Enter, or Space anywhere on it opens the chart; the content lets the pointer through, and only the title's own controls (the help `?`) stay clickable above it. Mark it quietly: the `Card` `hoverable` treatment (pointer cursor, `border-strong` border, shadow on hover), a 12px Lucide `ChartLine` glyph in `text-fg-tertiary` after the title, and an inset `ring-accent` focus ring. Its accessible name says where it goes ("Show Battery Health chart in Battery Charts"). The whole card is the target, so it is never under 44px tall. Activation switches only what the chart section shows and scrolls the section into view only when it is off screen (smooth, or instant under reduced motion), clear of the fixed mobile header; it never changes the section's default or the viewer's favorite. In edit mode, and when the link is stale, the card renders as a plain card with no glyph.

### Charts

- Fixed and assignment-driven dashboard catalogs use one shared chart frame. Overview must retain the same picker, settings, plot spacing, mobile viewer, focus behavior, and production renderer as the same chart on Battery, Charging, Efficiency, or Trips.
- Dashboard sensor sprites and time-series charts use the editor-selected curve color. For sensor cards, that explicit choice carries through the metric icon, sprite, and accent border; light-mode data-colored values use a readable companion from the same selected color. Automatic returns the card to its theme-assigned slot. Canvas renderers must resolve theme tokens such as `var(--rm-accent)` before drawing.
- Line and area charts expose one display control, **Smoothing**, as a single slider ordered from least to most smoothed: `Off` (recorded values joined by straight lines), `Curve` (recorded values joined by a rounded line), then the time windows `15 min`, `1 hr`, `6 hr`, `24 hr`, `3 days`, and `7 days` (values averaged over that window, joined by a rounded line). Do not split it back into separate filter and curve controls: averaging evens a line out across its points and the curve rounds it between them, dense series need the first and sparse series the second, and the reader should not have to know which is on screen. Sprites default to `24 hr` and dashboard charts to `15 min`. The setting applies to every compatible curve in the active chart, and a control is never shown where it would do nothing.
- Smoothing changes only the drawing. Each smoothed value is a time-weighted average of the line through the recorded samples, so a burst of dense readings cannot outvote a long quiet stretch. It stays inside the recorded range, the line starts and ends on the recorded values, a straight trend stays straight, and a series that only rises (an odometer) is never drawn falling. The rounded line is one shape-preserving curve shared by rich charts and sparklines; it never rises above or dips below the two values it joins. Timestamps, point counts, and null-gap behavior are unchanged.
- Bars, scatter points, stepped lines, categories, and supporting series that opt out are always drawn from recorded values. A bar sprite instead offers **Time bins**: a non-raw window adds its source values into non-overlapping bins, so activity totals remain truthful while the card is easier to read; `Raw` keeps one bar per reading.
- Ordinary quantitative bars use the shared filled-bar treatment from `CHART_BAR_STYLE`: semantic chart colors, quiet gridlines, consistent width/opacity, and rounded tops where the renderer supports them. Bars stand flat on the axis: round the top corners only, never the base. Outline-only bars are not the default dashboard treatment.
- Rich time-series charts give the plot as much room as possible. Each Y axis is sized to its measured labels with a 4 px gap to the plot, and a right axis gets the same outer margin as the left, so both label columns sit the same distance from their edges. Without an explicit range, line charts run edge to edge over the span where a drawn series has values; bar charts leave half a slot at each end so the first and last bars are whole, and a lone bar gets one day rather than the span uPlot would invent for a single point. Multi-day date ticks carry no year within 90 days ("Dec 15") and month and year beyond it ("Feb 2027"), so the last label fits at the plot's right edge. A chart of daily bars labels the bars' own days, counting back from the newest, and reserves right padding for half of the last label. The chart may shrink below 320 px so it never overflows a phone card.
- Dense categorical and daily bar charts preserve every mark and full interaction target while adaptively reducing only visible text. X-axis labels use the established chart font, retain the first and last categories when they fit, and choose the densest evenly distributed non-overlapping set with at least 12 px between labels. Bar-value labels are selected by descending value with 6 px collision padding so the most useful values remain visible. Do not aggregate, rotate, truncate, scroll, or narrow the default time range to solve label collisions. Recharts axes default to `preserveStartEnd` with a 40 px minimum tick gap; small specialized categories such as the rotated Speed Histogram may document an exception.
- Every interactive bar chart must expose the date/category and formatted metric value on hover. Stacked bars must also provide a legend and keep hover/click hit-testing on the full bar rather than individual visual segments. Daily charge-session composition clips the full stack to one rounded outer silhouette so its segments remain flush and visually consistent.
- Timeline interval bars follow the same filled-bar treatment and expose the complete bar as a 44px keyboard/touch hit target. Their horizontal position and width always use the interval's actual timestamps. Overlapping intervals are stacked into visual lanes, not summed; reserve a compact bottom band (about 30% of the plot) so interval context does not overpower a primary trend. Hover and focus show the trip route, time, duration, and distance, and Enter/Space activates the trip.
- Keep chart geometry semantically appropriate: daily totals may use one filled series, while daily charge-session composition remains a stacked AC/DC/Unknown view.
- The charge-session detail chart (`ChargeSessionTraceChart`) shows evidence and trend together: each power reading is a translucent accent point, thinned to about one per 6 px while keeping the peak, with a 2 px accent trend line (a local linear fit through every reading, broken across gaps) and the battery level as a 1.5 px sky line on a right axis framed in whole tens. The power axis starts at 0 kW. Points estimated from battery level are amber and labeled **Estimated from battery level**. Time ticks fall on whole 5-minute to 6-hour steps, as many as the width fits.
- Hover tooltips list the drawn series first, each with its color swatch, then the summary rows (tooltip-only series without a color of their own, such as a daily average or a count) under a thin divider, in secondary text and without a swatch, so a summary is never mistaken for a series. When a series means something different at each point, such as the parked periods stacked into a day's phantom drain bar, give it per-point `tooltipLabels` that name that point ("Parked 9:55 PM–Dec 14, 7:10 AM", with a date on any end outside the bar's day) instead of a positional label; a point without one leaves the series out of that tooltip. Session bars stacked on a page that also shows a category breakdown use hues the breakdown does not (the phantom drain bars alternate violet and sky by default beside Parked Energy's accent, amber and green). A chart whose bundled renderer alternates colors across stacked segments exposes one color field per alternate, each with a **Default** option, and when only the first is customized it alternates a lighter (dark theme) or darker (light theme) shade of it rather than one solid color; the tooltip swatch is each segment's own drawn color.
- A chart whose catalog entry declares the `points` capability gets a **Show readings** switch in the Display section of its chart settings. Turning it off hides the points but keeps their values in the hover tooltip; the trend line and other series stay. When one legend mixes points and lines, the line series use a short line swatch instead of a dot, so a reading dot and a trend line of the same color stay distinct.
- Charging-curve analysis uses dense power-colored evidence points, fading from accent orange at lower power to green at higher power. Its single compact comparison button overlays the chart rather than consuming chart height and cycles a smooth local-regression trend line through Observed, Best observed, and Off; the default is the representative observed regression, a best-observed mode must name its upper-quartile method, and estimated history must remain visibly distinct and excluded from both summaries.
- On mobile, dashboard charts expose an on-theme expand control. The expanded viewer is an opaque, safe-area-aware fullscreen surface: its picker and close controls are anchored to opposite viewport edges so they do not consume chart height. They fade after the viewer first becomes available and return on a chart tap or Enter/Space, while the viewer uses a solid accent rotate prompt with large iconography before landscape exploration. The viewer must prevent page scroll, overscroll, and background interaction until it closes.
- Time and numeric charts support horizontal range selection, touch-first pan and pinch exploration in the viewer, and a conditional top-right icon-only reset control that returns to the full range. Categorical charts keep full category/value detail and touch-safe selection rather than simulating a meaningless zoom level.
- Running cost comparisons use the shared `CostTimelineChart`: straight point-to-point lines on a true time axis, with a one-time cost drawn as a vertical step at the instant it lands and never smoothed. The primary series is thicker and drawn on top. Months that are estimated or projected sit on a quiet shaded band with a small label. The chart has no floating tooltip; a dashed cursor line follows hover, tap, or a range slider, and the inspected values appear in a readout beside the chart so they stay readable on touch screens. The readout lists each series' total, what it added that month, its difference from the primary series, and any one-time costs that landed; on phones the monthly amount moves under the name instead of taking its own column.
- Series toggle chips are rounded rectangles (`rounded-lg`) that match the app's other controls. A selected chip shows its series color as a thick (2px) border instead of a color dot; an unselected chip keeps a neutral border of the same width so toggling never shifts the layout. Supporting explanations and derived sentences for a card go in a rich tooltip behind an info icon beside the card title, not in body text.
- Wide comparison tables switch below the `xl` breakpoint to one card per row item: a full border in the item's series color, the headline value at top right, the main categories as labeled tiles, and a full-width tile below them that totals the minor items and shows each one that applies as a small chip tinted in its own color, with its own icon (oil: droplet, brakes: disc, tires: ring, service: wrench). When the labeled chips do not fit on one line they drop to icon and amount first (the label stays in the tooltip and for screen readers), and wrap to a second line only if that still does not fit. Do not make small screens scroll a wide table sideways.
- Dense analytical pages such as Ownership use `text-base` for body copy and table values, `text-sm` for supporting detail, and `text-xs` only for tile labels and fine print, with supporting text in `text-fg-secondary` rather than tertiary. Series colors on one chart must be distinguishable in the active theme: skip a token that matches the accent, and give near-duplicates (teal beside emerald, indigo beside sky or violet) to series that start hidden.
- Segmented toggles mark the selected option with an accent border and a light accent tint, not only a background change, so the selection reads at a glance. Build them with the shared `SegmentedControl` primitive (`fullWidth` for equal-width choices that fill a form column, such as the charge-session location and cost modes), which also draws the group with the stronger `border-border-strong` outline; don't hand-roll a new one.
- The Vehicle Overview header carries two icon-only controls: a telemetry indicator (radio-tower glyph tinted positive when fresh, warning when stale, tertiary while awaiting data; the exact state lives in its tooltip and accessible name) and a cluster/map segmented toggle (gauge and locate glyphs). The initial view is the user's saved choice (`overview_view` in their account preferences), and the cluster for anyone who has not picked one. The map view replaces only the right-hand stat column with the shared `TripMapChart` centered on the vehicle, so the SoC panel and vehicle image never move; the map panel bleeds to the card edge like the stat rows it replaces. The vehicle is marked with its own overhead artwork (48px long) traced by a 2px accent outline that follows the vehicle's silhouette, with no badge or ring behind it, pinned to its location and turned to the direction its nose points (`facing_deg`, which corrects the GNSS course after backing into a space; the live course while moving), rather than a plain dot. Only the no-artwork fallback (a car icon) uses a round accent ring. Maps too narrow for a full credit line (such as this column) pass `compactAttribution`, which collapses the basemap credits behind a small info button that expands them in place. Both controls are 44px in the stacked phone tier and 32px once the card is 34rem wide. In the three-column tiers the SoC panel and the stat rows bleed to the card's outer border: their outside edge drops its border and corner radius and sits flush against the card edge, while the inside edge keeps its rounding. When the card is at least 34rem wide but its dashboard grid is narrower than 58rem (a foldable's open screen, tablets, phones in landscape), the grid lets its cell grow, so the card splits onto two rows instead of squeezing three columns into one: the SoC panel and the vehicle share the first row, and the map or the stat rows take the full width of the second. In this split tier nothing bleeds, so every panel keeps its full border and rounding, and expanding only makes the map taller. Its SoC panel is 12.5rem wide and sets each row's label and value on one line, like the plug-state row (a value too long for the line, such as ten hours or more to the limit, wraps below its label rather than truncating it); only the one-row tier, whose details column is 107px, stacks label over value. A card narrower than 58rem inside a wider grid (a custom layout) sits in a fixed-height cell and keeps the one-row tier. The map panel carries icon-only tabs in its top-right corner, as one group: square against the card edge, `rounded-bl` on the inside, a translucent `bg-bg-elevated/50` with a light backdrop blur so the map shows through, and `accent` glyphs so they stand out against the map (each firms up to `/85` on hover and keyboard focus), 44px on phones and 32px from the three-column tiers. The expand tab is always there. While the vehicle is navigating, a whole-route tab (the `Route` glyph) sits on its inside, separated by a hairline, and takes an `accent/25` wash while it is on (`/35` on hover and keyboard focus, so the state never disappears under the pointer). Expanding collapses the SoC panel to its battery rail (the rail keeps an accessible SoC label), slides the vehicle column left at its normal width, and gives the freed width to the map, animating `grid-template-columns` unless reduced motion is requested. The map canvas keeps the expanded column's width throughout and sits centered in the panel, which clips the overflow, so the transition only reveals more of an already drawn map instead of resizing the WebGL canvas every frame (which made the vehicle jitter off-center). The panel sets `--rm-map-overlay-inset-x` so `TripMapChart`'s credits stay inside the visible frame; reuse both for any map whose frame animates. On phones and in the split tier it instead makes the map taller, without animating. The expanded state is saved per user (`overview_map_expanded` in their account preferences, collapsed by default), so the map reopens at the size the user left it; the cluster view always uses the normal layout regardless. A drive wave (`OverviewDriveWave`) runs along the map panel's bottom edge: one 3px line, flat on the bottom edge and running off both sides so the panel clips it, that lifts into smooth humps hugging the values. In gear it shows a large hump around the speed (number over a small `mph`/`km/h` label, in the user's speed unit) with a smaller hump beside it for the gear letter; parked or asleep it is a single low hump around "Parked". Parked on a charger, the gear's hump holds the charging state instead: a 20px bolt (`Zap`) over a 9px `fg-secondary` label, an `fg-tertiary` outline over "Plugged in" while no power is flowing and filled in `accent` over "Charging" while it is. The narrow column shows the bolt alone, at 16px. While the vehicle is navigating, a third hump to the right of the speed holds the arrival time (15px, with the day period in the 9px `fg-secondary` unit-label style so it takes little room) over the time left; in the narrow column it takes the place of the gear or charging hump (except in reverse) and drops the day period. The line uses the `drive-wave` tokens, teal (`--rm-drive-wave-line`) along the flat run warming to gold (`--rm-drive-wave-crest`) over the crest of every hump: the gear, the speed or "Parked", and the arrival time; reverse turns the line and the gear letter `status-warning`. The speed follows the user's speed unit through `formatSpeedParts`, so a Custom unit mix applies. Everything under the line is a `bg-surface` tint over a blur of the map, so values stay readable while the map above stays sharp. The blur is a copy of the map, not `backdrop-filter`: Chromium blurs a backdrop across the element's whole bounding box regardless of `clip-path` or `mask`, which fogs the map above the line. `TripMapChart` hands its canvas to `onRenderFrame` after each frame, and the wave copies and blurs just the band beneath it, clipped to the wave shape. Use the same approach for any other non-rectangular glass over a map. The humps keep a flat lead-in past the panel corners and tighten their shoulders rather than crowd the edges in the narrow column, and the line animates between states unless reduced motion is requested. Because the wave owns the bottom edge, this map places its compact credits button top-left (`compactAttributionPlacement`). While the vehicle is navigating, the map draws its planned route in `--rm-drive-wave-line`: the part ahead at 5px, the part already driven at 4px and 35% opacity. The destination is pinned with the Rivian mark (`RivianMark`, 24px) in `--rm-drive-wave-crest`, with its name on a `bg-surface/85` chip beneath; a charging stop the planner added is a 20px `bg-surface` disc ringed in the route teal with a bolt, and any other stop the same disc with a pin. Pins carry a `bg-surface` halo so they read on any basemap, and sit beneath the vehicle. The map keeps following the vehicle; the whole-route tab instead frames what is left of the trip (the vehicle, the route ahead, and every pin; the part already driven is drawn but not framed), padded clear of the tabs, the wave, and the canvas margins the panel clips, and turning it off returns to the zoom in use before. A route that arrives without a usable line still shows its pins, and the tab frames those. If the live connection drops, the route stays for one minute and is then removed until the server confirms it again. Route and pins go through `TripMapChart`'s `routes` (`colorVar`, `width`, `opacity`, `fit`), `markers`, `camera`, `fitKey`, and `fitPadding`; reuse those for any other map that follows a point along a line.
- Settings sections that group a feature's options (such as Settings > Ownership) use one card per section, titled with a 20px icon in a color of its own and a bold heading in primary text; neighbouring sections never share an icon color. Editable schedules show one card per item, headed by an icon that names what the item is (rotation, inspection, fluid, filter, coolant, plugs, gears, pads, tires) in a tinted square and the item's name as a large title in the same color; item colors cycle down the list so neighbours differ (no field label, no colored side edge). Wide cards hold every field on one row; on phones the intervals share a row and the category, cost and delete share the next. Each item states its pace at the owner's own mileage ("about 1.4× a year") and its yearly cost.
- A page's view toggle and its settings action share one row at one control height (44px on phones, 36px from `sm`). On phones the settings action is icon-only with an accessible name. Headline figures use `SensorChipSummary`, which renders through the same `SensorChipCard` body as the dashboard sensor widget, so a page chip and a dashboard chip are the same component, not look-alikes; never hand-build a chip. Render Iconify icons (`lucide:…`, `mdi:…`) only through `AppIcon` from `packages/dashboards/src/icons/AppIcon.tsx`, never `@iconify/react` directly: `AppIcon` routes icon loads through Riviamigo's proxy, and without it an icon on a page that never loads the dashboard editor stays blank. Pass its `definitionId` when a dashboard sensor definition covers the same figure, so the page chip inherits that sensor's icon and data-category slot, and reserve `accentBorder` for the single most important figure. Ranges such as a SoC change render a real arrow icon between the endpoints (with screen-reader text "to"), never an ASCII `->`.
- In the Vehicle Overview's vehicle panel, the picture, its tire labels, and its lock icons are one unit whose outermost parts are the rear-gate and frunk badges. The unit is centered by the outer edges of those two badges, so the room outside each is equal for every picture (Rivian's own and the packaged fallbacks) and in every layout tier. Derive the offset from the badge positions and sizes (`resolveVehicleUnitTransform`); do not tune a fixed offset per picture. Whether the vehicle is locked is one 28px icon-only badge in the panel's top-right corner, `rounded-lg` to set it apart from the round per-part badges: a closed padlock in `status-positive` when every lock is locked, an open one in `accent` when any is unlocked, and an `fg-tertiary` padlock until all four doors have reported. Its rich tooltip (hover, keyboard focus, or tap) gives the state as a headline, then one row per lock the model has, with unlocked rows in `accent`. The badge keeps a 44px touch target without growing.
- Card section titles on Ownership use `text-base` bold in full-strength text with a 20px accent icon, so they stand apart from body copy. Explanations of how a card works live in a rich info tooltip beside the title (bold heading, then items with a tinted icon and a bold title in the item's color; two columns from `sm`), not in body text under the card.
- A status tile or badge that shows only an icon or a one-word state (the Health page's Collector, 12V, Thermal, and Tires tiles, and the Tire Pressure and Diagnostics badges) is a focusable button wrapped in the shared rich `Tooltip`, and it shows its state as text beside its icon. The tooltip content is `HealthInfoCard`: a header with the item's icon in a status-tinted tile, its name, and a status-colored state pill; one sentence on what it measures; a compact facts table of the readings behind the state (mono, tabular, right-aligned values); a status-colored "Why" list when it is not normal; an accent "What to do" list of practical next steps (or "Nothing to do." when it is normal); and a footer with when it was updated and, in accent, where selecting it leads. Keep it `w-80` and capped at the viewport width. Build the reasons, facts, and steps in pure modules (`healthTileReasons.ts`, `healthDiagnosticGuide.ts`), not inline. Status panels are thin single rows (icon, title, an info button with the same card, and the state badge on the right) with no body text; the title never truncates, and the badge wraps below it when space runs out. Explain Rivian's raw values (such as `NORMAL_OPERATION`, `off`, `Ready_To_Download`) in plain words in a pure guide module (`healthSignalGuide.ts`), and show an unknown value as Rivian sent it, title-cased. A card that sits beside a taller one in the same row stretches its rows to fill the height (Doors & Gates beside Tire Pressure). A tile that leads to a details card scrolls to it (smooth, or instant under reduced motion), moves focus to the card, and on a touch screen takes two taps: the first shows the explanation, the second goes to the card. Keep the button's accessible name (`Tires: Check`) and a 44px minimum height.
- Determinate progress for something the vehicle is doing (an OTA download or install) uses `SoftwareProgressBar`: a label and a mono percent above a 6px rounded track in `bg-bg-elevated` with an inset `border` ring, filled in `status-info`. Show a bar only while a real percent is known; a stage without one stays text. The Health page's Software popup and Software card share one pure view model (`softwareSummary.ts`, over `@riviamigo/ui/lib/ota`), so a stage, schedule, or blocker reads identically in both, and any detail Rivian has not reported is left out rather than shown as a dash. Build hashes appear as a small mono chip of the first seven characters, never as the headline. A version history is a dotted timeline, newest first, with the current entry's dot in `accent` and a `Current` badge, `start → end · duration` under each version (a real arrow icon with screen-reader text "to"), collapsed after four entries behind a "Show all N" button with `aria-expanded`.
- A list row with several actions (Settings > Dashboards) shows each as an icon-only secondary button, 44px on phones and 32px from `sm`, with `gap-1.5`, and no two actions in the list share a glyph (open: external link, edit: pencil, customize: person with pencil, duplicate: copy, export: download, lock/unlock: padlock, restore bundled: factory, reset to default: counter-clockwise arrow, delete: trash). Destructive actions use the `danger` variant. Each button carries an accessible name that includes the row (`Export: My Charging`) and sits inside the shared `Tooltip`, whose content is: a 24px icon tile (accent, or `status-danger` for destructive actions) beside a bold action name, one sentence on what it does for this row, and a quieter `fg-tertiary` line when it asks for confirmation first. Keep the copy and icons in one catalog next to the list so the tooltip, the label, and the glyph cannot drift apart.
- Every popover must stay inside the window: the shared `Tooltip` flips and clamps on its own, and a custom panel measures its space before paint and opens above its anchor when there is no room below.
- The Ownership month slider sits on the chart's time axis: its track is inset by `COST_TIMELINE_PLOT_INSET` so it spans exactly the plot area, and its value is a time snapped to whole months, so the mark always lines up with the dashed cursor. It keeps a native range input for keyboard and screen-reader support, hides its thumb, and draws the Rivian mark (no circle) in the accent color at the thumb's position, with a halo in the page color so it stays clear of the filled track.
- A breakdown of one total into a few named shares (the charging session's **Energy breakdown**: battery, heating, vehicle) lists one row per share instead of a stacked bar: a series-color dot and label (with a short `fg-tertiary` description from `sm` up), the mono amount and its `fg-tertiary` share of the total on the right, and below them a 6px rounded proportion track in `bg-bg-elevated` with an inset `border` ring, filled in the share's series color. Every value stays visible, so no hover panel is needed, and it reads the same at 375px. A figure Riviamigo estimated rather than one the vehicle reported is marked where it is shown: `est.` in `fg-tertiary` after a table value, `≈` before a chip value with **Estimated from battery level** as its second line.
- A stacked bar that splits a total opens a panel on hover with a mouse and on tap with touch (tap again or tap outside to close); Enter opens it from the keyboard. Keep the panel flush with its bar (use padding, not margin) so the pointer can move onto it. The panel lists every segment with its legend color, amount, and share of the total, and closes on an outside tap or Escape.

### Maps

- **Follow appearance** paints OpenFreeMap vector basemaps from the active theme instead of the provider's stock palette, so maps match their cards in classic and RAD, light and dark. `packages/ui/src/lib/basemapTheme.ts` owns the transform; `TripMapChart` applies it through MapLibre's `setStyle(url, { transformStyle })`. Do not recolor maps elsewhere. A map forced to the other light/dark mode (the Vehicle Overview's map override and the Trips table's map toggle) keeps the provider's stock style for that mode, because the theme tokens describe only the app's own mode; it is themed again once the app's mode matches.
- Layers are matched by layer type and OpenMapTiles `source-layer`, never by provider layer IDs:
  - Background and land use the map ground. In dark themes the ground is `--rm-bg-surface`. In light themes it sits halfway from `--rm-bg-surface` toward `--rm-bg-elevated`, so white road fills stay visible.
  - `water` and `waterway` are muted tints of `--rm-status-info`. `park`, park-like `landuse`, and vegetated `landcover` are lighter tints of `--rm-status-positive`. Glaciers and ice stay neutral.
  - Roads, rails, buildings, boundaries, and other features keep the provider style's tonal hierarchy: casing still sits darker than its fill. Each one moves from the ground toward `--rm-text-primary`, or back toward the page or surface, by the same amount it differed from the stock background. Ink-ward mixes are capped, so roads stay quiet and trip routes, the active point, and the vehicle marker lead.
  - Every text label uses `--rm-text-secondary` (water names lean toward the water tint), with a halo in the ground color at 1.75px. Unit tests hold every label at WCAG AA (4.5:1) against its halo in all four built-in theme modes.
- The transform only touches layers backed by the provider style's own sources. App overlays (`trip-*` layers, DOM markers), raster layers, and icon-only symbols such as road shields are left as they are.
- A palette or custom-theme change repaints the loaded map in place with `setPaintProperty`. It does not reload the style, so route overlays never flicker. A light/dark change still swaps the provider style (Positron ↔ Dark) and themes the new one.
- Named presets (Positron, Bright, Liberty, Dark, Fiord, 3D) keep the provider's stock look. Raster providers (CARTO, custom XYZ) cannot be recolored per layer and are left unchanged.

### Vehicle artwork

- Rivian API artwork remains the primary source. Local model artwork is the final fallback for missing image metadata, protected-image fetch failures, browser image errors, and demo/test vehicles. Packaged fallbacks support R1S, R1T, and R2; the legacy R2S model value resolves to the same R2 artwork while existing `r2s/` asset URLs remain stable. Unsupported models keep the neutral vehicle icon.
- Rivian's image manifest is account-wide. Cache and serve only entries whose provider `vehicleId` exactly matches the selected vehicle's Rivian ID, including base artwork and overlays. Ignore unassigned preorder artwork and foreign or unidentified entries in older caches; they must not suppress automatic cache repair. An empty matching manifest is a successful Rivian response, not an account failure: keep the packaged fallback, record the vehicle's artwork state as failed with a no-artwork-yet reason, and retry on a long backoff. Vehicle-specific API artwork supplies the paint color; packaged model fallbacks have fixed paint and do not simulate the configured color.
- Resolve every consumer through `resolveVehicleArtwork(images, model, usage)` and render protected sources through `AuthenticatedVehicleArtwork` using its returned `fallback`. Do not hard-code route-local paths or implement a second placement picker.
- Packaged fallback art is for vehicles whose own artwork is missing or broken, never a stand-in while real artwork loads. While protected artwork is loading, `AuthenticatedVehicleArtwork` shows its `loadingIndicator` (nothing by default); the Overview frame shows the shared `AssistantWave`, a Rivian-assistant style sound wave that grows from the centre: ripples are tallest and gold in the middle, travel outward, and flatten to teal at both edges. It stays hidden for its first 250ms so quick loads never flash it, and shows a still waveform under reduced motion. Every artwork spot uses the wave while it loads, sized to the spot: `size="md"` for picture-sized areas (the Overview frame, the charging card's art side, the Health hero) and `size="sm"`, with fewer, longer ripples, for small spots (the Settings vehicle tile, and the Overview map marker, which shows the wave in a level accent-outlined pill and turns to the vehicle's heading only once its artwork is ready). Refreshing or clearing a vehicle's artwork in Settings also clears this browser's stored copies.
- Protected artwork URLs are content-addressed (the API names each mirrored file after a hash of its bytes), so the browser keeps loaded images in memory for the visit and in IndexedDB across reloads, with no expiry. Changed artwork or a reconnected vehicle arrives under a new URL. Each fresh vehicle list prunes stored images no vehicle refers to, and ending the session clears them all. The API's 202 restoring placeholder is never stored.
- Surface priority is part of the contract: Overview uses API overhead then the model overview; Charging uses API side-charging then the model charging composition; Health uses an explicit hero or three-quarter image, plain side, front, then the model health hero; Settings uses API side, model side, then the neutral icon. Local artwork never invents open-door or charging overlays.
- Source renders under `assets/vehicles_generated` are not presentation assets. Regenerate the transparent, normalized files under `apps/web/public/vehicle-images/fallbacks` with `scripts/build_vehicle_fallback_artwork.py`.
- The semantic canvases are stable contracts: `overview` is a 640×1440 portrait overhead image rotated by the shared overview frame; `charging` is a 1200×900 charge-port-end composition with no API crop transform; `health` is a 1600×900 three-quarter hero; `vehicle-card` is a 1200×560 plain side view stored as `side.webp`.
- API and local charging artwork intentionally use different presentation rules. Put fallback-only class and style changes in `fallbackProps` instead of adding model-specific CSS guesses to route code. R1 source crops focus on the front charge port, while the R2 source crop focuses on its rear charge port.
- Keep the transparent canvas and visible bounds consistent across models. Validate changes on both light and dark surfaces and run the artwork build in check mode before review.

### Empty, loading, and error states

- App-wide connection and update notices use `AppStatusBanner` at the top of the page content: a bordered surface card with a tinted icon tile (warning tone for offline or an expired gateway sign-in, accent tone for an available update), a one-line title, one sentence of consequence, and a single small action (**Retry now**, **Reload**). Gateway sign-in outranks offline, which outranks update; show one banner at a time. Do not use toasts for states that persist until the user acts or the connection returns.

- A persistent fact about the selected vehicle's connection that limits a page, such as an Authorized Driver Rivian account, uses `RivianDriverAccountNotice`: the same bordered surface card and accent icon tile as `AppStatusBanner`, `role="note"`, a one-line title and one or two sentences of consequence, and at most one small secondary action when the fix lives elsewhere (the Charging page's **Is this an Authorized Driver account?** variant links to vehicle settings for owners and managers). On the Charging page every variant ends with a ghost **Don’t show again**, which hides that note for that vehicle for the signed-in user on every device (`user_preferences.dismissed_notices`); wait for the user's preferences before showing the note so a hidden one never flashes. The connect completion screen's card has no hide action. Pages render it through `DashboardPageShell`'s `renderBeforeDashboard` so it sits at the top of the content; the connect completion screen shows the same card below its readiness message. The fix it points to is the **Authorized Driver** switch at the bottom of the vehicle editor (Settings > Vehicles > Edit vehicle), a staged field saved with the page's Save bar: a short label, the explanation in a rich tooltip behind an info icon rather than in body text, and the control offered only while Rivian has not reported the account's role. The vehicle card carries one **Rivian account: Authorized Driver** line, and only for a driver account.

- Use `<EmptyState>` and `<Skeleton>` from shared primitives when they fit.
- Error states should use the established inline treatment rather than plain text.
- Loading and empty states must match the surrounding page tone and spacing.
- Maps load with `MapLoadingState`, drawn by `TripMapChart`: the `AssistantWave` runs edge to edge across the dimmed map with **Loading map** beneath it in the display font. Maps shorter than 300px, such as the Overview card, get the compact size (`sm` wave, `text-xs` label). Pages pass `loading` to `TripMapChart` while routes are fetched instead of drawing their own placeholder; the map keeps the same loading state up until its first tiles are drawn, so it never blinks out between the two waits. A route load waits 250 ms before fading in; a tile load waits 250 ms before mounting it and then fades in at once (`delayed={false}`). The route canvas stays mounted underneath. Transient resource errors while loading do not replace it; only a real load timeout does, with the map error card.
- Shared status sensors should not drift between `Needs data`, raw `undefined`, and placeholder dashes. Use the blue `Unavailable` chip for never-seen data, and prefer last-known values plus a small `Last updated ...` line when historical data exists.

### Page composition

- Start from shared shell/layout primitives.
- Use ambient decoration sparingly and keep it `aria-hidden`.
- Do not put a fixed decorative layer behind the page at a negative `z-index` (the old `AmbientOrbs` corner glows did). The page wrapper's opaque `bg-bg-page` paints over it everywhere except below content that overflows the page, where it showed as a faint orange rectangle in the bottom-right corner.
- Accent color is for interaction, emphasis, and active state, not decorative noise.
- The optional **Help with this page** footer (`HelpFooter`) is a quiet, centered `text-xs text-fg-tertiary` line with an `ExternalLink` icon at the end of a page's normal content flow, below its last card. It is not sticky, boxed, or a bar, and it never appears in the sidebar or navigation. It opens the page's guide in a new tab (`target="_blank"`, `rel="noopener noreferrer"`, with an sr-only "(opens in a new tab)") and keeps a 44px (`min-h-11`) tap target on phones. It renders nothing unless the user turned on **Show help links on pages** in Settings > Appearance, which is stored per user in the browser. `AppLayout` renders it for every page, so pages and Settings sections name their guide (`helpPageId`) instead of adding their own link; full-screen editors that do not use `AppLayout` render `HelpFooter` directly.

### Documentation site

- `apps/docs` consumes `@riviamigo/ui/tokens/globals.css` directly and maps Docusaurus/Infima variables to the shared semantic tokens. Do not create a documentation-only color palette.
- Keep Space Grotesk headings, Inter body copy, JetBrains Mono code, the orange accent, shared surfaces, borders, radii, shadows, and focus rings aligned with the application.
- Documentation must support light, dark, and system modes through the same token values used by the app. Theme-specific selectors must include Docusaurus's `data-theme` attributes.
- Section landing cards clarify audience and reading order without becoming a separate marketing system. Technical pages remain direct, readable, and content-first.
- Desktop navigation and the mobile drawer expose the same Overview, Getting Started, User Guide, Operations, Development, and Reference structure. At approximately 390px, controls remain touch-safe, search remains reachable, and content never relies on horizontal scrolling.
- Documentation search uses the app tokens for its trigger, detached text-entry field, panel, focus ring, and selected results; the search UI must not fall back to the plugin's default purple palette.
- The documentation site contains no analytics, tracking pixels, cookies, or hosted search service. Production search is generated locally with the static site.

## Copy Tone

- Precise, not marketing-heavy.
- Technical but readable.
- Prefer direct status language over celebratory or vague system messages.
- Respect user unit preferences; never hard-code imperial-only wording. Data stays in stored units (miles, mph, Wh/mi, psi, °C, meters) and is converted only for display: format text with the `@riviamigo/ui/lib/utils` formatters, convert chart values and axis labels with `resolveDisplayUnit` from `@riviamigo/ui/lib/unitConversion`, and convert inputs back with `convertFromDisplay` so saved values stay in stored units. A surface outside `DashboardPageShell` calls `useUnitPreferencesVersion()` so it re-renders when the preference changes.

## Do And Do Not

### Do

- reuse shared primitives before building route-local UI
- update this document when a reusable visual rule changes
- check spacing, icon consistency, control ordering, and state treatments during review

### Do not

- add raw colors
- create one-off visual systems for single pages that should match the rest of the app
- treat “close enough” styling as acceptable when the app already has a documented pattern
## Runtime Health Indicators

Vehicle connection chrome must distinguish browser/API connectivity from the
upstream Rivian telemetry feed. A green **Online** state is valid when the local
live connection is open and the selected vehicle has no collector or
authentication failure. Missing credentials, an unhealthy collector, or a
silent WebSocket feed use the shared danger-tone **Feed unhealthy** state.
A vehicle whose collection a manager paused shows **Paused** instead, with a
neutral `fg-secondary` pause glyph (`CirclePause`): its feed is quiet on
purpose, so it never reads as a fault and raises no feed-health toast. The
expanded footer, collapsed sidebar, and mobile navigation share the label and
glyph through `getVehicleOnlineStateLabel` and `VehicleOnlineStateIcon`.
Telemetry-age warnings such as an old parked battery or range snapshot remain
informational freshness details and do not imply that the feed is disconnected.

A toast may carry one link to a guide (`action: { label, href }` on the toast
payload, opened in a new tab) and a longer `durationMs` so there is time to
read it and open the guide. Use it for a one-time pointer, such as the **Read
how and why** link shown after adding a vehicle whose Rivian account role Rivian
would not name; build the `href` from `helpUrl(pageId)` so `pnpm docs:links`
keeps it valid. Anything that must stay visible until acted on is a banner or
a notice, not a toast.

Runtime feed failures also emit an error toast with a 15-minute per-vehicle,
per-reason cooldown. Persistent failures may remind the user after the cooldown,
but status polling and page reloads must not create toast storms. Reauthentication
messages direct the user to **Settings → Vehicles**.

Estimated Rivian credential renewal is advisory chrome, not a feed-health
failure. Within seven days of the 180-day estimate, show a warning-tone action
in the expanded, collapsed, and mobile sidebar while preserving a healthy green
**Online** state when telemetry is working. The vehicle settings card repeats
the estimated date and recommendation beside the existing login-repair action.
Copy must say **estimated**, **renewal**, or **recommended** rather than claiming
that Rivian guarantees an expiration date.
