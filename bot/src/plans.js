/* Sales plans and what they entitle (migration 5). Nothing is hardcoded: the admin defines every plan in the panel —
   name, description, price (integer toman), optional Stars price, duration in days, and for every quota of QUOTAS and
   every feature of FEATURES whether the plan includes it and its limit (empty = unlimited), the catalog models it may
   use, enabled and order; a user can have a special price for a plan (plan_prices).

   A purchase (an approved receipt, the wallet, Stars, or an admin's grant) creates a subscription: a snapshot of the
   plan's quotas, features and models at that moment, from starts_at to ends_at, so a later edit of the plan does not
   change what someone already bought. Usage is a ledger too (quota_events, UNIQUE idempotency key per job and metric):
   consume() before a job starts, release() when it fails, so a retry never counts twice.

   Quota kinds: period (for the whole subscription), day (per day, panel time zone), each (a limit on one file or one
   job), concurrent (jobs running at once). For period/day quotas «off» means the plan does not cover it; for each /
   concurrent quotas «off» means the plan sets no limit of its own (the bot's global limits still apply).

   Which catalog model each role uses and the quality settings (review pass, line rules, batch size, temperature,
   thinking, retries, speech chunking, file limits, burn-in quality, queue priority…) are the plan's `config`
   (migration 7), resolved by planconf.js: a user's special override > the plan > the global settings.

   The model catalog's «plans» visibility (phase 1) is answered here: an entry with visibility "plans" is shown to users
   with an active subscription of one of its plans. */
"use strict";
const { Audit } = require("./audit");
const J = require("./jalali");
const { UserError, toman } = require("./wallet");

function nowS() { return Math.floor(Date.now() / 1000); }
function jparse(v, d) { try { const x = JSON.parse(v); return x == null ? d : x; } catch { return d; } }
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

/* key → {t: title, u: unit, k: kind, h: help, live: enforced today (false = stored for a later phase)} */
const QUOTAS = {
  sub_files: { t: "ترجمهٔ فایل زیرنویس", u: "فایل", k: "period", live: true },
  sub_lines: { t: "خط زیرنویس ترجمه‌شده", u: "خط", k: "period", live: true },
  sub_chars: { t: "نویسهٔ متن اصلی زیرنویس", u: "نویسه", k: "period", live: true },
  media_min: { t: "دقیقهٔ ویدیو/صدا به زیرنویس", u: "دقیقه", k: "period", live: true },
  tokens: { t: "توکن مدل (ورودی + خروجی)", u: "توکن", k: "period", live: true, h: "پس از هر کار کم می‌شود؛ کار تازه فقط وقتی شروع می‌شود که چیزی مانده باشد." },
  jobs_day: { t: "تعداد کار در روز", u: "کار", k: "day", live: true },
  media_min_day: { t: "دقیقهٔ ویدیو/صدا در روز", u: "دقیقه", k: "day", live: true },
  max_file_kb: { t: "بیشترین حجم هر فایل زیرنویس", u: "KB", k: "each", live: true },
  max_lines: { t: "بیشترین خط هر فایل", u: "خط", k: "each", live: true },
  max_batch: { t: "بیشترین فایل در یک دسته", u: "فایل", k: "each", live: true },
  max_media_min: { t: "بیشترین مدت هر ویدیو/صدا", u: "دقیقه", k: "each", live: true },
  max_media_mb: { t: "بیشترین حجم هر ویدیو/صدا", u: "MB", k: "each", live: true },
  concurrency: { t: "کار هم‌زمان", u: "کار", k: "concurrent", live: true }
};
/* key → {t, type: bool | list, opts (for lists), live} */
const FEATURES = {
  sub_translate: { t: "ترجمهٔ فایل زیرنویس", type: "bool", live: true },
  media_src: { t: "ویدیو/صدا ← زیرنویس زبان اصلی", type: "bool", live: true },
  media_fa: { t: "ویدیو/صدا ← زیرنویس فارسی", type: "bool", live: true },
  glossary: { t: "واژه‌نامهٔ مجموعه", type: "bool", live: true },
  tones: { t: "لحن‌ها (خالی = همه)", type: "list", live: true, h: "شناسهٔ لحن‌ها با ویرگول، مثلاً natural, formal" },
  api: { t: "ترجمه از برنامه (API)", type: "bool", live: false },
  speakers: { t: "برچسب گوینده", type: "bool", live: true },
  burn_in: { t: "چسباندن زیرنویس روی ویدیو", type: "bool", live: true },
  dubbing: { t: "دوبله", type: "bool", live: true },
  ocr: { t: "زیرنویس از تصویر (OCR)", type: "bool", live: true },
  export_formats: { t: "قالب‌های خروجی جز SRT (خالی = همه)", type: "list", live: true, h: "مثلاً vtt, ass, txt — خاموش = فقط SRT" },
  target_langs: { t: "زبان‌های مقصد جز فارسی (خالی = همه)", type: "list", live: true, h: "کد زبان‌ها، مثلاً en, ar — خاموش = فقط فارسی" },
  priority: { t: "صف با اولویت", type: "bool", live: false }
};
const KIND_FA = { period: "در کل دوره", day: "در روز", each: "برای هر فایل/کار", concurrent: "هم‌زمان" };

