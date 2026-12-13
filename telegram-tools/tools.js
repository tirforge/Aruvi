/* Classic script on purpose: every handler below (env builder, download,
   converter, groups) must register even if the GramJS bundle import fails.
   The bundle (SessionGen + session converters, assembled from proven
   upstream code — see tools/gramjs-build/NOTICE.md in the repo) is loaded
   lazily via dynamic import(); the page never drives GramJS directly. */
let Gram = null, gen = null;

/* GramJS caches its parsed TL schema in localStorage ("GramJs:apiCache")
   with NO version/shape validation (loadFromCache in telegram/tl/api.js).
   A stale or partial entry — e.g. written by the old broken CDN bundle —
   silently replaces the real schema, dropping constructors like
   User#1262928766 ("Could not find a matching Constructor ID") on every
   later load, hard refresh included (localStorage survives both).
   Clear it before the bundle is ever imported; GramJS re-parses and
   re-caches fresh definitions on import. This classic script runs before
   any dynamic import() below, so the timing is safe. */
try { localStorage.removeItem("GramJs:apiCache"); } catch (e) {}

/* GramJS pops a blocking browser alert for EVERY TL type it doesn't know
   (TypeNotFoundError constructor), and the live update stream now carries
   post-layer-198 types (e.g. #1979759059) that gramjs's schema lacks. The
   sender already logs and skips those updates harmlessly — only the alert
   spam is broken. Swallow just that alert text; all other alerts pass. */
const _nativeAlert = window.alert.bind(window);
window.alert = (msg) => {
  if (!String(msg).startsWith("Missing MTProto Entity")) _nativeAlert(msg);
};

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
let sessionString = "", myId = null;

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

/* ---------- bundle loader + session-string converter ---------- */
async function loadGram() {
  if (Gram) return Gram;
  try { localStorage.removeItem("GramJs:apiCache"); } catch (e) {}
  try {
    Gram = await import("./gramjs.bundle.mjs");
  } catch (e) {
    throw new Error("Could not load the Telegram library (" + ((e && e.message) || e) + ") — check your connection and tap Send again.");
  }
  return Gram;
}
$("convBtn").addEventListener("click", async () => {
  try {
    const G = await loadGram();
    const res = G.convertSessionString($("convIn").value, { apiId: els.apiId.value.trim() });
    $("convOut").value = res.str;
    setStatus("convStatus", "Detected format: " + res.fmt + (res.fmt === "pyrogram" ? " (already Pyrogram)" : " → converted to Pyrogram"), "ok");
  } catch (e) {
    setStatus("convStatus", "Could not convert: " + errText(e), "err");
  }
});

