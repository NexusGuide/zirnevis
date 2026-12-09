/* Panel pages and JSON routes of phase 4C (mixed into Panel like pages-p4b.js).
   - /admin/admins: the admins (role, effective permissions, 2FA, last login), add one by Telegram id with a role or a
     custom set, a one-time invite link (t.me/<bot>?start=adm_<code>), open invites, and the roles (predefined and custom)
     with their permissions; /admin/admins/<id>: change an admin's role / custom permissions / name, reset their 2FA,
     remove them. The owner is shown locked: always every permission, never removed.
   - /admin/audit: the full audit log — who (admin, source, IP and browser), what, target, before → after (only what
     changed, secrets masked), Jalali time; filters (admin, action, target, source, Jalali from / to, text) and a CSV
     export of the same filter. Read-only: the log is append-only (triggers of migration 10); retention is a setting.
   - /admin/security: one's own account, password (the password account), two-step verification (TOTP with a QR code,
     recovery codes shown once), the Telegram widget switch (server.manage), and sessions — one's own, or everyone's with
     admins.manage — with «log out» per session and for all.
   Every change goes through Admins (admins.js) or WebAuth, and is written to admin_audit. JSON under /api/admin/admins*. */
"use strict";
const V = require("./views");
const J = require("../jalali");
const { fromSession, diff } = require("../audit");
const { Redirect, UserError } = require("./pages-p1");
const { PERMS } = require("../admins");
const { qrPng } = require("../qr");

const { esc, faNum, when, card, btn, form, confirmBtn, field, grid, table, empty, alert, badge, kv, toggle, toolbar } = V;
const ACTIONS_P4C = { "admin.add": "افزودن ادمین", "admin.update": "تغییر نقش یا اجازه‌های ادمین", "admin.remove": "حذف ادمین", "admin.invite": "ساخت دعوت ادمین", "admin.invite_revoke": "باطل کردن دعوت ادمین",
  "role.save": "ذخیرهٔ نقش", "role.delete": "حذف نقش", "admin.2fa_on": "روشن کردن تأیید دومرحله‌ای", "admin.2fa_off": "خاموش کردن تأیید دومرحله‌ای", "admin.2fa_reset": "بازنشانی تأیید دومرحله‌ای",
  "admin.recovery_used": "استفاده از کد بازیابی", "admin.recovery_new": "کدهای بازیابی تازه", "panel.login": "ورود به پنل", "panel.logout_all": "خروج همهٔ نشست‌ها", "panel.session_kill": "بستن یک نشست", "audit.purge": "پاک شدن گزارش‌های قدیمی (نگه‌داری)" };
const SRC_FA = { panel: "پنل", api: "JSON پنل", bot: "ربات", system: "سیستم" };
const ADMIN_TABS = [["/admin/admins", "ادمین‌ها و نقش‌ها", "shield"], ["/admin/settings/admins", "تنظیمات ورود و گزارش", "sliders"]];
const PER = 50;

