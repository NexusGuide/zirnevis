/* Panel pages and JSON routes of phase 4B (mixed into Panel like pages-p4.js).
   - /admin/broadcast: a new broadcast (text, or a photo / video / document / animation by upload or file_id, with a
     caption; inline URL buttons; the audience filters of the users list and the Telegram language, with the number of
     users it reaches) and the list of broadcasts with their progress.
   - /admin/broadcast/<id>: the preview, live counts (sent / failed / blocked / waiting), the test send to the admins,
     start now or at a Jalali date and time (PANEL_TZ), pause, resume, cancel, delete, and the users it failed for.
   Every action goes through Broadcasts (broadcast.js), which writes admin_audit. JSON under /api/admin/broadcasts*. */
"use strict";
const V = require("./views");
const J = require("../jalali");
const { fromSession } = require("../audit");
const { Redirect, UserError } = require("./pages-p1");
const { buttonsText, FILTER_KEYS } = require("../broadcast");

const { esc, fa, faNum, when, card, stat, btn, form, confirmBtn, field, grid, table, empty, alert, badge, hidden, icon, kv, toggle } = V;

const UPLOAD_MAX = 50 * 1048576;
const MULTIPART = new Set(["/admin/broadcast/new"]);
const BC_ST = { draft: ["پیش‌نویس", "plain"], scheduled: ["زمان‌بندی‌شده", "info"], running: ["در حال ارسال", "brand"], paused: ["متوقف", "warn"], done: ["تمام‌شده", "good"], cancelled: ["لغوشده", "bad"] };
const KIND_FA = { text: "متن", photo: "عکس", video: "ویدیو", document: "فایل", animation: "گیف", copy: "رونوشت پیام تلگرام" };
const ACTIONS_P4B = { "broadcast.create": "ساخت پیام همگانی", "broadcast.test": "ارسال آزمایشی پیام همگانی", "broadcast.start": "شروع پیام همگانی", "broadcast.schedule": "زمان‌بندی پیام همگانی",
  "broadcast.unschedule": "لغو زمان‌بندی پیام همگانی", "broadcast.pause": "توقف پیام همگانی", "broadcast.resume": "ادامهٔ پیام همگانی", "broadcast.cancel": "لغو پیام همگانی", "broadcast.delete": "حذف پیام همگانی" };
const LANGS = [["", "همهٔ زبان‌ها"], ["fa", "فارسی (fa)"], ["en", "انگلیسی (en)"], ["ar", "عربی (ar)"], ["tr", "ترکی (tr)"], ["ru", "روسی (ru)"], ["none", "نامشخص"]];

function who(c) { return fromSession(c.sess, c.ip); }
function bodyOf(c) { return c.body && typeof c.body === "object" ? c.body : {}; }
function bcBadge(st) { const x = BC_ST[st] || [st, "plain"]; return badge(st === "done", x[0], x[1]); }
function progress(v) { const p = Math.round((v.progress || 0) * 100); return '<progress class="bar" max="100" value="' + p + '" data-bc-k="bar">' + p + "%</progress>"; }
function filterOf(src) { const o = {}; for (const k of FILTER_KEYS) if (src[k] != null && String(src[k]).trim()) o[k] = String(src[k]).trim(); return o; }

