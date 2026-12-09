/* Per-plan (and per-user) model and quality configuration (migration 7).

   For every plan the admin chooses, per role, the catalog model it uses and an optional fallback model, and overrides
   any quality setting; an empty value means «the global default». A user can have a special override of the same
   shape (user_config, set on the user's page in the panel). Resolution, for each role and each setting:

       the user's special override  >  the plan  >  the global default (settings)

   The plan is the subscription that pays for the job; a job paid with credits uses the user's first active subscription
   (the one ending first), so a subscriber's quality settings apply to every job of theirs. The configuration is read
   live from the plan row (it is not part of the subscription snapshot): an admin's change applies to current
   subscribers at once, which is what a «this plan uses model X» switch is for (a removed model must not keep being used).

   Models and the plan's «allowed models» list: the configured translation model is the default on the user's card. With
   «model_choice: user» (the default) the user may still pick another model they can see and the paying plan allows; with
   «locked» the configured model is always used. The other roles are not chosen by users.

   A configured model that was deleted or switched off in the catalog, or has a role that does not fit, is skipped: the
   role's fallback model is tried, then the next layer, then the global default; each skip is recorded in `fb` (the job
   log and the server log show it). A job keeps the resolved result in jobs.resolved, so a resumed job uses the same
   models, and the admin's job page shows what was used. */
"use strict";
const { UserError } = require("./wallet");

function nowS() { return Math.floor(Date.now() / 1000); }
function jparse(v, d) { try { const x = JSON.parse(v); return x == null ? d : x; } catch { return d; } }
function digits(v) { return String(v == null ? "" : v).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace("٫", ".").replace(/[٬,\s]/g, ""); }

/* role → {t: title, cat: catalog roles that may fill it, h: help} — sync (zf-avsync) is offline and needs no model */
const ROLES = {
  translate: { t: "ترجمه", cat: ["translate"], h: "مدل پیش‌فرض کارت کاربر؛ با «انتخاب مدل: قفل» همیشه همین." },
  review: { t: "بازبینی دور دوم ترجمه", cat: ["translate", "proofread"], h: "خالی = همان مدل ترجمه" },
  stt: { t: "گفتار به متن (Whisper و مانند آن)", cat: ["stt"], h: "یک مدخل «stt» کاتالوگ؛ جایگزین‌های همان مدخل هم امتحان می‌شوند." },
  stt_chat: { t: "گفتار با مدل چت صوتی", cat: ["translate", "proofread"], h: "مدلی که صدا می‌شنود (مثلاً Gemini)" },
  proofread: { t: "بازبینی متن گفتار پیش از ترجمه", cat: ["proofread", "translate"], h: "خالی = مدخل «proofread» کاتالوگ، وگرنه مدل ترجمه" },
  speakers: { t: "برچسب گوینده", cat: ["translate", "proofread"], h: "خالی = همان مدل ترجمه" }
};
/* the global setting that holds each role's default ("" = the built-in rule) */
const ROLE_SETTING = { translate: "default_model", review: "review_model", stt_chat: "stt_chat_model", proofread: "proofread_model", speakers: "speakers_model" };

const PRESETS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium"];
/* quality key → {t, type: choice | int | dec | profile, opts, min, max, setting (the global setting), toQ / toSetting (the
   setting's value ↔ this key's value), def (the value when there is no setting), area} */
