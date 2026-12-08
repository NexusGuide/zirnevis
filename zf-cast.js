/* زیرنویس فارسی — zf-cast.js: «پخش روی تلویزیون» (#/cast, in «خروجی»).
   What works, honestly:
     1. A video with an http(s) link (MP4/WebM, HLS, DASH) → Chromecast through the Google Cast Web Sender SDK and the
        Default Media Receiver, with the current subtitles as a WebVTT track. The TV fetches both itself, so the subtitle must be
        at a public https address too: the user's own link, or a secret GitHub Gist made with the token of «پشتیبان › Gist»
        (experimental). A blob: or data: address cannot reach the TV.
        The Cast SDK works only in Chrome (Android or desktop), not inside the Android app's WebView, Firefox or Safari.
     2. A file on this device cannot be sent to a Chromecast from a web page (the TV cannot read the phone's files).
        What works: (a) the Remote Playback API on the video element where Chrome offers it (usually only for http(s) sources;
        text tracks do not travel, so burn the subtitles in first), (b) screen mirroring (Android «Cast / Smart View») of the
        full-screen player below, which shows the subtitles, (c) «خروجی › ویدیو» to burn the subtitles into an MP4,
        upload it anywhere with a direct link, and cast that link with (1).
   Everything is behind feature detection; nothing loads until this page is opened. */
