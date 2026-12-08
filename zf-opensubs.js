/* زیرنویس فارسی — zf-opensubs.js: additions to «زیرنویس آماده» (#/find), which already searches OpenSubtitles.com / SubDL /
   the no-key OpenSubtitles by file hash and by title / season / episode (index.html, "find subtitles online").
   This module adds:
     - native HTTP inside the Android app (Capacitor's built-in CapacitorHttp, called directly; fetch is not patched),
       so api.opensubtitles.com needs no proxy there and gets a real User-Agent;
     - the OpenSubtitles.com download quota: remaining / allowed downloads and the reset time, kept from every download
       answer and from /infos/user when signed in; a download with a known-empty quota is answered here instead of spent;
     - «دریافت و فقط ترجمه» on every result (the speech-to-text step is skipped: the file goes straight to translation);
     - the follow-ups after a download: auto-sync through window.zfSync when another module provides it (else the built-in
       «هماهنگ‌سازی خودکار»), then translation, plus buttons to run either one by hand.
   Default language: English when nothing was chosen before. */
(function () {
  "use strict";
  var H = window.ZCLOUD_HOST;
  if (!H) return;
  var doc = document;
  function $(id) { return doc.getElementById(id); }
  var fa = H.toFa;
  var QKEY = "zf-os-quota", UA = "zirnevis v1.0";
  var SUB_HOST = /(^|\.)(opensubtitles\.(com|org)|subdl\.com)$/i;

  function el(tag, cls, text) { var e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(text, cls) { var b = el("button", cls || "btn x-btn", text); b.type = "button"; return b; }

  /* ---------- native HTTP (Android app only) ---------- */
  var C = window.Capacitor;
  var NATIVE = !!(C && typeof C.isNativePlatform === "function" && C.isNativePlatform());
  function nativeHttp() { return NATIVE && C.Plugins && C.Plugins.CapacitorHttp && typeof C.Plugins.CapacitorHttp.request === "function" ? C.Plugins.CapacitorHttp : null; }
  function b64ToBytes(b64) { var bin = atob(String(b64 || "")), u = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
  function proxyAlways() { var px = $("fsProxy"), al = $("fsProxyAlways"); return !!(px && px.value.trim() && al && al.checked); }
  async function viaNative(url, init) {
    var N = nativeHttp(), u;
    if (!N) return null;
    try { u = new URL(url); } catch (e) { return null; }
    if (u.protocol !== "https:" || !SUB_HOST.test(u.hostname) || proxyAlways()) return null;
    init = init || {};
    var headers = {}, src = init.headers || {};
    Object.keys(src).forEach(function (k) { headers[k] = src[k]; });
    /* api.opensubtitles.com wants the app's own User-Agent; a browser cannot set it, the native stack can */
    if (/opensubtitles\.com$/i.test(u.hostname)) { headers["User-Agent"] = headers["X-User-Agent"] || UA; delete headers["X-User-Agent"]; }
    var data;
    if (init.body != null) { try { data = /json/i.test(headers["Content-Type"] || "") ? JSON.parse(init.body) : init.body; } catch (e) { data = init.body; } }
    var r = await N.request({ url: url, method: (init.method || "GET").toUpperCase(), headers: headers, data: data, responseType: "arraybuffer", connectTimeout: 20000, readTimeout: 60000 });
    var bytes = typeof r.data === "string" ? b64ToBytes(r.data) : new TextEncoder().encode(JSON.stringify(r.data == null ? "" : r.data));
    var h = new Headers(); Object.keys(r.headers || {}).forEach(function (k) { try { h.set(k, r.headers[k]); } catch (e) {} });
    var st = r.status >= 200 && r.status <= 599 ? r.status : 502;
    return new Response(st === 204 || st === 304 ? null : bytes, { status: st, headers: h });
  }

  /* ---------- OpenSubtitles.com download quota ---------- */
  function qGet() { try { return JSON.parse(localStorage.getItem(QKEY) || "null"); } catch (e) { return null; } }
  function qSet(q) { try { localStorage.setItem(QKEY, JSON.stringify(q)); } catch (e) {} paintQuota(); }
  function qReset(q) { var t = q && q.resetUtc ? Date.parse(q.resetUtc) : 0; return isFinite(t) ? t : 0; }
  /* a quota known to be empty, while its reset time has not come yet */
  function qEmpty() { var q = qGet(); if (!q || q.remaining == null || q.remaining > 0) return false; var t = qReset(q); return t ? Date.now() < t : Date.now() - (q.at || 0) < 6 * 3600000; }
  function quota(d) {
    if (!d || typeof d !== "object") return;
    var q = qGet() || {}, user = !!H.fs.token();
    if (q.user !== user) q = {}; /* signed in or out: the other account's numbers no longer apply */
    if (d.remaining != null) q.remaining = +d.remaining;
    if (d.requests != null) q.used = +d.requests;
    if (d.allowed_downloads != null) q.allowed = +d.allowed_downloads;
    if (d.remaining_downloads != null) q.remaining = +d.remaining_downloads;
    if (d.downloads_count != null) q.used = +d.downloads_count;
    if (d.reset_time_utc) q.resetUtc = d.reset_time_utc;
    if (d.reset_time) q.resetText = d.reset_time;
    if (d.level) q.level = d.level;
    if (q.allowed == null && q.used != null && q.remaining != null) q.allowed = q.used + q.remaining;
    q.at = Date.now(); q.user = user;
    qSet(q);
  }
  function fmtReset(q) {
    var t = qReset(q);
    if (t) { var m = Math.max(0, Math.round((t - Date.now()) / 60000)); if (m > 1440) return H.faTime(t); return m < 60 ? fa(m) + " دقیقهٔ دیگر" : fa(Math.floor(m / 60)) + " ساعت و " + fa(m % 60) + " دقیقهٔ دیگر"; }
    return q.resetText ? q.resetText : "";
  }
  function quotaText() {
    var q = qGet();
    if (!q || q.remaining == null) return "";
    if (q.resetUtc && Date.now() > qReset(q)) return "سهمیهٔ دانلود OpenSubtitles.com تازه شده است" + (q.allowed ? " (" + fa(q.allowed) + " در روز)" : "") + ".";
    var r = fmtReset(q);
    return "دانلود باقی‌ماندهٔ امروز در OpenSubtitles.com: " + fa(q.remaining) + (q.allowed ? " از " + fa(q.allowed) : "") + (r ? " · تازه می‌شود: " + r : "") + (q.user ? "" : " · بدون ورود (سهمیهٔ کمتر)");
  }
  function paintQuota() {
    var n = $("osQuota"); if (!n) return;
    var t = quotaText(); n.textContent = t; n.hidden = !t; n.classList.toggle("is-bad", qEmpty());
  }
  async function refreshQuota() {
    var key = $("osKey") && $("osKey").value.trim();
    if (!key || !H.fs.token()) { paintQuota(); return; }
    try { var d = await H.fs.json(H.fs.base() + "/infos/user", { headers: H.fs.headers(false) }, "OpenSubtitles.com"); quota(d && d.data ? d.data : d); }
    catch (e) { paintQuota(); }
  }

  /* fetch hook used by the app's fsFetch: answer a download with an empty quota here, else native HTTP when available */
  async function hookFetch(url, init) {
    if (/\/api\/v1\/download$/i.test(String(url).split("?")[0]) && qEmpty()) {
      var q = qGet() || {};
      return new Response(JSON.stringify({ message: "You have downloaded your allowed " + (q.allowed || 0) + " subtitles for 24h (quota, checked on the device)", reset_time: q.resetText || "", reset_time_utc: q.resetUtc || "" }), { status: 406, headers: { "Content-Type": "application/json" } });
    }
    try { return await viaNative(url, init); }
    catch (e) { H.logRun("درخواست بومی به " + String(url).replace(/\?.*$/, "") + " نشد؛ از مرورگر امتحان می‌شود: " + String((e && e.message) || e).slice(0, 120)); return null; }
  }

  /* ---------- follow-ups after a download ---------- */
  var want = null; /* { tr: true } while a «دریافت و فقط ترجمه» is in flight */
  var last = null;
  function say(t) { var s = $("fsStatus"); if (s) { s.hidden = false; s.textContent = t; } }
  async function runSync() {
    if (!H.state.file) { H.toast("برای هماهنگ‌سازی با صدا، اول ویدیو را انتخاب کنید."); return false; }
    if (typeof window.zfSync === "function") {
      H.logRun("هماهنگ‌سازی زیرنویس دریافت‌شده با zfSync");
      try { var r = await window.zfSync({ source: "opensubs", file: H.state.file, name: last && last.name }); return r !== false; }
      catch (e) { var er = H.errOf(e, "هماهنگ‌سازی خودکار ممکن نشد."); H.showError($("fsError"), er.fa, er.raw); return false; }
    }
    return H.sync();
  }
  async function runTr() {
    if (H.state.busy) { H.toast("کار دیگری در جریان است؛ بعد از پایانش «فقط ترجمه» را بزنید."); return false; }
    H.logRun("«فقط ترجمه»: زیرنویس دریافت‌شده بدون گفتار به متن به ترجمه می‌رود.");
    H.showTab("make");
    return H.generate({});
  }
  function renderNext(info) {
    var box = $("osNext"); if (!box) return;
    box.textContent = "";
    if (!info) { box.hidden = true; return; }
    box.appendChild(el("p", "x-help", "«" + info.name + "» باز شد. کار بعدی:"));
    var row = el("div", "x-btns");
    var bTr = btn(info.isTgt ? "زیرنویس فارسی است؛ ترجمه لازم نیست" : "فقط ترجمه (بدون گفتار به متن)", info.isTgt ? "btn x-btn" : "x-primary");
    bTr.disabled = !!info.isTgt;
    bTr.addEventListener("click", function () { runTr(); });
    var bS = btn(typeof window.zfSync === "function" ? "هماهنگ‌سازی خودکار با صدا" : "هماهنگ‌سازی با صدای ویدیو");
    bS.disabled = !H.state.file; if (!H.state.file) bS.title = "اول ویدیو را انتخاب کنید";
    bS.addEventListener("click", async function () { bS.disabled = true; try { var ok = await runSync(); say(ok ? "زیرنویس با صدا هماهنگ شد." : "هماهنگ‌سازی نشد؛ جزئیات در «هماهنگ‌سازی با صدا»."); } finally { bS.disabled = !H.state.file; } });
    var bEd = el("a", "btn x-btn", "رفتن به ویرایشگر"); bEd.href = "#/editor"; bEd.setAttribute("data-page", "editor");
    row.appendChild(bTr); row.appendChild(bS); row.appendChild(bEd);
    box.appendChild(row);
    box.hidden = false;
  }
  async function after(info) {
    last = info;
    var w = want; want = null;
    renderNext(info);
    var doSync = (w ? w.sync : $("fsAfterSync").checked) && !!H.state.file;
    var doTr = (w ? w.tr : $("fsAfterTr").checked) && !info.isTgt;
    if (doSync) {
      var ok = await runSync();
      say("«" + info.name + "» باز شد" + (ok ? " و با صدا هماهنگ شد." : "؛ هماهنگ‌سازی نشد (جزئیات در «هماهنگ‌سازی با صدا»)."));
    }
    if (doTr) await runTr();
    else if (w && w.tr && info.isTgt) H.toast("این زیرنویس از قبل فارسی است؛ ترجمه لازم نیست.");
    if (info.prov === "OpenSubtitles.com") refreshQuota();
  }

  /* «دریافت و فقط ترجمه» next to each result's own «دریافت و باز کردن» */
  function decorate() {
    var L = $("fsList"); if (!L) return;
    [].forEach.call(L.querySelectorAll(".x-fsrow"), function (row) {
      if (row.querySelector(".zf-os-tr")) return;
      var get = [].filter.call(row.querySelectorAll("button"), function (b) { return b.textContent === "دریافت و باز کردن"; })[0];
      if (!get) return;
      var pill = row.querySelector(".pill"), isFa = pill && pill.textContent === "فارسی";
      var wrap = el("div", "x-btns");
      get.parentNode.insertBefore(wrap, get); wrap.appendChild(get);
      /* a plain «دریافت و باز کردن» drops a «فقط ترجمه» left over from a download that failed */
      get.addEventListener("click", function () { if (!get.zfOwn) want = null; get.zfOwn = false; });
      if (isFa) return;
      var b = btn("دریافت و فقط ترجمه", "btn x-btn zf-os-tr");
      b.title = "زیرنویس دریافت و بدون مرحلهٔ گفتار به متن به فارسی ترجمه می‌شود";
      b.addEventListener("click", function () { want = { tr: true, sync: $("fsAfterSync").checked }; get.zfOwn = true; get.click(); });
      wrap.appendChild(b);
    });
  }

  function init() {
    var card = $("fsCard"); if (!card) return;
    /* English first unless the user chose something before */
    try { var c = H.fs.cfg(); if (!c.lang && $("fsLang")) $("fsLang").value = "en"; } catch (e) {}
    var q = el("p", "x-count", ""); q.id = "osQuota"; q.setAttribute("aria-live", "polite"); q.hidden = true;
    var err = $("fsError"); card.insertBefore(q, err);
    var next = el("div", "x-note"); next.id = "osNext"; next.hidden = true;
    card.insertBefore(next, $("fsList"));
    var hint = el("p", "x-help", NATIVE ? (nativeHttp() ? "در برنامهٔ اندروید درخواست‌های OpenSubtitles بدون پراکسی و مستقیم از گوشی فرستاده می‌شوند." : "") : "");
    if (hint.textContent) card.insertBefore(hint, $("fsSearch"));
    paintQuota();
    var setQ = el("p", "x-count", ""); setQ.id = "osQuotaSet";
    var info = $("osInfo"); if (info && info.parentNode) info.parentNode.insertBefore(setQ, info.nextSibling);
    var paintSet = function () { setQ.textContent = quotaText(); setQ.hidden = !setQ.textContent; };
    paintSet();
    var L = $("fsList");
    if (L && window.MutationObserver) new MutationObserver(decorate).observe(L, { childList: true });
    decorate();
    doc.addEventListener("zf:page", function (e) { if (e.detail && (e.detail.page === "find" || e.detail.page === "sources")) { paintQuota(); paintSet(); if (e.detail.changed) refreshQuota().then(paintSet); } });
    var lo = $("osLogin"); if (lo) lo.addEventListener("click", function () { setTimeout(function () { refreshQuota().then(paintSet); }, 2500); });
    var out = $("osLogout"); if (out) out.addEventListener("click", function () { var qq = qGet(); if (qq) { qq.user = false; qSet(qq); } paintSet(); });
    setInterval(function () { if (!doc.hidden) { paintQuota(); paintSet(); } }, 60000);
  }

  window.zfOpenSubs = { fetch: hookFetch, quota: quota, after: after, quotaText: quotaText, refreshQuota: refreshQuota, native: !!nativeHttp() };
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", init); else init();
})();
