/* زیرنویس فارسی — «بستهٔ مشترک مجموعه» (zf-gloss.js)
   Share a series' glossary (names and terms), its characters (name, labels, gender, تو/شما, note) and their pair rules
   with another translator or another device as one JSON or CSV file, and bring one in with a merge view:
   new entries are added, identical ones skipped, and every conflict (same term or character, different value) is
   shown side by side so the user keeps «فعلی» or takes «تازه» per row before anything changes.
   The data is the same the translation prompts already use: effGlossary() (global + series + episode) and
   charPrompt() (characters with gender and register); the card shows exactly that text under «آنچه به مدل می‌رسد».
   Library backups (file, Gist, Drive) already carry series glossaries and characters, so nothing extra is needed there. */
(function () {
  "use strict";
  var H = window.ZSY_HOST;
  if (!H || typeof document === "undefined") return;
  var doc = document, fa = H.toFa;
  function $(id) { return doc.getElementById(id); }
  function el(tag, cls, text) { var x = doc.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
  function btn(t, fn, cls) { var b = el("button", cls || "btn x-btn", t); b.type = "button"; b.addEventListener("click", fn); return b; }
  var REG = { to: "تو", shoma: "شما", mixed: "ترکیبی" }, GEN = { m: "مرد", f: "زن" };

  (function css() {
    var s = el("style"); s.id = "zglCss";
    s.textContent = ".zgl-c{display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:start}.zgl-c label{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid var(--border);border-radius:var(--r-md);cursor:pointer;font-size:var(--fs-sm);line-height:1.6;overflow-wrap:anywhere}" +
      ".zgl-c label:has(input:checked){border-color:var(--accent);background:color-mix(in srgb,var(--accent) 8%,transparent)}.zgl-c input{margin-top:4px;accent-color:var(--accent)}.zgl-c small{display:block;color:var(--text-3);font-size:var(--fs-xs)}" +
      ".zgl-pre{white-space:pre-wrap;font-size:var(--fs-sm);line-height:1.7;max-height:40vh;overflow:auto;direction:ltr;text-align:left;unicode-bidi:plaintext;background:var(--surface-2);border:1px solid var(--border);border-radius:var(--r-md);padding:10px 12px}";
    doc.head.appendChild(s);
  })();

  var card = el("section", "x-card"); card.id = "zglCard"; card.setAttribute("aria-labelledby", "h-zgl");
  card.innerHTML = '<h2 class="x-card__title" id="h-zgl">بستهٔ مشترک مجموعه</h2>' +
    '<p class="x-help">واژه‌نامهٔ یک مجموعه (اسم‌ها و اصطلاح‌ها) همراه با شخصیت‌ها (برچسب گوینده، جنسیت، تو/شما، یادداشت) و قاعده‌های خطاب بین آن‌ها را در یک فایل JSON یا CSV به مترجم دیگر یا دستگاه دیگر بدهید. هنگام ورود، تفاوت‌ها کنار هم نشان داده می‌شوند تا برای هر کدام «فعلی» یا «تازه» را انتخاب کنید.</p>' +
    '<label class="x-field"><span>مجموعه</span><select class="x-select" id="zglSer"></select></label>' +
    '<div class="x-actions"><button class="btn x-btn" id="zglJson" type="button">خروجی JSON</button><button class="btn x-btn" id="zglCsv" type="button">خروجی CSV</button>' +
    '<label class="btn x-btn x-file">ورود بسته (JSON یا CSV)<input id="zglIn" type="file" accept=".json,.csv,application/json,text/csv,text/plain" /></label></div>' +
    '<span class="x-help">CSV با ستون‌های type,term,translation,note,gender,aliases,register؛ type یکی از term، char یا pair است. CSV سادهٔ term,translation,note هم خوانده می‌شود.</span>' +
    '<p class="x-note" id="zglNote" hidden></p>' +
    '<div class="x-stack" id="zglMerge" hidden><h3 class="x-ed__label" id="zglMTitle">ادغام</h3><p class="x-count" id="zglMSum"></p><div class="x-stack" id="zglMList"></div>' +
    '<div class="x-actions"><button class="x-primary" id="zglDo" type="button">ادغام</button><button class="btn x-btn" id="zglAllNew" type="button">همه تازه</button><button class="btn x-btn" id="zglAllOld" type="button">همه فعلی</button><button class="btn x-btn" id="zglCancel" type="button">لغو</button></div></div>' +
    '<details class="x-fold" id="zglPrevFold"><summary>آنچه به مدل ترجمه می‌رسد</summary><div class="x-fold__body"><span class="x-help">واژه‌نامهٔ سراسری، مجموعه و قسمت باز (با همین اولویت) و شخصیت‌های مجموعهٔ قسمت باز، همان‌طور که در پرامپت ترجمه، بازبینی و کوتاه‌کردن می‌آیند.</span><pre class="zgl-pre" id="zglPrev"></pre></div></details>';
  var gc = $("gloCard");
  if (gc && gc.parentNode) { gc.parentNode.insertBefore(card, gc.nextSibling); gc.classList.remove("x-solo"); }
  else { var scr = $("scr-glossary"), body = scr && scr.querySelector(".x-page__body"); if (body) body.appendChild(card); else return; }

  function lib() { return H.lib(); }
  function series(id) { return (lib().series || []).filter(function (s) { return s.id === id; })[0] || null; }
  function fillSel() {
    var sel = $("zglSer"), v = sel.value, p = H.curPair(); sel.textContent = "";
    (lib().series || []).forEach(function (s) { sel.appendChild(new Option(s.name + " (" + fa(H.glossLines(s.glossary).length) + " واژه، " + fa((s.chars || []).length) + " شخصیت)", s.id)); });
    sel.appendChild(new Option("واژه‌نامهٔ سراسری (بدون شخصیت)", "__global"));
    if (Array.prototype.some.call(sel.options, function (o) { return o.value === v; })) sel.value = v; else if (p) sel.value = p.s.id;
  }
  fillSel();
  doc.addEventListener("zf:page", function (e) { if (e.detail && e.detail.page === "glossary") { fillSel(); preview(); } });
  $("zglPrevFold").addEventListener("toggle", preview);
  function preview() {
    if (!$("zglPrevFold").open) return;
    var g = [], c = "";
    try { g = H.effGlossary(); } catch (e) {}
    try { c = H.charPrompt(); } catch (e) {}
    $("zglPrev").textContent = (g.length ? "Always use this glossary: " + g.join("; ") + "." : "(واژه‌نامه خالی است)") + "\n\n" + (c ? c.trim() : "(قسمت بازی با شخصیت‌های تعریف‌شده نیست؛ شخصیت‌ها فقط وقتی قسمتی از همان مجموعه باز است و زبان مقصد فارسی است به پرامپت می‌روند.)");
  }

  /* ---------- pack ---------- */
  function pack() {
    var id = $("zglSer").value, glob = id === "__global", s = glob ? null : series(id);
    var text = glob ? lib().glossary || "" : s ? s.glossary || "" : "";
    var chars = s ? H.normChars(s.chars) : [], byId = {};
    chars.forEach(function (c) { byId[c.id] = c.name; });
    return {
      app: "zirnevis-farsi", kind: "glossary-pack", version: 1, savedAt: new Date().toISOString(), series: glob ? null : { name: s ? s.name : "" },
      glossary: H.glossLines(text).map(H.glossParse).filter(function (o) { return o.term; }).map(function (o) { return { term: o.term, tr: o.tr, note: o.note }; }),
      chars: chars.map(function (c) { return { name: c.name, al: c.al, g: c.g, reg: c.reg, note: c.note }; }),
      pairs: (s ? H.normPairs(s.pairs, chars) : []).map(function (r) { return { a: byId[r.a], b: byId[r.b], reg: r.reg, both: r.both }; })
    };
  }
  function fileBase(P) { return "glossary-pack-" + (H.cleanName(P.series ? P.series.name : "global") || "series"); }
  $("zglJson").addEventListener("click", function () {
    var P = pack();
    if (!P.glossary.length && !P.chars.length) { H.showNote($("zglNote"), "این مجموعه هنوز واژه یا شخصیتی ندارد."); return; }
    H.download(new Blob([JSON.stringify(P, null, 1)], { type: "application/json" }), fileBase(P) + ".json", $("zglNote"), "اگر دانلود شروع نشد، مرورگر این صفحه اجازهٔ دانلود نمی‌دهد.");
    H.showNote($("zglNote"), fa(P.glossary.length) + " واژه، " + fa(P.chars.length) + " شخصیت و " + fa(P.pairs.length) + " قاعدهٔ خطاب در فایل JSON رفت.");
  });
  $("zglCsv").addEventListener("click", function () {
    var P = pack(), C = H.csvCell;
    if (!P.glossary.length && !P.chars.length) { H.showNote($("zglNote"), "این مجموعه هنوز واژه یا شخصیتی ندارد."); return; }
    var rows = [["type", "term", "translation", "note", "gender", "aliases", "register"]];
    P.glossary.forEach(function (o) { rows.push(["term", o.term, o.tr, o.note, "", "", ""]); });
    P.chars.forEach(function (c) { rows.push(["char", c.name, "", c.note, c.g, c.al.join("|"), c.reg]); });
    P.pairs.forEach(function (r) { rows.push(["pair", r.a, r.b, r.both ? "both" : "", "", "", r.reg]); });
    var out = rows.map(function (r) { return r.map(C).join(","); }).join("\r\n") + "\r\n";
    H.download(new Blob(["\ufeff" + out], { type: "text/csv;charset=utf-8" }), fileBase(P) + ".csv", $("zglNote"), "اگر دانلود شروع نشد، مرورگر این صفحه اجازهٔ دانلود نمی‌دهد.");
    H.showNote($("zglNote"), fa(rows.length - 1) + " ردیف در فایل CSV رفت.");
  });

  /* ---------- read a file ---------- */
  function gNorm(v) { v = String(v || "").trim().toLowerCase(); return /^(m|male|man|مرد|آقا|مذکر)$/.test(v) ? "m" : /^(f|female|woman|زن|خانم|مونث|مؤنث)$/.test(v) ? "f" : ""; }
  function rNorm(v) { v = String(v || "").trim().toLowerCase(); return /^(to|تو|informal)$/.test(v) ? "to" : /^(shoma|شما|formal)$/.test(v) ? "shoma" : /^(mixed|ترکیبی)$/.test(v) ? "mixed" : ""; }
  function fromJson(o) {
    if (!o || typeof o !== "object") throw new Error("json");
    if (o.kind === "library" && Array.isArray(o.series)) throw new Error("library");
    var P = { name: o.series && o.series.name || "", glossary: [], chars: [], pairs: [] };
    (Array.isArray(o.glossary) ? o.glossary : typeof o.glossary === "string" ? H.glossLines(o.glossary).map(H.glossParse) : []).forEach(function (x) { var t = String(x.term || x.source || "").trim(); if (t) P.glossary.push({ term: t, tr: String(x.tr || x.translation || "").trim(), note: String(x.note || "").trim() }); });
    (Array.isArray(o.chars) ? o.chars : Array.isArray(o.characters) ? o.characters : []).forEach(function (c) { var n = String(c.name || "").trim(); if (n) P.chars.push({ name: n, al: (Array.isArray(c.al) ? c.al : String(c.al || c.aliases || "").split(/[|,،]/)).map(function (a) { return String(a).trim(); }).filter(Boolean), g: gNorm(c.g || c.gender), reg: rNorm(c.reg || c.register), note: String(c.note || "").trim() }); });
    (Array.isArray(o.pairs) ? o.pairs : []).forEach(function (r) { var reg = rNorm(r.reg); if (r.a && r.b && (reg === "to" || reg === "shoma")) P.pairs.push({ a: String(r.a), b: String(r.b), reg: reg, both: !!r.both }); });
    return P;
  }
  function fromCsv(text) {
    var rows = H.csvParse(text), P = { name: "", glossary: [], chars: [], pairs: [] };
    if (!rows.length) throw new Error("empty");
    var h = rows[0].map(function (x) { return String(x).trim().toLowerCase(); }), typed = h[0] === "type";
    if (typed || /^(term|source|واژه)$/.test(h[0])) rows.shift();
    rows.forEach(function (r) {
      var c = r.map(function (x) { return String(x == null ? "" : x).trim(); });
      if (!typed) { if (c[0]) P.glossary.push({ term: c[0], tr: c[1] || "", note: c[2] || "" }); return; }
      var t = c[0].toLowerCase();
      if (t === "term" && c[1]) P.glossary.push({ term: c[1], tr: c[2] || "", note: c[3] || "" });
      else if (t === "char" && c[1]) P.chars.push({ name: c[1], al: String(c[5] || "").split(/[|،]/).map(function (a) { return a.trim(); }).filter(Boolean), g: gNorm(c[4]), reg: rNorm(c[6]), note: c[3] || "" });
      else if (t === "pair" && c[1] && c[2]) { var reg = rNorm(c[6]); if (reg === "to" || reg === "shoma") P.pairs.push({ a: c[1], b: c[2], reg: reg, both: /^(both|true|1|دوطرفه|بله)$/i.test(c[3]) }); }
    });
    return P;
  }

  /* ---------- merge plan ---------- */
  var plan = null;
  function charKey(c) { return String(c.name || "").trim().toLowerCase(); }
  function findChar(list, c) {
    var k = charKey(c), al = (c.al || []).map(function (a) { return a.toLowerCase(); });
    return list.filter(function (x) { return charKey(x) === k; })[0] || list.filter(function (x) { return (x.al || []).some(function (a) { return a.toLowerCase() === k || al.indexOf(a.toLowerCase()) >= 0; }); })[0] || null;
  }
  function charText(c) { return [c.g ? GEN[c.g] : "", c.reg ? "خطاب: " + REG[c.reg] : "", (c.al || []).length ? "برچسب: " + c.al.join("، ") : "", c.note ? "یادداشت: " + c.note : ""].filter(Boolean).join(" · ") || "—"; }
  function makePlan(P, target) {
    var glob = target === "__global", s = glob ? null : series(target);
    var cur = H.glossLines(glob ? lib().glossary : s.glossary).map(H.glossParse), byKey = {};
    cur.forEach(function (o) { byKey[o.term.toLowerCase()] = o; });
    var G = { add: [], same: 0, conf: [] };
    var seen = {};
    P.glossary.forEach(function (o) {
      var k = o.term.toLowerCase(); if (seen[k]) return; seen[k] = 1;
      var ex = byKey[k];
      if (!ex) G.add.push(o);
      else if ((ex.tr || "") === (o.tr || "") && (!o.note || ex.note === o.note)) G.same++;
      else G.conf.push({ old: ex, neu: o, take: false });
    });
    var C = { add: [], same: 0, conf: [], skipped: glob ? P.chars.length : 0 };
    if (!glob) {
      var chars = H.normChars(s.chars);
      P.chars.forEach(function (c) {
        var ex = findChar(chars, c);
        if (!ex) { C.add.push(c); return; }
        var merged = { g: c.g || ex.g, reg: c.reg || ex.reg, note: c.note || ex.note, al: ex.al.concat(c.al.filter(function (a) { return ex.al.map(function (x) { return x.toLowerCase(); }).indexOf(a.toLowerCase()) < 0; })) };
        var diff = (c.g && ex.g && c.g !== ex.g) || (c.reg && ex.reg && c.reg !== ex.reg) || (c.note && ex.note && c.note !== ex.note);
        var adds = (c.g && !ex.g) || (c.reg && !ex.reg) || (c.note && !ex.note) || merged.al.length > ex.al.length;
        if (diff) C.conf.push({ old: ex, neu: c, take: false });
        else if (adds) C.conf.push({ old: ex, neu: c, take: true, fill: true });
        else C.same++;
      });
    }
    return { P: P, target: target, glob: glob, G: G, C: C };
  }
  function renderPlan() {
    var L = $("zglMList"); L.textContent = "";
    var G = plan.G, C = plan.C, P = plan.P;
    $("zglMTitle").textContent = "ادغام در «" + (plan.glob ? "واژه‌نامهٔ سراسری" : series(plan.target).name) + "»" + (P.name ? " از بستهٔ «" + P.name + "»" : "");
    $("zglMSum").textContent = "واژه: " + fa(G.add.length) + " تازه، " + fa(G.same) + " یکسان، " + fa(G.conf.length) + " متفاوت" + (plan.glob ? "" : " · شخصیت: " + fa(C.add.length) + " تازه، " + fa(C.same) + " یکسان، " + fa(C.conf.length) + " با تفاوت یا اطلاعات بیشتر") + (P.pairs.length && !plan.glob ? " · " + fa(P.pairs.length) + " قاعدهٔ خطاب" : "") + (C.skipped ? " · " + fa(C.skipped) + " شخصیت (واژه‌نامهٔ سراسری شخصیت ندارد)" : "");
    function choice(row, title, oldTxt, newTxt) {
      var box = el("div", "x-stack"), head = el("b", "", title); head.dir = "auto"; box.appendChild(head);
      var grid = el("div", "zgl-c"), name = "zgl" + Math.random().toString(36).slice(2);
      [[false, "فعلی", oldTxt], [true, "تازه", newTxt]].forEach(function (x) {
        var lb = el("label"), r = el("input"); r.type = "radio"; r.name = name; r.checked = row.take === x[0];
        r.addEventListener("change", function () { if (r.checked) row.take = x[0]; });
        var t = el("span"); t.appendChild(el("small", "", x[1])); t.appendChild(doc.createTextNode(x[2])); t.dir = "auto";
        lb.appendChild(r); lb.appendChild(t); grid.appendChild(lb);
      });
      row.radios = grid; box.appendChild(grid); L.appendChild(box);
    }
    G.conf.forEach(function (r) { choice(r, r.neu.term, (r.old.tr || "—") + (r.old.note ? " # " + r.old.note : ""), (r.neu.tr || "—") + (r.neu.note ? " # " + r.neu.note : "")); });
    C.conf.forEach(function (r) { choice(r, "شخصیت: " + r.old.name + (r.fill ? " (فقط اطلاعات تازه اضافه می‌شود)" : ""), charText(r.old), charText(r.neu)); });
    if (!G.conf.length && !C.conf.length) L.appendChild(el("p", "x-help", "تفاوتی نیست؛ «ادغام» فقط موارد تازه را اضافه می‌کند."));
    $("zglMerge").hidden = false;
    $("zglDo").disabled = !(G.add.length || G.conf.length || C.add.length || C.conf.length || (P.pairs.length && !plan.glob));
    $("zglMerge").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  function setAll(v) { if (!plan) return; plan.G.conf.concat(plan.C.conf).forEach(function (r) { r.take = v; }); renderPlan(); }
  $("zglAllNew").addEventListener("click", function () { setAll(true); });
  $("zglAllOld").addEventListener("click", function () { setAll(false); });
  $("zglCancel").addEventListener("click", function () { plan = null; $("zglMerge").hidden = true; H.showNote($("zglNote"), "ورود لغو شد؛ چیزی تغییر نکرد."); });

  $("zglIn").addEventListener("change", async function () {
    var f = this.files && this.files[0]; this.value = ""; if (!f) return;
    var target = $("zglSer").value;
    if (!target) { H.showNote($("zglNote"), "اول در «کتابخانه» یک مجموعه بسازید یا «واژه‌نامهٔ سراسری» را انتخاب کنید."); return; }
    try {
      var text = String(await f.text()).replace(/^\ufeff/, ""), P;
      P = /^\s*[{[]/.test(text) ? fromJson(JSON.parse(text)) : fromCsv(text);
      if (!P.glossary.length && !P.chars.length) throw new Error("empty");
      plan = makePlan(P, target); renderPlan();
      H.showNote($("zglNote"), "«" + f.name + "» خوانده شد. تفاوت‌ها را ببینید و «ادغام» را بزنید.");
    } catch (e) {
      $("zglMerge").hidden = true; plan = null;
      H.showNote($("zglNote"), String(e && e.message) === "library" ? "این فایل پشتیبان کتابخانه است؛ آن را در «کتابخانه › باز کردن کتابخانه» باز کنید." : "این فایل خوانده نشد. یک بستهٔ JSON از همین بخش یا CSV با ستون‌های type,term,translation,… بدهید.");
    }
  });

  $("zglDo").addEventListener("click", function () {
    if (!plan) return;
    var G = plan.G, C = plan.C, P = plan.P, glob = plan.glob, s = glob ? null : series(plan.target);
    if (!glob && !s) { H.showNote($("zglNote"), "این مجموعه دیگر نیست."); return; }
    var lines = H.glossLines(glob ? lib().glossary : s.glossary), nT = 0, nC = 0, nP = 0, pKeep = 0;
    G.conf.forEach(function (r) { if (!r.take) return; var k = r.neu.term.toLowerCase(); lines = lines.map(function (l) { return H.glossKey(l) === k ? H.glossFmt(r.neu) : l; }); nT++; });
    G.add.forEach(function (o) { lines.push(H.glossFmt(o)); nT++; });
    if (glob) lib().glossary = lines.join("\n"); else s.glossary = lines.join("\n");
    if (!glob) {
      s.chars = H.normChars(s.chars);
      C.conf.forEach(function (r) {
        if (!r.take) return;
        var ex = r.old, c = r.neu;
        if (r.fill) { if (!ex.g) ex.g = c.g; if (!ex.reg) ex.reg = c.reg; if (!ex.note) ex.note = c.note; }
        else { if (c.g) ex.g = c.g; if (c.reg) ex.reg = c.reg; if (c.note) ex.note = c.note; }
        c.al.forEach(function (a) { if (ex.al.map(function (x) { return x.toLowerCase(); }).indexOf(a.toLowerCase()) < 0 && charKey(ex) !== a.toLowerCase()) ex.al.push(a); });
        nC++;
      });
      C.add.forEach(function (c) { s.chars.push({ id: H.uid("c"), name: c.name, al: c.al, g: c.g, reg: c.reg, note: c.note }); nC++; });
      s.chars = H.normChars(s.chars);
      s.pairs = H.normPairs(s.pairs, s.chars);
      P.pairs.forEach(function (r) {
        var A = findChar(s.chars, { name: r.a, al: [] }), B = findChar(s.chars, { name: r.b, al: [] });
        if (!A || !B || A === B) return;
        var ex = s.pairs.filter(function (x) { return x.a === A.id && x.b === B.id; })[0];
        /* a rule the user already set is never overwritten by a file */
        if (ex) { if (ex.reg !== r.reg || ex.both !== r.both) pKeep++; }
        else { s.pairs.push({ a: A.id, b: B.id, reg: r.reg, both: r.both }); nP++; }
      });
    }
    H.libChanged();
    plan = null; $("zglMerge").hidden = true; fillSel(); preview();
    H.showNote($("zglNote"), "ادغام شد: " + fa(nT) + " واژه" + (glob ? "" : "، " + fa(nC) + " شخصیت و " + fa(nP) + " قاعدهٔ خطاب") + " اضافه یا به‌روز شد." + (pKeep ? " " + fa(pKeep) + " قاعدهٔ خطابِ متفاوت نادیده ماند چون قاعدهٔ خودتان برای همان دو شخصیت هست." : ""));
    H.logRun("بستهٔ واژه‌نامه ادغام شد: " + nT + " واژه، " + nC + " شخصیت، " + nP + " قاعده");
  });
})();