(function () {
  "use strict";
  var H = window.ZCLOUD_HOST;
  if (!H) return;
  var doc = document;
  function $(id) { return doc.getElementById(id); }
  var fa = H.toFa;
  var KEY = "zf-cast", SDK = "https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1";
  var cfg = (function () { var o = {}; try { o = JSON.parse(localStorage.getItem(KEY) || "null") || {}; } catch (e) {} return Object.assign({ url: "", sub: "tr", host: "gist", vtt: "", gist: "", scale: 1.2 }, o); })();
  function save() { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} }
  function el(tag, cls, text) { var e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(text, cls) { var b = el("button", cls || "btn x-btn", text); b.type = "button"; return b; }
  function field(label, input) { var l = el("label", "x-field"); l.appendChild(el("span", null, label)); l.appendChild(input); return l; }

  var C = window.Capacitor, NATIVE = !!(C && typeof C.isNativePlatform === "function" && C.isNativePlatform());
  var UA = navigator.userAgent || "";
  var CHROME = !!window.chrome && /Chrome\/|CriOS/.test(UA) && !/Edg\/|OPR\//.test(UA) && !/; wv\)/.test(UA) && !NATIVE;
  var cast = { state: "idle", ok: null, session: null, media: null, tracksOn: true, timer: 0 };

  /* ---------- subtitles → WebVTT ---------- */
  function ts(t) {
    t = Math.max(0, +t || 0);
    var ms = Math.round(t * 1000), h = Math.floor(ms / 3600000); ms -= h * 3600000;
    var m = Math.floor(ms / 60000); ms -= m * 60000;
    var s = Math.floor(ms / 1000); ms -= s * 1000;
    return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s + "." + ("00" + ms).slice(-3);
  }
  function vttText(which) {
    var segs = H.state.segments || [];
    if (!segs.length) return "";
    var line = function (s) {
      var tr = String(s.text || "").trim(), or = String(s.original || "").trim();
      var t = which === "orig" ? or || tr : which === "dual" ? (tr && or && tr !== or ? tr + "\n" + or : tr || or) : tr || or;
      /* RTL text: a right-to-left mark keeps punctuation on the right side on receivers that ignore the language */
      return /[\u0600-\u06FF]/.test(t) ? t.split("\n").map(function (x) { return /[\u0600-\u06FF]/.test(x) ? "\u200F" + x : x; }).join("\n") : t;
    };
    return "WEBVTT\n\n" + segs.filter(function (s) { return s && s.end > s.start; }).map(function (s, i) {
      return (i + 1) + "\n" + ts(s.start) + " --> " + ts(s.end) + "\n" + line(s).replace(/-->/g, "→").replace(/\n{2,}/g, "\n") + "\n";
    }).join("\n");
  }
  function vttBlobUrl(which) { var t = vttText(which); return t ? URL.createObjectURL(new Blob([t], { type: "text/vtt" })) : ""; }
  function mimeFor(u) {
    var p = String(u || "").split(/[?#]/)[0].toLowerCase();
    if (/\.m3u8$/.test(p)) return "application/x-mpegurl";
    if (/\.mpd$/.test(p)) return "application/dash+xml";
    if (/\.webm$/.test(p)) return "video/webm";
    if (/\.mkv$/.test(p)) return "video/x-matroska";
    if (/\.mp3$/.test(p)) return "audio/mpeg";
    return "video/mp4";
  }
  function isHttp(u) { return /^https?:\/\/[^\s]+$/i.test(String(u || "").trim()); }

  /* the subtitle at a public address the TV can fetch */
  async function gistVtt(which) {
    var ds = H.ds && H.ds.cfg(), tok = ds && ds.token ? String(ds.token).trim() : "";
    if (!tok) throw new H.ApiError("برای ساختن نشانی عمومی زیرنویس، توکن GitHub (دسترسی gist) را در «تنظیمات › پشتیبان و همگام‌سازی» وارد کنید، یا نشانی VTT خودتان را بدهید.", "no gist token", 0);
    var text = vttText(which); if (!text) throw new H.ApiError("زیرنویسی باز نیست.", "no cues", 0);
    var body = { description: "zirnevis cast subtitle (temporary)", files: { "zirnevis-cast.vtt": { content: text } } };
    var hdr = { Authorization: "Bearer " + tok, Accept: "application/vnd.github+json", "Content-Type": "application/json" };
    var r = null;
    if (cfg.gist) { r = await fetch("https://api.github.com/gists/" + cfg.gist, { method: "PATCH", headers: hdr, body: JSON.stringify(body) }); if (r.status === 404) { cfg.gist = ""; r = null; } }
    if (!r) { body["public"] = false; r = await fetch("https://api.github.com/gists", { method: "POST", headers: hdr, body: JSON.stringify(body) }); }
    var d = null; try { d = await r.json(); } catch (e) {}
    if (!r.ok || !d || !d.files) throw new H.ApiError("ساخت Gist زیرنویس ممکن نشد (" + fa(r.status) + "). توکن باید دسترسی gist داشته باشد.", JSON.stringify(d || {}).slice(0, 200), r.status);
    cfg.gist = d.id; save();
    return d.files["zirnevis-cast.vtt"].raw_url;
  }

  /* ---------- Google Cast Web Sender SDK ---------- */
  var sdkP = null;
  function loadSdk() {
    if (sdkP) return sdkP;
    sdkP = new Promise(function (res) {
      if (!CHROME) { res(false); return; }
      if (window.cast && window.cast.framework) { res(true); return; }
      var done = false, fin = function (v) { if (!done) { done = true; res(v); } };
      window.__onGCastApiAvailable = function (ok) { fin(!!ok); };
      var s = doc.createElement("script"); s.src = SDK; s.async = true; s.onerror = function () { fin(false); };
      doc.head.appendChild(s);
      setTimeout(function () { fin(!!(window.cast && window.cast.framework)); }, 15000);
    }).then(function (ok) {
      cast.ok = ok;
      if (ok) {
        try {
          var ctx = window.cast.framework.CastContext.getInstance();
          ctx.setOptions({ receiverApplicationId: window.chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID, autoJoinPolicy: window.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED });
          ctx.addEventListener(window.cast.framework.CastContextEventType.SESSION_STATE_CHANGED, function (e) {
            var S = window.cast.framework.SessionState;
            if (e.sessionState === S.SESSION_ENDED) { cast.session = null; cast.media = null; setState("idle"); }
            else if (e.sessionState === S.SESSION_STARTED || e.sessionState === S.SESSION_RESUMED) { cast.session = ctx.getCurrentSession(); setState("connected"); }
          });
        } catch (e) { cast.ok = false; H.logRun("Cast SDK راه نیفتاد: " + String((e && e.message) || e).slice(0, 160)); }
      }
      paintCaps();
      return cast.ok;
    });
    return sdkP;
  }
  function devName() { try { return cast.session.getCastDevice().friendlyName || "تلویزیون"; } catch (e) { return "تلویزیون"; } }
  async function castLoad() {
    var url = $("cvUrl").value.trim(), which = $("cvSub").value, host = $("cvHost").value;
    hideErr();
    if (!isHttp(url)) { showErr("نشانی مستقیم ویدیو را بدهید (با http یا https شروع شود). فایل روی گوشی را نمی‌شود مستقیم به Chromecast فرستاد؛ راه‌های دیگر پایین همین صفحه است."); return; }
    cfg.url = url; cfg.sub = which; cfg.host = host; cfg.vtt = $("cvVtt").value.trim(); save();
    if (!(await loadSdk())) { showErr(capText().cast); return; }
    var vtt = "";
    if (which !== "none") {
      if (!(H.state.segments || []).length) { showErr("زیرنویسی باز نیست؛ «بدون زیرنویس» را انتخاب کنید یا اول زیرنویس را باز کنید."); return; }
      try {
        say("آماده کردن زیرنویس…");
        if (host === "url") { vtt = cfg.vtt; if (!/^https:\/\//i.test(vtt)) throw new H.ApiError("نشانی https فایل VTT را بدهید (با «دانلود VTT» بگیرید و جایی بگذارید که لینک مستقیم بدهد).", "no vtt url", 0); }
        else vtt = await gistVtt(which);
      } catch (e) { var er = H.errOf(e, "زیرنویس آماده نشد."); showErr(er.fa, er.raw); return; }
    }
    try {
      var ctx = window.cast.framework.CastContext.getInstance();
      say("انتخاب تلویزیون…");
      if (!ctx.getCurrentSession()) await ctx.requestSession();
      cast.session = ctx.getCurrentSession();
      if (!cast.session) throw new Error("no session");
      var M = window.chrome.cast.media, info = new M.MediaInfo(url, mimeFor(url));
      info.streamType = M.StreamType.BUFFERED;
      info.metadata = new M.GenericMediaMetadata(); info.metadata.title = H.baseName ? H.baseName() : "زیرنویس فارسی";
      if (vtt) {
        var tr = new M.Track(1, M.TrackType.TEXT);
        tr.trackContentId = vtt; tr.trackContentType = "text/vtt"; tr.subtype = M.TextTrackType.SUBTITLES;
        tr.name = which === "orig" ? "زبان اصلی" : which === "dual" ? "دوگانه" : "فارسی"; tr.language = which === "orig" ? "und" : "fa";
        info.tracks = [tr];
        var st = new M.TextTrackStyle(); st.backgroundColor = "#00000099"; st.foregroundColor = "#FFFFFFFF"; st.edgeType = M.TextTrackEdgeType.DROP_SHADOW; st.fontScale = +$("cvScale").value || 1.2;
        info.textTrackStyle = st;
      }
      var req = new M.LoadRequest(info); req.autoplay = true; req.currentTime = 0;
      if (vtt) req.activeTrackIds = [1];
      say("فرستادن به «" + devName() + "»…");
      await cast.session.loadMedia(req);
      cast.media = cast.session.getMediaSession(); cast.tracksOn = !!vtt;
      setState("playing");
      say("روی «" + devName() + "» پخش می‌شود" + (vtt ? " با زیرنویس" : "") + ".");
      H.logRun("پخش روی تلویزیون: " + url.replace(/\?.*$/, "") + (vtt ? " + زیرنویس" : ""));
    } catch (e) {
      var code = e && (e.code || e.message) || String(e);
      if (/cancel/i.test(code)) { say("انتخاب تلویزیون لغو شد."); return; }
      showErr(/receiver_unavailable|RECEIVER_UNAVAILABLE/i.test(code) ? "تلویزیون یا Chromecast در همین شبکهٔ وای‌فای پیدا نشد." : /load_failed|LOAD_FAILED|session_error/i.test(code) ? "تلویزیون نتوانست این ویدیو را باز کند. نشانی باید مستقیم و عمومی باشد (نه صفحهٔ وب)، قالبش MP4 (H.264/AAC)، WebM، HLS یا DASH باشد، و برای HLS/DASH و زیرنویس، سرور باید CORS را باز گذاشته باشد." : "پخش روی تلویزیون ممکن نشد.", String(code).slice(0, 200));
    }
  }
  function mediaCmd(fn) { var m = cast.media || (cast.session && cast.session.getMediaSession()); if (!m) return; cast.media = m; try { fn(m, window.chrome.cast.media); } catch (e) { H.logRun("فرمان تلویزیون: " + String((e && e.message) || e).slice(0, 120)); } }
  function setState(s) {
    cast.state = s;
    var on = s !== "idle", c = $("cvCtl"); if (c) c.hidden = !on;
    clearInterval(cast.timer);
    if (on) cast.timer = setInterval(function () {
      var m = cast.media, t = $("cvTime"); if (!m || !t) return;
      var sec = Math.floor(m.getEstimatedTime ? m.getEstimatedTime() : m.currentTime || 0);
      t.textContent = fa(Math.floor(sec / 60)) + ":" + fa(("0" + (sec % 60)).slice(-2)) + (m.playerState === "PAUSED" ? " · مکث" : "");
    }, 1000);
  }

  /* ---------- this device: Remote Playback API, full-screen player for screen mirroring ---------- */
  function remoteOk() { var v = doc.createElement("video"); return !!(v.remote && typeof v.remote.prompt === "function") && !NATIVE; }
  function presentOk() { return !!(window.PresentationRequest && navigator.presentation); }
  var player = null;
  function openPlayer(remote) {
    hideErr();
    var src = H.state.url || (isHttp($("cvUrl").value) ? $("cvUrl").value.trim() : "");
    if (!src) { showErr("اول در «ساخت» ویدیو را انتخاب کنید (یا بالا نشانی ویدیو را بدهید)."); return; }
    closePlayer();
    var wrap = el("div", "zf-cast-player"); wrap.style.cssText = "position:fixed;inset:0;z-index:9999;background:#000;display:flex;align-items:center;justify-content:center";
    var v = doc.createElement("video"); v.controls = true; v.playsInline = true; v.style.cssText = "width:100%;height:100%;object-fit:contain"; v.src = src;
    var which = $("cvSub").value, burl = which === "none" ? "" : vttBlobUrl(which);
    if (burl) { var tr = doc.createElement("track"); tr.kind = "subtitles"; tr.srclang = which === "orig" ? "und" : "fa"; tr.label = "زیرنویس"; tr.src = burl; tr.default = true; v.appendChild(tr); }
    var x = btn("بستن", "btn x-btn"); x.style.cssText = "position:absolute;top:12px;inset-inline-end:12px;z-index:2";
    x.addEventListener("click", closePlayer);
    wrap.appendChild(v); wrap.appendChild(x); doc.body.appendChild(wrap);
    player = { wrap: wrap, v: v, burl: burl };
    if (remote) {
      if (!v.remote) { showErr("Remote Playback در این مرورگر نیست."); return; }
      v.remote.prompt().then(function () { say("ویدیو به دستگاه انتخاب‌شده رفت (زیرنویس متنی با Remote Playback منتقل نمی‌شود؛ برای زیرنویس، نسخهٔ سوخته بسازید)."); })
        .catch(function (e) { showErr(e && e.name === "NotSupportedError" ? "Chrome این ویدیو را برای پخش روی دستگاه دیگر نمی‌پذیرد (معمولاً فایل‌های روی گوشی؛ فقط لینک http(s) کار می‌کند)." : e && e.name === "NotFoundError" ? "دستگاهی برای پخش پیدا نشد." : "Remote Playback انجام نشد.", e && (e.name + ": " + e.message)); });
    } else {
      try { (wrap.requestFullscreen || wrap.webkitRequestFullscreen).call(wrap); } catch (e) {}
      v.play().catch(function () {});
    }
  }
  function closePlayer() { if (!player) return; try { player.v.pause(); } catch (e) {} if (player.burl) URL.revokeObjectURL(player.burl); player.wrap.remove(); player = null; if (doc.fullscreenElement) try { doc.exitFullscreen(); } catch (e) {} }

  /* ---------- UI ---------- */
  function say(t) { var n = $("cvStatus"); if (n) { n.textContent = t; n.hidden = !t; } }
  function hideErr() { var e = $("cvError"); if (e) e.hidden = true; }
  function showErr(fa1, raw) { H.showError($("cvError"), fa1, raw); }
  function capText() {
    return {
      cast: NATIVE ? "در برنامهٔ اندروید (WebView) کتابخانهٔ Google Cast کار نمی‌کند. همین صفحه را در Chrome باز کنید (nexusguide.github.io/zirnevis)، یا از «آینه‌کردن صفحه» استفاده کنید."
        : !CHROME ? "Google Cast فقط در Chrome (اندروید یا کامپیوتر) کار می‌کند؛ این مرورگر آن را ندارد."
        : cast.ok === false ? "کتابخانهٔ Google Cast بارگذاری نشد (اینترنت، فیلتر یا مسدودکننده)." : cast.ok ? "آماده" : "در حال بررسی…",
      remote: remoteOk() ? "در دسترس (معمولاً فقط برای لینک http(s))" : "در این مرورگر نیست",
      present: presentOk() ? "مرورگر Presentation API دارد، ولی پخش فایل محلی با آن هم ممکن نیست" : "در این مرورگر نیست"
    };
  }
  function paintCaps() {
    var c = capText(), box = $("cvCaps"); if (!box) return;
    box.textContent = "";
    [["Google Cast (Chromecast)", c.cast, cast.ok === true], ["Remote Playback", c.remote, remoteOk()], ["Presentation API", c.present, false]].forEach(function (r) {
      var row = el("div", "x-btns"); row.appendChild(el("span", "x-badge" + (r[2] ? " x-badge--ok" : ""), r[0])); row.appendChild(el("span", "x-help", r[1])); box.appendChild(row);
    });
    var go = $("cvGo"); if (go) go.disabled = cast.ok === false || !CHROME;
    var rp = $("cvRemote"); if (rp) rp.hidden = !remoteOk();
  }
  function build() {
    var body = $("castBody"); if (!body || $("cvCard")) return;
    /* 1. link → Chromecast */
    var c1 = el("section", "x-card"); c1.id = "cvCard"; c1.setAttribute("aria-labelledby", "h-cv");
    var hr = el("div", "x-headrow"), h = el("h2", "x-card__title", "ویدیوی لینک‌دار روی Chromecast"); h.id = "h-cv"; hr.appendChild(h); c1.appendChild(hr);
    c1.appendChild(el("p", "x-help", "تلویزیون (Chromecast یا Google TV) خودش ویدیو و زیرنویس را از اینترنت می‌گیرد؛ پس ویدیو باید یک لینک مستقیم عمومی باشد (MP4، WebM، HLS ‎.m3u8 یا DASH ‎.mpd) و زیرنویس هم یک نشانی https. گوشی و تلویزیون باید در یک وای‌فای باشند."));
    var caps = el("div", "x-stack"); caps.id = "cvCaps"; c1.appendChild(caps);
    var u = doc.createElement("input"); u.className = "x-input x-mono"; u.id = "cvUrl"; u.type = "url"; u.inputMode = "url"; u.dir = "ltr"; u.placeholder = "https://example.com/video.mp4"; u.value = cfg.url; u.spellcheck = false;
    c1.appendChild(field("نشانی مستقیم ویدیو", u));
    var row = el("div", "x-row");
    var sub = doc.createElement("select"); sub.className = "x-select"; sub.id = "cvSub";
    [["tr", "زیرنویس فارسی (ترجمه)"], ["orig", "زبان اصلی"], ["dual", "دوگانه (فارسی + اصلی)"], ["none", "بدون زیرنویس"]].forEach(function (o) { sub.appendChild(new Option(o[1], o[0])); }); sub.value = cfg.sub;
    row.appendChild(field("زیرنویس", sub));
    var host = doc.createElement("select"); host.className = "x-select"; host.id = "cvHost";
    [["gist", "Gist مخفی GitHub (آزمایشی)"], ["url", "نشانی VTT خودم"]].forEach(function (o) { host.appendChild(new Option(o[1], o[0])); }); host.value = cfg.host;
    row.appendChild(field("نشانی عمومی زیرنویس", host));
    c1.appendChild(row);
    var vt = doc.createElement("input"); vt.className = "x-input x-mono"; vt.id = "cvVtt"; vt.type = "url"; vt.dir = "ltr"; vt.placeholder = "https://…/subtitle.vtt"; vt.value = cfg.vtt; vt.spellcheck = false;
    var vtF = field("نشانی https فایل VTT", vt); vtF.id = "cvVttRow"; c1.appendChild(vtF);
    var sc = doc.createElement("select"); sc.className = "x-select"; sc.id = "cvScale";
    [["1", "عادی"], ["1.2", "درشت"], ["1.5", "خیلی درشت"]].forEach(function (o) { sc.appendChild(new Option(o[1], o[0])); }); sc.value = String(cfg.scale || 1.2);
    c1.appendChild(field("اندازهٔ زیرنویس روی تلویزیون", sc));
    var acts = el("div", "x-actions"), go = btn("پخش روی تلویزیون", "x-primary"); go.id = "cvGo";
    var dv = btn("دانلود VTT"); dv.id = "cvDlVtt";
    acts.appendChild(go); acts.appendChild(dv); c1.appendChild(acts);
    var ctl = el("div", "x-btns"); ctl.id = "cvCtl"; ctl.hidden = true;
    var bPlay = btn("پخش / مکث"), bBack = btn("۱۰ ثانیه عقب"), bFwd = btn("۱۰ ثانیه جلو"), bSub = btn("زیرنویس روشن/خاموش"), bStop = btn("قطع اتصال", "btn x-btn x-danger"), tm = el("span", "x-count", ""); tm.id = "cvTime";
    [bPlay, bBack, bFwd, bSub, bStop, tm].forEach(function (b) { ctl.appendChild(b); });
    c1.appendChild(ctl);
    var st = el("p", "x-status", ""); st.id = "cvStatus"; st.setAttribute("aria-live", "polite"); st.hidden = true; c1.appendChild(st);
    var er = el("div", "x-error"); er.id = "cvError"; er.setAttribute("role", "alert"); er.hidden = true; c1.appendChild(er);
    body.appendChild(c1);

    /* 2. a file on this device */
    var c2 = el("section", "x-card"); c2.setAttribute("aria-labelledby", "h-cv2");
    var h2 = el("h2", "x-card__title", "فایل روی همین گوشی یا کامپیوتر"); h2.id = "h-cv2"; c2.appendChild(h2);
    c2.appendChild(el("p", "x-help", "یک صفحهٔ وب نمی‌تواند فایلِ روی گوشی را مستقیم به Chromecast بدهد (تلویزیون به حافظهٔ گوشی دسترسی ندارد). راه‌هایی که کار می‌کنند:"));
    var ol = el("ol", "x-help");
    ["آینه‌کردن صفحه: «پخش تمام‌صفحه با زیرنویس» را بزنید و از تنظیمات سریع اندروید «Cast / Smart View / Screen mirroring» را روشن کنید. زیرنویس روی تصویر دیده می‌شود.",
     "ویدیوی با زیرنویس سوخته: در «خروجی › ویدیو» یک MP4 با زیرنویس روی تصویر بسازید، آن را جایی با لینک مستقیم بگذارید (سرور خودتان، فضای ابری با لینک مستقیم) و لینکش را در کارت بالا بدهید.",
     "Remote Playback (فقط Chrome): اگر Chrome برای این ویدیو دستگاهی پیشنهاد کند، با دکمهٔ زیر فرستاده می‌شود؛ معمولاً فقط برای لینک http(s) و بدون زیرنویس متنی."].forEach(function (t) { ol.appendChild(el("li", null, t)); });
    c2.appendChild(ol);
    var a2 = el("div", "x-actions"), bFull = btn("پخش تمام‌صفحه با زیرنویس"), bRem = btn("Remote Playback"); bFull.id = "cvFull"; bRem.id = "cvRemote";
    var bBurn = el("a", "btn x-btn", "ساخت ویدیو با زیرنویس سوخته"); bBurn.href = "#/burn"; bBurn.setAttribute("data-page", "burn");
    a2.appendChild(bFull); a2.appendChild(bRem); a2.appendChild(bBurn); c2.appendChild(a2);
    body.appendChild(c2);

    /* 3. limits */
    var c3 = el("section", "x-card"); var d3 = el("details", "x-fold"); d3.appendChild(el("summary", null, "محدودیت‌ها")); var fb = el("div", "x-fold__body"); var ul = el("ul", "x-help");
    ["Google Cast فقط در Chrome کار می‌کند؛ نه در برنامهٔ اندروید (WebView)، Firefox یا Safari/iPhone.",
     "گیرندهٔ پیش‌فرض گوگل (Default Media Receiver) فقط MP4 (H.264/AAC)، WebM (VP8/VP9)، HLS و DASH را پخش می‌کند؛ MKV معمولاً پخش نمی‌شود.",
     "زیرنویس باید WebVTT در یک نشانی https باشد و سرورش CORS را اجازه دهد؛ نشانی blob: یا data: به تلویزیون نمی‌رسد. Gist مخفی برای این کار آزمایشی است و هر کس نشانی‌اش را داشته باشد زیرنویس را می‌بیند.",
     "برای HLS و DASH سرور ویدیو هم باید CORS را باز گذاشته باشد.",
     "قلم و جهت متن فارسی را خود تلویزیون انتخاب می‌کند؛ سبک زیرنویس برنامه (رنگ، قلم، جای زیرنویس) فقط در ویدیوی سوخته حفظ می‌شود."].forEach(function (t) { ul.appendChild(el("li", null, t)); });
    fb.appendChild(ul); d3.appendChild(fb); c3.appendChild(d3); body.appendChild(c3);

    var hostUi = function () { vtF.hidden = host.value !== "url" || sub.value === "none"; host.closest(".x-field").hidden = sub.value === "none"; };
    host.addEventListener("change", function () { cfg.host = host.value; save(); hostUi(); });
    sub.addEventListener("change", function () { cfg.sub = sub.value; save(); hostUi(); });
    sc.addEventListener("change", function () { cfg.scale = +sc.value; save(); });
    u.addEventListener("change", function () { cfg.url = u.value.trim(); save(); });
    vt.addEventListener("change", function () { cfg.vtt = vt.value.trim(); save(); });
    hostUi();
    go.addEventListener("click", function () { go.disabled = true; castLoad().finally(function () { go.disabled = cast.ok === false || !CHROME; }); });
    dv.addEventListener("click", function () {
      var t = vttText(sub.value === "none" ? "tr" : sub.value);
      if (!t) { showErr("زیرنویسی باز نیست."); return; }
      H.download(new Blob([t], { type: "text/vtt" }), (H.baseName ? H.baseName() : "subtitle") + ".vtt", $("cvStatus"), "اگر دانلود شروع نشد، مرورگر اجازهٔ دانلود نمی‌دهد.");
    });
    bPlay.addEventListener("click", function () { mediaCmd(function (m, M) { if (m.playerState === "PAUSED") m.play(new M.PlayRequest(), function () {}, function () {}); else m.pause(new M.PauseRequest(), function () {}, function () {}); }); });
    var seek = function (d) { mediaCmd(function (m, M) { var r = new M.SeekRequest(); r.currentTime = Math.max(0, (m.getEstimatedTime ? m.getEstimatedTime() : m.currentTime || 0) + d); m.seek(r, function () {}, function () {}); }); };
    bBack.addEventListener("click", function () { seek(-10); });
    bFwd.addEventListener("click", function () { seek(10); });
    bSub.addEventListener("click", function () { mediaCmd(function (m, M) { cast.tracksOn = !cast.tracksOn; m.editTracksInfo(new M.EditTracksInfoRequest(cast.tracksOn ? [1] : []), function () {}, function () {}); say(cast.tracksOn ? "زیرنویس روشن شد." : "زیرنویس خاموش شد."); }); });
    bStop.addEventListener("click", function () { try { window.cast.framework.CastContext.getInstance().endCurrentSession(true); } catch (e) {} cast.session = null; cast.media = null; setState("idle"); say("اتصال قطع شد."); });
    bFull.addEventListener("click", function () { openPlayer(false); });
    bRem.addEventListener("click", function () { openPlayer(true); });
    doc.addEventListener("keydown", function (e) { if (e.key === "Escape" && player) closePlayer(); });
    paintCaps();
  }
  function onPage() {
    build();
    if (sdkP == null && CHROME) loadSdk(); else paintCaps();
    var u = $("cvUrl"), su = $("mediaUrl") ? $("mediaUrl").value.trim() : ""; if (u && !u.value && su && isHttp(su)) u.value = su;
  }
  doc.addEventListener("zf:page", function (e) { if (e.detail && e.detail.page === "cast") onPage(); });
  /* opened straight at #/cast: the page event fired before this file loaded */
  setTimeout(function () { if (window.ZUI && window.ZUI.current && window.ZUI.current() === "cast") onPage(); }, 0);
  window.zfCast = { vtt: vttText, caps: capText, loadSdk: loadSdk, cast: castLoad };
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", build); else build();
})();
