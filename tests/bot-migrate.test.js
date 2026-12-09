// node --test tests/bot-migrate.test.js — versioned migrations (bot/src/migrate.js: a fresh database, an existing one from
// before versioning, a backup before pending migrations and only the last 5 kept, a failed migration rolls back) and
// provider keys at rest (bot/src/secrets.js: AES-256-GCM round trip, the master key from ZBOT_MASTER_KEY or a generated
// DATA_DIR/master.key, plaintext keys of an older database and its backups encrypted, masking …last4).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const { Store, SCHEMA } = require("../bot/src/db");
const M = require("../bot/src/migrate");
const SEC = require("../bot/src/secrets");
const { Settings } = require("../bot/src/config");

const KEY = crypto.randomBytes(32).toString("base64");
const ENV = { ZBOT_MASTER_KEY: KEY };
const quiet = () => {};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zfmig-"));
const cols = (db, t) => db.prepare("PRAGMA table_info(" + t + ")").all().map((r) => r.name);
const versions = (db) => db.prepare("SELECT version FROM schema_version ORDER BY version").all().map((r) => r.version);
const backups = (dir) => { try { return fs.readdirSync(path.join(dir, "backups")).filter((f) => M.PRE_RE.test(f)); } catch { return []; } };

/* a database as the release before versioning left it: the first tables, no schema_version, plaintext keys */
function oldDb(dir, { altered = false } = {}) {
  const db = new DatabaseSync(path.join(dir, "bot.db"));
  db.exec(SCHEMA);
  if (altered) db.exec("ALTER TABLE jobs ADD COLUMN result_src TEXT; ALTER TABLE jobs ADD COLUMN secs REAL NOT NULL DEFAULT 0; ALTER TABLE jobs ADD COLUMN result_src_file_id TEXT;");
  db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("providers", JSON.stringify({ deepseek: { key: "sk-plain-deepseek-1234" }, custom: { base: "https://x.example/v1", key: "ck-plain-9876" } }));
  db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("stt_custom", JSON.stringify({ base: "http://whisper:8000/v1", key: "stt-plain-5555" }));
  db.prepare("INSERT INTO users(id,credits,created_at,last_seen) VALUES(1,10,0,0)").run();
  db.close();
}

test("migrations: a fresh database gets every version, the new columns and tables, and no backup", () => {
  const dir = tmp();
  const s = new Store(path.join(dir, "bot.db"), { env: ENV, log: quiet });
  assert.deepEqual(versions(s.db), M.MIGRATIONS.map((m) => m.v));
  assert.equal(s.migration.from, 0); assert.equal(s.migration.to, M.latest()); assert.equal(s.migration.backup, null);
  for (const c of ["result_src", "secs", "result_src_file_id"]) assert.ok(cols(s.db, "jobs").includes(c), c);
  assert.ok(cols(s.db, "support_messages").includes("direction"));
  assert.deepEqual(backups(dir), [], "nothing to back up on a fresh file");
  s.close();
  /* opened again: nothing pending, nothing done */
  const s2 = new Store(path.join(dir, "bot.db"), { env: ENV, log: quiet });
  assert.deepEqual(s2.migration.applied, []); assert.deepEqual(backups(dir), []);
  s2.close();
  /* :memory: works too (tests, setup scripts) */
  const m = new Store(":memory:", { env: ENV, log: quiet });
  assert.equal(M.current(m.db), M.latest()); m.close();
});

