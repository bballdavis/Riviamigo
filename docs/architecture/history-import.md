# History Import

## Audience

Backend and frontend contributors changing how Riviamigo brings in history
that it did not collect itself. Self-hosters should read the
[history import guide](../guides/importing-history.md) instead.

## Source Of Truth

This document is canonical for the history-import design: where imported
history is stored, how it stays apart from collected telemetry, the Home
Assistant connector, the file format contract, and the HTTP surface. Update it
when any of those change.

## Why

Riviamigo only knows what it collected after a vehicle was added. Many owners
already have months or years of vehicle state in the Home Assistant Rivian
integration (`bretterer/home-assistant-rivian`) or in a time-series database
fed from it. Issue #156 asks for that history to show up in Riviamigo's charts
and trends without disturbing what Riviamigo collected itself.

## Goals

- Import history for one vehicle from Home Assistant directly, with a Home
  Assistant URL and a long-lived access token, or from a documented CSV or
  JSON file.
- Never change or remove a telemetry row Riviamigo collected.
- Make every import reversible as a whole (Undo).
- Make re-running the same import safe (idempotent).
- Put imported history in `timeseries.telemetry`, so every existing chart,
  trend, metric and rollup that reads telemetry shows it with no per-chart work.

## Non-goals

- No ongoing sync. Riviamigo collects live data itself; an import is a one-off
  catch-up. Running an import again later is safe and only adds what is new.
- No trips, charging sessions, state periods or costs are derived from imported
  samples. Home Assistant history is change-driven and too sparse to rebuild
  trips reliably. Trends that read trips or sessions start where Riviamigo's
  own collection starts. Every query that derives records from
  `timeseries.telemetry` (charging-session recovery and repair, charge window
  trimming and pricing, state-period reconciliation, trip battery fallback,
  vehicle facing, trip location and weather enrichment, route previews, and the
  operator backfill and rebuild binaries) filters `import_id IS NULL`, and so
  do the live and latest reads (overview live tile, vehicle health, field
  freshness). Read-only charts keep reading imported rows. The cost of a
  native charging session reads `telemetry_1min`, which cannot tell imported
  minutes apart; `fill_gaps` only writes where no collected row is within 30
  minutes, so this matters only for a session with an hour-long collection gap.
- Riviamigo never reuses the Home Assistant integration's Rivian login. Home
  Assistant does not expose it, and it is not needed: the history lives in Home
  Assistant's recorder.

## Storage

### `timeseries.telemetry.import_id`

Migration `0049_history_imports.sql` adds a nullable `import_id uuid` column to
`timeseries.telemetry`.

- `NULL` means the row was collected by Riviamigo (native).
- A value names the `riviamigo.history_imports` row that wrote it.

The column is nullable with no default, so adding it is a metadata-only change
on the hypertable and existing rows are untouched. There is no foreign key and
no new index: undo deletes by `(vehicle_id, ts)` range plus `import_id`, which
the existing `telemetry_unique_sample (vehicle_id, ts)` index serves.

Native ingestion's upsert sets `import_id = NULL` when it writes into an
existing row, so a row that native collection ever touches becomes native and
is never removed by an undo. When the existing row was imported, the collected
frame replaces it: no imported value is kept (on a native row, a frame still
fills in only the values it carries). The upsert stays one statement. A unit
test checks that every catalog column is replaced this way.

### `riviamigo.history_imports`

One row per import run: vehicle, source (`home_assistant` or `file`), a
non-secret source label (Home Assistant host or file name), options (mode,
metrics, requested range), status, phase, progress counters, per-metric
counts, the time range it covered, whether its rollup refresh is still pending
(`rollups_pending`, internal), error text, and timestamps. A partial unique
index allows one active (`running` or `undoing`) import per vehicle.

- Each insert statement (2,000 rows) runs in a transaction that first widens
  `range_start`/`range_end` over the batch, sets `rollups_pending`, and
  requires the import to still be `running`. The range therefore covers every
  committed row even after a crash, including minutes a re-run found already
  written, and an import that is no longer running writes nothing more.
- A running import or undo heartbeats every minute, so long steps (a rollup
  refresh over years) do not look stale. The heartbeat task belongs to a
  guard that aborts it when the job ends, and it stops by itself once the row
  leaves `running`/`undoing`. A row left active for 15 minutes
  without a heartbeat (its process died) is reported as interrupted and no
  longer blocks a new run. Progress reports and the final status only update
  a row that is still `running` (or `undoing`), so a job that outlived that
  window stops instead of overwriting the status.