/* ---------- login flow (SSG pattern: fresh SessionGen per attempt,
   plain-string phone number, destroy on failure) ---------- */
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
  // SessionGen.start() (SSG pattern): code/password callbacks return
  // promises resolved by the Step 03 form; a wrong code re-invokes the
  // callback (fresh promise) instead of resending. A fresh SessionGen is
  // created per attempt (destroying any failed previous one), exactly as
  // SSG's Fmain does — no cached client can wedge on stale credentials.
  const waitCode = () => new Promise((res) => { resolveCode = res; });
  const waitPw = () => new Promise((res) => { resolvePw = res; });
  const fatal = ["PHONE_NUMBER_INVALID", "PHONE_NUMBER_BANNED", "PHONE_NUMBER_FLOOD", "API_ID_INVALID", "PHONE_CODE_EXPIRED", "FLOOD_WAIT"];
  try {
    const G = await loadGram();
    if (gen && !sessionString) { try { await gen.destroy(); } catch (e) {} gen = null; }
    gen = new G.SessionGen(els.apiId.value.trim(), els.apiHash.value.trim(), phone);
    setStatus("status2", "Connecting to Telegram and sending code to " + phone + "…");
    await gen.start({
      code: async () => {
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
      error: (e) => {
        const m = (e && (e.errorMessage || e.message)) || "";
        const target = (!els.pwWrap.classList.contains("hidden") || codePromptShown) ? "status3" : "status2";
        setStatus(target, errText(e), "err");
        return fatal.some((f) => m.includes(f)); // true = cancel the attempt
      },
    });
    await finishLogin(phone);
  } catch (e) {
    // SSG pattern: a failed attempt destroys its client; the next Send
    // creates a fresh SessionGen instead of reusing a wedged one.
    if (!sessionString && gen) { try { await gen.destroy(); } catch (_) {} gen = null; }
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
  const me = await gen.me();
  myId = String(me.id);
  const name = [me.firstName, me.lastName].filter(Boolean).join(" ") || me.username || "your account";
  els.whoami.textContent = "Logged in as " + name + (me.username ? " (@" + me.username + ")" : "") + " · ID " + myId + " — your Pyrogram/Kurigram session string:";
  $("envAuthUsers").value = myId;
  $("envAdminIds").value = myId;
  sessionString = gen.pyrogramSession(els.apiId.value.trim(), myId);
  els.sessionOut.value = sessionString;
  els.sessionOut.type = "text";
  els.copySessionBtn.disabled = false;
  unlock("card4"); unlock("card5"); unlock("cardGroups");
  els.loadChatsBtn.disabled = false;
  $("listBotsBtn").disabled = false;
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

/* ---------- chats list (search filter + bot admin/post) ---------- */
let loadedChats = [];
let botInfo = null;

function renderChats(filter) {
  const q = String(filter || "").toLowerCase().trim();
  els.chatList.replaceChildren();
  let count = 0;
  for (const d of loadedChats) {
    if (q && !(d.title.toLowerCase().includes(q) || (d.username || "").toLowerCase().includes(q) || d.id.includes(q))) continue;
    const markedId = d.id;
    const isChannel = d.kind === "channel";
    const isGroup = d.kind === "group";
    const title = d.title;
    const username = d.username || "";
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
      if (botInfo) {
        const adminBtn = document.createElement("button");
        adminBtn.className = "btn ghost small"; adminBtn.type = "button"; adminBtn.textContent = "Bot admin";
        adminBtn.addEventListener("click", () => addBotAsAdmin(d, adminBtn));
        const postBtn = document.createElement("button");
        postBtn.className = "btn ghost small"; postBtn.type = "button"; postBtn.textContent = "Post test";
        postBtn.addEventListener("click", () => postBotTest(d, postBtn));
        row.append(adminBtn, postBtn);
      }
    }
    els.chatList.append(row);
    count++;
  }
  return count;
}

els.loadChatsBtn.addEventListener("click", async () => {
  els.loadChatsBtn.disabled = true;
  setStatus("status5", "Loading your chats…");
  els.chatList.replaceChildren();
  try {
    loadedChats = await gen.listChats(300);
    const shown = renderChats($("chatSearch").value);
    setStatus("status5", loadedChats.length + " chats loaded (" + shown + " shown). 🎉", "ok");
  } catch (e) {
    setStatus("status5", "Could not load chats: " + errText(e), "err");
  } finally {
    els.loadChatsBtn.disabled = false;
  }
});

$("chatSearch").addEventListener("input", (e) => {
  const shown = renderChats(e.target.value);
  if (loadedChats.length) setStatus("status5", shown + " of " + loadedChats.length + " chats shown.");
});

/* ---------- bot: create via BotFather (user session) or paste token ---------- */
async function verifyBotToken(token) {
  const resp = await fetch("https://api.telegram.org/bot" + token + "/getMe");
  const j = await resp.json().catch(() => ({}));
  if (!j.ok || !j.result) throw new Error("Telegram rejected that token (" + (j.description || ("HTTP " + resp.status)) + ").");
  botInfo = { token, id: String(j.result.id), username: j.result.username || "", firstName: j.result.first_name || "" };
  $("envBotToken").value = token;
  buildEnv();
  renderChats($("chatSearch").value);
  setStatus("botStatus", "Bot verified: @" + botInfo.username + " (ID " + botInfo.id + ") — token filled into Step 06. Posting limits: ≤1 msg/sec per chat, ≤20/min in groups.", "ok");
  return botInfo;
}

$("verifyBotBtn").addEventListener("click", async () => {
  const token = $("botTokenIn").value.trim();
  if (!token) { setStatus("botStatus", "Paste a bot token first.", "err"); return; }
  setStatus("botStatus", "Verifying token…");
  try { await verifyBotToken(token); }
  catch (e) { setStatus("botStatus", "Verify failed: " + errText(e), "err"); }
});

$("createBotBtn").addEventListener("click", async () => {
  if (!gen || !sessionString) { setStatus("botStatus", "Log in first (Step 03) — creation uses that account.", "err"); return; }
  const btn = $("createBotBtn");
  btn.disabled = true;
  setStatus("botStatus", "Driving @BotFather as your account (/newbot → name → username)…");
  try {
    const r = await gen.createBotViaBotFather($("botName").value, $("botUsername").value);
    $("botTokenIn").value = r.token;
    await verifyBotToken(r.token);
  } catch (e) {
    setStatus("botStatus", "Bot creation failed: " + errText(e), "err");
  } finally {
    btn.disabled = false;
  }
});

async function addBotAsAdmin(chat, btn) {
  if (!gen || !botInfo) return;
  btn.disabled = true;
  setStatus("botStatus", "Adding @" + botInfo.username + " to " + chat.title + " and promoting to admin…");
  try {
    const r = await gen.addBotAsAdmin({ id: chat.id, username: chat.username }, botInfo);
    setStatus("botStatus", "@" + (r.botUsername || botInfo.username) + " is now admin in " + (r.chatTitle || chat.title) + ".", "ok");
  } catch (e) {
    setStatus("botStatus", "Add-admin failed: " + errText(e), "err");
  } finally {
    btn.disabled = false;
  }
}

async function postBotTest(chat, btn) {
  if (!botInfo) return;
  btn.disabled = true;
  setStatus("botStatus", "Posting test message as @" + botInfo.username + " to " + chat.title + "…");
  try {
    const resp = await fetch("https://api.telegram.org/bot" + botInfo.token + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat.id, text: "Aruvi bot test — @" + botInfo.username + " posting here." }),
    });
    const j = await resp.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.description || ("HTTP " + resp.status));
    setStatus("botStatus", "Test message posted to " + chat.title + ".", "ok");
  } catch (e) {
    setStatus("botStatus", "Post failed: " + errText(e), "err");
  } finally {
    btn.disabled = false;
  }
}

