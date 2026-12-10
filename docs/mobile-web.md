# Aruvi -- Mobile Web & the Slim Player

The same React SPA serves phones, tablets, TVs and desktops: there is no
separate mobile site and no user-agent sniffing for layout. One responsive
bundle (`frontend/src/`) adapts per viewport, and the public share page
(`/w/<hash>`) is the main mobile entry point -- no account needed. The video
engine is the vendored **slim** movi-player build, so a phone only downloads
the engine code it plays with, with the FFmpeg WASM shipped as its own asset.

> **Status:** describes the code as checked in, including the
> mobile-responsiveness pass (phone-first base styles with the previous
> desktop values restored at `sm:`/`lg:`; see the wall/hero rules in
> `index.css`). Desktop >=1024px layouts are unchanged by that pass
> beyond slightly larger touch targets at 768-1023px.

Live demo share page: **https://movie.aaruvi.space/w/<hash>**

---

## Breakpoints -- what the code actually uses

`frontend/tailwind.config.js` defines **no custom screens**, so the Tailwind
defaults apply (`frontend/package.json`: Tailwind v4, loaded via
`@config` in `frontend/src/index.css`):

| Prefix | Min width | Used for |
|---|---|---|
| *(base)* | <640px | phone layout (see tiers below) |
| `sm:` | 640px | padding, hiding secondary labels/breadcrumbs, grid step-ups |
| `md:` | 768px | nav rail becomes permanently visible; catalogue grid 4 cols |
| `lg:` | 1024px | search pill replaces icon; share page two-column; section padding |
| `xl:` | 1280px | catalogue grid 5 cols; Home "Up next" panel appears |
| `2xl:` | 1536px | catalogue grid 6 cols |

Two hand-written media queries in `src/index.css` sit outside Tailwind:

- `.wall` (Home mosaic): 4 cols -> **3 cols <=1100px** -> **2 cols <=720px**
- `.row-grid` (catalogue list): hides Type/Added <=1024px, hides Size too
  <=640px and shrinks the thumbnail

Phones below 640px get the base (unprefixed) layout, plus the CSS rules
above and one hand-written **420px** query (small-phone tickets/codes).
Two more CSS queries were added by the mobile pass: **767.98px**
(>=44px touch targets, search-field font-size) and **1023.98px**
(+ `max-height: 540px` for landscape phones: uniform wall rows, capped
hero height). The
`viewport` meta is the standard `width=device-width, initial-scale=1.0`
(`frontend/index.html`); it does not disable user scaling.

```text
phone (base, <640px)      large phone / tablet portrait     desktop
-----------------------   -------------------------------   -------------------------
nav rail off-canvas       sm: padding/labels return         rail sticky, always shown
poster grid: 2 cols       grid: 3 cols (sm) -> 4 (md)        grid: 4 -> 5 (xl) -> 6 (2xl)
share page: 1 column      still 1 column                    lg: two columns
search: icon button       breadcrumb returns at sm          lg: full search pill
```

### Tier 1 -- phone (base styles, <640px; covers <=480px phones)

- **App shell** (`FileBrowser.tsx`, `Sidebar.tsx`): the 88px icon rail is
  `fixed` and translated off-screen (`-translate-x-full`); tapping the
  hamburger (`md:hidden`) slides it over a dimmed backdrop. Navigating
  auto-closes it (`window.innerWidth < 768` checks in `Sidebar.tsx`).
  Initial state is decided once at mount (`innerWidth >= 768`), not on
  resize. The labelled menu sheet is 340px, anchored left.
- **Header:** breadcrumb is replaced by the current folder name only
  (`sm:hidden` span); "Paste"/"New folder" collapse to icon buttons
  (labels are `hidden sm:inline`). Search is an icon button until `lg:`.
- **Catalogue:** poster grid is 2 columns; list rows keep thumbnail,
  title, length and the overflow button (Type/Added/Size hidden per the
  CSS above).
- **Home:** hero title is `clamp(1.5rem, 7vw, 1.8rem)` on phones (the
  desktop `clamp(2.5rem, 5.2vw, 4.2rem)` returns at `sm:`), the scrim is
  darkened and the title carries a text-shadow so poster art/watermarks
  don't compete with it; the meta row drops to 11px and hides "Added ..."
  below 400px. The wall mosaic is a **uniform 2-column grid <=720px**
  (4/3 tiles, spanning mega-cell removed, stronger caption gradient) --
  the spanning pattern only exists >=1024px. Shelves (Newly added,
  Continue watching) are horizontally scrolling rails at every size,
  capped at `68vw` on phones. Section headings truncate with `min-w-0`
  instead of clipping; the programme list hides its index number and
  shrinks thumbnails <640px.
