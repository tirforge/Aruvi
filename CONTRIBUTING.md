# Contributing to Aruvi

Thanks for helping improve Aruvi. This guide covers local development for
the backend, frontend, and Android app.

For background reading, see [`docs/installation.md`](docs/installation.md),
[`docs/architecture.md`](docs/architecture.md), and
[`AI_CONTEXT.md`](AI_CONTEXT.md) if present in your checkout.

## Backend (Python 3.11+)

```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate   |   macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
cp ../.env.example .env   # then fill in your own values in backend/.env
mkdir data session
python run.py
```

The server listens on port `7680` by default (`SERVER_PORT`). Without a
`.env`, the code fallback default is `24696` - set `SERVER_PORT=7680` in
`backend/.env` for local development so the frontend proxy (below) matches.

## Frontend (Node.js)

```bash
cd frontend
npm ci
npm run dev
```

The dev server runs on port `3000` and proxies `/api` requests to the
backend on port `7680`.

Production build:

```bash
npm run build
```

This outputs the built assets to `../backend/app/static`, where the backend
serves them.

## Android

Requirements: JDK 17 and the Android SDK.

1. Point the SDK location in `android/local.properties` (this file is local
   and must not be committed), for example:

   ```properties
   sdk.dir=/path/to/android-sdk
   ```

2. Optionally bake a server URL into self-host builds at build time:

   ```bash
   export ARUVI_SERVER_URL="https://your-server.example"   # Windows: set ARUVI_SERVER_URL=...
   ```

   Users can still change the server inside the app after installing.

3. Build debug APKs (run from the `android/` directory):

   ```bash
   ./gradlew :app:assembleMobileDebug :app:assembleTvDebug
   ```

   On Windows, use `gradlew.bat` with the same task names. Product flavours
   combine a device dimension (`mobile` / `tv`) with an edition dimension
   (`demo` / `selfhost`); the debug tasks above cover the mobile/TV
   variants.

## Verification (run before opening a PR)

Backend, from `backend/`:

```bash
python -m compileall -q app && python -m pytest tests -q
```

Frontend, from `frontend/`:

```bash
npx tsc --noEmit && npx eslint . --max-warnings 0 && npm run build
```

Android, from `android/`:

```bash
./gradlew :app:assembleMobileDebug :app:assembleTvDebug
```

## Contribution rules

- Keep commits focused, and describe *why* in the commit message, not just
  *what* changed.
- Run the checks above for every area you touch before opening a PR.
- Never commit secrets or local state: `.env`, `*.session` files, databases
  and other `data/` contents, keystores, or session strings.
- Mind the dual defaults: some streaming/cache defaults in code
  (`backend/app/streaming.py`) intentionally differ from the live-tuned
  values shipped in `.env.example` (for example, smaller caches for a
  ~1 GB VPS). When you change a default anywhere, update the other place
  and the related docs so the two do not drift silently - see the
  architecture notes in [`docs/architecture.md`](docs/architecture.md).
- Update the docs when behaviour changes, especially
  [`docs/installation.md`](docs/installation.md) for setup changes.
- Report security issues privately as described in
  [`SECURITY.md`](SECURITY.md) - never in a public issue or PR.
