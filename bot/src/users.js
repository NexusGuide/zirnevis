/* Users in the admin's hands (phase 4A, migration 8): tags and private notes, blocking with a reason, the per-user limits
   (daily jobs, jobs at once, the largest video/audio) and the admin's direct messages.

   - Tags (user_tags): short labels, case-insensitive, at most TAG_MAX per user; the users list filters by them.
   - Notes (user_notes): private to the admins, never shown to the user.
   - Block: users.banned + ban_reason, banned_at, banned_by. A blocked user gets the editable text «banned» (and the
     reason when the setting ban_show_reason is on) and nothing runs; with ban_support on they may still read the terms
     and write to support (an appeal). Admins are never blocked.
   - Limits: quality keys of planconf.js (jobs_day, concurrent_jobs, media_max_mb, price_pct), so they resolve like every
     other per-plan value — the user's special override > the plan > the global setting (user_jobs_day,
     user_concurrent, user_media_max_mb; 0 = no limit). They are checked when a job starts (limitDeny) on top of any
     subscription quota. Admins are not limited.
   - Direct messages (admin_messages): text, or a photo / document with a caption, sent by the bot; every attempt is
     stored (sent or failed) and audited.
   Every change is written to the audit log (who, what, old → new). */
"use strict";
const TX = require("./texts");
const { UserError } = require("./wallet");
const J = require("./jalali");
const { fa } = require("./billing");

const TAG_MAX = 20, TAG_LEN = 32, NOTE_LEN = 2000, MSG_LEN = 4000, CAPTION_LEN = 1024;

const U = {
  "ban.why": "\n\nدلیل: {reason}",
  "lim.jobsDay": "⛔ سقف کارهای امروز شما ({n} کار) پر شده؛ فردا دوباره امتحان کنید.",
  "lim.concurrent": "⏳ حداکثر {n} کار هم‌زمان؛ صبر کنید کار قبلی تمام شود.",
  "lim.mediaMb": "این فایل {s} مگابایت است و حداکثر حجم برای شما {n} مگابایت است.",
  "dm.text": "📩 پیام از پشتیبانی:\n\n{text}"
};
TX.register("users", "کاربر مسدود، محدودیت‌ها و پیام مدیر", "", U, {
  "ban.why": "دلیل مسدودی (زیر متن «کاربر مسدود»؛ اگر «نمایش دلیل» روشن باشد) ({reason})", "lim.jobsDay": "سقف کار روزانه ({n})", "lim.concurrent": "سقف کار هم‌زمان ({n})",
  "lim.mediaMb": "حجم ویدیو/صدا بیش از حد کاربر ({s} {n})", "dm.text": "قالب پیام مستقیم مدیر ({text})"
});

function nowS() { return Math.floor(Date.now() / 1000); }
function actor(who) { return who && who.actor ? String(who.actor).slice(0, 80) : String(who || "system").slice(0, 80); }
function digits(v) { return String(v == null ? "" : v).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[٬,\s]/g, ""); }
/* "a, b،c" or [..] → unique clean tags */
function parseTags(v) {
  const raw = Array.isArray(v) ? v : String(v == null ? "" : v).split(/[,،\n]+/);
  const out = [], seen = new Set();
  for (const x of raw) {
    const t = String(x).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "").replace(/\s+/g, " ").trim().replace(/^#/, "");
    if (!t) continue;
    if (t.length > TAG_LEN) throw new UserError("برچسب «" + t.slice(0, 40) + "» بلند است (حداکثر " + TAG_LEN + " نویسه).");
    const k = t.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(t); }
  }
  if (out.length > TAG_MAX) throw new UserError("حداکثر " + TAG_MAX + " برچسب برای هر کاربر.");
  return out;
}

class Users {
  constructor(app) { this.app = app; }
  get s() { return this.app.store; }
  get audit() { return this.app.settings.audit; }
  get st() { return this.app.settings; }
  need(uid) { const u = this.s.user(Number(uid)); if (!u) throw new UserError("چنین کاربری نیست."); return u; }