/* ---------- list all my bots: pick Main + Helpers, fetch tokens ---------- */
let myBots = [];

function renderMyBots() {
  const list = $("myBotsList");
  list.replaceChildren();
  myBots.forEach((uname, idx) => {
    const row = document.createElement("div"); row.className = "chat-row";
    const main = document.createElement("div"); main.className = "chat-main";
    const t = document.createElement("div"); t.className = "chat-title"; t.textContent = uname;
    main.append(t);
    const radio = document.createElement("input");
    radio.type = "radio"; radio.name = "mainBot"; radio.value = uname;
    if (idx === 0) radio.checked = true;
    const radioLbl = document.createElement("label");
    radioLbl.append(radio, document.createTextNode(" Main"));
    const check = document.createElement("input");
    check.type = "checkbox"; check.className = "helperBotCheck"; check.value = uname; check.checked = true;
    const checkLbl = document.createElement("label");
    checkLbl.append(check, document.createTextNode(" Helper"));
    row.append(main, radioLbl, checkLbl);
    list.append(row);
  });
  $("fetchTokensBtn").disabled = !myBots.length;
}

$("listBotsBtn").addEventListener("click", async () => {
  if (!gen || !sessionString) { setStatus("listBotsStatus", "Log in first (Step 03).", "err"); return; }
  const btn = $("listBotsBtn");
  btn.disabled = true;
  const t0 = Date.now();
  setStatus("listBotsStatus", "Asking BotFather for your bot list…");
  try {
    myBots = await gen.listMyBots();
    renderMyBots();
    setStatus("listBotsStatus", myBots.length + " bots found in " + ((Date.now() - t0) / 1000).toFixed(1) + "s. Pick Main + Helpers, then fetch tokens.", "ok");
  } catch (e) {
    setStatus("listBotsStatus", "List failed: " + errText(e), "err");
  } finally {
    btn.disabled = false;
  }
});

async function verifyOneToken(entry) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch("https://api.telegram.org/bot" + entry.token + "/getMe");
      const j = await resp.json().catch(() => ({}));
      if (j.ok && j.result) return { username: entry.username, ok: true, info: j.result };
      if (resp.status === 429 && attempt === 0) {
        const waitMs = Math.min(((j.parameters && j.parameters.retry_after) || 2) * 1000, 8000);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      return { username: entry.username, ok: false, error: j.description || ("HTTP " + resp.status) };
    } catch (e) {
      return { username: entry.username, ok: false, error: String((e && e.message) || e) };
    }
  }
  return { username: entry.username, ok: false, error: "rate limited" };
}

/* Parallel verify with a hard concurrency cap (Bot API: ~30 msg/s global,
   429s beyond that) — fast without tripping limits. */