test("migrations: an existing database (with or without the old ad-hoc ALTERs) is migrated after a backup; keys get encrypted, the backup too", () => {
  for (const altered of [false, true]) {
    const dir = tmp();
    oldDb(dir, { altered });
    const logs = [];
    const s = new Store(path.join(dir, "bot.db"), { env: ENV, log: (m) => logs.push(m) });
    assert.deepEqual(s.migration.applied, M.MIGRATIONS.map((m) => m.v));
    assert.ok(s.migration.backup && fs.existsSync(s.migration.backup), "backup made before migrating");
    assert.match(path.basename(s.migration.backup), /^bot-pre-v\d+-/);
    assert.ok(logs.some((l) => /پشتیبان/.test(l)), "the backup is logged");
    for (const c of ["result_src", "secs", "result_src_file_id"]) assert.ok(cols(s.db, "jobs").includes(c));
    assert.equal(s.user(1).credits, 10, "data kept");
    /* keys: one encrypted row per key in provider_keys (migration 4), the old settings rows gone; plaintext only through Settings */
    const raw = s.all("SELECT provider_id, secret, last4 FROM provider_keys ORDER BY id");
    assert.deepEqual(raw.map((r) => [r.provider_id, r.last4]), [["deepseek", "1234"], ["custom", "9876"], ["sttcustom", "5555"]]);
    assert.ok(raw.every((r) => /^enc:v1:/.test(r.secret)));
    assert.equal(s.get("SELECT COUNT(*) AS n FROM settings WHERE key IN ('providers','stt_custom')").n, 0);
    const st = new Settings(s, {});
    assert.equal(st.providers().deepseek.key, "sk-plain-deepseek-1234");
    assert.equal(st.providers().custom.base, "https://x.example/v1");
    assert.equal(st.sttCustom().key, "stt-plain-5555");
    /* the pre-migration copy is a working database without plaintext keys */
    const bytes = fs.readFileSync(s.migration.backup);
    assert.equal(bytes.subarray(0, 15).toString(), "SQLite format 3");
    assert.ok(!bytes.includes("sk-plain-deepseek-1234") && !bytes.includes("stt-plain-5555"), "no plaintext key in the backup");
    const b = new DatabaseSync(s.migration.backup);
    assert.equal(b.prepare("SELECT credits FROM users WHERE id=1").get().credits, 10);
    b.close();
    s.close();
    const live = fs.readFileSync(path.join(dir, "bot.db"));
    assert.ok(!live.includes("sk-plain-deepseek-1234") && !live.includes("stt-plain-5555"), "no plaintext left in a free page of bot.db");
  }
});

test("migrations: only the last 5 pre-migration backups are kept", () => {
  const dir = tmp();
  const s = new Store(path.join(dir, "bot.db"), { env: ENV, log: quiet });
  fs.mkdirSync(path.join(dir, "backups"), { recursive: true });
  fs.writeFileSync(path.join(dir, "backups", "bot-2026-01-01-00-00-00.db"), "a manual backup");
  for (let i = 0; i < 7; i++) {
    const f = M.backup(s.db, dir, 9);
    const t = new Date(Date.now() - (10 - i) * 60000); fs.utimesSync(f, t, t);
  }
  assert.equal(backups(dir).length, M.KEEP_BACKUPS);
  assert.ok(fs.existsSync(path.join(dir, "backups", "bot-2026-01-01-00-00-00.db")), "other backups are not touched");
  s.close();
});

test("migrations: a failing migration rolls back and leaves the version where it was", () => {
  const dir = tmp();
  const s = new Store(path.join(dir, "bot.db"), { env: ENV, log: quiet });
  const v = M.current(s.db);
  const list = M.MIGRATIONS.concat([{ v: v + 1, name: "broken", up(db) { db.exec("CREATE TABLE half_done (x)"); throw new Error("boom"); } }]);
  assert.throws(() => M.migrate(s.db, { dataDir: dir, list, log: quiet, vault: s.vault }), /migration \d+ \(broken\) failed: boom/);
  assert.equal(M.current(s.db), v);
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='half_done'").get().n, 0, "rolled back");
  assert.equal(backups(dir).length, 1, "the backup made before it stays for a restore");
  s.close();
});

test("secrets: AES-256-GCM round trip, a fresh IV each time, tamper and wrong key detected, keyring fallback", () => {
  const ring = [crypto.randomBytes(32)], v = new SEC.Vault(ring, quiet);
  const a = v.encrypt("sk-abc,sk-def"), b = v.encrypt("sk-abc,sk-def");
  assert.match(a, /^enc:v1:[A-Za-z0-9_-]+$/); assert.notEqual(a, b);
  assert.equal(v.decrypt(a), "sk-abc,sk-def");
  assert.equal(v.encrypt(a), a, "never encrypted twice");
  assert.equal(v.encrypt(""), ""); assert.equal(v.decrypt("plain-key"), "plain-key", "an unmigrated value passes through");
  const bad = a.slice(0, -2) + (a.slice(-2) === "AA" ? "BB" : "AA");
  assert.equal(v.decrypt(bad), ""); assert.ok(v.failed >= 1);
  const other = new SEC.Vault([crypto.randomBytes(32)], quiet);
  assert.equal(other.decrypt(a), "", "another master key cannot open it");
  const both = new SEC.Vault([crypto.randomBytes(32), ring[0]], quiet);
  assert.equal(both.decrypt(a), "sk-abc,sk-def", "an older key in the ring still opens old values");
  assert.throws(() => SEC.parseKey("c2hvcnQ="), /۳۲ بایتی/);
});

