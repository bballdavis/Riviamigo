# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM rust:1.100.1-slim-trixie@sha256:391b75c3f92c9be38199a8c5b93a4e05394f1b33e288aac99f327706f918a578 AS api-builder
ARG TARGETARCH
ARG BUILDARCH
ARG CARGO_BUILD_JOBS
WORKDIR /build/apps/api
ENV SQLX_OFFLINE=true
RUN set -eux; \
    if [ "$TARGETARCH" = "arm64" ] && [ "$BUILDARCH" != "arm64" ]; then \
        dpkg --add-architecture arm64; \
        apt-get update; \
        apt-get install -y --no-install-recommends \
            pkg-config libssl-dev libssl-dev:arm64 \
            gcc-aarch64-linux-gnu libc6-dev-arm64-cross; \
        rustup target add aarch64-unknown-linux-gnu; \
    else \
        apt-get update; \
        apt-get install -y --no-install-recommends pkg-config libssl-dev; \
    fi; \
    rm -rf /var/lib/apt/lists/*
COPY apps/api/Cargo.toml apps/api/Cargo.lock ./
RUN mkdir -p src/bin && printf 'fn main() {}\n' > src/main.rs \
    && printf 'fn main() {}\n' > src/bin/riviamigo-restore-agent.rs \
    && printf 'fn main() {}\n' > src/bin/rebaseline_db.rs \
    && printf 'pub fn __riviamigo_dummy() {}\n' > src/lib.rs \
    && target_flag='' \
    && if [ "$TARGETARCH" = "arm64" ] && [ "$BUILDARCH" != "arm64" ]; then \
        export CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc \
            CXX_aarch64_unknown_linux_gnu=aarch64-linux-gnu-g++ \
            AR_aarch64_unknown_linux_gnu=aarch64-linux-gnu-ar \
            CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc \
            PKG_CONFIG_ALLOW_CROSS_aarch64_unknown_linux_gnu=1 \
            PKG_CONFIG_PATH_aarch64_unknown_linux_gnu=/usr/lib/aarch64-linux-gnu/pkgconfig \
            AARCH64_UNKNOWN_LINUX_GNU_OPENSSL_LIB_DIR=/usr/lib/aarch64-linux-gnu \
            AARCH64_UNKNOWN_LINUX_GNU_OPENSSL_INCLUDE_DIR=/usr/include; \
        target_flag='--target aarch64-unknown-linux-gnu'; \
    fi \
    && build_jobs="${CARGO_BUILD_JOBS:-$(nproc)}" \
    && cargo build --profile container --jobs "$build_jobs" $target_flag \
        --bin riviamigo-api \
        --bin riviamigo-restore-agent \
        --bin rebaseline_db \
    && rm -rf src
COPY apps/api/ ./
RUN touch src/lib.rs src/main.rs src/bin/riviamigo-restore-agent.rs src/bin/rebaseline_db.rs migrations/0001_initial_schema.sql \
    && target_flag='' \
    && binary_path=target/container/riviamigo-api \
    && if [ "$TARGETARCH" = "arm64" ] && [ "$BUILDARCH" != "arm64" ]; then \
        export CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc \
            CXX_aarch64_unknown_linux_gnu=aarch64-linux-gnu-g++ \
            AR_aarch64_unknown_linux_gnu=aarch64-linux-gnu-ar \
            CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc \
            PKG_CONFIG_ALLOW_CROSS_aarch64_unknown_linux_gnu=1 \
            PKG_CONFIG_PATH_aarch64_unknown_linux_gnu=/usr/lib/aarch64-linux-gnu/pkgconfig \
            AARCH64_UNKNOWN_LINUX_GNU_OPENSSL_LIB_DIR=/usr/lib/aarch64-linux-gnu \
            AARCH64_UNKNOWN_LINUX_GNU_OPENSSL_INCLUDE_DIR=/usr/include; \
        target_flag='--target aarch64-unknown-linux-gnu'; \
        binary_path=target/aarch64-unknown-linux-gnu/container/riviamigo-api; \
    fi \
    && build_jobs="${CARGO_BUILD_JOBS:-$(nproc)}" \
    && cargo build --profile container --jobs "$build_jobs" $target_flag \
        --bin riviamigo-api \
        --bin riviamigo-restore-agent \
        --bin rebaseline_db \
    && cp "$binary_path" /build/apps/api/riviamigo-api \
    && restore_binary_path=target/container/riviamigo-restore-agent \
    && if [ "$TARGETARCH" = "arm64" ] && [ "$BUILDARCH" != "arm64" ]; then restore_binary_path=target/aarch64-unknown-linux-gnu/container/riviamigo-restore-agent; fi \
    && cp "$restore_binary_path" /build/apps/api/riviamigo-restore-agent \
    && rebaseline_binary_path=target/container/rebaseline_db \
    && if [ "$TARGETARCH" = "arm64" ] && [ "$BUILDARCH" != "arm64" ]; then rebaseline_binary_path=target/aarch64-unknown-linux-gnu/container/rebaseline_db; fi \
    && cp "$rebaseline_binary_path" /build/apps/api/rebaseline_db

FROM --platform=$BUILDPLATFORM node:26.14.0-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS web-builder
# Node 25+ no longer bundles corepack; install the baseline pnpm directly.
RUN npm install --global pnpm@12.26.0
WORKDIR /build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/dashboards/package.json packages/dashboards/
COPY packages/hooks/package.json packages/hooks/
COPY packages/themes/package.json packages/themes/
COPY packages/types/package.json packages/types/
COPY packages/ui/package.json packages/ui/
RUN pnpm config set allowUnusedPatches true --location project \
    && pnpm install --frozen-lockfile
COPY apps/web/ apps/web/
COPY packages/config/ packages/config/
COPY packages/dashboards/ packages/dashboards/
COPY packages/hooks/ packages/hooks/
COPY packages/themes/ packages/themes/
COPY packages/types/ packages/types/
COPY packages/ui/ packages/ui/
# Release escape hatch: --build-arg VITE_PWA_DISABLED=true ships a web build
# that unregisters the installed-app service worker (docs/frontend/pwa.md).
ARG VITE_PWA_DISABLED=false
ENV VITE_PWA_DISABLED=$VITE_PWA_DISABLED
# Optional: --build-arg VITE_DOCS_BASE_URL=<url> points the in-app help links at
# a self-published copy of the guides. Empty keeps https://riviamigo.com/docs.
ARG VITE_DOCS_BASE_URL=
ENV VITE_DOCS_BASE_URL=$VITE_DOCS_BASE_URL
RUN pnpm --filter @riviamigo/web build

FROM postgres:18.7-trixie@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328 AS runtime
ARG RIVIAMIGO_BUILD_VERSION=unknown
LABEL org.opencontainers.image.source="https://github.com/bballdavis/Riviamigo"
ENV TZ=UTC XDG_CACHE_HOME=/data/cache RIVIAMIGO_BUILD_VERSION=${RIVIAMIGO_BUILD_VERSION}

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl libpcre2-8-0 libssl3t64 libzstd1 nginx tini util-linux zstd \
    && rm -rf /var/lib/apt/lists/* /etc/nginx/sites-enabled /usr/share/nginx/html \
        /usr/local/bin/gosu \
    && groupadd -r -g 1001 riviamigo \
    && useradd -r -u 1001 -g 1001 riviamigo \
    && mkdir -p /backups /data/cache \
    && chown -R 1001:1001 /backups /data/cache

WORKDIR /app
COPY --chown=1001:1001 --from=api-builder /build/apps/api/riviamigo-api ./riviamigo-api
COPY --chown=1001:1001 --from=api-builder /build/apps/api/riviamigo-restore-agent ./riviamigo-restore-agent
COPY --chown=1001:1001 --from=api-builder /build/apps/api/rebaseline_db ./rebaseline_db
COPY --chown=1001:1001 --from=api-builder /build/apps/api/migrations ./migrations
COPY --chown=1001:1001 --from=web-builder /build/apps/web/dist ./dist
COPY compose/nginx/nginx.conf /etc/nginx/nginx.conf
COPY --chown=1001:1001 compose/production-services.sh compose/production-healthcheck.sh ./
RUN sed -i 's/\r$//' /app/production-services.sh /app/production-healthcheck.sh \
    && chmod 0755 /app/production-services.sh /app/production-healthcheck.sh

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD /app/production-healthcheck.sh

USER 1001:1001
ENTRYPOINT ["/usr/bin/tini", "--", "/app/production-services.sh"]