/* the stored shape of quotas / features from anything the panel or JSON sends */
function normQuotas(q) {
  const out = {};
  for (const k of Object.keys(QUOTAS)) {
    const v = q && q[k];
    if (!v) { out[k] = { on: false, limit: null }; continue; }
    const on = v.on === true || v.on === "on" || v.on === 1 || v.on === "1";
    let limit = v.limit;
    if (limit === "" || limit == null || limit === "∞") limit = null;
    else { limit = toman(limit); if (!Number.isSafeInteger(limit) || limit < 0) throw new UserError("«" + QUOTAS[k].t + "»: سقف باید عدد صحیح نامنفی باشد (خالی = نامحدود)."); }
    out[k] = { on, limit };
  }
  return out;
}
function normFeatures(f) {
  const out = {};
  for (const [k, d] of Object.entries(FEATURES)) {
    const v = f && f[k], on = !!v && (v === true || v.on === true || v.on === "on" || v.on === 1 || v.on === "1");
    if (d.type === "list") {
      const raw = v && v.list != null ? v.list : [];
      out[k] = { on, list: (Array.isArray(raw) ? raw : String(raw).split(/[\s,،]+/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 50) };
    } else out[k] = { on };
  }
  return out;
}

class Plans {
  constructor(store, settings) { this.store = store; this.settings = settings; this.audit = (settings && settings.audit) || new Audit(store); }
  get s() { return this.store; }

  /* ---------- plans ---------- */
  row(id) { return this.s.get("SELECT * FROM plans WHERE id=?", String(id || "")); }
  view(r) {
    if (!r) return null;
    return { id: r.id, title: r.title, description: r.description, price: r.price, stars: r.stars, days: r.days, quotas: normQuotas(jparse(r.quotas, {})), features: normFeatures(jparse(r.features, {})),
      models: jparse(r.models, []), badge: r.badge, enabled: !!r.enabled, sort: r.sort, config: jparse(r.config, { models: {}, q: {} }) };
  }
  list(onlyEnabled) { return this.s.all("SELECT * FROM plans" + (onlyEnabled ? " WHERE enabled=1" : "") + " ORDER BY sort, id").map((r) => this.view(r)); }
  get(id) { return this.view(this.row(id)); }
  /* create or update. p: {id, title, description, price, stars, days, quotas, features, models, badge, enabled} */
  save(p, who, create) {
    const id = String(p.id || "").trim(), old = this.row(id);
    if (!ID_RE.test(id)) throw new UserError("شناسهٔ پلن: ۱ تا ۳۲ حرف انگلیسی، عدد، - یا _.");
    if (create && old) throw new UserError("پلنی با این شناسه هست.");
    const prev = old ? this.view(old) : {};
    const title = p.title != null ? String(p.title).trim().slice(0, 60) : prev.title;
    if (!title) throw new UserError("نام پلن را بنویسید.");
    const num = (v, name, d, min) => { if (v == null || v === "") return d; const n = toman(v); if (!Number.isSafeInteger(n) || n < (min || 0)) throw new UserError("«" + name + "» باید عدد صحیح" + (min ? " دست‌کم " + min : " نامنفی") + " باشد."); return n; };
    const price = num(p.price, "قیمت (تومان)", prev.price != null ? prev.price : null, 0);
    if (price == null) throw new UserError("قیمت پلن (تومان) را بنویسید.");
    const stars = num(p.stars, "قیمت Stars", prev.stars || 0, 0), days = num(p.days, "مدت (روز)", prev.days || 30, 1);
    if (days > 3650) throw new UserError("مدت پلن حداکثر ۳۶۵۰ روز.");
    const quotas = p.quotas != null ? normQuotas(p.quotas) : prev.quotas || normQuotas({});
    const features = p.features != null ? normFeatures(p.features) : prev.features || normFeatures({});
    const models = p.models != null ? (Array.isArray(p.models) ? p.models : String(p.models).split(/[\s,،]+/)).map((x) => String(x).trim()).filter(Boolean) : prev.models || [];
    const cat = this.settings && this.settings.catalog;
    if (cat) for (const m of models) if (!cat.get(m)) throw new UserError("مدل «" + m + "» در کاتالوگ نیست.");
    /* per-plan models and quality (planconf.js); the plan's translation model must be one of its allowed models */
    const pcf = this.settings && this.settings.planconf;
    const config = p.config != null ? (pcf ? pcf.normalize(p.config, { prev: prev.config }) : p.config) : prev.config || { models: {}, q: {} };
    const trm = config.models && config.models.translate;
    if (trm && trm.id && models.filter((m) => cat && cat.get(m) && cat.get(m).role === "translate").length && !models.includes(trm.id)) throw new UserError("مدل ترجمهٔ پلن («" + trm.id + "») باید یکی از «مدل‌های مجاز» همین پلن باشد.");
    const row = [title, p.description != null ? String(p.description).slice(0, 1000) : prev.description || "", price, stars, days, JSON.stringify(quotas), JSON.stringify(features), JSON.stringify(models),
      p.badge != null ? String(p.badge).slice(0, 30) : prev.badge || "", p.enabled != null ? (p.enabled === true || p.enabled === "on" || p.enabled === 1 || p.enabled === "1" ? 1 : 0) : old ? old.enabled : 1, JSON.stringify(config)];
    const t = nowS();
    if (old) this.s.run("UPDATE plans SET title=?, description=?, price=?, stars=?, days=?, quotas=?, features=?, models=?, badge=?, enabled=?, config=?, updated_at=? WHERE id=?", ...row, t, id);
    else {
      const sort = (this.s.get("SELECT COALESCE(MAX(sort),0) AS s FROM plans").s || 0) + 1;
      this.s.run("INSERT INTO plans(title,description,price,stars,days,quotas,features,models,badge,enabled,config,sort,created_at,updated_at,id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", ...row, sort, t, t, id);
    }
    this.audit.log(who, old ? "plan.update" : "plan.add", id, old ? prev : undefined, this.get(id));
    return this.get(id);
  }
  delete(id, who) {
    const r = this.row(id);
    if (!r) throw new UserError("چنین پلنی نیست.");
    if (this.s.get("SELECT COUNT(*) AS n FROM orders WHERE plan_id=? AND status IN ('open','submitted')", r.id).n) throw new UserError("این پلن سفارش باز دارد؛ به‌جای حذف خاموشش کنید.");
    this.s.run("DELETE FROM plans WHERE id=?", r.id);
    this.audit.log(who, "plan.delete", r.id, this.view(r), null);
  }
  move(id, dir, who) {
    const list = this.list(), i = list.findIndex((x) => x.id === id), j = i + (dir < 0 ? -1 : 1);
    if (i < 0) throw new UserError("چنین پلنی نیست.");
    if (j < 0 || j >= list.length) return;
    this.s.tx(() => list.forEach((x, k) => this.s.run("UPDATE plans SET sort=? WHERE id=?", k === i ? j + 1 : k === j ? i + 1 : k + 1, x.id)));
    this.audit.log(who, "plan.move", id, null, { dir: dir < 0 ? "up" : "down", swapped: list[j].id });
  }
  /* special per-user prices */
  specialPrices(planId) { return this.s.all("SELECT * FROM plan_prices WHERE plan_id=? ORDER BY user_id", planId); }
  setSpecialPrice(planId, uid, price, who, note) {
    if (!this.row(planId)) throw new UserError("چنین پلنی نیست.");
    const u = Number(uid);
    if (!Number.isSafeInteger(u) || u <= 0) throw new UserError("شناسهٔ عددی کاربر را بنویسید.");
    const old = this.s.get("SELECT price FROM plan_prices WHERE plan_id=? AND user_id=?", planId, u);
    if (price === "" || price == null) {
      this.s.run("DELETE FROM plan_prices WHERE plan_id=? AND user_id=?", planId, u);
      this.audit.log(who, "plan.price_delete", planId + ":" + u, old ? { price: old.price } : null, null);
      return null;
    }
    const n = toman(price);
    if (!Number.isSafeInteger(n) || n < 0) throw new UserError("قیمت ویژه باید عدد صحیح نامنفی (تومان) باشد.");
    this.s.run("INSERT INTO plan_prices(plan_id,user_id,price,note,created_at) VALUES(?,?,?,?,?) ON CONFLICT(plan_id,user_id) DO UPDATE SET price=excluded.price, note=excluded.note", planId, u, n, String(note || "").slice(0, 200), nowS());
    this.audit.log(who, "plan.price_set", planId + ":" + u, old ? { price: old.price } : null, { price: n });
    return n;
  }
  /* what uid pays for plan p (toman) */
  priceFor(uid, p) {
    const r = uid != null && this.s.get("SELECT price FROM plan_prices WHERE plan_id=? AND user_id=?", p.id, uid);
    return r ? r.price : p.price;
  }

  /* ---------- subscriptions ---------- */
  subView(r) {
    if (!r) return null;
    return { id: r.id, userId: r.user_id, planId: r.plan_id, title: r.title, orderId: r.order_id, source: r.source, startsAt: r.starts_at, endsAt: r.ends_at,
      quotas: normQuotas(jparse(r.quotas, {})), features: normFeatures(jparse(r.features, {})), models: jparse(r.models, []), status: r.status, note: r.note };
  }
  /* the subscriptions in force now, the one ending first first */
  active(uid, at) {
    const t = at || nowS();
    return this.s.all("SELECT * FROM subscriptions WHERE user_id=? AND status='active' AND starts_at<=? AND ends_at>? ORDER BY ends_at, id", uid, t, t).map((r) => this.subView(r));
  }
  subs(uid, limit = 20) { return this.s.all("SELECT * FROM subscriptions WHERE user_id=? ORDER BY id DESC LIMIT ?", uid, limit).map((r) => this.subView(r)); }
  /* a plan → a subscription for uid. o: {idem (required), orderId, source, who, note, days} → the subscription (the existing one for a repeated idem) */
  grant(uid, planId, o = {}) {
    const p = this.get(planId);
    if (!p) throw new UserError("چنین پلنی نیست.");
    if (!o.idem) throw new Error("plans.grant: idem required");
    return this.s.tx(() => {
      const ex = this.s.get("SELECT * FROM subscriptions WHERE idem=?", String(o.idem));
      if (ex) return this.subView(ex);
      const t = nowS(), days = Number(o.days) > 0 ? Math.round(Number(o.days)) : p.days;
      let start = t;
      if (this.settings && this.settings.get("plan_renew") === "stack") {
        const last = this.s.get("SELECT MAX(ends_at) AS e FROM subscriptions WHERE user_id=? AND plan_id=? AND status='active' AND ends_at>?", uid, p.id, t);
        if (last && last.e) start = last.e;
      }
      const r = this.s.run("INSERT INTO subscriptions(user_id,plan_id,title,order_id,idem,source,starts_at,ends_at,quotas,features,models,status,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,'active',?,?)",
        uid, p.id, p.title, o.orderId || null, String(o.idem), o.source || "order", start, start + days * 86400, JSON.stringify(p.quotas), JSON.stringify(p.features), JSON.stringify(p.models), o.note || null, t);
      const sub = this.subView(this.s.get("SELECT * FROM subscriptions WHERE id=?", Number(r.lastInsertRowid)));
      if (o.source === "admin") this.audit.log(o.who, "sub.grant", String(uid), null, { sub: sub.id, plan: p.id, days, note: o.note || null });
      return sub;
    });
  }
  revoke(subId, who, reason) {
    const r = this.s.get("SELECT * FROM subscriptions WHERE id=?", subId);
    if (!r) throw new UserError("چنین اشتراکی نیست.");
    if (r.status === "revoked") return this.subView(r);
    this.s.run("UPDATE subscriptions SET status='revoked', revoked_at=?, revoked_by=?, note=COALESCE(note,'') || ? WHERE id=?", nowS(), who && who.actor ? who.actor : String(who || "system"), reason ? " · لغو: " + String(reason).slice(0, 200) : "", subId);
    this.audit.log(who, "sub.revoke", String(r.user_id), { sub: r.id, status: "active" }, { sub: r.id, status: "revoked", reason: reason || null });
    return this.subView(this.s.get("SELECT * FROM subscriptions WHERE id=?", subId));
  }

  /* ---------- usage ---------- */
  used(sub, metric, day) {
    const r = day ? this.s.get("SELECT COALESCE(SUM(amount),0) AS n FROM quota_events WHERE sub_id=? AND metric=? AND day=?", sub.id, metric, day)
      : this.s.get("SELECT COALESCE(SUM(amount),0) AS n FROM quota_events WHERE sub_id=? AND metric=?", sub.id, metric);
    return r.n;
  }
  /* how much of a consumable metric is left (Infinity = unlimited, -1 = not included) */
  left(sub, metric) {
    const q = sub.quotas[metric], d = QUOTAS[metric];
    if (!q || !q.on) return -1;
    if (q.limit == null) return Infinity;
    return Math.max(0, q.limit - this.used(sub, metric, d.k === "day" ? J.jday(nowS()) : null));
  }
  /* consume amounts {metric: n} from sub for ref (a job id); idempotent per ref+metric */
  consume(sub, uid, amounts, ref) {
    const day = J.jday(nowS()), t = nowS();
    this.s.tx(() => {
      for (const [m, n] of Object.entries(amounts || {})) {
        const a = Math.round(Number(n) || 0);
        if (a <= 0) continue;
        this.s.run("INSERT OR IGNORE INTO quota_events(sub_id,user_id,metric,amount,ref,idem,day,created_at) VALUES(?,?,?,?,?,?,?,?)", sub.id, uid, m, a, String(ref), String(ref) + ":" + m, day, t);
      }
    });
  }
  /* give back what ref consumed (a failed or cancelled job); `only` limits it to some metrics; idempotent */
  release(ref, only) {
    const rows = this.s.all("SELECT * FROM quota_events WHERE ref=? AND amount>0", String(ref));
    this.s.tx(() => {
      for (const r of rows) {
        if (only && !only.includes(r.metric)) continue;
        this.s.run("INSERT OR IGNORE INTO quota_events(sub_id,user_id,metric,amount,ref,idem,day,created_at) VALUES(?,?,?,?,?,?,?,?)", r.sub_id, r.user_id, r.metric, -r.amount, r.ref, r.idem + ":rel", r.day, nowS());
      }
    });
    return rows.length;
  }
  /* → {sub, ref} when job ref was paid by a plan */
  paidBy(ref) { const r = this.s.get("SELECT sub_id FROM quota_events WHERE ref=? LIMIT 1", String(ref)); return r ? r.sub_id : null; }

  /* ---------- entitlement: who pays for a job ----------
     need: {metrics: {sub_files, sub_lines, sub_chars, jobs_day, media_min, media_min_day}, each: {max_file_kb, max_lines,
     max_batch, max_media_min, max_media_mb}, features: [..], tone, model, langs: [target codes], formats: [export formats]}
     → {via: "plan", sub, amounts} | {via: "credits", why?} | {deny: "Persian reason"}  (settings plan_mode, plan_fallback_credits) */
  decide(uid, need, o = {}) {
    const mode = (this.settings && this.settings.get("plan_mode")) || "plan_first";
    if (mode === "credits_only") return { via: "credits" };
    const subs = this.active(uid);
    if (!subs.length) return mode === "plan_only" && !o.admin ? { deny: "need_plan" } : { via: "credits" };
    let why = null;
    for (const sub of subs) {
      const w = this.check(sub, uid, need);
      if (!w) return { via: "plan", sub, amounts: Object.assign({}, need.metrics || {}) };
      why = why || w;
    }
    const fb = !this.settings || this.settings.get("plan_fallback_credits") !== false;
    if (fb && mode !== "plan_only") return { via: "credits", why };
    return { deny: why };
  }
  /* null when sub covers need, else the reason (Persian) */
  check(sub, uid, need) {
    for (const f of need.features || []) { const x = sub.features[f]; if (!x || !x.on) return "پلن «" + sub.title + "» شامل «" + FEATURES[f].t + "» نیست."; }
    if (need.tone && sub.features.tones && sub.features.tones.on && sub.features.tones.list.length && !sub.features.tones.list.includes(need.tone)) return "این لحن در پلن «" + sub.title + "» نیست.";
    if (need.model && sub.models.length && !sub.models.includes(need.model)) return "این مدل در پلن «" + sub.title + "» نیست.";
    /* phase 2: target languages other than Persian and export formats other than SRT need the plan's list flag (on + empty list = all) */
    const listOk = (f, vals, free) => { const x = sub.features[f], extra = (vals || []).filter((v) => v !== free); if (!extra.length) return null; if (!x || !x.on) return extra[0]; return x.list.length ? extra.find((v) => !x.list.includes(v)) || null : null; };
    const badLang = listOk("target_langs", need.langs, "fa");
    if (badLang) return "زبان مقصد «" + badLang + "» در پلن «" + sub.title + "» نیست.";
    const badFmt = listOk("export_formats", need.formats, "srt");
    if (badFmt) return "قالب «" + badFmt.toUpperCase() + "» در پلن «" + sub.title + "» نیست.";
    for (const [m, v] of Object.entries(need.each || {})) {
      const q = sub.quotas[m];
      if (q && q.on && q.limit != null && v > q.limit) return "«" + QUOTAS[m].t + "» در پلن «" + sub.title + "» حداکثر " + q.limit + " " + QUOTAS[m].u + " است.";
    }
    const cq = sub.quotas.concurrency;
    if (cq && cq.on && cq.limit != null) {
      const run = this.s.get("SELECT COUNT(*) AS n FROM jobs WHERE user_id=? AND status IN ('queued','running')", uid).n;
      if (run + (need.jobs || 1) > cq.limit) return "در پلن «" + sub.title + "» حداکثر " + cq.limit + " کار هم‌زمان مجاز است؛ صبر کنید کار قبلی تمام شود.";
    }
    for (const [m, n] of Object.entries(need.metrics || {})) {
      if (!(n > 0) || !QUOTAS[m]) continue;
      const l = this.left(sub, m);
      if (l === -1) return "پلن «" + sub.title + "» شامل «" + QUOTAS[m].t + "» نیست.";
      if (l < n) return "از «" + QUOTAS[m].t + "» پلن «" + sub.title + "» " + Math.max(0, l) + " " + QUOTAS[m].u + " مانده و این کار " + n + " لازم دارد.";
    }
    if (need.tokens) { const l = this.left(sub, "tokens"); if (l !== -1 && l <= 0) return "توکن پلن «" + sub.title + "» تمام شده."; }
    return null;
  }
  /* is catalog entry e visible to uid through a plan ("plans" visibility) */
  seesEntry(e, uid) {
    if (uid == null || !(e.plans || []).length) return false;
    const ids = new Set(this.active(uid).map((s) => s.planId));
    return e.plans.some((p) => ids.has(p));
  }
  /* lines for the user: each active subscription with what is left */
  summary(uid) {
    return this.active(uid).map((sub) => {
      const q = Object.entries(QUOTAS).filter(([k, d]) => sub.quotas[k] && sub.quotas[k].on && (d.k === "period" || d.k === "day")).map(([k, d]) => {
        const l = this.left(sub, k);
        return { key: k, title: d.t, unit: d.u, kind: d.k, limit: sub.quotas[k].limit, left: l === Infinity ? null : l };
      });
      return { sub, quotas: q };
    });
  }
}

module.exports = { Plans, QUOTAS, FEATURES, KIND_FA, normQuotas, normFeatures, ID_RE };
