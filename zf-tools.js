/* زیرنویس فارسی — «ابزارهای کوچک» (zf-tools.js). Reads and calls the app through window.ZTOOLS_HOST (set at the end of the app script)
   and answers the app's few hooks through window.ZTOOLS:
   1. «گزارش خطا»: ring buffer of recent errors (script errors, unhandled promises, provider/API failures with stage, profile, model,
      HTTP status, message), never a key or token (everything is passed through redact()), plus app/SW version and device; copy, share
      or send to the user's own Telegram channel (zf-telegram.js settings). Card in «تنظیمات › گزارش اجرا», a shortcut on «تنظیمات»,
      and buttons under the job error boxes.
   2. «آزمایش اتصال» per provider profile: key, model in the list, latency, audio acceptance with a tiny silent WAV; updates «پذیرش صدا» (auto).
   3. Budget: «پیش از گذشتن از بودجه بپرس» (confirm once per period) and this month's cost per project.
   4. Reading speed: Persian-aware CPS text (no ZWNJ, tags, harakat, bidi marks), list filters, «شکست متعادل خط‌ها».
   5. «نمایش درست راست‌به‌چپ در پخش‌کننده‌ها»: RLM…RLM or RLE…PDF around RTL lines of SRT exports (on by default for RTL targets).
   6. «خروجی دوزبانه»: SRT / ASS with the source line above the Persian line (ASS: two styles, Persian bigger at the bottom).
   Settings live in localStorage "zf-tools"; recent errors in "zf-errlog"; cost per project in "zf-cost-prj". */
