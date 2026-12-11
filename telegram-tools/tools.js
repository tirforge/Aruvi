/* Classic script on purpose: every handler below (env builder, download,
   converter, groups) must register even if the GramJS CDN import fails.
   GramJS is loaded lazily via dynamic import() inside ensureClient(). */
let TelegramClient = null, Api = null, StringSession = null;

const $ = (id) => document.getElementById(id);
const els = {
  apiId: $("apiId"), apiHash: $("apiHash"), phone: $("phone"), code: $("code"),
  password: $("password"), pwWrap: $("pwWrap"), sendCodeBtn: $("sendCodeBtn"),
  verifyBtn: $("verifyBtn"), sessionOut: $("sessionOut"), copySessionBtn: $("copySessionBtn"),
  toggleSessionBtn: $("toggleSessionBtn"), whoami: $("whoami"),
  loadChatsBtn: $("loadChatsBtn"), chatList: $("chatList"),
  envBotToken: $("envBotToken"), envChannel: $("envChannel"), envPort: $("envPort"),
  envWebBase: $("envWebBase"), envOut: $("envOut"),
};
let client = null, phoneCodeHash = null, sessionString = "", myId = null;

function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 2400);
}
function setStatus(id, msg, kind) {
  const el = $(id); el.textContent = msg || "";
  el.className = "status" + (kind ? " " + kind : "");
}
function unlock(cardId) { $(cardId).classList.remove("locked"); }
function lock(cardId) { $(cardId).classList.add("locked"); }
async function copyText(text, what) {
  if (!text) return;
  try { await navigator.clipboard.writeText(text); toast(what + " copied"); }
  catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); toast(what + " copied"); }
    catch (_) { toast("Copy failed — select the text manually"); }
    ta.remove();
  }
}
function errText(e) {
  const m = (e && (e.errorMessage || e.message)) || String(e);
  const hints = {
    PHONE_NUMBER_INVALID: "That phone number looks invalid — check the country code.",
    PHONE_CODE_INVALID: "Wrong code — check the latest code in your Telegram app.",
    PHONE_CODE_EXPIRED: "Code expired — go back to Step 02 and resend.",
    PHONE_NUMBER_FLOOD: "Too many code requests — wait a few minutes and retry.",
    PASSWORD_HASH_INVALID: "Wrong two-step password.",
    API_ID_INVALID: "API ID/hash pair not accepted — re-copy them from my.telegram.org.",
    SESSION_PASSWORD_NEEDED: "This account has two-step verification — enter your password below.",
  };
  if (m.startsWith("FLOOD_WAIT_")) {
    return "Telegram asked to wait " + m.slice("FLOOD_WAIT_".length) + "s (flood limit) — try again after that.";
  }
  for (const k of Object.keys(hints)) {
    if (m.includes(k)) return hints[k];
  }
  return m;
}

/* ---------- theme ---------- */
let savedTheme = null;
try { savedTheme = localStorage.getItem("tt-theme"); } catch (e) {}
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
function paintThemeBtn() {
  $("themeBtn").textContent = document.documentElement.dataset.theme === "light" ? "Dark" : "Light";
}
paintThemeBtn();
$("themeBtn").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("tt-theme", next); } catch (e) {}
  paintThemeBtn();
});

/* ---------- step 1 gates ---------- */
function apiReady() {
  return /^\d+$/.test(els.apiId.value.trim()) && els.apiHash.value.trim().length >= 8;
}
function refreshStep2() {
  els.sendCodeBtn.disabled = !apiReady();
  if (apiReady()) unlock("card2");
}
els.apiId.addEventListener("input", refreshStep2);
els.apiHash.addEventListener("input", refreshStep2);

