# aruvi-admission sidecar

Tiny Rust binary that owns the stream admission queue. The queue itself is
`tokio::sync::Semaphore` (fair FIFO permits); this binary adds a localhost
HTTP API (`/join`, `/acquire`, `/release`, `/leave`, `/position/{id}`,
`/position-by-key`, `/status`) plus same-film shared joins.

`backend/run.py` spawns it automatically when the binary is found at any of:
`$ADMISSION_SIDECAR_BIN`, `backend/aruvi-admission`,
`admission-sidecar/aruvi-admission`, `/usr/local/bin/aruvi-admission`, or
`$PATH`. The Docker image sets `ADMISSION_SIDECAR_BIN=/app/aruvi-admission`
and builds the binary in a Rust stage — nothing to do there.

Running from source without Docker:

```sh
# musl static binary (runs anywhere linux, no libc dependency)
cargo build --release --target x86_64-unknown-linux-musl   # needs musl-dev + the target std
cp target/x86_64-unknown-linux-musl/release/aruvi-admission ../backend/aruvi-admission
chmod +x ../backend/aruvi-admission
```

No Python dependency is added by the sidecar: the client in
`backend/app/admission.py` speaks HTTP via the already-required `httpx`.
If the binary is absent (or dies), the client fails open and streams run
ungated exactly as before admission existed.

Env (sidecar): `ADMISSION_MAX_ACTIVE=5`, `ADMISSION_MAX_WAITING=64`,
`ADMISSION_WAIT_TIMEOUT_S=90`, `ADMISSION_PORT=7799`.
Env (python client): `ADMISSION_ENABLED=1`, `ADMISSION_PORT=7799`,
`ADMISSION_WAIT_TIMEOUT_S=90`, `ADMISSION_SIDECAR_BIN=<path>`.
