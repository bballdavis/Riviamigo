# Dependency maintenance runbook

This runbook owns JavaScript, Rust, runtime, service-image, and CI dependency updates.

## Sources of truth

- `config/dependency-baselines.json` records Node, pnpm, Rust, PostgreSQL, TimescaleDB, Redis, Garage, and image baselines.
- `pnpm-workspace.yaml` owns shared JavaScript versions through the default catalog.
- `package.json` pins pnpm and the supported Node range.
- `rust-toolchain.toml` and `apps/api/Cargo.toml` pin Rust and the crate MSRV.
- Dockerfiles and Compose files pin stable patch tags plus multi-architecture manifest digests.

Keep Lucide, Iconify, and React Icons. They serve app-native, dynamic catalog, and specialized icon-family use cases respectively. Recharts, uPlot, and react-grid-layout are also intentional specialized dependencies.

## Routine update sequence

1. Work from a clean worktree and record direct dependency, lockfile, duplicate, bundle, crate, and image-size baselines.
2. Run `pnpm deps:check` before and after changes. Shared dependencies must use `catalog:` and imports must be declared by the package that owns them.
3. Group patch and minor updates. Keep major updates isolated so migrations and rollback are reviewable.
4. Run `pnpm install --frozen-lockfile`, peer checks, typecheck, lint, tests, production build, docs build, and Storybook build.
5. Run Cargo format, Clippy, all-target checks/tests, `cargo tree --duplicates`, SQLx prepare/check, and `cargo audit --deny warnings`.
6. Build and scan clean amd64 and arm64 images. Smoke-test development and production fresh installs.
7. For PostgreSQL majors, use dump/restore into a new volume only. Validate a second recovery-package restore before release.
8. Record results in a dated dependency-modernization report under `docs/`.

## Automation policy

Dependabot monitors Cargo, npm, GitHub Actions, Dockerfiles, and Compose. Patch/minor changes are grouped; majors remain separate. CI rejects catalog drift, undeclared/unused dependencies, peer failures, lockfile drift, unsupported runtime references, high/critical npm or Rust advisories, leaked secrets, and fixable high/critical container findings. Unfixed base-image findings stay in Trivy output and require review whenever the pinned base digest changes.

Do not add unbounded advisory exceptions. Any temporary exception needs an owner, upstream link, expiry, and removal condition.

## Maintenance register

This register records accepted maintenance debt that is not release-blocking.
Each entry needs an owner, evidence, a due date, and a closure check. Do not
use it to waive a security, privacy, data-integrity, or availability defect.

