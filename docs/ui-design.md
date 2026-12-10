# Aruvi -- Web UI Design

Aruvi's web app is designed as a **repertory cinema**, not a generic streaming
dashboard. The interface is ink and warm paper, with a single projector-blue
accent used only for progress, selection and active state. It ships with a full
dark theme (default) and a warm-paper light theme, and every surface is built
for phones, laptops and TVs.

Live: **https://movie.aaruvi.space** (your own deployment: `http://localhost:7680`)

---

## Design language

| Token | Dark | Light |
|---|---|---|
| Canvas | `#08090a` (near-black) | `#f7f4ed` (warm paper) |
| Surface | `#0d0f11` / `#141719` / `#1c2023` | `#fffdf8` / `#f1ede4` / `#e8e3d8` |
| Ink / text | `#f2efe9` warm white | `#161715` ink |
| Accent (projector blue) | `#3d8bff` | `#1f6feb` |
| Danger | `#ff6b6b` | `#b42318` |

- **Type:** `Google Sans` / Inter for UI, `Agrave Pro` / Iowan Old Style / Georgia
  for display titles, `IBM Plex Mono` for numbers and technical labels.
- **One accent:** blue only marks progress, selection and the active nav item.
  Nothing glows; hierarchy comes from paper, ink and spacing.
- **Themes:** every colour is a CSS variable, so the whole room flips from dark
  to paper without touching a component (`data-theme` on the root).
- **Motion:** quiet fades, skeleton loaders, no decorative animation. The player
  chrome auto-hides while watching.

The source of truth is
[`frontend/src/index.css`](../frontend/src/index.css) and
[`frontend/tailwind.config.js`](../frontend/tailwind.config.js).

---

## Screen map

| Area | What it is |
|---|---|
| **Home -- the programme** | Full-bleed "now showing" still, an asymmetric wall of recent frames, then the library as a numbered programme list. |
| **Catalogue** | Your whole library, with poster **grid** and compact **list** views. |
| **Recently added / Continue watching** | Focused shelves for new arrivals and in-progress films. |
| **Search** | Full-screen instant search overlay (debounced, keyboard-first). |
| **Grab** | Search the configured source channels and import a title into your library. |
| **Player** | Custom video player with resume, subtitles, PiP and cast (Android). |
| **Shared film (public)** | `/w/<hash>` -- a branded landing page for one film with no account: Watch in browser, Open in Aruvi app, Open in VLC, plus copy invite/direct links. |
| **System / Admin** | Admin-only health, cache, stream and user panel, plus the env tool. |
| **Sign in** | Telegram login-code flow (no password). |

Navigation is a slim icon rail on wide screens (Home, Catalogue, Recently
added, Continue watching, Grab, Search, Admin/System, theme toggle, account)
and a slide-in menu on phones.

---

## Gallery -- real screens

### Home

<table>
  <tr>
    <td><img src="demo-shots/home-dark.png" alt="Home -- dark theme" width="440"/></td>
    <td><img src="demo-shots/home-light.png" alt="Home -- light theme" width="440"/></td>
  </tr>
  <tr>
    <td align="center"><em>Dark: ink canvas, warm-white type, projector-blue progress</em></td>
    <td align="center"><em>Light: the same layout in warm paper</em></td>
  </tr>
</table>

![Home hero detail](demo-shots/crop-hero.png)

### Catalogue -- grid and list

<table>
  <tr>
    <td><img src="demo-shots/files-grid-dark.png" alt="Catalogue grid -- dark" width="440"/></td>
    <td><img src="demo-shots/files-list-dark.png" alt="Catalogue list -- dark" width="440"/></td>
  </tr>
  <tr>
    <td align="center"><em>Poster grid</em></td>
    <td align="center"><em>Compact list with progress and size</em></td>
  </tr>
  <tr>
    <td><img src="demo-shots/files-grid-light.png" alt="Catalogue grid -- light" width="440"/></td>
    <td><img src="demo-shots/files-list-light.png" alt="Catalogue list -- light" width="440"/></td>
  </tr>
  <tr>
    <td align="center"><em>Grid -- warm-paper theme</em></td>
    <td align="center"><em>List -- warm-paper theme</em></td>
  </tr>
</table>

### Search and Grab

