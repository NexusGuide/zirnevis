/* The admin audit log (table admin_audit, migration 4): one row for every change an admin makes from the web panel or
   the Telegram admin menu — settings, providers, provider keys, the model catalog, the bot token and admins.
   A row: who (actor: "web:<username>", "web-tg:<telegram id>" for a panel login through Telegram, "tg:<telegram id>" for
   the Telegram menu, "system"), what (action, e.g. "setting.set", "key.add"), on what (target), the value before and
   after as JSON with every secret masked (…last4), when, and the client IP for the panel.
   Nothing here ever stores a secret: mask() runs on both values before they are written. */
"use strict";

const SECRET_NAME = /(^|_|-)(key|keys|secret|token|password|pass|authorization|auth|cookie|api[-_]?key|x-api-key|x-goog-api-key)$/i;
/* a value that looks like an API key or token: long, no spaces, mostly letters/digits */
function looksSecret(v) {
  const s = String(v || "");
  return /^enc:v1:/.test(s) || /^(sk|gsk|pk|rk|xai|AIza|ghp|gho|hf|zfk|or)[-_A-Za-z0-9]{12,}$/.test(s) || (/^[A-Za-z0-9_\-.=+/]{32,}$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s));
}
function maskOne(v) {
  const s = String(v == null ? "" : v);
  if (!s) return s;
  if (/^enc:v1:/.test(s)) return "…(رمزگذاری‌شده)";
  if (/^…[^\s,]{1,8}$/.test(s)) return s; // already masked
  const keys = s.split(/[\s,]+/).filter(Boolean);
  return keys.map((k) => "…" + k.slice(k.length > 8 ? -4 : -2)).join(",");
}
/* a deep copy with every secret field (by name) and every secret-looking string masked */
function mask(v, name) {
  if (v == null) return v;
  if (Array.isArray(v)) return v.map((x) => mask(x, name));
  if (typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = mask(x, k); return o; }
  if (typeof v === "string" && ((name && SECRET_NAME.test(name)) || looksSecret(v))) return maskOne(v);
  return v;
}
function json(v) { if (v === undefined) return null; try { return JSON.stringify(mask(v)); } catch { return null; } }

/* who → the actor string. who: {actor} | {web: {username}} | {tgId} | a string */
function actorOf(who) {
  if (!who) return "system";
  if (typeof who === "string") return who.slice(0, 80);
  if (who.actor) return String(who.actor).slice(0, 80);
  return "system";
}
/* the panel session → who */
function fromSession(sess, ip) {
  if (!sess) return { actor: "system", ip: ip || null };
  return { actor: sess.user ? "web:" + sess.user.username : "web-tg:" + sess.tg_id, ip: ip || null };
}
function fromTg(uid) { return { actor: "tg:" + uid, ip: null }; }

class Audit {
  constructor(store) { this.store = store; }
  /* write one entry; never throws (an audit failure must not undo the change, it is logged) */
  log(who, action, target, before, after) {
    try {
      const w = typeof who === "object" && who ? who : {};
      if (before !== undefined && after !== undefined && JSON.stringify(before) === JSON.stringify(after)) return 0;
      const r = this.store.run("INSERT INTO admin_audit(at,actor,action,target,before,after,ip) VALUES(?,?,?,?,?,?,?)",
        Date.now(), actorOf(who), String(action).slice(0, 60), target == null ? null : String(target).slice(0, 200), json(before), json(after), w.ip ? String(w.ip).slice(0, 64) : null);
      return Number(r.lastInsertRowid);
    } catch (e) { try { console.warn("audit:", e.message); } catch { /* ignore */ } return 0; }
  }
  /* f: {actor, action (prefix), target (substring), q (any text), since (ms), before (id, for paging)} → rows, newest first */
  list(f = {}, limit = 50) {
    const w = [], a = [];
    if (f.actor) { w.push("actor LIKE ?"); a.push(String(f.actor) + "%"); }
    if (f.action) { w.push("action LIKE ?"); a.push(String(f.action) + "%"); }
    if (f.target) { w.push("target LIKE ?"); a.push("%" + String(f.target) + "%"); }
    if (f.q) { w.push("(action LIKE ? OR target LIKE ? OR before LIKE ? OR after LIKE ?)"); const q = "%" + String(f.q) + "%"; a.push(q, q, q, q); }
    if (f.since) { w.push("at>=?"); a.push(Number(f.since)); }
    if (f.beforeId) { w.push("id<?"); a.push(Number(f.beforeId)); }
    a.push(Math.max(1, Math.min(500, limit | 0 || 50)));
    return this.store.all("SELECT * FROM admin_audit" + (w.length ? " WHERE " + w.join(" AND ") : "") + " ORDER BY id DESC LIMIT ?", ...a);
  }
  count(f = {}) { return this.list(f, 500).length; }
  actions() { return this.store.all("SELECT action, COUNT(*) AS n FROM admin_audit GROUP BY action ORDER BY action").map((r) => r.action); }
}

module.exports = { Audit, mask, maskOne, looksSecret, actorOf, fromSession, fromTg };
