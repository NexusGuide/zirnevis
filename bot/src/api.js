/* HTTP API v1 for the app (docs/bot-api.md) + the optional Telegram webhook, on one node:http server.
   Auth: Authorization: Bearer zfk_… (sha256 in api_keys); CORS for the app's origins; JSON errors {ok:false, error, message}.
   Uploads are resumable: POST creates, PUT appends at Upload-Offset, GET tells the offset, finish posts the file to the
   storage channel and returns the signed t.me/<bot>?start=<code> link (links.js, the format of bot.py and zf-core). */
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const connect = require("./connect");
const links = require("./links");
const { cost, earned, sourceSize } = require("./billing");
const { Panel } = require("./web/panel");

const VERSION = 1;
const { ZLLM } = require("./shared");
const STYLES = Object.keys(ZLLM.STYLES); // faithful, balanced, free
const ORIGINS = [/^https:\/\/nexusguide\.github\.io$/i, /^capacitor:\/\/localhost$/i, /^https?:\/\/localhost(:\d+)?$/i, /^https?:\/\/127\.0\.0\.1(:\d+)?$/i];
const MSG = {
  unauthorized: "کلید API پذیرفته نشد.",
  revoked: "این کلید اتصال باطل شده است؛ از پنل ربات کلید تازه بگیرید.",
  too_large: "حجم فایل بیشتر از حد مجاز است.",
  rate_limited: "درخواست‌ها زیاد است؛ کمی بعد دوباره امتحان کنید.",
  not_found: "پیدا نشد.",
  bad_request: "درخواست درست نیست.",
  offset_mismatch: "جای ادامهٔ آپلود با سرور یکی نیست؛ از offset سرور ادامه دهید.",
  incomplete: "آپلود هنوز کامل نشده.",
  channel_not_allowed: "این کانال در فهرست کانال‌های ذخیرهٔ ربات نیست.",
  no_channel: "کانال ذخیره در ربات تنظیم نشده.",
  telegram: "ارسال به تلگرام انجام نشد.",
  translate_disabled: "ترجمه از راه API در این ربات خاموش است.",
  no_credit: "اعتبار صاحب این کلید کافی نیست.",
  not_ready: "سرویس ترجمه هنوز راه‌اندازی نشده.",
  banned: "صاحب این کلید مسدود است.",
  limit: "به سقف کار صاحب این کلید رسیده‌اید.",
  internal: "خطای داخلی سرور."
};
const STATUS = { unauthorized: 401, revoked: 403, too_large: 413, rate_limited: 429, not_found: 404, bad_request: 400, offset_mismatch: 409, incomplete: 409, channel_not_allowed: 403, no_channel: 503, telegram: 502, translate_disabled: 403, banned: 403, limit: 429, no_credit: 402, not_ready: 503, internal: 500 };

class HttpErr extends Error { constructor(code, extra) { super(code); this.code = code; this.extra = extra; } }

