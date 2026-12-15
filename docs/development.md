---
title: Development
description: Review Riviamigo architecture, implementation guidance, and contribution expectations.
slug: /development/
sidebar_label: Development
pagination_prev: null
pagination_next: contributing
---

# Development

This section is the reviewable source for how Riviamigo is structured, implemented, and reviewed. Start with contributor orientation, then follow the subsystem or governance path that owns the work. Deployment and recovery procedures live in [Operations](./operations.md); lookup-oriented contracts live in [Reference](./reference.md).

## Contributor orientation

- [Contributing](./contributing.md) defines review, documentation, testing, security, and pull-request expectations.
- [`AGENTS.md`](../AGENTS.md) is the primary bootstrap and repository policy for repo-aware agents.
- [`CLAUDE.md`](../CLAUDE.md) is the concise command and execution companion.
- [Architecture overview](./architecture/overview.md) maps application and package ownership.

The usual local entrypoints are:

```bash
pnpm run dev:stack
pnpm stop
pnpm typecheck
pnpm lint
pnpm test
pnpm docs:check
pnpm docs:build
pnpm verify:migration-integrity
```

The development and production Compose stacks both use PostgreSQL 18 with
TimescaleDB 2.32.3, but they use separate volumes and data layouts. Keep the
development volume separate from production data.

The development database container is limited to 2 CPUs and 2 GB of memory.
The image's tuning script sizes a new volume to match: 25 connections and 16
TimescaleDB background workers. That is too few for the API tests, which create
and migrate one database per parallel test. So `compose/docker-compose.dev.yml`
starts PostgreSQL with 200 connections, 64 TimescaleDB background workers, and
256 MB of shared memory (`/dev/shm`). Command-line settings override the
volume's `postgresql.conf`, so existing volumes pick them up too. When the
running container predates a change to these settings, the next
`pnpm run dev:stack` recreates it and keeps its volume, which briefly
disconnects anything else using the shared database.

The development launcher uses the existing `riviamigo` Compose project by
default for the infrastructure services it starts: TimescaleDB, Redis, and
Garage. Active bindings are preserved. The API, web app, and restore agent run
on the host and use independently allocated ports. To isolate a checkout deliberately, set
`DEV_COMPOSE_PROJECT_NAME` (or `COMPOSE_PROJECT_NAME`) to a unique project name
before starting it. Isolated projects use separate volumes; sharing a project
also shares its migration ledger and data, so do not point incompatible schema
revisions at the same project.

The same applies to the TimescaleDB extension. When the API starts against a
database image that ships a newer TimescaleDB, it runs
`ALTER EXTENSION timescaledb UPDATE`, which cannot be undone. Once the shared
project's database has been updated to 2.32.3, a branch whose Compose file
still pins an older image cannot start that database. Rebase older branches
onto this baseline, or give them an isolated `DEV_COMPOSE_PROJECT_NAME`.

Before allocation, the launcher verifies that an existing selected project was
created from this repository's `compose/docker-compose.dev.yml`. Missing,
mixed, or production Compose identity metadata fails closed; set
`DEV_COMPOSE_PROJECT_NAME` to a unique isolated name to avoid a same-named
production project.

A development database is often a copy of production, including the
production Rivian sign-in. Two servers polling one Rivian account interfere
with each other, and Rivian requests start failing with
`User is unauthenticated`. Before connecting a copy, pause collection for each
copied vehicle in **Settings > Vehicles** (the pause button on the vehicle
card), or start the API with `RIVIAMIGO_RIVIAN_WORKERS_ENABLED=false` to keep
every vehicle offline. A paused vehicle stays paused across restarts. To test
Rivian collection on a copy, reconnect the vehicle's Rivian account on the
copy first (sign in again from **Settings > Vehicles**) so the copy has a
sign-in of its own, then resume it.

`pnpm stop` ends this checkout's host-run dev servers: any `dev:stack`
launcher, the Vite web server, the API, and the restore agent. It matches
processes by this checkout's paths, so Vite servers from other repositories
or other worktrees are left alone. On Windows, pnpm starts the launcher with a
relative path that names no checkout, so the launcher records its process ID in
`data/dev-launcher.pid` and `pnpm stop` matches that ID. Docker services keep
running and keep their data. `pnpm dev:stack` runs the same cleanup (without the launcher step) before
it allocates ports. If two stacks run at once, the second one moves to fallback
ports, and signing in to the wrong one fails because each Compose project has
its own users.

