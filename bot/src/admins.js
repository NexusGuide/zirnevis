/* Phase 4C: several admins, each with a role or a custom set of permissions (migration 10: admins, admin_roles,
   admin_invites, admin_logins).

   - Membership is cfg.admins (the panel's admin list, else ADMIN_IDS in .env), so every older check (app.isAdmin, the
     notices that go to cfg.admins) keeps working; this module keeps one row per admin in `admins` (role, custom
     permissions, 2FA) in step with it (sync).
   - The owner — ZBOT_OWNER in .env, else the first admin of the install (pinned once in kv «admins:owner») — always has
     every permission, is always an admin and cannot be removed, demoted or locked out. The panel's password account (the
     one made with the setup link / zbot admin-link) is the owner's account too.
   - A role is a row of admin_roles (owner, admin, finance, support, operator are predefined and editable; more can be
     added); an admin's custom set (admins.perms) replaces the role's. Nobody can grant a permission they lack.
   - Invites: a one-time link t.me/<bot>?start=adm_<code> (only the SHA-256 of the code is stored) with a role.
   - Panel login per admin: a one-time 6-digit code and a one-time link sent by the bot (10 minutes, 5 tries), then
     the admin's second step (TOTP, totp.js) when it is on.
   Every change is written to the audit log (who, before → after). The texts the bot sends and the 403 messages are
   registered in texts.js (group «adm»). */
"use strict";
const crypto = require("node:crypto");
const TX = require("./texts");
const T = require("./totp");
const runtime = require("./runtime");

/* the permissions, in the order the panel lists them */
const PERMS = ["users.view", "users.edit", "users.block", "wallet.adjust", "receipts.review", "cards.manage", "plans.manage", "providers.manage",
  "keys.view_masked", "keys.edit", "models.manage", "broadcast.send", "texts.edit", "settings.edit", "tickets.reply", "jobs.manage",
  "reports.view", "backups.manage", "admins.manage", "audit.view", "server.manage"];
