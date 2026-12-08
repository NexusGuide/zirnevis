/* SQLite store of the bot (node:sqlite, no native module to build). One file: DATA_DIR/bot.db.
   Settings live in the `settings` table (JSON values) so the admin panel changes prices, packages, models and provider
   keys without a restart; defaults come from settings.js. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { migrate } = require("./migrate");
const { Vault, keyring } = require("./secrets");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT, first_name TEXT, credits INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, banned INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0,
  ref_by INTEGER, ref_paid INTEGER NOT NULL DEFAULT 0, prefs TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL, ref TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, charge_id TEXT NOT NULL UNIQUE, provider_charge_id TEXT,
  stars INTEGER NOT NULL, credits INTEGER NOT NULL, package_id TEXT, status TEXT NOT NULL DEFAULT 'paid', created_at INTEGER NOT NULL, refunded_at INTEGER
);
CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, chat_id INTEGER NOT NULL, msg_id INTEGER, opts TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open', cost INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER NOT NULL, user_id INTEGER NOT NULL, name TEXT NOT NULL, cues TEXT NOT NULL,
  lines INTEGER NOT NULL, chars INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, batch_id INTEGER, source TEXT NOT NULL DEFAULT 'bot', key_id INTEGER, name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued', lines INTEGER NOT NULL DEFAULT 0, chars INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0,
  translated INTEGER NOT NULL DEFAULT 0, cost INTEGER NOT NULL DEFAULT 0, refunded INTEGER NOT NULL DEFAULT 0, model TEXT, provider TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, usd REAL NOT NULL DEFAULT 0, error TEXT, opts TEXT NOT NULL DEFAULT '{}',
  result TEXT, result_file_id TEXT, created_at INTEGER NOT NULL, finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS jobs_user ON jobs(user_id, created_at);
CREATE TABLE IF NOT EXISTS series (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT NOT NULL, glossary TEXT NOT NULL DEFAULT '', chars TEXT NOT NULL DEFAULT '[]',
  pairs TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL DEFAULT '', owner_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL, last_used INTEGER, revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY, key_id INTEGER NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT, kind TEXT NOT NULL, caption TEXT,
  channel TEXT NOT NULL, offset INTEGER NOT NULL DEFAULT 0, path TEXT NOT NULL, thumb TEXT, status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, result TEXT
);
CREATE TABLE IF NOT EXISTS files (
  chat_id TEXT NOT NULL, msg_id INTEGER NOT NULL, name TEXT, kind TEXT, size INTEGER, key_id INTEGER, created_at INTEGER NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0, last_hit INTEGER, PRIMARY KEY (chat_id, msg_id)
);
CREATE TABLE IF NOT EXISTS hit_days (day TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS link_users (user_id INTEGER PRIMARY KEY, first_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS revoked (sig TEXT PRIMARY KEY, at INTEGER NOT NULL, by INTEGER);
CREATE TABLE IF NOT EXISTS deletes (id INTEGER PRIMARY KEY AUTOINCREMENT, due INTEGER NOT NULL, chat_id INTEGER NOT NULL, mids TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, chat_id INTEGER NOT NULL, msg_id INTEGER, file_id TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL, kind TEXT, duration REAL NOT NULL DEFAULT 0, path TEXT, opts TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open', cost INTEGER NOT NULL DEFAULT 0, job_id TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS web_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE, pass_hash TEXT NOT NULL, created_at INTEGER NOT NULL,
  pass_changed_at INTEGER NOT NULL, last_login INTEGER
);
CREATE TABLE IF NOT EXISTS web_sessions (
  id_hash TEXT PRIMARY KEY, user_id INTEGER, tg_id INTEGER, csrf TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, ip TEXT, ua TEXT
);
`;
function now() { return Math.floor(Date.now() / 1000); }

class Store {
  /* o: { env (for ZBOT_MASTER_KEY), log, migrations (tests) } — the tables of the first release, then the versioned
     migrations of migrate.js (with a backup before any that is pending on an existing file) */
  constructor(file, o = {}) {
    const mem = file === ":memory:", dataDir = mem ? null : path.dirname(file), log = o.log || ((m) => console.warn(m));
    if (!mem) fs.mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(file);
    /* secure_delete: a replaced value (a plaintext key encrypted by migration 2) is zeroed, not left in a free page */
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;");
    const fresh = !this.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n;
    this.vault = new Vault(keyring({ dataDir, env: o.env || process.env, log }), log);
    this.db.exec(SCHEMA);
    this.migration = migrate(this.db, { dataDir, fresh, vault: this.vault, log, list: o.migrations });
    this.st = new Map();
  }
  q(sql) { let s = this.st.get(sql); if (!s) { s = this.db.prepare(sql); this.st.set(sql, s); } return s; }
  get(sql, ...a) { return this.q(sql).get(...a); }
  all(sql, ...a) { return this.q(sql).all(...a); }
  run(sql, ...a) { return this.q(sql).run(...a); }
  /* one transaction; a tx() inside another joins it (a throw rolls the whole outer one back) */
  tx(fn) {
    if (this.depth) { this.depth++; try { return fn(); } finally { this.depth--; } }
    this.db.exec("BEGIN IMMEDIATE");
    this.depth = 1;
    try { const r = fn(); this.db.exec("COMMIT"); return r; }
    catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* already rolled back */ } throw e; }
    finally { this.depth = 0; }
  }
  close() { try { this.db.close(); } catch { /* closed */ } }

  /* ---------- key/value ---------- */
  kvGet(k, d) { const r = this.get("SELECT value FROM kv WHERE key=?", k); return r ? JSON.parse(r.value) : d; }
  kvSet(k, v) { this.run("INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", k, JSON.stringify(v)); }
  settingGet(k) { const r = this.get("SELECT value FROM settings WHERE key=?", k); return r ? JSON.parse(r.value) : undefined; }
  settingSet(k, v) {
    if (v === undefined) this.run("DELETE FROM settings WHERE key=?", k);
    else this.run("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", k, JSON.stringify(v));
  }

  /* ---------- users ---------- */
  user(id) { return this.get("SELECT * FROM users WHERE id=?", id); }
  /* first sight of a user → {user, isNew} */
  touchUser(from) {
    const t = now(), ex = this.user(from.id);
    if (ex) {
      this.run("UPDATE users SET username=?, first_name=?, last_seen=?, blocked=0 WHERE id=?", from.username || null, from.first_name || null, t, from.id);
      return { user: this.user(from.id), isNew: false };
    }
    this.run("INSERT INTO users(id,username,first_name,credits,created_at,last_seen) VALUES(?,?,?,0,?,?)", from.id, from.username || null, from.first_name || null, t, t);
    return { user: this.user(from.id), isNew: true };
  }
  prefs(uid) { const u = this.user(uid); try { return JSON.parse((u && u.prefs) || "{}"); } catch { return {}; } }
  setPrefs(uid, p) { this.run("UPDATE users SET prefs=? WHERE id=?", JSON.stringify(p || {}), uid); }
  /* credits move only through here: one ledger row per change; allowNegative for refunds of spent credits */
  addCredits(uid, delta, reason, ref, allowNegative) {
    delta = Math.round(delta);
    return this.tx(() => {
      const u = this.get("SELECT credits FROM users WHERE id=?", uid);
      if (!u) throw new Error("no such user " + uid);
      if (delta < 0 && !allowNegative && u.credits + delta < 0) { const e = new Error("insufficient credits"); e.code = "NO_CREDIT"; e.balance = u.credits; throw e; }
      this.run("UPDATE users SET credits=credits+? WHERE id=?", delta, uid);
      this.run("INSERT INTO ledger(user_id,delta,reason,ref,created_at) VALUES(?,?,?,?,?)", uid, delta, reason, ref == null ? null : String(ref), now());
      return u.credits + delta;
    });
  }

  /* ---------- support (payment support today; a panel inbox reads these) ---------- */
  /* direction "in" = from the user, "out" = an admin's reply · o: { adminId, topic, tgMessageId } */
  supportAdd(userId, direction, text, o = {}) {
    const r = this.run("INSERT INTO support_messages(user_id,direction,admin_id,topic,text,tg_message_id,created_at) VALUES(?,?,?,?,?,?,?)",
      userId, direction, o.adminId == null ? null : o.adminId, o.topic || "payment", String(text || "").slice(0, 4000), o.tgMessageId == null ? null : o.tgMessageId, now());
    return Number(r.lastInsertRowid);
  }
  supportThread(userId, limit = 50) { return this.all("SELECT * FROM support_messages WHERE user_id=? ORDER BY id DESC LIMIT ?", userId, limit).reverse(); }
}

module.exports = { Store, now, SCHEMA };
