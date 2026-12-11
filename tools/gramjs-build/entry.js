export { TelegramClient } from "telegram";
export { Api } from "telegram/tl";
export * as sessions from "telegram/sessions";
// Anchor the TL constructor registry: GramJS builds it at runtime by
// enumerating the Api namespace (AllTLObjects), so webpack must not
// tree-shake classes that are only reachable through that enumeration.
export { tlobjects } from "telegram/tl/AllTLObjects";
// Proven session-generation/conversion/join layer (see NOTICE.md). The
// tools page talks to GramJS only through SessionGen — no raw client
// pokery in page code.
export { SessionGen, convertSessionString } from "./src/sessiongen.js";
