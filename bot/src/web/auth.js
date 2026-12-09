/* Web panel security: password hashes (scrypt, N=2^15 r=8 p=1, 16-byte salt, constant-time compare), one-time setup
   links (only the SHA-256 of the token is stored; 24 h; used once), sessions (random 32-byte id, only its hash stored;
   24 h idle, 7 days at most; a CSRF token per session), login rate limits (per IP and per username), and the Telegram
   Login Widget check (HMAC-SHA256 with SHA-256(bot token), fresh auth_date, no replay). */
"use strict";
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const scryptAsync = promisify(crypto.scrypt);

const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SETUP_TTL = 24 * 3600;
const IDLE = 24 * 3600, MAX_AGE = 7 * 24 * 3600;
function nowS() { return Math.floor(Date.now() / 1000); }
function sha(x) { return crypto.createHash("sha256").update(String(x)).digest("hex"); }
function rnd(n = 32) { return crypto.randomBytes(n).toString("base64url"); }
function eq(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pw).normalize("NFKC"), salt, 64, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), h.toString("base64")].join("$");
}
/* async: the hash runs in libuv's thread pool, so a burst of logins does not stall the bot */
async function verifyPassword(pw, stored) {
  const p = String(stored || "").split("$");
  if (p.length !== 6 || p[0] !== "scrypt") return false;
  const N = Number(p[1]), r = Number(p[2]), pp = Number(p[3]), salt = Buffer.from(p[4], "base64"), want = Buffer.from(p[5], "base64");
  if (!(N >= 1024 && N <= 1 << 20 && r > 0 && r <= 32 && pp > 0 && pp <= 16) || want.length !== 64) return false;
  const got = await scryptAsync(String(pw).normalize("NFKC"), salt, 64, { N, r, p: pp, maxmem: 256 * 1024 * 1024 });
  return crypto.timingSafeEqual(got, want);
}
/* the rules shown on the setup page */
function checkNewPassword(user, pw, pw2) {
  if (!/^[A-Za-z0-9_.@-]{3,32}$/.test(String(user || ""))) return "نام کاربری ۳ تا ۳۲ نویسهٔ انگلیسی، عدد یا ‎_ . @ -‎ باشد.";
  if (String(pw || "").length < 10) return "رمز دست‌کم ۱۰ نویسه باشد.";
  if (String(pw).length > 200) return "رمز خیلی بلند است.";
  if (pw !== pw2) return "دو رمز یکی نیستند.";
  if (String(pw).toLowerCase().includes(String(user).toLowerCase())) return "رمز نباید نام کاربری را در خود داشته باشد.";
  return "";
}

/* sliding-window counter: key → timestamps of failures */
class Limiter {
  constructor(max, windowSec) { this.max = max; this.win = windowSec * 1000; this.m = new Map(); }
  list(k) { const t = Date.now(), l = (this.m.get(k) || []).filter((x) => t - x < this.win); if (l.length) this.m.set(k, l); else this.m.delete(k); return l; }
  blocked(k) { const l = this.list(k); return l.length >= this.max ? Math.ceil((this.win - (Date.now() - l[0])) / 1000) : 0; }
  hit(k) { const l = this.list(k); l.push(Date.now()); this.m.set(k, l); }
  clear(k) { this.m.delete(k); }
  unhit(k) { const l = this.list(k); l.pop(); if (l.length) this.m.set(k, l); else this.m.delete(k); }
}

