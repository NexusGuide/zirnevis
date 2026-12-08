/* زیرنویس فارسی — «ارسال به تلگرام»: subtitle and/or video of the current project to the user's own channel through their own bot.
   Settings page #/telegram (token, chat, Bot API server, caption template, auto-send) and the «ارسال به تلگرام» card in «خروجی».
   The token lives only in localStorage "zf-tg" on this device (not in zf-x6, so backups and Gist/Drive sync never carry it)
   and is only ever sent to the Bot API server the user entered (plus api.telegram.org for the one-time logOut button).
   Uploads go through XMLHttpRequest + FormData so there is a real progress bar and a cancel button. A watchdog (ZFN.stallWatch)
   aborts an upload that made no progress for 75 s, or got no answer long after its last byte, and it is tried again.
   On a self-hosted server with the «zfup» upload relay (server/telegram-bot-api, service upload-relay), a big file goes up in
   chunks that resume after a dropped link or an app restart, then the relay hands it to the local Bot API by path.
   Every send is kept in the send queue (IndexedDB «zf-tg» › outbox) until it is through, so an unfinished one survives a
   restart; it waits while the network is down and goes on by itself when it is back. On Android the foreground service
   is held while a send runs (screen off, app in the background).
   Cloud Bot API (api.telegram.org): 50 MB per file; a self-hosted telegram-bot-api in --local mode: up to 2000 MB.
   «اتصال به ربات» (connected mode, zf-botapi.js): the owner's bot hands out one connection code (or Base URL + API key);
   then there is no bot token on this device at all: /api/v1/info gives the bot, its channels and limits, a send is a
   resumable chunked upload to the bot's server (its place is kept in the send-queue record, so it goes on after a dropped
   VPN, a retry or a restart) and the deep link comes from the server. The API key is kept like the token (Keystore vault
   on Android). The manual mode above stays under «تنظیمات پیشرفته» and is used only while no bot is connected. */
