/* Providers, their keys and the model catalog (tables of migration 4), and the key pool the engine and speech to text
   draw from.

   Providers: the five built-in ones (DeepSeek, OpenAI, Gemini, Groq, OpenRouter: ZLLM.PRESETS) and any number of custom
   ones (type "openai" = any OpenAI-compatible API, "gemini" = Google's Gemini API through its OpenAI-compatible endpoint,
   with the native model list and the x-goog-api-key header). Each: base URL override, extra headers (a value that looks
   secret is stored encrypted), timeout, enabled, notes and a rotation strategy for its keys:
     fill     — «اولی تا تمام شدن»: the first usable key by priority until it fails (the old behaviour)
     rr       — «به‌نوبت»: the next usable key each request
     weighted — «وزنی»: a usable key at random in proportion to its weight

   Keys: many per provider, each optionally limited to some models; label, priority (smaller = first), weight, daily
   request and token caps (0 = none, the day of PANEL_TZ), enabled; a state: ok, cooling until (after a 429 or an empty
   quota, for key_cooldown_min), disabled (a 401, or a 403 that says the key is invalid; the Persian reason is kept); the
   last error and time; usage per day and model (key_usage) and totals. A key is decrypted only at the moment of use.

   Every model request goes through fetchFor(provider): it applies the provider timeout, knows which key a request used
   (its Authorization / x-goog-api-key header), and records the answer on that key (usage, error, state).

   Every write takes `who` (audit.js) and leaves an entry in admin_audit. */
"use strict";
const crypto = require("node:crypto");
const { ZLLM, ZFC } = require("./shared");
const { Audit } = require("./audit");
const { Vault } = require("./secrets");

const BUILTIN = Object.keys(ZLLM.PRESETS);
const STRATEGIES = { fill: "اولی تا تمام شدن", rr: "به‌نوبت", weighted: "وزنی" };
const ROLES = { translate: "ترجمه", stt: "گفتار به متن", proofread: "بازبینی متن", tts: "متن به گفتار" };
const TYPES = { openai: "سازگار با OpenAI", gemini: "Gemini" };
const ID_RE = /^[a-z][a-z0-9_-]{1,31}$/;
const RESERVED = ["local", "custom_new", "new"];
const TZ = process.env.PANEL_TZ || "Asia/Tehran";

function nowS() { return Math.floor(Date.now() / 1000); }
function fp(k) { return crypto.createHash("sha256").update(String(k)).digest("hex").slice(0, 16); }
function last4(k) { k = String(k || ""); return k.slice(k.length > 8 ? -4 : -2); }
function jparse(v, d) { try { const x = JSON.parse(v); return x == null ? d : x; } catch { return d; } }
let DAYF = null;
try { DAYF = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }); } catch { DAYF = null; }
/* the calendar day of the panel's clock, YYYY-MM-DD (daily caps and the usage table use it) */
function dayOf(ms) { const d = new Date(ms == null ? Date.now() : ms); return DAYF ? DAYF.format(d) : d.toISOString().slice(0, 10); }
function daysBack(n, ms) { const out = []; const t = ms == null ? Date.now() : ms; for (let i = 0; i < n; i++) out.push(dayOf(t - i * 86400000)); return [...new Set(out)]; }
function faNum(n) { return String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]); }

/* a header whose name or value looks like a credential is stored encrypted */
function secretHeader(name, value) { return /auth|key|token|secret|cookie|pass|signature/i.test(name) || /^(sk|gsk|Bearer\s)/i.test(String(value)) || (String(value).length >= 24 && /^[A-Za-z0-9_\-.=+/]+$/.test(String(value)) && /\d/.test(value)); }
/* "Name: value" lines → {name: value}; a bad line throws a Persian error */
function parseHeaders(text) {
  const out = {};
  String(text || "").split("\n").map((l) => l.trim()).filter(Boolean).forEach((l) => {
    const i = l.indexOf(":");
    if (i < 1) throw new Error("هر خط هدر: «نام: مقدار»");
    const k = l.slice(0, i).trim(), v = l.slice(i + 1).trim();
    if (!/^[A-Za-z0-9-]{1,64}$/.test(k)) throw new Error("نام هدر «" + k + "» درست نیست.");
    if (/^(host|content-length|content-type|authorization)$/i.test(k)) throw new Error("هدر «" + k + "» را خود ربات می‌فرستد.");
    out[k] = v;
  });
  return out;
}

/* a provider answer on one key → what happens to the key: {state, reason} | null.
   401 → disabled; 403 that says the key is invalid (not a region or model refusal) → disabled; 402 / quota → cooling;
   429 → cooling (key_cooldown_min); a busy model (503 high demand) or a server error is not the key's fault. */
