/* zf-botapi.js — pure, DOM-free client of the «ربات زیرنویس» connection API v1 (window.ZBA; module.exports under Node for
   tests/botapi.test.mjs). The owner's bot hands out one connection code from its panel («اتصال برنامه» › «کلید تازه»):
     zfb1.<base64url(JSON {"u": "<https base url>", "k": "<zfk_… api key>", "n": "<label>"})>
   or the same Base URL and API key as two values. With it the app never needs the bot token: everything goes through
     GET  /api/v1/info                         → bot, channels, limits, features
     POST /api/v1/uploads {name,size,mime,kind,caption?,channel?} → {id, chunk_size}
     PUT  /api/v1/uploads/<id>  Upload-Offset: n, raw bytes          → {offset}      (GET /api/v1/uploads/<id> → {offset, size})
     POST /api/v1/uploads/<id>/finish                                → {chat_id, message_id, link, post_url?}
     POST /api/v1/links {chat_id, message_ids, days?}                → {link}
     POST /api/v1/translate {segments:[{id,text}], src, settings}    → {job};  GET /api/v1/jobs/<job> → {status, progress, segments?, cost?}
   every request with Authorization: Bearer zfk_…; errors are {ok:false, error:"code", message:"<Persian>"}.
   Nothing here touches the page or storage. The network goes through an injectable fetch (or a transport function, which
   the page uses for XMLHttpRequest upload progress and its stall watchdog), and sleeping/clocks are injectable too. */