class Api {
  constructor(app) {
    this.app = app; this.cfg = app.cfg; this.store = app.store;
    this.dir = path.join(this.cfg.dataDir, "uploads");
    fs.mkdirSync(this.dir, { recursive: true });
    this.hits = new Map();      // key id → [timestamps] (sliding minute)
    this.chats = new Map();     // channel → {id, title, username}
    this.jobs = new Map();      // api job id → live progress
    this.webhookPath = this.cfg.webhookSecret ? "/tg/" + this.cfg.webhookSecret : "/tg/webhook";
    this.panel = new Panel(app, { secure: !/^http:\/\//i.test(this.cfg.publicUrl || "") });
  }
  get runner() { return this.panel.runner; }
  set runner(r) { this.panel.runner = r; }
  allowedOrigin(o) {
    if (!o) return false;
    return ORIGINS.some((re) => re.test(o)) || this.cfg.corsOrigins.some((x) => x === o || x === "*");
  }
  cors(req, res) {
    const o = req.headers.origin;
    if (this.allowedOrigin(o)) {
      res.setHeader("Access-Control-Allow-Origin", o);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Upload-Offset");
      res.setHeader("Access-Control-Expose-Headers", "Upload-Offset, Retry-After");
      res.setHeader("Access-Control-Max-Age", "86400");
    }
  }
  json(res, status, obj) {
    if (res.headersSent) return;
    const b = Buffer.from(JSON.stringify(obj));
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": b.length, "Cache-Control": "no-store" });
    res.end(b);
  }
  fail(res, code, extra) { this.json(res, STATUS[code] || 400, Object.assign({ ok: false, error: code, message: MSG[code] || MSG.bad_request }, extra || {})); }
  async body(req, limit = 8 * 1024 * 1024) {
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > limit) throw new HttpErr("too_large"); parts.push(c); }
    if (!n) return {};
    try { return JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { throw new HttpErr("bad_request"); }
  }
  auth(req) {
    const m = /^Bearer\s+(zfk_[A-Za-z0-9_-]+)\s*$/i.exec(String(req.headers.authorization || ""));
    if (!m) throw new HttpErr("unauthorized");
    const k = this.store.get("SELECT * FROM api_keys WHERE hash=?", connect.hashKey(m[1]));
    if (!k) throw new HttpErr("unauthorized");
    if (k.revoked) throw new HttpErr("revoked");
    const t = Date.now(), list = (this.hits.get(k.id) || []).filter((x) => t - x < 60000);
    if (list.length >= this.cfg.apiRatePerMin) { this.hits.set(k.id, list); throw new HttpErr("rate_limited", { retry_after: Math.ceil((60000 - (t - list[0])) / 1000) }); }
    list.push(t); this.hits.set(k.id, list);
    if (!k.last_used || nowS() - k.last_used > 60) this.store.run("UPDATE api_keys SET last_used=? WHERE id=?", nowS(), k.id);
    return k;
  }
  channels() { return [...new Set(this.cfg.storageChannels.map(String))]; }
  async chatInfo(ch) {
    if (this.chats.has(ch)) return this.chats.get(ch);
    let info = { id: ch, title: ch, username: "" };
    try { const c = await this.app.tg.call("getChat", { chat_id: ch }); info = { id: String(c.id), title: c.title || c.username || String(c.id), username: c.username || "" }; this.chats.set(ch, info); } catch (e) { this.app.log("getChat", ch, e.message); }
    return info;
  }
  /* a channel named by the request: its numeric id or @username must be one of STORAGE_CHANNELS (or what getChat said they are) */
  async channelOf(want) {
    const list = this.channels();
    if (!list.length) throw new HttpErr("no_channel");
    if (want == null || want === "") return list[0];
    const w = String(want);
    for (const ch of list) { if (ch === w) return ch; const i = await this.chatInfo(ch); if (i.id === w || (i.username && "@" + i.username === w)) return ch; }
    throw new HttpErr("channel_not_allowed");
  }
  linkExp(days) {
    const d = days != null ? Number(days) : Number(this.app.settings.get("link_ttl_days")) || 0;
    return d > 0 ? Math.floor(Date.now() / 1000 + d * 86400) : 0;
  }

  async handle(req, res) {
    const url = new URL(req.url, "http://x"), p = url.pathname.replace(/\/+$/, "") || "/";
    /* the panel's JSON routes: same origin only (no CORS), a panel session and its CSRF token in X-CSRF */
    if (p === "/api/admin" || p.startsWith("/api/admin/")) return this.panel.adminApi(req, res, url);
    this.cors(req, res);
    if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
    if (p === "/healthz") return this.json(res, 200, { ok: true });
    if (p === this.webhookPath && req.method === "POST") return this.webhook(req, res);
    if (p === "/admin" || p.startsWith("/admin/")) return this.panel.handle(req, res, url);
    if (p === "/" && req.method === "GET") { res.writeHead(302, { Location: "/admin" }); return res.end(); }
    if (!p.startsWith("/api/v1/")) return this.fail(res, "not_found");
    try {
      const key = this.auth(req);
      const seg = p.slice("/api/v1/".length).split("/");
      if (req.method === "GET" && p === "/api/v1/info") return this.json(res, 200, await this.info(key));
      if (seg[0] === "uploads") {
        if (req.method === "POST" && seg.length === 1) return this.json(res, 200, await this.createUpload(key, await this.body(req, 512 * 1024)));
        const up = this.store.get("SELECT * FROM uploads WHERE id=? AND key_id=?", seg[1] || "", key.id);
        if (!up) throw new HttpErr("not_found");
        if (req.method === "GET" && seg.length === 2) return this.json(res, 200, { ok: true, offset: up.offset, size: up.size });
        if (req.method === "PUT" && seg.length === 2) return this.json(res, 200, await this.putChunk(up, req));
        if (req.method === "POST" && seg[2] === "finish") return this.json(res, 200, await this.finish(up, key));
      }
      if (req.method === "POST" && p === "/api/v1/links") return this.json(res, 200, await this.makeLink(await this.body(req, 64 * 1024)));
      if (req.method === "POST" && p === "/api/v1/translate") return this.json(res, 200, await this.translate(key, await this.body(req)));
      if (req.method === "GET" && seg[0] === "jobs" && seg[1]) return this.json(res, 200, this.jobStatus(key, seg[1]));
      throw new HttpErr("not_found");
    } catch (e) {
      if (e instanceof HttpErr) {
        if (e.extra && e.extra.retry_after) res.setHeader("Retry-After", String(e.extra.retry_after));
        return this.fail(res, e.code, e.extra);
      }
      this.app.log("api", req.method, p, "error:", e && (e.stack || e.message));
      return this.fail(res, "internal");
    }
  }
  async info(key) {
    const me = this.app.me || {};
    const chans = [];
    for (const ch of this.channels()) { const i = await this.chatInfo(ch); chans.push({ id: i.id, title: i.title }); }
    return {
      ok: true, version: VERSION, bot: { id: me.id, username: me.username },
      channels: chans, default_channel: chans.length ? chans[0].id : null,
      link_ttl_days: Number(this.app.settings.get("link_ttl_days")) || 0, max_upload_mb: this.cfg.maxUploadMb,
      models: this.app.engine.models(key && key.owner_id).map((m) => ({ id: m.id, title: m.title || m.id, description: m.description || "", model: m.model, mult: m.mult || 1 })),
      features: { upload: true, links: true, translate: !!this.app.settings.get("api_translate") && this.app.engine.ready() }
    };
  }
  async createUpload(key, b) {
    const name = String(b.name || "").trim().slice(0, 200), size = Number(b.size), kind = String(b.kind || "document");
    if (!name || !Number.isFinite(size) || size <= 0 || !["video", "subtitle", "document"].includes(kind)) throw new HttpErr("bad_request");
    if (size > this.cfg.maxUploadMb * 1024 * 1024) throw new HttpErr("too_large", { max_upload_mb: this.cfg.maxUploadMb });
    const channel = await this.channelOf(b.channel);
    const id = "u" + crypto.randomBytes(9).toString("base64url"), file = path.join(this.dir, id + ".part");
    fs.writeFileSync(file, "");
    let thumb = null;
    if (b.thumb) {
      const m = /^(?:data:image\/(?:jpeg|jpg|png);base64,)?([A-Za-z0-9+/=_-]+)$/.exec(String(b.thumb));
      const buf = m ? Buffer.from(m[1], "base64") : null;
      if (buf && buf.length > 0 && buf.length <= 200 * 1024) { thumb = path.join(this.dir, id + ".thumb.jpg"); fs.writeFileSync(thumb, buf); }
    }
    this.store.run("INSERT INTO uploads(id,key_id,name,size,mime,kind,caption,channel,offset,path,thumb,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,0,?,?,?,?)",
      id, key.id, name, size, String(b.mime || "application/octet-stream").slice(0, 100), kind, b.caption != null ? String(b.caption).slice(0, 1024) : null, channel, file, thumb, nowS(), nowS());
    return { ok: true, id, chunk_size: this.cfg.chunkMb * 1024 * 1024 };
  }
  async putChunk(up, req) {
    if (up.status !== "open") throw new HttpErr("bad_request");
    const off = Number(req.headers["upload-offset"]);
    if (!Number.isInteger(off) || off !== up.offset) { req.resume(); throw new HttpErr("offset_mismatch", { offset: up.offset }); }
    const fd = fs.openSync(up.path, "r+");
    let pos = off;
    try {
      for await (const c of req) {
        if (pos + c.length > up.size) throw new HttpErr("too_large", { offset: up.offset });
        fs.writeSync(fd, c, 0, c.length, pos);
        pos += c.length;
      }
    } finally {
      fs.closeSync(fd);
      /* a dropped connection keeps what arrived: the client asks GET for the offset and goes on from there */
      if (pos > off) { fs.truncateSync(up.path, pos); this.store.run("UPDATE uploads SET offset=?, updated_at=? WHERE id=?", pos, nowS(), up.id); }
    }
    return { ok: true, offset: pos };
  }
  async finish(up, key) {
    if (up.status === "done" && up.result) return JSON.parse(up.result);
    if (up.offset !== up.size) throw new HttpErr("incomplete", { offset: up.offset, size: up.size });
    const tg = this.app.tg, method = up.kind === "video" ? "sendVideo" : "sendDocument", field = up.kind === "video" ? "video" : "document";
    const params = { chat_id: up.channel, caption: up.caption || undefined };
    if (up.kind === "video") params.supports_streaming = true;
    const files = { [field]: { path: up.path, name: up.name, type: up.mime } };
    if (up.thumb) files.thumbnail = { path: up.thumb, name: "thumb.jpg", type: "image/jpeg" };
    let msg;
    try { msg = await tg.upload(method, params, files); }
    catch (e) { this.app.log("upload to channel failed:", e.message); throw new HttpErr("telegram", { detail: String(e.desc || e.message).slice(0, 200) }); }
    const chatId = String(msg.chat.id), info = await this.chatInfo(up.channel);
    const code = links.makeCode(this.cfg.linkSecret, chatId, [msg.message_id], this.linkExp());
    const out = { ok: true, chat_id: chatId, message_id: msg.message_id, link: links.botLink(this.app.username, code) };
    const pu = links.postUrl(chatId, msg.message_id, info.username);
    if (pu) out.post_url = pu;
    this.store.run("UPDATE uploads SET status='done', result=?, updated_at=? WHERE id=?", JSON.stringify(out), nowS(), up.id);
    this.store.run("INSERT OR IGNORE INTO files(chat_id,msg_id,name,kind,size,key_id,created_at) VALUES(?,?,?,?,?,?,?)", chatId, msg.message_id, up.name, up.kind, up.size, key.id, nowS());
    for (const f of [up.path, up.thumb]) if (f) { try { fs.unlinkSync(f); } catch { /* gone */ } }
    return out;
  }
  async makeLink(b) {
    const ids = Array.isArray(b.message_ids) ? b.message_ids.map(Number) : [];
    if (b.chat_id == null || !ids.length || ids.length > 10 || ids.some((x) => !Number.isInteger(x) || x <= 0)) throw new HttpErr("bad_request");
    const ch = await this.channelOf(b.chat_id), info = await this.chatInfo(ch);
    const chatId = /^-?\d+$/.test(String(b.chat_id)) ? String(b.chat_id) : info.id;
    if (!/^-?\d+$/.test(chatId)) throw new HttpErr("bad_request");
    let code;
    try { code = links.makeCode(this.cfg.linkSecret, chatId, ids, this.linkExp(b.days)); } catch { throw new HttpErr("bad_request", { detail: "too many messages for one link" }); }
    return { ok: true, link: links.botLink(this.app.username, code) };
  }
  async translate(key, b) {
    const app = this.app;
    if (!app.settings.get("api_translate")) throw new HttpErr("translate_disabled");
    const segs = Array.isArray(b.segments) ? b.segments : null;
    if (!segs || !segs.length || segs.length > Number(app.settings.get("max_lines"))) throw new HttpErr("bad_request");
    const st = b.settings || {}, o = this.trOptions(st, key.owner_id);
    if (!app.engine.ready(o.model)) throw new HttpErr("not_ready");
    const cues = segs.map((x) => ({ id: x.id, start: Number(x.start) || 0, end: Number(x.end) || 0, original: String(x.text || "") }));
    const sz = sourceSize(cues), m = app.engine.model(o.model), price = cost(app.settings, sz.lines, sz.chars, m ? m.mult : 1);
    let seriesId = 0;
    if (st.series) { const r = this.store.get("SELECT id FROM series WHERE user_id=? AND lower(name)=lower(?)", key.owner_id, String(st.series)); if (r) seriesId = r.id; }
    const id = "a" + crypto.randomBytes(8).toString("hex");
    if (!this.store.user(key.owner_id)) this.store.touchUser({ id: key.owner_id });
    /* phase 4A: a blocked owner runs nothing; the owner's per-user limits (daily jobs, jobs at once) apply here too */
    if (this.store.user(key.owner_id).banned && !app.isAdmin(key.owner_id)) throw new HttpErr("banned");
    if (app.users.limitDeny(key.owner_id, app.planconf.resolve(key.owner_id), 1)) throw new HttpErr("limit");
    try {
      this.store.tx(() => {
        this.store.addCredits(key.owner_id, -price, "api", id);
        this.store.run("INSERT INTO jobs(id,user_id,source,key_id,name,status,lines,chars,cost,model,provider,opts,created_at) VALUES(?,?,'api',?,?,'queued',?,?,?,?,?,?,?)",
          id, key.owner_id, key.id, "api", sz.lines, sz.chars, price, m.model, m.provider, JSON.stringify(st), nowS());
      });
    } catch (e) { if (e.code === "NO_CREDIT") throw new HttpErr("no_credit", { cost: price, balance: e.balance }); throw e; }
    const live = { status: "queued", progress: 0 };
    this.jobs.set(id, live);
    const s = this.store;
    app.track((async () => {
      s.run("UPDATE jobs SET status='running' WHERE id=?", id);
      live.status = "running";
      try {
        const g = Array.isArray(st.glossary) ? st.glossary : typeof st.glossary === "string" ? st.glossary.split("\n") : [];
        const r = await app.engine.translate(cues, Object.assign({}, o, { seriesId, userId: key.owner_id, glossary: g, normalize: st.normalize !== false }), (d, n) => { live.progress = n ? d / n : 1; });
        const keep = earned(price, sz.lines, r.translated), back = price - keep;
        const result = cues.map((c, i) => ({ id: c.id, fa: r.out[i] || "" }));
        s.tx(() => {
          s.run("UPDATE jobs SET status='done', done=lines, translated=?, tokens_in=?, tokens_out=?, usd=?, result=?, refunded=?, finished_at=? WHERE id=?", r.translated, r.usage.in, r.usage.out, r.usd, JSON.stringify(result), back, nowS(), id);
          if (back > 0) s.addCredits(key.owner_id, back, "refund_partial", id);
        });
        live.status = "done"; live.progress = 1;
      } catch (e) {
        const u = e.usage || { in: 0, out: 0 };
        s.tx(() => {
          s.run("UPDATE jobs SET status='failed', error=?, tokens_in=?, tokens_out=?, usd=?, refunded=cost, finished_at=? WHERE id=?", String(e.fa || e.message).slice(0, 300), u.in, u.out, e.usd || 0, nowS(), id);
          s.addCredits(key.owner_id, price, "refund_failed", id, true);
        });
        live.status = "failed"; live.error = String(e.fa || e.message || e).slice(0, 300);
      }
    })());
    return { ok: true, job: id, cost: price };
  }
  /* the app's settings → engine options. model: a catalog id, or the provider model name of a catalog entry (the app sends
     its own model name); anything else → the default model. tone and style: known ids only; context ≤ 1500 characters. */
  trOptions(st, ownerId) {
    const app = this.app, all = app.engine.models(ownerId), want = String(st.model || "").trim();
    const hit = want ? all.find((x) => x.id === want) || all.find((x) => x.model === want) : null;
    const o = { model: hit ? hit.id : undefined };
    if (typeof st.tone === "string" && ZLLM.TONES[st.tone]) o.tone = st.tone;
    if (STYLES.includes(st.style)) o.style = st.style;
    if (st.context != null && String(st.context).trim()) o.context = String(st.context).trim().slice(0, 1500);
    if (st.profanity === "soften") o.profanity = "soften";
    return o;
  }
  jobStatus(key, id) {
    const j = this.store.get("SELECT * FROM jobs WHERE id=? AND key_id=? AND source='api'", id, key.id);
    if (!j) throw new HttpErr("not_found");
    const live = this.jobs.get(id);
    const out = { ok: true, status: j.status, progress: j.status === "done" ? 1 : live ? live.progress : j.lines ? j.done / j.lines : 0, cost: j.cost - j.refunded };
    if (j.status === "done" && j.result) out.segments = JSON.parse(j.result);
    if (j.status === "failed") out.message = j.error || "";
    return out;
  }
  async webhook(req, res) {
    if (this.cfg.webhookSecret && req.headers["x-telegram-bot-api-secret-token"] !== this.cfg.webhookSecret) { res.writeHead(401); return res.end(); }
    let u;
    try { u = await this.body(req, 1024 * 1024); } catch { res.writeHead(400); return res.end(); }
    res.writeHead(200); res.end();
    this.app.handleUpdate(u);
  }
  /* stale half-done uploads (UPLOAD_TTL 48 h) */
  sweep(ttlHours = 48) {
    const old = this.store.all("SELECT id,path,thumb FROM uploads WHERE status='open' AND updated_at<?", nowS() - ttlHours * 3600);
    for (const u of old) { for (const f of [u.path, u.thumb]) if (f) { try { fs.unlinkSync(f); } catch { /* gone */ } } this.store.run("UPDATE uploads SET status='expired' WHERE id=?", u.id); }
    return old.length;
  }
  listen(port, host) {
    this.server = http.createServer((req, res) => { this.handle(req, res).catch((e) => { this.app.log("http", e && e.message); this.fail(res, "internal"); }); });
    this.server.requestTimeout = 0; // 2000 MB chunks over slow links
    return new Promise((r) => this.server.listen(port, host, () => r(this.server.address())));
  }
  close() { return new Promise((r) => (this.server ? this.server.close(() => r()) : r())); }
}
function nowS() { return Math.floor(Date.now() / 1000); }

module.exports = { Api, HttpErr, MSG };