const onOff = { toQ: (v) => (v === false ? "off" : "on"), toSetting: (v) => v !== "off" };
const Q = {
  model_choice: { t: "انتخاب مدل ترجمه", area: "models", type: "choice", opts: [["user", "کاربر از میان مدل‌های مجاز انتخاب کند (پیش‌فرض: مدل پلن)"], ["locked", "قفل: همیشه مدل تعیین‌شده"]], def: "user" },
  review: { t: "بازبینی دور دوم ترجمه", area: "tr", type: "choice", opts: [["user", "به انتخاب کاربر"], ["on", "همیشه روشن"], ["off", "همیشه خاموش"]], def: "user", h: "«همیشه روشن» هزینهٔ گزینه را از پلن یا اعتبار نمی‌گیرد." },
  line_profile: { t: "پروفایل قواعد خط", area: "tr", type: "profile", def: "", h: "وقتی کاربر پروفایلی انتخاب نکرده؛ خالی = قواعد پیش‌فرض برنامه" },
  tr_batch: { t: "خط در هر درخواست ترجمه", area: "tr", type: "int", min: 5, max: 200, setting: "tr_batch_size", u: "خط" },
  temperature: { t: "دمای مدل (temperature)", area: "tr", type: "dec", min: 0, max: 2, setting: "llm_temperature", h: "خالی = ۰٫۲ (پیش‌فرض پرامپت)؛ مدل‌های استدلالی دما نمی‌پذیرند و نادیده گرفته می‌شود." },
  no_think: { t: "فکر کردن مدل (thinking)", area: "tr", type: "choice", opts: [["on", "بدون فکر کردن (سریع‌تر و ارزان‌تر)"], ["off", "با فکر کردن (جایی که سرویس پشتیبانی می‌کند)"]], setting: "llm_no_think", ...onOff },
  retries: { t: "تلاش دوباره روی خطای گذرا", area: "tr", type: "int", min: 0, max: 5, setting: "llm_retries", u: "بار", h: "بیش از تلاش‌های خودکار هر درخواست (۴۲۹، ۵xx، قطع اتصال)" },
  stt_proofread: { t: "بازبینی متن گفتار پیش از ترجمه", area: "stt", type: "choice", opts: [["auto", "خودکار"], ["on", "روشن"], ["off", "خاموش"]], setting: "stt_proofread", toQ: (v) => (v === true ? "on" : v === false ? "off" : "auto"), toSetting: (v) => (v === "on" ? true : v === "off" ? false : "auto") },
  vad: { t: "حذف سکوت", area: "stt", type: "choice", opts: [["user", "به انتخاب کاربر"], ["on", "همیشه روشن"], ["off", "همیشه خاموش"]], def: "user" },
  stt_words: { t: "زمان‌بندی کلمه‌به‌کلمه", area: "stt", type: "choice", opts: [["on", "روشن"], ["off", "خاموش"]], setting: "stt_words", ...onOff },
  stt_chunk_sec: { t: "طول هر تکهٔ صدا (Whisper)", area: "stt", type: "int", min: 60, max: 720, setting: "stt_chunk_sec", u: "ثانیه" },
  stt_chat_chunk_sec: { t: "طول هر تکهٔ صدا (چت صوتی)", area: "stt", type: "int", min: 15, max: 600, setting: "stt_chat_chunk_sec", u: "ثانیه" },
  stt_max_min: { t: "بیشترین مدت ویدیو/صدا", area: "limits", type: "int", min: 1, max: 1440, setting: "stt_max_min", u: "دقیقه", h: "سقف کلی ربات برای این پلن؛ سهمیهٔ «بیشترین مدت» پلن جداگانه هم بررسی می‌شود." },
  max_lines: { t: "بیشترین خط فایل زیرنویس", area: "limits", type: "int", min: 1, max: 1000000, setting: "max_lines", u: "خط" },
  max_file_kb: { t: "بیشترین حجم فایل زیرنویس", area: "limits", type: "int", min: 1, max: 1048576, setting: "max_file_kb", u: "KB" },
  jobs_day: { t: "کار در روز", area: "limits", type: "int", min: 0, max: 100000, setting: "user_jobs_day", u: "کار", h: "۰ = نامحدود؛ جدا از سهمیهٔ «کار در روز» اشتراک (هر دو بررسی می‌شوند)" },
  concurrent_jobs: { t: "کار هم‌زمان", area: "limits", type: "int", min: 0, max: 1000, setting: "user_concurrent", u: "کار", h: "۰ = نامحدود؛ کارهای در صف و در حال اجرا" },
  media_max_mb: { t: "بیشترین حجم ویدیو/صدا", area: "limits", type: "int", min: 0, max: 4000, setting: "user_media_max_mb", u: "MB", h: "۰ = فقط حد سرور" },
  price_pct: { t: "ضریب قیمت (پرداخت با اعتبار)", area: "price", type: "int", min: 0, max: 1000, def: 100, u: "٪", h: "۱۰۰ = قیمت عادی؛ ۵۰ = نصف؛ ۰ = رایگان. روی هزینهٔ اعتبار هر کار اعمال می‌شود (قیمت ویژهٔ خرید پلن در «پلن‌ها»)." },
  burn_crf: { t: "کیفیت زیرنویس سوخته (CRF)", area: "burn", type: "int", min: 14, max: 40, setting: "burn_crf", h: "کمتر = بهتر و حجیم‌تر" },
  burn_preset: { t: "سرعت x264 زیرنویس سوخته", area: "burn", type: "choice", opts: PRESETS.map((x) => [x, x]), setting: "burn_preset" },
  burn_max_height: { t: "بیشترین ارتفاع ویدیوی سوخته", area: "burn", type: "int", min: 0, max: 2160, setting: "burn_max_height", u: "پیکسل", h: "۰ = اندازهٔ اصلی؛ وگرنه ۱۴۴ تا ۲۱۶۰" },
  batch_parallel: { t: "فایل هم‌زمان در یک دسته", area: "queue", type: "int", min: 1, max: 20, setting: "batch_parallel", u: "فایل" },
  priority: { t: "اولویت در صف", area: "queue", type: "int", min: 0, max: 9, def: 0, h: "۰ تا ۹؛ عدد بزرگ‌تر زودتر از صف بیرون می‌آید (صف ترجمه و صف گفتار به متن)" }
};
const AREAS = { models: "مدل‌ها", tr: "ترجمه", stt: "گفتار و صدا", limits: "محدودیت‌ها", price: "قیمت", burn: "زیرنویس سوخته", queue: "صف" };
/* settings that jobs read through a resolved view (burn.js, transcribe.js): setting key → quality key */
const SETTING_OF = Object.fromEntries(Object.entries(Q).filter(([, d]) => d.setting).map(([k, d]) => [d.setting, k]));
const SRC_FA = { user: "تنظیم ویژهٔ کاربر", user_fb: "جایگزین تنظیم ویژهٔ کاربر", plan: "پلن", plan_fb: "جایگزین پلن", global: "پیش‌فرض کلی", user_choice: "انتخاب کاربر" };