(function () {
  "use strict";
  var H = window.ZTOOLS_HOST;
  if (!H) return;
  var doc = document, fa = H.toFa;
  function $(id) { return doc.getElementById(id); }
  function el(tag, cls, text) { var x = doc.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
  function btn(text, fn, cls) { var b = el("button", cls || "btn x-btn", text); b.type = "button"; b.addEventListener("click", fn); return b; }
  function note(n, t, bad) { if (!n) return; n.textContent = t; n.hidden = false; n.classList.toggle("is-bad", !!bad); }
  function sec(ms) { return fa((ms / 1000).toFixed(ms < 10000 ? 2 : 1)) + " ثانیه"; }
  function two(n) { return n < 10 ? "0" + n : String(n); }
  function stamp(t) { var d = new Date(t); return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) + " " + two(d.getHours()) + ":" + two(d.getMinutes()) + ":" + two(d.getSeconds()); }

  var DEF = { askOver: true, rtlOn: true, rtlMode: "rlm", biSrc: 75, biSrcColor: "#ffe9a8" };
  var cfg = (function () { var o = {}; try { o = JSON.parse(localStorage.getItem("zf-tools") || "null") || {}; } catch (e) {} return Object.assign({}, DEF, o); })();
  function save() { try { localStorage.setItem("zf-tools", JSON.stringify(cfg)); } catch (e) {} }

  /* small shared style for the new cards (kept here so app.css stays untouched by this branch) */
  (function () {
    var st = el("style");
    st.textContent = ".zt-res{display:grid;gap:4px;margin:6px 0 0;padding:0;list-style:none;font-size:var(--fs-sm)}.zt-res li{overflow-wrap:anywhere}.zt-res .is-ok{color:var(--success)}.zt-res .is-bad{color:var(--danger,#d33)}" +
      ".zt-prof{display:grid;gap:6px;padding:10px 0;border-top:1px solid var(--border)}.zt-prof:first-child{border-top:0}.zt-prof__h{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.zt-prof__h strong{flex:1 1 8em;min-width:0}" +
      ".zt-pre{max-height:40vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;text-align:start;padding:10px 12px;border-radius:var(--r-md);background:var(--surface-2);border:1px solid var(--border);font-size:var(--fs-sm);line-height:1.6;font-family:inherit}" +
      ".zt-errbtns{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.zt-errbtns .x-btn{min-height:var(--ctl-h-sm);font-size:var(--fs-sm)}";
    doc.head.appendChild(st);
  })();

  /* ================= 1. «گزارش خطا» ================= */
  var ERR_MAX = 60, errs = (function () { try { var a = JSON.parse(localStorage.getItem("zf-errlog") || "null"); return Array.isArray(a) ? a.slice(-ERR_MAX) : []; } catch (e) { return []; } })();
  var errT = 0;
  function errSave() { clearTimeout(errT); errT = setTimeout(function () { try { localStorage.setItem("zf-errlog", JSON.stringify(errs.slice(-ERR_MAX))); } catch (e) {} }, 200); }
  /* anything that looks like a key or token is removed before it is stored, shown or sent */
  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
  function redact(s) {
    s = String(s == null ? "" : s);
    if (!s) return s;
    var known = []; try { known = (H.secrets() || []).filter(function (k) { return k && k.length >= 8; }); } catch (e) {}
    try { var tg = window.ZTG && window.ZTG.cfg && window.ZTG.cfg(); if (tg && tg.token) known.push(String(tg.token).trim()); if (tg && tg.secret) known.push(String(tg.secret).trim()); } catch (e) {}
    known.sort(function (a, b) { return b.length - a.length; }).forEach(function (k) { if (k.length >= 8) s = s.replace(new RegExp(escRe(k), "g"), "[کلید حذف شد]"); });
    return s
      .replace(/(Bearer|Basic|Token)\s+[A-Za-z0-9._~+\/=-]{8,}/gi, "$1 [حذف شد]")
      .replace(/(["']?(?:api[_-]?key|x-goog-api-key|authorization|access[_-]?token|refresh[_-]?token|secret|password|token)["']?\s*[:=]\s*["']?)[^"'\s,&}\[]{4,}/gi, "$1[حذف شد]")
      .replace(/([?&](?:key|api_key|apikey|token|access_token|secret|sig|signature|auth)=)[^&\s"'#\[]+/gi, "$1[حذف شد]")
      .replace(/\/bot\d{4,}:[A-Za-z0-9_-]{20,}/g, "/bot[توکن حذف شد]")
      .replace(/\b\d{6,}:[A-Za-z0-9_-]{30,}\b/g, "[توکن حذف شد]")
      .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{10,}/g, "[کلید حذف شد]")
      .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, "[کلید حذف شد]")
      .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[کلید حذف شد]")
      .replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[کلید حذف شد]")
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, "[توکن حذف شد]")
      .replace(/\b(?=[A-Za-z0-9_]*\d)(?=[A-Za-z0-9_]*[A-Za-z])[A-Za-z0-9_]{32,}\b/g, "[؟حذف شد]");
  }
  function errAdd(o) {
    var e = { t: Date.now() };
    Object.keys(o).forEach(function (k) { if (o[k] != null && o[k] !== "") e[k] = typeof o[k] === "string" ? redact(o[k]).slice(0, 600) : o[k]; });
    var last = errs[errs.length - 1];
    if (last && last.kind === e.kind && last.msg === e.msg && last.status === e.status && e.t - last.t < 3000) { last.n = (last.n || 1) + 1; last.t = e.t; }
    else errs.push(e);
    if (errs.length > ERR_MAX) errs.splice(0, errs.length - ERR_MAX);
    errSave(); errUiSoon();
  }
  function stageNow() { try { var op = H.op(); return op ? String(op.name || "") + (op.stage ? " · " + op.stage : "") : ""; } catch (e) { return ""; } }
  function fileOf(u) { return String(u || "").split(/[?#]/)[0].split("/").pop(); }
  window.addEventListener("error", function (e) {
    if (!e) return;
    if (e.target && e.target !== window && e.target.tagName) { if (!/^(SCRIPT|LINK)$/.test(e.target.tagName)) return; errAdd({ kind: "منبع", msg: "بارگیری «" + (e.target.tagName || "").toLowerCase() + "» نشد: " + fileOf(e.target.src || e.target.href) }); return; }
    errAdd({ kind: "اسکریپت", msg: String(e.message || "نامشخص"), at: fileOf(e.filename) + (e.lineno ? ":" + e.lineno + ":" + (e.colno || 0) : ""), stack: e.error && e.error.stack ? String(e.error.stack).split("\n").slice(0, 4).join(" | ") : "", stage: stageNow() });
  }, true);
  window.addEventListener("unhandledrejection", function (e) {
    var r = e && e.reason;
    if (r && r.status === -1) return; /* a cancelled job */
    errAdd({ kind: "Promise", msg: String((r && (r.fa || r.message)) || r || "نامشخص"), raw: r && r.raw ? String(r.raw) : "", status: r && r.status ? r.status : null, stack: r && r.stack ? String(r.stack).split("\n").slice(0, 4).join(" | ") : "", stage: stageNow() });
  });
  function modelOf(init) {
    try {
      if (!init || !init.body) return "";
      if (typeof init.body === "string") { var b = JSON.parse(init.body); return String(b.model || ""); }
      if (init.body.get) return String(init.body.get("model") || "");
    } catch (e) {}
    return "";
  }
  /* hook: apiCall0 failed (it rethrows right after) */
  function apiFail(e, path, init, prof, ms) {
    if (!e || e.status === -1) return;
    var p = prof || {}, url = /^https?:\/\//i.test(path) ? path : String(p.base || "");
    errAdd({ kind: "سرویس", stage: T.testing ? "آزمایش اتصال" : stageNow(), prof: p.name || "", host: H.hostOf(url), path: String(path || "").replace(/^https?:\/\/[^/]+/i, "").split("?")[0],
      model: modelOf(init), status: e.status || 0, msg: String(e.fa || e.message || e), raw: e.raw ? String(e.raw).slice(0, 400) : "", ms: Math.round(ms || 0),
      flags: [e.quota ? "quota" : "", e.ovl ? "overloaded" : "", e.noAudio ? "no-audio" : ""].filter(Boolean).join(",") });
  }
  /* hook: showError(box) on the job screens */
  var ERR_BOX = /^(genError|rtError|burnError|modelsError|ttsError|hsError|ocrError|asError)$/;
  function onShowError(d) {
    if (!d) return;
    errAdd({ kind: "پیام خطا", box: d.id || "", msg: String(d.fa || ""), raw: String(d.raw || "").slice(0, 400), stage: stageNow() });
    if (!ERR_BOX.test(d.id || "")) return;
    setTimeout(function () {
      var box = $(d.id); if (!box || box.querySelector(".zt-errbtns")) return;
      var row = el("div", "zt-errbtns");
      row.appendChild(btn("کپی گزارش خطا", function () { copyReport(row); }));
      if (navigator.share) row.appendChild(btn("اشتراک گزارش", function () { shareReport(row); }));
      if (tgReady()) row.appendChild(btn("ارسال گزارش به تلگرام", function () { tgReport(row); }));
      box.appendChild(row);
    }, 0);
  }
  var ver = { sw: "", swAll: [], app: "", plat: "" };
  async function verLoad() {
    try { var C = window.Capacitor; ver.plat = C && C.isNativePlatform && C.isNativePlatform() ? "اندروید (Capacitor)" : (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone ? "PWA نصب‌شده" : "مرورگر"; } catch (e) { ver.plat = "مرورگر"; }
    try { if (window.caches) { var ks = await caches.keys(); ver.swAll = ks.filter(function (k) { return /^zirnevis-v\d+/.test(k); }); ver.sw = ver.swAll.sort().slice(-1)[0] || ""; } } catch (e) {}
    if (!ver.sw) { try { var r = await fetch("sw.js", { cache: "no-store" }), m = /CACHE\s*=\s*['"]([^'"]+)['"]/.exec(await r.text()); if (m) ver.sw = m[1] + " (از sw.js؛ کش آفلاین هنوز نصب نشده)"; } catch (e) {} }
    try { if (!ver.sw && navigator.serviceWorker && !navigator.serviceWorker.controller) ver.sw = "(Service worker فعال نیست)"; } catch (e) {}
    try { var A = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App; if (A && A.getInfo) { var i = await A.getInfo(); ver.app = (i.version || "") + (i.build ? " (" + i.build + ")" : ""); } } catch (e) {}
  }
  function reportText() {
    var L = [], p = null; try { H.syncProfFromUi(); p = H.curProf(); } catch (e) {}
    L.push("گزارش خطای «زیرنویس»");
    L.push("زمان: " + stamp(Date.now()) + " (" + (Intl.DateTimeFormat().resolvedOptions().timeZone || "") + ")");
    L.push("نسخه: " + (ver.sw || "نامعلوم") + (ver.app ? " · اپ " + ver.app : "") + " · اجرا: " + (ver.plat || "مرورگر"));
    L.push("آدرس: " + location.origin + location.pathname + (location.hash ? " " + location.hash.split("?")[0] : ""));
    L.push("دستگاه: " + navigator.userAgent);
    L.push("زبان: " + (navigator.language || "") + " · صفحه: " + screen.width + "×" + screen.height + " @" + (window.devicePixelRatio || 1) + " · آنلاین: " + (navigator.onLine ? "بله" : "نه"));
    if (p) L.push("پروفایل فعلی: «" + (p.name || "") + "» · " + H.hostOf(p.base || "") + " · ترجمه: " + (p.tr || "—") + " · گفتار: " + (p.stt || "—") + " · پذیرش صدا: " + (p.aud || "خودکار") + (p.api ? " · API: " + p.api : ""));
    var st = stageNow(); if (st) L.push("کار در حال اجرا: " + st);
    L.push("");
    L.push("— خطاهای اخیر (" + errs.length + ") —");
    if (!errs.length) L.push("خطایی ثبت نشده است.");
    errs.slice(-30).forEach(function (e) {
      var parts = [stamp(e.t), e.kind];
      if (e.n > 1) parts.push("×" + e.n);
      if (e.stage) parts.push("مرحله: " + e.stage);
      if (e.prof) parts.push("پروفایل: " + e.prof);
      if (e.host) parts.push(e.host + (e.path || ""));
      if (e.model) parts.push("مدل: " + e.model);
      if (e.status) parts.push("HTTP " + e.status);
      if (e.ms) parts.push(e.ms + "ms");
      if (e.flags) parts.push(e.flags);
      if (e.box) parts.push("در: " + e.box);
      if (e.at) parts.push("در: " + e.at);
      L.push(parts.join(" · "));
      L.push("   " + e.msg + (e.raw && e.raw !== e.msg ? " · " + e.raw : ""));
      if (e.stack) L.push("   " + e.stack);
    });
    var log = []; try { log = H.logLines().slice(-40); } catch (e) {}
    if (log.length) { L.push(""); L.push("— آخرین خط‌های «گزارش اجرا» —"); log.forEach(function (x) { L.push(x); }); }
    return redact(L.join("\n"));
  }
  async function copyReport(noteBox) {
    await verLoad();
    var ok = await H.copyText(reportText());
    errNote(noteBox, ok ? "گزارش خطا کپی شد؛ کلیدها و توکن‌ها در آن نیستند." : "کپی خودکار مجاز نیست؛ متن پایین را دستی انتخاب و کپی کنید.", !ok);
    if (!ok) { var pre = $("ztErrPre"); if (pre) { pre.hidden = false; pre.textContent = reportText(); } }
  }
  async function shareReport(noteBox) {
    await verLoad();
    var t = reportText();
    try {
      var f = null; try { f = new File([t], "zirnevis-error-report.txt", { type: "text/plain" }); } catch (e) {}
      if (f && navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: "گزارش خطای زیرنویس" });
      else await navigator.share({ title: "گزارش خطای زیرنویس", text: t.slice(0, 60000) });
      errNote(noteBox, "گزارش برای اشتراک فرستاده شد.");
    } catch (e) { if (e && e.name === "AbortError") return; errNote(noteBox, "اشتراک ممکن نشد؛ «کپی گزارش» را بزنید. (" + String((e && e.message) || e).slice(0, 80) + ")", true); }
  }
  function tgCfg() { try { return window.ZTG && window.ZTG.cfg ? window.ZTG.cfg() : null; } catch (e) { return null; } }
  function tgChat(v) {
    v = String(v || "").trim();
    var m = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{4,})\/?$/i.exec(v);
    if (m) return "@" + m[1];
    if (/^-?\d+$/.test(v) || !v) return v;
    return v.charAt(0) === "@" ? v : "@" + v;
  }
  function tgReady() { var c = tgCfg(); return !!(c && /^\d{4,}:[A-Za-z0-9_-]{30,}$/.test(String(c.token || "").trim()) && tgChat(c.chat)); }
  async function tgReport(noteBox) {
    var c = tgCfg(); if (!tgReady()) { errNote(noteBox, "اول ربات و کانال را در «تنظیمات › تلگرام» وارد کنید.", true); return; }
    await verLoad();
    var srv = String(c.server || "").trim() || "https://api.telegram.org";
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(srv)) srv = "https://" + srv;
    srv = srv.replace(/\/+$/, "").replace(/\/bot$/i, "").replace(/\/+$/, "");
    var fd = new FormData();
    fd.append("chat_id", tgChat(c.chat));
    fd.append("caption", "🐞 گزارش خطای زیرنویس · " + stamp(Date.now()));
    fd.append("document", new Blob([reportText()], { type: "text/plain" }), "zirnevis-error-report.txt");
    errNote(noteBox, "در حال ارسال به تلگرام…");
    try {
      var r = await fetch(srv + "/bot" + String(c.token).trim() + "/sendDocument", { method: "POST", body: fd }), j = null;
      try { j = await r.json(); } catch (e) {}
      if (!r.ok || !j || !j.ok) throw new Error("HTTP " + r.status + (j && j.description ? ": " + j.description : ""));
      errNote(noteBox, "گزارش به کانال تلگرام فرستاده شد.");
    } catch (e) { errNote(noteBox, "ارسال به تلگرام نشد: " + redact(String((e && e.message) || e)).slice(0, 160), true); }
  }
  function errNote(where, t, bad) {
    var n = where && where.classList && where.classList.contains("zt-errbtns") ? (where.querySelector(".x-note") || where.appendChild(el("p", "x-note"))) : $("ztErrNote");
    note(n, t, bad);
  }
  function errUi() {
    var pill = $("ztErrPill"); if (!pill) return;
    pill.textContent = errs.length ? fa(errs.length) + " خطا" : "بی‌خطا";
    pill.classList.toggle("is-bad", !!errs.length);
    var list = $("ztErrList"); if (!list) return;
    list.textContent = "";
    if (!errs.length) { list.appendChild(el("li", "x-help", "از وقتی برنامه باز شده خطایی ثبت نشده.")); return; }
    errs.slice(-6).reverse().forEach(function (e) {
      var li = el("li", "is-bad");
      li.textContent = fa(stamp(e.t).slice(11)) + " · " + e.kind + (e.status ? " · HTTP " + fa(e.status) : "") + (e.prof ? " · «" + e.prof + "»" : "") + (e.model ? " · " + e.model : "") + " · " + String(e.msg).slice(0, 160);
      list.appendChild(li);
    });
    var sc = $("ztErrSet"); if (sc) sc.textContent = errs.length ? fa(errs.length) + " خطای اخیر" : "";
  }
  function errUiSoon() { clearTimeout(errUiSoon.t); errUiSoon.t = setTimeout(errUi, 150); }
  function errInit() {
    var slot = doc.querySelector('.x-screen[data-screen="log"] .x-page__body');
    if (slot) {
      var c = el("section", "x-card"); c.id = "ztErrCard"; c.setAttribute("aria-labelledby", "ztErrH");
      var hr = el("div", "x-headrow"), h = el("h2", "x-card__title", "گزارش خطا"); h.id = "ztErrH";
      var pill = el("span", "pill", "—"); pill.id = "ztErrPill"; hr.appendChild(h); hr.appendChild(pill); c.appendChild(hr);
      c.appendChild(el("p", "x-help", "خطاهای اخیر (اسکریپت، سرویس‌دهنده با مرحله، پروفایل، مدل و کد HTTP)، نسخهٔ برنامه و دستگاه در یک متن؛ برای فرستادن به پشتیبانی یا گزارش در GitHub. کلید API و توکن هرگز در آن نیست."));
      var ul = el("ul", "zt-res"); ul.id = "ztErrList"; c.appendChild(ul);
      var acts = el("div", "x-actions");
      acts.appendChild(btn("کپی گزارش خطا", function () { copyReport(); }, "x-primary"));
      if (navigator.share) acts.appendChild(btn("اشتراک", function () { shareReport(); }));
      var tb = btn("ارسال به تلگرام", function () { tgReport(); }); tb.id = "ztErrTg"; acts.appendChild(tb);
      acts.appendChild(btn("نمایش متن", function () { var pre = $("ztErrPre"); verLoad().then(function () { pre.textContent = reportText(); pre.hidden = !pre.hidden; }); }));
      acts.appendChild(btn("پاک کردن خطاها", function () { errs.length = 0; errSave(); errUi(); var pre = $("ztErrPre"); pre.hidden = true; note($("ztErrNote"), "فهرست خطاها پاک شد."); }, "btn x-btn x-danger"));
      c.appendChild(acts);
      var pre = el("pre", "zt-pre"); pre.id = "ztErrPre"; pre.hidden = true; c.appendChild(pre);
      var n = el("p", "x-note"); n.id = "ztErrNote"; n.hidden = true; n.setAttribute("aria-live", "polite"); c.appendChild(n);
      slot.insertBefore(c, slot.firstChild);
    }
    /* shortcut on the «تنظیمات» home page */
    var idx = $("setIndex");
    if (idx && idx.parentNode) {
      var s = el("section", "x-card"); s.setAttribute("aria-label", "گزارش خطا");
      var r = el("div", "x-headrow"); r.appendChild(el("h2", "x-card__title", "گزارش خطا")); var cnt = el("span", "x-count"); cnt.id = "ztErrSet"; r.appendChild(cnt); s.appendChild(r);
      var a = el("div", "x-btns");
      a.appendChild(btn("کپی گزارش خطا", function () { copyReport(a); }));
      if (navigator.share) a.appendChild(btn("اشتراک", function () { shareReport(a); }));
      var go = el("a", "btn x-btn", "جزئیات"); go.href = "#/log"; go.setAttribute("data-page", "log"); a.appendChild(go);
      a.classList.add("zt-errbtns"); s.appendChild(a);
      idx.parentNode.insertBefore(s, idx.nextSibling);
    }
    doc.addEventListener("zf:page", function (e) { var p = e.detail && e.detail.page; if (p === "log" || p === "settings") { var tb = $("ztErrTg"); if (tb) tb.hidden = !tgReady(); errUi(); } });
    var tb2 = $("ztErrTg"); if (tb2) tb2.hidden = !tgReady();
    errUi(); verLoad();
  }

  /* ================= 2. «آزمایش اتصال» per profile ================= */
  var T = { testing: 0, res: {} };
  function tmo(pr, ms) { return Promise.race([pr, new Promise(function (_, rj) { setTimeout(function () { rj(new H.ApiError("پاسخ نداد (بیش از " + fa(Math.round(ms / 1000)) + " ثانیه).", "timeout", 0)); }, ms); })]); }
  function b64Of(blob) { return blob.arrayBuffer().then(function (b) { var u = new Uint8Array(b), s = ""; for (var i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }); }
  function why(e) {
    if (!(e instanceof H.ApiError)) return "خطای غیرمنتظره: " + String((e && e.message) || e);
    if (e.status === 0) return /timeout/.test(e.raw || "") ? e.fa : "وصل نشد (اینترنت، VPN، CORS یا آدرس)";
    if (e.status === 401 || e.status === 403) return "کلید پذیرفته نشد (" + fa(e.status) + ")";
    if (e.ovl) return "مدل الان شلوغ است (" + fa(e.status) + ")";
    return e.fa || H.faForStatus(e.status);
  }
  function inList(list, m) { var b = H.bareModel(m).toLowerCase(); return list.some(function (id) { id = String(id).toLowerCase().replace(/^models\//, ""); return id === b || id.split("/").pop() === b.split("/").pop(); }); }
  async function testProfile(p, out) {
    var lines = [], add = function (cls, t) { lines.push([cls, t]); paint(); };
    var paint = function () { out.textContent = ""; lines.forEach(function (x) { out.appendChild(el("li", x[0], x[1])); }); };
    try { H.syncProfFromUi(); } catch (e) {}
    if (!/^https?:\/\//i.test(p.base || "")) { add("is-bad", "✗ Base URL ندارد."); return lines; }
    if (!H.keysOf(H.rawKeyOf(p)).length) { add("is-bad", "✗ کلید API ندارد."); return lines; }
    T.testing++;
    try {
      var list = [], keyBad = false, t0 = performance.now();
      add("", "… در حال بررسی کلید و لیست مدل‌ها");
      try {
        var r = await tmo(H.fetchModels(p), 20000), ms = performance.now() - t0; list = H.parseModels(r.data);
        lines.pop(); add("is-ok", "✓ کلید پذیرفته شد · لیست مدل‌ها در " + sec(ms) + (list.length ? " · " + fa(list.length) + " مدل" : ""));
      } catch (e) {
        lines.pop(); keyBad = e instanceof H.ApiError && (e.status === 401 || e.status === 403);
        add(keyBad ? "is-bad" : "", (keyBad ? "✗ " : "– ") + "لیست مدل‌ها: " + why(e) + (keyBad ? "" : "؛ آزمایش با چت ادامه می‌یابد."));
      }
      if (keyBad) return lines;
      [["ترجمه", p.tr], ["گفتار به متن", p.stt]].forEach(function (x) {
        if (!x[1] || !list.length) return;
        add(inList(list, x[1]) ? "is-ok" : "is-bad", (inList(list, x[1]) ? "✓ " : "✗ ") + "مدل " + x[0] + " «" + x[1] + "» " + (inList(list, x[1]) ? "در لیست این سرویس هست." : "در لیست این سرویس نیست."));
      });
      if (!p.tr) { add("", "– مدل ترجمه انتخاب نشده؛ آزمایش چت و صدا انجام نشد."); return lines; }
      var chatOk = false, body = { model: p.tr, max_tokens: 5, messages: [{ role: "user", content: "Reply with: OK" }] };
      add("", "… در حال آزمایش چت با «" + p.tr + "»");
      try {
        var t1 = performance.now(), c;
        try { c = await tmo(H.apiCall("/chat/completions", { method: "POST", headers: H.authHeaders(true, p), body: JSON.stringify(body) }, p), 45000); }
        catch (e1) { if (e1 instanceof H.ApiError && e1.status === 400 && !e1.noAudio) { delete body.max_tokens; t1 = performance.now(); c = await tmo(H.apiCall("/chat/completions", { method: "POST", headers: H.authHeaders(true, p), body: JSON.stringify(body) }, p), 45000); } else throw e1; }
        var ms1 = performance.now() - t1, txt = ""; try { txt = String(H.contentOf(c) || "").trim().slice(0, 24); } catch (x) {}
        chatOk = true; lines.pop(); add("is-ok", "✓ چت کار می‌کند · پاسخ در " + sec(ms1) + (ms1 > 8000 ? " (کند)" : "") + (txt ? " · «" + txt + "»" : ""));
      } catch (e) { lines.pop(); add("is-bad", "✗ چت با «" + p.tr + "»: " + why(e)); }
      if (chatOk) {
        add("", "… در حال آزمایش پذیرش صدا (نیم ثانیه سکوت)");
        var aud = null;
        try {
          var b64 = await b64Of(H.wavBlob(new Float32Array(Math.round(H.RATE / 2))));
          var ab = { model: p.tr, max_tokens: 5, messages: [{ role: "user", content: [{ type: "text", text: "Reply with: OK" }, { type: "input_audio", input_audio: { data: b64, format: "wav" } }] }] };
          var t2 = performance.now();
          try { await tmo(H.apiCall("/chat/completions", { method: "POST", headers: H.authHeaders(true, p), body: JSON.stringify(ab) }, p), 45000); }
          catch (e2) { if (e2 instanceof H.ApiError && e2.status === 400 && !e2.noAudio && !/audio/i.test(String(e2.raw || ""))) { delete ab.max_tokens; t2 = performance.now(); await tmo(H.apiCall("/chat/completions", { method: "POST", headers: H.authHeaders(true, p), body: JSON.stringify(ab) }, p), 45000); } else throw e2; }
          aud = true; lines.pop(); add("is-ok", "✓ صدا را می‌پذیرد (رونویسی مستقیم) · " + sec(performance.now() - t2));
        } catch (e) {
          lines.pop();
          var refused = e instanceof H.ApiError && (e.noAudio || ((e.status === 400 || e.status === 415 || e.status === 422) && /audio|input_audio|modalit|unsupported|unknown variant|content type/i.test(String(e.raw || "") + " " + String(e.fa || ""))));
          if (refused) { aud = false; add("is-bad", "✗ صدا نمی‌پذیرد (" + fa(e.status || 0) + ")"); }
          else add("", "– پذیرش صدا معلوم نشد: " + why(e));
        }
        if (aud != null) {
          var autoState = !p.aud || p.audAuto;
          if (autoState) {
            var guess = H.audOk(Object.assign({}, p, { aud: "" }), p.tr);
            var nv = aud ? (guess === true ? "" : "yes") : "no";
            if ((p.aud || "") !== nv) { p.aud = nv; if (nv) p.audAuto = true; else delete p.audAuto; try { H.audUi(); H.renderBackups(); H.markDirty(); H.devSaveSoon(); } catch (x) {} }
            add("", "«پذیرش صدا» این پروفایل: " + (nv === "yes" ? "بله (خودکار، از همین آزمایش)" : nv === "no" ? "نه (خودکار، از همین آزمایش)" : "خودکار: بله"));
          } else if ((p.aud === "yes") !== aud) add("", "«پذیرش صدا» دستی روی «" + (p.aud === "yes" ? "بله" : "نه") + "» است و با نتیجهٔ آزمایش نمی‌خواند؛ در ویرایش پروفایل آن را «خودکار» کنید.");
        }
      }
      if (p.stt && p.stt !== p.tr && !/deepseek-asr/i.test(p.stt)) {
        add("", "… در حال آزمایش گفتار به متن با «" + p.stt + "»");
        try {
          var fd = new FormData(); fd.append("file", H.wavBlob(new Float32Array(Math.round(H.RATE / 2))), "probe.wav"); fd.append("model", p.stt); fd.append("response_format", "json");
          var t3 = performance.now();
          await tmo(H.apiCall("/audio/transcriptions", { method: "POST", headers: H.authHeaders(false, p), body: fd }, p), 45000);
          lines.pop(); add("is-ok", "✓ گفتار به متن (/audio/transcriptions) کار می‌کند · " + sec(performance.now() - t3));
        } catch (e) { lines.pop(); add("is-bad", "✗ گفتار به متن با «" + p.stt + "»: " + (e instanceof H.ApiError && (e.status === 404 || e.status === 405) ? "این مسیر روی این سرویس نیست" : why(e))); }
      }
    } finally { T.testing--; }
    return lines;
  }
  function connRender() {
    var box = $("ztConnList"); if (!box) return;
    try { H.syncProfFromUi(); } catch (e) {}
    box.textContent = "";
    var profs = (H.state.profiles || []);
    if (!profs.length) { box.appendChild(el("p", "x-help", "هنوز پروفایلی نیست.")); return; }
    profs.forEach(function (p) {
      var row = el("div", "zt-prof"), h = el("div", "zt-prof__h"), nm = el("strong", null, p.name || "بی‌نام");
      h.appendChild(nm); h.appendChild(el("span", "x-count", (p.base ? H.hostOf(p.base) : "بدون Base URL") + (p.tr ? " · " + p.tr : "")));
      var ul = el("ul", "zt-res"); ul.setAttribute("aria-live", "polite");
      var b = btn("آزمایش اتصال", async function () {
        b.disabled = true; b.textContent = "در حال آزمایش…";
        try { var L = await testProfile(p, ul); T.res[p.id] = { at: Date.now(), lines: L }; H.logRun("آزمایش اتصال «" + (p.name || "") + "» · " + L.map(function (x) { return x[1]; }).join(" | ")); }
        catch (e) { ul.appendChild(el("li", "is-bad", "✗ " + why(e))); }
        finally { b.disabled = false; b.textContent = "آزمایش اتصال"; }
      });
      b.setAttribute("aria-label", "آزمایش اتصال پروفایل " + (p.name || ""));
      h.appendChild(b); row.appendChild(h); row.appendChild(ul);
      var prev = T.res[p.id]; if (prev) prev.lines.forEach(function (x) { ul.appendChild(el("li", x[0], x[1])); });
      box.appendChild(row);
    });
  }
  function connInit() {
    var slot = doc.querySelector('.x-screen[data-screen="providers"] .x-page__body');
    if (!slot) return;
    var c = el("section", "x-card"); c.id = "ztConnCard"; c.setAttribute("aria-labelledby", "ztConnH");
    var hr = el("div", "x-headrow"), h = el("h2", "x-card__title", "آزمایش اتصال"); h.id = "ztConnH"; hr.appendChild(h); c.appendChild(hr);
    c.appendChild(el("p", "x-help", "برای هر پروفایل: درستی کلید، بودن مدل در لیست سرویس، زمان پاسخ و پذیرش صدا (با نیم ثانیه سکوت). اگر «پذیرش صدا» روی «خودکار» باشد، نتیجه همان‌جا ثبت می‌شود. هر آزمایش چند درخواست بسیار کوچک می‌فرستد."));
    var list = el("div"); list.id = "ztConnList"; c.appendChild(list);
    var acts = el("div", "x-actions");
    acts.appendChild(btn("آزمایش همه", async function () { var bs = Array.prototype.slice.call(list.querySelectorAll(".zt-prof__h .x-btn")); for (var i = 0; i < bs.length; i++) { bs[i].click(); await new Promise(function (r) { setTimeout(r, 50); }); } }));
    c.appendChild(acts);
    slot.appendChild(c);
    doc.addEventListener("zf:page", function (e) { if (e.detail && e.detail.page === "providers") connRender(); });
    connRender();
  }

  /* ================= 3. budget gate + cost per project ================= */
  var B = { allow: {}, deny: 0, asking: null };
  function perKey() { var c = H.cost, d = H.dayKey(); return (c.period === "day" ? d : d.slice(0, 7)) + "|" + c.budget; }
  async function gate() {
    var c = H.cost;
    if (!cfg.askOver || !c || !c.on || !c.budgetOn || !(c.budget > 0) || c.stop) return;
    var spent = H.costPeriodSum(); if (spent < c.budget) return;
    var k = perKey(); if (B.allow[k]) return;
    var stopErr = function () { return new H.ApiError("بودجهٔ " + (c.period === "day" ? "امروز" : "این ماه") + " (" + H.fmtUsd(c.budget) + ") تمام شده و ادامه را تأیید نکردید؛ کار متوقف شد. بودجه را در «تنظیمات › مصرف و هزینه» بیشتر کنید.", "budget-stop", -1); };
    if (Date.now() - B.deny < 60000) throw stopErr();
    if (!B.asking) {
      var msg = "هزینهٔ " + (c.period === "day" ? "امروز" : "این ماه") + " به " + H.fmtUsd(spent) + " رسیده و بودجهٔ " + H.fmtUsd(c.budget) + " تمام شده است. درخواست بعدی هزینهٔ تازه دارد. ادامه می‌دهید؟ (تا پایان این " + (c.period === "day" ? "روز" : "ماه") + " دوباره پرسیده نمی‌شود.)";
      B.asking = (window.ZUI && window.ZUI.confirm ? window.ZUI.confirm(msg, { title: "بودجه تمام شده", ok: "ادامه با هزینهٔ بیشتر", cancel: "توقف", danger: true }) : Promise.resolve(window.confirm(msg)))
        .then(function (ok) { B.asking = null; if (ok) { B.allow[k] = true; H.logRun("هزینه · ادامه پس از تمام شدن بودجه تأیید شد (" + H.fmtUsd(spent) + " از " + H.fmtUsd(c.budget) + ")."); } else B.deny = Date.now(); return ok; });
    }
    if (!(await B.asking)) throw stopErr();
  }
  var PC = (function () { try { return JSON.parse(localStorage.getItem("zf-cost-prj") || "null") || {}; } catch (e) { return {}; } })(), pcT = 0;
  function pcSave() { clearTimeout(pcT); pcT = setTimeout(function () { var ks = Object.keys(PC).sort(); ks.slice(0, Math.max(0, ks.length - 12)).forEach(function (k) { delete PC[k]; }); try { localStorage.setItem("zf-cost-prj", JSON.stringify(PC)); } catch (e) {} }, 300); }
  function costAdd(c, est, model) {
    var pj = null; try { pj = H.proj(); } catch (e) {}
    if (!pj) pj = { id: "-", name: "بدون پروژه" };
    var mon = H.dayKey().slice(0, 7), M = PC[mon] = PC[mon] || {}, P = M[pj.id] = M[pj.id] || { n: pj.name, c: 0, r: 0, e: 0 };
    P.n = pj.name; P.c += +c || 0; P.r++; if (est) P.e++;
    pcSave(); clearTimeout(costAdd.t); costAdd.t = setTimeout(pcRender, 600);
  }
  function pcRender() {
    var box = $("ztPrjCost"); if (!box) return;
    box.textContent = "";
    var mon = H.dayKey().slice(0, 7), M = PC[mon] || {}, ids = Object.keys(M).sort(function (a, b) { return M[b].c - M[a].c; });
    var pj = null; try { pj = H.proj(); } catch (e) {}
    box.appendChild(el("h3", "x-card__title", "این ماه به تفکیک پروژه"));
    if (pj) box.appendChild(el("p", "x-count", "پروژهٔ باز «" + pj.name + "»: " + H.fmtUsd(M[pj.id] ? M[pj.id].c : 0) + " این ماه"));
    if (!ids.length) { box.appendChild(el("p", "x-help", "این ماه هنوز درخواست پولی ثبت نشده.")); return; }
    var wrap = el("div", "table-wrap"), tb = el("table"), th = el("thead"), hr = el("tr");
    ["پروژه", "هزینه", "درخواست"].forEach(function (h) { var c = el("th", null, h); c.scope = "col"; hr.appendChild(c); });
    th.appendChild(hr); tb.appendChild(th); var bd = el("tbody");
    ids.slice(0, 25).forEach(function (id) {
      var P = M[id], tr = el("tr"), h = el("th", null, P.n || id); h.scope = "row"; tr.appendChild(h);
      tr.appendChild(el("td", "num", (P.e ? "≈" : "") + H.fmtUsd(P.c))); tr.appendChild(el("td", "num", fa(P.r))); bd.appendChild(tr);
    });
    tb.appendChild(bd); wrap.appendChild(tb); box.appendChild(wrap);
    if (ids.length > 25) box.appendChild(el("p", "x-count", "… و " + fa(ids.length - 25) + " پروژهٔ دیگر"));
  }
  function costInit() {
    var stop = $("coStop"), coBox = $("coBox");
    if (stop && stop.parentNode) {
      var lab = el("label", "x-check"), cb = el("input"); cb.type = "checkbox"; cb.id = "ztAskOver"; cb.checked = !!cfg.askOver;
      cb.addEventListener("change", function () { cfg.askOver = cb.checked; save(); });
      lab.appendChild(cb); lab.appendChild(doc.createTextNode(" پیش از گذشتن از بودجه بپرس (یک بار در هر دوره)"));
      stop.parentNode.parentNode.insertBefore(lab, stop.parentNode.nextSibling);
    }
    if (coBox && coBox.parentNode) { var d = el("div", "x-stack"); d.id = "ztPrjCost"; coBox.parentNode.insertBefore(d, coBox.nextSibling); }
    doc.addEventListener("zf:page", function (e) { if (e.detail && e.detail.page === "usage") pcRender(); });
    pcRender();
  }

  /* ================= 4. reading speed ================= */
  /* what a reader actually reads: no tags ({\an8}, <i>), no ZWNJ/ZWJ/bidi marks, no harakat or tatweel */
  function cpsText(t) {
    return String(t || "").replace(/<[^>\n]{0,80}>/g, "").replace(/\{\\[^}]*\}/g, "").replace(/\\[Nnh]/g, " ")
      .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u0640]/g, "").replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, "")
      .replace(/\s+/g, " ").trim();
  }
  function flt(v, s, i, iss) {
    if (v === "zt:cps") return iss.some(function (x) { return x[0] === "cps"; });
    if (v === "zt:len") return iss.some(function (x) { return x[0] === "chars" || x[0] === "lines"; });
    return null;
  }
  function isDialog(t) { var L = String(t || "").split("\n"); return L.length > 1 && L.filter(function (l) { return /^\s*[-–—]/.test(l); }).length >= 2; }
  /* re-break each cue to at most R.lines lines of ~R.cpl characters, balanced; dialogue cues (two dashes) are left as they are */
  function balanceAll() {
    var R = H.rsR(), segs = H.state.segments, n = 0, keep = H.state.rules;
    H.state.rules = Object.assign({}, keep, { cpl: R.cpl || 42, lines: R.lines || 2 });
    try {
      segs.forEach(function (s) {
        var t = String(s.text || "").trim(); if (!t || isDialog(t)) return;
        var nb = H.rebreak(t); if (nb && nb !== t) { s.text = nb; n++; }
      });
    } finally { H.state.rules = keep; }
    if (n) { H.renderList(); H.refreshSrt(); H.updateCap(); H.markDirty(); try { H.rsRender(); } catch (e) {} try { H.applyFilter(); } catch (e) {} }
    return n;
  }
  function rsInit() {
    var sel = $("flt");
    if (sel && !sel.querySelector('[value="zt:cps"]')) {
      var flag = sel.querySelector('[value="flag"]');
      [["zt:cps", "سرعت خواندن بالا (CPS)"], ["zt:len", "خط بلند یا بیش از حد خط"]].forEach(function (o) { var op = new Option(o[1], o[0]); sel.insertBefore(op, flag ? flag.nextSibling : null); flag = op; });
    }
    var run = function (noteEl) {
      if (!H.state.segments.length) return;
      var R = H.rsR(), n = balanceAll();
      note(noteEl, n ? fa(n) + " زیرنویس دوباره شکسته شد (حداکثر " + fa(R.lines || 2) + " خط، حدود " + fa(R.cpl || 42) + " نویسه در هر خط). با «واگرد» برمی‌گردد." : "همهٔ خط‌ها همین حالا متعادل‌اند.");
    };
    var fix = $("rsFixAll");
    if (fix && fix.parentNode) { var b = btn("شکست متعادل خط‌ها", function () { run($("rsNote")); }); b.id = "ztBalance"; b.title = "هر زیرنویس در حداکثر ۲ خط با طول نزدیک به هم (حدود ۴۲ نویسه)؛ گفتگوهای دوخطی با خط تیره دست نمی‌خورند."; fix.parentNode.insertBefore(b, fix.nextSibling); }
    var fbar = sel ? sel.closest(".x-fbar") : null;
    if (fbar) { var b2 = btn("شکست متعادل", function () { run($("edNote")); }); b2.id = "ztBalanceEd"; b2.title = "شکستن دوبارهٔ خط‌ها: حداکثر ۲ خط، حدود ۴۲ نویسه، متعادل"; fbar.appendChild(b2); }
  }

  /* ================= 5. RTL marks for players (SRT) ================= */
  function rtlWrap(l) {
    var t = H.stripMarks(l); if (!t.trim() || H.lineDir(t, "ltr") !== "rtl") return t;
    return cfg.rtlMode === "rle" ? "\u202B" + t + "\u202C" : "\u200F" + t + "\u200F";
  }
  function rtlActive() { try { return !!cfg.rtlOn && H.isRtlTgt(); } catch (e) { return false; } }
  function srtPost(out) {
    if (!rtlActive()) return out;
    return String(out).split("\n").map(function (l) { return /^\d+$/.test(l) || /-->/.test(l) || !l ? l : rtlWrap(l); }).join("\n");
  }
  function rtlInit() {
    var rlm = $("ptRlm"); if (!rlm) return;
    var anchor = rlm.closest("label"), help = anchor && anchor.nextElementSibling && anchor.nextElementSibling.classList.contains("x-help") ? anchor.nextElementSibling : anchor;
    var wrap = el("div", "x-stack"); wrap.id = "ztRtlBox";
    var lab = el("label", "x-check"), cb = el("input"); cb.type = "checkbox"; cb.id = "ztRtlOn"; cb.checked = !!cfg.rtlOn;
    lab.appendChild(cb); lab.appendChild(doc.createTextNode(" نمایش درست راست‌به‌چپ در پخش‌کننده‌ها (VLC، MX Player) برای SRT"));
    var f = el("label", "x-field"), sp = el("span", null, "روش"), s = el("select", "x-select"); s.id = "ztRtlMode";
    [["rlm", "RLM در دو سر هر خط (پیشنهادی)"], ["rle", "RLE … PDF دور هر خط"]].forEach(function (o) { s.appendChild(new Option(o[1], o[0])); });
    s.value = cfg.rtlMode === "rle" ? "rle" : "rlm";
    f.appendChild(sp); f.appendChild(s);
    var hp = el("span", "x-help", "فقط خط‌های راست‌به‌چپ نشانه می‌گیرند تا نقطه، علامت سؤال و عدد سر جای خودشان بمانند. برای زبان مقصد فارسی/عربی خودکار روشن است؛ اگر پخش‌کننده‌ای نویسهٔ اضافه نشان داد خاموشش کنید یا روش را عوض کنید. ASS همیشه نشانهٔ خودش را دارد.");
    wrap.appendChild(lab); wrap.appendChild(f); wrap.appendChild(hp);
    help.parentNode.insertBefore(wrap, help.nextSibling);
    var ch = function () { cfg.rtlOn = cb.checked; cfg.rtlMode = s.value; save(); f.hidden = !cb.checked; try { H.refreshSrt(); } catch (e) {} };
    cb.addEventListener("change", ch); s.addEventListener("change", ch); f.hidden = !cb.checked;
  }

  /* ================= 6. bilingual export ================= */
  function biCues() {
    return H.state.segments.map(function (s) {
      var f = String(H.burnText(String(s.text || "").trim()) || "").trim(), o = String(s.original || "").trim();
      if (H.$("qSdhStrip") && H.$("qSdhStrip").checked) o = o.split("\n").map(function (l) { return l.replace(/\[[^\]\n]{1,40}\]|♪+/g, " ").replace(/\s{2,}/g, " ").trim(); }).filter(Boolean).join("\n");
      if (o && f && H.flat(o) === H.flat(f)) o = "";
      return { start: s.start, end: s.end, fa: f.split("\n").map(H.stripMarks).filter(function (l) { return l.trim(); }), src: o ? o.split("\n").map(H.stripMarks).filter(function (l) { return l.trim(); }) : [] };
    }).filter(function (c) { return c.fa.length || c.src.length; });
  }
  function biSrt() {
    var rtl = !!cfg.rtlOn;
    return biCues().map(function (c, i) {
      var L = c.src.concat(c.fa.map(function (l) { return rtl ? rtlWrap(l) : l; }));
      return (i + 1) + "\n" + H.srtTime(c.start) + " --> " + H.srtTime(c.end) + "\n" + L.join("\n") + "\n";
    }).join("\n");
  }
  function biAss() {
    var S = H.state.st || {}, size = H.state.size || 5.5, fsFa = Math.round(720 * size / 100), fsSrc = Math.max(10, Math.round(fsFa * (cfg.biSrc || 75) / 100));
    var bgr = function (hex, alpha) { var h = String(hex || "#ffffff").replace("#", ""); if (h.length === 3) h = h.replace(/./g, "$&$&"); return "&H" + H.pad(alpha.toString(16).toUpperCase(), 2) + (h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2)).toUpperCase(); };
    var boxA = Math.round(255 * (1 - (S.bop != null ? S.bop : 62) / 100)), mv = Math.round(720 * (S.margin != null ? S.margin : 6) / 100), font = S.font || "Vazirmatn";
    var style = function (name, fs, col) {
      return "Style: " + name + "," + font + "," + fs + "," + bgr(col, 0) + "," + bgr(col, 0) + "," +
        (S.box ? bgr(S.bcolor || "#000000", boxA) + "," + bgr(S.bcolor || "#000000", boxA) : bgr(S.ocolor || "#000000", 0) + ",&H80000000") + "," + (S.bold ? -1 : 0) + ",0,0,0,100,100,0,0," +
        (S.box ? "3," + Math.max(1, Math.round(fs * 0.3)) : "1," + Math.max(1, +S.ow || 2)) + "," + (+S.shadow || 0) + ",2,64,64," + mv + ",1\n";
    };
    var esc = function (t) { return String(t).replace(/\{/g, "\uff5b").replace(/\}/g, "\uff5d"); };
    var hOf = function (lines, f) { var n = 0; lines.forEach(function (l) { n += Math.max(1, Math.ceil(l.length * f * 0.55 / (1280 - 128))); }); return Math.round(n * f * 1.25 + (S.box ? f * 0.6 : 0)); };
    var ev = [];
    biCues().forEach(function (c) {
      var t0 = H.assTime(c.start), t1 = H.assTime(c.end);
      if (c.fa.length) ev.push("Dialogue: 0," + t0 + "," + t1 + ",Persian,,0,0,0,," + c.fa.map(function (l) { return H.assBidi(esc(l)); }).join("\\N"));
      if (c.src.length) ev.push("Dialogue: 0," + t0 + "," + t1 + ",Source,,0,0," + (c.fa.length ? mv + hOf(c.fa, fsFa) + Math.round(fsFa * 0.15) : 0) + ",," + c.src.map(function (l) { return H.assBidi(esc(l)); }).join("\\N"));
    });
    return "[Script Info]\nTitle: زیرنویس دوزبانه\nScriptType: v4.00+\nPlayResX: 1280\nPlayResY: 720\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n" +
      "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n" +
      style("Persian", fsFa, S.color || "#ffffff") + style("Source", fsSrc, cfg.biSrcColor || "#ffe9a8") + "\n" +
      "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n" + ev.join("\n") + "\n";
  }
  function biInit() {
    var acts = $("dlActs"); if (!acts) return;
    var card = acts.closest(".x-card"); if (!card || !card.parentNode) return;
    var c = el("section", "x-card x-needsubs"); c.id = "ztBiCard"; c.setAttribute("aria-labelledby", "ztBiH");
    var hr = el("div", "x-headrow"), h = el("h2", "x-card__title", "خروجی دوزبانه"); h.id = "ztBiH"; hr.appendChild(h); var pill = el("span", "pill", "—"); pill.id = "ztBiPill"; hr.appendChild(pill); c.appendChild(hr);
    c.appendChild(el("p", "x-help", "هر زیرنویس با خط متن اصلی در بالا و خط فارسی در پایین. در ASS دو سبک جدا: «Persian» درشت‌تر در پایین و «Source» کوچک‌تر بالای آن؛ هر دو در پخش‌کننده یا Aegisub جدا قابل تغییرند. فونت، رنگ و جعبهٔ فارسی از «سبک زیرنویس» می‌آید."));
    var row = el("div", "x-row3");
    var f1 = el("label", "x-field"), i1 = el("input", "x-input x-mono"); i1.type = "number"; i1.min = "40"; i1.max = "100"; i1.step = "5"; i1.inputMode = "numeric"; i1.id = "ztBiSize"; i1.value = cfg.biSrc;
    f1.appendChild(el("span", null, "اندازهٔ متن اصلی در ASS (٪ فارسی)")); f1.appendChild(i1);
    var f2 = el("label", "x-field"), i2 = el("input", "x-input"); i2.type = "color"; i2.id = "ztBiColor"; i2.value = cfg.biSrcColor;
    f2.appendChild(el("span", null, "رنگ متن اصلی در ASS")); f2.appendChild(i2);
    row.appendChild(f1); row.appendChild(f2); c.appendChild(row);
    i1.addEventListener("change", function () { var v = Math.max(40, Math.min(100, parseInt(i1.value, 10) || 75)); i1.value = v; cfg.biSrc = v; save(); });
    i2.addEventListener("change", function () { cfg.biSrcColor = i2.value; save(); });
    var n = el("p", "x-note"); n.id = "ztBiNote"; n.hidden = true; n.setAttribute("aria-live", "polite");
    var name = function (ext) { return H.baseName() + ".bilingual." + ext; };
    var mk = function (ext) { return H.encodeOut(ext === "ass" ? biAss() : biSrt(), ext === "ass" ? "text/x-ssa" : "application/x-subrip"); };
    var a = el("div", "x-actions x-grid2");
    a.appendChild(btn("دانلود SRT دوزبانه", function () { if (!H.state.segments.length) return; H.download(mk("srt"), name("srt"), n, "اگر دانلود شروع نشد، از «اشتراک» استفاده کنید."); }, "x-primary"));
    a.appendChild(btn("دانلود ASS دوزبانه", function () { if (!H.state.segments.length) return; H.download(mk("ass"), name("ass"), n, "اگر دانلود شروع نشد، از «اشتراک» استفاده کنید."); }));
    if (H.canShareFile("text/plain")) {
      a.appendChild(btn("اشتراک SRT دوزبانه", function () { if (H.state.segments.length) H.shareFile(new Blob([mk("srt")], { type: "text/plain" }), name("srt"), n); }));
      a.appendChild(btn("اشتراک ASS دوزبانه", function () { if (H.state.segments.length) H.shareFile(new Blob([mk("ass")], { type: "text/plain" }), name("ass"), n); }));
    }
    c.appendChild(a); c.appendChild(n);
    card.parentNode.insertBefore(c, card.nextSibling);
    var upd = function () { var cs = biCues(), both = cs.filter(function (x) { return x.src.length && x.fa.length; }).length; pill.textContent = cs.length ? fa(both) + " از " + fa(cs.length) + " دوزبانه" : "—"; };
    doc.addEventListener("zf:page", function (e) { if (e.detail && e.detail.page === "export") upd(); });
    upd();
  }

  /* ================= wiring ================= */
  function hook(k, d) { if (k === "error") onShowError(d); }
  window.ZTOOLS = { hook: hook, apiFail: apiFail, gate: gate, costAdd: costAdd, cpsText: cpsText, flt: flt, srtPost: srtPost,
    report: reportText, redact: redact, errors: function () { return errs; }, testProfile: testProfile, balanceAll: balanceAll, biSrt: biSrt, biAss: biAss, cfg: function () { return cfg; }, get testing() { return T.testing; } };
  [["گزارش خطا", errInit], ["آزمایش اتصال", connInit], ["بودجه", costInit], ["سرعت خواندن", rsInit], ["راست‌به‌چپ", rtlInit], ["دوزبانه", biInit]].forEach(function (x) {
    try { x[1](); } catch (e) { try { H.logRun("«" + x[0] + "» (zf-tools) راه نیفتاد: " + String((e && e.message) || e)); } catch (y) {} }
  });
  /* SRT preview/textarea already built before this file loaded: rebuild once so the RTL marks apply */
  try { if (H.state.segments.length) H.refreshSrt(); } catch (e) {}
})();
