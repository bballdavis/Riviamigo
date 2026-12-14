# Release Images

This runbook owns Riviamigo's public container-image release process. The API, web application, nginx configuration, and backup tooling ship together as `ghcr.io/bballdavis/riviamigo`.

## One-time GitHub setup

Before the first release, configure both generated GHCR packages as public and confirm anonymous `docker pull` works. The publishing workflows add the OCI source label that links each package to this repository; keep inherited repository permissions enabled and grant this repository Actions admin access to each package.

Enable immutable releases in repository settings. Add a tag ruleset for `YYYY.MM.PATCH` tags that prevents deletion and force-moves, while allowing the release workflow to create tags. Protect `main` and `dev` and require the pull-request validation checks before merging. The release workflow requires repository Actions permission to write contents, packages, attestations, and OIDC tokens; do not replace its `GITHUB_TOKEN` with a long-lived personal token.

## Stable releases

Stable releases use bare Calendar Versions: `YYYY.MM.PATCH`. The first release in July 2026 is `2026.07.0`; a later July release is `2026.07.1`.

1. Ensure `main` is the intended, validated release commit.
2. Run **Candidate image** manually from Actions for that exact `main` commit. Its default `both` platform builds the AMD64 and ARM64 candidates.
3. Run **Release prep** from Actions. It verifies that the exact `main` AMD64 and ARM64 candidates exist, then calculates the next UTC monthly patch number and pushes the protected tag.
4. **Release image** promotes those commit-addressed candidates to one multi-platform manifest tagged with the exact version plus `latest`, verifies the promoted digest, and creates the GitHub release with `images.lock`. Because promotion moves `:VERSION` and `:latest` before the release exists, it refuses to start unless the version's tag exists at the dispatched commit, is the newest Calendar Version, and has no GitHub release yet, and only one promotion runs at a time. A failed promotion, which never creates a release, can therefore be re-dispatched against its own tag, but a version with any release record cannot be promoted again. The guard runs from the workflow file at the tagged commit, so it protects releases cut after this change, not re-dispatches of older tags.
5. Treat the `images.lock` digests as the immutable release identifiers. `latest` is a moving convenience tag; self-hosters who require exact repeatability should set `RIVIAMIGO_IMAGE` to the digest-qualified reference from `images.lock`. Pinning `IMAGE_TAG` to the Calendar Version is stable for normal use but is not as strong as a digest.

Before pushing a release tag, run `pnpm verify:image`. It builds the normal
`linux/amd64` production image locally without pushing it and fails after 45
minutes instead of leaving a release check running indefinitely. Use
`pnpm verify:release-image -- --all-platforms` to build ARM64 as well under
emulation, and add `--no-cache` only when measuring or diagnosing a cold build.

The **Candidate image** workflow is manual-only. When dispatched, it builds
commit-addressed AMD64 and ARM64 candidates in parallel, each on a native
runner for its platform. Choose `amd64` or `arm64` only to qualify one platform
on its own. Stable and preview workflows do not compile the
image again: they verify the exact candidate exists, promote its manifest to
the release tag, record provenance, and run smoke and populated-upgrade checks
against the promoted digest.
The smoke and populated-upgrade gates both pull that exact digest rather than a
mutable version tag, so release approval is bound to the manifest written to
`images.lock`. The smoke test runs once per published platform, each on its own
native runner (`ubuntu-latest` and `ubuntu-24.04-arm`), and first confirms that
the image it pulled is that runner's platform.

Each platform has one durable GHCR BuildKit cache at
`buildcache-amd64-v2` or `buildcache-arm64-v2`. Image builds do not use GitHub
Actions cache storage. The registry cache retains dependency, Rust target, web,
and final-image layers across commits; unchanged layers are reused and only
changed stages are rebuilt. Candidate build-and-export duration and release
promotion duration are written to the workflow summary. Treat the first run
after this cache layout changes as the cold-cache baseline and compare the
following run to measure warm-cache gains.
Candidate cleanup retains the newest ten commit images for each platform;
versioned releases, attestations, `latest`, `dev`, and BuildKit cache tags are
excluded from deletion. Stable releases are restamped into their own
`release-<version>-<arch>` manifests, but preview tags and the moving `dev` tag
are indexes built directly from candidate manifests. Cleanup therefore first
reads the index behind `dev`, `latest`, and every stable and preview tag, and
never deletes an image one of them references, however old. Release
2026.10.1 predates both restamping and this check: its amd64 image was pruned,
so that tag can no longer be pulled. Orphaned legacy short-SHA `*-dev` images
are removed unless a published tag references them, and the version carrying
the moving `dev` tag is preserved.
The published-image smoke verifier prints the app container's last 200 log lines
when startup or endpoint verification fails, so runtime failures are visible in
the Actions job instead of only appearing as a health-check timeout.

