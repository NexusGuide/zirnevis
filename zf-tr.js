/* zf-tr.js — pure, DOM-free building blocks of the translation pipeline of «زیرنویس».
   Loaded right after zf-core.js; the same file runs under Node for tests/tr.test.mjs and scripts/eval.mjs (module.exports),
   and in the page as window.ZTR. Nothing here touches the page, storage or the network:
   - reading the model's answer: parseArr (old array protocol), parseIdOut + matchIds (ID protocol [{id, fa}]), repair context
   - request sizing: outBudget (max_tokens), halves (finish_reason=length), cacheKey (per-batch response cache)
   - one rule source: rules(), visLen(), cueMax() — the prompt, the line breaker, the shortener and the checks all count the same way
   - faBreak: the Persian line breaker (keeps the model's \n when it is valid; never starts a line with «را», never ends one on a
     preposition, a conjunction or an ezafe; never longer than the line limit when the words allow it)
   - normalize / faNormalize: the Persian spelling clean-up (one implementation for «یکدست‌سازی» and translation)
   - judgeMatch: the quality judge's scores matched to cues strictly by id
   - glossFor / charsFor / sampleTrim: only what a batch needs goes into its prompt
   - normCharSugs: characters suggested by the terms extractor
   - offline engine helpers: sentGroups, splitByWeights, lockNames, unlockNames (whole words, whole numbers)
   - keepAsIs (a names/brands-only line may come back unchanged), leakLatin (English left in a translation), noTemp /
     tempRefused (models that refuse a temperature)
   - chrF: the score used by scripts/eval.mjs */
