# Changelog

All notable user-visible changes to Aruvi are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to the release numbering used in its Git tags and
Android `versionName`.

> Note: entries describe changes visible to users (features, fixes, and
> behaviour changes). Internal refactors with no user-visible effect are not
> listed; see `git log` for the full commit history.

## [Unreleased]

On `main`, after 4.0.0:

### Changed

- Web player loads a slim movi-player build with a separate `movi.wasm`
  (~60% less JavaScript to parse) (`5282f74`).
- Web assets served with immutable caching for hashed files, and the SPA
  shell now answers `HEAD` requests (`37475e6`).

### Fixed

- Player font loading works under the Content Security Policy (`37475e6`).
- Bot link accepts the short 8-character login codes (`37475e6`).
- Telegram profile names stored by the bot are refreshed on interaction
  instead of staying stuck on a stale placeholder (`fd53e20`).

### Added

- Installation guide at [`docs/installation.md`](docs/installation.md), plus
  troubleshooting and configuration guides.
- Mobile-first responsive web redesign (hero, wall, grids, share page,
  44px touch targets) — see [`docs/mobile-web.md`](docs/mobile-web.md).

## [4.0.0]

Android `versionName` is `4.0.0` (`android/app/build.gradle.kts`); this
release is on `main` from commit `772f063` and has no local Git tag.

### Added

- Android APK editions: demo and self-host builds, each for mobile and TV
  (`772f063`).
- Configurable server URL baked into the APK at build time via the
  `ARUVI_SERVER_URL` environment variable (`772f063`).

### Fixed

- Downloads no longer crash on completion, and download tasks persist
  across app restarts.
- Tapping a completed download card plays it in-app, and the folder button
  opens the file manager at the download location.

### Security

- Hardened sign-in and token handling (`9ca4398`): single-use web-login
  tickets, 8-character login codes, rate limits on diagnostics and token
  refresh, interactive API docs disabled by default, 24-hour access tokens,
  and an SSRF guard on subtitle downloads.
- `SERVER_HOST` is honoured when binding the server, so it can be bound to
  localhost behind a tunnel.
- Android scopes its bearer token to the configured server origin.

#### APK editions (4.0.0)

| File | For | Default server |
|---|---|---|
| `demo-apk-mobile.apk`, `demo-apk-tv.apk` | Trying the public demo instantly | `https://movie.aaruvi.space` |
| `aruvi-mobile.apk`, `aruvi-tv.apk` | Your own self-hosted server | Set at build time via the `ARUVI_SERVER_URL` env var; shipped builds fall back to `http://localhost:7680` — change it any time in-app under **Server Settings** |

Demo builds install side-by-side with self-host builds (separate package
id, labelled "Aruvi Demo"); self-host builds update in place over 3.0.1.

[Full 4.0.0 release notes](https://github.com/tirforge/Aruvi/releases/tag/v4.0.0)

## [3.0.1]

### Added

- Public branded watch pages at `/w/<hash>`, playable in the browser, in
  the app, or in VLC.
- `HEAD` request support for watch/streaming responses.

### Changed

- Refreshed TV UI.
- Fixed Material 3 colour handling.
- Disk cache is now 18 GB, warmed when media is added and resumed.

## Earlier releases

Earlier tags (contents are documented on their release pages, not
reconstructed here):

`v2.0.2`, `v2.0.1`, `v2.0.0`, `v1.1.0`, `v1.0.7`, `v1.0.6`, `v1.0.5`,
`v1.0.3`, `v1.0.2`, `v1.0.1`, `v1.0.0`, `desktop-v1.0.0`

See <https://github.com/tirforge/Aruvi/releases>.