(function (root) {
  "use strict";

  var PREFIX = "zfb1.", API = "/api/v1", KB = 1024, MB = 1048576;
  var MIN_CHUNK = 256 * KB, MAX_CHUNK = 64 * MB, DEF_CHUNK = 8 * MB;

  /* ---------- errors ---------- */
  function BotApiError(status, code, message, extra) {
    this.name = "BotApiError";
    this.status = status || 0;           /* HTTP status; 0 = no answer (network); -1 = cancelled */
    this.code = code || "";              /* the server's error code, or ours: network, timeout, bad_code, bad_answer, cancelled */
    this.message = message || "";
    this.fa = this.message;              /* the Persian text shown to the user (same field name as the app's other errors) */
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) this[k] = extra[k];
  }
  BotApiError.prototype = Object.create(Error.prototype);
  BotApiError.prototype.constructor = BotApiError;

  var FA = {
    badCode: "کد اتصال درست نیست. کد را کامل (از «zfb1.» تا آخر) از پنل ربات کپی کنید، یا آدرس سرور و کلید API را جداگانه وارد کنید.",
    badBase: "آدرس سرور ربات درست نیست؛ باید با https:// شروع شود (مثل https://bot.example.com).",
    badKey: "کلید API درست نیست؛ کلید ربات با «zfk_» شروع می‌شود.",
    network: "به سرور ربات وصل نشد. اینترنت یا فیلترشکن را بررسی کنید؛ اگر مشکل ماند، روشن بودن سرور ربات را از مدیر آن بپرسید.",
    timeout: "سرور ربات در زمان مقرر جواب نداد؛ دوباره تلاش می‌شود.",
    filter: "به‌جای پاسخ سرور ربات، صفحهٔ فیلترینگ برگشت (10.10.34.x). فیلترشکن را روشن کنید.",
    cancelled: "کار لغو شد.",
    s401: "کلید API پذیرفته نشد (401). از پنل ربات «کلید تازه» بگیرید و دوباره وصل شوید.",
    s403: "این کلید API باطل شده است (403). از پنل ربات «کلید تازه» بگیرید و دوباره وصل شوید.",
    s404: "این آدرس، سرور «ربات زیرنویس» نیست یا نسخهٔ آن API نسخهٔ ۱ را ندارد (404).",
    s413: "فایل از حد مجاز سرور ربات بزرگ‌تر است (413).",
    s429: "سرور ربات موقتاً درخواست‌ها را محدود کرده (429)؛ کمی بعد دوباره تلاش می‌شود.",
    s5xx: "سرور ربات خطا داد ({s}). کمی بعد دوباره تلاش می‌شود.",
    other: "سرور ربات خطا داد ({s}).",
    badAnswer: "سرور ربات پاسخ نامعتبر داد.",
    jobFailed: "ترجمه روی سرور ربات انجام نشد.",
    jobTimeout: "ترجمه روی سرور ربات بیش از حد طول کشید؛ بعداً دوباره امتحان کنید."
  };

  /* ---------- base64url (UTF-8) ---------- */
  function bytesToB64u(bytes) {
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function b64uToBytes(s) {
    s = String(s || "");
    if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new Error("bad base64url");
    s = s.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function b64uEncode(str) { return bytesToB64u(new TextEncoder().encode(String(str))); }
  function b64uDecode(s) { return new TextDecoder("utf-8", { fatal: true }).decode(b64uToBytes(s)); }

  /* ---------- connection code / Base URL + key ---------- */
  function clean(s) { return String(s == null ? "" : s).replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim(); }
  function localHost(h) { return /^(localhost|127(\.\d+){3}|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|\[::1\])$/i.test(h); }
  /* "bot.example.com/" → "https://bot.example.com"; a pasted ".../api/v1" or ".../api/v1/info" is cut back to the root.
     https only, except http to this device or the local network (a test server). "" when it is not a usable address. */
  function normBase(u) {
    u = clean(u);
    if (!u) return "";
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = "https://" + u;
    var x;
    try { x = new URL(u); } catch (e) { return ""; }
    if (x.protocol !== "https:" && !(x.protocol === "http:" && localHost(x.hostname))) return "";
    if (x.username || x.password) return "";
    var path = x.pathname.replace(/\/+$/, "").replace(/\/api\/v1(\/.*)?$/i, "").replace(/\/+$/, "");
    return x.protocol + "//" + x.host + path;
  }
  function keyOk(k) { return /^zfk_[A-Za-z0-9_-]{16,200}$/.test(clean(k)); }
  function encodeCode(c) {
    var o = { u: normBase(c && c.u), k: clean(c && c.k), n: clean(c && c.n) };
    if (!o.u) throw new BotApiError(0, "bad_code", FA.badBase);
    if (!keyOk(o.k)) throw new BotApiError(0, "bad_code", FA.badKey);
    return PREFIX + b64uEncode(JSON.stringify(o));
  }
  /* the code may come with text around it (the whole bot message pasted, or the text of a QR code) */
  function parseCode(text) {
    var m = /zfb1\.([A-Za-z0-9_-]{8,})/.exec(clean(text));
    if (!m) throw new BotApiError(0, "bad_code", FA.badCode);
    var o;
    try { o = JSON.parse(b64uDecode(m[1])); } catch (e) { throw new BotApiError(0, "bad_code", FA.badCode); }
    if (!o || typeof o !== "object") throw new BotApiError(0, "bad_code", FA.badCode);
    var u = normBase(o.u), k = clean(o.k);
    if (!u) throw new BotApiError(0, "bad_code", FA.badBase);
    if (!keyOk(k)) throw new BotApiError(0, "bad_code", FA.badKey);
    return { u: u, k: k, n: clean(o.n).slice(0, 80) };
  }
  function parseFields(base, key) {
    if (/zfb1\./.test(String(base || "")) && !clean(key)) return parseCode(base);
    var u = normBase(base), k = clean(key);
    if (!u) throw new BotApiError(0, "bad_code", FA.badBase);
    if (!keyOk(k)) throw new BotApiError(0, "bad_code", FA.badKey);
    return { u: u, k: k, n: "" };
  }
  /* anything the user pasted: the code, or the bot's message with the Base URL and the key on their own lines */
  function parseAny(text) {
    var t = clean(text);
    if (/zfb1\./.test(t)) return parseCode(t);
    var k = /zfk_[A-Za-z0-9_-]{16,200}/.exec(t), u = /https?:\/\/[^\s"'<>]+/i.exec(t);
    if (k && u) return parseFields(u[0], k[0]);
    throw new BotApiError(0, "bad_code", FA.badCode);
  }

  /* ---------- upload math ---------- */
  function clampChunk(c) { c = Math.floor(+c || 0); if (!(c > 0)) c = DEF_CHUNK; return Math.max(MIN_CHUNK, Math.min(MAX_CHUNK, c)); }
  /* the next byte range to send from offset, or null when the file is all there */
  function nextRange(offset, size, chunk) {
    offset = Math.max(0, Math.floor(+offset || 0)); size = Math.max(0, Math.floor(+size || 0));
    if (offset >= size) return null;
    return { start: offset, end: Math.min(size, offset + clampChunk(chunk)) };
  }
  /* what the server says it has, kept inside [0, size] (a bad answer never makes us skip or repeat past the file) */
  function reconcile(serverOffset, size) {
    var o = Math.floor(+serverOffset);
    if (!isFinite(o) || o < 0) return 0;
    return Math.min(o, Math.max(0, Math.floor(+size || 0)));
  }
  function pct(loaded, total) { return total > 0 ? Math.max(0, Math.min(100, Math.floor(100 * loaded / total))) : 0; }
  /* worth trying again: no answer, a proxy/server hiccup, a rate limit, or an offset mismatch */
  function retryable(e) {
    if (!e || e.status === -1 || e.code === "cancelled") return false;
    if (e.code === "offline") return false;   /* the device itself is offline: the caller waits for the network instead */
    var s = +e.status || 0;
    return s === 0 || s === 408 || s === 409 || s === 425 || s === 429 || (s >= 500 && s <= 504);
  }
  function backoff(n, list) { list = list || [1000, 3000, 8000, 15000, 30000]; return list[Math.min(list.length - 1, Math.max(0, n - 1))]; }

  /* ---------- error mapping ---------- */
  function filterPage(status, text) { return /10\.10\.34\.(34|35|36)|peyvandha\.ir/i.test(String(text || "").slice(0, 4000)); }
  function errorFrom(status, j, text) {
    var msg = j && typeof j.message === "string" && j.message.trim() ? j.message.trim() : "";
    var code = (j && typeof j.error === "string" && j.error) || (status ? "http_" + status : "network");
    var extra = {};
    if (j && j.offset != null) extra.offset = j.offset;
    if (j && j.retry_after != null) extra.retry = +j.retry_after || 0;
    if (!j && filterPage(status, text)) return new BotApiError(451, "filter", FA.filter, extra);
    if (!msg) {
      if (status === 401) msg = FA.s401;
      else if (status === 403) msg = FA.s403;
      else if (status === 404) msg = FA.s404;
      else if (status === 413) msg = FA.s413;
      else if (status === 429) msg = FA.s429;
      else if (status >= 500) msg = FA.s5xx.replace("{s}", String(status));
      else msg = FA.other.replace("{s}", String(status));
    }
    return new BotApiError(status, code, msg, extra);
  }

  /* ---------- transport ---------- */
  /* transport(req) → Promise<{status, text}>; req = {method, url, headers, body, timeoutMs, size, onProgress}. It rejects only
     when there was no answer. The default one is fetch with an AbortController deadline. */
  function fetchTransport(fetchFn) {
    return function (req) {
      var f = fetchFn || root.fetch;
      if (typeof f !== "function") return Promise.reject(new BotApiError(0, "network", FA.network));
      var ctl = typeof AbortController !== "undefined" ? new AbortController() : null, timed = false, h = 0;
      if (ctl && req.timeoutMs > 0) h = setTimeout(function () { timed = true; try { ctl.abort(); } catch (e) { /* gone */ } }, req.timeoutMs);
      return Promise.resolve().then(function () {
        return f(req.url, { method: req.method, headers: req.headers, body: req.body, signal: ctl ? ctl.signal : undefined });
      }).then(function (r) {
        return r.text().then(function (t) { if (h) clearTimeout(h); if (req.onProgress && req.size) req.onProgress(req.size, req.size); return { status: r.status, text: t }; });
      }, function (e) {
        if (h) clearTimeout(h);
        throw timed ? new BotApiError(0, "timeout", FA.timeout) : (e instanceof BotApiError ? e : new BotApiError(0, "network", FA.network, { cause: String((e && e.message) || e) }));
      });
    };
  }

  /* ---------- client ---------- */
  /* o: {base, key, fetch?, transport?, timeoutMs?} (or a parsed code {u, k}) */
  function client(o) {
    o = o || {};
    var base = normBase(o.base || o.u), key = clean(o.key || o.k);
    if (!base) throw new BotApiError(0, "bad_code", FA.badBase);
    if (!keyOk(key)) throw new BotApiError(0, "bad_code", FA.badKey);
    var send = o.transport || fetchTransport(o.fetch), T = o.timeoutMs || 30000;
    function request(method, path, opt) {
      opt = opt || {};
      var headers = { "Authorization": "Bearer " + key, "Accept": "application/json" }, body = null;
      if (opt.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opt.json); }
      else if (opt.body != null) { headers["Content-Type"] = "application/octet-stream"; body = opt.body; }
      if (opt.headers) for (var k in opt.headers) headers[k] = opt.headers[k];
      return Promise.resolve().then(function () {
        return send({ method: method, url: base + API + path, headers: headers, body: body, timeoutMs: opt.timeoutMs != null ? opt.timeoutMs : T, size: opt.size || 0, onProgress: opt.onProgress || null });
      }).then(function (r) {
        var j = null;
        try { j = JSON.parse(r.text); } catch (e) { j = null; }
        if (r.status >= 200 && r.status < 300 && j && j.ok !== false) return j;
        if (r.status >= 200 && r.status < 300 && !j) {
          if (filterPage(r.status, r.text)) throw new BotApiError(451, "filter", FA.filter);
          throw new BotApiError(502, "bad_answer", FA.badAnswer);
        }
        throw errorFrom(r.status >= 200 && r.status < 300 ? 400 : r.status, j, r.text);
      }, function (e) {
        throw e instanceof BotApiError ? e : new BotApiError(0, "network", FA.network, { cause: String((e && e.message) || e) });
      });
    }
    function id(x) { return encodeURIComponent(String(x)); }
    return {
      base: base,
      request: request,
      info: function () { return request("GET", "/info").then(normInfo); },
      createUpload: function (meta) { return request("POST", "/uploads", { json: meta }); },
      uploadStatus: function (uid) { return request("GET", "/uploads/" + id(uid)); },
      putChunk: function (uid, offset, bytes, onProgress, timeoutMs) {
        var size = bytes && (bytes.size != null ? bytes.size : bytes.byteLength || bytes.length) || 0;
        return request("PUT", "/uploads/" + id(uid), { body: bytes, headers: { "Upload-Offset": String(offset) }, size: size, onProgress: onProgress, timeoutMs: timeoutMs != null ? timeoutMs : Math.max(T, 120000) });
      },
      finish: function (uid) { return request("POST", "/uploads/" + id(uid) + "/finish", { json: {}, timeoutMs: Math.max(T, 180000) }); },
      links: function (chatId, ids, days) { var b = { chat_id: chatId, message_ids: ids }; if (days) b.days = days; return request("POST", "/links", { json: b }); },
      translate: function (segments, src, settings) { return request("POST", "/translate", { json: { segments: segments, src: src || "en", settings: settings || {} } }); },
      job: function (jid) { return request("GET", "/jobs/" + id(jid)); }
    };
  }
  /* /info with every field the app reads in a safe shape */
  function normInfo(j) {
    var bot = j.bot || {}, ch = Array.isArray(j.channels) ? j.channels : [];
    var f = j.features || {};
    return {
      ok: true, version: String(j.version || ""),
      bot: { id: bot.id || 0, username: String(bot.username || "").replace(/^@/, "") },
      channels: ch.filter(function (c) { return c && c.id != null; }).map(function (c) { return { id: c.id, title: String(c.title || c.id) }; }),
      default_channel: j.default_channel != null ? j.default_channel : (ch[0] ? ch[0].id : null),
      link_ttl_days: +j.link_ttl_days || 0,
      max_upload_mb: +j.max_upload_mb || 0,
      features: { upload: f.upload !== false, links: f.links !== false, translate: !!f.translate }
    };
  }
  /* the saved channel when the server still lists it, else the server's default, else the first one */
  function pickChannel(info, saved) {
    var l = (info && info.channels) || [];
    if (saved != null && saved !== "" && l.some(function (c) { return String(c.id) === String(saved); })) return saved;
    if (info && info.default_channel != null) return info.default_channel;
    return l.length ? l[0].id : null;
  }

  /* ---------- resumable upload ----------
     o.state {id, chunk, offset, size} is the upload's place on the server; it is filled in as it goes and handed to o.onState
     each time so the caller can keep it (the send queue keeps it in IndexedDB): after a dropped link, a retry or an app
     restart, the same upload goes on from what the server already has (GET /uploads/<id>).
     A failed chunk is tried again up to o.retries times in a row (default 4) after asking the server where it is. */
  function uploadFile(api, blob, meta, o) {
    o = o || {};
    var st = o.state || {}, size = blob.size != null ? blob.size : blob.byteLength;
    var sleep = o.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var retries = o.retries == null ? 4 : o.retries;
    function cancelled() { return !!(o.cancelled && o.cancelled()); }
    function stop() { if (cancelled()) throw new BotApiError(-1, "cancelled", FA.cancelled); }
    function keep() { if (o.onState) try { o.onState(st); } catch (e) { /* caller's problem */ } }
    function prog(n, done) { if (o.onProgress) try { o.onProgress(n, size, !!done); } catch (e) { /* ui */ } }
    function slice(a, b) { return blob.slice(a, b); }
    return (async function () {
      var off = 0;
      stop();
      if (st.id && st.size === size) {
        try {
          var s0 = await api.uploadStatus(st.id);
          if (s0.size != null && +s0.size !== size) st.id = "";
          else { off = reconcile(s0.offset, size); if (o.onResume && off > 0) o.onResume(off); }
        } catch (e) {
          if (e.status === 404 || e.status === 410) st.id = "";   /* expired or finished on the server: a new upload */
          else throw e;
        }
      } else st.id = "";
      if (!st.id) {
        var c = await api.createUpload(meta);
        if (!c || !c.id || !/^[A-Za-z0-9_.:-]{1,128}$/.test(String(c.id))) throw new BotApiError(502, "bad_answer", FA.badAnswer);
        st.id = String(c.id); st.chunk = clampChunk(c.chunk_size); st.size = size; st.offset = 0; off = 0;
        keep();
      }
      var chunk = clampChunk(st.chunk), fails = 0, r;
      prog(off);
      while ((r = nextRange(off, size, chunk))) {
        stop();
        var base = r.start;
        try {
          var a = await api.putChunk(st.id, r.start, slice(r.start, r.end), function (l) { prog(base + l); });
          var got = reconcile(a.offset, size);
          if (got <= r.start) throw new BotApiError(409, "offset", "", { offset: got });
          off = got; fails = 0;
          st.offset = off; keep(); prog(off);
        } catch (e) {
          stop();
          if (!retryable(e)) throw e;
          if (++fails > retries) throw e;
          if (e.status === 409 && e.offset != null && reconcile(e.offset, size) !== r.start) { off = reconcile(e.offset, size); st.offset = off; keep(); continue; }
          await sleep(e.status === 429 && e.retry ? e.retry * 1000 : backoff(fails, o.backoff));
          stop();
          try { var s1 = await api.uploadStatus(st.id); off = reconcile(s1.offset, size); st.offset = off; keep(); }
          catch (e2) { if (!retryable(e2)) throw e2; }
        }
      }
      prog(size, true);
      for (var t = 1; ; t++) {
        stop();
        try { var fin = await api.finish(st.id); st.done = true; keep(); return fin; }
        catch (e) { if (!retryable(e) || t > retries) throw e; await sleep(backoff(t, o.backoff)); }
      }
    })();
  }

  /* ---------- translation with the bot's credit ----------
     segments [{id, text}] → one job; polled until it is done. Returns {map: {id: fa}, cost}. A few failed polls in a row
     (network) are waited out; the server's own Persian message is passed on (e.g. not enough credit). */
  function translateJob(api, segments, src, settings, o) {
    o = o || {};
    var sleep = o.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var now = o.now || function () { return Date.now(); };
    var poll = o.pollMs || 2000, maxPoll = o.maxPollMs || 10000, limit = o.timeoutMs || 45 * 60000, netMax = o.netRetries == null ? 10 : o.netRetries;
    function stop() { if (o.cancelled && o.cancelled()) throw new BotApiError(-1, "cancelled", FA.cancelled); }
    return (async function () {
      stop();
      var j = await api.translate(segments, src, settings);
      if (!j || !j.job) throw new BotApiError(502, "bad_answer", FA.badAnswer);
      if (o.onJob) o.onJob(j.job);
      var t0 = now(), wait = poll, bad = 0;
      for (;;) {
        await sleep(wait); stop();
        wait = Math.min(maxPoll, Math.round(wait * 1.3));
        if (now() - t0 > limit) throw new BotApiError(0, "job_timeout", FA.jobTimeout);
        var s;
        try { s = await api.job(j.job); bad = 0; }
        catch (e) { if (!retryable(e) || ++bad > netMax) throw e; continue; }
        if (o.onProgress) o.onProgress(Math.max(0, Math.min(1, +s.progress || 0)), s.status);
        if (s.status === "done") {
          var map = {};
          (s.segments || []).forEach(function (x) { if (x && x.id != null) map[String(x.id)] = String(x.fa == null ? "" : x.fa); });
          return { map: map, cost: s.cost, job: j.job };
        }
        if (s.status === "failed") throw new BotApiError(0, s.error || "job_failed", (typeof s.message === "string" && s.message.trim()) || FA.jobFailed, { job: j.job });
      }
    })();
  }
  /* a whole file: texts (one per cue) in jobs of o.batch lines (default 200); empty lines are not sent.
     o.cache (an object) keeps finished jobs by their first line so a retry does not pay twice. Returns an array like texts. */
  function translateAll(api, texts, src, settings, o) {
    o = o || {};
    var B = Math.max(1, o.batch || 200), cache = o.cache || {}, out = new Array(texts.length), done = 0, total = texts.length;
    return (async function () {
      for (var i0 = 0; i0 < texts.length; i0 += B) {
        var part = texts.slice(i0, i0 + B), key = "bot" + i0 + ":" + part.length;
        var segs = [];
        part.forEach(function (t, j) { var s = String(t == null ? "" : t).replace(/\s*\n\s*/g, " ").trim(); if (s) segs.push({ id: String(i0 + j), text: s }); });
        var map = cache[key];
        if (!map && segs.length) {
          var base = done;
          var r = await translateJob(api, segs, src, settings, Object.assign({}, o, { onProgress: function (f) { if (o.onProgress) o.onProgress(Math.min(total, base + Math.round(f * part.length)), total); } }));
          map = r.map; cache[key] = map;
          if (o.onCost && r.cost != null) o.onCost(r.cost);
        }
        part.forEach(function (_, j) { out[i0 + j] = (map && map[String(i0 + j)]) || ""; });
        done += part.length;
        if (o.onProgress) o.onProgress(done, total);
      }
      return out;
    })();
  }

  var ZBA = {
    PREFIX: PREFIX, MIN_CHUNK: MIN_CHUNK, MAX_CHUNK: MAX_CHUNK, DEF_CHUNK: DEF_CHUNK, FA: FA,
    BotApiError: BotApiError, b64uEncode: b64uEncode, b64uDecode: b64uDecode,
    normBase: normBase, keyOk: keyOk, encodeCode: encodeCode, parseCode: parseCode, parseFields: parseFields, parseAny: parseAny,
    clampChunk: clampChunk, nextRange: nextRange, reconcile: reconcile, pct: pct, retryable: retryable, backoff: backoff,
    errorFrom: errorFrom, fetchTransport: fetchTransport, client: client, normInfo: normInfo, pickChannel: pickChannel,
    uploadFile: uploadFile, translateJob: translateJob, translateAll: translateAll
  };
  root.ZBA = ZBA;
  if (typeof module !== "undefined" && module.exports) module.exports = ZBA;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this);
