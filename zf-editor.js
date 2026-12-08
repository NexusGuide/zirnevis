/* زیرنویس فارسی — «ویرایشگر موج صدا» (#/wave)
   A full-page timeline editor: the app's one video player on top, a canvas timeline with the sound wave and the cue blocks
   over it, and the selected line's text (with its source line) under it.
   · Reads and writes the current subtitles through window.ZWE_HOST (set by the app script). Every change goes back into
     state.segments and through the app's own refresh (list, SRT, QC, undo stack, autosave, project), so exports, «بررسی
     نهایی»، تلگرام and the rest see exactly what the editor did. Undo/redo is the app's own stack (shared with «ویرایشگر»).
   · Sound wave: peaks (max |sample|, 200 per second) are built once per video and cached in IndexedDB ("zf-wave"), keyed by
     the project's video id. Long files are never decoded whole: MP4/MOV/M4A and MKV/WebM are demuxed here and their audio
     packets fed to WebCodecs AudioDecoder a few MB at a time; WAV is read raw in slices; MP3 is decoded in 1.5 MB slices.
     Only small files of other kinds fall back to one decodeAudioData of the whole file.
   · Drawing: one canvas, redrawn in requestAnimationFrame only when something changed; a 4× min/max pyramid keeps the wave
     cheap at any zoom; no layout reads in the frame loop (sizes come from a ResizeObserver).
   · Touch: drag to scroll (with fling), pinch to zoom, tap a line to select it and seek, drag the selected line's edges to
     retime or its body to move it, long-press any line to pick it up. Mouse: drag edges/blocks directly, wheel scrolls,
     Ctrl+wheel zooms. Keyboard shortcuts on desktop (see the «میانبرها» fold). */
