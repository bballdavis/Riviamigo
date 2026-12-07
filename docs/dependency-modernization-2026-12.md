# Dependency modernization report — December 2026

## Scope

This update moves the platform baselines and service images to their latest
stable releases. It also clears the two expired audit exceptions that stopped
the weekly Security workflow. Application dependencies change only where an
advisory required it.

## Baselines

| Component | Before | After |
| --- | --- | --- |
| Node.js | 26.13.0 | 26.14.0 |
| pnpm | 11.15.1 | 12.26.0 |
| Rust | 1.97.1 | 1.100.1 |
| PostgreSQL (client tools, release image base) | 18.4 (trixie) | 18.7 (trixie) |
| TimescaleDB image | 2.28.3-pg18 (PostgreSQL 18.4) | 2.32.2-pg18 (PostgreSQL 18.7) |
| Redis | 8.8.5 Alpine | 8.12.1 Alpine |
| Garage (development and drills) | 2.3.0 | 2.6.0 |
| Alpine (drill cleanup helpers) | 3.22.1, unpinned | 3.25.0, digest-pinned |

Every container input stays pinned by its multi-architecture index digest.
`config/dependency-baselines.json` holds the current values.

## Compatibility work

- **TimescaleDB extension updates.** A new database image ships new extension
  libraries, but an existing database keeps the version in its catalog until
  `ALTER EXTENSION timescaledb UPDATE` runs. The API now runs that update at
  startup, before any pool opens, as the first statement of a fresh session.
  A failure is logged and startup continues on the installed version, which the
  2.32.2 image still ships (it carries libraries back to 2.23.0).
- **Restoring older recovery packages.** `pg_restore` of a TimescaleDB 2.28.3
  dump into a 2.32.2 database fails, because the TimescaleDB catalog tables
  changed. The restore agent now creates the candidate's extension at the
  package's recorded version, restores, runs `timescaledb_post_restore()`, and
  then updates the extension. Packages whose version the image no longer ships
  fail with a clear error before any swap.
- **npm advisories.** `image-size` 2.3.0 carries the upstream fix, so the local
  patch and its audit ignores were removed. Overrides moved `brace-expansion`,
  `fast-uri`, `seroval`, `undici` and `ws` to fixed releases and add
  `tinypool`, `source-map-js` and `websocket-driver`, whose Docusaurus consumers
  pin vulnerable ranges. `pnpm audit --prod --audit-level=high` reports no
  findings; it reported 37 high and 6 critical before.
- **Rust advisories.** Semver-compatible crate updates cleared the fixable
  advisories. The remaining findings have dated exceptions through 2027-03-07,
  each recorded in the
  [maintenance register](./runbooks/dependency-maintenance.md#maintenance-register).
  Moving `age` to 0.13 would remove three of them, but it deprecates the x25519
  recipients that backups and sessions use, so it needs its own design decision.
- **pnpm 12.** pnpm now records its own pinned version in a
  `packageManagerDependencies` header at the top of `pnpm-lock.yaml`. The
  lockfile format stays 9.0, and the release image installs with
  `--frozen-lockfile`.
- **Release image.** The runtime stage also installs the fixed `zstd` and
  `libzstd1` builds, which the current PostgreSQL base image does not yet carry.

## Release evidence

- Rust: `cargo fmt`, Clippy with `-D warnings`, `cargo sqlx prepare --check`
  and `cargo test --all --all-features` against PostgreSQL 18.7, TimescaleDB
  2.32.2 and Redis 8.12.1, plus the database integration suites, including the
  new extension-update tests.
- Audits: the workflow's `cargo audit` and `pnpm audit` commands both pass.
- Release image (arm64): Trivy 0.70.0 reports no fixable high or critical
  findings. The previous development image, on a Debian 13.6 base, reported 92.
- Copy of a production database: the production Compose stack ran the new image
  against copied volumes. The API updated TimescaleDB from 2.28.3 to 2.32.2,
  applied the pending migration, and every table kept its row count. Both
  continuous aggregates refreshed and every Riviamigo background job succeeded.
  Redis 8.12.1 loaded the Redis 8.8 append-only data.
- Restores: a real production recovery package (TimescaleDB 2.28.3, migration
  27) restored through the restore lab on the new image, with migrations 28–47
  applied. A cross-version S3 drill (source on 2.28.3, target on 2.32.2) and
  the standard S3 drill both passed.
- The production fresh-install verification passed on the new image.

## Operator notes

The TimescaleDB extension update cannot be reversed. After it, returning to the
previous database image requires restoring the pre-upgrade dump, as the
[deployment guide](./guides/deployment.md) describes.