class WebAuth {
  constructor(store, opt = {}) {
    this.s = store;
    this.ipLimit = new Limiter(opt.ipMax || 8, 15 * 60);
    this.userLimit = new Limiter(opt.userMax || 20, 15 * 60);
    this.tgSeen = new Map();
    /* phase 4C: idle and maximum session age from the settings (seconds), read on every check */
    this.idle = opt.idle || (() => IDLE);
    this.maxAge = opt.maxAge || (() => MAX_AGE);
  }
  hasUsers() { return !!this.s.get("SELECT 1 AS x FROM web_users LIMIT 1"); }
  /* ---------- setup link ---------- */
  newSetupToken(ttl = SETUP_TTL) {
    const t = rnd(32);
    this.s.kvSet("web:setup", { hash: sha(t), exp: nowS() + ttl, at: nowS() });
    return t;
  }
  setupValid(t) {
    const r = this.s.kvGet("web:setup", null);
    return !!(r && t && /^[A-Za-z0-9_-]{20,100}$/.test(t) && r.exp > nowS() && eq(sha(t), r.hash));
  }
  /* the owner's account from the setup page; a setup link made later (zbot admin-link) replaces every account and session */
  completeSetup(t, user, pw) {
    if (!this.setupValid(t)) throw new Error("این لینک راه‌اندازی معتبر نیست یا منقضی شده است.");
    const bad = checkNewPassword(user, pw, pw); if (bad) throw new Error(bad);
    const h = hashPassword(pw);
    this.s.tx(() => {
      this.s.run("DELETE FROM web_sessions");
      this.s.run("DELETE FROM web_users");
      this.s.run("INSERT INTO web_users(username,pass_hash,created_at,pass_changed_at) VALUES(?,?,?,?)", user, h, nowS(), nowS());
      this.s.kvSet("web:setup", null);
    });
    return this.s.get("SELECT * FROM web_users WHERE username=?", user);
  }
  /* ---------- login ---------- */
  /* → {user} | {error, wait}; failures counted per IP and per username, a success clears the IP's */
  async login(user, pw, ip) {
    const u = String(user || "").trim().toLowerCase();
    const w = Math.max(this.ipLimit.blocked(ip), this.userLimit.blocked(u));
    if (w) return { error: "تلاش‌های ناموفق زیاد بود؛ " + Math.ceil(w / 60) + " دقیقهٔ دیگر دوباره امتحان کنید.", wait: w };
    const row = this.s.get("SELECT * FROM web_users WHERE username=?", u);
    /* counted before the (async) check, so parallel tries cannot slip past the limit; a success takes it back */
    this.ipLimit.hit(ip); this.userLimit.hit(u);
    /* the same scrypt work whether the user exists or not */
    const ok = await verifyPassword(String(pw || ""), row ? row.pass_hash : DUMMY);
    if (!row || !ok) return { error: "نام کاربری یا رمز درست نیست." };
    this.ipLimit.clear(ip); this.userLimit.unhit(u);
    this.s.run("UPDATE web_users SET last_login=? WHERE id=?", nowS(), row.id);
    return { user: row };
  }
  async changePassword(uid, oldPw, pw, pw2) {
    const row = this.s.get("SELECT * FROM web_users WHERE id=?", uid);
    if (!row || !(await verifyPassword(oldPw, row.pass_hash))) throw new Error("رمز فعلی درست نیست.");
    const bad = checkNewPassword(row.username, pw, pw2); if (bad) throw new Error(bad);
    this.s.tx(() => {
      this.s.run("UPDATE web_users SET pass_hash=?, pass_changed_at=? WHERE id=?", hashPassword(pw), nowS(), uid);
      this.s.run("DELETE FROM web_sessions");
    });
  }
  /* ---------- sessions ---------- */
  createSession({ userId = null, tgId = null, ip = "", ua = "", method = null }) {
    const id = rnd(32), csrf = rnd(24), t = nowS();
    this.s.run("INSERT INTO web_sessions(id_hash,user_id,tg_id,csrf,created_at,seen_at,expires_at,ip,ua,method) VALUES(?,?,?,?,?,?,?,?,?,?)", sha(id), userId, tgId, csrf, t, t, t + this.maxAge(), String(ip).slice(0, 64), String(ua).slice(0, 200), method);
    return { id, csrf };
  }
  session(id) {
    if (!id || !/^[A-Za-z0-9_-]{20,100}$/.test(id)) return null;
    const r = this.s.get("SELECT * FROM web_sessions WHERE id_hash=?", sha(id)), t = nowS();
    if (!r) return null;
    if (r.expires_at < t || r.created_at + this.maxAge() < t || r.seen_at + this.idle() < t) { this.s.run("DELETE FROM web_sessions WHERE id_hash=?", r.id_hash); return null; }
    if (t - r.seen_at > 60) this.s.run("UPDATE web_sessions SET seen_at=? WHERE id_hash=?", t, r.id_hash);
    r.user = r.user_id ? this.s.get("SELECT id, username FROM web_users WHERE id=?", r.user_id) : null;
    if (r.user_id && !r.user) return null;
    return r;
  }
  destroy(id) { if (id) this.s.run("DELETE FROM web_sessions WHERE id_hash=?", sha(id)); }
  destroyAll() { this.s.run("DELETE FROM web_sessions"); }
  /* every session of one principal: the password account (userId) or an admin (tgId) */
  destroyFor({ userId, tgId }) { if (userId) this.s.run("DELETE FROM web_sessions WHERE user_id=?", userId); else if (tgId) this.s.run("DELETE FROM web_sessions WHERE tg_id=? AND user_id IS NULL", tgId); }
  sweep() { const t = nowS(); this.s.run("DELETE FROM web_sessions WHERE expires_at<? OR seen_at<? OR created_at<?", t, t - this.idle(), t - this.maxAge()); }
  /* ---------- Telegram Login Widget ---------- */
  /* q: the widget's query (id, first_name, …, auth_date, hash) → telegram id, or "" */
  checkTelegram(q, token, maxAge = 600) {
    if (!token || !q || !/^[0-9a-f]{64}$/.test(String(q.hash || ""))) return "";
    const data = Object.keys(q).filter((k) => k !== "hash" && q[k] != null).sort().map((k) => k + "=" + q[k]).join("\n");
    const secret = crypto.createHash("sha256").update(token).digest();
    const want = crypto.createHmac("sha256", secret).update(data).digest("hex");
    if (!eq(want, q.hash)) return "";
    const age = nowS() - Number(q.auth_date);
    if (!(age >= -60 && age <= maxAge)) return "";
    for (const [h, t] of this.tgSeen) if (t < Date.now() - maxAge * 2000) this.tgSeen.delete(h);
    if (this.tgSeen.has(q.hash)) return "";
    this.tgSeen.set(q.hash, Date.now());
    return /^\d+$/.test(String(q.id)) ? String(q.id) : "";
  }
}
const DUMMY = hashPassword(rnd(16));

module.exports = { WebAuth, Limiter, hashPassword, verifyPassword, checkNewPassword, sha, rnd, eq, SETUP_TTL };
