/* The admin menu in Telegram (🛠 مدیریت in /start, or /panel; ADMIN_IDS only) — every action is a button; a value is asked
   as one message. The full settings (bot token, admins, keys, backups, update) are also in the web panel (web/panel.js).
   Stats · payments and refunds · prices and packages · models and provider keys (stored in SQLite, used at once) ·
   broadcast (a copy of the admin's message through the queue of broadcast.js) · credits and bans · «اتصال برنامه» keys (connection code + QR) · file-link tools ·
   other settings. A setting button asks for one message with the new value. */
"use strict";
const { fa } = require("./billing");
const { ZLLM } = require("./shared");
const connect = require("./connect");
const links = require("./links");
const { qrPng } = require("./qr");
const { userGone, TgError } = require("./tg");
const S = require("./stt");
const { mask } = require("./secrets"); // a secret is shown only as …last4
const { fromTg } = require("./audit");
const { fileOf, ST_FA } = require("./tickets");
const J = require("./jalali");

/* the providers a model or an STT engine may name: ctx.providers (the pool's, passed by Admin and the panel) or the presets */
const provOf = (ctx) => (ctx && ctx.providers) || Object.assign({ custom: 1, sttcustom: 1 }, ZLLM.PRESETS);

const num = (v) => { const n = Number(String(v).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٬,]/g, "").trim()); if (!Number.isFinite(n)) throw new Error("عدد بفرستید."); return n; };
const int0 = (v) => { const n = Math.round(num(v)); if (n < 0) throw new Error("عدد منفی نمی‌شود."); return n; };
const boolv = (v) => /^(1|on|yes|true|بله|روشن|فعال)$/i.test(String(v).trim());
const linesOf = (v) => String(v).split("\n").map((l) => l.trim()).filter(Boolean);
const onOff = (v) => (v !== false ? "روشن" : "خاموش");
/* one of a few values, by its id or its Persian name */
const choice = (o) => (v) => { const t = String(v).trim(); if (o[t]) return t; const k = Object.keys(o).find((x) => o[x] === t); if (k) return k; throw new Error("یکی از: " + Object.keys(o).join("، ")); };
const PLAN_MODE = { plan_first: "اول پلن، بعد اعتبار", plan_only: "فقط با پلن", credits_only: "فقط اعتبار" };
const ROT_FA = { rr: "نوبتی", least: "کم‌مصرف‌ترین امروز", random: "تصادفی", weighted: "تصادفی وزنی", priority: "اولویت" };

