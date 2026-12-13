// Session generation + conversion + chat joining for the Telegram Tools
// page. Login flow adapted from gabrielmaialva33/ssg (MIT, "SSG" class in
// src/ssg.ts: plain-string phone number to client.start(), setDC with the
// canonical DC address before session.save(), destroy on error).
// Session-string conversion uses the vendored pageton/telegram-tools
// engine in ./formats (gramjs/telethon/pyrogram codecs) — see NOTICE.md.
// Chat join/list use the canonical GramJS calls
// (channels.JoinChannel / messages.ImportChatInvite / getDialogs).
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";
import { Api } from "telegram/tl";
import * as gramjsFmt from "./formats/gramjs";
import * as telethonFmt from "./formats/telethon";
import * as pyrogramFmt from "./formats/pyrogram";

const DC_IP = {
  1: "149.154.175.53",
  2: "149.154.167.51",
  3: "149.154.175.100",
  4: "149.154.167.91",
  5: "91.108.56.130",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function markedId(rawId, kind) {
  const digits = String(rawId ?? "").replace(/^-100/, "").replace(/^-/, "");
  if (!digits) return "";
  if (kind === "channel") return "-100" + digits;
  if (kind === "group") return "-" + digits;
  return digits;
}

export class SessionGen {
  constructor(apiId, apiHash, phone) {
    this.phone = phone;
    this.client = new TelegramClient(new StringSession(), Number(apiId), apiHash, {
      connectionRetries: 5,
      deviceModel: "Web Browser",
      systemVersion: "1.0",
    });
    this._me = null;
  }

  // SSG.start(): phoneNumber as a plain string; code/password are deferred
  // promises resolved by the page UI; error handler returns true to cancel.
  async start(handlers) {
    return this.client.start({
      phoneNumber: this.phone,
      phoneCode: handlers.code,
      password: handlers.password,
      onError: handlers.error,
    });
  }

  async me() {
    if (!this._me) this._me = await this.client.getMe();
    return this._me;
  }

  // SSG.stringSession getter: point the session at the canonical DC
  // address for its dcId before saving, so the exported string matches
  // what Telethon/other clients expect.
  gramjsSession() {
    const s = this.client.session;
    const ip = DC_IP[s.dcId];
    if (ip) s.setDC(s.dcId, ip, s.port);
    return s.save();
  }

  sessionData() {
    return gramjsFmt.decode(this.gramjsSession());
  }

  telethonSession() {
    return telethonFmt.encode(telethonFmt.fillDefaults(this.sessionData()));
  }

  pyrogramSession(apiId, userId) {
    const data = { ...this.sessionData(), userId: Number(userId) || 0 };
    return pyrogramFmt.encode(data, Number(apiId) || 0);
  }

  async listChats(limit = 300) {
    const dialogs = await this.client.getDialogs({ limit });
    const out = [];
    for (const d of dialogs) {
      const ent = d.entity || {};
      const isChannel = !!d.isChannel || ent.className === "Channel";
      const isGroup = !!d.isGroup || ent.className === "Chat";
      const kind = isChannel ? "channel" : isGroup ? "group" : "user";
      const id = markedId(d.id ?? ent.id ?? "", kind);
      if (!id) continue;
      out.push({
        id,
        kind,
        title: d.title || ent.title || "Unnamed",
        username: ent.username || d.username || "",
      });
    }
    return out;
  }

  async joinGroup(target) {
    const t = String(target || "").trim();
    const inviteMatch =
      t.match(/(?:^|\/)(?:\+|joinchat\/)([\w-]+)/) ||
      (/^\+?[\w-]{8,}$/.test(t) ? [null, t.replace(/^\+/, "")] : null);
    if (inviteMatch) {
      const upd = await this.client.invoke(new Api.messages.ImportChatInvite({ hash: inviteMatch[1] }));
      const chat = (upd && upd.chats && upd.chats[0]) || {};
      const kind = chat.className === "Channel" ? "channel" : "group";
      return { title: chat.title || "", username: chat.username || "", id: markedId(chat.id || "", kind) };
    }
    const username = t
      .replace(/^@+/, "")
      .replace(/^https?:\/\/(t\.me|telegram\.me)\//i, "")
      .replace(/\/.*$/, "");
    const ent = await this.client.getEntity("@" + username);
    try {
      await this.client.invoke(new Api.channels.JoinChannel({ channel: ent }));
    } catch (e) {
      const m = (e && e.errorMessage) || "";
      if (!/ALREADY|PARTICIPANT/.test(m)) throw e;
    }
    const kind = ent.className === "Channel" ? "channel" : "group";
    return { title: ent.title || "", username: ent.username || username, id: markedId(ent.id || "", kind) };
  }

  async findBotInChat(username) {
    try {
      const ent = await this.client.getEntity("@" + username);
      const msgs = await this.client.getMessages(ent, { limit: 50 });
      for (const m of msgs || []) {
        const s = m.sender;
        if (s && s.bot && s.username) return s.username;
      }
    } catch (e) { /* recent-history scan is best-effort */ }
    return "";
  }

  async resolveTitle(username) {
    try {
      const ent = await this.client.getEntity("@" + username);
      return ent.title || "";
    } catch (e) {
      return "";
    }
  }

  async _waitBotFatherReply(ent, afterId, timeoutMs = 60000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const msgs = await this.client.getMessages(ent, { limit: 5 });
      const fresh = (msgs || []).filter((m) => m.id > afterId).sort((a, b) => a.id - b.id);
      if (fresh.length) return fresh[fresh.length - 1];
      await sleep(700);
    }
    throw new Error("BotFather did not reply within 60s — check the @BotFather chat in your Telegram app.");
  }

  _flatButtons(msg) {
    const rows = (msg && msg.replyMarkup && msg.replyMarkup.rows) || [];
    const out = [];
    for (const row of rows) for (const b of row.buttons || []) out.push(b.text || "");
    return out;
  }

  async _waitNewBotFatherMsg(ent, afterId, timeoutMs = 30000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const msgs = await this.client.getMessages(ent, { limit: 5 });
      const fresh = (msgs || []).filter((m) => m.id > afterId && !m.outgoing).sort((a, b) => a.id - b.id);
      if (fresh.length) return fresh[fresh.length - 1];
      await sleep(700);
    }
    return null;
  }

  async _waitButtonsChange(ent, msgId, before, timeoutMs = 30000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const msgs = await this.client.getMessages(ent, { limit: 5 });
      const cur = (msgs || []).find((m) => m.id === msgId);
      if (cur && JSON.stringify(this._flatButtons(cur)) !== JSON.stringify(before)) return cur;
      await sleep(700);
    }
    return null;
  }

  // List every bot this account owns via BotFather /mybots (paginated
  // inline list). Returns @usernames in BotFather order. Navigation is
  // sequential (one BotFather conversation), polled at 700ms.
  async listMyBots() {
    const bf = await this.client.getEntity("BotFather");
    this._bfEnt = bf;
    const sent = await this.client.sendMessage(bf, { message: "/mybots" });
    let reply = await this._waitNewBotFatherMsg(bf, sent.id);
    if (!reply) throw new Error("BotFather did not reply to /mybots (rate limit?) — wait a minute and retry.");
    const seen = [];
    const seenSet = new Set();
    for (let page = 0; page < 10; page++) {
      const texts = this._flatButtons(reply);
      let added = false;
      for (const t of texts) {
        if (t.startsWith("@") && !seenSet.has(t)) { seenSet.add(t); seen.push(t); added = true; }
      }
      const nextIdx = texts.findIndex((t) => t.includes("»"));
      if (nextIdx < 0) break;
      if (!added && page > 0) break;
      await reply.click({ i: nextIdx });
      const changed = await this._waitButtonsChange(bf, reply.id, texts);
      if (!changed) break;
      reply = changed;
    }
    return seen;
  }

  // Fetch one bot's API token: /mybots -> paginate to the bot -> open its
  // page -> click API Token -> capture the token from the callback
  // answer, an edited bot-page message, or BotFather's reply message.
  async extractBotToken(username) {
    const uname = String(username || "").trim().replace(/^@+/, "");
    const target = "@" + uname;
    const bf = this._bfEnt || (await this.client.getEntity("BotFather"));
    this._bfEnt = bf;
    const sent = await this.client.sendMessage(bf, { message: "/mybots" });
    let reply = await this._waitNewBotFatherMsg(bf, sent.id);
    if (!reply) throw new Error("BotFather did not reply to /mybots (rate limit?) — wait a minute and retry.");
    let found = false;
    for (let p = 0; p < 6; p++) {
      const texts = this._flatButtons(reply);
      if (texts.includes(target)) { found = true; break; }
      const nxt = texts.findIndex((t) => t.includes("»"));
      if (nxt < 0) break;
      await reply.click({ i: nxt });
      const changed = await this._waitButtonsChange(bf, reply.id, texts);
      if (!changed) throw new Error("BotFather page turn timeout for " + target);
      reply = changed;
    }
    if (!found) throw new Error("Bot " + target + " not found in BotFather list");
    const idx = this._flatButtons(reply).indexOf(target);
    await sleep(1000);
    await reply.click({ i: idx });
    const botpage = await this._waitButtonsChange(bf, reply.id, this._flatButtons(reply));
    if (!botpage) throw new Error("BotFather bot page timeout for " + target);
    const btexts = this._flatButtons(botpage);
    const tokIdx = btexts.findIndex((t) => t.toLowerCase().includes("token"));
    if (tokIdx < 0) throw new Error("No API Token button for " + target + ": " + btexts.join("|").slice(0, 160));
    await sleep(1000);
    const ans = await botpage.click({ i: tokIdx });
    const ansText = (ans && ans.message) || "";
    const re = /(\d{6,}):([A-Za-z0-9_-]{30,})/;
    let m = ansText.match(re);
    if (m) return m[0];
    const deadline = Date.now() + 40000;
    while (Date.now() < deadline) {
      await sleep(700);
      const msgs = await this.client.getMessages(bf, { limit: 5 });
      for (const msg of msgs || []) {
        if (msg.outgoing) continue;
        const mm = (msg.message || msg.text || "").match(re);
        if (mm && (msg.id === botpage.id || msg.id > botpage.id)) return mm[0];
      }
    }
    throw new Error("Token reply timeout for " + target + " (BotFather may be rate-limiting; wait and retry)");
  }

  // Create a bot by driving @BotFather with this logged-in user session,
  // exactly like a human would: /newbot -> display name -> username ->
  // BotFather replies with the token. Returns {token, botId, botUsername}.
  async createBotViaBotFather(displayName, username) {
    const name = String(displayName || "").trim();
    const uname = String(username || "").trim().replace(/^@+/, "");
    if (!name) throw new Error("Enter a bot display name.");
    if (!/^[A-Za-z0-9_]{5,32}$/.test(uname)) {
      throw new Error("Bot username must be 5-32 characters: letters, digits, underscore (ending in 'bot' is recommended).");
    }
    const bf = await this.client.getEntity("BotFather");
    const lastId = async () => {
      const ms = await this.client.getMessages(bf, { limit: 1 });
      return ms && ms[0] ? ms[0].id : 0;
    };
    let after = await lastId();
    await this.client.sendMessage(bf, { message: "/newbot" });
    await this._waitBotFatherReply(bf, after); // name prompt (any reply)
    after = await lastId();
    await this.client.sendMessage(bf, { message: name });
    const r2 = await this._waitBotFatherReply(bf, after);
    const t2 = r2.message || r2.text || "";
    if (/already|invalid|sorry|error/i.test(t2) && !/username/i.test(t2)) {
      throw new Error("BotFather rejected that step: " + t2.slice(0, 200));
    }
    await this.client.sendMessage(bf, { message: uname });
    const r3 = await this._waitBotFatherReply(bf, r2.id);
    const t3 = r3.message || r3.text || "";
    const m = t3.match(/(\d{6,}):([A-Za-z0-9_-]{30,})/);
    if (!m) throw new Error("BotFather did not return a token. Its reply: " + t3.slice(0, 240));
    const um = t3.match(/t\.me\/([A-Za-z0-9_]{5,})/);
    return { token: m[0], botId: m[1], botUsername: um ? um[1] : uname };
  }

  async _resolveChatEntity(target) {
    const idStr = typeof target === "string" ? target : target.id;
    const uname = typeof target === "string" ? "" : target.username || "";
    if (idStr) {
      try { return await this.client.getEntity(BigInt(idStr)); } catch (e) { /* fall through */ }
    }
    if (uname) return await this.client.getEntity("@" + String(uname).replace(/^@+/, ""));
    return await this.client.getEntity(BigInt(idStr));
  }

  async _resolveBotEntity(bot) {
    if (bot && bot.username) {
      try {
        const r = await this.client.invoke(
          new Api.contacts.ResolveUsername({ username: String(bot.username).replace(/^@+/, "") })
        );
        if (r && r.users && r.users[0]) return r.users[0];
      } catch (e) { /* fall through to id lookup */ }
    }
    return await this.client.getEntity(BigInt(bot.id));
  }

  // Invite the bot into the target chat and promote it to admin with
  // posting rights, using this logged-in user account. Channels and
  // supergroups use channels.InviteToChannel + channels.EditAdmin;
  // basic groups use messages.AddChatUser + messages.EditChatAdmin.
  async addBotAsAdmin(target, bot) {
    if (!bot || !bot.id) throw new Error("Verify a bot token first (Step 05 bot panel).");
    const chatEnt = await this._resolveChatEntity(target);
    const botEnt = await this._resolveBotEntity(bot);
    const already = (e) => /ALREADY|PARTICIPANT/.test((e && e.errorMessage) || "");
    if (chatEnt.className === "Channel") {
      try {
        await this.client.invoke(new Api.channels.InviteToChannel({ channel: chatEnt, users: [botEnt] }));
      } catch (e) { if (!already(e)) throw e; }
      await this.client.invoke(new Api.channels.EditAdmin({
        channel: chatEnt,
        userId: botEnt,
        adminRights: new Api.ChatAdminRights({
          changeInfo: true,
          postMessages: true,
          editMessages: true,
          deleteMessages: true,
          inviteUsers: true,
          pinMessages: true,
        }),
        rank: "",
      }));
    } else {
      const marked = typeof target === "string" ? target : target.id;
      const bare = BigInt(String(marked).replace(/^-100/, "").replace(/^-/, ""));
      try {
        await this.client.invoke(new Api.messages.AddChatUser({ chatId: bare, userId: botEnt, fwdLimit: 50 }));
      } catch (e) { if (!already(e)) throw e; }
      await this.client.invoke(new Api.messages.EditChatAdmin({ chatId: bare, userId: botEnt, isAdmin: true }));
    }
    return { chatTitle: chatEnt.title || "", botUsername: botEnt.username || bot.username || "" };
  }

  async destroy() {
    try { return await this.client.destroy(); } catch (e) { return undefined; }
  }
}