test("secrets: no ZBOT_MASTER_KEY → DATA_DIR/master.key (0600) is made once, with a Persian warning; ZBOT_MASTER_KEY wins", () => {
  const dir = tmp(), logs = [];
  const ring = SEC.keyring({ dataDir: dir, env: {}, log: (m) => logs.push(m) });
  const f = path.join(dir, SEC.KEY_FILE);
  assert.ok(fs.existsSync(f)); assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.equal(Buffer.from(fs.readFileSync(f, "utf8").trim(), "base64").length, 32);
  assert.ok(logs.some((m) => /ZBOT_MASTER_KEY تنظیم نشده/.test(m)));
  assert.ok(ring[0].equals(Buffer.from(fs.readFileSync(f, "utf8").trim(), "base64")));
  /* a Store in that dir without the env var uses the file; with the env var the file stays a fallback */
  const s = new Store(path.join(dir, "bot.db"), { env: {}, log: quiet });
  new Settings(s, {}).set("providers", { openai: { key: "sk-file-key-0001" } });
  s.close();
  const s2 = new Store(path.join(dir, "bot.db"), { env: ENV, log: quiet });
  assert.equal(new Settings(s2, {}).providers().openai.key, "sk-file-key-0001", "old values open with master.key");
  new Settings(s2, {}).set("providers", { openai: { key: "sk-env-key-0002" } });
  const enc = s2.get("SELECT secret FROM provider_keys WHERE provider_id='openai'").secret;
  assert.equal(new SEC.Vault([Buffer.from(KEY, "base64")]).decrypt(enc), "sk-env-key-0002", "new values use ZBOT_MASTER_KEY");
  s2.close();
});

test("settings: keys stored encrypted, read decrypted, masked as …last4; backups sealed in place", () => {
  const dir = tmp(), s = new Store(path.join(dir, "bot.db"), { env: ENV, log: quiet }), st = new Settings(s, { seedKeys: { groq: "gsk-from-env-7777" } });
  st.set("providers", { deepseek: { key: "sk-one-1111,sk-two-2222" } });
  st.set("stt_custom", { base: "http://w:8000/v1", key: "" });
  assert.match(st.get("providers").deepseek.key, /^enc:v1:/);
  assert.equal(st.providers().deepseek.key, "sk-one-1111,sk-two-2222");
  assert.equal(st.providers().groq.key, "gsk-from-env-7777", ".env seeds still fill empty providers");
  assert.deepEqual(st.sttCustom(), { base: "http://w:8000/v1", key: "" });
  /* a read-modify-write of the stored (encrypted) value keeps it intact */
  const P = st.get("providers"); P.openai = { key: "sk-openai-3333" }; st.set("providers", P);
  assert.equal(st.providers().deepseek.key, "sk-one-1111,sk-two-2222"); assert.equal(st.providers().openai.key, "sk-openai-3333");
  assert.equal(SEC.mask("sk-openai-3333"), "…3333");
  assert.match(SEC.mask("sk-one-1111,sk-two-2222"), /^…1111 \(۲ کلید: …1111، …2222\)$/);
  assert.equal(SEC.mask("abcd"), "…cd", "a short key shows less"); assert.equal(SEC.mask(""), "—");
  /* a database file with plaintext keys (an old backup) is sealed */
  const b = path.join(dir, "old.db"), db = new DatabaseSync(b);
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  db.prepare("INSERT INTO settings VALUES('providers', ?)").run(JSON.stringify({ openai: { key: "sk-in-backup-4444" } }));
  db.close();
  assert.equal(SEC.sealFile(b, s.vault), 1); assert.equal(SEC.sealFile(b, s.vault), 0, "idempotent");
  const d2 = new DatabaseSync(b), v = JSON.parse(d2.prepare("SELECT value FROM settings").get().value); d2.close();
  assert.equal(s.vault.decrypt(v.openai.key), "sk-in-backup-4444");
  s.close();
});