class PlanConf {
  /* settings: Settings (get, catalog, plans, audit, store) */
  constructor(settings) { this.settings = settings; }
  get catalog() { return this.settings.catalog; }
  get plans() { return this.settings.plans; }
  get store() { return this.settings.store; }
  get audit() { return this.settings.audit; }

  /* ---------- the stored shape ---------- */
  /* anything the panel or JSON sends → {models: {role: {id, fb}}, q: {key: value}}; only what is set is kept.
     o.prev: the stored config — a model it already names may since have been deleted from the catalog; keeping it does
     not block saving the rest (resolution skips it and falls back) */
  normalize(raw, o = {}) {
    const r = raw && typeof raw === "object" ? raw : {}, out = { models: {}, q: {} }, cat = this.catalog;
    const rm = r.models && typeof r.models === "object" ? r.models : {}, pm = (o.prev && o.prev.models) || {};
    for (const role of Object.keys(ROLES)) {
      const x = rm[role] && typeof rm[role] === "object" ? rm[role] : {}, id = String(x.id || "").trim(), fb = String(x.fb || "").trim();
      const kept = pm[role] ? [pm[role].id, pm[role].fb].filter(Boolean) : [];
      for (const v of [id, fb]) {
        if (!v) continue;
        const e = cat && cat.get(v);
        if (!e && kept.includes(v)) continue;
        if (!e) throw new UserError("«" + ROLES[role].t + "»: مدل «" + v + "» در کاتالوگ نیست.");
        if (!ROLES[role].cat.includes(e.role)) throw new UserError("«" + ROLES[role].t + "»: مدل «" + v + "» برای کاربرد " + e.role + " است، نه این نقش.");
      }
      if (id && fb && id === fb) throw new UserError("«" + ROLES[role].t + "»: مدل جایگزین همان مدل اصلی است.");
      if (id || fb) out.models[role] = { id: id || null, fb: fb || null };
    }
    const rq = r.q && typeof r.q === "object" ? r.q : {};
    for (const [k, d] of Object.entries(Q)) {
      const v = rq[k];
      if (v == null || v === "" || v === "inherit") continue;
      out.q[k] = this.parseQ(k, v, o.profiles);
    }
    return out;
  }
  parseQ(k, v, profiles) {
    const d = Q[k], name = "«" + d.t + "»";
    if (d.type === "choice") { const s = String(v).trim(); if (!d.opts.some(([x]) => x === s)) throw new UserError(name + ": یکی از " + d.opts.map(([x]) => x).join("، ")); return s; }
    if (d.type === "profile") {
      const s = String(v).trim(), list = profiles || (this.settings.features ? this.settings.features.profiles() : []);
      if (!list.some((p) => p.id === s)) throw new UserError(name + ": پروفایل «" + s + "» در «قواعد خط» نیست.");
      return s;
    }
    const n = Number(digits(v));
    if (d.type === "int") {
      if (!Number.isSafeInteger(n) || n < d.min || n > d.max) throw new UserError(name + ": عدد صحیح " + d.min + " تا " + d.max + ".");
      if (k === "burn_max_height" && n && n < 144) throw new UserError(name + ": ۰ یا بین ۱۴۴ و ۲۱۶۰.");
      return n;
    }
    if (!Number.isFinite(n) || n < d.min || n > d.max) throw new UserError(name + ": عددی بین " + d.min + " و " + d.max + ".");
    return Math.round(n * 100) / 100;
  }
  /* the global default of quality key k, in this key's shape */
  globalQ(k) {
    const d = Q[k];
    if (!d.setting) return d.def;
    const v = this.settings.get(d.setting);
    if (d.toQ) return d.toQ(v);
    if (v === "" || v == null) return d.def != null ? d.def : null;
    return v;
  }

