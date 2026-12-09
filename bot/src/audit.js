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
/* the panel session → who (phase 4C: the admin's Telegram id, where from — panel forms or the panel's JSON api — and
   the browser; sess.adminId / sess.reqUa / sess.src are set by the panel for each request; the password account is the
   owner's, owner: true) */
function fromSession(sess, ip) {
  if (!sess) return { actor: "system", ip: ip || null };
  const adminId = sess.adminId != null ? sess.adminId : sess.tg_id || null;
  return { actor: sess.user ? "web:" + sess.user.username : "web-tg:" + sess.tg_id, ip: ip || null, adminId: adminId || null, source: sess.src || "panel", ua: sess.reqUa || sess.ua || null, owner: !!sess.user || !!sess.owner };
}
function fromTg(uid) { return { actor: "tg:" + uid, ip: null, adminId: Number(uid) || null, source: "bot" }; }
function idOf(actor) { const m = /^(?:tg|web-tg):(\d{1,15})$/.exec(String(actor || "")); return m ? Number(m[1]) : null; }
function sourceOf(who, actor) {
  if (who && typeof who === "object" && who.source) return String(who.source).slice(0, 12);
  return /^tg:/.test(actor) ? "bot" : /^web/.test(actor) ? "panel" : /^api:/.test(actor) ? "api" : "system";
}
/* the keys whose value changed between before and after (top level; a whole value when either is not an object) */
function diff(before, after) {
  const b = parse(before), a = parse(after);
  if (!b || !a || typeof b !== "object" || typeof a !== "object" || Array.isArray(b) || Array.isArray(a)) return JSON.stringify(b) === JSON.stringify(a) ? [] : [{ key: "", before: b, after: a }];
  const out = [];
  for (const k of [...new Set(Object.keys(b).concat(Object.keys(a)))]) if (JSON.stringify(b[k]) !== JSON.stringify(a[k])) out.push({ key: k, before: b[k], after: a[k] });
  return out;
}
function parse(v) { if (v == null) return null; if (typeof v !== "string") return v; try { return JSON.parse(v); } catch { return v; } }
function csvCell(v) { const t = v == null ? "" : String(v); return /[",\n\r]/.test(t) || /^[=+\-@]/.test(t) ? '"' + (/^[=+\-@]/.test(t) ? "'" : "") + t.replace(/"/g, '""') + '"' : t; }

class Audit {
  constructor(store) { this.store = store; }
  /* write one entry; never throws (an audit failure must not undo the change, it is logged) */
  log(who, action, target, before, after) {
    try {
      const w = typeof who === "object" && who ? who : {};
      if (before !== undefined && after !== undefined && JSON.stringify(before) === JSON.stringify(after)) return 0;
      const actor = actorOf(who), adminId = w.adminId != null ? Number(w.adminId) || null : idOf(actor);
      const r = this.store.run("INSERT INTO admin_audit(at,actor,action,target,before,after,ip,admin_id,source,ua) VALUES(?,?,?,?,?,?,?,?,?,?)",
        Date.now(), actor, String(action).slice(0, 60), target == null ? null : String(target).slice(0, 200), json(before), json(after), w.ip ? String(w.ip).slice(0, 64) : null,
        adminId, sourceOf(who, actor), w.ua ? String(w.ua).slice(0, 200) : null);
      return Number(r.lastInsertRowid);
    } catch (e) { try { console.warn("audit:", e.message); } catch { /* ignore */ } return 0; }
  }
  /* f: {actor, admin (Telegram id), source, action (prefix), target (substring), q (any text), since / until (ms),
     beforeId (id, for paging)} → rows, newest first */
  where(f = {}) {
    const w = [], a = [];
    if (f.admin) { w.push("admin_id=?"); a.push(Number(f.admin)); }
    if (f.source) { w.push("source=?"); a.push(String(f.source)); }
    if (f.until) { w.push("at<?"); a.push(Number(f.until)); }
    if (f.actor) { w.push("actor LIKE ?"); a.push(String(f.actor) + "%"); }
    if (f.action) { w.push("action LIKE ?"); a.push(String(f.action) + "%"); }
    if (f.target) { w.push("target LIKE ?"); a.push("%" + String(f.target) + "%"); }
    if (f.q) { w.push("(action LIKE ? OR target LIKE ? OR before LIKE ? OR after LIKE ?)"); const q = "%" + String(f.q) + "%"; a.push(q, q, q, q); }
    if (f.since) { w.push("at>=?"); a.push(Number(f.since)); }
    if (f.beforeId) { w.push("id<?"); a.push(Number(f.beforeId)); }
    return { sql: w.length ? " WHERE " + w.join(" AND ") : "", args: a };
  }
  list(f = {}, limit = 50) {
    const q = this.where(f);
    return this.store.all("SELECT * FROM admin_audit" + q.sql + " ORDER BY id DESC LIMIT ?", ...q.args, Math.max(1, Math.min(5000, limit | 0 || 50)));
  }
  count(f = {}) { const q = this.where(f); return this.store.get("SELECT COUNT(*) AS n FROM admin_audit" + q.sql, ...q.args).n; }
  /* CSV (UTF-8 with BOM for Excel) of the filtered entries, newest first; time as Jalali (fmt) and ISO */
  csv(f = {}, fmtTime, limit = 50000) {
    const head = ["id", "time", "time_iso", "admin_id", "actor", "source", "action", "target", "changed", "before", "after", "ip", "user_agent"];
    const rows = [head.join(",")];
    for (const r of this.list(f, limit)) {
      rows.push([r.id, fmtTime ? fmtTime(r.at) : "", new Date(r.at).toISOString(), r.admin_id, r.actor, r.source, r.action, r.target, diff(r.before, r.after).map((d) => d.key || "*").join(" "), r.before, r.after, r.ip, r.ua].map(csvCell).join(","));
    }
    return "\ufeff" + rows.join("\r\n") + "\r\n";
  }
  /* retention: entries older than `days` go (the floor in admin_audit_purge is what lets the append-only trigger allow it) */
  purge(days, who) {
    const d = Number(days) || 0;
    if (d <= 0) return 0;
    const floor = Date.now() - d * 86400 * 1000;
    const n = this.store.get("SELECT COUNT(*) AS n FROM admin_audit WHERE at<?", floor).n;
    if (!n) return 0;
    this.store.tx(() => {
      this.store.run("INSERT INTO admin_audit_purge(before_ms,at,actor) VALUES(?,?,?)", floor, Math.floor(Date.now() / 1000), actorOf(who));
      this.store.run("DELETE FROM admin_audit WHERE at<?", floor);
    });
    this.log(who || "system", "audit.purge", null, undefined, { days: d, removed: n });
    return n;
  }
  admins() { return this.store.all("SELECT admin_id, MAX(actor) AS actor, COUNT(*) AS n FROM admin_audit WHERE admin_id IS NOT NULL GROUP BY admin_id ORDER BY n DESC LIMIT 100"); }
  actions() { return this.store.all("SELECT action, COUNT(*) AS n FROM admin_audit GROUP BY action ORDER BY action").map((r) => r.action); }
}

module.exports = { Audit, mask, maskOne, looksSecret, actorOf, fromSession, fromTg, diff, csvCell, idOf };
