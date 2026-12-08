/* زیرنویس فارسی — «یادگیری زبان»، «دفترچهٔ لغت» و «زیرنویس زنده».
   Reads the current subtitles, the player and the provider chain through window.ZLV_HOST (set by the app script); it never
   writes the subtitles themselves.
   · یادگیری زبان (#/learn): the one player of the app moves here. Every word of the source-language line is tappable (on the
     video and in the line list below it): the video pauses, a sheet shows the Persian meaning in this sentence, IPA and part of
     speech (translation model of the profile, cached on this device; dictionaryapi.dev for English when no model is set),
     pronunciation with speechSynthesis, and «افزودن به دفترچه». A-B repeat, «تکرار جمله», previous/next line, pause after each line.
   · دفترچهٔ لغت (#/vocab): localStorage "zf-lv-nb" on this device; Leitner review cards, CSV and Anki (TSV with Anki headers).
   · زیرنویس زنده (#/live): microphone (or, on a computer, a browser tab's sound) cut at a quiet point every ~6 s, sent through the
     app's own speech-to-text pipeline (transcribe → translateBatch, or the audio model with «مدل صوتی»), shown large, kept as
     history and saved as SRT. */
(function () {
  "use strict";
  var H = window.ZLV_HOST;
  if (!H) return;
  var doc = document, fa = H.toFa, S = H.state;
  function $(id) { return doc.getElementById(id); }
  function el(tag, cls, text) { var x = doc.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
  function btn(text, cls, title) { var b = el("button", cls || "btn x-btn", text); b.type = "button"; if (title) { b.title = title; b.setAttribute("aria-label", title); } return b; }
  function lsGet(k, d) { try { var v = JSON.parse(localStorage.getItem(k) || "null"); return v == null ? d : v; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  function flat(t) { return String(t == null ? "" : t).replace(/\s+/g, " ").trim(); }
  function hash(s) { var h = 5381; s = String(s || ""); for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
  function segs() { return (S && S.segments) || []; }
  function video() { return H.video(); }
  function parseObj(text) {
    var s = String(text || "").replace(/```(?:json)?/gi, "").trim();
    try { var o = JSON.parse(s); if (o && typeof o === "object") return o; } catch (e) { zfQuiet(e); }
    var a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
  }
  function errText(e) { return (e && (e.fa || e.message)) || String(e || "خطا"); }
  /* a chat request outside a job: a cancel left over from an earlier job must not stop it */
  function freeCancel() { if (S && !S.busy && !S.aiBusy) S.cancel = false; }
  function stamp(t) { return H.tStamp(Math.max(0, t || 0)); }

  /* ---------- languages and speech ---------- */
  var LANGS = { en: ["انگلیسی", "en-US", "English"], fr: ["فرانسوی", "fr-FR", "French"], de: ["آلمانی", "de-DE", "German"], es: ["اسپانیایی", "es-ES", "Spanish"], ru: ["روسی", "ru-RU", "Russian"], tr: ["ترکی", "tr-TR", "Turkish"], ar: ["عربی", "ar-SA", "Arabic"], ko: ["کره‌ای", "ko-KR", "Korean"], ja: ["ژاپنی", "ja-JP", "Japanese"], zh: ["چینی", "zh-CN", "Chinese"], hi: ["هندی", "hi-IN", "Hindi"], it: ["ایتالیایی", "it-IT", "Italian"], pt: ["پرتغالی", "pt-BR", "Portuguese"] };
  function lcode(c) { c = String(c || "").toLowerCase().replace(/[-_].*$/, ""); return LANGS[c] ? c : ""; }
  function srcCode() { return lcode(H.srcLang()) || "en"; }
  var ttsOk = typeof window.speechSynthesis !== "undefined" && typeof window.SpeechSynthesisUtterance !== "undefined";
  function pickVoice(bcp) {
    if (!ttsOk) return null;
    var vs = speechSynthesis.getVoices() || [], l = bcp.toLowerCase(), p = l.slice(0, 2);
    return vs.filter(function (v) { return String(v.lang).toLowerCase().replace("_", "-") === l; })[0] || vs.filter(function (v) { return String(v.lang).toLowerCase().indexOf(p) === 0; })[0] || null;
  }
  function speak(text, code, rate) {
    if (!ttsOk) { H.toast("این مرورگر خواندن با صدا (speechSynthesis) ندارد."); return; }
    var bcp = (LANGS[code] || LANGS.en)[1];
    try { speechSynthesis.cancel(); } catch (e) { zfQuiet(e); }
    var u = new SpeechSynthesisUtterance(String(text || ""));
    u.lang = bcp; u.rate = rate || 0.95;
    var v = pickVoice(bcp); if (v) u.voice = v;
    else if (!speak.warned) { speak.warned = 1; H.toast("صدای «" + (LANGS[code] || LANGS.en)[0] + "» روی این دستگاه نصب نیست؛ صدای پیش‌فرض خوانده می‌شود."); }
    try { speechSynthesis.speak(u); } catch (e) { zfQuiet(e); }
  }
  if (ttsOk) { try { speechSynthesis.getVoices(); speechSynthesis.addEventListener("voiceschanged", function () {}); } catch (e) { zfQuiet(e); } }

  /* ======================================================================
     1. «یادگیری زبان»
     ====================================================================== */
  var CFG_KEY = "zf-lv-cfg", DICT_KEY = "zf-lv-dict", NB_KEY = "zf-lv-nb", DICT_MAX = 2500;
  var cfg = Object.assign({ autoPause: false, hideFa: false, resume: true, onVideo: true }, lsGet(CFG_KEY, {}));
  function saveCfg() { lsSet(CFG_KEY, cfg); }
  var dict = lsGet(DICT_KEY, {});
  if (!dict || typeof dict !== "object" || Array.isArray(dict)) dict = {};
  function dictPut(k, v) {
    v.at = Date.now(); dict[k] = v;
    var ks = Object.keys(dict);
    if (ks.length > DICT_MAX) { ks.sort(function (a, b) { return (dict[a].at || 0) - (dict[b].at || 0); }).slice(0, ks.length - DICT_MAX + 200).forEach(function (x) { delete dict[x]; }); }
    if (!lsSet(DICT_KEY, dict)) { ks = Object.keys(dict).sort(function (a, b) { return (dict[a].at || 0) - (dict[b].at || 0); }); ks.slice(0, Math.ceil(ks.length / 2)).forEach(function (x) { delete dict[x]; }); lsSet(DICT_KEY, dict); }
  }

  var WORD_RE = /(\p{L}[\p{L}\p{M}\p{N}]*(?:['’\-]\p{L}[\p{L}\p{M}]*)*)/u;
  var latinOrOther = /[A-Za-z\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;
  /* the source-language line: the original kept next to a translation, or the text itself when it is not Persian yet */
  function srcOf(s) {
    if (!s) return "";
    var o = flat(String(s.original || "").replace(/<[^>]+>|\{\\[^}]*\}/g, ""));
    if (o) return o;
    var t = flat(String(s.text || "").replace(/<[^>]+>|\{\\[^}]*\}/g, ""));
    return latinOrOther.test(t) && !/[\u0600-\u06FF]/.test(t) ? t : "";
  }
  function faOf(s) { if (!s) return ""; var t = flat(s.text || ""); return t && t !== srcOf(s) ? t : ""; }
  function tokens(line, i, box) {
    String(line).split(WORD_RE).forEach(function (p, k) {
      if (!p) return;
      if (k % 2 === 1) { var w = el("span", "lv-w", p); w.dataset.i = i; w.setAttribute("role", "button"); w.tabIndex = 0; box.appendChild(w); }
      else box.appendChild(doc.createTextNode(p));
    });
  }

  var LV = { page: false, idx: -2, a: null, b: null, playIdx: -1, built: false, segKey: "", wasPlaying: false, pop: null, popWord: "" };

  /* player overlay: the source line, tappable, at the top of the video */
  function capEl() {
    var c = $("lvCap");
    if (!c) {
      var pw = $("prevWrap"); if (!pw) return null;
      c = el("div", "x-lvcap"); c.id = "lvCap"; c.setAttribute("dir", "ltr"); c.hidden = true;
      pw.appendChild(c);
      c.addEventListener("click", onWordClick);
      c.addEventListener("keydown", onWordKey);
    }
    return c;
  }

  function buildPanel() {
    var card = $("lvCard"); if (!card || LV.built) return;
    LV.built = true;
    card.appendChild(el("p", "x-help", "روی هر واژهٔ زیرنویس اصلی (روی ویدیو یا در فهرست پایین) بزنید: ویدیو می‌ایستد و معنی فارسی همان جمله، تلفظ و دکمهٔ «افزودن به دفترچه» می‌آید. معنی‌ها با مدل ترجمهٔ پروفایل گرفته و روی همین دستگاه نگه داشته می‌شوند."));
    var cur = el("div", "lv-cur"); cur.id = "lvCur";
    var curSrc = el("p", "lv-cur__src"); curSrc.id = "lvCurSrc"; curSrc.dir = "ltr";
    var curFa = el("p", "lv-cur__fa"); curFa.id = "lvCurFa"; curFa.dir = "rtl";
    cur.appendChild(curSrc); cur.appendChild(curFa);
    curSrc.addEventListener("click", onWordClick); curSrc.addEventListener("keydown", onWordKey);
    curFa.addEventListener("click", function () { curFa.classList.add("is-shown"); });
    card.appendChild(cur);

    var nav = el("div", "x-btns lv-nav");
    var bPrev = btn("جملهٔ قبل", null, "جملهٔ قبل"), bRe = btn("دوباره", null, "پخش دوبارهٔ همین جمله"), bNext = btn("جملهٔ بعد", null, "جملهٔ بعد");
    var bSay = btn("🔊 جمله", null, "خواندن جملهٔ اصلی با صدا"), bFs = btn("تمام‌صفحه", null, "تمام‌صفحه با واژه‌های قابل لمس");
    [bPrev, bRe, bNext, bSay, bFs].forEach(function (b) { nav.appendChild(b); });
    card.appendChild(nav);
    bPrev.addEventListener("click", function () { jump(-1); });
    bNext.addEventListener("click", function () { jump(1); });
    bRe.addEventListener("click", function () { var i = curI(); if (i >= 0) seekTo(segs()[i].start, true); });
    bSay.addEventListener("click", function () { var i = curI(); if (i >= 0) speak(srcOf(segs()[i]), srcCode(), 0.9); });
    bFs.addEventListener("click", function () {
      var pw = $("prevWrap"); if (!pw) return;
      try { if (doc.fullscreenElement) doc.exitFullscreen(); else (pw.requestFullscreen || pw.webkitRequestFullscreen).call(pw); } catch (e) { H.toast("مرورگر اجازهٔ تمام‌صفحه نداد."); }
    });

    var ab = el("div", "lv-ab"); ab.setAttribute("role", "group"); ab.setAttribute("aria-label", "تکرار A-B");
    var bA = btn("A", "btn x-btn lv-abbtn", "شروع تکرار (A) = همین لحظه"), bB = btn("B", "btn x-btn lv-abbtn", "پایان تکرار (B) = همین لحظه");
    var bLine = btn("تکرار این جمله", null, "تکرار A-B روی جملهٔ فعلی"), bOff = btn("لغو تکرار", null, "لغو تکرار A-B");
    var abInfo = el("span", "x-count lv-abinfo", ""); abInfo.id = "lvAbInfo"; abInfo.setAttribute("aria-live", "polite");
    [bA, bB, bLine, bOff, abInfo].forEach(function (b) { ab.appendChild(b); });
    card.appendChild(ab);
    bA.addEventListener("click", function () { LV.a = video().currentTime || 0; if (LV.b != null && LV.b <= LV.a) LV.b = null; abShow(); });
    bB.addEventListener("click", function () {
      var t = video().currentTime || 0;
      if (LV.a == null) { LV.a = Math.max(0, t - 3); }
      if (t <= LV.a + 0.2) { H.toast("B باید بعد از A باشد."); return; }
      LV.b = t; abShow(); seekTo(LV.a, true);
    });
    bLine.addEventListener("click", function () { var i = curI(); if (i < 0) { H.toast("الان جمله‌ای پخش نمی‌شود."); return; } var s = segs()[i]; LV.a = Math.max(0, s.start - 0.15); LV.b = s.end + 0.15; abShow(); seekTo(LV.a, true); });
    bOff.addEventListener("click", function () { LV.a = LV.b = null; abShow(); });

    var opts = el("div", "lv-opts");
    function chk(key, label) {
      var l = el("label", "x-check"), i = el("input"); i.type = "checkbox"; i.checked = !!cfg[key]; i.id = "lvOpt-" + key;
      i.addEventListener("change", function () { cfg[key] = i.checked; saveCfg(); applyOpts(); });
      l.appendChild(i); l.appendChild(doc.createTextNode(" " + label)); opts.appendChild(l);
    }
    chk("autoPause", "توقف بعد از هر جمله");
    chk("hideFa", "پنهان کردن ترجمهٔ فارسی تا لمس");
    chk("resume", "ادامهٔ پخش بعد از بستن معنی");
    chk("onVideo", "واژه‌های قابل لمس روی خود ویدیو");
    card.appendChild(opts);

    var head = el("div", "x-headrow lv-listhead");
    head.appendChild(el("span", "x-card__title", "همهٔ جمله‌ها"));
    var nbLink = el("a", "btn x-btn", "دفترچهٔ لغت"); nbLink.href = "#/vocab"; nbLink.setAttribute("data-page", "vocab");
    var nbCount = el("span", "x-badge", "۰"); nbCount.id = "lvNbCount"; nbLink.appendChild(doc.createTextNode(" ")); nbLink.appendChild(nbCount);
    head.appendChild(nbLink);
    card.appendChild(head);
    var list = el("div", "lv-list"); list.id = "lvList";
    list.addEventListener("click", function (e) {
      var w = e.target.closest ? e.target.closest(".lv-w") : null;
      if (w) { onWordClick(e); return; }
      var tm = e.target.closest ? e.target.closest(".lv-row__t") : null;
      if (tm) { var r = tm.closest(".lv-row"); seekTo(segs()[+r.dataset.i].start, true); return; }
      var f = e.target.closest ? e.target.closest(".lv-row__fa") : null;
      if (f) f.classList.add("is-shown");
    });
    list.addEventListener("keydown", onWordKey);
    card.appendChild(list);
    var none = el("p", "x-note lv-none", "این زیرنویس متن زبان اصلی ندارد. یادگیری زبان با متن اصلی کار می‌کند: زیرنویس را با «Whisper + ترجمه» بسازید یا یک زیرنویس انگلیسی (یا هر زبان دیگر) وارد و ترجمه کنید.");
    none.id = "lvNone"; none.hidden = true;
    card.insertBefore(none, cur);
    applyOpts();
  }
  function applyOpts() {
    var card = $("lvCard"); if (card) card.classList.toggle("lv-hidefa", !!cfg.hideFa);
    var c = capEl(); if (c) c.hidden = !(LV.page && cfg.onVideo) || !c.childNodes.length;
  }
  function abShow() {
    var i = $("lvAbInfo"); if (!i) return;
    i.textContent = LV.a != null && LV.b != null ? "تکرار " + fa(stamp(LV.a)) + " ← " + fa(stamp(LV.b)) : LV.a != null ? "A روی " + fa(stamp(LV.a)) + "؛ حالا B را بزنید" : "";
  }
  function renderList() {
    var list = $("lvList"); if (!list) return;
    var ss = segs(), key = ss.length + "|" + (ss.length ? hash(ss.map(function (s) { return s.start + srcOf(s) + faOf(s); }).join("\u0001")) : "");
    if (key === LV.segKey) return;
    LV.segKey = key; LV.idx = -2;
    list.textContent = "";
    var n = 0, frag = doc.createDocumentFragment();
    ss.forEach(function (s, i) {
      var src = srcOf(s); if (!src) return;
      n++;
      var r = el("div", "lv-row"); r.dataset.i = i;
      var t = el("button", "lv-row__t x-mono", fa(stamp(s.start))); t.type = "button"; t.title = "پخش از همین جمله";
      var p = el("p", "lv-row__src"); p.dir = "ltr"; tokens(src, i, p);
      r.appendChild(t); r.appendChild(p);
      var f = faOf(s); if (f) { var q = el("p", "lv-row__fa", f); q.dir = "rtl"; r.appendChild(q); }
      frag.appendChild(r);
    });
    list.appendChild(frag);
    var none = $("lvNone"); if (none) none.hidden = !!n || !ss.length;
  }
  function curI() {
    var v = video(); if (!v) return -1;
    var r = H.liveAt(v.currentTime || 0), s = r && r.s;
    if (s) return segs().indexOf(s);
    var t = v.currentTime || 0, ss = segs();
    for (var i = 0; i < ss.length; i++) if (t >= ss[i].start && t < ss[i].end) return i;
    return -1;
  }
  function jump(d) {
    var ss = segs(), i = curI(), t = (video() && video().currentTime) || 0, k;
    if (i < 0) { for (k = 0; k < ss.length && ss[k].start < t; k++) {} i = d > 0 ? k - 1 : k; }
    for (k = i + d; k >= 0 && k < ss.length; k += d) if (srcOf(ss[k])) { seekTo(ss[k].start, true); return; }
  }
  function seekTo(t, play) {
    var v = video(); if (!v) return;
    try { v.currentTime = Math.max(0, t); } catch (e) { zfQuiet(e); }
    LV.playIdx = -1; LV.pausedFor = -1;
    if (play) { var p = v.play(); if (p && p.catch) p.catch(function () {}); }
  }
  function showCur(i) {
    var ss = segs(), s = ss[i], src = s ? srcOf(s) : "";
    var cs = $("lvCurSrc"), cf = $("lvCurFa"), cap = capEl();
    if (cs) { cs.textContent = ""; if (src) tokens(src, i, cs); else cs.textContent = "—"; }
    if (cf) { cf.textContent = s ? faOf(s) : ""; cf.classList.remove("is-shown"); }
    if (cap) {
      cap.textContent = ""; if (src) tokens(src, i, cap); cap.hidden = !(LV.page && cfg.onVideo) || !src;
      var pw = $("prevWrap"), w = (pw && pw.clientWidth) || 360, fs = doc.fullscreenElement === pw;
      cap.style.fontSize = Math.max(13, Math.min(fs ? 40 : 26, w * (fs ? 0.03 : 0.042))) + "px";
    }
    var list = $("lvList");
    if (list) {
      var old = list.querySelector(".lv-row.is-active"); if (old) old.classList.remove("is-active");
      var row = list.querySelector('.lv-row[data-i="' + i + '"]');
      if (row) {
        row.classList.add("is-active");
        var lr = list.getBoundingClientRect(), rr = row.getBoundingClientRect();
        if (rr.top < lr.top || rr.bottom > lr.bottom) list.scrollTop += (rr.top - lr.top) - (lr.height - rr.height) / 3;
      }
    }
  }
  function tick() {
    if (!LV.page) return;
    var v = video();
    if (v) {
      var t = v.currentTime || 0, i = curI();
      if (LV.a != null && LV.b != null && !v.paused && t >= LV.b) { try { v.currentTime = LV.a; } catch (e) { zfQuiet(e); } }
      if (cfg.autoPause && !v.paused && LV.a == null) {
        if (LV.playIdx >= 0 && i !== LV.playIdx && LV.pausedFor !== LV.playIdx) { LV.pausedFor = LV.playIdx; v.pause(); }
      }
      if (i >= 0 && !v.paused) LV.playIdx = i;
      if (i !== LV.idx) { LV.idx = i; if (i >= 0 || !cfg.autoPause) showCur(i); }
    }
    requestAnimationFrame(tick);
  }

  /* ---------- the word sheet ---------- */
  function onWordKey(e) { if ((e.key === "Enter" || e.key === " ") && e.target.classList && e.target.classList.contains("lv-w")) { e.preventDefault(); onWordClick(e); } }
  function onWordClick(e) {
    var w = e.target.closest ? e.target.closest(".lv-w") : null;
    if (!w) return;
    e.preventDefault(); e.stopPropagation();
    var i = +w.dataset.i, s = segs()[i]; if (!s) return;
    var v = video();
    if (!LV.pop) LV.wasPlaying = !!(v && !v.paused);
    if (v && !v.paused) v.pause();
    [].forEach.call(doc.querySelectorAll(".lv-w.is-picked"), function (x) { x.classList.remove("is-picked"); });
    w.classList.add("is-picked");
    openSheet(w.textContent, i);
  }
  function closeSheet(resume) {
    if (!LV.pop) return;
    LV.pop.remove(); LV.pop = null;
    [].forEach.call(doc.querySelectorAll(".lv-w.is-picked"), function (x) { x.classList.remove("is-picked"); });
    if (resume !== false && cfg.resume && LV.wasPlaying) { var v = video(); if (v) { var p = v.play(); if (p && p.catch) p.catch(function () {}); } }
    LV.wasPlaying = false;
  }
  function sheetHost() { var f = doc.fullscreenElement || doc.webkitFullscreenElement; return f && f.id === "prevWrap" ? f : doc.body; }
  function openSheet(word, i) {
    closeSheet(false);
    var s = segs()[i], sent = srcOf(s), code = srcCode();
    var d = el("div", "lv-sheet"); d.setAttribute("role", "dialog"); d.setAttribute("aria-label", "معنی «" + word + "»");
    var head = el("div", "lv-sheet__head");
    var h = el("b", "lv-sheet__word", word); h.dir = "ltr";
    var ipa = el("span", "lv-sheet__ipa x-mono", ""); ipa.dir = "ltr";
    var say = btn("🔊", "btn x-btn lv-say", "تلفظ"), slow = btn("🐢", "btn x-btn lv-say", "تلفظ آهسته"), x = btn("✕", "btn x-btn x-ghost lv-x", "بستن");
    head.appendChild(h); head.appendChild(ipa); head.appendChild(say); head.appendChild(slow); head.appendChild(x);
    d.appendChild(head);
    var body = el("div", "lv-sheet__body"); body.setAttribute("aria-live", "polite");
    body.appendChild(el("p", "x-status", "در حال گرفتن معنی…"));
    d.appendChild(body);
    var ex = el("p", "lv-sheet__ex"); ex.dir = "ltr"; markIn(ex, sent, word); d.appendChild(ex);
    var acts = el("div", "x-btns lv-sheet__acts");
    var add = btn("افزودن به دفترچه", "x-primary"), sayS = btn("🔊 جمله"), more = btn("سؤال دوباره", null, "معنی را دوباره از مدل بپرس");
    add.disabled = true;
    acts.appendChild(add); acts.appendChild(sayS); acts.appendChild(more);
    d.appendChild(acts);
    sheetHost().appendChild(d);
    LV.pop = d; LV.popWord = word;
    say.addEventListener("click", function () { speak(word, code, 0.9); });
    slow.addEventListener("click", function () { speak(word, code, 0.55); });
    sayS.addEventListener("click", function () { speak(sent, code, 0.9); });
    x.addEventListener("click", function () { closeSheet(); });
    d.addEventListener("keydown", function (e) { if (e.key === "Escape") closeSheet(); });
    setTimeout(function () { try { add.focus({ preventScroll: true }); } catch (e) { zfQuiet(e); } }, 30);
    var entry = null;
    function show(r) {
      if (LV.pop !== d) return;
      entry = r;
      body.textContent = "";
      if (r.ipa) ipa.textContent = r.ipa;
      var m = el("p", "lv-sheet__fa", r.fa || "—"); m.dir = "rtl"; body.appendChild(m);
      var meta = [];
      if (r.pos) meta.push(r.pos);
      if (r.lemma && r.lemma.toLowerCase() !== word.toLowerCase()) meta.push("ریشه: " + r.lemma);
      if (meta.length) body.appendChild(el("p", "x-help", meta.join(" · ")));
      if (r.phrase) { var ph = el("p", "lv-sheet__phrase"); var pb = el("b", null, r.phrase); pb.dir = "ltr"; ph.appendChild(doc.createTextNode("در این جمله جزء عبارت ")); ph.appendChild(pb); ph.appendChild(doc.createTextNode(r.phrase_fa ? ": " + r.phrase_fa : "")); body.appendChild(ph); }
      if (r.other && r.other.length) body.appendChild(el("p", "x-help", "معنی‌های دیگر: " + r.other.join("، ")));
      if (r.note) body.appendChild(el("p", "x-help", r.note));
      if (r.en) { var en = el("p", "x-help", r.en); en.dir = "ltr"; body.appendChild(en); }
      if (r.src === "dictapi") body.appendChild(el("p", "x-note", "معنی فارسی نیامد چون مدل ترجمه تنظیم نیست؛ تعریف انگلیسی از dictionaryapi.dev است."));
      var sf = faOf(s); if (sf) { var tr = el("p", "lv-sheet__trans", sf); tr.dir = "rtl"; body.appendChild(tr); }
      add.disabled = false;
      var had = nbFind(r.phrase && r.usePhrase ? r.phrase : word);
      add.textContent = had ? "در دفترچه هست ✓" : "افزودن به دفترچه";
    }
    function fail(e) {
      if (LV.pop !== d) return;
      body.textContent = "";
      var er = el("div", "x-error", "معنی گرفته نشد: " + errText(e)); er.setAttribute("role", "alert"); body.appendChild(er);
      add.disabled = false;
      entry = { fa: "", src: "none" };
    }
    function run(force) { lookup(word, sent, code, force).then(show, fail); }
    more.addEventListener("click", function () { body.textContent = ""; body.appendChild(el("p", "x-status", "در حال گرفتن معنی…")); add.disabled = true; run(true); });
    add.addEventListener("click", function () {
      var r = entry || {};
      var it = nbAdd({ term: word, lemma: r.lemma || "", ipa: r.ipa || "", pos: r.pos || "", fa: r.fa || "", other: r.other || [], note: r.note || "", phrase: r.phrase || "", phraseFa: r.phrase_fa || "", sent: sent, sentFa: faOf(s), t: s.start, end: s.end, src: H.fileName(), lang: code });
      add.textContent = it.dup ? "در دفترچه هست ✓" : "به دفترچه اضافه شد ✓";
      H.toast(it.dup ? "«" + word + "» از قبل در دفترچهٔ لغت بود." : "«" + word + "» به دفترچهٔ لغت اضافه شد.");
    });
    run(false);
  }
  function markIn(p, sent, word) {
    p.textContent = "";
    var lw = word.toLowerCase(), done = false;
    String(sent).split(WORD_RE).forEach(function (x, k) {
      if (!x) return;
      if (k % 2 === 1 && !done && x.toLowerCase() === lw) { p.appendChild(el("mark", null, x)); done = true; }
      else p.appendChild(doc.createTextNode(x));
    });
  }

  /* ---------- meaning lookup: translation model of the profile → cache; dictionaryapi.dev (English) without a model ---------- */
  var inflight = {};
  function lookup(word, sent, code, force) {
    var w = word.toLowerCase(), kc = code + "|" + w + "|" + hash(sent), kw = code + "|" + w;
    if (!force && dict[kc]) return Promise.resolve(dict[kc]);
    if (inflight[kc] && !force) return inflight[kc];
    var model = H.trM(), why = H.apiReady(model);
    var p;
    if (!why) p = llmLookup(word, sent, code, model).then(function (r) { dictPut(kc, r); if (!dict[kw] || force) dictPut(kw, r); return r; });
    else if (code === "en") p = dictApi(word).then(function (r) { dictPut(kc, r); return r; }, function () { throw new Error(why); });
    else p = Promise.reject(new Error(why));
    inflight[kc] = p;
    p.then(function () { delete inflight[kc]; }, function () { delete inflight[kc]; });
    return p;
  }
  async function llmLookup(word, sent, code, model) {
    freeCancel();
    var ln = (LANGS[code] || LANGS.en)[2];
    var sys = "You are a concise bilingual " + ln + "–Persian learner's dictionary. The user message is JSON {word, sentence}. Explain the word as it is used in that sentence for a Persian speaker learning " + ln + ". Return ONLY JSON: {\"lemma\": dictionary form, \"ipa\": IPA of the word as pronounced here between slashes" + (code === "en" ? " (General American)" : "") + ", \"pos\": part of speech as one short Persian word (اسم، فعل، صفت، قید، حرف اضافه، ضمیر، حرف ربط، اصطلاح، ...), \"fa\": the Persian meaning in this sentence (1 to 5 words, natural Persian), \"other\": up to 3 other common Persian meanings of the word (array, may be empty), \"phrase\": if the word belongs to a phrasal verb, idiom or fixed expression in this sentence, that expression exactly as written in the sentence, else \"\", \"phrase_fa\": the Persian meaning of that expression or \"\", \"note\": one very short Persian note on usage, register or grammar here, or \"\"}. No extra text.";
    var c = await H.chatCall({ model: model, temperature: 0, messages: [{ role: "system", content: sys }, { role: "user", content: JSON.stringify({ word: word, sentence: sent }) }] });
    var o = parseObj(c);
    if (!o || (!o.fa && !o.phrase_fa)) throw new H.ApiError("پاسخ مدل قابل خواندن نبود.", String(c || "").slice(0, 300), 200);
    return { lemma: flat(o.lemma), ipa: flat(o.ipa), pos: flat(o.pos), fa: flat(o.fa), other: (Array.isArray(o.other) ? o.other : []).map(flat).filter(Boolean).slice(0, 3), phrase: flat(o.phrase), phrase_fa: flat(o.phrase_fa), note: flat(o.note), src: "llm" };
  }
  async function dictApi(word) {
    var r = await fetch("https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(word.toLowerCase()));
    if (!r.ok) throw new Error("HTTP " + r.status);
    var d = await r.json(), e = Array.isArray(d) ? d[0] : null;
    if (!e) throw new Error("empty");
    var ipa = e.phonetic || ((e.phonetics || []).filter(function (p) { return p && p.text; })[0] || {}).text || "";
    var m = (e.meanings || [])[0] || {}, def = ((m.definitions || [])[0] || {}).definition || "";
    var POS = { noun: "اسم", verb: "فعل", adjective: "صفت", adverb: "قید", preposition: "حرف اضافه", pronoun: "ضمیر", conjunction: "حرف ربط", interjection: "صوت" };
    return { lemma: e.word || word, ipa: ipa, pos: POS[m.partOfSpeech] || m.partOfSpeech || "", fa: "", other: [], en: def, src: "dictapi" };
  }

  /* ======================================================================
     2. «دفترچهٔ لغت»
     ====================================================================== */
  var nb = lsGet(NB_KEY, []);
  if (!Array.isArray(nb)) nb = [];
  var DAY = 86400000, BOX_DAYS = [0, 1, 2, 4, 8, 16, 32, 64];
  function nbSave() { if (!lsSet(NB_KEY, nb)) H.toast("حافظهٔ مرورگر پر است؛ دفترچه ذخیره نشد. چند واژه را پاک یا خروجی بگیرید."); nbBadge(); }
  function nbKey(t) { return String(t || "").toLowerCase().replace(/[’']/g, "'").trim(); }
  function nbFind(term) { var k = nbKey(term); return nb.filter(function (x) { return nbKey(x.term) === k; })[0] || null; }
  function nbAdd(o) {
    var had = nbFind(o.term);
    if (had) { if (!had.fa && o.fa) { Object.assign(had, o, { id: had.id, added: had.added, box: had.box, due: had.due }); nbSave(); } return { dup: true, it: had }; }
    var it = Object.assign({ id: "w" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), added: Date.now(), box: 0, due: 0, seen: 0, ok: 0 }, o);
    nb.unshift(it); nbSave(); nbRender();
    return { dup: false, it: it };
  }
  function nbDue() { var n = Date.now(); return nb.filter(function (x) { return (x.due || 0) <= n; }); }
  function nbBadge() { var b = $("lvNbCount"); if (b) b.textContent = fa(nb.length); }

  var NB = { built: false, q: "", review: null };
  function buildNb() {
    var card = $("nbCard"); if (!card || NB.built) return;
    NB.built = true;
    card.appendChild(el("p", "x-help", "واژه‌هایی که در «یادگیری زبان» ذخیره می‌کنید، با جمله، ترجمهٔ جمله و زمانش در ویدیو. فقط روی همین دستگاه نگه داشته می‌شود؛ برای نگه‌داری یا بردن به Anki خروجی بگیرید."));
    var stat = el("p", "x-count", ""); stat.id = "nbStat"; stat.setAttribute("aria-live", "polite"); card.appendChild(stat);
    var acts = el("div", "x-btns");
    var bRev = btn("مرور کارت‌ها", "x-primary"), bCsv = btn("دانلود CSV"), bAnki = btn("دانلود Anki (TSV)"), bClr = btn("پاک کردن همه", "btn x-btn x-danger");
    bRev.id = "nbReview";
    [bRev, bCsv, bAnki, bClr].forEach(function (b) { acts.appendChild(b); });
    card.appendChild(acts);
    var note = el("p", "x-note", ""); note.id = "nbNote"; note.hidden = true; card.appendChild(note);
    var sl = el("label", "x-field"); sl.appendChild(el("span", null, "جستجو"));
    var si = el("input", "x-input"); si.type = "search"; si.id = "nbSearch"; si.placeholder = "واژه، معنی یا جمله"; si.dir = "auto";
    sl.appendChild(si); card.appendChild(sl);
    var rev = el("div", "nb-rev"); rev.id = "nbRev"; rev.hidden = true; card.appendChild(rev);
    var list = el("div", "nb-list"); list.id = "nbList"; card.appendChild(list);
    si.addEventListener("input", function () { NB.q = si.value.trim().toLowerCase(); nbRender(); });
    bCsv.addEventListener("click", function () { if (!nb.length) { H.toast("دفترچه خالی است."); return; } H.download(new Blob(["\ufeff" + nbCsv()], { type: "text/csv;charset=utf-8" }), "zirnevis-vocab.csv", note, "اگر دانلود شروع نشد، دوباره بزنید."); });
    bAnki.addEventListener("click", function () { if (!nb.length) { H.toast("دفترچه خالی است."); return; } H.download(new Blob([nbAnki()], { type: "text/tab-separated-values;charset=utf-8" }), "zirnevis-anki.txt", note, "اگر دانلود شروع نشد، دوباره بزنید."); note.hidden = false; note.textContent = "در Anki: File › Import و همین فایل را انتخاب کنید؛ ستون‌ها (روی کارت، پشت کارت، برچسب) خودکار شناخته می‌شوند."; });
    bClr.addEventListener("click", function () {
      if (!nb.length) return;
      var go = function (ok) { if (!ok) return; nb = []; nbSave(); nbRender(); H.toast("دفترچهٔ لغت پاک شد."); };
      if (window.ZUI && ZUI.confirm) ZUI.confirm("همهٔ " + fa(nb.length) + " واژهٔ دفترچه پاک شود؟ این کار برنمی‌گردد.", { title: "پاک کردن دفترچه", ok: "پاک کن", danger: true }).then(go);
      else go(window.confirm("دفترچه پاک شود؟"));
    });
    bRev.addEventListener("click", function () { startReview(); });
    list.addEventListener("click", function (e) {
      var b = e.target.closest ? e.target.closest("[data-act]") : null; if (!b) return;
      var row = b.closest(".nb-row"), it = nb.filter(function (x) { return x.id === row.dataset.id; })[0]; if (!it) return;
      var a = b.dataset.act;
      if (a === "say") speak(it.term, it.lang || "en", 0.9);
      else if (a === "del") { nb = nb.filter(function (x) { return x !== it; }); nbSave(); nbRender(); }
      else if (a === "go") {
        if (it.src && it.src !== H.fileName()) H.toast("این واژه از «" + it.src + "» است؛ آن ویدیو الان باز نیست.");
        H.showTab("learn");
        setTimeout(function () { seekTo(it.t || 0, false); }, 120);
      }
    });
    nbRender();
  }
  function nbRender() {
    nbBadge();
    var list = $("nbList"), stat = $("nbStat"); if (!list) return;
    var due = nbDue().length;
    if (stat) stat.textContent = nb.length ? fa(nb.length) + " واژه · " + (due ? fa(due) + " کارت برای مرور امروز" : "امروز مروری نمانده") : "هنوز واژه‌ای ذخیره نشده. در «یادگیری زبان» روی واژه بزنید و «افزودن به دفترچه» را انتخاب کنید.";
    var rb = $("nbReview"); if (rb) { rb.textContent = due ? "مرور کارت‌ها (" + fa(due) + ")" : "مرور همه"; rb.disabled = !nb.length; }
    list.textContent = "";
    var q = NB.q, shown = nb.filter(function (x) { return !q || [x.term, x.fa, x.sent, x.sentFa, x.lemma].join(" ").toLowerCase().indexOf(q) >= 0; });
    shown.slice(0, 400).forEach(function (it) {
      var r = el("div", "nb-row"); r.dataset.id = it.id;
      var top = el("div", "nb-row__top");
      var t = el("b", "nb-row__term", it.term); t.dir = "ltr"; top.appendChild(t);
      if (it.ipa) { var i = el("span", "x-mono nb-row__ipa", it.ipa); i.dir = "ltr"; top.appendChild(i); }
      var s = btn("🔊", "btn x-btn x-ghost nb-mini", "تلفظ"); s.dataset.act = "say"; top.appendChild(s);
      var g = btn("▶ " + fa(stamp(it.t)), "btn x-btn x-ghost nb-mini", "رفتن به همین جمله در ویدیو"); g.dataset.act = "go"; top.appendChild(g);
      var d = btn("حذف", "btn x-btn x-ghost nb-mini", "حذف از دفترچه"); d.dataset.act = "del"; top.appendChild(d);
      r.appendChild(top);
      r.appendChild(el("p", "nb-row__fa", [it.fa, it.pos].filter(Boolean).join(" · ") + (it.phrase ? " — " + it.phrase + (it.phraseFa ? ": " + it.phraseFa : "") : "")));
      if (it.sent) { var p = el("p", "nb-row__sent"); p.dir = "ltr"; markIn(p, it.sent, it.term); r.appendChild(p); }
      if (it.sentFa) r.appendChild(el("p", "nb-row__sentfa", it.sentFa));
      if (it.src) r.appendChild(el("p", "x-help", it.src + (it.box ? " · جعبهٔ " + fa(it.box) : "")));
      list.appendChild(r);
    });
    if (shown.length > 400) list.appendChild(el("p", "x-help", "فقط ۴۰۰ مورد اول نشان داده شد؛ برای دیدن بقیه جستجو کنید."));
  }
  function csvCell(x) { x = String(x == null ? "" : x); return /[",\n\r]/.test(x) ? "\"" + x.replace(/"/g, "\"\"") + "\"" : x; }
  function nbCsv() {
    var rows = [["term", "lemma", "ipa", "part_of_speech", "meaning_fa", "other_meanings", "phrase", "phrase_fa", "note", "sentence", "sentence_fa", "time", "source", "added"]];
    nb.forEach(function (x) { rows.push([x.term, x.lemma, x.ipa, x.pos, x.fa, (x.other || []).join("؛ "), x.phrase, x.phraseFa, x.note, x.sent, x.sentFa, stamp(x.t), x.src, new Date(x.added || 0).toISOString().slice(0, 10)]); });
    return rows.map(function (r) { return r.map(csvCell).join(","); }).join("\r\n") + "\r\n";
  }
  function h(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }).replace(/[\t\r\n]+/g, " "); }
  function hiTerm(sent, term) {
    var out = "", done = false, lw = String(term).toLowerCase();
    String(sent || "").split(WORD_RE).forEach(function (x, k) { if (!x) return; if (k % 2 === 1 && !done && x.toLowerCase() === lw) { out += "<b>" + h(x) + "</b>"; done = true; } else out += h(x); });
    return out;
  }
  function nbAnki() {
    var lines = ["#separator:tab", "#html:true", "#columns:Front\tBack\tTags", "#tags column:3"];
    nb.forEach(function (x) {
      var front = "<div style=\"font-size:1.4em\"><b>" + h(x.term) + "</b></div>" + (x.ipa ? "<div>" + h(x.ipa) + "</div>" : "") + (x.sent ? "<div><i>" + hiTerm(x.sent, x.term) + "</i></div>" : "");
      var back = "<div dir=\"rtl\"><b>" + h(x.fa) + "</b>" + (x.pos ? " · " + h(x.pos) : "") + "</div>" + (x.phrase ? "<div dir=\"rtl\">" + h(x.phrase) + (x.phraseFa ? ": " + h(x.phraseFa) : "") + "</div>" : "") + ((x.other || []).length ? "<div dir=\"rtl\">" + h(x.other.join("، ")) + "</div>" : "") + (x.sentFa ? "<div dir=\"rtl\">" + h(x.sentFa) + "</div>" : "") + (x.note ? "<div dir=\"rtl\"><small>" + h(x.note) + "</small></div>" : "") + (x.src ? "<div><small>" + h(x.src) + " " + h(stamp(x.t)) + "</small></div>" : "");
      lines.push(front + "\t" + back + "\tzirnevis " + h(x.lang || "en"));
    });
    return lines.join("\n") + "\n";
  }
  /* Leitner review: «بلد بودم» moves a card one box up (1, 2, 4, 8… days), «بلد نبودم» back to box 0 (again in 10 minutes) */
  function startReview() {
    var due = nbDue();
    var q = (due.length ? due : nb.slice()).slice();
    for (var i = q.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = q[i]; q[i] = q[j]; q[j] = t; }
    q = q.slice(0, 30);
    if (!q.length) { H.toast("دفترچه خالی است."); return; }
    NB.review = { q: q, i: 0, ok: 0, n: q.length };
    $("nbRev").hidden = false; $("nbList").hidden = true;
    revCard();
  }
  function revCard() {
    var R = NB.review, box = $("nbRev"); if (!R || !box) return;
    box.textContent = "";
    if (R.i >= R.q.length) {
      box.appendChild(el("p", "nb-rev__done", "مرور تمام شد: " + fa(R.ok) + " از " + fa(R.n) + " را بلد بودید."));
      var b = btn("بازگشت به فهرست", "x-primary"); box.appendChild(b);
      b.addEventListener("click", endReview);
      nbRender(); return;
    }
    var it = R.q[R.i];
    box.appendChild(el("p", "x-count", "کارت " + fa(R.i + 1) + " از " + fa(R.n)));
    var front = el("div", "nb-card");
    var t = el("p", "nb-card__term", it.term); t.dir = "ltr"; front.appendChild(t);
    if (it.ipa) { var ip = el("p", "x-mono nb-card__ipa", it.ipa); ip.dir = "ltr"; front.appendChild(ip); }
    if (it.sent) { var s = el("p", "nb-card__sent"); s.dir = "ltr"; markIn(s, it.sent, it.term); front.appendChild(s); }
    var back = el("div", "nb-card__back"); back.hidden = true;
    back.appendChild(el("p", "nb-card__fa", [it.fa, it.pos].filter(Boolean).join(" · ")));
    if (it.phrase) back.appendChild(el("p", "x-help", it.phrase + (it.phraseFa ? ": " + it.phraseFa : "")));
    if ((it.other || []).length) back.appendChild(el("p", "x-help", "معنی‌های دیگر: " + it.other.join("، ")));
    if (it.sentFa) back.appendChild(el("p", "nb-card__sentfa", it.sentFa));
    front.appendChild(back);
    box.appendChild(front);
    var acts = el("div", "x-btns nb-rev__acts");
    var say = btn("🔊"), show = btn("نمایش معنی", "x-primary"), no = btn("بلد نبودم"), hard = btn("سخت بود"), yes = btn("بلد بودم", "x-primary"), stop = btn("پایان مرور");
    [no, hard, yes].forEach(function (b) { b.hidden = true; });
    [say, show, no, hard, yes, stop].forEach(function (b) { acts.appendChild(b); });
    box.appendChild(acts);
    say.addEventListener("click", function () { speak(it.term, it.lang || "en", 0.9); });
    show.addEventListener("click", function () { back.hidden = false; show.hidden = true; [no, hard, yes].forEach(function (b) { b.hidden = false; }); yes.focus(); });
    function grade(g) {
      it.seen = (it.seen || 0) + 1;
      if (g === 2) { it.ok = (it.ok || 0) + 1; it.box = Math.min(BOX_DAYS.length - 1, (it.box || 0) + 1); it.due = Date.now() + BOX_DAYS[it.box] * DAY; R.ok++; }
      else if (g === 1) { it.due = Date.now() + DAY; }
      else { it.box = 0; it.due = Date.now() + 10 * 60000; }
      nbSave(); R.i++; revCard();
    }
    no.addEventListener("click", function () { grade(0); });
    hard.addEventListener("click", function () { grade(1); });
    yes.addEventListener("click", function () { grade(2); });
    stop.addEventListener("click", endReview);
    setTimeout(function () { try { show.focus({ preventScroll: true }); } catch (e) { zfQuiet(e); } }, 30);
  }
  function endReview() { NB.review = null; $("nbRev").hidden = true; $("nbList").hidden = false; nbRender(); }

  /* ======================================================================
     3. «زیرنویس زنده»
     ====================================================================== */
  var LIVE_KEY = "zf-live", LIVE_LAST = "zf-live-last", SR = 16000;
  var lcfg = Object.assign({ src: "mic", sec: 6, lang: "", tr: true, size: 34, show: "both" }, lsGet(LIVE_KEY, {}));
  var L = { on: false, stream: null, ac: null, node: null, sink: null, parts: [], len: 0, pos: 0, frac: 0, at: 0, queue: [], busy: false, hist: lsGet(LIVE_LAST, []), timer: null, wake: null, nReq: 0, secSent: 0, errs: 0, built: false, ctx: [] };
  if (!Array.isArray(L.hist)) L.hist = [];
  function saveL() { lsSet(LIVE_KEY, lcfg); }
  var isNative = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  var canTab = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !isNative && !/Android|iPhone|iPad/i.test(navigator.userAgent || "");
  function buildLive() {
    var card = $("liveCard"); if (!card || L.built) return;
    L.built = true;
    card.appendChild(el("p", "x-help", "صدای اطراف (میکروفون) هر چند ثانیه با سرویس گفتار به متنِ «تنظیمات › سرویس‌دهنده» به متن و بعد به فارسی تبدیل می‌شود و درشت نشان داده می‌شود. هر تکه یک درخواست است و هزینهٔ همان سرویس را دارد؛ تکه‌های ساکت فرستاده نمی‌شوند."));
    var row = el("div", "x-row3");
    function sel(label, id, opts, val) {
      var l = el("label", "x-field"); l.appendChild(el("span", null, label));
      var s = el("select", "x-select"); s.id = id;
      opts.forEach(function (o) { var op = el("option", null, o[1]); op.value = o[0]; s.appendChild(op); });
      s.value = String(val); l.appendChild(s); row.appendChild(l); return s;
    }
    var srcOpts = [["mic", "میکروفون"]]; if (canTab) srcOpts.push(["tab", "صدای یک زبانه یا صفحه (کامپیوتر)"]);
    var sSrc = sel("منبع صدا", "liveSrc", srcOpts, canTab ? lcfg.src : "mic");
    var sSec = sel("طول هر تکه", "liveSec", [["4", "۴ ثانیه (سریع‌تر)"], ["6", "۶ ثانیه"], ["8", "۸ ثانیه (دقیق‌تر)"]], lcfg.sec);
    var lo = [["", "تشخیص خودکار"]]; Object.keys(LANGS).forEach(function (k) { lo.push([k, LANGS[k][0]]); });
    var sLang = sel("زبان گوینده", "liveLang", lo, lcfg.lang);
    card.appendChild(row);
    var row2 = el("div", "x-row3");
    var trL = el("label", "x-check"), trI = el("input"); trI.type = "checkbox"; trI.id = "liveTr"; trI.checked = lcfg.tr !== false; trL.appendChild(trI); trL.appendChild(doc.createTextNode(" ترجمه به فارسی")); row2.appendChild(trL);
    var szL = el("label", "x-field"); szL.appendChild(el("span", null, "اندازهٔ نوشته"));
    var szI = el("input", "x-range"); szI.type = "range"; szI.min = 18; szI.max = 72; szI.step = 2; szI.value = lcfg.size; szI.id = "liveSize"; szL.appendChild(szI); row2.appendChild(szL);
    card.appendChild(row2);
    var acts = el("div", "x-btns");
    var bGo = btn("شروع", "x-primary"), bFs = btn("تمام‌صفحه"), bSrt = btn("ذخیرهٔ SRT"), bTxt = btn("کپی متن"), bClr = btn("پاک کردن تاریخچه", "btn x-btn x-danger");
    bGo.id = "liveGo";
    var fmt = el("select", "x-select"); fmt.id = "liveFmt"; fmt.setAttribute("aria-label", "متن SRT");
    [["fa", "SRT فارسی"], ["src", "SRT متن اصلی"], ["both", "SRT دوزبانه"]].forEach(function (o) { var op = el("option", null, o[1]); op.value = o[0]; fmt.appendChild(op); });
    [bGo, bFs, fmt, bSrt, bTxt, bClr].forEach(function (b) { acts.appendChild(b); });
    card.appendChild(acts);
    var st = el("p", "x-status", "آماده."); st.id = "liveStatus"; st.setAttribute("aria-live", "polite"); card.appendChild(st);
    var er = el("div", "x-error"); er.id = "liveError"; er.setAttribute("role", "alert"); er.hidden = true; card.appendChild(er);
    var note = el("p", "x-note"); note.id = "liveNote"; note.hidden = true; card.appendChild(note);
    var stage = el("div", "live-stage"); stage.id = "liveStage";
    var lvl = el("i", "live-level"); lvl.id = "liveLevel"; stage.appendChild(lvl);
    var o1 = el("p", "live-src"); o1.id = "liveSrcTxt"; o1.dir = "auto";
    var o2 = el("p", "live-fa"); o2.id = "liveFaTxt"; o2.dir = "rtl";
    o2.textContent = "برای شروع «شروع» را بزنید.";
    stage.appendChild(o1); stage.appendChild(o2);
    card.appendChild(stage);
    card.appendChild(el("h3", "x-card__title live-hh", "تاریخچه"));
    var hist = el("div", "live-hist"); hist.id = "liveHist"; card.appendChild(hist);
    var lim = el("details", "x-fold");
    lim.appendChild(el("summary", null, "محدودیت‌ها"));
    var lb = el("div", "x-fold__body");
    [
      "تأخیر: هر تکه بعد از تمام شدنش فرستاده می‌شود؛ متن حدود " + "۲ تا ۵ ثانیه بعد از گفته شدن (بسته به سرویس) می‌رسد.",
      isNative ? "در اپ اندروید فقط میکروفون کار می‌کند. گرفتن مستقیم صدای اپ‌های دیگر (MediaProjection) در این نسخه نیست؛ صدای گوشی را با بلندگو پخش کنید تا میکروفون بشنود. وقتی برنامه به پس‌زمینه برود یا صفحه خاموش شود ضبط می‌ایستد." : "روی گوشی فقط میکروفون در دسترس است. در کروم و اج کامپیوتر می‌توانید «صدای یک زبانه یا صفحه» را انتخاب کنید و هنگام اشتراک گذاشتن، تیک «اشتراک صدا» را بزنید.",
      "برای Gemini و مدل‌های صوتی دیگر (روش «مدل صوتی») متن اصلی برنمی‌گردد و فقط ترجمه نشان داده می‌شود.",
      "اگر «گفتار به متن آفلاین (روی گوشی)» یا سرویس گفتار دیگری در «تنظیمات» انتخاب شده باشد، همان به کار می‌رود (آفلاین روی گوشی کندتر است؛ تکهٔ ۸ ثانیه‌ای بهتر است)."
    ].forEach(function (t) { lb.appendChild(el("p", "x-help", t)); });
    lim.appendChild(lb); card.appendChild(lim);

    function upCfg() { lcfg.src = sSrc.value; lcfg.sec = +sSec.value || 6; lcfg.lang = sLang.value; lcfg.tr = trI.checked; lcfg.size = +szI.value || 34; saveL(); styleStage(); }
    [sSrc, sSec, sLang, trI, szI].forEach(function (x) { x.addEventListener("change", upCfg); });
    szI.addEventListener("input", upCfg);
    bGo.addEventListener("click", function () { if (L.on) liveStop(); else liveStart(); });
    bFs.addEventListener("click", function () { try { if (doc.fullscreenElement) doc.exitFullscreen(); else (stage.requestFullscreen || stage.webkitRequestFullscreen).call(stage); } catch (e) { H.toast("مرورگر اجازهٔ تمام‌صفحه نداد."); } });
    bSrt.addEventListener("click", function () {
      if (!L.hist.length) { H.toast("هنوز متنی ثبت نشده."); return; }
      var name = "live-" + new Date(L.hist[0].day || Date.now()).toISOString().slice(0, 16).replace(/[T:]/g, "-") + (fmt.value === "fa" ? "-fa" : fmt.value === "src" ? "-src" : "-dual") + ".srt";
      H.download(new Blob(["\ufeff" + liveSrt(fmt.value)], { type: "application/x-subrip;charset=utf-8" }), name, note, "اگر دانلود شروع نشد، «کپی متن» را بزنید.");
    });
    bTxt.addEventListener("click", function () {
      var t = L.hist.map(function (x) { return "[" + stamp(x.start) + "] " + [x.src, x.fa].filter(Boolean).join("\n"); }).join("\n\n");
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(function () { H.toast("متن کپی شد."); }, function () { H.toast("کپی ممکن نشد."); });
    });
    bClr.addEventListener("click", function () { L.hist = []; lsSet(LIVE_LAST, L.hist); renderHist(); $("liveSrcTxt").textContent = ""; $("liveFaTxt").textContent = ""; });
    styleStage(); renderHist();
  }
  function styleStage() { var s = $("liveStage"); if (s) s.style.setProperty("--live-fs", (lcfg.size || 34) + "px"); }
  function lstat(t) { var s = $("liveStatus"); if (s) s.textContent = t; }
  function lerr(t) { var e = $("liveError"); if (!e) return; e.hidden = !t; e.textContent = t || ""; }
  function renderHist() {
    var box = $("liveHist"); if (!box) return;
    box.textContent = "";
    L.hist.slice().reverse().slice(0, 300).forEach(function (x) {
      var r = el("div", "live-row");
      r.appendChild(el("span", "x-mono live-row__t", fa(stamp(x.start))));
      var c = el("div", "live-row__c");
      if (x.src) { var p = el("p", "live-row__src", x.src); p.dir = "auto"; c.appendChild(p); }
      if (x.fa) { var q = el("p", "live-row__fa", x.fa); q.dir = "rtl"; c.appendChild(q); }
      r.appendChild(c); box.appendChild(r);
    });
  }
  function srtT(t) { t = Math.max(0, t); var ms = Math.round(t * 1000), hh = Math.floor(ms / 3600000), mm = Math.floor(ms / 60000) % 60, ss = Math.floor(ms / 1000) % 60, r = ms % 1000; function p(n, w) { n = String(n); while (n.length < w) n = "0" + n; return n; } return p(hh, 2) + ":" + p(mm, 2) + ":" + p(ss, 2) + "," + p(r, 3); }
  function liveSrt(kind) {
    var n = 0;
    return L.hist.map(function (x) {
      var t = kind === "src" ? x.src : kind === "fa" ? x.fa || x.src : [x.src, x.fa].filter(Boolean).join("\n");
      if (!t) return "";
      n++;
      return n + "\n" + srtT(x.start) + " --> " + srtT(Math.max(x.end, x.start + 0.8)) + "\n" + t + "\n";
    }).filter(Boolean).join("\n");
  }
  function liveReady() {
    var stt = H.sttEff(), tr = H.trM(), m = H.mode();
    /* «گفتار به متن آفلاین (روی گوشی)» (zf-bg.js): no key needed for speech; translation only when the profile is ready */
    var dev = false; try { dev = !!(stt && window.zfBg && window.zfBg.isDevModel && window.zfBg.isDevModel(stt)); } catch (e) { zfQuiet(e); }
    if (dev) return { kind: "stt", stt: stt, tr: tr && !H.apiReady(tr) ? tr : "", dev: true };
    if (stt && H.isSpeechModel(stt) && m !== "chat") { var w = H.apiReady(stt); return w ? { err: w } : { kind: "stt", stt: stt, tr: tr }; }
    if (tr && !/deepseek/i.test(tr)) { var w2 = H.apiReady(tr); return w2 ? { err: w2 } : { kind: "chat", tr: tr }; }
    if (stt && H.isSpeechModel(stt)) { var w3 = H.apiReady(stt); return w3 ? { err: w3 } : { kind: "stt", stt: stt, tr: tr }; }
    return { err: "مدل گفتار به متن (مثل whisper-large-v3-turbo) یا یک مدل صوتی (مثل Gemini) را در «تنظیمات › سرویس‌دهنده» انتخاب کنید." };
  }
  async function liveStart() {
    lerr("");
    if (S.busy) { lerr("یک کار ساخت زیرنویس در جریان است؛ اول تمام یا لغو شود."); return; }
    var rd = liveReady();
    if (rd.err) { lerr(rd.err); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { lerr("این مرورگر دسترسی به میکروفون ندارد (صفحه باید با https باز شده باشد)."); return; }
    var stream;
    try {
      if (lcfg.src === "tab" && canTab) {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
        stream.getVideoTracks().forEach(function (t) { t.stop(); });
        if (!stream.getAudioTracks().length) { lerr("صدایی همراه اشتراک نیامد. دوباره «شروع» را بزنید و هنگام انتخاب زبانه، تیک «اشتراک صدای زبانه» را بزنید."); return; }
      } else stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (e) {
      var n = e && e.name;
      lerr(n === "NotAllowedError" || n === "SecurityError" ? "اجازهٔ دسترسی به میکروفون داده نشد. از تنظیمات مرورگر یا برنامه، دسترسی میکروفون را برای این صفحه روشن کنید." : n === "NotFoundError" ? "میکروفونی پیدا نشد." : "میکروفون باز نشد: " + String((e && e.message) || e));
      return;
    }
    var AC = window.AudioContext || window.webkitAudioContext;
    var ac = new AC();
    try { if (ac.state === "suspended") await ac.resume(); } catch (e) { zfQuiet(e); }
    var src = ac.createMediaStreamSource(stream), node = ac.createScriptProcessor(4096, 1, 1), sink = ac.createGain();
    sink.gain.value = 0;
    var ratio = ac.sampleRate / SR;
    node.onaudioprocess = function (ev) {
      if (!L.on) return;
      var x = ev.inputBuffer.getChannelData(0), n = Math.floor((x.length - L.frac) / ratio), out = new Float32Array(Math.max(0, n)), pk = 0;
      for (var i = 0; i < n; i++) { var p = L.frac + i * ratio, k = Math.floor(p), f = p - k, a = x[k], b = k + 1 < x.length ? x[k + 1] : a; out[i] = a + (b - a) * f; var ab = Math.abs(out[i]); if (ab > pk) pk = ab; }
      L.frac = L.frac + n * ratio - x.length;
      if (L.frac < 0) L.frac = 0;
      L.parts.push(out); L.len += out.length;
      var lv = $("liveLevel"); if (lv) lv.style.transform = "scaleX(" + Math.min(1, pk * 3).toFixed(2) + ")";
    };
    src.connect(node); node.connect(sink); sink.connect(ac.destination);
    Object.assign(L, { on: true, stream: stream, ac: ac, node: node, sink: sink, srcNode: src, parts: [], len: 0, pos: 0, frac: 0, queue: [], at: Date.now(), nReq: 0, secSent: 0, errs: 0, ctx: [] });
    if (L.hist.length && L.hist[0].day && Date.now() - L.hist[0].day > 3600000) L.hist = [];
    L.off = L.hist.length ? L.hist[L.hist.length - 1].end + 1 : 0;
    if (!L.hist.length) L.day = Date.now();
    stream.getTracks().forEach(function (t) { t.addEventListener("ended", function () { if (L.on) { liveStop(); lstat("منبع صدا بسته شد."); } }); });
    try { if (navigator.wakeLock && navigator.wakeLock.request) L.wake = await navigator.wakeLock.request("screen"); } catch (e) { zfQuiet(e); }
    L.timer = setInterval(liveCut, 250);
    $("liveGo").textContent = "توقف";
    $("liveStage").classList.add("is-on");
    $("liveFaTxt").textContent = "در حال شنیدن…"; $("liveSrcTxt").textContent = "";
    lstat("در حال شنیدن · " + (rd.kind === "stt" ? "گفتار: " + (rd.dev ? "آفلاین روی گوشی (" + rd.stt + ")" : rd.stt) + (lcfg.tr ? " · ترجمه: " + (rd.tr || "بدون ترجمه (کلید یا مدل ترجمه تنظیم نیست)") : "") : "مدل صوتی: " + rd.tr));
    H.logRun("زیرنویس زنده شروع شد (" + (lcfg.src === "tab" ? "صدای زبانه" : "میکروفون") + ").");
  }
  function liveStop() {
    if (!L.on && !L.stream) return;
    L.on = false;
    clearInterval(L.timer); L.timer = null;
    if (L.len > SR * 1.2) liveCut(true);
    try { L.node.disconnect(); L.srcNode.disconnect(); L.sink.disconnect(); } catch (e) { zfQuiet(e); }
    try { L.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { zfQuiet(e); }
    try { L.ac.close(); } catch (e) { zfQuiet(e); }
    try { if (L.wake) L.wake.release(); } catch (e) { zfQuiet(e); }
    L.stream = null; L.ac = null; L.wake = null;
    var g = $("liveGo"); if (g) g.textContent = "شروع";
    var st = $("liveStage"); if (st) st.classList.remove("is-on");
    lstat("متوقف شد · " + fa(L.nReq) + " درخواست، " + fa(Math.round(L.secSent)) + " ثانیه صدا فرستاده شد.");
    H.logRun("زیرنویس زنده متوقف شد: " + L.nReq + " درخواست، " + Math.round(L.secSent) + " ثانیه صدا.");
  }
  function takeSamples(n) {
    var out = new Float32Array(n), o = 0;
    while (o < n && L.parts.length) {
      var p = L.parts[0], need = n - o;
      if (p.length <= need) { out.set(p, o); o += p.length; L.parts.shift(); }
      else { out.set(p.subarray(0, need), o); L.parts[0] = p.subarray(need); o += need; }
    }
    L.len -= n; L.pos += n;
    return out;
  }
  function peekAll() { var out = new Float32Array(L.len), o = 0; L.parts.forEach(function (p) { out.set(p, o); o += p.length; }); return out; }
  /* cut at the quietest 30 ms in the last 1.5 s of the window, so a word is not split between two requests */
  function liveCut(final) {
    var want = (lcfg.sec || 6) * SR;
    if (!final && L.len < want) return;
    var all = peekAll(), cut = all.length;
    if (!final) {
      var F = Math.round(SR * 0.03), from = Math.max(F, want - Math.round(SR * 1.5)), best = want, bv = Infinity;
      for (var o = from; o + F <= Math.min(all.length, want + SR * 0.5); o += F) { var e = 0; for (var i = 0; i < F; i++) e += all[o + i] * all[o + i]; if (e < bv) { bv = e; best = o + F / 2; } }
      cut = Math.round(best);
    }
    var start = L.pos / SR;
    var x = takeSamples(cut), sum = 0, pk = 0;
    for (var k = 0; k < x.length; k++) { sum += x[k] * x[k]; var a = Math.abs(x[k]); if (a > pk) pk = a; }
    var rms = Math.sqrt(sum / Math.max(1, x.length));
    if (rms < 0.004 || pk < 0.02) { if (L.on) lstat("در حال شنیدن · سکوت (فرستاده نشد)"); return; }
    L.queue.push({ x: x, start: start, end: start + x.length / SR });
    livePump();
  }
  var HALLU = /^(thank you\.?|thanks for watching[.!]?|you|bye\.?|\.+|subtitles by.*|♪+|\[music\]|\[silence\]|زیرنویس.*|ممنون که تماشا کردید.?)$/i;
  async function livePump() {
    if (L.busy) return;
    L.busy = true;
    try {
      while (L.queue.length) {
        /* a backlog (slow network): send what is waiting as one piece rather than falling further behind */
        var q = L.queue.splice(0, L.queue.length), x;
        if (q.length === 1) x = q[0].x;
        else { var n = q.reduce(function (a, b) { return a + b.x.length; }, 0); x = new Float32Array(n); var o = 0; q.forEach(function (p) { x.set(p.x, o); o += p.x.length; }); }
        var piece = { start: q[0].start, end: q[q.length - 1].end };
        await liveOne(x, piece);
      }
    } finally { L.busy = false; }
  }
  async function liveOne(x, piece) {
    var rd = liveReady();
    if (rd.err) { lerr(rd.err); liveStop(); return; }
    freeCancel();
    var dur = x.length / SR, lang = lcfg.lang || "", t0 = Date.now(), srcT = "", faT = "";
    L.nReq++; L.secSent += dur;
    if (L.on) lstat("در حال تبدیل تکهٔ " + fa(L.nReq) + "…");
    try {
      if (rd.kind === "stt") {
        var r = await H.transcribe(H.wavBlob(x, SR), "live.wav", rd.stt, lang, dur, null, false);
        srcT = flat((r || []).map(function (s) { return s.text; }).join(" "));
        if (HALLU.test(srcT)) srcT = "";
        if (srcT && lcfg.tr && rd.tr && H.tgt() && !/[\u0600-\u06FF]/.test(srcT)) {
          freeCancel();
          var prev = L.ctx.slice(-3).map(function (c) { return { source: c.src, persian: c.fa }; });
          var tr = await H.translateBatch([srcT], rd.tr, null, prev);
          faT = flat(tr.arr ? tr.arr[0] : String(tr.raw || "").replace(/```(?:json)?/gi, "").replace(/^\s*\[\s*"?|"?\s*\]\s*$/g, ""));
        }
      } else {
        var arr = await H.audioChatSplit(x, rd.tr, lang, null, null, SR);
        faT = flat((arr || []).map(function (s) { return s && (s.text || s.translation) || ""; }).join(" "));
        if (HALLU.test(faT)) faT = "";
      }
      L.errs = 0; lerr("");
    } catch (e) {
      L.errs++;
      lerr("تکهٔ " + fa(L.nReq) + " تبدیل نشد: " + errText(e));
      var st = e && e.status;
      if (st === 401 || st === 402 || st === 403 || L.errs >= 4) { liveStop(); lstat("به‌خاطر خطای پشت سر هم متوقف شد."); }
      return;
    }
    if (!srcT && !faT) { if (L.on) lstat("در حال شنیدن · گفتاری شنیده نشد"); return; }
    var item = { start: L.off + piece.start, end: L.off + piece.end, src: srcT, fa: faT, day: L.day || Date.now() };
    L.hist.push(item); L.ctx.push(item);
    if (L.hist.length > 2000) L.hist.splice(0, L.hist.length - 2000);
    lsSet(LIVE_LAST, L.hist);
    var a = $("liveSrcTxt"), b = $("liveFaTxt");
    /* the big line is the translation; without one (translation off or not set up) the heard text itself */
    if (a) a.textContent = faT ? srcT : "";
    if (b) b.textContent = faT || srcT;
    renderHist();
    if (L.on) lstat("در حال شنیدن · آخرین تکه در " + fa(((Date.now() - t0) / 1000).toFixed(1)).replace(".", "٫") + " ثانیه · " + fa(L.nReq) + " درخواست");
  }

  /* ---------- page hooks ---------- */
  function onPage(page) {
    var was = LV.page;
    LV.page = page === "learn";
    if (LV.page) {
      buildPanel(); renderList(); nbBadge(); LV.idx = -2;
      if (!was) requestAnimationFrame(tick);
      applyOpts();
    } else {
      closeSheet(false);
      var c = $("lvCap"); if (c) c.hidden = true;
      LV.a = LV.b = null; abShow();
    }
    if (page === "vocab") { buildNb(); nbRender(); }
    if (page === "live") buildLive();
  }
  doc.addEventListener("zf:page", function (e) { try { onPage(e.detail.page); } catch (x) { H.logRun("یادگیری زبان: " + String((x && x.message) || x)); } });
  doc.addEventListener("keydown", function (e) { if (e.key === "Escape" && LV.pop) closeSheet(); });
  doc.addEventListener("click", function (e) { if (LV.pop && !LV.pop.contains(e.target) && !(e.target.closest && e.target.closest(".lv-w"))) closeSheet(); });
  var v0 = video();
  if (v0) ["loadedmetadata", "emptied"].forEach(function (ev) { v0.addEventListener(ev, function () { LV.segKey = ""; if (LV.page) renderList(); }); });
  /* the subtitles can change under the page (open a project, translate): refresh the line list when it does */
  setInterval(function () { if (LV.page) renderList(); }, 1500);
  var cur0 = (/^#\/([a-z0-9-]+)/.exec(location.hash || "") || [])[1];
  if (cur0) { try { onPage(cur0); } catch (e) { zfQuiet(e); } }
  window.ZLV = { lookup: lookup, nbAdd: nbAdd, nb: function () { return nb; }, nbCsv: nbCsv, nbAnki: nbAnki, liveSrt: liveSrt, live: L, lv: LV, speak: speak, srcOf: srcOf, liveOne: liveOne, liveStart: liveStart, liveStop: liveStop };
})();