  /* ---------- the layers ---------- */
  planConf(planId) { const r = planId ? this.store.get("SELECT config FROM plans WHERE id=?", String(planId)) : null; return r ? jparse(r.config, { models: {}, q: {} }) : null; }
  userConf(uid) { const r = uid != null ? this.store.get("SELECT config FROM user_config WHERE user_id=?", Number(uid)) : null; return r ? jparse(r.config, { models: {}, q: {} }) : null; }
  userRow(uid) { return this.store.get("SELECT * FROM user_config WHERE user_id=?", Number(uid)); }
  /* the admin sets (or, with an empty config, removes) a user's special override; audited */
  setUser(uid, raw, who, note) {
    const u = Number(uid);
    if (!Number.isSafeInteger(u) || u <= 0) throw new UserError("شناسهٔ عددی کاربر را بنویسید.");
    const old = this.userRow(u), before = old ? jparse(old.config, null) : null, conf = this.normalize(raw, { prev: before });
    const empty = !Object.keys(conf.models).length && !Object.keys(conf.q).length;
    if (empty) { if (old) this.store.run("DELETE FROM user_config WHERE user_id=?", u); }
    else this.store.run("INSERT INTO user_config(user_id,config,note,updated_at,updated_by) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET config=excluded.config, note=excluded.note, updated_at=excluded.updated_at, updated_by=excluded.updated_by",
      u, JSON.stringify(conf), String(note || "").slice(0, 200), nowS(), who && who.actor ? who.actor : String(who || "system"));
    if (JSON.stringify(before) !== JSON.stringify(empty ? null : conf)) this.audit.log(who, "user.config", String(u), before, empty ? null : conf);
    return empty ? null : conf;
  }

  /* ---------- models ---------- */
  /* catalog entry id → the entry when it can fill role now (exists, enabled, a fitting role) */
  usable(id, role) {
    if (!id) return null;
    const e = this.catalog.get(id);
    return e && e.enabled && ROLES[role].cat.includes(e.role) ? e : null;
  }
  /* the global default of a role → the entry, or null («the built-in rule» for proofread / stt_chat) */
  globalEntry(role, trId) {
    const key = ROLE_SETTING[role], set = key ? String(this.settings.get(key) || "") : "";
    const e = this.usable(set, role);
    if (e) return e;
    if (role === "translate") return this.catalog.list("translate").find((x) => x.enabled) || null;
    if (role === "stt") return this.catalog.sttEntry ? (() => { const x = this.catalog.sttEntry(); return x && x.enabled ? x : null; })() : null;
    if (role === "review" || role === "speakers") return this.usable(trId, "translate");
    return null; // proofread: the first ready «proofread» entry, else the translation model (transcribe.js); stt_chat: off
  }
  /* one role through the layers → {entry | null, src, skipped: [ids that could not be used]} */
  pick(role, layers, trId) {
    const skipped = [];
    for (const L of layers) {
      const m = L.conf && L.conf.models && L.conf.models[role];
      if (!m) continue;
      for (const [id, src] of [[m.id, L.src], [m.fb, L.src + "_fb"]]) {
        if (!id) continue;
        const e = this.usable(id, role);
        if (e) return { entry: e, src, skipped };
        skipped.push(id);
      }
    }
    return { entry: this.globalEntry(role, trId), src: "global", skipped };
  }