const methods = {
  get bc() { return this.app.broadcasts; },
  routeP4B(c) {
    const p = c.p, get = c.req.method === "GET";
    if (p === "/admin/broadcast" && get) return this.bcPage(c);
    if (p === "/admin/broadcast" && !get) return this.bcCreate(c); // an old bookmark / form without a file
    if (p === "/admin/broadcast/new" && !get) return this.bcCreate(c);
    if (p === "/admin/broadcast/action" && !get) return this.bcAction(c);
    const m = /^\/admin\/broadcast\/(\d{1,12})$/.exec(p);
    if (m && get) return this.bcView(c, Number(m[1]));
    return null;
  },
  /* a short summary of a filter, in words */
  filterText(f) {
    const parts = [], P = this.plans;
    if (f.tag) parts.push("برچسب «" + esc(f.tag) + "»");
    if (f.plan) parts.push(f.plan === "none" ? "بدون اشتراک" : "پلن «" + esc((P.get(f.plan) || { title: f.plan }).title) + "»");
    if (f.lang) parts.push("زبان " + esc((LANGS.find((x) => x[0] === f.lang) || [0, f.lang])[1]));
    if (f.seen) parts.push("فعال در " + faNum(f.seen) + " روز اخیر");
    if (f.idle) parts.push("بی‌کار بیش از " + faNum(f.idle) + " روز");
    for (const [k, t] of [["cmin", "اعتبار ≥ "], ["cmax", "اعتبار ≤ "], ["wmin", "کیف پول ≥ "], ["wmax", "کیف پول ≤ "]]) if (f[k]) parts.push(t + faNum(f[k]));
    return parts.length ? parts.join("، ") : "همهٔ کاربران فعال";
  },
  bcForm(c, vals) {
    const v = vals || {}, plans = this.plans.list(), tags = this.users.allTags();
    const sel = (name, label, options) => field(name, label, { type: "select", options, value: v[name] || "" });
    const audience = grid(sel("tag", "برچسب", [["", "همه"]].concat(tags.map((x) => [x.tag, x.tag + " (" + fa(x.n) + ")"]))) +
      sel("plan", "پلن", [["", "همه"], ["none", "بدون اشتراک فعال"]].concat(plans.map((x) => [x.id, x.title]))) + sel("lang", "زبان تلگرام کاربر", LANGS) +
      sel("seen", "فعالیت", [["", "هر زمان"], ["1", "فعال امروز"], ["7", "فعال ۷ روز"], ["30", "فعال ۳۰ روز"]]) + sel("idle", "بی‌کاری", [["", "—"], ["30", "بی‌کار ۳۰ روز"], ["90", "بی‌کار ۹۰ روز"]]) +
      ["cmin:کمترین اعتبار", "cmax:بیشترین اعتبار", "wmin:کمترین کیف پول (تومان)", "wmax:بیشترین کیف پول (تومان)"].map((x) => { const [k, t] = x.split(":"); return field(k, t, { dir: "ltr", inputmode: "numeric", value: v[k] || "" }); }).join(""));
    const inner = grid(field("title", "عنوان (فقط برای فهرست پنل)", { value: v.title || "", full: true }) +
      field("text", "متن پیام یا توضیح فایل", { type: "textarea", rows: 6, full: true, value: v.text || "", attrs: ' maxlength="4096" data-preview="bc"', help: "متن تا ۴۰۹۶ نویسه؛ توضیح فایل تا ۱۰۲۴. {name} نام کاربر، {username} و {id} برای هر کاربر پر می‌شوند." }) +
      toggle("html", "قالب HTML (‎<b>، <i>، <a href>، <code>‎)", v.html === "on" || v.html === true, "خاموش: متن همان‌طور که هست فرستاده می‌شود.") +
      field("file", "عکس، ویدیو، فایل یا گیف (اختیاری)", { type: "file", help: "حداکثر ۵۰ مگابایت؛ یک بار آپلود می‌شود و بقیه با file_id تلگرام فرستاده می‌شوند." }) +
      field("file_id", "یا شناسهٔ فایل تلگرام (file_id)", { dir: "ltr", value: v.file_id || "" }) +
      field("kind", "نوع فایل", { type: "select", value: v.kind || "auto", options: [["auto", "خودکار (از نوع فایل)"], ["photo", "عکس"], ["video", "ویدیو"], ["document", "فایل"], ["animation", "گیف (انیمیشن)"]] }) +
      field("buttons", "دکمه‌های لینک (اختیاری)", { type: "textarea", rows: 3, full: true, dir: "ltr", value: v.buttons || "", placeholder: "کانال ما | https://t.me/channel\nسایت | https://example.com || راهنما | https://example.com/help", help: "هر خط یک ردیف: «متن دکمه | نشانی»؛ چند دکمه در یک ردیف با «||». حداکثر ۱۰ ردیف و ۴ دکمه در هر ردیف." }));
    return '<form method="post" action="/admin/broadcast/new" enctype="multipart/form-data">' + V.csrf(c.sess) + card("پیام تازه", inner, { icon: "megaphone" }) +
      card("مخاطبان", audience + '<p class="help">کاربرانی که ربات را بسته‌اند، مسدودها و ردشده‌ها هیچ‌وقت پیام نمی‌گیرند. فهرست نهایی هنگام شروع ارسال ساخته می‌شود.</p>', { icon: "users", foot: btn("ساخت پیش‌نویس", { icon: "check" }) }) + "</form>";
  },
  bcPage(c, error, vals) {
    const list = this.bc.list(30), act = this.bc.active(), rate = this.bc.rate();
    let html = "";
    if (act) { const v = this.bc.view(act); html += alert("info", 'در حال ارسال: <a href="/admin/broadcast/' + v.id + '">' + esc(v.title || "#" + v.id) + "</a> — " + faNum(v.counts.done) + " از " + faNum(v.counts.total), { raw: true, title: "پیام همگانی در جریان" }); }
    html += this.bcForm(c, vals);
    html += card("پیام‌های همگانی", table(["پیام", "نوع", "وضعیت", "پیشرفت", { t: "رسید", cls: "num" }, { t: "بسته/خطا", cls: "num hide-md" }, "زمان", { t: "", cls: "act" }], list.map((v) => [
      '<a class="cell-title" href="/admin/broadcast/' + v.id + '">#' + faNum(v.id) + " " + esc(v.title || "") + "</a>", esc(KIND_FA[v.kind] || v.kind), bcBadge(v.status), v.counts.total ? progress(v) : "—",
      faNum(v.counts.sent), faNum(v.counts.blocked) + " / " + faNum(v.counts.failed), v.scheduledAt && v.status === "scheduled" ? esc(fa(v.scheduled)) : when(v.startedAt || v.createdAt),
      btn("", { href: "/admin/broadcast/" + v.id, kind: "ghost", size: "sm", icon: "left", title: "باز کردن" })]), { empty: empty("megaphone", "هنوز پیام همگانی‌ای نیست", "") }), { icon: "megaphone", flush: true });
    return { title: "پیام همگانی", desc: "متن، عکس، ویدیو یا فایل با دکمه، برای همه یا گروهی از کاربران؛ اول برای ادمین‌ها آزمایشی می‌رود، بعد با سرعت " + faNum(rate) + " پیام در ثانیه (<a href=\"/admin/settings/other#sec-limits\">تنظیم</a>). صف ارسال پس از ری‌استارت ادامه پیدا می‌کند.", body: html, error };
  },
  bcCreate(c) {
    const f = c.form || {}, up = c.files && c.files.file;
    let v;
    try {
      v = this.bc.create({ title: f.title, text: f.text, html: f.html === "on", kind: f.kind, buttons: f.buttons, fileId: up ? null : f.file_id, file: up || null, filter: filterOf(f) }, who(c));
    } catch (e) { if (!e.user) throw e; return Object.assign(this.bcPage(c, e.message, f), { status: 400 }); }
    return new Redirect("/admin/broadcast/" + v.id + "?m=saved");
  },
  bcView(c, id, error) {
    const b = this.bc.row(id);
    if (!b) return null;
    const v = this.bc.view(b), C = v.counts, H = { id: v.id };
    const actions = [];
    const act = (a, label, o = {}) => form("/admin/broadcast/action", c.sess, hidden(Object.assign({ act: a }, H)), label, Object.assign({ foot: false, kind: "secondary" }, o));
    const sure = (a, label, title, text, o = {}) => confirmBtn(Object.assign({ label, title, text, action: "/admin/broadcast/action", sess: c.sess, hidden: Object.assign({ act: a }, H), confirm: label }, o));
    if (["draft", "scheduled"].includes(v.status)) actions.push(act("test", "ارسال آزمایشی به ادمین‌ها", { icon: "send", kind: v.testedAt ? "secondary" : "primary" }));
    if (["draft", "scheduled"].includes(v.status)) actions.push(sure("start", "شروع ارسال", "ارسال همین حالا شروع شود؟", "برای حدود " + faNum(this.bc.audience(v.filter)) + " کاربر (" + this.filterText(v.filter) + ").", { kind: "primary", tone: "brand", icon: "megaphone" }));
    if (v.status === "scheduled") actions.push(act("unschedule", "لغو زمان‌بندی", { icon: "restore" }));
    if (v.status === "running") actions.push(act("pause", "توقف", { icon: "clock" }));
    if (v.status === "paused") actions.push(act("resume", "ادامه", { icon: "restore", kind: "primary" }));
    if (["draft", "scheduled", "running", "paused"].includes(v.status)) actions.push(sure("cancel", "لغو", "این پیام همگانی لغو شود؟", "کاربرانی که هنوز نگرفته‌اند دیگر نمی‌گیرند؛ برگشت‌پذیر نیست.", { icon: "ban" }));
    if (["draft", "done", "cancelled"].includes(v.status)) actions.push(sure("delete", "حذف", "پاک شود؟", "این پیام و آمار ارسالش پاک می‌شود.", { icon: "trash" }));
    let html = "";
    if (!v.testedAt && ["draft", "scheduled"].includes(v.status) && v.kind !== "copy" && this.app.settings.get("bc_require_test") !== false) html += alert("warn", "پیش از شروع یا زمان‌بندی، یک بار «ارسال آزمایشی به ادمین‌ها» را بزنید و پیام را در تلگرام ببینید.", { compact: true });
    if (v.error) html += alert("bad", "ارسال متوقف شد: " + esc(v.error), { raw: true, compact: true });
    html += '<div class="stats" data-bc-poll="' + (v.status === "running" ? v.id : "") + '">' + stat({ label: "رسید", value: '<span data-bc-k="sent">' + faNum(C.sent) + "</span>", icon: "check", tone: "good" }) +
      stat({ label: "در صف", value: '<span data-bc-k="pending">' + faNum(C.pending) + "</span>", icon: "clock", tone: "info", sub: v.etaSec ? "حدود " + faNum(Math.ceil(v.etaSec / 60)) + " دقیقه" : "" }) +
      stat({ label: "ربات را بسته بودند", value: '<span data-bc-k="blocked">' + faNum(C.blocked) + "</span>", icon: "ban", tone: "warn" }) + stat({ label: "خطا", value: '<span data-bc-k="failed">' + faNum(C.failed) + "</span>", icon: "warn", tone: "bad" }) + "</div>";
    html += card("وضعیت", kv([["وضعیت", '<span data-bc-k="status">' + bcBadge(v.status) + "</span>"], ["پیشرفت", C.total ? progress(v) + ' <span class="small">' + faNum(C.done) + " از " + faNum(C.total) + "</span>" : "هنوز شروع نشده"],
      ["نوع", esc(KIND_FA[v.kind] || v.kind) + (v.fileName ? ' <span class="mono small">' + esc(v.fileName) + "</span>" : "")], ["مخاطبان", esc(this.filterText(v.filter)) + (C.total ? "" : " — اکنون " + faNum(this.bc.audience(v.filter)) + " کاربر")],
      ["ارسال آزمایشی", v.testedAt ? esc(fa(J.jdatetime(v.testedAt))) : "انجام نشده"], v.scheduledAt ? ["زمان ارسال", esc(fa(v.scheduled)) + " (" + esc(J.TZ) + ")"] : null,
      ["ساخت", esc(fa(J.jdatetime(v.createdAt))) + ' <span class="mono small">' + esc(v.actor || "") + "</span>"], v.startedAt ? ["شروع", esc(fa(J.jdatetime(v.startedAt)))] : null, v.finishedAt ? ["پایان", esc(fa(J.jdatetime(v.finishedAt)))] : null]) +
      '<div class="btn-row mt-4">' + actions.join("") + "</div>", { icon: "megaphone" });
    if (["draft", "scheduled"].includes(v.status)) {
      const at = v.scheduledAt || Math.floor(Date.now() / 1000) + 3600;
      html += card("زمان‌بندی", form("/admin/broadcast/action", c.sess, hidden(Object.assign({ act: "schedule" }, H)) + grid(field("date", "تاریخ (شمسی)", { dir: "ltr", value: fa(J.jday(at)), placeholder: "۱۴۰۵/۰۹/۲۰", required: true }) +
        field("time", "ساعت (" + J.TZ + ")", { dir: "ltr", value: fa(J.hhmm(at)), placeholder: "۲۱:۳۰", required: true })), v.status === "scheduled" ? "تغییر زمان" : "زمان‌بندی", { icon: "clock" }), { icon: "clock", desc: "در این زمان ارسال خودکار شروع می‌شود (حتی اگر ربات در این فاصله ری‌استارت شود)." });
    }
    const rows = JSON.parse(JSON.stringify(v.buttons || []));
    const preview = v.kind === "copy" ? '<p class="small muted">رونوشت پیامی که ادمین در تلگرام فرستاد (' + faNum(b.from_mid) + ").</p>" : '<div class="tg-preview"><div class="bubble">' + (v.fileName || v.fileId ? '<p class="small muted">' + icon("file", "ic-sm") + " " + esc(KIND_FA[v.kind]) + "</p>" : "") + '<div class="pre-wrap">' + esc(v.text) + "</div></div>" +
      (rows.length ? '<div class="tg-kb">' + rows.map((r) => '<div class="tg-row">' + r.map((x) => '<a class="chip" href="' + esc(x.url) + '" rel="noreferrer noopener" target="_blank">' + esc(x.text) + "</a>").join("") + "</div>").join("") + "</div>" : "") + "</div>" +
      (rows.length ? '<p class="help mt-2">دکمه‌ها به‌صورت متن: <span class="mono ltr">' + esc(buttonsText(rows)) + "</span></p>" : "");
    html += card("پیش‌نمایش", preview, { icon: "message" });
    const bad = this.s.all("SELECT t.user_id, t.status, t.error, t.tries, u.username, u.first_name FROM broadcast_targets t LEFT JOIN users u ON u.id=t.user_id WHERE t.broadcast_id=? AND t.status IN ('failed','blocked') ORDER BY t.at DESC LIMIT 30", v.id);
    if (bad.length) html += card("نرسیده‌ها", table(["کاربر", "وضعیت", "خطا", { t: "تلاش", cls: "num" }], bad.map((r) => ['<a href="/admin/users/' + r.user_id + '">' + esc(r.first_name || (r.username ? "@" + r.username : String(r.user_id))) + '</a><span class="cell-sub ltr">' + r.user_id + "</span>",
      r.status === "blocked" ? badge(false, "ربات را بسته", "warn") : badge(false, "خطا", "bad"), '<span class="cell-err">' + esc(r.error || "") + "</span>", faNum(r.tries)])), { icon: "warn", flush: true });
    return { title: "پیام همگانی #" + faNum(v.id), desc: '<a href="/admin/broadcast">' + icon("right", "ic-sm") + " همهٔ پیام‌های همگانی</a>", body: html, error };
  },
  async bcAction(c) {
    const f = c.form || {}, id = Number(f.id), w = who(c), B = this.bc;
    let m = "saved";
    try {
      if (f.act === "test") { const r = await B.test(id, w); if (!r.ok) throw new UserError("ارسال آزمایشی به هیچ ادمینی نرسید: " + r.errors.join(" · ")); m = "sent"; }
      else if (f.act === "start") B.start(id, w);
      else if (f.act === "schedule") { const at = J.parseAt(f.date, f.time); if (!at) throw new UserError("تاریخ (مثلاً ۱۴۰۵/۰۹/۲۰) یا ساعت (مثلاً ۲۱:۳۰) درست نیست."); B.schedule(id, at, w); }
      else if (f.act === "unschedule") B.unschedule(id, w);
      else if (f.act === "pause") B.pause(id, w);
      else if (f.act === "resume") B.resume(id, w);
      else if (f.act === "cancel") B.cancel(id, w);
      else if (f.act === "delete") { B.remove(id, w); return new Redirect("/admin/broadcast?m=deleted"); }
      else throw new UserError("کار ناشناخته.");
    } catch (e) { if (!e.user && !(e && e.desc)) throw e; return Object.assign(this.bcView(c, id, e.message) || {}, { status: 400 }); }
    return new Redirect("/admin/broadcast/" + id + "?m=" + m);
  }
};