async function verifyTokensParallel(entries, concurrency, onDone) {
  const results = new Array(entries.length);
  let next = 0, done = 0;
  async function worker() {
    while (next < entries.length) {
      const i = next++;
      results[i] = await verifyOneToken(entries[i]);
      done++;
      if (onDone) onDone(done, entries.length);
    }
  }
  const n = Math.max(1, Math.min(concurrency, entries.length));
  await Promise.all(Array.from({ length: n }, worker));
  return results;
}

$("fetchTokensBtn").addEventListener("click", async () => {
  if (!gen || !sessionString) { setStatus("botStatus", "Log in first (Step 03).", "err"); return; }
  const mainRadio = document.querySelector('input[name="mainBot"]:checked');
  const mainUname = mainRadio ? mainRadio.value.replace(/^@+/, "") : null;
  const helpers = [...document.querySelectorAll(".helperBotCheck:checked")]
    .map((c) => c.value.replace(/^@+/, ""))
    .filter((u) => u !== mainUname);
  const wanted = [...new Set([mainUname, ...helpers].filter(Boolean))];
  if (!wanted.length) { setStatus("botStatus", "Select at least one bot (Main radio).", "err"); return; }
  const btn = $("fetchTokensBtn");
  btn.disabled = true;
  const entries = [];
  const fails = [];
  try {
    // BotFather side is one conversation: sequential, reply-paced (rate limit).
    for (let i = 0; i < wanted.length; i++) {
      setStatus("botStatus", "Fetching token " + (i + 1) + "/" + wanted.length + " (@" + wanted[i] + ") via BotFather…");
      try {
        const token = await gen.extractBotToken(wanted[i]);
        entries.push({ username: wanted[i], token });
      } catch (e) {
        fails.push("@" + wanted[i] + ": " + errText(e));
      }
    }
    if (!entries.length) throw new Error("No tokens fetched — " + fails.join("; "));
    // Bot API verification is parallel-safe: cap 5 concurrent (429 = retry once).
    setStatus("botStatus", "Fetched " + entries.length + " token(s) — verifying in parallel (max 5 at a time)…");
    const results = await verifyTokensParallel(entries, 5, (d, t) => setStatus("botStatus", "Verifying tokens " + d + "/" + t + "…"));
    const byName = {};
    results.forEach((r) => { if (r.ok) byName[r.username.toLowerCase()] = r; });
    let filledMain = false;
    const helperTokens = [];
    for (const e of entries) {
      const r = byName[e.username.toLowerCase()];
      if (!r) { fails.push("@" + e.username + " verify failed"); continue; }
      if (e.username === mainUname) {
        $("envBotToken").value = e.token;
        botInfo = { token: e.token, id: String(r.info.id), username: r.info.username, firstName: r.info.first_name || "" };
        filledMain = true;
      } else {
        helperTokens.push(e.token);
      }
    }
    if (helperTokens.length) {
      const existing = ($("envHelperTokens").value || "").split(",").map((s) => s.trim()).filter(Boolean);
      $("envHelperTokens").value = [...new Set([...existing, ...helperTokens])].join(",");
    }
    if (!filledMain && mainUname && botInfo && botInfo.username.toLowerCase() === mainUname.toLowerCase()) botInfo = null;
    buildEnv();
    renderChats($("chatSearch").value);
    setStatus("botStatus", "Done: main " + (filledMain ? "filled" : "NOT filled") + ", helpers " + helperTokens.length + "/" + helpers.length + " filled" + (fails.length ? ". Issues: " + fails.join("; ").slice(0, 300) : "") + ".", filledMain ? "ok" : "err");
  } catch (e) {
    setStatus("botStatus", "Fetch failed: " + errText(e), "err");
  } finally {
    btn.disabled = false;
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
  if (!gen || !sessionString) {
    setStatus("groupsStatus", "Log in first (Step 03) — joining uses that account.", "err");
    return;
  }
  btn.disabled = true;
  btn.classList.add("loading");
  setStatus("groupsStatus", "Joining @" + g.username + "…");
  try {
    const joined = await gen.joinGroup("@" + g.username);
    if (joined.title) g.title = joined.title;
    g.joined = true;
    setStatus("groupsStatus", "Joined @" + g.username + " — looking for its bot…");
    g.bot = await gen.findBotInChat(g.username);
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
  if (!gen) return;
  for (let i = 0; i < groupState.length; i++) {
    const title = await gen.resolveTitle(groupState[i].username);
    if (title) groupState[i].title = title;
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
