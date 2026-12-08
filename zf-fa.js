/* زیرنویس فارسی — «یکدست‌سازی» (zf-fa.js)
   One action in «ویرایشگر › ابزارهای ویرایش» that tidies Persian subtitles and shows every change before it is applied:
     · ي ى ك → ی ک، ارقام عربی ← فارسی، حذف کشیده (ـ)
     · ارقام: بدون تغییر / فارسی / لاتین
     · نیم‌فاصله: می/نمی، ها/های/تر/ترین، ‌ای/‌ام/‌اش بعد از «ه»، و پاک کردن نیم‌فاصلهٔ کنار فاصله یا تکراری
     · نشانه‌ها: ، ؛ ؟ فارسی، «» به‌جای "، … ، بدون فاصله پیش از نشانه و با یک فاصله بعد از آن، فاصلهٔ دوتایی
     · بررسی املایی سبک: فهرست ~۱۹۰ هزار واژه (Hazm، مجوز MIT، data/fa-words.txt) فقط بار اول که لازم است دانلود و در
       کش جداگانهٔ Service Worker («zf-dict») نگه داشته می‌شود. پسوندها، فعل‌ها (ستاک‌های Hazm) و شکل‌های گفتاری رایج
       شناخته می‌شوند؛ برای واژهٔ ناشناخته تا ۴ پیشنهاد با فاصلهٔ ویرایش (Damerau، با هزینهٔ کمتر برای ز/ذ/ض/ظ، س/ص/ث، ت/ط…).
       واژه‌های واژه‌نامهٔ ترجمه، نام شخصیت‌ها و «واژه‌نامهٔ من» (همین دستگاه) غلط حساب نمی‌شوند.
   Core functions are exposed as window.ZFA (normalize, loadDict, check, suggest) for tests. */