const API = {
  "GET /api/admin/broadcasts": function (c) { const sp = c.url.searchParams; return { broadcasts: this.bc.list(Math.min(100, Number(sp.get("limit")) || 30), Math.max(0, Number(sp.get("offset")) || 0)), running: this.bc.running() }; },
  "GET /api/admin/broadcasts/get": function (c) { const b = this.bc.row(Number(c.url.searchParams.get("id"))); if (!b) throw new UserError("چنین پیام همگانی‌ای نیست."); return { broadcast: this.bc.view(b) }; },
  "GET /api/admin/broadcasts/audience": function (c) { return { users: this.bc.audience(filterOf(Object.fromEntries(c.url.searchParams))) }; },
  "POST /api/admin/broadcasts": function (c) { const b = bodyOf(c); return { broadcast: this.bc.create({ title: b.title, text: b.text, html: !!b.html, kind: b.kind, fileId: b.fileId, buttons: b.buttons, filter: b.filter || {} }, who(c)) }; },
  "POST /api/admin/broadcasts/action": async function (c) {
    const b = bodyOf(c), id = Number(b.id), w = who(c), B = this.bc;
    if (b.act === "test") return { test: await B.test(id, w), broadcast: B.view(B.row(id)) };
    if (b.act === "schedule") { const at = b.at != null ? Number(b.at) : J.parseAt(b.date, b.time); if (!at) throw new UserError("زمان درست نیست."); return { broadcast: B.schedule(id, at, w) }; }
    if (b.act === "delete") { B.remove(id, w); return { deleted: true }; }
    const fn = { start: "start", unschedule: "unschedule", pause: "pause", resume: "resume", cancel: "cancel" }[b.act];
    if (!fn) throw new UserError("کار ناشناخته.");
    return { broadcast: B[fn](id, w) };
  }
};

module.exports = { methods, API, ACTIONS_P4B, MULTIPART, UPLOAD_MAX, BC_ST };