/* a database as phase 0 (migrations 1–3) left it: encrypted keys in settings, models and the STT chain in settings */
function phase0Db(dir) {
  const file = path.join(dir, "bot.db"), db = new DatabaseSync(file), v = new SEC.Vault([Buffer.from(KEY, "base64")]);
  db.exec(SCHEMA);
  M.migrate(db, { list: M.MIGRATIONS.filter((m) => m.v <= 3), vault: v, fresh: true, log: quiet });
  const set = (k, val) => db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(k, JSON.stringify(val));
  set("providers", { deepseek: { key: v.encrypt("sk-ds-aaaa1111,sk-ds-bbbb2222") }, openai: { key: v.encrypt("sk-oa-cccc3333"), base: "https://proxy.example/v1" }, custom: { base: "https://x.example/v1", key: v.encrypt("ck-dddd4444") } });
  set("stt_custom", { base: "http://whisper:8000/v1", key: "" });
  set("models", [{ id: "eco", title: "اقتصادی", provider: "deepseek", model: "deepseek-flash", mult: 1, fb: ["deepseek-v4-pro"] }, { id: "gpt", title: "GPT", provider: "openai", model: "gpt-4o-mini", mult: 2 }]);
  set("stt_chain", [{ svc: "sttcustom", model: "whisper-1" }, { svc: "groq", model: "whisper-large-v3" }]);
  set("default_model", "gpt");
  db.prepare("INSERT INTO users(id,credits,created_at,last_seen) VALUES(7,10,0,0)").run();
  db.close();
  return file;
}

test("migration 4: a phase-0 database → providers, one encrypted row per key, the catalog; old settings rows removed after a backup", () => {
  const dir = tmp(), file = phase0Db(dir);
  const s = new Store(file, { env: ENV, log: quiet });
  assert.deepEqual(s.migration.applied, M.MIGRATIONS.filter((m) => m.v >= 4).map((m) => m.v), "4 and every later migration");
  assert.ok(s.migration.backup && fs.existsSync(s.migration.backup), "backup before migrating");
  assert.equal(M.current(s.db), M.latest());
  const provs = s.all("SELECT id, type, builtin, base FROM providers ORDER BY sort");
  assert.deepEqual(provs.map((p) => p.id), ["deepseek", "openai", "gemini", "groq", "openrouter", "custom", "sttcustom"]);
  assert.equal(provs.find((p) => p.id === "gemini").type, "gemini");
  assert.equal(provs.find((p) => p.id === "openai").base, "https://proxy.example/v1", "a base override is kept");
  assert.equal(provs.find((p) => p.id === "custom").builtin, 0);
  const keys = s.all("SELECT provider_id, secret, last4, priority FROM provider_keys ORDER BY id");
  assert.deepEqual(keys.map((k) => [k.provider_id, k.last4, k.priority]), [["deepseek", "1111", 1], ["deepseek", "2222", 2], ["openai", "3333", 1], ["custom", "4444", 1]]);
  assert.ok(keys.every((k) => /^enc:v1:/.test(k.secret)), "each key encrypted on its own");
  const cat = s.all("SELECT id, role, provider_id, model, mult, fallbacks FROM catalog ORDER BY role, sort");
  assert.deepEqual(cat.map((c) => [c.id, c.role, c.provider_id, c.model]), [["stt", "stt", "sttcustom", "whisper-1"], ["eco", "translate", "deepseek", "deepseek-flash"], ["gpt", "translate", "openai", "gpt-4o-mini"]]);
  assert.deepEqual(JSON.parse(cat.find((c) => c.id === "eco").fallbacks), [{ provider: "deepseek", model: "deepseek-v4-pro" }]);
  assert.deepEqual(JSON.parse(cat.find((c) => c.id === "stt").fallbacks), [{ provider: "groq", model: "whisper-large-v3" }]);
  assert.equal(s.get("SELECT COUNT(*) AS n FROM settings WHERE key IN ('providers','stt_custom','models','stt_chain')").n, 0);
  assert.equal(s.get("SELECT value FROM settings WHERE key='default_model'").value, '"gpt"', "other settings untouched");
  /* the old shapes still read through Settings */
  const st = new Settings(s, {});
  assert.equal(st.providers().deepseek.key, "sk-ds-aaaa1111,sk-ds-bbbb2222");
  assert.equal(st.providers().custom.base, "https://x.example/v1");
  assert.deepEqual(st.sttCustom(), { base: "http://whisper:8000/v1", key: "" });
  assert.deepEqual(st.get("models").map((m) => [m.id, m.provider, m.model, m.mult, m.fb]), [["eco", "deepseek", "deepseek-flash", 1, ["deepseek-v4-pro"]], ["gpt", "openai", "gpt-4o-mini", 2, undefined]]);
  assert.deepEqual(st.get("stt_chain"), [{ svc: "sttcustom", model: "whisper-1" }, { svc: "groq", model: "whisper-large-v3" }]);
  assert.equal(s.user(7).credits, 10);
  s.close();
  const raw = fs.readFileSync(file);
  for (const k of ["sk-ds-aaaa1111", "sk-oa-cccc3333", "ck-dddd4444"]) assert.ok(!raw.includes(k), "no plaintext key on disk: " + k);
  /* opened again: nothing pending */
  const s2 = new Store(file, { env: ENV, log: quiet });
  assert.deepEqual(s2.migration.applied, []); s2.close();
});

