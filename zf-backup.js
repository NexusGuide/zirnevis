/* زیرنویس فارسی — zf-backup.js: additions to «پشتیبان و همگام‌سازی» (#/backup), which already syncs the library,
   settings, profiles, glossaries and translation memory with a secret GitHub Gist or Google Drive's appDataFolder
   (Google Identity Services token client, the user's own OAuth Client ID) and writes a plain .json backup (index.html, section 5).
   This module adds:
     - more data in every backup and sync: the «پروژه‌ها» list (subtitles and settings of each project; videos stay on the device)
       and the vocabulary notebook of «دفترچهٔ لغت»;
     - API keys only when the user ticks the encrypted option: AES-GCM 256 with a key from PBKDF2-SHA256 (310 000 rounds)
       over a passphrase that is never stored (it stays in memory until the page closes); the Telegram bot token never travels;
     - a .zip backup file (export and restore) that works without any account, next to the existing .json;
     - the time of the last cloud backup and of the last backup file, and an optional cloud backup after each finished job. */
(function () {
  "use strict";
  var H = window.ZCLOUD_HOST;
  if (!H || !H.ds) return;
  var doc = document;
  function $(id) { return doc.getElementById(id); }
  var fa = H.toFa;
  var KEY = "zf-bk", NB_KEY = "zf-lv-nb", LS_EXTRA = ["zf-lv-nb", "zf-lv-cfg", "zf-bg-notif", "zf-bg-keep"];
  var ITER = 310000;
  var cfg = (function () { var o = {}; try { o = JSON.parse(localStorage.getItem(KEY) || "null") || {}; } catch (e) {} return Object.assign({ enc: false, auto: false, lastFile: 0, lastAuto: 0 }, o); })();
  function save() { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} }
  var pass = ""; /* passphrase: memory only */
  var pendingEnc = null; /* encrypted keys from a restore that is waiting for its passphrase */

  function el(tag, cls, text) { var e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(text, cls) { var b = el("button", cls || "btn x-btn", text); b.type = "button"; return b; }
  function when(t) { return t ? H.faTime(t) : "هنوز نه"; }

  /* ---------- AES-GCM with a passphrase ---------- */
  var CS = window.crypto && window.crypto.subtle;
  function b64(u8) { var s = ""; for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  function unb64(s) { var bin = atob(String(s || "")), u = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
  async function deriveKey(pw, salt, iter) {
    var base = await CS.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
    return CS.deriveKey({ name: "PBKDF2", salt: salt, iterations: iter, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function encrypt(obj, pw) {
    var salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    var k = await deriveKey(pw, salt, ITER);
    var ct = new Uint8Array(await CS.encrypt({ name: "AES-GCM", iv: iv }, k, new TextEncoder().encode(JSON.stringify(obj))));
    return { v: 1, alg: "AES-GCM-256", kdf: "PBKDF2-SHA256", iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
  }
  async function decrypt(env, pw) {
    var k = await deriveKey(pw, unb64(env.salt), +env.iter || ITER);
    var pt = await CS.decrypt({ name: "AES-GCM", iv: unb64(env.iv) }, k, unb64(env.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  }
  function fsKeys() { try { var f = JSON.parse(localStorage.getItem("zf-fs") || "null") || {}; return { osKey: f.osKey || "", sdKey: f.sdKey || "", token: f.token || "" }; } catch (e) { return {}; } }
  function encOn() { return !!(cfg.enc && CS); }

  /* a payload on its way out: encrypted keys when that is on and the passphrase is known */
  async function seal(o) {
    if (!o || !encOn()) return o;
    if (!pass) { o.keysNote = "encrypted keys skipped: no passphrase this session"; return o; }
    o.keysEnc = await encrypt({ keys: H.keyMap(), fs: fsKeys() }, pass);
    delete o.keys; o.hasKeys = false;
    if (o.ls && o.ls["zf-fs"]) { try { var f = JSON.parse(o.ls["zf-fs"]); delete f.osKey; delete f.sdKey; delete f.token; o.ls["zf-fs"] = JSON.stringify(f); } catch (e) {} }
    return o;
  }
  /* a payload coming in: open its encrypted keys when the passphrase is known, else keep them waiting */
  async function open(o) {
    if (!o || !o.keysEnc) return o;
    if (!pass) { pendingEnc = o.keysEnc; paint(); return o; }
    try { var k = await decrypt(o.keysEnc, pass); mergeKeys(o, k); pendingEnc = null; }
    catch (e) { pendingEnc = o.keysEnc; say("کلیدهای رمزگذاری‌شده با این عبارت عبور باز نشدند؛ بقیهٔ داده بازگردانده می‌شود.", true); }
    paint();
    return o;
  }
  function mergeKeys(o, k) {
    o.keys = Object.assign({}, o.keys || {}, (k && k.keys) || {});
    if (k && k.fs) {
      o.ls = o.ls || {};
      var f = {}; try { f = JSON.parse(o.ls["zf-fs"] || localStorage.getItem("zf-fs") || "null") || {}; } catch (e) {}
      ["osKey", "sdKey", "token"].forEach(function (q) { if (k.fs[q]) f[q] = k.fs[q]; });
      o.ls["zf-fs"] = JSON.stringify(f);
    }
  }
  /* the keys of a restore that arrived before its passphrase */
  async function openPending() {
    if (!pendingEnc) return;
    if (!pass) { say("اول عبارت عبور را وارد کنید.", true); return; }
    try {
      var k = await decrypt(pendingEnc, pass), d = { app: "zirnevis-farsi", kind: "sync", version: 1 };
      mergeKeys(d, k);
      var nk = H.ds.apply(d); pendingEnc = null;
      var f = k.fs || {};
      [["osKey", f.osKey], ["sdKey", f.sdKey]].forEach(function (p) { var i = $(p[0]); if (i && p[1]) { i.value = p[1]; i.dispatchEvent(new Event("change")); } });
      say("کلیدها باز و بازگردانده شدند" + (nk ? " (" + fa(nk) + " کلید سرویس‌دهنده)" : "") + ".");
    } catch (e) { say("این عبارت عبور کلیدها را باز نکرد.", true); }
    paint();
  }

  /* ---------- extra data in every payload (called inside the app's dsPayload / dsApply) ---------- */
  function projectsOut() {
    var P = H.prj(); if (!P || !P.ok || !Array.isArray(P.list)) return null;
    return P.list.map(function (p) { var c = {}; Object.keys(p).forEach(function (k) { var v = p[k]; if (v instanceof Blob) return; c[k] = v; }); return c; });
  }
  function out(o) {
    var ls = {};
    LS_EXTRA.forEach(function (k) { try { var v = localStorage.getItem(k); if (v != null) ls[k] = v; } catch (e) {} });
    o.ext = { v: 1, ls: ls, projects: projectsOut() };
  }
  function mergeNb(incoming) {
    var cur = []; try { cur = JSON.parse(localStorage.getItem(NB_KEY) || "[]") || []; } catch (e) {}
    var inc = []; try { inc = JSON.parse(incoming) || []; } catch (e) { return; }
    if (!Array.isArray(inc)) return;
    var key = function (t) { return String(t || "").toLowerCase().replace(/[’']/g, "'").trim(); }, seen = {};
    cur.forEach(function (x) { seen[key(x.term)] = 1; });
    var add = inc.filter(function (x) { return x && x.term && !seen[key(x.term)]; });
    if (!add.length && cur.length) return 0;
    try { localStorage.setItem(NB_KEY, JSON.stringify(cur.concat(add))); } catch (e) {}
    return add.length;
  }
  async function projectsIn(list) {
    var P = H.prj(); if (!P || !P.ok || !Array.isArray(list)) return 0;
    var n = 0;
    for (var i = 0; i < list.length; i++) {
      var p = list[i]; if (!p || !p.id) continue;
      var have = null; for (var j = 0; j < P.list.length; j++) if (P.list[j].id === p.id) { have = P.list[j]; break; }
      if (have && (have.updated || 0) >= (p.updated || 0)) continue;
      var c = Object.assign({}, p);
      if (have) { c.vid = have.vid; } /* the video on this device stays linked */
      try { await H.prjPut("projects", c.id, c); } catch (e) { continue; }
      if (have) Object.keys(have).forEach(function (k) { delete have[k]; });
      if (have) Object.assign(have, c); else P.list.push(c);
      n++;
    }
    if (n) try { H.prjRender(); } catch (e) {}
    return n;
  }
  var lastIn = { nb: 0, prj: 0 };
  function inp(d) {
    var x = d && d.ext; lastIn = { nb: 0, prj: 0 };
    if (!x) return;
    if (x.ls) Object.keys(x.ls).forEach(function (k) {
      if (LS_EXTRA.indexOf(k) < 0) return;
      if (k === NB_KEY) { lastIn.nb = mergeNb(x.ls[k]) || 0; return; }
      try { localStorage.setItem(k, x.ls[k]); } catch (e) {}
    });
    if (Array.isArray(x.projects) && x.projects.length) projectsIn(x.projects).then(function (n) { lastIn.prj = n; if (n) H.logRun("پشتیبان · " + fa(n) + " پروژه بازگردانده یا به‌روز شد."); });
  }

  /* ---------- cloud: encrypt on the way out, open on the way in ---------- */
  ["gist", "gdrive"].forEach(function (k) {
    var b = H.ds.B[k]; if (!b || b.zfWrapped) return;
    var put = b.put, get = b.get;
    /* keep every other argument (the version read before a conditional write, see dsPut) */
    b.put = async function (o) { var a = Array.prototype.slice.call(arguments); a[0] = await seal(o); return put.apply(b, a); };
    b.get = async function () { return open(await get.apply(b, arguments)); };
    if (b.getAt) { var getAt = b.getAt; b.getAt = async function () { return open(await getAt.apply(b, arguments)); }; }
    b.zfWrapped = true;
  });

  /* ---------- .zip (stored or deflated entries, CRC-32) ---------- */
  var CRC = (function () { var t = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { var c = 0xFFFFFFFF; for (var i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  async function deflate(u8) {
    if (!window.CompressionStream) return null;
    try { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer()); } catch (e) { return null; }
  }
  async function inflate(u8) { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer()); }
  async function zipMake(files) {
    var parts = [], central = [], off = 0, enc = new TextEncoder();
    var d = new Date(), dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF, dd = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
    for (var i = 0; i < files.length; i++) {
      var name = enc.encode(files[i].name), data = typeof files[i].data === "string" ? enc.encode(files[i].data) : files[i].data;
      var crc = crc32(data), z = await deflate(data), meth = z && z.length < data.length ? 8 : 0, body = meth ? z : data;
      var lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x800, true); lh.setUint16(8, meth, true); lh.setUint16(10, dt, true); lh.setUint16(12, dd, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, body.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), name, body);
      var ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x800, true); ch.setUint16(10, meth, true); ch.setUint16(12, dt, true); ch.setUint16(14, dd, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, body.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true); ch.setUint32(42, off, true);
      central.push(new Uint8Array(ch.buffer), name);
      off += 30 + name.length + body.length;
    }
    var csize = central.reduce(function (a, u) { return a + u.length; }, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
    return new Blob(parts.concat(central, [new Uint8Array(e.buffer)]), { type: "application/zip" });
  }
  async function zipRead(u8) {
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), eocd = -1, out = {};
    for (var i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("not a zip");
    var n = dv.getUint16(eocd + 10, true), p = dv.getUint32(eocd + 16, true);
    for (var k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      var meth = dv.getUint16(p + 10, true), csz = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
      var name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + xl + cl;
      var ds = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true), data = u8.subarray(ds, ds + csz);
      if (meth === 0) out[name] = data; else if (meth === 8) out[name] = await inflate(data);
    }
    return out;
  }
  var README = "پشتیبان «زیرنویس فارسی»\n\nzirnevis-backup.json: پروژه‌ها (بدون ویدیو)، مجموعه‌ها و قسمت‌ها، تنظیمات، پروفایل‌ها، واژه‌نامه‌ها، حافظهٔ ترجمه و دفترچهٔ لغت.\n" +
    "ویدیوها در پشتیبان نیستند و روی همان دستگاه می‌مانند. توکن ربات تلگرام هیچ‌وقت در پشتیبان نمی‌رود.\n" +
    "کلیدهای API فقط وقتی هستند که گزینهٔ «کلیدها رمزگذاری‌شده» روشن بوده (AES-GCM با عبارت عبور شما) یا گزینهٔ کلیدهای بدون رمز روشن بوده است.\n" +
    "بازگردانی: تنظیمات › پشتیبان و همگام‌سازی › «بازگرداندن از ‎.zip یا ‎.json».\n";
  async function exportZip() {
    var ds = H.ds.cfg(), o = await seal(H.ds.payload(!encOn() && ds.keys));
    var stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    var subs = [];
    var blob = await zipMake([{ name: "zirnevis-backup.json", data: JSON.stringify(o) }, { name: "README.txt", data: README }].concat(subs));
    H.download(blob, "zirnevis-backup-" + stamp + ".zip", $("bkNote"), "اگر دانلود شروع نشد، مرورگر این صفحه اجازهٔ دانلود نمی‌دهد.");
    cfg.lastFile = Date.now(); save(); paint();
    var np = (o.ext && o.ext.projects || []).length;
    say("فایل پشتیبان ‎.zip ساخته شد: " + fa(o.lib.series.length) + " مجموعه، " + fa(np) + " پروژه" + (o.keysEnc ? "، کلیدها رمزگذاری‌شده" : o.hasKeys ? "، کلیدها بدون رمز (جای امن نگه دارید)" : "، بدون کلیدهای API") + ". ویدیوها در پشتیبان نیستند.");
    return o;
  }
  async function importFile(f) {
    var u8 = new Uint8Array(await f.arrayBuffer()), d;
    if (u8[0] === 0x50 && u8[1] === 0x4b) {
      var z = await zipRead(u8), nm = Object.keys(z).filter(function (k) { return /\.json$/i.test(k); })[0];
      if (!nm) throw new H.ApiError("داخل این فایل ‎.zip پشتیبانی نبود.", "zip without json", 0);
      d = JSON.parse(new TextDecoder().decode(z[nm]));
    } else d = JSON.parse(new TextDecoder().decode(u8));
    d = await open(d);
    var nk = H.ds.apply(d), ds = H.ds.cfg();
    ds.localAt = Date.now(); H.ds.save(); H.ds.ui();
    say("پشتیبان «" + f.name + "» بازگردانده شد" + (nk ? " (" + fa(nk) + " کلید API)" : "") + (lastIn.nb ? " · " + fa(lastIn.nb) + " واژهٔ تازه در دفترچه" : "") + (pendingEnc ? " · کلیدهای رمزگذاری‌شده منتظر عبارت عبورند" : "") + ". بعضی تنظیمات بعد از بارگذاری دوبارهٔ صفحه کامل اعمال می‌شوند.");
    return d;
  }

  /* ---------- auto cloud backup after a finished job ---------- */
  var jobErr = false, autoT = 0;
  doc.addEventListener("zf:job", function (e) {
    var k = e.detail && e.detail.k, op = e.detail && e.detail.op;
    if (k === "start") { jobErr = false; return; }
    if (k === "error") { jobErr = true; return; }
    if (k !== "end" || !cfg.auto) return;
    var ds = H.ds.cfg();
    if (ds.prov === "none" || jobErr || (op && (op.stopping || op.discard || op.keep))) return;
    clearTimeout(autoT);
    autoT = setTimeout(function () {
      if (H.state.busy) return;
      H.ds.run(H.ds.sync, "پشتیبان خودکار بعد از پایان کار").then(function (m) { if (m) { cfg.lastAuto = Date.now(); save(); paint(); } });
    }, 4000);
  });

  /* ---------- UI (a card under «پشتیبان و همگام‌سازی») ---------- */
  function say(t, bad) { var n = $("bkStatus"); if (!n) return; n.textContent = t; n.hidden = !t; n.classList.toggle("is-bad", !!bad); }
  function paint() {
    var ds = H.ds.cfg();
    var t = $("bkLast"); if (t) t.textContent = "آخرین پشتیبان ابری: " + (ds.prov === "none" ? "خاموش" : when(ds.lastSync)) + " · آخرین فایل پشتیبان: " + when(cfg.lastFile) + (cfg.lastAuto ? " · آخرین پشتیبان خودکار: " + when(cfg.lastAuto) : "");
    var pb = $("bkPassBox"); if (pb) pb.hidden = !cfg.enc && !pendingEnc;
    var ps = $("bkPassState"); if (ps) ps.textContent = !cfg.enc ? (pendingEnc && pass ? "عبارت عبور وارد شده است." : "") : pass ? "عبارت عبور برای این نشست وارد شده است." : "عبارت عبور هنوز وارد نشده؛ تا وارد نشود کلیدها در پشتیبان نمی‌روند.";
    var pe = $("bkPending"); if (pe) pe.hidden = !pendingEnc;
    var au = $("bkAutoNote"); if (au) au.hidden = !(cfg.auto && ds.prov === "none");
    var kw = $("dsKeys"); if (kw) { kw.disabled = !!cfg.enc; if (cfg.enc) kw.title = "با «کلیدها رمزگذاری‌شده» این گزینه لازم نیست"; else kw.removeAttribute("title"); }
  }
  function build() {
    var ds0 = $("dsCard"); if (!ds0 || $("bkCard")) return;
    var card = el("section", "x-card"); card.id = "bkCard"; card.setAttribute("aria-labelledby", "h-bk");
    var hr = el("div", "x-headrow"); var h = el("h2", "x-card__title", "فایل ‎.zip، کلیدهای رمزگذاری‌شده و پشتیبان خودکار"); h.id = "h-bk"; hr.appendChild(h); card.appendChild(hr);
    card.appendChild(el("p", "x-help", "پشتیبان (ابری و فایل) این‌ها را دارد: پروژه‌ها (بدون ویدیو)، مجموعه‌ها و قسمت‌ها، تنظیمات، پروفایل‌های سرویس‌دهنده (بدون کلید)، واژه‌نامه‌ها، حافظهٔ ترجمه و دفترچهٔ لغت. ویدیوها روی همین دستگاه می‌مانند و توکن ربات تلگرام هیچ‌وقت در پشتیبان نمی‌رود."));
    var last = el("p", "x-count", ""); last.id = "bkLast"; last.setAttribute("aria-live", "polite"); card.appendChild(last);

    var g1 = el("div", "x-group"); g1.appendChild(el("h3", null, "کلیدهای API"));
    var lab = el("label", "x-check"), cb = doc.createElement("input"); cb.type = "checkbox"; cb.id = "bkEnc"; cb.checked = !!cfg.enc; cb.disabled = !CS;
    lab.appendChild(cb); lab.appendChild(doc.createTextNode(" کلیدهای API هم در پشتیبان بروند، رمزگذاری‌شده با عبارت عبور (AES-GCM)")); g1.appendChild(lab);
    if (!CS) g1.appendChild(el("p", "x-note is-bad", "این مرورگر رمزنگاری WebCrypto ندارد (صفحه باید با https باز شود)."));
    var pb = el("div", "x-stack"); pb.id = "bkPassBox";
    var pf = el("label", "x-field"); pf.appendChild(el("span", null, "عبارت عبور (حداقل ۸ نویسه)"));
    var pi = doc.createElement("input"); pi.className = "x-input x-mono"; pi.id = "bkPass"; pi.type = "password"; pi.autocomplete = "new-password"; pi.spellcheck = false; pf.appendChild(pi); pb.appendChild(pf);
    var pbt = el("div", "x-btns"), setB = btn("به‌کار بردن عبارت عبور"); setB.id = "bkPassSet"; pbt.appendChild(setB); pb.appendChild(pbt);
    var pst = el("p", "x-help", ""); pst.id = "bkPassState"; pb.appendChild(pst);
    pb.appendChild(el("p", "x-help", "عبارت عبور هیچ‌جا ذخیره نمی‌شود و فقط تا بسته شدن برنامه در حافظه می‌ماند. اگر فراموشش کنید، کلیدها از پشتیبان بازنمی‌گردند (بقیهٔ داده بازمی‌گردد)."));
    g1.appendChild(pb);
    var pe = el("div", "x-note"); pe.id = "bkPending"; pe.hidden = true;
    pe.appendChild(el("p", null, "پشتیبانی که بازگردانده شد کلیدهای رمزگذاری‌شده دارد. عبارت عبورش را بالا وارد کنید و «باز کردن کلیدها» را بزنید."));
    var opB = btn("باز کردن کلیدها"); opB.id = "bkOpenKeys"; pe.appendChild(opB); g1.appendChild(pe);
    card.appendChild(g1);

    var g2 = el("div", "x-group"); g2.appendChild(el("h3", null, "پشتیبان خودکار"));
    var la = el("label", "x-check"), ca = doc.createElement("input"); ca.type = "checkbox"; ca.id = "bkAuto"; ca.checked = !!cfg.auto;
    la.appendChild(ca); la.appendChild(doc.createTextNode(" بعد از پایان موفق هر کار (ساخت، ترجمه، خروجی ویدیو و…) در Gist یا Google Drive پشتیبان گرفته شود")); g2.appendChild(la);
    var an = el("p", "x-note", "برای پشتیبان خودکار، بالا سرویس «GitHub Gist» یا «Google Drive» را انتخاب کنید."); an.id = "bkAutoNote"; an.hidden = true; g2.appendChild(an);
    card.appendChild(g2);

    var g3 = el("div", "x-group"); g3.appendChild(el("h3", null, "فایل پشتیبان ‎.zip (بدون حساب)"));
    var acts = el("div", "x-actions"), ex = btn("گرفتن پشتیبان ‎.zip"); ex.id = "bkZip";
    var imL = el("label", "btn x-btn x-file", "بازگرداندن از ‎.zip یا ‎.json"), im = doc.createElement("input"); im.type = "file"; im.id = "bkImport"; im.accept = ".zip,.json,application/zip,application/json"; imL.appendChild(im);
    acts.appendChild(ex); acts.appendChild(imL); g3.appendChild(acts);
    card.appendChild(g3);

    if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())
      card.appendChild(el("p", "x-note", "در برنامهٔ اندروید، گوگل ورود از داخل برنامه (WebView) را نمی‌پذیرد؛ برای Google Drive نسخهٔ وب را در Chrome باز کنید، یا از GitHub Gist یا فایل ‎.zip استفاده کنید."));
    var st = el("p", "x-status", ""); st.id = "bkStatus"; st.setAttribute("aria-live", "polite"); st.hidden = true; card.appendChild(st);
    var nt = el("p", "x-note", ""); nt.id = "bkNote"; nt.hidden = true; card.appendChild(nt);
    ds0.parentNode.insertBefore(card, ds0.nextSibling);

    cb.addEventListener("change", function () {
      cfg.enc = cb.checked; save();
      if (cfg.enc) { var kw = $("dsKeys"); if (kw && kw.checked) { kw.checked = false; kw.dispatchEvent(new Event("change")); } }
      paint();
    });
    setB.addEventListener("click", function () {
      var v = pi.value;
      if (v.length < 8) { say("عبارت عبور باید دست‌کم ۸ نویسه باشد.", true); return; }
      pass = v; pi.value = ""; say("عبارت عبور برای این نشست به کار رفت."); paint();
      if (pendingEnc) openPending();
    });
    opB.addEventListener("click", function () { if (pi.value.length >= 8) { pass = pi.value; pi.value = ""; } openPending(); });
    ca.addEventListener("change", function () { cfg.auto = ca.checked; save(); paint(); });
    ex.addEventListener("click", async function () {
      ex.disabled = true; say("در حال ساخت پشتیبان…");
      try { await exportZip(); } catch (e) { var er = H.errOf(e, "ساخت پشتیبان ممکن نشد."); say(er.fa + " " + String(er.raw || "").slice(0, 120), true); }
      finally { ex.disabled = false; }
    });
    im.addEventListener("change", async function () {
      var f = im.files && im.files[0]; im.value = ""; if (!f) return;
      say("در حال بازگرداندن…");
      try { await importFile(f); } catch (e) { var er = H.errOf(e, "این فایل پشتیبان معتبر نیست."); say(er.fa, true); }
      paint();
    });
    var dl = $("dsLast"); if (dl && window.MutationObserver) new MutationObserver(paint).observe(dl, { childList: true, characterData: true, subtree: true });
    ["dsProv"].forEach(function (id) { var x = $(id); if (x) x.addEventListener("change", function () { setTimeout(paint, 0); }); });
    paint();
  }

  window.zfBackup = { out: out, inp: inp, seal: seal, open: open, encrypt: encrypt, decrypt: decrypt, zipMake: zipMake, zipRead: zipRead, exportZip: exportZip, importFile: importFile,
    setPass: function (p) { pass = String(p || ""); paint(); } };
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", build); else build();
})();