  /* ---------- tags ---------- */
  tags(uid) { return this.s.all("SELECT tag FROM user_tags WHERE user_id=? ORDER BY tag COLLATE NOCASE", Number(uid)).map((r) => r.tag); }
  allTags() { return this.s.all("SELECT tag, COUNT(*) AS n FROM user_tags GROUP BY tag COLLATE NOCASE ORDER BY n DESC, tag COLLATE NOCASE LIMIT 200"); }
  /* replace the user's tags with list (a string with commas or an array); audited */
  setTags(uid, list, who) {
    const u = this.need(uid), next = parseTags(list), before = this.tags(u.id), t = nowS();
    this.s.tx(() => {
      this.s.run("DELETE FROM user_tags WHERE user_id=?", u.id);
      for (const tag of next) this.s.run("INSERT OR IGNORE INTO user_tags(user_id,tag,actor,created_at) VALUES(?,?,?,?)", u.id, tag, actor(who), t);
    });
    const after = this.tags(u.id);
    this.audit.log(who, "user.tags", String(u.id), before, after);
    return after;
  }

  /* ---------- private notes ---------- */
  notes(uid, limit = 50) { return this.s.all("SELECT * FROM user_notes WHERE user_id=? ORDER BY id DESC LIMIT ?", Number(uid), limit); }
  addNote(uid, text, who) {
    const u = this.need(uid), t = String(text == null ? "" : text).replace(/\r\n/g, "\n").trim();
    if (!t) throw new UserError("متن یادداشت را بنویسید.");
    if (t.length > NOTE_LEN) throw new UserError("یادداشت حداکثر " + NOTE_LEN + " نویسه.");
    const id = Number(this.s.run("INSERT INTO user_notes(user_id,text,actor,created_at) VALUES(?,?,?,?)", u.id, t, actor(who), nowS()).lastInsertRowid);
    this.audit.log(who, "user.note_add", String(u.id), undefined, { id, text: t });
    return id;
  }
  deleteNote(uid, id, who) {
    const n = this.s.get("SELECT * FROM user_notes WHERE id=? AND user_id=?", Number(id), Number(uid));
    if (!n) throw new UserError("چنین یادداشتی نیست.");
    this.s.run("DELETE FROM user_notes WHERE id=?", n.id);
    this.audit.log(who, "user.note_delete", String(n.user_id), { id: n.id, text: n.text }, null);
  }

  /* ---------- block ---------- */
  /* on: block (a reason is required) or unblock; admins are never blocked; audited with the old and new state */
  ban(uid, on, reason, who) {
    const u = this.need(uid);
    if (on && this.app.isAdmin(u.id)) throw new UserError("ادمین‌ها مسدود نمی‌شوند؛ اول از فهرست ادمین‌ها حذفش کنید.");
    const r = String(reason == null ? "" : reason).replace(/\s+/g, " ").trim().slice(0, 300);
    if (on && !r) throw new UserError("دلیل مسدود کردن را بنویسید (در گزارش تغییرات ثبت می‌شود).");
    const before = { banned: !!u.banned, reason: u.ban_reason || null };
    if (on) this.s.run("UPDATE users SET banned=1, ban_reason=?, banned_at=?, banned_by=? WHERE id=?", r, nowS(), actor(who), u.id);
    else this.s.run("UPDATE users SET banned=0, ban_reason=NULL, banned_at=NULL, banned_by=NULL WHERE id=?", u.id);
    const after = { banned: !!on, reason: on ? r : null };
    if (!on && r) after.note = r;
    this.audit.log(who, on ? "user.ban" : "user.unban", String(u.id), before, after);
    /* leftover of 4A: a blocked user's queued jobs do not run (and are not resumed after a restart) */
    if (on && this.app.cancelQueuedOf) this.app.cancelQueuedOf(u.id, who, "banned");
    return this.s.user(u.id);
  }
  /* the text a blocked user gets */
  bannedText(u) {
    const t = this.app.t("banned");
    return this.st.get("ban_show_reason") === true && u && u.ban_reason ? t + this.app.t("ban.why", { reason: u.ban_reason }) : t;
  }
  /* may a blocked user use this (the terms and support, when ban_support is on) */
  banAllows(what) { return this.st.get("ban_support") !== false && (what === "terms" || what === "support"); }

