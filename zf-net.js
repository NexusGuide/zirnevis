/* zf-net.js — pure, DOM-free network helpers of «زیرنویس» (window.ZFN; module.exports under Node for tests/net.test.mjs).
   Nothing here touches the page or storage; timers and clocks are passed in so the tests can drive them.
     - holdSet: the job counter that keeps the Android foreground service up across a whole queue (zf-bg.js)
     - stallWatch / respWaitMs: the upload watchdog that replaced XMLHttpRequest.timeout = 0 (zf-telegram.js)
     - bodyBytes / timeoutFor / withTimeout: a deadline for provider requests (provFetch in index.html)
     - keyOf / swapKey: which API key a request carries (Bearer, x-goog-api-key, x-api-key, ?key=) and swapping it
     - filterHit / FILTER_FA: the Iranian filter page (10.10.34.x) instead of the service's answer
     - baseList / rebase: a profile's backup Base URLs
     - chunk planning, upload keys and retry backoff for the resumable upload and the send queue (outbox) */
(function (root) {
  "use strict";

  /* ---------- job counter (Android foreground service) ----------
     Every running piece of work holds one tag ("op" = the job on screen, "queue" = a batch queue between its items,
     "tg" = a Telegram upload). The service starts when the first tag is taken and stops only when the last one is
     released, so a queue never lets it go between items (Android 12+ refuses to start it again from the background). */
  function holdSet() {
    var tags = {};
    return {
      /* true when this was the first tag (the service has to come up) */
      add: function (tag) { tag = String(tag || "op"); var first = !Object.keys(tags).length; tags[tag] = (tags[tag] || 0) + 1; return first; },
      /* true when this released the last tag (the service can go) */
      del: function (tag) {
        tag = String(tag || "op");
        if (!tags[tag]) return false;
        if (--tags[tag] <= 0) delete tags[tag];
        return !Object.keys(tags).length;
      },
      clear: function (tag) { if (tag == null) { tags = {}; return true; } delete tags[String(tag)]; return !Object.keys(tags).length; },
      has: function (tag) { return tag == null ? Object.keys(tags).length > 0 : !!tags[String(tag)]; },
      size: function () { return Object.keys(tags).length; },
      list: function () { return Object.keys(tags); }
    };
  }

  /* ---------- upload watchdog ----------
     While the bytes go up, no progress for stallMs → "stall" (the link is dead: VPN dropped, network switched).
     After the last byte, Telegram (or the self-hosted Bot API server) still has to take the file; no answer within
     respMs → "resp". Either one aborts the request and the caller retries (from the last chunk for a resumable upload). */
  var STALL_MS = 75000;
  function stallCheck(st, now) {
    if (!st || st.done) return "";
    if (st.phase === "wait") return st.respMs > 0 && now - st.sentAt > st.respMs ? "resp" : "";
    return st.stallMs > 0 && now - st.lastAt > st.stallMs ? "stall" : "";
  }
  function stallWatch(o) {
    o = o || {};
    var now = o.now || function () { return Date.now(); };
    var si = o.setInterval || root.setInterval, ci = o.clearInterval || root.clearInterval;
    var st = { phase: "up", lastAt: now(), lastLoaded: -1, sentAt: 0, stallMs: o.stallMs == null ? STALL_MS : o.stallMs, respMs: o.respMs || 0, done: false, fired: "" };
    var h = si(function () {
      var k = stallCheck(st, now());
      if (!k) return;
      st.fired = k; stop();
      try { if (o.onStall) o.onStall(k); } catch (e) { /* the caller's abort must not break the timer */ }
    }, o.every || 1000);
    function stop() { if (st.done) return; st.done = true; try { ci(h); } catch (e) { /* already gone */ } }
    return {
      /* real progress only: the same byte count again (some WebViews repeat events) does not reset the clock */
      progress: function (loaded) {
        if (st.done) return;
        loaded = +loaded || 0;
        if (loaded > st.lastLoaded) { st.lastLoaded = loaded; st.lastAt = now(); }
        if (st.phase === "wait") { st.phase = "up"; }
      },
      sent: function () { if (!st.done && st.phase !== "wait") { st.phase = "wait"; st.sentAt = now(); } },
      stop: stop,
      state: function () { return { phase: st.phase, fired: st.fired, done: st.done, idle: now() - st.lastAt }; }
    };
  }
  /* how long to wait for the answer after the whole file went up: Telegram re-uploads it from the server */
  function respWaitMs(size, cloud) {
    var mb = Math.max(0, +size || 0) / 1048576;
    return cloud ? Math.min(15 * 60000, 120000 + mb * 2000) : Math.min(60 * 60000, 180000 + mb * 3000);
  }

  /* ---------- request deadline (provider calls) ---------- */
  function bodyBytes(b) {
    if (b == null) return 0;
    if (typeof b === "string") return b.length;
    if (typeof ArrayBuffer !== "undefined" && (b instanceof ArrayBuffer)) return b.byteLength;
    if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView && ArrayBuffer.isView(b)) return b.byteLength;
    if (typeof Blob !== "undefined" && b instanceof Blob) return b.size;
    if (typeof FormData !== "undefined" && b instanceof FormData) {
      var n = 0;
      b.forEach(function (v) { n += typeof v === "string" ? v.length : (v && v.size) || 0; });
      return n;
    }
    if (typeof URLSearchParams !== "undefined" && b instanceof URLSearchParams) return String(b).length;
    return 0;
  }
  /* 10 minutes for the whole answer (as the phone's own HTTP read timeout), plus time to send the body at a slow 32 KB/s;
     never more than 30 minutes. A slow reasoning model answering a long translation fits; a request hanging on a dead link does not. */
  var REQ_BASE_MS = 600000, REQ_MAX_MS = 1800000, REQ_BPS = 32 * 1024;
  function timeoutFor(init, baseMs) {
    var ms = (baseMs || REQ_BASE_MS) + Math.ceil(bodyBytes(init && init.body) / REQ_BPS) * 1000;
    return Math.min(REQ_MAX_MS, ms);
  }
  /* an AbortSignal that fires on the caller's own signal (cancel) or after ms (deadline). timedOut() tells them apart:
     a cancel stays an AbortError, a deadline becomes a network error the caller retries. */
  function withTimeout(parent, ms, timers) {
    timers = timers || {};
    var st = timers.setTimeout || root.setTimeout, ct = timers.clearTimeout || root.clearTimeout;
    if (typeof AbortController === "undefined") return { signal: parent, clear: function () {}, timedOut: function () { return false; } };
    var ctl = new AbortController(), timed = false, onAb = null;
    /* aborted with a TypeError as the reason: fetch() and a body still being read reject with it (not an AbortError),
       so a deadline reads as a dropped connection everywhere, and a real cancel stays a cancel */
    var h = ms > 0 ? st(function () { timed = true; try { ctl.abort(timeoutError(ms)); } catch (e) { /* ignore */ } }, ms) : 0;
    if (parent) {
      if (parent.aborted) ctl.abort();
      else { onAb = function () { try { ctl.abort(); } catch (e) { /* ignore */ } }; parent.addEventListener("abort", onAb); }
    }
    return {
      signal: ctl.signal,
      clear: function () { if (h) ct(h); h = 0; if (parent && onAb) parent.removeEventListener("abort", onAb); },
      timedOut: function () { return timed && !(parent && parent.aborted); }
    };
  }
  function timeoutError(ms) {
    var e = new TypeError("Request timed out after " + Math.round(ms / 1000) + " s (no answer)");
    e.zfTimeout = true;
    return e;
  }

  /* ---------- API key in a request ---------- */
  function hdrFind(h, name) {
    if (!h) return null;
    if (typeof h.get === "function" && typeof h.set === "function") return h.has(name) ? name : null;
    var lo = name.toLowerCase(), ks = Object.keys(h);
    for (var i = 0; i < ks.length; i++) if (ks[i].toLowerCase() === lo) return ks[i];
    return null;
  }
  function hdrGet(h, k) { return typeof h.get === "function" && typeof h.set === "function" ? h.get(k) : h[k]; }
  function hdrSet(h, k, v) { if (typeof h.get === "function" && typeof h.set === "function") h.set(k, v); else h[k] = v; }
  /* where the key sits: Authorization: Bearer, x-goog-api-key (Gemini), x-api-key (Anthropic-style), api-key (Azure) or ?key= */
  function keyOf(url, headers) {
    var k;
    if ((k = hdrFind(headers, "Authorization"))) { var a = String(hdrGet(headers, k) || ""), m = /^Bearer\s+(.+)$/i.exec(a); if (m) return { where: "auth", name: k, key: m[1].trim() }; }
    var names = ["x-goog-api-key", "x-api-key", "api-key"];
    for (var i = 0; i < names.length; i++) if ((k = hdrFind(headers, names[i]))) { var v = String(hdrGet(headers, k) || "").trim(); if (v) return { where: "hdr", name: k, key: v }; }
    var q = /[?&]key=([^&#]*)/.exec(String(url || ""));
    if (q && q[1]) { var dk = q[1]; try { dk = decodeURIComponent(q[1]); } catch (e) { /* keep raw */ } return { where: "query", name: "key", key: dk }; }
    return null;
  }
  /* the same request with another key; headers are changed in place, the (possibly new) url is returned */
  function swapKey(url, headers, key) {
    var at = keyOf(url, headers);
    if (!at) return url;
    if (at.where === "auth") { hdrSet(headers, at.name, "Bearer " + key); return url; }
    if (at.where === "hdr") { hdrSet(headers, at.name, key); return url; }
    return String(url).replace(/([?&]key=)[^&#]*/, function (m, p) { return p + encodeURIComponent(key); });
  }

  /* ---------- the Iranian filter page ----------
     A filtered host answers (over plain http, or through a transparent proxy) with a tiny page that frames
     http://10.10.34.34/… (also .35/.36) or links peyvandha.ir, instead of the service's own answer. */
  var FILTER_RE = /10\.10\.34\.3[4-9]|\/\/10\.10\.34\.\d{1,3}|peyvandha\.ir|internet\.ir\/(?:fltr|ftr)|logo-filtering/i;
  var FILTER_FA = "این آدرس از اینترنت ایران فیلتر است: به‌جای پاسخ سرویس، صفحهٔ فیلترینگ (10.10.34.x) برگشت. فیلترشکن (VPN) را روشن کنید، برای این پروفایل «Base URL پشتیبان» (مثلاً پراکسی یا Cloudflare Worker خودتان) بگذارید، یا سرویس دیگری را امتحان کنید.";
  function filterHit(status, text, url) {
    if (url && /^https?:\/\/10\.10\.34\.\d{1,3}(?:[:/]|$)/i.test(String(url))) return true;
    var t = String(text == null ? "" : text);
    if (!t || t.length > 20000) return false; /* the filter page is tiny; a long answer is the service's own */
    if (status && status >= 200 && status < 300 && /^\s*[[{]/.test(t)) return false; /* real JSON */
    return FILTER_RE.test(t);
  }

  /* ---------- backup Base URLs of a profile ---------- */
  function cleanBase(b) { return String(b || "").replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, "").trim().replace(/\/+$/, ""); }
  function baseList(base, more) {
    var out = [], add = function (b) { b = cleanBase(b); if (b && /^https?:\/\//i.test(b) && out.indexOf(b) < 0) out.push(b); };
    add(base);
    String(more || "").split(/[\s,،;]+/).forEach(add);
    return out;
  }
  function rebase(url, from, to) {
    url = String(url || ""); from = cleanBase(from); to = cleanBase(to);
    if (!from || !to || from === to) return url;
    return url.indexOf(from) === 0 ? to + url.slice(from.length) : url;
  }

  /* ---------- resumable upload ---------- */
  var MB = 1048576;
  function chunkSize(size) { return size > 512 * MB ? 16 * MB : size > 64 * MB ? 8 * MB : 4 * MB; }
  /* the next byte range to send after `offset` (end exclusive), or null when everything is there */
  function nextChunk(offset, size, chunk) {
    offset = Math.max(0, Math.floor(+offset || 0)); size = Math.max(0, Math.floor(+size || 0));
    if (offset >= size) return null;
    return { start: offset, end: Math.min(size, offset + Math.max(1, chunk || chunkSize(size))) };
  }
  /* the server's offset wins; one beyond the file, or not a number, means start again */
  function reconcile(serverOffset, size) {
    var n = Math.floor(+serverOffset);
    return isFinite(n) && n >= 0 && n <= size ? n : 0;
  }
  /* stable across app restarts for the same file to the same chat, so an upload resumes where it stopped */
  function uploadKey(name, size, mtime, chat) {
    var s = [String(name || ""), +size || 0, +mtime || 0, String(chat || "")].join("|"), h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 ^ c, 2246822519) >>> 0; }
    return ("00000000" + h1.toString(16)).slice(-8) + ("00000000" + h2.toString(16)).slice(-8) + (+size || 0).toString(36);
  }

  /* ---------- the send queue (outbox): when a waiting item is tried again ---------- */
  function backoffMs(tries) { return Math.min(30 * 60000, 30000 * Math.pow(2, Math.max(0, (tries || 1) - 1))); }
  function outboxDue(rec, now, online) {
    if (!rec || rec.st === "done" || rec.st === "run" || rec.st === "hold") return false;
    if (online === false) return false;
    if (!rec.tries) return true;
    return now - (rec.at2 || 0) >= backoffMs(rec.tries);
  }
  /* a lost link as opposed to an answer from the server (only those wait for the network to come back) */
  function netLost(e) {
    if (!e) return false;
    if (e.code === 0 || e.status === 0) return true;
    var m = String(e.message || e.desc || e);
    return /failed to fetch|network|load failed|timed out|stall|ERR_|socket|connection/i.test(m);
  }

  var ZFN = {
    holdSet: holdSet,
    STALL_MS: STALL_MS, stallCheck: stallCheck, stallWatch: stallWatch, respWaitMs: respWaitMs,
    bodyBytes: bodyBytes, timeoutFor: timeoutFor, withTimeout: withTimeout, timeoutError: timeoutError,
    keyOf: keyOf, swapKey: swapKey,
    FILTER_FA: FILTER_FA, filterHit: filterHit,
    cleanBase: cleanBase, baseList: baseList, rebase: rebase,
    chunkSize: chunkSize, nextChunk: nextChunk, reconcile: reconcile, uploadKey: uploadKey,
    backoffMs: backoffMs, outboxDue: outboxDue, netLost: netLost
  };
  root.ZFN = ZFN;
  if (typeof module !== "undefined" && module.exports) module.exports = ZFN;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
