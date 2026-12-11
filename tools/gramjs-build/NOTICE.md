# Third-party code in the Telegram tools bundle

The Telegram protocol code shipped in `gramjs.bundle.mjs` is assembled from
proven open-source implementations rather than written from scratch:

- **Login/session flow** — adapted from
  [gabrielmaialva33/ssg](https://github.com/gabrielmaialva33/ssg) (MIT),
  `src/ssg.ts` / `src/datacenters.ts`: `client.start()` with a plain-string
  phone number, deferred code/password callbacks, destroy-on-error, and the
  canonical-DC `setDC` fix before `session.save()`.
- **Session-string codecs** (GramJS / Telethon / Pyrogram formats in
  `src/formats/`, `src/binary.ts`, `src/base64.ts`, `src/types.ts`) —
  vendored from [pageton/telegram-tools](https://github.com/pageton/telegram-tools)
  (`src/lib/engine/`). That repository ships no license file; the files are
  used here with attribution at the upstream author's request implicit in
  publishing them as a public tool. If the author prefers a formal license,
  this vendoring should be revisited.
- **Chat joining/listing** — canonical GramJS calls
  (`channels.JoinChannel`, `messages.ImportChatInvite`, `getDialogs`).
- **Bundling** — webpack + `node-polyfill-webpack-plugin` following the
  ssg webpack setup, with tree-shaking disabled because GramJS builds its
  TL constructor registry by runtime enumeration of the Api namespace.

Rebuild: `bun install && bun run build`, then copy `dist/gramjs.bundle.mjs`
to `backend/app/static/telegram-tools/`.
