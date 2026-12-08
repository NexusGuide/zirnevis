/* zf-edit.js — pure, DOM-free editor helpers of «زیرنویس» (window.ZFE in the page, module.exports under Node for tests/).
   Cue copies that keep every field (tr, spk, top, lp, ck, …), split / merge of cue data, the full overlap check, ripple
   shift, a debounce with flush, ASS text / font-name escaping, and the plain subtitle writers (SRT, VTT, SBV) that the
   page and the round-trip tests share. Nothing here touches the page, storage or the network. */
(function (root) {
  "use strict";
  var ZFC = root.ZFC || (typeof require === "function" ? require("./zf-core.js") : null);

  /* ---------- cues ---------- */
  function copyVal(v) {
    if (v == null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(copyVal);
    var o = {}; Object.keys(v).forEach(function (k) { o[k] = copyVal(v[k]); }); return o;
  }
  /* a full copy of a cue: every field the app (or a later version of it) put on it survives, nested objects are not shared */
  function cloneCue(c, over) {
    var o = {};
    Object.keys(c || {}).forEach(function (k) { o[k] = copyVal(c[k]); });
    if (over) Object.keys(over).forEach(function (k) { if (over[k] === undefined) delete o[k]; else o[k] = copyVal(over[k]); });
    return o;
  }
  /* per-cue state that describes the whole cue and would be wrong for a half or a join (judge score, TM suggestion) */
  var CUE_TRANSIENT = ["qj", "tmSug"];
  function dropTransient(o) { CUE_TRANSIENT.forEach(function (k) { delete o[k]; }); return o; }
  /* split one cue at `mid` (seconds). parts: { text: [a, b], original: [a, b], tr: { lang: [a, b] } } — fields not named
     are copied to both halves (spk, top, lp, ck, ocr, sel, …) */
  function splitCueData(c, mid, parts) {
    parts = parts || {};
    var a = dropTransient(cloneCue(c)), b = dropTransient(cloneCue(c));
    a.end = mid; b.start = mid;
    ["text", "original"].forEach(function (k) { if (parts[k]) { a[k] = parts[k][0]; b[k] = parts[k][1]; } });
    if (c && c.tr && typeof c.tr === "object") {
      Object.keys(c.tr).forEach(function (L) {
        var p = parts.tr && parts.tr[L];
        if (p) { a.tr[L] = p[0]; b.tr[L] = p[1]; }
      });
    }
    return [a, b];
  }
  /* «شکستن» of one cue: what is cut, where, and the two halves of text and original. The translation is cut when the cue has
     one; a cue not translated yet (empty text) has its source (original) cut instead and both halves keep an empty text.
     o: { pos: caret in the text field (-1 = none), t: playhead (seconds), splitText(t, ratioHint) → [a, b] | null,
          splitOrig(t, ratio) → [a, b] } → { mid, by: "playhead" | "chars", field: "text" | "original", text: [a, b], original: [a, b] }
     or { err: "empty" | "oneword" | "short" } */
  function splitPlan(c, o) {
    o = o || {};
    var fl = function (x) { return String(x == null ? "" : x).replace(/\s+/g, " ").trim(); };
    var txt = String((c && c.text) || ""), org = String((c && c.original) || "");
    var field = fl(txt) ? "text" : fl(org) ? "original" : "";
    if (!field) return { err: "empty" };
    var start = +c.start || 0, end = +c.end || 0, dur = end - start;
    if (!(dur >= 0.2)) return { err: "short" };
    var base = field === "text" ? txt : org, pos = field === "text" && o.pos != null ? o.pos : -1, a = "", b = "";
    var t = +o.t, inside = isFinite(t) && t > start + 0.1 && t < end - 0.1;
    if (pos > 0 && pos < base.length) { a = base.slice(0, pos).trim(); b = base.slice(pos).trim(); }
    if (!a || !b) {
      var sp = o.splitText ? o.splitText(base, inside ? (t - start) / dur : 0.5) : null;
      if (!sp || !fl(sp[0]) || !fl(sp[1])) return { err: "oneword" };
      a = sp[0]; b = sp[1];
    }
    var mid, by;
    if (inside) { mid = t; by = "playhead"; }
    else { var la = fl(a).length, lb = fl(b).length; mid = start + dur * (la / Math.max(1, la + lb)); by = "chars"; }
    mid = Math.min(end - 0.05, Math.max(start + 0.05, mid));
    var ratio = (mid - start) / Math.max(0.001, dur);
    if (field === "text") return { mid: mid, by: by, field: field, ratio: ratio, text: [a, b], original: fl(org) ? (o.splitOrig ? o.splitOrig(org, ratio) : [org, ""]) : ["", ""] };
    return { mid: mid, by: by, field: field, ratio: ratio, text: ["", ""], original: [a, b] };
  }
  function joinText(a, b) { a = String(a || "").replace(/\s+/g, " ").trim(); b = String(b || "").replace(/\s+/g, " ").trim(); return a && b ? a + " " + b : a || b; }
  /* a and b → one cue: a's fields win, text / original / every tr language joined, spk / top / lp taken from b when a has none */
  function mergeCueData(a, b, fit) {
    var o = dropTransient(cloneCue(a));
    o.start = Math.min(a.start, b.start); o.end = Math.max(a.end, b.end);
    var t = joinText(a.text, b.text); o.text = t && fit ? fit(t) : t;
    o.original = joinText(a.original, b.original);
    var langs = {};
    [a.tr, b.tr].forEach(function (x) { if (x && typeof x === "object") Object.keys(x).forEach(function (L) { langs[L] = 1; }); });
    if (Object.keys(langs).length) {
      o.tr = {};
      Object.keys(langs).forEach(function (L) { var j = joinText(a.tr && a.tr[L], b.tr && b.tr[L]); o.tr[L] = j && fit ? fit(j) : j; });
    }
    if (!o.spk && b.spk) o.spk = b.spk;
    if (!o.top && b.top) o.top = true;
    if (!o.lp && b.lp) o.lp = copyVal(b.lp);
    return o;
  }

  /* ---------- overlap: every pair, not only the next cue ----------
     → array (one entry per cue) of the indexes of the cues it overlaps. Sweep by start time, O(n log n + overlaps). */
  function overlapMap(segs, eps) {
    eps = eps == null ? 0.0005 : eps;
    var n = segs.length, out = new Array(n), ord = [], active = [];
    for (var i = 0; i < n; i++) { out[i] = []; ord.push(i); }
    ord.sort(function (x, y) { return segs[x].start - segs[y].start || x - y; });
    ord.forEach(function (i) {
      var s = segs[i];
      active = active.filter(function (j) { return segs[j].end > s.start + eps; });
      active.forEach(function (j) { if (s.end > segs[j].start + eps) { out[i].push(j); out[j].push(i); } });
      active.push(i);
    });
    out.forEach(function (l) { l.sort(function (x, y) { return x - y; }); });
    return out;
  }

  /* ---------- ripple shift ----------
     move cue `from` and everything after it by `delta` seconds. Moving earlier stops at the previous cue's end (or 0), so
     ripple never makes an overlap that was not there. Returns the delta actually applied. */
  function rippleShift(segs, from, delta, gap) {
    from = Math.max(0, from | 0); gap = gap || 0;
    if (!segs[from] || !delta || !isFinite(delta)) return 0;
    if (delta < 0) {
      var floor = from > 0 ? segs[from - 1].end + gap : 0;
      var room = segs[from].start - floor;
      delta = Math.max(delta, -Math.max(0, room));
      if (!delta) return 0;
    }
    for (var i = from; i < segs.length; i++) {
      segs[i].start = Math.round((segs[i].start + delta) * 1000) / 1000;
      segs[i].end = Math.round((segs[i].end + delta) * 1000) / 1000;
    }
    return delta;
  }

  /* ---------- debounce with flush (the editor's QC / export / undo snapshot after typing) ---------- */
  function debounce(fn, ms, timers) {
    /* wrappers: calling setTimeout as a method of another object throws "Illegal invocation" in browsers */
    var T = timers || { set: function (f, n) { return setTimeout(f, n); }, clear: function (x) { clearTimeout(x); } }, t = null, args = null, self = null;
    function run() { t = null; var a = args, s = self; args = self = null; return fn.apply(s, a || []); }
    function d() { self = this; args = arguments; if (t) T.clear(t); t = T.set(run, ms); }
    d.flush = function () { if (t) { T.clear(t); return run(); } };
    d.cancel = function () { if (t) T.clear(t); t = null; args = self = null; };
    d.pending = function () { return !!t; };
    return d;
  }

  /* ---------- ASS ----------
     libass / VSFilter have no escape character. A literal { } would open an override block, so they become the full-width
     look-alikes (as before). A literal backslash would turn "\N", "\n", "\h" or "\b1" in the text into codes, so a word
     joiner (U+2060, invisible) goes right after it: the glyph shows, the code does not. Our parser drops the joiner again. */
  function assText(t) {
    return String(t == null ? "" : t).replace(/\\/g, "\\\u2060").replace(/\{/g, "\uff5b").replace(/\}/g, "\uff5d");
  }
  /* a Style line is comma-separated with no quoting, so the font name may not contain a comma. A CSS stack
     ("Vazirmatn, Tahoma, sans-serif") → its first family; quotes and stray commas out. */
  function assFont(name, fallback) {
    var first = String(name == null ? "" : name).split(",").map(function (x) { return x.replace(/["']/g, "").trim(); }).filter(Boolean)[0] || "";
    first = first.replace(/[,\r\n]/g, " ").replace(/\s+/g, " ").trim();
    return first || fallback || "Arial";
  }
  /* the Name (actor) field of a Dialogue line: commas would shift every following field */
  function assField(t) { return String(t == null ? "" : t).replace(/[,\r\n]/g, " ").trim(); }

  /* ---------- plain writers (cues: [{ start, end, t }]) ---------- */
  var TIMING = /\d\s*-->\s*\d/;
  /* a cue line that looks like a timing line would start a new cue in every SRT reader: break the arrow with a zero-width space */
  function srtLine(l) { return TIMING.test(l) ? l.replace(/-->/g, "--\u200b>") : l; }
  function srtDoc(cues) {
    return cues.map(function (c, i) { return (i + 1) + "\n" + ZFC.srtTime(c.start) + " --> " + ZFC.srtTime(c.end) + "\n" + String(c.t).split("\n").map(srtLine).join("\n") + "\n"; }).join("\n");
  }
  function vttDoc(cues) {
    return "WEBVTT\n\n" + cues.map(function (c) { return ZFC.vttTime(c.start) + " --> " + ZFC.vttTime(c.end) + "\n" + ZFC.vttText(c.t) + "\n"; }).join("\n");
  }
  function sbvTime(t) { var s = ZFC.srtTime(t).replace(",", "."); return s.replace(/^0(\d):/, "$1:"); }
  function sbvDoc(cues) { return cues.map(function (c) { return sbvTime(c.start) + "," + sbvTime(c.end) + "\n" + c.t; }).join("\n\n") + "\n"; }
  function parseSbv(text) {
    var out = [];
    String(text).replace(/\r\n?/g, "\n").split(/\n\s*\n/).forEach(function (b) {
      var lines = b.replace(/^\s*\n/, "").split("\n");
      var m = (lines[0] || "").trim().match(/^(\d+:\d+:\d+(?:\.\d+)?),(\d+:\d+:\d+(?:\.\d+)?)/);
      if (!m) return;
      var t = ZFC.cleanTags(lines.slice(1).join("\n").replace(/\[br\]/gi, "\n"));
      var a = ZFC.parseTs(m[1]), e = ZFC.parseTs(m[2]);
      if (t && isFinite(a)) out.push({ start: a, end: isFinite(e) ? e : a + 3, text: "", original: t });
    });
    return out;
  }
  /* a minimal but complete ASS file (the page builds a richer one with the same two escapes) */
  function assDoc(cues, font, size) {
    return "[Script Info]\nScriptType: v4.00+\nPlayResX: 1280\nPlayResY: 720\n\n[V4+ Styles]\n" +
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n" +
      "Style: Default," + assFont(font) + "," + (size || 48) + ",&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,64,64,40,1\n\n" +
      "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n" +
      cues.map(function (c) { return "Dialogue: 0," + ZFC.assTime(c.start) + "," + ZFC.assTime(c.end) + ",Default," + assField(c.name) + ",0,0,0,," + assText(c.t).split("\n").join("\\N"); }).join("\n") + "\n";
  }

  /* ---------- storage ---------- */
  /* "the disk / browser storage is full" in any browser's words (IndexedDB, localStorage, OPFS) */
  function isQuota(e) {
    if (!e) return false;
    var n = String(e.name || ""), m = String(e.message || e);
    return n === "QuotaExceededError" || n === "NS_ERROR_DOM_QUOTA_REACHED" || e.code === 22 || e.code === 1014 ||
      /quota|exceeded the quota|no space|not enough space|disk (is )?full|storage (is )?full|ENOSPC/i.test(m);
  }
  /* one run at a time: a call while a run is going is not dropped but queued once, and every caller's promise settles
     after a run that started after its call (so "save now" really saved the latest state) */
  function serial(fn) {
    var running = null, again = null;
    function start() {
      running = Promise.resolve().then(fn).then(function (v) { running = null; return v; }, function (e) { running = null; throw e; });
      return running;
    }
    return function () {
      if (!running) return start();
      if (!again) again = running.catch(function () {}).then(function () { again = null; return start(); });
      return again;
    };
  }

  /* ---------- several tabs ----------
     Which tab may write the shared autosave: the one holding the "editor" Web Lock (or, without Web Locks, the newest tab
     that said so on the BroadcastChannel). tabRole() is the pure decision used by both. */
  function tabRole(me, heard) {
    /* heard: [{ id, at, owner }] other tabs that announced themselves; the newest claim wins, ties by id */
    var owners = (heard || []).filter(function (h) { return h && h.owner && h.id !== me.id; });
    if (!me.owner) return "follower";
    var newer = owners.filter(function (h) { return h.at > me.at || (h.at === me.at && h.id > me.id); });
    return newer.length ? "follower" : "owner";
  }

  var ZFE = {
    cloneCue: cloneCue, splitCueData: splitCueData, splitPlan: splitPlan, mergeCueData: mergeCueData, joinText: joinText, CUE_TRANSIENT: CUE_TRANSIENT,
    overlapMap: overlapMap, rippleShift: rippleShift, debounce: debounce,
    assText: assText, assFont: assFont, assField: assField,
    isQuota: isQuota, serial: serial, tabRole: tabRole,
    srtLine: srtLine, srtDoc: srtDoc, vttDoc: vttDoc, sbvTime: sbvTime, sbvDoc: sbvDoc, parseSbv: parseSbv, assDoc: assDoc
  };
  root.ZFE = ZFE;
  if (typeof module !== "undefined" && module.exports) module.exports = ZFE;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