- The earliest collected row has to skip every older imported row, so the
  import list reads it from a per-process cache (10 minutes, cleared when an
  import or undo finishes); planning an import reads it exactly. No index was
  added for it.
- Reads of the latest collected row (overview live tile, health tiles, the
  trip battery lookup in ingestion) are bounded below by the ledger: no
  collected row is older than a `before_native` import's
  `LEAST(range_end, created_at)`, and the newest collected row is never older
  than any import's. The backward scan therefore stops at imported history
  instead of walking it, and costs the same when a vehicle has no imports.

The Home Assistant access token is never stored. It lives only in the memory of
the request and the background task, is never logged, and is dropped when the
task ends.

## Write rules

1. All sources are normalized to samples: `(ts, metric, value)` where `metric`
   is a catalog id (the telemetry column) and `value` is already in the
   column's canonical unit.
2. Samples are grouped into wide rows by whole-minute buckets
   (`date_trunc('minute', ts)`); within a bucket the last sample per metric
   wins. Bucketing keeps row counts bounded and makes timestamps deterministic,
   which is what makes re-runs idempotent.
3. Consecutive identical values for a metric are dropped before bucketing,
   except the first and last sample of a source chunk (a Home Assistant
   history window, or a file slice).
4. Mode decides which buckets are eligible:
   - `before_native` (default): only buckets strictly before the vehicle's
     earliest native telemetry row.
   - `fill_gaps`: also buckets inside native history where no native row
     exists within 30 minutes either side, up to the latest native row when
     the import starts. Imported rows are never newer than collected ones.
5. Rows are inserted with
   `ON CONFLICT (vehicle_id, ts) DO UPDATE ... WHERE telemetry.import_id = <this import>`
   so a bucket can be filled in across Home Assistant's raw history and
   statistics, or across batches, within the same run: a later write's values
   replace the import's earlier ones and its empty columns keep them, matching
   rule 2. Any native row, or a row written by a different import, is left
   exactly as it was (counted as skipped).
6. When an import ends (completed, cancelled or failed), the
   `telemetry_1min` and `odometer_daily` continuous aggregates are refreshed
   over its recorded range, because their policies only refresh the last 7
   days. An import that was interrupted, or whose refresh failed, keeps
   `rollups_pending`; listing the vehicle's imports, and API startup for every
   vehicle, retry those in the background. A retry claims the import with a
   lease (`rollups_claimed_until`, renewed while it works) so one process
   refreshes it at a time, and clears the mark only if `rollups_generation`
   is unchanged. Every write and every undo bumps the generation, so a retry
   that overlapped an undo (even one that failed after deleting rows) leaves
   the mark for the next retry. A failed retry keeps its claim as a wait: a
   quarter of the time since the import stopped, at least 15 minutes and at
   most 4 hours, so neither polling the list nor restarts repeat a failing
   refresh back to back.

At most 2 imports or undos run at once across the server. The slot is taken
before the import row is created (or the undo is claimed) and held until the
job ends, so no row is ever `running` without a job behind it; a request when
both are busy gets 409 and nothing is queued.

Undo deletes the import's rows in monthly slices over its recorded range,
refreshes the same aggregates, and marks the import `undone`. An import that
recorded no range wrote nothing and is marked `undone` at once.

## Metric catalog

The catalog (`services/history_import/catalog.rs`, served at
`GET /v1/history-imports/catalog`) is the single contract shared by the file
format, the Home Assistant mapping, and the UI. Each metric has an id (the
telemetry column), a group, a kind (`number`, `text`, `boolean`), a canonical
unit with accepted input units, and the Home Assistant entity keys that feed it.

| Group | Default | Metrics |
| --- | --- | --- |
| Battery and range | on | `battery_level`, `battery_limit`, `battery_capacity_wh`, `distance_to_empty_mi`, `time_to_end_of_charge_min` |
| Odometer | on | `odometer_miles` |
| Tires | on | `tire_{fl,fr,rl,rr}_psi`, `tire_{fl,fr,rl,rr}_status`, `tire_{fl,fr,rl,rr}_valid` |
| Climate | on | `cabin_temp_c`, `driver_temp_c`, `outside_temp_c` (files only), `defrost_active`, `pet_mode_active` |
| Vehicle state | off | `power_state`, `charger_state`, `drive_mode`, `gear_status`, `twelve_volt_health`, `charge_port_open`, `alarm_active` |
| Doors, closures and locks | off | door, window, frunk, liftgate, tailgate, tonneau and gear tunnel open and lock states |
| Location and motion | off | `latitude`, `longitude`, `altitude_m`, `heading_deg`, `speed_mph` |

