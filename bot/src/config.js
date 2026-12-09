/* Environment (.env written by deploy/install.sh) and the settings the admin changes from /panel.
   Env holds what the server needs to start (token, secret, admins, domain); everything about the business (prices,
   packages, models, provider keys, texts) is a setting in SQLite with a default here. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { SECRET_SETTINGS } = require("./secrets");

function list(v) { return String(v || "").split(",").map((x) => x.trim()).filter(Boolean); }
function bool(v) { return /^(1|true|yes|on)$/i.test(String(v || "").trim()); }
function int(v, d) { const n = parseInt(String(v == null ? "" : v).trim(), 10); return Number.isFinite(n) ? n : d; }

function loadConfig(env = process.env) {
  const dataDir = env.DATA_DIR || (fs.existsSync("/data") ? "/data" : path.join(__dirname, "..", "data"));
  const botApi = String(env.BOT_API || "https://api.telegram.org").replace(/\/+$/, "");
  const local = env.LOCAL_BOT_API != null && env.LOCAL_BOT_API !== "" ? bool(env.LOCAL_BOT_API) : !/api\.telegram\.org/i.test(botApi);
  const publicUrl = String(env.PUBLIC_URL || (env.DOMAIN ? "https://" + env.DOMAIN : "")).trim().replace(/\/+$/, "");
  return {
    token: String(env.BOT_TOKEN || "").trim(),
    botApi,
    localApi: local,
    admins: list(env.ADMIN_IDS).map(Number).filter(Number.isFinite),
    owner: int(env.ZBOT_OWNER || env.OWNER_ID, 0),  // the owner (phase 4C, admins.js); else the first admin, pinned once
    linkSecret: String(env.LINK_SECRET || "").trim(),
    dataDir,
    storageChannels: list(env.STORAGE_CHANNELS || env.STORAGE_CHANNEL),
    allowedChats: list(env.ALLOWED_CHATS),
    forceJoin: list(env.FORCE_JOIN),
    autoDelete: int(env.AUTO_DELETE, 0),
    protect: bool(env.PROTECT_CONTENT),
    welcome: String(env.WELCOME || "").replace(/\\n/g, "\n"),
    publicUrl,
    port: int(env.PORT, 8080),
    host: env.HOST || "0.0.0.0",
    webhook: bool(env.WEBHOOK),
    webhookSecret: String(env.WEBHOOK_SECRET || "").trim(),
    maxUploadMb: int(env.MAX_UPLOAD_MB, local ? 2000 : 50),
    /* what the bot can fetch with getFile: 20 MB on Telegram's public Bot API, 2000 MB with the local server (--local) */
    maxDownloadMb: int(env.MAX_DOWNLOAD_MB, local ? 2000 : 20),
    chunkMb: int(env.CHUNK_MB, 8),
    corsOrigins: list(env.CORS_ORIGINS),
    apiRatePerMin: int(env.API_RATE_PER_MIN, 600),
    seedKeys: {
      deepseek: env.DEEPSEEK_API_KEY || "", openai: env.OPENAI_API_KEY || "", gemini: env.GEMINI_API_KEY || "",
      groq: env.GROQ_API_KEY || "", openrouter: env.OPENROUTER_API_KEY || ""
    }
  };
}

