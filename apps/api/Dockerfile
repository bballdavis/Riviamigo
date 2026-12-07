# ── Build stage ─────────────────────────────────────────────────────────────
FROM rust:1.97.1-slim-trixie@sha256:8e8cf8f7fd54a2d23d5a743b3a03f56e26b6c774276c33fa0595111704ebb15c AS builder

WORKDIR /app
ENV SQLX_OFFLINE=true

RUN apt-get update && apt-get install -y --no-install-recommends \
    pkg-config libssl-dev && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml Cargo.lock ./
# Cache dependency compilation
RUN mkdir -p src/bin && echo 'fn main() {}' > src/main.rs \
    && echo 'fn main() {}' > src/bin/riviamigo-restore-agent.rs \
    && echo 'pub fn __riviamigo_dummy() {}' > src/lib.rs \
    && cargo build --release \
    && rm -rf src

COPY . .
# Force rebuild of the actual crate after the dependency cache layer.
RUN touch src/lib.rs src/main.rs migrations/0001_initial_schema.sql && cargo build --release

# ── Runtime stage ────────────────────────────────────────────────────────────
FROM postgres:18.4-trixie@sha256:a02db8cac496f15b094798a38254f14d6e00741f709360e5e00bb6668ea31636 AS runtime

LABEL org.opencontainers.image.source="https://github.com/bballdavis/Riviamigo"

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libssl3t64 curl && rm -rf /var/lib/apt/lists/*

# Non-root user with a dedicated group so the process does not run with GID 0.
RUN groupadd -r -g 1001 riviamigo && useradd -r -u 1001 -g 1001 riviamigo
USER 1001

WORKDIR /app
COPY --from=builder /app/target/release/riviamigo-api ./riviamigo-api
COPY --from=builder /app/migrations ./migrations

EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:3001/health || exit 1

ENTRYPOINT ["./riviamigo-api"]