If image publication or manifest verification fails, the release workflow does not create its release assets. A release record can still exist when a tag or release was created before the workflow failed, or when it was created outside the successful publication path. Treat a zero-asset release as invalid: do not upload a later image to that tag, mark or withdraw it according to repository policy, preserve its tag, and create the next Calendar Version from repaired `main` after its exact candidate has been verified. Immutable release tags are not a recovery target.

## Pre-release images from dev

Pre-release promotion is manual. After the candidate source has passed its
pull-request checks, run **Candidate image** from Actions for the exact `dev`
commit, then run **Preview image** and provide a version such as
`2026.07.0-rc.1`, `2026.07.0-beta.1`, or `2026.07.0-alpha.1`.

The workflow promotes the exact current `dev` AMD64 and ARM64 candidates, pushes only the
exact pre-release image tag, records provenance for the promoted digest, runs
the published-image smoke test, and creates a GitHub pre-release. It never
updates `latest`, and it refuses a version whose tag already exists, because
the tag is created only with a successful pre-release.
The GitHub pre-release tag is created at the exact `dev` commit used for the
build.

When **Candidate image** is dispatched with `source_ref=dev`, its successful
builds also publish the moving `ghcr.io/bballdavis/riviamigo:dev` alias in the
same run. The alias is created by retagging that immutable candidate;
it is allowed only when the upstream `dev` branch still resolves to the exact
SHA built by the run. A `both` build (the default) waits for and includes the ARM64 candidate;
an `amd64` dispatch publishes an AMD64-only `:dev`, and an ARM64-only dispatch
never updates `:dev`. Runs for arbitrary branches,
commits, or tags remain candidate-only.

Use `:dev` for development and test environments that intentionally follow the
current development image. It is a mutable convenience alias and does not
provide production release identity or rollback repeatability. Production
deployments must use a Calendar Version or the digest-qualified reference from
`images.lock`.

```bash
docker pull ghcr.io/bballdavis/riviamigo:dev
```

## Source and image verification

- Normal self-hosted deployments use `compose/docker-compose.yml` and pull published images.
- Source candidates use the `compose/docker-compose.build.yml` overlay. Fresh-install acceptance passes `--source-build` so it tests the candidate rather than an older published image.
- `pnpm verify:image` is the normal local production-image parity check. Pass `--cache-ref ghcr.io/bballdavis/riviamigo:buildcache-amd64-v2` to import the same public BuildKit cache used by GitHub.
- Stable and preview images include ARM64 by default. **Release prep** refuses to tag a `main` commit without both candidates, and publication fails if the exact ARM64 candidate is absent. A tag pushed by hand also publishes both platforms. To publish an AMD64-only image deliberately, such as while an ARM64 build problem is being fixed, clear `include_arm64` when dispatching **Preview image**. A stable release cannot start AMD64-only, because **Release prep** requires both candidates; if a stable promotion fails after its tag was pushed, re-dispatch **Release image** with that tag selected as the workflow ref (**Use workflow from**, or `--ref <version>`) and `include_arm64` cleared.
- A published release must be checked by pulling its exact Calendar Version and verifying the image digest in the GitHub release asset before announcing it.

## Charge identity upgrade acceptance

The release candidate must preserve the unified app-container topology. The
charge identity migration is an expand step: the app must become healthy
without waiting for a full-table rewrite, and the resumable backfill then runs
in-process in the background. Validate this with a disposable database
containing synthetic charge payloads, checking that the health probe succeeds
first, the worker makes progress, retries remain safe, and the final identity
state is complete and idempotent. Never use real telemetry in the fixture.

The runtime workflow constructs this populated pre-upgrade ledger with the
CI-only `verify:populated-upgrade` harness and verifies that the commit's
candidate image exists instead of rebuilding it. Stable and preview release
workflows repeat the same check against the promoted `linux/amd64` image before
creating the GitHub release. The ARM64 image is built natively from the same
source and Dockerfile and passes the smoke test on an ARM64 runner, but is not
run through the populated-upgrade check. The harness builds its fixture binaries
with `SQLX_OFFLINE=true`: its database is deliberately on an old schema, so
compile-time queries are checked against the committed SQLx metadata instead.
A failure blocks release
creation; do not emulate the check by adding another application container or
by rewriting immutable migration files in the workflow.

The harness requires an explicit loopback `UPGRADE_DATABASE_URL` whose database
name starts with `riviamigo_upgrade`; it never falls back to `DATABASE_URL`.
This database is dropped and recreated, so it must remain disposable.