- **Share page** (`PublicWatch.tsx`): single column, full-width 16:9
  poster, `clamp(2.1rem, 5vw, 3.6rem)` title, and the three watch actions
  stacked full-width at 44px tall (`h-11`). Dark/light toggle top-right.

### Tier 2 -- large phone / tablet portrait (640-1023px)

- `sm:` (640px) restores the breadcrumb, button labels and wider page
  padding (`px-4 -> sm:px-8`); the catalogue grid goes 3 columns.
- `md:` (768px) is the layout hinge: the rail becomes `sticky` and always
  visible (`md:sticky md:translate-x-0`, backdrop is `md:hidden`), the
  catalogue grid reaches 4 columns, and the Home "programme" list splits
  into 2 columns. The share page is still single-column here.

### Tier 3 -- desktop (>=1024px)

- `lg:` (1024px): the header search pill (250px, with CmdK hint) replaces the
  icon button; content padding step up; the share page switches to the
  two-column `1.05fr / 0.95fr` poster + actions layout.
- `xl:` (1280px): Home shows the "Up next" side panel (`hidden xl:block`)
  and the grid reaches 5 columns; `2xl:` (1536px) reaches 6.

### Player surfaces (no viewport branching in the wrapper)

- **In-app player** (`MediaPlayer.tsx`): a `fixed inset-0` full-screen
  layer at every size, minimised to a bottom bar. The wrapper itself uses
  no `sm:`/`md:`/`lg:` classes -- all playback chrome (controls, seek,
  gestures, PiP, settings) is movi-player's own shadow-DOM UI, set with
  `playsinline`. Images render as a plain `object-contain` `<img>`. The
  subtitle picker is capped at `max-w-md` with `mx-4`, so it fits phones.
- **Share-page player** (`PublicWatch.tsx`): pressing Play swaps the page
  for a fixed full-screen view (Back bar + title, body scroll locked) and
  mounts the same engine. The VLC shortcut in that bar is hidden below
  `sm:`. Playback position is saved to `localStorage`
  (`aruvi-watch-<hash>`) every 5s and on pause/hide, so reopening resumes.
- **Mobile detection is only for handoffs, not layout:**
  `isMobileBrowser()` (UA regex `Android|iPhone|iPad|iPod`) chooses
  `vlc://` on phones vs. copy-the-link on desktop; the app button uses the
  `aruvi://watch/<hash>` deep link everywhere.

---

## The slim player (`movi-player` element build)

Both entry points load the identical vendored slim build:

| Asset | Raw | Brotli (`.br`) | Notes |
|---|---|---|---|
| `/vendor/movi-player-0.4.1-element.slim.js` | 4.93 MB (4,925,999 B) | ~909 KB (908,642 B) | same player/API as the full build |
| `/vendor/movi.wasm` | 5.65 MB (5,647,290 B) | ~1.71 MB (1,713,865 B) | FFmpeg WASM engine, fetched separately |

- **Loading constants:** `MOVI_PLAYER_URL =
  '/vendor/movi-player-0.4.1-element.slim.js'` in both
  `frontend/src/components/MediaPlayer.tsx` and
  `frontend/src/components/PublicWatch.tsx`. The engine resolves
  `movi.wasm` relative to its own module URL, so the two files must stay
  side by side under `/vendor/` (copied from `frontend/public/vendor/`).
- **Why slim:** in the full build the WASM is a base64 blob inside ~12 MB
  of JS that must parse before anything plays. Slim ships it as a separate
  asset the browser can stream/compile while the rest loads -- per the
  code comments, ~60% less JS to parse on cold load, which is exactly the
  share-page-on-a-phone case. Same element, same attributes (`src`,
  `autoplay`, `controls`, `playsinline`, `fastseek`, `buffersize=128`,
  `startat`, subtitles via `source()`).
- **When it loads:** the share page fetches it only when the viewer presses
  **Watch in browser**. In the signed-in app, `MediaPlayer` is lazy-loaded
  (`React.lazy` in `App.tsx`) and the engine additionally warms in the
  background after ~10s idle (`requestIdleCallback`, with a timeout
  fallback), so opening a first film doesn't flash the spinner.
