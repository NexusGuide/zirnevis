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
const crypto = require("node:crypto");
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
    } },
  { v: 4, name: "phase 1: admin_audit, providers, provider_keys (one row per key), key_usage, catalog; settings providers / stt_custom / models / stt_chain moved into them",
    up(db, ctx) { phase1Tables(db); phase1Import(db, ctx.vault); } }
];

/* ---------- migration 4 (kept here, frozen: later changes go in a new migration) ---------- */
function phase1Tables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS admin_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT,
    before TEXT, after TEXT, ip TEXT
  );
  CREATE INDEX IF NOT EXISTS admin_audit_at ON admin_audit(at);
  CREATE INDEX IF NOT EXISTS admin_audit_action ON admin_audit(action, at);
  CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'openai' CHECK (type IN ('openai','gemini')),
    builtin INTEGER NOT NULL DEFAULT 0, base TEXT NOT NULL DEFAULT '', headers TEXT NOT NULL DEFAULT '{}', timeout_sec INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '', strategy TEXT NOT NULL DEFAULT 'fill' CHECK (strategy IN ('rr','weighted','fill')),
    sort INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS provider_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT, provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE, label TEXT NOT NULL DEFAULT '',
    secret TEXT NOT NULL, last4 TEXT NOT NULL DEFAULT '', fp TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'panel',
    priority INTEGER NOT NULL DEFAULT 0, weight INTEGER NOT NULL DEFAULT 1, models TEXT NOT NULL DEFAULT '[]',
    daily_req_cap INTEGER NOT NULL DEFAULT 0, daily_tok_cap INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL DEFAULT 'ok' CHECK (state IN ('ok','cooling','disabled')), cool_until INTEGER NOT NULL DEFAULT 0, disabled_reason TEXT,
    last_status INTEGER, last_error TEXT, last_error_at INTEGER, last_ok_at INTEGER,
    total_req INTEGER NOT NULL DEFAULT 0, total_err INTEGER NOT NULL DEFAULT 0, total_tok_in INTEGER NOT NULL DEFAULT 0, total_tok_out INTEGER NOT NULL DEFAULT 0,
    total_usd REAL NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS provider_keys_p ON provider_keys(provider_id, priority, id);
  CREATE TABLE IF NOT EXISTS key_usage (
    key_id INTEGER NOT NULL, provider_id TEXT NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL DEFAULT '',
    req INTEGER NOT NULL DEFAULT 0, err INTEGER NOT NULL DEFAULT 0, tok_in INTEGER NOT NULL DEFAULT 0, tok_out INTEGER NOT NULL DEFAULT 0,
    usd REAL NOT NULL DEFAULT 0, ms INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (key_id, day, model)
  );
  CREATE INDEX IF NOT EXISTS key_usage_day ON key_usage(day);
  CREATE TABLE IF NOT EXISTS catalog (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'translate' CHECK (role IN ('translate','stt','proofread','tts')),
    provider_id TEXT NOT NULL, model TEXT NOT NULL, mult REAL NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
    fallbacks TEXT NOT NULL DEFAULT '[]', visibility TEXT NOT NULL DEFAULT 'all' CHECK (visibility IN ('all','users','plans')),
    users TEXT NOT NULL DEFAULT '[]', plans TEXT NOT NULL DEFAULT '[]', sort INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );`);
}
const P1_BUILTIN = [["deepseek", "DeepSeek", "openai"], ["openai", "OpenAI", "openai"], ["gemini", "Gemini", "gemini"], ["groq", "Groq", "openai"], ["openrouter", "OpenRouter", "openai"]];
const P1_MODELS = [{ id: "eco", title: "اقتصادی", provider: "deepseek", model: "deepseek-flash", mult: 1 }, { id: "pro", title: "باکیفیت", provider: "deepseek", model: "deepseek-v4-pro", mult: 2 }];
const P1_CHAIN = [{ svc: "groq", model: "whisper-large-v3" }, { svc: "openai", model: "whisper-1" }];
function phase1Import(db, vault) {
  const t = Math.floor(Date.now() / 1000), get = (k) => { const r = db.prepare("SELECT value FROM settings WHERE key=?").get(k); if (!r) return undefined; try { return JSON.parse(r.value); } catch { return undefined; } };
  const open = (v) => (vault ? vault.decrypt(v) : String(v || ""));
  const seal = (v) => (vault ? vault.encrypt(v) : v);
  const split = (raw) => String(raw || "").replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00A0]/g, "").split(/[\s,،;]+/).map((x) => x.trim()).filter(Boolean);
  const addProv = db.prepare("INSERT OR IGNORE INTO providers(id,name,type,builtin,base,notes,sort,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)");
  const addKey = db.prepare("INSERT INTO provider_keys(provider_id,label,secret,last4,fp,source,priority,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)");
  const keys = (pid, raw) => split(open(raw)).forEach((k, i) => {
    const fp = crypto.createHash("sha256").update(k).digest("hex").slice(0, 16);
    if (db.prepare("SELECT 1 FROM provider_keys WHERE provider_id=? AND fp=?").get(pid, fp)) return;
    addKey.run(pid, "کلید " + (i + 1), seal(k), k.slice(k.length > 8 ? -4 : -2), fp, "legacy", i + 1, t, t);
  });
  const P = get("providers") || {};
  P1_BUILTIN.forEach(([id, name, type], i) => {
    const p = P[id] && typeof P[id] === "object" ? P[id] : {};
    addProv.run(id, name, type, 1, String(p.base || "").trim(), "", i + 1, t, t);
    if (p.key) keys(id, p.key);
  });
  if (P.custom && P.custom.base) { addProv.run("custom", "سرویس سفارشی (custom)", "openai", 0, String(P.custom.base).trim(), "سرویس سازگار با OpenAI از تنظیمات قبلی", 10, t, t); if (P.custom.key) keys("custom", P.custom.key); }
  const sc = get("stt_custom") || {};
  if (sc && sc.base) { addProv.run("sttcustom", "گفتار به متن سفارشی (sttcustom)", "openai", 0, String(sc.base).trim(), "سرور سازگار با OpenAI فقط برای گفتار به متن (از تنظیمات قبلی)", 11, t, t); if (sc.key) keys("sttcustom", sc.key); }
  const addCat = db.prepare("INSERT OR IGNORE INTO catalog(id,title,role,provider_id,model,mult,fallbacks,sort,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)");
  const models = Array.isArray(get("models")) ? get("models") : P1_MODELS;
  models.filter((m) => m && m.id && m.model).forEach((m, i) => addCat.run(String(m.id), String(m.title || m.id), "translate", String(m.provider || "deepseek"), String(m.model), Number(m.mult) || 1,
    JSON.stringify((Array.isArray(m.fb) ? m.fb : []).filter(Boolean).map((x) => ({ provider: String(m.provider || "deepseek"), model: String(x) }))), i + 1, t, t));
  const chain = Array.isArray(get("stt_chain")) ? get("stt_chain") : P1_CHAIN;
  if (chain.length && chain[0] && chain[0].svc) addCat.run("stt", "گفتار به متن", "stt", String(chain[0].svc), String(chain[0].model), 1, JSON.stringify(chain.slice(1).map((e) => ({ provider: String(e.svc), model: String(e.model) }))), 100, t, t);
  /* the values now live in the tables (Settings reads them from there); the old rows go, keys included */
  db.prepare("DELETE FROM settings WHERE key IN ('providers','stt_custom','models','stt_chain')").run();
}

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
