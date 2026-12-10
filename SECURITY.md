# Security policy

## Reporting a vulnerability

Please report security issues privately via
[GitHub Security Advisories](https://github.com/tirforge/Aruvi/security/advisories/new)
for this repository.

Do not open a public issue containing an exploit, working proof of concept,
secrets, tokens, session strings, or personal data.

We aim to acknowledge valid reports, investigate them, and coordinate a fix
and disclosure timeline with the reporter. Reporters are credited in the
release notes unless they ask to remain anonymous.

## Supported scope

- This policy covers Aruvi's own code and its self-hosted deployment.
- Aruvi is a streaming front-end for media in **your own** Telegram channel.
  Aruvi ships no media content of its own.
- Reports about Telegram, hosting providers, or third-party services should
  go to those services.

## How authentication works (summary)

- Access tokens are JWTs that expire after 24 hours.
- Refresh tokens rotate on every use; the server stores only their SHA-256
  hash. Reusing an old refresh token is rejected.
- Web login uses short-lived, single-use tickets.
- Entering an 8-character login code (claimed in Telegram) signs a client in.
- Download tokens are bound to a single `file_id` and cannot be reused for
  other files or users.
- A share link's hash acts as a bearer password for that share. Anyone with
  the link can watch it, so treat it like a password; unsharing revokes it.

## Operator checklist

- Never commit `.env`, `*.session` files, `data/`, keystores, or session
  strings. They are local secrets, not source code.
- Keep `DEBUG_PASSWORD` unset/off unless you actively need the debug
  endpoints, and use a strong, unique value when you enable it.
- Behind a tunnel or reverse proxy, set `SERVER_HOST=127.0.0.1` so the
  origin server is not directly reachable.
- Keep interactive API docs (`/docs`) and diagnostics off by default in
  production; they expose internal surface area.
- Keep the Content Security Policy (CSP) in place and review any allowlist
  additions carefully.
- Rotate bot tokens, `JWT_SECRET`, and session files immediately if they
  may have leaked.

See [`docs/installation.md`](docs/installation.md) for setup, and
[`docs/architecture.md`](docs/architecture.md) for how the pieces fit
together.
