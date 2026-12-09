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
    up(db, ctx) { phase1Tables(db); phase1Import(db, ctx.vault); } },
  { v: 5, name: "phase 3: toman wallet (users.wallet, wallet_tx), plans, special prices, subscriptions, quota_events, bank_cards, orders (unique open amount per card), receipts, review_msgs, gift and discount codes",
    up(db) { phase3Tables(db); } },
  { v: 6, name: "phase 2: job queue (jobs.attempts, parent, draft_id, chat_id, msg_id, outputs; job_logs; job_inputs) and media.input (a subtitle to sync)",
    up(db) { phase2Tables(db); } },
  { v: 7, name: "per-plan models and quality (plans.config), per-user special override (user_config), what a job actually used (jobs.resolved)",
    up(db) { planConfTables(db); } },
  { v: 8, name: "phase 4A: users (ban reason, who and when, first source), user_tags, user_notes, admin_messages, tickets; support_messages.ticket_id / file_id / file_kind (older messages grouped into one ticket per user)",
    up(db) { phase4Users(db); } },
  { v: 9, name: "phase 4B: broadcasts (persistent queue, schedule, media, buttons, audience) and broadcast_targets; users.lang, rules_ver / rules_at (rules acceptance), approval / approval_at / approval_by (new-user approval), activated_at (passed every gate; referral reward)",
    up(db) { phase4Broadcast(db); } },
  { v: 10, name: "phase 4C: admins with roles and permissions (admins, admin_roles), admin invites, one-time panel login codes, two-step verification (TOTP, hashed recovery codes) for admins and the panel password account; admin_audit.admin_id / source / ua, append-only (triggers) with a purge floor for retention; orders.decided_admin / reversed_admin, broadcasts.admin_id",
    up(db) { phase4Admins(db); } },
  { v: 11, name: "phase 5A: Telegram Mini App sessions (app_sessions, hashed tokens), resumable mini app uploads (app_uploads), batches.src / media.src (bot | app)",
    up(db) { phase5MiniApp(db); } }
];

/* ---------- migration 11 (frozen: later changes go in a new migration) ---------- */
function phase5MiniApp(db) {
  const has = (t, c) => db.prepare("PRAGMA table_info(" + t + ")").all().some((r) => r.name === c);
  db.exec(`CREATE TABLE IF NOT EXISTS app_sessions (
    hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, csrf TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL, ip TEXT, platform TEXT
  );
  CREATE INDEX IF NOT EXISTS app_sessions_user ON app_sessions(user_id);
  CREATE INDEX IF NOT EXISTS app_sessions_exp ON app_sessions(expires_at);
  CREATE TABLE IF NOT EXISTS app_uploads (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('sub','media','sync')), name TEXT NOT NULL,
    size INTEGER NOT NULL, mime TEXT, offset INTEGER NOT NULL DEFAULT 0, path TEXT NOT NULL, target TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','expired','failed')), result TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS app_uploads_user ON app_uploads(user_id, status);`);
  if (!has("batches", "src")) db.exec("ALTER TABLE batches ADD COLUMN src TEXT NOT NULL DEFAULT 'bot'");
  if (!has("media", "src")) db.exec("ALTER TABLE media ADD COLUMN src TEXT NOT NULL DEFAULT 'bot'");
}