test("migration 4 on a fresh database: the five built-in providers and the default catalog", () => {
  const s = new Store(":memory:", { env: ENV, log: quiet }), st = new Settings(s, {});
  assert.deepEqual(st.pool.list().map((p) => [p.id, p.builtin]), [["deepseek", true], ["openai", true], ["gemini", true], ["groq", true], ["openrouter", true]]);
  assert.deepEqual(st.get("models").map((m) => m.id), ["eco", "pro"]);
  assert.deepEqual(st.get("stt_chain"), [{ svc: "groq", model: "whisper-large-v3" }, { svc: "openai", model: "whisper-1" }]);
  s.close();
});


test("migration 5: a phase-1 database gets the wallet column, the plan / order / receipt / code tables and the unique open amount, after a backup", () => {
  const dir = tmp(), file = path.join(dir, "bot.db");
  const s0 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 4) });
  s0.run("INSERT INTO users(id,credits,created_at,last_seen) VALUES(9,25,0,0)");
  assert.equal(M.current(s0.db), 4); assert.ok(!cols(s0.db, "users").includes("wallet"));
  s0.close();
  const s = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 5) });
  assert.deepEqual(s.migration.applied, [5]);
  assert.ok(s.migration.backup && fs.existsSync(s.migration.backup) && /bot-pre-v5-/.test(s.migration.backup), "backup before migrating");
  assert.ok(cols(s.db, "users").includes("wallet")); assert.equal(s.user(9).wallet, 0); assert.equal(s.user(9).credits, 25);
  for (const t of ["wallet_tx", "plans", "plan_prices", "subscriptions", "quota_events", "bank_cards", "orders", "receipts", "review_msgs", "codes", "code_uses"]) assert.ok(cols(s.db, t).length, t);
  /* money columns are integers with checks; the idempotency keys are unique; one open amount per card */
  s.run("INSERT INTO wallet_tx(user_id,delta,balance,kind,idem,created_at) VALUES(9,1,1,'gift','k',0)");
  assert.throws(() => s.run("INSERT INTO wallet_tx(user_id,delta,balance,kind,idem,created_at) VALUES(9,1,2,'gift','k',0)"), /UNIQUE/);
  assert.throws(() => s.run("INSERT INTO plans(id,title,price,created_at,updated_at) VALUES('x','x',-1,0,0)"), /CHECK/);
  const ins = (code, st) => s.run("INSERT INTO orders(code,user_id,plan_id,method,price,amount,card_id,status,created_at) VALUES(?,9,'x','card',100,1005,1,?,0)", code, st);
  ins("P1", "open");
  assert.throws(() => ins("P2", "submitted"), /UNIQUE/, "the same amount on the same card while open");
  ins("P3", "approved"); ins("P4", "expired");
  s.close();
  const s2 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 5) });
  assert.deepEqual(s2.migration.applied, []); s2.close();
});

test("migration 6: a phase-3 database gets the job-queue columns, job_logs, job_inputs and media.input, after a backup; jobs keep their rows", () => {
  const dir = tmp(), file = path.join(dir, "bot.db");
  const s0 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 5) });
  s0.run("INSERT INTO jobs(id,user_id,name,status,cost,created_at) VALUES('j1',9,'a.srt','done',12,0)");
  assert.equal(M.current(s0.db), 5); assert.ok(!cols(s0.db, "jobs").includes("attempts"));
  s0.close();
  const s = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 6) });
  assert.deepEqual(s.migration.applied, [6]);
  assert.ok(s.migration.backup && /bot-pre-v6-/.test(s.migration.backup) && fs.existsSync(s.migration.backup), "backup before migrating");
  for (const c of ["attempts", "parent", "draft_id", "chat_id", "msg_id", "outputs"]) assert.ok(cols(s.db, "jobs").includes(c), c);
  assert.ok(cols(s.db, "media").includes("input"));
  assert.ok(cols(s.db, "job_logs").length && cols(s.db, "job_inputs").length);
  const j = s.get("SELECT * FROM jobs WHERE id='j1'");
  assert.equal(j.cost, 12); assert.equal(j.attempts, 0); assert.equal(j.outputs, null);
  s.run("INSERT INTO job_inputs(job_id,kind,data,created_at) VALUES('j1','cues','[]',0)");
  assert.throws(() => s.run("INSERT INTO job_inputs(job_id,kind,data,created_at) VALUES('j1','cues','[]',0)"), /UNIQUE|PRIMARY/);
  s.close();
  const s2 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 6) });
  assert.deepEqual(s2.migration.applied, []); s2.close();
});

