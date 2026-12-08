/* zf-bg.js — background work, notifications and on-device speech to text for «زیرنویس».
   Browser / PWA: a settings toggle for notifications, and an error notification (Notification API through the service worker)
   when a job fails while the tab is in the background (progress and completion notifications are in index.html, PASS J).
   Android app (Capacitor, plugin «ZfBg» in ZfBgPlugin.kt):
     - every long job (progStart … progEnd in index.html) runs inside a foreground service: the process and its WebView keep
       running with the screen off; the ongoing notification shows stage, percent, time left and «لغو» (progress is kept);
     - completion and error notifications (tap → back to the page of the job);
     - settings: notifications on/off, keep jobs alive in the background, POST_NOTIFICATIONS, battery-optimization exemption;
     - «گفتار به متن آفلاین (روی گوشی)»: whisper.cpp on the phone, models downloaded on demand into app storage.
   index.html talks to this file only through window.zfBg.hook(kind, data) and window.zfApp. */
(function () {
  "use strict";
  var C = window.Capacitor;
  var native = !!(C && typeof C.isNativePlatform === "function" && C.isNativePlatform());
  var P = null;
  if (native) { try { P = typeof C.registerPlugin === "function" ? C.registerPlugin("ZfBg") : (C.Plugins && C.Plugins.ZfBg); } catch (e) { P = null; } }

  var LS_NOTIF = "zf-bg-notif", LS_KEEP = "zf-bg-keep", LS_WMODEL = "zf-wmodel", LS_ASKED = "zf-bg-asked", LS_BHINT = "zf-bg-batthint";
  var DEV_PREFIX = "ondevice-whisper-";
  var WMODELS = [
    { id: "tiny", fa: "خیلی سبک (tiny)", mb: 31, note: "سریع‌ترین و کم‌حجم‌ترین؛ دقت کمتر، برای گفتار واضح و گوشی‌های ضعیف." },
    { id: "base", fa: "سبک (base)", mb: 57, note: "پیشنهادی: تعادل سرعت و دقت برای بیشتر گوشی‌ها." },
    { id: "small", fa: "متوسط (small)", mb: 181, note: "دقیق‌تر، ولی چند برابر کندتر؛ برای گوشی‌های میان‌رده به بالا." },
    { id: "turbo", fa: "بزرگ (large-v3-turbo)", mb: 547, note: "دقیق‌ترین؛ فقط برای گوشی‌های قوی (حداقل ۶ گیگابایت رم)، بسیار کند و پرمصرف." }
  ];

  function lsGet(k, d) { try { var v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { zfQuiet(e); } }
  function $(id) { return document.getElementById(id); }
  function fa(n) { return String(n).replace(/\d/g, function (d) { return "۰۱۲۳۴۵۶۷۸۹"[d]; }); }
  function app() { return window.zfApp || null; }
  function errMsg(e) { return String((e && (e.message || e.errorMessage)) || e || "").slice(0, 240); }
  function notifOn() { return lsGet(LS_NOTIF, "1") !== "0"; }
  function keepOn() { return lsGet(LS_KEEP, "1") !== "0"; }
  function durFa(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return fa(sec) + " ثانیه";
    var m = Math.round(sec / 60);
    if (m < 60) return fa(m) + " دقیقه";
    var h = Math.floor(m / 60), r = m % 60;
    return fa(h) + " ساعت" + (r ? " و " + fa(r) + " دقیقه" : "");
  }
  function mbFa(b) { return fa((b / 1048576).toFixed(b >= 100 * 1048576 ? 0 : 1)) + " مگابایت"; }
  function curPage() { var m = /^#\/([a-z0-9-]+)/.exec(location.hash || ""); return m ? m[1] : ""; }

  /* app in the foreground? (Android: from the activity lifecycle; the WebView can stay "visible" while paused) */
  var fg = true;
  function hidden() { return native ? !fg || document.visibilityState !== "visible" : document.visibilityState !== "visible"; }

  /* ---------- web notifications (PWA) ---------- */
  function webNotify(title, body, tag) {
    try {
      if (!window.Notification || Notification.permission !== "granted" || !notifOn()) return false;
      var opt = { body: body || "", lang: "fa", dir: "rtl", tag: tag || "zf-err", icon: "./icon-192.png", badge: "./icon-192.png", renotify: true, data: { url: location.href } };
      if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.ready.then(function (reg) { reg.showNotification(title, opt); }).catch(function () { try { new Notification(title, opt); } catch (e) { zfQuiet(e); } });
        return true;
      }
      new Notification(title, opt); return true;
    } catch (e) { return false; }
  }

  /* ---------- job ↔ foreground service ----------
     The service is held by tags (ZFN.holdSet, mirrored on the native side): "op" = the job on screen (progStart…progEnd),
     "queue" = a batch queue from its first item to its last, "tg" / "tgseason" = Telegram uploads. It starts with the
     first tag and stops only after the last one goes, so a queue keeps it between items: Android 12+ refuses to start a
     foreground service again while the app is in the background (screen off), which used to stop the queue after item one. */
  var S = { op: null, svc: false, last: 0, sig: "", endedAt: 0, endedName: "", offlineSaid: false, errSaid: 0, dl: null };
  var HS = window.ZFN ? window.ZFN.holdSet() : null, holdInfo = {}, holdOrder = [];
  function opPct(op) { return Math.max(0, Math.min(100, Math.round((op.frac || 0) * 100))); }
  function opSub(op) {
    var f = op.frac || 0, el = (Date.now() - op.t0) / 1000;
    var eta = f > 0.03 && f < 1 ? el * (1 - f) / f : null;
    return fa(opPct(op)) + "٪" + (eta != null ? " · مانده حدود " + durFa(eta) : "");
  }
  function kindOf(name) { return /OCR|چسبیده|تصویر|ویدیو|آفلاین|صدا|دوبله/.test(name || "") ? "media" : "net"; }
  function svcLog(m) { try { if (app()) app().log(m); } catch (e) { zfQuiet(e); } }
  /* take a tag; the native side starts the service on the first one (and only refreshes it after that) */
  function holdAdd(tag, info) {
    if (!HS) return;
    HS.add(tag);
    holdInfo[tag] = Object.assign({}, holdInfo[tag] || {}, info || {});
    holdOrder = holdOrder.filter(function (t) { return t !== tag; }); holdOrder.push(tag);
    if (!P || !keepOn()) return;
    var first = !S.svc;
    S.svc = true; S.last = 0; S.sig = "";
    var o = shown();
    P.start({ tag: tag, title: o.title, text: o.text, sub: o.sub, pct: o.pct, kind: o.kind, cancellable: o.cancellable }).then(function (r) {
      if (r && r.ok === false) { svcLog("سرویس پس‌زمینهٔ اندروید شروع نشد؛ کار ادامه دارد ولی با خاموش شدن صفحه ممکن است متوقف شود."); if (!HS.has()) S.svc = false; }
    }).catch(function () { if (!HS.has()) S.svc = false; });
    if (first) firstJobPrompts();
  }
  function holdDel(tag) {
    if (!HS) return;
    var last = HS.del(tag);
    if (!HS.has(tag)) { delete holdInfo[tag]; holdOrder = holdOrder.filter(function (t) { return t !== tag; }); }
    if (!P || !S.svc) return;
    if (last) { S.svc = false; P.stop({ tag: tag, grace: 2500 }).catch(function () {}); return; }
    P.stop({ tag: tag, grace: 2500 }).catch(function () {});
    svcPaint(true); /* the next holder's text (e.g. «صف پردازش · مورد بعدی…») */
  }
  /* what the notification shows: the job on screen, else the newest other holder */
  function shown() {
    var op = S.op;
    if (op) return { title: op.name, text: op.stage || "در حال انجام…", sub: op.frac > 0 ? opSub(op) : "", pct: op.frac > 0 ? opPct(op) : -1, kind: kindOf(op.name), cancellable: !op.stopping };
    var t = holdOrder[holdOrder.length - 1], h = (t && holdInfo[t]) || {};
    return { title: h.title || "زیرنویس", text: h.text || (t === "queue" ? "در حال رفتن به مورد بعدی صف…" : "در حال انجام…"), sub: h.sub || "", pct: h.pct == null ? -1 : h.pct, kind: h.kind || "net", cancellable: t === "queue" };
  }
  function svcPaint(force) {
    if (!S.svc || !P) return;
    var now = Date.now();
    if (!force && now - S.last < 1000) return;
    var o = shown();
    if (!navigator.onLine) o.text = "منتظر اتصال اینترنت… · " + o.text;
    var sig = o.title + "|" + o.text + "|" + o.pct + "|" + o.sub + "|" + o.cancellable;
    if (!force && sig === S.sig) return;
    S.last = now; S.sig = sig;
    P.update({ title: o.title, text: o.text, sub: o.sub, pct: o.pct, cancellable: o.cancellable }).catch(function () {});
  }
  window.zfBgTick = function () { svcPaint(true); };

  async function firstJobPrompts() {
    if (!P) return;
    try {
      var st = await P.notifState();
      if (notifOn() && st && !st.granted && st.canAsk && lsGet(LS_ASKED, "") !== "1") { lsSet(LS_ASKED, "1"); await P.requestNotif({}); }
      if (st && !st.ignoringBattery && lsGet(LS_BHINT, "") !== "1") {
        lsSet(LS_BHINT, "1");
        if (app()) app().toast("برای اینکه کارهای طولانی با صفحهٔ خاموش قطع نشوند، در «تنظیمات › پردازش» گزینهٔ «معاف کردن از بهینه‌سازی باتری» را بزنید.");
      }
    } catch (e) { zfQuiet(e); }
    bgRender();
  }

  function notifyError(title, body) {
    if (!notifOn() || Date.now() - S.errSaid < 4000) return;
    S.errSaid = Date.now();
    if (P) P.notify({ type: "error", title: title, body: body, page: curPage() }).catch(function () {});
    else webNotify(title, body, "zf-err");
  }

  function hook(kind, d) {
    if (kind === "start") { S.op = d; S.offlineSaid = false; if (native) holdAdd("op", {}); return; }
    if (kind === "paint") { if (S.op) svcPaint(false); return; }
    if (kind === "end") { S.endedAt = Date.now(); S.endedName = (d && d.name) || ""; S.op = null; if (native) holdDel("op"); return; }
    if (kind === "hold") { if (native && d && d.tag) holdAdd(d.tag, { title: d.title, text: d.text }); return; }
    if (kind === "release") { if (native && d && d.tag) holdDel(d.tag); return; }
    if (kind === "done") {
      if (native && notifOn() && hidden() && P) P.notify({ type: "done", title: d.title || "کار تمام شد", body: d.body || "برای دیدن نتیجه بزنید.", page: curPage() }).catch(function () {});
      return;
    }
    if (kind === "error") {
      var name = (S.op && S.op.name) || (Date.now() - S.endedAt < 5000 ? S.endedName : "");
      if (!name || !hidden()) return;
      notifyError("خطا در «" + name + "»", String(d.fa || "کار با خطا متوقف شد.").slice(0, 300));
      return;
    }
    if (kind === "sttprof") { wdShow(d === "@device"); return; }
  }
  window.addEventListener("online", function () { svcPaint(true); });
  window.addEventListener("offline", function () {
    svcPaint(true);
    if (!S.op || S.offlineSaid || !hidden()) return;
    S.offlineSaid = true;
    notifyError("اینترنت قطع شد", "«" + S.op.name + "» منتظر اتصال است و بعد از وصل شدن دوباره تلاش می‌کند. اگر متوقف شد، پیشرفت ذخیره شده و از همان‌جا ادامه می‌دهید.");
  });

  if (P) {
    try {
      /* «لغو» in the notification: the job on screen, or (between items) the queue itself */
      P.addListener("cancel", function () { if (app() && S.op) app().cancel(); else if (app() && app().cancelQueue) app().cancelQueue(); });
      /* the WebView's renderer died (out of memory on a big video): the app reloaded the page instead of closing */
      P.addListener("renderGone", function (e) {
        var why = e && e.crashed ? "از کار افتاد" : "به‌خاطر کمبود حافظهٔ گوشی بسته شد";
        var m = "صفحهٔ برنامه" + (e && e.job ? " وسط «" + e.job + "»" : "") + " " + why + " و دوباره باز شد. پیشرفت ذخیره شده؛ با «ادامه از جای قطع‌شده» از همان‌جا ادامه دهید. برای ویدیوهای خیلی بزرگ، برنامه‌های دیگر را ببندید.";
        svcLog(m);
        setTimeout(function () { try { if (app()) app().toast(m); } catch (x) { zfQuiet(x); } }, 1500);
      });
      P.addListener("open", function (e) { var pg = e && e.page; if (pg && /^[a-z0-9-]+$/.test(pg)) location.hash = "#/" + pg; });
      P.addListener("fg", function (e) {
        fg = !!(e && e.on);
        if (!fg && S.op && app()) { try { app().checkpoint(); } catch (er) { zfQuiet(er); } }
        if (fg) bgRender();
      });
    } catch (e) { zfQuiet(e); }
  }

  /* ---------- settings card: «اعلان‌ها و کار در پس‌زمینه» (تنظیمات › پردازش) ---------- */
  function el(tag, cls, txt) { var n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; }
  function bgInit() {
    var scr = $("scr-processing"), body = scr && scr.querySelector(".x-page__body");
    if (!body || $("bgCard")) return;
    var c = el("section", "x-card"); c.id = "bgCard"; c.setAttribute("aria-labelledby", "h-sbg");
    var h = el("h2", "x-card__title", "اعلان‌ها و کار در پس‌زمینه"); h.id = "h-sbg"; c.appendChild(h);
    c.appendChild(el("p", "x-help", native
      ? "رونویسی، ترجمه، صف، استخراج زیرنویس از تصویر و ساخت ویدیو با خاموش شدن صفحه یا رفتن به برنامهٔ دیگر ادامه پیدا می‌کنند. در نوار اعلان، مرحله، درصد، زمان مانده و دکمهٔ «لغو» دیده می‌شود و پایان یا خطای کار هم اعلان می‌شود."
      : "وقتی برگهٔ برنامه در پس‌زمینه است، پیشرفت، پایان و خطای کارها با اعلان مرورگر خبر داده می‌شود. مرورگر ممکن است کارهای برگه‌های پس‌زمینه را کند کند؛ برای کار طولانی با صفحهٔ خاموش، نسخهٔ اندروید را نصب کنید."));
    var l1 = el("label", "x-check"), c1 = el("input"); c1.type = "checkbox"; c1.id = "bgNotif"; c1.checked = notifOn();
    l1.appendChild(c1); l1.appendChild(document.createTextNode(" اعلان پیشرفت، پایان و خطای کارها")); c.appendChild(l1);
    c1.addEventListener("change", function () { lsSet(LS_NOTIF, c1.checked ? "1" : "0"); if (c1.checked) askPerm(false); bgRender(); });
    if (native) {
      var l2 = el("label", "x-check"), c2 = el("input"); c2.type = "checkbox"; c2.id = "bgKeep"; c2.checked = keepOn();
      l2.appendChild(c2); l2.appendChild(document.createTextNode(" ادامهٔ کارهای طولانی با صفحهٔ خاموش (سرویس پیش‌زمینه)")); c.appendChild(l2);
      c2.addEventListener("change", function () { lsSet(LS_KEEP, c2.checked ? "1" : "0"); bgRender(); });
    }
    var bt = el("div", "x-btns");
    var bp = el("button", "btn x-btn", "اجازهٔ نمایش اعلان"); bp.type = "button"; bp.id = "bgPerm"; bt.appendChild(bp);
    bp.addEventListener("click", function () { askPerm(true); });
    if (native) {
      var bb = el("button", "btn x-btn", "معاف کردن از بهینه‌سازی باتری"); bb.type = "button"; bb.id = "bgBatt"; bt.appendChild(bb);
      bb.addEventListener("click", function () { P.requestBattery().then(bgRender, bgRender); });
    }
    c.appendChild(bt);
    if (native) c.appendChild(el("p", "x-help", "بعضی گوشی‌ها (به‌ویژه شیائومی، سامسونگ، هواوی، اوپو و ریلمی) برای صرفه‌جویی در باتری، برنامه‌های پس‌زمینه را حتی با اعلان در حال کار می‌بندند. با معاف کردن «زیرنویس» از بهینه‌سازی باتری، کار طولانی با صفحهٔ خاموش قطع نمی‌شود. مصرف باتری فقط وقتی کاری در جریان است بیشتر می‌شود. اگر باز هم قطع شد، در تنظیمات گوشی برای «زیرنویس» «اجرای خودکار / بدون محدودیت» را روشن کنید. اگر برنامه بسته یا متوقف شود، پیشرفت ذخیره شده و با «ادامه از جای قطع‌شده» از همان‌جا ادامه می‌دهید."));
    var stl = el("p", "x-note"); stl.id = "bgState"; c.appendChild(stl);
    body.appendChild(c);
    bgRender();
  }
  async function askPerm(fromButton) {
    try {
      if (P) { await P.requestNotif({ settings: !!fromButton }); }
      else if (window.Notification && Notification.permission === "default") await Notification.requestPermission();
      else if (fromButton && window.Notification && Notification.permission === "denied") alert("اجازهٔ اعلان در تنظیمات مرورگر برای این سایت بسته شده است؛ از نماد قفل کنار نشانی آن را باز کنید.");
    } catch (e) { zfQuiet(e); }
    bgRender();
  }
  async function bgRender() {
    var st = $("bgState"); if (!st) return;
    var parts = [], perm = $("bgPerm"), batt = $("bgBatt");
    if (P) {
      var s = null; try { s = await P.notifState(); } catch (e) { zfQuiet(e); }
      var g = !!(s && s.granted), ib = !!(s && s.ignoringBattery);
      parts.push(g ? "اجازهٔ اعلان: داده شده ✓" : "اجازهٔ اعلان: داده نشده؛ اعلان‌ها دیده نمی‌شوند");
      parts.push(ib ? "بهینه‌سازی باتری: معاف ✓" : "بهینه‌سازی باتری: فعال (ممکن است کار با صفحهٔ خاموش قطع شود)");
      if (!keepOn()) parts.push("کار در پس‌زمینه خاموش است");
      if (perm) perm.hidden = g;
      if (batt) batt.hidden = ib;
    } else if (window.Notification) {
      var p = Notification.permission;
      parts.push(p === "granted" ? "اجازهٔ اعلان مرورگر: داده شده ✓" : p === "denied" ? "اعلان در تنظیمات مرورگر بسته شده است" : "اجازهٔ اعلان هنوز پرسیده نشده");
      if (perm) perm.hidden = p === "granted";
    } else {
      parts.push("این مرورگر اعلان سیستمی ندارد؛ پایان کار با صدا و پیام داخل برنامه خبر داده می‌شود.");
      if (perm) perm.hidden = true;
    }
    if (!notifOn()) parts.unshift("اعلان‌ها خاموش است");
    st.textContent = parts.join(" · ");
  }
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") bgRender(); });

  /* ---------- «گفتار به متن آفلاین (روی گوشی)» — whisper.cpp ---------- */
  var W = { info: null, busy: false };
  function devAvailable() { return !!P; }
  function wModelId() { var m = lsGet(LS_WMODEL, "base"); return WMODELS.some(function (x) { return x.id === m; }) ? m : "base"; }
  function devModelName() { return DEV_PREFIX + wModelId(); }
  function isDevModel(m) { return !!P && String(m || "").indexOf(DEV_PREFIX) === 0; }
  async function wInfo(force) {
    if (!P) return null;
    if (W.info && !force) return W.info;
    try { W.info = await P.wInfo(); } catch (e) { W.info = null; }
    return W.info;
  }
  function wRec(id) { var i = W.info; return i && i.models ? i.models.filter(function (m) { return m.id === id; })[0] : null; }

  /* prompt: the end of the previous chunk's text (whisper.cpp initial_prompt); the answer keeps each segment's no-speech
     probability ("ns", newer app builds) for the page's hallucination filter, and the detected language as out.lang */
  async function transcribe(blob, filename, model, lang, chunkDur, prompt) {
    var A = app(), id = String(model).slice(DEV_PREFIX.length);
    if (!/\.wav$/i.test(filename || "")) throw A.apiError("گفتار به متن روی گوشی فقط صدای استخراج‌شده را می‌گیرد و صدای این فایل در برنامه خوانده نشد. فایل دیگری (مثل MP4) را امتحان کنید.", "on-device whisper needs decoded audio", 0);
    var info = await wInfo(false), rec = wRec(id);
    if (!info || !info.lib) throw A.apiError("موتور گفتار آفلاین روی این گوشی اجرا نمی‌شود" + (info && info.abi ? " (" + info.abi + ")" : "") + ". از سرویس آنلاین گفتار به متن استفاده کنید.", (info && info.libError) || "no native library", 0);
    if (!rec || !rec.ready) { info = await wInfo(true); rec = wRec(id); }
    if (!rec || !rec.ready) throw A.apiError("مدل گفتار آفلاین «" + id + "» هنوز دانلود نشده است. در «تنظیمات › سرویس‌دهنده» زیر «سرویس گفتار به متن» آن را دانلود کنید.", "model not downloaded", 0);
    if (A.stopAsked()) throw A.cancelErr();
    var path = await window.zfNative.toTemp(blob, "stt.wav", "", null);
    var jid = "w" + Date.now() + Math.random().toString(36).slice(2, 6);
    var op = A.op(), base = String((op && op.stage) || "تبدیل گفتار به متن").replace(/ · روی گوشی.*$/, "").replace(/…$/, "");
    var hP = await P.addListener("wprog", function (e) { if (e && e.id === jid) A.stage(base + " · روی گوشی " + fa(e.pct) + "٪"); });
    var sent = false, poll = setInterval(function () { if (!sent && A.stopAsked()) { sent = true; P.wCancel().catch(function () {}); } }, 300);
    var t0 = Date.now(), res;
    try {
      var args = { path: path, model: id, lang: lang || "auto", threads: 0, id: jid };
      if (prompt) args.prompt = String(prompt).slice(-400);
      res = await P.wTranscribe(args);
    } catch (e) {
      if (A.stopAsked() || (e && e.code === "CANCELLED")) throw A.cancelErr();
      throw A.apiError("گفتار به متن روی گوشی ممکن نشد: " + errMsg(e), errMsg(e), 0);
    } finally { clearInterval(poll); try { hP.remove(); } catch (e) { zfQuiet(e); } }
    if (res && res.lang) A.setLang(res.lang);
    var sec = (res && res.sec) || chunkDur || 0, took = ((res && res.ms) || (Date.now() - t0)) / 1000;
    A.log("گفتار به متن روی گوشی (" + id + (res && res.variant === "zfwhisper_v82" ? "، شتاب dotprod" : "") + "): " + durFa(sec) + " صدا در " + durFa(took) +
      (took > 0 ? " (" + fa((sec / took).toFixed(1)) + " برابر زمان واقعی)" : ""));
    var out = [];
    ((res && res.segments) || []).forEach(function (s) {
      var t = String(s.t || "").trim();
      if (!t || /^[\[(](BLANK_AUDIO|blank_audio|silence|سکوت)[\])]$/.test(t)) return;
      var seg = { start: Number(s.s) || 0, end: Number(s.e) || (Number(s.s) || 0) + 2, text: t };
      if (s.ns != null && isFinite(Number(s.ns))) seg.no_speech_prob = Number(s.ns);
      out.push(seg);
    });
    out.lang = res && res.lang ? String(res.lang).toLowerCase() : "";
    if (res && res.vad) A.log("گفتار به متن روی گوشی: VAD داخلی whisper.cpp (Silero) فعال بود.");
    return out;
  }

  /* model manager under «سرویس گفتار به متن» */
  function wdInit() {
    if (!P || $("wdPanel")) return;
    var anchor = $("sttProfBox"); if (!anchor) return;
    var p = el("div", "x-stack"); p.id = "wdPanel"; p.hidden = true;
    p.innerHTML =
      '<p class="x-note">گفتار به متن با <b>Whisper روی خود گوشی</b> انجام می‌شود: بدون اینترنت، بدون کلید و بدون هزینه. سرعتش به قدرت گوشی بستگی دارد (معمولاً کندتر از سرویس آنلاین)؛ کار در سرویس پیش‌زمینه با صفحهٔ خاموش هم ادامه پیدا می‌کند. مدل یک بار دانلود و روی گوشی نگه داشته می‌شود.</p>' +
      '<label class="x-field"><span>مدل گفتار آفلاین</span><select class="x-select" id="wdModel"></select><span class="x-help" id="wdHelp"></span></label>' +
      '<div class="x-btns"><button class="btn x-btn x-primary" id="wdGet" type="button">دانلود مدل</button><button class="btn x-btn" id="wdStop" type="button" hidden>توقف دانلود</button>' +
      '<button class="btn x-btn" id="wdImp" type="button">وارد کردن فایل مدل</button><button class="btn x-btn x-danger" id="wdDel" type="button">حذف مدل</button>' +
      '<input id="wdFile" type="file" accept=".bin,application/octet-stream" hidden /></div>' +
      '<div class="x-bar" id="wdBarBox" hidden><i id="wdBar"></i></div>' +
      '<p class="x-help" id="wdState" aria-live="polite"></p>';
    anchor.parentNode.insertBefore(p, anchor.nextSibling);
    var sel = $("wdModel");
    WMODELS.forEach(function (m) { sel.appendChild(new Option(m.fa + " · " + fa(m.mb) + " مگابایت", m.id)); });
    sel.value = wModelId();
    sel.addEventListener("change", function () { lsSet(LS_WMODEL, sel.value); wdRender(); });
    $("wdGet").addEventListener("click", function () { wdDownload(); });
    $("wdStop").addEventListener("click", function () { P.wCancelDownload().catch(function () {}); });
    $("wdDel").addEventListener("click", async function () {
      var m = sel.value;
      if (!confirm("مدل «" + m + "» از گوشی حذف شود؟")) return;
      try { await P.wDelete({ id: m }); } catch (e) { zfQuiet(e); }
      await wInfo(true); wdRender();
    });
    $("wdImp").addEventListener("click", function () { $("wdFile").click(); });
    $("wdFile").addEventListener("change", wdImport);
  }
  function wdShow(on) {
    wdInit();
    var p = $("wdPanel"); if (!p) return;
    p.hidden = !on;
    if (on) wInfo(true).then(function (i) { wdRender(); if (i && i.downloading && !S.dl) wdDownload(String(i.downloading)); });
  }
  function wdRender() {
    var sel = $("wdModel"); if (!sel) return;
    var info = W.info, id = sel.value, rec = wRec(id), meta = WMODELS.filter(function (m) { return m.id === id; })[0];
    Array.prototype.forEach.call(sel.options, function (o) {
      var mm = WMODELS.filter(function (m) { return m.id === o.value; })[0], r = wRec(o.value);
      o.textContent = mm.fa + " · " + fa(mm.mb) + " مگابایت" + (r && r.ready ? " · ✓ روی گوشی" : "");
    });
    $("wdHelp").textContent = meta ? meta.note : "";
    var st = [], ready = !!(rec && rec.ready);
    if (!info) st.push("وضعیت موتور خوانده نشد.");
    else if (!info.lib) st.push("موتور Whisper روی این گوشی بار نشد (" + (info.abi || "؟") + "): " + (info.libError || "") + " — از سرویس آنلاین استفاده کنید.");
    else {
      st.push(ready ? "مدل «" + id + "» آماده است ✓" : rec && rec.part > 0 ? "دانلود نیمه‌تمام: " + mbFa(rec.part) + " از " + mbFa(rec.bytes) + " (ادامه از همان‌جا)" : "مدل «" + id + "» هنوز دانلود نشده است.");
      st.push(fa(info.cores) + " هستهٔ پردازنده، " + fa(info.threads) + " رشته" + (info.variant === "zfwhisper_v82" ? " · شتاب dotprod/fp16 فعال" : info.abi === "arm64-v8a" ? " · بدون شتاب dotprod (پردازندهٔ قدیمی‌تر)" : ""));
      if (info.free > 0 && !ready && rec && info.free < rec.bytes * 1.1) st.push("فضای خالی گوشی کافی نیست (" + mbFa(info.free) + " آزاد).");
    }
    $("wdState").textContent = st.join(" · ");
    var dl = !!S.dl;
    $("wdGet").hidden = ready || dl; $("wdGet").disabled = !info || !info.lib;
    $("wdGet").textContent = rec && rec.part > 0 ? "ادامهٔ دانلود" : "دانلود مدل (" + fa(meta ? meta.mb : 0) + " مگابایت)";
    $("wdStop").hidden = !dl; $("wdDel").hidden = !(ready || (rec && rec.part > 0)) || dl; $("wdImp").hidden = dl;
    $("wdBarBox").hidden = !dl;
    sel.disabled = dl;
  }
  /* the download runs in WorkManager (ModelDownloadWorker, its own foreground notification): it goes on with the screen
     off, survives the app being closed, waits for the network and is checked against the model's SHA-256 at the end.
     wDownload resolves when that work ends; calling it again while it runs just re-attaches (after a reload). */
  async function wdDownload(reattach) {
    var id = typeof reattach === "string" ? reattach : $("wdModel").value, meta = WMODELS.filter(function (m) { return m.id === id; })[0];
    if (S.dl) return;
    S.dl = "در حال دانلود «" + id + "»…";
    if (typeof reattach === "string") $("wdModel").value = id;
    wdRender();
    var h = await P.addListener("wdl", function (e) {
      if (!e || e.id !== id) return;
      var f = e.total ? e.got / e.total : 0;
      $("wdBar").style.width = (f * 100).toFixed(1) + "%";
      S.dl = "«" + id + "»: " + mbFa(e.got) + " از " + mbFa(e.total) + " (" + fa(Math.round(f * 100)) + "٪)";
      $("wdState").textContent = "در حال دانلود " + S.dl + (e.waiting ? " · منتظر اتصال اینترنت" : "");
    });
    var msg = "";
    try { await P.wDownload({ id: id }); msg = "مدل «" + id + "» دانلود شد و آماده است ✓"; if (hidden()) hook("done", { title: "مدل گفتار آفلاین آماده شد", body: (meta ? meta.fa : id) }); }
    catch (e) {
      msg = e && e.code === "CANCELLED" ? "دانلود متوقف شد؛ بعداً از همان‌جا ادامه پیدا می‌کند."
        : e && e.code === "BAD_HASH" ? "فایل دانلودشده با امضای SHA-256 مدل «" + id + "» نخواند (فایل خراب یا دست‌کاری‌شده) و پاک شد. دوباره «دانلود مدل» را بزنید؛ اگر باز تکرار شد، شبکه یا فیلترشکن فایل را عوض می‌کند."
        : "دانلود ممکن نشد: " + errMsg(e) + " — اتصال را بررسی کنید و دوباره «ادامهٔ دانلود» را بزنید، یا فایل مدل را جداگانه دانلود و با «وارد کردن فایل مدل» اضافه کنید.";
    }
    finally {
      try { h.remove(); } catch (e) { zfQuiet(e); }
      S.dl = null;
    }
    await wInfo(true); wdRender();
    $("wdState").textContent = msg + " · " + $("wdState").textContent;
    if (app()) app().log("گفتار آفلاین: " + msg);
  }
  async function wdImport() {
    var f = this.files && this.files[0], id = $("wdModel").value;
    this.value = "";
    if (!f) return;
    $("wdState").textContent = "در حال وارد کردن «" + f.name + "» به‌عنوان مدل «" + id + "»…";
    try {
      var path = await window.zfNative.toTemp(f, "model.bin", "", function (x) { $("wdState").textContent = "در حال کپی فایل مدل… " + fa(Math.round(x * 100)) + "٪"; });
      await P.wImport({ id: id, path: path });
      await wInfo(true); wdRender();
      $("wdState").textContent = "فایل «" + f.name + "» به‌عنوان مدل «" + id + "» وارد شد ✓ · " + $("wdState").textContent;
    } catch (e) { $("wdState").textContent = "وارد کردن ممکن نشد: " + errMsg(e); }
  }

  window.zfBg = {
    hook: hook, notifOff: function () { return !notifOn(); }, native: native,
    /* other scripts (zf-telegram.js) keep the service up for their own work: hold(tag, {title, text}) … release(tag) */
    hold: function (tag, info) { if (native) holdAdd(tag, info); },
    holdUpdate: function (tag, info) { if (!HS || !HS.has(tag)) return; holdInfo[tag] = Object.assign(holdInfo[tag] || {}, info || {}); if (!S.op) svcPaint(false); },
    release: function (tag) { if (native) holdDel(tag); },
    devAvailable: devAvailable, devModelName: devModelName, isDevModel: isDevModel, transcribe: transcribe
  };
  function init() {
    bgInit();
    /* a fresh page: tags the native side still holds belong to the page that was there before (reload, renderer crash) */
    if (P && P.reset) { try { P.reset({}).catch(function () {}); } catch (e) { zfQuiet(e); } }
    if (P) {
      wdInit();
      try { var app0 = app(); if (app0 && app0.sttProfId() === "@device") wdShow(true); } catch (e) { zfQuiet(e); }
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