const PERM_FA = {
  "users.view": "دیدن کاربران", "users.edit": "ویرایش کاربران (برچسب، یادداشت، محدودیت، پیام، تأیید)", "users.block": "مسدود کردن کاربران",
  "wallet.adjust": "تغییر اعتبار و کیف پول", "receipts.review": "بررسی رسیدها و سفارش‌ها", "cards.manage": "کارت‌ها و کدها",
  "plans.manage": "پلن‌ها، قیمت‌ها و تنظیمات پرداخت", "providers.manage": "سرویس‌های مدل و آزمون کلیدها", "keys.view_masked": "دیدن کلیدها (پوشیده)",
  "keys.edit": "افزودن و ویرایش کلیدها", "models.manage": "مدل‌ها و گفتار به متن", "broadcast.send": "پیام همگانی", "texts.edit": "متن‌ها و دکمه‌های ربات",
  "settings.edit": "تنظیمات عمومی، قابلیت‌ها و ورود کاربران", "tickets.reply": "پاسخ تیکت‌ها", "jobs.manage": "کارها (دیدن و لغو)",
  "reports.view": "گزارش‌ها، آمار و پرداخت‌های Stars", "backups.manage": "پشتیبان‌گیری", "admins.manage": "ادمین‌ها، نقش‌ها و دعوت",
  "audit.view": "گزارش تغییرات", "server.manage": "توکن، کانال، امضای لینک، اتصال برنامه و به‌روزرسانی"
};
const ADM = {
  denied: "⛔ به این بخش دسترسی ندارید (اجازهٔ لازم: {perm}).",
  deniedTitle: "دسترسی ندارید",
  deniedHint: "این بخش اجازهٔ «{perm}» را می‌خواهد. از مالک ربات بخواهید آن را به نقش شما بدهد.",
  loginCode: "🔐 کد ورود به پنل وب: {code}\n\nتا {min} دقیقه و فقط یک بار معتبر است؛ یا دکمهٔ زیر را بزنید.\nدرخواست از IP: {ip}\nاگر شما نخواسته‌اید، این پیام را نادیده بگیرید و به مالک ربات خبر دهید.",
  loginSent: "اگر این شناسه ادمین ربات باشد، کد ورود در تلگرام برایش فرستاده شد.",
  loginBad: "کد درست نیست یا منقضی شده است.",
  loginWait: "درخواست زیاد بود؛ چند دقیقهٔ دیگر دوباره امتحان کنید.",
  twofaBad: "کد تأیید دومرحله‌ای درست نیست.",
  twofaNeeded: "برای ادامه، اول تأیید دومرحله‌ای را در «امنیت و نشست‌ها» روشن کنید.",
  inviteOk: "✅ شما ادمین ربات شدید (نقش: {role}). منوی «🛠 مدیریت» در منوی ربات برایتان باز است.",
  inviteBad: "این لینک دعوت ادمین معتبر نیست، منقضی شده یا قبلاً استفاده شده است.",
  inviteAlready: "شما همین حالا ادمین ربات هستید.",
  newAdmin: "👮 ادمین تازه: {name} ({id})، نقش «{role}» — از راه {by}"
};
const ADM_BTN = { login: "🌐 ورود به پنل" };
TX.register("adm", "ادمین‌ها: دسترسی، ورود پنل و دعوت", "adm.", ADM, {
  denied: "پیام «دسترسی ندارید» در ربات ({perm})", deniedTitle: "عنوان صفحهٔ «دسترسی ندارید» در پنل", deniedHint: "توضیح صفحهٔ «دسترسی ندارید» ({perm})",
  loginCode: "پیام کد ورود پنل برای ادمین ({code}، {min}، {ip})", loginSent: "پس از درخواست کد ورود", loginBad: "کد ورود نادرست", loginWait: "درخواست کد زیاد",
  twofaBad: "کد دومرحله‌ای نادرست", twofaNeeded: "تأیید دومرحله‌ای اجباری است", inviteOk: "پذیرفتن دعوت ادمین ({role})", inviteBad: "دعوت نامعتبر",
  inviteAlready: "دعوت برای کسی که ادمین است", newAdmin: "خبر ادمین تازه برای مدیران ({name}، {id}، {role}، {by})"
});
TX.register("admbtn", "ادمین‌ها: دکمه‌ها", "adm.btn.", ADM_BTN, { login: "دکمهٔ ورود زیر کد ورود پنل" });
TX.register("admperm", "ادمین‌ها: نام اجازه‌ها", "adm.perm.", PERM_FA, Object.fromEntries(PERMS.map((p) => [p, p])));

const UErr = (m) => Object.assign(new Error(m), { user: true });
function nowS() { return Math.floor(Date.now() / 1000); }
function sha(x) { return crypto.createHash("sha256").update(String(x)).digest("hex"); }
function rnd(n) { return crypto.randomBytes(n).toString("base64url"); }
function eq(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }
function parsePerms(v) {
  const list = Array.isArray(v) ? v : String(v || "").split(/[\s,،]+/);
  const out = [];
  for (const x of list) { const p = String(x).trim(); if (!p) continue; if (p !== "*" && !PERMS.includes(p)) throw UErr("اجازهٔ ناشناخته: " + p); if (!out.includes(p)) out.push(p); }
  return out;
}
function jsonArr(s) { try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } }
const ALL = new Set(PERMS);

class Admins {
  constructor(app) { this.app = app; this.lastSent = new Map(); }
  get s() { return this.app.store; }
  get cfg() { return this.app.cfg; }
  get st() { return this.app.settings; }
  log(who, action, target, before, after) { if (this.st.audit) this.st.audit.log(who, action, target, before, after); }
  num(k, d) { const n = Number(this.st.get(k)); return Number.isFinite(n) && n >= 0 ? n : d; }