`outside_temp_c` has no Home Assistant entity key. The Rivian integration's
only outside temperature sensor (`outside_temperature`, an option) is a weather
lookup from Open-Meteo at the vehicle's approximate location, not a vehicle
reading, so a Home Assistant import never writes it into vehicle telemetry.
Riviamigo's own trip weather enrichment covers trip temperatures.

Location and motion are off by default for privacy and because coordinates
without trips are not shown on trip maps.

Unit conversion: distance (`m`, `km`, `mi`, `ft`) to miles; altitude (the same
units) to meters; pressure (`bar`,
`kPa`, `Pa`, `hPa`, `psi`) to psi; temperature (`°C`, `°F`, `K`) to Celsius;
energy (`Wh`, `kWh`) to Wh; speed (`m/s`, `km/h`, `mph`, `kn`) to mph;
percent and minutes pass through. Text values are normalized the way native
ingestion normalizes them (`power_state`, `charger_state` and `drive_mode`
through the same enum parsers; tire status `ok` becomes `OK`). Booleans accept
`true/false`, `on/off`, `1/0` and Home Assistant binary-sensor states, with the
integration's inverted device classes handled per metric (for example a door
binary sensor is `on` when open, so `door_*_closed` is its negation).

## Home Assistant connector

`services/history_import/home_assistant/` (`mod.rs` REST client, `websocket.rs`, `discovery.rs` registry mapping, `history.rs` raw history parsing, `statistics.rs` long-term statistics parsing, `import.rs` the import runner: window splitting, unit-change search, statistics). In `services/history_import/`, `job.rs` plans imports, re-exports the runners and runs undo; `file_import.rs` scans and writes files; `writer.rs` holds the shared batch writer and close; `heartbeat.rs` the heartbeat guard; `odometer.rs` the odometer guard; ledger SQL is in `store.rs`, telemetry writes in `telemetry_write.rs`, and the retried rollup refresh (lease, generation, startup sweep) in `rollups.rs`.

- Authentication: `Authorization: Bearer <long-lived access token>` for REST,
  and the `auth` message for the WebSocket API.
- Network: the URL must be HTTP(S) without credentials. Requests go through
  `services::outbound`, which pins resolved addresses, refuses loopback,
  link-local and metadata targets, and only allows private addresses inside the
  operator-owned `HOME_ASSISTANT_PRIVATE_NETWORK_ALLOWLIST`. The WebSocket
  connects to the same pinned address. Redirects are not followed and response
  sizes are capped.
- Discovery (`discover`): `GET /api/config` (version, unit system), then over
  WebSocket `config/device_registry/list`, `config/entity_registry/list`
  (filtered to `platform == "rivian"`) and `get_states`. A device is a Rivian
  vehicle when its identifiers contain `("rivian", <17-character VIN>)`. Entity
  `unique_id` is `<vin>-<key>`; the key maps to a catalog metric. The device
  whose VIN matches the Riviamigo vehicle is preselected. Units come from each
  entity's current `unit_of_measurement`.
- Raw history: `GET /api/history/period/<start>?end_time=&filter_entity_id=...
  &minimal_response&significant_changes_only=0`, in 7-day chunks, oldest
  first. A chunk whose answer exceeds the 64 MiB response limit is split in
  half, down to one day, before the import fails. Each WebSocket command gives
  up after 5 minutes overall or 1,000 unrelated messages. Answers are parsed into
  typed states, not kept as JSON. `unavailable` and `unknown` states are
  skipped. The location tracker is read with every state's attributes in a
  separate request (latitude, longitude), only when the location group is
  selected.
- Units of raw history: Home Assistant records a state in the unit the entity
  showed at the time, but `minimal_response` keeps attributes only on each
  entity's first state of a chunk. That state's `unit_of_measurement` is used
  for the chunk, and the unit in effect at the chunk's end is read with a
  one-second history request. When the two differ, the change is narrowed down
  by asking for the unit at midpoints (at most 24 small requests, to the
  second); states before it use the old unit, states after it the new one, and
  states that could be in either are rejected. A unit that changes and changes
  back inside one chunk is not detected. Converted values must also pass the
  per-metric plausibility ranges, and odometer readings must pass the odometer
  guard (below).