  /* ---------- per-user limits ---------- */
  /* the resolved limits for uid (rc: a resolved config, or resolved now) → {jobsDay, concurrent, mediaMb, pricePct} */
  limits(uid, rc) {
    const q = (rc || this.app.planconf.resolve(uid)).q || {};
    const n = (v, d) => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? Math.floor(x) : d; };
    return { jobsDay: n(q.jobs_day, 0), concurrent: n(q.concurrent_jobs, 0), mediaMb: n(q.media_max_mb, 0), pricePct: n(q.price_pct, 100) };
  }
  /* the start of today on the panel's clock (seconds) */
  dayStart(t = nowS()) { const z = J.zoned(t); return J.midnight(z.y, z.m, z.d); }
  jobsToday(uid) { return this.s.get("SELECT COUNT(*) AS n FROM jobs WHERE user_id=? AND created_at>=?", Number(uid), this.dayStart()).n; }
  running(uid) { return this.s.get("SELECT COUNT(*) AS n FROM jobs WHERE user_id=? AND status IN ('queued','running')", Number(uid)).n; }
  /* before jobs start: null, or the text to show — jobs: how many this start adds */
  limitDeny(uid, rc, jobs = 1) {
    if (this.app.isAdmin(uid)) return null;
    const L = this.limits(uid, rc);
    if (L.jobsDay && this.jobsToday(uid) + jobs > L.jobsDay) return this.app.t("lim.jobsDay", { n: fa(L.jobsDay) });
    if (L.concurrent && this.running(uid) + jobs > L.concurrent) return this.app.t("lim.concurrent", { n: fa(L.concurrent) });
    return null;
  }
  /* a video/audio of size bytes: null, or the text to show */
  mediaDeny(uid, size) {
    if (this.app.isAdmin(uid) || !size) return null;
    const L = this.limits(uid);
    if (L.mediaMb && size > L.mediaMb * 1048576) return this.app.t("lim.mediaMb", { s: fa(Math.ceil(size / 1048576)), n: fa(L.mediaMb) });
    return null;
  }
  /* a credit price after the user's price percent (integer credits) */
  price(n, rc) {
    const pct = rc && rc.q && rc.q.price_pct != null && rc.q.price_pct !== "" ? Number(rc.q.price_pct) : 100;
    if (!Number.isFinite(pct) || pct === 100) return n;
    return Math.max(0, Math.round(n * pct / 100));
  }

  /* ---------- direct messages from the admin ---------- */
  /* o: {text, file: {buffer, name, type} | null, fileId, kind: text | photo | document} → the admin_messages row */
  async message(uid, o, who) {
    const u = this.need(uid);
    const text = String(o.text == null ? "" : o.text).replace(/\r\n/g, "\n").trim();
    let kind = o.kind === "photo" || o.kind === "document" ? o.kind : "text";
    const fileId = String(o.fileId || "").trim();
    if ((o.file && o.file.buffer && o.file.buffer.length) || fileId) { if (kind === "text") kind = o.file && /^image\/(jpeg|png|webp)$/.test(o.file.type || "") ? "photo" : "document"; }
    else kind = "text";
    if (kind === "text" && !text) throw new UserError("متن پیام را بنویسید یا فایلی بگذارید.");
    if (text.length > (kind === "text" ? MSG_LEN : CAPTION_LEN)) throw new UserError(kind === "text" ? "پیام حداکثر " + MSG_LEN + " نویسه." : "توضیح عکس یا فایل حداکثر " + CAPTION_LEN + " نویسه.");
    if (fileId && !/^[\w-]{10,200}$/.test(fileId)) throw new UserError("شناسهٔ فایل تلگرام (file_id) درست نیست.");
    const body = text ? this.app.t("dm.text", { text }) : "";
    const row = { kind, text, file_id: fileId || null, file_name: o.file ? String(o.file.name || "").slice(0, 120) : null, status: "sent", error: null, tg: null };
    try {
      let r;
      if (kind === "text") r = await this.app.tg.call("sendMessage", { chat_id: u.id, text: body, disable_web_page_preview: true });
      else {
        const params = { chat_id: u.id };
        if (body) params.caption = body.slice(0, CAPTION_LEN);
        if (fileId) r = await this.app.tg.call(kind === "photo" ? "sendPhoto" : "sendDocument", Object.assign(params, { [kind]: fileId }));
        else r = await this.app.tg.upload(kind === "photo" ? "sendPhoto" : "sendDocument", params, { [kind]: { buffer: o.file.buffer, name: o.file.name || (kind === "photo" ? "photo.jpg" : "file.bin"), type: o.file.type } });
        const got = r && (r.photo ? r.photo[r.photo.length - 1] : r.document);
        if (got && got.file_id) row.file_id = got.file_id;
      }
      row.tg = r && r.message_id ? r.message_id : null;
    } catch (e) { row.status = "failed"; row.error = String(e && e.message || e).slice(0, 300); }
    const id = Number(this.s.run("INSERT INTO admin_messages(user_id,actor,kind,text,file_id,file_name,status,error,tg_message_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
      u.id, actor(who), kind, text, row.file_id, row.file_name, row.status, row.error, row.tg, nowS()).lastInsertRowid);
    this.audit.log(who, "user.message", String(u.id), undefined, { id, kind, text: text.slice(0, 300), status: row.status, error: row.error || undefined });
    return this.s.get("SELECT * FROM admin_messages WHERE id=?", id);
  }
  messages(uid, limit = 20) { return this.s.all("SELECT * FROM admin_messages WHERE user_id=? ORDER BY id DESC LIMIT ?", Number(uid), limit); }

  /* ---------- search ----------
     f: {q, tag, plan (an active subscription's plan id, or "none"), status (active | banned | blocked | admin), seen (active
     in the last N days), idle (not seen for N days), cmin, cmax (credits), wmin, wmax (toman wallet), lang (the Telegram
     language, e.g. fa or en; «none» = unknown), sort} → {where, args} */
  filter(f = {}) {
    const w = [], a = [], t = nowS(), int = (v) => { const s = digits(v); if (s === "" || !/^-?\d+$/.test(s)) return null; return Number(s); };
    const q = String(f.q || "").trim();
    if (q) { const d = q.replace(/[۰-۹]/g, (x) => "۰۱۲۳۴۵۶۷۸۹".indexOf(x)).replace(/^@/, ""); w.push("(lower(u.username) LIKE lower(?) OR lower(u.first_name) LIKE lower(?) OR CAST(u.id AS TEXT) LIKE ?)"); a.push("%" + d + "%", "%" + d + "%", d + "%"); }
    if (f.tag) { w.push("EXISTS (SELECT 1 FROM user_tags g WHERE g.user_id=u.id AND g.tag=?)"); a.push(String(f.tag)); }
    if (f.plan === "none") { w.push("NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id=u.id AND s.status='active' AND s.starts_at<=? AND s.ends_at>?)"); a.push(t, t); }
    else if (f.plan) { w.push("EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id=u.id AND s.status='active' AND s.starts_at<=? AND s.ends_at>? AND s.plan_id=?)"); a.push(t, t, String(f.plan)); }
    const admins = (this.app.cfg.admins || []).map(Number).filter(Number.isSafeInteger);
    if (f.status === "banned") w.push("u.banned=1");
    else if (f.status === "blocked") w.push("u.blocked=1");
    else if (f.status === "active") w.push("u.banned=0 AND u.blocked=0");
    else if (f.status === "admin") w.push(admins.length ? "u.id IN (" + admins.join(",") + ")" : "0");
    const seen = int(f.seen), idle = int(f.idle);
    if (seen != null && seen > 0) { w.push("u.last_seen>?"); a.push(t - seen * 86400); }
    if (idle != null && idle > 0) { w.push("u.last_seen<=?"); a.push(t - idle * 86400); }
    const lang = String(f.lang || "").trim().toLowerCase();
    if (lang === "none") w.push("(u.lang IS NULL OR u.lang='')");
    else if (/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(lang)) { w.push("(lower(u.lang)=? OR lower(u.lang) LIKE ?)"); a.push(lang, lang + "-%"); }
    for (const [k, col, op] of [["cmin", "credits", ">="], ["cmax", "credits", "<="], ["wmin", "wallet", ">="], ["wmax", "wallet", "<="]]) {
      const n = int(f[k]);
      if (n != null) { w.push("u." + col + op + "?"); a.push(n); }
    }
    return { where: w.length ? " WHERE " + w.join(" AND ") : "", args: a };
  }
  search(f = {}, limit = 25, offset = 0) {
    const SORTS = { new: "u.created_at DESC", seen: "u.last_seen DESC", credits: "u.credits DESC", wallet: "u.wallet DESC", jobs: "jobs DESC" };
    const { where, args } = this.filter(f);
    const total = this.s.get("SELECT COUNT(*) AS n FROM users u" + where, ...args).n;
    const rows = this.s.all("SELECT u.*, (SELECT COUNT(*) FROM jobs WHERE user_id=u.id) AS jobs, (SELECT group_concat(tag, ', ') FROM user_tags WHERE user_id=u.id) AS tags FROM users u" + where +
      " ORDER BY " + (SORTS[f.sort] || SORTS.new) + ", u.id DESC LIMIT ? OFFSET ?", ...args, Math.max(1, Math.min(500, limit | 0 || 25)), Math.max(0, offset | 0));
    return { total, rows };
  }

  /* ---------- the whole profile (JSON for the panel's scripts and a later mini app) ---------- */
  profile(uid) {
    const u = this.need(uid), s = this.s, P = this.st.plans, W = this.st.wallet;
    const subs = P ? P.subs(u.id, 20) : [], active = P ? P.active(u.id) : [];
    return {
      id: u.id, username: u.username, firstName: u.first_name, joinedAt: u.created_at, joined: J.jday(u.created_at), lastSeen: u.last_seen,
      admin: this.app.isAdmin(u.id), banned: !!u.banned, banReason: u.ban_reason || null, bannedAt: u.banned_at || null, bannedBy: u.banned_by || null, blockedBot: !!u.blocked,
      lang: u.lang || null, approval: u.approval || null, rulesVersion: u.rules_ver || 0, activatedAt: u.activated_at || null,
      source: u.src || null, refBy: u.ref_by || null, invited: s.get("SELECT COUNT(*) AS n FROM users WHERE ref_by=?", u.id).n,
      credits: u.credits, wallet: u.wallet || 0, plan: active[0] ? { id: active[0].planId, title: active[0].title, endsAt: active[0].endsAt } : null,
      subscriptions: subs.map((x) => ({ id: x.id, plan: x.planId, title: x.title, startsAt: x.startsAt, endsAt: x.endsAt, status: x.status, source: x.source })),
      ledger: s.all("SELECT id, delta, reason, ref, created_at FROM ledger WHERE user_id=? ORDER BY id DESC LIMIT 30", u.id),
      walletTx: W ? W.history(u.id, 30).map((x) => ({ id: x.id, delta: x.delta, balance: x.balance, kind: x.kind, note: x.note, at: x.created_at })) : [],
      jobs: s.all("SELECT id, name, source, status, cost, refunded, created_at, finished_at FROM jobs WHERE user_id=? ORDER BY created_at DESC LIMIT 30", u.id),
      payments: s.all("SELECT id, stars, credits, status, created_at FROM payments WHERE user_id=? ORDER BY id DESC LIMIT 30", u.id),
      orders: s.all("SELECT id, code, plan_id, method, amount, status, created_at FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 30", u.id),
      tags: this.tags(u.id), notes: this.notes(u.id).map((n) => ({ id: n.id, text: n.text, actor: n.actor, at: n.created_at })),
      limits: this.limits(u.id), today: { jobs: this.jobsToday(u.id), running: this.running(u.id) },
      messages: this.messages(u.id).map((m) => ({ id: m.id, kind: m.kind, text: m.text, status: m.status, error: m.error, actor: m.actor, at: m.created_at })),
      tickets: s.all("SELECT id, subject, status, created_at, updated_at FROM tickets WHERE user_id=? ORDER BY id DESC LIMIT 20", u.id)
    };
  }
}

module.exports = { Users, parseTags, TAG_MAX, TAG_LEN };
