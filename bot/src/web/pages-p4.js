/* Panel pages and JSON routes of phase 4A (mixed into Panel like pages-p1.js): users and support.
   - /admin/users: search and filters (tag, plan, status, activity, balance), sort, pages.
   - /admin/users/<id>: the whole profile — Telegram id, username and name, join date (Jalali) and last activity, the
     first source and who invited them, plan and subscriptions, credits and the toman wallet with their ledgers, jobs,
     Stars payments and card orders (receipts), tags and private notes, block / unblock with a reason, the per-user
     limits and special model / price (pages-conf.js: the user's special override), a direct message (text, optional
     photo or document) with its history, and the user's tickets.
   - /admin/tickets, /admin/tickets/<id>: the support inbox, the thread (files by Telegram file_id, photos shown),
     replies (text, optional file) and the status open / answered / closed.
   Every change goes through Users / Tickets / PlanConf / Wallet, which write admin_audit. JSON under /api/admin/*
   (session + X-CSRF) does the same work. */
"use strict";
const V = require("./views");
const J = require("../jalali");
const { fromSession } = require("../audit");
const { STATUS, ST_FA } = require("../tickets");
const { Redirect, UserError } = require("./pages-p1");

const { esc, fa, faNum, when, card, stat, btn, form, confirmBtn, field, grid, table, empty, alert, badge, hidden, icon, toolbar, kv, pager, initial } = V;

const PER = 25, UPLOAD_MAX = 20 * 1048576;
/* forms that may send a file (multipart/form-data) */
const MULTIPART = new Set(["/admin/users/message", "/admin/tickets/reply"]);
const ACTIONS_P4 = { "user.tags": "برچسب‌های کاربر", "user.note_add": "یادداشت کاربر", "user.note_delete": "حذف یادداشت کاربر", "user.ban": "مسدود کردن کاربر", "user.unban": "رفع مسدودیت کاربر",
  "user.message": "پیام مستقیم به کاربر", "ticket.reply": "پاسخ تیکت", "ticket.status": "وضعیت تیکت" };
const JOB_ST = { queued: ["در صف", "info"], running: ["در حال اجرا", "brand"], done: ["موفق", "good"], failed: ["ناموفق", "bad"], cancelled: ["لغوشده", "warn"] };
const SRC_FA = { bot: "ربات", api: "برنامه (API)", stt: "گفتار به متن" };
const LEDGER_FA = { admin: "مدیر", api: "ترجمه از برنامه", batch: "ترجمهٔ فایل", ref: "پاداش دعوت", ref_new: "هدیهٔ دعوت", refund: "بازپرداخت Stars", refund_failed: "برگشت کار ناموفق", refund_partial: "برگشت بخشی", refund_restart: "برگشت پس از راه‌اندازی دوباره", refund_cancel: "برگشت کار لغوشده", stars: "خرید با Stars", stt: "گفتار به متن", stt_extra: "گفتار به متن (اضافه)", trial: "هدیهٔ شروع" };
const ORDER_FA = { open: ["باز", "info"], submitted: ["در انتظار بررسی", "warn"], approved: ["تأییدشده", "good"], rejected: ["ردشده", "bad"], expired: ["منقضی", "plain"], cancelled: ["لغوشده", "plain"], reversed: ["برگشت‌خورده", "bad"] };
const TK_TONE = { open: "warn", answered: "info", closed: "plain" };
const STATUS_F = { "": "همه", active: "فعال", banned: "مسدود", blocked: "ربات را بسته‌اند", admin: "ادمین‌ها" };
const SORTS = { new: "تازه‌ترین", seen: "آخرین بازدید", credits: "بیشترین اعتبار", wallet: "بیشترین کیف پول", jobs: "بیشترین کار" };