const DEFAULTS = {
  price_mode: "line",            // "line" | "kchar"
  price_per_line: 1,             // credits per subtitle line
  price_per_kchar: 20,           // credits per 1000 source characters
  min_cost: 5,                   // the least a file costs
  trial_credits: 300,            // given once to every new user
  ref_bonus: 200,                // to the inviter, on the invited user's first payment
  ref_bonus_new: 50,             // extra for a user who joined through an invite link
  packages: [
    { id: "s", stars: 50, credits: 1000, title: "بستهٔ کوچک" },
    { id: "m", stars: 200, credits: 4500, title: "بستهٔ متوسط" },
    { id: "l", stars: 500, credits: 12500, title: "بستهٔ بزرگ" }
  ],
  models: [
    { id: "eco", title: "اقتصادی", provider: "deepseek", model: "deepseek-flash", mult: 1 },
    { id: "pro", title: "باکیفیت", provider: "deepseek", model: "deepseek-v4-pro", mult: 2 }
  ],
  default_model: "eco",
  /* the models of the other roles and the LLM quality knobs (per plan / per user overrides: planconf.js) */
  review_model: "",              // catalog id for the review pass of a translation; "" = the translation model
  proofread_model: "",           // catalog id for the transcript proofread; "" = the first ready «proofread» entry, else the translation model
  speakers_model: "",            // catalog id for speaker labels; "" = the translation model
  tr_batch_size: 40,             // subtitle lines per translation request
  llm_temperature: "",           // "" = the prompt's own (0.2 for translation and review); a number 0–2
  llm_no_think: true,            // ask reasoning models not to think (cheaper, faster); off = thinking where the provider supports it
  llm_retries: 0,                // extra attempts of a whole model chain after a passing error (429, 5xx, a dropped connection)
  providers: {},                 // { deepseek: {key}, openai: {key}, …, custom: {base, key} }
  model_prices: [],              // [[pattern, usd per 1M input, usd per 1M output], …] before zf-llm's table
  batch_parallel: 2,             // files of one season at a time
  max_parallel: 4,               // files translating at once on the whole bot
  max_file_kb: 3072,
  max_lines: 6000,
  max_batch_files: 30,
  terms: "• اعتبار خریداری‌شده فقط برای ترجمهٔ زیرنویس در همین ربات است و به پول نقد تبدیل نمی‌شود.\n• هزینهٔ هر فایل پیش از شروع نشان داده می‌شود و خط‌هایی که ترجمه نشوند برگشت داده می‌شوند.\n• اگر ترجمه به‌خاطر خطای ما انجام نشود، اعتبار همان کار کامل برمی‌گردد.\n• درخواست بازپرداخت Stars را با دکمهٔ «🧾 پشتیبانی پرداخت» در منو بفرستید؛ بازپرداخت فقط برای اعتبارِ مصرف‌نشده ممکن است.\n• فایل‌های شما فقط برای ترجمه پردازش می‌شوند و نتیجه در «کتابخانهٔ من» نگه داشته می‌شود تا خودتان پاکش کنید.",
  support: "پرداخت کردید ولی اعتبار نیامد، یا بازپرداخت می‌خواهید؟ تاریخ و مقدار پرداخت و مشکل را کوتاه بنویسید.",
  welcome: "",
  force_join: [],
  auto_delete: null,
  protect: null,
  api_translate: false,
  link_ttl_days: 0,
  broadcast_rate: 20,            // messages per second (at most 25: Telegram allows about 30)
  bc_retries: 2,                 // a broadcast message that fails for another reason than a blocked bot is tried this many more times
  bc_require_test: true,         // a broadcast starts (or is scheduled) only after a test send to the admins
  /* speech to text (video/audio → subtitle). Defaults chosen for the best subtitle, not the cheapest: Whisper large-v3
     (not turbo) with word timestamps; an engine without a key is skipped */
  stt_enabled: true,
  stt_chain: [
    { svc: "groq", model: "whisper-large-v3" },
    { svc: "openai", model: "whisper-1" }
  ],
  stt_custom: {},                // { base, key } — an OpenAI-compatible server just for speech (service «sttcustom»)
  stt_lang: "auto",              // "auto" or an ISO code: the language spoken in most files
  stt_words: true,               // word timestamps → cues by the line rules (the app's «زمان‌بندی دقیق کلمه‌به‌کلمه»)
  stt_vad: true,                 // cut silences out before sending (the app's «حذف بخش‌های بی‌صدا»)
  stt_chunk_sec: 600,            // seconds of audio per request (≤ 720 keeps a WAV under the 25 MB API limit)
  stt_proofread: "auto",         // LLM proofread of the transcript before translation: "auto" (on when a text model is ready), true, false
  stt_price_min: 5,              // credits per started minute: source-language subtitle only
  stt_tr_price_min: 15,          // credits per started minute: speech to text + Persian translation (× the model's multiplier)
  stt_max_min: 240,              // longest file, minutes
  stt_parallel: 1,               // files transcribing at once on the whole bot
  stt_queue_max: 10,             // files waiting or running; more → «busy, try later»
  stt_local_threads: 0,          // whisper.cpp threads (0 = every CPU core)
  key_cooldown_min: 60,          // a provider key that ran out of quota is tried again after this many minutes
  /* phase 3: plans, card-to-card payments, the toman wallet (money is always an integer number of toman) */
  plan_mode: "plan_first",       // plan_first: an active plan pays first, then credits · plan_only: a plan is required · credits_only: plans never pay for jobs
  plan_fallback_credits: true,   // a job the plan cannot cover (quota used up, feature not included) uses credits when the balance allows
  plan_renew: "parallel",        // a second purchase of the same plan: parallel (starts now) · stack (starts when the current one ends)
  pay_card_enabled: true,        // card-to-card with a receipt (reviewed by an admin, never automatic)
  pay_wallet_enabled: true,      // pay a plan from the wallet
  pay_stars_enabled: true,       // Telegram Stars (credit packages, and plans that have a Stars price)
  card_rotation: "rr",           // rr | least | random | weighted | priority
  pay_offset_min: 1,             // the unique amount: the net price ± a random offset in this range (toman)
  pay_offset_max: 999,
  pay_offset_mode: "add",        // add (the user pays a little more; the extra stays in their wallet) | sub (a little less)
  pay_expire_min: 30,            // an unpaid order expires after this many minutes
  pay_max_open: 1,               // open orders per user at once (0 = no limit)
  pay_max_photos: 5,             // receipt photos per order
  pay_max_text: 1500,            // the longest pasted SMS text
  pay_reject_reasons: ["رسید خوانا نیست؛ عکس واضح‌تری بفرستید.", "مبلغ واریزی با مبلغ سفارش یکی نیست.", "واریزی به حساب ما نرسیده است.", "این رسید قبلاً استفاده شده است.", "رسید مربوط به کارت مقصد دیگری است."],
  dup_receipt_action: "flag",    // a duplicate receipt: flag (a risk label for the admin) | block (refused when the user sends it)
  risk_weights: { dup_photo: 100, dup_text: 100, dup_tracking: 100, amount_mismatch: 40, new_user: 15, rejects: 30, fast: 10, text_only: 10, many_orders: 15 },
  risk_medium: 30,               // score from which an order is «medium risk»
  risk_high: 70,                 // score from which an order is «high risk»
  risk_new_user_hours: 24,       // an account younger than this is «new»
  risk_reject_count: 2,          // this many earlier rejected orders → a label
  risk_fast_sec: 60,             // a receipt within this many seconds of the order → a label
  risk_many_orders: 5,           // this many orders today → a label
  wallet_partial: true,          // the wallet pays part of a plan and the card the rest
  wallet_negative_reversal: true,// reversing a wrongly approved receipt may leave the wallet below zero
  reverse_revoke_plan: true,     // reversing a receipt also revokes the plan it bought (and returns its charge)
  gift_enabled: true,            // gift codes (to the wallet)
  discount_enabled: true,        // discount codes (on a plan's price)
  texts: {},                     // the admin's versions of the bot's texts and buttons (texts.js), by key
  /* phase 2: the app's options in the bot (features.js). `features` is the admin's version of each option's on/off,
     access, price and cap ({} = the defaults in features.js) */
  features: {},
  target_langs: [                // the target languages users may pick: code, the name users see, the name the model reads, right-to-left
    { code: "fa", name: "فارسی", en: "Persian (Farsi)", rtl: true }, { code: "en", name: "انگلیسی", en: "English", rtl: false }, { code: "ar", name: "عربی", en: "Arabic", rtl: true },
    { code: "tr", name: "ترکی", en: "Turkish", rtl: false }, { code: "ku", name: "کردی (سورانی)", en: "Kurdish (Sorani, Arabic script)", rtl: true }, { code: "ps", name: "پشتو", en: "Pashto", rtl: true },
    { code: "fr", name: "فرانسوی", en: "French", rtl: false }, { code: "de", name: "آلمانی", en: "German", rtl: false }, { code: "es", name: "اسپانیایی", en: "Spanish", rtl: false },
    { code: "ru", name: "روسی", en: "Russian", rtl: false }
  ],
  line_profiles: [               // line rules users may pick (the app's «قواعد خط» profiles); the first is the default
    { id: "yt", title: "یوتیوب/عمومی", cpl: 42, lines: 2, cps: 17, minDur: 0.8, maxDur: 7 },
    { id: "shorts", title: "شورتس ۹:۱۶", cpl: 24, lines: 2, cps: 17, minDur: 0.6, maxDur: 5 },
    { id: "netflix", title: "نتفلیکس", cpl: 42, lines: 2, cps: 17, minDur: 0.833, maxDur: 7 }
  ],
  out_formats: ["srt", "vtt", "ass", "txt"], // export formats offered (SRT is always there)
  stt_chat_model: "",            // the catalog id of a model that hears audio (e.g. a Gemini entry) for «گفتار با مدل چت صوتی»; empty = that mode is off
  stt_chat_chunk_sec: 120,       // seconds of audio per request in that mode
  spk_format: "label",           // speaker labels in the files: label («A: …») · dash («- …» when the speaker changes)
  burn_font: "Noto Sans Arabic", // burn-in font (fontconfig name; the image has Noto Arabic)
  burn_font_size: 5,             // percent of the video height
  burn_outline: 3,               // outline width (pixels at the output size)
  burn_margin: 4,                // bottom margin, percent of the height
  burn_max_height: 720,          // the burned video is scaled down to at most this height
  burn_crf: 23,                  // x264 quality (lower = better and bigger)
  burn_preset: "veryfast",       // x264 speed
  job_resume: true,              // a job cut by a restart runs again (charged once) instead of failing
  job_resume_max: 2,             // at most this many restarts of one job, then it fails with a full refund
  job_log_keep_days: 30,         // job logs and stored inputs of finished jobs are kept this long
  /* phase 4A: per-user limits (a plan's «مدل‌ها و کیفیت» or a user's special override can change each; 0 = no limit) and users */
  user_jobs_day: 0,              // jobs one user may start per day (panel time zone)
  user_concurrent: 0,            // jobs of one user queued or running at once
  user_media_max_mb: 0,          // the largest video/audio one user may send (MB; the server's own limit always applies too)
  ban_support: true,             // a blocked user may still read the terms and write to support (an appeal); off = nothing at all
  ban_show_reason: false,        // show the block reason to the blocked user
  ticket_notify_admins: true,    // a new ticket message goes to every admin in Telegram (the panel inbox has it either way)
  /* phase 4B: the gates in front of the bot (gates.js) and the invite reward */
  maintenance: false,            // users see only the «gate.maintenance» text and queued jobs wait; admins are not stopped
  approval_mode: false,          // a new user waits for an admin's approval
  approval_notify: true,         // a new user waiting for approval is sent to every admin in Telegram with approve / reject buttons
  rules_enabled: false,          // users accept the rules (rules_text, or terms) before using the bot
  rules_text: "",                // "" = the «terms» text
  rules_version: 1,              // raise it to ask everyone again
  join_channels: [],             // mandatory channels for the whole bot: [{chat: "@x" | "-100…", url, title}] (force_join is only for file links)
  join_cache_sec: 600,           // a confirmed membership is trusted this long before getChatMember is asked again
  ref_reward_toman: 0,           // integer toman to the inviter's wallet when an invited user passes every gate (0 = off)
  ref_reward_max: 0,             // rewarded invites per inviter (0 = no cap)
  /* phase 4C: admins, panel login and the audit log (admins.js) */
  admin_default_role: "admin",   // the role of an admin added by id from the manual list (or found in ADMIN_IDS) without one
  admin_invite_ttl_hours: 48,    // an admin invite link works this long (once)
  panel_code_ttl_min: 10,        // a panel login code / link sent by the bot works this long (once, 5 tries)
  panel_idle_hours: 24,          // a panel session ends after this long without a request
  panel_max_days: 7,             // and after this long in any case
  panel_require_2fa: false,      // every admin must turn on two-step verification before using the panel (the security page stays open)
  panel_password_login: true,    // the owner's password account (setup link) can sign in; off = only the Telegram code
  audit_retention_days: 0,       // audit entries older than this are purged once a day (0 = kept forever)
  /* phase 5A: the Telegram Mini App at PUBLIC_URL/app (miniapp.js) */
  miniapp_enabled: true,         // the mini app answers (it needs an https PUBLIC_URL, set as the bot's Mini App / menu button in BotFather or here)
  miniapp_menu_button: true,     // the bot's menu button (next to the text field) opens the mini app; the «باز کردن برنامه» button is in the menu either way
  miniapp_auth_max_age: 86400,   // seconds: initData older than this (auth_date) is refused
  miniapp_session_min: 60,       // minutes a mini app session lasts; then the app signs in again with fresh initData
  miniapp_upload_mb: 50,         // the largest file the mini app uploads over HTTP (MB); larger → sent through the bot (its own limit)
  miniapp_brand_name: "",        // the name in the app's header ("" = the bot's name)
  miniapp_brand_logo: "",        // an https:// image URL for the header ("" = none)
  miniapp_accent: ""             // the accent color #rrggbb ("" = Telegram's button color)
};

