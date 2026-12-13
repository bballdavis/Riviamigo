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
  own collection starts.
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
is never removed by an undo.

### `riviamigo.history_imports`

One row per import run: vehicle, source (`home_assistant` or `file`), a
non-secret source label (Home Assistant host or file name), options (mode,
metrics, requested range), status, phase, progress counters, per-metric
counts, the time range actually written, error text, and timestamps. A partial
unique index allows one active (`running` or `undoing`) import per vehicle.
A row left active longer than the stale window by a restart is reported as
interrupted and no longer blocks a new run.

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
   except the first and last sample of a source chunk.
4. Mode decides which buckets are eligible:
   - `before_native` (default): only buckets strictly before the vehicle's
     earliest native telemetry row.
   - `fill_gaps`: also buckets inside native history where no native row
     exists within 30 minutes either side.
5. Rows are inserted with
   `ON CONFLICT (vehicle_id, ts) DO UPDATE ... WHERE telemetry.import_id = <this import>`
   so a bucket can be filled in across Home Assistant's raw history and
   statistics within the same run, while any native row, or a row written by a
   different import, is left exactly as it was (counted as skipped).
6. After writing, the `telemetry_1min` and `odometer_daily` continuous
   aggregates are refreshed for the written range, because their policies only
   refresh the last 7 days.

Undo deletes the import's rows in monthly slices, refreshes the same
aggregates, and marks the import `undone`.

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
| Climate | on | `cabin_temp_c`, `driver_temp_c`, `outside_temp_c`, `defrost_active`, `pet_mode_active` |
| Vehicle state | off | `power_state`, `charger_state`, `drive_mode`, `gear_status`, `twelve_volt_health`, `charge_port_open`, `alarm_active` |
| Doors, closures and locks | off | door, window, frunk, liftgate, tailgate, tonneau and gear tunnel open and lock states |
| Location and motion | off | `latitude`, `longitude`, `altitude_m`, `heading_deg`, `speed_mph` |

Location and motion are off by default for privacy and because coordinates
without trips are not shown on trip maps.

Unit conversion: distance (`m`, `km`, `mi`, `ft`) to miles; pressure (`bar`,
`kPa`, `Pa`, `hPa`, `psi`) to psi; temperature (`°C`, `°F`, `K`) to Celsius;
energy (`Wh`, `kWh`) to Wh; speed (`m/s`, `km/h`, `mph`, `kn`) to mph;
percent and minutes pass through. Text values are normalized the way native
ingestion normalizes them (`power_state`, `charger_state` and `drive_mode`
through the same enum parsers; tire status `ok` becomes `OK`). Booleans accept
`true/false`, `on/off`, `1/0` and Home Assistant binary-sensor states, with the
integration's inverted device classes handled per metric (for example a door
binary sensor is `on` when open, so `door_*_closed` is its negation).

## Home Assistant connector

`services/history_import/home_assistant/` (`mod.rs` REST client, `websocket.rs`, `discovery.rs` registry mapping, `history.rs` parsing). The runner is `services/history_import/job.rs`; ledger SQL is in `store.rs` and telemetry writes in `telemetry_write.rs`.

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
  &minimal_response&no_attributes&significant_changes_only=0`, in 7-day chunks,
  oldest first. `unavailable` and `unknown` states are skipped. The location
  tracker is read with attributes in a separate request (latitude, longitude),
  only when the location group is selected.
- Long-term statistics (optional, on by default): WebSocket
  `recorder/statistics_during_period`, `period: "hour"`, in 30-day chunks, with
  `units` set so Home Assistant converts to the catalog unit. Measurement
  sensors use `mean`; `total_increasing` (odometer) uses `max`. A metric's
  statistics are only used before the first raw-history sample of that metric,
  so detailed history always wins. Statistics are what make history older than
  the recorder's `purge_keep_days` (10 days by default) available.
- Cancellation is checked between chunks.

## File format

`riviamigo.history.v1`, documented for users in the guide.

- CSV: header `timestamp,metric,value` with an optional `unit` column. One
  sample per line. Timestamps are RFC 3339 with an offset, or Unix epoch
  seconds or milliseconds.
- JSON: `{"format":"riviamigo.history.v1","samples":[{"ts":...,"metric":...,"value":...,"unit":...}]}`.
- Up to 64 MiB per upload. Unknown metrics and invalid values are rejected per
  line and reported (first 20 with line numbers); the rest imports.
- `dry_run=true` returns the preview without writing.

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
  duplicate suppression, mode filtering, Home Assistant registry parsing (VIN
  and key mapping, multiple vehicles), history and statistics response parsing,
  and statistics-before-raw precedence.
- Home Assistant client: URL normalization, token redaction, WebSocket URL
  and command-error mapping. An end-to-end run against a mock Home Assistant
  is not automated, because the outbound guard always refuses loopback
  addresses; check it by hand against a real instance.
- Database (CI TimescaleDB): native rows are never changed, re-runs insert
  nothing new, `fill_gaps` respects the 30-minute guard, undo removes only the
  import's rows, aggregates show imported data, and the one-active-import rule.
- Frontend: Settings > Import history (progress, cancel, undo, Home
  Assistant discovery and start, file preview).

## Follow-ups

- Optional: derive daily distance trends from imported odometer for periods
  without trips.
- Optional: InfluxDB direct source, if the file format proves insufficient.
- Home Assistant history is recorded in the unit an entity showed at the
  time; the import uses each entity's current unit. A unit changed in Home
  Assistant partway through history can make older raw values out of range,
  and those are rejected rather than imported wrong.