(function () {
  "use strict";
  var H = window.ZWE_HOST;
  if (!H) return;
  var doc = document, S = H.state, fa = H.toFa;
  var root = doc.getElementById("weRoot");
  if (!root) return;

  /* ---------- small helpers ---------- */
  function $(id) { return doc.getElementById(id); }
  function el(tag, cls, text) { var x = doc.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
  function lsGet(k, d) { try { var v = JSON.parse(localStorage.getItem(k) || "null"); return v == null ? d : v; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function flat(t) { return String(t == null ? "" : t).replace(/\s+/g, " ").trim(); }
  function segs() { return S.segments || []; }
  function video() { return H.video(); }
  function vt() { var v = video(); return (v && v.currentTime) || 0; }
  function latin(s) { return String(s || "").replace(/[۰-۹]/g, function (d) { return "۰۱۲۳۴۵۶۷۸۹".indexOf(d); }).replace(/[٠-٩]/g, function (d) { return "٠١٢٣٤٥٦٧٨٩".indexOf(d); }).replace(/[٫،]/g, "."); }
  /* 1:02.345 (minutes:seconds.millis; hours when needed) */
  function fmtT(t, ms) {
    t = Math.max(0, t || 0);
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t - h * 3600 - m * 60;
    var ss = ms === false ? String(Math.floor(s)) : s.toFixed(3);
    if (s < 10) ss = "0" + ss;
    return (h ? h + ":" + (m < 10 ? "0" : "") : "") + m + ":" + ss;
  }
  /* "62.3", "1:02.3", "00:01:02,300" (Latin or Persian digits) → seconds */
  function parseT(str) {
    var p = latin(str).trim().replace(",", ".").split(":"), t = 0;
    if (!p.length || p.some(function (x) { return !/^\d*\.?\d+$|^\d+\.$/.test(x.trim()); })) return NaN;
    for (var i = 0; i < p.length; i++) t = t * 60 + parseFloat(p[i]);
    return t;
  }
  var IC = {
    play: '<path d="M7 4.5v15l12-7.5z"/>',
    pause: '<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z"/>',
    prev: '<path d="M6 5v14M18 5l-9 7 9 7z"/>',
    next: '<path d="M18 5v14M6 5l9 7-9 7z"/>',
    split: '<circle cx="6" cy="6" r="2.6"/><circle cx="6" cy="18" r="2.6"/><path d="M8.2 7.5L20 18M8.2 16.5L20 6"/>',
    merge: '<path d="M4 7h6l4 5-4 5H4M20 7h-3M20 17h-3M14 12h6"/>',
    add: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M12 9v6M9 12h6"/>',
    del: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
    undo: '<path d="M9 14l-5-5 5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
    zin: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5M8 11h6M11 8v6"/>',
    zout: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5M8 11h6"/>',
    fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    magnet: '<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z"/><path d="M6 8h4M14 8h4"/>',
    loopc: '<path d="M7 12a5 5 0 0 1 5-5h6M15 4l3 3-3 3"/><path d="M17 12a5 5 0 0 1-5 5H6M9 20l-3-3 3-3"/>',
    startNow: '<path d="M5 4v16M9 12h10M15 8l4 4-4 4"/>',
    endNow: '<path d="M19 4v16M15 12H5M9 8l-4 4 4 4"/>'
  };
  function svg(name) { return '<svg class="x-ic" viewBox="0 0 24 24" aria-hidden="true">' + (IC[name] || "") + "</svg>"; }
  function tbtn(icon, label, title, act) {
    var b = el("button", "btn x-btn x-we__b"); b.type = "button";
    b.innerHTML = svg(icon) + '<span class="x-we__bl"></span>';
    b.querySelector(".x-we__bl").textContent = label;
    b.title = title; b.setAttribute("aria-label", title);
    if (act) b.dataset.we = act;
    return b;
  }
  function note(t, bad) {
    var n = $("weNote");
    n.textContent = t; n.hidden = !t; n.classList.toggle("is-bad", !!bad);
    clearTimeout(note.t);
    if (t) note.t = setTimeout(function () { n.hidden = true; }, 4500);
  }

  /* ---------- settings ---------- */
  var CFG_KEY = "zf-we-cfg";
  var cfg = Object.assign({ snap: true, follow: true, pps: 80 }, lsGet(CFG_KEY, {}));
  function saveCfg() { lsSet(CFG_KEY, cfg); }

  /* ---------- DOM ---------- */
  var TL_H = 184, RULER = 22, PPS_MAX = 1200, MIN_DUR = 0.2, PR = 200;
  (function build() {
    var bar = el("div", "x-we__bar"); bar.setAttribute("role", "toolbar"); bar.setAttribute("aria-label", "ابزارهای ویرایشگر موج صدا");
    bar.appendChild(tbtn("play", "پخش", "پخش / توقف (فاصله)", "play"));
    bar.appendChild(tbtn("prev", "قبلی", "زیرنویس قبلی (↑)", "prev"));
    bar.appendChild(tbtn("next", "بعدی", "زیرنویس بعدی (↓)", "next"));
    bar.appendChild(el("span", "x-we__sep"));
    bar.appendChild(tbtn("split", "شکستن", "شکستن زیرنویس انتخاب‌شده در جای نشانگر پخش (S)", "split"));
    bar.appendChild(tbtn("merge", "ادغام", "ادغام زیرنویس انتخاب‌شده با بعدی (M)", "merge"));
    bar.appendChild(tbtn("add", "افزودن", "افزودن زیرنویس تازه در جای نشانگر پخش (I)", "add"));
    bar.appendChild(tbtn("del", "حذف", "حذف زیرنویس انتخاب‌شده (Delete)", "del"));
    bar.appendChild(el("span", "x-we__sep"));
    bar.appendChild(tbtn("undo", "واگرد", "واگرد (Ctrl+Z)", "undo"));
    bar.appendChild(tbtn("redo", "ازنو", "ازنو (Ctrl+Shift+Z)", "redo"));
    root.appendChild(bar);

    var tl = el("div", "x-we__tl"); tl.id = "weTl"; tl.dir = "ltr";
    var cv = el("canvas"); cv.id = "weCanvas"; cv.setAttribute("role", "img"); cv.setAttribute("aria-label", "خط زمان: موج صدا و بلوک زیرنویس‌ها. با کشیدن جابه‌جا کنید، با دو انگشت بزرگ‌نمایی کنید.");
    tl.appendChild(cv);
    var prog = el("div", "x-we__prog"); prog.id = "weProg"; prog.hidden = true; prog.innerHTML = "<i></i>";
    tl.appendChild(prog);
    root.appendChild(tl);

    var zb = el("div", "x-we__zoom");
    var time = el("output", "x-we__time x-mono", "0:00.000"); time.id = "weTime"; time.dir = "ltr"; time.setAttribute("aria-label", "زمان پخش");
    zb.appendChild(time);
    zb.appendChild(tbtn("zout", "", "کوچک‌نمایی (−)", "zout"));
    var zr = el("input", "x-range"); zr.type = "range"; zr.min = "0"; zr.max = "1000"; zr.step = "1"; zr.id = "weZoom"; zr.setAttribute("aria-label", "بزرگ‌نمایی خط زمان");
    zb.appendChild(zr);
    zb.appendChild(tbtn("zin", "", "بزرگ‌نمایی (+)", "zin"));
    zb.appendChild(tbtn("fit", "", "نمایش همهٔ ویدیو (0)", "fit"));
    var snap = tbtn("magnet", "چسبیدن", "چسبیدن لبه‌ها به مرز سکوت و نشانگر پخش (N)", "snap"); snap.id = "weSnap";
    var fol = tbtn("loopc", "دنبال", "خط زمان پخش را دنبال کند (F)", "follow"); fol.id = "weFollow";
    zb.appendChild(snap); zb.appendChild(fol);
    root.appendChild(zb);

    var st = el("div", "x-we__status");
    var sl = el("span", "x-count"); sl.id = "weStatus"; sl.setAttribute("aria-live", "polite");
    var wb = el("button", "btn x-btn", "ساخت موج صدا"); wb.type = "button"; wb.id = "weWave"; wb.hidden = true;
    var wc = el("button", "btn x-btn", "توقف"); wc.type = "button"; wc.id = "weWaveStop"; wc.hidden = true;
    st.appendChild(sl); st.appendChild(wb); st.appendChild(wc);
    root.appendChild(st);
    var nt = el("p", "x-note"); nt.id = "weNote"; nt.hidden = true; nt.setAttribute("aria-live", "polite");
    root.appendChild(nt);

    var cue = el("section", "x-we__cue"); cue.id = "weCue"; cue.setAttribute("aria-labelledby", "weCueTitle");
    cue.innerHTML =
      '<div class="x-we__cuehead"><h2 class="x-card__title" id="weCueTitle">زیرنویسی انتخاب نشده</h2><span class="pill" id="weCps" hidden></span></div>' +
      '<div class="x-we__none" id="weNone"><p class="x-help">روی یک بلوک در خط زمان بزنید تا متنش اینجا باز شود، یا با «افزودن» در جای نشانگر پخش زیرنویس تازه بسازید.</p></div>' +
      '<div class="x-we__edit" id="weEdit" hidden>' +
      '<div class="x-we__times">' +
      '<label class="x-field"><span>شروع</span><input class="x-input x-mono" id="weStart" dir="ltr" inputmode="decimal" autocomplete="off" spellcheck="false" /></label>' +
      '<label class="x-field"><span>پایان</span><input class="x-input x-mono" id="weEnd" dir="ltr" inputmode="decimal" autocomplete="off" spellcheck="false" /></label>' +
      '<span class="x-we__dur x-count" id="weDur"></span>' +
      "</div>" +
      '<div class="x-btns x-we__cuebtns"></div>' +
      '<div class="x-we__src" id="weSrcBox" hidden><span class="x-help">متن اصلی</span><p id="weSrc" dir="auto"></p></div>' +
      '<label class="x-field x-we__txt"><span>متن زیرنویس</span><textarea class="x-textarea" id="weText" rows="2"></textarea></label>' +
      '<p class="x-we__iss" id="weIss" hidden></p>' +
      "</div>";
    root.appendChild(cue);
    var cb = cue.querySelector(".x-we__cuebtns");
    cb.appendChild(tbtn("play", "پخش همین خط", "پخش فقط همین زیرنویس (P)", "playcue"));
    cb.appendChild(tbtn("startNow", "شروع = الان", "شروع = زمان نشانگر پخش (Q)", "startnow"));
    cb.appendChild(tbtn("endNow", "پایان = الان", "پایان = زمان نشانگر پخش (W)", "endnow"));

    var keys = el("details", "x-fold x-we__keys");
    keys.id = "weKeys";
    keys.innerHTML = "<summary>میانبرهای صفحه‌کلید</summary><div class=\"x-fold__body\"><dl class=\"x-we__kl\">" +
      [["فاصله", "پخش / توقف"], ["← / →", "نیم ثانیه عقب / جلو (با Shift: ۵ ثانیه، با Alt: ۴۰ میلی‌ثانیه)"], ["↑ / ↓", "زیرنویس قبلی / بعدی"],
       ["[ / ]", "شروع ۵۰ میلی‌ثانیه زودتر / دیرتر"], ["Shift + [ / ]", "پایان ۵۰ میلی‌ثانیه زودتر / دیرتر"], ["Q / W", "شروع / پایان = نشانگر پخش"],
       ["S", "شکستن در نشانگر پخش (اگر در متن هستید، در جای مکان‌نما)"], ["M", "ادغام با بعدی"], ["I یا Insert", "زیرنویس تازه"], ["Delete", "حذف"],
       ["Enter", "رفتن به متن"], ["Ctrl + Enter (در متن)", "ذخیره و رفتن به زیرنویس بعدی"], ["Esc", "بیرون آمدن از متن / لغو انتخاب"], ["P", "پخش همین خط"],
       ["+ / − / 0", "بزرگ‌نمایی / کوچک‌نمایی / کل ویدیو"], ["N", "چسبیدن به سکوت روشن/خاموش"], ["F", "دنبال کردن پخش روشن/خاموش"],
       ["Ctrl + Z / Ctrl + Shift + Z", "واگرد / ازنو"]].map(function (r) { return "<dt dir=\"ltr\">" + r[0] + "</dt><dd>" + r[1] + "</dd>"; }).join("") +
      "</dl></div>";
    root.appendChild(keys);
  })();

  var cv = $("weCanvas"), tlBox = $("weTl"), ctx = cv.getContext("2d", { alpha: false });

  /* ---------- view state ---------- */
  var V = {
    visible: false, raf: 0, dirty: true, w: 0, dpr: 1, t0: 0, pps: cfg.pps || 80, sel: -1,
    segsRef: null, segsLen: -1, iss: [], issT: 0, lastT: -1, lastTimeStr: "", wasPlaying: false,
    ptrs: {}, drag: null, pinch: null, fling: null, lp: 0, lastTap: null, snapT: null, capDirty: false, stopAt: null,
    rect: null, textT: 0, undoKey: ""
  };
  function dur() {
    var v = video(), d = v && isFinite(v.duration) && v.duration > 0 ? v.duration : S.duration || 0;
    var a = segs(); if (a.length && a[a.length - 1].end > d) d = a[a.length - 1].end;
    if (W.file === S.file && W.dur > d) d = W.dur;
    return Math.max(d, 5);
  }
  function fitPps() { return Math.max(0.02, (V.w || 360) / dur()); }
  function setT0(t) {
    var w = V.w || 360, span = w / V.pps;
    V.t0 = clamp(t, -0.15 * span, Math.max(0, dur() - 0.85 * span));
    V.dirty = true;
  }
  function setPps(p, anchorT, anchorX) {
    p = clamp(p, Math.min(fitPps(), PPS_MAX), PPS_MAX);
    V.pps = p; cfg.pps = p; saveCfg.t = saveCfg.t || setTimeout(function () { saveCfg.t = 0; saveCfg(); }, 800);
    if (anchorT != null) setT0(anchorT - anchorX / p); else setT0(V.t0);
    syncZoom();
    V.dirty = true;
  }
  function syncZoom() {
    var lo = Math.log(Math.min(fitPps(), PPS_MAX)), hi = Math.log(PPS_MAX);
    $("weZoom").value = String(Math.round(1000 * (hi > lo ? (Math.log(V.pps) - lo) / (hi - lo) : 0)));
  }
  function tAt(x) { return V.t0 + x / V.pps; }
  function xAt(t) { return (t - V.t0) * V.pps; }
  function reveal(t, frac) {
    var span = (V.w || 360) / V.pps;
    if (t < V.t0 + span * 0.05 || t > V.t0 + span * 0.92) setT0(t - span * (frac == null ? 0.3 : frac));
  }

  /* ---------- colours (CSS variables of the design system, re-read when the theme changes) ---------- */
  var probe = el("span"); probe.hidden = true; root.appendChild(probe);
  var COL = { key: "" };
  function colors() {
    var dark = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches;
    var key = (doc.documentElement.getAttribute("data-theme") || "") + (dark ? "d" : "l");
    if (COL.key === key) return COL;
    function get(v) { probe.style.color = "var(" + v + ")"; return getComputedStyle(probe).color; }
    COL = { key: key, bg: get("--surface-2"), ink: get("--text"), ink2: get("--text-2"), line: get("--border-strong"), faint: get("--border"),
      acc: get("--accent"), accText: get("--accent-text"), red: get("--danger"), warn: get("--warning"), ok: get("--success") };
    return COL;
  }

  /* ======================================================================
     1. Peaks: build (chunked), cache (IndexedDB), pyramid, silence edges
     ====================================================================== */
  var W = { file: null, key: "", levels: null, n: 0, raw: null, top: 0, dur: 0, edges: null, busy: false, prog: 0, job: null, msg: "", done: false, promise: null, failed: null };

  function fileKey(f) { var k = ""; try { k = H.vidKey(f) || ""; } catch (e) {} return k || "f:" + (f.name || "") + "|" + (f.size || 0) + "|" + (f.lastModified || 0); }

  /* IndexedDB cache */
  var DB_NAME = "zf-wave", DB_STORE = "peaks", DB_MAX = 40, dbP = null;
  function db() {
    if (dbP) return dbP;
    dbP = new Promise(function (res) {
      try {
        var r = indexedDB.open(DB_NAME, 1);
        r.onupgradeneeded = function () { r.result.createObjectStore(DB_STORE); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { res(null); };
      } catch (e) { res(null); }
    });
    return dbP;
  }
  function dbGet(k) { return db().then(function (d) { return d ? new Promise(function (res) { try { var q = d.transaction(DB_STORE).objectStore(DB_STORE).get(k); q.onsuccess = function () { res(q.result || null); }; q.onerror = function () { res(null); }; } catch (e) { res(null); } }) : null; }); }
  function dbPut(k, v) {
    return db().then(function (d) {
      if (!d) return;
      return new Promise(function (res) {
        try {
          var tx = d.transaction(DB_STORE, "readwrite"), os = tx.objectStore(DB_STORE);
          os.put(v, k);
          /* keep the newest DB_MAX videos */
          var all = [], cur = os.openCursor();
          cur.onsuccess = function () {
            var c = cur.result;
            if (c) { all.push([c.key, (c.value && c.value.at) || 0]); c.continue(); return; }
            if (all.length > DB_MAX) all.sort(function (a, b) { return a[1] - b[1]; }).slice(0, all.length - DB_MAX).forEach(function (x) { os.delete(x[0]); });
          };
          tx.oncomplete = function () { res(); }; tx.onerror = function () { res(); };
        } catch (e) { res(); }
      });
    });
  }

  /* peaks accumulator: raw max |sample| per 1/PR s */
  function Acc(durHint) {
    this.pk = new Float32Array(Math.max(PR * 10, Math.ceil((durHint || 60) * PR) + PR));
    this.n = 0; this.top = 0; this.lastEnd = null;
  }
  Acc.prototype.grow = function (need) {
    if (need <= this.pk.length) return;
    var a = new Float32Array(Math.ceil(need * 1.5)); a.set(this.pk); this.pk = a;
    if (W.raw && W.acc === this) W.raw = a;
  };
  /* ch0/ch1: Float32Array (or null) with n frames at sr, starting at t seconds */
  Acc.prototype.add = function (ch0, ch1, n, sr, t) {
    if (n <= 0) return;
    var pos = t * PR, step = PR / sr, last = Math.floor(pos + (n - 1) * step);
    if (last < 0) return;
    this.grow(last + 2);
    var pk = this.pk, k = 0, top = this.top;
    while (k < n) {
      var b = Math.floor(pos + k * step), kEnd = Math.ceil((b + 1 - pos) / step);
      if (kEnd <= k) kEnd = k + 1;
      if (kEnd > n) kEnd = n;
      var m = 0, j, v;
      for (j = k; j < kEnd; j++) { v = ch0[j]; if (v < 0) v = -v; if (v > m) m = v; }
      if (ch1) for (j = k; j < kEnd; j++) { v = ch1[j]; if (v < 0) v = -v; if (v > m) m = v; }
      if (b >= 0) { if (m > pk[b]) pk[b] = m; if (m > top) top = m; }
      k = kEnd;
    }
    this.top = top;
    if (last + 1 > this.n) this.n = last + 1;
  };
  /* stretch the peaks to a known duration (MP3 slices drift a little) */
  Acc.prototype.rescale = function (d) {
    var want = Math.ceil(d * PR);
    if (!this.n || Math.abs(want - this.n) < PR * 0.3) return;
    var a = new Float32Array(want + 1), f = this.n / want;
    for (var i = 0; i < want; i++) {
      var s0 = Math.floor(i * f), s1 = Math.max(s0 + 1, Math.floor((i + 1) * f)), m = 0;
      for (var j = s0; j < s1 && j < this.n; j++) if (this.pk[j] > m) m = this.pk[j];
      a[i] = m;
    }
    this.pk = a; this.n = want;
  };

  function cancelled(job) { return job.stop || W.job !== job; }
  function CancelErr() { var e = new Error("cancelled"); e.cancelled = true; return e; }
  async function readU8(f, off, len) { return new Uint8Array(await f.slice(off, Math.min(f.size, off + len)).arrayBuffer()); }
  function str4(u, p) { return String.fromCharCode(u[p], u[p + 1], u[p + 2], u[p + 3]); }
  function u16(u, p) { return (u[p] << 8) | u[p + 1]; }
  function u32(u, p) { return ((u[p] << 24) >>> 0) + (u[p + 1] << 16) + (u[p + 2] << 8) + u[p + 3]; }
  function u64(u, p) { return u32(u, p) * 4294967296 + u32(u, p + 4); }
  function le16(u, p) { return u[p] | (u[p + 1] << 8); }
  function le32(u, p) { return (u[p] | (u[p + 1] << 8) | (u[p + 2] << 16) | (u[p + 3] << 24)) >>> 0; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* ---- AudioData → planes (f32), with a fallback for browsers that cannot convert ---- */
  var PB = { a: new Float32Array(8192), b: new Float32Array(8192) };
  function adPlanes(ad) {
    var n = ad.numberOfFrames, ch = ad.numberOfChannels;
    if (PB.a.length < n) { PB.a = new Float32Array(n * 2); PB.b = new Float32Array(n * 2); }
    try {
      ad.copyTo(PB.a, { planeIndex: 0, format: "f32-planar" });
      if (ch > 1) ad.copyTo(PB.b, { planeIndex: 1, format: "f32-planar" });
      return [PB.a, ch > 1 ? PB.b : null];
    } catch (e) {
      var f = String(ad.format || ""), planar = /planar/.test(f), sz = ad.allocationSize({ planeIndex: 0 }), raw = new ArrayBuffer(sz);
      ad.copyTo(raw, { planeIndex: 0 });
      var T = /^f32/.test(f) ? new Float32Array(raw) : /^s16/.test(f) ? new Int16Array(raw) : /^s32/.test(f) ? new Int32Array(raw) : new Uint8Array(raw);
      var sc = /^f32/.test(f) ? 1 : /^s16/.test(f) ? 1 / 32768 : /^s32/.test(f) ? 1 / 2147483648 : 1 / 128, off = /^u8/.test(f) ? 128 : 0;
      var stride = planar ? 1 : ch;
      for (var k = 0; k < n; k++) {
        var m = 0;
        for (var c = 0; c < stride; c++) { var v = (T[k * stride + c] - off) * sc; if (v < 0) v = -v; if (v > m) m = v; }
        PB.a[k] = m;
      }
      return [PB.a, null];
    }
  }

  /* ---- WebCodecs decode loop shared by MP4 and MKV ---- */
  async function decodeStream(job, conf, feed, acc, durHint) {
    if (typeof AudioDecoder === "undefined") throw new Error("no-webcodecs");
    var sup = await AudioDecoder.isConfigSupported(conf).catch(function () { return { supported: false }; });
    if (!sup || !sup.supported) throw new Error("codec:" + conf.codec);
    var err = null, outT = 0;
    var dec = new AudioDecoder({
      output: function (ad) {
        try {
          var t = ad.timestamp / 1e6, n = ad.numberOfFrames, sr = ad.sampleRate;
          /* laced/identical timestamps: continue from where the last output ended when it is close */
          if (acc.lastEnd != null && Math.abs(t - acc.lastEnd) < 0.3) t = acc.lastEnd;
          var pl = adPlanes(ad);
          acc.add(pl[0], pl[1], n, sr, t);
          acc.lastEnd = t + n / sr; outT = acc.lastEnd;
        } catch (e) { err = err || e; }
        finally { try { ad.close(); } catch (e2) {} }
      },
      error: function (e) { err = err || e; }
    });
    dec.configure(conf);
    var lastUi = 0;
    try {
      await feed(function (ts, data) {
        if (err) throw err;
        dec.decode(new EncodedAudioChunk({ type: "key", timestamp: Math.round(ts * 1e6), data: data }));
      }, async function () {
        if (err) throw err;
        if (cancelled(job)) throw CancelErr();
        var tries = 0;
        while (dec.decodeQueueSize > 24 && tries++ < 200) await sleep(4);
        var now = performance.now();
        if (now - lastUi > 200) { lastUi = now; W.prog = durHint ? clamp(outT / durHint, 0, 0.999) : 0; W.raw = acc.pk; W.n = acc.n; W.top = acc.top; V.dirty = true; await sleep(0); }
      });
      if (err) throw err;
      await dec.flush();
      if (err) throw err;
    } finally { try { dec.close(); } catch (e) {} }
  }

  /* ---- MP4 / MOV / M4A: minimal demuxer for the first sound track (non-fragmented) ---- */
  function boxes(u, s, e) {
    var out = [], p = s;
    while (p + 8 <= e) {
      var size = u32(u, p), type = str4(u, p + 4), hdr = 8;
      if (size === 1) { size = u64(u, p + 8); hdr = 16; } else if (size === 0) size = e - p;
      if (size < hdr || p + size > e) break;
      out.push({ type: type, s: p + hdr, e: p + size });
      p += size;
    }
    return out;
  }
  function child(u, b, type) { var k = boxes(u, b.s, b.e); for (var i = 0; i < k.length; i++) if (k[i].type === type) return k[i]; return null; }
  function path(u, b, types) { for (var i = 0; b && i < types.length; i++) b = child(u, b, types[i]); return b; }
  function esdsInfo(u, s, e) {
    var p = s + 4;
    function desc() { var tag = u[p++], len = 0; for (var k = 0; k < 4; k++) { var b = u[p++]; len = (len << 7) | (b & 0x7f); if (!(b & 0x80)) break; } return { tag: tag, len: len, p: p }; }
    var d = desc(); if (d.tag !== 3) return null;
    p += 2; var fl = u[p++];
    if (fl & 0x80) p += 2;
    if (fl & 0x40) p += 1 + u[p];
    if (fl & 0x20) p += 2;
    d = desc(); if (d.tag !== 4) return null;
    var oti = u[p]; p += 13;
    var asc = null;
    if (p < e) { d = desc(); if (d.tag === 5) asc = u.slice(p, p + d.len); }
    return { oti: oti, asc: asc };
  }
  async function mp4Index(file) {
    var off = 0, moov = null, frag = false, guard = 0;
    while (off + 8 <= file.size && guard++ < 10000) {
      var h = await readU8(file, off, 16), size = u32(h, 0), type = str4(h, 4), hdr = 8;
      if (size === 1) { size = u64(h, 8); hdr = 16; } else if (size === 0) size = file.size - off;
      if (size < 8) break;
      if (type === "moov") { if (size > 256 * 1048576) throw new Error("moov too big"); moov = await readU8(file, off, size); }
      if (type === "moof") frag = true;
      off += size;
    }
    if (!moov) throw new Error("no moov");
    var u = moov, mv = { s: 8, e: u.length };
    if (u32(u, 0) === 1) mv.s = 16;
    var traks = boxes(u, mv.s, mv.e).filter(function (b) { return b.type === "trak"; });
    for (var i = 0; i < traks.length; i++) {
      var tr = traks[i], mdia = child(u, tr, "mdia"), hdlr = mdia && child(u, mdia, "hdlr");
      if (!hdlr || str4(u, hdlr.s + 8) !== "soun") continue;
      var mdhd = child(u, mdia, "mdhd"), ver = u[mdhd.s];
      var ts = ver === 1 ? u32(u, mdhd.s + 20) : u32(u, mdhd.s + 12), mdur = ver === 1 ? u64(u, mdhd.s + 24) : u32(u, mdhd.s + 16);
      var stbl = path(u, mdia, ["minf", "stbl"]);
      if (!stbl) continue;
      var stsd = child(u, stbl, "stsd"), e0 = stsd.s + 8, eSize = u32(u, e0), fmt = str4(u, e0 + 4), eEnd = e0 + eSize;
      var sv = u16(u, e0 + 16), chs = u16(u, e0 + 24), sr = u32(u, e0 + 32) >>> 16;
      var kidsAt = e0 + 36 + (sv === 1 ? 16 : sv === 2 ? 36 : 0);
      if (sv === 2) { try { var dv = new DataView(u.buffer, u.byteOffset + e0 + 40, 8); sr = Math.round(dv.getFloat64(0)); chs = u32(u, e0 + 48); } catch (e) {} }
      var kids = boxes(u, kidsAt, eEnd), conf = null;
      function kid(t) { for (var q = 0; q < kids.length; q++) { if (kids[q].type === t) return kids[q]; if (kids[q].type === "wave") { var w = boxes(u, kids[q].s, kids[q].e); for (var z = 0; z < w.length; z++) if (w[z].type === t) return w[z]; } } return null; }
      if (fmt === "mp4a") {
        var es = kid("esds"), inf = es && esdsInfo(u, es.s, es.e);
        if (inf && inf.oti === 0x40 && inf.asc && inf.asc.length >= 2) {
          var aot = inf.asc[0] >> 3; if (aot === 31) aot = 32 + (((inf.asc[0] & 7) << 3) | (inf.asc[1] >> 5));
          conf = { codec: "mp4a.40." + aot, sampleRate: sr || 48000, numberOfChannels: chs || 2, description: inf.asc };
        } else if (inf && (inf.oti === 0x69 || inf.oti === 0x6b)) conf = { codec: "mp3", sampleRate: sr || 44100, numberOfChannels: chs || 2 };
      } else if (fmt === "Opus") {
        var dop = kid("dOps");
        if (dop) {
          var oh = new Uint8Array(19 + Math.max(0, dop.e - dop.s - 11)), p = dop.s;
          oh.set([79, 112, 117, 115, 72, 101, 97, 100, 1, u[p + 1]]);
          var pre = u16(u, p + 2), irate = u32(u, p + 4), gain = u16(u, p + 8);
          oh[10] = pre & 255; oh[11] = pre >> 8; oh[12] = irate & 255; oh[13] = (irate >> 8) & 255; oh[14] = (irate >> 16) & 255; oh[15] = irate >>> 24;
          oh[16] = gain & 255; oh[17] = gain >> 8; oh[18] = u[p + 10];
          if (dop.e - dop.s > 11) oh.set(u.subarray(p + 11, dop.e), 19);
          conf = { codec: "opus", sampleRate: 48000, numberOfChannels: u[p + 1] || chs || 2, description: oh };
        }
      } else if (fmt === "fLaC") {
        var dfl = kid("dfLa");
        if (dfl) { var fd = new Uint8Array(4 + dfl.e - dfl.s - 4); fd.set([102, 76, 97, 67]); fd.set(u.subarray(dfl.s + 4, dfl.e), 4); conf = { codec: "flac", sampleRate: sr || 44100, numberOfChannels: chs || 2, description: fd }; }
      } else if (fmt === ".mp3") conf = { codec: "mp3", sampleRate: sr || 44100, numberOfChannels: chs || 2 };
      if (!conf) throw new Error("codec:" + fmt);
      /* sample table */
      var stsz = child(u, stbl, "stsz"), stz2 = !stsz && child(u, stbl, "stz2"), stco = child(u, stbl, "stco"), co64 = child(u, stbl, "co64"), stsc = child(u, stbl, "stsc"), stts = child(u, stbl, "stts");
      if (!(stsz || stz2) || !(stco || co64) || !stsc || !stts) { if (frag) throw new Error("fragmented"); throw new Error("no sample table"); }
      var N, sizes, k;
      if (stsz) {
        var cs = u32(u, stsz.s + 4); N = u32(u, stsz.s + 8); sizes = new Uint32Array(N);
        if (cs) sizes.fill(cs); else for (k = 0; k < N; k++) sizes[k] = u32(u, stsz.s + 12 + k * 4);
      } else {
        var fs = u[stz2.s + 7]; N = u32(u, stz2.s + 8); sizes = new Uint32Array(N);
        for (k = 0; k < N; k++) sizes[k] = fs === 16 ? u16(u, stz2.s + 12 + k * 2) : fs === 8 ? u[stz2.s + 12 + k] : (u[stz2.s + 12 + (k >> 1)] >> ((k & 1) ? 0 : 4)) & 15;
      }
      if (!N) { if (frag) throw new Error("fragmented"); throw new Error("no samples"); }
      var nC = u32(u, (stco || co64).s + 4), chunkOff = new Float64Array(nC);
      for (k = 0; k < nC; k++) chunkOff[k] = stco ? u32(u, stco.s + 8 + k * 4) : u64(u, co64.s + 8 + k * 8);
      var offs = new Float64Array(N), nE = u32(u, stsc.s + 4), si = 0;
      for (var en = 0; en < nE; en++) {
        var first = u32(u, stsc.s + 8 + en * 12) - 1, spc = u32(u, stsc.s + 12 + en * 12);
        var lastC = en + 1 < nE ? u32(u, stsc.s + 8 + (en + 1) * 12) - 1 : nC;
        for (var c = first; c < lastC && si < N; c++) {
          var o = chunkOff[c];
          for (var q = 0; q < spc && si < N; q++) { offs[si] = o; o += sizes[si]; si++; }
        }
      }
      var times = new Float64Array(N), nT = u32(u, stts.s + 4), ti = 0, acc = 0;
      for (var te = 0; te < nT; te++) {
        var cnt = u32(u, stts.s + 8 + te * 8), dl = u32(u, stts.s + 12 + te * 8);
        for (var z = 0; z < cnt && ti < N; z++) { times[ti++] = acc / ts; acc += dl; }
      }
      return { conf: conf, N: si, offs: offs, sizes: sizes, times: times, dur: mdur / ts };
    }
    throw new Error("no audio track");
  }
  async function mp4Peaks(file, job) {
    var ix = await mp4Index(file), acc = new Acc(ix.dur);
    W.acc = acc;
    await decodeStream(job, ix.conf, async function (push, pace) {
      var i = 0, N = ix.N, offs = ix.offs, sizes = ix.sizes, times = ix.times;
      while (i < N) {
        var a = offs[i], end = a + sizes[i], j = i + 1;
        while (j < N && offs[j] >= end && offs[j] - end < 262144 && offs[j] + sizes[j] - a <= 4194304) { end = offs[j] + sizes[j]; j++; }
        var buf = await readU8(file, a, end - a);
        for (var k = i; k < j; k++) { var o = offs[k] - a; if (o + sizes[k] <= buf.length) push(times[k], buf.subarray(o, o + sizes[k])); }
        i = j;
        await pace();
      }
    }, acc, ix.dur);
    return acc;
  }

  /* ---- Matroska / WebM: streaming EBML reader, audio blocks only ---- */
  function Rd(file) { this.f = file; this.size = file.size; this.pos = 0; this.bs = 0; this.buf = new Uint8Array(0); }
  Rd.prototype.ensure = async function (n) {
    if (this.pos >= this.bs && this.pos + n <= this.bs + this.buf.length) return this.pos + n <= this.size;
    if (this.pos >= this.size) return false;
    this.buf = await readU8(this.f, this.pos, Math.max(n, 524288)); this.bs = this.pos;
    return this.pos + n <= this.bs + this.buf.length;
  };
  function vlen(b) { for (var w = 1; w <= 8; w++) if (b & (0x80 >> (w - 1))) return w; return 0; }
  Rd.prototype.el = async function () {
    if (!(await this.ensure(12)) && this.pos + 2 > this.size) return null;
    var u = this.buf, p = this.pos - this.bs, start = this.pos;
    var wi = vlen(u[p]); if (!wi || wi > 4) throw new Error("bad ebml id");
    var id = 0; for (var k = 0; k < wi; k++) id = id * 256 + u[p + k];
    p += wi;
    var ws = vlen(u[p]); if (!ws) throw new Error("bad ebml size");
    var sz = u[p] & (0xff >> ws), ones = sz === (0xff >> ws);
    for (k = 1; k < ws; k++) { sz = sz * 256 + u[p + k]; if (u[p + k] !== 255) ones = false; }
    p += ws;
    this.pos = this.bs + p;
    return { id: id, size: ones ? -1 : sz, start: start, data: this.pos };
  };
  function ebKids(u, s, e) {
    var out = [], p = s;
    while (p < e) {
      var wi = vlen(u[p]); if (!wi || wi > 4) break;
      var id = 0, k; for (k = 0; k < wi; k++) id = id * 256 + u[p + k];
      p += wi;
      var ws = vlen(u[p]); if (!ws) break;
      var sz = u[p] & (0xff >> ws); for (k = 1; k < ws; k++) sz = sz * 256 + u[p + k];
      p += ws;
      out.push({ id: id, s: p, e: Math.min(e, p + sz) });
      p += sz;
    }
    return out;
  }
  function ebUint(u, s, e) { var v = 0; for (var p = s; p < e; p++) v = v * 256 + u[p]; return v; }
  function ebFloat(u, s, e) { var dv = new DataView(u.buffer, u.byteOffset + s, e - s); return e - s === 4 ? dv.getFloat32(0) : e - s === 8 ? dv.getFloat64(0) : 0; }
  var TOP_IDS = [0x1F43B675, 0x1C53BB6B, 0x1254C367, 0x1043A770, 0x1941A469, 0x1549A966, 0x1654AE6B, 0x114D9B74];
  var AAC_SR = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  function mkvConf(t) {
    var c = t.codec, sr = Math.round(t.sr || 48000), ch = t.ch || 2;
    if (/^A_AAC/.test(c)) {
      var asc = t.priv;
      if (!asc || asc.length < 2) { var fi = AAC_SR.indexOf(sr); if (fi < 0) fi = 4; asc = new Uint8Array([(2 << 3) | (fi >> 1), ((fi & 1) << 7) | (ch << 3)]); }
      var aot = asc[0] >> 3; if (aot === 31) aot = 32 + (((asc[0] & 7) << 3) | (asc[1] >> 5));
      return { codec: "mp4a.40." + aot, sampleRate: sr, numberOfChannels: ch, description: asc };
    }
    if (c === "A_OPUS") return { codec: "opus", sampleRate: 48000, numberOfChannels: ch, description: t.priv || undefined };
    if (c === "A_VORBIS") return { codec: "vorbis", sampleRate: sr, numberOfChannels: ch, description: t.priv };
    if (c === "A_FLAC") return { codec: "flac", sampleRate: sr, numberOfChannels: ch, description: t.priv };
    if (c === "A_MPEG/L3") return { codec: "mp3", sampleRate: sr, numberOfChannels: ch };
    throw new Error("codec:" + c);
  }
  async function mkvPeaks(file, job) {
    var r = new Rd(file), e = await r.el();
    if (!e || e.id !== 0x1A45DFA3) throw new Error("not ebml");
    r.pos = e.data + e.size;
    var seg = await r.el();
    if (!seg || seg.id !== 0x18538067) throw new Error("no segment");
    var segEnd = seg.size < 0 ? file.size : Math.min(file.size, seg.data + seg.size);
    var scale = 1e6, durS = 0, track = null, acc = null, pushFn = null, paceFn = null, started = false, since = 0;
    var feedDone, feedReady = new Promise(function (res) { feedDone = res; });
    var parseDone, parsed = new Promise(function (res) { parseDone = res; });
    var decP = null;
    async function block(start, size, cts) {
      r.pos = start;
      if (!(await r.ensure(Math.min(size, 8)))) return;
      var u = r.buf, p = r.pos - r.bs, w = vlen(u[p]), tn = u[p] & (0xff >> w);
      for (var k = 1; k < w; k++) tn = tn * 256 + u[p + k];
      if (tn !== track.num) return;
      r.pos = start;
      await r.ensure(size);
      u = r.buf; p = r.pos - r.bs + w;
      var end = r.pos - r.bs + size;
      var tc = (u[p] << 8) | u[p + 1]; if (tc & 0x8000) tc -= 0x10000; p += 2;
      var fl = u[p++], lac = (fl >> 1) & 3, t = (cts + tc) * scale / 1e9 - (track.delay || 0) / 1e9;
      var list = [];
      if (!lac) list.push([p, end]);
      else {
        var nf = u[p++] + 1, sz = [], b, sum = 0;
        if (lac === 1) { for (k = 0; k < nf - 1; k++) { var s = 0; do { b = u[p++]; s += b; } while (b === 255); sz.push(s); } }
        else if (lac === 3) {
          var vw = vlen(u[p]), v = u[p] & (0xff >> vw); for (k = 1; k < vw; k++) v = v * 256 + u[p + k]; p += vw; sz.push(v);
          for (k = 1; k < nf - 1; k++) { vw = vlen(u[p]); var dv = u[p] & (0xff >> vw); for (var q = 1; q < vw; q++) dv = dv * 256 + u[p + q]; p += vw; dv -= Math.pow(2, 7 * vw - 1) - 1; v += dv; sz.push(v); }
        } else { var each = Math.floor((end - p) / nf); for (k = 0; k < nf - 1; k++) sz.push(each); }
        for (k = 0; k < sz.length; k++) sum += sz[k];
        sz.push(end - p - sum);
        for (k = 0; k < nf; k++) { list.push([p, p + sz[k]]); p += sz[k]; }
      }
      for (k = 0; k < list.length; k++) if (list[k][1] > list[k][0] && list[k][1] <= u.length) { pushFn(t, u.subarray(list[k][0], list[k][1])); since++; }
      if (since >= 32) { since = 0; await paceFn(); }
    }
    try {
      while (r.pos < segEnd) {
        if (cancelled(job)) throw CancelErr();
        var x = await r.el();
        if (!x) break;
        if (x.id === 0x1549A966 || x.id === 0x1654AE6B) {
          if (x.size < 0 || x.size > 64 * 1048576) throw new Error("bad header");
          await r.ensure(x.size);
          var u = r.buf, s0 = r.pos - r.bs, kids = ebKids(u, s0, s0 + x.size);
          if (x.id === 0x1549A966) {
            kids.forEach(function (c) { if (c.id === 0x2AD7B1) scale = ebUint(u, c.s, c.e) || 1e6; if (c.id === 0x4489) durS = ebFloat(u, c.s, c.e); });
          } else {
            kids.forEach(function (te) {
              if (te.id !== 0xAE || track) return;
              var t = { num: 0, type: 0, codec: "", priv: null, sr: 0, ch: 0, delay: 0 };
              ebKids(u, te.s, te.e).forEach(function (c) {
                if (c.id === 0xD7) t.num = ebUint(u, c.s, c.e);
                else if (c.id === 0x83) t.type = ebUint(u, c.s, c.e);
                else if (c.id === 0x86) t.codec = String.fromCharCode.apply(null, u.subarray(c.s, c.e)).replace(/\0+$/, "");
                else if (c.id === 0x63A2) t.priv = u.slice(c.s, c.e);
                else if (c.id === 0x56AA) t.delay = ebUint(u, c.s, c.e);
                else if (c.id === 0xE1) ebKids(u, c.s, c.e).forEach(function (a) { if (a.id === 0xB5) t.sr = ebFloat(u, a.s, a.e); if (a.id === 0x9F) t.ch = ebUint(u, a.s, a.e); });
              });
              if (t.type === 2) track = t;
            });
            if (!track) throw new Error("no audio track");
            var dsec = durS * scale / 1e9;
            acc = new Acc(dsec); W.acc = acc;
            var conf = mkvConf(track);
            /* the decode loop owns the decoder; this parser pushes into it */
            decP = decodeStream(job, conf, function (push, pace) { pushFn = push; paceFn = pace; started = true; feedDone(); return parsed; }, acc, dsec);
            await Promise.race([feedReady, decP]);
            if (!started) await decP;
          }
          r.pos = x.data + x.size;
        } else if (x.id === 0x1F43B675) {
          if (!track) throw new Error("cluster before tracks");
          var cend = x.size < 0 ? segEnd : Math.min(segEnd, x.data + x.size), cts = 0;
          if (cancelled(job)) throw CancelErr();
          while (r.pos < cend) {
            var c = await r.el();
            if (!c) break;
            if (x.size < 0 && TOP_IDS.indexOf(c.id) >= 0) { r.pos = c.start; break; }
            if (c.size < 0) throw new Error("unknown size inside cluster");
            if (c.id === 0xE7) { await r.ensure(c.size); cts = ebUint(r.buf, r.pos - r.bs, r.pos - r.bs + c.size); r.pos = c.data + c.size; }
            else if (c.id === 0xA3) { await block(c.data, c.size, cts); r.pos = c.data + c.size; }
            else if (c.id === 0xA0) {
              var gend = c.data + c.size;
              while (r.pos < gend) { var g = await r.el(); if (!g || g.size < 0) break; if (g.id === 0xA1) await block(g.data, g.size, cts); r.pos = g.data + g.size; }
              r.pos = gend;
            } else r.pos = c.data + c.size;
          }
          if (x.size >= 0) r.pos = cend;
        } else {
          if (x.size < 0) throw new Error("unknown size element");
          r.pos = x.data + x.size;
        }
      }
      if (!track) throw new Error("no audio track");
      parseDone();
      await decP;
    } catch (er) {
      parseDone();
      if (decP) await decP.catch(function () {});
      throw er;
    }
    if (!acc || !acc.n) throw new Error("no audio decoded");
    return acc;
  }

  /* ---- WAV: raw PCM in slices ---- */
  async function wavPeaks(file, job) {
    var h = await readU8(file, 0, 65536), p = 12, fmt = null, dOff = 0, dLen = 0;
    while (p + 8 <= h.length) {
      var id = str4(h, p), sz = le32(h, p + 4);
      if (id === "fmt ") { fmt = { tag: le16(h, p + 8), ch: le16(h, p + 10), sr: le32(h, p + 12), ba: le16(h, p + 20), bits: le16(h, p + 22) }; if (fmt.tag === 0xFFFE && sz >= 26) fmt.tag = le16(h, p + 8 + 24); }
      if (id === "data") { dOff = p + 8; dLen = Math.min(sz || file.size, file.size - dOff); break; }
      p += 8 + sz + (sz & 1);
    }
    if (!fmt || !dOff || !fmt.ba) throw new Error("bad wav");
    var tag = fmt.tag;
    if (tag !== 1 && tag !== 3) throw new Error("codec:wav-" + tag);
    var bps = fmt.bits / 8, ch = fmt.ch, frames = Math.floor(dLen / fmt.ba), acc = new Acc(frames / fmt.sr), SL = fmt.ba * 262144;
    W.acc = acc;
    var c0 = new Float32Array(262144), c1 = ch > 1 ? new Float32Array(262144) : null;
    for (var off = 0, f0 = 0; off < dLen; off += SL) {
      if (cancelled(job)) throw CancelErr();
      var b = await readU8(file, dOff + off, Math.min(SL, dLen - off)), n = Math.floor(b.length / fmt.ba), dv = new DataView(b.buffer, b.byteOffset, b.length);
      for (var k = 0; k < n; k++) {
        for (var c = 0; c < Math.min(ch, 2); c++) {
          var q = k * fmt.ba + c * bps, v;
          if (tag === 3) v = bps === 8 ? dv.getFloat64(q, true) : dv.getFloat32(q, true);
          else if (bps === 2) v = dv.getInt16(q, true) / 32768;
          else if (bps === 1) v = (b[q] - 128) / 128;
          else if (bps === 3) v = (((b[q + 2] << 24) | (b[q + 1] << 16) | (b[q] << 8)) >> 8) / 8388608;
          else v = dv.getInt32(q, true) / 2147483648;
          (c ? c1 : c0)[k] = v;
        }
      }
      acc.add(c0, c1, n, fmt.sr, f0 / fmt.sr);
      f0 += n;
      W.prog = clamp(off / dLen, 0, 0.999); W.raw = acc.pk; W.n = acc.n; W.top = acc.top; V.dirty = true;
      await sleep(0);
    }
    return acc;
  }

  /* ---- MP3 (and anything decodeAudioData reads from a byte slice) ---- */
  var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  async function slicePeaks(file, job, durHint) {
    if (!OAC) throw new Error("no webaudio");
    var SL = 1572864, t = 0, acc = new Acc(durHint || file.size / 16000), ok = 0, oc = new OAC(1, 1, 22050);
    W.acc = acc;
    for (var off = 0; off < file.size; off += SL) {
      if (cancelled(job)) throw CancelErr();
      var buf = await file.slice(off, Math.min(file.size, off + SL)).arrayBuffer(), ab = null;
      try { ab = await oc.decodeAudioData(buf); } catch (e) { ab = null; }
      buf = null;
      if (ab && ab.length) {
        acc.add(ab.getChannelData(0), ab.numberOfChannels > 1 ? ab.getChannelData(1) : null, ab.length, ab.sampleRate, t);
        t += ab.duration; ok++;
      } else if (durHint) t += durHint * (Math.min(SL, file.size - off) / file.size);
      ab = null;
      W.prog = clamp(off / file.size, 0, 0.999); W.raw = acc.pk; W.n = acc.n; W.top = acc.top; V.dirty = true;
      await sleep(0);
    }
    if (!ok) throw new Error("slices not decodable");
    if (durHint) acc.rescale(durHint);
    return acc;
  }

  /* ---- whole file (small files of other kinds only) ---- */
  function fullLimit() { var dm = navigator.deviceMemory || 4; return Math.min(400, Math.max(80, dm * 40)) * 1048576; }
  async function fullPeaks(file, job) {
    if (!OAC) throw new Error("no webaudio");
    W.prog = 0.05; V.dirty = true;
    var buf = await file.arrayBuffer();
    if (cancelled(job)) throw CancelErr();
    var ab = await new OAC(1, 1, 22050).decodeAudioData(buf);
    buf = null;
    var acc = new Acc(ab.duration);
    acc.add(ab.getChannelData(0), ab.numberOfChannels > 1 ? ab.getChannelData(1) : null, ab.length, ab.sampleRate, 0);
    return acc;
  }
  function monoPeaks(mono, rate) { var acc = new Acc(mono.length / rate); acc.add(mono, null, mono.length, rate, 0); return acc; }

  /* finished peaks → normalised level 0 + 4× pyramid + silence edges */
  function finish(raw, n, top) {
    var g = top > 0 ? 1 / top : 1, L0 = new Float32Array(n);
    for (var i = 0; i < n; i++) L0[i] = raw[i] * g > 1 ? 1 : raw[i] * g;
    var levels = [L0];
    while (levels[levels.length - 1].length > 64) {
      var a = levels[levels.length - 1], b = new Float32Array(Math.ceil(a.length / 4));
      for (var j = 0; j < b.length; j++) { var m = 0; for (var k = j * 4; k < j * 4 + 4 && k < a.length; k++) if (a[k] > m) m = a[k]; b[j] = m; }
      levels.push(b);
    }
    return { levels: levels, edges: silenceEdges(L0) };
  }
  /* starts and ends of the sounding parts (hysteresis over 20 ms frames, floor from the quiet 15 %) */
  function silenceEdges(L0) {
    var F = 4, nF = Math.floor(L0.length / F);
    if (nF < 10) return new Float64Array(0);
    var e = new Float32Array(nF), hist = new Uint32Array(256);
    for (var f = 0; f < nF; f++) { var m = 0; for (var k = f * F; k < f * F + F; k++) if (L0[k] > m) m = L0[k]; e[f] = m; hist[Math.min(255, Math.floor(m * 255))]++; }
    var want = nF * 0.15, cum = 0, floor = 0;
    for (var h = 0; h < 256; h++) { cum += hist[h]; if (cum >= want) { floor = h / 255; break; } }
    var on = Math.max(0.05, floor * 2.5 + 0.03), off = on * 0.7, fd = F / PR;
    var out = [], st = -1, below = 0;
    for (f = 0; f <= nF; f++) {
      var v = f < nF ? e[f] : 0;
      if (st < 0) { if (v >= on) { st = f; below = 0; } }
      else if (v < off) {
        below++;
        if (below * fd >= 0.12 || f === nF) {
          var endF = f - below + 1;
          if ((endF - st) * fd >= 0.12) { out.push(st * fd, endF * fd); }
          st = -1;
        }
      } else below = 0;
    }
    return Float64Array.from(out);
  }
  function compand(L0) { var q = new Uint8Array(L0.length); for (var i = 0; i < L0.length; i++) q[i] = Math.round(Math.sqrt(L0[i]) * 255); return q; }
  function expand(q) { var a = new Float32Array(q.length); for (var i = 0; i < q.length; i++) { var x = q[i] / 255; a[i] = x * x; } return a; }

  function sniff(h) {
    if (h.length >= 12 && str4(h, 0) === "RIFF" && str4(h, 8) === "WAVE") return "wav";
    if (h.length >= 12 && /^(ftyp|moov|mdat|free|wide|skip|pnot)$/.test(str4(h, 4))) return "mp4";
    if (h[0] === 0x1A && h[1] === 0x45 && h[2] === 0xDF && h[3] === 0xA3) return "mkv";
    if ((h[0] === 0x49 && h[1] === 0x44 && h[2] === 0x33) || (h[0] === 0xFF && (h[1] & 0xE0) === 0xE0)) return "mp3";
    if (h[0] === 0x47 && h[188] === 0x47) return "ts";
    return "other";
  }
  function reasonFa(e) {
    var m = String((e && e.message) || e || "");
    if (/^codec:/.test(m)) return "رمزگذاری صدای این فایل (" + m.slice(6) + ") در این مرورگر برای موج پشتیبانی نمی‌شود";
    if (/no-webcodecs/.test(m)) return "این مرورگر WebCodecs ندارد";
    if (/no audio/.test(m)) return "صدایی در فایل پیدا نشد";
    if (/fragmented/.test(m)) return "این MP4 تکه‌تکه (fragmented) است";
    return m.slice(0, 120);
  }

  /* build or load the peaks of a file; one job per file, shared by the page and «ویرایشگر» */
  function loadFor(file, force) {
    if (!file) return Promise.resolve(null);
    if (W.file === file && W.done) return Promise.resolve(W);
    if (W.file === file && W.promise && (!force || W.busy)) return W.promise;
    if (W.job) W.job.stop = true;
    var job = { stop: false };
    W.file = file; W.key = fileKey(file); W.levels = null; W.edges = null; W.raw = null; W.n = 0; W.top = 0; W.done = false; W.busy = true; W.prog = 0; W.job = job; W.msg = ""; W.acc = null; W.failed = null;
    W.dur = 0;
    uiWave();
    var t0 = performance.now(), via = "";
    W.promise = (async function () {
      try {
        var rec = await dbGet(W.key);
        if (cancelled(job)) throw CancelErr();
        if (rec && rec.q && rec.rate === PR && rec.n) {
          var fin = { levels: null, edges: rec.edges ? Float64Array.from(rec.edges) : null };
          var L0 = expand(rec.q), f2 = finish(L0, rec.n, 1);
          fin.levels = f2.levels; if (!fin.edges) fin.edges = f2.edges;
          done(fin, rec.n, "cache");
          rec.at = Date.now(); dbPut(W.key, rec).catch(function () {});
          return W;
        }
        var acc = null, mono = null;
        try { mono = H.monoFor(file); } catch (e) {}
        if (mono) { acc = monoPeaks(mono, H.RATE); via = "mono"; }
        if (!acc) {
          var head = await readU8(file, 0, 65536), kind = sniff(head), dh = (function () { var v = video(); return v && isFinite(v.duration) ? v.duration : S.duration || 0; })();
          var tries = [];
          if (kind === "wav") tries.push(["wav", wavPeaks]);
          if (kind === "mp4") tries.push(["webcodecs-mp4", mp4Peaks]);
          if (kind === "mkv") tries.push(["webcodecs-mkv", mkvPeaks]);
          if (kind === "mp3") tries.push(["slices", function (f, j) { return slicePeaks(f, j, dh); }]);
          var lastErr = null;
          for (var i = 0; i < tries.length && !acc; i++) {
            try { acc = await tries[i][1](file, job); via = tries[i][0]; }
            catch (e) { if (e && e.cancelled) throw e; lastErr = e; H.logRun("موج صدا: روش «" + tries[i][0] + "» نشد: " + reasonFa(e)); W.raw = null; W.n = 0; }
          }
          if (!acc) {
            if (file.size > fullLimit() && !force) {
              var why = lastErr ? reasonFa(lastErr) + ". " : "";
              var e2 = new Error("big"); e2.fa = why + "فایل (" + Math.round(file.size / 1048576) + " MB) برای خواندن یک‌جای صدا روی این دستگاه بزرگ است؛ ویرایش بدون موج کار می‌کند. اگر حافظهٔ دستگاه زیاد است «ساخت موج صدا» را بزنید."; e2.big = true;
              throw e2;
            }
            acc = await fullPeaks(file, job); via = "full";
          }
        }
        if (cancelled(job)) throw CancelErr();
        if (!acc.n || acc.top <= 0) { var e3 = new Error("silent"); e3.fa = "صدای این فایل خالی یا بی‌صداست."; throw e3; }
        var f3 = finish(acc.pk, acc.n, acc.top);
        done(f3, acc.n, via);
        dbPut(W.key, { rate: PR, n: acc.n, q: compand(f3.levels[0]), edges: Array.from(f3.edges), at: Date.now(), name: file.name || "", prj: (function () { try { return H.prjId() || ""; } catch (e) { return ""; } })() }).catch(function () {});
        H.logRun("موج صدا ساخته شد (" + via + "، " + (Math.round((performance.now() - t0) / 100) / 10) + " ث، " + Math.round(acc.n / PR) + " ث صدا).");
        return W;
      } catch (e) {
        if (W.job === job) {
          W.busy = false; W.raw = null; W.n = 0; W.acc = null;
          if (!(e && e.cancelled)) { W.failed = e; W.msg = e.fa || ("ساخت موج صدا ممکن نشد: " + reasonFa(e)); H.logRun("موج صدا: " + W.msg); }
          else { W.msg = "ساخت موج متوقف شد؛ برای ادامه «ساخت موج صدا» را بزنید."; W.failed = { stopped: true }; }
          W.promise = null;
          uiWave(); V.dirty = true;
        }
        return null;
      }
    })();
    function done(fin, n, how) {
      if (W.job !== job) return;
      W.levels = fin.levels; W.edges = fin.edges; W.n = n; W.dur = n / PR; W.raw = null; W.acc = null; W.done = true; W.busy = false; W.prog = 1; W.msg = "";
      W.via = how;
      uiWave(); V.dirty = true;
      if (V.visible) syncZoom();
    }
    return W.promise;
  }
  function uiWave() {
    var b = $("weWave"), c = $("weWaveStop"), p = $("weProg"), f = S.file;
    c.hidden = !W.busy;
    p.hidden = !W.busy;
    b.hidden = W.busy || (W.file === f && W.done) || !f;
    b.textContent = W.failed && W.failed.big ? "ساخت موج صدا (حافظهٔ زیاد)" : "ساخت موج صدا";
    var t = "";
    if (!f) t = video() && video().currentSrc ? "موج صدا فقط برای ویدیوی روی همین دستگاه ساخته می‌شود." : "ویدیویی باز نیست؛ زمان‌ها بدون موج و پخش ویرایش می‌شوند.";
    else if (W.busy) t = "در حال ساخت موج صدا…";
    else if (W.msg) t = W.msg;
    $("weStatus").textContent = t;
  }

  /* ======================================================================
     2. Drawing
     ====================================================================== */
  function ensureSize() {
    var dpr = Math.min(3, window.devicePixelRatio || 1), w = V.w;
    if (!w) return false;
    var bw = Math.round(w * dpr), bh = Math.round(TL_H * dpr);
    if (cv.width !== bw || cv.height !== bh || V.dpr !== dpr) { cv.width = bw; cv.height = bh; V.dpr = dpr; }
    return true;
  }
  var STEPS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  function rulerLabel(t, step) {
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t - h * 3600 - m * 60;
    var ss = step < 0.1 ? s.toFixed(2) : step < 1 ? s.toFixed(1) : String(Math.round(s));
    if (s < 10 - 1e-9) ss = "0" + ss;
    return fa((h ? h + ":" + (m < 10 ? "0" : "") : "") + m + ":" + ss);
  }
  function draw() {
    V.dirty = false;
    if (!ensureSize()) return;
    var w = V.w, Hh = TL_H, C = colors(), pps = V.pps, t0 = V.t0, t1 = t0 + w / pps, a = segs();
    ctx.setTransform(V.dpr, 0, 0, V.dpr, 0, 0);
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, w, Hh);
    var d = dur();
    if (t0 < 0) { ctx.globalAlpha = 0.5; ctx.fillStyle = C.faint; ctx.fillRect(0, 0, xAt(0), Hh); ctx.globalAlpha = 1; }
    if (t1 > d) { ctx.globalAlpha = 0.5; ctx.fillStyle = C.faint; ctx.fillRect(xAt(d), 0, w - xAt(d), Hh); ctx.globalAlpha = 1; }
    /* ruler */
    var step = 3600;
    for (var k = 0; k < STEPS.length; k++) if (STEPS[k] * pps >= 72) { step = STEPS[k]; break; }
    ctx.font = "11px Vazirmatn, Tahoma, sans-serif"; ctx.textBaseline = "top"; ctx.textAlign = "left"; ctx.direction = "ltr";
    ctx.strokeStyle = C.faint; ctx.fillStyle = C.ink2; ctx.lineWidth = 1;
    ctx.beginPath();
    var minor = step / 5;
    for (var tm = Math.floor(Math.max(0, t0) / minor) * minor; tm <= t1; tm += minor) {
      var xm = Math.round(xAt(tm)) + 0.5, major = Math.abs(tm / step - Math.round(tm / step)) < 1e-6;
      ctx.moveTo(xm, major ? RULER - 8 : RULER - 4); ctx.lineTo(xm, RULER);
      if (major) { ctx.moveTo(xm, RULER); ctx.lineTo(xm, Hh); }
    }
    ctx.stroke();
    for (var tt = Math.floor(Math.max(0, t0) / step) * step; tt <= t1; tt += step) ctx.fillText(rulerLabel(tt, step), Math.round(xAt(tt)) + 3, 3);
    ctx.strokeStyle = C.line; ctx.beginPath(); ctx.moveTo(0, RULER + 0.5); ctx.lineTo(w, RULER + 0.5); ctx.stroke();

    /* wave */
    var mid = (RULER + Hh) / 2 + 1, amp = (Hh - RULER) / 2 - 6, has = false;
    ctx.fillStyle = C.ink2; ctx.globalAlpha = 0.5;
    if (W.file === S.file && W.levels) {
      has = true;
      var spp = PR / pps, lv = 0;
      while (lv + 1 < W.levels.length && spp >= 16) { spp /= 4; lv++; }
      var L = W.levels[lv], rate = PR / Math.pow(4, lv), gain = 1;
      drawWave(L, rate, gain, w, t0, pps, mid, amp, 0);
    } else if (W.file === S.file && W.raw && W.n) {
      has = true;
      drawWave(W.raw, PR, W.top > 0 ? 1 / W.top : 1, w, t0, pps, mid, amp, W.n, 48);
    }
    ctx.globalAlpha = 1;
    if (!has) { ctx.strokeStyle = C.faint; ctx.beginPath(); ctx.moveTo(0, Math.round(mid) + 0.5); ctx.lineTo(w, Math.round(mid) + 0.5); ctx.stroke(); }
    /* silence edges (snap targets) */
    if (cfg.snap && W.edges && W.file === S.file && pps > 15) {
      var E = W.edges, i0 = lowerBound(E, t0);
      ctx.fillStyle = C.ok; ctx.globalAlpha = 0.75;
      for (var ei = i0; ei < E.length && E[ei] <= t1; ei++) ctx.fillRect(Math.round(xAt(E[ei])) - 0.5, Hh - 7, 1.5, 7);
      ctx.globalAlpha = 1;
    }

    /* cue blocks */
    var y0 = RULER + 5, bh = Hh - RULER - 10, rtl = H.rtl();
    ctx.textBaseline = "top";
    for (var i = 0; i < a.length; i++) {
      var s = a[i];
      if (s.end < t0 || s.start > t1) continue;
      var x0 = xAt(s.start), x1 = xAt(s.end), sel = i === V.sel, iss = V.iss[i] || 0;
      if (x1 - x0 < 1) x1 = x0 + 1;
      ctx.globalAlpha = sel ? 0.30 : 0.16; ctx.fillStyle = iss === 2 ? C.red : C.acc;
      ctx.fillRect(x0, y0, x1 - x0, bh);
      ctx.globalAlpha = 1;
      ctx.lineWidth = sel ? 2 : 1; ctx.strokeStyle = sel ? C.acc : iss === 2 ? C.red : C.line;
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, Math.max(1, x1 - x0 - 1), bh - 1);
      if (iss === 1) { ctx.fillStyle = C.warn; ctx.fillRect(x0 + 1, y0 + bh - 4, Math.max(1, x1 - x0 - 2), 3); }
      /* overlap with the previous line */
      if (i > 0 && a[i - 1].end > s.start + 0.0005) { ctx.fillStyle = C.red; ctx.globalAlpha = 0.35; ctx.fillRect(x0, y0, Math.min(x1, xAt(a[i - 1].end)) - x0, bh); ctx.globalAlpha = 1; }
      if (x1 - x0 > 22) {
        ctx.save(); ctx.beginPath(); ctx.rect(x0 + 4, y0, x1 - x0 - 8, bh); ctx.clip();
        ctx.direction = rtl ? "rtl" : "ltr"; ctx.textAlign = rtl ? "right" : "left";
        var tx = rtl ? x1 - 7 : x0 + 7, lines = String(s.text || s.original || "").split("\n");
        ctx.font = "600 11px Vazirmatn, Tahoma, sans-serif"; ctx.fillStyle = sel ? C.acc : C.ink2;
        ctx.fillText(fa(i + 1), tx, y0 + 4);
        ctx.font = "500 13px Vazirmatn, Tahoma, sans-serif"; ctx.fillStyle = C.ink;
        for (var li = 0; li < Math.min(3, lines.length); li++) ctx.fillText(flat(lines[li]), tx, y0 + 20 + li * 18);
        ctx.restore();
      }
      if (sel) {
        /* grips */
        ctx.fillStyle = C.acc;
        roundRect(x0 - 5, y0 + bh / 2 - 22, 10, 44, 4); roundRect(x1 - 5, y0 + bh / 2 - 22, 10, 44, 4);
        ctx.strokeStyle = C.accText; ctx.lineWidth = 1.5; ctx.beginPath();
        ctx.moveTo(x0 - 1, y0 + bh / 2 - 8); ctx.lineTo(x0 - 1, y0 + bh / 2 + 8); ctx.moveTo(x0 + 2, y0 + bh / 2 - 8); ctx.lineTo(x0 + 2, y0 + bh / 2 + 8);
        ctx.moveTo(x1 - 2, y0 + bh / 2 - 8); ctx.lineTo(x1 - 2, y0 + bh / 2 + 8); ctx.moveTo(x1 + 1, y0 + bh / 2 - 8); ctx.lineTo(x1 + 1, y0 + bh / 2 + 8);
        ctx.stroke();
      }
    }
    /* snap guide */
    if (V.snapT != null) { ctx.strokeStyle = C.ok; ctx.lineWidth = 2; ctx.setLineDash([4, 3]); ctx.beginPath(); var sx = Math.round(xAt(V.snapT)) + 0.5; ctx.moveTo(sx, RULER); ctx.lineTo(sx, Hh); ctx.stroke(); ctx.setLineDash([]); }
    /* build progress */
    if (W.busy && W.file === S.file && W.prog > 0) {
      var px = xAt(W.prog * d);
      if (px > 0 && px < w) { ctx.fillStyle = C.acc; ctx.globalAlpha = 0.6; ctx.fillRect(px, RULER + 1, 2, Hh - RULER); ctx.globalAlpha = 1; }
    }
    /* playhead */
    var hx = Math.round(xAt(vt())) + 0.5;
    if (hx >= -6 && hx <= w + 6) {
      ctx.strokeStyle = C.red; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(hx, 0); ctx.lineTo(hx, Hh); ctx.stroke();
      ctx.fillStyle = C.red; ctx.beginPath(); ctx.moveTo(hx - 6, 0); ctx.lineTo(hx + 6, 0); ctx.lineTo(hx, 8); ctx.closePath(); ctx.fill();
    }
  }
  function roundRect(x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r); ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h); ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath(); ctx.fill();
  }
  /* one bar per CSS pixel; lim>0 = raw array still being built (only n entries are valid, sample at most cap per pixel) */
  function drawWave(L, rate, gain, w, t0, pps, mid, amp, lim, cap) {
    var n = lim || L.length, perPx = rate / pps, k;
    ctx.beginPath();
    for (var px = 0; px < w; px++) {
      var ta = t0 + px / pps;
      if (ta < 0) continue;
      var ia = Math.floor(ta * rate);
      if (ia >= n) break;
      var ib = Math.max(ia + 1, Math.floor((ta + 1 / pps) * rate)), m = 0, st = 1;
      if (ib > n) ib = n;
      if (cap && ib - ia > cap) st = Math.ceil((ib - ia) / cap);
      for (k = ia; k < ib; k += st) if (L[k] > m) m = L[k];
      if (perPx < 1 && ia + 1 < n) { var fr = ta * rate - ia; m = L[ia] * (1 - fr) + L[ia + 1] * fr; }
      m *= gain; if (m > 1) m = 1;
      var hgt = Math.max(0.5, Math.pow(m, 0.7) * amp);
      ctx.rect(px, mid - hgt, 1, hgt * 2);
    }
    ctx.fill();
  }
  function lowerBound(A, x) { var lo = 0, hi = A.length; while (lo < hi) { var m = (lo + hi) >> 1; if (A[m] < x) lo = m + 1; else hi = m; } return lo; }

  /* ======================================================================
     3. Editing (all writes go through commit → the app's refresh, undo and autosave)
     ====================================================================== */
  function commit(structural, i) {
    flushText(true);
    try { H.commit(!!structural, i); } catch (e) { H.logRun("ویرایشگر موج صدا: " + String((e && e.message) || e)); }
    V.segsRef = S.segments; V.segsLen = S.segments.length;
    issuesSoon(0);
    panel(); undoUi();
    V.dirty = true;
  }
  function issuesSoon(ms) {
    clearTimeout(V.issT);
    V.issT = setTimeout(function () {
      var a = segs(), out = new Array(a.length);
      for (var i = 0; i < a.length; i++) {
        var x = [];
        try { x = H.issues(a[i], i) || []; } catch (e) { x = []; }
        out[i] = x.some(function (q) { return q[2]; }) ? 2 : x.length ? 1 : 0;
      }
      V.iss = out; V.dirty = true;
      if (V.sel >= 0) issLine();
    }, ms == null ? 250 : ms);
  }
  function issLine() {
    var s = segs()[V.sel], p = $("weIss");
    if (!s) { p.hidden = true; return; }
    var x = [];
    try { x = H.issues(s, V.sel) || []; } catch (e) {}
    p.textContent = x.map(function (q) { return q[1]; }).join(" · ");
    p.hidden = !x.length;
    p.classList.toggle("is-bad", x.some(function (q) { return q[2]; }));
  }
  function select(i, o) {
    o = o || {};
    var a = segs();
    if (V.sel !== i) flushText(true);
    V.sel = i >= 0 && i < a.length ? i : -1;
    var s = a[V.sel];
    if (s && o.seek) { var v = video(); if (v && v.readyState >= 1) v.currentTime = s.start + 0.001; V.lastT = -1; }
    if (s && o.reveal) { var span = V.w / V.pps; if (s.start < V.t0 || s.end > V.t0 + span) setT0(s.start - span * 0.25); }
    panel();
    if (o.focus && s) { var ta = $("weText"); try { ta.focus({ preventScroll: true }); var L = ta.value.length; ta.setSelectionRange(L, L); } catch (e) {} }
    V.dirty = true;
  }
  function cpsOf(s) { var d = s.end - s.start, n = flat(s.text || "").replace(/\s/g, "").length; return d > 0 ? n / d : 0; }
  function panel() {
    var s = segs()[V.sel], has = !!s;
    $("weNone").hidden = has; $("weEdit").hidden = !has;
    $("weCueTitle").textContent = has ? "زیرنویس " + fa(V.sel + 1) + " از " + fa(segs().length) : "زیرنویسی انتخاب نشده";
    var cps = $("weCps");
    undoUi();
    if (!has) { cps.hidden = true; return; }
    var st = $("weStart"), en = $("weEnd"), ta = $("weText");
    if (doc.activeElement !== st) st.value = fmtT(s.start);
    if (doc.activeElement !== en) en.value = fmtT(s.end);
    $("weDur").textContent = "مدت " + fa((s.end - s.start).toFixed(2)) + " ث";
    var c = cpsOf(s);
    cps.hidden = false; cps.textContent = fa(c.toFixed(1)) + " نویسه در ثانیه";
    cps.title = "سرعت خواندن (بدون فاصله‌ها)";
    if (doc.activeElement !== ta || ta.dataset.i !== String(V.sel)) { ta.value = s.text || ""; ta.dataset.i = String(V.sel); ta.dataset.before = s.text || ""; }
    ta.dir = H.tgtDir();
    var src = flat(s.original);
    $("weSrcBox").hidden = !src || src === flat(s.text);
    $("weSrc").textContent = s.original || "";
    issLine();
  }
  function cpsLive() { var s = segs()[V.sel]; if (s) $("weCps").textContent = fa(cpsOf(s).toFixed(1)) + " نویسه در ثانیه"; }
  function undoUi() {
    var u = { u: 0, r: 0 };
    try { u = H.undoInfo(); } catch (e) {}
    var a = root.querySelector('[data-we="undo"]'), b = root.querySelector('[data-we="redo"]');
    a.disabled = !u.u; b.disabled = !u.r;
    var a2 = segs(), s = a2[V.sel], hasS = !!s;
    root.querySelector('[data-we="split"]').disabled = !hasS;
    root.querySelector('[data-we="merge"]').disabled = !hasS || V.sel >= a2.length - 1;
    root.querySelector('[data-we="del"]').disabled = !hasS;
  }
  /* text typed in the panel: live on the video, saved (one undo step) after a short pause or on leaving the box */
  function flushText(now) {
    if (!V.textT) return;
    clearTimeout(V.textT); V.textT = 0;
    var ta = $("weText"), i = +ta.dataset.i, s = segs()[i];
    if (!s) return;
    try { H.commit(false, i); } catch (e) {}
    V.segsRef = S.segments; V.segsLen = S.segments.length;
    undoUi(); issuesSoon();
    if (now) {}
  }
  function textEnded() {
    var ta = $("weText"), i = +ta.dataset.i, s = segs()[i];
    flushText(true);
    if (s && ta.dataset.before !== ta.value) { try { H.textEdited(s, ta.dataset.before || "", ta.value); } catch (e) {} ta.dataset.before = ta.value; }
  }
  function neighbours(i) {
    var a = segs(), s = a[i], p = a[i - 1], n = a[i + 1];
    return { lo: p ? Math.min(p.end, s.start) : 0, hi: n ? Math.max(n.start, s.end) : Math.max(dur(), s.end) };
  }
  function nudge(which, d) {
    var i = V.sel, s = segs()[i];
    if (!s) { note("اول یک زیرنویس را انتخاب کنید."); return; }
    var nb = neighbours(i);
    if (which === "start") s.start = clamp(s.start + d, nb.lo, s.end - MIN_DUR);
    else s.end = clamp(s.end + d, s.start + MIN_DUR, nb.hi);
    roundCue(s); commit(false, i);
  }
  function roundCue(s) { s.start = Math.max(0, Math.round(s.start * 1000) / 1000); s.end = Math.max(s.start + 0.05, Math.round(s.end * 1000) / 1000); }
  function setNow(which) {
    var i = V.sel, s = segs()[i];
    if (!s) { note("اول یک زیرنویس را انتخاب کنید."); return; }
    var t = vt(), nb = neighbours(i), len = s.end - s.start;
    if (which === "start") {
      if (t < nb.lo - 0.001) { note("شروع نمی‌تواند پیش از پایان زیرنویس قبلی باشد.", true); return; }
      s.start = t; if (s.end < t + MIN_DUR) s.end = Math.min(nb.hi, t + Math.max(len, 1));
      if (s.end < s.start + MIN_DUR) { note("اینجا جای کافی نیست.", true); return; }
    } else {
      if (t > nb.hi + 0.001) { note("پایان نمی‌تواند بعد از شروع زیرنویس بعدی باشد.", true); return; }
      s.end = t; if (s.start > t - MIN_DUR) s.start = Math.max(nb.lo, t - Math.max(len, 1));
      if (s.end < s.start + MIN_DUR) { note("اینجا جای کافی نیست.", true); return; }
    }
    roundCue(s); commit(false, i);
  }
  function splitCue() {
    var a = segs(), i = V.sel, s = a[i];
    if (!s) { note("اول زیرنویسی را که می‌خواهید بشکنید انتخاب کنید."); return; }
    flushText(true);
    var ta = $("weText"), txt = s.text || "", pos = doc.activeElement === ta ? ta.selectionStart : -1, A = "", B = "";
    var t = vt(), mid, how;
    if (t > s.start + 0.1 && t < s.end - 0.1) { mid = t; how = "نشانگر پخش"; }
    else mid = null;
    /* a cue not translated yet: its source (original) is cut, at the playhead or by length (ZFE.splitPlan) */
    var pre = !flat(txt) && flat(s.original) && window.ZFE && window.ZFE.splitPlan ? window.ZFE.splitPlan(s, { t: t, splitText: H.splitText, splitOrig: H.splitOrig }) : null;
    if (pre && pre.err) pre = null;
    if (pre) { mid = pre.mid; how = pre.by === "playhead" ? "نشانگر پخش" : "به نسبت متن اصلی"; }
    if (pos > 0 && pos < txt.length) { A = txt.slice(0, pos).trim(); B = txt.slice(pos).trim(); }
    if (!pre && (!A || !B)) {
      var ratio0 = mid != null ? (mid - s.start) / (s.end - s.start) : 0.5;
      var sp = H.splitText(txt, ratio0);
      if (sp) { A = sp[0]; B = sp[1]; } else { A = txt.trim(); B = ""; }
    }
    if (mid == null) {
      var la = flat(A).length, lb = flat(B).length;
      mid = lb ? s.start + (s.end - s.start) * (la / Math.max(1, la + lb)) : s.start + (s.end - s.start) / 2;
      how = lb ? "به نسبت متن" : "وسط زیرنویس";
    }
    mid = clamp(mid, s.start + 0.1, s.end - 0.1);
    if (s.end - s.start < 0.3) { note("این زیرنویس برای شکستن خیلی کوتاه است.", true); return; }
    var ratio = (mid - s.start) / (s.end - s.start), o = pre ? pre.original : s.original ? H.splitOrig(s.original, ratio) : ["", ""];
    var n, at = Math.round(mid * 1000) / 1000;
    if (window.ZFE && window.ZFE.splitCueData) {
      /* the app's own split (zf-edit.js): every cue field survives on both halves, the same object stays at index i */
      var trp = {}; if (s.tr) Object.keys(s.tr).forEach(function (k) { trp[k] = H.splitOrig(s.tr[k] || "", ratio); });
      var two = window.ZFE.splitCueData(s, at, { text: [A, B], original: o, tr: trp });
      Object.keys(s).forEach(function (k) { if (!(k in two[0])) delete s[k]; }); Object.assign(s, two[0]); n = two[1];
    } else {
      n = { start: at, end: s.end, text: B, original: o[1], spk: s.spk || "", top: !!s.top };
      if (s.lp) n.lp = { x: s.lp.x, y: s.lp.y };
      if (s.tr) { n.tr = {}; Object.keys(s.tr).forEach(function (k) { var q = H.splitOrig(s.tr[k] || "", ratio); s.tr[k] = q[0]; n.tr[k] = q[1]; }); }
      s.end = n.start; s.text = A; s.original = o[0];
    }
    a.splice(i + 1, 0, n);
    commit(true);
    select(i + 1);
    note("شکسته شد در " + fa(fmtT(mid)) + " (" + how + ").");
  }
  function mergeCue() {
    var a = segs(), i = V.sel, s = a[i], n = a[i + 1];
    if (!s || !n) { note("زیرنویس بعدی برای ادغام وجود ندارد."); return; }
    flushText(true);
    function j(x, y) { x = flat(x); y = flat(y); return x && y ? x + " " + y : x || y; }
    if (window.ZFE && window.ZFE.mergeCueData) {
      /* the app's own merge (zf-edit.js): every field kept, every language joined */
      var m = window.ZFE.mergeCueData(s, n, H.rebreak);
      Object.keys(s).forEach(function (k) { if (!(k in m)) delete s[k]; }); Object.assign(s, m);
    } else {
      s.end = Math.max(s.end, n.end);
      var t = j(s.text, n.text);
      s.text = t ? H.rebreak(t) : "";
      s.original = j(s.original, n.original);
      if (!s.spk && n.spk) s.spk = n.spk;
      if (n.tr) { s.tr = s.tr || {}; Object.keys(n.tr).forEach(function (k) { s.tr[k] = H.rebreak(j(s.tr[k], n.tr[k])); }); }
    }
    a.splice(i + 1, 1);
    commit(true);
    select(i);
    note("زیرنویس " + fa(i + 1) + " با بعدی ادغام شد.");
  }
  function insertCue() {
    var a = segs(), t = vt(), i, k;
    flushText(true);
    /* inside a line → the gap after it */
    for (k = 0; k < a.length; k++) if (t >= a[k].start && t < a[k].end) { t = a[k].end + 0.05; break; }
    var next = null;
    for (k = 0; k < a.length; k++) if (a[k].start >= t - 0.0005) { next = a[k]; break; }
    var prev = null;
    for (k = a.length - 1; k >= 0; k--) if (a[k].end <= t + 0.0005) { prev = a[k]; break; }
    if (prev && prev.end > t) t = prev.end;
    var end = Math.min(t + 2, next ? next.start - 0.05 : Math.max(dur(), t + 2));
    if (end - t < 0.3) { note("در جای نشانگر پخش جای خالی نیست؛ نشانگر را به فاصلهٔ بین دو زیرنویس ببرید.", true); return; }
    var c = { start: Math.round(t * 1000) / 1000, end: Math.round(end * 1000) / 1000, text: "", original: "", spk: "", top: false };
    i = next ? a.indexOf(next) : a.length;
    a.splice(i, 0, c);
    commit(true);
    if (!S.segments.length) return;
    select(i, { reveal: true, focus: !V.touch });
    note("زیرنویس " + fa(i + 1) + " ساخته شد؛ متنش را بنویسید.");
  }
  function deleteCue() {
    var a = segs(), i = V.sel;
    if (!a[i]) { note("اول یک زیرنویس را انتخاب کنید."); return; }
    V.textT && clearTimeout(V.textT); V.textT = 0;
    a.splice(i, 1);
    commit(true);
    select(Math.min(i, segs().length - 1));
    note("زیرنویس " + fa(i + 1) + " حذف شد. با «واگرد» برمی‌گردد.");
  }
  function goCue(dir) {
    var a = segs();
    if (!a.length) return;
    var i = V.sel;
    if (i < 0) { var t = vt(); i = dir > 0 ? -1 : a.length; for (var k = 0; k < a.length; k++) if (a[k].start >= t) { i = dir > 0 ? k - 1 : k; break; } }
    var j = clamp(i + dir, 0, a.length - 1);
    select(j, { seek: true, reveal: true });
  }
  function doUndo(back) {
    flushText(true);
    try { if (back) H.undo(); else H.redo(); } catch (e) {}
    afterExternal();
  }
  function playCue() {
    var s = segs()[V.sel], v = video();
    if (!s || !v) return;
    v.currentTime = s.start; V.stopAt = s.end;
    v.play().catch(function () {});
  }
  function togglePlay() { var v = video(); if (!v || !v.currentSrc) { note("ویدیویی برای پخش باز نیست."); return; } V.stopAt = null; if (v.paused) v.play().catch(function () {}); else v.pause(); }
  function seekBy(d) { var v = video(); if (!v || v.readyState < 1) return; v.currentTime = clamp(v.currentTime + d, 0, dur()); V.lastT = -1; reveal(v.currentTime); }

  /* ======================================================================
     4. Pointer: pan / fling / pinch / tap / edge + body drag / long-press
     ====================================================================== */
  function hit(x, y) {
    if (y < RULER) return null;
    var a = segs(), tol = V.touch ? 18 : 6, best = null;
    var s = a[V.sel];
    if (s) {
      var sx0 = xAt(s.start), sx1 = xAt(s.end), narrow = sx1 - sx0 < tol * 2.5;
      if (Math.abs(x - sx1) <= tol && (!narrow || x >= (sx0 + sx1) / 2)) return { i: V.sel, mode: "end" };
      if (Math.abs(x - sx0) <= tol) return { i: V.sel, mode: "start" };
      if (x >= sx0 && x <= sx1) return { i: V.sel, mode: "body" };
    }
    var t = tAt(x), etol = tol / V.pps;
    for (var i = 0; i < a.length; i++) {
      var c = a[i];
      if (c.end < t - etol) continue;
      if (c.start > t + etol) break;
      if (!V.touch) {
        if (Math.abs(t - c.start) <= etol) { best = { i: i, mode: "start" }; break; }
        if (Math.abs(t - c.end) <= etol) best = { i: i, mode: "end" };
      }
      if (t >= c.start && t <= c.end && !best) best = { i: i, mode: "body" };
    }
    return best;
  }
  function snapTo(t, ignore) {
    if (!cfg.snap) return null;
    var thr = 10 / V.pps, best = null, bd = thr;
    function tryT(x) { var d = Math.abs(x - t); if (d < bd) { bd = d; best = x; } }
    var v = video(); if (v && v.currentSrc) tryT(vt());
    if (W.edges && W.file === S.file) { var E = W.edges, k = lowerBound(E, t); if (k < E.length) tryT(E[k]); if (k > 0) tryT(E[k - 1]); }
    var a = segs(), s = a[ignore];
    if (s) { if (a[ignore - 1]) tryT(a[ignore - 1].end); if (a[ignore + 1]) tryT(a[ignore + 1].start); }
    return best;
  }
  function pos(e) { var r = V.rect || cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  function stopFling() { V.fling = null; }
  function onDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    V.rect = cv.getBoundingClientRect();
    V.ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    try { cv.setPointerCapture(e.pointerId); } catch (er) {}
    stopFling();
    var ids = Object.keys(V.ptrs);
    if (ids.length === 2) {
      cancelDrag();
      var a = V.ptrs[ids[0]], b = V.ptrs[ids[1]], mx = (a.x + b.x) / 2 - V.rect.left;
      V.pinch = { d: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), pps: V.pps, t: tAt(mx) };
      return;
    }
    if (ids.length > 2) return;
    V.touch = e.pointerType !== "mouse";
    var p = pos(e), h = hit(p.x, p.y), mode;
    if (p.y < RULER) mode = "scrub";
    else if (h && (!V.touch || h.i === V.sel)) mode = h.mode;
    else mode = "pan";
    V.drag = { id: e.pointerId, x0: p.x, y0: p.y, x: p.x, t0v: V.t0, tAt0: tAt(p.x), mode: mode, hit: h, moved: false, vs: [[performance.now(), p.x]] };
    if (h && mode !== "pan") { if (!V.touch && h.i !== V.sel) select(h.i); grab(h.i); }
    if (mode === "scrub") scrubTo(p.x);
    if (V.touch && h && mode === "pan") {
      /* long-press picks up a line that is not selected yet */
      clearTimeout(V.lp);
      V.lp = setTimeout(function () {
        var d = V.drag;
        if (!d || d.moved || d.id !== e.pointerId) return;
        select(h.i); grab(h.i); d.mode = "body"; d.tAt0 = tAt(d.x);
        try { navigator.vibrate && navigator.vibrate(12); } catch (er) {}
        V.dirty = true;
      }, 420);
    }
    if (e.pointerType === "mouse") e.preventDefault();
  }
  function grab(i) {
    var s = segs()[i], d = V.drag;
    if (!s || !d) return;
    var nb = neighbours(i);
    d.i = i; d.s = s; d.st = s.start; d.en = s.end; d.lo = nb.lo; d.hi = nb.hi;
  }
  function cancelDrag() {
    clearTimeout(V.lp);
    var d = V.drag;
    if (d && d.s && d.moved && /start|end|body/.test(d.mode)) { d.s.start = d.st; d.s.end = d.en; V.capDirty = true; }
    V.drag = null; V.snapT = null; V.dirty = true;
  }
  function scrubTo(x) { var v = video(); if (!v || v.readyState < 1) return; v.currentTime = clamp(tAt(x), 0, dur()); V.lastT = -1; V.dirty = true; }
  function applyDrag() {
    var d = V.drag;
    if (!d || !d.s) return;
    var s = d.s, dt = tAt(d.x) - d.tAt0, sn;
    V.snapT = null;
    if (d.mode === "body") {
      var len = d.en - d.st, ns = d.st + dt;
      var a1 = snapTo(ns, d.i), a2 = snapTo(ns + len, d.i);
      if (a1 != null && (a2 == null || Math.abs(a1 - ns) <= Math.abs(a2 - ns - len))) { ns = a1; V.snapT = a1; }
      else if (a2 != null) { ns = a2 - len; V.snapT = a2; }
      ns = clamp(ns, d.lo, d.hi - len);
      s.start = ns; s.end = ns + len;
    } else if (d.mode === "start") {
      var t = d.st + dt; sn = snapTo(t, d.i); if (sn != null) { t = sn; V.snapT = sn; }
      s.start = clamp(t, d.lo, d.en - MIN_DUR);
    } else if (d.mode === "end") {
      var t2 = d.en + dt; sn = snapTo(t2, d.i); if (sn != null) { t2 = sn; V.snapT = sn; }
      s.end = clamp(t2, d.st + MIN_DUR, d.hi);
    }
    V.capDirty = true; V.dirty = true;
  }
  function onMove(e) {
    if (!V.ptrs[e.pointerId]) {
      if (e.pointerType === "mouse") {
        if (!V.rect) V.rect = cv.getBoundingClientRect();
        var p0 = pos(e), h0 = hit(p0.x, p0.y);
        var cur = p0.y < RULER ? "col-resize" : !h0 ? "grab" : h0.mode === "body" ? "move" : "ew-resize";
        if (cv.style.cursor !== cur) cv.style.cursor = cur;
      }
      return;
    }
    V.ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    if (V.pinch) {
      var ids = Object.keys(V.ptrs);
      if (ids.length < 2) return;
      var a = V.ptrs[ids[0]], b = V.ptrs[ids[1]], mx = (a.x + b.x) / 2 - V.rect.left;
      var np = clamp(V.pinch.pps * Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) / V.pinch.d, Math.min(fitPps(), PPS_MAX), PPS_MAX);
      V.pps = np; setT0(V.pinch.t - mx / np); syncZoom.soon = true;
      return;
    }
    var d = V.drag;
    if (!d || d.id !== e.pointerId) return;
    var p = pos(e);
    d.x = p.x;
    if (!d.moved) {
      if (Math.abs(p.x - d.x0) < (V.touch ? 8 : 3) && Math.abs(p.y - d.y0) < (V.touch ? 10 : 4)) return;
      d.moved = true; clearTimeout(V.lp);
    }
    if (d.mode === "pan") {
      setT0(d.t0v - (p.x - d.x0) / V.pps);
      d.vs.push([performance.now(), p.x]); if (d.vs.length > 8) d.vs.shift();
    } else if (d.mode === "scrub") scrubTo(p.x);
    else applyDrag();
  }
  function onUp(e) {
    var had = !!V.ptrs[e.pointerId];
    delete V.ptrs[e.pointerId];
    if (!had) return;
    if (V.pinch) { if (Object.keys(V.ptrs).length < 2) { V.pinch = null; cfg.pps = V.pps; saveCfg(); syncZoom(); } V.drag = null; return; }
    var d = V.drag;
    if (!d || d.id !== e.pointerId) return;
    clearTimeout(V.lp);
    if (e.type === "pointercancel") { cancelDrag(); return; }
    V.drag = null; V.snapT = null;
    if (!d.moved) {
      if (d.mode === "scrub") return;
      var t = tAt(d.x), h = d.hit, now = performance.now();
      if (h) {
        var dbl = V.lastTap && V.lastTap.i === h.i && now - V.lastTap.t < 350;
        V.lastTap = { i: h.i, t: now };
        if (dbl) { select(h.i, { focus: true }); return; }
        if (h.i !== V.sel || !V.touch || h.mode === "body") { select(h.i); var v = video(); if (v && v.readyState >= 1) { v.currentTime = segs()[h.i].start + 0.001; V.lastT = -1; } }
      } else {
        V.lastTap = null;
        var v2 = video(); if (v2 && v2.readyState >= 1) { v2.currentTime = clamp(t, 0, dur()); V.lastT = -1; }
        select(-1);
      }
      V.dirty = true;
      return;
    }
    if (d.mode === "pan") {
      var vs = d.vs, n = vs.length;
      if (n >= 2) {
        var j = 0; while (j < n - 1 && vs[n - 1][0] - vs[j][0] > 100) j++;
        var dtm = vs[n - 1][0] - vs[j][0], vx = dtm > 0 ? (vs[n - 1][1] - vs[j][1]) / dtm : 0;
        if (Math.abs(vx) > 0.25) V.fling = { v: vx, t: performance.now() };
      }
      return;
    }
    if (d.s && /start|end|body/.test(d.mode)) {
      roundCue(d.s);
      var i = segs().indexOf(d.s);
      if (d.s.start !== d.st || d.s.end !== d.en) commit(false, i);
      if (i !== V.sel) select(i); else panel();
    }
  }
  function onWheel(e) {
    e.preventDefault();
    stopFling();
    if (!V.rect) V.rect = cv.getBoundingClientRect();
    var x = e.clientX - V.rect.left;
    if (e.ctrlKey || e.metaKey) { setPps(V.pps * Math.exp(-e.deltaY * 0.002), tAt(x), x); return; }
    var dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (e.deltaMode === 1) dx *= 16;
    setT0(V.t0 + dx / V.pps);
  }

  /* ======================================================================
     5. Frame loop (only while the page is open)
     ====================================================================== */
  function afterExternal() {
    V.segsRef = S.segments; V.segsLen = S.segments.length;
    if (V.sel >= V.segsLen) V.sel = V.segsLen - 1;
    issuesSoon(0); panel(); undoUi(); V.dirty = true;
  }
  function tick(now) {
    V.raf = 0;
    if (!V.visible) return;
    if (S.segments !== V.segsRef || S.segments.length !== V.segsLen) afterExternal();
    var v = video(), t = vt(), playing = v && !v.paused && !v.ended;
    if (V.stopAt != null && playing && t >= V.stopAt) { v.pause(); V.stopAt = null; }
    if (t !== V.lastT) {
      V.lastT = t; V.dirty = true;
      var str = fa(fmtT(t));
      if (str !== V.lastTimeStr) { V.lastTimeStr = str; $("weTime").textContent = str; }
      if (playing && cfg.follow && !V.drag && !V.pinch && !V.fling) {
        var span = V.w / V.pps;
        if (t < V.t0 || t > V.t0 + span * 0.75) setT0(t - span * 0.25);
        /* the line under the playhead becomes the selected one (not while its text is being typed) */
        if (doc.activeElement !== $("weText")) {
          var a = segs(), cur = -1;
          for (var i = 0; i < a.length; i++) { if (a[i].start > t) break; if (t < a[i].end) cur = i; }
          if (cur >= 0 && cur !== V.sel) select(cur);
        }
      }
    }
    if (playing !== V.wasPlaying) {
      V.wasPlaying = playing;
      var pb = root.querySelector('[data-we="play"]');
      pb.querySelector("svg").innerHTML = IC[playing ? "pause" : "play"];
      pb.querySelector(".x-we__bl").textContent = playing ? "توقف" : "پخش";
    }
    if (V.fling) {
      var dtf = Math.min(48, now - V.fling.t); V.fling.t = now;
      setT0(V.t0 - V.fling.v * dtf / V.pps);
      V.fling.v *= Math.pow(0.94, dtf / 16);
      if (Math.abs(V.fling.v) < 0.03) V.fling = null;
    }
    var d = V.drag;
    if (d && d.moved && d.s && /start|end|body/.test(d.mode)) {
      /* auto-scroll while dragging a line near an edge */
      var edge = 28, sp = 0;
      if (d.x < edge) sp = -(edge - d.x) / 2; else if (d.x > V.w - edge) sp = (d.x - (V.w - edge)) / 2;
      if (sp) { setT0(V.t0 + sp / V.pps); applyDrag(); }
    }
    if (V.capDirty) { V.capDirty = false; try { H.updateCap(); } catch (e) {} if (d && d.s && segs()[V.sel] === d.s) liveTimes(d.s); }
    if (syncZoom.soon) { syncZoom.soon = false; syncZoom(); }
    if (W.busy) { var pr = $("weProg").firstChild, w = Math.round(W.prog * 1000) / 10 + "%"; if (pr.style.width !== w) pr.style.width = w; }
    if (V.dirty) draw();
    V.raf = requestAnimationFrame(tick);
  }
  function liveTimes(s) {
    $("weStart").value = fmtT(s.start); $("weEnd").value = fmtT(s.end);
    $("weDur").textContent = "مدت " + fa((s.end - s.start).toFixed(2)) + " ث";
    cpsLive();
  }
  function start() { if (!V.raf) V.raf = requestAnimationFrame(tick); }

  /* ---------- page enter / leave ---------- */
  function enter() {
    V.visible = true;
    V.rect = null;
    measure();
    afterExternal();
    if (V.sel < 0) { var t = vt(), a = segs(); for (var i = 0; i < a.length; i++) if (a[i].end > t) { V.sel = i; break; } panel(); }
    var f = S.file;
    if (f && !(W.file === f && (W.done || W.busy || W.failed))) loadFor(f);
    uiWave();
    if (!V.entered) { V.entered = true; setPps(cfg.pps || 80); var s = segs()[V.sel]; setT0(s ? s.start - (V.w / V.pps) * 0.2 : vt() - (V.w / V.pps) * 0.25); }
    else { syncZoom(); reveal(vt()); }
    start();
  }
  function leave() { V.visible = false; textEnded(); cancelDrag(); V.fling = null; }
  function measure() { var w = Math.round(tlBox.clientWidth); if (w && w !== V.w) { V.w = w; cv.style.width = w + "px"; cv.style.height = TL_H + "px"; V.dirty = true; } }
  if (window.ResizeObserver) new ResizeObserver(function (en) { var w = Math.round(en[0].contentRect.width); if (w && w !== V.w) { V.w = w; cv.style.width = w + "px"; V.dirty = true; V.rect = null; } }).observe(tlBox);
  window.addEventListener("resize", function () { V.rect = null; if (V.visible) measure(); });
  window.addEventListener("scroll", function () { V.rect = null; }, { passive: true });
  cv.style.height = TL_H + "px";

  doc.addEventListener("zf:page", function (e) {
    try { if (e.detail && e.detail.page === "wave") enter(); else if (V.visible) leave(); }
    catch (x) { H.logRun("ویرایشگر موج صدا: " + String((x && x.message) || x)); }
  });

  /* ---------- wiring ---------- */
  cv.addEventListener("pointerdown", onDown);
  cv.addEventListener("pointermove", onMove);
  cv.addEventListener("pointerup", onUp);
  cv.addEventListener("pointercancel", onUp);
  cv.addEventListener("lostpointercapture", function (e) { if (V.ptrs[e.pointerId]) onUp(e); });
  cv.addEventListener("wheel", onWheel, { passive: false });
  cv.addEventListener("contextmenu", function (e) { e.preventDefault(); });
  root.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("[data-we]") : null;
    if (!b || b.disabled) return;
    var a = b.dataset.we, c = V.w / 2;
    if (a === "play") togglePlay();
    else if (a === "prev") goCue(-1);
    else if (a === "next") goCue(1);
    else if (a === "split") splitCue();
    else if (a === "merge") mergeCue();
    else if (a === "add") insertCue();
    else if (a === "del") deleteCue();
    else if (a === "undo") doUndo(true);
    else if (a === "redo") doUndo(false);
    else if (a === "zin") setPps(V.pps * 1.6, tAt(c), c);
    else if (a === "zout") setPps(V.pps / 1.6, tAt(c), c);
    else if (a === "fit") { setPps(fitPps()); setT0(0); }
    else if (a === "snap") { cfg.snap = !cfg.snap; saveCfg(); toggles(); V.dirty = true; }
    else if (a === "follow") { cfg.follow = !cfg.follow; saveCfg(); toggles(); }
    else if (a === "playcue") playCue();
    else if (a === "startnow") setNow("start");
    else if (a === "endnow") setNow("end");
  });
  function toggles() {
    $("weSnap").setAttribute("aria-pressed", String(!!cfg.snap));
    $("weFollow").setAttribute("aria-pressed", String(!!cfg.follow));
  }
  toggles();
  $("weZoom").addEventListener("input", function () {
    var lo = Math.log(Math.min(fitPps(), PPS_MAX)), hi = Math.log(PPS_MAX), p = Math.exp(lo + (hi - lo) * (+this.value / 1000));
    var hx = xAt(vt()), ax = hx >= 0 && hx <= V.w ? hx : V.w / 2;
    var keep = tAt(ax);
    V.pps = clamp(p, Math.min(fitPps(), PPS_MAX), PPS_MAX); cfg.pps = V.pps; setT0(keep - ax / V.pps);
  });
  $("weZoom").addEventListener("change", saveCfg);
  $("weWave").addEventListener("click", function () { if (S.file) loadFor(S.file, true); });
  $("weWaveStop").addEventListener("click", function () { if (W.job) W.job.stop = true; });
  var ta = $("weText");
  ta.addEventListener("input", function () {
    var i = +ta.dataset.i, s = segs()[i];
    if (!s) return;
    s.text = ta.value;
    try { H.updateCap(); } catch (e) {}
    cpsLive(); V.dirty = true;
    clearTimeout(V.textT);
    V.textT = setTimeout(function () { flushText(false); }, 700);
  });
  ta.addEventListener("change", textEnded);
  ta.addEventListener("blur", textEnded);
  ta.addEventListener("focus", function () { ta.dataset.before = ta.value; });
  function timeInput(inp, which) {
    inp.addEventListener("change", function () {
      var i = V.sel, s = segs()[i], t = parseT(inp.value);
      if (!s) return;
      if (!isFinite(t) || t < 0) { note("زمان را مثل 1:02.300 یا 62.3 بنویسید.", true); panel(); return; }
      var nb = neighbours(i);
      if (which === "start") s.start = clamp(t, nb.lo, s.end - MIN_DUR); else s.end = clamp(t, s.start + MIN_DUR, nb.hi);
      if (Math.abs((which === "start" ? s.start : s.end) - t) > 0.001) note("زمان به مرز زیرنویس کناری محدود شد.");
      roundCue(s); commit(false, i);
    });
    inp.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); inp.blur(); } });
  }
  timeInput($("weStart"), "start");
  timeInput($("weEnd"), "end");

  /* ---------- keyboard (desktop), only while this page is open; runs before the app's own editor keys ---------- */
  window.addEventListener("keydown", function (e) {
    if (!V.visible || e.defaultPrevented || e.isComposing) return;
    if (doc.querySelector("dialog[open]")) return;
    var t = e.target, tag = t && t.tagName, typing = tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT" || !!(t && t.isContentEditable);
    var ctrl = e.ctrlKey || e.metaKey, code = e.code, k = e.key, done = true;
    if (typing) {
      if (t === ta && ctrl && k === "Enter") { textEnded(); goCue(1); select(V.sel, { focus: true }); }
      else if (t === ta && k === "Escape") { ta.blur(); }
      else if (t === ta && ctrl && !e.shiftKey && code === "KeyS") { splitCue(); }
      else done = false;
      if (done) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    if (!root.contains(t) && t !== doc.body && t !== doc.documentElement && !(t && t.closest && t.closest("#prevWrap"))) return;
    if (ctrl && !e.altKey) {
      if (code === "KeyZ" && !e.shiftKey) doUndo(true);
      else if ((code === "KeyZ" && e.shiftKey) || code === "KeyY") doUndo(false);
      else done = false;
    } else if (e.altKey && (k === "ArrowLeft" || k === "ArrowRight")) seekBy(k === "ArrowLeft" ? -0.04 : 0.04);
    else if (ctrl || e.altKey) done = false;
    else if (code === "Space") { if (tag === "VIDEO" || tag === "BUTTON") return; togglePlay(); }
    else if (k === "ArrowLeft") seekBy(e.shiftKey ? -5 : -0.5);
    else if (k === "ArrowRight") seekBy(e.shiftKey ? 5 : 0.5);
    else if (k === "ArrowUp") goCue(-1);
    else if (k === "ArrowDown") goCue(1);
    else if (code === "BracketLeft") nudge(e.shiftKey ? "end" : "start", -0.05);
    else if (code === "BracketRight") nudge(e.shiftKey ? "end" : "start", 0.05);
    else if (code === "KeyQ") setNow("start");
    else if (code === "KeyW") setNow("end");
    else if (code === "KeyS") splitCue();
    else if (code === "KeyM") mergeCue();
    else if (code === "KeyI" || code === "Insert") insertCue();
    else if (code === "Delete" || code === "Backspace") deleteCue();
    else if (code === "Enter" || code === "NumpadEnter") { if (V.sel < 0) goCue(1); select(V.sel, { focus: true }); }
    else if (code === "Escape") select(-1);
    else if (code === "KeyP") playCue();
    else if (code === "Equal" || code === "NumpadAdd") setPps(V.pps * 1.6, tAt(xAt(vt())), clamp(xAt(vt()), 0, V.w));
    else if (code === "Minus" || code === "NumpadSubtract") setPps(V.pps / 1.6, tAt(xAt(vt())), clamp(xAt(vt()), 0, V.w));
    else if (code === "Digit0" || code === "Numpad0") { setPps(fitPps()); setT0(0); }
    else if (code === "KeyN") { cfg.snap = !cfg.snap; saveCfg(); toggles(); V.dirty = true; note(cfg.snap ? "چسبیدن به سکوت روشن شد." : "چسبیدن به سکوت خاموش شد."); }
    else if (code === "KeyF") { cfg.follow = !cfg.follow; saveCfg(); toggles(); note(cfg.follow ? "دنبال کردن پخش روشن شد." : "دنبال کردن پخش خاموش شد."); }
    else if (code === "Slash" && e.shiftKey) { var kd = $("weKeys"); kd.open = !kd.open; if (kd.open) kd.scrollIntoView({ block: "nearest" }); }
    else done = false;
    if (done) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  /* the video changed: the old wave job is for another file */
  var vEl = video();
  if (vEl) {
    vEl.addEventListener("loadedmetadata", function () { if (V.visible) { uiWave(); syncZoom(); V.dirty = true; if (S.file && W.file !== S.file) loadFor(S.file); } });
    ["seeked", "pause", "play"].forEach(function (ev) { vEl.addEventListener(ev, function () { V.dirty = true; }); });
  }

  /* shared with «ویرایشگر»: the small timeline there asks for the same cached, chunk-decoded peaks */
  window.ZWE = {
    peaksFor: function (file) {
      return loadFor(file).then(function (w) { return w && w.done && w.file === file ? { peaks: w.levels[0], rate: PR } : null; });
    },
    /* show the timeline from t0 (seconds) at pps pixels per second */
    view: function (t0, pps) { if (pps) setPps(pps); if (t0 != null) setT0(t0); },
    open: function (i) { if (i != null) V.sel = i; if (window.ZUI) ZUI.go("wave", { push: true }); },
    _debug: function () { return { sel: V.sel, t0: V.t0, pps: V.pps, w: V.w, wave: { done: W.done, busy: W.busy, n: W.n, via: W.via || "", msg: W.msg, edges: W.edges ? W.edges.length : 0, key: W.key } }; }
  };
  if (window.ZUI && ZUI.current && ZUI.current() === "wave") setTimeout(enter, 0);
})();