test("migration 7: a phase-2 database gets plans.config, jobs.resolved and user_config, after a backup; plans and jobs keep their rows", () => {
  const dir = tmp(), file = path.join(dir, "bot.db");
  const s0 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 6) });
  s0.run("INSERT INTO plans(id,title,price,models,created_at,updated_at) VALUES('pro','Pro',100000,'[\"pro\"]',0,0)");
  s0.run("INSERT INTO jobs(id,user_id,name,status,cost,created_at) VALUES('j1',9,'a.srt','done',12,0)");
  assert.equal(M.current(s0.db), 6); assert.ok(!cols(s0.db, "plans").includes("config"));
  s0.close();
  const s = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 7) });
  assert.deepEqual(s.migration.applied, [7]);
  assert.ok(s.migration.backup && /bot-pre-v7-/.test(s.migration.backup) && fs.existsSync(s.migration.backup), "backup before migrating");
  assert.ok(cols(s.db, "plans").includes("config")); assert.ok(cols(s.db, "jobs").includes("resolved"));
  assert.deepEqual(cols(s.db, "user_config"), ["user_id", "config", "note", "updated_at", "updated_by"]);
  const p = s.get("SELECT * FROM plans WHERE id='pro'");
  assert.equal(p.price, 100000); assert.equal(p.config, "{}"); assert.equal(p.models, '["pro"]');
  assert.equal(s.get("SELECT resolved FROM jobs WHERE id='j1'").resolved, null);
  s.run("INSERT INTO user_config(user_id,config,updated_at) VALUES(9,'{}',0)");
  assert.throws(() => s.run("INSERT INTO user_config(user_id,config,updated_at) VALUES(9,'{}',0)"), /UNIQUE|PRIMARY/);
  s.close();
  const s2 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 7) });
  assert.deepEqual(s2.migration.applied, []); s2.close();
  /* idempotent: the change already there (a half-applied run) does not fail */
  const db = new DatabaseSync(file);
  M.MIGRATIONS.find((m) => m.v === 7).up(db, {});
  db.close();
});

test("migration 8: a phase-2 database gets the phase-4A user columns, tags, notes, admin messages and tickets; old support messages become one ticket per user", () => {
  const dir = tmp(), file = path.join(dir, "bot.db");
  const s0 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 7) });
  s0.run("INSERT INTO users(id,username,first_name,credits,created_at,last_seen,banned) VALUES(9,'u9','U',5,0,0,1)");
  s0.supportAdd(9, "in", "پرداختم   ثبت نشد", {});
  s0.supportAdd(9, "out", "بررسی شد", { adminId: 1 });
  s0.supportAdd(10, "in", "سلام", {});
  assert.equal(M.current(s0.db), 7); assert.ok(!cols(s0.db, "users").includes("ban_reason"));
  s0.close();
  const s = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 8) });
  assert.deepEqual(s.migration.applied, [8]);
  assert.ok(s.migration.backup && /bot-pre-v8-/.test(s.migration.backup) && fs.existsSync(s.migration.backup), "backup before migrating");
  for (const c of ["ban_reason", "banned_at", "banned_by", "src"]) assert.ok(cols(s.db, "users").includes(c), c);
  for (const c of ["ticket_id", "file_id", "file_kind"]) assert.ok(cols(s.db, "support_messages").includes(c), c);
  for (const t of ["user_tags", "user_notes", "admin_messages", "tickets"]) assert.ok(cols(s.db, t).length, t);
  const u = s.user(9);
  assert.equal(u.credits, 5); assert.equal(u.banned, 1); assert.equal(u.ban_reason, null);
  const tk = s.all("SELECT * FROM tickets ORDER BY user_id");
  assert.equal(tk.length, 2);
  assert.equal(tk[0].user_id, 9); assert.equal(tk[0].status, "answered"); assert.equal(tk[0].subject, "پرداختم ثبت نشد"); assert.equal(tk[0].topic, "payment");
  assert.equal(tk[1].status, "open");
  assert.equal(s.get("SELECT COUNT(*) AS n FROM support_messages WHERE ticket_id IS NULL").n, 0);
  assert.equal(s.get("SELECT COUNT(*) AS n FROM support_messages WHERE ticket_id=?", tk[0].id).n, 2);
  s.run("INSERT INTO user_tags(user_id,tag,created_at) VALUES(9,'VIP',0)");
  assert.throws(() => s.run("INSERT INTO user_tags(user_id,tag,created_at) VALUES(9,'vip',0)"), /UNIQUE|PRIMARY/, "tags are case-insensitive");
  assert.throws(() => s.run("INSERT INTO tickets(user_id,status,created_at,updated_at) VALUES(9,'weird',0,0)"), /CHECK/);
  s.close();
  const s2 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 8) });
  assert.deepEqual(s2.migration.applied, []); s2.close();
  /* idempotent: run again on a database that already has it — no second ticket */
  const db = new DatabaseSync(file);
  M.MIGRATIONS.find((m) => m.v === 8).up(db, {});
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n, 2);
  db.close();
});