- **If the WASM engine fails:** the slim build automatically falls back to
  native `<video>` playback instead of erroring (so formats the browser
  decodes natively still play; exotic codecs won't). That fallback is
  *inside* the engine. If the slim JS itself fails to load, there is no
  host-side player fallback -- `MediaPlayer` shows its error panel
  (Open in VLC / Copy URL / Download) and `PublicWatch` shows an error
  banner suggesting VLC or the app.
- **Precompression:** `npm run build` runs `frontend/scripts/compress-assets.mjs`
  (`postbuild`), which now includes `.wasm` in its compressible set and
  writes `.gz` (level 9) and `.br` (brotli q11) siblings next to every asset
  in `backend/app/static`. `serve_spa` (`backend/app/main.py`) negotiates
  br -> gzip -> plain via `Accept-Encoding`. The engine JS and WASM are
  therefore cached/transferred as independent assets; note only hashed
  `/assets/` files get an explicit immutable `Cache-Control` -- `/vendor/`
  names are fixed (unhashed), so their caching follows normal HTTP rules.
- **CSP:** `backend/app/main.py` allows `'wasm-unsafe-eval'` in
  `script-src` (plus the Google Fonts hosts the player UI imports), which
  is what permits the browser to compile `movi.wasm` at all.

---

## Verifying on a real phone

1. **Get a share link:** on your deployment, share any film (web context
   menu or the Telegram bot's `Share`), giving you `https://<host>/w/<hash>`.
   Any revived/expired hash shows the page's "can't be shown" state -- use a
   fresh one. Serving over HTTPS (public tunnel/proxy) is recommended; the
   `aruvi://` and `vlc://` handoffs behave best from a real origin.
2. **Open it in the phone browser** (not an in-app webview) and check, in
   order: poster and title render without horizontal scroll; the three
   actions are full-width and thumb-reachable; **Watch in browser** goes
   full-screen with the Back bar; playback starts (HEVC/MKV included --
   that's the WASM engine earning its keep); rotate to landscape and back;
   background the tab / lock the phone and return (playback and position
   should survive); toggle dark/light.
3. **Confirm the slim assets:** with remote debugging (Chrome
   `chrome://inspect` for Android, Safari Web Inspector for iOS) watch the
   Network tab on first Play -- expect
   `movi-player-0.4.1-element.slim.js` (~909 KB br) followed by `movi.wasm`
   (~1.71 MB br) as separate requests, and no request for a second engine
   copy. Reload the page: both should come from cache.
4. **Handoffs:** "Open in Aruvi app" fires `aruvi://watch/<hash>` (with a
   fallback hint after ~1.8s if no app handles it); "Open in VLC" fires
   `vlc://` on mobile UAs. On desktop the same buttons copy the direct
   stream link instead.
5. Also smoke-test the signed-in app on the phone: login code screen,
   rail slide-in, 2-col catalogue, search overlay (tap-outside closes it;
   the close button/ESC hint only exist >=`sm:`), and player minimise bar.

### Screenshots for `docs/demo-shots/`

What exists today (26 PNGs): everything is desktop-width (1440px, except
`watch-player.png` at 1280x800) **except one phone shot** --
`watch-mobile.png` (390x919, the share page above). There are no phone
captures of Home, the catalogue, search, or either player yet.

Suggested additions, following the existing `watch-mobile.png` framing
(390px wide, device pixels, dark theme unless noted):

| File | Capture |
|---|---|
| `watch-mobile-light.png` | share page, light theme, same 390px width |
| `watch-player-mobile.png` | share-page player mid-playback, portrait |
| `home-mobile.png` | signed-in Home hero + first shelf |
| `files-mobile.png` | catalogue grid (2 cols) |
| `search-mobile.png` | search overlay with results |
| `menu-mobile.png` | slide-in rail + menu sheet open |

Keep the full device frame (status bar included) as `watch-mobile.png`
does, name files `<screen>-mobile.png`, and reference them from the
README Web UI section / `docs/ui-design.md` when added.

---

## See also

- [ui-design.md](ui-design.md) -- design language and the full screen gallery
- [streaming.md](streaming.md) -- how streams are served to the player
- README -- [Sharing a Film](../README.md#sharing-a-film) (share-page contract)
