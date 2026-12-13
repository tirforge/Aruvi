# Aruvi Documentation

## Quick Links

| Topic | File |
|-------|------|
| **Web UI design + demo screens** | [ui-design.md](ui-design.md) |
| **How it works (5 min read)** | [architecture.md](architecture.md) |
| **Install & self-host** | [installation.md](installation.md) |
| **Telegram Tools page (sessions, bots, .env generator)** | [telegram-tools.md](telegram-tools.md) |
| **Configuration (env vars)** | [configuration.md](configuration.md) |
| **Troubleshooting** | [troubleshooting.md](troubleshooting.md) |
| **API endpoint reference** | [api.md](api.md) |
| **Streaming engine** | [streaming.md](streaming.md) |
| **Auth & tokens** | [auth.md](auth.md) |
| **Database schema** | [data-model.md](data-model.md) |
| **Testing** | [testing.md](testing.md) |
| **Deploy & runbook** | [deployment.md](deployment.md) |
| **Agent instructions** | [../AGENTS.md](AGENTS.md) | [../AI_CONTEXT.md](AI_CONTEXT.md) |
| Changelog / Security / Contributing | [../CHANGELOG.md](CHANGELOG.md) | [../SECURITY.md](SECURITY.md) | [../CONTRIBUTING.md](CONTRIBUTING.md) |

---

## TL;DR

**Aruvi** = Your media library stored in a Telegram channel, streamed via FastAPI with a two-tier cache (RAM + disk).

- **11 bots** download chunks in parallel
- **RAM cache** (300 MB/video code default; 64 MB/video in shipped `.env.example` for ~1 GB VPS) = instant replay
- **Disk cache** (18 GB total / 6 GB per video, 7-day TTL) = survives restarts
- **Warm-on-add** = new uploads/grabs are cached before the first play; resume warms around your saved position
- **Prefetcher** keeps ~192 MB ahead of the playhead (code default; 80 MB in shipped `.env.example`)
- **Share links** = branded `/w/<hash>` page with browser / Aruvi app / VLC, plus the raw stream URL
- **Refresh tokens rotate** = replay attacks impossible
- **Daily re-clone at 3:30 AM** = push before then or lose changes

---

## Start Here

1. **New to the project?** → [architecture.md](architecture.md)
2. **Installing / self-hosting?** → [installation.md](installation.md)
3. **Building a client / calling the API?** → [api.md](api.md)
4. **Fixing a streaming bug?** → [streaming.md](streaming.md)
5. **Auth issue?** → [auth.md](auth.md)
6. **Writing tests?** → [testing.md](testing.md)
7. **Tuning settings?** → [configuration.md](configuration.md)
8. **Something broken?** → [troubleshooting.md](troubleshooting.md)
9. **Deploying to live?** → [deployment.md](deployment.md#start--restart---two-commands-critical)
10. **Coding agent?** → [AGENTS.md](AGENTS.md) + [AI_CONTEXT.md](AI_CONTEXT.md)

---

## Live Preview

Web app: **http://localhost:7680** (your own deployment) | live instance:
**https://movie.aaruvi.space**

UI screenshots and the design language are documented in
[ui-design.md](ui-design.md); mockups are in [design/](design/).

---

## Doc Conventions

- Every doc leads with a plain-English explanation, then details.
- Config tables list **both** code defaults and the shipped `.env.example` live-tuned values — never one as if it were the other.
- Diagrams are ASCII so they render anywhere (terminal, GitHub, editors).