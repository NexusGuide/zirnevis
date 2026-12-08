/* زیرنویس فارسی — «ارسال به تلگرام»: subtitle and/or video of the current project to the user's own channel through their own bot.
   Settings page #/telegram (token, chat, Bot API server, caption template, auto-send) and the «ارسال به تلگرام» card in «خروجی».
   The token lives only in localStorage "zf-tg" on this device (not in zf-x6, so backups and Gist/Drive sync never carry it)
   and is only ever sent to the Bot API server the user entered (plus api.telegram.org for the one-time logOut button).
   Uploads go through XMLHttpRequest + FormData so there is a real progress bar and a cancel button.
   Cloud Bot API (api.telegram.org): 50 MB per file; a self-hosted telegram-bot-api in --local mode: up to 2000 MB. */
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
  var DEF = { token: "", chat: "", server: CLOUD, tpl: "{series} {episode}\n{title}\nزیرنویس {lang}", auto: false, autoQueue: false, what: "sub", fmt: "srt", vsrc: "orig", secret: "", botLink: true, linkBtn: true, btnText: "📥 دریافت از ربات" };
  var KEY = "zf-tg", HKEY = "zf-tg-sent", HMAX = 30, EKEY = "zf-tg-ep", TRIES = 3;

  var cfg = (function () { var o = {}; try { o = JSON.parse(localStorage.getItem(KEY) || "null") || {}; } catch (e) { zfQuiet(e); } return Object.assign({}, DEF, o); })();
  /* Android: the bot token and the link secret go to the Keystore vault (window.zfVault) and are kept out of localStorage.
     Until the vault has been read (a moment after start) saves keep the old full copy, so nothing is lost on the way. */
  var SECRET = ["token", "secret"], vaultReady = false;
  function save() {
    var o = cfg;
    if (window.zfVault && vaultReady) {
      o = Object.assign({}, cfg); SECRET.forEach(function (k) { delete o[k]; });
      window.zfVault.set(KEY, JSON.stringify({ token: cfg.token || "", secret: cfg.secret || "" })).catch(function (e) { zfQuiet(e); });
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
      try { secretUi(); cardUi(); } catch (e) { zfQuiet(e); }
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
  function limit() { return isCloud() ? LIMIT_CLOUD : LIMIT_LOCAL; }
  function hostOf(s) { try { return new URL(s).host; } catch (e) { return s; } }
  function normChat(v) {
    v = String(v || "").trim();
    var m = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{4,})\/?$/i.exec(v);
    if (m) return "@" + m[1];
    if (/^-?\d+$/.test(v) || !v) return v;
    return v.charAt(0) === "@" ? v : "@" + v;
  }
  function tokenOk(t) { return /^\d{4,}:[A-Za-z0-9_-]{30,}$/.test(String(t || "").trim()); }
  function ready() { return tokenOk(cfg.token) && !!normChat(cfg.chat); }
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
  function parseResp(status, text, srv) {
    var j = null;
    try { j = JSON.parse(text); } catch (e) { zfQuiet(e); }
    if (j && j.ok) return j.result;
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

  /* upload with progress; returns { promise, abort } */
  function upload(method, fields, field, blob, name, onProg) {
    var srv = server(), x = new XMLHttpRequest(), aborted = false;
    var p = new Promise(function (res, rej) {
      x.open("POST", apiUrl(method, srv));
      x.timeout = 0; /* large files through a slow link can take an hour */
      var fd = new FormData();
      Object.keys(fields).forEach(function (k) { if (fields[k] != null && fields[k] !== "") fd.append(k, typeof fields[k] === "object" ? JSON.stringify(fields[k]) : String(fields[k])); });
      fd.append(field, blob, name);
      if (x.upload) {
        x.upload.onprogress = function (e) { if (onProg) onProg(e.loaded, e.lengthComputable ? e.total : blob.size, false); };
        x.upload.onload = function () { if (onProg) onProg(blob.size, blob.size, true); };
      }
      x.onload = function () { try { res(parseResp(x.status, x.responseText, srv)); } catch (e) { rej(e); } };
      x.onerror = function () { rej(aborted ? new TgError(errFa(-1), -1) : new TgError(errFa(0, "", srv), 0, "network")); };
      x.onabort = function () { rej(new TgError(errFa(-1), -1)); };
      x.send(fd);
    });
    return { promise: p, abort: function () { aborted = true; try { x.abort(); } catch (e) { zfQuiet(e); } } };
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
  function histAdd(e) {
    var all = histAll(), k = projectKey(), l = all[k] = all[k] || [];
    l.unshift(e); if (l.length > HMAX) l.length = HMAX;
    try { localStorage.setItem(HKEY, JSON.stringify(all)); } catch (x) { zfQuiet(x); }
    histRender();
  }
  function msgLink(m) {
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

  /* ---------- send ---------- */
  function sizeErr(name, size, kind) {
    return (kind === "video" ? "حجم ویدیو" : "حجم فایل") + " «" + name + "» " + mb(size) + " مگابایت است؛ " +
      (isCloud() ? "سرور ابری تلگرام (api.telegram.org) حداکثر ۵۰ مگابایت می‌پذیرد. برای فایل‌های بزرگ‌تر (تا ۲۰۰۰ مگابایت) سرور Bot API شخصی را در «تنظیمات › تلگرام» وارد کنید."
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
  function chatName(m) { var c = m && m.chat; return c ? (c.title || (c.username ? "@" + c.username : String(c.id))) : normChat(cfg.chat); }

  /* a dropped connection, a 5xx from the proxy or a 429 is retried by itself (up to TRIES times) before the send fails */
  function transient(e) { return e instanceof TgError && (e.code === 0 || e.code === 429 || (e.code >= 500 && e.code <= 504)); }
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
    for (var a = 1; ; a++) {
      var lab = label + (a > 1 ? " · تلاش " + fa(a) + " از " + fa(TRIES) : "");
      progStart(lab);
      job.cur = upload(method, fields, field, it.blob, it.name, progMaker(lab));
      try { return await job.cur.promise; }
      catch (e) {
        if (!transient(e) || a >= TRIES || job.cancelled) throw e;
        var w = e.code === 429 ? Math.max(1, e.retry || 5) : [3, 10, 30][a - 1];
        H.logRun("تلگرام: " + (e.desc || e.fa) + " · تلاش دوباره بعد از " + w + " ثانیه");
        await waitSec(w, lab);
      }
    }
  }
  var lastFail = null, lastSent = null;
  function retryUi() { var b = $("tgRetryBox"); if (b) b.hidden = !lastFail; }

  async function sendNow(what, opt) {
    opt = opt || {};
    var note = $("tgNote");
    if (job) return false;
    lastSent = null;
    if (!ready()) { setNote(note, "اول توکن ربات و کانال را در «تنظیمات › تلگرام» وارد کنید.", true); return false; }
    var items = [], cap = opt.caption != null ? opt.caption : render(cfg.tpl, info());
    var skip = opt.skip || [];
    if ((what === "video" || what === "both") && skip.indexOf("video") < 0) {
      var v = await videoFile();
      if (!v) { setNote(note, cfg.vsrc === "burn" ? "هنوز ویدیوی با زیرنویس ساخته نشده؛ در «خروجی › ویدیو با زیرنویس» بسازید یا «ویدیوی اصلی پروژه» را انتخاب کنید." : "این پروژه ویدیو ندارد؛ در «ساخت» ویدیو را انتخاب کنید.", true); return false; }
      items.push({ kind: "video", blob: v.blob, name: v.name, v: v });
    }
    if ((what === "sub" || what === "both") && skip.indexOf("sub") < 0) {
      var s = subBlob();
      if (!s) { setNote(note, "زیرنویسی برای فرستادن نیست؛ اول زیرنویس بسازید یا وارد کنید.", true); return false; }
      items.push({ kind: "sub", blob: s.blob, name: s.name });
    }
    for (var i = 0; i < items.length; i++) if (items[i].blob.size > limit()) { setNote(note, sizeErr(items[i].name, items[i].blob.size, items[i].kind), true); return false; }
    setNote(note, ""); lastFail = null; retryUi();
    job = { cancelled: false, cur: null };
    var chat = normChat(cfg.chat), replyTo = opt.replyTo || 0, sent = (opt.prev || []).slice(), total = sent.length + items.length;
    try {
      for (var k = 0; k < items.length; k++) {
        if (job.cancelled) throw new TgError(errFa(-1), -1);
        var it = items[k], label = (total > 1 ? fa(sent.length + 1) + " از " + fa(total) + " · " : "") + (it.kind === "video" ? "ارسال ویدیو" : "ارسال زیرنویس");
        var c = it.kind === "sub" && total > 1 ? render("زیرنویس {lang}", info()) : cap;
        var base = { chat_id: chat, caption: c };
        if (replyTo) base.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
        var msg;
        if (it.kind === "video") {
          try {
            msg = await sendItem("sendVideo", Object.assign({}, base, videoFields(it.v)), "video", it, label);
          } catch (e) {
            /* sendVideo refused the file itself (codec, container): the same file as a plain document */
            if (!(e instanceof TgError) || e.code !== 400 || /chat|rights|member|admin|caption|reply/i.test(e.desc)) throw e;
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
      }
      progEnd();
      var blink = "", bErr = "";
      try { blink = await botLinkFor(sent.map(function (x) { return x.msg; })); } catch (e) { bErr = (e && e.fa) || String((e && e.message) || e); }
      if (blink && cfg.linkBtn) {
        try { await call("editMessageReplyMarkup", { chat_id: sent[0].msg.chat.id, message_id: sent[0].msg.message_id, reply_markup: { inline_keyboard: [[{ text: String(cfg.btnText || DEF.btnText).slice(0, 64), url: blink }]] } }); }
        catch (e) { H.logRun("تلگرام: دکمهٔ لینک ربات به پست اضافه نشد: " + ((e && e.desc) || e)); }
      }
      sent.slice().reverse().forEach(function (x) {
        histAdd({ at: x.at, kind: x.it.kind, name: x.it.name, size: x.it.blob.size, chat: chatName(x.msg), link: x.link.url, priv: !!x.link.priv, auto: !!opt.auto, blink: blink, cid: x.msg.chat.id, mid: x.msg.message_id });
      });
      var last = sent[sent.length - 1], l0 = sent[0].link;
      var txt = (sent.length > 1 ? "ویدیو و زیرنویس" : sent[0].it.kind === "video" ? "ویدیو" : "زیرنویس") + " به «" + esc(chatName(last.msg)) + "» فرستاده شد.";
      if (l0.url) txt += ' <a href="' + esc(l0.url) + '" target="_blank" rel="noopener">دیدن پیام' + (l0.priv ? " (فقط اعضا)" : "") + "</a>";
      if (blink) txt += '<br>لینک ربات: <a href="' + esc(blink) + '" target="_blank" rel="noopener" dir="ltr">' + esc(blink) + '</a> <button class="btn x-btn" type="button" data-copy="' + esc(blink) + '">کپی لینک</button>';
      else if (bErr) txt += "<br>لینک ربات ساخته نشد: " + esc(bErr);
      else if (cfg.botLink && !secretOk(cfg.secret)) txt += '<br><span class="x-count">برای لینک اختصاصی ربات، «کلید امضای لینک» را در <a href="#/telegram" data-page="telegram">تنظیمات › تلگرام</a> بسازید.</span>';
      setNote(note, txt, false, true);
      H.logRun("تلگرام: " + sent.map(function (s) { return s.it.name; }).join(" + ") + " → " + chatName(last.msg));
      lastSent = { blink: blink, link: l0.url, msg: sent[0].msg };
      return true;
    } catch (e) {
      progEnd();
      var fa0 = e instanceof TgError ? e.fa : "ارسال ممکن نشد: " + String((e && e.message) || e);
      if (sent.length) fa0 = "بخش اول فرستاده شد، ولی بقیه نه: " + fa0;
      setNote(note, fa0, !(e instanceof TgError && e.code === -1));
      if (!opt.auto && !opt.season) {
        lastFail = { what: what, opt: Object.assign({}, opt, { prev: sent.slice(), skip: sent.map(function (x) { return x.it.kind; }), replyTo: replyTo }) };
        retryUi();
      }
      H.logRun("تلگرام: " + fa0 + (e && e.desc ? " · " + e.desc : ""));
      if (opt.auto) throw e;
      return false;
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
    el.textContent = parts.join(" · ") + " · حد این سرور: " + (isCloud() ? "۵۰ مگابایت" : "۲۰۰۰ مگابایت") + (over ? " — ویدیو از حد سرور بزرگ‌تر است" : "");
    el.classList.toggle("is-bad", over);
  }
  function cardUi() {
    var ok = ready();
    $("tgNeedSet").hidden = ok;
    $("tgPill").textContent = ok ? (isCloud() ? "سرور ابری" : "سرور شخصی") : "تنظیم نشده";
    $("tgPill").classList.toggle("is-ok", ok);
    $("tgDest").textContent = ok ? "به «" + (cfg.chatTitle || normChat(cfg.chat)) + "» با ربات " + (cfg.botName ? "‎@" + cfg.botName + "‎" : "شما") + " از طریق " + hostOf(server()) + "." : "زیرنویس یا ویدیوی همین پروژه را با ربات خودتان به کانال بفرستید.";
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
    $("tgRetry").addEventListener("click", function () { if (!lastFail || job) return; var f = lastFail; sendNow(f.what, f.opt); });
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
    if (!ready()) { setNote(note, "اول توکن ربات و کانال را در «تنظیمات › تلگرام» وارد کنید.", true); return; }
    var done = epSent(), eps = $("tgSeasonSkip").checked ? x.eps.filter(function (e) { return !done[e.id]; }) : x.eps;
    var res = x.eps.filter(function (e) { return done[e.id] && eps.indexOf(e) < 0; }).map(function (e) { return { e: e, url: done[e.id].blink || done[e.id].link || "" }; });
    if (!eps.length) { setNote(note, res.length ? "همهٔ قسمت‌های این فصل قبلاً فرستاده شده‌اند؛ برای ارسال دوباره، تیک «دوباره نروند» را بردارید." : "قسمتی برای فرستادن نیست.", !res.length); return; }
    season.run = true; season.stop = false; $("tgSeasonStop").hidden = false; seasonUi();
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
    if (sentN > 0 && $("tgSeasonIdx").checked && !err) {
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
    setInit(); cardInit();
    doc.addEventListener("zf:page", function (e) { var p = e.detail && e.detail.page; if (p === "export" || p === "tgsend") cardUi(); if (p === "telegram") limitUi(); });
    cardUi();
  }
  vaultLoad();
  try { init(); } catch (e) { try { H.logRun("«ارسال به تلگرام» راه نیفتاد: " + String((e && e.message) || e)); } catch (x) { zfQuiet(x); } }
  window.ZTG = { buildDone: buildDone, queueItemDone: queueItemDone, seasonRun: seasonRun, send: sendNow, linkCode: linkCode, botLinkFor: botLinkFor, cfg: function () { return cfg; }, limit: limit, render: render, info: info, _errFa: errFa };
})();
