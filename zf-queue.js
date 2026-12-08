/* zf-queue.js — «صف پردازش» (the batch video queue) kept in IndexedDB so it survives a reload, a crash or Android killing
   the app (window.ZFQ in the page, module.exports for tests/queue.test.mjs). Same idea as the Telegram send queue in
   zf-telegram.js: a small record per item, written often, and the picked video itself written once into a second store.
     - record: { id, pos, epId, kind ("" | "hs"), cfg, st, msg, name, size, type, lastModified, at, keep, before, interrupted }
     - a video is kept only up to BLOB_MAX and while the kept ones stay under BLOB_TOTAL (a 20-episode queue must not
       copy many gigabytes into the browser's storage); a bigger one comes back as «فایل باید دوباره انتخاب شود» and is
       attached again when the user picks a file with the same name and size.
     - restore(): an item that was running when the app went away is never dropped: a normal item becomes «متوقف»
       (its progress is saved by the run itself, so «ادامهٔ صف» goes on from there); an extraction item («hs») has no saved
       progress and comes back as «خطا» with a clear message and «دوباره» to start it again.
   Storage is behind a small backend ({ getAll, put, del, putBlob, getBlob, delBlob }) so the logic is tested under Node
   with memoryBackend() and the page uses idbBackend(). Nothing here touches the DOM. */