(function () {
  "use strict";
  var ZW = "\u200c", L = "[\\u0621-\\u063A\\u0641-\\u064A\\u0671-\\u06D3]", FA_D = "۰۱۲۳۴۵۶۷۸۹";
  var hasFa = new RegExp(L);
  var RE = {
    mi: new RegExp("(^|[\\s«(\\[\"'])(ن?می) +(?=" + L + "{2})", "g"),
    suf: new RegExp("(" + L + ") +(هایشان|هایتان|هایمان|هایی|هایم|هایت|هایش|های|ها|ترین|تری|تر)(?=$|[^\\u0621-\\u06D3\\u200c])", "g"),
    heh: new RegExp("(" + L + "ه) +(ایی|ای|ام|ات|اش|اید|ایم|اند)(?=$|[^\\u0621-\\u06D3\\u200c])", "g"),
    commaFa: new RegExp("(" + L + "[\\s\\u200c]*|[«»)!]\\s*),", "g")
  };

  /* ---------- normalizer ---------- */
  /* o: { arabic, zwnj, punct, digits: "keep"|"fa"|"en" } — tags (<i>, {\an8}) are left alone */
  function normalize(text, o) {
    o = o || { arabic: true, zwnj: true, punct: true, digits: "keep" };
    return String(text == null ? "" : text).split("\n").map(function (line) {
      var parts = line.split(/(<[^>]*>|\{\\[^}]*\})/);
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
      l = l.replace(RE.heh, "$1" + ZW + "$2");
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

  /* ---------- dictionary ---------- */
  var D = null, PRES = null, PAST = null, loading = null;
  var EXTRA = {};
  ("چیکار چکار چیکارا اون اونا اونو اونها اینو اینا اینها اونجا اینجا اونجوری اینجوری همینجوری همونجوری همینطوری اینطوری اونطوری همون همین هموناست چیه کیه کجاست کجاس کجا چیزی چی چیا هیچی هیچ هیچکی هیشکی " +
   "آره آهان اره نه نخیر بله باشه خب خوب خوبه دیگه الان الآن هنوز یه یکی یکم یخورده یه‌کم یه‌کمی یه‌ذره واسه واسم واست واسش واسمون واستون واسشون برام برات براش برامون براتون براشون " +
   "بهم بهت بهش بهمون بهتون بهشون ازم ازت ازش ازمون ازتون ازشون باهام باهات باهاش باهامون باهاتون باهاشون پیشم پیشت پیشش ماله مال مالِ تو من ما شما اونم منم توام تو‌ام ماهم " +
   "مگه چطوری چطور چجوری چجور چرا چون چونکه وقتی هروقت هرچی هرکی هرجا انقدر اینقدر اونقدر اینهمه خیلی کلی همه همش همه‌ش همه‌اش همشون همه‌شون بعضیا خیلیا " +
   "وای آخ آخه اوه اوهوم اوف ای هی اه آه ها هان هوم ایول آفرین مرسی ممنون ممنونم مرسیی باریکلا دمت چشم چشمم سلام خداحافظ خدافظ بای عزیزم جونم جون داداش آبجی بابا مامان " +
   "است ست هست هستم هستی هستیم هستید هستین هستند هستن نیست نیستم نیستی نیستیم نیستید نیستین نیستند نیستن بود بودم بودی بودیم بودید بودین بودند بودن باش باشم باشی باشه باشیم باشید باشین باشند باشن " +
   "دارم داری داره داریم دارید دارین دارند دارن ندارم نداری نداره نداریم ندارید ندارین ندارند ندارن داشتم داشتی داشت داشتیم داشتید داشتین داشتند داشتن " +
   "میخوام میخوای میخواد می‌خوام می‌خوای می‌خواد نمی‌خوام نمی‌خوای نمی‌خواد بخوام بخوای بخواد " +
   "اگه اگر ولی اما ولش بیخیال بی‌خیال انگار شاید حتما حتماً واقعا واقعاً اصلا اصلاً فقط تازه دوباره باز بازم همیشه هیچوقت هیچ‌وقت هرگز زود دیر فردا دیروز امروز امشب دیشب پریروز پس‌فردا").split(/\s+/).forEach(function (w) { if (w) EXTRA[w] = 1; });
  var COLLOQ_PRES = { "ا": 1, "یا": 1, "گ": 1, "ر": 1, "ش": 1, "د": 1, "ک": 1, "دون": 1, "خون": 1, "تون": 1, "مون": 1, "شین": 1, "ذار": 1, "خوا": 1, "یار": 1, "ار": 1, "زار": 1, "شن": 1, "بین": 1, "خواب": 1, "شناس": 1, "پرس": 1 };
  var COLLOQ_PAST = { "گف": 1, "رف": 1, "خاس": 1, "خواس": 1, "دونس": 1, "تونس": 1, "نشس": 1, "هس": 1, "بس": 1, "داش": 1, "گذاش": 1, "ذاش": 1, "انداخ": 1, "ساخ": 1, "شناخ": 1, "شکس": 1, "نوش": 1, "کاش": 1, "گرف": 1, "خورد": 1, "کرد": 1 };
  var USER_KEY = "zf-fa-dict", USER = {};
  try { (JSON.parse(localStorage.getItem(USER_KEY) || "[]") || []).forEach(function (w) { USER[w] = 1; }); } catch (e) {}
  function userAdd(w) { USER[w] = 1; try { localStorage.setItem(USER_KEY, JSON.stringify(Object.keys(USER).slice(-5000))); } catch (e) {} }

  function parseDict(text) {
    var lines = text.split("\n"), i = 0, m = new Map();
    for (; i < lines.length; i++) { var w = lines[i].trim(); if (w === "##verbs") break; if (w && !m.has(w)) m.set(w, m.size); }
    var pres = {}, past = {};
    for (i++; i < lines.length; i++) { var p = lines[i].trim().split("#"); if (p.length < 2) continue; if (p[0]) past[p[0]] = 1; if (p[1]) pres[p[1]] = 1; }
    D = m; PRES = pres; PAST = past;
    return m.size;
  }
  function loadDict(url) {
    if (D) return Promise.resolve(D.size);
    if (loading) return loading;
    loading = fetch(url || "data/fa-words.txt").then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); }).then(parseDict).catch(function (e) { loading = null; throw e; });
    return loading;
  }

  var SUFFIXES = ["هایشان", "هایتان", "هایمان", "هاشون", "هاتون", "هامون", "هایی", "های", "هام", "هات", "هاش", "ها", "ترین", "تری", "تر", "شان", "تان", "مان", "شون", "تون", "مون",
    "ایی", "ای", "یی", "ام", "ات", "اش", "ایم", "اید", "اند", "است", "ست", "یه", "رو", "و", "ه", "ی", "م", "ت", "ش", "ا"];
  var V_END = ["یم", "ید", "ین", "ند", "ن", "م", "ی", "د", "ه", ""];
  var OBJ = ["مون", "تون", "شون", "مان", "تان", "شان", "م", "ت", "ش", ""];
  var extraNow = {};
  function inDict(w) { return D.has(w) || EXTRA[w] === 1 || USER[w] === 1 || extraNow[w] === 1 || (w.indexOf(ZW) >= 0 && (D.has(w.replace(/\u200c/g, "")) || EXTRA[w.replace(/\u200c/g, "")] === 1)); }
  function isVerb(w0) {
    var w = w0.replace(/\u200c/g, "");
    for (var o = 0; o < OBJ.length; o++) {
      var a = OBJ[o]; if (a && !(w.length > a.length + 2 && w.slice(-a.length) === a)) continue;
      var x = a ? w.slice(0, -a.length) : w;
      var pre = /^نمی/.test(x) ? ["نمی", ""] : /^می/.test(x) ? ["می", ""] : /^ن/.test(x) ? ["ن", ""] : /^ب/.test(x) ? ["ب", ""] : [""];
      for (var p = 0; p < pre.length; p++) {
        var y = x.slice(pre[p].length); if (y.length < 1) continue;
        /* perfect: رفته، رفته‌ام، رفته‌ای… */
        var mPerf = /^(.+)ه(ام|ای|است|ایم|اید|اند)?$/.exec(y);
        if (mPerf && (PAST[mPerf[1]] || COLLOQ_PAST[mPerf[1]])) return true;
        for (var e = 0; e < V_END.length; e++) {
          var en = V_END[e]; if (en && y.slice(-en.length) !== en) continue;
          var st = en ? y.slice(0, -en.length) : y; if (!st) continue;
          if ((PAST[st] || COLLOQ_PAST[st]) && en !== "ه") return true;
          /* present stem: with می/ب/ن, or bare with a personal ending after a light verb (باور کنم، کار کنی) */
          if ((PRES[st] || COLLOQ_PRES[st]) && (pre[p] || en === "" || (en !== "ه" && st.length > 1))) return true;
          /* stems ending in a vowel take a glide: می‌گویم / بگیم / میاد */
          if (st.length > 1 && /ی$/.test(st) && (PRES[st.slice(0, -1)] || COLLOQ_PRES[st.slice(0, -1)]) && pre[p]) return true;
        }
      }
    }
    return false;
  }
  function known(w, depth) {
    depth = depth || 0;
    if (w.length < 2 || inDict(w)) return true;
    if (isVerb(w)) return true;
    /* spoken forms: مهربونه ← مهربان، اومد ← آمد، کجان ← کجا + ن */
    if (!depth) {
      var c1 = w.replace(/ون(?=[\u0621-\u06D3]|$)/g, "ان"), c2 = w.replace(/^او(?=[مد])/, "آ"), c3 = w.replace(/وم(?=[\u0621-\u06D3]|$)/g, "ام");
      if ((c1 !== w && known(c1, 1)) || (c2 !== w && known(c2, 1)) || (c3 !== w && known(c3, 1))) return true;
      if (/[اوی]ن$/.test(w) && w.length > 3 && inDict(w.slice(0, -1))) return true;
    }
    if (depth >= 2) return false;
    for (var i = 0; i < SUFFIXES.length; i++) {
      var s = SUFFIXES[i], n = w.length - s.length;
      if (n < 2 || w.slice(n) !== s) continue;
      if (s.length === 1 && n < 3) continue;
      var stem = w.slice(0, n).replace(/\u200c$/, "");
      if (stem.length >= 2 && known(stem, depth + 1)) return true;
    }
    return false;
  }
  function rankOf(w) { var r = D.get(w); if (r == null) r = D.get(w.replace(/\u200c/g, "")); return r == null ? 250000 : r; }

  /* ---------- suggestions ---------- */
  var ALPHA = "ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیآئءؤأ";
  var CONF = ["زذضظ", "سصث", "تط", "هح", "قغ", "اآع", "یئ", "وؤ", "ءئ"];
  function subCost(a, b) { for (var i = 0; i < CONF.length; i++) if (CONF[i].indexOf(a) >= 0 && CONF[i].indexOf(b) >= 0) return 0.5; return 1; }
  function dl(a, b, max) {
    var n = a.length, m = b.length; if (Math.abs(n - m) > max) return max + 1;
    var prev2 = null, prev = new Array(m + 1), cur;
    for (var j = 0; j <= m; j++) prev[j] = j;
    for (var i = 1; i <= n; i++) {
      cur = new Array(m + 1); cur[0] = i; var lo = Infinity;
      for (j = 1; j <= m; j++) {
        var ca = a.charAt(i - 1), cb = b.charAt(j - 1), c = ca === cb ? 0 : (ca === ZW || cb === ZW ? 0.3 : subCost(ca, cb));
        var v = Math.min(prev[j] + (ca === ZW ? 0.3 : 1), cur[j - 1] + (cb === ZW ? 0.3 : 1), prev[j - 1] + c);
        if (prev2 && i > 1 && j > 1 && ca === b.charAt(j - 2) && a.charAt(i - 2) === cb) v = Math.min(v, prev2[j - 2] + 1);
        cur[j] = v; if (v < lo) lo = v;
      }
      if (lo > max) return max + 1;
      prev2 = prev; prev = cur;
    }
    return prev[m];
  }
  var byLen = null;
  function buckets() {
    if (byLen) return byLen;
    byLen = {}; var k = 0;
    D.forEach(function (r, w) { if (k++ > 90000) return; (byLen[w.length] = byLen[w.length] || []).push(w); });
    return byLen;
  }
  function suggest(w, max) {
    max = max || 4;
    var out = new Map();
    function add(c, d) { if (c === w) return; var o = out.get(c); if (!o || o.d > d) out.set(c, { d: d, r: rankOf(c.split(" ")[0]) }); }
    /* a suggestion must be a real word: in the list itself, a verb form, or a common word plus one suffix; a half-space only between two joining letters */
    function strong(c) {
      if (D.has(c) || EXTRA[c] === 1 || USER[c] === 1 || isVerb(c)) return true;
      for (var i2 = 0; i2 < SUFFIXES.length; i2++) { var sx = SUFFIXES[i2], n2 = c.length - sx.length; if (n2 < 2 || c.slice(n2) !== sx) continue; var stem = c.slice(0, n2).replace(/\u200c$/, ""); var r2 = D.get(stem); if (r2 != null && r2 < 60000 && stem.length >= 2) return true; }
      return false;
    }
    function ok(c) {
      if (/^\u200c|\u200c$|[اآدذرزژو\u200c ]\u200c|\u200c[ \u200c]/.test(c)) return false;
      if (c.indexOf(" ") >= 0) { var p = c.split(" "); return p[0].length > 1 && p[1].length > 1 && (rankOf(p[0]) < 30000 || isVerb(p[0])) && (rankOf(p[1]) < 30000 || isVerb(p[1])); }
      return strong(c);
    }
    var A = ALPHA + ZW, i, j;
    for (i = 0; i <= w.length; i++) {
      var a = w.slice(0, i), b = w.slice(i);
      if (b) { var del = a + b.slice(1); if (ok(del)) add(del, b.charAt(0) === ZW ? 0.3 : 1); }
      if (b.length > 1) { var tr = a + b.charAt(1) + b.charAt(0) + b.slice(2); if (ok(tr)) add(tr, 1); }
      for (j = 0; j < A.length; j++) {
        var ch = A.charAt(j);
        if (b && ch !== ZW && b.charAt(0) !== ZW) { var rep = a + ch + b.slice(1); if (ch !== b.charAt(0) && ok(rep)) add(rep, subCost(ch, b.charAt(0))); }
        var ins = a + ch + b; if (ok(ins)) add(ins, ch === ZW ? 0.3 : 1);
      }
      if (i > 1 && i < w.length - 1) { var sp = a + " " + b; if (ok(sp)) add(sp, 0.8); }
      if (b.charAt(0) === ZW && i > 1) { var sp2 = a + " " + b.slice(1); if (ok(sp2)) add(sp2, 0.3); }
    }
    if (out.size < 2 && w.length >= 4 && w.length <= 14) {
      var B = buckets();
      for (var len = w.length - 2; len <= w.length + 2; len++) (B[len] || []).forEach(function (c) { if (out.has(c)) return; var d = dl(w, c, 2); if (d <= 2) add(c, d); });
    }
    return Array.from(out.entries()).sort(function (x, y) { return (x[1].d + Math.min(1, x[1].r / 120000)) - (y[1].d + Math.min(1, y[1].r / 120000)); }).slice(0, max).map(function (x) { return x[0]; });
  }

  /* ---------- half-spaces that need the word list: میخوام → می‌خوام، کتابها → کتاب‌ها (only when the joined form is not a word itself) ---------- */
  var PLS = ["هایشان", "هایتان", "هایمان", "هایی", "های", "ها", "ترین"];
  function zwnjWord(w) {
    if (!D || w.indexOf(ZW) >= 0 || USER[w] === 1) return w;
    /* the joined spelling stays when it is itself a common word (میدان، میز، تنها، رها) */
    var rw = D.has(w) ? D.get(w) : Infinity;
    var m = /^(ن?می)(.{2,})$/.exec(w);
    if (m && rw > 30000 && isVerb(m[1] + ZW + m[2])) return m[1] + ZW + m[2];
    for (var i = 0; i < PLS.length; i++) {
      var sx = PLS[i], n = w.length - sx.length;
      if (n < 2 || w.slice(n) !== sx) continue;
      var stem = w.slice(0, n), r = D.get(stem);
      if (r != null && r < 80000 && !/[اآدذرزژو]$/.test(stem) && (rw === Infinity || (rw > 20000 && rw > 4 * r))) return stem + ZW + sx;
      break;
    }
    return w;
  }
  function zwnjFix(text) {
    if (!D) return text;
    return String(text).replace(/<[^>]*>|\{\\[^}]*\}|[\u0621-\u063A\u0641-\u064A\u0671-\u06D3\u200c]+/g, function (t) { return t.charAt(0) === "<" || t.charAt(0) === "{" ? t : zwnjWord(t); });
  }

  /* ---------- checking a set of lines ---------- */
  var TOK = /[\u0621-\u063A\u0641-\u064A\u0671-\u06D3\u200c]+/g;
  function cleanTok(t) { return t.replace(/^\u200c+|\u200c+$/g, "").replace(/[يى]/g, "ی").replace(/ك/g, "ک"); }
  /* texts: array of strings; extra: words that count as known (glossary, names) → [{w, n, at:[index…]}] most frequent first */
  function check(texts, extra) {
    extraNow = {};
    (extra || []).forEach(function (x) { String(x || "").split(/[\s\u200c،,.;:!?؟«»()]+/).forEach(function (p) { p = cleanTok(p); if (p) { extraNow[p] = 1; } }); (String(x || "").match(TOK) || []).forEach(function (p) { extraNow[cleanTok(p)] = 1; }); });
    var bad = {}, list = [];
    texts.forEach(function (t, i) {
      (String(t || "").replace(/<[^>]*>|\{\\[^}]*\}/g, " ").match(TOK) || []).forEach(function (w0) {
        var w = cleanTok(w0); if (w.length < 2) return;
        if (bad[w]) { bad[w].n++; if (bad[w].at[bad[w].at.length - 1] !== i) bad[w].at.push(i); return; }
        if (bad[w] === false) return;
        if (known(w)) { bad[w] = false; return; }
        bad[w] = { w: w, n: 1, at: [i] }; list.push(bad[w]);
      });
    });
    return list.sort(function (a, b) { return b.n - a.n; });
  }
  function replaceWord(text, w, by) {
    var re = new RegExp("(^|[^\\u0621-\\u063A\\u0641-\\u064A\\u0671-\\u06D3\\u200c])" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\u0621-\\u063A\\u0641-\\u064A\\u0671-\\u06D3\\u200c])", "g");
    return String(text).replace(re, function (m, pre) { return pre + by; });
  }

  window.ZFA = { normalize: normalize, zwnjFix: zwnjFix, loadDict: loadDict, parseDict: parseDict, check: check, suggest: suggest, known: function (w) { return !!D && known(w); }, replaceWord: replaceWord, userAdd: userAdd };

  /* =================================================================== UI */
  var H = window.ZSY_HOST;
  if (!H || typeof document === "undefined") return;
  var doc = document, fa = H.toFa;
  function $(id) { return doc.getElementById(id); }
  function el(tag, cls, text) { var x = doc.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
  function btn(t, fn, cls) { var b = el("button", cls || "btn x-btn", t); b.type = "button"; b.addEventListener("click", fn); return b; }

  (function css() {
    var s = el("style"); s.id = "zfaCss";
    s.textContent = ".zfa-row{grid-template-columns:auto 1fr}.zfa-row>input{width:18px;height:18px;margin-top:4px;accent-color:var(--accent)}.zfa-row .x-diff__top{grid-column:2}" +
      ".zfa-row .x-diff__old,.zfa-row .x-diff__new{grid-column:2}.zfa-sp{display:grid;gap:0;max-height:46vh;overflow-y:auto;border:1px solid var(--border);border-radius:var(--r-md)}.zfa-sp:empty{display:none}" +
      ".zfa-sp>div{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:8px 10px;border-top:1px solid var(--border)}.zfa-sp>div:first-child{border-top:0}.zfa-sp b{font-size:var(--fs-md);font-weight:600;color:var(--danger)}" +
      ".zfa-sp .x-btn{min-height:30px;padding:0 10px;font-size:var(--fs-sm)}.zfa-sp .is-on{background:var(--accent);color:#fff;border-color:var(--accent)}.zfa-sp .x-count{margin-inline-end:auto}.zfa-sp.is-busy{opacity:.6}";
    doc.head.appendChild(s);
  })();

  var fold = el("details", "x-fold"); fold.id = "zfaFold";
  fold.innerHTML = '<summary>یکدست‌سازی فارسی <span class="x-badge" id="zfaBadge">۰</span></summary><div class="x-fold__body">' +
    '<span class="x-help">حروف، نیم‌فاصله، نشانه‌ها و املای زیرنویس فارسی را یکدست می‌کند. هر تغییر پیش از اعمال نشان داده می‌شود و تیک هر خط را می‌توانید بردارید.</span>' +
    '<label class="x-check"><input id="zfaAr" type="checkbox" checked /> ي/ك عربی ← ی/ک، ارقام عربی ← فارسی، حذف کشیده (ـ)</label>' +
    '<label class="x-check"><input id="zfaZw" type="checkbox" checked /> نیم‌فاصله: می/نمی، ها/های، تر/ترین، ‌ای/‌ام بعد از «ه»</label>' +
    '<label class="x-check"><input id="zfaPu" type="checkbox" checked /> نشانه‌ها و فاصله‌ها: ، ؛ ؟ «» …، فاصله پیش و پس از نشانه، فاصلهٔ دوتایی</label>' +
    '<label class="x-field"><span>ارقام در متن</span><select class="x-select" id="zfaDig"><option value="keep" selected>بدون تغییر</option><option value="fa">فارسی (۱۲۳)</option><option value="en">لاتین (123)</option></select></label>' +
    '<label class="x-check"><input id="zfaSp" type="checkbox" checked /> بررسی املایی با پیشنهاد (فهرست واژه بار اول حدود ۶۰۰ کیلوبایت دانلود و بعد بدون اینترنت استفاده می‌شود)</label>' +
    '<button class="x-primary" id="zfaRun" type="button">پیش‌نمایش یکدست‌سازی</button>' +
    '<p class="x-status" id="zfaStatus" aria-live="polite" hidden></p>' +
    '<div class="x-stack" id="zfaSpBox" hidden><h3 class="x-ed__label">واژه‌های ناآشنا <span class="x-badge" id="zfaSpN">۰</span></h3>' +
    '<span class="x-help">پیشنهادی را بزنید تا در همهٔ خط‌ها جایگزین و در پیش‌نمایش پایین دیده شود. «درست است» واژه را به واژه‌نامهٔ این دستگاه اضافه می‌کند.</span><div class="zfa-sp" id="zfaSpList"></div></div>' +
    '<div class="x-stack" id="zfaBox" hidden><p class="x-count" id="zfaSum"></p><div class="x-diff" id="zfaList"></div>' +
    '<div class="x-actions"><button class="btn x-btn" id="zfaApply" type="button">اعمال تیک‌خورده‌ها</button><button class="btn x-btn" id="zfaAll" type="button">همه</button><button class="btn x-btn" id="zfaNone" type="button">هیچ</button><button class="btn x-btn" id="zfaUndo" type="button" disabled>برگرداندن</button></div></div>' +
    '</div>';
  var after = $("frFold") || $("msFold");
  if (after && after.parentNode) after.parentNode.insertBefore(fold, after.nextSibling);
  else { var tools = doc.querySelector(".x-ed__tools"); if (tools) tools.appendChild(fold); else return; }

  var st = { rows: [], spell: [], pick: {}, before: null };
  function opts() { return { arabic: $("zfaAr").checked, zwnj: $("zfaZw").checked, punct: $("zfaPu").checked, digits: $("zfaDig").value }; }
  /* the field to tidy: the translation, or the text of an imported Persian subtitle that has no translation yet */
  function fieldOf(s) { return s.text ? "text" : s.original && hasFa.test(s.original) ? "original" : "text"; }
  function glossExtra() {
    var out = [];
    try { H.effGlossary().forEach(function (l) { var o = H.glossParse(l); out.push(o.tr, o.term); }); } catch (e) {}
    try { var p = H.curPair(); if (p && p.s.chars) p.s.chars.forEach(function (c) { out.push(c.name); (c.al || []).forEach(function (a) { out.push(a); }); }); } catch (e) {}
    return out;
  }
  function wordDiff(a, b) {
    var A = String(a).split(/(\s+)/), B = String(b).split(/(\s+)/), n = A.length, m = B.length, i, j;
    var fo = doc.createDocumentFragment(), fn = doc.createDocumentFragment();
    function put(f, t, tag) { if (!tag) { f.appendChild(doc.createTextNode(t)); return; } var x = el(tag, null, t); if (/\u200c/.test(t)) x.title = "با نیم‌فاصله"; f.appendChild(x); }
    if (n * m > 40000) { put(fo, a, "del"); put(fn, b, "ins"); return [fo, fn]; }
    var T = []; for (i = 0; i <= n; i++) T.push(new Int16Array(m + 1));
    for (i = n - 1; i >= 0; i--) for (j = m - 1; j >= 0; j--) T[i][j] = A[i] === B[j] ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]);
    i = 0; j = 0;
    while (i < n && j < m) { if (A[i] === B[j]) { put(fo, A[i]); put(fn, B[j]); i++; j++; } else if (T[i + 1][j] >= T[i][j + 1]) put(fo, A[i++], /^\s+$/.test(A[i - 1]) ? null : "del"); else put(fn, B[j++], /^\s+$/.test(B[j - 1]) ? null : "ins"); }
    while (i < n) put(fo, A[i++], "del"); while (j < m) put(fn, B[j++], "ins");
    return [fo, fn];
  }

  function build() {
    var S = H.state.segments, o = opts(), rows = [];
    S.forEach(function (s, i) {
      var f = fieldOf(s), old = String(s[f] || ""); if (!old) return;
      var neu = normalize(old, o);
      if (o.zwnj) neu = zwnjFix(neu);
      Object.keys(st.pick).forEach(function (w) { if (st.pick[w]) neu = replaceWord(neu, w, st.pick[w]); });
      if (neu !== old) rows.push({ s: s, i: i, f: f, old: old, neu: neu, on: true });
    });
    /* keep the user's unticks across rebuilds */
    var offs = {}; st.rows.forEach(function (r) { if (!r.on) offs[r.i + ":" + r.neu] = 1; });
    rows.forEach(function (r) { if (offs[r.i + ":" + r.neu]) r.on = false; });
    st.rows = rows; render();
  }
  function render() {
    var Lst = $("zfaList"); Lst.textContent = "";
    var dir = "rtl";
    st.rows.slice(0, 400).forEach(function (r) {
      var row = el("div", "x-diff__row zfa-row"), cb = el("input"); cb.type = "checkbox"; cb.checked = r.on; cb.setAttribute("aria-label", "اعمال روی زیرنویس " + fa(r.i + 1));
      cb.addEventListener("change", function () { r.on = cb.checked; sum(); });
      var top = el("div", "x-diff__top"); top.appendChild(el("span", "", "#" + fa(r.i + 1) + (r.f === "original" ? " · متن اصلی" : "")));
      var bs = el("div", "x-btns"); bs.appendChild(btn("رفتن", function () { H.jumpTo(H.state.segments.indexOf(r.s)); })); top.appendChild(bs);
      var parts = wordDiff(r.old, r.neu), po = el("p", "x-diff__old"), pn = el("p", "x-diff__new"); po.dir = pn.dir = dir; po.appendChild(parts[0]); pn.appendChild(parts[1]);
      row.appendChild(cb); row.appendChild(top); row.appendChild(po); row.appendChild(pn); Lst.appendChild(row);
    });
    $("zfaBox").hidden = false; sum();
  }
  function sum() {
    var on = st.rows.filter(function (r) { return r.on; }).length;
    $("zfaSum").textContent = st.rows.length ? fa(st.rows.length) + " زیرنویس تغییر می‌کند، " + fa(on) + " تا تیک دارد." + (st.rows.length > 400 ? " (۴۰۰ تای اول نشان داده شده؛ «اعمال» روی همه است.)" : "") : "همه از قبل یکدست‌اند؛ تغییری لازم نیست.";
    $("zfaBadge").textContent = fa(st.rows.length);
    $("zfaApply").disabled = !on;
  }
  function renderSpell() {
    var box = $("zfaSpList"); box.textContent = "";
    $("zfaSpBox").hidden = !st.spell.length && !$("zfaSp").checked;
    $("zfaSpN").textContent = fa(st.spell.length);
    if (!st.spell.length) { box.appendChild(el("div", "x-help", "واژهٔ ناآشنایی پیدا نشد.")); return; }
    st.spell.slice(0, 150).forEach(function (x) {
      var d = el("div"); d.appendChild(el("b", "", x.w)); d.lastChild.dir = "rtl";
      d.appendChild(el("span", "x-count", "× " + fa(x.n)));
      if (!x.sg) x.sg = suggest(x.w);
      x.sg.forEach(function (g) {
        var b = btn(g.replace(/\u200c/g, "\u200c"), function () { st.pick[x.w] = st.pick[x.w] === g ? null : g; renderSpell(); build(); });
        if (st.pick[x.w] === g) b.classList.add("is-on");
        b.dir = "rtl"; b.setAttribute("aria-label", "جایگزینی «" + x.w + "» با «" + g + "»"); d.appendChild(b);
      });
      if (!x.sg.length) d.appendChild(el("span", "x-help", "پیشنهادی نیست"));
      d.appendChild(btn("درست است", function () { userAdd(x.w); st.spell = st.spell.filter(function (y) { return y !== x; }); delete st.pick[x.w]; renderSpell(); build(); }, "btn x-btn x-ghost"));
      d.appendChild(btn("رفتن", function () { H.jumpTo(x.at[0]); }, "btn x-btn x-ghost"));
      box.appendChild(d);
    });
  }

  $("zfaRun").addEventListener("click", function () {
    var S = H.state.segments;
    if (!S.length) { H.showNote($("zfaStatus"), "هنوز زیرنویسی نیست."); return; }
    st.pick = {}; st.rows = [];
    build();
    if (!$("zfaSp").checked) { st.spell = []; $("zfaSpBox").hidden = true; H.showNote($("zfaStatus"), "پیش‌نمایش آماده است."); return; }
    H.showNote($("zfaStatus"), D ? "در حال بررسی املا…" : "در حال آوردن فهرست واژه‌ها (فقط بار اول)…");
    $("zfaSpList").classList.add("is-busy");
    loadDict().then(function (n) {
      build();
      var o = opts(), texts = S.map(function (s) { var t = normalize(String(s[fieldOf(s)] || ""), o); return o.zwnj ? zwnjFix(t) : t; });
      setTimeout(function () {
        st.spell = check(texts, glossExtra());
        $("zfaSpList").classList.remove("is-busy");
        renderSpell();
        H.showNote($("zfaStatus"), "پیش‌نمایش آماده است. " + (st.spell.length ? fa(st.spell.length) + " واژهٔ ناآشنا (از " + fa(n) + " واژهٔ فهرست)." : "غلط املایی آشکاری پیدا نشد."));
        H.logRun("یکدست‌سازی: " + st.rows.length + " خط تغییر، " + st.spell.length + " واژهٔ ناآشنا");
      }, 20);
    }).catch(function (e) {
      $("zfaSpList").classList.remove("is-busy"); st.spell = []; $("zfaSpBox").hidden = true;
      H.showNote($("zfaStatus"), "فهرست واژه‌ها نیامد (" + String((e && e.message) || e) + ")؛ فقط یکدست‌سازی بدون بررسی املا نشان داده شد. اینترنت را بررسی کنید؛ بعد از یک بار آمدن، بدون اینترنت هم کار می‌کند.");
    });
  });
  ["zfaAr", "zfaZw", "zfaPu", "zfaDig"].forEach(function (id) { $(id).addEventListener("change", function () { if (!$("zfaBox").hidden) build(); }); });
  $("zfaAll").addEventListener("click", function () { st.rows.forEach(function (r) { r.on = true; }); render(); });
  $("zfaNone").addEventListener("click", function () { st.rows.forEach(function (r) { r.on = false; }); render(); });
  $("zfaApply").addEventListener("click", function () {
    var S = H.state.segments, n = 0;
    st.before = [];
    st.rows.forEach(function (r) { if (!r.on || S.indexOf(r.s) < 0 || String(r.s[r.f] || "") !== r.old) return; st.before.push([r.s, r.f, r.old]); r.s[r.f] = r.neu; n++; });
    H.refresh();
    $("zfaUndo").disabled = !n;
    st.rows = st.rows.filter(function (r) { return !r.on; }); render();
    H.showNote($("zfaStatus"), fa(n) + " زیرنویس یکدست شد. «برگرداندن» یا واگرد (Ctrl+Z) آن را برمی‌گرداند.");
    H.logRun("یکدست‌سازی اعمال شد روی " + n + " زیرنویس");
  });
  $("zfaUndo").addEventListener("click", function () {
    if (!st.before) return;
    st.before.forEach(function (x) { x[0][x[1]] = x[2]; });
    st.before = null; H.refresh(); $("zfaUndo").disabled = true;
    H.showNote($("zfaStatus"), "متن‌ها به قبل از یکدست‌سازی برگشتند.");
  });
})();