function keyVerdict(status, text) {
  const t = String(text || "").slice(0, 2000);
  if (status === 401) return { state: "disabled", reason: "کلید نامعتبر است (۴۰۱): سرویس کلید را نپذیرفت. کلید را بررسی یا عوض کنید." };
  if (status === 403 && /invalid.{0,20}(api.?)?key|api.?key.{0,20}(invalid|not valid|expired|revoked)|incorrect api key|API_KEY_INVALID|unauthenticated|key.{0,10}(disabled|suspended)|account.{0,20}(deactivated|disabled|suspended)/i.test(t) && !/location|region|country|territor/i.test(t))
    return { state: "disabled", reason: "کلید نامعتبر یا غیرفعال است (۴۰۳): " + t.replace(/\s+/g, " ").slice(0, 120) };
  if (status === 403) return null; // a region block or a model this key may not use: not the key's fault, nothing to rest
  if (ZFC.ovlHit(status, t)) return null;
  if (status === 402 || ZFC.quotaHit(status, t)) return { state: "cooling", reason: "سهمیه یا اعتبار کلید تمام شده" };
  if (status === 429) return { state: "cooling", reason: "محدودیت تعداد درخواست (۴۲۹)" };
  return null;
}

class Pool {
  /* store: Store · settings: Settings (key_cooldown_min, model_prices) · o: { random, now } for tests */
  constructor(store, settings, o = {}) {
    this.store = store; this.settings = settings; this.audit = new Audit(store);
    this.rr = {};               // provider → round-robin counter
    this.byPlain = new Map();   // plaintext key → key id (filled when a key is decrypted for use)
    this.random = o.random || Math.random;
    this.now = o.now || (() => Date.now());
  }
  get vault() { return this.store.vault; }
  enc(v) { return this.vault ? this.vault.encrypt(v) : v; }
  dec(v) { return this.vault ? this.vault.decrypt(v) : String(v || ""); }
  cooldownMs() { const n = Number(this.settings && this.settings.get("key_cooldown_min")); return (Number.isFinite(n) && n > 0 ? n : 60) * 60000; }