  /* ---------- the owner and membership ---------- */
  ownerId() { const e = Number(this.cfg.owner) || 0; if (e) return e; const k = this.s.kvGet("admins:owner", null); return k ? Number(k) : 0; }
  isOwner(id) { const o = this.ownerId(); return !!o && Number(id) === o; }
  /* rows of `admins` in step with cfg.admins; the owner is always in it. Idempotent; called at start and after every change. */
  sync() {
    let owner = this.ownerId();
    if (!owner && this.cfg.admins.length) { owner = Number(this.cfg.admins[0]); this.s.kvSet("admins:owner", owner); }
    if (owner && !this.cfg.admins.includes(owner)) this.cfg.admins.unshift(owner);
    const t = nowS(), def = this.role(this.st.get("admin_default_role")) ? String(this.st.get("admin_default_role")) : "admin";
    for (const id of this.cfg.admins) {
      const r = this.s.get("SELECT tg_id, role, status FROM admins WHERE tg_id=?", id);
      if (!r) this.s.run("INSERT INTO admins(tg_id,role,added_by,added_at,updated_at) VALUES(?,?,?,?,?)", id, id === owner ? "owner" : def, "import", t, t);
      else if (r.status !== "active") this.s.run("UPDATE admins SET status='active', updated_at=? WHERE tg_id=?", t, id);
    }
    if (owner) this.s.run("UPDATE admins SET role='owner', perms=NULL WHERE tg_id=? AND (role<>'owner' OR perms IS NOT NULL)", owner);
    /* the owner role belongs to the owner alone */
    this.s.run("UPDATE admins SET role=? WHERE role='owner' AND tg_id<>?", def, owner || 0);
    const ids = this.cfg.admins.map(Number);
    for (const r of this.s.all("SELECT tg_id FROM admins WHERE status='active'")) if (!ids.includes(r.tg_id)) this.s.run("UPDATE admins SET status='removed', updated_at=? WHERE tg_id=?", t, r.tg_id);
  }
  setList(ids, who) {
    const before = this.cfg.admins.slice();
    runtime.setServer(this.cfg, this.s, "admin_ids", ids);
    this.sync();
    this.log(who, "server.set", "admin_ids", { admin_ids: before }, { admin_ids: this.cfg.admins.slice() });
    if (this.app.me && this.app.setCommands) this.app.setCommands().catch(() => {});
  }