function who(c) { return fromSession(c.sess, c.ip); }
function bodyOf(c) { return c.body && typeof c.body === "object" ? c.body : {}; }
function nowS() { return Math.floor(Date.now() / 1000); }
function faDigits(s) { return String(s || "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)); }
function pageOf(url) { const n = parseInt(url.searchParams.get("page"), 10); return Number.isFinite(n) && n > 0 ? Math.min(n, 100000) : 1; }
function qs(base, params) { const u = new URLSearchParams(); Object.entries(params).forEach(([k, v]) => { if (v != null && v !== "" && !(k === "page" && Number(v) === 1)) u.set(k, v); }); const s = u.toString(); return base + (s ? "?" + s : ""); }
function userName(u) { return u ? ((u.first_name || "").trim() || (u.username ? "@" + u.username : String(u.id))) : "—"; }
function userCell(u) { return '<a class="cell-user" href="/admin/users/' + u.id + '"><span class="avatar">' + initial(u.first_name || u.username || u.id) + '</span><span><span class="cell-title">' + esc(userName(u)) + '</span><span class="cell-sub ltr">' + (u.username ? "@" + esc(u.username) + " · " : "") + u.id + "</span></span></a>"; }
function jobBadge(st) { const x = JOB_ST[st] || [st, ""]; return badge(false, x[0], x[1] || "plain"); }
function tkBadge(st) { return badge(false, ST_FA[st] || st, TK_TONE[st] || "plain"); }
function jd(t) { return t ? '<time title="' + esc(fa(J.jdatetime(t))) + '">' + esc(fa(J.jday(t))) + "</time>" : '<span class="muted">—</span>'; }
function multiline(t) { return esc(String(t || "")).replace(/\n/g, "<br>"); }
function srcText(s, src) {
  if (!src) return "—";
  if (src === "direct") return "مستقیم (/start)";
  if (src === "link") return "لینک فایل";
  const r = /^ref:(\d+)$/.exec(src);
  if (r) { const u = s.user(Number(r[1])); return 'دعوت <a href="/admin/users/' + r[1] + '">' + esc(userName(u || { id: r[1] })) + "</a>"; }
  return '<span class="mono">' + esc(src) + "</span>";
}
/* a form that may carry a file */
function fileForm(action, sess, inner, label, extraHidden) {
  return '<form method="post" action="' + esc(action) + '" enctype="multipart/form-data">' + V.csrf(sess) + hidden(extraHidden) + inner + '<div class="btn-row mt-4">' + btn(label, { icon: "send" }) + "</div></form>";
}
function fileFields(prefix) {
  return field(prefix + "file", "عکس یا فایل (اختیاری)", { type: "file", help: "عکس JPEG/PNG/WebP به‌صورت عکس فرستاده می‌شود و بقیه به‌صورت فایل؛ حداکثر ۲۰ مگابایت." }) +
    field(prefix + "file_id", "یا شناسهٔ فایل تلگرام (file_id)", { dir: "ltr", help: "اختیاری؛ فایلی که ربات قبلاً دیده" }) +
    field(prefix + "kind", "نوع فایل با file_id", { type: "select", options: [["photo", "عکس"], ["document", "فایل"]] });
}
function msgBody(c, prefix = "") {
  const f = c.form || {}, up = c.files && c.files[prefix + "file"];
  return { text: f[prefix + "text"], file: up || null, fileId: up ? null : String(f[prefix + "file_id"] || "").trim() || null, kind: f[prefix + "kind"] === "photo" ? "photo" : "document" };
}

const methods = {
  get users() { return this.app.users; },
  get tickets() { return this.app.tickets; },
  routeP4(c) {
    const p = c.p, get = c.req.method === "GET";
    if (p === "/admin/users/tags" && !get) return this.userTagsSave(c);
    if (p === "/admin/users/note" && !get) return this.userNoteSave(c);
    if (p === "/admin/users/note-delete" && !get) return this.userNoteDelete(c);
    if (p === "/admin/users/message" && !get) return this.userMessage(c);
    if (p === "/admin/tickets" && get) return this.ticketsPage(c);
    if (p === "/admin/tickets/reply" && !get) return this.ticketReply(c);
    if (p === "/admin/tickets/status" && !get) return this.ticketStatus(c);
    let m = /^\/admin\/tickets\/(\d{1,12})$/.exec(p);
    if (m && get) return this.ticketPage(c, Number(m[1]));
    m = /^\/admin\/tickets\/file\/(\d{1,12})$/.exec(p);
    if (m && get) return this.ticketFile(c, Number(m[1]));
    return null;
  },

  /* ---------- the users list ---------- */
  usersPage(c, error) {
    const sp = c.url.searchParams, g = (k) => String(sp.get(k) || "").trim(), page = pageOf(c.url);
    const f = { q: g("q"), tag: g("tag"), plan: g("plan"), status: g("status") || ({ banned: "banned", blocked: "blocked" }[g("f")] || ""), seen: g("seen") || (g("f") === "active" ? "7" : ""), idle: g("idle"), cmin: g("cmin") || (g("f") === "credits" ? "1" : ""), cmax: g("cmax"), wmin: g("wmin"), wmax: g("wmax"), sort: g("sort") || "new" };
    if (f.q && !sp.get("page")) { const u = this.app.admin.findUser(faDigits(f.q)); if (u) return new Redirect("/admin/users/" + u.id + (sp.get("m") ? "?m=" + encodeURIComponent(sp.get("m")) : "")); }
    const r = this.users.search(f, PER, (page - 1) * PER), keep = Object.assign({}, f, { sort: f.sort === "new" ? "" : f.sort });
    const link = (o) => qs("/admin/users", Object.assign({}, keep, o));
    const plans = this.plans.list(), tags = this.users.allTags();
    const chips = Object.entries(STATUS_F).map(([k, t]) => [link({ status: k, page: "" }), t, k === f.status, this.users.search(Object.assign({}, f, { status: k }), 1).total]);
    const sel = [["sort", f.sort, Object.entries(SORTS), "مرتب‌سازی"], ["tag", f.tag, [["", "همهٔ برچسب‌ها"]].concat(tags.map((x) => [x.tag, x.tag + " (" + fa(x.n) + ")"])), "برچسب"],
      ["plan", f.plan, [["", "همهٔ پلن‌ها"], ["none", "بدون اشتراک فعال"]].concat(plans.map((x) => [x.id, x.title])), "پلن"],
      ["seen", f.seen, [["", "هر زمان"], ["1", "فعال امروز"], ["7", "فعال ۷ روز"], ["30", "فعال ۳۰ روز"]], "فعالیت"], ["idle", f.idle, [["", "—"], ["30", "بی‌کار ۳۰ روز"], ["90", "بی‌کار ۹۰ روز"]], "بی‌کاری"]];
    let tb = toolbar({ action: "/admin/users", q: f.q, placeholder: "شناسهٔ عددی، ‎@username‎ یا نام", selects: sel, keep: Object.fromEntries(Object.entries({ status: f.status, cmin: f.cmin, cmax: f.cmax, wmin: f.wmin, wmax: f.wmax }).filter(([, v]) => v)), chips });
    tb += '<details class="mt-2"><summary class="small">' + icon("filter", "ic-sm") + " فیلتر موجودی</summary>" + '<form method="get" action="/admin/users" class="toolbar">' + hidden(Object.fromEntries(Object.entries({ q: f.q, tag: f.tag, plan: f.plan, status: f.status, seen: f.seen, idle: f.idle, sort: keep.sort }).filter(([, v]) => v))) +
      ["cmin:کمترین اعتبار", "cmax:بیشترین اعتبار", "wmin:کمترین کیف پول (تومان)", "wmax:بیشترین کیف پول (تومان)"].map((x) => { const [k, t] = x.split(":"); return '<input class="input" name="' + k + '" value="' + esc(f[k]) + '" placeholder="' + esc(t) + '" inputmode="numeric" dir="ltr" aria-label="' + esc(t) + '">'; }).join("") + btn("اعمال", { kind: "secondary", icon: "filter" }) + "</form></details>";
    const tbl = table(["کاربر", { t: "اعتبار", cls: "num" }, { t: "کیف پول", cls: "num hide-md" }, { t: "کارها", cls: "num hide-md" }, { t: "برچسب‌ها", cls: "hide-md" }, { t: "عضویت", cls: "hide-md" }, "آخرین بازدید", "وضعیت", { t: "", cls: "act" }], r.rows.map((u) => [userCell(u), faNum(u.credits), faNum(u.wallet || 0), faNum(u.jobs),
      u.tags ? String(u.tags).split(", ").map((t) => '<a class="chip" href="' + esc(link({ tag: t, page: "" })) + '">' + esc(t) + "</a>").join(" ") : "", jd(u.created_at), when(u.last_seen),
      [this.app.isAdmin(u.id) ? badge(true, "ادمین", "brand") : "", u.banned ? badge(false, "مسدود", "bad") : "", u.blocked ? badge(false, "ربات را بسته", "warn") : ""].join(" ").trim() || badge(true, "فعال"),
      btn("", { href: "/admin/users/" + u.id, kind: "ghost", size: "sm", icon: "left", title: "مشاهده" })]),
    { empty: empty("users", ["q", "tag", "plan", "status", "seen", "idle", "cmin", "cmax", "wmin", "wmax"].some((k) => f[k]) ? "کاربری با این مشخصات پیدا نشد" : "هنوز کاربری نیست", f.q ? "کاربر باید دست‌کم یک بار ربات را باز کرده باشد." : "") });
    const html = card("", tb + tbl + pager(page, PER, r.total, (n) => link({ page: n })), { flush: true, cls: "table-card" });
    return { title: "کاربران", desc: "جست‌وجو و فیلتر با برچسب، پلن، وضعیت، فعالیت و موجودی؛ هر کاربر صفحهٔ کامل خودش را دارد.", body: html, error };
  },

  /* ---------- the user's page ---------- */
  userPage(c, id, error, vals) {
    const u = this.s.user(id);
    if (!u) return null;
    const s = this.s, U = this.users, admin = this.app.isAdmin(u.id), P = this.plans, t = nowS();
    const j = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(translated),0) AS l, COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END),0) AS bad FROM jobs WHERE user_id=?", u.id);
    const pp = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(stars),0) AS st FROM payments WHERE user_id=? AND status='paid'", u.id);
    const op = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(amount),0) AS a FROM orders WHERE user_id=? AND status='approved'", u.id);
    const ref = u.ref_by ? s.user(u.ref_by) : null, invited = s.get("SELECT COUNT(*) AS n FROM users WHERE ref_by=?", u.id).n;
    const tags = U.tags(u.id), active = P.active(u.id), L = U.limits(u.id), today = U.jobsToday(u.id);
    const lastJob = s.get("SELECT MAX(created_at) AS t FROM jobs WHERE user_id=?", u.id).t;
    /* header */
    let html = '<section class="card"><div class="card-body"><div class="profile"><span class="avatar">' + initial(u.first_name || u.username || u.id) + "</span><div><h2>" + esc(userName(u)) + '</h2><div class="small muted">شناسهٔ تلگرام: <span class="mono">' + u.id + "</span>" +
      (u.username ? ' · <a class="ltr" href="https://t.me/' + esc(u.username) + '" rel="noreferrer">@' + esc(u.username) + "</a>" : "") + (u.first_name ? " · نام: " + esc(u.first_name) : "") + '</div><div class="btn-row mt-2">' +
      (admin ? badge(true, "ادمین", "brand") : "") + (u.banned ? badge(false, "مسدود", "bad") : badge(true, "فعال")) + (u.blocked ? badge(false, "ربات را بسته", "warn") : "") +
      (active[0] ? badge(true, "پلن: " + active[0].title, "info") : "") + tags.map((x) => '<a class="chip" href="' + esc(qs("/admin/users", { tag: x })) + '">' + icon("tag", "ic-sm") + esc(x) + "</a>").join("") + "</div>" +
      (u.banned && u.ban_reason ? alert("bad", "دلیل مسدودی: " + esc(u.ban_reason) + (u.banned_by ? ' <span class="small muted">(' + esc(u.banned_by) + (u.banned_at ? " · " + esc(fa(J.jdatetime(u.banned_at))) : "") + ")</span>" : ""), { raw: true, compact: true }) : "") +
      "</div></div></div></section>";
    html += '<div class="stats">' + stat({ label: "اعتبار", value: faNum(u.credits), icon: "coins", tone: u.credits < 0 ? "bad" : "info" }) +
      stat({ label: "کیف پول", value: faNum(u.wallet || 0), unit: "تومان", icon: "card", tone: (u.wallet || 0) < 0 ? "bad" : "good" }) +
      stat({ label: "کارها", value: faNum(j.c), icon: "layers", sub: "امروز " + faNum(today) + (L.jobsDay ? " از " + faNum(L.jobsDay) : "") + " · " + faNum(j.l) + " خط" + (j.bad ? " · " + faNum(j.bad) + " ناموفق" : "") }) +
      stat({ label: "خرید", value: faNum(op.a), unit: "تومان", icon: "star", tone: "warn", sub: faNum(op.c) + " سفارش · " + faNum(pp.st) + " Stars" }) + "</div>";
    html += card("پروفایل", kv([
      ["عضویت", esc(fa(J.jdatetime(u.created_at)))], ["آخرین فعالیت", esc(fa(J.jdatetime(u.last_seen))) + " (" + when(u.last_seen) + ")"], ["آخرین کار", lastJob ? jd(lastJob) : "—"],
      ["منبع ورود", srcText(s, u.src)], ["دعوت‌شده توسط", ref ? '<a href="/admin/users/' + ref.id + '">' + esc(userName(ref)) + "</a>" : "—"], ["دوستان دعوت‌شده", faNum(invited)],
      ["پلن فعال", active.length ? active.map((x) => esc(x.title) + " تا " + esc(fa(J.jday(x.endsAt)))).join("، ") : "ندارد"],
      ["محدودیت‌ها", "کار در روز: " + (L.jobsDay ? faNum(L.jobsDay) : "نامحدود") + " · هم‌زمان: " + (L.concurrent ? faNum(L.concurrent) : "نامحدود") + " · ویدیو: " + (L.mediaMb ? faNum(L.mediaMb) + " MB" : "حد سرور") + " · قیمت: " + faNum(L.pricePct) + "٪ " + '<a class="small" href="#user-conf">تغییر</a>']
    ]), { icon: "user" });
    /* credits and access */
    const credit = card("دادن یا گرفتن اعتبار", '<form method="post" action="/admin/users/credit">' + V.csrf(c.sess) + hidden({ id: u.id }) +
      field("amount", "مقدار (منفی = کم کردن)", { dir: "ltr", placeholder: "500", icon: "coins", inputmode: "numeric", suffix: "اعتبار" }) +
      '<div class="btn-row mt-4">' + btn("اعمال", { icon: "check" }) + [100, 500, 1000].map((n) => btn("+" + fa(n), { kind: "secondary", size: "sm", name: "amount", value: n })).join("") + "</div></form>" +
      '<p class="help">افزودن اعتبار با پیامی در ربات به کاربر اطلاع داده می‌شود.</p>', { icon: "gift" });
    const access = card("مسدودسازی", admin ? '<p class="help">ادمین‌ها مسدود نمی‌شوند؛ برای مسدود کردن، اول از <a href="/admin/bot/admins">ادمین‌ها</a> حذفش کنید.</p>' :
      u.banned ? form("/admin/users/ban", c.sess, hidden({ id: u.id, on: 0 }) + field("reason", "یادداشت رفع مسدودیت (اختیاری)", { full: true }), "رفع مسدودیت", { kind: "success-soft", icon: "restore" })
        : form("/admin/users/ban", c.sess, hidden({ id: u.id, on: 1 }) + field("reason", "دلیل (اجباری؛ در گزارش تغییرات ثبت می‌شود)", { full: true, required: true, value: vals && vals.reason || "" }), "مسدود کردن", { kind: "danger", icon: "ban" }) +
          '<p class="help">کاربر مسدود متن «کاربر مسدود» را می‌بیند (در <a href="/admin/texts?g=bot">متن‌ها</a>) و هیچ کاری برایش اجرا نمی‌شود؛ پشتیبانی و نمایش دلیل در <a href="/admin/settings/other#sec-users">تنظیمات</a>.</p>', { icon: "shield" });
    html += '<div class="grid g2">' + credit + access + "</div>";
    /* tags and notes */
    const notes = U.notes(u.id);
    const tagCard = card("برچسب‌ها", form("/admin/users/tags", c.sess, hidden({ id: u.id }) + field("tags", "برچسب‌ها (با ویرگول جدا کنید)", { full: true, value: vals && vals.tags != null ? vals.tags : tags.join("، "), icon: "tag", help: "حداکثر ۲۰ برچسب، هر کدام تا ۳۲ نویسه؛ فهرست کاربران با برچسب فیلتر می‌شود." }), "ذخیره", { icon: "check" }) +
      (U.allTags().length ? '<p class="small muted mt-2">برچسب‌های موجود: ' + U.allTags().slice(0, 20).map((x) => esc(x.tag)).join("، ") + "</p>" : ""), { icon: "tag" });
    const noteCard = card("یادداشت‌های خصوصی", form("/admin/users/note", c.sess, hidden({ id: u.id }) + field("text", "یادداشت تازه", { type: "textarea", rows: 2, full: true, value: vals && vals.text || "" }), "افزودن", { icon: "plus" }) +
      (notes.length ? '<ul class="list mt-4">' + notes.map((n) => '<li><div class="grow"><div>' + multiline(n.text) + '</div><span class="cell-sub">' + esc(n.actor || "") + " · " + esc(fa(J.jdatetime(n.created_at))) + "</span></div>" +
        confirmBtn({ label: "", icon: "trash", size: "sm", title: "این یادداشت پاک شود؟", text: "پاک کردن یادداشت در گزارش تغییرات ثبت می‌شود.", action: "/admin/users/note-delete", sess: c.sess, hidden: { id: u.id, note: n.id }, confirm: "پاک کن" }) + "</li>").join("") + "</ul>" : '<p class="small muted mt-2">یادداشتی نیست. فقط ادمین‌ها می‌بینند.</p>'), { icon: "file" });
    html += '<div class="grid g2 mt-4">' + tagCard + noteCard + "</div>";
    /* direct message */
    const dms = U.messages(u.id, 10);
    html += '<div class="mt-4" id="user-msg"></div>' + card("پیام مستقیم به کاربر", fileForm("/admin/users/message", c.sess, grid(field("text", "متن پیام (یا توضیح عکس/فایل)", { type: "textarea", rows: 3, full: true }) + fileFields("")), "فرستادن", { id: u.id }) +
      (dms.length ? '<div class="mt-4"></div>' + table(["زمان", "نوع", "متن", "وضعیت", "فرستنده"], dms.map((m) => [when(m.created_at), esc({ text: "متن", photo: "عکس", document: "فایل" }[m.kind] || m.kind), multiline(String(m.text || "").slice(0, 300)) || (m.file_name ? esc(m.file_name) : ""),
        m.status === "sent" ? badge(true, "فرستاده شد") : badge(false, "نرسید", "bad") + (m.error ? '<span class="cell-err">' + esc(m.error) + "</span>" : ""), '<span class="mono small">' + esc(m.actor || "") + "</span>"]), { cards: true }) : ""),
    { icon: "send", desc: "ربات پیام را برای کاربر می‌فرستد؛ متن با قالب «پیام مستقیم مدیر» (<a href=\"/admin/texts?g=users\">متن‌ها</a>) و هر ارسال ثبت می‌شود." });
    /* tickets */
    const tks = s.all("SELECT t.*, (SELECT COUNT(*) FROM support_messages m WHERE m.ticket_id=t.id) AS n FROM tickets t WHERE user_id=? ORDER BY id DESC LIMIT 10", u.id);
    html += card("تیکت‌های پشتیبانی", table(["تیکت", "موضوع", "وضعیت", { t: "پیام", cls: "num" }, "آخرین تغییر"], tks.map((x) => ['<a href="/admin/tickets/' + x.id + '">#' + faNum(x.id) + "</a>", esc(x.subject || ""), tkBadge(x.status), faNum(x.n), when(x.updated_at)]),
      { empty: '<p class="small muted card-body">تیکتی ندارد.</p>' }), { icon: "message", flush: true, action: tks.length ? '<a class="card-link" href="/admin/tickets?user=' + u.id + '">همه</a>' : "" });
    html += '<div class="mt-4"></div>' + this.userPayHtml(c, u);
    html += '<div class="mt-4" id="user-conf"></div>' + this.userConfHtml(c, u, vals);
    /* history: jobs, card orders and receipts, Stars payments, credits */
    const jobs = s.all("SELECT * FROM jobs WHERE user_id=? ORDER BY created_at DESC LIMIT 10", u.id);
    html += '<div class="mt-4"></div>' + card("آخرین کارها", table(["فایل", "منبع", { t: "هزینه", cls: "num" }, "وضعیت", "زمان"], jobs.map((x) => ['<a class="cell-title" href="/admin/jobs/' + esc(x.id) + '">' + esc(x.name || x.id) + "</a>" + (x.error ? '<span class="cell-err" title="' + esc(x.error) + '">' + esc(x.error) + "</span>" : ""), esc(SRC_FA[x.source] || x.source), faNum(x.cost - x.refunded), jobBadge(x.status), jd(x.created_at)]),
      { empty: empty("layers", "این کاربر هنوز کاری نداشته", "") }), { icon: "layers", flush: true, action: j.c > 10 ? '<a class="card-link" href="/admin/jobs?user=' + u.id + '">همه</a>' : "" });
    const orders = s.all("SELECT o.*, (SELECT COUNT(*) FROM receipts r WHERE r.order_id=o.id) AS rc FROM orders o WHERE user_id=? ORDER BY id DESC LIMIT 10", u.id);
    html += card("سفارش‌ها و رسیدها", table(["سفارش", "پلن", "روش", { t: "مبلغ", cls: "num" }, { t: "رسید", cls: "num" }, "وضعیت", "زمان"], orders.map((o) => ['<a href="/admin/orders/' + o.id + '" class="mono">' + esc(o.code) + "</a>", esc(o.title || o.plan_id), esc(o.method), faNum(o.amount || o.price), faNum(o.rc),
      badge(false, (ORDER_FA[o.status] || [o.status])[0], (ORDER_FA[o.status] || [0, "plain"])[1]), jd(o.created_at)]), { empty: '<p class="small muted card-body">سفارشی نیست.</p>' }), { icon: "inbox", flush: true });
    const pays = s.all("SELECT * FROM payments WHERE user_id=? ORDER BY id DESC LIMIT 10", u.id);
    html += card("پرداخت‌های Stars", table(["تاریخ", { t: "Stars", cls: "num" }, { t: "اعتبار", cls: "num" }, "وضعیت", { t: "", cls: "act" }], pays.map((p) => [jd(p.created_at), faNum(p.stars) + "⭐", faNum(p.credits), p.status === "refunded" ? badge(false, "بازپرداخت‌شده", "warn") : badge(true, "پرداخت‌شده"), p.status === "paid" ? this.refundBtn(c, p, "/admin/users/" + u.id) : ""]),
      { empty: '<p class="small muted card-body">پرداختی نیست.</p>' }), { icon: "card", flush: true });
    const led = s.all("SELECT * FROM ledger WHERE user_id=? ORDER BY id DESC LIMIT 15", u.id);
    html += card("گردش اعتبار", table(["تاریخ", { t: "تغییر", cls: "num" }, "علت", "مرجع"], led.map((l) => [jd(l.created_at), '<span class="' + (l.delta < 0 ? "bad-t" : "good-t") + ' strong ltr">' + (l.delta > 0 ? "+" : "") + faNum(l.delta) + "</span>", esc(LEDGER_FA[l.reason] || l.reason), l.ref ? '<span class="mono small">' + esc(String(l.ref).slice(0, 40)) + "</span>" : ""]),
      { empty: empty("coins", "گردشی ثبت نشده", "") }), { icon: "coins", flush: true });
    void t;
    return { title: "جزئیات کاربر", desc: '<a href="/admin/users">' + icon("right", "ic-sm") + " همهٔ کاربران</a>", body: html, error };
  },
  userFail(c, id, e) { if (!e.user) throw e; return Object.assign(this.userPage(c, id, e.message, c.form) || {}, { status: 400 }); },
  userBan(c) {
    const id = Number(c.form.id);
    try { this.users.ban(id, c.form.on === "1", c.form.reason, who(c)); } catch (e) { return this.userFail(c, id, e); }
    return new Redirect("/admin/users/" + id + "?m=ban");
  },
  userTagsSave(c) {
    const id = Number(c.form.id);
    try { this.users.setTags(id, c.form.tags, who(c)); } catch (e) { return this.userFail(c, id, e); }
    return new Redirect("/admin/users/" + id + "?m=saved");
  },
  userNoteSave(c) {
    const id = Number(c.form.id);
    try { this.users.addNote(id, c.form.text, who(c)); } catch (e) { return this.userFail(c, id, e); }
    return new Redirect("/admin/users/" + id + "?m=saved");
  },
  userNoteDelete(c) {
    const id = Number(c.form.id);
    try { this.users.deleteNote(id, Number(c.form.note), who(c)); } catch (e) { return this.userFail(c, id, e); }
    return new Redirect("/admin/users/" + id + "?m=deleted");
  },
  async userMessage(c) {
    const id = Number(c.form.id);
    let r;
    try { r = await this.users.message(id, msgBody(c), who(c)); } catch (e) { return this.userFail(c, id, e); }
    if (r.status !== "sent") return Object.assign(this.userPage(c, id, "پیام نرسید: " + (r.error || "")) || {}, { status: 400 });
    return new Redirect("/admin/users/" + id + "?m=sent#user-msg");
  },

  /* ---------- tickets ---------- */
  ticketsPage(c) {
    const sp = c.url.searchParams, st = STATUS.includes(sp.get("status")) ? sp.get("status") : sp.get("status") === "all" ? "" : sp.has("status") ? "" : "open";
    const q = String(sp.get("q") || "").trim(), user = /^\d+$/.test(sp.get("user") || "") ? sp.get("user") : "", page = pageOf(c.url), T = this.tickets;
    const r = T.list({ status: st, q, user }, PER, (page - 1) * PER), cnt = T.counts();
    const link = (o) => qs("/admin/tickets", Object.assign({ status: st || "all", q, user }, o));
    const chips = [["open", ST_FA.open, cnt.open], ["answered", ST_FA.answered, cnt.answered], ["closed", ST_FA.closed, cnt.closed], ["all", "همه", cnt.open + cnt.answered + cnt.closed]].map(([k, t, n]) => [link({ status: k, page: "" }), t, (st || "all") === k, n]);
    const tb = toolbar({ action: "/admin/tickets", q, placeholder: "شمارهٔ تیکت یا متن پیام", keep: Object.assign({ status: st || "all" }, user ? { user } : {}), chips });
    const tbl = table(["تیکت", "کاربر", "موضوع", "وضعیت", { t: "پیام", cls: "num" }, "آخرین تغییر", { t: "", cls: "act" }], r.rows.map((x) => ['<a class="cell-title" href="/admin/tickets/' + x.id + '">#' + faNum(x.id) + "</a>" + (x.topic === "payment" ? '<span class="cell-sub">پرداخت</span>' : ""),
      userCell({ id: x.user_id, username: x.username, first_name: x.first_name }), esc(x.subject || ""), tkBadge(x.status), faNum(x.n), when(x.updated_at), btn("", { href: "/admin/tickets/" + x.id, kind: "ghost", size: "sm", icon: "left", title: "باز کردن" })]),
    { empty: empty("message", "تیکتی نیست", "کاربران از دکمهٔ «🎫 پشتیبانی» ربات یا ‎/support‎ تیکت باز می‌کنند.") });
    const html = (user ? alert("info", 'فقط تیکت‌های کاربر <a href="/admin/users/' + esc(user) + '">' + esc(user) + '</a> · <a href="' + esc(link({ user: "" })) + '">نمایش همه</a>', { raw: true, compact: true }) : "") +
      card("", tb + tbl + pager(page, PER, r.total, (n) => link({ page: n })), { flush: true, cls: "table-card" });
    return { title: "تیکت‌های پشتیبانی", desc: "پیام‌های کاربران و پاسخ‌ها؛ پاسخ از همین‌جا یا از منوی مدیریت ربات (🎫 تیکت‌ها).", body: html };
  },
  ticketPage(c, id, error) {
    const tk = this.tickets.get(id);
    if (!tk) return null;
    const u = this.s.user(tk.user_id) || { id: tk.user_id }, ms = this.tickets.messages(id);
    const head = card("", kv([["کاربر", userCell(u)], ["وضعیت", tkBadge(tk.status)], ["موضوع", esc(tk.subject || "—") + (tk.topic === "payment" ? " " + badge(false, "پرداخت", "info") : "")], ["ساخته شد", esc(fa(J.jdatetime(tk.created_at)))], ["آخرین تغییر", when(tk.updated_at)],
      tk.closed_at ? ["بسته شد", esc(fa(J.jdatetime(tk.closed_at))) + (tk.closed_by ? ' <span class="mono small">' + esc(tk.closed_by) + "</span>" : "")] : null]) +
      '<div class="btn-row mt-4">' + STATUS.filter((x) => x !== tk.status).map((x) => form("/admin/tickets/status", c.sess, hidden({ id: tk.id, status: x }), x === "closed" ? "بستن تیکت" : x === "open" ? "باز کردن دوباره" : "علامت «پاسخ داده شد»", { kind: x === "closed" ? "danger-soft" : "secondary", icon: x === "closed" ? "check" : "restore", foot: false, size: "sm" })).join("") + "</div>", { icon: "message" });
    const file = (m) => (m.file_id ? (m.file_kind === "photo" ? '<div class="receipts mt-2"><figure class="receipt"><a href="/admin/tickets/file/' + m.id + '" rel="noreferrer"><img src="/admin/tickets/file/' + m.id + '" alt="عکس" loading="lazy"></a></figure></div>' : '<p><a href="/admin/tickets/file/' + m.id + '">' + icon("download", "ic-sm") + " دریافت " + esc(m.file_kind || "فایل") + "</a></p>") : "");
    const thread = ms.length ? ms.map((m) => alert(m.direction === "in" ? "info" : "good", '<span class="small muted">' + (m.direction === "in" ? "کاربر" : "پشتیبانی" + (m.admin_id ? " (tg:" + m.admin_id + ")" : "")) + " · " + esc(fa(J.jdatetime(m.created_at))) + "</span><div>" + multiline(m.text) + "</div>" + file(m), { raw: true })).join("") : empty("message", "پیامی نیست", "");
    const reply = card("پاسخ", fileForm("/admin/tickets/reply", c.sess, grid(field("text", "متن پاسخ", { type: "textarea", rows: 4, full: true }) + fileFields("")), "فرستادن پاسخ", { id: tk.id }), { icon: "send", desc: "پاسخ با دکمه‌های «نوشتن پیام» و «بستن تیکت» برای کاربر فرستاده می‌شود و وضعیت «پاسخ داده شد» می‌شود." });
    return { title: "تیکت #" + faNum(tk.id), desc: '<a href="/admin/tickets">' + icon("right", "ic-sm") + " همهٔ تیکت‌ها</a>", body: head + card("گفتگو", thread, { icon: "message" }) + reply, error };
  },
  async ticketReply(c) {
    const id = Number(c.form.id);
    try { await this.tickets.reply(id, msgBody(c), who(c), null); }
    catch (e) { if (!e.user && !(e && e.desc)) throw e; return Object.assign(this.ticketPage(c, id, e.message) || {}, { status: 400 }); }
    return new Redirect("/admin/tickets/" + id + "?m=sent");
  },
  async ticketStatus(c) {
    const id = Number(c.form.id);
    try { await this.tickets.setStatus(id, String(c.form.status || ""), who(c)); } catch (e) { if (!e.user) throw e; return Object.assign(this.ticketPage(c, id, e.message) || {}, { status: 400 }); }
    return new Redirect("/admin/tickets/" + id + "?m=saved");
  },
  async ticketFile(c, id) {
    const m = this.s.get("SELECT * FROM support_messages WHERE id=? AND file_id IS NOT NULL", id);
    if (!m) return null;
    let buf;
    try { buf = await this.app.tg.download(m.file_id, UPLOAD_MAX); } catch { return null; }
    const png = buf[0] === 0x89 && buf[1] === 0x50, jpg = buf[0] === 0xff && buf[1] === 0xd8, photo = m.file_kind === "photo" && (png || jpg);
    c.res.writeHead(200, { "Content-Type": photo ? (png ? "image/png" : "image/jpeg") : "application/octet-stream", "Content-Length": buf.length, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'",
      "Content-Disposition": photo ? "inline" : 'attachment; filename="ticket-' + m.ticket_id + "-" + m.id + '.bin"' });
    c.res.end(buf);
    return undefined;
  }
};

