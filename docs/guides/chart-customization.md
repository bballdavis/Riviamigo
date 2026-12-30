---
app_page:
  - settings.charts
  - charts.editor#editor
---

# Chart customization

Open **Settings > Charts** to manage chart defaults and personal charts. The manager distinguishes app defaults, customized copies, personal charts, disabled charts, locked rows, and unassigned rows.

## Lifecycle

- Editing an app default creates a personal same-slug customization for your account.
- Reset to app default removes that personal customization and reveals the bundled chart again.
- Duplicate creates an independent personal chart with a new slug.

- App defaults and same-slug customizations always use the same established production renderer. Rich-editable charts expose the curve, axis, color, mark, fill, ordering, and display inputs their specialized renderer consumes. Fixed-geometry aggregate, charging-curve, pill-bar, phantom-drain, and tire charts expose only supported color controls (the Daily Phantom Drain has two, one for each alternating park); ignored visual edits are rejected instead of being silently saved.
- A disabled chart keeps its dashboard assignments. Re-enabling restores those placements and preserves the stored favorite.
- Assignments control which dashboard catalogs include an enabled chart. An enabled chart with no assignments is saved as **Unassigned**.

Bundled charts are protected by the revision-5 compatibility contract. The
Overview, Battery, Charging, Efficiency, and Trips pages share one chart host
and production renderer; assignments only control which chart names appear in
each dropdown. The Phantom Drain page, under Battery, uses the same chart host
with the Battery assignments, so a chart you assign to Battery can appear
there too. Its chart keeps its own favorite. The Health page has no charts and
is not part of this list. See [Phantom Drain](./phantom-drain.md) and
[Vehicle Health](./vehicle-health.md). The editor's live preview uses that same production renderer and
runtime contract. The
legacy `Chart rate curve`/`charge-session-curve` bundled entry is retired in
favor of the DC charging chart; existing charge-session detail views are not
removed.

Use **Create chart** or **Import** for a personal chart. Imports are validated before a database row is created, and a slug conflict creates a copy instead of overwriting an app default. Export downloads a versioned `.riviamigo-chart.json` file containing the same validated database definition, and Import reads that same format. Riviamigo does not create or depend on separate per-chart definition files at runtime.

## Editor

The full-window editor is available at `/settings/charts/new` and `/settings/charts/:chartId`. Rich-editable and independent charts use the curve-first workflow: choose values, then edit each supported curve input. Fixed-geometry bundled charts keep their established curve type, ordering, axes, and display behavior and show only supported color controls. Bundled charts inherit the active dashboard timeframe, while independent charts may choose dashboard, relative, or lifetime policies. The editor derives and validates the trusted X domain; Advanced JSON cannot change a bundled renderer's required X field or save an option that component ignores. The live preview uses the unsaved draft through the same runtime adapter as a saved chart, so supported visual changes appear before saving. Saved definitions can reference only Riviamigo's allowlisted source registry. They cannot contain SQL, JavaScript, remote URLs, HTML, or executable imports.

### Efficiency Trend rolling average

The Efficiency Trend draws each trip as a point and a line through the
distance-weighted average of the trips before it. In **Curves**, **Rolling
average** sets how far back that average reaches from each trip: **24 hours**,
**7 days** (the default), or **30 days**. The legend and hover tooltip name the
window, for example **7-day avg**. If you renamed the line yourself, your name
is kept.

The setting belongs to this chart only. It changes the line, not the summary
cards above the chart or the other charts on the page. It is saved as the
`window` parameter of the chart's `efficiency.trend` source (`24h`, `7d`, or
`30d`); any other value is rejected. A chart saved without one, including the
app default and copies made before this setting existed, uses 7 days. The
average also counts the trips in the window before the selected date range, so
a 7-day or 30-day line starts at its full average instead of rising from the
first few trips.

### Default period

**Energy Charged**, **Charging Cost**, **Daily Driving**, and **Energy Cost per Mile**
draw one bar per day, week, or month. In **Curves**, **Default period** sets which one the chart
opens with. Anyone looking at the chart can still switch it there; that pick
is saved to their account and does not change the chart for anyone else. It is saved as the
`grouping` parameter of the chart's source (`day`, `week`, or `month`); any
other value is rejected.

### Default view

**Efficiency by Temperature** can be drawn as a **Bar chart**, one row per
temperature band, or as a **Bar + line chart**, with distance as bars and
efficiency as a line. In **Curves**, **Default view** sets which one the chart
opens with; the app default is **Bar chart**. Anyone looking at the chart can
still switch it there; that pick is saved to their account and does not
change the chart for anyone else. It is saved as the `view` parameter of the chart's
`efficiency.temperature` source: `bar-line`, or `bar` or nothing for bars. Any
other value is rejected. An independent copy made with **Duplicate** uses the
custom chart renderer and has no view switch.

### Phantom drain park colors

The Daily Phantom Drain draws each parked period of a day as its own segment and alternates two colors between neighbouring parks. In **Curves**, **Park color A** and **Park color B** use the same color field as every other chart: theme accents, semantic and status colors, or a custom color. Both start on their **Default** option, violet and sky, so a chart you never edited looks the same as before. Hover tooltips on the chart's Battery > Phantom Drain page show each park's swatch in its color.

- If you choose only **Park color A**, **Park color B** becomes a lighter shade of it on a dark theme and a darker shade on a light theme, so parks stay distinguishable instead of drawing one solid bar.
- If you choose only **Park color B**, **Park color A** stays violet.
- Choose a **Default** option again to put one color back. Resetting the chart to the app default restores both.

The second color is stored on the chart's first curve as `alternateColor` in its definition, validated like any other chart color (a known token, or a hex, `rgb()`, `rgba()`, `hsl()`, or `hsla()` custom value). Only the Daily Phantom Drain accepts it; the other bundled charts reject it.

Bundled charts always use the active dashboard date range. An independent chart may use a relative or lifetime policy, labeled by the editor and runtime so its scope is explicit. Dashboard-specific display settings continue to override visual defaults without changing the saved chart.

The manager and editor are responsive surfaces. On mobile, assignment choices open in a touch-sized selector, editor sections are single-column, and Save remains in the sticky top bar.

When an old mileage record is detected, Riviamigo repairs only the known
incomplete migration fingerprint, keeps its allowed placement/color
customizations, restores dashboard timeframe inheritance, and marks the editor draft unsaved. Review and Save persists
the repaired definition; Cancel leaves the stored record unchanged. Reset
removes a same-slug personal override and restores the app default.

For maintainers, the compatibility matrix, deterministic visual-test rules,
required commands, and add-a-chart checklist are in
[Chart compatibility testing](../frontend/chart-compatibility-testing.md).