(function (root) {
  "use strict";
  var MB = 1048576, BLOB_MAX = 400 * MB, BLOB_TOTAL = 1200 * MB;
  var LIVE = { wait: 1, run: 1, paused: 1, hold: 1, fail: 1 };   /* states worth keeping across a restart */
  var MSG_RUN_CUT = "برنامه وسط کار بسته شد؛ پیشرفت ذخیره‌شده می‌ماند و با «ادامهٔ صف» از همان‌جا ادامه می‌یابد";
  var MSG_HS_CUT = "برنامه وسط استخراج بسته شد؛ این مورد پیشرفت ذخیره‌شده ندارد و با «دوباره» از اول ساخته می‌شود";
  var MSG_HOLD = "فایل ویدیو بعد از بسته شدن برنامه در دسترس نیست؛ همان فایل را دوباره با «انتخاب چند ویدیو» بدهید";

  function plain(x) { if (x == null) return null; try { return JSON.parse(JSON.stringify(x)); } catch (e) { return null; } }
  function fileMeta(f) { f = f || {}; return { name: String(f.name || ""), size: +f.size || 0, type: String(f.type || ""), lastModified: +f.lastModified || 0 }; }
  function newId() { return "q" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  /* queue item (in the page) → the record written to the store (no File, nothing that structured clone could refuse) */
  function toRecord(q, pos, now) {
    var m = q.file ? fileMeta(q.file) : fileMeta(q.meta);
    return {
      id: q.id, pos: pos, epId: q.epId, kind: q.kind || "", cfg: plain(q.cfg), st: q.st, msg: String(q.msg || "").slice(0, 300),
      name: m.name, size: m.size, type: m.type, lastModified: m.lastModified, at: q.at || now || Date.now(), keep: !!q.keep,
      before: q.before || "", interrupted: !!q.interrupted
    };
  }
  /* which items get their video copied into the store: small enough, and the total kept stays under the budget */
  function planKeep(items, max, total) {
    max = max == null ? BLOB_MAX : max; total = total == null ? BLOB_TOTAL : total;
    var used = 0, out = {};
    items.forEach(function (q) { if (q.keep && LIVE[q.st]) used += fileMeta(q.file || q.meta).size; });
    items.forEach(function (q) {
      if (q.keep || !q.file || !LIVE[q.st] || q.st === "hold") return;
      var s = fileMeta(q.file).size;
      if (s > 0 && s <= max && used + s <= total) { out[q.id] = true; used += s; }
    });
    return out;
  }
  /* records read back after a restart → queue items (without their files yet). Finished ones (done / cancel) are not
     brought back: their result is already in the library. */
  function restore(rows) {
    var out = [], interrupted = 0, held = 0;
    (rows || []).slice().sort(function (a, b) { return (a.pos - b.pos) || (a.at - b.at); }).forEach(function (r) {
      if (!r || !r.id || !LIVE[r.st]) return;
      var q = { id: r.id, epId: r.epId, st: r.st, msg: r.msg || "", at: r.at, keep: !!r.keep, file: null,
        meta: { name: r.name, size: r.size, type: r.type, lastModified: r.lastModified } };
      if (r.kind) q.kind = r.kind;
      if (r.before) q.before = r.before;
      if (r.interrupted) q.interrupted = true;
      if (r.cfg) q.cfg = r.cfg;
      if (r.st === "run") {
        interrupted++;
        q.interrupted = true;
        if (q.kind === "hs") { q.st = "fail"; q.msg = MSG_HS_CUT; } else { q.st = "paused"; q.msg = MSG_RUN_CUT; }
      }
      out.push(q);
    });
    out.forEach(function (q) { if (!q.keep) { hold(q); held++; } });
    return { items: out, interrupted: interrupted, held: held };
  }
  /* no file after the restart: wait for the user to pick it again; then it goes on as it was (a failed one is retried) */
  function hold(q) { if (q.st !== "hold") q.before = q.st === "paused" ? "paused" : "wait"; else q.before = q.before || "wait"; q.st = "hold"; q.msg = MSG_HOLD; }
  /* a file the user picked again → the held item it belongs to (same name and size), or null */
  function matchHeld(items, f) {
    var m = fileMeta(f);
    for (var i = 0; i < items.length; i++) {
      var q = items[i];
      if (q.st === "hold" && !q.file && q.meta && q.meta.name === m.name && q.meta.size === m.size) return q;
    }
    return null;
  }
  function reattach(q, f) { q.file = f; q.st = q.before || "wait"; q.msg = q.interrupted && q.st === "paused" ? MSG_RUN_CUT : ""; delete q.before; return q; }

  /* ---------- the store: keeps the records in step with the queue ---------- */
  function createStore(backend, opt) {
    opt = opt || {};
    var max = opt.blobMax == null ? BLOB_MAX : opt.blobMax, total = opt.blobTotal == null ? BLOB_TOTAL : opt.blobTotal;
    var known = {}, chain = Promise.resolve(), onErr = opt.onError || function () {};
    function run(fn) { chain = chain.then(fn).catch(function (e) { onErr(e); }); return chain; }
    return {
      /* the whole queue (an array of items, in order). Items get an id when they have none. Writes are serialized. */
      save: function (items, now) {
        items.forEach(function (q) { if (!q.id) q.id = newId(); if (!q.at) q.at = now || Date.now(); });
        var plan = planKeep(items, max, total), ids = {};
        var rows = items.map(function (q, i) { ids[q.id] = true; if (plan[q.id]) q.keep = true; return { q: q, row: toRecord(q, i, now), blob: plan[q.id] ? q.file : null }; });
        var gone = Object.keys(known).filter(function (id) { return !ids[id]; });
        return run(async function () {
          for (var i = 0; i < rows.length; i++) {
            var x = rows[i], live = !!LIVE[x.row.st];
            if (x.blob) {
              try { await backend.putBlob(x.row.id, x.blob); }
              catch (e) { x.q.keep = false; x.row.keep = false; onErr(e); }
            } else if (!live && x.row.keep) { try { await backend.delBlob(x.row.id); } catch (e) { onErr(e); } x.q.keep = false; x.row.keep = false; }
            await backend.put(x.row);
            known[x.row.id] = true;
          }
          for (var j = 0; j < gone.length; j++) { await backend.del(gone[j]); try { await backend.delBlob(gone[j]); } catch (e) { onErr(e); } delete known[gone[j]]; }
        });
      },
      /* after a restart: the records → items, each kept video read back. resolve: { items, interrupted, held } */
      load: async function () {
        await chain;
        var rows = await backend.getAll();
        var dead = (rows || []).filter(function (r) { return r && r.id && !LIVE[r.st]; });
        for (var d = 0; d < dead.length; d++) { await backend.del(dead[d].id); try { await backend.delBlob(dead[d].id); } catch (e) { onErr(e); } }
        var res = restore(rows);
        for (var i = 0; i < res.items.length; i++) {
          var q = res.items[i]; known[q.id] = true;
          if (!q.keep) continue;
          var b = null;
          try { b = await backend.getBlob(q.id); } catch (e) { onErr(e); }
          if (b) q.file = asFile(b, q.meta);
          else { q.keep = false; hold(q); res.held++; }
        }
        return res;
      },
      clear: function () { return run(async function () { var rows = await backend.getAll(); for (var i = 0; i < rows.length; i++) { await backend.del(rows[i].id); try { await backend.delBlob(rows[i].id); } catch (e) { onErr(e); } } known = {}; }); },
      idle: function () { return chain; }
    };
  }
  function asFile(b, meta) {
    if (b && typeof b.name === "string" && b.name) return b;
    var F = root.File;
    if (F) { try { return new F([b], meta.name || "video", { type: meta.type || b.type || "", lastModified: meta.lastModified || 0 }); } catch (e) { /* old WebView: a Blob with a name */ } }
    try { b.name = meta.name; } catch (e) { /* read-only */ }
    return b;
  }

  /* ---------- backends ---------- */
  function memoryBackend() {
    var rec = {}, blobs = {}, fail = {};
    function clone(x) { return JSON.parse(JSON.stringify(x)); }
    return {
      rec: rec, blobs: blobs, fail: fail,
      getAll: async function () { if (fail.getAll) throw fail.getAll; return Object.keys(rec).map(function (k) { return clone(rec[k]); }); },
      put: async function (r) { if (fail.put) throw fail.put; rec[r.id] = clone(r); },
      del: async function (id) { delete rec[id]; },
      putBlob: async function (id, b) { if (fail.putBlob) throw fail.putBlob; blobs[id] = b; },
      getBlob: async function (id) { return blobs[id] || null; },
      delBlob: async function (id) { delete blobs[id]; }
    };
  }
  function idbBackend(idb, name) {
    idb = idb || root.indexedDB; name = name || "zf-queue";
    var dbp = null;
    function open() {
      if (dbp) return dbp;
      dbp = new Promise(function (res, rej) {
        if (!idb) { rej(new Error("no indexedDB")); return; }
        var rq = idb.open(name, 1);
        rq.onupgradeneeded = function () {
          var d = rq.result;
          if (!d.objectStoreNames.contains("items")) d.createObjectStore("items", { keyPath: "id" });
          if (!d.objectStoreNames.contains("blobs")) d.createObjectStore("blobs");
        };
        rq.onsuccess = function () { res(rq.result); };
        rq.onerror = function () { dbp = null; rej(rq.error); };
      });
      return dbp;
    }
    function tx(store, mode, fn) {
      return open().then(function (d) {
        return new Promise(function (res, rej) {
          var t = d.transaction(store, mode), out = fn(t.objectStore(store));
          t.oncomplete = function () { res(out && out.result !== undefined ? out.result : undefined); };
          t.onerror = t.onabort = function () { rej(t.error); };
        });
      });
    }
    return {
      getAll: function () { return tx("items", "readonly", function (s) { return s.getAll(); }).then(function (r) { return r || []; }); },
      put: function (r) { return tx("items", "readwrite", function (s) { s.put(r); }); },
      del: function (id) { return tx("items", "readwrite", function (s) { s.delete(id); }); },
      putBlob: function (id, b) { return tx("blobs", "readwrite", function (s) { s.put(b, id); }); },
      getBlob: function (id) { return tx("blobs", "readonly", function (s) { return s.get(id); }).then(function (b) { return b || null; }); },
      delBlob: function (id) { return tx("blobs", "readwrite", function (s) { s.delete(id); }); }
    };
  }

  var ZFQ = { BLOB_MAX: BLOB_MAX, BLOB_TOTAL: BLOB_TOTAL, MSG_RUN_CUT: MSG_RUN_CUT, MSG_HS_CUT: MSG_HS_CUT, MSG_HOLD: MSG_HOLD,
    toRecord: toRecord, planKeep: planKeep, restore: restore, matchHeld: matchHeld, reattach: reattach,
    createStore: createStore, memoryBackend: memoryBackend, idbBackend: idbBackend };
  root.ZFQ = ZFQ;
  if (typeof module !== "undefined" && module.exports) module.exports = ZFQ;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