test("migration 9: a phase-4A database gets broadcasts, broadcast_targets and the gate columns; existing users count as activated (no late invite reward)", () => {
  const dir = tmp(), file = path.join(dir, "bot.db");
  const s0 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 8) });
  s0.run("INSERT INTO users(id,username,first_name,credits,created_at,last_seen,ref_by) VALUES(9,'u9','U',5,1700000000,0,NULL),(10,'u10','V',0,1700000500,0,9)");
  assert.equal(M.current(s0.db), 8); assert.ok(!cols(s0.db, "users").includes("activated_at"));
  s0.close();
  const s = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 9) });
  assert.deepEqual(s.migration.applied, [9]);
  assert.ok(s.migration.backup && /bot-pre-v9-/.test(s.migration.backup) && fs.existsSync(s.migration.backup), "backup before migrating");
  for (const c of ["lang", "rules_ver", "rules_at", "approval", "approval_at", "approval_by", "activated_at"]) assert.ok(cols(s.db, "users").includes(c), c);
  for (const t of ["broadcasts", "broadcast_targets"]) assert.ok(cols(s.db, t).length, t);
  assert.equal(s.user(9).activated_at, 1700000000); assert.equal(s.user(10).activated_at, 1700000500);
  assert.equal(s.user(10).rules_ver, 0); assert.equal(s.user(10).approval, null); assert.equal(s.user(9).credits, 5);
  s.run("INSERT INTO broadcasts(kind,text,created_at,updated_at) VALUES('text','x',0,0)");
  assert.equal(s.get("SELECT status FROM broadcasts").status, "draft");
  assert.throws(() => s.run("INSERT INTO broadcasts(kind,text,created_at,updated_at) VALUES('sticker','x',0,0)"), /CHECK/);
  s.run("INSERT INTO broadcast_targets(broadcast_id,user_id) VALUES(1,9)");
  assert.throws(() => s.run("INSERT INTO broadcast_targets(broadcast_id,user_id) VALUES(1,9)"), /UNIQUE|PRIMARY/);
  assert.throws(() => s.run("UPDATE broadcast_targets SET status='weird'"), /CHECK/);
  /* a user added later is not activated yet; running the migration again keeps it that way */
  s.run("INSERT INTO users(id,credits,created_at,last_seen) VALUES(11,0,1800000000,0)");
  s.close();
  const s2 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 9) });
  assert.deepEqual(s2.migration.applied, []); s2.close();
  const db = new DatabaseSync(file);
  M.MIGRATIONS.find((m) => m.v === 9).up(db, {});
  assert.equal(db.prepare("SELECT activated_at FROM users WHERE id=11").get().activated_at, null);
  db.close();
});

