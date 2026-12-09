/* The web panel at https://DOMAIN/admin: the owner runs the whole service from here — the bot token and admins (a setup
   wizard: token → admin → keys), provider keys, prices, models, speech to text, users and credits, payments and refunds,
   jobs, broadcast, app-connection keys, file links, backups, update, password and sessions.

   Information architecture (views.js NAV): overview (dashboard, reports) · users and sales (users → user detail,
   payments, jobs, broadcast) · bot (connection/token, admins, storage channel and link secret) · translation and AI
   (providers and keys → quick key form, model catalog → model settings, usage and key health, speech to text → engines,
   prices and packages) · links and connection (file links → link settings, app API keys) · system (general settings,
   audit log, backups, update, security and sessions). The phase-1 pages live in pages-p1.js.

   Security: a one-time setup link (24 h) creates the only account; passwords are scrypt hashes; the session cookie is
   __Host-, HttpOnly, Secure, SameSite=Strict; every POST needs the session's CSRF token and a same-origin Origin; login
   is rate-limited per IP and per username; pages are no-store with a strict CSP (scripts, styles and the font only from
   this origin) and frame-ancestors 'none'. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { TgError, Tg } = require("../tg");
const { WebAuth, rnd, eq, sha } = require("./auth");
const V = require("./views");
const D = require("./data");
const { EDIT, GROUPS, mask, hhmm } = require("../admin");
const { sealFile } = require("../secrets");
const { latest } = require("../migrate");
const { ZLLM } = require("../shared");
const runtime = require("../runtime");
const connect = require("../connect");
const links = require("../links");
const { qrPng } = require("../qr");
const S = require("../stt");
const { fromSession } = require("../audit");
const P1 = require("./pages-p1");
const P3 = require("./pages-p3");
const P2 = require("./pages-p2");
const PC = require("./pages-conf");
const { ROTATIONS } = require("../payments");

const { esc, fa, faNum, faShort, usd, date, when, bytes, layout, card, stat, btn, form, confirmBtn, field, toggle, grid, table, empty, alert, badge, pre, copyable, kv, toolbar, pager, barChart, meter, icon, initial, hidden } = V;
const COOKIE = "__Host-zb_s", PRE = "__Host-zb_pre", THEME = "zb_theme";
const BOOL_KEYS = ["protect", "api_translate", "stt_enabled", "stt_words", "stt_vad", "plan_fallback_credits", "pay_card_enabled", "pay_wallet_enabled", "pay_stars_enabled", "wallet_partial", "wallet_negative_reversal", "reverse_revoke_plan", "gift_enabled", "discount_enabled", "job_resume", "llm_no_think", "ban_support", "ban_show_reason", "ticket_notify_admins"];
/* settings with a few fixed choices → segmented buttons [value, label] */
const CHOICES = { plan_mode: [["plan_first", "اول پلن، بعد اعتبار"], ["plan_only", "فقط با پلن"], ["credits_only", "فقط اعتبار"]], plan_renew: [["parallel", "از همین حالا"], ["stack", "پس از پایان قبلی"]], card_rotation: Object.entries(ROTATIONS), pay_offset_mode: [["add", "بیشتر از قیمت"], ["sub", "کمتر از قیمت"]], dup_receipt_action: [["flag", "فقط برچسب"], ["block", "نپذیرفتن"]], spk_format: [["label", "«A: …» جلوی هر خط"], ["dash", "«- …» با تغییر گوینده"]], burn_preset: ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium"].map((x) => [x, x]) };
const FLASH = { saved: "تغییرات ذخیره شد.", token: "توکن ذخیره شد و ربات دوباره راه افتاد.", admin: "فهرست ادمین‌ها به‌روز شد.", keys: "کلیدها ذخیره شدند.", credit: "اعتبار به‌روز شد.", ban: "انجام شد.", refund: "بازپرداخت انجام شد.", bc: "ارسال پیام همگانی شروع شد؛ گزارشش در همین صفحه می‌آید.", revoked: "کلید باطل شد.", link: "انجام شد.", backup: "پشتیبان ساخته شد.", deleted: "پاک شد.", update: "درخواست به‌روزرسانی ثبت شد؛ چند دقیقهٔ دیگر این صفحه را تازه کنید.", pw: "رمز عوض شد؛ دوباره وارد شوید.", sec: "ذخیره شد.", model: "انجام شد.", welcome: "خوش آمدید! حالا ربات را راه بیندازید.", kill: "نشست بسته شد.", unadmin: "ادمین حذف شد." };
const STATE_FA = { no_token: "منتظر توکن", starting: "در حال اتصال…", running: "روشن", bad_token: "توکن نادرست", error: "خطا" };
const STATE_TONE = { running: "good", starting: "warn", no_token: "warn", bad_token: "bad", error: "bad" };
const JOB_ST = { queued: ["در صف", "info"], running: ["در حال اجرا", "brand"], done: ["موفق", "good"], failed: ["ناموفق", "bad"], cancelled: ["لغوشده", "warn"] };
const SRC_FA = { bot: "ربات", api: "برنامه (API)", stt: "گفتار به متن" };
const LEDGER_FA = { admin: "مدیر", api: "ترجمه از برنامه", batch: "ترجمهٔ فایل", ref: "پاداش دعوت", ref_new: "هدیهٔ دعوت", refund: "بازپرداخت Stars", refund_failed: "برگشت کار ناموفق", refund_partial: "برگشت بخشی", refund_restart: "برگشت پس از راه‌اندازی دوباره", stars: "خرید با Stars", stt: "گفتار به متن", stt_extra: "گفتار به متن (اضافه)", trial: "هدیهٔ شروع" };
const PER = 25;
const ASSETS = path.join(__dirname, "assets");
const FONT = (() => { try { return fs.readFileSync(path.join(ASSETS, "vazirmatn.woff2")); } catch { return null; } })();

/* the setting groups split into focused sections (each its own card and form; groupSave saves only what a form posts) */
const SECTIONS = {
  price: [
    { id: "pricing", title: "روش محاسبهٔ هزینه", icon: "tag", desc: "هزینهٔ ترجمهٔ هر فایل زیرنویس از اعتبار کاربر.", keys: ["price_mode", "price_per_line", "price_per_kchar", "min_cost"] },
    { id: "packages", title: "بسته‌های خرید با Stars", icon: "star", desc: "بسته‌هایی که کاربر در ربات با Telegram Stars می‌خرد.", keys: ["packages"] },
    { id: "gifts", title: "هدیه و دعوت", icon: "gift", desc: "اعتبار هدیهٔ کاربر تازه و پاداش دعوت دوستان.", keys: ["trial_credits", "ref_bonus", "ref_bonus_new"] }],
  models: [
    { id: "default", title: "مدل پیش‌فرض", icon: "cpu", desc: "مدلی که ترجمه‌ها با آن انجام می‌شود مگر کاربر مدل دیگری انتخاب کند.", keys: ["default_model"] },
    { id: "list", title: "مدل‌های قابل انتخاب", icon: "layers", desc: "فهرست مدل‌ها، سرویس هر کدام و ضریب قیمت.", keys: ["models"] },
    { id: "roles", title: "مدل نقش‌های دیگر و کیفیت", icon: "sliders", desc: "پیش‌فرض کلی؛ هر پلن و هر کاربر می‌تواند جداگانه عوضش کند (پلن‌ها › مدل‌ها و کیفیت).", keys: ["review_model", "proofread_model", "speakers_model", "tr_batch_size", "llm_temperature", "llm_no_think", "llm_retries"] },
    { id: "cost", title: "قیمت توکن (برای آمار هزینه)", icon: "coins", desc: "فقط برای محاسبهٔ هزینهٔ تقریبی در گزارش‌ها.", keys: ["model_prices"] },
    { id: "keys", title: "کلیدهای تمام‌شده", icon: "key", desc: "کلیدی که سهمیه‌اش تمام شده، پس از این مدت دوباره امتحان می‌شود؛ وضعیت هر کلید در «کلیدهای سرویس».", keys: ["key_cooldown_min"] }],
  stt: [
    { id: "general", title: "رفتار کلی", icon: "mic", desc: "ساخت زیرنویس از ویدیو و صدا.", keys: ["stt_enabled", "stt_lang", "stt_words", "stt_vad", "stt_proofread"] },
    { id: "chain", title: "موتورها", icon: "layers", desc: "ترتیب موتورهای گفتار به متن؛ وضعیت هر کدام در زبانهٔ «موتورها و مدل‌های محلی».", keys: ["stt_chain"] },
    { id: "pricing", title: "قیمت و محدودیت", icon: "tag", keys: ["stt_price_min", "stt_tr_price_min", "stt_max_min"] },
    { id: "perf", title: "کارایی و صف", icon: "zap", keys: ["stt_parallel", "stt_queue_max", "stt_chunk_sec", "stt_local_threads"] }],
  links: [
    { id: "access", title: "دسترسی به فایل", icon: "lock", keys: ["force_join", "protect"] },
    { id: "life", title: "مهلت و حذف خودکار", icon: "clock", keys: ["auto_delete", "link_ttl_days"] },
    { id: "api", title: "API برنامه", icon: "plug", keys: ["api_translate"] }],
  pay: [
    { id: "methods", title: "روش‌های پرداخت", icon: "card", desc: "هر روش را روشن یا خاموش کنید. درگاه آنلاین و رمزارز در فازهای بعد اضافه می‌شوند.", keys: ["pay_card_enabled", "pay_wallet_enabled", "pay_stars_enabled"] },
    { id: "plans", title: "پلن و اعتبار", icon: "layers", desc: "هزینهٔ کارها از پلن کم شود یا از اعتبار.", keys: ["plan_mode", "plan_fallback_credits", "plan_renew"] },
    { id: "cards", title: "کارت به کارت", icon: "coins", desc: "انتخاب کارت، مبلغ یکتای هر سفارش و مهلت پرداخت.", keys: ["card_rotation", "pay_offset_min", "pay_offset_max", "pay_offset_mode", "pay_expire_min", "pay_max_open", "pay_max_photos", "pay_max_text"] },
    { id: "review", title: "بررسی رسید", icon: "inbox", desc: "تأیید همیشه دستی است؛ این‌ها فقط به ادمین کمک می‌کنند.", keys: ["pay_reject_reasons", "dup_receipt_action"] },
    { id: "risk", title: "ریسک و تقلب", icon: "shield", desc: "امتیاز ریسک = جمع وزن برچسب‌ها.", keys: ["risk_weights", "risk_medium", "risk_high", "risk_new_user_hours", "risk_reject_count", "risk_fast_sec", "risk_many_orders"] },
    { id: "wallet", title: "کیف پول، هدیه و تخفیف", icon: "gift", keys: ["wallet_partial", "wallet_negative_reversal", "reverse_revoke_plan", "gift_enabled", "discount_enabled"] }],
  feat: [
    { id: "langs", title: "زبان‌های مقصد", icon: "message", desc: "زبان‌هایی که کاربر برای ترجمه انتخاب می‌کند؛ قیمت و دسترسی چندزبانه در «قابلیت‌ها».", keys: ["target_langs"] },
    { id: "rules", title: "قواعد خط و قالب‌ها", icon: "file", desc: "پروفایل‌های قواعد خط (اولی پیش‌فرض) و قالب‌های خروجی.", keys: ["line_profiles", "out_formats"] },
    { id: "speech", title: "گفتار: مدل چت صوتی و گوینده", icon: "mic", desc: "مدل کاتالوگی که صدا می‌شنود (مثلاً Gemini) و نمایش برچسب گوینده.", keys: ["stt_chat_model", "stt_chat_chunk_sec", "spk_format"] },
    { id: "burn", title: "زیرنویس سوخته", icon: "captions", desc: "ظاهر زیرنویس روی ویدیو و کیفیت ویدیوی خروجی (ffmpeg روی همین سرور).", keys: ["burn_font", "burn_font_size", "burn_outline", "burn_margin", "burn_max_height", "burn_crf", "burn_preset"] },
    { id: "queue", title: "صف کارها", icon: "layers", desc: "ادامهٔ کار قطع‌شده پس از ری‌استارت و نگه‌داری گزارش‌ها.", keys: ["job_resume", "job_resume_max", "job_log_keep_days"] },
    { id: "raw", title: "همهٔ قابلیت‌ها به‌صورت متن", icon: "sliders", desc: "همان جدول «قابلیت‌ها» به شکل متنی (برای ویرایش سریع یا رونوشت).", keys: ["features"] }],
  other: [
    { id: "limits", title: "محدودیت‌ها و کارایی", icon: "zap", desc: "اندازهٔ فایل‌ها و تعداد کارهای هم‌زمان.", keys: ["batch_parallel", "max_parallel", "max_file_kb", "max_lines", "broadcast_rate"] },
    { id: "users", title: "کاربران و پشتیبانی", icon: "users", desc: "پیش‌فرض محدودیت هر کاربر (۰ = نامحدود؛ پلن و تنظیم ویژهٔ کاربر عوضش می‌کنند)، کاربر مسدود و تیکت‌ها.", keys: ["user_jobs_day", "user_concurrent", "user_media_max_mb", "ban_support", "ban_show_reason", "ticket_notify_admins"] },
    { id: "texts", title: "متن‌های ربات", icon: "message", desc: "متن‌هایی که ربات به کاربران نشان می‌دهد.", keys: ["welcome", "terms", "support"] }]
};
const GROUP_META = {
  price: { title: "قیمت‌ها و بسته‌ها", desc: "هزینهٔ ترجمه، بسته‌های Stars و هدیه‌ها." },
  models: { title: "مدل‌های ترجمه", desc: "مدل‌های زبانی که ربات برای ترجمه به کار می‌برد." },
  stt: { title: "گفتار به متن", desc: "ساخت زیرنویس از ویدیو و صدا با Whisper." },
  links: { title: "تنظیمات لینک فایل", desc: "عضویت اجباری، جلوگیری از فوروارد، مهلت و حذف خودکار." },
  pay: { title: "تنظیمات پرداخت", desc: "روش‌های پرداخت، کارت به کارت، بررسی رسید، ریسک، کیف پول و کدها." },
  other: { title: "تنظیمات عمومی", desc: "محدودیت‌ها، کارایی و متن‌های ربات." },
  feat: { title: "گزینه‌ها: زبان‌ها، قواعد خط، سوخته و صف", desc: "فهرست‌ها و تنظیم‌های قابلیت‌های فاز ۲؛ روشن/خاموش، دسترسی و قیمت هر گزینه در «قابلیت‌ها»." }
};
const UNITS = { price_per_line: "اعتبار", price_per_kchar: "اعتبار", min_cost: "اعتبار", trial_credits: "اعتبار", ref_bonus: "اعتبار", ref_bonus_new: "اعتبار", batch_parallel: "فایل", max_parallel: "فایل", max_file_kb: "KB", max_lines: "خط", broadcast_rate: "پیام/ثانیه", auto_delete: "ثانیه", link_ttl_days: "روز", stt_price_min: "اعتبار/دقیقه", stt_tr_price_min: "اعتبار/دقیقه", stt_max_min: "دقیقه", stt_parallel: "فایل", stt_queue_max: "کار", stt_chunk_sec: "ثانیه", stt_local_threads: "رشته", pay_offset_min: "تومان", pay_offset_max: "تومان", pay_expire_min: "دقیقه", pay_max_open: "سفارش", pay_max_photos: "عکس", pay_max_text: "نویسه", risk_medium: "امتیاز", risk_high: "امتیاز", risk_new_user_hours: "ساعت", risk_reject_count: "سفارش", risk_fast_sec: "ثانیه", risk_many_orders: "سفارش", stt_chat_chunk_sec: "ثانیه", burn_font_size: "٪ ارتفاع", burn_margin: "٪ ارتفاع", burn_outline: "پیکسل", burn_max_height: "پیکسل", job_resume_max: "بار", job_log_keep_days: "روز", tr_batch_size: "خط", llm_retries: "بار", user_jobs_day: "کار", user_concurrent: "کار", user_media_max_mb: "MB" };
const STT_TABS = [["/admin/settings/stt", "تنظیمات", "sliders"], ["/admin/stt", "موتورها و مدل‌های محلی", "server"]];
const LINK_TABS = [["/admin/links", "آمار و مدیریت", "chart"], ["/admin/settings/links", "تنظیمات لینک", "sliders"]];
const BOT_TABS = [["/admin/bot", "اتصال و توکن", "bot"], ["/admin/bot/admins", "ادمین‌ها", "shield"], ["/admin/bot/storage", "کانال و امضا", "hash"]];

function nowS() { return Math.floor(Date.now() / 1000); }
function k0(o, ...keys) { return keys.some((k) => o[k] != null); }
function cookies(req) { const o = {}; String(req.headers.cookie || "").split(/;\s*/).forEach((p) => { const i = p.indexOf("="); if (i > 0) { try { o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch { /* bad cookie */ } } }); return o; }
function isPrivate(ip) { return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|::ffff:(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\.)/i.test(String(ip || "")); }
/* behind Caddy (a private address on the compose network) the client is the last X-Forwarded-For entry Caddy added */
function clientIp(req) {
  const ra = (req.socket && req.socket.remoteAddress) || "";
  const xf = String(req.headers["x-forwarded-for"] || "").split(",").map((x) => x.trim()).filter(Boolean);
  return isPrivate(ra) && xf.length ? xf[xf.length - 1] : ra;
}
const { Redirect } = P1; // one class, so pages-p1.js redirects too
function faDigits(s) { return String(s || "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)); }
function pageOf(url) { const n = parseInt(url.searchParams.get("page"), 10); return Number.isFinite(n) && n > 0 ? Math.min(n, 100000) : 1; }
function qs(base, params) { const u = new URLSearchParams(); Object.entries(params).forEach(([k, v]) => { if (v != null && v !== "" && !(k === "page" && Number(v) === 1)) u.set(k, v); }); const s = u.toString(); return base + (s ? "?" + s : ""); }
function userName(u) { return u ? ((u.first_name || "").trim() || (u.username ? "@" + u.username : String(u.id))) : "—"; }
function userCell(u, id) {
  const uid = u ? u.id : id;
  return '<a class="cell-user" href="/admin/users/' + uid + '"><span class="avatar">' + initial(u ? u.first_name || u.username || uid : uid) + '</span><span><span class="cell-title">' + esc(userName(u || { id: uid })) + '</span><span class="cell-sub ltr">' + (u && u.username ? "@" + esc(u.username) + " · " : "") + uid + "</span></span></a>";
}
function userLink(u, id) { const uid = u && u.id || id; return '<a href="/admin/users/' + uid + '"><span class="cell-title">' + esc(userName(u || { id: uid })) + '</span></a><span class="cell-sub ltr">' + uid + "</span>"; }
function jobBadge(st) { const x = JOB_ST[st] || [st, ""]; return badge(false, x[0], x[1] || "plain"); }
function pct(a, b) { return b ? Math.round(a / b * 100) : 0; }

/* a setting → the text the form shows (what EDIT's parser reads back) */
function fieldText(k, v) {
  if (k === "packages") return (v || []).map((p) => p.stars + " " + p.credits + " " + (p.title || "")).join("\n");
  if (k === "model_prices") return (v || []).map((x) => x.join(" ")).join("\n");
  if (k === "stt_chain") return (v || []).map((e) => e.svc + " | " + e.model).join("\n");
  if (k === "force_join") return (v || []).join(" ");
  if (k === "models") return EDIT.models[3](v);
  if (k === "pay_reject_reasons") return (v || []).join("\n");
  if (k === "risk_weights") return Object.entries(v || {}).map(([a, b]) => a + " " + b).join("\n");
  if (["features", "target_langs", "line_profiles", "out_formats"].includes(k)) return EDIT[k][3](v);
  if (v == null) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/* "METHOD /api/admin/…" → handler(ctx) → the JSON answer (ok:true is added) */
const ADMIN_API = Object.assign({
  "GET /api/admin/health": function () { return this.health(); }
}, P1.API, P3.API, P2.API, PC.API);

class Panel {
  constructor(app, opt = {}) {
    this.app = app; this.cfg = app.cfg; this.s = app.store;
    this.auth = new WebAuth(app.store, opt);
    this.runner = null; // set by main.js (Api.runner)
    this.secure = opt.secure !== false;
  }
  hasUsers() { return this.auth.hasUsers(); }
  sweep() { this.auth.sweep(); }
  get dataDir() { return this.cfg.dataDir; }
  get backupDir() { return path.join(this.dataDir, "backups"); }

  /* ---------- HTTP plumbing ---------- */
  headers(res, extra) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (this.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; connect-src 'self'; script-src 'self'" + (extra && extra.tgWidget ? " https://telegram.org; frame-src https://oauth.telegram.org" : ""));
  }
  html(res, status, body, extra) {
    this.headers(res, extra);
    const b = Buffer.from(body);
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Content-Length": b.length });
    res.end(b);
  }
  redirect(res, to, cookieList) {
    this.headers(res);
    const h = { Location: to };
    if (cookieList && cookieList.length) h["Set-Cookie"] = cookieList;
    res.writeHead(303, h); res.end();
  }
  cookie(name, val, maxAge) { return name + "=" + encodeURIComponent(val) + "; Path=/; HttpOnly; SameSite=Strict" + (this.secure || name.startsWith("__Host-") ? "; Secure" : "") + (maxAge != null ? "; Max-Age=" + maxAge : ""); }
  async body(req, limit = 256 * 1024) {
    const ct = String(req.headers["content-type"] || "");
    if (!/^application\/x-www-form-urlencoded/i.test(ct)) { req.resume(); throw Object.assign(new Error("bad content type"), { status: 415 }); }
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error("too large"), { status: 413 }); parts.push(c); }
    return Object.fromEntries(new URLSearchParams(Buffer.concat(parts).toString("utf8")));
  }
  /* same origin: the Origin a browser sends with a form POST must be this host */
  sameOrigin(req) {
    const o = req.headers.origin;
    if (!o) return true; // very old browsers; the CSRF token still has to match
    const host = String(req.headers.host || "");
    return o === "https://" + host || o === "http://" + host || (this.cfg.publicUrl && o === this.cfg.publicUrl);
  }
  static(res, p) {
    const send = (type, body, age) => { res.writeHead(200, { "Content-Type": type, "Content-Length": Buffer.byteLength(body), "Cache-Control": "public, max-age=" + age, "X-Content-Type-Options": "nosniff" }); res.end(body); };
    if (p === "/admin/static/panel.css") return send("text/css; charset=utf-8", V.CSS, 86400), true;
    if (p === "/admin/static/panel.js") return send("text/javascript; charset=utf-8", V.JS, 86400), true;
    if (p === "/admin/static/vazirmatn.woff2" && FONT) return send("font/woff2", FONT, 30 * 86400), true;
    return false;
  }
  /* what every signed-in page shows around its content: the bot's state (top bar) and failed jobs (sidebar) */
  chrome() {
    const st = this.runner ? this.runner.status() : { state: this.cfg.token ? "running" : "no_token" };
    let failed = 0;
    let pending = 0;
    try { failed = this.s.get("SELECT COUNT(*) AS n FROM jobs WHERE status='failed' AND created_at>?", nowS() - 86400).n; pending = this.s.get("SELECT COUNT(*) AS n FROM orders WHERE status='submitted'").n; } catch { /* fine */ }
    return { botState: { tone: STATE_TONE[st.state] || "", label: "ربات: " + (STATE_FA[st.state] || st.state) }, counts: { failed, pending } };
  }

  async handle(req, res, url) {
    const p = url.pathname.replace(/\/+$/, "") || "/";
    let theme = "";
    try {
      if (p.startsWith("/admin/static/") && req.method === "GET" && this.static(res, p)) return;
      if (req.method !== "GET" && req.method !== "POST") { res.writeHead(405); return res.end(); }
      const ck = cookies(req), ip = clientIp(req);
      theme = ck[THEME] === "dark" || ck[THEME] === "light" ? ck[THEME] : "";
      const m = /^\/admin\/setup\/([A-Za-z0-9_-]{1,200})$/.exec(p);
      if (m) return await this.setup(req, res, m[1], ck, ip, theme);
      if (p === "/admin/login") return await this.login(req, res, url, ck, ip, theme);
      if (p === "/admin/tg-auth") return await this.tgAuth(req, res, url, ip);
      const sess = this.auth.session(ck[COOKIE]);
      if (!sess) {
        if (req.method === "POST") { res.writeHead(403); return res.end(); }
        return this.redirect(res, "/admin/login");
      }
      const wrap = (o) => layout(Object.assign({ sess, path: p, theme }, this.chrome(), o));
      let form = null;
      if (req.method === "POST") {
        form = await this.body(req);
        if (!this.sameOrigin(req) || !form.csrf || !eq(form.csrf, sess.csrf)) return this.html(res, 403, wrap({ title: "درخواست رد شد", body: card("", empty("shield", "این فرم از همین پنل فرستاده نشده (CSRF)", "صفحه را تازه کنید و دوباره بفرستید.", btn("بازگشت به داشبورد", { href: "/admin", kind: "secondary" }))) }));
      }
      const ctx = { req, res, url, p, sess, form, ip, flash: FLASH[url.searchParams.get("m")] || "" };
      const out = await this.route(ctx);
      if (out instanceof Redirect) return this.redirect(res, out.to);
      if (out === undefined) return; // the handler answered (a download)
      if (out === null) return this.html(res, 404, wrap({ title: "پیدا نشد", body: card("", empty("search", "این صفحه پیدا نشد", "نشانی را بررسی کنید یا از منو به بخش دیگری بروید.", btn("داشبورد", { href: "/admin", icon: "dashboard" }))) }));
      return this.html(res, out.status || 200, wrap(Object.assign({ flash: ctx.flash }, out)));
    } catch (e) {
      if (e && e.status) { if (!res.headersSent) { res.writeHead(e.status); res.end(); } return; }
      this.app.log("panel", req.method, p, "error:", e && (e.stack || e.message));
      if (!res.headersSent) this.html(res, 500, layout({ title: "خطا", theme, body: card("", empty("error", "خطای داخلی سرور", "گزارش ربات (<span class=\"mono\">zbot logs</span>) جزئیات را دارد.", btn("بازگشت به داشبورد", { href: "/admin", kind: "secondary" }))), path: p }));
    }
  }
  /* ---------- JSON routes for the panel's own scripts: /api/admin/* ----------
     Every call needs the panel session cookie and X-CSRF equal to that session's CSRF token (the page carries it in
     <meta name="zb-csrf">; client.js › zbApi sends it); a write also needs a same-origin Origin. Answers are JSON
     {ok:true, …} or {ok:false, error, message}. Add a route to ADMIN_API below. */
  jsonOut(res, status, obj) {
    if (res.headersSent) return;
    const b = Buffer.from(JSON.stringify(obj));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": b.length });
    res.end(b);
  }
  async jsonBody(req, limit = 256 * 1024) {
    if (!/^application\/json/i.test(String(req.headers["content-type"] || ""))) { req.resume(); throw Object.assign(new Error("bad content type"), { status: 415 }); }
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error("too large"), { status: 413 }); parts.push(c); }
    if (!n) return {};
    try { return JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { throw Object.assign(new Error("bad json"), { status: 400 }); }
  }
  async adminApi(req, res, url) {
    const p = url.pathname.replace(/\/+$/, "");
    const no = (status, error, message) => this.jsonOut(res, status, { ok: false, error, message });
    try {
      const sess = this.auth.session(cookies(req)[COOKIE]);
      if (!sess) { req.resume(); return no(401, "unauthorized", "وارد پنل نشده‌اید."); }
      const tok = String(req.headers["x-csrf"] || "");
      if (!tok || !eq(tok, sess.csrf) || (req.method !== "GET" && !this.sameOrigin(req))) { req.resume(); return no(403, "csrf", "درخواست از همین پنل فرستاده نشده (CSRF)."); }
      const h = ADMIN_API[req.method + " " + p];
      if (!h) { req.resume(); return no(404, "not_found", "پیدا نشد."); }
      const body = req.method === "GET" ? null : await this.jsonBody(req);
      const out = await h.call(this, { req, res, url, p, sess, body, ip: clientIp(req) });
      return this.jsonOut(res, 200, Object.assign({ ok: true }, out));
    } catch (e) {
      if (e && e.status) return no(e.status, "bad_request", "درخواست درست نیست.");
      if (e && e.user) return no(400, "invalid", e.message);
      this.app.log("admin api", req.method, p, "error:", e && (e.stack || e.message));
      return no(500, "internal", "خطای داخلی سرور.");
    }
  }
  health() {
    const st = this.runner ? this.runner.status() : { state: this.cfg.token ? "running" : "no_token" };
    let schema = 0;
    try { schema = this.s.get("SELECT MAX(version) AS v FROM schema_version").v || 0; } catch { /* no table */ }
    return {
      version: process.env.ZBOT_VERSION || "unknown", schema, schema_latest: latest(), bot: st.state,
      keys: this.app.engine.keyStates().map((k) => ({ id: k.id, provider: k.provider, n: k.n, label: k.label, mask: k.mask, enabled: k.enabled, state: k.state, until: k.until || null, reason: k.reason || null, error: k.error ? { at: k.error.at, status: k.error.status, message: k.error.msg } : null }))
    };
  }

  route(c) {
    const p = c.p, get = c.req.method === "GET";
    if (p === "/admin" && get) return this.home(c);
    if (p === "/admin/reports" && get) return this.reportsPage(c);
    if (p === "/admin/logout" && !get) { this.auth.destroy(cookies(c.req)[COOKIE]); return this.redirect(c.res, "/admin/login", [this.cookie(COOKIE, "", 0)]); }
    if (p === "/admin/bot") return get ? this.botPage(c) : this.botSave(c);
    if (p === "/admin/bot/admins" && get) return this.adminsPage(c);
    if (p === "/admin/bot/storage" && get) return this.storagePage(c);
    if (p === "/admin/bot/admin-add" && !get) return this.adminAdd(c);
    if (p === "/admin/bot/admin-remove" && !get) return this.adminRemove(c);
    if (p === "/admin/keys") return get ? this.keysPage(c) : this.keysSave(c);
    const p1 = this.routeP1(c);
    if (p1 !== null) return p1;
    const p3 = this.routeP3(c);
    if (p3 !== null) return p3;
    const p2 = this.routeP2(c);
    if (p2 !== null) return p2;
    const pc = this.routeConf(c);
    if (pc !== null) return pc;
    const g = /^\/admin\/settings\/(\w+)$/.exec(p);
    if (g && GROUPS[g[1]]) return get ? this.groupPage(c, g[1]) : this.groupSave(c, g[1]);
    if (p === "/admin/stt" && get) return this.sttPage(c);
    if (p === "/admin/stt/model" && !get) return this.sttModel(c);
    if (p === "/admin/users" && get) return this.usersPage(c);
    const u = /^\/admin\/users\/(\d{1,20})$/.exec(p);
    if (u && get) return this.userPage(c, Number(u[1]));
    if (p === "/admin/users/credit" && !get) return this.userCredit(c);
    if (p === "/admin/users/ban" && !get) return this.userBan(c);
    if (p === "/admin/payments" && get) return this.paymentsPage(c);
    if (p === "/admin/payments/refund" && !get) return this.refund(c);
    if (p === "/admin/jobs" && get) return this.jobsPage(c);
    if (p === "/admin/broadcast") return get ? this.broadcastPage(c) : this.broadcastSend(c);
    if (p === "/admin/apikeys" && get) return this.apiKeysPage(c);
    if (p === "/admin/apikeys/new" && !get) return this.apiKeyNew(c);
    if (p === "/admin/apikeys/revoke" && !get) return this.apiKeyRevoke(c);
    if (p === "/admin/links") return get ? this.linksPage(c) : this.linksSave(c);
    if (p === "/admin/backups" && get) return this.backupsPage(c);
    if (p === "/admin/backups/new" && !get) return this.backupNew(c);
    if (p === "/admin/backups/delete" && !get) return this.backupDelete(c);
    const dl = /^\/admin\/backups\/dl\/([\w.-]+)$/.exec(p);
    if (dl && get) return this.backupDownload(c, dl[1]);
    if (p === "/admin/update") return get ? this.updatePage(c) : this.updateRequest(c);
    if (p === "/admin/security") return get ? this.securityPage(c) : this.securitySave(c);
    return null;
  }

  /* ---------- setup link and login ---------- */
  preToken(res, ck) {
    const pre1 = ck[PRE] && /^[A-Za-z0-9_-]{20,}$/.test(ck[PRE]) ? ck[PRE] : rnd(24);
    res.setHeader("Set-Cookie", this.cookie(PRE, pre1, 3600));
    return pre1;
  }
  async setup(req, res, token, ck, ip, theme) {
    const valid = this.auth.setupValid(token);
    if (!valid) {
      this.auth.ipLimit.hit(ip); // guessing links costs the same as guessing passwords
      return this.html(res, 404, layout({ title: "لینک راه‌اندازی", theme, body: card("", empty("lock", "لینک راه‌اندازی معتبر نیست", "این لینک معتبر نیست، استفاده شده یا بیش از ۲۴ ساعت از ساختش گذشته است. روی سرور یک لینک تازه بسازید:") + pre("zbot admin-link")) }));
    }
    let error = "";
    if (req.method === "POST") {
      const f = await this.body(req);
      if (!this.sameOrigin(req) || !f.pre || !ck[PRE] || !eq(f.pre, ck[PRE])) error = "فرم منقضی شده؛ صفحه را تازه کنید.";
      else if (f.password !== f.password2) error = "دو رمز یکی نیستند.";
      else {
        try {
          const u = this.auth.completeSetup(token, String(f.username || "").trim(), String(f.password || ""));
          const se = this.auth.createSession({ userId: u.id, ip, ua: req.headers["user-agent"] });
          this.app.log("web panel: owner account created (" + u.username + ")");
          return this.redirect(res, "/admin?m=welcome", [this.cookie(COOKIE, se.id), this.cookie(PRE, "", 0)]);
        } catch (e) { error = e.message; }
      }
    }
    const pre1 = this.preToken(res, ck);
    const redo = this.auth.hasUsers() ? alert("warn", "حساب مدیر از قبل هست؛ ساختن حساب تازه با این لینک، حساب قبلی و همهٔ نشست‌ها را حذف می‌کند (بازیابی دسترسی).", { compact: true }) : "";
    const body = card("", "<h1>ساخت حساب مدیر</h1><p class=\"sub\">این لینک فقط یک بار کار می‌کند. نام کاربری و رمزی بسازید که فقط خودتان بدانید؛ بعد از آن همهٔ تنظیمات ربات از همین پنل انجام می‌شود.</p>" + redo +
      '<form method="post"><input type="hidden" name="pre" value="' + esc(pre1) + '">' +
      field("username", "نام کاربری", { dir: "ltr", auto: "username", required: true, icon: "user", help: "۳ تا ۳۲ نویسهٔ انگلیسی، عدد یا ‎_ . @ -‎" }) +
      field("password", "رمز", { type: "password", dir: "ltr", auto: "new-password", required: true, icon: "lock", help: "دست‌کم ۱۰ نویسه؛ عبارت بلند بهتر از رمز کوتاه پیچیده است." }) +
      field("password2", "تکرار رمز", { type: "password", dir: "ltr", auto: "new-password", required: true, icon: "lock" }) +
      btn("ساخت حساب و ورود", { block: true, size: "lg", icon: "check" }) + "</form>");
    return this.html(res, error ? 400 : 200, layout({ title: "راه‌اندازی پنل", body, error, theme, sub: "راه‌اندازی پنل" }));
  }
  async login(req, res, url, ck, ip, theme) {
    if (this.auth.session(ck[COOKIE])) return this.redirect(res, "/admin");
    let error = "";
    if (!this.auth.hasUsers()) error = "هنوز حساب مدیری ساخته نشده. روی سرور «zbot admin-link» را بزنید و لینک راه‌اندازی را باز کنید.";
    if (req.method === "POST") {
      const f = await this.body(req);
      if (!this.sameOrigin(req) || !f.pre || !ck[PRE] || !eq(f.pre, ck[PRE])) error = "فرم منقضی شده؛ دوباره امتحان کنید.";
      else {
        const r = await this.auth.login(f.username, f.password, ip);
        if (r.user) {
          const se = this.auth.createSession({ userId: r.user.id, ip, ua: req.headers["user-agent"] });
          this.app.log("web panel: login", r.user.username, ip);
          return this.redirect(res, "/admin", [this.cookie(COOKIE, se.id), this.cookie(PRE, "", 0)]);
        }
        error = r.error;
        this.app.log("web panel: failed login", String(f.username || "").slice(0, 40), ip);
      }
    }
    if (url.searchParams.get("e") === "tg") error = "ورود با تلگرام پذیرفته نشد (فقط ادمین‌های ربات، و فقط وقتی در «امنیت» روشن باشد).";
    const pre1 = this.preToken(res, ck);
    const tgOn = this.s.kvGet("web:tg_login", false) && this.app.username && this.cfg.publicUrl;
    const widget = tgOn ? '<div class="or">یا با حساب تلگرام ادمین</div><div class="tg-widget"><script async src="https://telegram.org/js/telegram-widget.js?22" data-telegram-login="' + esc(this.app.username) + '" data-size="large" data-auth-url="' + esc(this.cfg.publicUrl + "/admin/tg-auth") + '" data-request-access="write"></script></div>' : "";
    const body = card("", "<h1>ورود به پنل</h1><p class=\"sub\">برای مدیریت ربات وارد شوید.</p>" +
      '<form method="post"><input type="hidden" name="pre" value="' + esc(pre1) + '">' +
      field("username", "نام کاربری", { dir: "ltr", auto: "username", required: true, icon: "user" }) + field("password", "رمز", { type: "password", dir: "ltr", auto: "current-password", required: true, icon: "lock" }) +
      btn("ورود", { block: true, size: "lg" }) + "</form>" + widget + '<p class="help mt-4">رمز را فراموش کردید؟ روی سرور <span class="mono">zbot admin-link</span> لینک راه‌اندازی تازه می‌دهد.</p>');
    return this.html(res, error && req.method === "POST" ? 401 : 200, layout({ title: "ورود به پنل", body, error, theme }), { tgWidget: !!tgOn });
  }
  async tgAuth(req, res, url, ip) {
    const q = Object.fromEntries(url.searchParams);
    const blocked = this.auth.ipLimit.blocked(ip);
    const id = !blocked && this.s.kvGet("web:tg_login", false) ? this.auth.checkTelegram(q, this.cfg.token) : "";
    if (!id || !this.app.isAdmin(Number(id))) { this.auth.ipLimit.hit(ip); return this.redirect(res, "/admin/login?e=tg"); }
    const se = this.auth.createSession({ tgId: Number(id), ip, ua: req.headers["user-agent"] });
    this.app.log("web panel: telegram login", id, ip);
    return this.redirect(res, "/admin", [this.cookie(COOKIE, se.id)]);
  }

  /* ---------- dashboard: the control center ---------- */
  steps() {
    const st = this.runner ? this.runner.status() : { state: this.cfg.token ? "running" : "no_token" };
    return [
      { done: !!this.cfg.token && st.state === "running", title: "توکن ربات", text: st.state === "bad_token" ? "توکن پذیرفته نشد؛ دوباره وارد کنید." : "از ‎@BotFather‎ بگیرید و در صفحهٔ «اتصال ربات» بگذارید.", href: "/admin/bot" },
      { done: this.cfg.admins.length > 0, title: "ادمین ربات", text: "به ربات «/start» بدهید و در صفحهٔ «ادمین‌ها» خودتان را ادمین کنید (یا شناسهٔ عددی را بنویسید).", href: "/admin/bot/admins" },
      { done: this.app.engine.ready(), title: "کلید ترجمه", text: "کلید یکی از سرویس‌ها (مثلاً DeepSeek) را در «کلیدهای سرویس» بگذارید.", href: "/admin/keys" },
      { done: this.app.stt.ready(), title: "گفتار به متن (اختیاری)", text: "کلید Groq یا OpenAI برای ساخت زیرنویس از ویدیو و صدا.", href: "/admin/keys", optional: true }
    ];
  }
  readJson(f) { try { return JSON.parse(fs.readFileSync(path.join(this.dataDir, f), "utf8")); } catch { return null; } }
  backups() {
    try { return fs.readdirSync(this.backupDir).filter((f) => /^bot-[\w-]+\.db$/.test(f)).map((f) => { const st = fs.statSync(path.join(this.backupDir, f)); return { name: f, size: st.size, at: Math.floor(st.mtimeMs / 1000) }; }).sort((a, b) => b.at - a.at); } catch { return []; }
  }
  home(c) {
    const st = this.runner ? this.runner.status() : { state: this.cfg.token ? "running" : "no_token", mode: this.cfg.webhook ? "webhook" : "polling" };
    const steps = this.steps(), req = steps.filter((x) => !x.optional), doneN = req.filter((x) => x.done).length, need = req.length - doneN;
    const O = D.overview(this.s), engineOk = this.app.engine.ready(), sttOn = this.app.settings.get("stt_enabled") !== false, sttOk = this.app.stt.ready();
    const disk = D.disk(this.dataDir), bk = this.backups()[0], upSt = this.readJson("update-status.json"), upPending = fs.existsSync(path.join(this.dataDir, "update-request"));
    let html = "";

    /* setup wizard until the required steps are done */
    if (need) {
      html += card("راه‌اندازی (" + fa(doneN) + " از " + fa(req.length) + ")", '<div class="card-body pt-0">' + meter(doneN, req.length) + "</div>" +
        '<ol class="steps">' + steps.map((x, i) => '<li class="' + (x.done ? "done" : "") + '"><span class="step-n">' + (x.done ? icon("check", "ic-sm") : fa(i + 1)) + '</span><div class="grow"><span class="t">' + esc(x.title) + '</span><span class="d">' + esc(x.text) + "</span></div>" +
          (x.done ? badge(true, "انجام شد") : btn(x.optional ? "تنظیم" : "انجام", { href: x.href, size: "sm", kind: x.optional ? "secondary" : "primary" })) + "</li>").join("") + "</ol>",
        { icon: "wand", desc: "چند قدم تا آماده شدن ربات مانده است.", flush: true, cls: "setup" });
    }
    /* alerts from the real state */
    const al = [];
    if (st.state === "bad_token") al.push(alert("bad", "تلگرام توکن ربات را نپذیرفت. توکن تازه را در «اتصال ربات» بگذارید.", { title: "توکن نادرست" }));
    else if (st.state === "error" && st.error) al.push(alert("bad", st.error, { title: "خطای اتصال ربات" }));
    if (O.jobs.day.bad) al.push(alert("warn", '<a href="/admin/jobs?status=failed">' + faNum(O.jobs.day.bad) + " کار در ۲۴ ساعت گذشته ناموفق بوده</a>؛ اعتبار این کارها خودکار برگشت داده شده است.", { raw: true, title: "کارهای ناموفق" }));
    if (disk && disk.total && disk.free / disk.total < 0.1) al.push(alert("bad", "کمتر از ۱۰٪ فضای دیسک سرور خالی است (" + bytes(disk.free) + " آزاد).", { title: "فضای دیسک کم است" }));
    if (this.app.admin.bcRunning) al.push(alert("info", "یک پیام همگانی در حال ارسال است.", { compact: true }));
    if (upPending) al.push(alert("info", "درخواست به‌روزرسانی ثبت شده و در انتظار اجراست.", { compact: true }));
    if (!need && O.users.total && (!bk || bk.at < nowS() - 7 * 86400)) al.push(alert("info", (bk ? "آخرین پشتیبان " + V.ago(bk.at) + " ساخته شده." : "هنوز پشتیبانی از پایگاه داده ساخته نشده.") + ' <a href="/admin/backups">ساخت پشتیبان</a>', { raw: true, compact: true }));
    html += al.join("");

    /* key numbers */
    const trend = O.pay.starsPrev30 ? Math.round((O.pay.stars30 - O.pay.starsPrev30) / O.pay.starsPrev30 * 100) : null;
    html += '<div class="stats">' +
      stat({ label: "کاربران", value: faShort(O.users.total), icon: "users", href: "/admin/users", sub: '<span class="up ltr">+' + faNum(O.users.new24) + "</span> در ۲۴ ساعت · " + faNum(O.users.active7) + " فعال ۷ روز" }) +
      stat({ label: "درآمد ۳۰ روز", value: faShort(O.pay.stars30), unit: "Stars", icon: "star", tone: "warn", href: "/admin/payments", sub: trend == null ? "از " + faNum(O.pay.count30) + " پرداخت · کل " + faShort(O.pay.stars) + "⭐" : '<span class="' + (trend >= 0 ? "up" : "down") + '">' + (trend >= 0 ? "+" : "−") + faNum(Math.abs(trend)) + "٪</span> نسبت به ۳۰ روز قبل" }) +
      stat({ label: "کارهای ۲۴ ساعت", value: faNum(O.jobs.day.c), icon: "layers", tone: O.jobs.day.bad ? "bad" : "good", href: "/admin/jobs", sub: "موفق " + faNum(O.jobs.day.ok) + " · ناموفق " + faNum(O.jobs.day.bad) + (O.jobs.active ? " · " + faNum(O.jobs.active) + " در جریان" : "") }) +
      stat({ label: "اعتبار در حساب‌ها", value: faShort(O.credits.outstanding), icon: "coins", tone: "info", href: "/admin/reports", sub: "مصرف‌شده تا امروز: " + faShort(O.credits.spent) }) + "</div>";

    /* charts + system status */
    const rev = D.series(this.s, { table: "payments", where: "status='paid'", v: "COALESCE(SUM(stars),0)", days: 30 });
    const jobs = D.series(this.s, { table: "jobs", v: "SUM(CASE WHEN status='failed' THEN 0 ELSE 1 END)", v2: "SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END)", days: 14 });
    const revSum = rev.reduce((a, x) => a + x.v, 0), jobSum = jobs.reduce((a, x) => a + x.v + x.v2, 0);
    const charts = card("درآمد Stars", revSum ? '<div class="chart-total">' + faNum(revSum) + ' <span class="small muted">Stars در ۳۰ روز</span></div>' + barChart(rev, { unit: "Stars", aria: "درآمد روزانه" }) : empty("star", "هنوز پرداختی در ۳۰ روز گذشته نیست", "خریدهای Stars کاربران اینجا روز به روز دیده می‌شود."),
      { icon: "chart", action: '<a class="card-link" href="/admin/payments">همهٔ پرداخت‌ها' + icon("left", "ic-sm") + "</a>" }) +
      card("کارهای ۱۴ روز گذشته", jobSum ? '<div class="legend mb-4"><span><i></i>موفق یا در جریان</span><span><i class="b2"></i>ناموفق</span></div>' + barChart(jobs, { label2: "ناموفق", aria: "کارهای روزانه" }) : empty("layers", "هنوز کاری انجام نشده", "ترجمه‌ها و زیرنویس‌های ساخته‌شده اینجا دیده می‌شوند."),
        { icon: "activity", action: '<a class="card-link" href="/admin/jobs">همهٔ کارها' + icon("left", "ic-sm") + "</a>" });
    const sline = (ic, label, val) => '<li><span class="lbl">' + icon(ic) + esc(label) + "</span>" + val + "</li>";
    const status = card(need ? "وضعیت سیستم" : "ربات آماده است", '<ul class="list status-list">' +
      sline("bot", "ربات", badge(st.state === "running", STATE_FA[st.state] || st.state, STATE_TONE[st.state]) + (st.username ? ' <a class="small ltr" href="https://t.me/' + esc(st.username) + '" rel="noreferrer">@' + esc(st.username) + "</a>" : "")) +
      sline("globe", "دریافت پیام", '<span class="small">' + (st.mode === "webhook" ? "Webhook" : "Long polling") + "</span>") +
      sline("cpu", "ترجمه", badge(engineOk, engineOk ? "آماده" : "کلید ندارد")) +
      sline("mic", "گفتار به متن", sttOn ? badge(sttOk, sttOk ? "آماده" : "موتوری آماده نیست") : badge(false, "خاموش", "plain")) +
      sline("layers", "صف کارها", '<span class="small">' + (O.jobs.active ? faNum(O.jobs.running) + " در اجرا · " + faNum(O.jobs.queued) + " در صف" : "خالی") + "</span>") +
      (disk ? '<li><span class="lbl">' + icon("disk") + 'دیسک</span><span class="small nowrap">' + bytes(disk.free) + " آزاد از " + bytes(disk.total) + "</span></li><li>" + meter(disk.total - disk.free, disk.total) + "</li>" : "") +
      sline("database", "پایگاه داده", '<span class="small">' + bytes(D.dbSize(this.dataDir)) + (bk ? " · پشتیبان " + esc(V.ago(bk.at)) : " · بدون پشتیبان") + "</span>") +
      sline("upgrade", "نسخه", '<span class="small mono">' + esc(process.env.ZBOT_VERSION || "نامعلوم") + "</span>" + (upSt ? " " + badge(!!upSt.ok, upSt.ok ? "به‌روز شده" : "به‌روزرسانی ناموفق", upSt.ok ? "good" : "bad") : "")) +
      "</ul>", { icon: "server", flush: true, action: '<a class="card-link" href="/admin/bot">جزئیات' + icon("left", "ic-sm") + "</a>" });
    const quick = card("دسترسی سریع", '<div class="quick">' +
      '<a href="/admin/broadcast">' + icon("megaphone") + "پیام همگانی</a>" +
      '<a href="/admin/users">' + icon("gift") + "افزودن اعتبار</a>" +
      form("/admin/backups/new", c.sess, '<button type="submit">' + icon("database") + "ساخت پشتیبان</button>", "", { foot: false }) +
      '<a href="/admin/apikeys">' + icon("plug") + "کلید اتصال تازه</a>" +
      '<a href="/admin/settings/price">' + icon("tag") + "قیمت‌ها</a>" +
      '<a href="/admin/keys">' + icon("key") + "کلیدها</a></div>", { icon: "zap" });
    html += '<div class="grid g-main"><div class="stack">' + charts + "</div><div class=\"stack\">" + status + quick + "</div></div>";

    /* recent activity */
    const pays = this.s.all("SELECT p.*, u.username, u.first_name FROM payments p LEFT JOIN users u ON u.id=p.user_id ORDER BY p.id DESC LIMIT 5");
    const recentJobs = this.s.all("SELECT j.id, j.name, j.status, j.source, j.created_at, j.error, j.user_id, u.username, u.first_name FROM jobs j LEFT JOIN users u ON u.id=j.user_id ORDER BY j.created_at DESC LIMIT 6");
    const newUsers = this.s.all("SELECT id, username, first_name, created_at, credits FROM users ORDER BY created_at DESC LIMIT 5");
    const li = (ic, title, sub, right) => '<li><span class="avatar">' + ic + '</span><div class="grow"><span class="cell-title">' + title + '</span><span class="cell-sub">' + sub + "</span></div>" + right + "</li>";
    html += '<h2 class="section-title">آخرین فعالیت‌ها</h2><div class="grid g3">' +
      card("پرداخت‌ها", pays.length ? '<ul class="list">' + pays.map((p) => li(icon("star", "ic-sm"), "<bdi>" + faNum(p.stars) + " Stars</bdi> · " + faNum(p.credits) + " اعتبار", '<a href="/admin/users/' + p.user_id + '">' + esc(userName({ id: p.user_id, username: p.username, first_name: p.first_name })) + "</a> · " + when(p.created_at), p.status === "refunded" ? badge(false, "بازپرداخت", "warn") : "")).join("") + "</ul>" : empty("card", "پرداختی نیست", ""), { flush: true, action: '<a class="card-link" href="/admin/payments">همه</a>' }) +
      card("کارها", recentJobs.length ? '<ul class="list">' + recentJobs.map((j) => li(icon(j.source === "stt" ? "mic" : j.source === "api" ? "plug" : "file", "ic-sm"), esc(j.name || j.id), '<a href="/admin/users/' + j.user_id + '">' + esc(userName({ id: j.user_id, username: j.username, first_name: j.first_name })) + "</a> · " + when(j.created_at), jobBadge(j.status))).join("") + "</ul>" : empty("layers", "کاری نیست", ""), { flush: true, action: '<a class="card-link" href="/admin/jobs">همه</a>' }) +
      card("کاربران تازه", newUsers.length ? '<ul class="list">' + newUsers.map((u) => li(initial(u.first_name || u.username || u.id), '<a href="/admin/users/' + u.id + '">' + esc(userName(u)) + "</a>", when(u.created_at), '<span class="small muted nowrap">' + faNum(u.credits) + " اعتبار</span>")).join("") + "</ul>" : empty("users", "هنوز کاربری نیست", "وقتی کسی ربات را باز کند اینجا دیده می‌شود."), { flush: true, action: '<a class="card-link" href="/admin/users">همه</a>' }) +
      "</div>";
    const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: V.TZ, hour: "numeric", hourCycle: "h23" }).format(new Date()));
    const hi = hour < 5 ? "شب بخیر" : hour < 12 ? "صبح بخیر" : hour < 17 ? "روز بخیر" : "عصر بخیر";
    return { title: "داشبورد", desc: esc(hi) + (c.sess.user ? "، " + esc(c.sess.user.username) : "") + ". خلاصهٔ وضعیت ربات، فروش و کارها.", actions: btn("پیام همگانی", { href: "/admin/broadcast", kind: "secondary", icon: "megaphone" }) + btn("گزارش کامل", { href: "/admin/reports", icon: "chart" }), body: html };
  }

  /* ---------- reports: every number of the Telegram /stats, plus daily series ---------- */
  reportsPage() {
    const O = D.overview(this.s);
    const users = D.series(this.s, { table: "users", days: 30 }), rev = D.series(this.s, { table: "payments", where: "status='paid'", v: "COALESCE(SUM(stars),0)", days: 30 });
    const jobs = D.series(this.s, { table: "jobs", v: "SUM(CASE WHEN status='failed' THEN 0 ELSE 1 END)", v2: "SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END)", days: 30 });
    const ch = (title, ic, s, o, emptyT) => { const sum = s.reduce((a, x) => a + x.v + (x.v2 || 0), 0); return card(title, sum ? '<div class="chart-total">' + faNum(sum) + ' <span class="small muted">در ۳۰ روز</span></div>' + barChart(s, o) : empty(ic, emptyT, ""), { icon: ic }); };
    let html = '<h2 class="section-title mt-0">کاربران</h2><div class="stats">' +
      stat({ label: "همهٔ کاربران", value: faNum(O.users.total), icon: "users" }) +
      stat({ label: "تازه در ۲۴ ساعت", value: faNum(O.users.new24), icon: "plus", tone: "good" }) +
      stat({ label: "فعال در ۷ روز", value: faNum(O.users.active7), icon: "activity", tone: "info" }) +
      stat({ label: "مسدود / ربات را بسته‌اند", value: faNum(O.users.banned) + " / " + faNum(O.users.blocked), icon: "ban", tone: "bad" }) + "</div>";
    html += '<h2 class="section-title">درآمد و اعتبار</h2><div class="stats">' +
      stat({ label: "درآمد کل", value: faNum(O.pay.stars), unit: "Stars", icon: "star", tone: "warn", sub: "از " + faNum(O.pay.count) + " پرداخت" }) +
      stat({ label: "بازپرداخت", value: faNum(O.pay.refundStars), unit: "Stars", icon: "restore", tone: "bad", sub: faNum(O.pay.refunds) + " پرداخت" }) +
      stat({ label: "اعتبار فروخته‌شده", value: faNum(O.pay.credits), icon: "coins", tone: "good", sub: "مصرف‌شده: " + faNum(O.credits.spent) }) +
      stat({ label: "مانده در حساب‌ها", value: faNum(O.credits.outstanding), icon: "user", tone: "info" }) + "</div>";
    html += '<h2 class="section-title">کارها و هزینهٔ مدل</h2><div class="stats">' +
      stat({ label: "همهٔ کارها", value: faNum(O.jobs.total), icon: "layers", sub: "موفق " + faNum(O.jobs.ok) + " · ناموفق " + faNum(O.jobs.bad) + (O.jobs.total ? " · نرخ موفقیت " + faNum(pct(O.jobs.ok, O.jobs.ok + O.jobs.bad)) + "٪" : "") }) +
      stat({ label: "خط ترجمه‌شده", value: faNum(O.jobs.lines), icon: "file", tone: "info" }) +
      stat({ label: "توکن ورودی / خروجی", value: faShort(O.jobs.tokensIn) + " / " + faShort(O.jobs.tokensOut), icon: "hash", tone: "good" }) +
      stat({ label: "هزینهٔ تقریبی مدل", value: '<span class="ltr">' + usd(O.jobs.usd) + "</span>", icon: "coins", tone: "warn", sub: "۷ روز: <span class=\"ltr\">" + usd(O.jobs.week.usd) + "</span> برای " + faNum(O.jobs.week.c) + " کار" }) + "</div>";
    html += '<div class="grid g3">' + ch("کاربران تازه", "users", users, { aria: "کاربران تازهٔ روزانه" }, "کاربر تازه‌ای نیست") + ch("درآمد روزانه (Stars)", "star", rev, { unit: "Stars", aria: "درآمد روزانه" }, "پرداختی نیست") + ch("کارهای روزانه", "layers", jobs, { label2: "ناموفق", aria: "کارهای روزانه" }, "کاری نیست") + "</div>";
    html += '<div class="grid g2 mt-4">' +
      card("به تفکیک مدل", table(["مدل", { t: "کارها", cls: "num" }, { t: "توکن", cls: "num" }, { t: "هزینه", cls: "num" }], O.byModel.map((x) => ['<span class="mono">' + esc(x.model || "?") + "</span>", faNum(x.c), faNum(x.tok), '<span class="ltr">' + usd(x.usd) + "</span>"]), { empty: empty("cpu", "هنوز کاری با مدلی انجام نشده", "") }), { icon: "cpu", flush: true }) +
      card("منبع کارها و اتصال برنامه", table(["منبع", { t: "کارها", cls: "num" }], O.bySource.map((x) => [esc(SRC_FA[x.source] || x.source), faNum(x.c)]), { empty: "" }) +
        '<div class="card-body">' + kv([["کلیدهای اتصال فعال", faNum(O.api.active)], ["آپلود از برنامه", faNum(O.api.uploads)], ["مدت صدای پردازش‌شده", faNum(Math.round(O.jobs.secs / 60)) + " دقیقه"]]) + "</div>", { icon: "plug", flush: true, action: '<a class="card-link" href="/admin/links">آمار لینک‌ها' + icon("left", "ic-sm") + "</a>" }) + "</div>";
    return { title: "گزارش‌ها و آمار", desc: "همهٔ اعداد از پایگاه دادهٔ ربات؛ روزها به وقت " + esc(V.TZ) + ".", body: html };
  }

  /* ---------- bot: connection and token ---------- */
  src(k) { return ({ panel: "از پنل", env: "از ‎.env‎", "": "" })[runtime.source(this.cfg, this.s, k)] || ""; }
  botPage(c, error, vals) {
    const cfg = this.cfg, st = this.runner ? this.runner.status() : {};
    void vals;
    let html = '<div class="grid g2">';
    html += card("وضعیت اتصال", kv([
      ["وضعیت", badge(st.state === "running", STATE_FA[st.state] || st.state || "—", STATE_TONE[st.state])],
      ["ربات", st.username ? '<a class="ltr" href="https://t.me/' + esc(st.username) + '" rel="noreferrer">@' + esc(st.username) + "</a>" : "—"],
      ["شناسهٔ ربات", st.id ? '<span class="mono">' + esc(st.id) + "</span>" : "—"],
      ["دریافت پیام", st.mode === "webhook" ? "Webhook" : "Long polling"],
      ["در این وضعیت از", st.since ? when(Math.floor(st.since / 1000)) : "—"]
    ]) + (st.error ? '<div class="mt-4">' + alert("bad", st.error, { compact: true }) + "</div>" : ""), { icon: "activity" });
    html += card("Bot API و فایل‌ها", kv([
      ["آدرس عمومی (API برنامه)", '<span class="mono">' + esc(cfg.publicUrl || "—") + "</span>"],
      ["Bot API", '<span class="mono">' + esc(cfg.botApi) + "</span>"],
      ["سقف فایل", cfg.localApi ? faNum(cfg.maxDownloadMb) + " مگابایت" : "۲۰ مگابایت"]
    ]) + (cfg.localApi ? "" : '<p class="help mt-4">برای ویدیو و صدای بزرگ‌تر از ۲۰ مگابایت، روی سرور: <span class="mono">zbot localapi</span></p>'), { icon: "server" });
    html += "</div>";
    html += card("توکن ربات", (cfg.token ? '<p>توکن فعلی: <span class="mono">' + esc(mask(cfg.token)) + "</span> " + (this.src("bot_token") ? badge(true, this.src("bot_token"), "plain") : "") + "</p>" : alert("info", "هنوز توکنی نیست. در تلگرام به ‎@BotFather‎ بروید، ‎/newbot‎ بزنید و توکن را اینجا بچسبانید.", { compact: true })) +
      form("/admin/bot", c.sess, '<input type="hidden" name="what" value="token">' + field("token", cfg.token ? "توکن تازه" : "توکن", { dir: "ltr", type: "password", placeholder: "123456789:AA…", icon: "key", help: "پیش از ذخیره با getMe بررسی می‌شود. با توکن ربات دیگری، کاربران و اعتبارها همین می‌مانند ولی پیام‌ها از ربات تازه می‌آیند." }), "بررسی و ذخیره", { icon: "check" }),
      { icon: "key", desc: "ربات با این توکن به تلگرام وصل می‌شود؛ ذخیرهٔ توکن تازه ربات را دوباره راه می‌اندازد." });
    return { title: "اتصال ربات", desc: "وضعیت ربات در تلگرام و توکن آن.", tabs: BOT_TABS, body: html, error };
  }
  async botSave(c) {
    const f = c.form;
    try {
      if (f.what === "token") {
        const t = String(f.token || "").trim();
        if (!runtime.validToken(t)) throw new Error("توکن ربات درست نیست (شکلش 123456:ABC… است).");
        let me;
        try { me = await new Tg({ token: t, base: this.cfg.botApi, fetch: this.app.tg.fetch }).call("getMe", {}, { timeout: 15000 }); }
        catch (e) { throw new Error(e instanceof TgError && e.code === 401 ? "تلگرام این توکن را نپذیرفت (401)." : "تلگرام جواب نداد: " + e.message); }
        this.setServer(c, "bot_token", t);
        this.app.log("web panel: bot token set (@" + me.username + ")");
        if (this.runner) this.runner.restart();
        return new Redirect("/admin/bot?m=token");
      }
      if (f.what === "admins") { this.setServer(c, "admin_ids", f.admins); this.afterAdmins(); return new Redirect("/admin/bot/admins?m=admin"); }
      if (f.what === "channels") { this.setServer(c, "storage_channels", f.channels); return new Redirect("/admin/bot/storage?m=saved"); }
      if (f.what === "secret") { if (!String(f.secret || "").trim()) return new Redirect("/admin/bot/storage"); this.setServer(c, "link_secret", f.secret); return new Redirect("/admin/bot/storage?m=saved"); }
    } catch (e) {
      const page = f.what === "admins" ? this.adminsPage(c, e.message, f) : f.what === "channels" || f.what === "secret" ? this.storagePage(c, e.message, f) : this.botPage(c, e.message, f);
      return Object.assign(page, { status: 400 });
    }
    return new Redirect("/admin/bot");
  }
  /* ---------- bot: admins ---------- */
  adminsPage(c, error, vals) {
    const cfg = this.cfg, s = this.s, st = this.runner ? this.runner.status() : {};
    const rows = cfg.admins.map((id) => { const u = s.user(id); return [userCell(u, id), u ? when(u.last_seen) : '<span class="muted">هنوز به ربات پیام نداده</span>',
      '<div class="btn-row">' + confirmBtn({ label: "حذف", icon: "trash", size: "sm", title: "حذف این ادمین؟", text: "«" + esc(userName(u || { id })) + "» دیگر منوی مدیریت ربات و پیام‌های پرداخت و پشتیبانی را نمی‌بیند.", action: "/admin/bot/admin-remove", sess: c.sess, hidden: { id }, confirm: "حذف ادمین" }) + "</div>"]; });
    let html = cfg.admins.length ? "" : alert("warn", "هنوز ادمینی نیست. به ربات «/start» بدهید و در فهرست پایین کنار نام خودتان «ادمین کن» را بزنید.", { title: "ادمین ندارید" });
    html += card("ادمین‌های فعلی", table(["ادمین", "آخرین پیام", { t: "", cls: "act" }], rows, { empty: empty("shield", "ادمینی تعریف نشده", "") }),
      { icon: "shield", flush: true, desc: "ادمین‌ها در تلگرام منوی مدیریت دارند و پیام‌های پرداخت و پشتیبانی برایشان می‌آید." + (this.src("admin_ids") ? " (" + esc(this.src("admin_ids")) + ")" : "") });
    const recent = s.all("SELECT id, username, first_name, last_seen FROM users ORDER BY last_seen DESC LIMIT 8");
    html += card("افزودن از کاربران اخیر", table(["کاربر", "شناسه", "آخرین پیام", { t: "", cls: "act" }], recent.map((u) => [userCell(u), '<span class="mono">' + u.id + "</span>", when(u.last_seen),
      cfg.admins.includes(u.id) ? badge(true, "ادمین", "brand") : form("/admin/bot/admin-add", c.sess, '<input type="hidden" name="id" value="' + u.id + '">', "ادمین کن", { cls: "inline", size: "sm", kind: "secondary", icon: "plus", foot: false })]),
      { empty: empty("users", "هنوز کسی به ربات پیام نداده", "به ربات " + (st.username ? "‎@" + esc(st.username) + " " : "") + "پیام «/start» بدهید و این صفحه را تازه کنید.") }),
      { icon: "users", flush: true, desc: "به ربات " + (st.username ? "‎@" + esc(st.username) + " " : "") + "پیام «/start» بدهید، این صفحه را تازه کنید و کنار نام خودتان «ادمین کن» را بزنید.", action: btn("تازه کردن", { href: "/admin/bot/admins", kind: "ghost", size: "sm", icon: "restore" }) });
    html += card("ویرایش دستی فهرست", form("/admin/bot", c.sess, '<input type="hidden" name="what" value="admins">' + field("admins", "شناسه‌های عددی تلگرام (با فاصله یا ویرگول)", { dir: "ltr", value: vals && vals.admins != null ? vals.admins : cfg.admins.join(", "), icon: "hash" }), "ذخیره"), { icon: "sliders" });
    return { title: "ادمین‌های ربات", desc: "چه کسانی ربات را از داخل تلگرام مدیریت می‌کنند.", tabs: BOT_TABS, body: html, error };
  }
  adminAdd(c) {
    const id = Number(c.form.id);
    if (!this.s.user(id)) return new Redirect("/admin/bot/admins");
    if (!this.cfg.admins.includes(id)) this.setServer(c, "admin_ids", this.cfg.admins.concat([id]));
    this.afterAdmins();
    return new Redirect("/admin/bot/admins?m=admin");
  }
  adminRemove(c) {
    const id = Number(c.form.id);
    if (!this.cfg.admins.includes(id)) return new Redirect("/admin/bot/admins");
    this.setServer(c, "admin_ids", this.cfg.admins.filter((x) => x !== id).join(", ") || "");
    this.afterAdmins();
    return new Redirect("/admin/bot/admins?m=unadmin");
  }
  /* the admin making this request, for the audit log */
  who(c) { return fromSession(c.sess, c.ip); }
  /* a server setting (token, admins, channels, link secret) from the panel, audited (secrets masked) */
  setServer(c, k, v) {
    const before = runtime.source(this.cfg, this.s, k) === "panel" ? this.s.kvGet("srv:" + k, null) : null;
    runtime.setServer(this.cfg, this.s, k, v);
    if (this.app.settings.audit) this.app.settings.audit.log(this.who(c), "server.set", k, { [k]: before }, { [k]: this.s.kvGet("srv:" + k, null) });
  }
  afterAdmins() { if (this.app.me) this.app.setCommands().catch((e) => this.app.log("setMyCommands:", e.message)); }
  /* ---------- bot: storage channels and the link secret ---------- */
  storagePage(c, error, vals) {
    const cfg = this.cfg;
    let html = card("کانال‌های ذخیرهٔ آپلود برنامه", form("/admin/bot", c.sess, '<input type="hidden" name="what" value="channels">' +
      field("channels", "کانال(ها)", { dir: "ltr", icon: "hash", value: vals && vals.channels != null ? vals.channels : cfg.storageChannels.join(" "), help: "‎-100…‎ یا ‎@username‎ با فاصله؛ ربات باید ادمین کانال باشد. اولی پیش‌فرض است." + (this.src("storage_channels") ? " (" + this.src("storage_channels") + ")" : "") }), "ذخیره"),
      { icon: "inbox", desc: "فایل‌هایی که از برنامه آپلود می‌شوند در این کانال نگه داشته می‌شوند." });
    html += card("کلید امضای لینک‌های فایل", alert("warn", "عوض کردن این کلید همهٔ لینک‌های ساخته‌شده را باطل می‌کند. فقط برای جابه‌جایی از ربات آپلودر قدیمی یا برنامه: همان کلید قبلی را بگذارید تا لینک‌های قبلی کار کنند.", { compact: true }) +
      '<form method="post" action="/admin/bot" id="secret-form">' + V.csrf(c.sess) + '<input type="hidden" name="what" value="secret">' + field("secret", "کلید تازه", { dir: "ltr", type: "password", placeholder: mask(cfg.linkSecret), icon: "lock", help: this.src("link_secret") ? "منبع فعلی: " + this.src("link_secret") : "" }) + "</form>",
      { icon: "lock", foot: confirmBtn({ label: "ذخیرهٔ کلید", icon: "lock", kind: "danger", title: "کلید امضا عوض شود؟", text: "لینک‌هایی که با کلید فعلی ساخته شده‌اند دیگر کار نمی‌کنند، مگر کلید قبلی را بگذارید.", formId: "secret-form", confirm: "بله، ذخیره کن" }) });
    return { title: "کانال و امضای لینک", desc: "محل نگهداری فایل‌های آپلودشده و کلیدی که لینک‌های فایل با آن امضا می‌شوند.", tabs: BOT_TABS, body: html, error };
  }

  /* ---------- provider keys ---------- */
  keysPage(c, error) {
    const P = this.app.settings.providers(), sc = this.app.settings.sttCustom();
    const names = Object.keys(ZLLM.PRESETS), engineOk = this.app.engine.ready(), sttOk = this.app.stt.ready();
    const row = (p, label, note) => {
      const has = P[p] && P[p].key;
      return '<div class="field">' + '<label for="f_key_' + p + '">' + esc(label) + " " + (has ? badge(true, "تنظیم شده") : badge(false, "خالی", "plain")) + "</label>" +
        '<div class="input-wrap"><span class="input-ic">' + icon("key", "ic-sm") + '</span><input class="input" id="f_key_' + p + '" name="key_' + p + '" type="password" dir="ltr" autocomplete="off" placeholder="' + (has ? "••••••••" : "sk-…") + '"></div>' +
        '<p class="help">' + (has ? 'فعلی: <span class="mono">' + esc(mask(P[p].key)) + "</span>" + (note ? " · " : "") : "") + esc(note || (has ? "" : "")) + "</p>" + (has ? '<label class="check danger mt-2"><input type="checkbox" name="del_' + p + '" value="1"> حذف این کلید</label>' : "") + "</div>";
    };
    let inner = card("سرویس‌های ترجمه", grid(names.map((p) => row(p, ZLLM.PRESETS[p].name || p, p === "groq" || p === "openai" ? "ترجمه و گفتار به متن" : "")).join("")),
      { icon: "cpu", desc: "خانهٔ خالی یعنی «بدون تغییر». چند کلید یک سرویس را با ویرگول جدا کنید (وقتی سهمیهٔ یکی تمام شود، بعدی)." });
    inner += card("سرویس سفارشی سازگار با OpenAI (custom)", grid(field("custom_base", "آدرس", { dir: "ltr", value: (P.custom && P.custom.base) || "", placeholder: "https://api.example.com/v1", icon: "globe" }) +
      field("key_custom", "کلید", { dir: "ltr", type: "password", placeholder: P.custom && P.custom.key ? "••••••••" : "", icon: "key", help: P.custom && P.custom.key ? "فعلی: " + mask(P.custom.key) : "" })), { icon: "plug", desc: "خالی گذاشتن آدرس، این سرویس را حذف می‌کند." });
    inner += card("سرور گفتار به متن سفارشی (sttcustom)", grid(field("sttcustom_base", "آدرس (‎/audio/transcriptions‎)", { dir: "ltr", value: sc.base || "", placeholder: "http://whisper:8000/v1", icon: "globe" }) +
      field("key_sttcustom", "کلید (اختیاری)", { dir: "ltr", type: "password", placeholder: sc.key ? "••••••••" : "", icon: "key", help: sc.key ? "فعلی: " + mask(sc.key) : "" })), { icon: "mic" });
    const top = '<div class="stats">' + stat({ label: "ترجمه با مدل پیش‌فرض", value: engineOk ? "آماده" : "آماده نیست", icon: "cpu", tone: engineOk ? "good" : "bad", sub: engineOk ? "کلید سرویس مدل پیش‌فرض هست" : "کلید سرویس مدل پیش‌فرض نیست" }) +
      stat({ label: "گفتار به متن", value: sttOk ? "آماده" : "آماده نیست", icon: "mic", tone: sttOk ? "good" : "warn", sub: '<a href="/admin/stt">وضعیت موتورها</a>' }) + "</div>";
    const html = top + (this.s.vault && this.s.vault.failed ? alert("bad", "یک یا چند کلید با کلید اصلی فعلی (ZBOT_MASTER_KEY) باز نشد؛ آن کلیدها را دوباره وارد کنید.", { compact: true }) : "") +
      this.keyStatesCard() + '<form method="post" action="/admin/keys">' + V.csrf(c.sess) + inner +
      '<div class="save-bar"><span class="hint">کلیدها رمزگذاری‌شده (AES-256-GCM) در پایگاه دادهٔ ربات می‌مانند و بلافاصله به کار می‌روند؛ فقط چهار نویسهٔ آخرشان نمایش داده می‌شود.</span>' + btn("ذخیرهٔ کلیدها", { icon: "check" }) + "</div></form>";
    return { title: "ورود سریع کلید", desc: 'کلید API سرویس‌های ترجمه و گفتار به متن در یک فرم. برچسب، اولویت، سقف روزانه، تست اتصال و سرویس‌های سفارشی بیشتر: <a href="/admin/providers">سرویس‌ها و کلیدها</a>.', tabs: P1.PROV_TABS, body: html, error };
  }
  /* each key: ok / resting until HH:MM after it ran out (key_cooldown_min), and the last error its service answered */
  keyStatesCard() {
    const ks = this.app.engine.keyStates();
    if (!ks.length) return "";
    const name = (p) => (ZLLM.PRESETS[p] && ZLLM.PRESETS[p].name) || p;
    return card("وضعیت کلیدها", table(["سرویس", "کلید", "وضعیت", "آخرین خطا"], ks.map((k) => [esc(name(k.provider)) + (k.n > 1 ? ' <span class="muted small">#' + faNum(k.n) + "</span>" : ""), '<span class="mono" dir="ltr">' + esc(k.mask) + "</span>",
      k.state === "cooling" ? badge(false, "در استراحت تا " + hhmm(k.until), "warn") : k.state === "disabled" ? badge(false, "غیرفعال (خطا)", "bad") : !k.enabled ? badge(false, "خاموش", "plain") : badge(true, "سالم"),
      k.error ? '<span class="small">' + (k.error.status ? '<span class="mono">' + esc(k.error.status) + "</span> · " : "") + esc(k.error.msg || "") + '</span><span class="cell-sub">' + when(Math.floor(k.error.at / 1000)) + "</span>" : '<span class="muted">—</span>']),
    { empty: "" }), { icon: "activity", flush: true, desc: "کلیدی که سهمیه‌اش تمام شود " + faNum(Number(this.app.settings.get("key_cooldown_min")) || 60) + " دقیقه کنار گذاشته می‌شود و بعد دوباره امتحان می‌شود (تنظیم در «مدل‌ها»)." });
  }
  keysSave(c) {
    const f = c.form, st = this.app.settings, P = Object.assign({}, st.get("providers") || {});
    const clean = (v) => String(v || "").split(/[\s,]+/).filter(Boolean).join(",");
    try {
      for (const p of Object.keys(ZLLM.PRESETS)) {
        if (f["del_" + p]) { delete P[p]; continue; }
        const k = clean(f["key_" + p]); if (k) P[p] = Object.assign({}, P[p], { key: k });
      }
      const cb = String(f.custom_base || "").trim().replace(/\/+$/, ""), ck = clean(f.key_custom);
      if (cb && !/^https?:\/\/[^\s]+$/.test(cb)) throw new Error("آدرس custom باید با http(s):// شروع شود.");
      if (!cb) delete P.custom; else P.custom = { base: cb, key: ck || (P.custom && P.custom.key) || "" };
      if (P.custom && !P.custom.key) throw new Error("سرویس custom کلید لازم دارد.");
      st.set("providers", P, this.who(c));
      const sb = String(f.sttcustom_base || "").trim().replace(/\/+$/, ""), old = st.get("stt_custom") || {};
      if (sb && !/^https?:\/\/[^\s]+$/.test(sb)) throw new Error("آدرس sttcustom باید با http(s):// شروع شود.");
      st.set("stt_custom", sb ? { base: sb, key: clean(f.key_sttcustom) || old.key || "" } : {}, this.who(c));
    } catch (e) { return Object.assign(this.keysPage(c, e.message), { status: 400 }); }
    return new Redirect("/admin/keys?m=keys");
  }

  /* ---------- the setting groups of the Telegram panel, in sections ---------- */
  sections(g) {
    const keys = Object.keys(EDIT).filter((k) => EDIT[k][1] === g), list = (SECTIONS[g] || []).map((x) => Object.assign({}, x, { keys: x.keys.filter((k) => keys.includes(k)) })).filter((x) => x.keys.length);
    const rest = keys.filter((k) => !list.some((x) => x.keys.includes(k)));
    if (rest.length) list.push({ id: "more", title: "سایر", icon: "sliders", keys: rest });
    return list;
  }
  settingField(k, vals) {
    const E = EDIT[k], st = this.app.settings, has = vals && vals[k] != null, v = has ? vals[k] : fieldText(k, st.get(k));
    if (BOOL_KEYS.includes(k)) return toggle(k, E[0], has ? vals[k] === "on" : !!st.get(k), E[4] && !/^روشن یا خاموش$/.test(E[4]) ? E[4].replace(/^روشن یا خاموش\s*/, "") : "");
    if (k === "stt_proofread") { const x = st.get(k); return field(k, E[0], { type: "segmented", full: true, value: has ? vals[k] : x === true ? "on" : x === false ? "off" : "auto", options: [["auto", "خودکار"], ["on", "روشن"], ["off", "خاموش"]], help: E[4] }); }
    if (CHOICES[k]) return field(k, E[0], { type: "segmented", full: true, value: v, options: CHOICES[k], help: E[4] && !/^\w+ یا \w+$/.test(E[4]) ? E[4] : "" });
    if (k === "price_mode") return field(k, E[0], { type: "segmented", full: true, value: v, options: [["line", "هر خط"], ["kchar", "هر ۱۰۰۰ نویسه"]] });
    if (k === "default_model") return field(k, E[0], { type: "select", full: true, value: v, options: this.app.engine.models().map((m) => [m.id, m.title + " (" + m.id + ")"]) });
    if (["review_model", "proofread_model", "speakers_model"].includes(k)) return field(k, E[0], { type: "select", full: true, value: v, options: [["", k === "proofread_model" ? "— خودکار —" : "— همان مدل ترجمه —"]].concat((this.app.settings.catalog ? this.app.settings.catalog.list() : []).filter((m) => m.role !== "stt" && m.role !== "tts").map((m) => [m.id, m.title + " (" + m.provider + " | " + m.model + ")"])), help: E[4] });
    if (k === "stt_chat_model") return field(k, E[0], { type: "select", full: true, value: v, options: [["", "— خاموش —"]].concat((this.app.settings.catalog ? this.app.settings.catalog.list() : []).map((m) => [m.id, m.title + " (" + m.provider + " | " + m.model + ")"])), help: E[4] });
    const multi = ["packages", "models", "model_prices", "stt_chain", "terms", "support", "welcome", "pay_reject_reasons", "risk_weights", "features", "target_langs", "line_profiles"].includes(k), text = ["terms", "support", "welcome", "pay_reject_reasons"].includes(k);
    if (multi) return field(k, E[0], { type: "textarea", full: true, rows: text ? 6 : Math.max(4, Math.min(10, String(v).split("\n").length + 1)), value: v, dir: text ? "rtl" : "ltr", help: E[4] });
    return field(k, E[0], { value: v, dir: "ltr", help: E[4] && E[4] !== UNITS[k] ? E[4] : "", suffix: UNITS[k], inputmode: UNITS[k] ? "decimal" : null, full: k === "force_join" });
  }
  groupPage(c, g, error, vals) {
    const meta = GROUP_META[g] || { title: GROUPS[g].replace(/^\S+\s/, "") }, secs = this.sections(g);
    let html = "";
    if (g === "models") html += alert("info", 'ویرایش کامل مدل‌ها (توضیح، دسترسی، جایگزین روی سرویس دیگر) در <a href="/admin/catalog">کاتالوگ مدل‌ها</a> است؛ فهرست متنی پایین همان کاتالوگ است. کلیدها: <a href="/admin/providers">سرویس‌ها و کلیدها</a>.', { raw: true, compact: true });
    for (const sec of secs) {
      let pre1 = "";
      if (sec.id === "packages" && g === "price") {
        const pk = this.app.settings.get("packages") || [];
        if (pk.length) pre1 = '<div class="pkg-grid">' + pk.map((p) => '<div class="pkg"><div class="s">' + faNum(p.stars) + " " + icon("star", "ic-sm warn-t") + '</div><div class="c">' + faNum(p.credits) + ' اعتبار</div><div class="n">' + esc(p.title || "بی‌نام") + "</div></div>").join("") + "</div>";
      }
      html += '<form method="post" action="/admin/settings/' + g + '">' + V.csrf(c.sess) + hidden({ _sec: sec.id }) +
        card(sec.title, pre1 + grid(sec.keys.map((k) => this.settingField(k, vals)).join("")), { icon: sec.icon, desc: sec.desc, id: "sec-" + sec.id, foot: btn("ذخیره", { icon: "check" }) }) + "</form>";
    }
    const tabs = g === "stt" ? STT_TABS : g === "links" ? LINK_TABS : g === "models" ? P1.CAT_TABS : g === "feat" ? P2.FEAT_TABS : null;
    return { title: meta.title, desc: meta.desc, tabs, body: html, error };
  }
  groupSave(c, g) {
    const keys = Object.keys(EDIT).filter((k) => EDIT[k][1] === g), st = this.app.settings, f = c.form, errs = [], put = {};
    for (const k of keys) {
      if (!(k in f)) continue;
      let raw = String(f[k]).replace(/\r\n/g, "\n");
      if (BOOL_KEYS.includes(k)) raw = raw === "on" ? "on" : "off";
      if (k === "welcome" && !raw.trim()) raw = "-";
      if (k === "force_join" && !raw.trim()) raw = "-";
      if (k === "model_prices" && !raw.trim()) { put[k] = []; continue; }
      try { put[k] = EDIT[k][2](raw, this.app.admin.ctx()); } catch (e) { errs.push("«" + EDIT[k][0] + "»: " + e.message); }
    }
    if (k0(put, "pay_offset_min", "pay_offset_max") && (put.pay_offset_min != null ? put.pay_offset_min : st.get("pay_offset_min")) > (put.pay_offset_max != null ? put.pay_offset_max : st.get("pay_offset_max"))) errs.push("کمترین اختلاف مبلغ از بیشترینش بزرگ‌تر است.");
    if (k0(put, "risk_medium", "risk_high") && (put.risk_medium != null ? put.risk_medium : st.get("risk_medium")) > (put.risk_high != null ? put.risk_high : st.get("risk_high"))) errs.push("آستانهٔ ریسک متوسط از ریسک بالا بزرگ‌تر است.");
    if (put.default_model && !this.app.engine.models().concat(put.models || []).some((x) => x.id === put.default_model)) errs.push("مدل پیش‌فرض در فهرست مدل‌ها نیست.");
    if (errs.length) return Object.assign(this.groupPage(c, g, errs.join(" · "), f), { status: 400 });
    try { for (const [k, v] of Object.entries(put)) if (JSON.stringify(v) !== JSON.stringify(st.get(k))) st.set(k, v, this.who(c)); }
    catch (e) { return Object.assign(this.groupPage(c, g, e.message, f), { status: 400 }); }
    const sec = /^[a-z]{1,12}$/.test(String(f._sec || "")) ? "#sec-" + f._sec : "";
    return new Redirect("/admin/settings/" + g + "?m=saved" + sec);
  }

  /* ---------- speech to text: engines and local models ---------- */
  sttPage(c) {
    const stt = this.app.stt, local = stt.localModels(), dl = [...stt.downloads.entries()];
    const chain = stt.chain();
    const rows = chain.map((e, i) => [i ? "جایگزین " + fa(i) : '<span class="strong">اصلی</span>', '<span class="mono">' + esc(e.svc + " | " + e.model) + "</span>", e.ok ? badge(true, "آماده") : badge(false, e.why)]);
    const want = [...new Set(chain.filter((e) => e.svc === "local").map((e) => e.model))].filter((n) => !stt.hasModel(n) && !stt.downloads.has(n));
    let html = '<div class="stats">' +
      stat({ label: "گفتار به متن", value: this.app.settings.get("stt_enabled") === false ? "خاموش" : stt.ready() ? "آماده" : "آماده نیست", icon: "mic", tone: stt.ready() ? "good" : "warn" }) +
      stat({ label: "whisper.cpp روی سرور", value: stt.binOk === false ? "نصب نیست" : stt.binOk ? "نصب است" : "نامعلوم", icon: "server", tone: stt.binOk ? "good" : "info" }) +
      stat({ label: "مدل‌های محلی", value: faNum(local.length), icon: "database", tone: "info", sub: local.length ? bytes(local.reduce((a, x) => a + x.size, 0)) + " روی دیسک" : "" }) +
      stat({ label: "در حال دانلود", value: faNum(dl.length), icon: "download", tone: dl.length ? "warn" : "" }) + "</div>";
    html += card("زنجیرهٔ موتورها", table(["ترتیب", "موتور", "وضعیت"], rows, { empty: empty("layers", "موتوری تعریف نشده", "") }), { icon: "layers", flush: true, desc: "ترتیب را در زبانهٔ «تنظیمات» عوض کنید.", action: btn("ویرایش ترتیب", { href: "/admin/settings/stt#sec-chain", kind: "secondary", size: "sm", icon: "sliders" }) });
    let mdl = table(["مدل محلی", { t: "حجم", cls: "num" }, { t: "", cls: "act" }], local.map((x) => ['<span class="mono">' + esc(x.name) + "</span>", fa(Math.round(x.size / 1048576)) + " MB",
      confirmBtn({ label: "حذف", icon: "trash", size: "sm", title: "مدل «" + x.name + "» حذف شود؟", text: "فایل مدل از دیسک سرور پاک می‌شود؛ برای استفادهٔ دوباره باید دوباره دانلود شود.", action: "/admin/stt/model", sess: c.sess, hidden: { act: "rm", name: x.name }, confirm: "حذف مدل" })]),
    { empty: empty("database", "مدل محلی‌ای روی سرور نیست", "برای موتور local یک مدل لازم است.") });
    if (dl.length) mdl += '<div class="card-body">' + dl.map(([n, x]) => '<p class="small">در حال دانلود <span class="mono">' + esc(n) + "</span>: " + fa(Math.round(x.got / 1048576)) + (x.total ? " از " + fa(Math.round(x.total / 1048576)) : "") + " MB</p>" + (x.total ? meter(x.got, x.total) : "")).join("") + "</div>";
    if (want.length) mdl += '<div class="card-body"><div class="btn-row">' + want.map((n) => form("/admin/stt/model", c.sess, '<input type="hidden" name="act" value="dl"><input type="hidden" name="name" value="' + esc(n) + '">', "دانلود مدل محلی " + n, { cls: "inline", icon: "download", foot: false })).join("") + "</div></div>";
    html += card("مدل‌های محلی (whisper.cpp)", mdl, { icon: "database", flush: true, foot: '<span class="hint">large-v3 حدود ۳ گیگ دیسک و ۴ گیگ رم می‌خواهد و روی CPU چند برابر مدت ویدیو طول می‌کشد؛ large-v3-q5_0 حدود ۱ گیگ است. tiny، base و small کیفیت پایینی دارند.</span>' });
    return { title: "گفتار به متن", desc: GROUP_META.stt.desc, tabs: STT_TABS, body: html };
  }
  sttModel(c) {
    const n = String(c.form.name || ""), stt = this.app.stt;
    if (!S.LOCAL_MODELS.includes(n)) return new Redirect("/admin/stt");
    if (c.form.act === "rm") stt.deleteModel(n);
    else if (c.form.act === "dl" && !stt.hasModel(n) && !stt.downloads.has(n)) this.app.track(stt.downloadModel(n).then(() => this.app.log("model downloaded:", n)).catch((e) => this.app.log("model download failed:", n, e.message)));
    return new Redirect("/admin/stt?m=model");
  }

  /* ---------- users: list (search, filter, sort, pages) and a page per user ---------- */
  usersPage(c, error) {
    const sp = c.url.searchParams, q = String(sp.get("q") || "").trim(), f = sp.get("f") || "", sort = sp.get("sort") || "new", page = pageOf(c.url);
    if (q) { const u = this.app.admin.findUser(faDigits(q)); if (u && !sp.get("page")) return new Redirect("/admin/users/" + u.id + (sp.get("m") ? "?m=" + encodeURIComponent(sp.get("m")) : "")); }
    const where = [], args = [];
    if (q) { const d = faDigits(q).replace(/^@/, ""); where.push("(lower(username) LIKE lower(?) OR lower(first_name) LIKE lower(?) OR CAST(id AS TEXT) LIKE ?)"); args.push("%" + d + "%", "%" + d + "%", d + "%"); }
    const week = nowS() - 7 * 86400;
    const FILTERS = { "": ["همه", ""], active: ["فعال ۷ روز", "last_seen>" + week], credits: ["دارای اعتبار", "credits>0"], banned: ["مسدود", "banned=1"], blocked: ["ربات را بسته‌اند", "blocked=1"] };
    const SORTS = { new: ["تازه‌ترین", "created_at DESC"], seen: ["آخرین بازدید", "last_seen DESC"], credits: ["بیشترین اعتبار", "credits DESC"] };
    const fw = (FILTERS[f] || FILTERS[""])[1];
    const W = (extra) => { const w = where.concat(extra ? [extra] : []); return w.length ? " WHERE " + w.join(" AND ") : ""; };
    const total = this.s.get("SELECT COUNT(*) AS n FROM users" + W(fw), ...args).n;
    const rows = this.s.all("SELECT u.*, (SELECT COUNT(*) FROM jobs WHERE user_id=u.id) AS jobs FROM users u" + W(fw) + " ORDER BY " + (SORTS[sort] || SORTS.new)[1] + " LIMIT ? OFFSET ?", ...args, PER, (page - 1) * PER);
    const link = (o) => qs("/admin/users", Object.assign({ q, f, sort: sort === "new" ? "" : sort }, o));
    const chips = Object.entries(FILTERS).map(([k, [t, w]]) => [link({ f: k, page: "" }), t, k === f, this.s.get("SELECT COUNT(*) AS n FROM users" + W(w), ...args).n]);
    const tb = toolbar({ action: "/admin/users", q, placeholder: "شناسهٔ عددی، ‎@username‎ یا نام", selects: [["sort", sort, Object.entries(SORTS).map(([k, [t]]) => [k, t]), "مرتب‌سازی"]], keep: f ? { f } : null, chips });
    const tbl = table(["کاربر", { t: "اعتبار", cls: "num" }, { t: "کارها", cls: "num hide-md" }, { t: "عضویت", cls: "hide-md" }, "آخرین بازدید", "وضعیت", { t: "", cls: "act" }], rows.map((u) => [userCell(u), faNum(u.credits), faNum(u.jobs), when(u.created_at), when(u.last_seen),
      [this.app.isAdmin(u.id) ? badge(true, "ادمین", "brand") : "", u.banned ? badge(false, "مسدود", "bad") : "", u.blocked ? badge(false, "ربات را بسته", "warn") : ""].join(" ").trim() || badge(true, "فعال"),
      btn("", { href: "/admin/users/" + u.id, kind: "ghost", size: "sm", icon: "left", title: "مشاهده" })]),
    { empty: empty("users", q || f ? "کاربری با این مشخصات پیدا نشد" : "هنوز کاربری نیست", q ? "کاربر باید دست‌کم یک بار ربات را باز کرده باشد." : "") });
    const html = card("", tb + tbl + pager(page, PER, total, (n) => link({ page: n })), { flush: true, cls: "table-card" });
    return { title: "کاربران", desc: "جست‌وجو، اعتبار و مسدودسازی کاربران ربات.", body: html, error };
  }
  userPage(c, id, error, vals) {
    const u = this.s.user(id);
    if (!u) return null;
    const j = this.s.get("SELECT COUNT(*) AS c, COALESCE(SUM(translated),0) AS l, COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END),0) AS bad FROM jobs WHERE user_id=?", u.id);
    const pp = this.s.get("SELECT COUNT(*) AS c, COALESCE(SUM(stars),0) AS st FROM payments WHERE user_id=? AND status='paid'", u.id);
    const admin = this.app.isAdmin(u.id), ref = u.ref_by ? this.s.user(u.ref_by) : null;
    const invited = this.s.get("SELECT COUNT(*) AS n FROM users WHERE ref_by=?", u.id).n;
    let html = '<section class="card"><div class="card-body"><div class="profile"><span class="avatar">' + initial(u.first_name || u.username || u.id) + "</span><div><h2>" + esc(userName(u)) + '</h2><div class="small muted"><span class="mono">' + u.id + "</span>" +
      (u.username ? ' · <a class="ltr" href="https://t.me/' + esc(u.username) + '" rel="noreferrer">@' + esc(u.username) + "</a>" : "") + "</div><div class=\"btn-row mt-2\">" +
      (admin ? badge(true, "ادمین", "brand") : "") + (u.banned ? badge(false, "مسدود", "bad") : badge(true, "فعال")) + (u.blocked ? badge(false, "ربات را بسته", "warn") : "") + "</div></div></div></div></section>";
    html += '<div class="stats">' + stat({ label: "اعتبار", value: faNum(u.credits), icon: "coins", tone: u.credits < 0 ? "bad" : "info" }) +
      stat({ label: "کارها", value: faNum(j.c), icon: "layers", sub: faNum(j.l) + " خط" + (j.bad ? " · " + faNum(j.bad) + " ناموفق" : "") }) +
      stat({ label: "خرید", value: faNum(pp.st), unit: "Stars", icon: "star", tone: "warn", sub: faNum(pp.c) + " پرداخت" }) +
      stat({ label: "عضویت", value: '<span class="small">' + esc(V.day(u.created_at)) + "</span>", icon: "clock", tone: "good", sub: "آخرین بازدید: " + when(u.last_seen) }) + "</div>";
    const credit = card("دادن یا گرفتن اعتبار", '<form method="post" action="/admin/users/credit">' + V.csrf(c.sess) + hidden({ id: u.id }) +
      field("amount", "مقدار (منفی = کم کردن)", { dir: "ltr", placeholder: "500", icon: "coins", inputmode: "numeric", suffix: "اعتبار" }) +
      '<div class="btn-row mt-4">' + btn("اعمال", { icon: "check" }) + [100, 500, 1000].map((n) => btn("+" + fa(n), { kind: "secondary", size: "sm", name: "amount", value: n })).join("") + "</div></form>" +
      '<p class="help">افزودن اعتبار با پیامی در ربات به کاربر اطلاع داده می‌شود.</p>', { icon: "gift" });
    const access = card("دسترسی", kv([["دعوت‌شده توسط", ref ? '<a href="/admin/users/' + ref.id + '">' + esc(userName(ref)) + "</a>" : "—"], ["دوستان دعوت‌شده", faNum(invited)]]) + '<hr class="divider">' +
      (admin ? '<p class="help">ادمین‌ها مسدود نمی‌شوند؛ برای مسدود کردن، اول از <a href="/admin/bot/admins">ادمین‌ها</a> حذفش کنید.</p>' :
        u.banned ? form("/admin/users/ban", c.sess, hidden({ id: u.id, on: 0 }), "رفع مسدودیت", { kind: "success-soft", icon: "restore", foot: false })
          : confirmBtn({ label: "مسدود کردن", icon: "ban", title: "«" + userName(u) + "» مسدود شود؟", text: "کاربر مسدود دیگر نمی‌تواند از ربات استفاده کند. هر وقت بخواهید می‌توانید رفع مسدودیت کنید.", action: "/admin/users/ban", sess: c.sess, hidden: { id: u.id, on: 1 }, confirm: "مسدود کن" })), { icon: "shield" });
    html += '<div class="grid g2">' + credit + access + "</div>";
    html += '<div class="mt-4"></div>' + this.userPayHtml(c, u);
    html += '<div class="mt-4" id="user-conf"></div>' + this.userConfHtml(c, u, vals);
    const jobs = this.s.all("SELECT * FROM jobs WHERE user_id=? ORDER BY created_at DESC LIMIT 10", u.id);
    html += '<div class="mt-4"></div>' + card("آخرین کارها", table(["فایل", "منبع", { t: "هزینه", cls: "num" }, "وضعیت", "زمان"], jobs.map((x) => ['<span class="cell-title">' + esc(x.name || x.id) + "</span>" + (x.error ? '<span class="cell-err" title="' + esc(x.error) + '">' + esc(x.error) + "</span>" : ""), esc(SRC_FA[x.source] || x.source), faNum(x.cost - x.refunded), jobBadge(x.status), when(x.created_at)]),
      { empty: empty("layers", "این کاربر هنوز کاری نداشته", "") }), { icon: "layers", flush: true, action: j.c > 10 ? '<a class="card-link" href="/admin/jobs?user=' + u.id + '">همه</a>' : "" });
    const pays = this.s.all("SELECT * FROM payments WHERE user_id=? ORDER BY id DESC LIMIT 10", u.id);
    html += card("پرداخت‌ها", table(["تاریخ", { t: "Stars", cls: "num" }, { t: "اعتبار", cls: "num" }, "وضعیت", { t: "", cls: "act" }], pays.map((p) => [when(p.created_at), faNum(p.stars) + "⭐", faNum(p.credits), p.status === "refunded" ? badge(false, "بازپرداخت‌شده", "warn") : badge(true, "پرداخت‌شده"), p.status === "paid" ? this.refundBtn(c, p, "/admin/users/" + u.id) : ""]),
      { empty: empty("card", "پرداختی نیست", "") }), { icon: "card", flush: true });
    const led = this.s.all("SELECT * FROM ledger WHERE user_id=? ORDER BY id DESC LIMIT 15", u.id);
    html += card("گردش اعتبار", table(["تاریخ", { t: "تغییر", cls: "num" }, "علت", "مرجع"], led.map((l) => [when(l.created_at), '<span class="' + (l.delta < 0 ? "bad-t" : "good-t") + ' strong ltr">' + (l.delta > 0 ? "+" : "") + faNum(l.delta) + "</span>", esc(LEDGER_FA[l.reason] || l.reason), l.ref ? '<span class="mono small">' + esc(String(l.ref).slice(0, 40)) + "</span>" : ""]),
      { empty: empty("coins", "گردشی ثبت نشده", "") }), { icon: "coins", flush: true });
    return { title: "جزئیات کاربر", desc: '<a href="/admin/users">' + icon("right", "ic-sm") + " همهٔ کاربران</a>", body: html, error };
  }
  async userCredit(c) {
    const u = this.s.user(Number(c.form.id)), n = Math.round(Number(faDigits(c.form.amount).replace(/[٬,\s]/g, "")));
    if (!u || !Number.isFinite(n) || !n || Math.abs(n) > 1e9) return u ? Object.assign(this.userPage(c, u.id, "مقدار معتبر نیست؛ یک عدد غیرصفر بنویسید (منفی برای کم کردن)."), { status: 400 }) : new Redirect("/admin/users");
    const b = this.s.addCredits(u.id, n, "admin", "web:" + (c.sess.user ? c.sess.user.username : c.sess.tg_id), true);
    if (n > 0 && this.app.me) this.app.send(u.id, "🎁 " + fa(n) + " اعتبار به حساب شما اضافه شد. اعتبار فعلی: " + fa(b)).catch(() => {});
    return new Redirect("/admin/users/" + u.id + "?m=credit");
  }
  userBan(c) {
    const u = this.s.user(Number(c.form.id));
    if (u && !this.app.isAdmin(u.id)) this.s.run("UPDATE users SET banned=? WHERE id=?", c.form.on === "1" ? 1 : 0, u.id);
    return new Redirect(u ? "/admin/users/" + u.id + "?m=ban" : "/admin/users");
  }

  /* ---------- payments ---------- */
  refundBtn(c, p, back) {
    return confirmBtn({ label: "بازپرداخت", icon: "restore", size: "sm", title: "بازپرداخت " + faNum(p.stars) + " Stars؟", text: "Stars به کاربر برمی‌گردد و " + faNum(p.credits) + " اعتبار از حسابش کم می‌شود (ممکن است منفی شود). این کار برگشت‌پذیر نیست.", action: "/admin/payments/refund", sess: c.sess, hidden: Object.assign({ id: p.id, sure: 1 }, back ? { back } : {}), confirm: "بازپرداخت کن" });
  }
  paymentsPage(c, error) {
    const sp = c.url.searchParams, st = sp.get("status") || "", q = String(sp.get("q") || "").trim(), page = pageOf(c.url);
    const where = [], args = [];
    if (st === "paid" || st === "refunded") { where.push("p.status=?"); args.push(st); }
    if (q) { const u = this.app.admin.findUser(faDigits(q)); where.push("p.user_id=?"); args.push(u ? u.id : -1); }
    const W = where.length ? " WHERE " + where.join(" AND ") : "";
    const total = this.s.get("SELECT COUNT(*) AS n FROM payments p" + W, ...args).n;
    const rows = this.s.all("SELECT p.*, u.username, u.first_name FROM payments p LEFT JOIN users u ON u.id=p.user_id" + W + " ORDER BY p.id DESC LIMIT ? OFFSET ?", ...args, PER, (page - 1) * PER);
    const O = D.overview(this.s);
    const link = (o) => qs("/admin/payments", Object.assign({ status: st, q }, o));
    const cnt = (s1) => this.s.get("SELECT COUNT(*) AS n FROM payments" + (s1 ? " WHERE status=?" : ""), ...(s1 ? [s1] : [])).n;
    let html = '<div class="stats">' + stat({ label: "درآمد کل", value: faNum(O.pay.stars), unit: "Stars", icon: "star", tone: "warn", sub: "از " + faNum(O.pay.count) + " پرداخت" }) +
      stat({ label: "۳۰ روز گذشته", value: faNum(O.pay.stars30), unit: "Stars", icon: "chart", tone: "good", sub: faNum(O.pay.count30) + " پرداخت" }) +
      stat({ label: "اعتبار فروخته‌شده", value: faShort(O.pay.credits), icon: "coins", tone: "info" }) +
      stat({ label: "بازپرداخت", value: faNum(O.pay.refundStars), unit: "Stars", icon: "restore", tone: "bad", sub: faNum(O.pay.refunds) + " پرداخت" }) + "</div>";
    const tb = toolbar({ action: "/admin/payments", q, placeholder: "شناسه یا ‎@username‎ کاربر", keep: st ? { status: st } : null, chips: [["", "همه"], ["paid", "پرداخت‌شده"], ["refunded", "بازپرداخت‌شده"]].map(([k, t]) => [link({ status: k, page: "" }), t, k === st, cnt(k)]) });
    const tbl = table(["کاربر", { t: "Stars", cls: "num" }, { t: "اعتبار", cls: "num" }, { t: "بسته", cls: "hide-md" }, "تاریخ", "وضعیت", { t: "", cls: "act" }], rows.map((p) => [userCell({ id: p.user_id, username: p.username, first_name: p.first_name }), '<span class="strong">' + faNum(p.stars) + "</span> ⭐", faNum(p.credits),
      p.package_id ? '<span class="mono small">' + esc(p.package_id) + "</span>" : "", when(p.created_at) + '<span class="cell-sub">' + esc(date(p.created_at)) + "</span>",
      p.status === "refunded" ? badge(false, "بازپرداخت‌شده", "warn") : badge(true, "پرداخت‌شده"), p.status === "paid" ? this.refundBtn(c, p) : ""]),
    { empty: empty("card", q || st ? "پرداختی با این مشخصات نیست" : "هنوز پرداختی ثبت نشده", "خریدهای Stars کاربران اینجا دیده می‌شود.") });
    html += card("", tb + tbl + pager(page, PER, total, (n) => link({ page: n })), { flush: true });
    return { title: "پرداخت‌ها", desc: "خریدهای Telegram Stars و بازپرداخت. بازپرداخت: Stars به کاربر برمی‌گردد و همان مقدار اعتبار از حسابش کم می‌شود.", body: html, error };
  }
  async refund(c) {
    const p = this.s.get("SELECT * FROM payments WHERE id=?", Number(c.form.id));
    const back = /^\/admin\/users\/\d{1,20}$/.test(String(c.form.back || "")) ? c.form.back : "/admin/payments";
    if (!p || c.form.sure !== "1") return new Redirect(back);
    try {
      const r = await this.app.billing.refund(p.charge_id, "web");
      this.app.send(r.user_id, "↩️ " + fa(r.stars) + " Stars به شما برگشت داده شد و " + fa(r.credits) + " اعتبار از حسابتان کم شد.").catch(() => {});
    } catch (e) {
      return Object.assign(this.paymentsPage(c, "بازپرداخت نشد: " + (e.code === "DONE" ? "قبلاً بازپرداخت شده." : e.desc || e.message)), { status: 400 });
    }
    return new Redirect(back + "?m=refund");
  }

  /* ---------- jobs (read-only) ---------- */
  jobsPage(c) {
    const sp = c.url.searchParams, st = sp.get("status") || "", src = sp.get("source") || "", user = sp.get("user") || "", q = String(sp.get("q") || "").trim(), page = pageOf(c.url);
    const where = [], args = [];
    if (JOB_ST[st]) { where.push("j.status=?"); args.push(st); }
    if (SRC_FA[src]) { where.push("j.source=?"); args.push(src); }
    if (/^\d+$/.test(user)) { where.push("j.user_id=?"); args.push(Number(user)); }
    if (q) { const u = this.app.admin.findUser(faDigits(q)); if (u) { where.push("j.user_id=?"); args.push(u.id); } else { where.push("(j.name LIKE ? OR j.id=?)"); args.push("%" + q + "%", q); } }
    const W = (extra) => { const w = where.concat(extra ? [extra] : []); return w.length ? " WHERE " + w.join(" AND ") : ""; };
    const total = this.s.get("SELECT COUNT(*) AS n FROM jobs j" + W(), ...args).n;
    const rows = this.s.all("SELECT j.*, u.username, u.first_name FROM jobs j LEFT JOIN users u ON u.id=j.user_id" + W() + " ORDER BY j.created_at DESC LIMIT ? OFFSET ?", ...args, PER, (page - 1) * PER);
    const link = (o) => qs("/admin/jobs", Object.assign({ status: st, source: src, user, q }, o));
    const base = where.filter((w) => !w.startsWith("j.status")), bargs = args.slice(JOB_ST[st] ? 1 : 0);
    const cnt = (s1) => this.s.get("SELECT COUNT(*) AS n FROM jobs j" + (base.length || s1 ? " WHERE " + base.concat(s1 ? ["j.status='" + s1 + "'"] : []).join(" AND ") : ""), ...bargs).n;
    const chips = [["", "همه"], ["queued", "در صف"], ["running", "در حال اجرا"], ["done", "موفق"], ["failed", "ناموفق"]].map(([k, t]) => [link({ status: k, page: "" }), t, k === st, cnt(k)]);
    const tb = toolbar({ action: "/admin/jobs", q, placeholder: "نام فایل، شناسهٔ کار یا کاربر", selects: [["source", src, [["", "همهٔ منبع‌ها"]].concat(Object.entries(SRC_FA)), "منبع"]], keep: Object.assign({}, st ? { status: st } : {}, user ? { user } : {}), chips });
    const dur = (j) => j.finished_at && j.created_at ? Math.max(0, j.finished_at - j.created_at) : null;
    const tbl = table(["فایل", "کاربر", "منبع / مدل", { t: "حجم", cls: "num hide-md" }, { t: "هزینه", cls: "num" }, "وضعیت", "زمان"], rows.map((j) => {
      const d = dur(j);
      return ['<a class="cell-title" href="/admin/jobs/' + encodeURIComponent(j.id) + '">' + esc(j.name || "—") + '</a><span class="cell-sub mono">' + esc(j.id) + "</span>" + (j.error ? '<span class="cell-err" title="' + esc(j.error) + '">' + esc(j.error) + "</span>" : ""),
        userLink({ id: j.user_id, username: j.username, first_name: j.first_name }),
        '<span class="cell-title small">' + esc(SRC_FA[j.source] || j.source) + '</span><span class="cell-sub ltr">' + esc(j.model || "—") + "</span>",
        j.source === "stt" ? faNum(Math.round((j.secs || 0) / 60)) + " دقیقه" : faNum(j.status === "done" ? j.translated : j.done) + " / " + faNum(j.lines) + " خط",
        '<span class="cell-title small">' + faNum(j.cost - j.refunded) + " اعتبار</span>" + (j.refunded ? '<span class="cell-sub">' + faNum(j.refunded) + " برگشتی</span>" : "") + (j.usd ? '<span class="cell-sub ltr">' + usd(j.usd) + "</span>" : ""),
        jobBadge(j.status), when(j.created_at) + (d != null ? '<span class="cell-sub">' + (d < 60 ? fa(d) + " ثانیه" : fa(Math.round(d / 60)) + " دقیقه") + "</span>" : "")];
    }), { empty: empty("layers", st || src || q || user ? "کاری با این مشخصات نیست" : "هنوز کاری انجام نشده", "ترجمه‌ها و زیرنویس‌های ساخته‌شده از ربات و برنامه اینجا دیده می‌شوند.") });
    const html = (user ? alert("info", "فقط کارهای کاربر <a href=\"/admin/users/" + esc(user) + "\">" + esc(user) + '</a> · <a href="' + esc(link({ user: "" })) + '">نمایش همه</a>', { raw: true, compact: true }) : "") +
      card("", tb + tbl + pager(page, PER, total, (n) => link({ page: n })), { flush: true });
    return { title: "کارها", desc: "ترجمه‌ها و زیرنویس‌های ساخته‌شده؛ اعتبار کارهای ناموفق خودکار برگشت داده می‌شود.", body: html };
  }

  /* ---------- broadcast (text) ---------- */
  broadcastPage(c, error, text) {
    const n = this.s.get("SELECT COUNT(*) AS n FROM users WHERE blocked=0 AND banned=0").n, a = this.app.admin, last = a.lastBroadcast;
    let html = '<div class="stats">' + stat({ label: "گیرندگان", value: faNum(n), icon: "users", sub: "کاربرانی که ربات را نبسته و مسدود نیستند" }) +
      (last ? stat({ label: "آخرین ارسال", value: faNum(last.ok), unit: "رسید", icon: "send", tone: "good", sub: when(last.at) + " · " + faNum(last.gone) + " بسته بودند · " + faNum(last.fail) + " خطا" }) : stat({ label: "آخرین ارسال", value: "—", icon: "send", sub: "از زمان روشن شدن ربات پیامی فرستاده نشده" })) + "</div>";
    if (a.bcRunning) html += alert("info", "یک پیام همگانی در حال ارسال است… این صفحه را بعداً تازه کنید تا گزارش را ببینید.", { title: "در حال ارسال" });
    html += '<form method="post" action="/admin/broadcast" id="bc-form">' + V.csrf(c.sess) + card("پیام تازه", field("text", "متن پیام", { type: "textarea", rows: 7, dir: "rtl", value: text || "", required: true, placeholder: "متن پیام برای همهٔ کاربران…", attrs: ' maxlength="4000"', help: "حداکثر ۴۰۰۰ نویسه. برای عکس، فایل یا پیام قالب‌دار، از منوی مدیریت در خود ربات «📣 پیام همگانی» را بزنید." }),
      { icon: "megaphone", foot: (a.bcRunning ? '<span class="hint">تا پایان ارسال فعلی صبر کنید.</span>' : '<span class="hint">با سرعت تنظیم‌شده در «تنظیمات عمومی» فرستاده می‌شود.</span>') +
        confirmBtn({ label: "ارسال برای همه", icon: "send", kind: "primary", tone: "brand", title: "ارسال برای " + faNum(n) + " کاربر؟", text: "پیام برای همهٔ کاربران فرستاده می‌شود و پس از شروع، متوقف کردنش ممکن نیست.", formId: "bc-form", confirm: "بله، بفرست" }) }) + "</form>";
    return { title: "پیام همگانی", desc: "یک پیام متنی برای همهٔ کاربران ربات.", body: html, error };
  }
  broadcastSend(c) {
    const text = String(c.form.text || "").trim();
    if (!text || c.form.sure !== "1") return Object.assign(this.broadcastPage(c, "متن خالی است.", text), { status: 400 });
    if (text.length > 4000) return Object.assign(this.broadcastPage(c, "متن بیش از ۴۰۰۰ نویسه است.", text), { status: 400 });
    if (!this.app.me) return Object.assign(this.broadcastPage(c, "ربات هنوز روشن نیست.", text), { status: 400 });
    if (this.app.admin.bcRunning) return Object.assign(this.broadcastPage(c, "یک پیام همگانی در حال ارسال است.", text), { status: 409 });
    this.app.track(this.app.admin.broadcastWith(this.cfg.admins[0] || 0, (id) => this.app.tg.call("sendMessage", { chat_id: id, text, disable_web_page_preview: true })));
    return new Redirect("/admin/broadcast?m=bc");
  }

  /* ---------- app connection keys ---------- */
  apiKeysPage(c, extra) {
    const rows = this.s.all("SELECT * FROM api_keys ORDER BY id DESC LIMIT 100"), active = rows.filter((k) => !k.revoked).length;
    let html = extra || "";
    const owners = this.ownerChoices();
    html += card("ساخت کلید تازه", this.cfg.publicUrl ? form("/admin/apikeys/new", c.sess, grid(field("label", "نام اتصال", { placeholder: "مثلاً گوشی من", icon: "monitor", help: "برای شناختن کلید در این فهرست؛ کلید فقط یک بار نشان داده می‌شود." }) +
      (owners.length ? field("owner", "صاحب کلید (اعتبار از او کم می‌شود)", { type: "select", value: owners[0][0], options: owners, help: "ترجمه از راه این کلید از اعتبار همین کاربر کم می‌شود." })
        : field("owner", "شناسهٔ عددی تلگرام صاحب کلید", { dir: "ltr", inputmode: "numeric", required: true, help: "هنوز کاربر یا ادمینی نیست؛ شناسهٔ عددی کسی که اعتبارش خرج می‌شود." }))), "ساخت کلید", { icon: "plus" }) : alert("bad", "آدرس عمومی (DOMAIN در ‎.env‎) تنظیم نشده.", { compact: true }),
      { icon: "plus", desc: "برنامهٔ «زیرنویس فارسی» با این کلید به ربات وصل می‌شود: ترجمه از راه API و آپلود فایل." });
    html += card("کلیدها", table(["نام", "صاحب", "وضعیت", "ساخت", "آخرین استفاده", { t: "", cls: "act" }], rows.map((k) => ['<span class="cell-title">' + esc(k.label || "بی‌نام") + "</span>", this.userLink(k.owner_id), k.revoked ? badge(false, "باطل", "bad") : badge(true, "فعال"), when(k.created_at), when(k.last_used),
      k.revoked ? "" : confirmBtn({ label: "باطل کردن", icon: "ban", size: "sm", title: "کلید «" + (k.label || "بی‌نام") + "» باطل شود؟", text: "برنامه‌ای که با این کلید وصل است دیگر به ربات دسترسی ندارد. این کار برگشت‌پذیر نیست.", action: "/admin/apikeys/revoke", sess: c.sess, hidden: { id: k.id }, confirm: "باطل کن" })]),
    { empty: empty("plug", "هنوز کلیدی ساخته نشده", "با فرم بالا اولین کلید اتصال برنامه را بسازید.") }), { icon: "key", flush: true, desc: faNum(active) + " کلید فعال" });
    return { title: "اتصال برنامه (API)", desc: "کلیدهای اتصال برنامهٔ زیرنویس فارسی به این ربات.", body: html };
  }
  apiKeyNew(c) {
    const pub = this.cfg.publicUrl;
    if (!pub) return new Redirect("/admin/apikeys");
    const label = (String(c.form.label || "").trim() || "برنامه " + new Date().toISOString().slice(0, 10)).slice(0, 40);
    const owner = Number(String(c.form.owner || "").trim());
    const allowed = this.ownerChoices().map((x) => Number(x[0]));
    if (!Number.isSafeInteger(owner) || owner <= 0 || (allowed.length && !allowed.includes(owner) && !this.s.user(owner)))
      return Object.assign(this.apiKeysPage(c), { status: 400, error: "صاحب کلید را از فهرست انتخاب کنید (یک ادمین یا کاربر ربات)." });
    const key = connect.newKey();
    if (!this.s.user(owner)) this.s.touchUser({ id: owner });
    const kid = Number(this.s.run("INSERT INTO api_keys(hash,label,owner_id,created_at) VALUES(?,?,?,?)", connect.hashKey(key), label, owner, nowS()).lastInsertRowid);
    if (this.app.settings.audit) this.app.settings.audit.log(this.who(c), "apikey.add", String(kid), undefined, { label, owner });
    const code = connect.encodeConn(pub, key, label), png = qrPng(code);
    const shown = card("کلید «" + label + "» ساخته شد", alert("warn", "این کلید فقط همین یک بار نشان داده می‌شود. کد اتصال را در برنامه (تنظیمات › تلگرام › اتصال به ربات) بچسبانید یا QR را اسکن کنید.", { compact: true }) +
      '<div class="grid g-main"><div><span class="label">کد اتصال</span>' + copyable(code, "k-code") + '<span class="label mt-4">Base URL</span>' + copyable(pub, "k-url") + '<span class="label mt-4">API key</span>' + copyable(key, "k-key") + "</div>" +
      (png ? '<div><span class="label">QR</span><img class="qr" alt="QR کد اتصال" src="data:image/png;base64,' + png.toString("base64") + '"></div>' : "") + "</div>" +
      '<p class="help mt-4">ترجمه از راه این کلید از اعتبار ' + this.userLink(owner) + " کم می‌شود.</p>", { icon: "ok", cls: "new-key" });
    return Object.assign(this.apiKeysPage(c, shown), { title: "اتصال برنامه (API)", flash: "کلید ساخته شد." });
  }
  /* who an app key can bill: the admins first (the default), then the 30 users seen last → [[id, label]] */
  ownerChoices() {
    const name = (u, id) => (u && (u.username ? "@" + u.username : u.first_name)) || String(id);
    const out = [], seen = new Set();
    for (const a of this.cfg.admins) { if (seen.has(a)) continue; seen.add(a); out.push([String(a), "ادمین · " + name(this.s.user(a), a) + " (" + a + ")"]); }
    for (const u of this.s.all("SELECT id, username, first_name FROM users WHERE banned=0 ORDER BY last_seen DESC LIMIT 30")) { if (seen.has(u.id)) continue; seen.add(u.id); out.push([String(u.id), name(u, u.id) + " (" + u.id + ")"]); }
    return out;
  }
  userLink(id) { const u = this.s.user(id); return '<a href="/admin/users/' + esc(id) + '">' + esc((u && (u.username ? "@" + u.username : u.first_name)) || id) + "</a>"; }
  apiKeyRevoke(c) {
    const r = this.s.run("UPDATE api_keys SET revoked=1 WHERE id=? AND revoked=0", Number(c.form.id));
    if (r.changes && this.app.settings.audit) this.app.settings.audit.log(this.who(c), "apikey.revoke", String(Number(c.form.id)), { revoked: false }, { revoked: true });
    return new Redirect("/admin/apikeys?m=revoked");
  }

  /* ---------- file links ---------- */
  linksPage(c, error) {
    const L = D.linkStats(this.s);
    let html = '<div class="stats">' + stat({ label: "دریافت امروز", value: faNum(L.today), icon: "download", tone: "good" }) + stat({ label: "۷ روز اخیر", value: faNum(L.week), icon: "chart", tone: "info" }) +
      stat({ label: "دریافت کل", value: faShort(L.total), icon: "activity", sub: faNum(L.files) + " فایل" }) + stat({ label: "گیرندگان", value: faNum(L.recipients), icon: "users", tone: "warn" }) + "</div>";
    const sum = L.days.reduce((a, x) => a + x.v, 0);
    html += '<div class="grid g-main"><div class="stack">' + card("دریافت روزانه", sum ? barChart(L.days, { aria: "دریافت روزانهٔ فایل" }) : empty("chart", "در ۳۰ روز گذشته دریافتی نبوده", ""), { icon: "chart" }) +
      card("پردریافت‌ترین فایل‌ها", table(["فایل", { t: "دریافت", cls: "num" }, "آخرین دریافت"], L.top.map((f) => { const u = links.postUrl(f.chat_id, f.msg_id); return [(u ? '<a class="mono small" href="' + esc(u) + '" rel="noreferrer">' + esc(u.replace(/^https:\/\//, "")) + "</a>" : '<span class="mono small">' + esc(f.chat_id + "/" + f.msg_id) + "</span>") + (f.name ? '<span class="cell-sub">' + esc(f.name) + "</span>" : ""), faNum(f.hits), when(f.last_hit)]; }),
        { empty: empty("file", "هنوز فایلی دریافت نشده", "") }), { icon: "file", flush: true }) + "</div><div class=\"stack\">" +
      card("باطل یا فعال کردن یک لینک", form("/admin/links", c.sess, field("link", "لینک ‎t.me/…?start=…‎ یا کد آن", { dir: "ltr", icon: "link", required: true }) + '<div class="mt-4">' + field("act", "کار", { type: "segmented", value: "revoke", options: [["revoke", "باطل کردن"], ["unrevoke", "فعال کردن دوباره"]] }) + "</div>", "انجام", { icon: "check" }), { icon: "ban" }) +
      card("وضعیت", '<ul class="list status-list">' + [["file", "فایل‌ها", L.files], ["clock", "در صف حذف خودکار", L.deletes], ["ban", "لینک‌های باطل‌شده", L.revoked]].map(([ic, t, v]) => '<li><span class="lbl">' + icon(ic) + esc(t) + '</span><span class="strong">' + faNum(v) + "</span></li>").join("") + "</ul>", { icon: "info", flush: true, foot: btn("تنظیمات لینک", { href: "/admin/settings/links", kind: "secondary", size: "sm", icon: "sliders" }) }) + "</div></div>";
    return { title: "لینک‌های فایل", desc: "آمار دریافت فایل‌ها از لینک‌های امضاشده و باطل کردن لینک‌ها.", tabs: LINK_TABS, body: html, error };
  }
  linksSave(c) {
    const code = links.codeFromText(c.form.link);
    if (!code || !links.parseCode(this.cfg.linkSecret, code, 0)) return Object.assign(this.linksPage(c, "لینک یا کد معتبر نیست (یا با کلید امضای دیگری ساخته شده)."), { status: 400 });
    this.app.uploader.setRevoked(code, c.form.act !== "unrevoke", 0);
    return new Redirect("/admin/links?m=link");
  }

  /* ---------- backups (VACUUM INTO, a consistent copy while the bot runs) ---------- */
  backupsPage(c, error) {
    const list = this.backups(), disk = D.disk(this.dataDir);
    let html = '<div class="stats">' + stat({ label: "پشتیبان‌ها", value: faNum(list.length), icon: "database", sub: list.length ? bytes(list.reduce((a, b) => a + b.size, 0)) + " روی دیسک" : "" }) +
      stat({ label: "آخرین پشتیبان", value: list[0] ? '<span class="small">' + esc(V.ago(list[0].at)) + "</span>" : "—", icon: "clock", tone: list[0] && list[0].at > nowS() - 7 * 86400 ? "good" : "warn" }) +
      stat({ label: "پایگاه داده", value: '<span class="small">' + bytes(D.dbSize(this.dataDir)) + "</span>", icon: "server", tone: "info" }) +
      (disk ? stat({ label: "فضای آزاد دیسک", value: '<span class="small">' + bytes(disk.free) + "</span>", icon: "disk", tone: disk.free / disk.total < 0.1 ? "bad" : "good", sub: meter(disk.total - disk.free, disk.total) }) : "") + "</div>";
    html += alert("info", 'پشتیبان همهٔ کاربران، اعتبارها، پرداخت‌ها و تنظیمات را دارد؛ جای امنی نگهش دارید. کلیدهای سرویس‌ها در آن رمزگذاری‌شده‌اند: بازگردانی فقط با <b>همان کلید اصلی</b> (ZBOT_MASTER_KEY در ‎.env‎ یا فایل ‎master.key‎) کلیدها را برمی‌گرداند؛ بدون آن باید کلیدها را دوباره وارد کنید. بازگردانی روی سرور: <span class="mono">zbot restore</span> (پشتیبان کامل با ‎.env‎: <span class="mono">zbot backup</span>).', { raw: true });
    html += card("فایل‌های پشتیبان", table(["فایل", { t: "حجم", cls: "num" }, "زمان", { t: "", cls: "act" }], list.map((b) => ['<span class="mono small">' + esc(b.name) + "</span>", fa((b.size / 1048576).toFixed(1)) + " MB", '<span title="' + esc(date(b.at)) + '">' + esc(date(b.at)) + "</span>",
      '<div class="btn-row">' + btn("دانلود", { href: "/admin/backups/dl/" + encodeURIComponent(b.name), kind: "secondary", size: "sm", icon: "download" }) +
      confirmBtn({ label: "", icon: "trash", size: "sm", title: "پشتیبان حذف شود؟", text: "فایل <span class=\"mono\">" + esc(b.name) + "</span> برای همیشه از سرور پاک می‌شود.", action: "/admin/backups/delete", sess: c.sess, hidden: { name: b.name }, confirm: "حذف" }) + "</div>"]),
    { empty: empty("database", "هنوز پشتیبانی ساخته نشده", "با دکمهٔ «ساخت پشتیبان تازه» یک نسخهٔ کامل از پایگاه داده بسازید.") }), { icon: "database", flush: true });
    return { title: "پشتیبان‌گیری", desc: "نسخهٔ کامل و سازگار از پایگاه دادهٔ ربات، بدون توقف ربات.", actions: form("/admin/backups/new", c.sess, "", "ساخت پشتیبان تازه", { icon: "plus", foot: false }), body: html, error };
  }
  backupNew() {
    fs.mkdirSync(this.backupDir, { recursive: true });
    const name = "bot-" + new Date().toISOString().replace(/[:T]/g, "-").replace(/\..*$/, "") + ".db", out = path.join(this.backupDir, name);
    if (fs.existsSync(out)) fs.unlinkSync(out);
    this.s.db.prepare("VACUUM INTO ?").run(out);
    try { fs.chmodSync(out, 0o600); } catch { /* ok */ }
    return new Redirect("/admin/backups?m=backup");
  }
  backupFile(name) { return /^bot-[\w-]+\.db$/.test(name) ? path.join(this.backupDir, name) : null; }
  backupDelete(c) { const f = this.backupFile(String(c.form.name || "")); if (f) { try { fs.unlinkSync(f); } catch { /* gone */ } } return new Redirect("/admin/backups?m=deleted"); }
  backupDownload(c, name) {
    const f = this.backupFile(name);
    if (!f || !fs.existsSync(f)) return null;
    /* a backup made before the keys were encrypted (or copied in by hand) is sealed before it leaves the server */
    try { sealFile(f, this.s.vault); } catch (e) { this.app.log("backup seal:", e.message); return Object.assign(this.backupsPage(c, "این پشتیبان آماده‌سازی نشد (" + e.message + ")."), { status: 500 }); }
    this.headers(c.res);
    c.res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": fs.statSync(f).size, "Content-Disposition": "attachment; filename=\"" + name + "\"" });
    fs.createReadStream(f).pipe(c.res);
    return undefined;
  }

  /* ---------- update: the host's updater (installed by install.sh as a systemd path unit) pulls the new image ---------- */
  updatePage(c, error) {
    const up = this.readJson("updater.json"), st = this.readJson("update-status.json"), pending = fs.existsSync(path.join(this.dataDir, "update-request"));
    let html = '<div class="grid g2">' + card("نسخه", kv([
      ["نسخهٔ فعلی", '<span class="mono">' + esc(process.env.ZBOT_VERSION || "نامعلوم") + "</span>"],
      ["به‌روزرسان سرور", up ? badge(true, "نصب است") : badge(false, "نصب نیست", "bad")],
      ["آخرین به‌روزرسانی", st ? esc(date(st.at)) + " " + (st.ok ? badge(true, "موفق") : badge(false, "ناموفق", "bad")) : "—"],
      st && st.image ? ["ایمیج", '<span class="mono small">' + esc(String(st.image).slice(0, 90)) + "</span>"] : null
    ]) + (st && st.message ? '<p class="help mt-4">' + esc(String(st.message).slice(0, 300)) + "</p>" : ""), { icon: "upgrade" });
    let act;
    if (!up) act = alert("bad", 'به‌روزرسان سرور نصب نیست (نصب قدیمی یا سرور بدون systemd). روی سرور: <span class="mono">zbot update</span> — یا خط نصب را یک بار دیگر اجرا کنید تا این دکمه فعال شود.', { raw: true, compact: true });
    else if (pending) act = alert("info", "درخواست به‌روزرسانی ثبت شده و در انتظار اجراست…", { compact: true });
    else act = '<p>آخرین ایمیج ربات گرفته و ربات دوباره روشن می‌شود (حدود یک دقیقه قطعی). کارهای در حال اجرا ناموفق و اعتبارشان برگشت داده می‌شود. تنظیمات و داده‌ها می‌مانند.</p>' +
      '<form method="post" action="/admin/update" id="up-form">' + V.csrf(c.sess) + "</form>" +
      confirmBtn({ label: "به‌روزرسانی ربات", icon: "upgrade", kind: "primary", tone: "brand", title: "ربات به‌روزرسانی شود؟", text: "ربات حدود یک دقیقه از دسترس خارج می‌شود و کارهای در حال اجرا ناموفق می‌شوند (اعتبارشان برمی‌گردد).", formId: "up-form", confirm: "به‌روزرسانی کن" });
    html += card("به‌روزرسانی ربات", act, { icon: "download" }) + "</div>";
    return { title: "به‌روزرسانی", desc: "گرفتن آخرین نسخهٔ ربات روی همین سرور.", body: html, error };
  }
  updateRequest(c) {
    if (c.form.sure !== "1" || !this.readJson("updater.json")) return new Redirect("/admin/update");
    const f = path.join(this.dataDir, "update-request");
    if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ at: nowS(), by: c.sess.user ? c.sess.user.username : "tg:" + c.sess.tg_id }) + "\n", { mode: 0o644 });
    this.app.log("web panel: update requested");
    return new Redirect("/admin/update?m=update");
  }

  /* ---------- security: password, Telegram login, sessions ---------- */
  securityPage(c, error) {
    const sessions = this.s.all("SELECT s.*, u.username FROM web_sessions s LEFT JOIN web_users u ON u.id=s.user_id ORDER BY s.seen_at DESC LIMIT 50"), tg = this.s.kvGet("web:tg_login", false);
    const ua = (s) => { s = String(s || ""); const b = /Edg\//.test(s) ? "Edge" : /Firefox\//.test(s) ? "Firefox" : /Chrome\//.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : s ? "مرورگر" : "—"; const os = /Android/.test(s) ? "Android" : /iPhone|iPad/.test(s) ? "iOS" : /Windows/.test(s) ? "Windows" : /Mac OS/.test(s) ? "macOS" : /Linux/.test(s) ? "Linux" : ""; return b + (os ? " · " + os : ""); };
    let html = '<div class="grid g2">';
    if (c.sess.user) html += card("تغییر رمز", form("/admin/security", c.sess, '<input type="hidden" name="what" value="pw">' + field("old", "رمز فعلی", { type: "password", dir: "ltr", auto: "current-password", icon: "lock", required: true }) + '<div class="mt-4"></div>' + field("pw", "رمز تازه", { type: "password", dir: "ltr", auto: "new-password", help: "دست‌کم ۱۰ نویسه", icon: "key", required: true }) + '<div class="mt-4"></div>' + field("pw2", "تکرار رمز تازه", { type: "password", dir: "ltr", auto: "new-password", icon: "key", required: true }), "تغییر رمز", { icon: "check" }),
      { icon: "key", desc: "پس از تغییر رمز، همهٔ نشست‌ها بسته می‌شوند و باید دوباره وارد شوید." });
    html += card("ورود با تلگرام", form("/admin/security", c.sess, '<input type="hidden" name="what" value="tg">' + toggle("tg", "ورود با تلگرام", !!tg, "ادمین‌های ربات با دکمهٔ «Log in with Telegram» در صفحهٔ ورود وارد می‌شوند."), "ذخیره") +
      '<p class="help mt-4">پیش از روشن کردن، در ‎@BotFather‎ دستور ‎/setdomain‎ را برای ربات بزنید و دامنهٔ <span class="mono">' + esc((this.cfg.publicUrl || "").replace(/^https?:\/\//, "") || "—") + "</span> را بدهید.</p>", { icon: "send" });
    html += "</div>";
    html += card("نشست‌های باز", table(["دستگاه", "IP", "ورود", "آخرین فعالیت", { t: "", cls: "act" }], sessions.map((s) => [
      '<span class="cell-title">' + esc(ua(s.ua)) + (s.id_hash === c.sess.id_hash ? " " + badge(true, "همین نشست", "brand") : "") + '</span><span class="cell-sub">' + esc(s.username || (s.tg_id ? "تلگرام " + s.tg_id : "—")) + "</span>",
      '<span class="mono small">' + esc(s.ip || "—") + "</span>", when(s.created_at), when(s.seen_at),
      confirmBtn({ label: "", icon: "logout", size: "sm", title: "این نشست بسته شود؟", text: s.id_hash === c.sess.id_hash ? "این نشستِ خود شماست؛ از پنل خارج می‌شوید." : "دستگاهی که با این نشست وارد شده از پنل خارج می‌شود.", action: "/admin/security", sess: c.sess, hidden: { what: "kill", id: s.id_hash }, confirm: "بستن نشست" })]),
    { empty: empty("monitor", "نشستی نیست", "") }), { icon: "monitor", flush: true, desc: faNum(sessions.length) + " نشست باز · نشست‌ها پس از ۲۴ ساعت بی‌کاری یا ۷ روز بسته می‌شوند.",
      foot: '<span class="hint">رمز را فراموش کردید؟ روی سرور <span class="mono">zbot admin-link</span> لینک راه‌اندازی تازه می‌دهد.</span>' + confirmBtn({ label: "خروج همهٔ نشست‌ها (از جمله همین)", icon: "logout", kind: "danger", title: "همهٔ نشست‌ها بسته شود؟", text: "همهٔ دستگاه‌ها، از جمله همین، از پنل خارج می‌شوند.", action: "/admin/security", sess: c.sess, hidden: { what: "out" }, confirm: "خروج همه" }) });
    return { title: "امنیت و نشست‌ها", desc: "رمز پنل، ورود با تلگرام و دستگاه‌هایی که وارد شده‌اند.", body: html, error };
  }
  async securitySave(c) {
    const f = c.form;
    if (f.what === "pw" && c.sess.user) {
      try { await this.auth.changePassword(c.sess.user.id, f.old, f.pw, f.pw2); } catch (e) { return Object.assign(this.securityPage(c, e.message), { status: 400 }); }
      return this.redirect(c.res, "/admin/login", [this.cookie(COOKIE, "", 0)]);
    }
    if (f.what === "tg") { const before = !!this.s.kvGet("web:tg_login", false); this.s.kvSet("web:tg_login", f.tg === "on"); if (this.app.settings.audit) this.app.settings.audit.log(this.who(c), "security.tg_login", "web:tg_login", before, f.tg === "on"); return new Redirect("/admin/security?m=sec"); }
    if (f.what === "out") { this.auth.destroyAll(); return this.redirect(c.res, "/admin/login", [this.cookie(COOKIE, "", 0)]); }
    if (f.what === "kill" && /^[0-9a-f]{64}$/.test(String(f.id || ""))) {
      this.s.run("DELETE FROM web_sessions WHERE id_hash=?", f.id);
      if (f.id === c.sess.id_hash) return this.redirect(c.res, "/admin/login", [this.cookie(COOKIE, "", 0)]);
      return new Redirect("/admin/security?m=kill");
    }
    return new Redirect("/admin/security");
  }
}
void sha;

Object.defineProperties(Panel.prototype, Object.getOwnPropertyDescriptors(P1.methods));
Object.defineProperties(Panel.prototype, Object.getOwnPropertyDescriptors(P3.methods));
Object.defineProperties(Panel.prototype, Object.getOwnPropertyDescriptors(P2.methods));
Object.defineProperties(Panel.prototype, Object.getOwnPropertyDescriptors(PC.methods));
Object.assign(P1.ACTION_FA, P3.ACTIONS_P3, P2.ACTIONS_P2, PC.ACTIONS_CONF);

module.exports = { Panel, fieldText, clientIp, COOKIE, PRE, SECTIONS };