  /* ---------- roles ---------- */
  roles() { return this.s.all("SELECT * FROM admin_roles ORDER BY builtin DESC, created_at, id").map((r) => Object.assign(r, { perms: jsonArr(r.perms) })); }
  role(id) { const r = id ? this.s.get("SELECT * FROM admin_roles WHERE id=?", String(id)) : null; return r ? Object.assign(r, { perms: jsonArr(r.perms) }) : null; }
  roleTitle(id) { const r = this.role(id); return r ? r.title : String(id || ""); }
  saveRole(o, who) {
    const id = String(o.id || "").trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{1,31}$/.test(id)) throw UErr("شناسهٔ نقش ۲ تا ۳۲ حرف کوچک انگلیسی، عدد، ـ یا - باشد.");
    const title = String(o.title || "").trim().slice(0, 40);
    if (!title) throw UErr("نام نقش را بنویسید.");
    const cur = this.role(id);
    let perms = parsePerms(o.perms).filter((p) => p !== "*");
    if (id === "owner") { perms = ["*"]; if (this.permsOfWho(who).size < ALL.size) throw UErr("نقش «مالک» را فقط مالک ربات ویرایش می‌کند."); } // the owner's role always has everything
    else this.mustGrant(who, perms);
    const t = nowS();
    if (cur) this.s.run("UPDATE admin_roles SET title=?, perms=?, updated_at=? WHERE id=?", title, JSON.stringify(perms), t, id);
    else this.s.run("INSERT INTO admin_roles(id,title,perms,builtin,created_at,updated_at) VALUES(?,?,?,0,?,?)", id, title, JSON.stringify(perms), t, t);
    this.log(who, "role.save", id, cur ? { title: cur.title, perms: cur.perms } : undefined, { title, perms });
    return this.role(id);
  }
  deleteRole(id, who) {
    const r = this.role(id);
    if (!r) throw UErr("چنین نقشی نیست.");
    if (r.builtin) throw UErr("نقش‌های از پیش تعریف‌شده حذف نمی‌شوند (فقط ویرایش).");
    const n = this.s.get("SELECT COUNT(*) AS n FROM admins WHERE role=? AND status='active'", r.id).n;
    if (n) throw UErr("این نقش هنوز " + n + " ادمین دارد؛ اول نقششان را عوض کنید.");
    this.s.run("DELETE FROM admin_roles WHERE id=?", r.id);
    this.log(who, "role.delete", r.id, { title: r.title, perms: r.perms }, null);
  }

  /* ---------- permissions ---------- */
  row(id) { const r = this.s.get("SELECT * FROM admins WHERE tg_id=?", Number(id)); return r ? Object.assign(r, { perms: r.perms == null ? null : jsonArr(r.perms), recovery: jsonArr(r.recovery) }) : null; }
  /* tg id → Set of permissions (empty for a non-admin) */
  permsOf(id) {
    id = Number(id);
    if (!id || !this.cfg.admins.includes(id)) return new Set();
    if (this.isOwner(id)) return new Set(ALL);
    const r = this.row(id);
    if (!r || r.status !== "active") return new Set();
    const list = r.perms || (this.role(r.role) || { perms: [] }).perms;
    return list.includes("*") ? new Set(ALL) : new Set(list.filter((p) => ALL.has(p)));
  }
  can(id, perm) { return this.permsOf(id).has(perm); }
  /* a who (audit.js) → its permissions: the panel's password account and the system are the owner */
  permsOfWho(who) {
    const w = who && typeof who === "object" ? who : {};
    if (w.owner || w.actor === "system" || (typeof who === "string" && who === "system")) return new Set(ALL);
    if (w.adminId) return this.permsOf(w.adminId);
    return new Set();
  }
  /* nobody hands out a permission they lack themselves */
  mustGrant(who, perms) {
    const mine = this.permsOfWho(who);
    const bad = perms.filter((p) => p === "*" ? mine.size < ALL.size : !mine.has(p));
    if (bad.length) throw UErr("نمی‌توانید اجازه‌ای بدهید که خودتان ندارید: " + bad.join("، "));
  }
  permsLabel(p) { return this.app.t ? this.app.t("adm.perm." + p) : PERM_FA[p] || p; }
  /* the admins: [{id, name, role, roleTitle, perms (effective), custom, owner, totp, lastLogin, user}] */
  list() {
    return this.cfg.admins.map((id) => {
      const r = this.row(id) || { role: "admin", perms: null }, u = this.s.user(id);
      return { id, name: r.name || (u ? (u.first_name || (u.username ? "@" + u.username : "")) : ""), username: u && u.username, role: this.isOwner(id) ? "owner" : r.role, roleTitle: this.roleTitle(this.isOwner(id) ? "owner" : r.role),
        perms: [...this.permsOf(id)], custom: !!r.perms, owner: this.isOwner(id), totp: !!r.totp_on, lastLogin: r.last_login || null, addedBy: r.added_by || null, addedAt: r.added_at || null, seen: u ? u.last_seen : null };
    });
  }

  /* ---------- add, change, remove ---------- */
  check(o, who) {
    const role = String(o.role || "admin");
    if (role === "owner") throw UErr("نقش «مالک» فقط مال مالک ربات است.");
    if (!this.role(role)) throw UErr("چنین نقشی نیست.");
    /* custom: a set of its own instead of the role's (o.custom, or perms given as an array over JSON) */
    const custom = o.custom || Array.isArray(o.perms) ? parsePerms(o.perms).filter((p) => p !== "*") : null;
    this.mustGrant(who, custom || this.role(role).perms.filter((p) => p !== "*"));
    return { role, perms: custom };
  }
  add(id, o, who) {
    const t0 = String(id == null ? "" : id).trim().replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
    if (!/^\d{3,15}$/.test(t0)) throw UErr("شناسهٔ عددی تلگرام درست نیست.");
    id = Number(t0);
    if (this.cfg.admins.includes(id)) throw UErr("این شناسه همین حالا ادمین است.");
    const v = this.check(o || {}, who), t = nowS(), name = String((o && o.name) || "").trim().slice(0, 60);
    this.s.run("INSERT INTO admins(tg_id,role,perms,name,status,added_by,added_at,updated_at) VALUES(?,?,?,?,'active',?,?,?) ON CONFLICT(tg_id) DO UPDATE SET role=excluded.role, perms=excluded.perms, name=excluded.name, status='active', added_by=excluded.added_by, updated_at=excluded.updated_at",
      id, v.role, v.perms ? JSON.stringify(v.perms) : null, name, actorOf(who), t, t);
    this.setList(this.cfg.admins.concat([id]), who);
    this.log(who, "admin.add", String(id), undefined, { role: v.role, perms: v.perms, name });
    this.notifyNew(id, who);
    return this.list().find((a) => a.id === id);
  }
  update(id, o, who) {
    id = Number(id);
    const cur = this.row(id);
    if (!cur || !this.cfg.admins.includes(id)) throw UErr("چنین ادمینی نیست.");
    const name = o.name != null ? String(o.name).trim().slice(0, 60) : cur.name;
    if (this.isOwner(id)) {
      if (o.role && o.role !== "owner") throw UErr("مالک ربات همیشه همهٔ اجازه‌ها را دارد و نقشش عوض نمی‌شود.");
      this.s.run("UPDATE admins SET name=?, updated_at=? WHERE tg_id=?", name, nowS(), id);
      this.log(who, "admin.update", String(id), { name: cur.name }, { name });
      return this.row(id);
    }
    if (who && who.adminId && Number(who.adminId) === id && !who.owner) throw UErr("نقش یا اجازه‌های خودتان را نمی‌توانید عوض کنید.");
    const v = this.check(o, who);
    this.s.run("UPDATE admins SET role=?, perms=?, name=?, updated_at=? WHERE tg_id=?", v.role, v.perms ? JSON.stringify(v.perms) : null, name, nowS(), id);
    this.log(who, "admin.update", String(id), { role: cur.role, perms: cur.perms, name: cur.name }, { role: v.role, perms: v.perms, name });
    return this.row(id);
  }
  remove(id, who) {
    id = Number(id);
    if (this.isOwner(id)) throw UErr("مالک ربات حذف نمی‌شود.");
    if (!this.cfg.admins.includes(id)) throw UErr("چنین ادمینی نیست.");
    if (who && who.adminId && Number(who.adminId) === id) throw UErr("خودتان را نمی‌توانید حذف کنید.");
    const cur = this.row(id);
    this.setList(this.cfg.admins.filter((x) => x !== id), who);
    this.s.run("DELETE FROM web_sessions WHERE tg_id=?", id);
    this.log(who, "admin.remove", String(id), { role: cur && cur.role, perms: cur && cur.perms }, null);
  }
  async notifyNew(id, who) {
    const a = this.list().find((x) => x.id === id);
    const text = this.app.t("adm.newAdmin", { name: (a && a.name) || id, id, role: a ? a.roleTitle : "", by: actorOf(who) });
    for (const x of this.cfg.admins) if (x !== id && this.can(x, "admins.manage")) this.app.tg.call("sendMessage", { chat_id: x, text }).catch(() => {});
  }

  /* ---------- invites ---------- */
  createInvite(o, who) {
    const v = this.check(o || {}, who), code = rnd(18), t = nowS();
    const ttl = Math.max(1, Math.min(24 * 30, Number(o && o.hours) || this.num("admin_invite_ttl_hours", 48))) * 3600;
    const id = Number(this.s.run("INSERT INTO admin_invites(code_hash,role,perms,note,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?,?)",
      sha(code), v.role, v.perms ? JSON.stringify(v.perms) : null, String((o && o.note) || "").slice(0, 80), actorOf(who), t, t + ttl).lastInsertRowid);
    this.log(who, "admin.invite", String(id), undefined, { role: v.role, perms: v.perms, expires: t + ttl });
    return { id, code, payload: "adm_" + code, link: this.app.username ? "https://t.me/" + this.app.username + "?start=adm_" + code : "", expires: t + ttl };
  }
  invites(limit = 30) { return this.s.all("SELECT * FROM admin_invites ORDER BY id DESC LIMIT ?", limit).map((r) => Object.assign(r, { perms: r.perms == null ? null : jsonArr(r.perms) })); }
  revokeInvite(id, who) {
    const r = this.s.run("UPDATE admin_invites SET revoked=1 WHERE id=? AND used_at IS NULL AND revoked=0", Number(id));
    if (!r.changes) throw UErr("این دعوت باطل‌شدنی نیست (استفاده یا باطل شده).");
    this.log(who, "admin.invite_revoke", String(Number(id)), { revoked: false }, { revoked: true });
  }
  /* /start adm_<code> → {ok, text} */
  redeem(uid, code) {
    uid = Number(uid);
    if (this.cfg.admins.includes(uid)) return { ok: false, text: this.app.t("adm.inviteAlready") };
    const r = /^[A-Za-z0-9_-]{16,40}$/.test(String(code || "")) ? this.s.get("SELECT * FROM admin_invites WHERE code_hash=?", sha(code)) : null;
    const t = nowS();
    if (!r || r.used_at || r.revoked || r.expires_at < t) return { ok: false, text: this.app.t("adm.inviteBad") };
    const won = this.s.run("UPDATE admin_invites SET used_by=?, used_at=? WHERE id=? AND used_at IS NULL AND revoked=0 AND expires_at>=?", uid, t, r.id, t).changes;
    if (!won) return { ok: false, text: this.app.t("adm.inviteBad") };
    const who = { actor: "invite:" + r.id, adminId: uid, source: "bot" }, perms = r.perms == null ? null : jsonArr(r.perms);
    const u = this.s.user(uid);
    this.s.run("INSERT INTO admins(tg_id,role,perms,name,status,added_by,added_at,updated_at) VALUES(?,?,?,?,'active',?,?,?) ON CONFLICT(tg_id) DO UPDATE SET role=excluded.role, perms=excluded.perms, status='active', added_by=excluded.added_by, updated_at=excluded.updated_at",
      uid, r.role, perms ? JSON.stringify(perms) : null, u ? (u.first_name || "") : "", "invite:" + r.id + " (" + (r.created_by || "") + ")", t, t);
    this.setList(this.cfg.admins.concat([uid]), who);
    this.log(who, "admin.add", String(uid), undefined, { role: r.role, perms, invite: r.id, by: r.created_by });
    this.notifyNew(uid, who);
    return { ok: true, text: this.app.t("adm.inviteOk", { role: this.roleTitle(r.role) }) };
  }

  /* ---------- panel login with a one-time code / link sent by the bot ---------- */
  /* by a numeric id or @username → the admin's id, or 0 */
  resolve(t) {
    const s = String(t || "").trim().replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
    let id = /^\d{3,15}$/.test(s) ? Number(s) : 0;
    if (!id && /^@?[A-Za-z][A-Za-z0-9_]{3,31}$/.test(s)) { const u = this.s.get("SELECT id FROM users WHERE username=? COLLATE NOCASE", s.replace(/^@/, "")); id = u ? u.id : 0; }
    return id && this.cfg.admins.includes(id) ? id : 0;
  }
  /* → {sent, wait}. Always the same answer to the browser (no way to learn who is an admin) */
  async requestLogin(t, ip, ua) {
    const id = this.resolve(t), now = nowS(), ttlMin = Math.max(2, Math.min(60, this.num("panel_code_ttl_min", 10)));
    if (!id) return { sent: false };
    const recent = this.s.get("SELECT COUNT(*) AS n FROM admin_logins WHERE tg_id=? AND created_at>?", id, now - 600).n;
    if (recent >= 3) return { sent: false, wait: true };
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0"), link = rnd(24);
    const rid = Number(this.s.run("INSERT INTO admin_logins(tg_id,code_hash,link_hash,created_at,expires_at,ip,ua) VALUES(?,?,?,?,?,?,?)", id, "", sha(link), now, now + ttlMin * 60, String(ip || "").slice(0, 64), String(ua || "").slice(0, 200)).lastInsertRowid);
    this.s.run("UPDATE admin_logins SET code_hash=? WHERE id=?", sha(rid + ":" + code), rid);
    const pub = this.cfg.publicUrl, kb = /^https:\/\//.test(pub || "") ? { inline_keyboard: [[{ text: this.app.t("adm.btn.login"), url: pub + "/admin/login/link/" + link }]] } : undefined;
    try { await this.app.tg.call("sendMessage", Object.assign({ chat_id: id, text: this.app.t("adm.loginCode", { code, min: ttlMin, ip: ip || "—" }), protect_content: true }, kb ? { reply_markup: kb } : {})); }
    catch (e) { this.app.log("panel login code to", id, "failed:", e.message); return { sent: false }; }
    return { sent: true, id };
  }
  /* → the admin's id, or 0 (5 wrong tries burn the code) */
  verifyCode(t, code) {
    const id = this.resolve(t), now = nowS(), c = String(code || "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/\s/g, "");
    if (!id || !/^\d{6}$/.test(c)) return 0;
    const r = this.s.get("SELECT * FROM admin_logins WHERE tg_id=? AND used_at IS NULL AND expires_at>=? ORDER BY id DESC LIMIT 1", id, now);
    if (!r || r.tries >= 5) return 0;
    if (!eq(sha(r.id + ":" + c), r.code_hash)) { this.s.run("UPDATE admin_logins SET tries=tries+1 WHERE id=?", r.id); return 0; }
    return this.s.run("UPDATE admin_logins SET used_at=? WHERE id=? AND used_at IS NULL", now, r.id).changes && this.cfg.admins.includes(id) ? id : 0;
  }
  verifyLink(tok) {
    if (!/^[A-Za-z0-9_-]{20,60}$/.test(String(tok || ""))) return 0;
    const now = nowS(), r = this.s.get("SELECT * FROM admin_logins WHERE link_hash=?", sha(tok));
    if (!r || r.used_at || r.expires_at < now || r.tries >= 5) return 0;
    return this.s.run("UPDATE admin_logins SET used_at=? WHERE id=? AND used_at IS NULL", now, r.id).changes && this.cfg.admins.includes(r.tg_id) ? r.tg_id : 0;
  }
  sweep() { this.s.run("DELETE FROM admin_logins WHERE expires_at<?", nowS() - 86400); }
  touchLogin(id) { if (id) this.s.run("UPDATE admins SET last_login=? WHERE tg_id=?", nowS(), Number(id)); }

  /* ---------- two-step verification (TOTP) ----------
     pr: a principal — {tg: id} for an admin, {web: user id} for the panel's password account */
  where(pr) { return pr && pr.tg ? ["admins", "tg_id", Number(pr.tg)] : pr && pr.web ? ["web_users", "id", Number(pr.web)] : null; }
  mfa(pr) {
    const w = this.where(pr); if (!w) return null;
    const r = this.s.get("SELECT totp_secret, totp_on, totp_step, recovery FROM " + w[0] + " WHERE " + w[1] + "=?", w[2]);
    return r ? { on: !!r.totp_on, secret: r.totp_secret ? this.s.vault.decrypt(r.totp_secret) : "", step: r.totp_step || 0, recovery: jsonArr(r.recovery), pending: !r.totp_on && !!r.totp_secret } : null;
  }
  mfaOn(pr) { const m = this.mfa(pr); return !!(m && m.on); }
  /* a fresh secret (not on yet) → {secret, uri} */
  mfaBegin(pr, label) {
    const w = this.where(pr), m = this.mfa(pr);
    if (!w || !m) throw UErr("حساب پیدا نشد.");
    if (m.on) throw UErr("تأیید دومرحله‌ای همین حالا روشن است.");
    const secret = T.newSecret();
    this.s.run("UPDATE " + w[0] + " SET totp_secret=?, totp_on=0, totp_step=0 WHERE " + w[1] + "=?", this.s.vault.encrypt(secret), w[2]);
    return { secret, uri: T.uri(secret, label, "Zirnevis") };
  }
  /* the first code turns it on → the recovery codes (shown once) */
  mfaEnable(pr, code, who) {
    const w = this.where(pr), m = this.mfa(pr);
    if (!m || !m.pending) throw UErr("اول «ساخت کلید تازه» را بزنید.");
    const step = T.verify(m.secret, code);
    if (!step) throw UErr(this.app.t("adm.twofaBad"));
    const rc = T.newRecovery();
    this.s.run("UPDATE " + w[0] + " SET totp_on=1, totp_step=?, recovery=? WHERE " + w[1] + "=?", step, JSON.stringify(rc.hashes), w[2]);
    this.log(who, "admin.2fa_on", w[0] + ":" + w[2], { on: false }, { on: true });
    return rc.codes;
  }
  /* a TOTP code (once) or a recovery code (once) → true */
  mfaCheck(pr, code, who) {
    const w = this.where(pr), m = this.mfa(pr);
    if (!m || !m.on) return true;
    const step = T.verify(m.secret, code, { lastStep: m.step });
    if (step) { this.s.run("UPDATE " + w[0] + " SET totp_step=? WHERE " + w[1] + "=?", step, w[2]); return true; }
    const left = T.useRecovery(m.recovery, code);
    if (left) { this.s.run("UPDATE " + w[0] + " SET recovery=? WHERE " + w[1] + "=?", JSON.stringify(left), w[2]); this.log(who, "admin.recovery_used", w[0] + ":" + w[2], { left: m.recovery.length }, { left: left.length }); return true; }
    return false;
  }
  newRecovery(pr, code, who) {
    const w = this.where(pr);
    if (!this.mfaOn(pr) || !this.mfaCheck(pr, code, who)) throw UErr(this.app.t("adm.twofaBad"));
    const rc = T.newRecovery();
    this.s.run("UPDATE " + w[0] + " SET recovery=? WHERE " + w[1] + "=?", JSON.stringify(rc.hashes), w[2]);
    this.log(who, "admin.recovery_new", w[0] + ":" + w[2], undefined, { count: rc.codes.length });
    return rc.codes;
  }
  /* off: by its owner with a valid code, or reset by an admin with admins.manage (force) */
  mfaDisable(pr, code, who, force) {
    const w = this.where(pr);
    if (!w || !this.mfa(pr)) throw UErr("حساب پیدا نشد.");
    if (!force && !this.mfaCheck(pr, code, who)) throw UErr(this.app.t("adm.twofaBad"));
    if (force && pr.tg && this.isOwner(pr.tg) && !(who && who.owner)) throw UErr("تأیید دومرحله‌ای مالک را فقط خود مالک خاموش می‌کند.");
    this.s.run("UPDATE " + w[0] + " SET totp_on=0, totp_secret=NULL, totp_step=0, recovery='[]' WHERE " + w[1] + "=?", w[2]);
    this.log(who, force ? "admin.2fa_reset" : "admin.2fa_off", w[0] + ":" + w[2], { on: true }, { on: false });
  }
}
function actorOf(who) { return who && who.actor ? String(who.actor).slice(0, 80) : typeof who === "string" ? who.slice(0, 80) : "system"; }

module.exports = { Admins, PERMS, PERM_FA, parsePerms, ALL };
