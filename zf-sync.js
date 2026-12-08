/* zf-sync.js — pure, DOM-free merge logic of «همگام‌سازی بین دستگاه‌ها» (window.ZFS in the page, module.exports for tests/).
   Library shape (as stored and synced): { series: [{ id, name, mt?, glossary, …, seasons, episodes: [{ id, season, num,
   updated, data: { segments: [...] , … } }] }], tomb?: { "s:<id>": at, "e:<id>": at } }.
   - tombstones: a deleted series / episode is remembered with the time it was deleted, so a merge does not bring it back
     (unless the other side edited it after the deletion);
   - matching by id first (a renamed series stays one series), then by name / season+number only for items whose id the
     other side does not know (two devices that created the same series on their own);
   - line-level (cue-level) three-way merge of one episode edited on both devices, given the copy both started from;
   - a diff of two libraries for the conflict dialog;
   - a compare-and-swap write loop (casWrite) and the Google Drive backend that uses it (driveStore).
   Old payloads (no tomb, no mt, no rev) are read as before. */
(function (root) {
  "use strict";
  var TOMB_KEEP = 180 * 864e5; /* tombstones older than ~6 months are dropped */

  function lc(s) { return String(s || "").trim().toLowerCase(); }
  function epTime(e) { return +(e && e.updated) || 0; }
  function serTime(s) { return Math.max(+(s && s.mt) || 0, (s && s.episodes || []).reduce(function (a, e) { return Math.max(a, epTime(e)); }, 0)); }

  /* ---------- tombstones ---------- */
  function tombAdd(tomb, kind, id, at) { if (!id) return tomb; var k = kind + ":" + id; tomb[k] = Math.max(+tomb[k] || 0, at || Date.now()); return tomb; }
  function tombMerge(a, b) {
    var o = {};
    [a, b].forEach(function (t) { if (t && typeof t === "object") Object.keys(t).forEach(function (k) { var v = +t[k] || 0; if (v > (o[k] || 0)) o[k] = v; }); });
    return o;
  }
  function tombPrune(tomb, now) {
    var o = {}, lim = (now || Date.now()) - TOMB_KEEP;
    Object.keys(tomb || {}).forEach(function (k) { if (+tomb[k] >= lim) o[k] = +tomb[k]; });
    return o;
  }
  /* deleted on some device after its last edit there? */
  function dead(tomb, kind, id, at) { var t = tomb && tomb[kind + ":" + id]; return !!t && t >= (at || 0); }

  /* ---------- cues: alignment and three-way merge ---------- */
  function flat(t) { return String(t || "").replace(/[\s\u200e\u200f]+/g, " ").trim(); }
  /* what identifies "the same line" across versions: its source text, else its start time to 0.1 s */
  function anchor(c) { var o = flat(c.original).toLowerCase(); return o ? "o:" + o : "t:" + Math.round((+c.start || 0) * 10); }
  var CUE_KEYS = ["start", "end", "text", "original", "spk", "top", "tr", "lp"];
  function cueSig(c) {
    if (!c) return "";
    return JSON.stringify(CUE_KEYS.map(function (k) {
      var v = c[k];
      if (k === "start" || k === "end") return Math.round((+v || 0) * 1000);
      if (k === "top") return !!v;
      if (k === "tr") { if (!v || typeof v !== "object") return null; var o = {}; Object.keys(v).sort().forEach(function (L) { if (v[L]) o[L] = String(v[L]); }); return Object.keys(o).length ? o : null; }
      if (k === "lp") return v ? [+v.x, +v.y] : null;
      return v == null ? "" : String(v);
    }));
  }
  function cueEq(a, b) { return cueSig(a) === cueSig(b); }
  /* LCS over anchors → pairs [ia, ib] (common prefix / suffix trimmed first, so the table is small for typical edits) */
  function align(A, B) {
    var ka = A.map(anchor), kb = B.map(anchor), pairs = [], p = 0, n = A.length, m = B.length;
    while (p < n && p < m && ka[p] === kb[p]) { pairs.push([p, p]); p++; }
    var s = 0;
    while (s < n - p && s < m - p && ka[n - 1 - s] === kb[m - 1 - s]) s++;
    var a0 = p, a1 = n - s, b0 = p, b1 = m - s, N = a1 - a0, M = b1 - b0;
    if (N > 0 && M > 0) {
      if (N * M > 16e6) { /* too big for a table: match by anchor occurrence, in order */
        var pos = {}, last = -1;
        for (var j = b0; j < b1; j++) (pos[kb[j]] = pos[kb[j]] || []).push(j);
        for (var i = a0; i < a1; i++) { var q = pos[ka[i]]; while (q && q.length && q[0] <= last) q.shift(); if (q && q.length) { last = q.shift(); pairs.push([i, last]); } }
      } else {
        var W = M + 1, L = new Uint32Array((N + 1) * W);
        for (var x = N - 1; x >= 0; x--) for (var y = M - 1; y >= 0; y--)
          L[x * W + y] = ka[a0 + x] === kb[b0 + y] ? L[(x + 1) * W + y + 1] + 1 : Math.max(L[(x + 1) * W + y], L[x * W + y + 1]);
        var u = 0, v = 0;
        while (u < N && v < M) {
          if (ka[a0 + u] === kb[b0 + v]) { pairs.push([a0 + u, b0 + v]); u++; v++; }
          else if (L[(u + 1) * W + v] >= L[u * W + v + 1]) u++; else v++;
        }
      }
    }
    for (var t = s; t > 0; t--) pairs.push([n - t, m - t]);
    return pairs;
  }
  function cp(c) { return JSON.parse(JSON.stringify(c)); }
  /* base / local / remote: arrays of cues. prefer: "local" | "remote" — who wins a line both sides changed differently.
     With no base (an old cloud copy) it is a two-way union: equal lines once, differing lines → `prefer`. */
  function mergeCues(base, local, remote, prefer) {
    prefer = prefer === "remote" ? "remote" : "local";
    local = local || []; remote = remote || [];
    var out = [], conflicts = [], stats = { local: 0, remote: 0, both: 0, deleted: 0, conflicts: 0 };
    function pick(l, r) { return prefer === "local" ? l : r; }
    if (!base) {
      var pr = align(local, remote), mr = {}, ml = {};
      pr.forEach(function (p) { ml[p[0]] = p[1]; mr[p[1]] = p[0]; });
      local.forEach(function (l, i) {
        if (!(i in ml)) { out.push(cp(l)); stats.local++; return; }
        var r = remote[ml[i]];
        if (cueEq(l, r)) out.push(cp(l));
        else { out.push(cp(pick(l, r))); conflicts.push({ at: l.start, local: l.text, remote: r.text }); stats.conflicts++; }
      });
      remote.forEach(function (r, j) { if (!(j in mr)) { out.push(cp(r)); stats.remote++; } });
    } else {
      var pl = align(base, local), prr = align(base, remote), bl = {}, br = {}, lUsed = {}, rUsed = {};
      pl.forEach(function (p) { bl[p[0]] = p[1]; lUsed[p[1]] = 1; });
      prr.forEach(function (p) { br[p[0]] = p[1]; rUsed[p[1]] = 1; });
      base.forEach(function (b, i) {
        var l = i in bl ? local[bl[i]] : null, r = i in br ? remote[br[i]] : null;
        if (!l && !r) { stats.deleted++; return; }
        if (!l) { if (cueEq(r, b)) { stats.deleted++; return; } out.push(cp(r)); conflicts.push({ at: b.start, local: null, remote: r.text }); stats.conflicts++; return; }
        if (!r) { if (cueEq(l, b)) { stats.deleted++; return; } out.push(cp(l)); conflicts.push({ at: b.start, local: l.text, remote: null }); stats.conflicts++; return; }
        var le = cueEq(l, b), re = cueEq(r, b);
        if (le && re) out.push(cp(l));
        else if (le) { out.push(cp(r)); stats.remote++; }
        else if (re) { out.push(cp(l)); stats.local++; }
        else if (cueEq(l, r)) { out.push(cp(l)); stats.both++; }
        else { out.push(cp(pick(l, r))); conflicts.push({ at: b.start, local: l.text, remote: r.text }); stats.conflicts++; }
      });
      var seenNew = {};
      local.forEach(function (l, j) { if (!lUsed[j]) { out.push(cp(l)); seenNew[anchor(l) + "|" + cueSig(l)] = 1; stats.local++; } });
      remote.forEach(function (r, j) { if (!rUsed[j] && !seenNew[anchor(r) + "|" + cueSig(r)]) { out.push(cp(r)); stats.remote++; } });
    }
    out.sort(function (a, b) { return (a.start - b.start) || (a.end - b.end); });
    return { cues: out, conflicts: conflicts, stats: stats };
  }
  /* what changed between two cue lists (a = this device, b = the other) */
  function diffCues(a, b, max) {
    a = a || []; b = b || []; max = max || 8;
    var pr = align(a, b), ma = {}, mb = {}, d = { added: 0, removed: 0, changed: 0, same: 0, samples: [] };
    pr.forEach(function (p) { ma[p[0]] = p[1]; mb[p[1]] = p[0]; });
    a.forEach(function (x, i) {
      if (!(i in ma)) { d.removed++; if (d.samples.length < max) d.samples.push({ kind: "only-a", at: x.start, a: x.text || x.original, b: null }); return; }
      var y = b[ma[i]];
      if (cueEq(x, y)) d.same++;
      else { d.changed++; if (d.samples.length < max) d.samples.push({ kind: "changed", at: x.start, a: x.text, b: y.text }); }
    });
    b.forEach(function (y, j) { if (!(j in mb)) { d.added++; if (d.samples.length < max) d.samples.push({ kind: "only-b", at: y.start, a: null, b: y.text || y.original }); } });
    d.samples.sort(function (p, q) { return p.at - q.at; });
    return d;
  }

  /* ---------- library merge ---------- */
  var SER_META = ["name", "glossary", "context", "style", "styleSample", "tags", "cover", "chars", "pairs"];
  function segsOf(e) { return (e && e.data && Array.isArray(e.data.segments)) ? e.data.segments : []; }
  function findBaseEp(base, id) {
    if (!base) return null;
    for (var i = 0; i < (base.series || []).length; i++) { var eps = base.series[i].episodes || []; for (var j = 0; j < eps.length; j++) if (eps[j].id === id) return eps[j]; }
    return null;
  }
  /* local, remote: library objects; opts: { keep: [episode ids that must stay local (the one open)], base: library both
     sides started from (or null), lines: true → cue-level merge of episodes changed on both sides, now } */
  function mergeLib(local, remote, opts) {
    opts = opts || {};
    var keep = {}; (opts.keep || []).forEach(function (id) { if (id) keep[id] = 1; });
    var now = opts.now || Date.now();
    var tomb = tombPrune(tombMerge(local.tomb, remote.tomb), now);
    var rep = { added: [], removed: [], replaced: [], merged: [], kept: [], conflicts: 0 };
    var out = [];
    var rById = {}, lById = {};
    (remote.series || []).forEach(function (s) { rById[s.id] = s; });
    (local.series || []).forEach(function (s) { lById[s.id] = s; });
    var rTaken = {};
    (local.series || []).forEach(function (ls) {
      var rs = rById[ls.id];
      if (!rs) rs = (remote.series || []).filter(function (x) { return !rTaken[x.id] && !lById[x.id] && lc(x.name) === lc(ls.name) && !dead(tomb, "s", x.id, serTime(x)); })[0] || null;
      if (rs) rTaken[rs.id] = 1;
      var held = (ls.episodes || []).some(function (e) { return keep[e.id]; });
      if (dead(tomb, "s", ls.id, Math.max(serTime(ls), rs ? serTime(rs) : 0)) && !held) { rep.removed.push(ls.name); return; }
      out.push(rs ? mergeSeries(ls, rs) : cpSer(ls));
    });
    (remote.series || []).forEach(function (rs) {
      if (rTaken[rs.id]) return;
      if (dead(tomb, "s", rs.id, serTime(rs))) return;
      out.push(cpSer(rs)); rep.added.push(rs.name);
    });
    function cpSer(s) {
      var o = Object.assign({}, s);
      o.episodes = (s.episodes || []).filter(function (e) {
        if (dead(tomb, "e", e.id, epTime(e)) && !keep[e.id]) { rep.removed.push(s.name + " · " + (e.title || e.num)); return false; }
        return true;
      });
      return o;
    }
    function mergeSeries(ls, rs) {
      var o = Object.assign({}, ls), rNewer = (+rs.mt || 0) > (+ls.mt || 0);
      SER_META.forEach(function (k) {
        var lv = ls[k], rv = rs[k], lEmpty = lv == null || lv === "" || (Array.isArray(lv) && !lv.length);
        if (rNewer || lEmpty) { if (!(rv == null || rv === "" || (Array.isArray(rv) && !rv.length)) || rNewer) o[k] = rv; }
      });
      if (rNewer) o.mt = rs.mt;
      var seas = (ls.seasons || []).slice();
      (rs.seasons || []).forEach(function (n) { if (seas.indexOf(n) < 0) seas.push(n); });
      o.seasons = seas.sort(function (a, b) { return a - b; });
      var rE = {}, lE = {}; (rs.episodes || []).forEach(function (e) { rE[e.id] = e; }); (ls.episodes || []).forEach(function (e) { lE[e.id] = e; });
      var used = {}, eps = [];
      (ls.episodes || []).forEach(function (le) {
        var re = rE[le.id];
        if (!re) re = (rs.episodes || []).filter(function (x) { return !used[x.id] && !lE[x.id] && (+x.season || 0) === (+le.season || 0) && (+x.num || 0) === (+le.num || 0); })[0] || null;
        if (re) used[re.id] = 1;
        var lDead = dead(tomb, "e", le.id, epTime(le)) || (re && dead(tomb, "e", re.id, Math.max(epTime(le), epTime(re))));
        if (lDead && !keep[le.id]) { rep.removed.push(o.name + " · " + (le.title || le.num)); return; }
        if (!re) { eps.push(le); return; }
        eps.push(mergeEp(o, le, re));
      });
      (rs.episodes || []).forEach(function (re) {
        if (used[re.id]) return;
        if (dead(tomb, "e", re.id, epTime(re))) return;
        eps.push(re); rep.added.push(o.name + " · " + (re.title || re.num));
      });
      o.episodes = eps;
      return o;
    }
    function mergeEp(s, le, re) {
      var label = s.name + " · " + (le.title || le.num);
      if (epTime(le) === epTime(re) || JSON.stringify(le.data) === JSON.stringify(re.data)) return le;
      if (keep[le.id]) { if (epTime(re) > epTime(le)) rep.kept.push(label); return le; }
      var be = findBaseEp(opts.base, le.id) || findBaseEp(opts.base, re.id);
      var lCh = !be || epTime(le) > epTime(be), rCh = !be || epTime(re) > epTime(be);
      if (opts.lines && lCh && rCh && (segsOf(le).length || segsOf(re).length)) {
        var prefer = opts.prefer || (epTime(re) > epTime(le) ? "remote" : "local");
        var m = mergeCues(be ? segsOf(be) : null, segsOf(le), segsOf(re), prefer);
        var win = prefer === "remote" ? re : le, o = Object.assign({}, win);
        o.id = le.id; o.data = Object.assign({}, win.data || {}, { segments: m.cues });
        o.updated = Math.max(epTime(le), epTime(re), now);
        rep.merged.push({ id: le.id, name: label, stats: m.stats, conflicts: m.conflicts.slice(0, 20) }); rep.conflicts += m.stats.conflicts;
        return o;
      }
      if (epTime(re) > epTime(le)) { var c = Object.assign({}, re); c.id = le.id; rep.replaced.push(label); return c; }
      return le;
    }
    return { series: out, tomb: tomb, report: rep };
  }

  /* ---------- diff for the conflict dialog ----------
     rows: { kind: "series" | "episode", name, what, cues? } where what is one of
     only-here, only-there, deleted-there, deleted-here, newer-here, newer-there, renamed */
  function diffLib(local, remote, opts) {
    opts = opts || {};
    var rows = [], tl = local.tomb || {}, tr = remote.tomb || {}, rById = {}, lById = {};
    (remote.series || []).forEach(function (s) { rById[s.id] = s; });
    (local.series || []).forEach(function (s) { lById[s.id] = s; });
    var rTaken = {};
    function epName(s, e) { return s.name + " · " + (e.season ? "S" + e.season + " " : "") + "E" + (e.num || 0) + (e.title ? " " + e.title : ""); }
    (local.series || []).forEach(function (ls) {
      var rs = rById[ls.id] || (remote.series || []).filter(function (x) { return !rTaken[x.id] && !lById[x.id] && lc(x.name) === lc(ls.name); })[0];
      if (!rs) { rows.push({ kind: "series", name: ls.name, what: tr["s:" + ls.id] ? "deleted-there" : "only-here" }); return; }
      rTaken[rs.id] = 1;
      if (rs.name !== ls.name) rows.push({ kind: "series", name: ls.name, other: rs.name, what: "renamed" });
      var rE = {}, used = {}; (rs.episodes || []).forEach(function (e) { rE[e.id] = e; });
      (ls.episodes || []).forEach(function (le) {
        var re = rE[le.id] || (rs.episodes || []).filter(function (x) { return !used[x.id] && (+x.season || 0) === (+le.season || 0) && (+x.num || 0) === (+le.num || 0); })[0];
        if (!re) { rows.push({ kind: "episode", name: epName(ls, le), what: tr["e:" + le.id] ? "deleted-there" : "only-here" }); return; }
        used[re.id] = 1;
        if (JSON.stringify(le.data) === JSON.stringify(re.data)) return;
        var d = diffCues(segsOf(le), segsOf(re), opts.samples || 4);
        rows.push({ kind: "episode", name: epName(ls, le), what: epTime(le) >= epTime(re) ? "newer-here" : "newer-there", cues: d });
      });
      (rs.episodes || []).forEach(function (re) { if (!used[re.id]) rows.push({ kind: "episode", name: epName(rs, re), what: tl["e:" + re.id] ? "deleted-here" : "only-there" }); });
    });
    (remote.series || []).forEach(function (rs) { if (!rTaken[rs.id]) rows.push({ kind: "series", name: rs.name, what: tl["s:" + rs.id] ? "deleted-here" : "only-there" }); });
    return rows;
  }

  /* ---------- versions (conditional write) ----------
     Every pushed payload carries rev (a counter) and parent (the rev it was built on). Before a write the cloud copy is
     read again: if its backend version or its rev moved since we last read it, someone else wrote in between. */
  function nextRev(remote) { return ((remote && +remote.rev) || 0) + 1; }
  function moved(seen, cur) {
    if (!seen) return !!cur && (cur.ver != null || cur.rev != null);
    if (!cur) return false; /* the file is gone: writing creates it again */
    if (seen.ver != null && cur.ver != null && String(seen.ver) !== String(cur.ver)) return true;
    if (seen.rev != null && cur.rev != null && +seen.rev !== +cur.rev) return true;
    return false;
  }

  /* ---------- compare-and-swap write loop (backend-agnostic) ----------
     b: { head?(), put(payload, seen) → { ver, raced?, missed?, conflict? }, get?(), getAt?(ver) }
       head: what is in the cloud now ({ ver, rev } or null); put: write; conflict = the backend refused the write because
       its precondition failed (HTTP 412); raced = the write landed but another write slipped in just before it (missed =
       the version that was overwritten, readable with getAt).
     o: { seen (what we read; undefined = unconditional), build() → payload (rev, …), merge(copy, why) (async; folds another
       device's copy into local state so the next build() carries both), seenOf(copy) → { ver, rev }, tries (retries after
       the first attempt, default 4), delay(n) → ms, sleep(ms) }
     On a conflict: wait (bounded exponential backoff with jitter), re-read, merge, rebuild, try again. After `tries`
     retries it throws an error with .race = true and .status = 409. */
  function backoff(n, base, cap) { base = base || 400; cap = cap || 8000; var d = Math.min(cap, base * Math.pow(2, Math.max(0, n - 1))); return Math.round(d / 2 + Math.random() * d / 2); }
  function defSeenOf(d) { return d ? { ver: d.__ver != null ? String(d.__ver) : "", rev: d.rev != null ? +d.rev : null } : null; }
  async function casWrite(b, o) {
    o = o || {};
    var max = o.tries != null ? +o.tries : 4, seen = o.seen, n = 0, log = [];
    var sleep = o.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var delay = o.delay || backoff, seenOf = o.seenOf || defSeenOf;
    for (;;) {
      var payload = o.build(), why = null, r = null;
      if (seen !== undefined && b.head) { var h = await b.head(); if (moved(seen, h)) why = { kind: "moved", ver: h && h.ver }; }
      if (!why) {
        r = await b.put(payload, seen || null);
        if (r && r.conflict) why = { kind: "precondition" };
        else if (r && r.raced) why = { kind: "raced", missed: r.missed, ver: r.ver };
        else return { o: payload, r: r, retries: n, log: log };
      }
      log.push(why.kind);
      if (++n > max) { var e = new Error("remote moved since read (" + log.join(",") + ")"); e.race = true; e.status = 409; e.log = log; throw e; }
      await sleep(delay(n));
      var cur = null;
      if (why.kind === "raced") {
        /* our write is in the cloud already, on top of the copy we missed: merge that copy, then write again on top of ours */
        cur = why.missed && b.getAt ? await b.getAt(why.missed) : b.get ? await b.get() : null;
        if (cur && o.merge) await o.merge(cur, why);
        seen = { ver: why.ver != null ? String(why.ver) : "", rev: payload.rev != null ? +payload.rev : null };
      } else {
        cur = b.get ? await b.get() : null;
        if (cur && o.merge) await o.merge(cur, why);
        seen = seenOf(cur);
      }
    }
  }

  /* ---------- Google Drive (appDataFolder) backend with a real conditional write ----------
     Drive v3 has no documented atomic compare-and-swap, so a write is guarded three ways:
       1. right before it: the file's headRevisionId must still be the one we read (head);
       2. the write itself carries If-Match with the ETag of that read; a 412 is a conflict. If Drive answers 412 while
          the revision did not move, the ETag is not usable for this file and If-Match is dropped for the session;
       3. right after it: the revision list must show the revision we read directly before ours. If another revision sits
          in between, another device wrote in the gap: that copy is returned as `missed` (readable with getAt), so the
          caller merges it and writes again (casWrite).
     A file created at the same moment on two devices (two files with the same name) is settled the same way: the oldest
     file wins, ours is merged into it and deleted.
     opts: { call(url, init) → Response (throws an error with .status when !ok), file (name), meta(d, ver) → d,
             state ({ fileId } kept by the page) } */
  function driveStore(opts) {
    var call = opts.call, FILE = opts.file, st = opts.state || {}, meta = opts.meta || function (d) { return d; };
    var API = "https://www.googleapis.com/drive/v3/files", UP = "https://www.googleapis.com/upload/drive/v3/files";
    var tag = { rev: "", etag: "" }, useIfMatch = true;
    function verOf(j) { return String((j && (j.headRevisionId || j.version)) || ""); }
    async function json(r) { var t = await r.text(); try { return JSON.parse(t); } catch (e) { return {}; } }
    async function list() {
      var r = await call(API + "?spaces=appDataFolder&orderBy=createdTime&fields=files(id,name,createdTime)&q=" + encodeURIComponent("name='" + FILE + "' and trashed=false"));
      return (await json(r)).files || [];
    }
    async function find() { if (st.fileId) return st.fileId; var f = await list(); st.fileId = f[0] ? f[0].id : ""; return st.fileId; }
    async function head() {
      var id = await find(); if (!id) return null;
      var r;
      try { r = await call(API + "/" + id + "?fields=version,headRevisionId"); }
      catch (e) { if (e && e.status === 404) { st.fileId = ""; return null; } throw e; }
      var j = await json(r), v = verOf(j), et = r.headers && r.headers.get ? r.headers.get("ETag") || "" : "";
      tag = { rev: v, etag: et };
      return { ver: v };
    }
    async function revisions(id) {
      var out = [], tok = "";
      do {
        var r = await call(API + "/" + id + "/revisions?pageSize=1000&fields=nextPageToken,revisions(id)" + (tok ? "&pageToken=" + encodeURIComponent(tok) : ""));
        var j = await json(r); out = out.concat((j.revisions || []).map(function (x) { return x.id; })); tok = j.nextPageToken || "";
      } while (tok);
      return out;
    }
    async function get() {
      var h = await head(); if (!h) return null;
      var r = await call(API + "/" + st.fileId + "?alt=media"), d = JSON.parse(await r.text());
      return meta(d, h.ver);
    }
    async function getAt(rev) {
      if (!st.fileId) return null;
      var r = await call(API + "/" + st.fileId + "/revisions/" + encodeURIComponent(rev) + "?alt=media"), d = JSON.parse(await r.text());
      return meta(d, rev);
    }
    async function put(o, seen) {
      var id = await find(), txt = JSON.stringify(o);
      if (id) {
        var hdr = { "Content-Type": "application/json" };
        if (useIfMatch && seen && seen.ver && tag.etag && tag.rev === String(seen.ver)) hdr["If-Match"] = tag.etag;
        var r0;
        try { r0 = await call(UP + "/" + id + "?uploadType=media&fields=version,headRevisionId", { method: "PATCH", headers: hdr, body: txt }); }
        catch (e) {
          if (e && e.status === 404) { st.fileId = ""; return put(o, null); } /* gone: create it again */
          if (e && e.status === 412) {
            /* a real conflict only if the revision moved; otherwise this ETag is not usable here: drop If-Match */
            var h = await head();
            if (h && seen && seen.ver && h.ver === String(seen.ver)) { useIfMatch = false; return put(o, seen); }
            return { ver: h ? h.ver : "", conflict: true };
          }
          throw e;
        }
        var j = await json(r0), mine = verOf(j);
        tag = { rev: mine, etag: (r0.headers && r0.headers.get && r0.headers.get("ETag")) || "" };
        if (seen && seen.ver && j.headRevisionId) {
          var revs = await revisions(id), at = revs.lastIndexOf(j.headRevisionId), prev = at > 0 ? revs[at - 1] : "";
          if (prev && prev !== String(seen.ver)) return { ver: mine, raced: true, missed: prev };
        }
        return { ver: mine, raced: false };
      }
      var bd = "zf" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), m = JSON.stringify({ name: FILE, parents: ["appDataFolder"] });
      var body = "--" + bd + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + m + "\r\n--" + bd + "\r\nContent-Type: application/json\r\n\r\n" + txt + "\r\n--" + bd + "--";
      var r = await call(UP + "?uploadType=multipart&fields=id,version,headRevisionId", { method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + bd }, body: body });
      var c = await json(r);
      /* two devices created the file at once: keep the oldest, fold ours into it on the next round */
      var all = await list();
      if (all.length > 1 && all[0].id !== c.id) {
        st.fileId = all[0].id;
        try { await call(API + "/" + c.id, { method: "DELETE" }); } catch (e) { /* a leftover duplicate is harmless: find() takes the oldest */ }
        return { ver: "", conflict: true };
      }
      st.fileId = c.id;
      tag = { rev: verOf(c), etag: (r.headers && r.headers.get && r.headers.get("ETag")) || "" };
      return { ver: verOf(c), raced: false };
    }
    return { find: find, head: head, get: get, getAt: getAt, put: put, revisions: revisions, _ifMatch: function () { return useIfMatch; } };
  }

  var ZFS = {
    TOMB_KEEP: TOMB_KEEP, tombAdd: tombAdd, tombMerge: tombMerge, tombPrune: tombPrune, dead: dead,
    anchor: anchor, cueSig: cueSig, cueEq: cueEq, align: align, mergeCues: mergeCues, diffCues: diffCues,
    mergeLib: mergeLib, diffLib: diffLib, serTime: serTime, nextRev: nextRev, moved: moved,
    backoff: backoff, casWrite: casWrite, driveStore: driveStore
  };
  root.ZFS = ZFS;
  if (typeof module !== "undefined" && module.exports) module.exports = ZFS;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
