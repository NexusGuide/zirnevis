/* ---------- «ZfVault»: secrets in the Android Keystore, and the in-app update notice ----------
   window.zfVault exists only inside the Android app: get(k) → Promise<string|null>, set(k, v), remove(k), info().
   The web app keeps its secrets in the WebView otherwise (IndexedDB vault / localStorage) exactly as before. */
(function () {
  "use strict";
  var C = window.Capacitor;
  if (!C || typeof C.isNativePlatform !== "function" || !C.isNativePlatform()) return;
  var V = typeof C.registerPlugin === "function" ? C.registerPlugin("ZfVault") : (C.Plugins && C.Plugins.ZfVault);
  if (!V) return;
  window.zfVault = {
    get: function (k) { return V.get({ key: k }).then(function (r) { return r && r.value != null ? String(r.value) : null; }); },
    set: function (k, v) { return V.set({ key: k, value: v == null ? null : String(v) }); },
    remove: function (k) { return V.remove({ key: k }); },
    info: function () { return V.info(); }
  };

  /* a newer APK on the rolling «android-latest» pre-release (its title ends with the build number = versionCode):
     checked at most once a day, shown once per build, never while offline or when GitHub is not reachable */
  var REL = "https://api.github.com/repos/NexusGuide/zirnevis/releases/tags/android-latest", LS_UPD = "zf-upd";
  function lsJ(k) { try { return JSON.parse(localStorage.getItem(k) || "null") || {}; } catch (e) { zfQuiet(e); return {}; } }
  function lsW(k, o) { try { localStorage.setItem(k, JSON.stringify(o)); } catch (e) { zfQuiet(e); } }
  async function updCheck() {
    var st = lsJ(LS_UPD);
    if (st.off || (st.at && Date.now() - st.at < 20 * 3600 * 1000) || navigator.onLine === false) return;
    var me = await window.zfVault.info(), have = +(me && me.versionCode) || 0;
    if (!have) return;
    var ac = window.AbortController ? new AbortController() : null, t = setTimeout(function () { if (ac) ac.abort(); }, 10000);
    var r;
    try { r = await fetch(REL, { headers: { Accept: "application/vnd.github+json" }, signal: ac ? ac.signal : undefined }); } finally { clearTimeout(t); }
    st.at = Date.now(); lsW(LS_UPD, st);
    if (!r.ok) return;
    var d = await r.json(), m = /#(\d+)\s*$/.exec(String(d.name || "")), latest = m ? +m[1] : 0;
    if (!latest || latest <= have || st.told === latest) return;
    st.told = latest; lsW(LS_UPD, st);
    var fa = function (n) { return String(n).replace(/\d/g, function (x) { return "۰۱۲۳۴۵۶۷۸۹"[x]; }); };
    var msg = "نسخهٔ تازهٔ اپ اندروید آماده است (ساخت " + fa(latest) + "؛ نسخهٔ شما " + fa(have) + "). از صفحهٔ انتشار، zirnevis-release.apk را بگیرید.";
    var bar = document.createElement("div");
    bar.className = "x-note"; bar.setAttribute("role", "status"); bar.dir = "rtl";
    bar.style.cssText = "position:fixed;inset-inline:12px;bottom:calc(76px + env(safe-area-inset-bottom));z-index:60;display:flex;gap:8px;align-items:center;flex-wrap:wrap;box-shadow:0 6px 24px rgba(0,0,0,.25)";
    var txt = document.createElement("span"); txt.textContent = msg; txt.style.flex = "1 1 220px";
    var go = document.createElement("a"); go.className = "btn x-btn x-primary"; go.textContent = "دریافت"; go.href = String(d.html_url || "https://github.com/NexusGuide/zirnevis/releases"); go.target = "_blank"; go.rel = "noopener";
    var no = document.createElement("button"); no.type = "button"; no.className = "btn x-btn"; no.textContent = "بعداً";
    var never = document.createElement("button"); never.type = "button"; never.className = "btn x-btn"; never.textContent = "دیگر نگو";
    no.onclick = function () { bar.remove(); };
    never.onclick = function () { var s2 = lsJ(LS_UPD); s2.off = 1; lsW(LS_UPD, s2); bar.remove(); };
    bar.appendChild(txt); bar.appendChild(go); bar.appendChild(no); bar.appendChild(never);
    document.body.appendChild(bar);
  }
  var go = function () { setTimeout(function () { updCheck().catch(zfQuiet); }, 8000); };
  if (document.readyState === "complete") go(); else window.addEventListener("load", go);
})();

