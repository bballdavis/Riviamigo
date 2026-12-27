---
title: Deployment and updates
description: Deploy, update, inspect, stop, and recover the standard Riviamigo stack.
slug: /operations/deployment-and-updates/
sidebar_label: Deployment and updates
---

# Deployment and updates

The standard self-hosted stack runs TimescaleDB, Redis, and one unified Riviamigo container containing the API, web app, nginx origin, and backup tools. Only the unified app is published to the host, on port `8080` by default. Set `RIVIAMIGO_HOST_BIND_ADDRESS` when a specific host interface is required.

Place an authenticated HTTPS tunnel or identity-aware reverse proxy in front of the app and restrict direct port `8080` access with your host firewall. Never publish the API listener, database, or Redis directly.

## Initial deployment

1. Copy `compose/.env.example` to `.env`. Set separate strong database and Redis passwords, your exact public HTTPS `ALLOWED_ORIGINS` value, and a one-time `RIVIAMIGO_SETUP_TOKEN` of at least 32 bytes.
2. Start the stack. The example uses Docker-managed volumes, so no host preparation script is required:

   ```bash
   docker compose --env-file .env -f compose/docker-compose.yml up -d
   ```

3. Verify it:

   ```bash
   docker compose --env-file .env -f compose/docker-compose.yml ps
   curl http://localhost:8080/health
   ```

4. Configure an authenticated gateway that forwards to port `8080` and supports WebSockets.
5. Open the HTTPS address and create the first owner account.

## Persistent files

New installations use Docker-managed volumes:

| Docker volume       | Container path | Contents                                           |
| ------------------- | -------------- | -------------------------------------------------- |
| `riviamigo-db`      | `/db`          | PostgreSQL data                                    |
| `riviamigo-redis`   | `/data`        | Redis append-only state                            |
| `riviamigo-backups` | `/backups`     | Downloadable recovery packages                     |
| `riviamigo-cache`   | `/data/cache`  | Application cache files, including vehicle artwork |

Do not delete Docker volumes during updates. Copy recovery packages off-host for disaster recovery. Existing installations that omit the four `*_SOURCE` variables continue using their existing `RIVIAMIGO_DATA_DIR` bind paths.

If an existing installation uses bind paths, preserve its `RIVIAMIGO_DATA_DIR`
and grant the application user write access to its backup and cache directories.
The app performs a writable-storage probe before starting and reports the exact
container path when the host ACL is insufficient.

## Synology DSM

Use the dedicated [Synology DSM installation guide](./synology.md). It uses the
same universal Compose file and Docker-managed volumes; no Synology-specific
Compose file or generator is required.

## Logs and updates

```bash
docker compose --env-file .env -f compose/docker-compose.yml logs -f
docker compose --env-file .env -f compose/docker-compose.yml logs -f riviamigo
docker compose --env-file .env -f compose/docker-compose.yml pull
docker compose --env-file .env -f compose/docker-compose.yml up -d
```

The production nginx origin does not cache `index.html` or SPA fallbacks, so
new deployments can select the current Vite asset manifest. Existing files
under `/assets/` are content-hashed and receive one year of immutable caching;
vehicle fallback images retain a one-day cache. After the first upgrade that
introduced this policy, perform one hard refresh in each browser that may have
cached the previous SPA shell.

The app applies immutable, forward-only database migrations on startup. Set
`RIVIAMIGO_IMAGE` to the digest-qualified reference in the release's
`images.lock` for an exact deployment, or pin `IMAGE_TAG` to a Calendar Version
for normal version-level stability. Existing pre-release installations must
complete the one-time explicit baseline
adoption in the [release database cutover runbook](../runbooks/release-database-cutover.md)
before starting the flattened public release; startup never edits migration
bookkeeping automatically.

The charge identity upgrade is health-first: the schema expansion completes
before the app binds, then the unified app container reports `/health` while a
resumable in-process worker backfills existing charge history in the
background. A healthy response does not mean that every vehicle's backfill is
complete. Monitor the structured `charge_payload_identity_backfill_started`,
`charge_payload_identity_backfill_progress`,
`charge_payload_identity_backfill_complete`, and
`charge_payload_identity_backfill_failed` events before declaring a populated
upgrade finished. The PostgreSQL
`riviamigo.charge_payload_identity_backfill_status` row is the durable
checkpoint; a restart resumes rows whose `payload_fingerprint` is still null.
The later charge-identity helper migration only installs the canonical
fingerprint and identity-key functions used by ingestion, backfill, and
compaction; it does not start another backfill. Do not add a second backfill
container.

Before an upgrade, verify a recovery package and a raw `pg_dump`. If rollback
is required after the migration ledger advances, restore that pre-upgrade dump
using the previous image; reverting the image alone is not a safe rollback.

Upgrading past 2026.12.7 applies migration 0056, which adds the OTA progress
and build git hash columns and the Parallax OTA sample table. It is
forward-only like every migration: 2026.12.7 and earlier refuse to start
against a database that has it. To go back, restore the backup taken before
the upgrade with the previous image.

Upgrading past 0056 applies migration 0057, which adds the delivered energy
and its battery, heating, and source columns to charging sessions. It adds
nullable columns only and rewrites no data; after the upgrade the app fills
older sessions from stored Rivian readings in small batches at startup and
reprices any whose energy changed. It is forward-only: releases without it
refuse to start against a database that has it. To go back, restore the backup
taken before the upgrade with the previous image.

