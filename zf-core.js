/* zf-core.js — pure, DOM-free building blocks of «زیرنویس», loaded first so every other script can use them.
   The same file runs under Node for the tests in tests/ (module.exports), and in the page as window.ZFC.
   Nothing here touches the page, storage or the network: subtitle timing and parsing, the VTT text escape,
   the "out of quota" / "model busy" classifiers, the bot-link code, zfQuiet() for errors that are caught on purpose, and
   the speech-to-text timing helpers (VAD, chunk plans at pauses, hallucination filter, word → cue segmentation, sync fits). */
(function (root) {
  "use strict";

  /* ---------- errors that are caught on purpose ----------
     Most `catch (e) {}` in the app guard storage, optional APIs or best-effort UI. They stay quiet for the user, but
     the last ones are kept here (and in console.debug) so «گزارش اجرا» can show them when something misbehaves. */
  var QUIET_MAX = 80, quiet = [];
  function zfQuiet(e) {
    try {
      var msg = String((e && (e.message || e.name)) || e || "?").slice(0, 300);
      var at = "";
      try { at = String((e && e.stack) || "").split("\n").slice(1, 3).join(" · ").replace(/\s+/g, " ").slice(0, 200); } catch (x) {}
      var last = quiet[quiet.length - 1];
      if (last && last.msg === msg && last.at === at) last.n++;
      else { quiet.push({ t: Date.now(), msg: msg, at: at, n: 1 }); if (quiet.length > QUIET_MAX) quiet.shift(); }
      if (typeof window !== "undefined" && typeof console !== "undefined" && console.debug) console.debug("[zf quiet]", e);
    } catch (x) { /* never throw from the error sink */ }
  }
  function quietList() { return quiet.slice(); }
  function quietClear() { quiet.length = 0; }

  /* ---------- timing ---------- */
  function pad(n, w) { n = String(n); while (n.length < w) n = "0" + n; return n; }
  function srtTime(t) {
    var ms = Math.max(0, Math.round((+t || 0) * 1000));
    var h = Math.floor(ms / 3600000); ms -= h * 3600000;
    var m = Math.floor(ms / 60000); ms -= m * 60000;
    var s = Math.floor(ms / 1000); ms -= s * 1000;
    return pad(h, 2) + ":" + pad(m, 2) + ":" + pad(s, 2) + "," + pad(ms, 3);
  }
  function vttTime(t) { return srtTime(t).replace(",", "."); }
  function assTime(t) {
    var cs = Math.max(0, Math.round((+t || 0) * 100)), h = Math.floor(cs / 360000); cs -= h * 360000;
    var m = Math.floor(cs / 6000); cs -= m * 6000;
    var s = Math.floor(cs / 100); cs -= s * 100;
    return h + ":" + pad(m, 2) + ":" + pad(s, 2) + "." + pad(cs, 2);
  }
  /* "01:02:03,456", "02:03.456", "1:02:03.45" → seconds (NaN when it is not a time) */
  function parseTs(t) {
    var p = String(t == null ? "" : t).trim().replace(",", ".").split(":"), sec = 0;
    if (!p.length || p[0] === "") return NaN;
    for (var i = 0; i < p.length; i++) { if (!/^\d+(\.\d+)?$/.test(p[i])) return NaN; sec = sec * 60 + parseFloat(p[i]); }
    return sec;
  }

  /* ---------- text ---------- */
  var ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", lrm: "\u200e", rlm: "\u200f", zwnj: "\u200c", zwj: "\u200d" };
  function decodeEnt(t) {
    return String(t).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (m, e) {
      if (e.charAt(0) === "#") { var n = e.charAt(1).toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
      var v = ENT[e.toLowerCase()]; return v == null ? m : v;
    });
  }
  /* ASS override blocks, \N, \h and formatting tags out; entities decoded after the tags are gone so "&lt;i&gt;" stays
     literal. Only real tags go (<i>, </b>, <font …>, <c.yellow>, <v Bob>, <00:01.000>), so "a < b & c > d" survives.
     In ASS every {…} is an override or a comment; in SRT / VTT only "{\…}" is (a plain {word} is text). */
  var TAG_RE = /<\/?(?:[ibus]|font|c|v|lang|ruby|rt|span|br)(?=[\s.>\/])[^>]*>|<\d+(?::\d+)*(?:\.\d+)?>/gi;
  function cleanTags(t, ass) {
    t = String(t);
    t = ass ? t.replace(/\{[^}]*\}/g, "") : t.replace(/\{\\[^}]*\}/g, "");
    return decodeEnt(t.replace(/\\N|\\n/g, "\n").replace(/\\h/g, " ").replace(TAG_RE, "")).trim();
  }
  /* WebVTT cue text: & < > must be escaped, and "-->" may not appear in a cue at all (it would start a new timing line) */
  function vttText(t) {
    return String(t == null ? "" : t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/--&gt;/g, "--\u200b&gt;");
  }

  /* ---------- parsing (SRT, VTT, ASS/SSA; `extra` handles TTML/SBV in the page) ---------- */
  function parseSubs(text, extra) {
    text = String(text).replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
    var out = [];
    if (typeof extra === "function") { var xo = extra(text); if (xo) return xo; }
    if (/^\s*\[Script Info\]|\n\[Events\]/i.test(text)) {
      var fields = null, inEv = false;
      text.split("\n").forEach(function (line) {
        if (/^\s*\[/.test(line)) { inEv = /^\s*\[Events\]/i.test(line); return; }
        if (!inEv) return;
        var m = line.match(/^\s*(Format|Dialogue)\s*:\s*(.*)$/i);
        if (!m) return;
        if (/^format$/i.test(m[1])) { fields = m[2].split(",").map(function (f) { return f.trim().toLowerCase(); }); return; }
        var f = fields || ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"];
        var parts = m[2].split(","), vals = parts.slice(0, f.length - 1);
        vals.push(parts.slice(f.length - 1).join(","));
        /* "\\" + U+2060 is how our ASS writer keeps a literal backslash (zf-edit.js assText): back to a plain "\\" */
        var t = cleanTags(vals[f.indexOf("text")] || "", true).replace(/\\\u2060/g, "\\");
        var a = parseTs(vals[f.indexOf("start")]), b = parseTs(vals[f.indexOf("end")]);
        if (t && isFinite(a)) out.push({ start: a, end: isFinite(b) ? b : a + 3, text: "", original: t });
      });
    } else {
      /* a cue starts at every timing line, so files that drop the blank line between cues (common in OCR'd or hand-edited SRTs)
         no longer glue the next cue's number, times and text onto the previous one */
      var TIMING = /\d\s*-->\s*\d/;
      text.split(/\n\s*\n/).forEach(function (block) {
        var lines = block.split("\n"), cur = null;
        var flush = function () {
          if (!cur) return;
          var tm = cur.tm.split("-->");
          var t = cleanTags(cur.body.join("\n"));
          var a = parseTs(tm[0].trim().split(/\s+/).pop()), b = parseTs(tm[1].trim().split(/\s+/)[0]);
          if (t && isFinite(a)) out.push({ start: a, end: isFinite(b) ? b : a + 3, text: "", original: t });
        };
        for (var i = 0; i < lines.length; i++) {
          if (TIMING.test(lines[i])) {
            if (cur && cur.body.length && /^\s*\d+\s*$/.test(cur.body[cur.body.length - 1])) cur.body.pop(); /* the next cue's index */
            flush(); cur = { tm: lines[i], body: [] };
          } else if (cur) cur.body.push(lines[i]);
        }
        flush();
      });
    }
    return out;
  }

  /* ---------- provider answers ---------- */
  var CREDIT_RE = /insufficient[_ ]?(quota|credit|funds|balance)|credit balance|out of credits?|not enough credits?|payment required|billing|exceeded your current quota|balance is (too )?low|requires more credits|top ?up/i;
  /* out of money / quota / refused, as opposed to a plain per-minute rate limit (which is waited out) */
  function quotaHit(status, text) {
    var t = String(text || "").slice(0, 2000);
    if (status === 401 || status === 402 || status === 403) return true;
    if (status === 400 && /api[ _]?key[ _]?(not[ _]?valid|invalid)|invalid api key|incorrect api key/i.test(t)) return true;
    if (status === 429) {
      if (/per[ _-]?day|perday|daily|\bTPD\b|\bRPD\b/i.test(t)) return true;
      if (/per[ _-]?min|perminute|\bRPM\b|\bTPM\b|per[ _-]?second|rate[ _-]?limit/i.test(t)) return false;
      return /quota|resource[_ ]?exhausted|insufficient|billing|credit|balance|payment/i.test(t);
    }
    return status >= 400 && CREDIT_RE.test(t);
  }
  /* «مدل شلوغ است»: about the model, not the key */
  function ovlHit(status, text) {
    var t = String(text || "").slice(0, 2000);
    var busy = /high demand|overload|over capacity|at capacity|model is (currently )?(busy|unavailable)|currently unavailable|\bUNAVAILABLE\b|try again later/i.test(t);
    var money = /quota|per[ _-]?day|billing|credit|balance|insufficient|exceeded your|payment|api[ _]?key/i.test(t);
    if (status === 503 || status === 529) return !money || busy;
    if (status === 429) return /RESOURCE_EXHAUSTED/i.test(t) && busy && !money;
    if (status === 500 || status === 502) return /high demand|overload|over capacity/i.test(t) && !money;
    return false;
  }
  /* did a failed audio request say, by itself, that this service does not take audio? (a dropped connection alone never does) */
  function audioRefusal(status, raw) {
    return (status === 400 || status === 415 || status === 422) && /audio|input_audio|unsupported (content|media|modalit)|not supported.*(audio|modalit)|content[ _-]?type|modalit|multimodal|content must be a string/i.test(String(raw || ""));
  }
  function netDrop(raw) {
    return /broken pipe|connection reset|reset by peer|ECONNRESET|EPIPE|connection abort|unexpected end of stream|end of file|socket hang up|failed to fetch|network ?error|ERR_CONNECTION|ERR_EMPTY_RESPONSE|load failed/i.test(String(raw || ""));
  }

  /* ---------- bot deep link (t.me/<bot>?start=<code>) ----------
     v1: ver=1 | chat_id int64 BE | n int8 | message_id uint32 BE * n                     (never expires)
     v2: ver=2 | chat_id int64 BE | exp uint32 BE (unix seconds, 0 = never) | n int8 | ids  (bot.py checks exp)
     sig = HMAC-SHA256(secret, "zf1" + payload)[:12]; code = b64url(payload) + b64url(sig). Telegram allows 64 chars. */
  function b64u(bytes) {
    var s = ""; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    var b = typeof btoa === "function" ? btoa(s) : Buffer.from(s, "binary").toString("base64");
    return b.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function linkPayload(chatId, ids, exp) {
    var v2 = exp > 0, n = ids.length, head = v2 ? 14 : 10, buf = new ArrayBuffer(head + 4 * n), dv = new DataView(buf);
    dv.setUint8(0, v2 ? 2 : 1); dv.setBigInt64(1, BigInt(String(chatId)));
    if (v2) { dv.setUint32(9, Math.floor(exp) >>> 0); dv.setInt8(13, n); } else dv.setInt8(9, n);
    ids.forEach(function (id, k) { dv.setUint32(head + 4 * k, id); });
    return new Uint8Array(buf);
  }
  async function linkCode(secret, chatId, ids, exp, subtle) {
    subtle = subtle || (root.crypto && root.crypto.subtle);
    var payload = linkPayload(chatId, ids, exp || 0), msg = new Uint8Array(3 + payload.length);
    msg.set([122, 102, 49]); msg.set(payload, 3); /* "zf1" */
    var key = await subtle.importKey("raw", new TextEncoder().encode(String(secret).trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    var sig = new Uint8Array(await subtle.sign("HMAC", key, msg)).slice(0, 12);
    var code = b64u(payload) + b64u(sig);
    if (code.length > 64) throw new Error("too many messages for one bot link (" + ids.length + ")");
    return code;
  }

  /* ---------- speech to text: voice activity, chunk planning, hallucination filter, cue timing, sync ----------
     Everything here works on plain arrays (Float32Array samples, [start, end] second pairs, {start, end, text} cues),
     so the page and the tests share one implementation. Times are seconds. */
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function pct(sorted, p) { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))] : 0; }
  function toDb(x) { return 20 * Math.log10(Math.max(x, 1e-7)); }
  function fromDb(d) { return Math.pow(10, d / 20); }
  /* RMS of consecutive frames (frameSec long) */
  function frameRms(mono, rate, frameSec) {
    var F = Math.max(1, Math.round(rate * (frameSec || 0.03))), nF = Math.floor(mono.length / F), rms = new Float32Array(Math.max(0, nF));
    for (var f = 0; f < nF; f++) {
      var sum = 0, o = f * F;
      for (var i = 0; i < F; i++) { var x = mono[o + i]; sum += x * x; }
      rms[f] = Math.sqrt(sum / F);
    }
    return rms;
  }
  /* Energy VAD with a threshold that follows the recording: the noise floor is the 10th percentile frame and the speech
     level the 95th; the "on" level sits 6–20 dB above the floor (30 % of the floor→speech range) with 3 dB hysteresis.
     There is no fixed absolute floor any more (the old 0.01 RMS ≈ −40 dBFS dropped quiet speech); the floor estimate is
     only kept above −70 dBFS so digital silence does not turn dither into speech. Returns [[start, end], …] padded by
     `pad` and merged across gaps shorter than `mergeGap`; null when the audio is too short or entirely silent;
     [[0, total]] when there is no contrast at all (steady noise or music: nothing can be removed safely). */
  function vadRegions(mono, rate, opt) {
    opt = opt || {};
    var fs = opt.frame || 0.03, rms = frameRms(mono, rate, fs), nF = rms.length, total = mono.length / rate;
    if (nF < 2) return null;
    var sorted = Array.prototype.slice.call(rms).sort(function (a, b) { return a - b; });
    var peak = pct(sorted, 0.95), fdb = Math.max(-70, toDb(pct(sorted, 0.1))), pdb = toDb(peak);
    if (pdb < -75) return null;
    var span = pdb - fdb;
    if (span < 6) return [[0, total]];
    var onDb = fdb + clamp(span * 0.3, 6, 20), on = fromDb(onDb), off = fromDb(onDb - 3);
    var raw = [], st = -1;
    for (var k = 0; k <= nF; k++) {
      var x = k < nF ? rms[k] : 0;
      if (st < 0 && k < nF && x > on) st = k;
      else if (st >= 0 && (k === nF || x < off)) { raw.push([st * fs, k * fs]); st = -1; }
    }
    var minLen = opt.minLen == null ? 0.25 : opt.minLen, pad = opt.pad == null ? 0.3 : opt.pad, mg = opt.mergeGap == null ? 0.7 : opt.mergeGap;
    raw = raw.filter(function (r) { return r[1] - r[0] >= minLen; });
    if (!raw.length) return null;
    var out = [];
    raw.forEach(function (r) {
      var a = Math.max(0, r[0] - pad), b = Math.min(total, r[1] + pad), last = out[out.length - 1];
      if (last && a - last[1] < mg) last[1] = Math.max(last[1], b); else out.push([a, b]);
    });
    return out;
  }
  /* the quietest moment between a and b seconds: centre of the lowest-energy `win`-long window (10 ms hops), so a cut
     lands in the middle of a pause rather than on one quiet frame inside a word; near-ties go to the later pause */
  function quietIndex(samples, rate, a, b, win) {
    var n = samples.length, s0 = Math.max(0, Math.floor(a * rate)), s1 = Math.min(n, Math.ceil(b * rate));
    if (s1 - s0 < 2) return clamp(b, 0, n / rate);
    var W = Math.max(1, Math.min(s1 - s0, Math.round((win || 0.2) * rate))), hop = Math.max(1, Math.round(rate * 0.01));
    var pre = new Float64Array(s1 - s0 + 1);
    for (var i = s0; i < s1; i++) pre[i - s0 + 1] = pre[i - s0] + samples[i] * samples[i];
    var best = s1 - W, bv = Infinity, floor = 1e-9 * W;
    for (var k = s0; k + W <= s1; k += hop) {
      var e = pre[k + W - s0] - pre[k - s0];
      /* of two about equally quiet pauses the later one wins (up to 5 %), so chunks stay close to their full length */
      var v = (e + floor) * (1 + 0.05 * (s1 - W - k) / (s1 - s0));
      if (v <= bv) { bv = v; best = k; }
    }
    return (best + W / 2) / rate;
  }
  /* VAD on: speech regions → chunks of at most `max` seconds of audio. A region is never cut while it fits in a chunk of
     its own; only a region longer than `max` is cut, at the quietest point of the last 2·win seconds before the limit
     (cutAt(a, b) gives that point). Each region is widened by up to `gap`/2 of the real audio around it (never more than
     half the actual pause), so regions joined in one buffer are separated by ≈`gap` seconds of genuine quiet and the
     map stays linear inside every part. own = the stretch of the timeline this chunk answers for (the owns tile 0…total). */
  function packRegions(regions, opt) {
    opt = opt || {};
    var max = opt.max || 300, gap = opt.gap == null ? 0.4 : opt.gap, win = opt.win || 20, total = opt.total || (regions.length ? regions[regions.length - 1][1] : 0);
    var cutAt = opt.cutAt || function (a, b) { return b; };
    var R = regions.map(function (r, i) {
      var pv = i ? regions[i - 1][1] : -Infinity, nx = i + 1 < regions.length ? regions[i + 1][0] : Infinity;
      return [Math.max(0, r[0] - Math.min(gap / 2, (r[0] - pv) / 2)), Math.min(total, r[1] + Math.min(gap / 2, (nx - r[1]) / 2))];
    });
    var chunks = [], cur = null;
    function flush() { if (cur && cur.parts.length) chunks.push(cur); cur = null; }
    function add(a, b) {
      if (!cur) cur = { parts: [], len: 0 };
      cur.parts.push({ c: cur.len, o: a, len: b - a }); cur.len += b - a;
    }
    R.forEach(function (r) {
      var a = r[0];
      while (r[1] - a > 1e-3) {
        var room = max - (cur ? cur.len : 0);
        if (r[1] - a <= room + 1e-6) { add(a, r[1]); break; }
        if (cur && cur.parts.length) { flush(); continue; }
        var lo = Math.max(a + max * 0.5, a + max - 2 * win), t = cutAt(lo, a + max);
        if (!(t > a + 1 && t <= a + max)) t = a + max;
        add(a, t); flush(); a = t;
      }
      if (cur && cur.len >= max - 1e-3) flush();
    });
    flush();
    var prev = 0;
    chunks.forEach(function (c, i) {
      var last = c.parts[c.parts.length - 1], end = i === chunks.length - 1 ? Math.max(total, last.o + last.len) : last.o + last.len;
      c.own = [prev, end]; prev = end;
    });
    return chunks;
  }
  /* VAD off: fixed chunks of about `max` seconds, each boundary moved to the quietest point within `win` seconds before
     it, and each chunk reaching `overlap` seconds into its neighbours. own = [previous cut, this cut]. */
  function fixedChunks(total, opt) {
    opt = opt || {};
    var max = opt.max || 300, ov = opt.overlap == null ? 3 : opt.overlap, win = opt.win || 20;
    var cutAt = opt.cutAt || function (a, b) { return b; }, out = [], prev = 0;
    while (total - prev > max + 1e-6) {
      var t = cutAt(prev + max - 2 * win, prev + max);
      if (!(t > prev + max * 0.5 && t <= prev + max)) t = prev + max;
      out.push({ a: Math.max(0, prev - ov), b: Math.min(total, t + ov), own: [prev, t] });
      prev = t;
    }
    out.push({ a: Math.max(0, prev - (out.length ? ov : 0)), b: total, own: [prev, total] });
    return out;
  }
  /* chunk time → original time. map = [{c, o, len}] (VAD chunk) or null (offset only). A time in the joint between two
     parts goes to the next part's start for a start, to the previous part's end for an end. */
  function mapTime(map, offset, t, isEnd) {
    if (!map || !map.length) return t + (offset || 0);
    for (var i = 0; i < map.length; i++) {
      var p = map[i];
      if (t < p.c) return isEnd && i > 0 ? map[i - 1].o + map[i - 1].len : p.o;
      if (isEnd ? t <= p.c + p.len : t < p.c + p.len) return p.o + Math.max(0, t - p.c);
    }
    var l = map[map.length - 1];
    return l.o + l.len;
  }
  var CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
  /* split text into n pieces with about the given character shares, at word boundaries (anywhere for CJK) */
  function splitByFrac(text, fracs) {
    text = String(text || "").trim();
    if (fracs.length < 2) return [text];
    var cjk = CJK_RE.test(text) && !/\s/.test(text), units = cjk ? Array.from(text) : text.split(/\s+/), out = [], at = 0, tot = 0;
    var L = units.reduce(function (s, u) { return s + u.length + (cjk ? 0 : 1); }, 0);
    for (var k = 0; k < fracs.length; k++) {
      tot += fracs[k];
      var goal = k === fracs.length - 1 ? Infinity : tot * L, piece = [], acc = 0;
      for (var j = 0; j < at; j++) acc += units[j].length + (cjk ? 0 : 1);
      while (at < units.length && (acc + units[at].length / 2 <= goal || !piece.length && k === fracs.length - 1)) { acc += units[at].length + (cjk ? 0 : 1); piece.push(units[at++]); }
      out.push(piece.join(cjk ? "" : " "));
    }
    return out;
  }
  /* one segment in chunk time → cues in original time. A segment that runs across a joint between spliced regions would
     otherwise be stretched over the silence that was removed; it is split into one cue per part it really covers
     (text shared by duration), parts with less than 0.25 s of it are ignored. */
  function mapSeg(map, offset, a, b, text) {
    if (!map || !map.length) return [{ start: a + (offset || 0), end: b + (offset || 0), text: text }];
    var parts = [];
    map.forEach(function (p) { var o = Math.min(b, p.c + p.len) - Math.max(a, p.c); if (o > 0) parts.push({ p: p, o: o }); });
    if (!parts.length) { var s0 = mapTime(map, offset, a, false); return [{ start: s0, end: Math.max(s0 + 0.2, mapTime(map, offset, b, true)), text: text }]; }
    var big = parts.filter(function (x) { return x.o >= 0.25; });
    if (!big.length) big = [parts.reduce(function (m, x) { return x.o > m.o ? x : m; })];
    if (big.length === 1) {
      var p = big[0].p;
      return [{ start: p.o + Math.max(0, a - p.c), end: p.o + Math.min(p.len, b - p.c), text: text }];
    }
    var sum = big.reduce(function (s, x) { return s + x.o; }, 0), texts = splitByFrac(text, big.map(function (x) { return x.o / sum; })), out = [];
    big.forEach(function (x, k) {
      if (!texts[k]) return;
      out.push({ start: x.p.o + Math.max(0, a - x.p.c), end: x.p.o + Math.min(x.p.len, b - x.p.c), text: texts[k] });
    });
    return out;
  }
  /* cues of consecutive overlapping chunks (original time) → one list. Midpoint rule: a cue belongs to the chunk whose own
     range holds its midpoint. Then text fallback at each seam: when the first kept cue after a seam repeats the end of
     the last cue before it (same words, or nearly the same line), the repeat is trimmed or dropped. */
  function wordsOf(t) { return String(t || "").toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").split(/\s+/).filter(Boolean); }
  function trig(t) { var s = "_" + wordsOf(t).join("_") + "_", g = {}, n = 0; for (var i = 0; i < s.length - 2; i++) { var k = s.substr(i, 3); if (!g[k]) { g[k] = 1; n++; } } return { g: g, n: n }; }
  function textSim(a, b) { var A = trig(a), B = trig(b); if (!A.n || !B.n) return 0; var c = 0; for (var k in A.g) if (B.g[k]) c++; return 2 * c / (A.n + B.n); }
  function mergeSeams(lists, owns) {
    var out = [];
    lists.forEach(function (list, k) {
      var o0 = k === 0 ? -Infinity : owns[k][0], o1 = k === lists.length - 1 ? Infinity : owns[k][1];
      var keep = (list || []).filter(function (c) { var m = (c.start + c.end) / 2; return m >= o0 && m < o1; });
      if (k > 0 && out.length && keep.length) {
        var prev = out[out.length - 1], first = keep[0];
        if (first.start < prev.end + 1.5) {
          var pw = wordsOf(prev.text), fwRaw = String(first.text || "").trim().split(/\s+/), fw = wordsOf(first.text), cut = 0;
          for (var n = Math.min(pw.length, fw.length, 12); n >= 2 && !cut; n--) if (pw.slice(-n).join(" ") === fw.slice(0, n).join(" ")) cut = n;
          if (cut && cut >= fw.length) { keep.shift(); prev.end = Math.max(prev.end, first.end); }
          else if (cut && fwRaw.length === fw.length) first.text = fwRaw.slice(cut).join(" ");
          else if (textSim(prev.text, first.text) >= 0.8) { keep.shift(); prev.end = Math.max(prev.end, first.end); }
        }
      }
      out = out.concat(keep);
    });
    return out;
  }

  /* ---------- hallucinations ---------- */
  /* a phrase of 2+ words said 3+ times in a row is one phrase; a single word 4+ times in a row is kept 3 times
     ("no, no, no" is speech, "no no no no no no" is a decoder loop); text without spaces (CJK) loses repeated runs */
  function collapseLoops(text) {
    var t = String(text || "").trim();
    if (!t) return t;
    if (!/\s/.test(t)) return t.replace(/(.{2,15}?)\1{3,}/gu, "$1");
    var raw = t.split(/\s+/), norm = raw.map(function (w) { return w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, ""); }), changed = true;
    while (changed) {
      changed = false;
      for (var n = 1; n <= 8 && !changed; n++) {
        for (var i = 0; i + 2 * n <= norm.length && !changed; i++) {
          var reps = 1;
          while (i + (reps + 1) * n <= norm.length) {
            var same = true;
            for (var j = 0; j < n; j++) if (!norm[i + j] || norm[i + j] !== norm[i + reps * n + j]) { same = false; break; }
            if (!same) break;
            reps++;
          }
          var keep = n === 1 ? 3 : 1;
          if (reps >= (n === 1 ? 4 : 3)) {
            raw.splice(i + keep * n, (reps - keep) * n); norm.splice(i + keep * n, (reps - keep) * n); changed = true;
          }
        }
      }
    }
    return raw.join(" ");
  }
  /* credits and channel outros Whisper invents over silence or music (from its training captions) */
  var OUTRO_STRONG = [/amara\.org/i, /\bsubtit(le|les|led)\s+(by|created by|made by|provided by)\b/i, /\bcaptions?\s+(by|provided by)\b/i, /\btranscri(bed|ption|pt)\s+by\b/i, /\btranslated\s+by\b/i, /\bsubtitles?\s+edited\s+by\b/i,
    /sous-titr(es|age)\s+(par|réalisés?)/i, /untertitel\s+(im auftrag|von|der|:)/i, /\bzdf\b.*\b(20\d\d|untertitel)/i, /subt[ií]tul(ad[oa]|os)\s+(por|realizados)/i, /(редактор|корректор)\s+субтитров|субтитры\s+(сделал|создавал|подготовил)/i,
    /زیرنویس\s*(از|توسط|:)/, /ترجمه\s*(و\s*زیرنویس|توسط)/, /^مترجم\s*:/, /^www\.\S+$/i, /^\S+\.(com|org|net|ir)\s*$/i];
  var OUTRO_WEAK = [/\bthanks?\s+(you\s+)?(so much\s+)?for\s+watching\b/i, /\bplease\s+(like|subscribe)\b/i, /\blike\s+and\s+subscribe\b/i, /\bsubscribe\s+to\s+(my|our|the)\s+channel\b/i, /\bsee you (in the )?next (video|time)\b/i,
    /ممنون\s*(از|که)\s*(تماشا|دیدن|همراهی)/, /(لطفا|لطفاً)\s*(کانال|سابسکرایب|لایک)/, /سابسکرایب/, /merci d'avoir regard/i, /danke (fürs|für's) zuschauen/i, /спасибо за просмотр/i, /ご視聴ありがとうございました/, /(谢谢|謝謝|感谢|感謝)(观看|觀看|收看)/, /شكرا (لكم )?على المشاهدة/];
  function outroKind(text) {
    var t = String(text || "").trim();
    if (!t || t.length > 140) return "";
    if (OUTRO_STRONG.some(function (r) { return r.test(t); })) return "strong";
    if (t.length <= 90 && OUTRO_WEAK.some(function (r) { return r.test(t); })) return "weak";
    return "";
  }
  function speechIn(regions, a, b) {
    if (!regions) return b - a;
    var s = 0;
    for (var i = 0; i < regions.length; i++) { var o = Math.min(b, regions[i][1]) - Math.max(a, regions[i][0]); if (o > 0) s += o; }
    return s;
  }
  /* segs: [{start, end, text, no_speech_prob?, avg_logprob?, compression_ratio?}] in chunk time.
     opt.regions: speech regions in the same time base (optional) — a cue with (almost) no speech under it is dropped.
     Returns {segs, dropped: [[a, b]…] spans whose words should go too, loop: a decoder loop was seen, n: dropped count}. */
  function halluFilter(segs, opt) {
    opt = opt || {};
    var out = [], dropped = [], loop = false, n = 0, regs = opt.regions || null;
    (segs || []).forEach(function (s, i) {
      if (!s) return;
      var t0 = String(s.text || "").trim(), t = collapseLoops(t0), a = Number(s.start), b = Number(s.end);
      var ns = Number(s.no_speech_prob), lp = Number(s.avg_logprob), cr = Number(s.compression_ratio), dur = isFinite(a) && isFinite(b) ? b - a : 0;
      var why = "";
      if (!t || /^[\s\p{P}\p{S}]*$/u.test(t)) why = "empty";
      else if (isFinite(ns) && isFinite(lp) && ns > 0.6 && lp < -1) why = "nospeech";
      else if (isFinite(cr) && cr > 2.4) { why = "compress"; loop = true; }
      else if (regs && dur > 0 && speechIn(regs, a, b) < Math.min(0.1, dur * 0.1)) why = "silent";
      else {
        var ok = outroKind(t);
        if (ok === "strong") why = "outro";
        else if (ok === "weak" && ((isFinite(ns) && ns > 0.3) || (isFinite(lp) && lp < -0.8) || i === segs.length - 1 || (regs && dur > 0 && speechIn(regs, a, b) < dur * 0.5))) why = "outro";
      }
      if (why) { n++; if (isFinite(a) && isFinite(b)) dropped.push([a, b]); return; }
      var c = {}; for (var k in s) if (Object.prototype.hasOwnProperty.call(s, k)) c[k] = s[k];
      c.text = t;
      if (t !== t0) { loop = true; c.collapsed = true; }
      out.push(c);
    });
    /* the same line 3+ times in a row: keep the first, stretched over the run */
    var res = [];
    for (var i = 0; i < out.length; i++) {
      var j = i, key = wordsOf(out[i].text).join(" ");
      while (j + 1 < out.length && key && wordsOf(out[j + 1].text).join(" ") === key) j++;
      if (j - i + 1 >= 3) {
        loop = true; n += j - i;
        for (var q = i + 1; q <= j; q++) dropped.push([Number(out[q].start), Number(out[q].end)]);
        res.push(out[i]); i = j;
      } else res.push(out[i]);
    }
    return { segs: res, dropped: dropped, loop: loop, n: n };
  }
  /* words whose midpoint falls in one of the spans (dropped or collapsed segments) */
  function wordsOutside(words, spans) {
    if (!spans || !spans.length) return words;
    return words.filter(function (w) { var m = (Number(w.start) + Number(w.end)) / 2; return !spans.some(function (s) { return m >= s[0] - 0.01 && m <= s[1] + 0.01; }); });
  }
  /* ---------- text without timestamps ---------- */
  var SENT_RE = /([.!?؟…。！？]+["'»”)\]]*)\s+/g;
  function sentences(text) {
    return String(text || "").replace(/\s*\n+\s*/g, "\n").replace(SENT_RE, "$1\n").split("\n").map(function (s) { return s.trim(); }).filter(Boolean);
  }
  /* break a sentence longer than maxChars at commas, then at word boundaries, into pieces of about maxChars */
  function fitPieces(s, maxChars) {
    if (s.length <= maxChars) return [s];
    var parts = s.replace(/([,،;؛:])\s+/g, "$1\n").split("\n"), out = [], cur = "";
    parts.forEach(function (p) {
      if (cur && (cur + " " + p).length > maxChars) { out.push(cur); cur = ""; }
      cur = cur ? cur + " " + p : p;
    });
    if (cur) out.push(cur);
    var fin = [];
    out.forEach(function (p) {
      if (p.length <= maxChars) { fin.push(p); return; }
      var w = p.split(/\s+/), c = "";
      w.forEach(function (x) { if (c && (c + " " + x).length > maxChars) { fin.push(c); c = ""; } c = c ? c + " " + x : x; });
      if (c) fin.push(c);
    });
    return fin;
  }
  /* a chunk came back as plain text: spread it over the speech regions (chunk time) by sentence, each piece getting a
     share of the speech time by its length, never longer than its reading time allows (cps, min/max duration), never
     running across a pause between two regions */
  function distributeText(text, regions, R) {
    R = R || {};
    var cps = R.cps || 17, minD = R.minDur || 0.8, maxD = R.maxDur || 7, maxC = (R.cpl || 42) * (R.lines || 2);
    var pieces = [];
    sentences(text).forEach(function (s) { pieces = pieces.concat(fitPieces(s, maxC)); });
    regions = (regions || []).filter(function (r) { return r[1] - r[0] > 0.05; });
    if (!pieces.length || !regions.length) return [];
    var S = regions.reduce(function (s, r) { return s + r[1] - r[0]; }, 0), C = pieces.reduce(function (s, p) { return s + p.length; }, 0);
    var cum = [], acc = 0;
    regions.forEach(function (r) { cum.push(acc); acc += r[1] - r[0]; });
    function at(x) { /* speech time → [real time, region index] */
      for (var i = regions.length - 1; i >= 0; i--) if (x >= cum[i] - 1e-9) return [regions[i][0] + Math.min(x - cum[i], regions[i][1] - regions[i][0]), i];
      return [regions[0][0], 0];
    }
    var out = [], pos = 0;
    pieces.forEach(function (p) {
      var share = S * p.length / C, s = at(pos), e = at(Math.min(S, pos + share) - 1e-6), st = s[0], en = e[1] === s[1] ? e[0] : regions[s[1]][1];
      var need = clamp(p.length / cps, minD, maxD);
      en = Math.min(en, st + Math.max(need * 1.5, minD), st + maxD);
      out.push({ start: st, end: Math.max(en, Math.min(st + minD, regions[s[1]][1])), text: p });
      pos += share;
    });
    return out;
  }

  /* ---------- word timestamps → cues ---------- */
  function lcAlnum(ch) { return /[\p{L}\p{N}]/u.test(ch) ? ch.toLowerCase() : ""; }
  /* the API's word list has no punctuation; the segment text has. Give every word its token from the segment text
     (with the punctuation and quotes around it) by matching letters, falling back to the bare word */
  function alignTokens(words, segTexts) {
    var S = (segTexts || []).join(" "), p = 0;
    return words.map(function (w) {
      var raw = String(w.word == null ? w.text : w.word).trim(), core = Array.from(raw).map(lcAlnum).join("");
      if (!core) return raw;
      for (var q = p; q < Math.min(S.length, p + 80); q++) {
        if (lcAlnum(S[q]) !== core[0]) continue;
        var x = q, m = 0;
        while (m < core.length && x < S.length) {
          var ch = S[x], nc = lcAlnum(ch);
          if (!nc) { if (/\s/.test(ch)) break; x++; continue; }
          if (nc !== core[m]) break;
          m++; x++;
        }
        if (m < core.length) continue;
        var st = q; while (st > p && !/\s/.test(S[st - 1]) && !lcAlnum(S[st - 1])) st--;
        while (x < S.length && !/\s/.test(S[x]) && !lcAlnum(S[x])) x++;
        p = x;
        return S.slice(st, x).trim();
      }
      return raw;
    });
  }
  var FN_END = /^(the|a|an|and|or|but|of|to|in|on|at|for|with|from|by|my|your|his|her|their|our|is|are|was|were|i|you|we|they|را|به|از|در|با|که|و|یا|این|آن|برای|تا|اگر|ولی|اما)$/i;
  var FN_START = /^(and|but|or|so|because|that|which|who|when|where|if|then|while|although|و|که|اما|ولی|یا|تا|اگر|چون|وقتی|بعد|پس)$/i;
  function joinTok(a, b) { return !a ? b : CJK_RE.test(a.slice(-1)) && CJK_RE.test(b.charAt(0)) ? a + b : a + " " + b; }
  /* words [{start, end, text}] → cues by dynamic programming over every break position. Hard limits: line space
     (cpl × lines), maxDur, no pause over 1.5 s inside a cue. Soft costs: breaking anywhere but a sentence end, a pause,
     a comma or before a conjunction; ending on a function word; pauses inside a cue; cues shorter than minDur; reading
     speed over cps (on the time the cue can have before the next word); a sentence end inside a cue; a one-word orphan;
     a small cost per cue and for unused line space. */
  function segmentWords(words, R) {
    R = R || {};
    var maxC = (R.cpl || 42) * (R.lines || 2), maxD = R.maxDur || 7, minD = R.minDur || 0.8, cps = R.cps || 17, gapMin = R.gap || 0.08;
    var W = (words || []).filter(function (w) { return w && String(w.text || "").trim() && isFinite(w.start) && isFinite(w.end); }).map(function (w) { return { start: +w.start, end: Math.max(+w.start, +w.end), text: String(w.text).trim() }; });
    var n = W.length;
    if (!n) return [];
    function norm(t) { return t.toLowerCase().replace(/[^\p{L}\p{N}']/gu, ""); }
    function breakCost(j) {
      if (j === n - 1) return 0;
      var t = W[j].text, g = W[j + 1].start - W[j].end, c;
      if (/[.!?؟…。！？]["'»”)\]]*$/.test(t)) c = 0;
      else if (g >= 0.5) c = 0.2;
      else if (/[,،;؛:，、—–-]["'»”)\]]*$/.test(t)) c = 1;
      else if (g >= 0.25) c = 1.5;
      else if (FN_START.test(norm(W[j + 1].text))) c = 2;
      else c = 4;
      if (FN_END.test(norm(t)) && c > 0.2) c += 3;
      return c;
    }
    var best = new Array(n + 1).fill(Infinity), from = new Array(n + 1).fill(-1);
    best[0] = 0;
    for (var i = 0; i < n; i++) {
      if (best[i] === Infinity) continue;
      var txt = "", gapPen = 0;
      for (var j = i; j < n && j < i + 120; j++) {
        if (j > i) {
          var g = W[j].start - W[j - 1].end; if (g > 1.5) break; if (g > 0.5) gapPen += 6 + 4 * g;
          /* a sentence that ends inside the cue: two sentences in one cue only when they are short */
          if (/[.!?؟…。！？]["'»”)\]]*$/.test(W[j - 1].text)) gapPen += 2;
        }
        txt = joinTok(txt, W[j].text);
        var len = txt.length, dur = W[j].end - W[i].start;
        if (j > i && (len > maxC || dur > maxD)) break;
        var avail = Math.min(maxD, (j < n - 1 ? W[j + 1].start - gapMin : W[j].end + 2) - W[i].start);
        var rate = len / Math.max(0.3, Math.max(dur, avail));
        var cost = 1 + gapPen + breakCost(j);
        if (Math.max(dur, avail) < minD) cost += 3 * (minD - Math.max(dur, avail)) / minD;
        if (rate > cps) cost += 3 * (rate - cps) / cps;
        cost += 0.4 * (1 - len / maxC);
        if (j === i && len < 10) {
          var gl = i > 0 ? W[i].start - W[i - 1].end : 9, gr = i < n - 1 ? W[i + 1].start - W[i].end : 9;
          if (gl < 0.5 && gr < 0.5) cost += 3;
        }
        if (best[i] + cost < best[j + 1]) { best[j + 1] = best[i] + cost; from[j + 1] = i; }
      }
      if (best[i + 1] === Infinity) { best[i + 1] = best[i] + 50; from[i + 1] = i; }
    }
    var cuts = [], k = n;
    while (k > 0) { cuts.push([from[k], k]); k = from[k]; }
    cuts.reverse();
    var out = cuts.map(function (c) {
      var t = ""; for (var q = c[0]; q < c[1]; q++) t = joinTok(t, W[q].text);
      return { start: W[c[0]].start, end: W[c[1] - 1].end, text: t };
    });
    return extendEnds(out, R);
  }
  /* give each cue its reading time (characters / cps, at least minDur, at most maxDur) where the gap to the next allows */
  function extendEnds(cues, R) {
    R = R || {};
    var cps = R.cps || 17, minD = R.minDur || 0.8, maxD = R.maxDur || 7, gapMin = R.gap || 0.08;
    for (var i = 0; i < cues.length; i++) {
      var c = cues[i], need = clamp(String(c.text || "").replace(/\s+/g, " ").length / cps, minD, maxD);
      if (c.end - c.start >= need) continue;
      var lim = i + 1 < cues.length ? cues[i + 1].start - gapMin : Infinity;
      c.end = Math.max(c.end, Math.min(c.start + need, lim));
    }
    return cues;
  }

  /* ---------- direct audio-to-chat answers ---------- */
  function numTime(v) { if (typeof v === "number") return v; var s = String(v == null ? "" : v).trim(); if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s); return parseTs(s); }
  /* the model's [{start, end, text}] → numbers, in order, inside 0…dur. Times given in milliseconds are divided by 1000;
     times that overrun the chunk (the model timed a stretched or wrong clock) are scaled into it; a start that goes back
     in time moves to the previous start; a missing or reversed end gets a reading-time estimate. */
  function fixChatTimes(arr, dur) {
    var items = (arr || []).filter(function (x) { return x && typeof x === "object"; }).map(function (x) {
      var c = {}; for (var k in x) if (Object.prototype.hasOwnProperty.call(x, k)) c[k] = x[k];
      c.start = numTime(x.start); c.end = x.end == null ? NaN : numTime(x.end); return c;
    }).filter(function (c) { return isFinite(c.start); });
    var maxT = 0, scale = 1, fixed = 0;
    items.forEach(function (c) { maxT = Math.max(maxT, c.start, isFinite(c.end) ? c.end : 0); });
    if (dur > 0 && maxT > dur * 1.1) {
      scale = maxT > dur * 50 && maxT / 1000 <= dur * 1.1 ? 0.001 : dur / maxT;
      items.forEach(function (c) { c.start *= scale; if (isFinite(c.end)) c.end *= scale; });
    }
    var prevS = 0;
    items.forEach(function (c) {
      var est = clamp(String(c.text || "").length / 15, 1, 6);
      if (c.start < prevS) { c.start = prevS; fixed++; }
      if (dur > 0) c.start = clamp(c.start, 0, Math.max(0, dur - 0.3));
      if (!isFinite(c.end) || c.end <= c.start) { c.end = c.start + est; fixed++; }
      if (dur > 0) c.end = Math.min(c.end, dur);
      if (c.end <= c.start) c.end = c.start + 0.3;
      prevS = c.start;
    });
    return { items: items, scale: scale, fixed: fixed };
  }

  /* the model's lines (chunk time, already through fixChatTimes) → edges moved onto the speech actually heard in the
     chunk. Chat models hear the words well but place them loosely (a second or two early or late, drifting through a
     long clip), so each edge is checked against the chunk's own utterances (fine VAD: 0.25 s pauses split them):
     a start inside an utterance that belongs to this line moves to that utterance's onset (≤ 2 s back); a start in
     silence, or in the previous line's speech, moves to the next onset (≤ 1.5 s on); an end inside an utterance moves to
     its offset (≤ 3 s on, not past the next line); an end in silence moves back to the last offset (≤ 1.5 s). A line
     split inside one utterance keeps its times. No overlaps; at least 0.5 s or a reading time. */
  function speechUnits(samples, rate) { return (samples && samples.length ? vadRegions(samples, rate, { pad: 0.1, mergeGap: 0.25, minLen: 0.12 }) : null) || []; }
  function alignChatTimes(items, samples, rate, dur, units) {
    var U = units || speechUnits(samples, rate);
    if (!U.length || !items || !items.length) return { items: items || [], moved: 0 };
    dur = dur || (samples ? samples.length / rate : 0) || Infinity;
    var inU = function (t) { for (var k = 0; k < U.length; k++) if (t >= U[k][0] && t < U[k][1]) return U[k]; return null; };
    var nextOn = function (t) { for (var k = 0; k < U.length; k++) if (U[k][0] >= t) return U[k]; return null; };
    var prevOff = function (t) { var p = null; for (var k = 0; k < U.length && U[k][1] <= t; k++) p = U[k]; return p; };
    var orig = items.map(function (c) { return { s: c.start, e: c.end }; }), prevEnd = 0, moved = 0;
    items.forEach(function (c, i) {
      var s = c.start, e = c.end, nS = i + 1 < items.length ? orig[i + 1].s : dur, u = inU(s), n;
      /* the first line of a chunk can start inside the tail of speech cut off from the previous chunk (it began at 0) */
      var tail = u && i === 0 && u[0] <= 0.05 && s - u[0] > 0.3;
      if (u && !tail && u[0] >= prevEnd - 0.05) { if (s - u[0] <= 2) c.start = u[0]; }
      else if (u && (i > 0 || tail)) { n = nextOn(u[1]); if (n && n[0] - s <= 1.5) c.start = n[0]; }
      else if (!u) { n = nextOn(s); if (n && n[0] - s <= 1.5) c.start = n[0]; }
      /* a long line that lands on a short burst (< 1 s) just after the previous line, with more speech ≤ 1.5 s on, is
         sitting on the previous line's last word: it starts at that next speech, and the burst goes to the line before */
      var cu = inU(c.start), need = String(c.src || c.text || "").length / 15;
      if (cu && cu[1] - cu[0] < 1 && need > 2 * (cu[1] - cu[0]) && i > 0 && cu[0] - prevEnd < 0.5) {
        n = nextOn(cu[1]);
        if (n && n[0] - cu[1] >= 0.3 && n[0] - s <= 1.5 && n[0] < e) {
          c.start = n[0];
          var pv = items[i - 1];
          if (cu[1] <= c.start) { pv.end = cu[1]; prevEnd = cu[1]; }
        }
      }
      c.start = Math.max(c.start, prevEnd);
      if (e < c.start + 0.3) e = c.start + Math.max(0.3, e - s);
      c.end = e;
      u = inU(e);
      if (u) { if (u[1] - e <= 3 && u[1] <= nS + 0.4) c.end = u[1]; }
      else { var p = prevOff(e); if (p && e - p[1] <= 1.5 && p[1] > c.start + 0.3) c.end = p[1]; }
      if (c.end < c.start + 0.5) c.end = Math.min(dur, c.start + Math.max(0.5, String(c.text || "").length / 18));
      if (Math.abs(c.start - orig[i].s) > 0.05 || Math.abs(c.end - orig[i].e) > 0.05) moved++;
      prevEnd = c.end;
    });
    for (var i = 0; i < items.length - 1; i++) if (items[i].end > items[i + 1].start) items[i].end = Math.max(items[i].start + 0.3, items[i + 1].start - 0.04);
    return { items: items, moved: moved };
  }
  /* lines said back to back (≤ gap s apart, usually two halves of one breath or a quick reply) become one cue showing
     both, when together they still read as one subtitle: ≤ maxDur s and ≤ maxChars characters (about two lines).
     Text and original are joined on a new line, so each half keeps its own line on screen. */
  function mergeRunOn(items, opts) {
    opts = opts || {};
    var gap = opts.gap != null ? opts.gap : 0.3, maxDur = opts.maxDur || 7, maxChars = opts.maxChars || 84, out = [], n = 0;
    (items || []).forEach(function (c) {
      var p = out[out.length - 1], t = String(c.text || "").trim();
      if (p && t && c.start - p.end <= gap && c.end - p.start <= maxDur && String(p.text).length + t.length + 1 <= maxChars &&
          String(p.text).indexOf("\n") < 0 && (p.speaker == null || c.speaker == null || String(p.speaker) === String(c.speaker) || opts.anySpeaker)) {
        p.text = String(p.text).trim() + "\n" + t;
        if (p.src != null || c.src != null) p.src = [p.src, c.src].filter(Boolean).join("\n");
        p.end = Math.max(p.end, c.end); n++;
        return;
      }
      out.push(c);
    });
    return { items: out, merged: n };
  }
  /* how much of the speech heard in a chunk the model's lines cover: {speech, missed (seconds), gaps [[a, b]…] of ≥ 1.5 s
     of speech with no line on it}. A model that summarises or stops halfway through a clip leaves big gaps. */
  function chatCover(items, units) {
    var U = units || [], speech = 0, missed = 0, gaps = [];
    U.forEach(function (u) {
      speech += u[1] - u[0];
      var hit = 0;
      (items || []).forEach(function (c) { hit += Math.max(0, Math.min(u[1], c.end + 0.3) - Math.max(u[0], c.start - 0.3)); });
      var m = Math.max(0, u[1] - u[0] - hit);
      missed += m;
      if (m >= 1.5 && hit < 0.25 * (u[1] - u[0])) gaps.push([u[0], u[1]]);
    });
    return { speech: speech, missed: missed, gaps: gaps };
  }

  /* ---------- language, prompt carry, resume ---------- */
  var LANG_ISO = { english: "en", persian: "fa", farsi: "fa", arabic: "ar", turkish: "tr", french: "fr", german: "de", spanish: "es", russian: "ru", korean: "ko", japanese: "ja", chinese: "zh", hindi: "hi", italian: "it", portuguese: "pt", urdu: "ur", dutch: "nl", polish: "pl", swedish: "sv", indonesian: "id", hebrew: "he", ukrainian: "uk", kurdish: "ku", pashto: "ps", azerbaijani: "az", greek: "el", czech: "cs", romanian: "ro", hungarian: "hu", vietnamese: "vi", thai: "th", malay: "ms", tagalog: "tl", danish: "da", norwegian: "no", finnish: "fi", bengali: "bn", tamil: "ta", serbian: "sr", croatian: "hr", bulgarian: "bg", catalan: "ca" };
  function langIso(x) { var s = String(x || "").trim().toLowerCase(); if (!s || s === "auto") return ""; if (/^[a-z]{2,3}$/.test(s)) return s; return LANG_ISO[s] || ""; }
  /* lock the detected language for the rest of the run when this chunk had real speech: ≥ 40 characters of kept text,
     and (when the service says) a decent average log-probability and a low no-speech probability */
  function langConfident(segs, prob) {
    if (isFinite(prob) && prob >= 0.8) return true;
    var chars = 0, lp = 0, nl = 0, ns = 0, nn = 0;
    (segs || []).forEach(function (s) {
      chars += String(s.text || "").trim().length;
      if (isFinite(Number(s.avg_logprob))) { lp += Number(s.avg_logprob); nl++; }
      if (isFinite(Number(s.no_speech_prob))) { ns += Number(s.no_speech_prob); nn++; }
    });
    if (chars < 40) return false;
    if (nl && lp / nl < -0.9) return false;
    if (nn && ns / nn > 0.5) return false;
    return true;
  }
  /* the last ~n characters of the previous chunk's text, starting at a word, as Whisper's prompt for the next one */
  function promptTail(cues, n) {
    n = n || 200;
    var t = (cues || []).map(function (c) { return String((c && (c.original || c.text)) || "").replace(/\s+/g, " ").trim(); }).filter(Boolean).join(" ");
    if (t.length <= n) return t;
    t = t.slice(-n);
    var sp = t.search(/\s/);
    return sp >= 0 && sp < 40 ? t.slice(sp + 1) : t;
  }
  /* resume after the chunk layout changed: for every new chunk, the finished old chunks whose own ranges together cover
     its own range (tolerance tol seconds), or null when it has to be done again */
  function remapDone(oldOwns, doneIdx, newOwns, tol) {
    tol = tol == null ? 0.05 : tol;
    var done = (oldOwns || []).map(function (o, k) { return { o: o, k: k }; }).filter(function (x) { return x.o && doneIdx.indexOf(x.k) >= 0; }).sort(function (a, b) { return a.o[0] - b.o[0]; });
    return newOwns.map(function (no) {
      var at = no[0], use = [];
      for (var i = 0; i < done.length && at < no[1] - tol; i++) {
        var o = done[i].o;
        if (o[1] <= at + tol) continue;
        if (o[0] > at + tol) break;
        use.push(done[i].k); at = o[1];
      }
      return at >= no[1] - tol ? use : null;
    });
  }

  /* ---------- auto-sync fits ---------- */
  /* least squares y = a·x + b; a outside 0.85…1.15 is not a frame-rate drift and falls back to 1 */
  function lsq(P) {
    var n = P.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
    P.forEach(function (p) { sx += p.x; sy += p.y; sxx += p.x * p.x; sxy += p.x * p.y; });
    var d = n * sxx - sx * sx, a = n > 1 && Math.abs(d) > 1e-9 ? (n * sxy - sx * sy) / d : 1;
    if (!(a > 0.85 && a < 1.15)) a = 1;
    return { a: a, b: (sy - a * sx) / n };
  }
  /* RANSAC-style: the line (offset-only or two-point) with most pairs within 1 s, refined by least squares on its inliers */
  function robustFit(P) {
    if (!P.length) return null;
    var best = null, bestN = -1, tol = 1.0;
    var tryLine = function (a, b) { var n = 0; P.forEach(function (p) { if (Math.abs(a * p.x + b - p.y) < tol) n++; }); if (n > bestN) { bestN = n; best = { a: a, b: b }; } };
    P.forEach(function (p) { tryLine(1, p.y - p.x); });
    var lim = P.length > 300 ? Math.ceil(P.length / 300) : 1;
    for (var i = 0; i < P.length; i += lim) for (var j = i + 1; j < P.length; j += lim) {
      var dx = P[j].x - P[i].x; if (Math.abs(dx) < 20) continue;
      var a = (P[j].y - P[i].y) / dx; if (a > 0.9 && a < 1.1) tryLine(a, P[i].y - a * P[i].x);
    }
    var inl = P.filter(function (p) { return Math.abs(best.a * p.x + best.b - p.y) < tol; });
    var f = inl.length >= 3 ? lsq(inl) : { a: 1, b: inl.reduce(function (s, p) { return s + p.y - p.x; }, 0) / Math.max(1, inl.length) };
    inl = P.filter(function (p) { return Math.abs(f.a * p.x + f.b - p.y) < 0.6; });
    if (inl.length >= 3) f = lsq(inl);
    var rms = Math.sqrt(inl.reduce(function (s, p) { var r = f.a * p.x + f.b - p.y; return s + r * r; }, 0) / Math.max(1, inl.length));
    return { a: f.a, b: f.b, inl: inl, rms: rms, total: P.length };
  }
  function median(a) { if (!a.length) return 0; var s = a.slice().sort(function (x, y) { return x - y; }), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  /* the global fit leaves many pairs off the line when the video was cut differently (ad breaks, another intro, a scene
     removed): the offsets then jump between sections. With the global rate a, the residual offsets y − a·x (sorted by x)
     are split into constant pieces by dynamic programming (cost: robust |r − median| capped at 1.5 s per pair, plus
     `penalty` per extra section, at least `minPairs` pairs per section). The boundary between two sections is put in the
     largest gap between subtitle starts (cueStarts) between their pairs. Returns {sections:[{from, to, a, b, n}], rms,
     n} or null when one section explains the pairs as well. */
  function piecewiseFit(P, cueStarts, opt) {
    opt = opt || {};
    var minP = opt.minPairs || 4, pen = opt.penalty == null ? 4 : opt.penalty, cap = 1.5;
    var g = opt.global || robustFit(P);
    if (!g || P.length < 2 * minP) return null;
    var a = g.a, All = P.slice().sort(function (p, q) { return p.x - q.x; }), S = All;
    if (All.length > 150) { S = []; for (var d = 0; d < 150; d++) S.push(All[Math.floor(d * All.length / 150)]); }
    var n = S.length, r = S.map(function (p) { return p.y - a * p.x; });
    var cost = function (i, j) { var m = median(r.slice(i, j)), c = 0; for (var k = i; k < j; k++) c += Math.min(cap, Math.abs(r[k] - m)); return c; };
    var best = new Array(n + 1).fill(Infinity), from = new Array(n + 1).fill(-1);
    best[0] = 0;
    for (var j = minP; j <= n; j++) for (var i = 0; i <= j - minP; i++) {
      if (best[i] === Infinity) continue;
      var v = best[i] + cost(i, j) + pen;
      if (v < best[j]) { best[j] = v; from[j] = i; }
    }
    if (best[n] === Infinity) return null;
    var segs = [], k = n;
    while (k > 0) { segs.push([from[k], k]); k = from[k]; }
    segs.reverse();
    if (segs.length < 2) return null;
    var starts = (cueStarts || []).slice().sort(function (x, y) { return x - y; });
    var sections = segs.map(function (s) {
      var rr = r.slice(s[0], s[1]), m = median(rr), inl = [];
      for (var q = s[0]; q < s[1]; q++) if (Math.abs(r[q] - m) < 1) inl.push(r[q]);
      var b = inl.length ? inl.reduce(function (x, y) { return x + y; }, 0) / inl.length : m;
      return { a: a, b: b, n: inl.length, x0: S[s[0]].x, x1: S[s[1] - 1].x };
    });
    /* neighbours whose offsets ended up within 0.3 s of each other are one section */
    for (var q = sections.length - 1; q > 0; q--) if (Math.abs(sections[q].b - sections[q - 1].b) < 0.3) {
      var A = sections[q - 1], B = sections[q];
      A.b = (A.b * A.n + B.b * B.n) / Math.max(1, A.n + B.n); A.n += B.n; A.x1 = B.x1; sections.splice(q, 1);
    }
    if (sections.length < 2) return null;
    sections.forEach(function (s, i) {
      if (i === 0) s.from = -Infinity;
      else {
        var lo = sections[i - 1].x1, hi = s.x0, cut = (lo + hi) / 2, bg = -1;
        for (var z = 0; z + 1 < starts.length; z++) {
          if (starts[z] < lo || starts[z + 1] > hi) continue;
          var gp = starts[z + 1] - starts[z];
          if (gp > bg) { bg = gp; cut = (starts[z] + starts[z + 1]) / 2; }
        }
        s.from = cut; sections[i - 1].to = cut;
      }
      if (i === sections.length - 1) s.to = Infinity;
    });
    /* offsets from every pair (not only the sample the split was found on), then the error the way robustFit counts it */
    sections.forEach(function (s) {
      var rs = All.filter(function (p) { return p.x >= s.from && p.x < s.to; }).map(function (p) { return p.y - a * p.x; }), m = median(rs);
      var inl = rs.filter(function (v) { return Math.abs(v - m) < 1; });
      if (inl.length) { s.b = inl.reduce(function (x, y) { return x + y; }, 0) / inl.length; s.n = inl.length; }
    });
    var se = 0, cnt = 0;
    All.forEach(function (p) { var s = sectionAt(sections, p.x), e = s.a * p.x + s.b - p.y; if (Math.abs(e) < 0.6) { se += e * e; cnt++; } });
    return { sections: sections.map(function (s) { return { from: s.from, to: s.to, a: s.a, b: s.b, n: s.n }; }), rms: Math.sqrt(se / Math.max(1, cnt)), n: cnt };
  }
  function sectionAt(sections, t) { for (var i = 0; i < sections.length; i++) if (t < sections[i].to) return sections[i]; return sections[sections.length - 1]; }
  /* should the piecewise fit replace the global one? mode: "on" | "off" | "auto" (auto: the global fit is poor — under
     70 % of pairs on the line or an error over 0.35 s — and the pieces explain clearly more pairs or clearly less error) */
  function preferPiecewise(g, pw, mode) {
    if (!pw || mode === "off" || !g) return false;
    if (mode === "on") return true;
    var poor = g.inl.length < 0.7 * g.total || g.rms > 0.35;
    return poor && (pw.n >= g.inl.length * 1.15 || pw.rms < g.rms * 0.7);
  }

  var ZFC = {
    zfQuiet: zfQuiet, quietList: quietList, quietClear: quietClear,
    pad: pad, srtTime: srtTime, vttTime: vttTime, assTime: assTime, parseTs: parseTs,
    decodeEnt: decodeEnt, cleanTags: cleanTags, vttText: vttText, parseSubs: parseSubs,
    CREDIT_RE: CREDIT_RE, quotaHit: quotaHit, ovlHit: ovlHit, audioRefusal: audioRefusal, netDrop: netDrop,
    b64u: b64u, linkPayload: linkPayload, linkCode: linkCode,
    frameRms: frameRms, vadRegions: vadRegions, quietIndex: quietIndex, packRegions: packRegions, fixedChunks: fixedChunks,
    mapTime: mapTime, mapSeg: mapSeg, splitByFrac: splitByFrac, mergeSeams: mergeSeams, textSim: textSim,
    collapseLoops: collapseLoops, outroKind: outroKind, halluFilter: halluFilter, wordsOutside: wordsOutside, speechIn: speechIn,
    sentences: sentences, distributeText: distributeText, alignTokens: alignTokens, segmentWords: segmentWords, extendEnds: extendEnds,
    fixChatTimes: fixChatTimes, speechUnits: speechUnits, alignChatTimes: alignChatTimes, chatCover: chatCover, mergeRunOn: mergeRunOn, langIso: langIso, langConfident: langConfident, promptTail: promptTail, remapDone: remapDone,
    lsq: lsq, robustFit: robustFit, piecewiseFit: piecewiseFit, sectionAt: sectionAt, preferPiecewise: preferPiecewise
  };
  root.ZFC = ZFC;
  root.zfQuiet = zfQuiet;
  if (typeof module !== "undefined" && module.exports) module.exports = ZFC;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