/* zf-native.js (named so it never collides with Capacitor's own assets/native-bridge.js) — Android (Capacitor) glue for زیرنویس.
   In a normal browser this file does nothing: window.zfNative stays undefined and the web app runs unchanged.
   Inside the Android app it adds:
     - zfNative.hardsub(): the native hard-subtitle extractor (MediaCodec decoding + ML Kit / Tesseract OCR pool),
       returning the same result shape as the web hsExtract() so the editor, translation and export work unchanged;
     - downloads (<a download> with blob:/data:) saved to Download/Zirnevis;
     - navigator.share() with files through the Android share sheet;
     - the Android share sheet / "open with" → the same flow as the PWA's ?shared=1. */
(function () {
  "use strict";
  var C = window.Capacitor;
  if (!C || typeof C.isNativePlatform !== "function" || !C.isNativePlatform()) return;
  var P = typeof C.registerPlugin === "function" ? C.registerPlugin("NativeOcr") : (C.Plugins && C.Plugins.NativeOcr);
  if (!P) return;

  var LS_PRESET = "zf-native-preset", LS_ENGINE = "zf-native-engine";
  var ARABIC = { fas: 1, ara: 1, urd: 1, pus: 1, kur: 1, ckb: 1, uig: 1, snd: 1 };
  var LATIN = {};
  "eng fra deu spa ita por nld tur pol swe nor dan fin isl ces slk slv hrv bos srp_latn ron hun est lav lit cat glg eus vie ind msa tgl afr swa sqi aze uzb_latn gle cym mlt lat epo fil".split(" ").forEach(function (c) { LATIN[c] = 1; });
  var DEVA = { hin: 1, mar: 1, nep: 1, san: 1 };

  function lsGet(k, d) { try { return localStorage.getItem(k) || d; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { zfQuiet(e); } }
  function errMsg(e) { return String((e && (e.message || e.errorMessage)) || e).slice(0, 200); }
  function fa(n) { return String(n).replace(/\d/g, function (d) { return "۰۱۲۳۴۵۶۷۸۹"[d]; }); }
  function $(id) { return document.getElementById(id); }

  /* which native engine reads this Tesseract language code ("eng", "fas+eng", "chi_sim" …) */
  function engineFor(lang) {
    var codes = String(lang || "eng").split("+").filter(Boolean);
    if (!codes.length) codes = ["eng"];
    if (codes.some(function (c) { return ARABIC[c]; })) {
      var ar = codes.filter(function (c) { return ARABIC[c]; }), rest = codes.filter(function (c) { return !ARABIC[c]; });
      return { engine: "tess", tess: ar.concat(rest).join("+"), label: "موتور بومی اندروید (Tesseract چندرشته‌ای)" };
    }
    var ml = function (script) { return { engine: "mlkit", script: script, label: "موتور بومی اندروید (ML Kit)" }; };
    if (codes.some(function (c) { return /^chi_/.test(c); })) return ml("chinese");
    if (codes.indexOf("jpn") >= 0) return ml("japanese");
    if (codes.indexOf("kor") >= 0) return ml("korean");
    if (codes.some(function (c) { return DEVA[c]; })) return ml("devanagari");
    if (codes.every(function (c) { return LATIN[c]; })) return ml("latin");
    /* Cyrillic, Greek, Hebrew, Thai …: native Tesseract, model downloaded once */
    return { engine: "tess", tess: codes.join("+"), label: "موتور بومی اندروید (Tesseract چندرشته‌ای)" };
  }

  function b64of(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { var s = String(r.result || ""); res(s.slice(s.indexOf(",") + 1)); };
      r.onerror = function () { rej(r.error || new Error("read failed")); };
      r.readAsDataURL(blob);
    });
  }
  /* Blob → file in the app's cache (chunked through the bridge); key reuses an earlier complete copy */
  async function toTemp(blob, name, key, onFrac) {
    var o = await P.tempOpen({ name: name || "file", size: blob.size, key: key || "" });
    if (o.exists) return o.path;
    var CH = 3 * 1024 * 1024;
    for (var off = 0; off < blob.size; off += CH) {
      await P.tempWrite({ path: o.path, data: await b64of(blob.slice(off, off + CH)) });
      if (onFrac) onFrac(Math.min(1, (off + CH) / Math.max(1, blob.size)));
    }
    return o.path;
  }

  /* ---------- hard-subtitle extraction ---------- */
  var cur = null; /* running native job { id, paused } */
  async function hardsub(ctx) {
    var cfg = ctx.cfg, opt = ctx.opt || {}, f = ctx.file, hs = ctx.hs;
    if (!f || lsGet(LS_ENGINE, "auto") === "web") return null;
    var eng = engineFor(ctx.lang), preset = lsGet(LS_PRESET, "max");
    var job = { cues: [], cancel: false, native: true };
    hs.running = job; hs.lastJob = job;
    var stage = ctx.stage, isCancel = function () { return ctx.stopAsked() || job.cancel; };
    stage(eng.label + ": آماده‌سازی…", 0.01);
    var uri = null;
    try {
      var r = await P.findPicked({ name: f.name, size: f.size });
      uri = r && r.uri;
      if (!uri) {
        uri = await toTemp(f, f.name, f.name + "|" + f.size + "|" + (f.lastModified || 0), function (x) {
          if (isCancel()) throw ctx.cancelErr();
          stage("آماده‌سازی ویدیو برای موتور بومی… " + fa(Math.round(x * 100)) + "٪", 0.01 + 0.04 * x);
        });
      }
    } catch (e) {
      if (e && e.status === -1) throw e;
      ctx.log("موتور بومی: دسترسی به فایل ممکن نشد؛ موتور وب ادامه می‌دهد · " + errMsg(e));
      hs.running = null; return null;
    }
    var id = "hs" + Date.now(), dtWeb = 1 / (cfg.fps || 4), startSec = opt.from ? opt.from * dtWeb : 0;
    var byKey = {}, pauseSent = false, t0 = Date.now();
    cur = { id: id, paused: false }; pauseUi();
    var hP = await P.addListener("progress", function (p) {
      if (!p || p.id !== id) return;
      var txt = p.stage ? p.stage : (opt.preview ? "پیش‌نمایش · " : "") + eng.label + " · " + fa(Math.round(p.frac * 100)) + "٪ · " +
        fa(Math.round(p.decodeFps || 0)) + " فریم/ثانیه · " + fa(p.cues || 0) + " خط · خوانده " + fa(p.ocrDone || 0) + " از " + fa(p.ocrQueued || 0) +
        (p.paused ? " · مکث" : "");
      stage(txt, 0.05 + 0.93 * (p.frac || 0));
    });
    var hC = await P.addListener("cue", function (c) {
      if (!c || c.id !== id) return;
      var o = byKey[c.key];
      if (!o) { o = byKey[c.key] = { start: c.start, end: c.end, last: c.end, reads: [], pending: 0, pos: c.pos || null, thumb: null }; job.cues.push(o); job.cues.sort(function (a, b) { return a.start - b.start; }); }
      o.start = c.start; o.end = c.end; o.last = c.end; if (c.pos) o.pos = c.pos;
      o.reads = (c.reads || []).map(function (x) { return { text: ctx.clean(x.text, cfg.notes), conf: x.conf, w: x.w }; });
      ctx.render();
    });
    var cancelSent = false;
    var poll = setInterval(function () {
      if (isCancel()) { if (!cancelSent) { cancelSent = true; P.cancel({ id: id }); } }
      else if (opt.pausable && !pauseSent && ctx.pausing()) { pauseSent = true; P.cancel({ id: id }); }
    }, 200);
    var res;
    try {
      res = await P.start({
        id: id, uri: uri, region: cfg.region, ranges: [[startSec, 0]],
        engine: eng.engine, script: eng.script || "latin", tessLangs: eng.tess || "eng", preset: preset,
        pol: cfg.pol === "dark" ? "dark" : "light", sens: cfg.sens || 6, adaptive: !!cfg.adaptive,
        logo: cfg.logo !== false, logoPct: cfg.logoPct || 60, maxCues: opt.preview ? (cfg.prevN || 10) : 0
      });
    } catch (e) {
      if (isCancel()) throw ctx.cancelErr();
      ctx.log("موتور بومی اندروید ممکن نشد؛ موتور وب ادامه می‌دهد · " + errMsg(e));
      hs.running = null; return null;
    } finally {
      clearInterval(poll); cur = null; pauseUi();
      try { hP.remove(); hC.remove(); } catch (e) { zfQuiet(e); }
    }
    if (isCancel()) throw ctx.cancelErr();
    var cues = (res.cues || []).map(function (c) {
      return { start: c.start, end: c.end, last: c.end, pending: 0, pos: c.pos || null, thumb: null, reads: (c.reads || []).map(function (x) { return { text: ctx.clean(x.text, cfg.notes), conf: x.conf, w: x.w }; }) };
    });
    var paused = null;
    if (pauseSent && res.status === "cancelled") {
      /* parallel decoders stopped at different places: keep everything before the earliest one */
      var from = res.duration || 0;
      (res.remaining || []).forEach(function (r) { if (r[0] < from) from = r[0]; });
      cues = cues.filter(function (c) { return c.start < from; });
      paused = { from: Math.floor(from / dtWeb), N: Math.floor((res.duration || from) / dtWeb) };
    }
    if (res.width) { hs.vw = res.width; hs.vh = res.height; }
    var fin = ctx.finalize(cues, cfg, Math.max(0.04, 1 / (res.analysisFps || 25)));
    var sec = (Date.now() - t0) / 1000;
    ctx.log(eng.label + (eng.script ? " · " + eng.script : " · " + eng.tess) + " · پیش‌تنظیم " + preset + ": " + fa(res.frames) + " فریم در " + fa(sec.toFixed(1)) + " ثانیه (" +
      fa(Math.round(res.decodeFps || 0)) + " فریم/ثانیه)، " + fa(res.decoders) + " رمزگشا (" + (res.codecs || []).join("، ") + ")، " + fa(res.workers) + " رشتهٔ OCR، " +
      fa(res.ocrReads) + " خوانش" + (res.ocrErrors ? "، " + fa(res.ocrErrors) + " خطای OCR (" + (res.lastError || "") + ")" : "") + (res.warning ? " · هشدار: " + res.warning : ""));
    hs.running = null;
    return { cues: fin.cues, conf: fin.conf, dropped: fin.dropped, frames: res.frames, sec: sec, paused: paused, engine: eng.label };
  }

  /* instant pause/resume of the native job (the app's own «توقف» still stops and saves progress) */
  function pauseUi() {
    var b = $("hsNatPause");
    if (!b) return;
    b.hidden = !cur;
    b.textContent = cur && cur.paused ? "▶ ادامهٔ فوری" : "⏸ مکث فوری";
  }
  function togglePause() {
    if (!cur) return;
    cur.paused = !cur.paused;
    (cur.paused ? P.pause : P.resume).call(P, { id: cur.id });
    pauseUi();
  }

  /* ---------- UI: engine label, preset, Persian note ---------- */
  function uiInit() {
    var eng = $("hsEngine"), lang = $("hsLang");
    if (!eng || $("hsNatRow")) return;
    var row = eng.closest(".x-row") || eng.parentNode;
    var box = document.createElement("div");
    box.id = "hsNatRow";
    box.innerHTML =
      '<div class="x-row">' +
      '<label class="x-field"><span>سرعت و کیفیت (اندروید)</span><select class="x-select" id="hsNatPreset">' +
      '<option value="max">بیشترین کیفیت: همهٔ فریم‌ها، دو بار خواندن هر خط</option>' +
      '<option value="balanced">متعادل: ۱۲ فریم در ثانیه، دو خوانش</option>' +
      '<option value="fast">سریع‌ترین: ۶ فریم در ثانیه، یک خوانش</option></select></label>' +
      '<label class="x-field"><span>موتور اندروید</span><select class="x-select" id="hsNatEngine">' +
      '<option value="auto">بومی (سریع، پیشنهادی)</option><option value="web">همان موتور وب (Tesseract.js)</option></select></label>' +
      "</div>" +
      '<p class="x-help" id="hsNatNote" dir="rtl"></p>';
    row.parentNode.insertBefore(box, row.nextSibling);
    var ps = $("hsNatPreset"), es = $("hsNatEngine");
    ps.value = lsGet(LS_PRESET, "max"); es.value = lsGet(LS_ENGINE, "auto");
    ps.addEventListener("change", function () { lsSet(LS_PRESET, ps.value); note(); });
    es.addEventListener("change", function () { lsSet(LS_ENGINE, es.value); note(); });
    if (lang) lang.addEventListener("change", note);
    eng.addEventListener("change", note);
    function note() {
      var n = $("hsNatNote");
      if (eng.value === "vision") { n.textContent = "با «مدل تصویری پروفایل» خواندن متن با همان مدل انجام می‌شود (موتور بومی استفاده نمی‌شود)."; return; }
      if (es.value === "web") { n.textContent = "موتور وب انتخاب شده است؛ استخراج مثل نسخهٔ مرورگر انجام می‌شود."; return; }
      var v = lang ? lang.value : "auto";
      if (v === "auto") { n.textContent = "موتور بومی اندروید فعال است: برای لاتین، چینی، ژاپنی، کره‌ای و دوناگری «ML Kit» گوگل، و برای فارسی/عربی Tesseract بومی چندرشته‌ای (بسته به زبان مبدأ)."; return; }
      var e = engineFor(v);
      n.textContent = e.engine === "mlkit"
        ? "«" + e.label + "» — رمزگشایی سخت‌افزاری همهٔ فریم‌ها و چند خوانندهٔ موازی؛ معمولاً چندین برابر سریع‌تر از نسخهٔ وب."
        : "«" + e.label + "» — ML Kit گوگل خط فارسی و عربی را پشتیبانی نمی‌کند؛ برای این زبان‌ها Tesseract 5 با مدل‌های دقیق (best) به‌صورت بومی و هم‌زمان روی چند هستهٔ گوشی اجرا می‌شود: بسیار سریع‌تر از نسخهٔ وب، ولی کندتر از ML Kit.";
    }
    note();
    var hp = $("hsPause") || $("hsCancel");
    if (hp && !$("hsNatPause")) {
      var b = document.createElement("button");
      b.type = "button"; b.id = "hsNatPause"; b.className = hp.className || "x-btn"; b.hidden = true;
      b.addEventListener("click", togglePause);
      hp.parentNode.insertBefore(b, hp.nextSibling);
      pauseUi();
    }
  }

  /* ---------- downloads → Download/Zirnevis ---------- */
  async function saveNative(href, name) {
    try {
      var blob = await (await fetch(href)).blob();
      var path = await toTemp(blob, name, "", null);
      await P.saveDownload({ path: path, name: name, mime: blob.type || "application/octet-stream" });
    } catch (e) { alert("ذخیرهٔ «" + name + "» ممکن نشد: " + errMsg(e)); }
  }
  function blobLink(a) { return a && a.hasAttribute && a.hasAttribute("download") && /^(blob:|data:)/.test(a.href || ""); }
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[download]") : null;
    if (!blobLink(a)) return;
    e.preventDefault(); e.stopPropagation();
    saveNative(a.href, a.getAttribute("download") || "download");
  }, true);
  var origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.isConnected && blobLink(this)) { saveNative(this.href, this.getAttribute("download") || "download"); return; }
    return origClick.apply(this, arguments);
  };

  /* ---------- Web Share with files → Android share sheet ---------- */
  if (!navigator.share || !navigator.canShare) {
    try {
      navigator.canShare = function () { return true; };
      navigator.share = async function (data) {
        data = data || {};
        var files = data.files || [], paths = [], mimes = [];
        for (var i = 0; i < files.length; i++) { paths.push(await toTemp(files[i], files[i].name || "file", "", null)); mimes.push(files[i].type || ""); }
        var text = [data.text, data.url].filter(Boolean).join("\n");
        await P.shareFiles({ paths: paths, mimes: mimes, text: text, title: data.title || "" });
      };
    } catch (e) { zfQuiet(e); }
  }

  /* ---------- Android share sheet / "open with" → ?shared=1 (same cache the PWA's service worker fills) ---------- */
  P.addListener("shared", async function (d) {
    try {
      if (!window.caches) return;
      var items = (d && d.items) || [];
      var cache = await caches.open("share-target");
      var old = await cache.keys();
      await Promise.all(old.map(function (k) { return cache.delete(k); }));
      for (var i = 0; i < items.length; i++) {
        var it = items[i], resp = await fetch(C.convertFileSrc(it.uri));
        if (!resp.ok) continue;
        await cache.put(new Request("./shared/" + i + "/" + encodeURIComponent(it.name || "shared")), new Response(resp.body, { headers: {
          "Content-Type": it.mime || resp.headers.get("content-type") || "application/octet-stream", "X-File-Name": encodeURIComponent(it.name || "shared") } }));
      }
      var meta = { title: String(d.title || ""), text: String(d.text || ""), url: "", n: items.length, at: Date.now() };
      await cache.put(new Request("./shared/meta.json"), new Response(JSON.stringify(meta), { headers: { "Content-Type": "application/json" } }));
      location.replace(location.pathname + "?shared=1" + location.hash);
    } catch (e) { try { console.warn("share intake failed", e); } catch (er) { zfQuiet(er); } }
  });

  /* ---------- default save folder: Android folder picker (persisted permission) ---------- */
  var dir = {
    info: function () { return P.dirInfo().then(function (r) { return r && r.uri ? r : null; }, function () { return null; }); },
    pick: function () { return P.pickDir().then(function (r) { return r && r.uri ? r : null; }); },
    forget: function () { return P.forgetDir(); },
    save: async function (blob, name) {
      var path = await toTemp(blob, name, "", null);
      return P.saveToDir({ path: path, name: name, mime: blob.type || "application/octet-stream" });
    }
  };

  window.zfNative = { platform: "android", hardsub: hardsub, engineFor: engineFor, plugin: P, dir: dir, toTemp: toTemp };
  document.documentElement.classList.add("zf-native");
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", uiInit); else uiInit();
})();