/* key → [title, group, parse(text, ctx) → value, show(value) → text, help] — ctx: {providers} */
const EDIT = {
  price_mode: ["روش محاسبهٔ هزینه", "price", (v) => { if (/line|خط/.test(v)) return "line"; if (/char|نویسه|1000|۱۰۰۰/.test(v)) return "kchar"; throw new Error("«خط» یا «۱۰۰۰ نویسه» بفرستید."); }, (v) => (v === "kchar" ? "هر ۱۰۰۰ نویسه" : "هر خط"), "«خط» یا «۱۰۰۰ نویسه»"],
  price_per_line: ["اعتبار برای هر خط", "price", (v) => { const n = num(v); if (n < 0) throw new Error("عدد منفی نمی‌شود."); return n; }, (v) => fa(v), "مثلاً 1 یا 0.5"],
  price_per_kchar: ["اعتبار برای هر ۱۰۰۰ نویسه", "price", (v) => { const n = num(v); if (n < 0) throw new Error("عدد منفی نمی‌شود."); return n; }, (v) => fa(v), "مثلاً 20"],
  min_cost: ["کمترین هزینهٔ هر فایل", "price", int0, (v) => fa(v), "اعتبار"],
  trial_credits: ["اعتبار هدیهٔ کاربر تازه", "price", int0, (v) => fa(v), "اعتبار"],
  ref_bonus: ["پاداش دعوت‌کننده (با اولین خرید دوست)", "price", int0, (v) => fa(v), "اعتبار"],
  ref_bonus_new: ["هدیهٔ اضافهٔ کاربر دعوت‌شده", "price", int0, (v) => fa(v), "اعتبار"],
  packages: ["بسته‌های Stars", "price", (v) => linesOf(v).map((l, i) => {
    const p = l.split(/\s+/), stars = int0(p[0]), credits = int0(p[1]);
    if (!stars || !credits) throw new Error("هر خط: «تعداد Stars  تعداد اعتبار  عنوان»");
    return { id: "p" + (i + 1) + "_" + stars, stars, credits, title: p.slice(2).join(" ").slice(0, 30) };
  }), (v) => (v || []).map((p) => fa(p.stars) + "⭐ → " + fa(p.credits) + " " + (p.title || "")).join("\n"), "هر خط یک بسته: «Stars  اعتبار  عنوان»، مثلاً\n50 1000 بستهٔ کوچک\n200 4500 بستهٔ متوسط"],
  models: ["مدل‌های قابل انتخاب", "models", (v, ctx) => linesOf(v).map((l) => {
    const p = l.split("|").map((x) => x.trim());
    if (p.length < 4 || !/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(p[0])) throw new Error("هر خط: «شناسه | عنوان | سرویس | نام مدل | ضریب»");
    const P = provOf(ctx);
    if (!P[p[2]]) throw new Error("سرویس یکی از: " + Object.keys(P).join("، "));
    const fb = p[5] ? p[5].split(/[\s,]+/).filter(Boolean) : undefined;
    return { id: p[0], title: p[1], provider: p[2], model: p[3], mult: p[4] ? num(p[4]) : 1, fb };
  }), (v) => (v || []).map((m) => m.id + " | " + m.title + " | " + m.provider + " | " + m.model + " | " + m.mult + (m.fb ? " | " + m.fb.join(",") : "")).join("\n"), "هر خط یک مدل: «شناسه | عنوان | سرویس | نام مدل | ضریب قیمت | مدل‌های جایگزین هنگام شلوغی (اختیاری)»\nسرویس: deepseek، openai، gemini، groq، openrouter یا شناسهٔ یک سرویس سفارشی\nجایگزین روی سرویس دیگر: «سرویس:مدل»، مثلاً groq:llama-3.3-70b-versatile\nمثلاً\neco | اقتصادی | deepseek | deepseek-flash | 1\npro | باکیفیت | gemini | gemini-3.5-flash | 2"],
  default_model: ["مدل پیش‌فرض", "models", (v) => String(v).trim(), (v) => v, "شناسهٔ یکی از مدل‌ها"],
  review_model: ["مدل بازبینی دور دوم ترجمه", "models", (v) => { const t = String(v).trim(); return t === "-" ? "" : t; }, (v) => v || "همان مدل ترجمه", "شناسهٔ یک مدل کاتالوگ؛ - = همان مدل ترجمه"],
  proofread_model: ["مدل بازبینی متن گفتار", "models", (v) => { const t = String(v).trim(); return t === "-" ? "" : t; }, (v) => v || "خودکار", "شناسهٔ یک مدل کاتالوگ؛ - = مدخل proofread کاتالوگ، وگرنه مدل ترجمه"],
  speakers_model: ["مدل برچسب گوینده", "models", (v) => { const t = String(v).trim(); return t === "-" ? "" : t; }, (v) => v || "همان مدل ترجمه", "شناسهٔ یک مدل کاتالوگ؛ - = همان مدل ترجمه"],
  tr_batch_size: ["خط در هر درخواست ترجمه", "models", (v) => { const n = int0(v); if (n < 5 || n > 200) throw new Error("بین ۵ و ۲۰۰."); return n; }, (v) => fa(v), "۵ تا ۲۰۰؛ مثلاً 40"],
  llm_temperature: ["دمای مدل (temperature)", "models", (v) => { const t = String(v).trim(); if (!t || t === "-") return ""; const n = num(t); if (n < 0 || n > 2) throw new Error("بین ۰ و ۲."); return Math.round(n * 100) / 100; }, (v) => (v === "" || v == null ? "پیش‌فرض پرامپت (۰٫۲)" : fa(v)), "۰ تا ۲؛ - = پیش‌فرض پرامپت"],
  llm_no_think: ["بدون فکر کردن مدل‌های استدلالی", "models", boolv, onOff, "روشن یا خاموش (روشن: سریع‌تر و ارزان‌تر)"],
  llm_retries: ["تلاش دوباره روی خطای گذرا", "models", (v) => { const n = int0(v); if (n > 5) throw new Error("حداکثر ۵."); return n; }, (v) => fa(v || 0), "۰ تا ۵ بار، بیش از تلاش‌های خودکار هر درخواست"],
  key_cooldown_min: ["برگشت کلید تمام‌شده (دقیقه)", "models", (v) => { const n = int0(v); if (n < 1 || n > 10080) throw new Error("بین ۱ و ۱۰۰۸۰ دقیقه."); return n; }, (v) => fa(v == null ? 60 : v), "کلیدی که سهمیه‌اش تمام شده پس از این مدت دوباره امتحان می‌شود؛ مثلاً 60"],
  model_prices: ["قیمت توکن مدل‌ها (برای آمار هزینه)", "models", (v) => linesOf(v).map((l) => { const p = l.split(/\s+/); return [p[0], num(p[1]), num(p[2])]; }), (v) => (v || []).map((x) => x.join(" ")).join("\n") || "(جدول پیش‌فرض)", "هر خط: «بخشی از نام مدل  دلار برای میلیون توکن ورودی  خروجی»، مثلاً\ndeepseek-flash 0.28 0.42"],
  batch_parallel: ["فایل هم‌زمان در یک فصل", "other", int0, (v) => fa(v), "مثلاً 2"],
  max_parallel: ["فایل هم‌زمان در کل ربات", "other", int0, (v) => fa(v), "مثلاً 4"],
  max_file_kb: ["بیشترین حجم فایل زیرنویس (KB)", "other", int0, (v) => fa(v), ""],
  max_lines: ["بیشترین خط یک فایل", "other", int0, (v) => fa(v), ""],
  user_jobs_day: ["کار در روز برای هر کاربر (۰ = نامحدود)", "other", int0, (v) => (v ? fa(v) : "نامحدود"), "پیش‌فرض همه؛ پلن یا تنظیم ویژهٔ کاربر عوضش می‌کند"],
  user_concurrent: ["کار هم‌زمان هر کاربر (۰ = نامحدود)", "other", int0, (v) => (v ? fa(v) : "نامحدود"), "کارهای در صف و در حال اجرای یک کاربر"],
  user_media_max_mb: ["بیشترین حجم ویدیو/صدای هر کاربر (MB، ۰ = حد سرور)", "other", int0, (v) => (v ? fa(v) : "حد سرور"), "حد سرور (MAX_DOWNLOAD_MB) همیشه هم بررسی می‌شود"],
  ban_support: ["کاربر مسدود به پشتیبانی پیام دهد", "other", boolv, onOff, "روشن: فقط شرایط و پشتیبانی (اعتراض)؛ خاموش: هیچ کاری"],
  ban_show_reason: ["دلیل مسدودی به کاربر نشان داده شود", "other", boolv, onOff, "روشن یا خاموش"],
  ticket_notify_admins: ["پیام تیکت‌ها برای ادمین‌ها در تلگرام", "other", boolv, onOff, "روشن یا خاموش؛ صندوق پنل همیشه دارد"],
  terms: ["متن «شرایط استفاده»", "other", (v) => String(v).slice(0, 3500), (v) => v, "متن کامل شرایط"],
  support: ["متن «پشتیبانی پرداخت»", "other", (v) => String(v).slice(0, 3500), (v) => v, "متن راهنمای پشتیبانی پرداخت"],
  welcome: ["متن خوش‌آمد منو", "other", (v) => (String(v).trim() === "-" ? "" : String(v).slice(0, 3500)), (v) => v || "(پیش‌فرض)", "متن تازه، یا - برای پیش‌فرض"],
  force_join: ["کانال‌های عضویت اجباری (لینک فایل)", "links", (v) => (String(v).trim() === "-" ? [] : String(v).split(/[\s,،]+/).filter(Boolean)), (v) => (v || []).join("، ") || "—", "@channel یا -100…، با فاصله؛ - برای خالی"],
  auto_delete: ["حذف خودکار فایل (ثانیه، ۰ = هرگز)", "links", int0, (v) => fa(v), "مثلاً 600"],
  protect: ["جلوگیری از فوروارد/ذخیره", "links", boolv, (v) => (v ? "روشن" : "خاموش"), "روشن یا خاموش"],
  link_ttl_days: ["مهلت لینک‌های تازه (روز، ۰ = همیشگی)", "links", int0, (v) => fa(v), ""],
  api_translate: ["ترجمه از راه API برنامه", "links", boolv, (v) => (v ? "روشن" : "خاموش"), "روشن یا خاموش"],
  /* phase 4B: the gates in front of the bot (gates.js) and the invite reward */
  maintenance: ["حالت تعمیر", "gates", boolv, onOff, "روشن: کاربران فقط پیام «حالت تعمیر» را می‌بینند و کارهای در صف منتظر می‌مانند؛ ادمین‌ها آزادند"],
  approval_mode: ["تأیید کاربر تازه توسط مدیر", "gates", boolv, onOff, "روشن: هر کاربر تازه تا تأیید یک ادمین منتظر می‌ماند"],
  approval_notify: ["پیام کاربر تازه برای ادمین‌ها", "gates", boolv, onOff, "روشن یا خاموش؛ دکمه‌های تأیید و رد در تلگرام (صفحهٔ «ورود کاربران» در پنل همیشه دارد)"],
  rules_enabled: ["پذیرش قوانین پیش از استفاده", "gates", boolv, onOff, "روشن یا خاموش"],
  rules_text: ["متن قوانین", "gates", (v) => (String(v).trim() === "-" ? "" : String(v).slice(0, 3500)), (v) => v || "(همان «شرایط استفاده»)", "متن کامل؛ خالی یا - = همان «شرایط استفاده»"],
  rules_version: ["نسخهٔ قوانین", "gates", (v) => { const n = int0(v); if (n < 1 || n > 1000000) throw new Error("عدد ۱ یا بیشتر."); return n; }, (v) => fa(v || 1), "یکی بیشتر کنید تا همه دوباره قوانین را بپذیرند"],
  join_channels: ["کانال‌های عضویت اجباری (کل ربات)", "gates", (v) => require("./gates").parseChannels(v), (v) => require("./gates").channelsText(v) || "—", "هر خط یک کانال: «@channel عنوان» یا «-100… https://t.me/+لینک‌دعوت عنوان»؛ - برای خالی. ربات باید ادمین کانال باشد"],
  join_cache_sec: ["اعتبار بررسی عضویت (ثانیه)", "gates", (v) => { const n = int0(v); if (n > 86400) throw new Error("حداکثر ۸۶۴۰۰."); return n; }, (v) => fa(v), "عضویتی که تأیید شد تا این مدت دوباره بررسی نمی‌شود؛ ۰ = هر بار"],
  ref_reward_toman: ["پاداش دعوت در کیف پول (تومان)", "gates", int0, (v) => (v ? fa(v) + " تومان" : "خاموش"), "وقتی دوست دعوت‌شده از همهٔ مرحله‌های ورود بگذرد، به کیف پول دعوت‌کننده؛ ۰ = خاموش"],
  ref_reward_max: ["سقف پاداش دعوت هر کاربر", "gates", int0, (v) => (v ? fa(v) + " دعوت" : "بی‌سقف"), "تعداد دعوت پاداش‌دار برای هر دعوت‌کننده؛ ۰ = بی‌سقف"],
  /* phase 4C: admins, panel login and the audit log */
  admin_default_role: ["نقش پیش‌فرض ادمین تازه", "admins", (v) => { const t = String(v).trim(); if (!/^[a-z][a-z0-9_-]{1,31}$/.test(t) || t === "owner") throw new Error("شناسهٔ یک نقش (نه owner)، مثلاً admin یا support."); return t; }, (v) => v, "شناسهٔ نقش برای ادمینی که با شناسه یا فهرست دستی اضافه می‌شود"],
  admin_invite_ttl_hours: ["مهلت لینک دعوت ادمین (ساعت)", "admins", (v) => { const n = int0(v); if (n < 1 || n > 720) throw new Error("بین ۱ و ۷۲۰."); return n; }, (v) => fa(v), "۱ تا ۷۲۰"],
  panel_code_ttl_min: ["مهلت کد ورود پنل (دقیقه)", "admins", (v) => { const n = int0(v); if (n < 2 || n > 60) throw new Error("بین ۲ و ۶۰."); return n; }, (v) => fa(v), "کد و لینکی که ربات برای ورود می‌فرستد؛ ۲ تا ۶۰"],
  panel_idle_hours: ["بستن نشست پنل پس از بی‌کاری (ساعت)", "admins", (v) => { const n = int0(v); if (n < 1 || n > 720) throw new Error("بین ۱ و ۷۲۰."); return n; }, (v) => fa(v), "۱ تا ۷۲۰"],
  panel_max_days: ["بیشترین عمر نشست پنل (روز)", "admins", (v) => { const n = int0(v); if (n < 1 || n > 90) throw new Error("بین ۱ و ۹۰."); return n; }, (v) => fa(v), "۱ تا ۹۰"],
  panel_require_2fa: ["تأیید دومرحله‌ای برای همهٔ ادمین‌ها اجباری", "admins", boolv, onOff, "روشن: تا تأیید دومرحله‌ای را روشن نکنند فقط صفحهٔ امنیت باز است"],
  panel_password_login: ["ورود با رمز حساب مالک", "admins", boolv, onOff, "خاموش: فقط ورود با کد تلگرام؛ لینک تازهٔ zbot admin-link دوباره روشنش می‌کند"],
  audit_retention_days: ["نگه‌داری گزارش تغییرات (روز)", "admins", (v) => { const n = int0(v); if (n && (n < 30 || n > 3650)) throw new Error("۰ یا بین ۳۰ و ۳۶۵۰."); return n; }, (v) => (v ? fa(v) + " روز" : "همیشه"), "۰ = همیشه؛ قدیمی‌ترها روزانه پاک می‌شوند (ثبت می‌شود)"],
  /* phase 5A: the Telegram Mini App (miniapp.js) */
  miniapp_enabled: ["مینی‌اپ تلگرام", "miniapp", boolv, onOff, "روشن یا خاموش؛ نشانی: PUBLIC_URL/app (باید https باشد)"],
  miniapp_menu_button: ["دکمهٔ منوی ربات = مینی‌اپ", "miniapp", boolv, onOff, "روشن: دکمهٔ کنار جای نوشتن در تلگرام مینی‌اپ را باز می‌کند (متنش: «متن‌ها › مینی‌اپ»)"],
  miniapp_auth_max_age: ["بیشترین عمر داده‌های ورود تلگرام (ثانیه)", "miniapp", (v) => { const n = int0(v); if (n < 60 || n > 7 * 86400) throw new Error("بین ۶۰ و ۶۰۴۸۰۰."); return n; }, (v) => fa(v), "initData قدیمی‌تر از این پذیرفته نمی‌شود"],
  miniapp_session_min: ["مدت نشست مینی‌اپ (دقیقه)", "miniapp", (v) => { const n = int0(v); if (n < 5 || n > 1440) throw new Error("بین ۵ و ۱۴۴۰."); return n; }, (v) => fa(v), "پس از آن برنامه خودکار دوباره وارد می‌شود"],
  miniapp_upload_mb: ["بیشترین حجم آپلود در مینی‌اپ (MB)", "miniapp", (v) => { const n = int0(v); if (n < 1 || n > 2000) throw new Error("بین ۱ و ۲۰۰۰."); return n; }, (v) => fa(v) + " MB", "فایل بزرگ‌تر از راه ربات فرستاده شود (پیامش در «متن‌ها › مینی‌اپ»)"],
  miniapp_brand_name: ["نام برنامه در مینی‌اپ", "miniapp", (v) => (String(v).trim() === "-" ? "" : String(v).trim().slice(0, 40)), (v) => v || "(نام ربات)", "خالی یا - = نام ربات"],
  miniapp_brand_logo: ["نشانی لوگو", "miniapp", (v) => { const t = String(v).trim(); if (!t || t === "-") return ""; if (!/^https:\/\/[^\s"'<>]{4,400}$/.test(t)) throw new Error("نشانی https:// یک تصویر."); return t; }, (v) => v || "—", "https://… (خالی = بدون لوگو)"],
  miniapp_accent: ["رنگ اصلی مینی‌اپ", "miniapp", (v) => { const t = String(v).trim(); if (!t || t === "-") return ""; if (!/^#[0-9a-fA-F]{6}$/.test(t)) throw new Error("رنگ به شکل #2563eb"); return t.toLowerCase(); }, (v) => v || "(رنگ دکمهٔ تلگرام)", "#rrggbb؛ خالی = رنگ تم تلگرام"],
  broadcast_rate: ["سرعت پیام همگانی (پیام در ثانیه)", "other", (v) => { const n = int0(v); if (n < 1 || n > 25) throw new Error("بین ۱ و ۲۵ (محدودیت تلگرام حدود ۳۰ پیام در ثانیه است)."); return n; }, (v) => fa(v), "۱ تا ۲۵"],
  bc_retries: ["تلاش دوبارهٔ پیام همگانی ناموفق", "other", (v) => { const n = int0(v); if (n > 10) throw new Error("حداکثر ۱۰."); return n; }, (v) => fa(v), "بار؛ کاربری که ربات را بسته دوباره امتحان نمی‌شود"],
  bc_require_test: ["پیام همگانی فقط پس از ارسال آزمایشی", "other", boolv, onOff, "روشن: پیش از شروع یا زمان‌بندی، یک بار برای ادمین‌ها فرستاده شود"],
  stt_enabled: ["ویدیو و صدا به زیرنویس", "stt", boolv, (v) => (v !== false ? "روشن" : "خاموش"), "روشن یا خاموش"],
  stt_chain: ["موتورهای گفتار به متن (به ترتیب)", "stt", (v, ctx) => S.parseChain(v, provOf(ctx)), S.showChain,
    "هر خط یک موتور: «سرویس | مدل». خط اول اصلی است و بقیه به ترتیب جایگزین (اگر کلید نداشته باشد یا خطا بدهد).\nسرویس: groq، openai، custom (همان سرویس سفارشی ترجمه)، sttcustom (سرویس سفارشی فقط برای گفتار)، local (whisper.cpp روی همین سرور)\nبهترین کیفیت (پیش‌فرض):\ngroq | whisper-large-v3\nopenai | whisper-1\nگزینه‌های دیگر: openai | gpt-4o-transcribe (متن خیلی خوب ولی بدون زمان کلمه‌ها؛ زمان‌بندی ضعیف‌تر)، groq | whisper-large-v3-turbo (سریع‌تر، کمی ضعیف‌تر)، local | large-v3 (روی CPU کند است)\n⚠️ مدل‌های محلی tiny، base و small کیفیت پایینی دارند."],
  stt_lang: ["زبان گفتار پیش‌فرض", "stt", (v) => { const t = String(v).trim().toLowerCase(); if (t === "auto" || t === "خودکار") return "auto"; if (!/^[a-z]{2,3}$/.test(t)) throw new Error("auto یا کد دوحرفی زبان (مثلاً en) بفرستید."); return t; }, (v) => (v === "auto" || !v ? "تشخیص خودکار" : v), "auto یا کد زبان مثل en؛ کاربر روی هر فایل عوضش می‌کند"],
  stt_words: ["زمان‌بندی کلمه‌به‌کلمه", "stt", boolv, (v) => (v !== false ? "روشن (بهترین زمان‌بندی)" : "خاموش"), "روشن یا خاموش"],
  stt_vad: ["حذف سکوت پیش از ارسال", "stt", boolv, (v) => (v !== false ? "روشن" : "خاموش"), "روشن یا خاموش (روشن: متن خیالی در سکوت کمتر و هزینهٔ کمتر)"],
  stt_proofread: ["بازبینی متن گفتار با مدل زبانی پیش از ترجمه", "stt", (v) => { const t = String(v).trim(); if (/^(auto|خودکار)$/i.test(t)) return "auto"; return boolv(t); }, (v) => (v === true ? "روشن" : v === false ? "خاموش" : "خودکار (روشن وقتی مدل ترجمه آماده است)"), "خودکار، روشن یا خاموش — غلط‌های شنیداری و نشانه‌گذاری را بدون تغییر زمان‌بندی درست می‌کند"],
  stt_price_min: ["اعتبار هر دقیقه: فقط زیرنویس زبان اصلی", "stt", (v) => { const n = num(v); if (n < 0) throw new Error("عدد منفی نمی‌شود."); return n; }, (v) => fa(v), "مثلاً 5"],
  stt_tr_price_min: ["اعتبار هر دقیقه: گفتار به متن + ترجمهٔ فارسی", "stt", (v) => { const n = num(v); if (n < 0) throw new Error("عدد منفی نمی‌شود."); return n; }, (v) => fa(v), "مثلاً 15 (ضربدر ضریب مدل ترجمه)"],
  stt_max_min: ["بیشترین مدت فایل (دقیقه)", "stt", int0, (v) => fa(v), "مثلاً 240"],
  stt_parallel: ["فایل هم‌زمان در گفتار به متن", "stt", int0, (v) => fa(v), "مثلاً 1 (برای whisper.cpp محلی ۱ بماند)"],
  stt_queue_max: ["بیشترین کار در صف گفتار به متن", "stt", int0, (v) => fa(v), "مثلاً 10"],
  stt_chunk_sec: ["طول هر تکهٔ صدا (ثانیه)", "stt", (v) => { const n = int0(v); if (n < 60 || n > 720) throw new Error("بین ۶۰ و ۷۲۰."); return n; }, (v) => fa(v), "۶۰ تا ۷۲۰؛ ۶۰۰ = زیر حد ۲۵ مگابایت API"],
  stt_local_threads: ["رشته‌های whisper.cpp (۰ = همهٔ هسته‌ها)", "stt", int0, (v) => fa(v), ""],
  /* phase 3: plans, card-to-card, wallet — every value here is the admin's choice; DEFAULTS (config.js) are only a start */
  plan_mode: ["چه کسی هزینهٔ کار را می‌دهد", "pay", choice({ plan_first: "اول پلن، بعد اعتبار", plan_only: "فقط با پلن", credits_only: "فقط اعتبار (پلن‌ها برای کار استفاده نشوند)" }), (v) => PLAN_MODE[v] || v, "plan_first، plan_only یا credits_only"],
  plan_fallback_credits: ["اگر پلن کافی نبود، از اعتبار کم شود", "pay", boolv, onOff, "روشن یا خاموش — وقتی سهمیهٔ پلن تمام شده یا قابلیتی در پلن نیست"],
  plan_renew: ["خرید دوبارهٔ همان پلن", "pay", choice({ parallel: "از همین حالا (موازی)", stack: "پس از پایان اشتراک فعلی" }), (v) => (v === "stack" ? "پس از پایان اشتراک فعلی" : "از همین حالا (موازی)"), "parallel یا stack"],
  pay_card_enabled: ["پرداخت کارت به کارت", "pay", boolv, onOff, "روشن یا خاموش"],
  pay_wallet_enabled: ["پرداخت از کیف پول", "pay", boolv, onOff, "روشن یا خاموش"],
  pay_stars_enabled: ["پرداخت با Telegram Stars", "pay", boolv, onOff, "روشن یا خاموش (بسته‌های اعتبار و پلن‌هایی که قیمت Stars دارند)"],
  card_rotation: ["چرخش بین کارت‌ها", "pay", choice({ rr: "نوبتی", least: "کم‌مصرف‌ترین", random: "تصادفی", weighted: "تصادفی وزنی", priority: "اولویت" }), (v) => ROT_FA[v] || v, "rr (نوبتی)، least (کم‌مصرف‌ترین امروز)، random، weighted (به وزن هر کارت) یا priority (اولین کارت مجاز)"],
  pay_offset_min: ["کمترین اختلاف مبلغ یکتا", "pay", int0, (v) => fa(v), "تومان؛ مبلغ هر سفارش = قیمت ± یک عدد تصادفی در این بازه"],
  pay_offset_max: ["بیشترین اختلاف مبلغ یکتا", "pay", (v) => { const n = int0(v); if (n < 1) throw new Error("دست‌کم ۱ تا مبلغ هر سفارش یکتا باشد."); if (n > 1000000) throw new Error("حداکثر ۱٬۰۰۰٬۰۰۰ تومان."); return n; }, (v) => fa(v), "تومان؛ هر چه بزرگ‌تر، سفارش باز هم‌زمان بیشتری روی یک کارت جا می‌شود"],
  pay_offset_mode: ["جهت اختلاف مبلغ", "pay", choice({ add: "بیشتر از قیمت (اضافه به کیف پول)", sub: "کمتر از قیمت" }), (v) => (v === "sub" ? "کمتر از قیمت" : "بیشتر از قیمت (اضافه به کیف پول کاربر)"), "add یا sub"],
  pay_expire_min: ["مهلت پرداخت هر سفارش", "pay", (v) => { const n = int0(v); if (n < 1 || n > 10080) throw new Error("بین ۱ و ۱۰۰۸۰ دقیقه."); return n; }, (v) => fa(v), "دقیقه"],
  pay_max_open: ["سفارش باز هم‌زمان هر کاربر", "pay", int0, (v) => fa(v), "۰ = بی‌سقف"],
  pay_max_photos: ["بیشترین عکس رسید هر سفارش", "pay", (v) => { const n = int0(v); if (n < 1 || n > 10) throw new Error("بین ۱ و ۱۰."); return n; }, (v) => fa(v), "۱ تا ۱۰"],
  pay_max_text: ["بیشترین طول متن پیامک رسید", "pay", (v) => { const n = int0(v); if (n < 50 || n > 4000) throw new Error("بین ۵۰ و ۴۰۰۰."); return n; }, (v) => fa(v), "نویسه"],
  pay_reject_reasons: ["دلیل‌های آمادهٔ رد رسید", "pay", (v) => linesOf(v).map((l) => l.slice(0, 200)).slice(0, 20), (v) => (v || []).join("\n"), "هر خط یک دلیل؛ ادمین هنگام رد یکی را انتخاب می‌کند یا دلیل دیگری می‌نویسد"],
  dup_receipt_action: ["رسید تکراری", "pay", choice({ flag: "فقط برچسب برای ادمین", block: "نپذیرفتن" }), (v) => (v === "block" ? "نپذیرفتن" : "فقط برچسب برای ادمین"), "flag یا block (تأیید همیشه دستی است)"],
  risk_weights: ["وزن برچسب‌های ریسک", "pay", (v) => { const o = {}; linesOf(v).forEach((l) => { const p = l.split(/[\s:=]+/); if (p.length < 2 || !/^[a-z_]+$/.test(p[0])) throw new Error("هر خط: «برچسب وزن»، مثلاً dup_photo 100"); o[p[0]] = int0(p[1]); }); return o; }, (v) => Object.entries(v || {}).map(([k, n]) => k + " " + n).join("\n"), "هر خط «برچسب وزن»: dup_photo، dup_text، dup_tracking، amount_mismatch، new_user، rejects، fast، text_only، many_orders"],
  risk_medium: ["امتیاز ریسک متوسط از", "pay", int0, (v) => fa(v), ""],
  risk_high: ["امتیاز ریسک بالا از", "pay", int0, (v) => fa(v), ""],
  risk_new_user_hours: ["«حساب تازه» تا چند ساعت", "pay", int0, (v) => fa(v), "ساعت؛ ۰ = خاموش"],
  risk_reject_count: ["برچسب «رد شدن‌های قبلی» از", "pay", int0, (v) => fa(v), "تعداد سفارش ردشده؛ ۰ = خاموش"],
  risk_fast_sec: ["«رسید خیلی زود» زیر", "pay", int0, (v) => fa(v), "ثانیه پس از ثبت سفارش؛ ۰ = خاموش"],
  risk_many_orders: ["«سفارش‌های زیاد امروز» از", "pay", int0, (v) => fa(v), "تعداد؛ ۰ = خاموش"],
  wallet_partial: ["پرداخت بخشی از پلن با کیف پول", "pay", boolv, onOff, "روشن: موجودی کیف پول از مبلغ کارت کم می‌شود"],
  wallet_negative_reversal: ["برگشت رسید می‌تواند کیف پول را منفی کند", "pay", boolv, onOff, "روشن یا خاموش"],
  reverse_revoke_plan: ["با برگشت رسید، پلن هم لغو شود", "pay", boolv, onOff, "روشن یا خاموش"],
  gift_enabled: ["کد هدیه", "pay", boolv, onOff, "روشن یا خاموش"],
  discount_enabled: ["کد تخفیف", "pay", boolv, onOff, "روشن یا خاموش"],
  /* phase 2: the app's options in the bot (features.js); the per-option table is also at /admin/features */
  features: ["قابلیت‌ها: روشن، دسترسی، قیمت، سقف", "feat", (v) => {
    const { FEATS, ACCESS, PER } = require("./features"), o = {};
    linesOf(v).forEach((l) => {
      const p = l.split(/\s+/);
      if (!FEATS[p[0]]) throw new Error("قابلیت «" + p[0] + "» نیست. یکی از: " + Object.keys(FEATS).join("، "));
      if (p[2] && !ACCESS[p[2]]) throw new Error("دسترسی یکی از: " + Object.keys(ACCESS).join("، "));
      if (p[4] && !PER[p[4]]) throw new Error("واحد قیمت یکی از: " + Object.keys(PER).join("، "));
      o[p[0]] = { on: boolv(p[1] || "on"), access: p[2] || "all", price: p[3] != null ? int0(p[3]) : 0, per: p[4] || FEATS[p[0]].def.per, cap: p[5] != null ? int0(p[5]) : FEATS[p[0]].def.cap };
    });
    return o;
  }, (v) => { const { FEATS } = require("./features"); return Object.keys(FEATS).map((k) => { const c = Object.assign({}, FEATS[k].def, (v || {})[k] || {}); return k + " " + (c.on ? "on" : "off") + " " + c.access + " " + c.price + " " + c.per + " " + c.cap; }).join("\n"); },
  "هر خط یک قابلیت: «شناسه روشن/خاموش دسترسی قیمت واحد سقف»؛ دسترسی: all (همه)، plan (مشترکان پلنی که آن را دارد)، admin؛ واحد: job، min، line، pct (درصد هزینهٔ ترجمه)\nمثلاً\nburn_in on all 3 min 60\nmulti_lang on plan 100 pct 3"],
  target_langs: ["زبان‌های مقصد", "feat", (v) => linesOf(v).map((l) => {
    const p = l.split("|").map((x) => x.trim());
    if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i.test(p[0] || "") || !p[1]) throw new Error("هر خط: «کد | نام برای کاربر | نام انگلیسی برای مدل | rtl»");
    return { code: p[0].toLowerCase(), name: p[1].slice(0, 30), en: (p[2] || p[0]).slice(0, 60), rtl: /^(rtl|1|yes|بله)$/i.test(p[3] || "") };
  }), (v) => (v || []).map((x) => x.code + " | " + x.name + " | " + x.en + (x.rtl ? " | rtl" : "")).join("\n"), "هر خط: «کد | نام برای کاربر | نام انگلیسی برای مدل | rtl (راست‌به‌چپ)»؛ مثلاً\nfa | فارسی | Persian (Farsi) | rtl\nen | انگلیسی | English"],
  line_profiles: ["پروفایل‌های قواعد خط", "feat", (v) => linesOf(v).map((l) => {
    const p = l.split("|").map((x) => x.trim()), n = (x, a, b, name) => { const k = num(x); if (!(k >= a && k <= b)) throw new Error(name + " بین " + a + " و " + b + "."); return k; };
    if (!/^[a-z0-9_-]{1,16}$/i.test(p[0] || "") || !p[1]) throw new Error("هر خط: «شناسه | عنوان | نویسه در خط | تعداد خط | CPS | کمترین مدت | بیشترین مدت»");
    return { id: p[0], title: p[1].slice(0, 30), cpl: n(p[2] || 42, 10, 80, "نویسه در خط"), lines: n(p[3] || 2, 1, 4, "تعداد خط"), cps: n(p[4] || 17, 5, 40, "CPS"), minDur: n(p[5] || 0.8, 0.1, 5, "کمترین مدت"), maxDur: n(p[6] || 7, 1, 20, "بیشترین مدت") };
  }), (v) => (v || []).map((x) => [x.id, x.title, x.cpl, x.lines, x.cps, x.minDur, x.maxDur].join(" | ")).join("\n"), "هر خط: «شناسه | عنوان | نویسه در خط | تعداد خط | CPS | کمترین مدت | بیشترین مدت (ثانیه)»؛ اولی پیش‌فرض است"],
  out_formats: ["قالب‌های خروجی", "feat", (v) => { const f = String(v).toLowerCase().split(/[\s,،]+/).filter(Boolean); for (const x of f) if (!["srt", "vtt", "ass", "txt"].includes(x)) throw new Error("قالب یکی از srt، vtt، ass، txt."); return ["srt"].concat(f.filter((x) => x !== "srt")); }, (v) => (v || []).join(", "), "srt، vtt، ass، txt با ویرگول (SRT همیشه هست)"],
  stt_chat_model: ["مدل چت صوتی برای گفتار به متن", "feat", (v) => { const t = String(v).trim(); return t === "-" ? "" : t; }, (v) => v || "—", "شناسهٔ یک مدل کاتالوگ که صدا می‌شنود (مثلاً یک مدل Gemini)؛ - برای خاموش"],
  stt_chat_chunk_sec: ["طول هر تکهٔ صدا در حالت چت صوتی (ثانیه)", "feat", (v) => { const n = int0(v); if (n < 15 || n > 600) throw new Error("بین ۱۵ و ۶۰۰."); return n; }, (v) => fa(v), "۱۵ تا ۶۰۰؛ تکهٔ کوتاه‌تر زمان‌بندی بهتری دارد"],
  spk_format: ["نمایش برچسب گوینده در فایل", "feat", choice({ label: "«A: …» جلوی هر خط", dash: "«- …» وقتی گوینده عوض می‌شود" }), (v) => (v === "dash" ? "خط تیره هنگام تغییر گوینده" : "برچسب جلوی هر خط"), "label یا dash"],
  burn_font: ["قلم زیرنویس سوخته", "feat", (v) => String(v).trim().slice(0, 60) || "Noto Sans Arabic", (v) => v, "نام قلم (fontconfig)، مثلاً Noto Sans Arabic یا Vazirmatn"],
  burn_font_size: ["اندازهٔ قلم زیرنویس سوخته (درصد ارتفاع ویدیو)", "feat", (v) => { const n = num(v); if (n < 2 || n > 15) throw new Error("بین ۲ و ۱۵."); return n; }, (v) => fa(v), "مثلاً 5"],
  burn_outline: ["ضخامت دورخط زیرنویس سوخته", "feat", (v) => { const n = int0(v); if (n > 10) throw new Error("حداکثر ۱۰."); return n; }, (v) => fa(v), "۰ تا ۱۰"],
  burn_margin: ["فاصله از پایین (درصد ارتفاع)", "feat", (v) => { const n = num(v); if (n < 0 || n > 30) throw new Error("بین ۰ و ۳۰."); return n; }, (v) => fa(v), "مثلاً 4"],
  burn_max_height: ["بیشترین ارتفاع ویدیوی خروجی (پیکسل)", "feat", (v) => { const n = int0(v); if (n && (n < 144 || n > 2160)) throw new Error("۰ یا بین ۱۴۴ و ۲۱۶۰."); return n; }, (v) => fa(v), "مثلاً 720؛ ۰ = همان اندازهٔ اصلی"],
  burn_crf: ["کیفیت x264 (CRF)", "feat", (v) => { const n = int0(v); if (n < 14 || n > 40) throw new Error("بین ۱۴ و ۴۰."); return n; }, (v) => fa(v), "کمتر = بهتر و حجیم‌تر؛ مثلاً 23"],
  burn_preset: ["سرعت x264", "feat", choice({ ultrafast: "ultrafast", superfast: "superfast", veryfast: "veryfast", faster: "faster", fast: "fast", medium: "medium" }), (v) => v, "ultrafast، superfast، veryfast، faster، fast یا medium"],
  job_resume: ["ادامهٔ کارهای قطع‌شده پس از ری‌استارت", "feat", boolv, onOff, "روشن: کار دوباره اجرا می‌شود (بدون هزینهٔ دوباره)؛ خاموش: ناموفق و برگشت اعتبار"],
  job_resume_max: ["بیشترین دفعهٔ ادامهٔ یک کار", "feat", (v) => { const n = int0(v); if (n > 10) throw new Error("حداکثر ۱۰."); return n; }, (v) => fa(v), "بعد از این تعداد، کار ناموفق می‌شود و اعتبارش برمی‌گردد"],
  job_log_keep_days: ["نگه‌داری گزارش و ورودی کارها (روز)", "feat", (v) => { const n = int0(v); if (n < 1 || n > 3650) throw new Error("بین ۱ و ۳۶۵۰."); return n; }, (v) => fa(v), "گزارش کار و فایل ورودی کارهای تمام‌شده پس از این مدت پاک می‌شود (برای «اجرای دوباره» لازم است)"]
};
const GROUPS = { gates: "🚪 ورود کاربران: تعمیر، تأیید، قوانین، عضویت، دعوت", price: "💰 قیمت‌ها و بسته‌ها", models: "🤖 مدل‌ها و کلیدها", stt: "🎙 گفتار به متن", feat: "🧩 قابلیت‌ها و صف کارها", pay: "💳 پرداخت، پلن و کیف پول", links: "📥 لینک فایل و API", other: "⚙️ تنظیمات دیگر", admins: "👮 ادمین‌ها، ورود پنل و گزارش تغییرات", miniapp: "📱 مینی‌اپ تلگرام" };

function nowS() { return Math.floor(Date.now() / 1000); }

/* phase 4C: the permission (admins.js) every Telegram admin action needs — commands, the a:… buttons and the answers a
   menu waits for. Deny by default: an action not listed here is refused (tests/bot-admins.test.js checks every one). */
const { GROUP_PERM } = require("./web/perms");
const CMD_PERMS = { "/panel": "any", "/stats": "reports.view", "/revoke": "settings.edit", "/unrevoke": "settings.edit", "/reply": "tickets.reply", "/refund": "wallet.adjust",
  "/credit": "wallet.adjust", "/ban": "users.block", "/unban": "users.block", "/tickets": "tickets.reply", "/user": "users.view" };
const CB_PERMS = { main: "any", stats: "reports.view", k: "keys.edit", dl: "models.manage", rm: "models.manage", pay: "reports.view", rf: "wallet.adjust", rfid: "wallet.adjust", rfok: "wallet.adjust",
  users: "users.view", uinfo: "users.view", ui: "users.view", un: "users.view", cr: "wallet.adjust", ban: "users.block", ub: "users.block", bb: "users.block", rp: "tickets.reply",
  tl: "tickets.reply", tv: "tickets.reply", tr: "tickets.reply", tc: "tickets.reply", rvk: "settings.edit", urv: "settings.edit", lnk: "settings.edit", bc: "broadcast.send", bcgo: "broadcast.send",
  mt: "settings.edit", keys: "server.manage", nk: "server.manage", kr: "server.manage" };
const STATE_PERMS = { adm_treply: "tickets.reply", adm_reply: "tickets.reply", adm_banwhy: "users.block", adm_ban: "users.block", adm_key: "keys.edit", adm_reject: "receipts.review",
  adm_credit: "wallet.adjust", adm_user: "users.view", adm_refund: "wallet.adjust", adm_bc: "broadcast.send", adm_bc_ok: "broadcast.send", adm_newkey: "server.manage", adm_revoke: "settings.edit" };
/* a group page / a setting: the permission of its settings group (the same map as the panel's /admin/settings/<g>) */
function cbPerm(act, a1) {
  if (act === "g") return GROUP_PERM[a1] || null;
  if (act === "e") return EDIT[a1] ? GROUP_PERM[EDIT[a1][1]] || null : null;
  return CB_PERMS[act] || null;
}
function statePerm(st) { return st.kind === "adm_set" ? (EDIT[st.key] ? GROUP_PERM[EDIT[st.key][1]] || null : null) : STATE_PERMS[st.kind] || null; }
/* HH:MM on the panel's clock (PANEL_TZ, default Asia/Tehran) */
function hhmm(ms) { try { return new Date(ms).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: process.env.PANEL_TZ || "Asia/Tehran" }); } catch { return new Date(ms).toISOString().slice(11, 16); } }


class Admin {
  constructor(app) { this.app = app; this.bcRunning = false; }
  /* what EDIT parsers check names against: every provider of the pool */
  ctx() { const o = {}; const pool = this.app.settings.pool; if (pool) pool.ids().forEach((id) => { o[id] = 1; }); else Object.assign(o, provOf(null)); return { providers: o }; }
  get s() { return this.app.store; }
  get st() { return this.app.settings; }
  send(...a) { return this.app.send(...a); }

  /* → true when the message was an admin command or an answer the panel was waiting for */
  /* may this admin use it? a refusal answers with the «adm.denied» text */
  may(uid, perm) { return !!perm && (perm === "any" || this.app.can(uid, perm)); }
  deniedText(perm) { return this.app.t("adm.denied", { perm: perm && perm !== "any" ? this.app.t("adm.perm." + perm) : "—" }); }
  async onMessage(m, cmd, arg) {
    const uid = m.from.id, app = this.app;
    if (cmd && CMD_PERMS[cmd] && !this.may(uid, CMD_PERMS[cmd])) { await this.send(uid, this.deniedText(CMD_PERMS[cmd])); return true; }
    { const st0 = app.state.get(uid); if (!cmd && st0 && String(st0.kind).startsWith("adm_") && !this.may(uid, statePerm(st0))) { app.state.delete(uid); await this.send(uid, this.deniedText(statePerm(st0))); return true; } }
    if (cmd === "/panel") { await this.main(uid); return true; }
    if (cmd === "/stats") { await this.send(uid, this.statsText() + "\n\n" + app.uploader.statsText()); return true; }
    if (cmd === "/revoke" || cmd === "/unrevoke") {
      const code = links.codeFromText(arg);
      if (!code || !links.parseCode(app.cfg.linkSecret, code, 0)) { await this.send(uid, "لینک یا کد معتبر نیست. از «🛠 مدیریت › 📥 لینک‌های فایل» دکمهٔ باطل یا فعال کردن را بزنید.", { reply_markup: { inline_keyboard: [[{ text: "📥 لینک‌های فایل", callback_data: "a:lnk" }]] } }); return true; }
      app.uploader.setRevoked(code, cmd === "/revoke", uid);
      { await this.send(uid, cmd === "/revoke" ? "این لینک باطل شد." : "این لینک دوباره فعال شد."); return true; }
    }
    if (cmd === "/reply") {
      const mm = /^(\d+)\s+([\s\S]+)$/.exec(arg);
      if (!mm) { await this.send(uid, "برای پاسخ، زیر پیام پشتیبانی «💬 پاسخ» یا در «👤 کاربران › 🔎 اطلاعات کاربر» دکمهٔ «💬 پیام» را بزنید.", { reply_markup: { inline_keyboard: [[{ text: "👤 کاربران", callback_data: "a:users" }]] } }); return true; }
      await this.replyUser(uid, Number(mm[1]), { text: mm[2] });
      { await this.send(uid, "فرستاده شد."); return true; }
    }
    if (cmd === "/refund") { await this.refund(uid, arg.trim()); return true; }
    if (cmd === "/credit") { await this.credit(uid, arg); return true; }
    if (cmd === "/ban" || cmd === "/unban") { await this.ban(uid, arg, cmd === "/ban"); return true; }
    if (cmd === "/tickets") { await this.ticketList(uid); return true; }
    if (cmd === "/user") { await this.userInfo(uid, arg); return true; }
    const st = app.state.get(uid);
    if (!st || !String(st.kind).startsWith("adm_")) return false;
    const text = String(m.text || "").trim();
    try {
      if (st.kind === "adm_treply" || (st.kind === "adm_reply" && fileOf(m))) {
        const f = fileOf(m), body = { text: text || String(m.caption || "").trim(), fileId: f ? f.file_id : null, kind: f ? f.kind : null };
        if (!body.text && !f) throw new Error("متن پاسخ را بنویسید یا عکس یا فایل بفرستید.");
        app.state.delete(uid);
        const tk = st.kind === "adm_treply" ? st.id : null;
        if (tk) await app.tickets.reply(tk, body, fromTg(uid), uid); else await this.replyUser(uid, st.to, body);
        await this.send(uid, "✅ پاسخ فرستاده شد" + (tk ? " (تیکت #" + tk + ")" : "") + ".", { reply_markup: { inline_keyboard: [[{ text: "🎫 تیکت‌ها", callback_data: "a:tl" }, { text: "↩️ پنل", callback_data: "a:main" }]] } });
        return true;
      }
      if (st.kind === "adm_banwhy") {
        if (!text) throw new Error("دلیل را بنویسید.");
        app.state.delete(uid);
        const u = app.users.ban(st.to, true, text, fromTg(uid));
        await this.send(uid, "⛔ مسدود شد: " + (u.username ? "@" + u.username : u.id) + "\nدلیل: " + text, { reply_markup: { inline_keyboard: [[{ text: "رفع مسدودیت", callback_data: "a:ub:" + u.id }]] } });
        return true;
      }
      if (st.kind === "adm_set") {
        const E = EDIT[st.key], v = E[2](text, this.ctx());
        if (st.key === "default_model" && !app.engine.models().some((x) => x.id === v)) throw new Error("چنین مدلی در فهرست نیست.");
        this.st.set(st.key, v, fromTg(uid));
        app.state.delete(uid);
        await this.send(uid, "✅ «" + E[0] + "» ذخیره شد:\n" + E[3](v));
        { await this.group(uid, E[1]); return true; }
      }
      if (st.kind === "adm_key") {
        const P = this.st.get("providers") || {};
        if (st.provider === "sttcustom") {
          if (text === "-") this.st.set("stt_custom", {}, fromTg(uid));
          else { const p = text.split(/\s+/); if (!/^https?:\/\//.test(p[0])) throw new Error("«BASE_URL کلید» بفرستید (کلید برای سرور بی‌کلید اختیاری است)."); this.st.set("stt_custom", { base: p[0].replace(/\/+$/, ""), key: p.slice(1).join(",") }, fromTg(uid)); }
          app.state.delete(uid);
          try { await app.tg.call("deleteMessage", { chat_id: uid, message_id: m.message_id }); } catch { /* keep going */ }
          await this.send(uid, "✅ سرویس سفارشی گفتار ذخیره شد (پیام حاوی کلید پاک شد).");
          await this.group(uid, "stt"); return true;
        }
        if (text === "-") delete P[st.provider];
        else if (st.provider === "custom") { const p = text.split(/\s+/); if (!/^https?:\/\//.test(p[0]) || !p[1]) throw new Error("«BASE_URL کلید» بفرستید."); P.custom = { base: p[0].replace(/\/+$/, ""), key: p.slice(1).join(",") }; }
        else P[st.provider] = Object.assign({}, P[st.provider], { key: text.replace(/\s+/g, ",") });
        this.st.set("providers", P, fromTg(uid));
        app.state.delete(uid);
        try { await app.tg.call("deleteMessage", { chat_id: uid, message_id: m.message_id }); } catch { /* keep going */ }
        await this.send(uid, "✅ کلید «" + st.provider + "» ذخیره شد (پیام حاوی کلید پاک شد).");
        { await this.group(uid, "models"); return true; }
      }
      if (st.kind === "adm_reject") { await app.paybot.onRejectText(uid, st, text); return true; }
      if (st.kind === "adm_credit") { app.state.delete(uid); await this.credit(uid, text); return true; }
      if (st.kind === "adm_ban") { app.state.delete(uid); await this.ban(uid, text, true); return true; }
      if (st.kind === "adm_user") { app.state.delete(uid); await this.userInfo(uid, text); return true; }
      if (st.kind === "adm_refund") { if (!text) throw new Error("شناسهٔ پرداخت را بفرستید."); app.state.delete(uid); await this.refund(uid, text); return true; }
      if (st.kind === "adm_bc") {
        app.state.delete(uid);
        const n = app.broadcasts.audience({});
        app.state.set(uid, { kind: "adm_bc_ok", from: m.chat.id, mid: m.message_id });
        await this.send(uid, "این پیام برای " + fa(n) + " کاربر فرستاده شود؟", { reply_markup: { inline_keyboard: [[{ text: "✅ ارسال", callback_data: "a:bcgo" }, { text: "✖️ لغو", callback_data: "a:main" }]] } });
        return true;
      }
      if (st.kind === "adm_newkey") { app.state.delete(uid); await this.newKey(uid, text === "-" ? "" : text); return true; }
      if (st.kind === "adm_reply") {
        if (!text) throw new Error("متن پاسخ را بنویسید.");
        app.state.delete(uid);
        await this.replyUser(uid, st.to, { text });
        await this.send(uid, "✅ پاسخ برای " + st.to + " فرستاده شد.", { reply_markup: { inline_keyboard: [[{ text: "↩️ پنل", callback_data: "a:main" }]] } });
        return true;
      }
      if (st.kind === "adm_revoke") {
        const code = links.codeFromText(text);
        if (!code || !links.parseCode(app.cfg.linkSecret, code, 0)) throw new Error("لینک یا کد معتبر نیست.");
        app.state.delete(uid);
        app.uploader.setRevoked(code, st.on, uid);
        await this.send(uid, st.on ? "⛔ این لینک باطل شد." : "✅ این لینک دوباره فعال شد.", { reply_markup: { inline_keyboard: [[{ text: "↩️ لینک‌های فایل", callback_data: "a:lnk" }]] } });
        return true;
      }
    } catch (e) {
      await this.send(uid, "⚠️ " + (e.message || e) + "\nدوباره بفرستید.", { reply_markup: { inline_keyboard: [[{ text: "✖️ انصراف", callback_data: "a:main" }]] } });
      return true;
    }
    return false;
  }

  async onCallback(q, ans) {
    const uid = q.from.id, msg = q.message, d = q.data.slice(2), [act, a1] = d.split(":");
    const app = this.app;
    const edit = (text, kb) => app.edit(msg.chat.id, msg.message_id, text, Object.assign({ disable_web_page_preview: true }, kb ? { reply_markup: { inline_keyboard: kb } } : {}));
    const need = cbPerm(act, a1);
    if (!this.may(uid, need)) return ans(this.deniedText(need).slice(0, 190), true);
    await ans();
    if (act === "main") { app.state.delete(uid); return this.main(uid, msg); }
    if (act === "stats") return edit(this.statsText(), [[{ text: "↩️ پنل", callback_data: "a:main" }]]);
    if (act === "g") return this.group(uid, a1, msg);
    if (act === "e" && EDIT[a1]) {
      const E = EDIT[a1];
      app.state.set(uid, { kind: "adm_set", key: a1 });
      return this.send(uid, "✏️ " + E[0] + "\nمقدار فعلی:\n" + (E[3](this.st.get(a1)) || "—") + "\n\nمقدار تازه را بفرستید" + (E[4] ? " (" + E[4] + ")" : "") + ".", { reply_markup: this.cancelKb() });
    }
    if (act === "k") {
      app.state.set(uid, { kind: "adm_key", provider: a1 });
      if (a1 === "sttcustom") return this.send(uid, "سرویس گفتار سازگار با OpenAI (‎/audio/transcriptions): «BASE_URL کلید» بفرستید، مثلاً\nhttps://api.example.com/v1 sk-…\n(- برای حذف)");
      return this.send(uid, a1 === "custom" ? "سرویس سازگار با OpenAI: «BASE_URL کلید» بفرستید، مثلاً\nhttps://api.example.com/v1 sk-…\n(- برای حذف)" : "کلید API «" + ((ZLLM.PRESETS[a1] || {}).name || a1) + "» را بفرستید (چند کلید را با ویرگول جدا کنید؛ - برای حذف). پیام شما بعد از ذخیره پاک می‌شود.");
    }
    if (act === "dl" && S.LOCAL_MODELS.includes(a1)) return this.downloadModel(uid, a1);
    if (act === "rm" && S.LOCAL_MODELS.includes(a1)) { app.stt.deleteModel(a1); return this.group(uid, "stt", msg); }
    if (act === "pay") return this.payments(uid, msg);
    if (act === "rf") return edit("بازپرداخت این پرداخت؟ Stars به کاربر برمی‌گردد و همان مقدار اعتبار از حسابش کم می‌شود.", [[{ text: "✅ بازپرداخت", callback_data: "a:rfok:" + a1 }, { text: "✖️", callback_data: "a:pay" }]]);
    if (act === "rfid") { app.state.set(uid, { kind: "adm_refund" }); return this.send(uid, "شناسهٔ پرداخت (telegram_payment_charge_id) را بفرستید؛ در پیام «پرداخت تازه» و پیام‌های پشتیبانی پرداخت آمده است:", { reply_markup: this.cancelKb() }); }
    if (act === "rfok") { const p = this.s.get("SELECT charge_id FROM payments WHERE id=?", Number(a1)); if (p) await this.refund(uid, p.charge_id); return this.payments(uid); }
    if (act === "users") return edit("👤 کاربران", [[{ text: "🔎 اطلاعات کاربر", callback_data: "a:uinfo" }], [{ text: "➕➖ دادن/گرفتن اعتبار", callback_data: "a:cr" }], [{ text: "⛔ مسدود کردن", callback_data: "a:ban" }], [{ text: "↩️ پنل", callback_data: "a:main" }]]);
    if (act === "uinfo") { app.state.set(uid, { kind: "adm_user" }); return this.send(uid, "شناسهٔ عددی یا @username کاربر را بفرستید:", { reply_markup: this.cancelKb() }); }
    if (act === "cr") { app.state.set(uid, { kind: "adm_credit" }); return this.send(uid, "«شناسهٔ کاربر  مقدار» بفرستید؛ مقدار منفی یعنی کم کردن. مثلاً\n123456789 500", { reply_markup: this.cancelKb() }); }
    if (act === "ban") { app.state.set(uid, { kind: "adm_ban" }); return this.send(uid, "«شناسهٔ کاربر  دلیل» را بفرستید، مثلاً\n123456789 رسید جعلی\n(رفع مسدودیت: «🔎 اطلاعات کاربر» و دکمهٔ رفع):", { reply_markup: this.cancelKb() }); }
    if (act === "rp" && /^\d+$/.test(a1 || "")) { app.state.set(uid, { kind: "adm_reply", to: Number(a1) }); return this.send(uid, "💬 پاسخ به " + a1 + " را بنویسید (یک پیام):", { reply_markup: this.cancelKb() }); }
    if (act === "ui" && /^\d+$/.test(a1 || "")) return this.userInfo(uid, a1);
    if (act === "tl") return this.ticketList(uid, msg, a1 || "open");
    if (act === "tv" && /^\d+$/.test(a1 || "")) return this.ticketView(uid, Number(a1), msg);
    if (act === "tr" && /^\d+$/.test(a1 || "")) { app.state.set(uid, { kind: "adm_treply", id: Number(a1) }); return this.send(uid, "💬 پاسخ تیکت #" + a1 + " را بنویسید (متن، یا عکس یا فایل با توضیح):", { reply_markup: this.cancelKb() }); }
    if (act === "tc" && /^\d+$/.test(a1 || "")) { try { await app.tickets.setStatus(Number(a1), "closed", fromTg(uid)); } catch (e) { return this.send(uid, "⚠️ " + e.message); } return this.send(uid, "✔️ تیکت #" + a1 + " بسته شد.", { reply_markup: { inline_keyboard: [[{ text: "🎫 تیکت‌ها", callback_data: "a:tl" }]] } }); }
    if (act === "rvk" || act === "urv") { app.state.set(uid, { kind: "adm_revoke", on: act === "rvk" }); return this.send(uid, (act === "rvk" ? "⛔ لینکی که باید باطل شود" : "♻️ لینکی که باید دوباره فعال شود") + " را بفرستید (‎t.me/…?start=…‎ یا کد آن):", { reply_markup: this.cancelKb() }); }
    if (act === "ub") { await this.ban(uid, a1, false); return; }
    if (act === "bb") { await this.ban(uid, a1, true); return; }
    if (act === "un" && /^\d+$/.test(a1 || "")) return this.send(uid, app.users.notes(Number(a1), 10).map((n) => "📝 " + n.text + " — " + (n.actor || "")).join("\n\n") || "یادداشتی نیست.");
    if (act === "bc") { app.state.set(uid, { kind: "adm_bc" }); return this.send(uid, "📣 پیام همگانی را بفرستید (متن، عکس، فایل… همان‌طور که هست کپی می‌شود).", { reply_markup: this.cancelKb() }); }
    if (act === "bcgo") {
      const st = app.state.get(uid);
      if (!st || st.kind !== "adm_bc_ok") return this.send(uid, "پیامی در انتظار نیست.");
      app.state.delete(uid);
      let b;
      try { b = app.broadcasts.create({ fromChat: st.from, fromMid: st.mid, title: "از تلگرام" }, fromTg(uid)); app.broadcasts.start(b.id, fromTg(uid)); }
      catch (e) { if (!e.user) throw e; return this.send(uid, "⚠️ " + e.message); }
      const pub = app.cfg.publicUrl;
      return edit("📣 پیام همگانی #" + fa(b.id) + " در صف ارسال است؛ گزارش پایانش می‌آید." + (/^https:\/\//.test(pub || "") ? "\nپیشرفت، توقف و لغو: پنل وب › پیام همگانی" : ""));
    }
    if (act === "mt") { this.st.set("maintenance", this.st.get("maintenance") !== true, fromTg(uid)); return this.main(uid, msg); }
    if (act === "keys") return this.keys(uid, msg);
    if (act === "nk") { app.state.set(uid, { kind: "adm_newkey" }); return this.send(uid, "یک نام برای این اتصال بفرستید (مثلاً «گوشی من»)، یا - برای نام پیش‌فرض:", { reply_markup: this.cancelKb() }); }
    if (act === "kr") { this.s.run("UPDATE api_keys SET revoked=1 WHERE id=?", Number(a1)); if (this.st.audit) this.st.audit.log(fromTg(uid), "apikey.revoke", String(Number(a1)), { revoked: false }, { revoked: true }); return this.keys(uid, msg); }
    if (act === "lnk") return edit(app.uploader.statsText(), [[{ text: "⛔ باطل کردن یک لینک", callback_data: "a:rvk" }, { text: "♻️ فعال کردن دوباره", callback_data: "a:urv" }], [{ text: "⚙️ تنظیمات لینک", callback_data: "a:g:links" }], [{ text: "↩️ پنل", callback_data: "a:main" }]]);
  }

  /* ap:<user>:ok|no — the buttons under «کاربر تازه در انتظار تأیید»; the first admin's decision wins */
  async onApprove(q, d, ans) {
    const [id, v] = d.split(":"), uid = q.from.id;
    let r;
    try { r = await this.app.gates.decide(Number(id), v === "ok", fromTg(uid), { firstOnly: true }); } catch (e) { if (!e.user) throw e; return ans(e.message, true); }
    const st = r.user && r.user.approval;
    await ans(r.changed ? (v === "ok" ? "تأیید شد." : "رد شد.") : "قبلاً تصمیم گرفته شده: " + (st === "approved" ? "تأییدشده" : st === "rejected" ? "ردشده" : "—"), !r.changed);
    if (q.message) { try { await this.app.edit(q.message.chat.id, q.message.message_id, String(q.message.text || "") + "\n\n" + (st === "approved" ? "✅ تأیید شد" : "⛔ رد شد") + (r.user.approval_by ? " (" + r.user.approval_by + ")" : ""), { reply_markup: { inline_keyboard: [[{ text: "🔎 اطلاعات کاربر", callback_data: "a:ui:" + id }]] } }); } catch { /* old message */ } }
  }
  cancelKb() { return { inline_keyboard: [[{ text: "✖️ انصراف", callback_data: "a:main" }]] }; }
  main(uid, msg) {
    const kb = [
      [{ text: "📊 آمار", callback_data: "a:stats" }, { text: "💳 پرداخت‌ها", callback_data: "a:pay" }],
      [{ text: GROUPS.price, callback_data: "a:g:price" }, { text: GROUPS.models, callback_data: "a:g:models" }],
      [{ text: GROUPS.stt, callback_data: "a:g:stt" }, { text: GROUPS.feat, callback_data: "a:g:feat" }],
      [{ text: "🧾 رسیدهای در انتظار (" + fa(this.s.get("SELECT COUNT(*) AS n FROM orders WHERE status='submitted'").n) + ")", callback_data: "r:q" }, { text: GROUPS.pay, callback_data: "a:g:pay" }],
      [{ text: "📣 پیام همگانی", callback_data: "a:bc" }, { text: "👤 کاربران", callback_data: "a:users" }],
      [{ text: "🔗 اتصال برنامه", callback_data: "a:keys" }, { text: "📥 لینک‌های فایل", callback_data: "a:lnk" }],
      [{ text: GROUPS.miniapp, callback_data: "a:g:miniapp" }],
      [{ text: "🎫 تیکت‌های باز (" + fa(this.s.get("SELECT COUNT(*) AS n FROM tickets WHERE status='open'").n) + ")", callback_data: "a:tl" }, { text: GROUPS.other, callback_data: "a:g:other" }],
      [{ text: (this.st.get("maintenance") === true ? "🛠 تعمیر روشن · " : "🚪 ") + "ورود کاربران (" + fa(this.s.get("SELECT COUNT(*) AS n FROM users WHERE approval='pending'").n) + " در انتظار)", callback_data: "a:g:gates" }, { text: this.st.get("maintenance") === true ? "✅ پایان تعمیر" : "🛠 حالت تعمیر", callback_data: "a:mt" }]
    ];
    /* only the buttons this admin may use (r:q = receipts.review) */
    const ok = (b) => b.callback_data === "r:q" ? this.may(uid, "receipts.review") : (() => { const [x, y, z] = String(b.callback_data || "").split(":"); return x !== "a" || this.may(uid, cbPerm(y, z)); })();
    for (let i = kb.length - 1; i >= 0; i--) { kb[i] = kb[i].filter(ok); if (!kb[i].length) kb.splice(i, 1); }
    const pub = this.app.cfg.publicUrl;
    if (/^https:\/\//.test(pub || "")) kb.push([{ text: "🌐 پنل وب (همهٔ تنظیمات)", url: pub + "/admin" }]);
    kb.push([{ text: "↩️ منوی ربات", callback_data: "u:menu" }]);
    const text = "🛠 پنل مدیریت «زیرنویس»\n\n" + this.short();
    return msg ? this.app.edit(msg.chat.id, msg.message_id, text, { reply_markup: { inline_keyboard: kb } }) : this.send(uid, text, { reply_markup: { inline_keyboard: kb } });
  }
  short() {
    const s = this.s, day = nowS() - 86400;
    const u = s.get("SELECT COUNT(*) AS n FROM users").n, nu = s.get("SELECT COUNT(*) AS n FROM users WHERE created_at>?", day).n;
    const rev = s.get("SELECT COALESCE(SUM(stars),0) AS n FROM payments WHERE status='paid'").n;
    const jobs = s.get("SELECT COUNT(*) AS n FROM jobs WHERE created_at>?", day).n;
    const ready = this.app.engine.ready() ? "آماده" : "⚠️ کلید مدل پیش‌فرض تنظیم نشده";
    const sttReady = this.st.get("stt_enabled") === false ? "خاموش" : this.app.stt.ready() ? "آماده" : "⚠️ هیچ موتور گفتار به متنی آماده نیست";
    return "کاربران: " + fa(u) + " (+" + fa(nu) + " امروز) · درآمد: " + fa(rev) + "⭐ · کار ۲۴ ساعت: " + fa(jobs) + "\nترجمه: " + ready + "\nگفتار به متن: " + sttReady;
  }
  statsText() {
    const s = this.s, day = nowS() - 86400, week = nowS() - 7 * 86400;
    const g = (sql, ...a) => s.get(sql, ...a).n;
    const paid = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(stars),0) AS st, COALESCE(SUM(credits),0) AS cr FROM payments WHERE status='paid'");
    const ref = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(stars),0) AS st FROM payments WHERE status='refunded'");
    const j = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(CASE WHEN status='done' THEN 1 ELSE 0 END),0) AS ok, COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END),0) AS bad, COALESCE(SUM(translated),0) AS lines, COALESCE(SUM(tokens_in),0) AS ti, COALESCE(SUM(tokens_out),0) AS tout, COALESCE(SUM(usd),0) AS usd, COALESCE(SUM(cost-refunded),0) AS spent FROM jobs");
    const j7 = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(usd),0) AS usd FROM jobs WHERE created_at>?", week);
    const byModel = s.all("SELECT model, COUNT(*) AS c, COALESCE(SUM(usd),0) AS usd, COALESCE(SUM(tokens_in+tokens_out),0) AS tok FROM jobs GROUP BY model ORDER BY usd DESC LIMIT 6");
    const lines = [
      "📊 آمار",
      "",
      "👤 کاربران: " + fa(g("SELECT COUNT(*) AS n FROM users")) + " · تازه امروز: " + fa(g("SELECT COUNT(*) AS n FROM users WHERE created_at>?", day)) + " · فعال ۷ روز: " + fa(g("SELECT COUNT(*) AS n FROM users WHERE last_seen>?", week)),
      "مسدود: " + fa(g("SELECT COUNT(*) AS n FROM users WHERE banned=1")) + " · ربات را بسته‌اند: " + fa(g("SELECT COUNT(*) AS n FROM users WHERE blocked=1")),
      "",
      "⭐ درآمد: " + fa(paid.st) + " Stars از " + fa(paid.c) + " پرداخت · بازپرداخت: " + fa(ref.st) + " Stars (" + fa(ref.c) + ")",
      "اعتبار فروخته‌شده: " + fa(paid.cr) + " · اعتبار مصرف‌شده: " + fa(j.spent) + " · مانده در حساب‌ها: " + fa(g("SELECT COALESCE(SUM(credits),0) AS n FROM users")),
      "",
      "🎬 کارها: " + fa(j.c) + " (موفق " + fa(j.ok) + "، ناموفق " + fa(j.bad) + ") · خط ترجمه‌شده: " + fa(j.lines),
      "🔢 توکن: " + fa(j.ti) + " ورودی / " + fa(j.tout) + " خروجی",
      "💵 هزینهٔ تقریبی مدل: $" + j.usd.toFixed(2) + " (۷ روز: $" + j7.usd.toFixed(2) + " برای " + fa(j7.c) + " کار)"
    ];
    if (byModel.length) { lines.push("", "به تفکیک مدل:"); byModel.forEach((x) => lines.push("• " + (x.model || "?") + ": " + fa(x.c) + " کار، " + fa(x.tok) + " توکن، $" + x.usd.toFixed(2))); }
    lines.push("", "🔗 کلیدهای اتصال فعال: " + fa(g("SELECT COUNT(*) AS n FROM api_keys WHERE revoked=0")) + " · آپلود از برنامه: " + fa(g("SELECT COUNT(*) AS n FROM uploads WHERE status='done'")));
    return lines.join("\n");
  }
  group(uid, gname, msg) {
    const keys = Object.keys(EDIT).filter((k) => EDIT[k][1] === gname);
    const lines = [GROUPS[gname] || "", ""];
    keys.forEach((k) => { const v = EDIT[k][3](this.st.get(k)); lines.push("• " + EDIT[k][0] + ": " + (String(v).includes("\n") ? "\n" + v : v)); });
    const kb = keys.map((k) => [{ text: "✏️ " + EDIT[k][0], callback_data: "a:e:" + k }]);
    if (gname === "models") {
      const P = this.app.settings.providers(), pool = this.app.settings.pool;
      const provs = pool.list().filter((p) => p.id !== "sttcustom"), names = Object.keys(ZLLM.PRESETS).concat(provs.some((p) => p.id === "custom") ? [] : ["custom"]);
      const all = [...new Set(provs.map((p) => p.id).concat(names))];
      lines.push("", "کلیدهای سرویس‌ها:");
      all.forEach((p) => { const pv = provs.find((x) => x.id === p); lines.push("• " + (pv ? pv.name : (ZLLM.PRESETS[p] || {}).name || "سازگار با OpenAI") + ": " + mask(P[p] && P[p].key) + (pv && !pv.builtin && pv.base ? " (" + pv.base + ")" : "") + (pv && !pv.enabled ? " — خاموش" : "")); });
      const row = [];
      all.forEach((p) => { const pv = provs.find((x) => x.id === p); row.push({ text: "🔑 " + (pv ? pv.name : (ZLLM.PRESETS[p] || {}).name || "Custom").slice(0, 20), callback_data: "a:k:" + p }); });
      for (let i = 0; i < row.length; i += 3) kb.push(row.slice(i, i + 3));
      const resting = this.app.engine.keyStates().filter((k) => k.state !== "ok");
      if (resting.length) lines.push("", "⏳ کلیدهای کنار گذاشته:", ...resting.map((k) => "• " + k.provider + " " + k.mask + (k.state === "cooling" ? " در استراحت تا " + hhmm(k.until) : " غیرفعال: " + k.reason)));
      lines.push("(همهٔ جزئیات کلیدها، سقف‌ها، تست اتصال و کاتالوگ مدل‌ها در پنل وب است.)");
      lines.push("", this.app.engine.ready() ? "✅ مدل پیش‌فرض آماده است." : "⚠️ مدل پیش‌فرض کلید ندارد؛ ترجمه کار نمی‌کند.");
    }
    if (gname === "stt") this.sttStatus(lines, kb);
    kb.push([{ text: "↩️ پنل", callback_data: "a:main" }]);
    const text = lines.join("\n").slice(0, 4000);
    return msg ? this.app.edit(msg.chat.id, msg.message_id, text, { reply_markup: { inline_keyboard: kb } }) : this.send(uid, text, { reply_markup: { inline_keyboard: kb } });
  }
  /* the STT group: each engine of the chain with whether it can run, keys, local models (download / delete) */
  sttStatus(lines, kb) {
    const stt = this.app.stt, P = this.app.settings.providers(), c = this.st.sttCustom();
    lines.push("", "وضعیت موتورها:");
    stt.chain().forEach((e, i) => lines.push((e.ok ? "✅ " : "⚠️ ") + (i ? "جایگزین: " : "اصلی: ") + e.svc + " | " + e.model + (e.ok ? "" : " — " + e.why) + (e.svc === "local" && S.LOCAL_LOW.test(e.model) ? " (کیفیت پایین)" : "")));
    lines.push("", "کلیدها: Groq " + mask(P.groq && P.groq.key) + " · OpenAI " + mask(P.openai && P.openai.key) + " · سفارشی گفتار: " + (c.base ? c.base + " " + mask(c.key) : "—"));
    lines.push("(کلید Groq و OpenAI همان کلید بخش «مدل‌ها و کلیدها» است.)");
    const local = stt.localModels(), dl = [...stt.downloads.entries()];
    lines.push("", "whisper.cpp روی سرور: " + (stt.binOk === false ? "نصب نیست" : stt.binOk ? "نصب است" : "نامعلوم") + " · مدل‌های دانلودشده: " + (local.map((x) => x.name + " (" + fa(Math.round(x.size / 1048576)) + " MB)").join("، ") || "—"));
    dl.forEach(([n, st]) => lines.push("⬇️ در حال دانلود " + n + ": " + fa(Math.round(st.got / 1048576)) + (st.total ? " از " + fa(Math.round(st.total / 1048576)) : "") + " MB"));
    lines.push("ℹ️ large-v3 حدود ۳ گیگ دیسک و ۴ گیگ رم می‌خواهد و روی CPU چند برابر مدت ویدیو طول می‌کشد؛ large-v3-q5_0 حدود ۱ گیگ است. tiny، base و small کیفیت پایینی دارند.");
    kb.push([{ text: "🔑 Groq", callback_data: "a:k:groq" }, { text: "🔑 OpenAI", callback_data: "a:k:openai" }, { text: "🔑 گفتار سفارشی", callback_data: "a:k:sttcustom" }]);
    const want = [...new Set(stt.chain().filter((e) => e.svc === "local").map((e) => e.model))];
    want.filter((n) => !stt.hasModel(n) && !stt.downloads.has(n)).forEach((n) => kb.push([{ text: "⬇️ دانلود مدل محلی " + n, callback_data: "a:dl:" + n }]));
    local.forEach((x) => kb.push([{ text: "🗑 حذف مدل " + x.name, callback_data: "a:rm:" + x.name }]));
  }
  async downloadModel(uid, name) {
    const stt = this.app.stt;
    if (stt.hasModel(name)) return this.send(uid, "این مدل از قبل دانلود شده.");
    if (stt.downloads.has(name)) return this.send(uid, "در حال دانلود است.");
    await this.send(uid, "⬇️ دانلود مدل «" + name + "» از Hugging Face شروع شد؛ پایانش خبر می‌دهم.");
    this.app.track(stt.downloadModel(name).then((r) => this.send(uid, "✅ مدل «" + name + "» دانلود شد (" + fa(Math.round(r.size / 1048576)) + " MB).")).catch((e) => this.send(uid, "⚠️ دانلود مدل «" + name + "» نشد: " + e.message)));
  }
  payments(uid, msg) {
    const rows = this.s.all("SELECT p.*, u.username FROM payments p LEFT JOIN users u ON u.id=p.user_id ORDER BY p.id DESC LIMIT 10");
    const text = "💳 آخرین پرداخت‌ها\n\n" + (rows.map((p) => (p.status === "refunded" ? "↩️ " : "✅ ") + fa(p.stars) + "⭐ · " + fa(p.credits) + " اعتبار · " + (p.username ? "@" + p.username : p.user_id) + " · " + new Date(p.created_at * 1000).toISOString().slice(0, 10)).join("\n") || "هنوز پرداختی نیست.") + "";
    const kb = rows.filter((p) => p.status === "paid").map((p) => [{ text: "↩️ بازپرداخت " + fa(p.stars) + "⭐ " + (p.username ? "@" + p.username : p.user_id), callback_data: "a:rf:" + p.id }]);
    kb.push([{ text: "🔎 بازپرداخت با شناسهٔ پرداخت", callback_data: "a:rfid" }], [{ text: "↩️ پنل", callback_data: "a:main" }]);
    return msg ? this.app.edit(msg.chat.id, msg.message_id, text, { reply_markup: { inline_keyboard: kb } }) : this.send(uid, text, { reply_markup: { inline_keyboard: kb } });
  }
  async refund(uid, chargeId) {
    if (!chargeId) return this.send(uid, "شناسهٔ پرداخت را بفرستید، یا در «💳 پرداخت‌ها» دکمهٔ بازپرداخت را بزنید.", { reply_markup: { inline_keyboard: [[{ text: "💳 پرداخت‌ها", callback_data: "a:pay" }]] } });
    try {
      const p = await this.app.billing.refund(chargeId, uid);
      await this.send(uid, "✅ بازپرداخت شد: " + fa(p.stars) + "⭐ به کاربر " + p.user_id + " برگشت و " + fa(p.credits) + " اعتبار کم شد.");
      try { await this.send(p.user_id, "↩️ " + fa(p.stars) + " Stars به شما برگشت داده شد و " + fa(p.credits) + " اعتبار از حسابتان کم شد."); } catch { /* user left */ }
    } catch (e) {
      await this.send(uid, "⚠️ بازپرداخت نشد: " + (e.code === "NOT_FOUND" ? "چنین پرداختی نیست." : e.code === "DONE" ? "قبلاً بازپرداخت شده." : e.desc || e.message));
    }
  }
  findUser(t) {
    t = String(t || "").trim();
    if (/^@?[A-Za-z]\w{3,}$/.test(t)) return this.s.get("SELECT * FROM users WHERE lower(username)=lower(?)", t.replace(/^@/, ""));
    return /^\d+$/.test(t) ? this.s.user(Number(t)) : null;
  }
  async credit(uid, arg) {
    const m = /^(@?\w+)\s+(-?[\d۰-۹]+)$/.exec(String(arg || "").trim());
    const u = m && this.findUser(m[1]);
    if (!u) return this.send(uid, "«شناسهٔ کاربر  مقدار» بفرستید؛ کاربر باید یک بار ربات را باز کرده باشد. مثلاً 123456789 500", { reply_markup: { inline_keyboard: [[{ text: "↩️ پنل", callback_data: "a:main" }]] } });
    const n = Math.round(num(m[2])), b = this.s.addCredits(u.id, n, "admin", uid, true);
    await this.send(uid, "✅ " + (n >= 0 ? fa(n) + " اعتبار به" : fa(-n) + " اعتبار از") + " " + (u.username ? "@" + u.username : u.id) + (n >= 0 ? " داده شد" : " کم شد") + ". اعتبار فعلی: " + fa(b));
    if (n > 0) { try { await this.send(u.id, "🎁 " + fa(n) + " اعتبار به حساب شما اضافه شد. اعتبار فعلی: " + fa(b)); } catch { /* ok */ } }
  }
  /* arg: "<id or @username> [reason]"; blocking needs a reason (asked when missing); audited through Users.ban */
  async ban(uid, arg, on) {
    const mm = /^(\S+)\s*([\s\S]*)$/.exec(String(arg || "").trim()), u = mm && this.findUser(mm[1]);
    if (!u) return this.send(uid, "کاربر پیدا نشد.");
    if (this.app.isAdmin(u.id)) return this.send(uid, "ادمین را نمی‌شود مسدود کرد.");
    const reason = mm[2].trim();
    if (on && !reason) { this.app.state.set(uid, { kind: "adm_banwhy", to: u.id }); return this.send(uid, "⛔ دلیل مسدود کردن " + (u.username ? "@" + u.username : u.id) + " را بنویسید (در گزارش تغییرات ثبت می‌شود):", { reply_markup: this.cancelKb() }); }
    this.app.users.ban(u.id, on, reason, fromTg(uid));
    return this.send(uid, (on ? "⛔ مسدود شد: " : "✅ رفع مسدودیت: ") + (u.username ? "@" + u.username : u.id) + (on ? "\nدلیل: " + reason : ""), { reply_markup: { inline_keyboard: [[on ? { text: "رفع مسدودیت", callback_data: "a:ub:" + u.id } : { text: "مسدود کردن", callback_data: "a:bb:" + u.id }]] } });
  }
  /* a reply to a user: into their open ticket when there is one, else a direct support message (stored too) */
  async replyUser(adminId, to, body) {
    const tk = this.app.tickets.openOf(to);
    if (tk) return this.app.tickets.reply(tk.id, body, fromTg(adminId), adminId);
    if (body.fileId) await this.app.tg.call(body.kind === "photo" ? "sendPhoto" : "sendDocument", { chat_id: to, [body.kind === "photo" ? "photo" : "document"]: body.fileId, caption: this.app.t("dm.text", { text: body.text || "" }).slice(0, 1024) });
    else await this.send(to, this.app.t("dm.text", { text: body.text }));
    this.s.run("INSERT INTO support_messages(user_id,direction,admin_id,topic,text,created_at,file_id,file_kind) VALUES(?,?,?,?,?,?,?,?)", to, "out", adminId, "general", String(body.text || "").slice(0, 4000), Math.floor(Date.now() / 1000), body.fileId || null, body.fileId ? body.kind : null);
    this.app.settings.audit.log(fromTg(adminId), "user.message", String(to), undefined, { kind: body.fileId ? body.kind : "text", text: String(body.text || "").slice(0, 300) });
  }
  async ticketList(uid, msg, status = "open") {
    const st = ["open", "answered", "closed"].includes(status) ? status : "open", c = this.app.tickets.counts(), rows = this.app.tickets.list({ status: st }, 10).rows;
    const kb = rows.map((t) => [{ text: "#" + t.id + " " + (t.username ? "@" + t.username : t.user_id) + " · " + String(t.subject || "").slice(0, 30), callback_data: "a:tv:" + t.id }]);
    kb.push(["open", "answered", "closed"].map((k) => ({ text: (k === st ? "• " : "") + ST_FA[k] + " (" + fa(c[k]) + ")", callback_data: "a:tl:" + k })));
    kb.push([{ text: "↩️ پنل", callback_data: "a:main" }]);
    const text = "🎫 تیکت‌ها · " + ST_FA[st] + (rows.length ? "" : "\n\nتیکتی نیست.");
    return msg ? this.app.edit(msg.chat.id, msg.message_id, text, { reply_markup: { inline_keyboard: kb } }) : this.send(uid, text, { reply_markup: { inline_keyboard: kb } });
  }
  async ticketView(uid, id, msg) {
    const tk = this.app.tickets.get(id);
    if (!tk) return this.send(uid, "چنین تیکتی نیست.");
    const u = this.s.user(tk.user_id), ms = this.app.tickets.messages(id, 12);
    const text = "🎫 تیکت #" + tk.id + " · " + ST_FA[tk.status] + "\n👤 " + (u && u.username ? "@" + u.username + " " : "") + tk.user_id + "\n" + tk.subject + "\n\n" +
      ms.map((x) => (x.direction === "in" ? "👤 " : "🛠 ") + (x.text || "") + (x.file_kind ? " [" + x.file_kind + "]" : "")).join("\n\n").slice(-3000);
    const kb = [[{ text: "💬 پاسخ", callback_data: "a:tr:" + tk.id }, tk.status !== "closed" ? { text: "✔️ بستن", callback_data: "a:tc:" + tk.id } : { text: "👤 کاربر", callback_data: "a:ui:" + tk.user_id }], [{ text: "↩️ تیکت‌ها", callback_data: "a:tl" }]];
    return msg ? this.app.edit(msg.chat.id, msg.message_id, text, { reply_markup: { inline_keyboard: kb } }) : this.send(uid, text, { reply_markup: { inline_keyboard: kb } });
  }
  async userInfo(uid, arg) {
    const u = this.findUser(arg);
    if (!u) return this.send(uid, "کاربر پیدا نشد.");
    const tags = this.app.users.tags(u.id), s = this.s, j = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(translated),0) AS l FROM jobs WHERE user_id=?", u.id), p = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(stars),0) AS st FROM payments WHERE user_id=? AND status='paid'", u.id);
    const text = "👤 " + (u.first_name || "") + (u.username ? " @" + u.username : "") + "\nشناسه: " + u.id + "\nاعتبار: " + fa(u.credits) + "\nکیف پول: " + fa(u.wallet || 0) + " تومان\nعضویت: " + fa(J.jday(u.created_at)) + " · آخرین بازدید: " + fa(J.jdatetime(u.last_seen)) + "\nکارها: " + fa(j.c) + " (" + fa(j.l) + " خط) · خرید: " + fa(p.c) + " (" + fa(p.st) + "⭐)" + (u.ref_by ? "\nدعوت‌شده توسط: " + u.ref_by : "") + (u.src ? "\nمنبع ورود: " + u.src : "") + (tags.length ? "\n🏷 " + tags.join("، ") : "") + (u.banned ? "\n⛔ مسدود" + (u.ban_reason ? ": " + u.ban_reason : "") : "") + (u.blocked ? "\n🚫 ربات را بسته" : "");
    return this.send(uid, text, { reply_markup: { inline_keyboard: [[u.banned ? { text: "رفع مسدودیت", callback_data: "a:ub:" + u.id } : { text: "⛔ مسدود کردن", callback_data: "a:bb:" + u.id }, { text: "💬 پیام", callback_data: "a:rp:" + u.id }], [{ text: "📝 یادداشت‌ها", callback_data: "a:un:" + u.id }, { text: "↩️ پنل", callback_data: "a:main" }]] } });
  }
  keys(uid, msg) {
    const rows = this.s.all("SELECT * FROM api_keys ORDER BY id DESC LIMIT 15");
    const pub = this.app.cfg.publicUrl;
    const text = "🔗 اتصال برنامه\n\nبا «کلید تازه» یک کد اتصال ساخته می‌شود؛ آن را در برنامه (تنظیمات › تلگرام › اتصال به ربات) بچسبانید.\nآدرس API: " + (pub || "⚠️ تنظیم نشده (PUBLIC_URL یا DOMAIN در .env)") + "\n\n" +
      (rows.map((k) => (k.revoked ? "⛔ " : "✅ ") + (k.label || "بی‌نام") + " · ساخت " + new Date(k.created_at * 1000).toISOString().slice(0, 10) + " · آخرین استفاده " + (k.last_used ? new Date(k.last_used * 1000).toISOString().slice(0, 16).replace("T", " ") : "—")).join("\n") || "هنوز کلیدی ساخته نشده.");
    const kb = [[{ text: "➕ کلید تازه", callback_data: "a:nk" }]].concat(rows.filter((k) => !k.revoked).map((k) => [{ text: "⛔ باطل کردن «" + (k.label || k.id) + "»", callback_data: "a:kr:" + k.id }]));
    kb.push([{ text: "↩️ پنل", callback_data: "a:main" }]);
    return msg ? this.app.edit(msg.chat.id, msg.message_id, text, { reply_markup: { inline_keyboard: kb } }) : this.send(uid, text, { reply_markup: { inline_keyboard: kb } });
  }
  async newKey(uid, label) {
    const pub = this.app.cfg.publicUrl;
    if (!pub) return this.send(uid, "⚠️ آدرس عمومی API تنظیم نشده. در .env مقدار DOMAIN (یا PUBLIC_URL) را بگذارید و ربات را با zbot restart دوباره روشن کنید.", { reply_markup: { inline_keyboard: [[{ text: "↩️ پنل", callback_data: "a:main" }]] } });
    label = (label || "برنامه " + new Date().toISOString().slice(0, 10)).slice(0, 40);
    const key = connect.newKey();
    const kid = Number(this.s.run("INSERT INTO api_keys(hash,label,owner_id,created_at) VALUES(?,?,?,?)", connect.hashKey(key), label, uid, nowS()).lastInsertRowid);
    if (this.st.audit) this.st.audit.log(fromTg(uid), "apikey.add", String(kid), undefined, { label, owner: uid });
    const code = connect.encodeConn(pub, key, label);
    await this.send(uid, "✅ کلید «" + label + "» ساخته شد.\n\nکد اتصال (یک‌جا):\n<code>" + code + "</code>\n\nیا جدا:\nBase URL: <code>" + pub + "</code>\nAPI key: <code>" + key + "</code>\n\nاین کلید فقط همین یک بار نشان داده می‌شود؛ هر وقت لازم شد از پنل باطلش کنید.", { parse_mode: "HTML" });
    const png = qrPng(code);
    if (png) { try { await this.app.tg.upload("sendPhoto", { chat_id: uid, caption: "QR کد اتصال «" + label + "»" }, { photo: { buffer: png, name: "zirnevis-connect.png", type: "image/png" } }); } catch (e) { this.app.log("qr:", e.message); } }
    return this.keys(uid);
  }
}

module.exports = { CMD_PERMS, CB_PERMS, STATE_PERMS, cbPerm, statePerm, Admin, EDIT, GROUPS, mask, hhmm, choice };