`pnpm dev:stack` also starts the local restore supervisor alongside the
host-run API. Its capability key is generated under the ignored `data/`
directory, while backup artifacts continue to use the local `/backups` path.
This keeps the in-app restore path testable without putting development
credentials or restore data in Git.
Vite proxies restore-runtime status requests directly to that supervisor so
the status poll can survive the API process restart.

`pnpm dev:stack` always starts the host-run API with password login enabled and
SSO disabled (`RIVIAMIGO_PASSWORD_LOGIN_ENABLED=true`,
`RIVIAMIGO_OIDC_ENABLED=false`, `RIVIAMIGO_OIDC_AUTO_LOGIN=false`), and blanks
every other `RIVIAMIGO_OIDC_*` variable inherited from the shell. SSO needs a
public HTTPS callback and a reachable provider, so it cannot work on a
development stack, and a restored production backup that had SSO enabled would
otherwise leave you unable to sign in. Environment values win over the database
per field, so the saved SSO settings are left untouched and the Authentication
settings page shows these fields as environment-managed while the stack runs.
Sign in with the account's local password.

Before allocating ports, the launcher reads the selected Compose project's
existing service metadata. Sharing a project still makes migration and
data/schema compatibility the caller's responsibility.

The local stack is HTTP-only, so `compose/docker-compose.dev.yml` and the
launcher set `RIVIAMIGO_ENV=development` and `COOKIE_INSECURE=true`. The latter
omits the cookie `Secure` attribute; without it, a browser will discard the
refresh cookie on an HTTP origin and a page reload will look like a logout.
This setting is intentionally absent from the standard production Compose
file. Production must use HTTPS and leave `COOKIE_INSECURE` unset.

The launcher builds only the API and restore-supervisor binaries that it runs;
maintenance binaries remain available through their explicit Cargo commands.
Repairs that are safe to repeat can also be offered in **Settings > Jobs**:
register a kind in `apps/api/src/services/maintenance_jobs.rs` with its scope
(site-wide or vehicle) and its runs are recorded in
`riviamigo.maintenance_job_runs` (migrations `0041_maintenance_job_runs` and
`0042_site_maintenance_jobs`; site-wide runs have no `vehicle_id`). Admins list
and start site-wide jobs with `GET /v1/maintenance-jobs` and
`POST /v1/maintenance-jobs/{kind}`. Vehicle managers start vehicle jobs with
`POST /v1/vehicles/{id}/maintenance-jobs/{kind}`, and members read them with
`GET /v1/vehicles/{id}/maintenance-jobs`. Only one run per job (and vehicle)
can be running; a run still marked running after two hours is recorded as
interrupted, and finished runs older than 90 days are pruned apart from each
job's latest.
Background workers can report through the same table: wrap each pass in
`maintenance_jobs::run_automatic`, which records it with `trigger =
'automatic'` and skips the pass while a manual run of the same job is going.
The location and weather catch-up (`trip_enrichment::run_catch_up_pass`) and
the security log retention worker do this. The weather lookup and scheduled
backup rows are read from `weather_enrichment_jobs` and `backup_runs` instead.
The manual jobs share their work with the matching binaries
(`recompute_charging_costs`, `recompute_trip_energy`). "Recover missed charging
sessions" (`services/charge_session_recovery.rs`) is a deliberately narrower
version of `repair_charge_sessions_from_telemetry`: it only inserts sessions
for unrecorded charging windows and closes open telemetry sessions, while the
binary also rewrites, merges, and deletes overlapping sessions and stays an
operator-only repair.
The build uses the checked-in SQLx query metadata so a brand-new development
database can compile before the API process applies its embedded migrations.
When a compile-time query changes, refresh and commit the SQLx metadata before
expecting a clean `pnpm dev:stack` startup to pass.
On Windows it limits that build to four concurrent Cargo jobs to keep the host
responsive. Set `DEV_CARGO_BUILD_JOBS` to a positive integer when a different
limit is appropriate for the machine.

## API test databases

The database-backed API tests (`cargo test` in `apps/api`, or
`pnpm test:api`) create a fresh database for each test on the server named by
`DATABASE_URL`, which defaults to the shared development database at
`127.0.0.1:5432`. Their names follow `riviamigo_[<words>_]test_<uuid>`, such
as `riviamigo_test_…` and `riviamigo_backup_test_…`. A test creates its
database through `TestDatabase` in `apps/api/tests/support/mod.rs`, which
drops it `WITH (FORCE)` when the test ends, whether it passes or panics. New
integration tests that need their own database should use it too. Setting
`RIVIAMIGO_TEST_KEEP_DATABASES` to any value makes `TestDatabase` skip that
drop. CI sets it because dropping databases while other tests create theirs
can stall for about a minute on a TimescaleDB server, and the CI server is
discarded afterwards. Do not set it against a server you keep.

