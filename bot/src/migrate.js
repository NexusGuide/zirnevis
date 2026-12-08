/* Versioned database migrations. db.js creates the first-release tables (CREATE TABLE IF NOT EXISTS) and then runs the
   ordered list below; `schema_version` records each applied version, so every migration runs once per database.
   Before any pending migration runs on an existing database, a copy is made with VACUUM INTO
   DATA_DIR/backups/bot-pre-v<N>-<time>.db (only the last 5 of those are kept).

   Rules for a new migration: append it with the next number, never edit or reorder an applied one, keep it idempotent
   (it may meet a database that already has its change, e.g. from the old ad-hoc ALTERs), and add a test in
   tests/bot-migrate.test.js. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { sealSettings, sealFile } = require("./secrets");

const KEEP_BACKUPS = 5;
const PRE_RE = /^bot-pre-v\d+-[\w-]+\.db$/;

function hasColumn(db, table, col) { return db.prepare("PRAGMA table_info(" + table + ")").all().some((r) => r.name === col); }
function addColumn(db, table, col, def) { if (!hasColumn(db, table, col)) db.exec("ALTER TABLE " + table + " ADD COLUMN " + col + " " + def); }

/* { v, name, up(db, ctx) } — ctx: { vault, dataDir, log } */
const MIGRATIONS = [
  { v: 1, name: "jobs: result_src, secs, result_src_file_id (the ad-hoc ALTERs of db.js before versioning)",
    up(db) {
      addColumn(db, "jobs", "result_src", "TEXT");
      addColumn(db, "jobs", "secs", "REAL NOT NULL DEFAULT 0");
      addColumn(db, "jobs", "result_src_file_id", "TEXT");
    } },
  { v: 2, name: "encrypt provider API keys at rest (settings providers, stt_custom)",
    up(db, ctx) { sealSettings(db, ctx.vault); },
    /* after commit: older backups on disk (and the copy made just before this migration) must not keep plaintext keys */
    after(ctx) {
      if (!ctx.dataDir) return;
      const dir = path.join(ctx.dataDir, "backups");
      let files = [];
      try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".db")); } catch { return; }
      for (const f of files) { try { sealFile(path.join(dir, f), ctx.vault); } catch (e) { ctx.log("پشتیبان " + f + " رمزگذاری نشد: " + e.message); } }
    } },
  { v: 3, name: "support_messages: payment-support messages and admin replies",
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS support_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('in','out')),
        admin_id INTEGER, topic TEXT NOT NULL DEFAULT 'payment', text TEXT NOT NULL, tg_message_id INTEGER, created_at INTEGER NOT NULL, read_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS support_user ON support_messages(user_id, created_at);`);
    } }
];

function current(db) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)");
  const r = db.prepare("SELECT MAX(version) AS v FROM schema_version").get();
  return (r && r.v) || 0;
}
function latest(list = MIGRATIONS) { return list.reduce((a, m) => Math.max(a, m.v), 0); }

/* a consistent copy before migrating; keeps the newest KEEP_BACKUPS pre-migration copies */
function backup(db, dataDir, target) {
  const dir = path.join(dataDir, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const name = "bot-pre-v" + target + "-" + new Date().toISOString().replace(/[:T.]/g, "-").replace(/Z$/, "") + ".db", out = path.join(dir, name);
  if (fs.existsSync(out)) fs.unlinkSync(out);
  db.prepare("VACUUM INTO ?").run(out);
  try { fs.chmodSync(out, 0o600); } catch { /* best effort */ }
  const old = fs.readdirSync(dir).filter((f) => PRE_RE.test(f)).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t || (a.f < b.f ? 1 : -1));
  for (const x of old.slice(KEEP_BACKUPS)) { try { fs.unlinkSync(path.join(dir, x.f)); } catch { /* gone */ } }
  return out;
}

/* db: DatabaseSync · o: { dataDir (null for :memory:), fresh (no tables before this run → no backup), vault, log, list }
   → { from, to, applied: [v…], backup: path | null } */
function migrate(db, o = {}) {
  const list = (o.list || MIGRATIONS).slice().sort((a, b) => a.v - b.v), log = o.log || (() => {});
  const from = current(db), pending = list.filter((m) => m.v > from);
  const out = { from, to: from, applied: [], backup: null };
  if (!pending.length) return out;
  if (o.dataDir && !o.fresh) {
    out.backup = backup(db, o.dataDir, pending[pending.length - 1].v);
    log("پشتیبان پیش از به‌روزرسانی پایگاه داده: " + out.backup);
  }
  const ctx = { vault: o.vault, dataDir: o.dataDir || null, log };
  for (const m of pending) {
    db.exec("BEGIN IMMEDIATE");
    try {
      m.up(db, ctx);
      db.prepare("INSERT INTO schema_version(version,name,applied_at) VALUES(?,?,?)").run(m.v, m.name, Math.floor(Date.now() / 1000));
      db.exec("COMMIT");
    } catch (e) {
      try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
      e.message = "migration " + m.v + " (" + m.name + ") failed: " + e.message + (out.backup ? " — backup: " + out.backup : "");
      throw e;
    }
    if (m.after) m.after(ctx);
    out.applied.push(m.v); out.to = m.v;
  }
  if (from || !o.fresh) log("پایگاه داده از نسخهٔ " + from + " به " + out.to + " رسید.");
  return out;
}

module.exports = { migrate, MIGRATIONS, current, latest, backup, KEEP_BACKUPS, PRE_RE };
