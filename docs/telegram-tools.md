# Telegram Tools — complete usage guide

The Telegram Tools page is a browser-only wizard that collects everything
an Aruvi deployment needs — API credentials, a logged-in session string,
channel/group IDs, bot tokens — and assembles a ready-to-paste `.env`
file. It works at:

- **Primary:** https://aruvi-telegram-tools.vercel.app/
- **Mirror:** https://movie.aaruvi.space/telegram-tools/

**Privacy model.** Everything runs in your browser. Your `api_hash`,
login code, password and session are typed at runtime, kept in page
memory only, and sent nowhere except Telegram itself. The page stores
only your theme choice and GramJS's schema cache in `localStorage`
(the schema cache is cleared on every page load — see Troubleshooting).

> ⚠️ A session string is a full login credential, and a bot token is
> full control of that bot. Anyone who has either is you / your bot.
> Never paste them into chats, issues or screenshots. If one leaks,
> generate a fresh session (log in again) and rotate bot tokens with
> BotFather's `/token` command.

---

## Before you start — checklist

- [ ] A Telegram account you own, logged into the Telegram app on your
      phone (login codes arrive there)
- [ ] An app at [my.telegram.org/apps](https://my.telegram.org/apps)
      giving you an `api_id` + `api_hash`
- [ ] Optional: a storage channel/group where **you are admin** (media
      lives there; Aruvi's main bot must also be admin in it)
- [ ] Optional: bots you already created in
      [BotFather](https://t.me/BotFather), or 30 seconds to create one

---

## Step 01 — Your Telegram API credentials

1. Open [my.telegram.org/apps](https://my.telegram.org/apps), log in
   with your phone number, and create an app if you don't have one.
2. Copy its **API ID** and **API HASH** into the page.
3. The page unlocks Step 02 as soon as both look sane (numeric ID,
   hash ≥ 8 chars). Nothing is uploaded anywhere.

## Step 02 — Phone number → send login code

1. Enter your number in international format (`+91…`, `+1…`, …).
   A leading `00` is auto-converted to `+`.
2. Tap **Send login code**. The page connects to Telegram, requests a
   code, and unlocks Step 03. First connection can take a few seconds
   (the Telegram library loads lazily, only when you first send).

## Step 03 — Verify & create session

1. Enter the 5-digit code from your Telegram app and tap
   **Verify & create session**.
2. If your account has two-step verification (2FA), a password field
   appears (`SESSION_PASSWORD_NEEDED`): enter your cloud password.
   The hint BotFather/Telegram shows you is displayed next to it.
3. Wrong code? The page re-prompts in place — just enter the newest
   code. Expired code? Go back to Step 02 and resend. Don't hammer
   **Send login code**: Telegram flood-waits repeated requests
   (`FLOOD_WAIT_<seconds>`), and the page will tell you how long to
   wait.

On success the page shows who you're logged in as and unlocks the
rest. A fresh client is created per attempt — changing credentials
and retrying never reuses a wedged connection.

## Step 04 — Session string (+ converter)

- The **Pyrogram/Kurigram session string** is the output. It goes into
  `GRAB_SESSION_STRINGS` in Step 06. Use **Show/Hide** before copying
  on a shared screen, and **Copy** to clipboard.
- **Convert an existing session instead** (collapsed box): paste a
  GramJS or Telethon session string and it converts to Pyrogram
  format (using the Step 01 API ID). Pyrogram strings pass through
  unchanged. This is for reusing a session you already generated
  elsewhere — treat it with the same secrecy as a password.

## Step 05 — Channels, groups & bots

### Your chats (with search)

**Load my chats** lists every chat your account can see (up to 300)
with its marked ID (`-100…` for channels/supergroups, `-…` for basic
groups, bare for users). The **search bar** filters live by title,
`@username`, or ID substring — with 300 chats this is the fastest way
to find your storage channel. Per row:

- **Copy ID** — copies the marked ID
- **Use as storage** — fills `TELEGRAM_STORAGE_CHANNEL_ID` in Step 06

### Optional: join grabber source groups

If ticked, the page offers three public grabber source groups with
**Join** buttons (joining uses your logged-in account), then scans
recent messages to find each group's bot and fills
`GRAB_GROUP_USERNAMES` / `GRAB_BOT_USERNAMES`. These are third-party
communities — see the in-page disclaimer before joining anything.

### Bots

Bot tokens are issued **only by @BotFather** — no program can mint one
directly. What the page can do is drive that chat for you and handle
everything after. BotFather **rate-limits bot creation**, so create
bots one at a time.

**Create one bot (automated):**

1. Enter a display **name** and a **username** (5–32 chars, Latin
   letters/digits/underscore, must end in `bot`, e.g. `my_aruvi_bot`).
2. Tap **Create bot via BotFather**. The page sends `/newbot`, the
   name, then the username as your logged-in account — waiting for
   BotFather's reply between each (700 ms polling) — reads back the
   token, verifies it, and fills Step 06. If the username is taken or
   BotFather is flooding, you'll see its exact reply.
   (Prefer manual? Create it in @BotFather yourself, then use the
   list flow below or paste the token.)

**List all my bots (recommended):**

1. Tap **List all my bots** — the page paginates BotFather's `/mybots`
   list (measured ≈ 5 s for 20 bots across 4 pages). Every bot your
   account owns appears as a row.
2. Radio-select the **Main** bot; checkbox-select the **Helper** bots
   (all start checked; the main bot is automatically excluded from
   helpers).
3. Tap **Fetch tokens for selected**. Only your selection is fetched
   (BotFather's *API Token* menu per bot — sequential, because it's a
   single conversation, and paced so it stays under flood limits),
   then every token is **verified in parallel, max 5 at a time**, with
   one 429 retry honoring `retry_after`. Measured on 20 tokens:
   sequential verify ≈ 9.4 s → parallel ≈ 1.7 s (**5.6× faster**).
4. Verified results fill `TELEGRAM_BOT_TOKEN` (main) and
   `TELEGRAM_HELPER_BOT_TOKENS` (helpers, merged with anything already
   in the field) in Step 06.

**Or paste an existing token** into *Existing bot token* →
**Verify token** (Bot API `getMe`).

**Per-chat bot actions** (appear once a bot is verified, on channel /
group rows):

- **Bot admin** — adds the bot to that chat and promotes it to admin
  with posting rights, using your logged-in account. Requires *your*
  account to have promote rights in that chat (owner works).
- **Post test** — posts one test message as the bot via the Bot API.
  In channels the bot must be admin to post; in groups, watch out for
  BotFather privacy mode.

### Rate limits & speed (the honest picture)

Official Bot API limits (Telegram FAQ/docs): ≤ ~1 msg/sec per chat,
≤ 20 msgs/min per group, ~30 msgs/sec broadcast total (free tier) —
exceeding them earns 429s. The page respects this by design:

| Operation | Strategy |
|---|---|
| BotFather chat (create/list/extract) | Sequential, reply-paced (700 ms polls) — one conversation can't be parallelized safely |
| Token verification | Parallel, hard cap 5 concurrent, 429 → wait `retry_after`, retry once |
| Chat loading/search | One `getDialogs` call; search is instant client-side filtering |
| Bot posting | One message per tap; don't spam Post test |

Bot creation itself is the slowest step by nature — BotFather
initiates it, and repeat rapid creation gets flood-waited. Create
one, list, select: that path is fast end-to-end.

## Step 06 — Env generator & download

The snippet rebuilds live as you type. Optional lines appear only
when filled. Groups emitted:

| Group | Covers |
|---|---|
| Required: Telegram | `TELEGRAM_API_ID/HASH`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_STORAGE_CHANNEL_ID`, `TELEGRAM_HELPER_BOT_TOKENS`, `TELEGRAM_BOT_SESSION_STRINGS` |
| Grabber | `GRAB_SESSION_STRINGS`, `GRAB_GROUP_USERNAMES`, `GRAB_BOT_USERNAMES`, `GRAB_KEEP_MESSAGES` |
| Auth | `AUTH_USERS`, `ADMIN_IDS` (auto-filled from login), `JWT_SECRET` (one-tap **Generate** = 32 random bytes), `SETUP_PASSWORD`, `JWT_EXPIRY_MINUTES` |
| Database & server | `DATABASE_URL` (commented example), `SERVER_PORT/HOST`, `WEB_BASE_URL`, `CORS_ALLOW_LOCALHOST` |
| Streaming & RAM cache | batch size/count, RAM + inflight budgets, prefetch tuning, timeouts, mem-pressure |
| Admission queue | enabled toggle, max active/waiting, wait timeout |
| Disk cache | directory, TTL, total/per-video caps, new-film pin window |
| Subtitles | languages, providers, OpenSubtitles credentials (commented) |
| Google Drive (optional) | client id/secret (commented), redirect URI |
| Misc | `MT_PROXY_URL`, `CLOUDFLARE_API_TOKEN`, `DEBUG_PASSWORD` |

- **Copy** puts the snippet on your clipboard.
- **Download .env** saves exactly `aruvi.env` (no `.txt` suffix — the
  download endpoint returns a server attachment with that filename;
  static hosts without the endpoint fall back to a browser download).
  Rename it to `.env` on your server.
- Put the file at `backend/.env` (see hint in
  [installation.md](installation.md) for manual deploys), restart the
  service, and confirm `GET /health` is healthy and logs show
  `Creating N client(s)` matching your token count +
  `TELEGRAM_MAX_CLIENTS` cap.

## Troubleshooting

| Symptom | Cause & fix |
|---|---|
| `API ID/hash pair not accepted` | Wrong pair, or ID/hash from different apps. Re-copy both from my.telegram.org for the *same* app. |
| Code expired / wrong code | Codes live a few minutes. Enter the newest one in your Telegram app; resend from Step 02 if needed. |
| `FLOOD_WAIT_<n>` | Telegram is rate-limiting. Wait `<n>` seconds (the page shows it), then retry once. Don't loop-send. |
| Password field never appears but login fails | 2FA is only asked after a *correct* code (`SESSION_PASSWORD_NEEDED`). If code verification passed, the password step will appear. |
| Snippet looks empty | Step 06 builds as you type — enter Step 01 values (or reload once). The session line appears after Step 03 login. |
| Download saves as `*.txt` | You're on an old cached page or a host without the download endpoint. Reload the current page (Vercel or VPS mirror); the button posts to the server attachment endpoint. |
| `Missing MTProto Entity…` popups (old copies) | GramJS alerted on post-layer-198 update types. Current page suppresses exactly that alert text (updates are still skipped safely). Reload once to get the patched script. |
| `Could not find a matching Constructor ID … 1262928766` at Verify | Old poisoned `GramJs:apiCache` in `localStorage`. Current page clears that key on every load automatically — reload once (no devtools needed). If you see it on a stale tab, close and reopen the page. |
| `Buffer is not defined` / `crypto.createHash is not implemented` (old copies) | Old CDN bundle era. Current bundle is built with real Node polyfills (webpack) — reload to pick it up. |
| BotFather doesn't reply / creation stalls | Rate limit or username problem. Check the @BotFather chat in your Telegram app, wait a minute, create only one bot, and make sure the username ends in `bot` and isn't taken. |
| `Bot admin` fails (`CHAT_ADMIN_REQUIRED` etc.) | Your logged-in account needs promote rights in that chat (owner/admin). Bots can't promote themselves. |
| `Post test` fails (`not enough rights`, `bot was kicked`, `chat not found`) | The bot isn't admin (channels) or isn't a member of that chat. Use **Bot admin** first, then Post test. |
| `Fetch tokens` stalls on a bot | BotFather rate limit or that bot's page didn't load. Wait, then re-run — already-fetched tokens keep their place; selection is re-fetched only. (On the VPS the same extraction is resumable per-bot.) |

## FAQ

**Does the page store my credentials?**
No. Values live in page memory; `localStorage` holds only your theme
and GramJS's TL schema cache (cleared on each load, then re-cached
fresh by the library itself).

**Can I reuse a session from elsewhere?**
Yes — Step 04's converter accepts GramJS/Telethon strings and emits
Pyrogram format; Pyrogram strings pass through unchanged.

**How many helper bots can I wire up?**
Tokens are a comma-separated list (`TELEGRAM_HELPER_BOT_TOKENS`).
At startup the backend builds one client per token (main + helpers)
unless `TELEGRAM_MAX_CLIENTS` caps it. On a ~1 GB VPS, 20 idle bot
clients measured ~440 MB total process memory — watch RAM if you go
beyond that, and keep the cap lower on tiny boxes.

**Which browser?**
Any modern Chrome/Edge/Firefox/Safari with ES modules and WebSocket
access to Telegram DCs. The page is fully client-side, so ad-blockers
blocking `api.telegram.org` or the bundle host can break Steps 02–05 —
allowlist the page origin if login stalls.

**Something else broken?**
Screenshot only the status line (never codes, passwords, tokens or
session strings) and check [troubleshooting.md](troubleshooting.md)
for server-side issues.