Upgrading past 2026.12.9 applies migrations 0058 and 0059. Migration 0058 marks charging sessions whose
session fee is charged per plug-in. It adds one nullable column and rewrites no
data; after the upgrade the app reprices past sessions that have an automatic
cost and a session fee once, when it starts collecting for each vehicle. Costs
set by hand or marked free don't change. If collection is off for a vehicle, run
**Recalculate charging costs** in **Settings > Jobs** instead. It is
forward-only: releases without it refuse to start against a database that has
it. To go back, restore the backup taken before the upgrade with the previous
image.

Migration 0059 adds the column that holds each user's saved table layouts. It
changes no existing data and is forward-only in the same way.

Upgrading past 2026.12.11 applies four migrations. Migration 0065 adds four tables and
some nullable columns for battery temperature, cold limits, trailers, drivers,
and navigation estimates, which start empty: Rivian does not send them for the
past. It also renames columns to correct two readings already stored: parked
energy had climate and vehicle systems the wrong way round, and a charging
session's "pack energy" was the pack's capacity. It rewrites no row.

Migrations 0066 and 0068 correct altitude that Home Assistant imports stored in
feet or miles instead of meters. They rewrite the altitude of those imported rows
for good, only where the unit is clear, and never touch a reading Riviamigo
collected. Migration 0067 adds the column that holds each user's picked chart
views and changes no existing data. All four are forward-only: releases without
them refuse to start against a database that has them. To go back, restore the backup taken before the upgrade with the previous
image.

Upgrading past 2026.12.10 applies five migrations. Migration 0060 lets the
vehicle state timeline store **Standby**. It replaces one check constraint,
locking that table briefly at startup while existing rows are checked, and
changes no existing data. Migration 0061 adds the session fee inside each
charging cost, as one nullable column. When the app starts collecting for each
vehicle it fills in the fee of past sessions whose stored cost it can work out
again exactly; it changes no cost. Migration 0062 adds one empty table for the
sidebar page order, so the sidebar keeps the app default order until an
administrator saves another. Migration 0063 adds the column that holds whether
each user's Trips page shows its map or its charts; everyone starts on the map.
Migration 0064 adds the column that holds how each user's Overview shows the
vehicle's doors and tires; everyone starts on the corner chips. All five are
forward-only: releases without them refuse to start against a database that has
them. To go back, restore the backup taken before the upgrade with the previous
image.

The PostgreSQL 18 image cannot reuse a PostgreSQL 16 data directory. Before upgrading an existing PostgreSQL 16 installation, create and verify a recovery package plus a raw `pg_dump`, stop the old stack, move its data directory aside, and restore into a newly initialized PostgreSQL 18 volume. Never point PostgreSQL 18 at the former PG16 directory. Follow the [backup and restore runbook](../runbooks/backup-restore.md) for the validation sequence.

A new database image can ship a newer TimescaleDB extension than the one
recorded in an existing database. Before it opens its connection pool, the app
compares the two and runs `ALTER EXTENSION timescaledb UPDATE` when the image is
newer, logging `timescaledb extension updated` with both versions. If the
update fails, for example because the database role cannot alter the
extension or another session holds a lock for more than 30 seconds, the app
logs a warning and keeps running on the installed version. That works while
the image still ships the installed version's library; each TimescaleDB image
carries a window of older releases (the 2.32.3 image goes back to 2.23.0), so
skipping several image releases without updating can leave a database that no
longer loads.

To finish the update by hand, stop Riviamigo so none of its connections keeps
the old library loaded, run the update as the first command of a fresh `psql -X`
session, then start Riviamigo again:

```bash
docker compose --env-file .env -f compose/docker-compose.yml stop riviamigo
docker compose --env-file .env -f compose/docker-compose.yml exec timescaledb sh -c 'psql -X -U "$POSTGRES_USER" -d riviamigo -c "ALTER EXTENSION timescaledb UPDATE;"'
docker compose --env-file .env -f compose/docker-compose.yml start riviamigo
```

The update cannot be reversed: after it, returning to an older database image
means restoring the pre-upgrade dump.

Redis 8 can read the tested Redis 7 append-only snapshot format. Preserve a copy of `data/redis` before the upgrade. If Redis rejects the snapshot, start with an empty Redis directory; users will need to sign in again and external providers may need to reconnect, but PostgreSQL telemetry and configuration remain intact.

## Build from source

```bash
docker compose --env-file .env -f compose/docker-compose.yml -f compose/docker-compose.build.yml up -d --build
```

Local development continues to use `pnpm dev:stack` and
`compose/docker-compose.dev.yml`; production image consolidation does not
change that workflow. Extended Parallax acquisition is enabled inside the API
by default. Set `PARALLAX_ENABLED=false` only for emergency rollback; production
and development no longer launch a separate collector process or container.

## Stopping and recovery

```bash
docker compose --env-file .env -f compose/docker-compose.yml down
```

`down` retains Docker-managed volumes and existing bind-mounted application
data. Do not add `--volumes` during a routine stop or update. See
[backup and restore](./backup-and-restore.md) before replacing or deleting any
persistent storage.