/* ---------- migration 10 (frozen: later changes go in a new migration) ---------- */
/* the predefined roles as of v10 (titles and permissions are edited in the panel afterwards) */
const P4C_ROLES = [
  ["owner", "مالک", ["*"]],
  ["admin", "مدیر", ["users.view", "users.edit", "users.block", "wallet.adjust", "receipts.review", "cards.manage", "plans.manage", "providers.manage", "keys.view_masked", "keys.edit", "models.manage", "broadcast.send", "texts.edit", "settings.edit", "tickets.reply", "jobs.manage", "reports.view", "backups.manage", "audit.view"]],
  ["finance", "مالی", ["users.view", "wallet.adjust", "receipts.review", "cards.manage", "plans.manage", "reports.view"]],
  ["support", "پشتیبانی", ["users.view", "users.edit", "users.block", "tickets.reply", "jobs.manage"]],
  ["operator", "اپراتور فنی", ["users.view", "providers.manage", "keys.view_masked", "keys.edit", "models.manage", "jobs.manage", "settings.edit", "reports.view"]]
];
function idOfActor(a) { const m = /^(?:tg|web-tg):(\d{1,15})$/.exec(String(a || "")); return m ? Number(m[1]) : null; }
function phase4Admins(db) {
  const t = Math.floor(Date.now() / 1000);
  db.exec(`CREATE TABLE IF NOT EXISTS admin_roles (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, perms TEXT NOT NULL DEFAULT '[]', builtin INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS admins (
    tg_id INTEGER PRIMARY KEY, role TEXT NOT NULL DEFAULT 'admin', perms TEXT, name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')), added_by TEXT, added_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    totp_secret TEXT, totp_on INTEGER NOT NULL DEFAULT 0, totp_step INTEGER NOT NULL DEFAULT 0, recovery TEXT NOT NULL DEFAULT '[]', last_login INTEGER
  );
  CREATE TABLE IF NOT EXISTS admin_invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT, code_hash TEXT NOT NULL UNIQUE, role TEXT NOT NULL, perms TEXT, note TEXT NOT NULL DEFAULT '',
    created_by TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_by INTEGER, used_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS admin_logins (
    id INTEGER PRIMARY KEY AUTOINCREMENT, tg_id INTEGER NOT NULL, code_hash TEXT NOT NULL, link_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, tries INTEGER NOT NULL DEFAULT 0, ip TEXT, ua TEXT
  );
  CREATE INDEX IF NOT EXISTS admin_logins_tg ON admin_logins(tg_id, created_at);
  CREATE TABLE IF NOT EXISTS admin_audit_purge (id INTEGER PRIMARY KEY AUTOINCREMENT, before_ms INTEGER NOT NULL, at INTEGER NOT NULL, actor TEXT);`);
  const ins = db.prepare("INSERT OR IGNORE INTO admin_roles(id,title,perms,builtin,created_at,updated_at) VALUES(?,?,?,1,?,?)");
  for (const [id, title, perms] of P4C_ROLES) ins.run(id, title, JSON.stringify(perms), t, t);
  for (const c of ["totp_secret TEXT", "totp_on INTEGER NOT NULL DEFAULT 0", "totp_step INTEGER NOT NULL DEFAULT 0", "recovery TEXT NOT NULL DEFAULT '[]'"]) addColumn(db, "web_users", c.split(" ")[0], c.slice(c.indexOf(" ") + 1));
  addColumn(db, "web_sessions", "method", "TEXT");
  /* the audit log: which admin (Telegram id), from where (panel | api | bot | system) and the browser */
  const freshAudit = !hasColumn(db, "admin_audit", "source");
  addColumn(db, "admin_audit", "admin_id", "INTEGER");
  addColumn(db, "admin_audit", "source", "TEXT");
  addColumn(db, "admin_audit", "ua", "TEXT");
  if (freshAudit) {
    const up = db.prepare("UPDATE admin_audit SET admin_id=?, source=? WHERE id=?");
    for (const r of db.prepare("SELECT id, actor FROM admin_audit").all()) up.run(idOfActor(r.actor), /^tg:/.test(r.actor) ? "bot" : /^web/.test(r.actor) ? "panel" : "system", r.id);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS admin_audit_admin ON admin_audit(admin_id, at);
  CREATE INDEX IF NOT EXISTS admin_audit_target ON admin_audit(target);
  CREATE TRIGGER IF NOT EXISTS admin_audit_no_update BEFORE UPDATE ON admin_audit BEGIN SELECT RAISE(ABORT, 'admin_audit is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS admin_audit_no_delete BEFORE DELETE ON admin_audit
    WHEN OLD.at >= (SELECT COALESCE(MAX(before_ms), 0) FROM admin_audit_purge) BEGIN SELECT RAISE(ABORT, 'admin_audit is append-only'); END;`);
  /* which admin decided a receipt or sent a broadcast (the actor text stays as it was) */
  const freshOrders = !hasColumn(db, "orders", "decided_admin");
  addColumn(db, "orders", "decided_admin", "INTEGER");
  addColumn(db, "orders", "reversed_admin", "INTEGER");
  if (freshOrders) {
    const up = db.prepare("UPDATE orders SET decided_admin=?, reversed_admin=? WHERE id=?");
    for (const o of db.prepare("SELECT id, decided_by, reversed_by FROM orders WHERE decided_by IS NOT NULL OR reversed_by IS NOT NULL").all()) up.run(idOfActor(o.decided_by), idOfActor(o.reversed_by), o.id);
  }
  const freshBc = !hasColumn(db, "broadcasts", "admin_id");
  addColumn(db, "broadcasts", "admin_id", "INTEGER");
  if (freshBc) { const up = db.prepare("UPDATE broadcasts SET admin_id=? WHERE id=?"); for (const b of db.prepare("SELECT id, actor FROM broadcasts").all()) up.run(idOfActor(b.actor), b.id); }
}

/* ---------- migration 9 (frozen) ---------- */
function phase4Broadcast(db) {
  const fresh = !hasColumn(db, "users", "activated_at");
  addColumn(db, "users", "lang", "TEXT");
  addColumn(db, "users", "rules_ver", "INTEGER NOT NULL DEFAULT 0");
  addColumn(db, "users", "rules_at", "INTEGER");
  addColumn(db, "users", "approval", "TEXT");
  addColumn(db, "users", "approval_at", "INTEGER");
  addColumn(db, "users", "approval_by", "TEXT");
  addColumn(db, "users", "activated_at", "INTEGER");
  /* the users already here passed the gates of their time: no invite reward is paid for them afterwards */
  if (fresh) db.exec("UPDATE users SET activated_at=created_at WHERE activated_at IS NULL");
  db.exec(`CREATE INDEX IF NOT EXISTS users_approval ON users(approval);
  CREATE INDEX IF NOT EXISTS users_ref ON users(ref_by);
  CREATE TABLE IF NOT EXISTS broadcasts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','photo','video','document','animation','copy')),
    text TEXT NOT NULL DEFAULT '', html INTEGER NOT NULL DEFAULT 0, file_id TEXT, file_path TEXT, file_name TEXT, file_type TEXT,
    from_chat INTEGER, from_mid INTEGER, buttons TEXT NOT NULL DEFAULT '[]', filter TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','running','paused','done','cancelled')),
    scheduled_at INTEGER, tested_at INTEGER, total INTEGER NOT NULL DEFAULT 0, error TEXT, actor TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS broadcasts_status ON broadcasts(status, scheduled_at);
  CREATE TABLE IF NOT EXISTS broadcast_targets (
    broadcast_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed','blocked')),
    tries INTEGER NOT NULL DEFAULT 0, error TEXT, at INTEGER, PRIMARY KEY (broadcast_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS broadcast_targets_st ON broadcast_targets(broadcast_id, status);`);
}

/* ---------- migration 8 (frozen) ---------- */
function phase4Users(db) {
  addColumn(db, "users", "ban_reason", "TEXT");
  addColumn(db, "users", "banned_at", "INTEGER");
  addColumn(db, "users", "banned_by", "TEXT");
  addColumn(db, "users", "src", "TEXT");
  addColumn(db, "support_messages", "ticket_id", "INTEGER");
  addColumn(db, "support_messages", "file_id", "TEXT");
  addColumn(db, "support_messages", "file_kind", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS user_tags (
    user_id INTEGER NOT NULL, tag TEXT NOT NULL COLLATE NOCASE, actor TEXT, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, tag)
  );
  CREATE INDEX IF NOT EXISTS user_tags_tag ON user_tags(tag);
  CREATE TABLE IF NOT EXISTS user_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, text TEXT NOT NULL, actor TEXT, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS user_notes_user ON user_notes(user_id, id);
  CREATE TABLE IF NOT EXISTS admin_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, actor TEXT, kind TEXT NOT NULL CHECK (kind IN ('text','photo','document')),
    text TEXT NOT NULL DEFAULT '', file_id TEXT, file_name TEXT, status TEXT NOT NULL CHECK (status IN ('sent','failed')), error TEXT,
    tg_message_id INTEGER, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS admin_messages_user ON admin_messages(user_id, id);
  CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, subject TEXT NOT NULL DEFAULT '', topic TEXT NOT NULL DEFAULT 'general',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','closed')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    closed_at INTEGER, closed_by TEXT
  );
  CREATE INDEX IF NOT EXISTS tickets_status ON tickets(status, updated_at);
  CREATE INDEX IF NOT EXISTS tickets_user ON tickets(user_id, id);
  CREATE INDEX IF NOT EXISTS support_ticket ON support_messages(ticket_id, id);`);
  /* the messages of payment support before tickets: one ticket per user (answered when the last message is a reply) */
  const users = db.prepare("SELECT user_id, MIN(created_at) AS a, MAX(created_at) AS b FROM support_messages WHERE ticket_id IS NULL GROUP BY user_id").all();
  for (const u of users) {
    const first = db.prepare("SELECT text, topic FROM support_messages WHERE user_id=? AND ticket_id IS NULL ORDER BY id LIMIT 1").get(u.user_id);
    const last = db.prepare("SELECT direction FROM support_messages WHERE user_id=? AND ticket_id IS NULL ORDER BY id DESC LIMIT 1").get(u.user_id);
    const r = db.prepare("INSERT INTO tickets(user_id,subject,topic,status,created_at,updated_at) VALUES(?,?,?,?,?,?)")
      .run(u.user_id, String(first.text || "").replace(/\s+/g, " ").slice(0, 80), first.topic || "payment", last.direction === "out" ? "answered" : "open", u.a, u.b);
    db.prepare("UPDATE support_messages SET ticket_id=? WHERE user_id=? AND ticket_id IS NULL").run(Number(r.lastInsertRowid), u.user_id);
  }
}

/* ---------- migration 7 (frozen) ---------- */
function planConfTables(db) {
  addColumn(db, "plans", "config", "TEXT NOT NULL DEFAULT '{}'");
  addColumn(db, "jobs", "resolved", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS user_config (
    user_id INTEGER PRIMARY KEY, config TEXT NOT NULL DEFAULT '{}', note TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL, updated_by TEXT
  );`);
}

/* ---------- migration 6 (frozen) ---------- */
function phase2Tables(db) {
  addColumn(db, "jobs", "attempts", "INTEGER NOT NULL DEFAULT 0");
  addColumn(db, "jobs", "parent", "TEXT");
  addColumn(db, "jobs", "draft_id", "INTEGER");
  addColumn(db, "jobs", "chat_id", "INTEGER");
  addColumn(db, "jobs", "msg_id", "INTEGER");
  addColumn(db, "jobs", "outputs", "TEXT");
  addColumn(db, "media", "input", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS job_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS job_logs_job ON job_logs(job_id, id);
  CREATE TABLE IF NOT EXISTS job_inputs (
    job_id TEXT PRIMARY KEY, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status);`);
}

/* ---------- migration 5 (frozen) ---------- */
function phase3Tables(db) {
  addColumn(db, "users", "wallet", "INTEGER NOT NULL DEFAULT 0");
  db.exec(`CREATE TABLE IF NOT EXISTS wallet_tx (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, delta INTEGER NOT NULL, balance INTEGER NOT NULL, kind TEXT NOT NULL,
    idem TEXT NOT NULL UNIQUE, ref TEXT, note TEXT, actor TEXT, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS wallet_tx_user ON wallet_tx(user_id, id);
  CREATE INDEX IF NOT EXISTS wallet_tx_at ON wallet_tx(created_at);
  CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),
    stars INTEGER NOT NULL DEFAULT 0 CHECK (stars >= 0), days INTEGER NOT NULL DEFAULT 30 CHECK (days >= 1), quotas TEXT NOT NULL DEFAULT '{}',
    features TEXT NOT NULL DEFAULT '{}', models TEXT NOT NULL DEFAULT '[]', badge TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS plan_prices (
    plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, price INTEGER NOT NULL CHECK (price >= 0),
    note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, PRIMARY KEY (plan_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, plan_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', order_id INTEGER,
    idem TEXT NOT NULL UNIQUE, source TEXT NOT NULL DEFAULT 'order', starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
    quotas TEXT NOT NULL DEFAULT '{}', features TEXT NOT NULL DEFAULT '{}', models TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')), note TEXT, created_at INTEGER NOT NULL, revoked_at INTEGER, revoked_by TEXT
  );
  CREATE INDEX IF NOT EXISTS subscriptions_user ON subscriptions(user_id, status, ends_at);
  CREATE TABLE IF NOT EXISTS quota_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, sub_id INTEGER NOT NULL, user_id INTEGER NOT NULL, metric TEXT NOT NULL, amount INTEGER NOT NULL,
    ref TEXT NOT NULL, idem TEXT NOT NULL UNIQUE, day TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS quota_events_sub ON quota_events(sub_id, metric, day);
  CREATE INDEX IF NOT EXISTS quota_events_ref ON quota_events(ref);
  CREATE TABLE IF NOT EXISTS bank_cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT NOT NULL, holder TEXT NOT NULL DEFAULT '', bank TEXT NOT NULL DEFAULT '', iban TEXT NOT NULL DEFAULT '',
    daily_cap INTEGER NOT NULL DEFAULT 0, active_from TEXT NOT NULL DEFAULT '', active_to TEXT NOT NULL DEFAULT '', weight INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL, plan_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL CHECK (method IN ('card','wallet','stars','gateway','crypto')), price INTEGER NOT NULL, discount INTEGER NOT NULL DEFAULT 0,
    discount_code TEXT, wallet_used INTEGER NOT NULL DEFAULT 0, amount INTEGER NOT NULL DEFAULT 0, charge INTEGER NOT NULL DEFAULT 0, card_id INTEGER,
    status TEXT NOT NULL CHECK (status IN ('open','submitted','approved','rejected','expired','cancelled','reversed')),
    risk_score INTEGER NOT NULL DEFAULT 0, risk TEXT NOT NULL DEFAULT '[]', expires_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
    submitted_at INTEGER, decided_at INTEGER, decided_by TEXT, reason TEXT, reversed_at INTEGER, reversed_by TEXT, reverse_reason TEXT,
    sub_id INTEGER, ext_ref TEXT UNIQUE
  );
  CREATE UNIQUE INDEX IF NOT EXISTS orders_open_amount ON orders(card_id, amount) WHERE status IN ('open','submitted') AND card_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, status);
  CREATE INDEX IF NOT EXISTS orders_status ON orders(status, created_at);
  CREATE TABLE IF NOT EXISTS receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, user_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('photo','text')), file_id TEXT, file_unique_id TEXT, photo_hash TEXT, text TEXT, text_hash TEXT,
    tracking TEXT, amount_seen INTEGER, dup TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS receipts_order ON receipts(order_id);
  CREATE INDEX IF NOT EXISTS receipts_photo ON receipts(photo_hash);
  CREATE INDEX IF NOT EXISTS receipts_fu ON receipts(file_unique_id);
  CREATE INDEX IF NOT EXISTS receipts_text ON receipts(text_hash);
  CREATE INDEX IF NOT EXISTS receipts_tracking ON receipts(tracking);
  CREATE TABLE IF NOT EXISTS review_msgs (
    order_id INTEGER NOT NULL, admin_id INTEGER NOT NULL, chat_id INTEGER NOT NULL, message_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'text',
    PRIMARY KEY (order_id, chat_id, message_id)
  );
  CREATE TABLE IF NOT EXISTS codes (
    code TEXT PRIMARY KEY COLLATE NOCASE, kind TEXT NOT NULL CHECK (kind IN ('gift','discount')), amount INTEGER NOT NULL DEFAULT 0 CHECK (amount >= 0),
    percent INTEGER NOT NULL DEFAULT 0 CHECK (percent BETWEEN 0 AND 100), max_off INTEGER NOT NULL DEFAULT 0, plans TEXT NOT NULL DEFAULT '[]',
    min_price INTEGER NOT NULL DEFAULT 0, max_uses INTEGER NOT NULL DEFAULT 0, per_user INTEGER NOT NULL DEFAULT 1, expires_at INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1, note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS code_uses (
    id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL COLLATE NOCASE, user_id INTEGER NOT NULL, order_id INTEGER, amount INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, UNIQUE (code, order_id)
  );
  CREATE INDEX IF NOT EXISTS code_uses_user ON code_uses(code, user_id);`);
}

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