  /* ---------- resolution ----------
     uid, o: {sub (the paying subscription), opts (the card's options: model, mp (the user picked it), review, vad,
     rules)} → {plan, user, models: {role: {id, title, provider, model, mult, src} | null}, q: {k: v}, qsrc: {k: src},
     fb: [{role, from, to}]} — a plain object, stored as JSON with the job */
  resolve(uid, o = {}) {
    const P = this.plans, subs = o.sub ? [o.sub] : uid != null && P ? P.active(uid) : [];
    const sub = subs[0] || null, planId = sub ? sub.planId : null;
    const uc = this.userConf(uid), pc = this.planConf(planId);
    const layers = [{ src: "user", conf: uc }, { src: "plan", conf: pc }];
    const out = { plan: planId, user: !!uc, models: {}, q: {}, qsrc: {}, fb: [] };
    for (const k of Object.keys(Q)) {
      const L = layers.find((x) => x.conf && x.conf.q && x.conf.q[k] != null);
      out.q[k] = L ? L.conf.q[k] : this.globalQ(k);
      out.qsrc[k] = L ? L.src : "global";
    }
    const view = (e, src) => (e ? { id: e.id, title: e.title, provider: e.provider, model: e.model, mult: e.mult, src } : null);
    const note = (role, r) => { if (r.skipped.length) out.fb.push({ role, from: r.skipped[0], to: r.entry ? r.entry.id : null }); };
    const tr = this.pick("translate", layers);
    note("translate", tr);
    let trE = tr.entry, trSrc = tr.src;
    const op = o.opts || {}, def = String(this.settings.get("default_model") || "");
    const picked = op.model && (op.mp || op.model !== def) ? String(op.model) : null;
    if (out.q.model_choice !== "locked" && picked && (!trE || picked !== trE.id)) {
      const e = this.usable(picked, "translate");
      const allowed = e && this.catalog.visible(e, uid, false) && !(o.sub && o.sub.models && o.sub.models.length && !o.sub.models.includes(e.id));
      if (allowed) { trE = e; trSrc = "user_choice"; }
    }
    out.models.translate = view(trE, trSrc);
    for (const role of Object.keys(ROLES)) {
      if (role === "translate") continue;
      const r = this.pick(role, layers, trE && trE.id);
      note(role, r);
      out.models[role] = view(r.entry, r.src);
    }
    return out;
  }
  /* the job's effective options from the card's: review forced on/off, the line profile when the user chose none, vad */
  apply(rc, opts) {
    const o = Object.assign({}, opts || {});
    if (rc.q.review === "on") o.review = true; else if (rc.q.review === "off") o.review = false;
    if (!o.rules && rc.q.line_profile) o.rules = rc.q.line_profile;
    if (rc.q.vad === "on") o.vad = true; else if (rc.q.vad === "off") o.vad = false;
    return o;
  }
  /* engine.translate's conf: {review (entry id), temperature, noThink, retries, size, priority} */
  llm(rc) {
    return { review: rc.models.review ? rc.models.review.id : null, temperature: rc.q.temperature != null && rc.q.temperature !== "" ? Number(rc.q.temperature) : null,
      noThink: rc.q.no_think !== "off", retries: Number(rc.q.retries) || 0, size: Number(rc.q.tr_batch) || null, priority: Number(rc.q.priority) || 0 };
  }
  /* a settings-like view: the settings a job reads (burn_*, stt_*, …) answered from rc, everything else from settings */
  view(rc) {
    const st = this.settings;
    return new Proxy(st, { get(t, p) {
      if (p === "get") return (k) => { const qk = SETTING_OF[k]; if (qk && rc && rc.q && rc.q[qk] != null) { const d = Q[qk]; return d.toSetting ? d.toSetting(rc.q[qk]) : rc.q[qk]; } return t.get(k); };
      const v = t[p]; return typeof v === "function" ? v.bind(t) : v;
    } });
  }
  /* one quality value for uid outside a job (the file-size checks before a card), as the setting's shape */
  limit(uid, settingKey) { const rc = this.resolve(uid); return this.view(rc).get(settingKey); }
}

module.exports = { PlanConf, ROLES, Q, AREAS, ROLE_SETTING, SETTING_OF, SRC_FA };