function who(c) { return fromSession(c.sess, c.ip); }
function bodyOf(c) { return c.body && typeof c.body === "object" ? c.body : {}; }
function permsFromForm(f) { return PERMS.filter((p) => f["p_" + p] === "on"); }
function uaName(s) { s = String(s || ""); const b = /Edg\//.test(s) ? "Edge" : /Firefox\//.test(s) ? "Firefox" : /Chrome\//.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : s ? "مرورگر" : "—"; const os = /Android/.test(s) ? "Android" : /iPhone|iPad/.test(s) ? "iOS" : /Windows/.test(s) ? "Windows" : /Mac OS/.test(s) ? "macOS" : /Linux/.test(s) ? "Linux" : ""; return b + (os ? " · " + os : ""); }
function jt(sec) { return sec ? esc(J.jdatetime(sec)) : '<span class="muted">—</span>'; }
function val(v) { if (v === undefined) return '<span class="muted">—</span>'; const t = typeof v === "string" ? v : JSON.stringify(v); return '<code class="small audit-v" dir="ltr">' + esc(t.length > 300 ? t.slice(0, 300) + "…" : t) + "</code>"; }

const methods = {
  routeP4C(c) {
    const p = c.p, get = c.req.method === "GET";
    if (p === "/admin/admins" && get) return this.adminsP4C(c);
    const m = /^\/admin\/admins\/(\d{1,15})$/.exec(p);
    if (m && get) return this.adminEditPage(c, Number(m[1]));
    if (p === "/admin/admins/add" && !get) return this.adminsDo(c, "add");
    if (p === "/admin/admins/save" && !get) return this.adminsDo(c, "save");
    if (p === "/admin/admins/remove" && !get) return this.adminsDo(c, "remove");
    if (p === "/admin/admins/invite" && !get) return this.adminsDo(c, "invite");
    if (p === "/admin/admins/invite-revoke" && !get) return this.adminsDo(c, "invite-revoke");
    if (p === "/admin/admins/role" && !get) return this.adminsDo(c, "role");
    if (p === "/admin/admins/role-delete" && !get) return this.adminsDo(c, "role-delete");
    if (p === "/admin/admins/reset-2fa" && !get) return this.adminsDo(c, "reset-2fa");
    if (p === "/admin/audit" && get) return this.auditP4C(c);
    if (p === "/admin/audit.csv" && get) return this.auditCsv(c);
    if (p === "/admin/security") {
      if (get) return this.securityP4C(c);
      /* the older forms: «kill» one session, «out» = everyone (own sessions without admins.manage) */
      if (c.form.what === "out") c.form.what = c.sess.can("admins.manage") ? "outall" : "out";
      return this.securityDo(c, ["kill", "out", "outall"].includes(c.form.what) ? "sessions" : c.form.what);
    }
    const s = /^\/admin\/security\/(2fa\/begin|2fa\/enable|2fa\/disable|2fa\/recovery|sessions)$/.exec(p);
    if (s && !get) return this.securityDo(c, s[1]);
    return null;
  },
  get A() { return this.app.admins; },
  permLabel(p) { return this.app.t("adm.perm." + p); },
  permChecks(on) {
    return '<div class="form-grid">' + PERMS.map((p) => toggle("p_" + p, this.permLabel(p), on.includes(p), p)).join("") + "</div>";
  },
  roleOptions(withOwner) { return this.A.roles().filter((r) => withOwner || r.id !== "owner").map((r) => [r.id, r.title + " (" + r.id + ")"]); },

  /* ---------- the admins ---------- */
  adminsP4C(c, error, extra) {
    const A = this.A, list = A.list(), roles = A.roles();
    const rows = list.map((a) => [
      '<a href="/admin/admins/' + a.id + '"><span class="cell-title">' + esc(a.name || a.id) + "</span></a>" + '<span class="cell-sub ltr">' + a.id + (a.username ? " · @" + esc(a.username) : "") + "</span>",
      (a.owner ? badge(true, a.roleTitle, "brand") : badge(true, a.roleTitle, "plain")) + (a.custom ? " " + badge(false, "اجازه‌های سفارشی", "info") : ""),
      faNum(a.perms.length) + " از " + faNum(PERMS.length),
      a.totp ? badge(true, "روشن", "good") : badge(false, "خاموش", "warn"),
      when(a.lastLogin), when(a.seen),
      a.owner ? '<span class="muted small">مالک — قفل</span>' : btn("ویرایش", { href: "/admin/admins/" + a.id, kind: "secondary", size: "sm", icon: "sliders" })]);
    let html = (extra || "") + card("ادمین‌ها", table(["ادمین", "نقش", "اجازه‌ها", "دومرحله‌ای", "آخرین ورود پنل", "آخرین پیام", { t: "", cls: "act" }], rows, { empty: empty("shield", "ادمینی نیست", "") }),
      { icon: "shield", flush: true, desc: "مالک ربات" + (A.ownerId() ? " (" + A.ownerId() + ")" : "") + " همیشه همهٔ اجازه‌ها را دارد و حذف نمی‌شود. هر ادمین با شناسهٔ تلگرامش و کدی که ربات می‌فرستد وارد پنل می‌شود." });
    const roleSel = field("role", "نقش", { type: "select", options: this.roleOptions(false), value: this.app.settings.get("admin_default_role") || "admin" });
    html += '<div class="grid g2">' + card("افزودن ادمین با شناسهٔ تلگرام", form("/admin/admins/add", c.sess, grid(field("id", "شناسهٔ عددی تلگرام", { dir: "ltr", required: true, icon: "hash" }) + field("name", "نام (اختیاری)", {}) + roleSel), "افزودن", { icon: "plus" }),
      { icon: "plus", desc: "اجازه‌های سفارشی را بعد از افزودن در صفحهٔ همان ادمین بدهید." }) +
      card("لینک دعوت یک‌بارمصرف", form("/admin/admins/invite", c.sess, grid(roleSel + field("hours", "مهلت (ساعت)", { type: "number", value: this.app.settings.get("admin_invite_ttl_hours") || 48, dir: "ltr" }) + field("note", "یادداشت (اختیاری)", {})), "ساخت لینک دعوت", { icon: "link" }),
        { icon: "link", desc: "هر کس لینک را در تلگرام باز کند (فقط یک بار) با همین نقش ادمین می‌شود. فقط هش کد ذخیره می‌شود؛ لینک را همین حالا کپی کنید." }) + "</div>";
    const recent = this.s.all("SELECT id, username, first_name, last_seen FROM users ORDER BY last_seen DESC LIMIT 8"), st = this.runner ? this.runner.status() : {};
    html += card("افزودن از کاربران اخیر", table(["کاربر", "شناسه", "آخرین پیام", { t: "", cls: "act" }], recent.map((u) => ['<span class="cell-title">' + esc(u.first_name || (u.username ? "@" + u.username : u.id)) + "</span>" + (u.username ? '<span class="cell-sub ltr">@' + esc(u.username) + "</span>" : ""),
      '<span class="mono">' + u.id + "</span>", when(u.last_seen),
      this.cfg.admins.includes(u.id) ? badge(true, "ادمین", "brand") : form("/admin/bot/admin-add", c.sess, '<input type="hidden" name="id" value="' + u.id + '">', "ادمین کن", { cls: "inline", size: "sm", kind: "secondary", icon: "plus", foot: false })]),
    { empty: empty("users", "هنوز کسی به ربات پیام نداده", "به ربات " + (st.username ? "‎@" + esc(st.username) + " " : "") + "پیام «/start» بدهید و این صفحه را تازه کنید.") }),
    { icon: "users", flush: true, desc: "با نقش پیش‌فرض («" + esc(A.roleTitle(this.app.settings.get("admin_default_role") || "admin")) + "»)؛ اولین ادمین نصب مالک آن می‌شود." });
    if (c.sess.owner) html += card("ویرایش دستی فهرست", form("/admin/bot", c.sess, '<input type="hidden" name="what" value="admins">' + field("admins", "شناسه‌های عددی تلگرام (با فاصله یا ویرگول)", { dir: "ltr", value: this.cfg.admins.join(", "), icon: "hash", help: "شناسهٔ تازه نقش پیش‌فرض می‌گیرد؛ مالک همیشه در فهرست می‌ماند." }), "ذخیره"), { icon: "sliders" });
    const inv = A.invites(20);
    html += card("دعوت‌ها", table(["#", "نقش", "ساخته", "مهلت", "وضعیت", { t: "", cls: "act" }], inv.map((r) => {
      const st = r.revoked ? badge(false, "باطل", "bad") : r.used_at ? badge(true, "استفاده شد · " + r.used_by, "good") : r.expires_at < Math.floor(Date.now() / 1000) ? badge(false, "منقضی", "plain") : badge(true, "باز", "info");
      return [faNum(r.id), esc(A.roleTitle(r.role)) + (r.perms ? " " + badge(false, "سفارشی", "info") : ""), jt(r.created_at) + '<span class="cell-sub ltr">' + esc(r.created_by || "") + "</span>", jt(r.expires_at), st,
        !r.used_at && !r.revoked ? confirmBtn({ label: "", icon: "ban", size: "sm", title: "این دعوت باطل شود؟", text: "لینک دیگر کار نمی‌کند.", action: "/admin/admins/invite-revoke", sess: c.sess, hidden: { id: r.id }, confirm: "باطل کردن" }) : ""];
    }), { empty: empty("link", "دعوتی ساخته نشده", "") }), { icon: "link", flush: true });
    const rrows = roles.map((r) => [esc(r.title) + '<span class="cell-sub ltr">' + esc(r.id) + "</span>", r.id === "owner" ? "همه" : faNum(r.perms.length), r.builtin ? badge(true, "از پیش تعریف‌شده", "plain") : badge(true, "سفارشی", "info"),
      faNum(list.filter((a) => a.role === r.id).length)]);
    html += card("نقش‌ها", table(["نقش", "اجازه‌ها", "نوع", "ادمین‌ها"], rrows), { icon: "layers", flush: true, desc: "نقش «مالک» همیشه همه‌چیز دارد. نقش‌های از پیش تعریف‌شده ویرایش می‌شوند و حذف نمی‌شوند." });
    for (const r of roles.filter((x) => x.id !== "owner")) {
      html += '<details class="card"><summary class="card-head"><div><h2>' + esc(r.title) + ' <span class="muted small ltr">' + esc(r.id) + "</span></h2></div></summary><div class=\"card-body\">" +
        form("/admin/admins/role", c.sess, '<input type="hidden" name="id" value="' + esc(r.id) + '">' + field("title", "نام نقش", { value: r.title }) + this.permChecks(r.perms), "ذخیرهٔ نقش", { icon: "check" }) +
        (r.builtin ? "" : '<div class="mt-4">' + confirmBtn({ label: "حذف نقش", icon: "trash", title: "نقش «" + r.title + "» حذف شود؟", text: "فقط نقشی که ادمینی ندارد حذف می‌شود.", action: "/admin/admins/role-delete", sess: c.sess, hidden: { id: r.id }, confirm: "حذف" }) + "</div>") + "</div></details>";
    }
    html += card("نقش تازه", form("/admin/admins/role", c.sess, grid(field("id", "شناسه (انگلیسی)", { dir: "ltr", required: true, placeholder: "reviewer" }) + field("title", "نام نقش", { required: true })) + this.permChecks([]), "ساخت نقش", { icon: "plus" }), { icon: "plus" });
    return { title: "ادمین‌ها و نقش‌ها", desc: "چه کسی ربات و پنل را مدیریت می‌کند و به چه بخش‌هایی دسترسی دارد.", tabs: ADMIN_TABS, body: html, error };
  },
  adminEditPage(c, id, error) {
    const A = this.A, a = A.list().find((x) => x.id === id);
    if (!a) return null;
    const r = A.row(id) || {};
    let html = card("", kv([["شناسهٔ تلگرام", '<span class="mono">' + a.id + "</span>"], ["نام", esc(a.name || "—")], ["نقش", esc(a.roleTitle)], ["افزوده‌شده", jt(a.addedAt) + (a.addedBy ? ' <span class="muted small ltr">' + esc(a.addedBy) + "</span>" : "")], ["آخرین ورود پنل", jt(a.lastLogin)], ["تأیید دومرحله‌ای", a.totp ? badge(true, "روشن", "good") : badge(false, "خاموش", "warn")]]));
    if (a.owner) html += alert("info", "مالک ربات همیشه همهٔ اجازه‌ها را دارد، قفل نمی‌شود و حذف نمی‌شود (ZBOT_OWNER در ‎.env‎ یا اولین ادمین نصب).", { title: "مالک" });
    else {
      html += card("نقش و اجازه‌ها", form("/admin/admins/save", c.sess, '<input type="hidden" name="id" value="' + id + '">' + grid(field("name", "نام", { value: r.name || "" }) + field("role", "نقش", { type: "select", options: this.roleOptions(false), value: r.role })) +
        toggle("custom", "اجازه‌های سفارشی به‌جای اجازه‌های نقش", !!r.perms, "روشن: فقط اجازه‌های زیر؛ خاموش: اجازه‌های نقش انتخاب‌شده.") + this.permChecks(r.perms || A.role(r.role).perms), "ذخیره", { icon: "check" }), { icon: "sliders" });
      html += '<div class="btn-row">' + (a.totp ? confirmBtn({ label: "بازنشانی تأیید دومرحله‌ای", icon: "restore", title: "تأیید دومرحله‌ای این ادمین خاموش شود؟", text: "برای وقتی که گوشی‌اش را گم کرده؛ باید دوباره روشنش کند.", action: "/admin/admins/reset-2fa", sess: c.sess, hidden: { id }, confirm: "بازنشانی" }) : "") +
        confirmBtn({ label: "حذف ادمین", icon: "trash", kind: "danger", title: "«" + (a.name || a.id) + "» دیگر ادمین نباشد؟", text: "منوی مدیریت ربات و همهٔ نشست‌های پنلش بسته می‌شود.", action: "/admin/admins/remove", sess: c.sess, hidden: { id }, confirm: "حذف ادمین" }) + "</div>";
    }
    return { title: "ادمین " + (a.name || a.id), desc: "نقش، اجازه‌ها و امنیت این ادمین.", tabs: ADMIN_TABS, body: html, error };
  },
  adminsDo(c, act) {
    const A = this.A, f = c.form, w = who(c);
    try {
      if (act === "add") { A.add(f.id, { role: f.role, name: f.name }, w); return new Redirect("/admin/admins?m=admin"); }
      if (act === "save") { A.update(Number(f.id), { role: f.role, name: f.name, custom: f.custom === "on", perms: f.custom === "on" ? permsFromForm(f) : null }, w); return new Redirect("/admin/admins/" + Number(f.id) + "?m=saved"); }
      if (act === "remove") { A.remove(Number(f.id), w); return new Redirect("/admin/admins?m=unadmin"); }
      if (act === "reset-2fa") { A.mfaDisable({ tg: Number(f.id) }, "", w, true); this.auth.destroyFor({ tgId: Number(f.id) }); return new Redirect("/admin/admins/" + Number(f.id) + "?m=saved"); }
      if (act === "invite") {
        const r = A.createInvite({ role: f.role, hours: f.hours, note: f.note }, w);
        const show = card("لینک دعوت ساخته شد", (r.link ? V.copyable(r.link, "inv-link") : alert("warn", "ربات هنوز روشن نیست؛ این را بعداً به‌صورت ‎/start " + r.payload + "‎ به ربات بفرستید:") + V.copyable("/start " + r.payload, "inv-link")) +
          '<p class="help mt-4">مهلت تا ' + jt(r.expires) + " · فقط یک بار کار می‌کند و دیگر نمایش داده نمی‌شود.</p>", { icon: "link", cls: "hl" });
        return this.adminsP4C(c, "", show);
      }
      if (act === "invite-revoke") { A.revokeInvite(Number(f.id), w); return new Redirect("/admin/admins?m=saved"); }
      if (act === "role") { A.saveRole({ id: f.id, title: f.title, perms: permsFromForm(f) }, w); return new Redirect("/admin/admins?m=saved"); }
      if (act === "role-delete") { A.deleteRole(f.id, w); return new Redirect("/admin/admins?m=saved"); }
    } catch (e) {
      if (!e.user) throw e;
      const page = act === "save" || act === "reset-2fa" ? this.adminEditPage(c, Number(f.id), e.message) || this.adminsP4C(c, e.message) : this.adminsP4C(c, e.message);
      return Object.assign(page, { status: 400 });
    }
    return null;
  },

  /* ---------- the audit log ---------- */
  auditFilter(q) {
    const f = { q: (q.get("q") || "").trim().slice(0, 100), action: (q.get("action") || "").slice(0, 60), target: (q.get("target") || "").trim().slice(0, 100), source: SRC_FA[q.get("source")] ? q.get("source") : "",
      admin: /^\d{1,15}$/.test(q.get("admin") || "") ? Number(q.get("admin")) : 0, beforeId: Number(q.get("before")) || 0, from: (q.get("from") || "").trim(), to: (q.get("to") || "").trim() };
    const a = f.from ? J.parse(f.from) : null, b = f.to ? J.parse(f.to) : null;
    if (a) f.since = a.start * 1000;
    if (b) f.until = b.end * 1000;
    f.bad = (f.from && !a) || (f.to && !b) ? "تاریخ را شمسی و به شکل ۱۴۰۵/۰۹/۱۸ بنویسید." : "";
    return f;
  },
  auditQs(f, extra) { const u = new URLSearchParams(); for (const k of ["q", "action", "target", "source", "admin", "from", "to"]) if (f[k]) u.set(k, f[k]); for (const [k, v] of Object.entries(extra || {})) u.set(k, v); const s = u.toString(); return s ? "?" + s : ""; },
  auditP4C(c) {
    const Au = this.app.settings.audit, f = this.auditFilter(c.url.searchParams), rows = Au.list(f, PER), total = Au.count(Object.assign({}, f, { beforeId: 0 }));
    const ACT = require("./pages-p1").ACTION_FA;
    const admins = new Map(this.A.list().map((a) => [a.id, a.name || String(a.id)]));
    for (const r of Au.admins()) if (!admins.has(r.admin_id)) admins.set(r.admin_id, String(r.admin_id));
    let html = toolbar({ action: "/admin/audit", q: f.q, placeholder: "جست‌وجو در کار، هدف و مقدارها…", selects: [
      ["admin", f.admin || "", [["", "همهٔ ادمین‌ها"]].concat([...admins].map(([id, n]) => [id, n + " (" + id + ")"])), "ادمین"],
      ["action", f.action, [["", "همهٔ کارها"]].concat(Au.actions().map((a) => [a, ACT[a] || a])), "کار"],
      ["source", f.source, [["", "همهٔ منبع‌ها"]].concat(Object.entries(SRC_FA)), "منبع"]] });
    html += '<form method="get" action="/admin/audit" class="toolbar">' + V.hidden({ q: f.q, action: f.action, source: f.source, admin: f.admin || "" }) +
      field("target", "هدف", { value: f.target, dir: "ltr" }) + field("from", "از تاریخ (شمسی)", { value: f.from, dir: "ltr", placeholder: "1405/09/01" }) + field("to", "تا تاریخ", { value: f.to, dir: "ltr", placeholder: "1405/09/30" }) +
      btn("اعمال", { kind: "secondary", icon: "search" }) + btn("خروجی CSV", { href: "/admin/audit.csv" + this.auditQs(f), kind: "ghost", icon: "download" }) + "</form>";
    if (f.bad) html += alert("warn", f.bad);
    html += card("", table(["زمان", "ادمین", "کار", "هدف", "تغییر (قبل ← بعد)"], rows.map((r) => {
      const d = diff(r.before, r.after);
      const ch = d.length ? d.slice(0, 8).map((x) => '<div class="small">' + (x.key ? '<b class="ltr">' + esc(x.key) + "</b>: " : "") + val(x.before) + " ← " + val(x.after) + "</div>").join("") + (d.length > 8 ? '<span class="muted small">+' + faNum(d.length - 8) + "</span>" : "") : '<span class="muted">—</span>';
      return [esc(J.jdatetime(Math.floor(r.at / 1000))) + '<span class="cell-sub">' + when(Math.floor(r.at / 1000)) + "</span>",
        '<span class="cell-title">' + esc(r.admin_id ? (admins.get(r.admin_id) || r.admin_id) : r.actor) + "</span>" + '<span class="cell-sub ltr">' + esc(r.actor) + " · " + esc(SRC_FA[r.source] || r.source || "—") + "</span>" +
          (r.ip || r.ua ? '<span class="cell-sub ltr">' + esc((r.ip || "") + (r.ua ? " · " + uaName(r.ua) : "")) + "</span>" : ""),
        esc(ACT[r.action] || r.action) + '<span class="cell-sub ltr">' + esc(r.action) + "</span>", '<span class="mono small">' + esc(r.target || "") + "</span>", ch];
    }), { empty: empty("file", "چیزی پیدا نشد", "هر تغییر ادمین‌ها در پنل و ربات اینجا ثبت می‌شود.") }), { flush: true, desc: faNum(total) + " مورد" });
    if (rows.length === PER) html += '<div class="pager"><span></span>' + btn("قدیمی‌ترها", { href: "/admin/audit" + this.auditQs(f, { before: rows[rows.length - 1].id }), kind: "secondary", size: "sm", icon: "left" }) + "</div>";
    const keep = Number(this.app.settings.get("audit_retention_days")) || 0;
    return { title: "گزارش تغییرات", desc: "چه کسی، کی، از کجا و چه چیزی را عوض کرد. فقط افزودنی است (ویرایش یا حذف ندارد)؛ کلیدها همیشه پوشیده‌اند. نگه‌داری: " + (keep ? faNum(keep) + " روز" : "همیشه") + ".", body: html };
  },
  auditCsv(c) {
    const f = this.auditFilter(c.url.searchParams);
    const b = Buffer.from(this.app.settings.audit.csv(Object.assign(f, { beforeId: 0 }), (ms) => J.jdatetime(Math.floor(ms / 1000))), "utf8");
    c.res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Length": b.length, "Content-Disposition": 'attachment; filename="zirnevis-audit.csv"', "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    c.res.end(b);
    return undefined;
  },

  /* ---------- security: account, 2FA, sessions ---------- */
  securityP4C(c, error, extra) {
    const s = c.sess, A = this.A, m = A.mfa(s.pr) || {}, all = s.can("admins.manage");
    const sessions = this.s.all("SELECT s.*, u.username FROM web_sessions s LEFT JOIN web_users u ON u.id=s.user_id" + (all ? "" : s.user ? " WHERE s.user_id=?" : " WHERE s.tg_id=? AND s.user_id IS NULL") + " ORDER BY s.seen_at DESC LIMIT 100", ...(all ? [] : [s.user ? s.user.id : s.tg_id]));
    let html = (extra || "") + (c.url.searchParams.get("m") === "need2fa" ? alert("warn", this.app.t("adm.twofaNeeded")) : "");
    html += card("حساب شما", kv([["ورود با", esc(s.user ? "رمز (حساب مالک)" : "تلگرام " + s.tg_id)], ["نقش", esc(s.roleTitle || "—")], ["اجازه‌ها", faNum(s.perms.size) + " از " + faNum(PERMS.length)], ["این نشست", esc(s.method || "—") + " · " + jt(s.created_at)]]), { icon: "user" });
    html += '<div class="grid g2">';
    let tf;
    if (m.on) tf = alert("good", "روشن است. هر ورود یک کد از برنامهٔ تأیید می‌خواهد؛ " + faNum(m.recovery.length) + " کد بازیابی مانده.") +
      form("/admin/security/2fa/recovery", s, field("code", "کد فعلی برنامه", { dir: "ltr", required: true, auto: "one-time-code" }), "ساخت کدهای بازیابی تازه", { kind: "secondary", icon: "restore" }) +
      form("/admin/security/2fa/disable", s, field("code", "کد فعلی یا یک کد بازیابی", { dir: "ltr", required: true, auto: "one-time-code" }), "خاموش کردن", { danger: true, icon: "x" });
    else if (m.pending && m.secret) {
      const uri = require("../totp").uri(m.secret, s.user ? s.user.username : String(s.tg_id), "Zirnevis"), png = qrPng(uri);
      tf = "<p>این کد QR را با برنامهٔ تأیید (Google Authenticator، Aegis، 1Password، …) بخوانید، یا کلید را دستی وارد کنید:</p>" + (png ? '<img class="qr" alt="QR" src="data:image/png;base64,' + png.toString("base64") + '">' : "") +
        V.copyable(m.secret, "totp-secret") + form("/admin/security/2fa/enable", s, field("code", "کد ۶ رقمی برنامه", { dir: "ltr", required: true, auto: "one-time-code" }), "روشن کردن", { icon: "check" });
    } else tf = "<p>با تأیید دومرحله‌ای، ورود به پنل علاوه بر رمز یا کد تلگرام یک کد ۶ رقمی از برنامهٔ گوشی می‌خواهد (RFC 6238).</p>" + form("/admin/security/2fa/begin", s, "", "ساخت کلید تازه", { icon: "key" });
    html += card("تأیید دومرحله‌ای", tf, { icon: "lock" });
    if (s.user) html += card("تغییر رمز", form("/admin/security", s, '<input type="hidden" name="what" value="pw">' + field("old", "رمز فعلی", { type: "password", dir: "ltr", auto: "current-password", icon: "lock", required: true }) + '<div class="mt-4"></div>' + field("pw", "رمز تازه", { type: "password", dir: "ltr", auto: "new-password", help: "دست‌کم ۱۰ نویسه", icon: "key", required: true }) + '<div class="mt-4"></div>' + field("pw2", "تکرار رمز تازه", { type: "password", dir: "ltr", auto: "new-password", icon: "key", required: true }), "تغییر رمز", { icon: "check" }),
      { icon: "key", desc: "پس از تغییر رمز، همهٔ نشست‌ها بسته می‌شوند و باید دوباره وارد شوید." });
    if (s.can("server.manage")) {
      const tg = this.s.kvGet("web:tg_login", false);
      html += card("ورود با ویجت تلگرام", form("/admin/security", s, '<input type="hidden" name="what" value="tg">' + toggle("tg", "ورود با تلگرام", !!tg, "ادمین‌ها با دکمهٔ «Log in with Telegram» در صفحهٔ ورود وارد می‌شوند (ورود با کد ربات همیشه هست)."), "ذخیره") +
        '<p class="help mt-4">پیش از روشن کردن، در ‎@BotFather‎ دستور ‎/setdomain‎ را با دامنهٔ <span class="mono">' + esc((this.cfg.publicUrl || "").replace(/^https?:\/\//, "") || "—") + "</span> بزنید.</p>", { icon: "send" });
    }
    html += "</div>";
    const idle = Number(this.app.settings.get("panel_idle_hours")) || 24, max = Number(this.app.settings.get("panel_max_days")) || 7;
    html += card(all ? "نشست‌های باز (همهٔ ادمین‌ها)" : "نشست‌های باز شما", table(["دستگاه", "IP", "روش", "ورود", "آخرین فعالیت", { t: "", cls: "act" }], sessions.map((x) => [
      '<span class="cell-title">' + esc(uaName(x.ua)) + (x.id_hash === s.id_hash ? " " + badge(true, "همین نشست", "brand") : "") + '</span><span class="cell-sub">' + esc(x.username || (x.tg_id ? "تلگرام " + x.tg_id : "—")) + "</span>",
      '<span class="mono small">' + esc(x.ip || "—") + "</span>", esc(x.method || "—"), when(x.created_at), when(x.seen_at),
      confirmBtn({ label: "", icon: "logout", size: "sm", title: "این نشست بسته شود؟", text: x.id_hash === s.id_hash ? "این نشستِ خود شماست؛ از پنل خارج می‌شوید." : "دستگاهی که با این نشست وارد شده از پنل خارج می‌شود.", action: "/admin/security/sessions", sess: s, hidden: { what: "kill", id: x.id_hash }, confirm: "بستن نشست" })]),
    { empty: empty("monitor", "نشستی نیست", "") }), { icon: "monitor", flush: true, desc: faNum(sessions.length) + " نشست · بسته شدن پس از " + faNum(idle) + " ساعت بی‌کاری یا " + faNum(max) + " روز (در «تنظیمات ورود و گزارش»).",
      foot: '<span class="hint">رمز را فراموش کردید؟ روی سرور <span class="mono">zbot admin-link</span>.</span>' +
        confirmBtn({ label: "خروج همهٔ نشست‌های من", icon: "logout", kind: "danger", title: "همهٔ نشست‌های شما بسته شود؟", text: "همهٔ دستگاه‌های شما، از جمله همین، از پنل خارج می‌شوند.", action: "/admin/security/sessions", sess: s, hidden: { what: "out" }, confirm: "خروج همه" }) +
        (all ? confirmBtn({ label: "خروج همه (همهٔ ادمین‌ها)", icon: "logout", kind: "danger", title: "همهٔ نشست‌های همهٔ ادمین‌ها بسته شود؟", text: "همه، از جمله شما، باید دوباره وارد شوند.", action: "/admin/security/sessions", sess: s, hidden: { what: "outall" }, confirm: "خروج همه" }) : "") });
    return { title: "امنیت و نشست‌ها", desc: "حساب شما، تأیید دومرحله‌ای، رمز و دستگاه‌هایی که وارد شده‌اند.", body: html, error };
  },
  async securityDo(c, what) {
    const s = c.sess, A = this.A, f = c.form, w = who(c), logout = () => this.redirect(c.res, "/admin/login", [this.cookie("__Host-zb_s", "", 0)]);
    try {
      if (what === "pw" && s.user) { await this.auth.changePassword(s.user.id, f.old, f.pw, f.pw2); return logout(); }
      if (what === "tg") {
        if (!s.can("server.manage")) return this.denied("server.manage");
        const before = !!this.s.kvGet("web:tg_login", false); this.s.kvSet("web:tg_login", f.tg === "on");
        this.app.settings.audit.log(w, "security.tg_login", "web:tg_login", before, f.tg === "on"); return new Redirect("/admin/security?m=sec");
      }
      if (what === "2fa/begin") { A.mfaBegin(s.pr, s.user ? s.user.username : String(s.tg_id)); return new Redirect("/admin/security"); }
      if (what === "2fa/enable" || what === "2fa/recovery") {
        const codes = what === "2fa/enable" ? A.mfaEnable(s.pr, f.code, w) : A.newRecovery(s.pr, f.code, w);
        const show = card("کدهای بازیابی", alert("warn", "این کدها فقط همین یک بار نمایش داده می‌شوند. جایی امن نگهشان دارید؛ هر کدام یک بار به‌جای کد برنامه کار می‌کند.") + V.copyable(codes.join("\n"), "rc-codes"), { icon: "key", cls: "hl" });
        c.sess.mfa = true;
        return this.securityP4C(c, "", show);
      }
      if (what === "2fa/disable") {
        if (this.app.settings.get("panel_require_2fa") === true) throw new UserError(this.app.t("adm.twofaNeeded"));
        A.mfaDisable(s.pr, f.code, w); return new Redirect("/admin/security?m=saved");
      }
      if (what === "sessions") {
        if (f.what === "out") { this.auth.destroyFor(s.user ? { userId: s.user.id } : { tgId: s.tg_id }); this.app.settings.audit.log(w, "panel.logout_all", s.user ? "web:" + s.user.username : "tg:" + s.tg_id, undefined, { scope: "own" }); return logout(); }
        if (f.what === "outall") { if (!s.can("admins.manage")) return this.denied("admins.manage"); this.auth.destroyAll(); this.app.settings.audit.log(w, "panel.logout_all", "*", undefined, { scope: "all" }); return logout(); }
        if (f.what === "kill" && /^[0-9a-f]{64}$/.test(String(f.id || ""))) {
          const x = this.s.get("SELECT user_id, tg_id FROM web_sessions WHERE id_hash=?", f.id);
          if (!x) return new Redirect("/admin/security");
          const mine = s.user ? x.user_id === s.user.id : !x.user_id && x.tg_id === s.tg_id;
          if (!mine && !s.can("admins.manage")) return this.denied("admins.manage");
          this.s.run("DELETE FROM web_sessions WHERE id_hash=?", f.id);
          this.app.settings.audit.log(w, "panel.session_kill", x.user_id ? "web:" + x.user_id : "tg:" + x.tg_id, undefined, { mine });
          if (f.id === s.id_hash) return logout();
          return new Redirect("/admin/security?m=kill");
        }
      }
    } catch (e) { if (!e.user) throw e; return Object.assign(this.securityP4C(c, e.message), { status: 400 }); }
    return new Redirect("/admin/security");
  },

  /* ---------- JSON ---------- */
  apiAdmins() { return { admins: this.A.list(), roles: this.A.roles(), perms: PERMS, owner: this.A.ownerId() || null, invites: this.A.invites(20).map((r) => ({ id: r.id, role: r.role, perms: r.perms, createdBy: r.created_by, createdAt: r.created_at, expiresAt: r.expires_at, usedBy: r.used_by, usedAt: r.used_at, revoked: !!r.revoked })) }; },
  apiWrapP4C(fn) { try { return fn(); } catch (e) { throw e && e.user ? e : new UserError((e && e.message) || String(e)); } }
};

const API = {
  "GET /api/admin/me": function (c) { const s = c.sess; return { admin: { id: s.adminId || null, owner: !!s.owner, role: s.roleTitle || null, perms: [...s.perms], mfa: !!s.mfa, via: s.user ? "password" : "telegram" } }; },
  "GET /api/admin/admins": function () { return this.apiAdmins(); },
  /* the audit log with the page's filters (admin, source, action, target, q, Jalali from / to, before) */
  "GET /api/admin/audit": function (c) { const f = this.auditFilter(c.url.searchParams); if (f.bad) throw new UserError(f.bad); const A = this.app.settings.audit; return { entries: A.list(f, Number(c.url.searchParams.get("limit")) || 50).map((r) => Object.assign(r, { jalali: J.jdatetime(Math.floor(r.at / 1000)), diff: diff(r.before, r.after) })), total: A.count(Object.assign({}, f, { beforeId: 0 })) }; },
  "GET /api/admin/admins/roles": function () { return { roles: this.A.roles(), perms: PERMS }; },
  "POST /api/admin/admins/add": function (c) { const b = bodyOf(c); return this.apiWrapP4C(() => ({ admin: this.A.add(b.id, { role: b.role, name: b.name, perms: Array.isArray(b.perms) ? b.perms : undefined }, who(c)) })); },
  "POST /api/admin/admins/update": function (c) { const b = bodyOf(c); return this.apiWrapP4C(() => { this.A.update(Number(b.id), { role: b.role, name: b.name, perms: Array.isArray(b.perms) ? b.perms : undefined }, who(c)); return { admin: this.A.list().find((a) => a.id === Number(b.id)) }; }); },
  "POST /api/admin/admins/remove": function (c) { const b = bodyOf(c); return this.apiWrapP4C(() => { this.A.remove(Number(b.id), who(c)); return {}; }); },
  "POST /api/admin/admins/roles/save": function (c) { const b = bodyOf(c); return this.apiWrapP4C(() => ({ role: this.A.saveRole({ id: b.id, title: b.title, perms: Array.isArray(b.perms) ? b.perms : [] }, who(c)) })); },
  "POST /api/admin/admins/invite": function (c) { const b = bodyOf(c); return this.apiWrapP4C(() => { const r = this.A.createInvite({ role: b.role, perms: Array.isArray(b.perms) ? b.perms : undefined, hours: b.hours, note: b.note }, who(c)); return { invite: { id: r.id, link: r.link, payload: r.payload, expires: r.expires } }; }); }
};

module.exports = { methods, API, ACTIONS_P4C, ADMIN_TABS };
