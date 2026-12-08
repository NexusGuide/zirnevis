/* Provider API keys at rest: AES-256-GCM with a master key from ZBOT_MASTER_KEY (base64 of 32 bytes, written to .env by
   deploy/install.sh). Without it, DATA_DIR/master.key (mode 0600) is generated once and used, with a Persian warning in
   the log. A secret in SQLite looks like "enc:v1:<base64url(iv 12 B | tag 16 B | ciphertext)>"; it is decrypted only
   when a key is used (Settings.providers(), Settings.sttCustom()) and is shown masked (…last4) everywhere.

   Decryption tries every key of the keyring (ZBOT_MASTER_KEY first, then master.key), so an install that generated
   master.key before .env got a key keeps working; new values are encrypted with the first key. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PREFIX = "enc:v1:";
const AAD = Buffer.from("zbot-secret-v1");
const KEY_FILE = "master.key";
/* the settings whose `.key` fields are secrets: providers = {name: {key, base?}}, stt_custom = {base, key} */
const SECRET_SETTINGS = ["providers", "stt_custom"];

function parseKey(v) {
  const s = String(v || "").trim();
  if (!s) return null;
  let b = null;
  try { b = Buffer.from(s, "base64"); } catch { b = null; }
  if (!b || b.length !== 32) throw new Error("ZBOT_MASTER_KEY باید base64 یک کلید ۳۲ بایتی باشد (openssl rand -base64 32).");
  return b;
}

const cache = new Map();
/* the keyring for a data dir: [primary, …others]; dataDir null (an in-memory test store) → env key or one random key per process */
function keyring({ dataDir, env = process.env, log = (m) => console.warn(m) } = {}) {
  const ck = (dataDir || ":memory:") + "|" + (env.ZBOT_MASTER_KEY || "");
  if (cache.has(ck)) return cache.get(ck);
  const ring = [];
  const envKey = parseKey(env.ZBOT_MASTER_KEY);
  if (envKey) ring.push(envKey);
  const file = dataDir ? path.join(dataDir, KEY_FILE) : null;
  if (file && fs.existsSync(file)) {
    try { const k = parseKey(fs.readFileSync(file, "utf8")); if (k && !ring.some((x) => x.equals(k))) ring.push(k); }
    catch (e) { log("⚠️ فایل " + file + " خوانده نشد: " + e.message); }
  }
  if (!ring.length) {
    const k = crypto.randomBytes(32);
    if (file) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, k.toString("base64") + "\n", { mode: 0o600 });
      try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
      log("⚠️ ZBOT_MASTER_KEY تنظیم نشده؛ کلید اصلی رمزگذاری در " + file + " ساخته شد. از این فایل (یا مقدارش در ‎.env‎ به نام ZBOT_MASTER_KEY) نسخهٔ امن نگه دارید: بدون آن کلیدهای سرویس‌ها در پشتیبان‌ها باز نمی‌شوند.");
    }
    ring.push(k);
  }
  cache.set(ck, ring);
  return ring;
}

class Vault {
  constructor(ring, log) { this.ring = ring; this.log = log || (() => {}); this.failed = 0; }
  static isEnc(v) { return typeof v === "string" && v.startsWith(PREFIX); }
  encrypt(plain) {
    const s = String(plain == null ? "" : plain);
    if (!s || Vault.isEnc(s)) return s;
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", this.ring[0], iv);
    c.setAAD(AAD);
    const ct = Buffer.concat([c.update(s, "utf8"), c.final()]);
    return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
  }
  /* a stored value → plaintext; a plaintext value (never migrated) is returned as is; a value no key opens → "" */
  decrypt(v) {
    if (!Vault.isEnc(v)) return v == null ? "" : String(v);
    const raw = Buffer.from(v.slice(PREFIX.length), "base64url");
    if (raw.length < 29) { this.failed++; return ""; }
    const iv = raw.subarray(0, 12), tag = raw.subarray(12, 28), ct = raw.subarray(28);
    for (const k of this.ring) {
      try {
        const d = crypto.createDecipheriv("aes-256-gcm", k, iv);
        d.setAAD(AAD); d.setAuthTag(tag);
        return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
      } catch { /* the next key */ }
    }
    if (!this.failed++) this.log("⚠️ یک کلید سرویس با کلید اصلی فعلی باز نشد (ZBOT_MASTER_KEY عوض شده؟). آن کلید را در پنل دوباره وارد کنید.");
    return "";
  }
  /* a setting value with its `.key` fields encrypted (seal) or decrypted (open) */
  seal(name, v) { return mapKeys(name, v, (k) => this.encrypt(k)); }
  open(name, v) { return mapKeys(name, v, (k) => this.decrypt(k)); }
}

function mapKeys(name, v, fn) {
  if (!v || typeof v !== "object") return v;
  const out = JSON.parse(JSON.stringify(v));
  if (name === "providers") { for (const p of Object.keys(out)) if (out[p] && typeof out[p] === "object" && out[p].key) out[p].key = fn(out[p].key); }
  else if (name === "stt_custom") { if (out.key) out.key = fn(out.key); }
  return out;
}
/* true when a setting value still has a plaintext key in it */
function hasPlain(name, v) {
  let plain = false;
  mapKeys(name, v, (k) => { if (!Vault.isEnc(k)) plain = true; return k; });
  return plain;
}

/* encrypt the plaintext keys of a database's settings table in place (a DatabaseSync handle) → how many rows changed */
function sealSettings(db, vault) {
  let n = 0;
  for (const name of SECRET_SETTINGS) {
    const r = db.prepare("SELECT value FROM settings WHERE key=?").get(name);
    if (!r) continue;
    let v; try { v = JSON.parse(r.value); } catch { continue; }
    if (!hasPlain(name, v)) continue;
    db.prepare("UPDATE settings SET value=? WHERE key=?").run(JSON.stringify(vault.seal(name, v)), name);
    n++;
  }
  return n;
}
/* the same for a database file (a backup): no plaintext key may stay on disk or leave through a download */
function sealFile(file, vault) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;");
    const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").get();
    const n = has ? sealSettings(db, vault) : 0;
    if (n) db.exec("VACUUM"); // no old page with the plaintext stays in the file
    return n;
  } finally { db.close(); }
}

/* …last4 (and the count when the field holds several keys); never the whole key */
function mask(k) {
  const keys = String(k || "").split(/[\s,]+/).filter(Boolean);
  if (!keys.length) return "—";
  const one = (x) => "…" + x.slice(x.length > 8 ? -4 : -2);
  return keys.length > 1 ? one(keys[0]) + " (" + keys.length.toLocaleString("fa-IR") + " کلید: " + keys.map(one).join("، ") + ")" : one(keys[0]);
}

module.exports = { Vault, keyring, parseKey, sealSettings, sealFile, hasPlain, mask, PREFIX, SECRET_SETTINGS, KEY_FILE };
