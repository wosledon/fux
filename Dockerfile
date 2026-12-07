FROM rust:1.100-bookworm AS builder

COPY --from=node:22-bookworm /usr/local/bin/node /usr/local/bin/node
COPY --from=node:22-bookworm /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

RUN apt-get update \
    && apt-get install -y --no-install-recommends pkg-config libssl-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY migrations ./migrations
COPY scripts ./scripts
COPY docs ./docs
COPY frontend ./frontend

RUN cd frontend \
    && npm ci \
    && npm run build

RUN cargo build --release --locked

FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --create-home --home-dir /home/fux fux

WORKDIR /app

COPY --from=builder /app/target/release/fux /usr/local/bin/fux
COPY --from=builder /app/target/release/fux-runtime /usr/local/bin/fux-runtime
COPY --from=builder /app/target/release/fux-mock-agent /usr/local/bin/fux-mock-agent
COPY --from=builder /app/target/release/fux-mcp /usr/local/bin/fux-mcp
COPY --from=builder /app/frontend/dist ./frontend/dist
COPY fux.toml ./fux.toml
COPY fux.toml.example ./fux.toml.example

RUN mkdir -p /app/data \
    && chown -R fux:fux /app

USER fux

ENV FUX_ADDR=0.0.0.0:8080 \
    FUX_DATA_DIR=/app/data \
    FUX_FRONTEND_DIR=/app/frontend/dist

EXPOSE 8080
VOLUME ["/app/data"]

CMD ["fux"]