<table>
  <tr>
    <td><img src="demo-shots/search-dark.png" alt="Search -- dark" width="440"/></td>
    <td><img src="demo-shots/search-light.png" alt="Search -- light" width="440"/></td>
  </tr>
  <tr>
    <td align="center"><em>Instant search overlay</em></td>
    <td align="center"><em>Search in the light theme</em></td>
  </tr>
  <tr>
    <td colspan="2"><img src="demo-shots/grab-light.png" alt="Grab -- search the source groups" width="900"/></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><em>Grabber: find a title in your source groups and import it</em></td>
  </tr>
</table>

### Sign in, Continue watching, Recently added

<table>
  <tr>
    <td><img src="demo-shots/login-dark.png" alt="Sign in -- dark" width="440"/></td>
    <td><img src="demo-shots/cw-light.png" alt="Continue watching -- light" width="440"/></td>
  </tr>
  <tr>
    <td align="center"><em>Telegram login code -- no password</em></td>
    <td align="center"><em>Continue watching shelf</em></td>
  </tr>
  <tr>
    <td><img src="demo-shots/recent-dark.png" alt="Recently added -- dark" width="440"/></td>
    <td><img src="demo-shots/files-grid-light.png" alt="Catalogue grid -- light" width="440"/></td>
  </tr>
  <tr>
    <td align="center"><em>Recently added</em></td>
    <td align="center"><em>Catalogue grid, light theme</em></td>
  </tr>
</table>

### Admin / System

<table>
  <tr>
    <td colspan="2"><img src="demo-shots/admin-dark.png" alt="Admin -- users and storage" width="900"/></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><em>Admin: users and the household's storage, with roles and per-user usage</em></td>
  </tr>
</table>

---

## Interaction notes

- **Hover / touch / focus warms the film.** Cards start a background pre-roll
  on `mouseenter`, `touchstart` and `focus`, so pressing Play on a phone is as
  fast as on a desktop.
- **Player behaves like YouTube on tab switch.** Switching tabs or minimising
  does not reload or desync the stream; the player keeps its buffer and resumes
  where it was.
- **Search is optimistic and debounced** (220 ms overlay, 350 ms file browser),
  keyboard-first, with a full-screen overlay on mobile.
- **Grid <-> list is a preference**, not a different page; both views share
  selection, context menus and drag-to-folder.
- **Toasts are transient** (auto-dismiss), while destructive actions require an
  explicit confirm modal.
- **TV / mobile:** the same bundle serves the TV browser; the Android app is
  required for Chromecast and the native TV client.

---

## Shared film page (`/w/<hash>`)

The public page is deliberately **not** the app with a login box: it is a
one-film poster wall. A quiet pool of projector light, the still, the title in
the display face, and a single primary action.

- **Watch in browser** is the only filled button; it mounts the same
  movi-player engine as the app (MKV and HEVC included) with a small "shared
  from Aruvi" bar above it.
- **Open in Aruvi app** hands off to `aruvi://watch/<hash>?server=<origin>`;
  if nothing handles the scheme the page suggests the browser or the releases
  page instead.
- **Open in VLC** uses `vlc://` on mobile; on desktop it copies the direct
  stream link and explains *Media -> Open Network Stream*.
- The footer offers **copy invite link** (the watch page) and **copy direct
  link** (the raw stream), and states that the owner can revoke access.
- No library navigation, no auth, no account chrome -- the hash is the key.

---

## Design mockups

The original HTML mockups and their renders live in [`design/`](design):

| Mockup | Preview |
|---|---|
| [`home-v2.html`](design/home-v2.html) | [`home-v2.png`](design/home-v2.png) |
| [`library-v2.html`](design/library-v2.html) | [`library-v2.png`](design/library-v2.png) |
| [`login-v2.html`](design/login-v2.html) | [`login-v2.png`](design/login-v2.png) |
| [`home-mockup.html`](design/home-mockup.html) | [`home-mockup.png`](design/home-mockup.png) |

The live components are in [`frontend/src/components`](../frontend/src/components):
`HomeView` (the programme), `FileBrowser` (catalogue grid/list), `Sidebar`
(the rail), `SearchOverlay`, `GrabSearch`, `MediaPlayer`, `StatsView`,
`AdminPanel` and `Toasts`.