  /* ================= providers ================= */
  row(id) { return this.store.get("SELECT * FROM providers WHERE id=?", String(id || "")); }
  /* a provider row → what the panel shows (headers masked, never decrypted) */
  view(r) {
    if (!r) return null;
    const H = jparse(r.headers, {}), preset = ZLLM.PRESETS[r.id];
    const headers = Object.entries(H).map(([k, v]) => ({ name: k, secret: Vault.isEnc(v), shown: Vault.isEnc(v) ? "…" + last4(this.dec(v)) : v }));
    return {
      id: r.id, name: r.name, type: r.type, builtin: !!r.builtin, base: r.base, defaultBase: preset ? preset.base : r.type === "gemini" ? ZLLM.PRESETS.gemini.base : "",
      effectiveBase: this.baseOf(r), headers, timeout: r.timeout_sec, enabled: !!r.enabled, notes: r.notes, strategy: r.strategy, sort: r.sort,
      created_at: r.created_at, updated_at: r.updated_at
    };
  }
  baseOf(r) { if (!r) return ""; const preset = ZLLM.PRESETS[r.id]; return String(r.base || (preset && preset.base) || (r.type === "gemini" ? ZLLM.PRESETS.gemini.base : "")).trim().replace(/\/+$/, ""); }
  list() { return this.store.all("SELECT * FROM providers ORDER BY sort, id").map((r) => this.view(r)); }
  ids() { return this.store.all("SELECT id FROM providers ORDER BY sort, id").map((r) => r.id); }
  has(id) { return !!this.row(id); }
  /* {base, headers (decrypted), timeoutMs, type, enabled} for a request — null when the provider does not exist */
  profile(id) {
    const r = this.row(id);
    if (!r) return null;
    const H = {};
    for (const [k, v] of Object.entries(jparse(r.headers, {}))) H[k] = this.dec(v);
    return { id: r.id, type: r.type, base: this.baseOf(r), headers: H, timeoutMs: (Number(r.timeout_sec) || 0) * 1000, enabled: !!r.enabled, strategy: r.strategy };
  }
  /* create or update. p: {id, name, type, base, headers (object, or text "Name: value" lines; a value "…" keeps the stored
     one), timeout, enabled, notes, strategy} */
  saveProvider(p, who) {
    const id = String(p.id || "").trim().toLowerCase(), old = this.row(id), t = nowS();
    if (!old) {
      if (!ID_RE.test(id) || RESERVED.includes(id)) throw new Error("شناسهٔ سرویس: ۲ تا ۳۲ حرف کوچک انگلیسی، عدد، ‎-‎ یا ‎_‎ و با حرف شروع شود.");
    }
    const type = p.type != null ? String(p.type) : old ? old.type : "openai";
    if (!TYPES[type]) throw new Error("نوع سرویس: openai یا gemini.");
    if (old && old.builtin && type !== old.type) throw new Error("نوع سرویس داخلی عوض نمی‌شود.");
    const base = p.base != null ? String(p.base).trim().replace(/\/+$/, "") : old ? old.base : "";
    if (base && !/^https?:\/\/[^\s]+$/i.test(base)) throw new Error("آدرس پایه باید با http:// یا https:// شروع شود.");
    if (!base && !(old && old.builtin) && type !== "gemini") throw new Error("سرویس سفارشی آدرس پایه لازم دارد.");
    const strategy = p.strategy != null ? String(p.strategy) : old ? old.strategy : "fill";
    if (!STRATEGIES[strategy]) throw new Error("روش چرخش: fill، rr یا weighted.");
    const timeout = p.timeout != null && p.timeout !== "" ? Math.round(Number(p.timeout)) : old ? old.timeout_sec : 0;
    if (!Number.isFinite(timeout) || timeout < 0 || timeout > 3600) throw new Error("مهلت پاسخ بین ۰ (پیش‌فرض) و ۳۶۰۰ ثانیه.");
    const name = p.name != null ? String(p.name).trim().slice(0, 60) : old ? old.name : id;
    if (!name) throw new Error("نام سرویس را بنویسید.");
    let headers = old ? jparse(old.headers, {}) : {};
    if (p.headers != null) {
      const want = typeof p.headers === "string" ? parseHeaders(p.headers) : p.headers, next = {};
      for (const [k, v] of Object.entries(want)) {
        const prev = Object.keys(headers).find((x) => x.toLowerCase() === k.toLowerCase());
        if (/^…/.test(String(v)) && prev) { next[k] = headers[prev]; continue; }
        next[k] = secretHeader(k, v) ? this.enc(String(v)) : String(v);
      }
      headers = next;
    }
    const row = {
      name, type, base, headers: JSON.stringify(headers), timeout_sec: timeout,
      enabled: p.enabled != null ? (p.enabled ? 1 : 0) : old ? old.enabled : 1,
      notes: p.notes != null ? String(p.notes).slice(0, 500) : old ? old.notes : "", strategy
    };
    if (old) {
      this.store.run("UPDATE providers SET name=?, type=?, base=?, headers=?, timeout_sec=?, enabled=?, notes=?, strategy=?, updated_at=? WHERE id=?", row.name, row.type, row.base, row.headers, row.timeout_sec, row.enabled, row.notes, row.strategy, t, id);
    } else {
      const sort = (this.store.get("SELECT COALESCE(MAX(sort),0) AS s FROM providers").s || 0) + 1;
      this.store.run("INSERT INTO providers(id,name,type,builtin,base,headers,timeout_sec,enabled,notes,strategy,sort,created_at,updated_at) VALUES(?,?,?,0,?,?,?,?,?,?,?,?,?)", id, row.name, row.type, row.base, row.headers, row.timeout_sec, row.enabled, row.notes, row.strategy, sort, t, t);
    }
    this.audit.log(who, old ? "provider.update" : "provider.add", id, old ? this.auditRow(old) : undefined, this.auditRow(this.row(id)));
    return this.view(this.row(id));
  }
  auditRow(r) { if (!r) return null; const o = Object.assign({}, r); o.headers = jparse(r.headers, {}); delete o.created_at; delete o.updated_at; return o; }
  deleteProvider(id, who) {
    const r = this.row(id);
    if (!r) throw new Error("چنین سرویسی نیست.");
    if (r.builtin) throw new Error("سرویس داخلی حذف نمی‌شود؛ می‌توانید خاموشش کنید.");
    const used = this.store.all("SELECT id FROM catalog WHERE provider_id=?", id).map((x) => x.id);
    if (used.length) throw new Error("این سرویس در کاتالوگ مدل‌ها به کار رفته (" + used.join("، ") + "). اول آن مدل‌ها را عوض یا حذف کنید.");
    const keys = this.store.all("SELECT id, label, last4 FROM provider_keys WHERE provider_id=?", id);
    this.store.run("DELETE FROM providers WHERE id=?", id);
    this.audit.log(who, "provider.delete", id, Object.assign(this.auditRow(r), { keys: keys.map((k) => k.label + " …" + k.last4) }), null);
  }