A test binary that is killed, for example with Ctrl-C, skips that cleanup and
leaves its databases behind. Each one carries the TimescaleDB extension and
takes one of the server's TimescaleDB background-worker slots (16 by default).
Once enough of them pile up, the development database gets no worker, and its
continuous-aggregate refreshes and retention jobs silently stop. Remove
leftovers with:

```bash
pnpm db:drop-test-databases
```

It runs an ignored API test that drops every database matching the test
naming pattern on the `DATABASE_URL` server (the same default as the tests).
It refuses a `DATABASE_URL` whose host is not loopback, and it keeps any test
database that still has a client session, since that is usually a test running
in another checkout. Run it when no tests are running. To keep the development
database out of test runs entirely, point `DATABASE_URL` at a throwaway
TimescaleDB container instead, as `pnpm verify:ci` does.

## Local CI gate

Catch CI failures before they reach GitHub:

- `pnpm verify:ci` runs the same checks as the GitHub workflows: the
  gitleaks secret scan over the branch's commits (install with
  `brew install gitleaks`), dependency policy, lint, typecheck, docs, workspace tests, the build, Rust format, SQLx
  metadata, Clippy, and the database-backed API tests. It starts a separate
  `riviamigo-ci-local` Compose project on ports 55432 (TimescaleDB) and 56379
  (Redis), never your development database, and removes it, volumes included,
  when it finishes. Rust builds go to `apps/api/target-ci-local`. The backup
  integration tests need PostgreSQL 18 client tools (`pg_dump`,
  `pg_restore`), as CI installs them: on macOS run `brew install libpq` (the
  gate finds Homebrew's keg-only install without changing your `PATH`); on
  Debian or Ubuntu install `postgresql-client-18`. The database tests run at
  Cargo's default parallelism, which the development database limits above
  are sized for; set `RUST_TEST_THREADS` to run fewer at a time. The Security
  workflow's cargo audit, pnpm audit, and Semgrep scans are not part of the
  local gate.
- `pnpm pr:create -- <gh pr create arguments>` runs `pnpm verify:ci` and opens
  the pull request only if it passes. Use it instead of `gh pr create`.
- `pnpm hooks:install` points Git at `.githooks/`. Every commit and push runs
  the fast hygiene, secret-scan (skipped with a warning when gitleaks is not
  installed), and migration-integrity gate. A push whose branch changes
  `apps/api` (compared with the merge base of `origin/dev` or `origin/main`,
  whichever is closer) also runs Rust format, SQLx metadata, Clippy, and the
  database-backed API tests against the isolated database. Set
  `RIVIAMIGO_FULL_LOCAL_CI=1` to run the complete gate on every hook, or
  `SKIP_LOCAL_CI=1` to bypass it in an emergency. `pnpm hooks:uninstall`
  removes the hooks.

## Architecture

- [Backend data flow](./architecture/backend-data-flow.md) follows Rivian connectivity, ingestion, storage, and API delivery.
- [Dashboard architecture](./frontend/dashboard-architecture.md) explains shared page shells, renderers, widgets, and editor ownership.
- [Rivian authentication](./rivian-auth.md) documents connection and upstream-auth behavior.

## Implementation guidance

- [Dashboard authoring](./frontend/dashboard-authoring.md)
- [Brand and visual system](./branding.md)
- [Security](./security.md)

## Governance and review

- [Documentation maintenance](./runbooks/documentation-maintenance.md) defines the publication and documentation-impact contract.
- [Security audit](./security-audit.md) records security review scope and current evidence.
- [Decision log](./decision-log.md) captures durable architectural and workflow choices.
- [Roadmap](./roadmap.md) records project direction and parity goals.

## Exact references

Use [Reference](./reference.md) for API access, metric definitions, and the dashboard data map. Keeping these lookup pages separate prevents architecture and contributor guidance from becoming dense contract inventories.

Every non-trivial change declares documentation impact, updates the owning docs with the implementation, and records focused verification close to the changed seam.

Database migration changes also require the migration-integrity check and the
restore compatibility contract checks. Add only immutable LF/UTF-8 migrations
after the public baseline; use the explicit adoption runbook for an intentional
chain cutover.