/* ---------- session packing (Pyrogram format) ---------- */
function bytesToB64url(u) {
  let bin = "";
  for (let i = 0; i < u.length; i += 0x8000)
    bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function packPyrogram(dcId, apiId, authKey, userId) {
  const out = new Uint8Array(271);
  const dv = new DataView(out.buffer);
  out[0] = dcId;
  dv.setUint32(1, Number(apiId) || 0, false);
  out[5] = 0;
  out.set(authKey.subarray(0, 256), 6);
  dv.setBigUint64(262, BigInt(userId || 0), false);
  out[270] = 0;
  return bytesToB64url(out);
}

/* ---------- converter for existing strings ---------- */
function b64ToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
function detectFormat(s) {
  if (!s || s.length < 50) return "unknown";
  if (s[0] !== "1") {
    try { if (b64ToBytes(s).length === 271) return "pyrogram"; } catch (e) {}
    return "pyrogram";
  }
  try {
    const r = b64ToBytes(s.slice(1));
    if (r[0] >= 1 && r[0] <= 5 && r.length >= 263) {
      const al = (r[1] << 8) | r[2];
      if ((al === 4 || al === 16) && r.length === 5 + al + 256) return "gramjs";
    }
    if (r.length === 263 || r.length === 275) return "telethon";
  } catch (e) {}
  return "unknown";
}
function toPyrogram(s, apiId) {
  s = (s || "").trim();
  const fmt = detectFormat(s);
  if (fmt === "pyrogram") return { str: s, fmt };
  if (fmt === "unknown") return { str: s, fmt };
  const raw = b64ToBytes(s.slice(1));
  let dc, auth;
  if (fmt === "gramjs") {
    dc = raw[0];
    const ipLen = (raw[1] << 8) | raw[2];
    auth = raw.slice(5 + ipLen);
  } else {
    dc = raw[0];
    const ipLen = raw.length === 263 ? 4 : 16;
    auth = raw.slice(1 + ipLen + 2);
  }
  return { str: packPyrogram(dc, apiId, auth, 0), fmt };
}
$("convBtn").addEventListener("click", () => {
  try {
    const res = toPyrogram($("convIn").value, els.apiId.value.trim());
    $("convOut").value = res.str;
    setStatus("convStatus", "Detected format: " + res.fmt + (res.fmt === "pyrogram" ? " (already Pyrogram — unchanged)" : " → converted to Pyrogram"), res.fmt === "unknown" ? "err" : "ok");
  } catch (e) {
    setStatus("convStatus", "Could not convert: " + errText(e), "err");
  }
});

/* ---------- login flow ---------- */
let clientCreds = "";
async function ensureClient() {
  const key = els.apiId.value.trim() + ":" + els.apiHash.value.trim();
  if (client && clientCreds !== key && !sessionString) {
    // Credentials changed after a failed attempt: the cached client would
    // keep using the wrong api_id/hash forever. Drop and recreate it.
    try { await client.disconnect(); } catch (e) {}
    client = null;
  }
  if (client) return client;
  clientCreds = key;
  setStatus("status2", "Connecting to Telegram…");
  if (!TelegramClient) {
    // GramJS (esbuild bundle) references Node's global Buffer at runtime;
    // browsers don't have it ("Buffer is not defined" on Send code).
    // Load the vendored buffer polyfill first and publish it globally.
    // A failed module fetch (deploy window, flaky CDN) must never kill the
    // page shell, so fall back local -> CDN and surface a readable error.
    if (!window.Buffer) {
      try {
        const bufMod = await import("./buffer.esm.js");
        window.Buffer = bufMod.Buffer;
      } catch (e) {
        try {
          const bufMod = await import("https://cdn.jsdelivr.net/npm/buffer@6/+esm");
          window.Buffer = bufMod.Buffer;
        } catch (e2) {
          throw new Error("Could not load the Buffer polyfill (" + ((e2 && e2.message) || e2) + ") — check your connection and tap Send again.");
        }
      }
    }
    window.process = window.process || {
      env: {},
      browser: true,
      nextTick: (fn, ...args) => Promise.resolve().then(() => fn(...args)),
    };
    let Gram;
    try {
      Gram = await import("./gramjs.bundle.mjs");
    } catch (e) {
      throw new Error("Could not load the Telegram library (" + ((e && e.message) || e) + ") — check your connection and tap Send again.");
    }
    TelegramClient = Gram.TelegramClient;
    Api = Gram.Api;
    StringSession = Gram.sessions.StringSession;
  }
  client = new TelegramClient(new StringSession(""), parseInt(els.apiId.value.trim(), 10), els.apiHash.value.trim(), { connectionRetries: 5 });
  await client.connect();
  return client;
}
let resolveCode = null, resolvePw = null, codePromptShown = false;
els.sendCodeBtn.addEventListener("click", async () => {
  let phone = els.phone.value.trim().replace(/[\s()-]/g, "");
  if (!phone) { setStatus("status2", "Enter your phone number first.", "err"); return; }
  if (phone.startsWith("00")) phone = "+" + phone.slice(2);
  else if (!phone.startsWith("+")) phone = "+" + phone;
  els.phone.value = phone;
  codePromptShown = false;
  els.sendCodeBtn.disabled = true;
  els.sendCodeBtn.classList.add("loading");
  // GramJS (this build) has no signIn({phoneCode}) — the supported flow is
  // client.start() with callbacks. The code/password callbacks return
  // promises that resolve when the user submits the Step 03 form; a wrong
  // code re-invokes the callback (fresh promise) instead of resending.
  const waitCode = () => new Promise((res) => { resolveCode = res; });
  const waitPw = () => new Promise((res) => { resolvePw = res; });
  const fatal = ["PHONE_NUMBER_INVALID", "PHONE_NUMBER_BANNED", "PHONE_NUMBER_FLOOD", "API_ID_INVALID", "PHONE_CODE_EXPIRED", "FLOOD_WAIT"];
  try {
    await ensureClient();
    setStatus("status2", "Sending code to " + phone + "…");
    await client.start({
      phoneNumber: async () => phone,
      phoneCode: async () => {
        codePromptShown = true;
        els.sendCodeBtn.classList.remove("loading");
        setStatus("status2", "Code sent — check your Telegram app.", "ok");
        unlock("card3");
        els.verifyBtn.disabled = false;
        els.code.focus();
        return waitCode();
      },
      password: async (hint) => {
        // 2FA present: GramJS calls this only after SESSION_PASSWORD_NEEDED.
        els.pwWrap.classList.remove("hidden");
        $("pwHint").textContent = hint ? "Hint: " + hint : "";
        setStatus("status3", "Two-step verification is ON for this account — enter your password to continue.", "ok");
        els.password.focus();
        return waitPw();
      },
      onError: (e) => {
        const m = (e && (e.errorMessage || e.message)) || "";
        const target = (!els.pwWrap.classList.contains("hidden") || codePromptShown) ? "status3" : "status2";
        setStatus(target, errText(e), "err");
        return fatal.some((f) => m.includes(f)); // true = cancel the attempt
      },
    });
    await finishLogin(phone);
  } catch (e) {
    if (((e && e.message) || "") !== "AUTH_USER_CANCEL") {
      const target = (!els.pwWrap.classList.contains("hidden") || codePromptShown) ? "status3" : "status2";
      setStatus(target, errText(e), "err");
    }
  } finally {
    els.sendCodeBtn.classList.remove("loading");
    els.sendCodeBtn.disabled = !apiReady();
  }
});
els.verifyBtn.addEventListener("click", () => {
  const code = els.code.value.trim();
  if (!code) { setStatus("status3", "Enter the login code first.", "err"); return; }
  if (resolveCode) { const r = resolveCode; resolveCode = null; r(code); }
});
$("pwBtn").addEventListener("click", () => {
  const pw = els.password.value;
  if (!pw) { setStatus("status3", "Enter your two-step password.", "err"); return; }
  if (resolvePw) { const r = resolvePw; resolvePw = null; r(pw); }
});
els.code.addEventListener("keydown", (e) => { if (e.key === "Enter") els.verifyBtn.click(); });
els.password.addEventListener("keydown", (e) => { if (e.key === "Enter") $("pwBtn").click(); });
els.phone.addEventListener("keydown", (e) => { if (e.key === "Enter" && !els.sendCodeBtn.disabled) els.sendCodeBtn.click(); });

async function finishLogin(phone) {
  const me = await client.getMe();
  myId = String(me.id);
  const name = [me.firstName, me.lastName].filter(Boolean).join(" ") || me.username || "your account";
  els.whoami.textContent = "Logged in as " + name + (me.username ? " (@" + me.username + ")" : "") + " · ID " + myId + " — your Pyrogram/Kurigram session string:";
  const authKey = client.session.authKey && client.session.authKey.key;
  if (!authKey || authKey.length < 256) throw new Error("Could not read the auth key from this session.");
  $("envAuthUsers").value = myId;
  $("envAdminIds").value = myId;
  sessionString = packPyrogram(client.session.dcId, els.apiId.value.trim(), authKey, myId);
  els.sessionOut.value = sessionString;
  els.sessionOut.type = "text";
  els.copySessionBtn.disabled = false;
  unlock("card4"); unlock("card5"); unlock("cardGroups");
  els.loadChatsBtn.disabled = false;
  renderGroups();
  resolveGroupTitles();
  setStatus("status4", "Session ready — copy it into GRAB_SESSION_STRINGS below.", "ok");
  setStatus("status3", "Login successful.", "ok");
  buildEnv();
}
els.copySessionBtn.addEventListener("click", () => copyText(sessionString, "Session string"));
els.toggleSessionBtn.addEventListener("click", () => {
  const hidden = els.sessionOut.classList.toggle("masked");
  els.toggleSessionBtn.textContent = hidden ? "Show" : "Hide";
});

/* ---------- chats list ---------- */
els.loadChatsBtn.addEventListener("click", async () => {
  els.loadChatsBtn.disabled = true;
  setStatus("status5", "Loading your chats…");
  els.chatList.replaceChildren();
  try {
    const dialogs = await client.getDialogs({ limit: 300 });
    let count = 0;
    for (const d of dialogs) {
      const ent = d.entity || {};
      const rawFull = String(d.id ?? ent.id ?? "");
      if (!rawFull) continue;
      const isChannel = !!d.isChannel || ent.className === "Channel";
      const isGroup = !!d.isGroup || ent.className === "Chat";
      // GramJS dialog IDs may already be marked (-100…/-…) or bare —
      // normalize either form instead of blindly re-prefixing.
      const markedId = rawFull.startsWith("-")
        ? rawFull
        : isChannel ? "-100" + rawFull : isGroup ? "-" + rawFull : rawFull;
      const title = d.title || ent.title || "Unnamed";
      const username = ent.username || d.username || "";
      const row = document.createElement("div"); row.className = "chat-row";
      const main = document.createElement("div"); main.className = "chat-main";
      const t = document.createElement("div"); t.className = "chat-title"; t.textContent = title;
      const meta = document.createElement("div"); meta.className = "chat-meta";
      meta.textContent = markedId + (username ? " · @" + username : "");
      main.append(t, meta);
      const badge = document.createElement("span"); badge.className = "badge";
      badge.textContent = isChannel ? "Channel" : isGroup ? "Group" : "User";
      const copyBtn = document.createElement("button");
      copyBtn.className = "btn ghost small"; copyBtn.type = "button"; copyBtn.textContent = "Copy ID";
      copyBtn.addEventListener("click", () => copyText(markedId, "ID"));
      row.append(main, badge, copyBtn);
      if (isChannel || isGroup) {
        const useBtn = document.createElement("button");
        useBtn.className = "btn small"; useBtn.type = "button"; useBtn.textContent = "Use as storage";
        useBtn.addEventListener("click", () => {
          els.envChannel.value = markedId;
          buildEnv();
          toast("Storage channel set to " + title);
          $("card6").scrollIntoView({ behavior: "smooth", block: "start" });
        });
        row.append(useBtn);
      }
      els.chatList.append(row);
      count++;
    }
    setStatus("status5", count + " chats loaded. 🎉", "ok");
  } catch (e) {
    setStatus("status5", "Could not load chats: " + errText(e), "err");
  } finally {
    els.loadChatsBtn.disabled = false;
  }
});

/* ---------- optional: join the grabber source groups ---------- */
const SOURCE_GROUPS = ["D_company_movies_group_cinema", "CinemaGalaxy_Group", "CINEMA_COMPANYE_BACKUP"];
const groupState = SOURCE_GROUPS.map((username) => ({ username, joined: false, bot: "", title: "" }));

function renderGroups() {
  const list = $("groupsList");
  list.replaceChildren();
  groupState.forEach((g, i) => {
    const row = document.createElement("div"); row.className = "chat-row";
    const main = document.createElement("div"); main.className = "chat-main";
    const t = document.createElement("div"); t.className = "chat-title";
    t.textContent = g.title || ("@" + g.username);
    const meta = document.createElement("div"); meta.className = "chat-meta";
    meta.textContent = "@" + g.username + (g.bot ? " · bot @" + g.bot : "");
    meta.id = "groupMeta" + i;
    main.append(t, meta);
    const badge = document.createElement("span"); badge.className = "badge"; badge.textContent = "Group";
    const joinBtn = document.createElement("button");
    joinBtn.className = "btn small"; joinBtn.type = "button";
    joinBtn.textContent = g.joined ? "Joined" : "Join";
    joinBtn.disabled = g.joined || !sessionString;
    joinBtn.id = "joinBtn" + i;
    joinBtn.addEventListener("click", () => joinGroup(i));
    row.append(main, badge, joinBtn);
    list.append(row);
  });
}

async function findGroupBot(ent) {
  try {
    const msgs = await client.getMessages(ent, { limit: 50 });
    for (const m of msgs || []) {
      const s = m.sender;
      if (s && s.bot && s.username) return s.username;
    }
  } catch (e) { /* recent-history scan is best-effort */ }
  return "";
}

function syncGrabFields() {
  const idx = groupState.map((g, i) => (g.joined ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return;
  $("envGrabGroups").value = idx.map((i) => SOURCE_GROUPS[i]).join(",");
  $("envGrabBots").value = idx.map((i) => groupState[i].bot || "").join(",");
  buildEnv();
}

async function joinGroup(i) {
  const g = groupState[i];
  const btn = $("joinBtn" + i);
  if (!client || !sessionString) {
    setStatus("groupsStatus", "Log in first (Step 03) — joining uses that account.", "err");
    return;
  }
  btn.disabled = true;
  btn.classList.add("loading");
  setStatus("groupsStatus", "Joining @" + g.username + "…");
  try {
    const ent = await client.getEntity("@" + g.username);
    if (ent.title) g.title = ent.title;
    try {
      await client.invoke(new Api.channels.JoinChannel({ channel: ent }));
    } catch (e) {
      const m = (e && (e.errorMessage || e.message)) || "";
      if (!/ALREADY|PARTICIPANT/.test(m)) throw e;
    }
    g.joined = true;
    setStatus("groupsStatus", "Joined @" + g.username + " — looking for its bot…");
    g.bot = await findGroupBot(ent);
    syncGrabFields();
    renderGroups();
    setStatus("groupsStatus", g.bot
      ? "Joined @" + g.username + " — bot @" + g.bot + " added to your .env snippet."
      : "Joined @" + g.username + " — no bot in recent messages (it replies when you search); group added to .env.", "ok");
  } catch (e) {
    btn.disabled = false;
    setStatus("groupsStatus", "Join @" + g.username + " failed: " + errText(e), "err");
  } finally {
    btn.classList.remove("loading");
  }
}

async function resolveGroupTitles() {
  if (!client) return;
  for (let i = 0; i < groupState.length; i++) {
    try {
      const ent = await client.getEntity("@" + groupState[i].username);
      if (ent.title) groupState[i].title = ent.title;
    } catch (e) { /* keep the @username header */ }
  }
  renderGroups();
}

$("joinTick").addEventListener("change", () => {
  $("groupsWrap").classList.toggle("hidden", !$("joinTick").checked);
  if ($("joinTick").checked) {
    renderGroups();
    if (!sessionString) setStatus("groupsStatus", "Shown for preview — log in at Step 03 to enable Join.");
  }
});
$("skipGroupsBtn").addEventListener("click", () => {
  $("cardGroups").classList.add("hidden");
  $("groupsSkippedBar").classList.remove("hidden");
  try { localStorage.setItem("tt-groups-skipped", "1"); } catch (e) {}
});
$("showGroupsBtn").addEventListener("click", () => {
  $("cardGroups").classList.remove("hidden");
  $("groupsSkippedBar").classList.add("hidden");
  try { localStorage.removeItem("tt-groups-skipped"); } catch (e) {}
});
try {
  if (localStorage.getItem("tt-groups-skipped") === "1") {
    $("cardGroups").classList.add("hidden");
    $("groupsSkippedBar").classList.remove("hidden");
  }
} catch (e) {}
try { renderGroups(); } catch (e) { console.warn("groups preview render failed", e); }

/* ---------- .env builder (all .env.example groups) ---------- */
function buildEnv() {
  const v = (id) => { const e = $(id); return e ? e.value.trim() : ""; };
  const on = (id) => { const e = $(id); return !!(e && e.checked); };
  const L = [];
  const put = (key, val) => { if (val) L.push(key + "=" + val); };
  const putC = (key, val, ph) => L.push(val ? key + "=" + val : "# " + key + "=" + (ph || ""));
  L.push("# ── Required: Telegram ──");
  L.push("TELEGRAM_API_ID=" + (els.apiId.value.trim() || "<from my.telegram.org>"));
  L.push("TELEGRAM_API_HASH=" + (els.apiHash.value.trim() || "<from my.telegram.org>"));
  L.push("TELEGRAM_BOT_TOKEN=" + (v("envBotToken") || "<from @BotFather>"));
  L.push("TELEGRAM_STORAGE_CHANNEL_ID=" + (v("envChannel") || "-1001234567890"));
  put("TELEGRAM_HELPER_BOT_TOKENS", v("envHelperTokens"));
  put("TELEGRAM_BOT_SESSION_STRINGS", v("envBotSessions"));
  L.push("", "# ── Grabber ──");
  L.push("GRAB_SESSION_STRINGS=" + (sessionString || "<generate above>"));
  put("GRAB_GROUP_USERNAMES", v("envGrabGroups"));
  put("GRAB_BOT_USERNAMES", v("envGrabBots"));
  L.push("GRAB_KEEP_MESSAGES=" + (on("envKeepMessages") ? "1" : "0"));
  L.push("", "# ── Auth ──");
  L.push("AUTH_USERS=" + (v("envAuthUsers") || myId || "<your_telegram_id>"));
  L.push("ADMIN_IDS=" + (v("envAdminIds") || myId || "<your_telegram_id>"));
  putC("JWT_SECRET", v("envJwt"), "<openssl rand -hex 32>");
  put("SETUP_PASSWORD", v("envSetupPw"));
  put("JWT_EXPIRY_MINUTES", v("envJwtExpiry"));
  L.push("", "# ── Database & server ──");
  putC("# DATABASE_URL", v("envDb"), "postgresql+asyncpg://user:pass@host/db");
  L.push("SERVER_PORT=" + (v("envPort") || "7680"));
  put("SERVER_HOST", v("envServerHost"));
  put("WEB_BASE_URL", v("envWebBase"));
  if (on("envCors")) L.push("CORS_ALLOW_LOCALHOST=true");
  L.push("", "# ── Streaming & RAM cache ──");
  [["STREAM_BATCH_SIZE", "envBatch"], ["STREAM_MAX_CONCURRENT", "envMaxConc"],
   ["STREAM_RAM_PER_VIDEO_MB", "envRamMb"], ["STREAM_INFLIGHT_MB", "envInflightMb"],
   ["STREAM_PREFETCH_AHEAD_MB", "envPrefetchAhead"], ["STREAM_PREFETCH_CONCURRENCY", "envPrefetchConc"],
   ["STREAM_PREFETCH_MAX_STREAMS", "envPrefetchMax"], ["STREAM_BATCH_TIMEOUT_S", "envBatchTimeout"],
   ["STREAM_BATCH_STALL_S", "envStall"], ["STREAM_CHUNK_TIMEOUT_S", "envChunkTimeout"],
   ["STREAM_SEM_WAIT_TIMEOUT_S", "envSemWait"], ["TELEGRAM_CLIENT_CONCURRENCY", "envClientConc"],
   ["STREAM_MEM_PRESSURE_RATIO", "envMemPressure"]].forEach(([k, id]) => put(k, v(id)));
  L.push("", "# ── Admission queue ──");
  L.push("ADMISSION_ENABLED=" + (on("envAdmEnabled") ? "1" : "0"));
  put("ADMISSION_MAX_ACTIVE", v("envAdmActive"));
  put("ADMISSION_MAX_WAITING", v("envAdmWaiting"));
  put("ADMISSION_WAIT_TIMEOUT_S", v("envAdmTimeout"));
  L.push("", "# ── Disk cache ──");
  L.push("DISK_CACHE_ENABLED=" + (on("envCacheOn") ? "1" : "0"));
  put("DISK_CACHE_DIR", v("envCacheDir"));
  put("DISK_CACHE_TTL", v("envCacheTtl"));
  put("DISK_CACHE_MAX_BYTES", v("envCacheMax"));
  put("DISK_CACHE_PER_VIDEO_BYTES", v("envCachePer"));
  put("DISK_CACHE_NEW_PIN_S", v("envCachePin"));
  L.push("", "# ── Subtitles ──");
  put("SUBTITLE_LANGUAGES", v("envSubLang"));
  put("SUBTITLE_PROVIDERS", v("envSubProv"));
  putC("# OPENSUBTITLES_API_KEY", v("envOsKey"), "");
  putC("# OPENSUBTITLES_USERNAME", v("envOsUser"), "");
  putC("# OPENSUBTITLES_PASSWORD", v("envOsPass"), "");
  L.push("", "# ── Google Drive (optional) ──");
  putC("# GDRIVE_CLIENT_ID", v("envGdId"), "");
  putC("# GDRIVE_CLIENT_SECRET", v("envGdSecret"), "");
  put("GDRIVE_REDIRECT_URI", v("envGdRedirect"));
  L.push("", "# ── Misc ──");
  put("MT_PROXY_URL", v("envMtProxy"));
  put("CLOUDFLARE_API_TOKEN", v("envCfToken"));
  put("DEBUG_PASSWORD", v("envDebugPw"));
  els.envOut.value = L.join("\n") + "\n";
}
document.querySelectorAll("#card6 input, #card6 textarea").forEach((e) => {
  e.addEventListener("input", buildEnv);
  e.addEventListener("change", buildEnv);
});
els.apiId.addEventListener("input", buildEnv);
els.apiHash.addEventListener("input", buildEnv);
$("genJwtBtn").addEventListener("click", () => {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  $("envJwt").value = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  buildEnv();
  toast("JWT secret generated");
});
$("copyEnvBtn").addEventListener("click", () => copyText(els.envOut.value, ".env snippet"));
$("dlEnvBtn").addEventListener("click", async () => {
  const text = els.envOut.value;
  // Preferred: server attachment (exact filename "aruvi.env" — Chrome
  // appends ".txt" to blob downloads whose extension doesn't match the
  // MIME type). Probe first; static hosts without the endpoint fall back
  // to the blob path below.
  try {
    const probe = await fetch("./download-env", { method: "POST", body: text });
    if (probe.ok) {
      const frame = document.createElement("iframe");
      frame.name = "envdl-frame";
      frame.style.display = "none";
      document.body.appendChild(frame);
      const form = document.createElement("form");
      form.method = "POST";
      form.action = "./download-env";
      form.target = "envdl-frame";
      form.style.display = "none";
      const ta = document.createElement("textarea");
      ta.name = "content";
      ta.value = text;
      form.appendChild(ta);
      document.body.appendChild(form);
      form.submit();
      setTimeout(() => { form.remove(); frame.remove(); }, 4000);
      toast(".env downloaded");
      return;
    }
  } catch (e) { /* fall through to blob download */ }
  const blob = new Blob([text]);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "aruvi.env";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  toast(".env downloaded");
});
buildEnv();