  /* ================= keys ================= */
  keyRow(id) { return this.store.get("SELECT * FROM provider_keys WHERE id=?", Number(id)); }
  /* a key row → what the panel and the API show; never the key (mask …last4) */
  keyView(r, now) {
    now = now || this.now();
    const st = this.stateOf(r, now), today = this.todayOf(r.id);
    return {
      id: r.id, provider: r.provider_id, label: r.label, mask: "…" + r.last4, source: r.source, priority: r.priority, weight: r.weight,
      models: jparse(r.models, []), dailyReqCap: r.daily_req_cap, dailyTokCap: r.daily_tok_cap, enabled: !!r.enabled,
      state: st, until: st === "cooling" ? r.cool_until : 0, reason: r.disabled_reason || "",
      error: r.last_error_at ? { at: r.last_error_at, status: r.last_status || 0, msg: r.last_error || "" } : null, okAt: r.last_ok_at || 0,
      today, capped: this.capped(r, today), total: { req: r.total_req, err: r.total_err, tokIn: r.total_tok_in, tokOut: r.total_tok_out, usd: r.total_usd }
    };
  }
  stateOf(r, now) { if (r.state === "cooling" && r.cool_until <= (now || this.now())) return "ok"; return r.state; }
  todayOf(keyId) {
    const r = this.store.get("SELECT COALESCE(SUM(req),0) AS req, COALESCE(SUM(err),0) AS err, COALESCE(SUM(tok_in),0) AS tin, COALESCE(SUM(tok_out),0) AS tout, COALESCE(SUM(usd),0) AS usd FROM key_usage WHERE key_id=? AND day=?", keyId, dayOf(this.now()));
    return { req: r.req, err: r.err, tokIn: r.tin, tokOut: r.tout, usd: r.usd };
  }
  capped(r, today) {
    today = today || this.todayOf(r.id);
    if (r.daily_req_cap > 0 && today.req >= r.daily_req_cap) return "req";
    if (r.daily_tok_cap > 0 && today.tokIn + today.tokOut >= r.daily_tok_cap) return "tok";
    return "";
  }
  keys(providerId) { return this.store.all("SELECT * FROM provider_keys WHERE provider_id=? ORDER BY priority, id", providerId).map((r) => this.keyView(r)); }
  allKeys() { return this.store.all("SELECT k.* FROM provider_keys k JOIN providers p ON p.id=k.provider_id ORDER BY p.sort, p.id, k.priority, k.id").map((r) => this.keyView(r)); }
  /* o: {label, priority, weight, models: [ids] | "a, b", dailyReqCap, dailyTokCap, enabled, source} */
  keyFields(o, old) {
    const out = {};
    const int = (v, name, max) => { const n = Math.round(Number(String(v).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)))); if (!Number.isFinite(n) || n < 0 || n > max) throw new Error("«" + name + "» باید عددی بین ۰ و " + faNum(max) + " باشد."); return n; };
    if (o.label != null) out.label = String(o.label).trim().slice(0, 60);
    if (o.priority != null && o.priority !== "") out.priority = int(o.priority, "اولویت", 1000);
    if (o.weight != null && o.weight !== "") out.weight = int(o.weight, "وزن", 1000);
    if (o.dailyReqCap != null && o.dailyReqCap !== "") out.daily_req_cap = int(o.dailyReqCap, "سقف درخواست روزانه", 1e9);
    if (o.dailyTokCap != null && o.dailyTokCap !== "") out.daily_tok_cap = int(o.dailyTokCap, "سقف توکن روزانه", 1e12);
    if (o.enabled != null) out.enabled = o.enabled ? 1 : 0;
    if (o.models != null) {
      const list = (Array.isArray(o.models) ? o.models : String(o.models).split(/[\s,،]+/)).map((x) => String(x).trim()).filter(Boolean);
      if (list.some((m) => m.length > 120)) throw new Error("نام مدل خیلی بلند است.");
      out.models = JSON.stringify([...new Set(list)]);
    }
    if (old && out.enabled === 1 && old.state === "disabled") { out.state = "ok"; out.disabled_reason = null; }
    return out;
  }
  addKey(providerId, plain, o = {}, who) {
    const k = ZLLM.cleanTok(plain);
    if (!this.row(providerId)) throw new Error("چنین سرویسی نیست.");
    if (!k || /\s/.test(k) || k.length > 4096) throw new Error("کلید را بدون فاصله بفرستید.");
    const f = fp(k);
    if (this.store.get("SELECT 1 FROM provider_keys WHERE provider_id=? AND fp=?", providerId, f)) throw new Error("این کلید از قبل برای این سرویس هست.");
    const x = this.keyFields(o), t = nowS();
    const pr = x.priority != null ? x.priority : (this.store.get("SELECT COALESCE(MAX(priority),0) AS p FROM provider_keys WHERE provider_id=?", providerId).p || 0) + 1;
    const n = (this.store.get("SELECT COUNT(*) AS n FROM provider_keys WHERE provider_id=?", providerId).n || 0) + 1;
    const r = this.store.run("INSERT INTO provider_keys(provider_id,label,secret,last4,fp,source,priority,weight,models,daily_req_cap,daily_tok_cap,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      providerId, x.label || "کلید " + n, this.enc(k), last4(k), f, o.source || "panel", pr, x.weight != null ? x.weight : 1, x.models || "[]", x.daily_req_cap || 0, x.daily_tok_cap || 0, x.enabled != null ? x.enabled : 1, t, t);
    const id = Number(r.lastInsertRowid);
    this.audit.log(who, "key.add", providerId + "#" + id, undefined, this.keyAudit(this.keyRow(id)));
    return id;
  }
  keyAudit(r) { if (!r) return null; return { provider: r.provider_id, label: r.label, key: "…" + r.last4, priority: r.priority, weight: r.weight, models: jparse(r.models, []), daily_req_cap: r.daily_req_cap, daily_tok_cap: r.daily_tok_cap, enabled: !!r.enabled, state: r.state }; }
  updateKey(id, o, who) {
    const old = this.keyRow(id);
    if (!old) throw new Error("چنین کلیدی نیست.");
    const x = this.keyFields(o, old);
    if (o.secret) { const k = ZLLM.cleanTok(o.secret); if (!k || /\s/.test(k)) throw new Error("کلید را بدون فاصله بفرستید."); x.secret = this.enc(k); x.last4 = last4(k); x.fp = fp(k); x.state = "ok"; x.disabled_reason = null; x.cool_until = 0; }
    const cols = Object.keys(x);
    if (cols.length) this.store.run("UPDATE provider_keys SET " + cols.map((c) => c + "=?").join(", ") + ", updated_at=? WHERE id=?", ...cols.map((c) => x[c]), nowS(), old.id);
    this.audit.log(who, "key.update", old.provider_id + "#" + old.id, this.keyAudit(old), this.keyAudit(this.keyRow(id)));
    return this.keyView(this.keyRow(id));
  }
  /* back to ok: clears cooling and an automatic disable */
  resetKey(id, who) {
    const old = this.keyRow(id);
    if (!old) throw new Error("چنین کلیدی نیست.");
    this.store.run("UPDATE provider_keys SET state='ok', cool_until=0, disabled_reason=NULL, updated_at=? WHERE id=?", nowS(), old.id);
    this.audit.log(who, "key.reset", old.provider_id + "#" + old.id, { state: old.state, reason: old.disabled_reason }, { state: "ok" });
  }
  deleteKey(id, who) {
    const old = this.keyRow(id);
    if (!old) throw new Error("چنین کلیدی نیست.");
    this.store.run("DELETE FROM provider_keys WHERE id=?", old.id);
    for (const [p, kid] of this.byPlain) if (kid === old.id) this.byPlain.delete(p);
    this.audit.log(who, "key.delete", old.provider_id + "#" + old.id, this.keyAudit(old), null);
  }
  plainOf(r) { const k = this.dec(r.secret); if (k) this.byPlain.set(k, r.id); return k; }

  /* ================= the pool: which keys a request may use, in order ================= */
  /* the keys of `providerId` that may serve `model` now, ordered by the provider's strategy; keys that are cooling come
     last (soonest back first) so a provider with only resting keys still answers rather than not at all.
     → [{id, key (plaintext), row}] ; o.peek: no round-robin step */
  usable(providerId, model, o = {}) {
    const prov = this.row(providerId);
    if (!prov || !prov.enabled) return [];
    const now = this.now(), m = String(model || "");
    const rows = this.store.all("SELECT * FROM provider_keys WHERE provider_id=? AND enabled=1 AND state!='disabled' ORDER BY priority, id", providerId)
      .filter((r) => { const ms = jparse(r.models, []); return !ms.length || !m || ms.includes(m) || ms.includes(ZLLM.cleanTok(m).replace(/^models\//, "")); })
      .filter((r) => !this.capped(r));
    const ready = rows.filter((r) => this.stateOf(r, now) === "ok"), cooling = rows.filter((r) => this.stateOf(r, now) === "cooling").sort((a, b) => a.cool_until - b.cool_until);
    let order = ready;
    if (ready.length > 1 && prov.strategy === "rr") {
      const i = (this.rr[providerId] || 0) % ready.length;
      if (!o.peek) this.rr[providerId] = (this.rr[providerId] || 0) + 1;
      order = ready.slice(i).concat(ready.slice(0, i));
    } else if (ready.length > 1 && prov.strategy === "weighted") {
      const w = ready.map((r) => Math.max(0, r.weight)), sum = w.reduce((a, b) => a + b, 0);
      let pick = 0;
      if (sum > 0) { let x = this.random() * sum; for (let i = 0; i < w.length; i++) { x -= w[i]; if (x < 0) { pick = i; break; } pick = i; } }
      order = [ready[pick]].concat(ready.filter((_, i) => i !== pick));
    }
    return order.concat(cooling).map((r) => ({ id: r.id, key: this.plainOf(r), row: r })).filter((x) => x.key);
  }
  /* can this provider serve requests at all (enabled, one key not disabled)? */
  ready(providerId, model) { return this.usable(providerId, model, { peek: true }).length > 0; }

  /* ================= recording answers ================= */
  /* one answer on key `id`: ok → usage, back to ok from cooling; error → the last error, and the verdict on the key.
     r: {ok, status, text, model, usage: {in, out}, ms} */
  note(id, r) {
    const k = this.keyRow(id);
    if (!k) return null;
    const now = this.now(), day = dayOf(now), model = String(r.model || "").slice(0, 120);
    const usage = r.usage || { in: 0, out: 0 }, tin = Math.max(0, Math.round(usage.in || 0)), tout = Math.max(0, Math.round(usage.out || 0));
    const usd = r.ok && (tin || tout) ? ZLLM.usd(model, { in: tin, out: tout }, (this.settings && this.settings.get("model_prices")) || []) : 0;
    this.store.run(`INSERT INTO key_usage(key_id,provider_id,day,model,req,err,tok_in,tok_out,usd,ms) VALUES(?,?,?,?,1,?,?,?,?,?)
      ON CONFLICT(key_id,day,model) DO UPDATE SET req=req+1, err=err+excluded.err, tok_in=tok_in+excluded.tok_in, tok_out=tok_out+excluded.tok_out, usd=usd+excluded.usd, ms=ms+excluded.ms`,
    k.id, k.provider_id, day, model, r.ok ? 0 : 1, tin, tout, usd, Math.max(0, Math.round(r.ms || 0)));
    this.store.run("UPDATE provider_keys SET total_req=total_req+1, total_err=total_err+?, total_tok_in=total_tok_in+?, total_tok_out=total_tok_out+?, total_usd=total_usd+? WHERE id=?", r.ok ? 0 : 1, tin, tout, usd, k.id);
    if (r.ok) {
      this.store.run("UPDATE provider_keys SET last_ok_at=?" + (k.state === "cooling" ? ", state='ok', cool_until=0" : "") + " WHERE id=?", now, k.id);
      return null;
    }
    const key = this.dec(k.secret), msg = String(r.text || r.message || "").replace(/\s+/g, " ").split(key || "\u0000").join("…").slice(0, 200);
    this.store.run("UPDATE provider_keys SET last_status=?, last_error=?, last_error_at=? WHERE id=?", r.status || 0, msg, now, k.id);
    const v = r.status ? keyVerdict(r.status, r.text) : null;
    if (!v) return null;
    if (v.state === "disabled" && k.state !== "disabled") {
      this.store.run("UPDATE provider_keys SET state='disabled', disabled_reason=?, cool_until=0 WHERE id=?", v.reason, k.id);
      this.audit.log({ actor: "system" }, "key.auto_disable", k.provider_id + "#" + k.id, { state: k.state }, { state: "disabled", reason: v.reason, status: r.status });
    } else if (v.state === "cooling" && k.state !== "disabled") {
      this.store.run("UPDATE provider_keys SET state='cooling', cool_until=?, disabled_reason=? WHERE id=?", now + this.cooldownMs(), v.reason, k.id);
    }
    return v;
  }
  /* a fetch for provider `providerId`: the provider timeout, and each answer recorded on the key it was sent with */
  fetchFor(providerId, base, o = {}) {
    const F = base || globalThis.fetch, prof = this.profile(providerId), self = this;
    const tmo = o.timeoutMs != null ? o.timeoutMs : prof ? prof.timeoutMs : 0;
    return async function poolFetch(url, init) {
      init = init || {};
      const key = bearerOf(init.headers), id = key ? self.byPlain.get(key) : null, t0 = Date.now();
      let model = "";
      try { if (typeof init.body === "string") model = String(JSON.parse(init.body).model || ""); else if (init.body && typeof init.body.get === "function") model = String(init.body.get("model") || ""); } catch { model = ""; }
      let ctl = null, timer = null, init2 = init;
      if (tmo > 0) {
        ctl = new AbortController();
        if (init.signal) { if (init.signal.aborted) ctl.abort(); else init.signal.addEventListener("abort", () => ctl.abort(), { once: true }); }
        timer = setTimeout(() => { ctl.timedOut = true; ctl.abort(); }, tmo);
        init2 = Object.assign({}, init, { signal: ctl.signal });
      }
      let res;
      try { res = await F(url, init2); }
      catch (e) {
        if (ctl && ctl.timedOut) {
          const te = new Error("ETIMEDOUT: no answer in " + Math.round(tmo / 1000) + " s (provider timeout)"); te.timeout = true;
          if (id) self.note(id, { ok: false, status: 0, text: te.message, model, ms: Date.now() - t0 });
          throw te;
        }
        if (id && !(e && e.name === "AbortError")) self.note(id, { ok: false, status: 0, text: "Network error: " + String((e && e.message) || e), model, ms: Date.now() - t0 });
        throw e;
      } finally { if (timer) clearTimeout(timer); }
      if (id && !o.noRecord) {
        let txt = "";
        try { txt = await res.clone().text(); } catch { txt = ""; }
        let usage = { in: 0, out: 0 };
        if (res.ok) { try { usage = ZLLM.usageOf(JSON.parse(txt)); } catch { /* not JSON */ } }
        self.note(id, { ok: res.ok, status: res.status, text: txt, model, usage, ms: Date.now() - t0 });
      }
      return res;
    };
  }

  /* ================= usage for the dashboard ================= */
  /* days: how many days back (1 = today) → {keys: [{key_id, provider, req, err, tin, tout, usd}], models: [{provider, model, …}], days: [...]} */
  usage(days) {
    const list = daysBack(Math.max(1, days | 0)), q = list.map(() => "?").join(",");
    const keys = this.store.all("SELECT key_id, provider_id AS provider, SUM(req) AS req, SUM(err) AS err, SUM(tok_in) AS tin, SUM(tok_out) AS tout, SUM(usd) AS usd, SUM(ms) AS ms FROM key_usage WHERE day IN (" + q + ") GROUP BY key_id ORDER BY req DESC", ...list);
    const models = this.store.all("SELECT provider_id AS provider, model, SUM(req) AS req, SUM(err) AS err, SUM(tok_in) AS tin, SUM(tok_out) AS tout, SUM(usd) AS usd, SUM(ms) AS ms FROM key_usage WHERE day IN (" + q + ") AND model!='' GROUP BY provider_id, model ORDER BY req DESC", ...list);
    const perDay = this.store.all("SELECT day, SUM(req) AS req, SUM(err) AS err, SUM(usd) AS usd FROM key_usage WHERE day IN (" + q + ") GROUP BY day ORDER BY day", ...list);
    return { keys, models, perDay, days: list };
  }
  /* key health at a glance: counts by state, and the keys that need the admin (disabled, capped, erroring) */
  health() {
    const ks = this.allKeys(), by = { ok: 0, cooling: 0, disabled: 0, off: 0, capped: 0 };
    for (const k of ks) { if (!k.enabled) by.off++; else if (k.capped) by.capped++; else by[k.state]++; }
    return { total: ks.length, by, attention: ks.filter((k) => !k.enabled ? false : k.state !== "ok" || k.capped || (k.error && (!k.okAt || k.error.at > k.okAt))) };
  }

  /* ================= the old settings (providers, stt_custom) as views and writes ================= */
  /* {deepseek: {key: "k1,k2", base?}, …, custom: {base, key}} decrypted — what Settings.providers() used to return */
  legacyProviders() {
    const out = {};
    for (const p of this.store.all("SELECT * FROM providers WHERE id!='sttcustom' ORDER BY sort, id")) {
      const keys = this.store.all("SELECT secret FROM provider_keys WHERE provider_id=? ORDER BY priority, id", p.id).map((r) => this.dec(r.secret)).filter(Boolean);
      if (!keys.length && !(p.id === "custom" && p.base) && !p.base) continue;
      const o = { key: keys.join(",") };
      if (p.base) o.base = p.base;
      out[p.id] = o;
    }
    return out;
  }
  legacySttCustom() {
    const p = this.row("sttcustom");
    if (!p) return {};
    const keys = this.store.all("SELECT secret FROM provider_keys WHERE provider_id='sttcustom' ORDER BY priority, id").map((r) => this.dec(r.secret)).filter(Boolean);
    return { base: p.base, key: keys.join(",") };
  }
  /* the keys of one provider made equal to `raw` ("k1,k2"): keys in both keep their settings, new ones are added, the rest removed */
  syncKeys(providerId, raw, who, keepEnv) {
    const want = ZLLM.keysOf(this.dec(raw || ""));
    const have = this.store.all("SELECT id, fp, source FROM provider_keys WHERE provider_id=?", providerId).filter((h) => !(keepEnv && h.source === "env"));
    const wantFp = want.map(fp);
    for (const h of have) if (!wantFp.includes(h.fp)) this.deleteKey(h.id, who);
    want.forEach((k, i) => { if (!have.some((h) => h.fp === wantFp[i])) this.addKey(providerId, k, { source: "legacy" }, who); });
  }
  /* Settings.set("providers", v): the Telegram admin and the quick key form write this shape */
  setLegacyProviders(v, who) {
    v = v || {};
    this.store.tx(() => {
      for (const id of this.ids().filter((x) => x !== "sttcustom" && x !== "custom")) {
        const p = v[id] && typeof v[id] === "object" ? v[id] : null, row = this.row(id);
        this.syncKeys(id, p ? p.key : "", who, !p); // a provider left out keeps its .env key (it always came back before)
        if (p && p.base != null && String(p.base).replace(/\/+$/, "") !== (row.base || "") && (row.builtin || p.base)) this.saveProvider({ id, base: p.base }, who);
      }
      const c = v.custom;
      if (c && c.base) {
        if (!this.row("custom")) this.saveProvider({ id: "custom", name: "سرویس سفارشی (custom)", type: "openai", base: c.base }, who);
        else if (this.row("custom").base !== String(c.base).replace(/\/+$/, "")) this.saveProvider({ id: "custom", base: c.base }, who);
        this.syncKeys("custom", c.key, who);
      } else if (this.row("custom")) this.syncKeys("custom", "", who);
    });
  }
  setLegacySttCustom(v, who) {
    v = v || {};
    this.store.tx(() => {
      if (v.base) {
        if (!this.row("sttcustom")) this.saveProvider({ id: "sttcustom", name: "گفتار به متن سفارشی (sttcustom)", type: "openai", base: v.base, notes: "فقط گفتار به متن" }, who);
        else if (this.row("sttcustom").base !== String(v.base).replace(/\/+$/, "")) this.saveProvider({ id: "sttcustom", base: v.base }, who);
        this.syncKeys("sttcustom", v.key || "", who);
      } else if (this.row("sttcustom")) {
        this.syncKeys("sttcustom", "", who);
        this.store.run("UPDATE providers SET base='' WHERE id='sttcustom'");
        if (!this.store.get("SELECT 1 FROM catalog WHERE provider_id='sttcustom' OR fallbacks LIKE '%\"sttcustom\"%'")) this.deleteProvider("sttcustom", who);
      }
    });
  }
  /* .env seeds (DEEPSEEK_API_KEY …): added once per value to an empty built-in provider (removing it in the panel sticks) */
  seedEnv(seeds) {
    for (const [id, val] of Object.entries(seeds || {})) {
      const k = ZLLM.cleanTok(val);
      if (!k || !BUILTIN.includes(id) || !this.row(id)) continue;
      const mark = "seed:" + id, f = fp(k);
      if (this.store.kvGet(mark, "") === f) continue;
      this.store.kvSet(mark, f);
      if (this.store.get("SELECT 1 FROM provider_keys WHERE provider_id=?", id)) continue;
      try { this.addKey(id, k, { label: "از ‎.env‎", source: "env" }, { actor: "system" }); } catch { /* already there */ }
    }
  }
}

/* the key a request carries: Authorization: Bearer …, or x-goog-api-key (Gemini) */
function bearerOf(h) {
  if (!h) return "";
  const get = (n) => (typeof h.get === "function" ? h.get(n) : h[Object.keys(h).find((k) => k.toLowerCase() === n)]) || "";
  const m = /^Bearer\s+(\S+)/i.exec(String(get("authorization") || ""));
  return m ? m[1] : String(get("x-goog-api-key") || "").trim();
}

module.exports = { Pool, BUILTIN, STRATEGIES, ROLES, TYPES, ID_RE, keyVerdict, parseHeaders, secretHeader, dayOf, daysBack, bearerOf, fp, last4 };