- Rivian's tire pressure "no reading" placeholder, 6.38 bar (638 kPa,
  92.534 psi, matched within 0.05 bar so a rounded 92.5 or 93 psi counts), is
  stored as no reading, like an `unavailable` state, wherever it arrives: the
  live feed, Parallax, and imported history. Any other tire pressure above
  80 psi (5.5 bar) is refused as out of range: Rivian's placard asks for
  48 psi cold, and the highest rating on any tire that fits an R1 is 80 psi.
  Migration 0051 cleared the placeholder from tire pressures stored before
  this (telemetry, collected and imported, and `vehicle_latest_status`).
- Long-term statistics (optional, on by default): WebSocket
  `recorder/statistics_during_period`, `period: "hour"`, `types: ["mean",
  "min", "max", "state"]`, in 30-day chunks, with `units` set so Home
  Assistant converts to one known unit per kind of reading. Altitude shares the
  odometer's unit there, miles, and is converted to meters on arrival. Imports
  before 2026.12.12 stored it unconverted. Two migrations correct those, only on
  clear evidence of the unit. 0066 goes by the size of the values and by readings
  in meters within hours of them. 0068 finds more in feet: an import with
  detailed history but no detailed altitude, which was refused in any unit but
  meters, that read as feet fits the heights the vehicle keeps going back to. An
  import neither is sure of stays as it was, such as one in feet where home is
  within a few meters of sea level. Undoing it and running it again corrects it,
  but detailed history that Home Assistant has since deleted comes back only as
  hourly values. Measurement sensors use the hourly
  `mean`, placed mid-hour. An hour whose `min` or `max` is a "no reading"
  placeholder is skipped as no reading, because a placeholder that lasted part
  of the hour skews the mean; one whose `min` or `max` fails the plausibility
  range is rejected. The odometer (`vehicle_mileage`) is `total_increasing`, for which
  Home Assistant compiles only `state` and `sum`, so its hourly `state` is
  used, placed at the end of the hour. The odometer and the means therefore
  land on different rows; the battery mileage query
  (`routes::battery::load_mileage_samples`, behind the mileage-based charts)
  gives a capacity row without an odometer the last reading from the two
  hours before it. A metric's statistics are only used
  before the first raw-history sample of that metric, so detailed history
  always wins. Statistics are what make history older than the recorder's
  `purge_keep_days` (10 days by default) available.
- Odometer guard (`odometer.rs`): within raw history, within statistics, and
  within a file, a reading is accepted at once when it is an ordinary step
  from the last accepted one: at most 1 mile lower, and rising no faster than
  100 mph on average plus 50 miles, and by no more than 100 miles. Any other
  reading is held. Held readings that agree with each other form a run; a run
  of three is adopted as the new reference (a long drive across a gap, a first
  reading that was a glitch, a lasting change of level), and every held run
  is refused as soon as a later reading is an ordinary step from the
  reference again (a single wrong-unit reading, even after a gap long enough
  to have driven the difference). When the source ends, a held run is still
  written if nothing was accepted yet, or if the reference allows it and a
  second reading agrees with it. Refused readings count as skipped.
- Cancellation is checked between chunks.

## File format

`riviamigo.history.v1`, documented for users in the guide.

- CSV: header `timestamp,metric,value` with an optional `unit` column. One
  sample per line. Timestamps are RFC 3339 with an offset, or Unix epoch
  seconds or milliseconds.
- JSON: `{"format":"riviamigo.history.v1","samples":[{"ts":...,"metric":...,"value":...,"unit":...}]}`.
- Up to 64 MiB per upload. The bundled nginx allows 64 MiB and a 300 s
  timeout on the file route only; every other API request keeps its 10 MiB
  limit. Starting an import whose accepted samples all fall outside the mode
  is refused (422); the preview still returns the counts.
- Unknown metrics and invalid values are rejected per
  line and reported (first 20 with line numbers); the rest imports.
- The file is parsed as a stream (JSON entries one at a time) and its samples
  are not kept: the preview and the start read it once to count, and the job
  reads it again per slice of whole days holding about 500,000 samples, sorts
  that slice, and writes it. Memory holds the upload plus one slice.
- `dry_run=true` returns the preview without writing.

## Settings UI

`apps/web/src/components/settings/HistoryImportSection.tsx` (the imports list,
vehicle picker and polling), `HistoryImportForms.tsx` (the Home Assistant card
and the shared metric and mode options) and `HistoryImportFileCard.tsx` (the
file card and preview).

- Vehicles: only vehicles where the person is an owner or manager (or has no
  recorded role, as in Settings > Jobs) are offered. When none qualify the
  section shows a message that the owner or manager role is needed and renders
  no forms, so a viewer never triggers the 403 on the list route.