(function (root) {
  "use strict";

  function flat(t) { return String(t == null ? "" : t).replace(/\s+/g, " ").trim(); }
  function stripFence(t) { return String(t == null ? "" : t).replace(/```(?:json|JSON)?/g, "").trim(); }

  /* ---------- the old array protocol (still used by audio mode and a few tools) ---------- */
  function parseArr(text) {
    var s = stripFence(text);
    try {
      var whole = JSON.parse(s);
      if (Array.isArray(whole)) return whole;
      if (whole && typeof whole === "object") { for (var k in whole) if (Array.isArray(whole[k])) return whole[k]; }
    } catch (e) { /* fall through to the bracket scan */ }
    var a = s.indexOf("["), b = s.lastIndexOf("]");
    if (a < 0 || b <= a) return null;
    try { var arr = JSON.parse(s.slice(a, b + 1)); return Array.isArray(arr) ? arr : null; } catch (e) { return null; }
  }

  /* ---------- the ID protocol: in [{id,text,dur,max,spk}], out {"t":[{id,fa}]} ---------- */
  /* the request/answer contract, appended to "You translate subtitles into natural, fluent <language>." (the page and scripts/eval.mjs) */
  var ID_PROMPT = " The user message is JSON {previous, lines, fixed, next}. Each item of \"lines\" is {id, text} plus, when known, dur (seconds on screen), max (the most characters its translation may have) and spk (the speaker's label, to choose register and form of address; never put it in the output). Return ONLY a JSON object {\"t\": [{\"id\": <the item's id>, \"fa\": \"<translation>\"}]} with exactly one entry for every item of \"lines\", using the same ids, in order; never skip, merge or invent ids, and never leave fa empty. \"previous\" (the cues just before, already translated), \"fixed\" (cues between the lines that are already translated and stay as they are) and \"next\" (the cues right after) are context only: keep names, register and the sentence flow consistent with them, but never return them. Each context item has id, src and, when translated, fa; ids are in time order, so a gap in the ids of \"lines\" is filled by a \"fixed\" cue.";
  var TEXT_KEYS = ["fa", "tr", "t", "text", "translation", "persian", "target", "out", "value"];
  var ID_KEYS = ["id", "i", "n", "idx", "index", "key"];
  function normId(v) { return v == null ? "" : String(v).trim().replace(/^#/, ""); }
  function pick(o, keys) { for (var i = 0; i < keys.length; i++) if (o[keys[i]] != null && typeof o[keys[i]] !== "object") return o[keys[i]]; return undefined; }
  function tryJson(s) { try { return { ok: true, v: JSON.parse(s) }; } catch (e) { return { ok: false }; } }
  /* the outermost {...} or [...] that parses, whichever starts first */
  function scanJson(s) {
    var r = tryJson(s); if (r.ok) return r.v;
    var cands = [];
    var a1 = s.indexOf("{"), b1 = s.lastIndexOf("}"), a2 = s.indexOf("["), b2 = s.lastIndexOf("]");
    if (a1 >= 0 && b1 > a1) cands.push([a1, s.slice(a1, b1 + 1)]);
    if (a2 >= 0 && b2 > a2) cands.push([a2, s.slice(a2, b2 + 1)]);
    cands.sort(function (x, y) { return x[0] - y[0]; });
    for (var i = 0; i < cands.length; i++) { r = tryJson(cands[i][1]); if (r.ok) return r.v; }
    return undefined;
  }
  /* → [{id: "12" | null, fa: "..."}] or null when nothing readable came back */
  function parseIdOut(text) {
    var v = scanJson(stripFence(text));
    if (v == null) return null;
    var list = null;
    if (Array.isArray(v)) list = v;
    else if (typeof v === "object") {
      var arrKey = ["t", "lines", "items", "translations", "result", "results", "data", "output", "cues"].filter(function (k) { return Array.isArray(v[k]); })[0];
      if (arrKey) list = v[arrKey];
      else {
        for (var k0 in v) if (Array.isArray(v[k0])) { list = v[k0]; break; }
        if (!list) {
          /* {"12": "...", "13": "..."} */
          var ks = Object.keys(v);
          if (ks.length && ks.every(function (k) { return /^#?\d+$/.test(k) && typeof v[k] === "string"; })) list = ks.map(function (k) { return { id: k, fa: v[k] }; });
          else if (pick(v, TEXT_KEYS) != null) list = [v];
        }
      }
    }
    if (!list) return null;
    var out = [];
    list.forEach(function (x) {
      if (x == null) return;
      if (typeof x === "string" || typeof x === "number") { out.push({ id: null, fa: String(x) }); return; }
      if (Array.isArray(x) && x.length === 2) { out.push({ id: normId(x[0]), fa: String(x[1] == null ? "" : x[1]) }); return; }
      if (typeof x !== "object") return;
      var id = pick(x, ID_KEYS), t = pick(x, TEXT_KEYS);
      out.push({ id: id == null ? null : normId(id), fa: t == null ? "" : String(t) });
    });
    return out;
  }
  /* which of the wanted ids came back with a non-empty text; the rest are missing. A plain string array of exactly the
     right length is read by position (a model that ignored the ids but kept the order). */
  function matchIds(list, ids) {
    var want = {}, got = {}, missing = [];
    ids.forEach(function (id) { want[normId(id)] = id; });
    list = list || [];
    var withId = list.filter(function (x) { return x.id != null && x.id !== ""; });
    if (!withId.length && list.length === ids.length) {
      list.forEach(function (x, j) { var t = String(x.fa || "").trim(); if (t) got[ids[j]] = t; });
    } else {
      list.forEach(function (x) {
        if (x.id == null) return;
        var k = normId(x.id); if (!(k in want)) return;
        var id = want[k], t = String(x.fa || "").trim();
        if (t && !(id in got)) got[id] = t;
      });
    }
    ids.forEach(function (id) { if (!(id in got)) missing.push(id); });
    return { got: got, missing: missing };
  }
  /* which other cues go with a batch as context: `prev` before the first id, `next` after the last, and the cues in between
     that are not in the batch (all of them, or only those within `near` of a batch id when re-asking a few missing lines) */
  function ctxIds(ids, n, opt) {
    opt = opt || {};
    var P = opt.prev == null ? 6 : opt.prev, N = opt.next == null ? 3 : opt.next, near = opt.near;
    var s = ids.slice().sort(function (a, b) { return a - b; }), inB = {}, mid = [], prev = [], next = [];
    if (!s.length) return { prev: prev, mid: mid, next: next };
    s.forEach(function (i) { inB[i] = 1; });
    var lo = s[0], hi = s[s.length - 1];
    for (var i = lo - 1; i >= 0 && prev.length < P; i--) if (!inB[i]) prev.unshift(i);
    for (var j = hi + 1; j < n && next.length < N; j++) if (!inB[j]) next.push(j);
    for (var k = lo + 1; k < hi; k++) {
      if (inB[k]) continue;
      if (near == null) { mid.push(k); continue; }
      for (var q = 0; q < s.length; q++) if (Math.abs(s[q] - k) <= near) { mid.push(k); break; }
    }
    return { prev: prev, mid: mid, next: next };
  }
  function halves(a) { var m = Math.ceil(a.length / 2); return [a.slice(0, m), a.slice(m)]; }
  /* a max_tokens that fits the answer (Persian runs ~1.3x the source in characters, ~2.2 characters per token) with room to spare */
  function outBudget(items, factor) {
    var ch = 0; (items || []).forEach(function (x) { ch += String((x && (x.text || x.src)) || x || "").length; });
    var est = Math.ceil(ch * 1.35 / 2.2) + (items || []).length * 16 + 48;
    return Math.max(512, Math.min(32000, Math.ceil(est * 1.8 * (factor || 1))));
  }
  function finishLen(f) { return /^(length|max_tokens|max_output_tokens|MAX_TOKENS)$/i.test(String(f || "")); }

  /* ---------- per-batch response cache key ---------- */
  function stable(v) {
    if (v === null || typeof v !== "object") return JSON.stringify(v === undefined ? null : v);
    if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
    return "{" + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ":" + stable(v[k]); }).join(",") + "}";
  }
  /* two independent 32-bit FNV-1a passes → 16 hex characters */
  function cacheKey(v) {
    var s = typeof v === "string" ? v : stable(v), h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 ^= c; h1 = Math.imul(h1, 0x01000193);
      h2 ^= c + i; h2 = Math.imul(h2, 0x5bd1e995); h2 ^= h2 >>> 15;
    }
    return ("0000000" + (h1 >>> 0).toString(16)).slice(-8) + ("0000000" + (h2 >>> 0).toString(16)).slice(-8);
  }

  /* ---------- one rule source ---------- */
  /* `rs` = the reading-speed card (cpsFa/cpsEn), `lr` = the line rules (cps); the card wins when it is on */
  function rules(rs, lr) {
    lr = lr || {};
    var on = !!(rs && rs.on), b = on ? rs : lr, cpsLr = +lr.cps || 17;
    var R = {
      on: on, cpl: Math.max(1, Math.round(+b.cpl || 42)), lines: Math.max(1, Math.round(+b.lines || 2)),
      cpsFa: +(on ? rs.cpsFa : cpsLr) || 17, cpsEn: +(on ? rs.cpsEn : cpsLr) || 17,
      minDur: +b.minDur || 0.8, maxDur: +b.maxDur || 7, gap: b.gap != null ? +b.gap : 0.08, spaces: on ? rs.spaces !== false : true
    };
    return R;
  }
  /* characters a reader sees: ZWNJ/ZWJ, direction marks and Arabic diacritics take no room */
  var INVIS = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u064b-\u065f\u0670]/g;
  function visLen(t, spaces) { var s = String(t == null ? "" : t).replace(INVIS, ""); if (spaces === false) s = s.replace(/\s/g, ""); return s.length; }
  function cpsOf(R, rtl) { return rtl ? R.cpsFa : R.cpsEn; }
  /* the most characters a cue of `dur` seconds may hold: the line limit and the reading speed, whichever is lower */
  function cueMax(dur, R, rtl) {
    var byLines = R.cpl * R.lines, d = Math.max(0, +dur || 0);
    if (!(d > 0)) return byLines;
    return Math.max(8, Math.min(byLines, Math.floor(cpsOf(R, rtl) * Math.min(d, R.maxDur || d))));
  }

  /* ---------- the Persian line breaker ---------- */
  var PREP = { "به": 1, "از": 1, "با": 1, "در": 1, "برای": 1, "تا": 1, "بی": 1, "بر": 1, "جز": 1, "مثل": 1, "مثلِ": 1, "روی": 1, "زیر": 1, "توی": 1, "پیش": 1, "بدون": 1, "درباره": 1, "دربارهٔ": 1, "دربارهٔی": 1, "سر": 0, "این": 1, "اون": 1, "آن": 1, "یه": 1, "یک": 1, "هر": 1, "همه": 0, "چند": 1 };
  var CONJ = { "و": 1, "که": 1, "یا": 1, "اما": 1, "ولی": 1, "چون": 1, "اگه": 1, "اگر": 1, "تا": 1 };
  var EN_STICK = { a: 1, an: 1, the: 1, to: 1, of: 1, in: 1, on: 1, at: 1, for: 1, with: 1, and: 1, or: 1, but: 1, my: 1, your: 1, his: 1, her: 1, our: 1, their: 1, its: 1, this: 1, that: 1, mr: 1, mrs: 1, ms: 1, dr: 1 };
  /* what it costs to end a line after `a` and start the next with `b` (≥ 1000 = never) */
  function breakCost(a, b) {
    var c = 0, al = a.toLowerCase().replace(/[.,!?;:'"]+$/, "");
    if (b === "را" || /^را[.،,!?؟…]*$/.test(b)) return 1000;            /* «را» belongs to the word before it */
    if (/^(ن?می|ب|ن)$/.test(a)) return 1000;                               /* a verb prefix written apart */
    if (/^[.،,!?؟…:;؛)»\]]/.test(b)) return 1000;                          /* punctuation never starts a line */
    if (/[([«]$/.test(a)) return 1000;
    if (/[.!?؟…]["»)\]]?$/.test(a)) c -= 30;
    else if (/[،,;؛:]["»)\]]?$/.test(a)) c -= 18;
    else if (/[-–—]$/.test(a)) c -= 8;
    if (PREP[a]) c += 60;
    if (CONJ[a]) c += 45;                                                   /* a line should not end on «و»، «که»… */
    if (/[\u0650\u0654]$/.test(a) || /\u200cی$/.test(a) || /ۀ$/.test(a)) c += 50; /* an ezafe: the next word belongs to this one */
    if (b === "و" || b === "که") c += 12;                                   /* nor start on them when a better point exists */
    if (EN_STICK[al]) c += 40;
    if (/^\d+$/.test(a) && /^[^\d]/.test(b)) c += 10;
    if (/^[«(]/.test(b)) c -= 4;
    return c;
  }
  function lineOk(parts, cpl) { return parts.every(function (p) { return visLen(p) <= cpl; }); }
  function breaksOk(parts) {
    for (var i = 1; i < parts.length; i++) {
      var a = parts[i - 1].split(" "), b = parts[i].split(" ");
      if (breakCost(a[a.length - 1], b[0]) >= 40) return false;
    }
    return true;
  }
  function twoLine(words, cpl) {
    var best = -1, bestScore = Infinity, total = visLen(words.join(" "));
    for (var k = 1; k < words.length; k++) {
      var a = visLen(words.slice(0, k).join(" ")), b = total - a - 1;
      if (a > cpl || b > cpl) continue;
      var bc = breakCost(words[k - 1], words[k]); if (bc >= 1000) continue;
      /* balanced lines, a slightly shorter top line, and a good break point */
      var score = Math.abs(a - b) + (a > b ? 2 : 0) + bc;
      if (score < bestScore) { bestScore = score; best = k; }
    }
    return best;
  }
  /* fewest lines first, then the cheapest breaks and the least ragged lines */
  function manyLines(words, cpl) {
    var n = words.length, dp = [{ lines: 0, cost: 0, from: -1 }];
    for (var i = 1; i <= n; i++) {
      var best = null;
      for (var j = i - 1; j >= 0; j--) {
        var len = visLen(words.slice(j, i).join(" "));
        if (len > cpl && i - j > 1) break;
        var p = dp[j]; if (!p) continue;
        var bc = j > 0 ? breakCost(words[j - 1], words[j]) : 0;
        var cand = { lines: p.lines + 1, cost: p.cost + Math.min(bc, 500) + (i < n ? Math.pow(Math.max(0, cpl - len), 2) / cpl : 0), from: j };
        if (!best || cand.lines < best.lines || (cand.lines === best.lines && cand.cost < best.cost)) best = cand;
      }
      dp[i] = best;
    }
    var out = [], at = n;
    while (at > 0) { var d = dp[at]; out.unshift(words.slice(d.from, at).join(" ")); at = d.from; }
    return out;
  }
  /* opt.keep (default true): a break the text already has (the model's \n, or the user's) stays when every line fits,
     there are not too many lines and no break lands on a bad point */
  function faBreak(text, R, opt) {
    opt = opt || {};
    var keep = opt.keep !== false, cpl = R.cpl, L = R.lines;
    var parts = String(text == null ? "" : text).replace(/\r/g, "").replace(/\\N|\\n/g, "\n").split("\n").map(flat).filter(Boolean);
    if (!parts.length) return "";
    var dlg = parts.length > 1 && parts.every(function (p) { return /^[-–—]\s?/.test(p); });
    if (keep && parts.length > 1 && parts.length <= L && lineOk(parts, cpl) && (dlg || breaksOk(parts))) return parts.join("\n");
    var t = parts.join(" ");
    if (visLen(t) <= cpl) return t;
    var words = t.split(" ");
    if (L >= 2 && visLen(t) <= cpl * 2 + 1) {
      var k = twoLine(words, cpl);
      if (k > 0) return words.slice(0, k).join(" ") + "\n" + words.slice(k).join(" ");
    }
    return manyLines(words, cpl).join("\n");
  }

  /* ---------- Persian normalisation ----------
     normalize(): the one normalizer of the app, used by «یکدست‌سازی» (zf-fa.js, ZFA.normalize) and by the translation path
     of the page and the bot (faNormalize below). ":" gets a space only before a Persian letter («سلام: خوبی») so times
     («۱۰:۳۰») and ratios stay as they are. It has no «بی»/«هم» joining rule (that was only in the old translation-side copy). */
  var ZW = "\u200c", L = "[\\u0621-\\u063A\\u0641-\\u064A\\u0671-\\u06D3]", FA_D = "۰۱۲۳۴۵۶۷۸۹";
  var hasFa = new RegExp(L);
  var RE = {
    mi: new RegExp("(^|[\\s«(\\[\"'])(ن?می) +(?=" + L + "{2})", "g"),
    suf: new RegExp("(" + L + ") +(هایشان|هایتان|هایمان|هایی|هایم|هایت|هایش|های|ها|ترین|تری|تر)(?=$|[^\\u0621-\\u06D3\\u200c])", "g"),
    /* «خسته ام» → «خسته‌ام»; only words of 3+ letters, so «که ای کاش»، «چه ای» stay */
    heh: new RegExp("(^|[^\\u0621-\\u06D3\\u200c])((?:" + L + "|\\u200c)*" + L + L + "ه) +(ایی|ای|ام|ات|اش|اید|ایم|اند)(?=$|[^\\u0621-\\u06D3\\u200c])", "g"),
    commaFa: new RegExp("(" + L + "[\\s\\u200c]*|[«»)!]\\s*),", "g")
  };

  /* tags (<i>, {\an8}), URLs (http://, https://, www.) and e-mail addresses are left alone: a "?" or "," inside a link is not
     Persian punctuation. A URL ends before a closing mark or Persian punctuation that follows it. */
  var KEEP_RE = /(<[^>]*>|\{\\[^}]*\}|(?:https?:\/\/|www\.)[^\s<>{}«»"]*[^\s<>{}«»".,!?;:)\]،؛؟…]|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/;
  /* o: { arabic, zwnj, punct, digits: "keep"|"fa"|"en" } — tags (<i>, {\an8}) and links are left alone */
  function normalize(text, o) {
    o = o || { arabic: true, zwnj: true, punct: true, digits: "keep" };
    return String(text == null ? "" : text).split("\n").map(function (line) {
      var parts = line.split(KEEP_RE);
      for (var i = 0; i < parts.length; i += 2) parts[i] = normPlain(parts[i], o, line);
      var out = parts.join("");
      return out.replace(/ {2,}/g, " ").trim();
    }).join("\n");
  }
  function normPlain(l, o, whole) {
    if (!l) return l;
    var fa = hasFa.test(whole);
    if (o.arabic) {
      l = l.replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/ـ/g, "").replace(/[٠-٩]/g, function (d) { return FA_D[d.charCodeAt(0) - 0x660]; });
      l = l.replace(/[\u064B-\u065F](?=[\u064B-\u065F])/g, "");
    }
    if (o.digits === "fa") l = l.replace(/[0-9]+/g, function (m, at, str) { return /[A-Za-z_]/.test(str.charAt(at - 1) || "") || /[A-Za-z_]/.test(str.charAt(at + m.length) || "") ? m : m.replace(/\d/g, function (d) { return FA_D[d]; }); });
    else if (o.digits === "en") l = l.replace(/[۰-۹٠-٩]/g, function (c) { var n = c.charCodeAt(0); return String(n >= 0x6F0 ? n - 0x6F0 : n - 0x660); });
    /* spaces and stray half-spaces: always */
    l = l.replace(/[\t\u00a0\u2000-\u200a\u202f]/g, " ").replace(/\u200c{2,}/g, ZW).replace(/ *\u200c +| +\u200c */g, " ");
    l = l.replace(/(^|[\s«(\[])\u200c+/g, "$1").replace(/\u200c+($|[\s»)\].,!?؟،؛:…])/g, "$1");
    if (!fa) return l.replace(/ {2,}/g, " ");
    if (o.zwnj) {
      l = l.replace(RE.mi, "$1$2" + ZW);
      l = l.replace(RE.suf, "$1" + ZW + "$2");
      l = l.replace(RE.heh, "$1$2" + ZW + "$3");
    }
    if (o.punct) {
      l = l.replace(/(\d),(?=\d)/g, "$1\u0001");
      l = l.replace(/,/g, "،").replace(/;/g, "؛").replace(/\?/g, "؟").replace(/\u0001/g, ",");
      l = l.replace(/\.{3,}|…+/g, "…");
      l = l.replace(/[“”„]/g, "\"").replace(/"([^"\n]+)"/g, "«$1»");
      l = l.replace(/«\s+/g, "«").replace(/\s+»/g, "»").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
      /* no space before a mark, one after it (not inside numbers, not before another mark) */
      l = l.replace(/\s+([،؛؟!:»)\]])/g, "$1").replace(/(\S)\s+\.(?=\s|$)/g, "$1.");
      l = l.replace(new RegExp("(" + L + ")\\s+…", "g"), "$1…");
      l = l.replace(/([،؛؟!])(?=[^\s\d،؛؟!.»)\]…"'])/g, "$1 ");
      l = l.replace(new RegExp(":(?=" + L + ")", "g"), ": ");
      l = l.replace(new RegExp("\\.(?=" + L + ")", "g"), ". ");
      l = l.replace(new RegExp("(" + L + ")…(?=" + L + ")", "g"), "$1… ");
      l = l.replace(new RegExp("(" + L + "|[0-9۰-۹])([«(])", "g"), "$1 $2");
      l = l.replace(new RegExp("([»)])(?=" + L + ")", "g"), "$1 ");
    }
    return l.replace(/ {2,}/g, " ");
  }

  /* the translation path's finishing clean-up: direction marks out, then normalize() with the target's options.
     opt: { lang: "fa" (default) | "ku" | "ar" | "ps" | …, taMarbuta: bool } */
  function faNormalize(t, opt) {
    if (!t) return t;
    opt = opt || {};
    var lang = opt.lang || "fa", fa = lang === "fa";
    var x = String(t).replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "");   /* direction marks go; «خروجی» adds RLM back when asked */
    if (opt.taMarbuta && (fa || lang === "ku")) x = x.replace(/ة/g, "ه");
    if (fa) {
      x = x.replace(/ۀ/g, "هٔ").replace(/([0-9۰-۹٠-٩]) ?%/g, "$1٪");
      return normalize(x, { arabic: true, zwnj: true, punct: true, digits: "keep" });
    }
    /* other right-to-left targets: their own letters and digits stay; Kurdish takes the Persian ی and ک */
    if (lang === "ku") x = x.replace(/ي/g, "ی").replace(/ك/g, "ک");
    return normalize(x, { arabic: false, zwnj: false, punct: true, digits: "keep" });
  }

  /* ---------- only what a batch needs ---------- */
  function esc(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
  /* the letters and digits of scripts that put spaces between words (Latin, Greek, Cyrillic, Arabic/Persian, Hebrew…), plus
     ZWNJ/ZWJ: inside a Persian word ZWNJ joins (علی‌رضا، علی‌ها are other words than «علی»), so it is never a boundary.
     Han, kana and Thai are not in it: those scripts write words without spaces, so a name there matches as a substring. */
  var WCH = "A-Za-z0-9_\\u00C0-\\u024F\\u0370-\\u03FF\\u0400-\\u04FF\\u0590-\\u05FF\\u0610-\\u061A\\u0620-\\u0669\\u066E-\\u06D3\\u06D5-\\u06FF\\u0750-\\u077F\\u08A0-\\u08FF\\uFB50-\\uFDFF\\uFE70-\\uFEFC\\u200C\\u200D";
  /* a name or glossary term as a whole word: case-sensitive when it has a capital letter (a proper noun: «Rose» is not the
     verb "rose"), case-insensitive when it is all lower-case; Latin names also match with a plural/possessive tail when `tail` */
  function wordRe(name, flags, tail) {
    name = String(name || "").trim();
    var ci = !/[A-Z\u00C0-\u00DE\u0391-\u03A9\u0400-\u042F]/.test(name) && /[a-z\u00DF-\u00FF\u03B1-\u03C9\u0430-\u044F]/.test(name);
    var t = tail && /[A-Za-z]$/.test(name) ? "|s(?![" + WCH + "])|['’]s(?![" + WCH + "])" : "";
    return new RegExp("(^|[^" + WCH + "])" + esc(name) + "(?=$|[^" + WCH + "]" + t + ")", (flags || "") + (ci ? "i" : ""));
  }
  /* does `name` occur in `text` as a whole word? */
  function mentions(text, name) {
    name = String(name || "").trim(); if (!name) return false;
    return wordRe(name, "", true).test(String(text || ""));
  }
  /* "term = translation # note" → {term, tr}; a line without a translation (an import with an empty column) is not an instruction */
  function glossSplit(l) {
    l = String(l == null ? "" : l); var h = l.indexOf(" # "); if (h >= 0) l = l.slice(0, h);
    var k = l.indexOf("="); return k < 1 ? { term: l.trim(), tr: "" } : { term: l.slice(0, k).trim(), tr: l.slice(k + 1).trim() };
  }
  /* the glossary lines that can go into a prompt: a term and a translation */
  function glossUsable(lines) { return (lines || []).filter(function (l) { var o = glossSplit(l); return !!(o.term && o.tr); }); }
  /* glossary lines ("source = target") whose source occurs in the batch */
  function glossFor(lines, texts) {
    var all = (texts || []).join("\n");
    return glossUsable(lines).filter(function (l) { return mentions(all, glossSplit(l).term); });
  }
  /* character ids the batch needs: a speaker label that names them, or their name/alias in the text; a two-person rule
     brings both people along */
  function charsFor(chars, pairs, texts, spk) {
    var used = {}, all = (texts || []).join("\n"), labels = (spk || []).filter(Boolean).map(function (x) { return String(x).toLowerCase(); });
    (chars || []).forEach(function (c) {
      if (!c || !c.name) return;
      var names = [c.name].concat(c.al || []);
      if (names.some(function (n) { return labels.indexOf(String(n).toLowerCase()) >= 0 || mentions(all, n); })) used[c.id] = 1;
    });
    (pairs || []).forEach(function (r) { if (r && (used[r.a] || used[r.b])) { used[r.a] = 1; used[r.b] = 1; } });
    return used;
  }
  /* a style sample cut to `max` characters, lines spread over the whole sample */
  function sampleTrim(text, max) {
    var s = String(text || "").trim(); if (s.length <= max) return s;
    var L = s.split("\n").filter(Boolean), avg = s.length / Math.max(1, L.length), want = Math.max(1, Math.floor(max / (avg + 1))), out = [], len = 0;
    var step = L.length / want;
    for (var i = 0; i < want; i++) { var l = L[Math.floor(i * step)]; if (len + l.length + 1 > max) break; out.push(l); len += l.length + 1; }
    return out.join("\n");
  }

  /* ---------- characters suggested by the terms extractor ---------- */
  var G_M = /^(m|male|man|boy|مرد|پسر|آقا)$/i, G_F = /^(f|female|woman|girl|زن|دختر|خانم)$/i;
  function regOf(v) { v = String(v || "").toLowerCase().trim(); return /^(to|tu|informal|تو|خودمانی)$/.test(v) ? "to" : /^(shoma|formal|polite|شما|رسمی)$/.test(v) ? "shoma" : /^(mixed|both|ترکیبی)$/.test(v) ? "mixed" : ""; }
  /* → [{source, name, g, reg, to:[{who, reg}]}], without people the series already has (by name or alias) */
  function normCharSugs(arr, existing) {
    var have = {};
    (existing || []).forEach(function (c) { [c.name].concat(c.al || []).forEach(function (n) { if (n) have[String(n).toLowerCase().trim()] = 1; }); });
    var seen = {}, out = [];
    (Array.isArray(arr) ? arr : []).forEach(function (x) {
      if (!x || typeof x !== "object") return;
      var src = flat(x.source || x.name_source || x.original || x.en || x.name || ""), name = flat(x.target || x.persian || x.fa || x.name_fa || x.name || src);
      if (!src || src.length > 60 || name.length > 60) return;
      var k = src.toLowerCase();
      if (seen[k] || have[k] || have[name.toLowerCase()]) return;
      seen[k] = 1;
      var g = String(x.gender || x.g || "").trim(), to = [];
      (Array.isArray(x.address || x.addresses || x.relations || x.to) ? (x.address || x.addresses || x.relations || x.to) : []).forEach(function (r) {
        if (!r || typeof r !== "object") return;
        var who = flat(r.to || r.who || r.name || r.listener || ""), rg = regOf(r.reg || r.register || r.form || r.uses);
        if (who && (rg === "to" || rg === "shoma")) to.push({ who: who, reg: rg });
      });
      out.push({ source: src, name: name, g: G_M.test(g) ? "m" : G_F.test(g) ? "f" : "", reg: regOf(x.reg || x.register || x.address_default || x.default_register), to: to.slice(0, 6) });
    });
    return out.slice(0, 20);
  }

  /* ---------- offline engine helpers ---------- */
  var TERM = /[.!?؟…♪"»)\]]\s*$/;
  /* cues that make one sentence together: [[0], [1, 2], [3]] (at most `max` cues and `maxCh` characters per group) */
  function sentGroups(texts, max, maxCh) {
    max = max || 3; maxCh = maxCh || 260;
    var out = [], cur = null, len = 0;
    for (var i = 0; i < texts.length; i++) {
      var t = flat(texts[i]);
      if (cur) {
        var prev = flat(texts[cur[cur.length - 1]]);
        var cont = t && prev && !TERM.test(prev) && (/^[a-z]/.test(t) || /^(\.\.\.|…)/.test(t) || /(,|،|;|-|–|—|\.\.\.|…)$/.test(prev));
        if (cont && cur.length < max && len + t.length + 1 <= maxCh) { cur.push(i); len += t.length + 1; continue; }
        out.push(cur); cur = null;
      }
      cur = [i]; len = t.length;
    }
    if (cur) out.push(cur);
    return out;
  }
  /* cut a translated sentence back into pieces sized like the source cues, at word boundaries, preferring punctuation */
  function splitByWeights(text, weights) {
    var k = weights.length, t = flat(text);
    if (k <= 1) return [t];
    var words = t ? t.split(" ") : [];
    if (words.length < k) { var o = words.slice(); while (o.length < k) o.push(""); return o; }
    var tot = 0; weights.forEach(function (w) { tot += Math.max(1, w); });
    var out = [], from = 0, acc = 0, full = t.length;
    for (var p = 0; p < k - 1; p++) {
      acc += Math.max(1, weights[p]);
      var target = full * acc / tot, best = -1, bs = Infinity, pos = 0;
      for (var j = 0; j < words.length; j++) {
        pos += words[j].length + (j ? 1 : 0);
        if (j < from || j > words.length - (k - p)) continue;
        var s = Math.abs(pos - target) / full - (/[.!?؟…،,؛;:]$/.test(words[j]) ? 0.06 : 0) + (breakCost(words[j], words[j + 1] || "") >= 1000 ? 1 : 0);
        if (s < bs) { bs = s; best = j; }
      }
      out.push(words.slice(from, best + 1).join(" ")); from = best + 1;
    }
    out.push(words.slice(from).join(" "));
    return out;
  }
  /* names → numeric placeholders the MT model copies through (9001, 9002…), restored with the glossary's spelling.
     Names match whole words only (wordRe: «علی» never inside «علیرضا»), and a placeholder is a number the text does not
     already contain. A private-use character would never collide, but the offline MT tokenizers drop unknown characters, so
     digits stay; unlockNames restores a code only as a whole number (90012 is not 9001 + 2), and the code never sits right
     next to a digit because a name next to a digit is not a whole word. */
  function lockNames(text, gloss) {
    var t = String(text || ""), map = [], code = 9001;
    (gloss || []).slice().sort(function (a, b) { return String(b.a).length - String(a.a).length; }).forEach(function (g) {
      if (!g || !g.a || !g.b || !String(g.a).trim()) return;
      while (t.indexOf(String(code)) >= 0) code++;
      var hit = false;
      t = t.replace(wordRe(g.a, "g", false), function (m, pre) { hit = true; return pre + code; });
      if (hit) { map.push({ code: String(code), b: g.b }); code++; }
    });
    return { text: t, map: map };
  }
  function digitsLatin(s) { return String(s).replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x6F0); }).replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x660); }); }
  function unlockNames(text, map) {
    var t = String(text || "");
    if (!map || !map.length) return t;
    /* a whole number only: a run of exactly four digits (Latin, Persian or Arabic) with no digit on either side */
    return t.replace(/(^|[^0-9۰-۹٠-٩])([0-9۰-۹٠-٩]{4})(?![0-9۰-۹٠-٩])/g, function (m, pre, d) { var L = digitsLatin(d); for (var i = 0; i < map.length; i++) if (map[i].code === L) return pre + map[i].b; return m; });
  }

  /* ---------- lines that stay as they are ----------
     a line that is only names, brands, numbers and punctuation («Netflix», «NASA!», «iPhone 15», «R2-D2») is correct when the
     model returns it unchanged (the prompt says to keep Latin brands): every Latin word has a capital letter or a digit, it is
     not a common word that starts a sentence, and there are at most four of them */
  var COMMON = {};
  ("hello hi hey yes yeah yep no nope ok okay oh ah wow what why who where when how which wait stop come go help sorry please thanks thank " +
   "well right good fine great really look listen run hurry now later here there this that these those it its i i'm im you we they he she " +
   "me my your our his her their mom dad mommy daddy sir madam ma'am bye goodbye goodnight morning night welcome cheers enough again never " +
   "always maybe sure exactly seriously damn shit fuck god jesus hell what's whats don't dont can't cant let's lets is are was am be do did " +
   "not and or but so if then the a an of to in on at for with from by up down out off over all everyone everybody nothing something " +
   "anyone someone guys man dude bro sis honey baby darling love dear friend boss captain doctor doc mister miss mrs mr ms dr").split(" ").forEach(function (w) { if (w) COMMON[w] = 1; });
  function keepAsIs(src) {
    var t = flat(String(src || "").replace(/<[^>]*>|\{\\[^}]*\}|\[[^\]]*\]|\([^)]*\)/g, " "));
    if (!t || /[^\x00-\x7F\u00A0-\u024F\u2010-\u2027\u266A\u266B]/.test(t)) return false;   /* only Latin text, digits and punctuation */
    var words = t.match(/[A-Za-z0-9\u00C0-\u024F][A-Za-z0-9\u00C0-\u024F'’.&+-]*/g) || [];
    if (!words.length) return true;
    if (words.length > 4) return false;
    return words.every(function (w) {
      var b = w.replace(/[.'’-]+$/, "");
      if (COMMON[b.toLowerCase()] && !/^[A-Z0-9]{2,}$/.test(b)) return false;   /* "Hello", "Wait" — but "OK" spelled as an acronym too */
      if (COMMON[b.toLowerCase()] && /^(OK|NO|HI|GO|IT|US|ME)$/.test(b)) return false;
      return /[A-Z0-9\u00C0-\u00DE]/.test(b);
    });
  }
  /* the model's answer equals the source (no target-script letter in it) */
  function echoOf(t, src) { return flat(t) === flat(src); }

  /* ---------- English left in a right-to-left translation ----------
     a lowercase Latin word of 3+ letters inside a Persian line is almost always an untranslated word (names and brands are
     capitalised; sound tags, URLs and e-mail addresses are skipped). Tone «آموزشی» (edu) asks for the English term in
     parentheses after the Persian one («نورون (neuron)»), so a short Latin parenthesis is not a leak there. */
  function leakLatin(t, tone) {
    t = String(t || "").replace(/https?:\/\/\S+|www\.\S+|\S+@\S+|\[[^\]]*\]/g, "");
    if (tone === "edu") t = t.replace(/\(\s*[A-Za-z][A-Za-z0-9 .,'’\/-]{0,48}\)/g, "");
    return /[\u0600-\u06FF]/.test(t) && /(^|[^A-Za-z])[a-z]{3,}(?![A-Za-z])/.test(t);
  }

  /* ---------- temperature ----------
     OpenAI reasoning models (o1/o3/o4…, gpt-5 except the chat ids) accept only the default temperature and answer 400 to any
     other value, so it is left out for them; a 400 naming temperature (or an unsupported parameter) on any other model is
     retried once without it and remembered for that model. */
  function noTemp(model) { var m = String(model || "").toLowerCase().replace(/^.*\//, ""); return /^o\d/.test(m) || (/^gpt-5/.test(m) && !/chat/.test(m)); }
  function tempRefused(status, raw) {
    if (status !== 400 && status !== 422) return false;
    raw = String(raw || "");
    return /temperature/i.test(raw) || (/unsupported[_ ](parameter|value)/i.test(raw) && !/response_format|max_(completion_|output_)?tokens|reasoning|thinking|effort/i.test(raw));
  }

  /* ---------- chrF (character n-gram F-score, n = 1..6, β = 2), 0..100 ---------- */
  function ngrams(s, n) { var m = {}; for (var i = 0; i + n <= s.length; i++) { var g = s.substr(i, n); m[g] = (m[g] || 0) + 1; } return m; }
  function chrF(hyp, ref, N, beta) {
    N = N || 6; beta = beta || 2;
    var h = flat(hyp).replace(INVIS, "").replace(/\s/g, ""), r = flat(ref).replace(INVIS, "").replace(/\s/g, "");
    if (!h.length && !r.length) return 100;
    var P = 0, R = 0, k = 0;
    for (var n = 1; n <= N; n++) {
      var a = ngrams(h, n), b = ngrams(r, n), ta = 0, tb = 0, m = 0;
      Object.keys(a).forEach(function (g) { ta += a[g]; if (b[g]) m += Math.min(a[g], b[g]); });
      Object.keys(b).forEach(function (g) { tb += b[g]; });
      if (!ta && !tb) continue;
      P += ta ? m / ta : 0; R += tb ? m / tb : 0; k++;
    }
    if (!k) return 0;
    P /= k; R /= k;
    if (!P && !R) return 0;
    var b2 = beta * beta;
    return 100 * (1 + b2) * P * R / (b2 * P + R);
  }

  /* ---------- the quality judge («بازبینی کیفیت»): scores matched to cues strictly by id ----------
     arr: the judge's parsed JSON array; ids: the batch's cue ids. An entry counts only with an id of this batch and a
     whole score 1-5; an entry without an id is never mapped by its position (a skipped line would shift every score to
     the wrong cue), and an id given twice is dropped. ok: every cue scored exactly once and nothing else in the answer.
     → { ok, got: {id: {sc, why}}, missing: [ids], bad: entries without a usable id or score, dup: [ids] } */
  function judgeMatch(arr, ids) {
    var want = {}, got = {}, seen = {}, dup = [], bad = 0;
    (ids || []).forEach(function (i) { want[String(i)] = i; });
    if (!Array.isArray(arr)) return { ok: false, got: {}, missing: (ids || []).slice(), bad: 0, dup: [] };
    arr.forEach(function (x) {
      if (!x || typeof x !== "object" || x.id == null || String(x.id).trim() === "") { bad++; return; }
      var k = normId(x.id);
      if (!(k in want)) { bad++; return; }
      var raw = x.score != null ? x.score : x.s, sc = Number(raw);
      if (raw == null || raw === "" || !isFinite(sc) || Math.round(sc) !== sc || sc < 1 || sc > 5) { bad++; return; }
      if (seen[k]) { if (dup.indexOf(want[k]) < 0) dup.push(want[k]); delete got[k]; return; }
      seen[k] = 1;
      var why = x.issue != null ? x.issue : x.why != null ? x.why : x.reason;
      got[k] = { sc: sc, why: flat(typeof why === "string" ? why : why == null ? "" : String(why)) };
    });
    var out = {}, missing = [];
    (ids || []).forEach(function (i) { var k = String(i); if (got[k]) out[i] = got[k]; else missing.push(i); });
    return { ok: !bad && !dup.length && !missing.length && arr.length === (ids || []).length, got: out, missing: missing, bad: bad, dup: dup };
  }

  var ZTR = {
    ID_PROMPT: ID_PROMPT, flat: flat, parseArr: parseArr, parseIdOut: parseIdOut, matchIds: matchIds, ctxIds: ctxIds, halves: halves, outBudget: outBudget, finishLen: finishLen,
    stable: stable, cacheKey: cacheKey,
    rules: rules, visLen: visLen, cpsOf: cpsOf, cueMax: cueMax,
    breakCost: breakCost, faBreak: faBreak, normalize: normalize, faNormalize: faNormalize, judgeMatch: judgeMatch,
    mentions: mentions, wordRe: wordRe, glossSplit: glossSplit, glossUsable: glossUsable, glossFor: glossFor, charsFor: charsFor, sampleTrim: sampleTrim, normCharSugs: normCharSugs,
    sentGroups: sentGroups, splitByWeights: splitByWeights, lockNames: lockNames, unlockNames: unlockNames,
    keepAsIs: keepAsIs, echoOf: echoOf, leakLatin: leakLatin, noTemp: noTemp, tempRefused: tempRefused,
    chrF: chrF
  };
  root.ZTR = ZTR;
  if (typeof module !== "undefined" && module.exports) module.exports = ZTR;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