/* the settings that now live in their own tables (migration 4): Settings reads and writes them there, in the old shape,
   so the Telegram admin and older code keep working */
const TABLED = ["providers", "stt_custom", "models", "stt_chain"];

/* setting k: the admin's value, else the env value for the uploader options, else the default */
class Settings {
  constructor(store, cfg) {
    this.store = store; this.cfg = cfg || {};
    if (store && store.db) {
      const { Pool } = require("./pool"), { Catalog } = require("./catalog");
      this.pool = new Pool(store, this);
      this.catalog = new Catalog(store, this.pool);
      this.audit = this.pool.audit;
      const { Plans } = require("./plans"), { Wallet } = require("./wallet");
      this.plans = new Plans(store, this);
      this.wallet = new Wallet(store, this);
      const { Features } = require("./features");
      this.features = new Features(this);
      const { PlanConf } = require("./planconf");
      this.planconf = new PlanConf(this);
      this.catalog.planSees = (e, uid) => { try { return this.plans.seesEntry(e, uid); } catch { return false; } };
      try { this.pool.seedEnv(this.cfg.seedKeys); } catch { /* a store without the tables (an old test double) */ }
    }
  }
  get(k) {
    if (this.pool && TABLED.includes(k)) return this.tabled(k);
    const v = this.store.settingGet(k);
    if (v !== undefined && v !== null) return v;
    if (k === "force_join") return this.cfg.forceJoin || [];
    if (k === "auto_delete") return this.cfg.autoDelete || 0;
    if (k === "protect") return !!this.cfg.protect;
    if (k === "welcome") return this.cfg.welcome || "";
    const d = DEFAULTS[k];
    return d && typeof d === "object" ? JSON.parse(JSON.stringify(d)) : d;
  }
  /* the tabled settings in their old shape; provider keys come back encrypted (as they were stored before) */
  tabled(k) {
    const v = this.store.vault, enc = (x) => (v ? v.encrypt(x) : x);
    if (k === "providers") { const P = this.pool.legacyProviders(); for (const p of Object.values(P)) if (p.key) p.key = enc(p.key); return P; }
    if (k === "stt_custom") { const c = this.pool.legacySttCustom(); if (c.key) c.key = enc(c.key); return c; }
    if (k === "models") return this.catalog.legacyModels();
    return this.catalog.legacyChain();
  }
  /* who (audit.js): {actor, ip} of the admin making the change — every change is written to the audit log */
  set(k, v, who) {
    if (this.pool && TABLED.includes(k)) {
      if (k === "providers") return this.pool.setLegacyProviders(v, who);
      if (k === "stt_custom") return this.pool.setLegacySttCustom(v, who);
      if (k === "models") return this.catalog.setLegacyModels(v, who);
      return this.catalog.setLegacyChain(v, who);
    }
    const before = this.store.settingGet(k);
    this.store.settingSet(k, this.store.vault && SECRET_SETTINGS.includes(k) ? this.store.vault.seal(k, v) : v);
    if (this.audit) this.audit.log(who, "setting.set", k, before === undefined ? null : before, v === undefined ? null : v);
  }
  /* decrypted provider keys, for the moment a key is used (and for masking); the .env seeds fill empty ones */
  providers() {
    if (this.pool) return this.pool.legacyProviders();
    const v = this.store.vault, raw = this.get("providers") || {};
    const p = v ? v.open("providers", raw) : Object.assign({}, raw);
    for (const [k, val] of Object.entries(this.cfg.seedKeys || {})) if (val && !(p[k] && p[k].key)) p[k] = Object.assign({}, p[k], { key: val });
    return p;
  }
  sttCustom() {
    if (this.pool) return this.pool.legacySttCustom();
    const v = this.store.vault, raw = this.get("stt_custom") || {}; return v ? v.open("stt_custom", raw) : raw;
  }
}

module.exports = { loadConfig, Settings, DEFAULTS, TABLED, list, bool, int };
