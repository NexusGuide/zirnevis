/* Environment (.env written by deploy/install.sh) and the settings the admin changes from /panel.
   Env holds what the server needs to start (token, secret, admins, domain); everything about the business (prices,
   packages, models, provider keys, texts) is a setting in SQLite with a default here. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");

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
  providers: {},                 // { deepseek: {key}, openai: {key}, …, custom: {base, key} }
  model_prices: [],              // [[pattern, usd per 1M input, usd per 1M output], …] before zf-llm's table
  batch_parallel: 2,             // files of one season at a time
  max_parallel: 4,               // files translating at once on the whole bot
  max_file_kb: 3072,
  max_lines: 6000,
  max_batch_files: 30,
  terms: "• اعتبار خریداری‌شده فقط برای ترجمهٔ زیرنویس در همین ربات است و به پول نقد تبدیل نمی‌شود.\n• هزینهٔ هر فایل پیش از شروع نشان داده می‌شود و خط‌هایی که ترجمه نشوند برگشت داده می‌شوند.\n• اگر ترجمه به‌خاطر خطای ما انجام نشود، اعتبار همان کار کامل برمی‌گردد.\n• درخواست بازپرداخت Stars را با /paysupport بفرستید؛ بازپرداخت فقط برای اعتبارِ مصرف‌نشده ممکن است.\n• فایل‌های شما فقط برای ترجمه پردازش می‌شوند و نتیجه در «کتابخانهٔ من» نگه داشته می‌شود تا خودتان پاکش کنید.",
  support: "برای مشکل پرداخت یا درخواست بازپرداخت، همین‌جا پیامتان را بعد از دستور بنویسید؛ مثلاً:\n/paysupport پرداخت کردم ولی اعتبار نیامد\nپیام شما با فهرست پرداخت‌هایتان برای پشتیبانی فرستاده می‌شود.",
  welcome: "",
  force_join: [],
  auto_delete: null,
  protect: null,
  api_translate: false,
  link_ttl_days: 0,
  broadcast_rate: 20             // messages per second
};

/* setting k: the admin's value, else the env value for the uploader options, else the default */
class Settings {
  constructor(store, cfg) { this.store = store; this.cfg = cfg || {}; }
  get(k) {
    const v = this.store.settingGet(k);
    if (v !== undefined && v !== null) return v;
    if (k === "force_join") return this.cfg.forceJoin || [];
    if (k === "auto_delete") return this.cfg.autoDelete || 0;
    if (k === "protect") return !!this.cfg.protect;
    if (k === "welcome") return this.cfg.welcome || "";
    const d = DEFAULTS[k];
    return d && typeof d === "object" ? JSON.parse(JSON.stringify(d)) : d;
  }
  set(k, v) { this.store.settingSet(k, v); }
  providers() {
    const p = Object.assign({}, this.get("providers"));
    for (const [k, v] of Object.entries(this.cfg.seedKeys || {})) if (v && !(p[k] && p[k].key)) p[k] = Object.assign({}, p[k], { key: v });
    return p;
  }
}

module.exports = { loadConfig, Settings, DEFAULTS, list, bool, int };
