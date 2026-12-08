/* zf-jobs.js — translation jobs of «زیرنویس», pure and DOM-free (window.ZFJ in the page, module.exports under Node for tests/).
   A job owns its own copy of the cues (job.segments), its own resume cache (job.run.tr), its status and its progress, so
   several subtitle files can be translated at the same time without touching the editor. The editor shows one file; a job
   is "shown" when its key is the key of that file (board.view), and only then does the page copy its result into the editor
   (mergeInto keeps every line the user translated or edited in the meantime).
   - createJob / snapshot / sourceTexts / prepareSource / applyTranslations
   - translateJob(job, deps): the text-translation step for one job; deps.translate does the network part
   - runAll(items, n, fn, stop): at most n jobs at a time, one failure does not stop the others
   - mergeInto(target, src): a finished job's translations into the editor's (maybe edited) copy of the same file
   - Board: the list of jobs and which file the editor shows
   Nothing here touches the page, storage or the network. */
(function (root) {
  "use strict";

  var seq = 0;
  function flat(t) { return String(t == null ? "" : t).replace(/\s+/g, " ").trim(); }
  function copyVal(v) {
    if (v == null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(copyVal);
    var o = {}; Object.keys(v).forEach(function (k) { o[k] = copyVal(v[k]); }); return o;
  }
  /* full, unshared copies: a job never holds a cue object the editor also holds */
  function snapshot(segs) { return (segs || []).map(copyVal); }
  function srcOf(s) { return String((s && (flat(s.original) ? s.original : s.text)) || ""); }
  function sourceTexts(segs) { return (segs || []).map(srcOf); }
  /* the shape of a file (times + source lines): equal before and after only when nobody split, merged, moved or deleted a line */
  function shapeSig(segs) { return (segs || []).map(function (s) { return (Math.round((+s.start || 0) * 1000)) + "\u0002" + flat(srcOf(s)); }).join("\u0001"); }

  /* o: { key, alt, name, kind, ref, segments, ctx, share } — key (and alt keys) name the file; share = keep the very array
     (the editor's own job), else a copy */
  function createJob(o) {
    o = o || {};
    var segs = o.share ? (o.segments || []) : snapshot(o.segments);
    return {
      id: o.id || "job" + (++seq), key: o.key || "", alt: (o.alt || []).filter(Boolean), name: o.name || "", kind: o.kind || "", ref: o.ref == null ? null : o.ref,
      segments: segs, ctx: o.ctx || null, run: o.run || { tr: {} },
      st: "wait", msg: "", done: 0, total: segs.length, lines: 0, error: null, at: 0, startSig: shapeSig(segs)
    };
  }

  /* a file whose only text is in «text» (an imported or extracted subtitle): that text is the source, unless it is already the
     target language. → { ok, moved } or { ok: false, why: "empty" | "target" } */
  function prepareSource(segs, isTarget) {
    if ((segs || []).some(function (x) { return flat(x.original); })) return { ok: true, moved: 0 };
    var texts = (segs || []).map(function (x) { return x.text || ""; });
    if (!texts.some(function (t) { return flat(t); })) return { ok: false, why: "empty" };
    if (isTarget && isTarget(texts)) return { ok: false, why: "target" };
    segs.forEach(function (x) { x.original = x.text || ""; x.text = ""; });
    return { ok: true, moved: segs.length };
  }

  /* out[k] → segs[k].text (fitted by `fit`); an empty answer leaves the line as it was. → number of lines filled */
  function applyTranslations(segs, out, fit) {
    var n = 0;
    (segs || []).forEach(function (s, k) {
      var t = out && out[k] != null ? String(out[k]).trim() : "";
      if (!t) return;
      s.text = fit ? fit(t) : t; n++;
    });
    return n;
  }

  function errMsg(e) { return String((e && (e.fa || e.message)) || e || "").slice(0, 120); }
  function errState(e) { return e && e.status === -1 ? "cancel" : e && e.status === -2 ? "pause" : "fail"; }

  /* the text-translation step of one job, on job.segments only.
     deps: translate(texts, job, onProgress(done, n)) → Promise<array>; fit(text, job); post(job); onProgress(job);
           isShown(job) → bool; show(job) — copy into the editor (called only for the job of the file the editor shows) */
  async function translateJob(job, deps) {
    deps = deps || {};
    job.st = "run"; job.at = Date.now(); job.error = null; job.msg = "";
    try {
      var texts = sourceTexts(job.segments);
      job.total = texts.length; job.done = 0;
      var out = await deps.translate(texts, job, function (d, n) { job.done = d; job.total = n; if (deps.onProgress) deps.onProgress(job); });
      job.lines = applyTranslations(job.segments, out, deps.fit ? function (t) { return deps.fit(t, job); } : null);
      if (deps.post) deps.post(job);
      job.st = "done";
      if (deps.isShown && deps.show && deps.isShown(job)) deps.show(job);
      return true;
    } catch (e) {
      job.error = e; job.st = errState(e); job.msg = errMsg(e);
      return false;
    }
  }

  /* fn(item, k) for every item, at most n at a time. fn's own failure is caught (and kept on the result) so the other items go
     on; stop() checked before each new item. → array of { ok, value | error } in item order */
  async function runAll(items, n, fn, stop) {
    var next = 0, res = new Array(items.length);
    async function worker() {
      while (next < items.length) {
        if (stop && stop()) return;
        var k = next++;
        try { res[k] = { ok: true, value: await fn(items[k], k) }; } catch (e) { res[k] = { ok: false, error: e }; }
      }
    }
    var ws = [];
    for (var w = 0; w < Math.max(1, Math.min(n || 1, items.length)); w++) ws.push(worker());
    await Promise.all(ws);
    return res;
  }

  /* a line still waiting for its translation: no text, or the text is only the source */
  function untranslated(s) { var t = flat(s.text), o = flat(s.original); return !t || !o || t === o; }
  /* a finished job's lines into the editor's copy of the same file, which the user may have changed meanwhile: a line is
     matched by its start (±50 ms) and its source text; only lines still untranslated in the editor are filled, so nothing
     the user typed is overwritten. → number of lines filled */
  function mergeInto(target, src) {
    var by = {}, n = 0;
    (src || []).forEach(function (s) {
      if (!flat(s.text) || !flat(s.original) || flat(s.text) === flat(s.original)) return;
      var k = flat(s.original); (by[k] = by[k] || []).push(s);
    });
    (target || []).forEach(function (t) {
      if (!untranslated(t)) return;
      var key = flat(srcOf(t)), list = by[key]; if (!list) return;
      var hit = null;
      for (var i = 0; i < list.length; i++) if (Math.abs((+list[i].start || 0) - (+t.start || 0)) <= 0.05) { hit = list[i]; break; }
      if (!hit) return;
      if (!flat(t.original)) t.original = t.text || hit.original;
      t.text = hit.text; n++;
    });
    return n;
  }

  /* is `job` the job of the file named by `view` (one key or a list of the keys of one file)? */
  function isFor(job, view) {
    var v = Array.isArray(view) ? view.filter(Boolean) : view ? [view] : [];
    if (!job || !v.length) return false;
    return [job.key].concat(job.alt || []).some(function (k) { return k && v.indexOf(k) >= 0; });
  }
  /* the jobs of one run and the file the editor shows (view = that file's key or keys; none = nothing shown) */
  function Board() {
    this.jobs = []; this.view = [];
  }
  Board.prototype.add = function (job) { this.jobs.push(job); return job; };
  Board.prototype.remove = function (job) { this.jobs = this.jobs.filter(function (j) { return j !== job; }); };
  Board.prototype.clear = function () { this.jobs = []; };
  Board.prototype.find = function (key) { for (var i = 0; i < this.jobs.length; i++) if (isFor(this.jobs[i], key)) return this.jobs[i]; return null; };
  Board.prototype.running = function () { return this.jobs.filter(function (j) { return j.st === "run"; }); };
  Board.prototype.setView = function (keys) { this.view = Array.isArray(keys) ? keys.filter(Boolean) : keys ? [keys] : []; return this.find(this.view); };
  Board.prototype.isShown = function (job) { return isFor(job, this.view); };

  var ZFJ = {
    createJob: createJob, snapshot: snapshot, sourceTexts: sourceTexts, shapeSig: shapeSig, prepareSource: prepareSource,
    applyTranslations: applyTranslations, translateJob: translateJob, runAll: runAll, mergeInto: mergeInto, untranslated: untranslated, isFor: isFor,
    Board: Board
  };
  root.ZFJ = ZFJ;
  if (typeof module !== "undefined" && module.exports) module.exports = ZFJ;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