(function () {
  "use strict";
  var H = window.ZTG_HOST;
  if (!H) return;
  var doc = document;
  function $(id) { return doc.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  var fa = H.toFa;

  var CLOUD = "https://api.telegram.org";
  var MB = 1048576, LIMIT_CLOUD = 50 * MB, LIMIT_LOCAL = 2000 * MB, CAP_MAX = 1024;
  var DEF = { token: "", chat: "", server: CLOUD, tpl: "{series} {episode}\n{title}\nزیرنویس {lang}", auto: false, autoQueue: false, what: "sub", fmt: "srt", vsrc: "orig", secret: "", botLink: true, linkBtn: true, btnText: "📥 دریافت از ربات", resume: true, outAuto: true, bot: null, botKey: "" };
  var KEY = "zf-tg", HKEY = "zf-tg-sent", HMAX = 30, EKEY = "zf-tg-ep", TRIES = 4;
  var N = window.ZFN, RESUME_MIN = 20 * MB, OB_BLOB_MAX = 400 * MB;

  var cfg = (function () { var o = {}; try { o = JSON.parse(localStorage.getItem(KEY) || "null") || {}; } catch (e) { zfQuiet(e); } return Object.assign({}, DEF, o); })();
  /* Android: the bot token and the link secret go to the Keystore vault (window.zfVault) and are kept out of localStorage.
     Until the vault has been read (a moment after start) saves keep the old full copy, so nothing is lost on the way. */
  var SECRET = ["token", "secret", "botKey"], vaultReady = false;
  function save() {
    var o = cfg;
    if (window.zfVault && vaultReady) {
      o = Object.assign({}, cfg); SECRET.forEach(function (k) { delete o[k]; });
      var v = {}; SECRET.forEach(function (k) { v[k] = cfg[k] || ""; });
      window.zfVault.set(KEY, JSON.stringify(v)).catch(function (e) { zfQuiet(e); });
    }
    try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) { zfQuiet(e); }
  }
  function vaultLoad() {
    if (!window.zfVault) return;
    window.zfVault.get(KEY).then(function (j) {
      var v = {}; try { v = JSON.parse(j || "null") || {}; } catch (e) { zfQuiet(e); }
      SECRET.forEach(function (k) { if (!cfg[k] && v[k]) cfg[k] = v[k]; });
      vaultReady = true;
      save(); /* moves a token still in localStorage into the vault */
      if ($("tgToken") && !$("tgToken").value) $("tgToken").value = cfg.token || "";
      if ($("tgSecret") && !$("tgSecret").value) $("tgSecret").value = cfg.secret || "";
      try { secretUi(); botUi(); cardUi(); } catch (e) { zfQuiet(e); }
      if (botOn()) setTimeout(function () { botCheck(true); }, 4000);
    }, function (e) { zfQuiet(e); });
  }

  /* ---------- small helpers ---------- */
  function mb(b) { return fa((b / MB).toFixed(b >= 100 * MB ? 0 : 1)); }
  function normServer(v) {
    v = String(v || "").trim();
    if (!v) return CLOUD;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = "https://" + v;
    v = v.replace(/\/+$/, "").replace(/\/bot$/i, "").replace(/\/+$/, "");
    return v;
  }
  function server() { return normServer(cfg.server); }
  function isCloud(s) { try { return new URL(s || server()).hostname.toLowerCase() === "api.telegram.org"; } catch (e) { return false; } }
  function limit() {
    if (botOn()) { var m = botInfo() && botInfo().max_upload_mb; return m > 0 ? m * MB : LIMIT_LOCAL; }
    return isCloud() ? LIMIT_CLOUD : LIMIT_LOCAL;
  }
  function limitFa() { return fa(Math.round(limit() / MB)) + " مگابایت"; }
  function hostOf(s) { try { return new URL(s).host; } catch (e) { return s; } }
  function normChat(v) {
    v = String(v || "").trim();
    var m = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{4,})\/?$/i.exec(v);
    if (m) return "@" + m[1];
    if (/^-?\d+$/.test(v) || !v) return v;
    return v.charAt(0) === "@" ? v : "@" + v;
  }
  function tokenOk(t) { return /^\d{4,}:[A-Za-z0-9_-]{30,}$/.test(String(t || "").trim()); }
  function ready() { return botOn() || (tokenOk(cfg.token) && !!normChat(cfg.chat)); }
  var NEED_SET = "اول در «تنظیمات › تلگرام» با کد اتصال به ربات وصل شوید (یا در «تنظیمات پیشرفته» توکن ربات و کانال را وارد کنید).";

  /* ---------- connected mode (zf-botapi.js) ---------- */
  var Z = window.ZBA;
  function botOn() { return !!(Z && cfg.bot && cfg.bot.u && Z.keyOk(cfg.botKey || "")); }
  function botInfo() { return (cfg.bot && cfg.bot.info) || null; }
  function botName() { var i = botInfo(); return (i && i.bot && i.bot.username) || ""; }
  function botChan() { return Z.pickChannel(botInfo(), cfg.bot && cfg.bot.chan); }
  function botChanTitle(id) {
    var l = (botInfo() && botInfo().channels) || [];
    for (var i = 0; i < l.length; i++) if (String(l[i].id) === String(id)) return l[i].title;
    return id == null ? "" : String(id);
  }
  function setNote(el, text, bad, html) {
    if (!el) return;
    if (html) el.innerHTML = text; else el.textContent = text;
    el.classList.toggle("is-bad", !!bad); el.hidden = !text;
  }

  /* ---------- Bot API errors in plain Persian ---------- */
  function TgError(fa, code, desc, retry) { this.fa = fa; this.code = code || 0; this.desc = desc || ""; this.retry = retry || 0; }
  function errFa(code, desc, srv, retry) {
    var d = String(desc || ""), dl = d.toLowerCase();
    if (code === -1) return "ارسال لغو شد.";
    if (!code) return isCloud(srv) ? "به api.telegram.org وصل نشد. اینترنت یا فیلترشکن را بررسی کنید، یا سرور Bot API شخصی را در «تنظیمات › تلگرام» وارد کنید."
      : "به سرور «" + hostOf(srv) + "» وصل نشد. روشن بودن سرور، گواهی HTTPS معتبر و تنظیم CORS آن (فایل Caddyfile) را بررسی کنید.";
    if (code === 401) return "توکن ربات پذیرفته نشد (401). توکن را دوباره از ‎@BotFather‎ کپی کنید. اگر ربات را به سرور شخصی منتقل کرده‌اید، api.telegram.org تا ۱۰ دقیقه آن را نمی‌پذیرد؛ آدرس سرور شخصی را وارد کنید.";
    if (code === 404) return "توکن یا آدرس سرور Bot API درست نیست (404). آدرس باید فقط ریشهٔ سرور باشد، مثل https://api.telegram.org یا https://tg.example.com.";
    if (code === 413 || /too big|too large|entity too large/.test(dl)) return "فایل برای این سرور بیش از حد بزرگ است. سرور ابری تلگرام ۵۰ مگابایت و سرور شخصی (حالت local) تا ۲۰۰۰ مگابایت می‌پذیرد؛ در سرور شخصی حد حجم درخواست پروکسی (Caddy یا Cloudflare) را هم بررسی کنید.";
    if (code === 429) return "تلگرام موقتاً ارسال را محدود کرده؛ " + (retry ? fa(retry) + " ثانیهٔ دیگر" : "کمی بعد") + " دوباره بفرستید.";
    if (/chat not found/.test(dl)) return "کانال یا گروه پیدا نشد. نام کاربری (مثل ‎@my_channel‎) را بررسی کنید؛ برای کانال خصوصی شناسهٔ عددی (‎-100…‎) را بنویسید و ربات را به کانال اضافه کنید.";
    if (/kicked/.test(dl)) return "ربات از این کانال یا گروه بیرون انداخته شده؛ دوباره اضافه‌اش کنید و ادمین کنید.";
    if (code === 403 || /not a member|not enough rights|need administrator|have no rights|administrator rights|chat_admin_required|chat_write_forbidden/.test(dl))
      return "ربات در کانال ادمین نیست یا اجازهٔ ارسال پیام ندارد. در تلگرام: کانال › Administrators › Add Admin › ربات را انتخاب و «Post Messages» را روشن کنید.";
    if (/logged out|log out/.test(dl)) return "ربات از این سرور خارج شده (logOut). چند دقیقه صبر کنید یا آدرس سرور دیگر را وارد کنید.";
    if (code === 502 || code === 503 || code === 504) return "سرور در زمان مقرر پاسخ نداد (" + fa(code) + "). اگر فایل بزرگ است، timeout پروکسی سرور را بیشتر کنید و دوباره بفرستید.";
    return "تلگرام خطا داد (" + fa(code) + ")" + (d ? ": " + d : ".");
  }
  var FILTER_TG = "سرور «{h}» از اینترنت ایران فیلتر است: به‌جای پاسخ تلگرام، صفحهٔ فیلترینگ (10.10.34.x) برگشت. فیلترشکن را روشن کنید یا سرور Bot API شخصی خودتان را در «تنظیمات › تلگرام» وارد کنید.";
  function parseResp(status, text, srv) {
    var j = null;
    try { j = JSON.parse(text); } catch (e) { zfQuiet(e); }
    if (j && j.ok) return j.result;
    if (!j && N.filterHit(status, text)) throw new TgError(FILTER_TG.replace("{h}", hostOf(srv || server())), 451, "filter page (10.10.34.x)");
    var code = (j && j.error_code) || status || 0, desc = (j && j.description) || (status ? String(text || "").slice(0, 160) : "");
    var retry = j && j.parameters && j.parameters.retry_after;
    throw new TgError(errFa(code, desc, srv, retry), code, desc, retry);
  }
  function apiUrl(method, srv, token) { return (srv || server()) + "/bot" + encodeURIComponent(String(token || cfg.token).trim()).replace(/%3A/gi, ":") + "/" + method; }

  /* plain call (no file): POST form-encoded so it works the same on api.telegram.org and a local server */
  function call(method, params, srv, token) {
    srv = srv || server();
    return new Promise(function (res, rej) {
      var x = new XMLHttpRequest();
      x.open("POST", apiUrl(method, srv, token));
      x.timeout = 30000;
      var fd = new FormData();
      Object.keys(params || {}).forEach(function (k) { if (params[k] != null) fd.append(k, typeof params[k] === "object" ? JSON.stringify(params[k]) : String(params[k])); });
      x.onload = function () { try { res(parseResp(x.status, x.responseText, srv)); } catch (e) { rej(e); } };
      x.onerror = x.ontimeout = function () { rej(new TgError(errFa(0, "", srv), 0, "network")); };
      x.send(fd);
    });
  }

  /* one XMLHttpRequest with a watchdog instead of x.timeout = 0 (which waited forever when a VPN dropped mid-upload):
     no upload progress for N.STALL_MS → aborted as "stall"; no answer o.respMs after the last byte → "resp". Both reject
     with code 0 (a network error), so the caller retries. Returns { promise (resolves with the xhr), abort, pause }. */
  function xhrSend(verb, url, headers, body, size, o) {
    o = o || {};
    var x = new XMLHttpRequest(), why = "", wd = null;
    var p = new Promise(function (res, rej) {
      x.open(verb, url);
      Object.keys(headers || {}).forEach(function (k) { x.setRequestHeader(k, headers[k]); });
      wd = N.stallWatch({ stallMs: o.stallMs == null ? N.STALL_MS : o.stallMs, respMs: o.respMs || 0, onStall: function (k) { why = k; try { x.abort(); } catch (e) { zfQuiet(e); } } });
      if (x.upload) {
        x.upload.onprogress = function (e) { wd.progress(e.loaded); if (o.onProg) o.onProg(e.loaded, e.lengthComputable ? e.total : size, false); if (e.lengthComputable && e.loaded >= e.total) wd.sent(); };
        x.upload.onload = function () { wd.sent(); if (o.onProg) o.onProg(size, size, true); };
      }
      if (!x.upload || body == null || !size) wd.sent(); /* nothing (or a few bytes) to send: only the answer is waited for */
      x.onload = function () { wd.stop(); res(x); };
      x.onerror = function () { wd.stop(); rej(why === "cancel" ? new TgError(errFa(-1), -1) : new TgError(errFa(0, "", o.srv), 0, "network")); };
      x.onabort = function () {
        wd.stop();
        if (why === "stall") rej(new TgError("اتصال بیش از " + fa(Math.round(N.STALL_MS / 1000)) + " ثانیه هیچ پیشرفتی نداشت (احتمالاً فیلترشکن یا اینترنت قطع شد)؛ دوباره تلاش می‌شود.", 0, "stall"));
        else if (why === "resp") rej(new TgError("فایل رسید ولی سرور در زمان مقرر جواب نداد؛ دوباره تلاش می‌شود.", 0, "no answer after upload"));
        else if (why === "offline") rej(new TgError("اینترنت قطع شد؛ ارسال مکث کرد و با وصل شدن ادامه پیدا می‌کند.", 0, "offline"));
        else rej(new TgError(errFa(-1), -1));
      };
      x.send(body);
    });
    return {
      promise: p,
      abort: function () { why = "cancel"; try { x.abort(); } catch (e) { zfQuiet(e); } },
      /* the network went away: drop this request now (it would only stall); the send loop waits and goes on */
      pause: function () { if (!why) why = "offline"; try { x.abort(); } catch (e) { zfQuiet(e); } }
    };
  }

  /* upload with progress; returns { promise, abort, pause } */
  function upload(method, fields, field, blob, name, onProg) {
    var srv = server();
    var fd = new FormData();
    Object.keys(fields).forEach(function (k) { if (fields[k] != null && fields[k] !== "") fd.append(k, typeof fields[k] === "object" ? JSON.stringify(fields[k]) : String(fields[k])); });
    fd.append(field, blob, name);
    var r = xhrSend("POST", apiUrl(method, srv), null, fd, blob.size, { srv: srv, onProg: onProg, respMs: N.respWaitMs(blob.size, isCloud(srv)) });
    return { promise: r.promise.then(function (x) { return parseResp(x.status, x.responseText, srv); }), abort: r.abort, pause: r.pause };
  }

  /* ---------- resumable upload through the «zfup» relay on the user's own server ----------
     GET  /zfup/v1/ping                         → {"ok":true,"zfup":1}
     POST /zfup/v1/uploads  {name,size,key}     → {"id","offset","chunk"}      (same key → same upload: resumes)
     PUT  /zfup/v1/uploads/<id>  X-Offset: n    → {"offset"}  (409 + {"offset"} when n is not where the server is)
     POST /zfup/v1/uploads/<id>/send {method, field, params} → the Bot API's own answer; the relay calls the local
                                                  Bot API with field = file:///… and deletes the file once it went through
     The bot token travels in X-Bot-Token; the relay checks it with getMe on its own Bot API server. */
  var relayAt = {};
  function relayUrl(srv, path) { return srv + "/zfup/v1" + path; }
  async function relayOk(srv) {
    if (isCloud(srv) || cfg.resume === false || !N) return false;
    var c = relayAt[srv];
    if (c && Date.now() - c.at < 10 * 60000) return c.ok;
    var ok = false;
    try {
      var r = xhrSend("GET", relayUrl(srv, "/ping"), null, null, 0, { srv: srv, stallMs: 0, respMs: 15000 });
      var x = await r.promise, j = null;
      try { j = JSON.parse(x.responseText); } catch (e) { zfQuiet(e); }
      ok = x.status === 200 && !!(j && j.ok && j.zfup);
    } catch (e) { ok = false; }
    relayAt[srv] = { ok: ok, at: Date.now() };
    return ok;
  }
  function relayJson(x, srv) {
    var j = null;
    try { j = JSON.parse(x.responseText); } catch (e) { zfQuiet(e); }
    if (x.status >= 200 && x.status < 300 && j) return j;
    if (!j && N.filterHit(x.status, x.responseText)) throw new TgError(FILTER_TG.replace("{h}", hostOf(srv)), 451, "filter page");
    var d = (j && (j.description || j.error)) || String(x.responseText || "").slice(0, 160);
    if (x.status === 401 || x.status === 403) throw new TgError("سرویس آپلود سرور توکن ربات را نپذیرفت (" + fa(x.status) + "). توکن را بررسی کنید؛ اگر ALLOWED_BOT_IDS روی سرور تنظیم شده، شناسهٔ این ربات باید در آن باشد.", x.status, d);
    if (x.status === 413 || x.status === 507) throw new TgError("سرور جای کافی برای این فایل ندارد یا فایل از حد سرویس آپلود بزرگ‌تر است (" + fa(x.status) + ").", x.status, d);
    throw new TgError(errFa(x.status, d, srv), x.status, d);
  }
  /* sends it.blob in chunks (resuming from what the server already has), then asks the relay to send it */
  function relayUpload(method, fields, field, it, onProg, ctl) {
    var srv = server(), tok = String(cfg.token).trim(), H0 = { "X-Bot-Token": tok }, cur = null, cancelled = false;
    /* no mtime in the key: after a restart the same video may come back as the project's saved copy, with another date */
    var size = it.blob.size, key = N.uploadKey(it.name, size, 0, normChat(cfg.chat) + "|" + it.kind);
    ctl.relay = true;
    var p = (async function () {
      var r = xhrSend("POST", relayUrl(srv, "/uploads"), Object.assign({ "Content-Type": "application/json" }, H0), JSON.stringify({ name: it.name, size: size, key: key }), 0, { srv: srv, stallMs: 0, respMs: 30000 });
      cur = r; var j = relayJson(await r.promise, srv);
      var id = String(j.id || ""), off = N.reconcile(j.offset, size), chunk = Math.max(256 * 1024, Math.min(+j.chunk || N.chunkSize(size), 64 * MB));
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) throw new TgError("سرویس آپلود سرور پاسخ نامعتبر داد.", 502, "bad id");
      if (off > 0) H.logRun("تلگرام: آپلود «" + it.name + "» از " + mb(off) + " مگابایت ادامه پیدا کرد.");
      onProg(off, size, false);
      for (var c; (c = N.nextChunk(off, size, chunk));) {
        if (cancelled) throw new TgError(errFa(-1), -1);
        var base = c.start;
        r = xhrSend("PUT", relayUrl(srv, "/uploads/" + encodeURIComponent(id)), Object.assign({ "X-Offset": String(c.start), "Content-Type": "application/octet-stream" }, H0), it.blob.slice(c.start, c.end), c.end - c.start,
          { srv: srv, respMs: 120000, onProg: function (l) { onProg(base + l, size, false); } });
        cur = r;
        var x = await r.promise;
        if (x.status === 409) { var jj = null; try { jj = JSON.parse(x.responseText); } catch (e) { zfQuiet(e); } off = N.reconcile(jj && jj.offset, size); continue; }
        off = N.reconcile(relayJson(x, srv).offset, size);
        if (off < c.end) off = Math.max(off, c.start); /* the server took less: go on from what it has */
        ctl.offset = off;
      }
      onProg(size, size, true);
      r = xhrSend("POST", relayUrl(srv, "/uploads/" + encodeURIComponent(id) + "/send"), Object.assign({ "Content-Type": "application/json" }, H0), JSON.stringify({ method: method, field: field, params: fields }), 0,
        { srv: srv, stallMs: 0, respMs: N.respWaitMs(size, false) });
      cur = r;
      var sx = await r.promise;
      return parseResp(sx.status, sx.responseText, srv);
    })();
    return { promise: p, abort: function () { cancelled = true; if (cur) cur.abort(); }, pause: function () { if (cur) cur.pause(); } };
  }

  /* ---------- upload through the bot's API (connected mode) ----------
     ZBA.client talks through this transport: XMLHttpRequest with the same stall watchdog and progress as the other uploads.
     holder.cur is the request in flight, so «لغو» and going offline reach it. */
  function botTransport(holder) {
    return function (req) {
      var big = !!(req.size && req.body && typeof req.body !== "string");
      var r = xhrSend(req.method, req.url, req.headers, req.body, big ? req.size : 0,
        { srv: cfg.bot ? cfg.bot.u : "", stallMs: big ? N.STALL_MS : 0, respMs: big ? Math.max(120000, N.respWaitMs(req.size, false)) : (req.timeoutMs || 30000),
          onProg: big && req.onProgress ? function (l) { req.onProgress(l); } : null });
      if (holder) holder.cur = r;
      return r.promise.then(function (x) { return { status: x.status, text: x.responseText }; }, function (e) {
        if (e instanceof TgError && e.code === -1) throw new Z.BotApiError(-1, "cancelled", errFa(-1));
        throw new Z.BotApiError(0, e instanceof TgError && e.desc === "offline" ? "offline" : "network", e instanceof TgError && e.code === 0 && e.desc !== "network" ? e.fa : Z.FA.network);
      });
    };
  }
  function botApi(holder, c) { return Z.client({ base: c ? c.u : cfg.bot.u, key: c ? c.k : cfg.botKey, transport: botTransport(holder) }); }
  /* a BotApiError as the TgError the send loop knows (same retry rules: 0 / 429 / 5xx are tried again) */
  function tgOf(e) {
    if (e instanceof TgError) return e;
    if (e && e.name === "BotApiError") return new TgError(e.status === -1 ? errFa(-1) : e.fa || errFa(0, "", cfg.bot && cfg.bot.u), e.status === 451 ? 451 : e.status, e.code === "offline" ? "offline" : e.code || "", e.retry || 0);
    return new TgError("ارسال ممکن نشد: " + String((e && e.message) || e), 0, String((e && e.message) || e));
  }
  function mimeOf(it) {
    if (it.blob && it.blob.type) return it.blob.type;
    var x = String(it.name || "").split(".").pop().toLowerCase();
    return { srt: "application/x-subrip", ass: "text/x-ssa", vtt: "text/vtt", mp4: "video/mp4", mkv: "video/x-matroska", webm: "video/webm", mov: "video/quicktime" }[x] || "application/octet-stream";
  }
  /* it.up keeps the upload's place on the server ({id, chunk, offset, size}); ctl.onUp writes it into the send-queue record */
  function botUpload(it, onProg, ctl) {
    var holder = { cur: null }, cancelled = false, api = botApi(holder), chan = botChan();
    if (!it.up || it.up.size !== it.blob.size) it.up = {};
    var meta = { name: it.name, size: it.blob.size, mime: mimeOf(it), kind: it.kind === "video" ? "video" : it.kind === "sub" ? "subtitle" : "document" };
    if (it.c) meta.caption = it.c;
    if (chan != null) meta.channel = chan;
    var p = Z.uploadFile(api, it.blob, meta, {
      state: it.up, retries: 2,
      onState: function (st) { it.up = st; if (ctl && ctl.onUp) ctl.onUp(it); },
      onResume: function (off) { H.logRun("تلگرام (ربات): آپلود «" + it.name + "» از " + mb(off) + " مگابایت ادامه پیدا کرد."); },
      onProgress: function (l, t, done) { onProg(l, t, done); },
      cancelled: function () { return cancelled || !!(job && job.cancelled); }
    }).then(function (r) {
      var cid = r.chat_id != null ? r.chat_id : chan;
      return { message_id: r.message_id, chat: { id: cid, title: botChanTitle(cid) }, zfLink: r.link || "", post_url: r.post_url || "" };
    }, function (e) { throw tgOf(e); });
    return { promise: p, abort: function () { cancelled = true; if (holder.cur) holder.cur.abort(); }, pause: function () { if (holder.cur) holder.cur.pause(); } };
  }
  /* «ترجمه با اعتبار ربات» (index.html › botTranslateAll): texts → array of translations */
  async function botTranslate(texts, o) {
    o = o || {};
    if (!botOn() || !botInfo() || !botInfo().features.translate) throw new Z.BotApiError(0, "no_translate", "ربات وصل نیست یا ترجمه را فعال نکرده است.");
    return Z.translateAll(botApi(null), texts, o.src || "en", o.settings || {}, { cache: o.cache || {}, onProgress: o.onProgress, cancelled: o.cancelled,
      onCost: function (c) { H.logRun("ترجمه با اعتبار ربات: هزینهٔ این بخش " + c); } });
  }

  /* ---------- what is being sent ---------- */
  function info() {
    var st = H.state, pair = null;
    try { pair = H.curPair(); } catch (e) { zfQuiet(e); }
    var lang = "fa"; try { lang = H.tgt() || "fa"; } catch (e) { zfQuiet(e); }
    var langName = lang; try { langName = H.langFa(lang) || lang; } catch (e) { zfQuiet(e); }
    var fname = st.file ? st.file.name : st.subName || "";
    var plain = String(fname || "").replace(/\.[^.]+$/, "").replace(/[._]+/g, " ").trim();
    return {
      series: pair ? pair.s.name : plain,
      episode: pair ? H.epCode(pair.e) : "",
      title: pair ? (pair.e.title || "") : "",
      lang: langName
    };
  }
  function render(tpl, inf) {
    var out = String(tpl || "").replace(/\{(series|episode|title|lang)\}/g, function (m, k) { return inf[k] || ""; });
    out = out.split("\n").map(function (l) { return l.replace(/[ \t]+/g, " ").replace(/^\s*[-–—·|:]\s*|\s*[-–—·|:]\s*$/g, "").trim(); })
      .filter(function (l) { return l && !/^(زیرنویس|subtitle)$/i.test(l); }).join("\n");
    return out.length > CAP_MAX ? out.slice(0, CAP_MAX - 1) + "…" : out;
  }
  function projectKey() {
    var p = H.prj && H.prj.cur;
    if (p) return p;
    if (H.state.cur) return "ep:" + H.state.cur;
    return "loose";
  }
  function subBlob() {
    if (!H.state.segments || !H.state.segments.length) return null;
    var ass = cfg.fmt === "ass", text = ass ? H.buildAss() : H.buildSrt();
    if (!String(text).trim()) return null;
    var base = "subtitles"; try { base = H.baseName(); } catch (e) { zfQuiet(e); }
    return { blob: new Blob(["\ufeff" + text], { type: ass ? "text/x-ssa" : "application/x-subrip" }), name: base + (ass ? ".ass" : ".srt") };
  }
  async function videoFile() {
    var st = H.state;
    if (cfg.vsrc === "burn") return st.outBlob ? { blob: st.outBlob, name: st.outName || "video.mp4", burned: true } : null;
    if (st.file && /^(video|audio)\//.test(st.file.type || "video/")) return { blob: st.file, name: st.file.name, orig: true };
    var P = H.prj, p = P && P.cur && P.list ? P.list.filter(function (x) { return x.id === P.cur; })[0] : null;
    if (p && p.vid) { try { var f = await H.prjVideoFile(p.vid); if (f) return { blob: f, name: f.name || p.vname || "video.mp4", orig: true }; } catch (e) { zfQuiet(e); } }
    return null;
  }

  /* ---------- bot deep link (t.me/<bot>?start=<code>) ----------
     The code is signed with cfg.secret; server/uploader-bot/bot.py checks it with the same LINK_SECRET and copies the
     channel message(s) to the user. Format (base64url, no padding):
       payload = ver(1)=1 | chat_id(int64 BE) | n(1) | message_id(uint32 BE) * n ; sig = HMAC-SHA256(secret, "zf1"+payload)[:12]
       code = b64(payload) + b64(sig)   → 19 + 16 = 35 chars for one message, 24 + 16 = 40 for two (Telegram allows 64, so at most 6). */
  function b64u(bytes) { return window.ZFC.b64u(bytes); }
  function secretOk(v) { return String(v || "").trim().length >= 16; }
  function newSecret() { var b = new Uint8Array(24); crypto.getRandomValues(b); return b64u(b); }
  /* v1 (never expires) unless «اعتبار لینک» is set: then v2 with an expiry the bot checks (see zf-core.js) */
  function linkExp() { var d = +cfg.linkDays || 0; return d > 0 ? Math.floor(Date.now() / 1000 + d * 86400) : 0; }
  async function linkCode(chatId, ids) { return window.ZFC.linkCode(cfg.secret, chatId, ids, linkExp()); }
  async function botUser() {
    if (cfg.botName) return cfg.botName;
    var me = await call("getMe"); cfg.botName = me.username || ""; save(); return cfg.botName;
  }
  async function botLinkFor(msgs) {
    if (botOn()) {
      if (!msgs.length) return "";
      if (msgs.length === 1 && msgs[0].zfLink) return msgs[0].zfLink;
      try { var r = await botApi(null).links(msgs[0].chat.id, msgs.map(function (m) { return m.message_id; }), +cfg.linkDays || 0); if (r && r.link) return r.link; }
      catch (e) { if (!msgs[0].zfLink) throw tgOf(e); }
      return msgs[0].zfLink || "";
    }
    if (!cfg.botLink || !secretOk(cfg.secret) || !msgs.length || !window.crypto || !crypto.subtle) return "";
    var u = await botUser(); if (!u) return "";
    return "https://t.me/" + u + "?start=" + await linkCode(msgs[0].chat.id, msgs.map(function (m) { return m.message_id; }));
  }
  function copyText(t) {
    var done = function () { H.toast("لینک کپی شد."); };
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t).then(done, function () { prompt("لینک:", t); });
    prompt("لینک:", t);
  }

  /* ---------- history («ارسال‌شده», per project, this device only) ---------- */
  function histAll() { try { return JSON.parse(localStorage.getItem(HKEY) || "null") || {}; } catch (e) { return {}; } }
  function histAdd(e, pkey) {
    var all = histAll(), k = pkey || projectKey(), l = all[k] = all[k] || [];
    l.unshift(e); if (l.length > HMAX) l.length = HMAX;
    try { localStorage.setItem(HKEY, JSON.stringify(all)); } catch (x) { zfQuiet(x); }
    histRender();
  }
  function msgLink(m) {
    if (m && m.post_url) return { url: m.post_url };
    var c = m && m.chat; if (!c) return { url: "" };
    if (c.username) return { url: "https://t.me/" + c.username + "/" + m.message_id };
    var id = String(c.id || "");
    if (/^-100\d+$/.test(id)) return { url: "https://t.me/c/" + id.slice(4) + "/" + m.message_id, priv: true };
    return { url: "" };
  }
  function histRender() {
    var box = $("tgHist"); if (!box) return;
    var l = histAll()[projectKey()] || [];
    $("tgHistNone").hidden = l.length > 0;
    box.innerHTML = l.map(function (e) {
      var kind = e.kind === "video" ? "ویدیو" : "زیرنویس";
      var blink = e.blink ? '<a href="' + esc(e.blink) + '" target="_blank" rel="noopener" dir="ltr">لینک ربات</a><button class="btn x-btn" type="button" data-copy="' + esc(e.blink) + '">کپی</button>' : "";
      var link = e.link ? '<a href="' + esc(e.link) + '" target="_blank" rel="noopener" dir="ltr">' + (e.priv ? "پیوند (فقط اعضا)" : "پیوند پیام") + "</a>" : '<span class="x-count">کانال خصوصی؛ پیوند عمومی ندارد</span>';
      return '<div class="x-tmrow"><div class="x-tmrow__top"><span class="x-badge' + (e.kind === "video" ? " x-badge--ok" : "") + '">' + kind + '</span><span class="x-tmrow__src">' + esc(e.name) + '</span></div>' +
        '<div class="x-tmrow__acts"><span class="x-count">' + esc(H.faTime(e.at)) + " · " + esc(e.chat) + (e.auto ? " · خودکار" : "") + "</span>" + link + blink + "</div></div>";
    }).join("");
  }

  /* ---------- progress ui ---------- */
  var job = null;
  function progStart(label) {
    $("tgProg").hidden = false; $("tgSend").disabled = true; $("tgCancel").disabled = false;
    $("tgStage").textContent = label; $("tgPct").textContent = fa(0) + "٪"; $("tgBar").style.width = "0%"; $("tgMeta").textContent = "";
    $("tgBarBox").setAttribute("aria-valuenow", "0");
  }
  function progMaker(label) {
    var samples = [[Date.now(), 0]];
    return function (loaded, total, done) {
      var now = Date.now(), pct = total ? Math.min(100, Math.round(100 * loaded / total)) : 0;
      samples.push([now, loaded]);
      while (samples.length > 2 && now - samples[0][0] > 4000) samples.shift();
      var dt = (now - samples[0][0]) / 1000, sp = dt > 0.3 ? (loaded - samples[0][1]) / dt : 0;
      $("tgPct").textContent = fa(pct) + "٪"; $("tgBar").style.width = pct + "%"; $("tgBarBox").setAttribute("aria-valuenow", String(pct));
      bgShow(label + " · " + fa(pct) + "٪", pct);
      if (done || pct >= 100) {
        $("tgStage").textContent = label + " · فایل رسید؛ تلگرام در حال پردازش…";
        $("tgMeta").textContent = mb(total) + " مگابایت فرستاده شد";
        return;
      }
      $("tgStage").textContent = label;
      var eta = sp > 0 ? Math.round((total - loaded) / sp) : 0;
      $("tgMeta").textContent = mb(loaded) + " از " + mb(total) + " مگابایت" + (sp > 0 ? " · " + fa((sp / MB).toFixed(sp >= 10 * MB ? 0 : 1)) + " مگابایت بر ثانیه" : "") +
        (eta > 0 ? " · حدود " + (eta >= 90 ? fa(Math.round(eta / 60)) + " دقیقه" : fa(eta) + " ثانیه") + " مانده" : "");
    };
  }
  function progEnd() { $("tgProg").hidden = true; $("tgSend").disabled = false; job = null; }
  /* Android: the foreground service (and its wake lock) stays up while a send runs */
  function bgHold(tag, text) { try { if (window.zfBg && window.zfBg.hold) window.zfBg.hold(tag, { title: "ارسال به تلگرام", text: text || "در حال ارسال…" }); } catch (e) { zfQuiet(e); } }
  function bgRel(tag) { try { if (window.zfBg && window.zfBg.release) window.zfBg.release(tag); } catch (e) { zfQuiet(e); } }
  function bgShow(text, pct) { try { if (window.zfBg && window.zfBg.holdUpdate) window.zfBg.holdUpdate("tg", { text: text, pct: pct }); } catch (e) { zfQuiet(e); } }

  /* ---------- send ---------- */
  function sizeErr(name, size, kind) {
    return (kind === "video" ? "حجم ویدیو" : "حجم فایل") + " «" + name + "» " + mb(size) + " مگابایت است؛ " +
      (botOn() ? "سرور ربات حداکثر " + limitFa() + " می‌پذیرد." : isCloud() ? "سرور ابری تلگرام (api.telegram.org) حداکثر ۵۰ مگابایت می‌پذیرد. برای فایل‌های بزرگ‌تر (تا ۲۰۰۰ مگابایت) سرور Bot API شخصی را در «تنظیمات › تلگرام» وارد کنید."
        : "سرور Bot API شخصی حداکثر ۲۰۰۰ مگابایت می‌پذیرد.");
  }
  function videoFields(v) {
    var f = { supports_streaming: true }, el = $("srcVideo");
    if (v.orig && el && H.state.file && v.blob === H.state.file) {
      if (isFinite(el.duration) && el.duration > 0) f.duration = Math.round(el.duration);
      if (el.videoWidth) { f.width = el.videoWidth; f.height = el.videoHeight; }
    }
    return f;
  }
  function chatName(m) { var c = m && m.chat; return c ? (c.title || (c.username ? "@" + c.username : String(c.id))) : botOn() ? botChanTitle(botChan()) : normChat(cfg.chat); }

  /* a dropped connection, a 5xx from the proxy or a 429 is retried by itself (up to TRIES times) before the send fails;
     while the device is offline the send just waits (that does not use up a try) */
  function transient(e) { return e instanceof TgError && (e.code === 0 || e.code === 429 || (e.code >= 500 && e.code <= 504)); }
  function online() { return navigator.onLine !== false; }
  function waitOnline(label) {
    return new Promise(function (res, rej) {
      if (online()) { res(false); return; }
      H.logRun("تلگرام: اینترنت قطع شد؛ ارسال مکث کرد.");
      bgShow(label + " · منتظر اتصال اینترنت", -1);
      (function tick() {
        if (job && job.cancelled) { rej(new TgError(errFa(-1), -1)); return; }
        if (online()) { H.logRun("تلگرام: اینترنت وصل شد؛ ارسال ادامه پیدا می‌کند."); setTimeout(function () { res(true); }, 1500); return; }
        $("tgStage").textContent = label + " · اینترنت قطع است؛ ارسال مکث کرده و با وصل شدن خودکار ادامه پیدا می‌کند";
        setTimeout(tick, 1000);
      })();
    });
  }
  function waitSec(sec, label) {
    return new Promise(function (res, rej) {
      var end = Date.now() + sec * 1000;
      (function tick() {
        if (job && job.cancelled) { rej(new TgError(errFa(-1), -1)); return; }
        var left = Math.ceil((end - Date.now()) / 1000);
        if (left <= 0) { res(); return; }
        $("tgStage").textContent = label + " · ارتباط قطع شد؛ تلاش دوباره تا " + fa(left) + " ثانیهٔ دیگر";
        setTimeout(tick, 250);
      })();
    });
  }
  async function sendItem(method, fields, field, it, label) {
    var useBot = botOn(), useRelay = !useBot && it.blob.size >= RESUME_MIN && await relayOk(server());
    for (var a = 1; ; a++) {
      var lab = label + (useBot ? " (ربات" + (botName() ? " ‎@" + botName() + "‎" : "") + ")" : useRelay ? " (تکه‌تکه)" : "") + (a > 1 ? " · تلاش " + fa(a) + " از " + fa(TRIES) : "");
      if (await waitOnline(lab)) a = Math.max(1, a - 1);
      progStart(lab);
      job.cur = useBot ? botUpload(it, progMaker(lab), job) : useRelay ? relayUpload(method, fields, field, it, progMaker(lab), job) : upload(method, fields, field, it.blob, it.name, progMaker(lab));
      try { return await job.cur.promise; }
      catch (e) {
        if (job.cancelled) throw new TgError(errFa(-1), -1);
        /* the relay itself failed in a way chunks cannot fix (old server, refused): the plain upload once */
        if (useRelay && e instanceof TgError && (e.code === 404 || e.code === 405)) { useRelay = false; relayAt[server()] = { ok: false, at: Date.now() }; H.logRun("تلگرام: سرویس آپلود تکه‌تکه جواب نداد؛ آپلود معمولی."); a--; continue; }
        if (e instanceof TgError && e.desc === "offline") { a--; continue; } /* waitOnline() at the top of the loop */
        if (!transient(e) || a >= TRIES) throw e;
        var w = e.code === 429 ? Math.max(1, e.retry || 5) : [3, 10, 30, 60][a - 1] || 60;
        H.logRun("تلگرام: " + (e.desc || e.fa) + " · تلاش دوباره بعد از " + w + " ثانیه" + (useRelay || useBot ? " (از آخرین تکه)" : ""));
        await waitSec(w, lab);
      }
    }
  }
  window.addEventListener("offline", function () { if (job && job.cur && job.cur.pause) job.cur.pause(); });
  var lastFail = null, lastSent = null;
  function retryUi() { var b = $("tgRetryBox"); if (b) b.hidden = !lastFail; }

  /* ---------- send queue (outbox) in IndexedDB ----------
     record: { id, at, st: "wait" | "run" | "fail" | "hold", tries, at2, err, net, pkey, title, auto, what,
               items: [{ kind, name, size, cap, blob | null, ref: { pid, vid } | null }], sent: [{ kind, name, size, msg }], replyTo }
     A record is written when a send starts and deleted when it is through (or cancelled). A video picked from the phone
     is stored in the record only up to OB_BLOB_MAX (the project's saved copy is referenced instead when there is one);
     a bigger one can still be resent in this session, and after a restart the record says the file has to be chosen again. */
  var OB = { db: null, list: [], live: {}, running: false, timer: 0 };
  function obOpen() {
    if (OB.db) return Promise.resolve(OB.db);
    return new Promise(function (res, rej) {
      if (!window.indexedDB) { rej(new Error("no indexedDB")); return; }
      var rq = indexedDB.open("zf-tg", 1);
      rq.onupgradeneeded = function () {
        var d = rq.result;
        if (!d.objectStoreNames.contains("outbox")) d.createObjectStore("outbox", { keyPath: "id" });
        if (!d.objectStoreNames.contains("blobs")) d.createObjectStore("blobs"); /* "<record id>|<kind>" → Blob, written once */
      };
      rq.onsuccess = function () { OB.db = rq.result; res(OB.db); };
      rq.onerror = function () { rej(rq.error); };
    });
  }
  function obTx(mode, fn, store) {
    return obOpen().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(store || "outbox", mode), st = t.objectStore(store || "outbox"), out = fn(st);
        t.oncomplete = function () { res(out && out.result !== undefined ? out.result : out); };
        t.onerror = t.onabort = function () { rej(t.error); };
      });
    });
  }
  /* the record without its files (written often); the files go once into "blobs" (obKeep) */
  function obPut(rec) {
    var i = OB.list.findIndex(function (r) { return r.id === rec.id; });
    if (i >= 0) OB.list[i] = rec; else OB.list.push(rec);
    var row = Object.assign({}, rec, { items: rec.items.map(function (x) { return Object.assign({}, x, { blob: null }); }) });
    return obTx("readwrite", function (st) { st.put(row); }).catch(function (e) { zfQuiet(e); }).then(obRender);
  }
  function obKeep(rec) {
    var l = rec.items.filter(function (x) { return x.keep && x.blob; });
    if (!l.length) return Promise.resolve();
    return obTx("readwrite", function (st) { l.forEach(function (x) { st.put(x.blob, rec.id + "|" + x.kind); }); }, "blobs")
      .catch(function (e) { zfQuiet(e); rec.items.forEach(function (x) { x.keep = false; }); });
  }
  function obDel(id) {
    var rec = OB.list.filter(function (r) { return r.id === id; })[0];
    OB.list = OB.list.filter(function (r) { return r.id !== id; }); delete OB.live[id];
    var kinds = rec ? rec.items.map(function (x) { return x.kind; }) : ["video", "sub"];
    return obTx("readwrite", function (st) { st.delete(id); }).then(function () {
      return obTx("readwrite", function (st) { kinds.forEach(function (k) { st.delete(id + "|" + k); }); }, "blobs");
    }).catch(function (e) { zfQuiet(e); }).then(obRender);
  }
  function obBlobGet(k) { return obTx("readonly", function (st) { return st.get(k); }, "blobs").catch(function () { return null; }); }
  function obLoad() {
    return obTx("readonly", function (st) { return st.getAll(); }).then(function (rows) {
      OB.list = (rows || []).map(function (r) { if (r.st === "run") r.st = "wait"; return r; }).sort(function (a, b) { return a.at - b.at; });
      obRender();
    }).catch(function (e) { zfQuiet(e); });
  }
  /* the blobs of a record: kept in it, in memory from this session, or the project's saved video */
  async function obBlobs(rec) {
    var live = OB.live[rec.id] || {};
    for (var i = 0; i < rec.items.length; i++) {
      var x = rec.items[i];
      if (x.blob || rec.sent.some(function (s) { return s.kind === x.kind; })) continue;
      if (live[x.kind]) { x.blob = live[x.kind]; continue; }
      if (x.keep) { var kb = await obBlobGet(rec.id + "|" + x.kind); if (kb) { x.blob = kb; continue; } }
      if (x.ref && x.ref.vid && H.prjVideoFile) { try { x.blob = await H.prjVideoFile(x.ref.vid); } catch (e) { zfQuiet(e); } }
      if (!x.blob) return false;
    }
    return true;
  }
  function obRender() {
    var box = $("tgOutBox"), l = $("tgOutList"); if (!box || !l) return;
    box.hidden = !OB.list.length;
    l.innerHTML = OB.list.map(function (r) {
      var stt = r.st === "run" ? "در حال ارسال" : r.st === "hold" ? "فایل باید دوباره انتخاب شود" : r.net ? "منتظر اینترنت" : r.tries ? "ناموفق (" + fa(r.tries) + " بار)" : "در صف";
      var what = r.items.map(function (x) { return x.kind === "video" ? "ویدیو" : "زیرنویس"; }).join(" + ");
      return '<div class="x-tmrow"><div class="x-tmrow__top"><span class="x-badge' + (r.st === "fail" || r.st === "hold" ? " x-badge--bad" : "") + '">' + esc(stt) + '</span><span class="x-tmrow__src">' + esc(r.title || r.items[0].name) + "</span></div>" +
        '<div class="x-tmrow__acts"><span class="x-count">' + esc(what) + " · " + esc(H.faTime(r.at)) + (r.err ? " · " + esc(String(r.err).slice(0, 120)) : "") + "</span>" +
        (r.st !== "run" ? '<button class="btn x-btn" type="button" data-ob-go="' + esc(r.id) + '">ارسال دوباره</button><button class="btn x-btn x-danger" type="button" data-ob-del="' + esc(r.id) + '">حذف</button>' : "") + "</div></div>";
    }).join("");
  }
  /* one waiting record, sent again from where it stopped */
  async function obRun(rec, manual) {
    if (job || season.run) return false;
    if (!(await obBlobs(rec))) { rec.st = "hold"; rec.err = "فایل ویدیو دیگر در دسترس نیست؛ آن را دوباره باز کنید و بفرستید."; await obPut(rec); return false; }
    rec.st = "wait"; rec.net = false;
    return sendNow(rec.what, { rec: rec, auto: !manual && rec.auto });
  }
  async function obPump() {
    if (OB.running || job || season.run || !ready() || cfg.outAuto === false || !online()) return;
    OB.running = true;
    try {
      var now = Date.now();
      for (var i = 0; i < OB.list.length; i++) {
        var r = OB.list[i];
        if (!N.outboxDue(r, now, online()) || r.st === "hold") continue;
        if (r.tries >= 8 && !r.net) continue; /* gave up by itself; «ارسال دوباره» still works */
        try { await obRun(r, false); } catch (e) { zfQuiet(e); }
        if (!online()) break;
      }
    } finally { OB.running = false; }
  }
  window.addEventListener("online", function () { setTimeout(obPump, 3000); });

  /* opt: caption, skip, replyTo, prev (old in-session retry), auto, season, rec (a send-queue record to resume) */
  async function sendNow(what, opt) {
    opt = opt || {};
    var note = $("tgNote");
    if (job) return false;
    lastSent = null;
    if (!ready()) { setNote(note, NEED_SET, true); return false; }
    var rec = opt.rec || null, items = [];
    if (rec) {
      items = rec.items.filter(function (x) { return !rec.sent.some(function (s) { return s.kind === x.kind; }); }).map(function (x) { return { kind: x.kind, blob: x.blob, name: x.name, c: x.cap, v: { orig: false }, up: x.up || null }; });
    } else {
      var cap = opt.caption != null ? opt.caption : render(cfg.tpl, info()), skip = opt.skip || [], vref = null;
      if ((what === "video" || what === "both") && skip.indexOf("video") < 0) {
        var v = await videoFile();
        if (!v) { setNote(note, cfg.vsrc === "burn" ? "هنوز ویدیوی با زیرنویس ساخته نشده؛ در «خروجی › ویدیو با زیرنویس» بسازید یا «ویدیوی اصلی پروژه» را انتخاب کنید." : "این پروژه ویدیو ندارد؛ در «ساخت» ویدیو را انتخاب کنید.", true); return false; }
        var PP = H.prj, pp = PP && PP.cur && PP.list ? PP.list.filter(function (x) { return x.id === PP.cur; })[0] : null;
        if (v.orig && pp && pp.vid) vref = { pid: pp.id, vid: pp.vid };
        items.push({ kind: "video", blob: v.blob, name: v.name, v: v, ref: vref });
      }
      if ((what === "sub" || what === "both") && skip.indexOf("sub") < 0) {
        var s = subBlob();
        if (!s) { setNote(note, "زیرنویسی برای فرستادن نیست؛ اول زیرنویس بسازید یا وارد کنید.", true); return false; }
        items.push({ kind: "sub", blob: s.blob, name: s.name });
      }
      var tot0 = (opt.prev || []).length + items.length;
      items.forEach(function (it) { it.c = it.kind === "sub" && tot0 > 1 ? render("زیرنویس {lang}", info()) : cap; });
    }
    for (var i = 0; i < items.length; i++) if (items[i].blob.size > limit()) { setNote(note, sizeErr(items[i].name, items[i].blob.size, items[i].kind), true); return false; }
    setNote(note, ""); lastFail = null; retryUi();
    job = { cancelled: false, cur: null };
    var chat = botOn() ? botChan() : normChat(cfg.chat), replyTo = rec ? rec.replyTo || 0 : opt.replyTo || 0;
    var sent = rec ? rec.sent.map(function (x) { return { it: { kind: x.kind, name: x.name, blob: { size: x.size } }, msg: x.msg, link: msgLink(x.msg), at: x.at || Date.now() }; }) : (opt.prev || []).slice();
    var total = sent.length + items.length;
    /* into the send queue first, so a crash or a closed app leaves it there (season sends are tracked by the season itself) */
    if (!rec && !opt.season) {
      var inf0 = info();
      rec = { id: "ob" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: Date.now(), st: "run", tries: 0, at2: 0, err: "", net: false, pkey: projectKey(), auto: !!opt.auto, what: what,
        title: [inf0.series, inf0.episode].filter(Boolean).join(" ") || items[0].name, replyTo: replyTo,
        items: items.map(function (it) { return { kind: it.kind, name: it.name, size: it.blob.size, cap: it.c, blob: it.blob, keep: it.kind === "sub" || (!it.ref && it.blob.size <= OB_BLOB_MAX), ref: it.ref || null }; }),
        sent: sent.map(function (x) { return { kind: x.it.kind, name: x.it.name, size: x.it.blob.size, msg: x.msg, at: x.at }; }) };
      var lv = OB.live[rec.id] = {}; items.forEach(function (it) { lv[it.kind] = it.blob; });
    }
    if (rec) { var fresh = !OB.list.some(function (r) { return r.id === rec.id; }); rec.st = "run"; await obPut(rec); if (fresh) await obKeep(rec); }
    /* connected mode: each chunk's progress on the server goes into the record, so a restart resumes the same upload */
    var upAt = 0;
    job.onUp = function (it) {
      if (!rec) return;
      rec.items.forEach(function (x) { if (x.kind === it.kind) x.up = it.up ? { id: it.up.id, chunk: it.up.chunk, offset: it.up.offset, size: it.up.size } : null; });
      var now = Date.now(); if (now - upAt > 3000 || (it.up && it.up.done)) { upAt = now; obPut(rec); }
    };
    bgHold("tg", items.length ? (items[0].kind === "video" ? "ارسال ویدیو" : "ارسال زیرنویس") : "");
    try {
      for (var k = 0; k < items.length; k++) {
        if (job.cancelled) throw new TgError(errFa(-1), -1);
        var it = items[k], label = (total > 1 ? fa(sent.length + 1) + " از " + fa(total) + " · " : "") + (it.kind === "video" ? "ارسال ویدیو" : "ارسال زیرنویس");
        var base = { chat_id: chat, caption: it.c };
        if (replyTo) base.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
        var msg;
        if (it.kind === "video") {
          try {
            msg = await sendItem("sendVideo", Object.assign({}, base, videoFields(it.v)), "video", it, label);
          } catch (e) {
            /* sendVideo refused the file itself (codec, container): the same file as a plain document (the bot's server does this itself) */
            if (!(e instanceof TgError) || botOn() || e.code !== 400 || /chat|rights|member|admin|caption|reply/i.test(e.desc)) throw e;
            H.logRun("تلگرام ویدیو را به‌صورت «ویدیو» نپذیرفت (" + e.desc + ")؛ به‌صورت فایل فرستاده می‌شود.");
            label += " (به‌صورت فایل)";
            msg = await sendItem("sendDocument", base, "document", it, label);
          }
        } else {
          msg = await sendItem("sendDocument", base, "document", it, label);
        }
        if (it.kind === "video" && msg) replyTo = msg.message_id;
        var ln = msgLink(msg);
        sent.push({ it: it, msg: msg, link: ln, at: Date.now() });
        if (rec) {
          rec.sent.push({ kind: it.kind, name: it.name, size: it.blob.size, msg: { message_id: msg.message_id, chat: msg.chat ? { id: msg.chat.id, username: msg.chat.username, title: msg.chat.title } : null, zfLink: msg.zfLink || "", post_url: msg.post_url || "" }, at: Date.now() });
          rec.items.forEach(function (x) { if (x.kind === it.kind) x.up = null; });
          rec.replyTo = replyTo; await obPut(rec);
        }
      }
      progEnd();
      var blink = "", bErr = "";
      try { blink = await botLinkFor(sent.map(function (x) { return x.msg; })); } catch (e) { bErr = (e && e.fa) || String((e && e.message) || e); }
      if (blink && cfg.linkBtn && !botOn()) {
        try { await call("editMessageReplyMarkup", { chat_id: sent[0].msg.chat.id, message_id: sent[0].msg.message_id, reply_markup: { inline_keyboard: [[{ text: String(cfg.btnText || DEF.btnText).slice(0, 64), url: blink }]] } }); }
        catch (e) { H.logRun("تلگرام: دکمهٔ لینک ربات به پست اضافه نشد: " + ((e && e.desc) || e)); }
      }
      sent.slice().reverse().forEach(function (x) {
        histAdd({ at: x.at, kind: x.it.kind, name: x.it.name, size: x.it.blob.size, chat: chatName(x.msg), link: x.link.url, priv: !!x.link.priv, auto: !!opt.auto, blink: blink, cid: x.msg.chat.id, mid: x.msg.message_id }, rec && rec.pkey);
      });
      if (rec) await obDel(rec.id);
      var last = sent[sent.length - 1], l0 = sent[0].link;
      var txt = (sent.length > 1 ? "ویدیو و زیرنویس" : sent[0].it.kind === "video" ? "ویدیو" : "زیرنویس") + " به «" + esc(chatName(last.msg)) + "» فرستاده شد.";
      if (l0.url) txt += ' <a href="' + esc(l0.url) + '" target="_blank" rel="noopener">دیدن پیام' + (l0.priv ? " (فقط اعضا)" : "") + "</a>";
      if (blink) txt += '<br>لینک ربات: <a href="' + esc(blink) + '" target="_blank" rel="noopener" dir="ltr">' + esc(blink) + '</a> <button class="btn x-btn" type="button" data-copy="' + esc(blink) + '">کپی لینک</button>';
      else if (bErr) txt += "<br>لینک ربات ساخته نشد: " + esc(bErr);
      else if (!botOn() && cfg.botLink && !secretOk(cfg.secret)) txt += '<br><span class="x-count">برای لینک اختصاصی ربات، «کلید امضای لینک» را در <a href="#/telegram" data-page="telegram">تنظیمات › تلگرام</a> بسازید.</span>';
      setNote(note, txt, false, true);
      H.logRun("تلگرام: " + sent.map(function (s) { return s.it.name; }).join(" + ") + " → " + chatName(last.msg));
      lastSent = { blink: blink, link: l0.url, msg: sent[0].msg };
      return true;
    } catch (e) {
      progEnd();
      var cancelled = e instanceof TgError && e.code === -1;
      var fa0 = e instanceof TgError ? e.fa : "ارسال ممکن نشد: " + String((e && e.message) || e);
      if (sent.length) fa0 = "بخش اول فرستاده شد، ولی بقیه نه: " + fa0;
      if (rec) {
        if (cancelled) await obDel(rec.id);
        else { rec.st = "fail"; rec.tries = (rec.tries || 0) + 1; rec.at2 = Date.now(); rec.err = fa0; rec.net = N.netLost(e); rec.replyTo = replyTo; await obPut(rec); }
        if (!cancelled) fa0 += cfg.outAuto !== false && rec.net ? " (در «صف ارسال» ماند و با وصل شدن اینترنت خودکار ادامه پیدا می‌کند)" : " (در «صف ارسال» ماند)";
      }
      setNote(note, fa0, !cancelled);
      if (!opt.auto && !opt.season && !rec) {
        lastFail = { what: what, opt: Object.assign({}, opt, { prev: sent.slice(), skip: sent.map(function (x) { return x.it.kind; }), replyTo: replyTo }) };
        retryUi();
      }
      if (rec && !cancelled && !opt.auto) { lastFail = { rec: rec.id }; retryUi(); }
      H.logRun("تلگرام: " + fa0 + (e && e.desc ? " · " + e.desc : ""));
      if (opt.auto) throw e;
      return false;
    } finally {
      bgRel("tg");
      if (job) job = null;
    }
  }

  /* ---------- «خروجی» card ---------- */
  var capKey = null, capDirty = false;
  function whatUi() {
    [].forEach.call($("tgWhat").querySelectorAll("button"), function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-v") === cfg.what ? "true" : "false"); });
    $("tgFmtBox").hidden = cfg.what === "video";
    $("tgVidBox").hidden = cfg.what === "sub";
  }
  async function sizeUi() {
    var parts = [], over = false;
    if (cfg.what !== "video") { var s = subBlob(); parts.push(s ? "زیرنویس " + fa((s.blob.size / 1024).toFixed(1)) + " کیلوبایت" : "زیرنویسی باز نیست"); }
    if (cfg.what !== "sub") {
      var v = await videoFile();
      if (v) { parts.push("ویدیو " + mb(v.blob.size) + " مگابایت"); if (v.blob.size > limit()) over = true; }
      else parts.push(cfg.vsrc === "burn" ? "ویدیوی با زیرنویس هنوز ساخته نشده" : "ویدیویی در پروژه نیست");
    }
    var el = $("tgSize");
    el.textContent = parts.join(" · ") + " · حد این سرور: " + (botOn() || !isCloud() ? limitFa() : "۵۰ مگابایت") + (over ? " — ویدیو از حد سرور بزرگ‌تر است" : "");
    el.classList.toggle("is-bad", over);
  }
  function cardUi() {
    var ok = ready();
    $("tgNeedSet").hidden = ok;
    $("tgPill").textContent = ok ? (botOn() ? "متصل به ربات" : isCloud() ? "سرور ابری" : "سرور شخصی") : "تنظیم نشده";
    $("tgPill").classList.toggle("is-ok", ok);
    $("tgDest").textContent = !ok ? "زیرنویس یا ویدیوی همین پروژه را با ربات خودتان به کانال بفرستید."
      : botOn() ? "به «" + botChanTitle(botChan()) + "» با ربات " + (botName() ? "‎@" + botName() + "‎" : "شما") + " (اتصال با کلید API، از طریق " + hostOf(cfg.bot.u) + ")."
      : "به «" + (cfg.chatTitle || normChat(cfg.chat)) + "» با ربات " + (cfg.botName ? "‎@" + cfg.botName + "‎" : "شما") + " از طریق " + hostOf(server()) + ".";
    $("tgFmt").value = cfg.fmt; $("tgVidSrc").value = cfg.vsrc;
    var o = $("tgVidSrc").querySelector('option[value="burn"]'); if (o) o.disabled = !H.state.outBlob;
    if (cfg.vsrc === "burn" && !H.state.outBlob) { cfg.vsrc = "orig"; $("tgVidSrc").value = "orig"; }
    whatUi();
    var k = projectKey() + "|" + (H.state.cur || "");
    if (k !== capKey || !capDirty) { capKey = k; capDirty = false; $("tgCap").value = render(cfg.tpl, info()); }
    histRender();
    sizeUi();
    seasonUi();
  }
  function cardInit() {
    $("tgWhat").addEventListener("click", function (e) {
      var b = e.target.closest ? e.target.closest("button[data-v]") : null; if (!b) return;
      cfg.what = b.getAttribute("data-v"); save(); whatUi(); sizeUi();
    });
    $("tgFmt").addEventListener("change", function () { cfg.fmt = this.value; save(); sizeUi(); });
    $("tgVidSrc").addEventListener("change", function () { cfg.vsrc = this.value; save(); sizeUi(); });
    $("tgCap").addEventListener("input", function () { capDirty = true; });
    $("tgSend").addEventListener("click", function () {
      var c = $("tgCap").value.trim(); if (c.length > CAP_MAX) c = c.slice(0, CAP_MAX);
      sendNow(cfg.what, { caption: c });
    });
    [$("tgNote"), $("tgHist")].forEach(function (el) {
      el.addEventListener("click", function (e) { var b = e.target.closest ? e.target.closest("[data-copy]") : null; if (b) copyText(b.getAttribute("data-copy")); });
    });
    $("tgCancel").addEventListener("click", function () { if (!job) return; job.cancelled = true; this.disabled = true; if (job.cur) job.cur.abort(); });
    $("tgRetry").addEventListener("click", function () {
      if (!lastFail || job) return;
      var f = lastFail;
      if (f.rec) { var r = OB.list.filter(function (x) { return x.id === f.rec; })[0]; if (r) obRun(r, true); return; }
      sendNow(f.what, f.opt);
    });
    $("tgOutList").addEventListener("click", function (e) {
      var g = e.target.closest ? e.target.closest("[data-ob-go]") : null, d = e.target.closest ? e.target.closest("[data-ob-del]") : null;
      if (g) { var r = OB.list.filter(function (x) { return x.id === g.getAttribute("data-ob-go"); })[0]; if (r && !job) { r.tries = Math.min(r.tries || 0, 7); obRun(r, true); } }
      if (d) obDel(d.getAttribute("data-ob-del"));
    });
    $("tgOutRun").addEventListener("click", async function () {
      if (job) return;
      var l = OB.list.slice();
      for (var i = 0; i < l.length; i++) { if (job || !online()) break; if (l[i].st !== "run") await obRun(l[i], true); }
    });
    $("tgOutClear").addEventListener("click", async function () {
      if (!OB.list.length) return;
      if (!(await (window.uiConfirm ? window.uiConfirm("همهٔ ارسال‌های ناتمام از صف پاک شوند؟ آنچه قبلاً به کانال رفته سر جایش می‌ماند.", { title: "پاک کردن صف ارسال", ok: "پاک کن", danger: true }) : Promise.resolve(confirm("?"))))) return;
      var ids = OB.list.filter(function (r) { return r.st !== "run"; }).map(function (r) { return r.id; });
      for (var i = 0; i < ids.length; i++) await obDel(ids[i]);
    });
    seasonInit();
  }

  /* ---------- settings page ---------- */
  function limitUi() {
    var s = server(), el = $("tgLimitInfo"), warn = "";
    if (/^http:\/\//i.test(s) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(s) && location.protocol === "https:")
      warn = " — هشدار: آدرس http است و مرورگر از صفحهٔ HTTPS به آن وصل نمی‌شود (mixed content). سرور را با HTTPS راه بیندازید.";
    el.textContent = (isCloud(s) ? "سرور ابری تلگرام · حد هر فایل ۵۰ مگابایت" : "سرور شخصی «" + hostOf(s) + "» · حد هر فایل ۲۰۰۰ مگابایت (اگر سرور در حالت local اجرا شود)") + warn;
    el.classList.toggle("is-bad", !!warn);
  }
  function setInit() {
    $("tgToken").value = cfg.token; $("tgChat").value = cfg.chat; $("tgServer").value = cfg.server === CLOUD ? "" : cfg.server;
    $("tgTpl").value = cfg.tpl; $("tgAuto").checked = !!cfg.auto; $("tgAutoQueue").checked = !!cfg.autoQueue;
    $("tgSecret").value = cfg.secret; $("tgBotLink").checked = !!cfg.botLink; $("tgLinkBtn").checked = !!cfg.linkBtn; $("tgBtnText").value = cfg.btnText; $("tgLinkDays").value = cfg.linkDays ? String(cfg.linkDays) : "";
    function bind(id, key, norm) {
      var el = $(id);
      var take = function () { var v = el.type === "checkbox" ? el.checked : el.value; if (norm) v = norm(v); if (cfg[key] !== v) { cfg[key] = v; if (key === "token" || key === "server") cfg.botName = ""; if (key === "token" || key === "chat" || key === "server") cfg.chatTitle = ""; save(); } limitUi(); };
      el.addEventListener(el.type === "checkbox" ? "change" : "input", take);
      /* show the cleaned-up value once the field is left (t.me/x → @x; the default server stays as the placeholder) */
      if (norm && el.type !== "checkbox") el.addEventListener("change", function () { if (!el.value.trim()) return; el.value = key === "server" && cfg.server === CLOUD ? "" : cfg[key]; });
    }
    bind("tgToken", "token", function (v) { return String(v).trim(); });
    bind("tgChat", "chat", function (v) { return normChat(v); });
    bind("tgServer", "server", normServer);
    bind("tgTpl", "tpl");
    bind("tgAuto", "auto"); bind("tgAutoQueue", "autoQueue");
    bind("tgSecret", "secret", function (v) { return String(v).trim(); });
    bind("tgBotLink", "botLink"); bind("tgLinkBtn", "linkBtn"); bind("tgBtnText", "btnText");
    $("tgResume").checked = cfg.resume !== false; $("tgOutAuto").checked = cfg.outAuto !== false;
    bind("tgResume", "resume"); bind("tgOutAuto", "outAuto");
    bind("tgLinkDays", "linkDays", function (v) { var n = Math.floor(+String(v).replace(/[۰-۹]/g, function (d) { return "۰۱۲۳۴۵۶۷۸۹".indexOf(d); }) || 0); return n > 0 ? Math.min(n, 3650) : 0; });
    $("tgSecretNew").addEventListener("click", async function () {
      if (secretOk(cfg.secret) && !(await (window.uiConfirm ? window.uiConfirm("کلید تازه همهٔ لینک‌های ربات قبلی را باطل می‌کند (تا وقتی LINK_SECRET سرور را هم عوض کنید). ادامه می‌دهید؟", { title: "کلید امضای تازه", ok: "ساختن کلید تازه", danger: true }) : Promise.resolve(confirm("?"))))) return;
      cfg.secret = newSecret(); save(); $("tgSecret").value = cfg.secret; secretUi();
    });
    $("tgSecretCopy").addEventListener("click", function () { if (secretOk(cfg.secret)) copyText("LINK_SECRET=" + cfg.secret); });
    $("tgSecret").addEventListener("input", secretUi);
    secretUi();
    $("tgTokenShow").addEventListener("click", function () {
      var on = $("tgToken").type === "password";
      $("tgToken").type = on ? "text" : "password";
      this.textContent = on ? "پنهان" : "نمایش"; this.setAttribute("aria-pressed", on ? "true" : "false");
    });
    $("tgTest").addEventListener("click", testConn);
    $("tgLogout").addEventListener("click", logOutCloud);
    limitUi();
  }
  function secretUi() {
    var el = $("tgSecretInfo"); if (!el) return;
    el.textContent = secretOk(cfg.secret) ? "این خط را در فایل .env ربات آپلودر روی سرور بگذارید: LINK_SECRET=" + cfg.secret : "کلید هنوز ساخته نشده (یا کوتاه‌تر از ۱۶ نویسه است)؛ بدون آن لینک ربات ساخته نمی‌شود.";
    el.classList.toggle("is-bad", !secretOk(cfg.secret));
  }
  async function testConn() {
    var note = $("tgTestNote"), btn = $("tgTest");
    if (!tokenOk(cfg.token)) { setNote(note, "توکن ربات کامل نیست؛ باید شبیه ‎123456789:AAE…‎ باشد (از ‎@BotFather‎).", true); return; }
    var chat = normChat(cfg.chat);
    btn.disabled = true; setNote(note, "در حال آزمایش اتصال به " + hostOf(server()) + "…");
    try {
      var me = await call("getMe");
      cfg.botName = me.username || ""; save();
      var lines = ["✓ ربات: " + (me.first_name || "") + (me.username ? " (‎@" + me.username + "‎)" : "") + " روی " + (isCloud() ? "سرور ابری تلگرام" : "سرور شخصی " + hostOf(server()))];
      if (!chat) { lines.push("کانال یا گروه هنوز وارد نشده."); setNote(note, lines.join("\n"), true); return; }
      var ch = await call("getChat", { chat_id: chat });
      cfg.chatTitle = ch.title || (ch.username ? "@" + ch.username : String(ch.id)); save();
      var kind = ch.type === "channel" ? "کانال" : ch.type === "private" ? "گفتگوی خصوصی" : "گروه";
      lines.push("✓ " + kind + ": " + cfg.chatTitle + (ch.username ? " (عمومی، ‎@" + ch.username + "‎)" : " (خصوصی، شناسه ‎" + ch.id + "‎)"));
      var bad = false;
      if (ch.type !== "private") {
        try {
          var mem = await call("getChatMember", { chat_id: chat, user_id: me.id });
          if (mem.status === "creator" || mem.status === "administrator") {
            if (ch.type === "channel" && mem.can_post_messages === false) { bad = true; lines.push("✗ ربات ادمین است ولی اجازهٔ «Post Messages» ندارد؛ در تنظیمات ادمین‌های کانال روشنش کنید."); }
            else lines.push("✓ ربات ادمین است و می‌تواند پیام بفرستد.");
          } else if (ch.type === "channel") { bad = true; lines.push("✗ ربات در این کانال ادمین نیست. کانال › Administrators › Add Admin › ربات را اضافه و «Post Messages» را روشن کنید."); }
          else if (mem.status === "left" || mem.status === "kicked") { bad = true; lines.push("✗ ربات عضو این گروه نیست."); }
          else lines.push("✓ ربات عضو گروه است.");
        } catch (e) { bad = true; lines.push("✗ " + (e.fa || String(e))); }
      }
      lines.push("حد هر فایل: " + (isCloud() ? "۵۰ مگابایت" : "تا ۲۰۰۰ مگابایت"));
      setNote(note, lines.join("\n"), bad);
    } catch (e) {
      setNote(note, (e && e.fa) || "آزمایش ممکن نشد: " + String((e && e.message) || e), true);
    } finally { btn.disabled = false; note.style.whiteSpace = "pre-line"; try { cardUi(); } catch (e) { zfQuiet(e); } }
  }
  async function logOutCloud() {
    var note = $("tgMoveNote");
    if (!tokenOk(cfg.token)) { setNote(note, "اول توکن ربات را بالا وارد کنید.", true); return; }
    var ok = await (window.uiConfirm ? window.uiConfirm("ربات از سرور ابری تلگرام (api.telegram.org) خارج می‌شود تا روی سرور Bot API شخصی کار کند. تا ۱۰ دقیقه نمی‌توانید آن را به سرور ابری برگردانید و هر برنامهٔ دیگری که با api.telegram.org از این ربات استفاده می‌کند از کار می‌افتد. ادامه می‌دهید؟", { title: "انتقال ربات به سرور شخصی", ok: "خروج از سرور ابری", danger: true }) : Promise.resolve(window.confirm("logOut?")));
    if (!ok) return;
    $("tgLogout").disabled = true; setNote(note, "در حال خروج ربات از api.telegram.org…");
    try {
      await call("logOut", {}, CLOUD);
      setNote(note, "ربات از سرور ابری خارج شد. حالا آدرس سرور شخصی را در بالا وارد کنید و «آزمایش اتصال» را بزنید." + (isCloud() ? " (آدرس سرور هنوز api.telegram.org است.)" : ""), isCloud());
      H.logRun("تلگرام: ربات از api.telegram.org خارج شد (logOut).");
    } catch (e) { setNote(note, (e && e.fa) || String(e), true); }
    finally { $("tgLogout").disabled = false; }
  }

  /* ---------- «اتصال به ربات» (settings) ---------- */
  function botNote(t, bad) { setNote($("tgBotNote"), t, bad); }
  function botUi() {
    if (!$("tgBotCard")) return;
    var on = botOn(), inf = botInfo();
    $("tgBotForm").hidden = on; $("tgBotOn").hidden = !on;
    if ($("tgAdvNote")) $("tgAdvNote").hidden = !on;
    if (on) {
      var parts = ["متصل به ربات " + (botName() ? "‎@" + botName() + "‎" : "") + (cfg.bot.n ? " («" + cfg.bot.n + "»)" : "") + " روی " + hostOf(cfg.bot.u)];
      if (inf) parts.push("حد هر فایل " + limitFa() + (inf.features.translate ? " · ترجمه با اعتبار ربات فعال است" : ""));
      parts.push(cfg.bot.at ? "آخرین بررسی: " + H.faTime(cfg.bot.at) + (cfg.bot.err ? " — " + cfg.bot.err : " ✓") : "هنوز بررسی نشده");
      var st = $("tgBotStatus"); st.textContent = parts.join(" · "); st.classList.toggle("is-bad", !!cfg.bot.err);
      var sel = $("tgBotChan"), l = (inf && inf.channels) || [], cur = botChan();
      sel.innerHTML = "";
      l.forEach(function (c) { sel.appendChild(new Option(c.title + " (" + c.id + ")", String(c.id))); });
      if (!l.length) sel.appendChild(new Option(cur != null ? String(cur) : "ربات کانالی معرفی نکرده", cur != null ? String(cur) : ""));
      sel.value = cur != null ? String(cur) : "";
      sel.disabled = l.length < 2;
    }
    trOpt();
  }
  /* the «ترجمه با اعتبار ربات» choice in «موتور ترجمه» (index.html) only while a bot that offers it is connected */
  function trOpt() {
    var o = $("trEngineBot"), sel = $("trEngine"); if (!o || !sel) return;
    var ok = botOn() && !!(botInfo() && botInfo().features.translate);
    o.hidden = !ok; o.disabled = !ok;
    o.textContent = "ترجمه با اعتبار ربات" + (botName() ? " ‎@" + botName() + "‎" : "");
    /* on Android the API key is read from the vault a moment after start: the saved choice is kept until then */
    if (!ok && sel.value === "bot" && !(window.zfVault && !vaultReady)) { sel.value = "online"; sel.dispatchEvent(new Event("change")); }
  }
  async function botCheck(quiet) {
    if (!botOn()) return false;
    var b = $("tgBotCheck"); if (b) b.disabled = true;
    try {
      var inf = await botApi(null).info();
      cfg.bot.info = inf; cfg.bot.at = Date.now(); cfg.bot.err = ""; save();
      if (!quiet) botNote("✓ اتصال برقرار است: ربات ‎@" + inf.bot.username + "‎ با " + fa(inf.channels.length) + " کانال.");
      return true;
    } catch (e) {
      var be = e && e.name === "BotApiError";
      /* a network problem keeps the last known info; a refused key is shown as it is */
      cfg.bot.at = Date.now(); cfg.bot.err = be ? e.fa : String((e && e.message) || e); save();
      if (!quiet) botNote(cfg.bot.err, true);
      return false;
    } finally { if (b) b.disabled = false; botUi(); try { cardUi(); } catch (x) { zfQuiet(x); } }
  }
  async function botConnect() {
    var code = $("tgBotCode").value, base = $("tgBotBase").value, key = $("tgBotKey").value, c, btn = $("tgBotConnect");
    try { c = String(code).trim() ? Z.parseAny(code) : Z.parseFields(base, key); }
    catch (e) { botNote(e.fa || String(e), true); return; }
    btn.disabled = true; botNote("در حال اتصال به " + hostOf(c.u) + "…");
    try {
      var inf = await botApi(null, c).info();
      cfg.bot = { u: c.u, n: c.n || "", info: inf, chan: Z.pickChannel(inf, null), at: Date.now(), err: "" };
      cfg.botKey = c.k; save();
      $("tgBotCode").value = ""; $("tgBotBase").value = ""; $("tgBotKey").value = "";
      botNote("✓ به ربات ‎@" + inf.bot.username + "‎ وصل شد" + (inf.channels.length ? "؛ کانال‌ها: " + inf.channels.map(function (x) { return x.title; }).join("، ") : "") + ". حالا «خروجی › ارسال به تلگرام» از راه ربات می‌فرستد.");
      H.logRun("تلگرام: به ربات ‎@" + inf.bot.username + "‎ روی " + hostOf(c.u) + " وصل شد.");
      setTimeout(obPump, 1500);
    } catch (e) {
      botNote((e && e.fa) || "اتصال ممکن نشد: " + String((e && e.message) || e), true);
    } finally { btn.disabled = false; botUi(); try { cardUi(); } catch (x) { zfQuiet(x); } }
  }
  async function botOff() {
    if (!botOn()) return;
    if (!(await (window.uiConfirm ? window.uiConfirm("اتصال برنامه به ربات ‎@" + botName() + "‎ قطع شود؟ کلید API از این دستگاه پاک می‌شود (برای باطل کردنش روی سرور، آن را در پنل ربات حذف کنید). ارسال‌های ناتمام در «صف ارسال» می‌مانند.", { title: "قطع اتصال", ok: "قطع اتصال", danger: true }) : Promise.resolve(confirm("?"))))) return;
    var who = botName();
    cfg.bot = null; cfg.botKey = ""; save();
    if (window.zfVault && !vaultReady) window.zfVault.set(KEY, JSON.stringify({ token: cfg.token || "", secret: cfg.secret || "", botKey: "" })).catch(function (e) { zfQuiet(e); });
    botNote("اتصال قطع شد.");
    H.logRun("تلگرام: اتصال به ربات" + (who ? " ‎@" + who + "‎" : "") + " قطع شد.");
    botUi(); try { cardUi(); } catch (x) { zfQuiet(x); }
  }
  /* a photo of the QR code from the bot's panel (the camera through the file picker; BarcodeDetector reads it) */
  async function botQr(file) {
    if (!file) return;
    try {
      var bmp = await createImageBitmap(file);
      var got = await new window.BarcodeDetector({ formats: ["qr_code"] }).detect(bmp);
      var t = got && got[0] && got[0].rawValue;
      if (!t) { botNote("در این عکس کد QR پیدا نشد؛ دوباره و نزدیک‌تر عکس بگیرید یا کد را کپی کنید.", true); return; }
      $("tgBotCode").value = t; botConnect();
    } catch (e) { botNote("خواندن QR ممکن نشد: " + String((e && e.message) || e), true); }
  }
  function botInit() {
    if (!$("tgBotCard")) return;
    if (!Z) { botNote("ماژول اتصال (zf-botapi.js) بار نشد؛ صفحه را دوباره باز کنید.", true); $("tgBotConnect").disabled = true; return; }
    $("tgBotConnect").addEventListener("click", botConnect);
    $("tgBotCode").addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); botConnect(); } });
    $("tgBotCheck").addEventListener("click", function () { botCheck(false); });
    $("tgBotOff").addEventListener("click", botOff);
    $("tgBotChan").addEventListener("change", function () {
      var v = this.value, l = (botInfo() && botInfo().channels) || [];
      var hit = l.filter(function (c) { return String(c.id) === v; })[0];
      if (cfg.bot) { cfg.bot.chan = hit ? hit.id : v; save(); try { cardUi(); } catch (x) { zfQuiet(x); } }
    });
    if (navigator.clipboard && navigator.clipboard.readText) {
      $("tgBotPaste").hidden = false;
      $("tgBotPaste").addEventListener("click", function () {
        navigator.clipboard.readText().then(function (t) { if (t && t.trim()) { $("tgBotCode").value = t.trim(); botConnect(); } else botNote("کلیپ‌بورد خالی است.", true); },
          function () { botNote("اجازهٔ خواندن کلیپ‌بورد داده نشد؛ کد را در کادر بچسبانید.", true); });
      });
    }
    if ("BarcodeDetector" in window && window.createImageBitmap) {
      $("tgBotQrBox").hidden = false;
      $("tgBotQr").addEventListener("change", function () { var f = this.files && this.files[0]; this.value = ""; botQr(f); });
    }
    /* the manual settings open by themselves only for someone who already uses them */
    if ($("tgAdv") && !botOn() && tokenOk(cfg.token)) $("tgAdv").open = true;
    botUi();
  }

  /* ---------- auto-send after a subtitle build ---------- */
  function buildDone(o) {
    if (!cfg.auto || (o && o.queue) || !ready()) return;
    setTimeout(function () {
      if (job || !H.state.segments.length) return;
      sendNow("sub", { auto: true }).then(function (ok) { if (ok) H.toast("زیرنویس خودکار به تلگرام فرستاده شد."); })
        .catch(function (e) { H.toast("ارسال خودکار به تلگرام ممکن نشد: " + ((e && e.fa) || e)); });
    }, 900);
  }

  /* «صف پردازش»: the queue awaits this after each episode, while that episode is still the open one */
  async function queueItemDone() {
    if (!cfg.auto || !cfg.autoQueue || !ready() || !H.state.segments.length) return null;
    if (job) return false;
    try { return await sendNow("sub", { auto: true }); } catch (e) { return false; }
  }

  /* ---------- «ارسال یکجای فصل» ---------- */
  var season = { run: false, stop: false };
  function epSent() { try { return JSON.parse(localStorage.getItem(EKEY) || "null") || {}; } catch (e) { return {}; } }
  function epSentSet(id, v) { var a = epSent(); a[id] = v; try { localStorage.setItem(EKEY, JSON.stringify(a)); } catch (e) { zfQuiet(e); } }
  function hasSubs(e) { return !!(e && e.data && e.data.segments && e.data.segments.some(function (x) { return String(x.text || x.original || "").trim(); })); }
  function seasonList() {
    var out = [], lib = H.lib ? H.lib() : null;
    if (!lib) return out;
    lib.series.forEach(function (s) {
      var by = {};
      s.episodes.forEach(function (e) { var k = e.season || 0; (by[k] = by[k] || []).push(e); });
      Object.keys(by).sort(function (a, b) { return a - b; }).forEach(function (k) {
        var eps = by[k].filter(hasSubs);
        if (eps.length) out.push({ key: s.id + "|" + k, s: s, season: +k, eps: eps });
      });
    });
    return out;
  }
  function seasonUi() {
    var sel = $("tgSeason"); if (!sel) return;
    var list = seasonList(), cur = sel.value;
    sel.innerHTML = "";
    list.forEach(function (x) { sel.appendChild(new Option(x.s.name + (x.season ? " · فصل " + fa(x.season) : "") + " (" + fa(x.eps.length) + " قسمت با زیرنویس)", x.key)); });
    if (!list.length) sel.appendChild(new Option("هیچ فصلی در کتابخانه زیرنویس ندارد", ""));
    if (cur && list.some(function (x) { return x.key === cur; })) sel.value = cur;
    sel.disabled = !list.length || season.run;
    var x = list.filter(function (y) { return y.key === sel.value; })[0], info = $("tgSeasonInfo");
    if (!x) { info.textContent = ""; $("tgSeasonSend").disabled = true; return; }
    var done = epSent(), already = x.eps.filter(function (e) { return done[e.id]; }).length;
    info.textContent = fa(x.eps.length) + " قسمت" + (already ? " · " + fa(already) + " قسمت قبلاً فرستاده شده" : "") + " · قالب " + cfg.fmt.toUpperCase() + " · بین هر قسمت ۳ ثانیه مکث (محدودیت تلگرام)";
    $("tgSeasonSend").disabled = season.run || !ready() || !!job;
  }
  /* ov: a custom set {key, s, season, eps} (selected episodes from the library) and the note element to report in */
  async function seasonRun(ov, noteEl) {
    var custom = ov && ov.eps && ov.s;
    var note = custom && noteEl ? noteEl : $("tgSeasonNote"), x = custom ? { key: ov.key, s: ov.s, season: ov.season || 0, eps: ov.eps.filter(hasSubs) } : seasonList().filter(function (y) { return y.key === $("tgSeason").value; })[0];
    if (!x || season.run || job) return;
    if (!ready()) { setNote(note, NEED_SET, true); return; }
    var done = epSent(), eps = $("tgSeasonSkip").checked ? x.eps.filter(function (e) { return !done[e.id]; }) : x.eps;
    var res = x.eps.filter(function (e) { return done[e.id] && eps.indexOf(e) < 0; }).map(function (e) { return { e: e, url: done[e.id].blink || done[e.id].link || "" }; });
    if (!eps.length) { setNote(note, res.length ? "همهٔ قسمت‌های این فصل قبلاً فرستاده شده‌اند؛ برای ارسال دوباره، تیک «دوباره نروند» را بردارید." : "قسمتی برای فرستادن نیست.", !res.length); return; }
    season.run = true; season.stop = false; $("tgSeasonStop").hidden = false; seasonUi();
    bgHold("tgseason", "ارسال فصل");
    var title = x.s.name + (x.season ? " · فصل " + fa(x.season) : ""), err = "";
    try {
      await H.forEachEp(eps.map(function (e) { return e.id; }), async function (pair, i) {
        if (season.stop) return false;
        if (i) { setNote(note, "مکث کوتاه برای محدودیت تلگرام…"); await new Promise(function (r) { setTimeout(r, 3000); }); if (season.stop) return false; }
        setNote(note, "قسمت " + fa(i + 1) + " از " + fa(eps.length) + ": " + H.epLabel(pair.s, pair.e));
        for (var a = 0; a < 2; a++) {
          try { await sendNow("sub", { auto: true, season: true, caption: render(cfg.tpl, info()) }); break; }
          catch (e) {
            if (e instanceof TgError && e.code === 429 && !a) { await new Promise(function (r) { setTimeout(r, 1000 * Math.max(3, e.retry || 10)); }); continue; }
            err = (e && e.fa) || String((e && e.message) || e); return false;
          }
        }
        if (!lastSent) { err = err || "ارسال نشد."; return false; }
        epSentSet(pair.e.id, { at: Date.now(), blink: lastSent.blink, link: lastSent.link });
        res.push({ e: pair.e, url: lastSent.blink || lastSent.link || "" });
      });
    } catch (e) {
      var m = String((e && e.message) || e);
      err = m === "busy" ? "تا پایان کار فعلی (ساخت یا استخراج) صبر کنید." : m === "loose" ? "کار فعلی در هیچ قسمتی ذخیره نشده؛ اول در «کتابخانه» آن را در یک قسمت بگذارید تا گم نشود." : m;
    }
    var idxMsg = "", sentN = res.length - x.eps.filter(function (e) { return done[e.id] && eps.indexOf(e) < 0; }).length;
    if (sentN > 0 && $("tgSeasonIdx").checked && !err && botOn()) idxMsg = " (در حالت اتصال به ربات، پست فهرست از برنامه فرستاده نمی‌شود.)";
    else if (sentN > 0 && $("tgSeasonIdx").checked && !err) {
      res.sort(function (a, b) { return (a.e.num || 0) - (b.e.num || 0); });
      var btns = res.filter(function (r) { return r.url; }).slice(0, 99).map(function (r) { return { text: H.epCode(r.e), url: r.url }; }), rows = [];
      for (var k = 0; k < btns.length; k += 4) rows.push(btns.slice(k, k + 4));
      try {
        await call("sendMessage", { chat_id: normChat(cfg.chat), text: "📺 " + title + "\nزیرنویس " + info().lang + " · " + fa(res.length) + " قسمت" + (btns.length ? "\nبرای دریافت، قسمت را بزنید:" : ""), reply_markup: rows.length ? { inline_keyboard: rows } : null });
        idxMsg = " پست فهرست هم فرستاده شد.";
      } catch (e) { idxMsg = " پست فهرست فرستاده نشد: " + ((e && e.fa) || e); }
    }
    setNote(note, (err ? "ارسال فصل نیمه‌کاره ماند: " + err + " " : season.stop ? "متوقف شد. " : "") + fa(sentN) + " قسمت فرستاده شد." + idxMsg, !!err);
    H.logRun("تلگرام · فصل «" + title + "»: " + sentN + " قسمت" + (err ? " · " + err : ""));
    season.run = false; $("tgSeasonStop").hidden = true; seasonUi();
    bgRel("tgseason");
    setTimeout(obPump, 2000);
  }
  function seasonInit() {
    if (!$("tgSeason")) return;
    $("tgSeason").addEventListener("change", seasonUi);
    $("tgSeasonSkip").addEventListener("change", seasonUi);
    $("tgSeasonSend").addEventListener("click", seasonRun);
    $("tgSeasonStop").addEventListener("click", function () { season.stop = true; this.hidden = true; });
  }

  function init() {
    if (!$("tgCard") || !$("tgSetCard")) return;
    setInit(); cardInit(); botInit();
    doc.addEventListener("zf:page", function (e) {
      var p = e.detail && e.detail.page;
      if (p === "export" || p === "tgsend") { cardUi(); obRender(); }
      if (p === "telegram") { limitUi(); botUi(); if (botOn() && Date.now() - (cfg.bot.at || 0) > 5 * 60000) botCheck(true); }
    });
    if (botOn()) setTimeout(function () { botCheck(true); }, 6000);
    cardUi();
    /* unfinished sends from before (closed app, lost network) */
    obLoad().then(function () {
      if (OB.list.length) H.logRun("تلگرام: " + fa(OB.list.length) + " ارسال ناتمام در «صف ارسال» است.");
      setTimeout(obPump, 8000);
    });
    OB.timer = setInterval(obPump, 60000);
  }
  vaultLoad();
  try { init(); } catch (e) { try { H.logRun("«ارسال به تلگرام» راه نیفتاد: " + String((e && e.message) || e)); } catch (x) { zfQuiet(x); } }
  window.ZTG = { bot: function () { return botOn() ? { username: botName(), translate: !!(botInfo() && botInfo().features.translate), channel: botChan() } : null; }, botTranslate: botTranslate, botCheck: botCheck,
    buildDone: buildDone, queueItemDone: queueItemDone, seasonRun: seasonRun, send: sendNow, outbox: function () { return OB.list.slice(); }, linkCode: linkCode, botLinkFor: botLinkFor, cfg: function () { return cfg; }, limit: limit, render: render, info: info, _errFa: errFa };
})();