const API = {
  "GET /api/admin/users": function (c) {
    const sp = c.url.searchParams, f = Object.fromEntries(["q", "tag", "plan", "status", "seen", "idle", "cmin", "cmax", "wmin", "wmax", "sort"].map((k) => [k, sp.get(k) || ""]));
    const lim = Math.min(200, Number(sp.get("limit")) || 50), off = Math.max(0, Number(sp.get("offset")) || 0), r = this.users.search(f, lim, off);
    return { total: r.total, users: r.rows.map((u) => ({ id: u.id, username: u.username, firstName: u.first_name, credits: u.credits, wallet: u.wallet || 0, jobs: u.jobs, tags: u.tags ? String(u.tags).split(", ") : [], banned: !!u.banned, blocked: !!u.blocked, joinedAt: u.created_at, lastSeen: u.last_seen })) };
  },
  "GET /api/admin/users/profile": function (c) { return { user: this.users.profile(Number(c.url.searchParams.get("id"))) }; },
  "POST /api/admin/users/tags": function (c) { const b = bodyOf(c); return { tags: this.users.setTags(Number(b.id), b.tags, who(c)) }; },
  "POST /api/admin/users/note": function (c) { const b = bodyOf(c); if (b.delete) { this.users.deleteNote(Number(b.id), Number(b.delete), who(c)); return { deleted: true }; } return { note: this.users.addNote(Number(b.id), b.text, who(c)) }; },
  "POST /api/admin/users/ban": function (c) { const b = bodyOf(c); const u = this.users.ban(Number(b.id), !!b.on, b.reason, who(c)); return { banned: !!u.banned, reason: u.ban_reason || null }; },
  "POST /api/admin/users/message": async function (c) { const b = bodyOf(c); const r = await this.users.message(Number(b.id), { text: b.text, fileId: b.fileId, kind: b.kind }, who(c)); return { message: r }; },
  "GET /api/admin/tickets": function (c) { const sp = c.url.searchParams; const r = this.tickets.list({ status: sp.get("status") || "", user: sp.get("user") || "", q: sp.get("q") || "" }, Math.min(200, Number(sp.get("limit")) || 50)); return { total: r.total, counts: this.tickets.counts(), tickets: r.rows }; },
  "GET /api/admin/tickets/get": function (c) { const id = Number(c.url.searchParams.get("id")), t = this.tickets.get(id); if (!t) throw new UserError("چنین تیکتی نیست."); return { ticket: t, messages: this.tickets.messages(id) }; },
  "POST /api/admin/tickets/reply": async function (c) { const b = bodyOf(c); return { message: await this.tickets.reply(Number(b.id), { text: b.text, fileId: b.fileId, kind: b.kind }, who(c), null) }; },
  "POST /api/admin/tickets/status": async function (c) { const b = bodyOf(c); return { ticket: await this.tickets.setStatus(Number(b.id), String(b.status || ""), who(c)) }; }
};

module.exports = { methods, API, ACTIONS_P4, MULTIPART, UPLOAD_MAX };