// Convert an existing GramJS/Telethon/Pyrogram session string to the
// Pyrogram format Aruvi's backend expects (271-byte Kurigram/Pyrogram
// string session). Detection mirrors pageton/telegram-tools' converter:
// "1"-prefixed strings are GramJS/Telethon, everything else is tried as
// Pyrogram (decode validates the length).
export function convertSessionString(input, opts = {}) {
  const s = String(input || "").trim();
  if (!s) throw new Error("Paste a session string first.");
  if (!s.startsWith("1")) {
    const data = pyrogramFmt.decode(s);
    const apiId = opts.apiId != null ? Number(opts.apiId) : data.apiId;
    return { str: pyrogramFmt.encode(data, apiId), fmt: "pyrogram", dcId: data.dcId };
  }
  // pageton's detector routes by decoded shape: a 351-char base64 body is
  // Telethon (263-byte IPv4 payload, url-safe base64 — the gramjs decoder's
  // plain atob would choke on '-'/'_'), everything else '1'-prefixed is
  // GramJS.
  const isTelethon = s.slice(1).length === 351;
  const decoded = isTelethon ? telethonFmt.decode(s) : gramjsFmt.decode(s);
  const data = telethonFmt.fillDefaults(decoded);
  const withUser = { ...data, userId: opts.userId != null ? Number(opts.userId) : data.userId };
  const apiId = opts.apiId != null ? Number(opts.apiId) : undefined;
  const fmt = isTelethon ? "telethon" : "gramjs";
  return { str: pyrogramFmt.encode(withUser, apiId), fmt, dcId: data.dcId };
}
