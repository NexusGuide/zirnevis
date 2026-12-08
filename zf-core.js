/* zf-core.js — pure, DOM-free building blocks of «زیرنویس», loaded first so every other script can use them.
   The same file runs under Node for the tests in tests/ (module.exports), and in the page as window.ZFC.
   Nothing here touches the page, storage or the network: subtitle timing and parsing, the VTT text escape,
   the "out of quota" / "model busy" classifiers, the bot-link code, and zfQuiet() for errors that are caught on purpose. */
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
    return (status === 400 || status === 415 || status === 422) && /audio|input_audio|unsupported (content|media|modalit)|not supported.*(audio|modalit)|content[ _-]?type|modalit/i.test(String(raw || ""));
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

  var ZFC = {
    zfQuiet: zfQuiet, quietList: quietList, quietClear: quietClear,
    pad: pad, srtTime: srtTime, vttTime: vttTime, assTime: assTime, parseTs: parseTs,
    decodeEnt: decodeEnt, cleanTags: cleanTags, vttText: vttText, parseSubs: parseSubs,
    CREDIT_RE: CREDIT_RE, quotaHit: quotaHit, ovlHit: ovlHit, audioRefusal: audioRefusal, netDrop: netDrop,
    b64u: b64u, linkPayload: linkPayload, linkCode: linkCode
  };
  root.ZFC = ZFC;
  root.zfQuiet = zfQuiet;
  if (typeof module !== "undefined" && module.exports) module.exports = ZFC;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