- Polling: the imports list polls every 3 seconds only while an import is
  `running` or `undoing`. Otherwise it does not poll and relies on the
  invalidation after start, cancel and undo. It also stops polling while the
  list query is in error.
- Home Assistant URL: a text field with `inputMode="url"`, not `type="url"`,
  because the API adds `http://` to a bare `192.168.1.20:8123` and a URL input
  inside a form would block it. The placeholder is an IP address, since mDNS
  names such as `homeassistant.local` rarely resolve inside Docker.
- Options: **Use long-term statistics** is the shared `Switch`; **Mode** is the
  shared `SegmentedControl`. Metric groups stay checkboxes because they are a
  multi-select, not a single boolean setting.
- File preview: `outside_mode` is described by mode, because the two modes
  skip different samples. In `before_native` mode it counts samples at or after
  where Riviamigo's own history begins; in `fill_gaps` mode it counts samples
  after the latest collected row. When every accepted sample is outside the
  mode (`accepted === outside_mode`, including no accepted samples at all) the
  **Import** button is disabled with an explanation, since nothing would be
  written. Changing the file, metrics or mode clears the preview.

## HTTP surface

All routes are session-only and require the vehicle `owner` or `manager` role
(API keys are refused). Responses never include the token.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/v1/history-imports/catalog` | Metric catalog and groups |
| `GET` | `/v1/vehicles/{id}/history-imports` | Imports for a vehicle, newest first, plus the earliest native telemetry time |
| `POST` | `/v1/vehicles/{id}/history-imports/home-assistant/discover` | Test the connection and list Rivian vehicles and mapped entities |
| `POST` | `/v1/vehicles/{id}/history-imports/home-assistant` | Start a Home Assistant import (202) |
| `POST` | `/v1/vehicles/{id}/history-imports/file` | Preview (`dry_run=true`) or start a file import; raw CSV or JSON body |
| `POST` | `/v1/vehicles/{id}/history-imports/{import_id}/cancel` | Ask a running import to stop |
| `DELETE` | `/v1/vehicles/{id}/history-imports/{import_id}` | Undo an import (removes only its rows) |

## Test plan

- Unit: unit conversion, value normalization per metric, CSV and JSON parsing
  with line-numbered rejects, minute bucketing and last-wins, consecutive
  duplicate suppression, mode filtering (including the `fill_gaps` end),
  odometer guard (wrong-unit reading after a gap, first-reading glitch, a
  long drive across a gap, a lasting change of level), heartbeat stop on
  guard drop and on status change, file slice planning, Home Assistant registry parsing (VIN
  and key mapping, multiple vehicles), history parsing with per-chunk and
  changed units, statistics parsing against the documented
  `statistics_during_period` shape, statistics-before-raw precedence, and that
  the native upsert replaces every importable column.
- Home Assistant client: URL normalization, token redaction, WebSocket URL
  and command-error mapping. An end-to-end run against a mock Home Assistant
  is not automated, because the outbound guard always refuses loopback
  addresses; check it by hand against a real instance.
- Database (CI TimescaleDB): native rows are never changed, re-runs insert
  nothing new, `fill_gaps` respects the 30-minute guard and the latest
  collected row, undo removes only the import's rows, aggregates show imported
  data, the one-active-import rule, undo after a crash covers committed rows
  and an empty import still ends `undone`, an interrupted import's rollups are
  refreshed (by a re-run that writes nothing, and by the pending refresh), an
  interrupted import can no longer be written or closed, a retried refresh
  that overlapped a failed undo keeps the mark, a later write to an import's
  own minute wins, native collection
  replaces an imported row, charging-session recovery ignores imported
  rows, and a failed rollup retry waits before the next one.
- HTTP (`tests/history_import_routes_integration.rs`): viewers get 403 on
  list, start and undo, API keys are refused, another vehicle's import id
  returns 404 on cancel and undo, and an owner can list.
- Frontend: Settings > Import history (progress, cancel, undo and an undo
  error, Home Assistant discovery and start, a bare-address URL, the
  statistics switch, file preview, direct file import, the nothing-to-import
  block, viewer-only vehicles, and the polling rules), plus the
  `historyImportClient` request shapes (`apps/web/src/test/historyImportClient.test.ts`).

## Follow-ups

- Optional: derive daily distance trends from imported odometer for periods
  without trips.
- Optional: InfluxDB direct source, if the file format proves insufficient.
- A unit that changes and changes back within one 7-day chunk of Home
  Assistant history is not detected; values recorded in the other unit are
  imported only if they pass plausibility (and, for the odometer, the guard).
  A temperature in °F read as °C usually passes plausibility.