| Priority | Item | Owner | Evidence and current control | Due date | Closure evidence |
| --- | --- | --- | --- | --- | --- |
| P3 | RustSec warning exception: `RUSTSEC-2026-0173` | Release maintainer | `.github/workflows/security.yml` time-bounds the ignore through **2027-03-07**. `age 0.12.1` → `i18n-embed-fl 0.10.0` pulls the unmaintained `proc-macro-error2`. `age 0.13.0` with `i18n-embed-fl 0.10.1` removes it ([age on crates.io](https://crates.io/crates/age)), but 0.13 deprecates x25519 key generation and encryption, which the API uses for backups and session storage, so the upgrade needs a crypto-design decision first. | 2027-03-07 | Upgrade `age` and `i18n-embed-fl` after that decision, remove the ignore and its date guard, then attach a clean `cargo audit --deny warnings` result. |
| P3 | RustSec warning exception: `RUSTSEC-2023-0071` | Release maintainer | `.github/workflows/security.yml` time-bounds the ignore through **2027-03-07**. The lock resolves `openidconnect 4.1.0` (the latest), which still brings `rsa 0.9.10` for provider ID-token signature verification. The callback uses public-key verification only. [RustSec](https://rustsec.org/advisories/RUSTSEC-2023-0071.html) now lists `rsa` 0.10.0 as patched, but no `openidconnect` release uses it yet. | 2027-03-07 | Remove the ignore when `openidconnect` (or the verifier) uses `rsa` 0.10 or later, or the verifier no longer depends on `rsa`, then attach clean `cargo audit` output. |
| P3 | RustSec advisory exceptions: `RUSTSEC-2026-0387`, `RUSTSEC-2026-0620` | Release maintainer | `.github/workflows/security.yml` time-bounds both ignores through **2027-03-07**. `age 0.12` is the only remaining path to either crate. `crypto-bigint 0.5.5` (timing variability) arrives through `elliptic-curve` 0.13 for the `age` P-256 recipient types, which Riviamigo does not use. `curve25519-dalek 4.1.3` arrives through `x25519-dalek`; its defect is in the AVX-512 backend, which compiles only on nightly Rust, and every build uses the pinned stable toolchain. `openidconnect 4.1.0` moved to `elliptic-curve` 0.14 and `curve25519-dalek` 5.1, so it no longer brings either; `services::oidc::provider_tests` verifies RS256 and ES256 provider ID tokens end to end on it. `age 0.13` depends on `p256` 0.14 and `curve25519-dalek` 5. | 2027-03-07 | Upgrade `age` to 0.13+, remove both ignores and their date guard, then attach clean `cargo audit` output. |
| P3 | RustSec unmaintained-crate warnings: `chrono` (`RUSTSEC-2026-0543`), `chrono-tz` (`RUSTSEC-2026-0555`), `pin-utils` (`RUSTSEC-2026-0441`), `basic-toml` (`RUSTSEC-2026-0374`), `astral-tokio-tar` (`RUSTSEC-2026-0440`) | Release maintainer | `.github/workflows/security.yml` time-bounds the ignores through **2027-03-07**. None has a fixed release. `chrono` and `chrono-tz` are direct dependencies used across the API and SQLx; `pin-utils` arrives through `aws-sdk-s3`, `basic-toml` through `age`'s i18n macros, and `astral-tokio-tar` through `testcontainers` (dev-only). These are maintenance warnings, not known vulnerabilities. | 2027-03-07 | Move to maintained successors as upstream releases allow (a `chrono` replacement needs its own migration plan), remove each ignore as its crate leaves `Cargo.lock`, then attach clean `cargo audit` output. |
| P3 | npm advisory exceptions: [`GHSA-42h4-gpjh-8xhf`](https://github.com/advisories/GHSA-42h4-gpjh-8xhf), [`GHSA-67qx-9g9r-35qr`](https://github.com/advisories/GHSA-67qx-9g9r-35qr) (`domutils`) | Release maintainer | `auditConfig` in `pnpm-workspace.yaml` ignores both, and `.github/workflows/security.yml` time-bounds them through **2027-03-07**. The docs build is the only user, on this repository's own pages. `css-select` 5, `cheerio` and `renderkid` break with the fixed `domutils` 4.1. | 2027-03-07 | When `cheerio` accepts `domutils` 4.1 or later, add the override, remove the two `ignoreGhsas` entries and the date guard, then attach a clean `pnpm audit --prod --audit-level=high` result and a passing docs build. |
| P3 | Asset optimization | Frontend maintainer | No source-backed performance budget or image/asset optimization evidence is currently recorded. The artwork workflow validates fallback correctness, not total transfer-size optimization. | 2026-10-01 | Record a repeatable baseline, optimize the identified assets without visual regression, and attach desktop/mobile verification. |
| P3 | Unproven dead exports | Frontend maintainer | `pnpm deps:check` invokes Knip, but the current repository has no reviewed export-by-export disposition proving all reported candidates are safe to remove. | 2026-10-01 | Attach reviewed Knip output, remove confirmed dead exports with focused tests, and document any intentional public/package exports. |

Review this register during dependency maintenance and release preparation. If a
date passes without closure, either resolve the entry or explicitly reassess its
priority and risk in a pull request; do not silently extend it.