test("migration 10: a phase-4B database gets admins, roles, invites, login codes, 2FA columns; the audit log gets admin_id / source / ua, is append-only and purgeable only below the floor; orders and broadcasts name the admin", () => {
  const dir = tmp(), file = path.join(dir, "bot.db");
  const s0 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 9) });
  s0.run("INSERT INTO admin_audit(at,actor,action,target) VALUES(1000,'tg:1000','setting.set','x'),(2000,'web:owner','setting.set','y'),(3000,'web-tg:77','key.add','z'),(4000,'system','x.y',NULL)");
  s0.run("INSERT INTO orders(code,user_id,plan_id,method,price,status,created_at,decided_by,reversed_by) VALUES('A1',9,'p','card',100,'reversed',0,'tg:1000','web:owner')");
  s0.run("INSERT INTO broadcasts(kind,text,actor,created_at,updated_at) VALUES('text','x','tg:55',0,0)");
  s0.run("INSERT INTO web_users(username,pass_hash,created_at,pass_changed_at) VALUES('owner','h',0,0)");
  assert.equal(M.current(s0.db), 9);
  s0.close();
  const s = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 10) });
  assert.deepEqual(s.migration.applied, [10]);
  assert.ok(s.migration.backup && /bot-pre-v10-/.test(s.migration.backup), "backup before migrating");
  for (const t of ["admins", "admin_roles", "admin_invites", "admin_logins", "admin_audit_purge"]) assert.ok(cols(s.db, t).length, t);
  for (const c of ["admin_id", "source", "ua"]) assert.ok(cols(s.db, "admin_audit").includes(c), c);
  for (const c of ["totp_secret", "totp_on", "totp_step", "recovery"]) { assert.ok(cols(s.db, "web_users").includes(c), c); assert.ok(cols(s.db, "admins").includes(c), c); }
  assert.ok(cols(s.db, "web_sessions").includes("method"));
  assert.deepEqual(s.all("SELECT id FROM admin_roles ORDER BY id").map((r) => r.id), ["admin", "finance", "operator", "owner", "support"]);
  assert.deepEqual(JSON.parse(s.get("SELECT perms FROM admin_roles WHERE id='owner'").perms), ["*"]);
  const a = s.all("SELECT actor, admin_id, source FROM admin_audit ORDER BY id");
  assert.deepEqual(a.map((r) => [r.admin_id, r.source]), [[1000, "bot"], [null, "panel"], [77, "panel"], [null, "system"]]);
  const o = s.get("SELECT decided_admin, reversed_admin FROM orders");
  assert.equal(o.decided_admin, 1000); assert.equal(o.reversed_admin, null);
  assert.equal(s.get("SELECT admin_id FROM broadcasts").admin_id, 55);
  assert.equal(s.get("SELECT totp_on FROM web_users").totp_on, 0, "the password account keeps working without 2FA");
  /* append-only: no edit, no delete — except rows older than the purge floor (retention) */
  assert.throws(() => s.run("UPDATE admin_audit SET action='forged' WHERE id=1"), /append-only/);
  assert.throws(() => s.run("DELETE FROM admin_audit WHERE id=1"), /append-only/);
  s.run("INSERT INTO admin_audit_purge(before_ms,at,actor) VALUES(2500,0,'system')");
  s.run("DELETE FROM admin_audit WHERE at<2500");
  assert.equal(s.get("SELECT COUNT(*) AS n FROM admin_audit").n, 2);
  assert.throws(() => s.run("DELETE FROM admin_audit"), /append-only/);
  assert.throws(() => s.run("INSERT INTO admins(tg_id,status,added_at,updated_at) VALUES(5,'weird',0,0)"), /CHECK/);
  s.close();
  const s2 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 10) });
  assert.deepEqual(s2.migration.applied, []); s2.close();
  /* idempotent: running it again changes nothing (and the backfill does not touch the append-only log) */
  const db = new DatabaseSync(file);
  M.MIGRATIONS.find((m) => m.v === 10).up(db, {});
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_roles").get().n, 5);
  db.close();
});

test("migration 11: a phase-4C database gets the mini app sessions and uploads; batches and media say where they came from (old rows: bot)", () => {
  const dir = tmp(), file = path.join(dir, "bot.db");
  const s0 = new Store(file, { env: ENV, log: quiet, migrations: M.MIGRATIONS.filter((m) => m.v <= 10) });
  s0.run("INSERT INTO batches(user_id,chat_id,opts,created_at) VALUES(5,5,'{}',0)");
  s0.run("INSERT INTO media(user_id,chat_id,file_id,name,created_at) VALUES(5,5,'F1','a.mp4',0)");
  assert.equal(M.current(s0.db), 10);
  s0.close();
  const s = new Store(file, { env: ENV, log: quiet });
  assert.deepEqual(s.migration.applied, [11]);
  assert.ok(s.migration.backup && /bot-pre-v11-/.test(s.migration.backup), "backup before migrating");
  for (const c of ["hash", "user_id", "csrf", "expires_at", "last_at"]) assert.ok(cols(s.db, "app_sessions").includes(c), c);
  for (const c of ["id", "user_id", "kind", "size", "offset", "path", "target", "status"]) assert.ok(cols(s.db, "app_uploads").includes(c), c);
  assert.equal(s.get("SELECT src FROM batches").src, "bot");
  assert.equal(s.get("SELECT src FROM media").src, "bot");
  assert.throws(() => s.run("INSERT INTO app_uploads(id,user_id,kind,name,size,path,created_at,updated_at) VALUES('u',1,'weird','a',1,'/x',0,0)"), /CHECK/);
  s.close();
  const db = new DatabaseSync(file);
  M.MIGRATIONS.find((m) => m.v === 11).up(db, {});
  assert.ok(cols(db, "batches").includes("src"));
  db.close();
});
