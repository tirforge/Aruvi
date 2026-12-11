# Stage 1: Build React frontend (vite outDir writes to ../backend/app/static)
FROM node:20-slim AS frontend-builder
WORKDIR /repo/frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci
COPY frontend/ .
RUN npm run build

# Stage 2: Rust admission sidecar (tokio fair-semaphore FIFO queue)
FROM rust:1-alpine AS edge-builder
ARG TARGETARCH
RUN apk add --no-cache musl-dev build-base >/dev/null 2>&1
WORKDIR /src
COPY admission-sidecar/Cargo.toml ./
COPY admission-sidecar/src ./src
# Static musl binary per-platform (amd64 -> x86_64, arm64 -> aarch64 triple);
# hardcoding x86_64 here breaks the arm64 image in multi-arch builds.
RUN case "$TARGETARCH" in \
      amd64) TRIPLE=x86_64-unknown-linux-musl ;; \
      arm64) TRIPLE=aarch64-unknown-linux-musl ;; \
      *) echo "unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && rustup target add "$TRIPLE" \
    && cargo build --release --target "$TRIPLE" \
    && cp "target/$TRIPLE/release/aruvi-admission" /aruvi-admission

# Stage 3: Python backend + serve frontend
FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ffmpeg \
    gcc \
    g++ \
    python3-dev \
    vnstat \
    speedtest-cli \
    && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt

COPY backend/ /app
# Copy built frontend into backend's static directory (served by FastAPI)
COPY --from=frontend-builder /repo/backend/app/static/ /app/app/static/
# Rust admission sidecar (musl static; spawned by run.py, fail-open if absent)
COPY --from=edge-builder /aruvi-admission /app/aruvi-admission
ENV ADMISSION_SIDECAR_BIN=/app/aruvi-admission

WORKDIR /app
RUN mkdir -p /app/data /app/session /app/data/vcache

ENV SERVER_PORT=7680
EXPOSE 7680

LABEL org.opencontainers.image.title="Aruvi" \
      org.opencontainers.image.description="Private film library streamed from your own Telegram storage. Made with love." \
      org.opencontainers.image.vendor="tirforge"

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD curl -sf http://localhost:7680/health || exit 1

CMD ["python", "run.py"]
