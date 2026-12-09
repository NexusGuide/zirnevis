/* The bot: one App wires the store, settings, Telegram client, billing, engine, uploader, admin panel and HTTP API, and
   routes every update. Users get Persian menus; each user's updates run one after another (a season sent as an album
   arrives as several updates at once), different users in parallel. */
"use strict";
const crypto = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");
const { Store } = require("./db");
const { Settings } = require("./config");
const { Tg, TgError, userGone, notModified } = require("./tg");
const { Billing, cost, earned, sourceSize, fa } = require("./billing");
const { Engine } = require("./engine");
const { Uploader } = require("./uploader");
const { Admin } = require("./admin");
const { SttEngine, cleanTmp } = require("./transcribe");
const { MediaFlow, LANGS } = require("./media");
const stt = require("./stt");
const subs = require("./subs");
const gloss = require("./gloss");
const links = require("./links");
const { ZFJ, ZLLM } = require("./shared");
const { Payments } = require("./payments");
const { PayBot } = require("./paybot");
const TX = require("./texts");
const { Options, fromPrefs, toPrefs, quoteOpts } = require("./options");
const { JobLog, JobScreens } = require("./jobs");
const FMT = require("./formats");
const { Users } = require("./users");
const { Tickets, fileOf } = require("./tickets");
const { Broadcasts } = require("./broadcast");
const { Gates } = require("./gates");
const { Admins } = require("./admins");

const T = {
  welcome: "سلام! 👋 من ربات «زیرنویس فارسی» هستم.\n\n🎬 «ترجمهٔ زیرنویس»: فایل SRT، VTT یا ASS را به فارسی روان ترجمه می‌کنم (یک فصل کامل را هم با هم).\n🎙 «ویدیو/صدا به زیرنویس»: از گفتار ویدیو یا صدا زیرنویس می‌سازم (زبان اصلی و فارسی).\n\nیکی از دو دکمهٔ بالا را بزنید تا قدم‌به‌قدم راهنمایی‌تان کنم؛ یا فایل را مستقیم بفرستید.",
  help: "📘 راهنما\n\nدو کار اصلی، دو دکمهٔ بالای منو:\n🎬 «ترجمهٔ زیرنویس» · 🎙 «ویدیو/صدا به زیرنویس»\nبزنید تا بگویم چه بفرستید و تنظیمات را انتخاب کنید (فایل را مستقیم هم می‌شود فرستاد).\n\n۱. فایل زیرنویس انگلیسی (یا هر زبان دیگر) را بفرستید؛ چند فایل با هم = ترجمهٔ گروهی یک فصل.\n۲. لحن، مدل و واژه‌نامهٔ مجموعه را با دکمه‌ها انتخاب کنید و «شروع ترجمه» را بزنید.\n۳. هزینه پیش از شروع نشان داده می‌شود؛ خط‌هایی که ترجمه نشوند اعتبارشان برمی‌گردد.\n۴. 🎙 ویدیو یا صدا بفرستید (ویدیو، فایل صوتی، یادداشت صوتی یا فایل): از گفتارش زیرنویس زبان اصلی ساخته می‌شود و اگر بخواهید به فارسی ترجمه می‌شود؛ هزینه بر اساس دقیقه است.\n\n📚 کتابخانه: کارهای قبلی و دانلود دوباره · 📖 واژه‌نامه: اسم‌ها و اصطلاح‌های هر مجموعه (فایل بستهٔ مشترک برنامه را هم می‌پذیرد) · 🛒 خرید با Telegram Stars · 🎁 لینک دعوت\nهمهٔ این‌ها دکمه‌های منو هستند؛ زیر هر پیام «↩️ منو» هست.",
  banned: "دسترسی شما به این ربات محدود شده است.",
  notSub: "این فایل زیرنویس نیست. فایل SRT، VTT یا ASS بفرستید.",
  tooBig: "این فایل بزرگ‌تر از حد مجاز است.",
  empty: "در این فایل خط زیرنویسی پیدا نشد.",
  tooMany: "این فایل خط‌های زیادی دارد (بیش از {n}). فایل را چند تکه کنید.",
  batchFull: "حداکثر {n} فایل در یک دسته؛ دستهٔ فعلی را شروع کنید و بقیه را بعد بفرستید.",
  notReady: "ترجمه هنوز راه‌اندازی نشده است؛ کمی بعد دوباره امتحان کنید.",
  noCredit: "اعتبار کافی نیست: این کار {c} اعتبار لازم دارد و اعتبار شما {b} است.",
  cancelled: "لغو شد.",
  queued: "⏳ در صف ترجمه…",
  started: "ترجمه شروع شد؛ نتیجه همین‌جا می‌آید. می‌توانید فایل‌های دیگر هم بفرستید.",
  balance: "💰 اعتبار شما: {b}\n\nهزینه: {price}",
  buy: "🛒 بستهٔ اعتبار را انتخاب کنید (پرداخت با ⭐ Telegram Stars):",
  noPkg: "فعلاً بسته‌ای برای فروش تعریف نشده.",
  paid: "✅ پرداخت انجام شد: {c} اعتبار اضافه شد. اعتبار فعلی: {b}",
  invite: "🎁 این لینک را برای دوستانتان بفرستید:\n{link}\n\nهر کس با این لینک بیاید {n} اعتبار هدیه می‌گیرد، و با اولین خریدش {r} اعتبار به شما می‌رسد.",
  libEmpty: "هنوز کاری انجام نداده‌اید. یک فایل زیرنویس بفرستید.",
  lib: "📚 کتابخانهٔ من (برای دانلود دوباره روی هر فایل بزنید):",
  gone: "این کار دیگر نیست.",
  glossMenu: "📖 واژه‌نامهٔ مجموعه‌ها\nبرای هر مجموعه (سریال) اسم‌ها و اصطلاح‌ها را نگه دارید تا همهٔ قسمت‌ها یکدست ترجمه شوند.",
  glossAskName: "نام مجموعهٔ تازه را بفرستید (مثلاً Friends):",
  glossAdd: "واژه‌ها را بفرستید، هر خط یکی: «term = ترجمه» (مثلاً Monica = مونیکا)\nیا فایل «بستهٔ مشترک مجموعه» برنامه (JSON یا CSV) را بفرستید.",
  paySupportSent: "پیام شما برای پشتیبانی فرستاده شد. پاسخ همین‌جا می‌آید.",
  unknown: "برای ترجمه «🎬 ترجمهٔ زیرنویس» و برای ساخت زیرنویس از ویدیو یا صدا «🎙 ویدیو/صدا به زیرنویس» را در منو بزنید؛ یا فایل را مستقیم بفرستید.",
  wantSub: "منتظر فایل زیرنویس هستم 📄 (SRT، VTT یا ASS). یا «✖️ انصراف» را بزنید.",
  wantMedia: "منتظر ویدیو یا صدا هستم 🎙. یا «✖️ انصراف» را بزنید.",
  guideCancelled: "✖️ لغو شد. هر وقت خواستید از منو دوباره شروع کنید.",
  supAsk: "🧾 پشتیبانی پرداخت\n\n{text}\n\n✍️ مشکلتان را همین‌جا در یک پیام بنویسید؛ با فهرست پرداخت‌هایتان برای پشتیبانی فرستاده می‌شود."
};
/* the main menu's buttons (editable in the panel like every text above) */
const BTN = {
  translate: "🎬 ترجمهٔ زیرنویس", media: "🎙 ویدیو/صدا به زیرنویس", library: "📚 کتابخانهٔ من", balance: "💰 اعتبار من", buy: "🛒 خرید اعتبار", invite: "🎁 دعوت دوستان",
  glossary: "📖 واژه‌نامه‌ها", help: "📘 راهنما", terms: "📜 شرایط استفاده", support: "🧾 پشتیبانی پرداخت", plans: "💎 خرید پلن", wallet: "👛 کیف پول و اشتراک", menu: "↩️ منو", cancel: "✖️ انصراف"
};
TX.register("bot", "متن‌های اصلی ربات", "", T, {
  welcome: "خوش‌آمد (منوی اصلی)", help: "راهنما", banned: "کاربر مسدود", notSub: "فایل زیرنویس نیست", tooBig: "فایل بزرگ", empty: "فایل خالی", tooMany: "خط زیاد ({n})", batchFull: "دستهٔ پر ({n})",
  notReady: "ترجمه آماده نیست", noCredit: "اعتبار کافی نیست ({c} {b})", cancelled: "لغو شد", queued: "در صف", started: "شروع ترجمه", balance: "اعتبار من ({b} {price})", buy: "خرید Stars",
  noPkg: "بستهٔ Stars نیست", paid: "پرداخت Stars انجام شد ({c} {b})", invite: "دعوت دوستان ({link} {n} {r})", libEmpty: "کتابخانهٔ خالی", lib: "کتابخانه", gone: "کار دیگر نیست",
  glossMenu: "منوی واژه‌نامه", glossAskName: "نام مجموعهٔ تازه", glossAdd: "افزودن واژه", paySupportSent: "پیام پشتیبانی فرستاده شد", unknown: "پیام نامفهوم", wantSub: "منتظر فایل زیرنویس",
  wantMedia: "منتظر ویدیو/صدا", guideCancelled: "راهنما لغو شد", supAsk: "پشتیبانی پرداخت ({text})"
});
TX.register("btn", "دکمه‌های منوی اصلی", "btn.", BTN, {
  translate: "ترجمهٔ زیرنویس", media: "ویدیو/صدا به زیرنویس", library: "کتابخانه", balance: "اعتبار من", buy: "خرید اعتبار (Stars)", invite: "دعوت دوستان", glossary: "واژه‌نامه‌ها", help: "راهنما",
  terms: "شرایط استفاده", support: "پشتیبانی پرداخت", plans: "خرید پلن", wallet: "کیف پول و اشتراک", menu: "بازگشت به منو", cancel: "انصراف"
});
/* everything else a user sees in the chat: the guides, the subtitle card, progress, captions, the library and glossaries.
   {x} placeholders are filled by the code; a placeholder whose part does not apply is filled with nothing. Texts of the
   card («ui.batch*», «ui.card*», «ui.glossView») are sent as HTML: keep < and & out of them, or write &lt; and &amp;. */
const UI = {
  giftStart: "🎁 {n} اعتبار هدیه برای شروع به حساب شما اضافه شد.",
  termsText: "📜 شرایط استفاده\n\n{terms}",
  refPaid: "🎉 یکی از دوستانی که دعوت کرده بودید خرید کرد؛ {n} اعتبار هدیه گرفتید.",
  priceLine: "{n} اعتبار برای هر خط زیرنویس",
  priceKchar: "{n} اعتبار برای هر ۱۰۰۰ نویسهٔ متن اصلی",
  priceStt: "ویدیو/صدا: {src} اعتبار برای هر دقیقه (فقط زبان اصلی)، {fa} اعتبار با ترجمهٔ فارسی",
  buyInfo: "اعتبار فعلی: {b}\nهزینه: {price}",
  glossFileHint: "برای افزودن واژه‌نامه، اول «📖 واژه‌نامه‌ها» را در منو بزنید و مجموعه را انتخاب کنید، بعد همین فایل را بفرستید.",
  guideTr: "🎬 ترجمهٔ زیرنویس به فارسی\n\n📄 فایل زیرنویس را همین‌جا بفرستید: SRT، VTT، ASS یا SSA\n• هر فایل تا {maxKb} کیلوبایت و {maxLines} خط\n• یک فصل کامل؟ تا {maxFiles} فایل را با هم بفرستید\n\n💳 هزینه: {price} (کمترین {min}){mult}؛ پیش از شروع دقیق نشان داده می‌شود.\n💰 اعتبار شما: {balance}\n\n⚙️ {settings}\n\n👇 تنظیمات را اگر خواستید عوض کنید، بعد فایل را بفرستید.",
  guideTrLine: "{n} اعتبار برای هر خط",
  guideTrKchar: "{n} اعتبار برای هر ۱۰۰۰ نویسه",
  guideTrMult: " × {mult} برای این مدل",
  guideSt: "🎙 ویدیو/صدا به زیرنویس\n\n📤 ویدیو، فایل صوتی، یادداشت صوتی یا فایل ویدیو/صدا (MP4، MKV، MOV، MP3، M4A، WAV، OGG و…) بفرستید.\n• حجم تا {maxMb} مگابایت · مدت تا {maxMin} دقیقه\n• چند فایل؟ هر کدام جدا کارت و هزینهٔ خودش را می‌گیرد.\n\n💳 هزینه برای هر دقیقه: {price} اعتبار فقط زبان اصلی، {priceFa} اعتبار با ترجمهٔ فارسی{mult}؛ پیش از شروع دقیق نشان داده می‌شود.\n💰 اعتبار شما: {balance}\n\n⚙️ خروجی: {output} · زبان گفتار: {lang}{settings}{warn}\n\n👇 تنظیمات را اگر خواستید عوض کنید، بعد فایل را بفرستید.",
  guideStMult: " (× {mult} برای مدل ترجمه)",
  guideStSettings: "\n⚙️ {settings}",
  guideStOff: "🎙 ویدیو/صدا به زیرنویس\n\nاین بخش فعلاً خاموش است.",
  guideSttNotReady: "\n\n⚠️ سرویس گفتار به متن هنوز راه‌اندازی نشده؛ کمی بعد امتحان کنید.",
  guideSettings: "لحن: {tone} · مدل: {model}{mult} · واژه‌نامه: {gloss}",
  guideMult: " (×{mult})",
  guideNoGloss: "ندارد",
  outFa: "زیرنویس فارسی + زبان اصلی",
  outSrc: "فقط زیرنویس زبان اصلی",
  batchOne: "🎬 <b>ترجمهٔ زیرنویس</b>",
  batchMany: "🎬 <b>ترجمهٔ گروهی: {n} فایل</b>",
  batchFile: "• {name} — {lines} خط — {cost} اعتبار",
  cardTone: "لحن: {tone} — <i>{hint}</i>",
  cardModel: "مدل: {model}",
  cardGloss: "واژه‌نامه: {gloss}",
  cardNorm: "یکدست‌سازی املایی: {state}",
  on: "روشن",
  off: "خاموش",
  noGloss: "بدون واژه‌نامه",
  byPlan: "💎 از سهمیهٔ پلن «{plan}»",
  planWhy: "ℹ️ {why} (از اعتبار کم می‌شود)",
  batchCost: "هزینه: <b>{cost}</b> اعتبار · اعتبار شما: {balance}",
  lowCredit: "⚠️ اعتبار کافی نیست؛ اول «🛒 خرید اعتبار».",
  batchRunning: "این دسته در حال ترجمه است.",
  cardCancelled: "✖️ لغو شد.",
  progress: "🔄 در حال ترجمه… {p}٪",
  fileCaption: "✅ {name}\n{done} از {lines} خط ترجمه شد",
  fileCaptionBack: "✅ {name}\n{done} از {lines} خط ترجمه شد · {back} اعتبار برگشت",
  fileFailed: "❌ {name}: ترجمه انجام نشد ({error}).\n{refund}",
  refundCredits: "اعتبار این فایل ({n}) برگشت داده شد.",
  refundPlan: "سهمیهٔ پلنِ این فایل برگشت داده شد.",
  serviceError: "خطای سرویس ترجمه",
  doneAll: "✅ ترجمه تمام شد: {ok} از {n} فایل",
  doneSome: "ترجمه تمام شد: {ok} از {n} فایل",
  doneFoot: "اعتبار فعلی: {b} · دانلود دوباره از «📚 کتابخانهٔ من»",
  glossView: "📖 <b>{name}</b>\n{terms} واژه · {chars} شخصیت\n\n{list}",
  glossEmpty: "(خالی)",
  glossCreated: "مجموعهٔ «{name}» ساخته شد.",
  glossBad: "این فایل یا متن خوانده نشد. «term = ترجمه» در هر خط، یا فایل JSON/CSV بستهٔ مجموعه بفرستید.",
  glossNoTerms: "واژه‌ای پیدا نشد. قالب هر خط: «term = ترجمه»",
  glossUpdated: "✅ واژه‌نامهٔ «{name}» به‌روز شد: {terms} واژه و {chars} شخصیت ({added} مورد تازه).\nهنگام ترجمه از دکمهٔ «📖 واژه‌نامه» انتخابش کنید.",
  supEmpty: "متن پیام را بنویسید، یا «انصراف»."
};
TX.register("ui", "راهنماها، کارت ترجمه و پیشرفت", "ui.", UI, {
  giftStart: "هدیهٔ شروع ({n})", termsText: "شرایط استفاده ({terms})", refPaid: "خرید دوست دعوت‌شده ({n})", priceLine: "قیمت هر خط ({n})", priceKchar: "قیمت هر ۱۰۰۰ نویسه ({n})",
  priceStt: "قیمت ویدیو/صدا ({src} {fa})", buyInfo: "زیر فهرست بسته‌های Stars ({b} {price})", glossFileHint: "فایل واژه‌نامه بدون انتخاب مجموعه",
  guideTr: "راهنمای ترجمهٔ زیرنویس ({maxKb} {maxLines} {maxFiles} {price} {min} {mult} {balance} {settings})", guideTrLine: "راهنما: قیمت هر خط ({n})", guideTrKchar: "راهنما: قیمت هر ۱۰۰۰ نویسه ({n})",
  guideTrMult: "راهنما: ضریب مدل ({mult})", guideSt: "راهنمای ویدیو/صدا ({maxMb} {maxMin} {price} {priceFa} {mult} {balance} {output} {lang} {settings} {warn})", guideStMult: "راهنمای ویدیو: ضریب مدل ({mult})",
  guideStSettings: "راهنمای ویدیو: خط تنظیمات ترجمه ({settings})", guideStOff: "راهنمای ویدیو: خاموش", guideSttNotReady: "راهنمای ویدیو: گفتار به متن آماده نیست",
  guideSettings: "خط تنظیمات (لحن، مدل، واژه‌نامه) ({tone} {model} {mult} {gloss})", guideMult: "ضریب مدل در خط تنظیمات ({mult})", guideNoGloss: "بدون واژه‌نامه (در خط تنظیمات)",
  outFa: "خروجی: فارسی + اصلی", outSrc: "خروجی: فقط زبان اصلی", batchOne: "کارت ترجمه: عنوان (HTML)", batchMany: "کارت ترجمهٔ گروهی: عنوان ({n}، HTML)", batchFile: "کارت ترجمه: هر فایل ({name} {lines} {cost})",
  cardTone: "کارت: لحن ({tone} {hint}، HTML)", cardModel: "کارت: مدل ({model})", cardGloss: "کارت: واژه‌نامه ({gloss})", cardNorm: "کارت: یکدست‌سازی ({state})", on: "روشن", off: "خاموش", noGloss: "بدون واژه‌نامه (در کارت)",
  byPlan: "پرداخت از پلن ({plan})", planWhy: "چرا پلن پرداخت نمی‌کند ({why})", batchCost: "کارت: هزینه ({cost} {balance}، HTML)", lowCredit: "اعتبار کافی نیست (در کارت)", batchRunning: "دسته در حال ترجمه",
  cardCancelled: "کارت لغو شد", progress: "پیشرفت ترجمه ({p})", fileCaption: "توضیح فایل ترجمه‌شده ({name} {done} {lines})", fileCaptionBack: "توضیح فایل با اعتبار برگشتی ({name} {done} {lines} {back})",
  fileFailed: "ترجمهٔ یک فایل انجام نشد ({name} {error} {refund})", refundCredits: "اعتبار فایل برگشت ({n})", refundPlan: "سهمیهٔ پلن برگشت", serviceError: "خطای سرویس (پیش‌فرض)",
  doneAll: "پایان ترجمه، همه ({ok} {n})", doneSome: "پایان ترجمه، بعضی ({ok} {n})", doneFoot: "پایان ترجمه: اعتبار فعلی ({b})", glossView: "صفحهٔ یک واژه‌نامه ({name} {terms} {chars} {list}، HTML)",
  glossEmpty: "واژه‌نامهٔ خالی", glossCreated: "مجموعه ساخته شد ({name})", glossBad: "واژه‌نامه خوانده نشد", glossNoTerms: "واژه‌ای پیدا نشد", glossUpdated: "واژه‌نامه به‌روز شد ({name} {terms} {chars} {added})",
  supEmpty: "پیام پشتیبانی خالی"
});
/* the buttons of the guides, the cards, the library and the glossaries ({label} in «selected» is the chosen item) */
const UI_BTN = {
  back: "↩️ بازگشت", selected: "✓ {label}", toneMenu: "🎭 لحن: {tone}", modelMenu: "🤖 {model}", modelNone: "🤖 مدل", model: "{title}", modelMult: "{title} (×{mult})",
  glossMenu: "📖 {name}", glossNone: "📖 واژه‌نامه", noGloss: "بدون واژه‌نامه", normOn: "✅ یکدست‌سازی", normOff: "⬜ یکدست‌سازی", modeFa: "🇮🇷 فارسی + اصلی", modeSrc: "📝 فقط زبان اصلی",
  langMenu: "🗣 زبان گفتار: {lang}", cancelJob: "✖️ لغو", start: "▶️ شروع ترجمه ({cost} اعتبار)", startPlan: "▶️ شروع ترجمه (از پلن)", pkg: "⭐ {stars} ← {credits} اعتبار",
  pkgTitled: "⭐ {stars} ← {credits} اعتبار ({title})", libDone: "⬇️ {name} · {lines} خط", libFailed: "❌ {name} · {lines} خط", libWait: "⏳ {name} · {lines} خط", libInfo: "ℹ️ جزئیات", newer: "« جدیدتر", older: "قدیمی‌تر »",
  glossItem: "{name} ({terms} واژه، {chars} شخصیت)", glossNew: "➕ مجموعهٔ تازه", glossAdd: "➕ افزودن واژه یا فایل", glossExport: "⬇️ خروجی JSON", glossDelete: "🗑 حذف", admin: "🛠 مدیریت", panel: "🌐 پنل وب"
};
TX.register("uibtn", "دکمه‌های راهنما، کارت‌ها، کتابخانه و واژه‌نامه", "ui.btn.", UI_BTN, {
  back: "بازگشت", selected: "نشان گزینهٔ انتخاب‌شده ({label})", toneMenu: "دکمهٔ لحن ({tone})", modelMenu: "دکمهٔ مدل ({model})", modelNone: "دکمهٔ مدل (بی‌مدل)", model: "هر مدل در فهرست ({title})",
  modelMult: "هر مدل با ضریب ({title} {mult})", glossMenu: "دکمهٔ واژه‌نامه ({name})", glossNone: "دکمهٔ واژه‌نامه (بی‌واژه‌نامه)", noGloss: "گزینهٔ بدون واژه‌نامه", normOn: "یکدست‌سازی روشن", normOff: "یکدست‌سازی خاموش",
  modeFa: "خروجی فارسی + اصلی", modeSrc: "خروجی فقط زبان اصلی", langMenu: "دکمهٔ زبان گفتار ({lang})", cancelJob: "لغو کارت", start: "شروع ترجمه ({cost})", startPlan: "شروع ترجمه از پلن",
  pkg: "بستهٔ Stars ({stars} {credits})", pkgTitled: "بستهٔ Stars با نام ({stars} {credits} {title})", libDone: "کتابخانه: آماده ({name} {lines})", libFailed: "کتابخانه: ناموفق ({name} {lines})",
  libWait: "کتابخانه: در جریان ({name} {lines})", libInfo: "کتابخانه: جزئیات کار (گزارش، قالب‌ها، اجرای دوباره)", newer: "کتابخانه: جدیدتر", older: "کتابخانه: قدیمی‌تر", glossItem: "هر مجموعه ({name} {terms} {chars})", glossNew: "مجموعهٔ تازه", glossAdd: "افزودن واژه",
  glossExport: "خروجی JSON", glossDelete: "حذف مجموعه", admin: "مدیریت (فقط ادمین)", panel: "پنل وب (فقط ادمین)"
});
/* the tones: their names (buttons and cards) and the short description on the card; the prompts stay in zf-prompt.js */
TX.register("tone", "نام لحن‌ها", "tone.btn.", Object.fromEntries(Object.entries(ZLLM.TONES).map(([k, v]) => [k, v.fa])), Object.fromEntries(Object.entries(ZLLM.TONES).map(([k, v]) => [k, v.fa + " (" + k + ")"])));
TX.register("tonehint", "توضیح لحن‌ها (روی کارت)", "tone.hint.", Object.fromEntries(Object.entries(ZLLM.TONES).map(([k, v]) => [k, v.h || ""])), Object.fromEntries(Object.entries(ZLLM.TONES).map(([k, v]) => [k, v.fa + " (" + k + ")"])));
const TONE_ORDER = ["natural", "colloquial", "tehrani", "formal", "cinematic", "humor", "teen", "anime", "kids", "dub", "literary", "news", "edu"];
function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
function fmt(s, o) { return String(s).replace(/\{(\w+)\}/g, (m, k) => (o[k] != null ? o[k] : m)); }
function bar(p) { const n = Math.round(Math.max(0, Math.min(1, p)) * 10); return "▓".repeat(n) + "░".repeat(10 - n); }
function nowS() { return Math.floor(Date.now() / 1000); }
function jobId() { return "j" + crypto.randomBytes(6).toString("hex"); }

class App {
  constructor({ cfg, store, tg, fetch: f, log }) {
    this.cfg = cfg;
    this.log = log || ((...a) => console.log(new Date().toISOString(), ...a));
    this.store = store || new Store(require("node:path").join(cfg.dataDir, "bot.db"));
    this.settings = new Settings(this.store, cfg);
    this.tg = tg || new Tg({ token: cfg.token, base: cfg.botApi, fetch: f });
    this.fetch = f || globalThis.fetch;
    this.billing = new Billing({ store: this.store, settings: this.settings, tg: this.tg, admins: cfg.admins, log: this.log });
    this.engine = new Engine({ store: this.store, settings: this.settings, fetch: this.fetch, log: this.log, isAdmin: (uid) => this.isAdmin(uid) });
    this.uploader = new Uploader({ store: this.store, settings: this.settings, tg: this.tg, cfg, log: this.log });
    this.stt = new SttEngine({ settings: this.settings, engine: this.engine, fetch: this.fetch, dataDir: cfg.dataDir, log: this.log });
    this.media = new MediaFlow(this);
    this.admin = new Admin(this);
    /* the user each update is for: texts fill {name}, {balance}… for them (texts.js GLOBAL) */
    this.als = new AsyncLocalStorage();
    this.texts = new TX.Texts(this.settings, () => this.textCtx());
    this.payments = new Payments({ store: this.store, settings: this.settings, wallet: this.settings.wallet, plans: this.settings.plans, log: this.log });
    this.paybot = new PayBot(this);
    this.options = new Options(this);
    this.jobLog = new JobLog(this.store);
    this.jobScreens = new JobScreens(this);
    this.users = new Users(this);
    this.tickets = new Tickets(this);
    this.broadcasts = new Broadcasts(this);
    this.gates = new Gates(this);
    this.admins = new Admins(this);
    this.admins.sync();
    this.billing.texts = this.texts;
    this.me = null;
    this.queues = new Map();   // user id → promise chain
    this.state = new Map();    // user id → {kind, …} waiting for a text/file from that user
    this.running = new Map();  // batch id → {cancel}: a running subtitle batch (the «لغو» button and the job screen's cancel)
    this.bg = new Set();       // background work (tests wait for it)
  }
  isAdmin(uid) { return this.cfg.admins.includes(Number(uid)); }
  /* phase 4C: an admin's permission (admins.js); the owner has every one */
  can(uid, perm) { return this.admins.can(uid, perm); }
  textCtx() {
    const c = this.als.getStore(), u = c && c.uid ? this.store.user(c.uid) : null;
    if (!u) return null;
    return { name: u.first_name || (u.username ? "@" + u.username : ""), username: u.username ? "@" + u.username : "", id: String(u.id), balance: fa(u.credits), wallet: fa(u.wallet || 0), bot: this.username ? "@" + this.username : "" };
  }
  /* a user-facing text or button label: the admin's version from the panel, else the default (texts.js) */
  t(key, vars) { return this.texts.get(key, vars); }
  /* the names the admin edits for a tone, a spoken language and a model's button; «✓» around the chosen one */
  toneName(k) { return this.t("tone.btn." + (ZLLM.TONES[k] ? k : "natural")); }
  toneHint(k) { return this.t("tone.hint." + (ZLLM.TONES[k] ? k : "natural")); }
  langName(code) { const k = "lang.btn." + code; return TX.REG.has(k) ? this.t(k) : code; }
  sel(on, label) { return on ? this.t("ui.btn.selected", { label }) : label; }
  modelLabel(x) { return x.mult !== 1 ? this.t("ui.btn.modelMult", { title: x.title, mult: fa(x.mult) }) : this.t("ui.btn.model", { title: x.title }); }
  /* the rows of a tone / model / glossary picker; P is the callback prefix, cur the current values */
  toneKb(P, cur, back) { return TONE_ORDER.map((k) => ({ text: this.sel(cur === k, this.toneName(k)), callback_data: P + "t:" + k })).reduce((rows, x, i) => { if (i % 3 === 0) rows.push([]); rows[rows.length - 1].push(x); return rows; }, []).concat([back]); }
  modelKb(P, uid, cur, back) { return this.engine.models(uid).map((x) => [{ text: this.sel(cur === x.id, this.modelLabel(x)), callback_data: P + "m:" + x.id }]).concat([back]); }
  seriesKb(P, uid, cur, back) { return [[{ text: this.sel(!cur, this.t("ui.btn.noGloss")), callback_data: P + "s:0" }]].concat(this.store.all("SELECT id,name FROM series WHERE user_id=? ORDER BY id DESC LIMIT 20", uid).map((x) => [{ text: this.sel(cur === x.id, x.name), callback_data: P + "s:" + x.id }])).concat([back]); }
  /* the option buttons shared by the guide and the cards: tone, model, glossary, spelling normalization */
  optRows(P, toneId, mdl, ser, norm) {
    return [[{ text: this.t("ui.btn.toneMenu", { tone: this.toneName(toneId) }), callback_data: P + "tm" }, { text: mdl ? this.t("ui.btn.modelMenu", { model: mdl.title }) : this.t("ui.btn.modelNone"), callback_data: P + "mm" }],
      [{ text: ser ? this.t("ui.btn.glossMenu", { name: ser.name }) : this.t("ui.btn.glossNone"), callback_data: P + "sm" }, { text: this.t(norm ? "ui.btn.normOn" : "ui.btn.normOff"), callback_data: P + "n" }]];
  }
  backBtn(data) { return { text: this.t("ui.btn.back"), callback_data: data }; }
  /* target languages (the admin's list): the name users see, the name the model reads, right-to-left */
  targetName(code) { if (code === "synced") return this.t("job.synced"); const x = this.settings.features.target(code); return x ? x.name : code === "fa" ? this.langName("fa") : String(code); }
  targetEn(code) { const x = this.settings.features.target(code); return x ? x.en : ZLLM.targetName(code); }
  /* ---------- per-plan / per-user models and quality (planconf.js) ---------- */
  get planconf() { return this.settings.planconf; }
  /* the resolved models and quality for uid's job with card options o (sub: the subscription that pays, when known) */
  rcFor(uid, o, sub) { return this.planconf.resolve(uid, { opts: o, sub }); }
  /* the translation model a card shows and prices: the resolved one, in Engine.models' shape */
  effModel(uid, o, rc) {
    const r = (rc || this.rcFor(uid, o)).models.translate;
    return r ? Object.assign({}, r) : this.engine.model(o && o.model, uid);
  }
  /* what a plan check needs to know about the model: only a model the user picked is checked against the plan's list */
  needModel(rc) { const t = rc.models.translate; return t && t.src === "user_choice" ? t.id : null; }
  /* the job log lines of a resolved configuration: the models used, and every configured model that was skipped */
  logResolved(jid, rc) {
    const R = require("./planconf").ROLES;
    const list = Object.keys(R).filter((r) => rc.models[r]).map((r) => this.t("job.role_" + r) + ": " + rc.models[r].title).join(" · ");
    if (list) this.jobLog.add(jid, this.t("job.log_models", { list }));
    for (const f of rc.fb || []) {
      this.jobLog.add(jid, this.t("job.log_modelFb", { role: this.t("job.role_" + f.role), from: f.from, to: f.to || this.t("job.noModel") }));
      this.log("planconf: job", jid, "role", f.role, "model", f.from, "is not usable (removed, off or wrong role) →", f.to || "none");
    }
  }
  targetRtl(code) { const x = this.settings.features.target(code); return x ? !!x.rtl : ZLLM.targetRtl(code); }
  /* the ASS style of a downloaded .ass (the burn-in style at 1080p) */
  assStyle() { const s = this.settings, h = 1080; return { font: String(s.get("burn_font") || "Noto Sans Arabic"), size: Math.round(h * (Number(s.get("burn_font_size")) || 5) / 100), outline: Number(s.get("burn_outline")) || 0, margin: Math.round(h * (Number(s.get("burn_margin")) || 0) / 100), width: 1920, height: h }; }
  get username() { return (this.me && this.me.username) || ""; }
  async init() {
    this.me = await this.tg.call("getMe");
    this.uploader.username = this.me.username;
    /* once per process: a new token from the panel restarts the bot side, not the jobs already running */
    if (!this.recovered) {
      this.recovered = true;
      this.recover();
      /* nothing survives a restart in DATA_DIR/tmp (a resumed video job downloads its file again) */
      const n = cleanTmp(this.cfg.dataDir);
      if (n) this.log("temp folders removed:", n);
      this.resumeAll();
      /* broadcasts: a running one goes on from its next pending user, a due schedule starts */
      this.broadcasts.startTimer();
      this.broadcasts.tick();
      this.stt.whisperAvailable().catch(() => {});
      require("./features").probeBurn().catch(() => {});
    }
    return this.me;
  }
  /* jobs cut by a restart: with job_resume on, a subtitle batch runs again from its stored input (charged once; files
     already done are kept) at most job_resume_max times; otherwise — or past that — the job fails and its credits and
     quota come back. Video/audio jobs: MediaFlow.recover. */
  failJob(j, why, status) {
    const s = this.store, st = status === "cancelled" ? "cancelled" : "failed";
    s.tx(() => {
      const back = j.cost - j.refunded;
      s.run("UPDATE jobs SET status=?, error=?, refunded=cost, finished_at=? WHERE id=?", st, why || "restart", nowS(), j.id);
      if (back > 0) s.addCredits(j.user_id, back, st === "cancelled" ? "refund_cancel" : "refund_restart", j.id, true);
      this.settings.plans.release("job:" + j.id); this.settings.plans.release("job:" + j.id + ":extra");
    });
    this.jobLog.add(j.id, st === "cancelled" ? this.t("job.log_cancelled") : this.t("job.log_failed", { error: why || "restart" }));
  }
  /* a blocked user (not an admin): their jobs are not resumed after a restart */
  bannedNow(uid) { const u = this.store.user(uid); return !!(u && u.banned && !this.isAdmin(uid)); }
  /* a user was blocked: their queued (not started) jobs are cancelled with a refund, their open cards closed, and a
     restart will not resume them → the ids of the cancelled jobs */
  cancelQueuedOf(uid, who, why) {
    const s = this.store, ids = [];
    for (const j of s.all("SELECT * FROM jobs WHERE user_id=? AND status='queued'", uid)) {
      if (j.source === "stt") {
        const m = s.get("SELECT id FROM media WHERE job_id=?", j.id), r = m && this.media.running.get(m.id);
        if (r) { r.cancel = true; ids.push(j.id); continue; }
      }
      const done = s.tx(() => {
        const r = s.run("UPDATE jobs SET status='cancelled', error=?, refunded=cost, finished_at=? WHERE id=? AND status='queued'", why || "banned", nowS(), j.id);
        if (!r.changes) return false;
        const back = j.cost - j.refunded;
        if (back > 0) s.addCredits(j.user_id, back, "refund_cancel", j.id, true);
        this.settings.plans.release("job:" + j.id); this.settings.plans.release("job:" + j.id + ":extra");
        if (j.source === "stt") s.run("UPDATE media SET status='cancelled', path=NULL WHERE job_id=? AND status IN ('queued','running')", j.id);
        return true;
      });
      if (done) { this.jobLog.add(j.id, this.t("job.log_cancelled")); ids.push(j.id); }
    }
    s.run("UPDATE batches SET status='cancelled' WHERE user_id=? AND status='open'", uid);
    s.run("UPDATE media SET status='cancelled', path=NULL WHERE user_id=? AND status='open'", uid);
    if (ids.length && this.settings.audit) this.settings.audit.log(who, "user.jobs_cancel", String(uid), undefined, { jobs: ids, why: why || "banned" });
    return ids;
  }
  recover() {
    const s = this.store, resume = this.settings.get("job_resume") !== false, max = Number(this.settings.get("job_resume_max"));
    const cut = s.all("SELECT * FROM jobs WHERE status IN ('queued','running') AND source IN ('bot','api')");
    const byBatch = new Map();
    for (const j of cut) {
      const inp = j.source === "bot" && j.batch_id ? this.jobLog.input(j.id) : null;
      if (this.bannedNow(j.user_id)) { this.failJob(j, "banned", "cancelled"); continue; }
      if (resume && inp && j.attempts < (Number.isFinite(max) ? max : 2) && j.chat_id) {
        s.run("UPDATE jobs SET status='queued', attempts=attempts+1 WHERE id=?", j.id);
        if (!byBatch.has(j.batch_id)) byBatch.set(j.batch_id, []);
        byBatch.get(j.batch_id).push(j);
      } else this.failJob(j, "restart");
    }
    s.run("UPDATE batches SET status='failed' WHERE status='running' AND id NOT IN (" + ([...byBatch.keys()].map(Number).join(",") || "0") + ")");
    this.resuming = [...byBatch.entries()];
    this.media.recover();
  }
  /* after init: the batches recover() kept run again (the progress message is the old card, edited in place) */
  resumeAll() {
    for (const [bid, jobs] of this.resuming || []) {
      const b = this.store.get("SELECT * FROM batches WHERE id=?", bid);
      if (!b) { jobs.forEach((j) => this.failJob(j, "restart")); continue; }
      const all = this.store.all("SELECT * FROM jobs WHERE batch_id=? ORDER BY rowid", bid);
      const drafts = all.map((j) => ({ id: j.draft_id, jobId: j.id, name: j.name, lines: j.lines, chars: j.chars }));
      const v = { drafts, costs: all.map((j) => j.cost), opts: JSON.parse(all[0].opts || b.opts || "{}"), batch: b, rc: all[0].resolved ? JSON.parse(all[0].resolved) : null };
      const att = Math.max(...jobs.map((j) => j.attempts + 1));
      this.track(this.runBatch(bid, all[0].chat_id, all[0].msg_id, v, att).catch((e) => this.log("resume batch", bid, e && e.message)));
    }
    this.resuming = [];
    this.media.resumeAll();
  }
  track(p) { this.bg.add(p); p.finally(() => this.bg.delete(p)); return p; }
  /* sending a finished job's files to the chat: for a job started in the mini app («app») a failure is logged, not thrown */
  async deliver(src, fn) {
    if (src !== "app") return fn();
    try { return await fn(); } catch (e) { this.log("deliver to chat:", e && e.message); return null; }
  }
  async idle() { while (this.bg.size) await Promise.allSettled([...this.bg]); }
  /* every message the bot sends carries a way back: «↩️ منو» unless it has its own buttons (extra.noMenu: none at all) */
  send(chatId, text, extra) {
    const o = Object.assign({ chat_id: chatId, text, disable_web_page_preview: true }, extra || {});
    if (o.noMenu) delete o.noMenu; else if (!o.reply_markup) o.reply_markup = this.backKb();
    return this.tg.call("sendMessage", o);
  }
  async edit(chatId, msgId, text, extra) {
    try { return await this.tg.call("editMessageText", Object.assign({ chat_id: chatId, message_id: msgId, text, disable_web_page_preview: true }, extra || {})); }
    catch (e) { if (!notModified(e)) throw e; return null; }
  }
  priceText() {
    const s = this.settings;
    const sub = s.get("price_mode") === "kchar" ? this.t("ui.priceKchar", { n: fa(s.get("price_per_kchar")) }) : this.t("ui.priceLine", { n: fa(s.get("price_per_line")) });
    if (s.get("stt_enabled") === false) return sub;
    return sub + "\n" + this.t("ui.priceStt", { src: fa(s.get("stt_price_min")), fa: fa(s.get("stt_tr_price_min")) });
  }
  termsText() { return this.t("ui.termsText", { terms: this.settings.get("terms") }); }

  /* ---------- updates ---------- */
  handleUpdate(u) {
    /* Telegram waits only 10 s for the pre-checkout answer: never behind the user's queue */
    if (u.pre_checkout_query) return this.billing.preCheckout(u.pre_checkout_query).catch((e) => this.log("pre_checkout", e && e.message));
    const from = (u.message && u.message.from) || (u.callback_query && u.callback_query.from) || (u.pre_checkout_query && u.pre_checkout_query.from);
    const key = from ? from.id : 0;
    const prev = this.queues.get(key) || Promise.resolve();
    const p = prev.then(() => this.als.run({ uid: key }, () => this.route(u))).catch((e) => this.log("update", u.update_id, "error:", e && (e.stack || e.message || e)));
    this.queues.set(key, p);
    p.finally(() => { if (this.queues.get(key) === p) this.queues.delete(key); });
    return p;
  }
  async route(u) {
    if (u.pre_checkout_query) return this.billing.preCheckout(u.pre_checkout_query);
    if (u.callback_query) return this.onCallback(u.callback_query);
    const m = u.message;
    if (!m || !m.from || !m.chat || m.chat.type !== "private") return;
    const uid = m.from.id, text = String(m.text || "").trim();
    const { user, isNew } = this.store.touchUser(m.from);
    const lc = m.from.language_code ? String(m.from.language_code).slice(0, 16) : null;
    if (lc && user.lang !== lc) { this.store.run("UPDATE users SET lang=? WHERE id=?", lc, uid); user.lang = lc; }
    if (isNew) {
      const ref = /^\/start\s+ref_(\d+)/.exec(text);
      const sp = /^\/start(?:@\S+)?\s+(\S+)/.exec(text);
      this.store.run("UPDATE users SET src=? WHERE id=?", ref ? "ref:" + ref[1] : sp ? (links.parseCode(this.cfg.linkSecret, sp[1], 0) ? "link" : /^adm_/.test(sp[1]) ? "admin-invite" : "start:" + sp[1].slice(0, 60)) : "direct", uid);
      const w = this.billing.welcomeNew(uid, ref ? Number(ref[1]) : null);
      this.gates.onNew(uid);
      if (w.trial || w.refBonus) await this.send(uid, this.t("ui.giftStart", { n: fa(w.trial + w.refBonus) }), { noMenu: true }); // the menu comes right after
    }
    if (m.successful_payment) return this.onPaid(m);
    const cmd = text.startsWith("/") ? text.split(/\s+/)[0].split("@")[0].toLowerCase() : "";
    const arg = cmd ? text.slice(text.indexOf(cmd) + cmd.length).replace(/^@\S+/, "").trim() : "";
    /* an admin invite (admins.js): t.me/<bot>?start=adm_<code>, before the gates (a new admin is not held by them) */
    if (cmd === "/start" && /^adm_[A-Za-z0-9_-]{16,40}$/.test(arg)) { const r = this.admins.redeem(uid, arg.slice(4)); return this.send(uid, r.text, r.ok ? { reply_markup: this.menuKb(uid) } : {}); }
    if (user.banned && !this.isAdmin(uid)) {
      const st0 = this.state.get(uid), sup = cmd === "/paysupport" || cmd === "/support" || (!cmd && st0 && (st0.kind === "paysupport" || st0.kind === "ticket"));
      if (!(cmd === "/terms" && this.users.banAllows("terms")) && !(sup && this.users.banAllows("support"))) return this.send(uid, this.users.bannedText(user), { noMenu: true });
    }
    /* maintenance, approval, rules, mandatory channels (gates.js); support and the terms stay open behind them */
    const st1 = this.state.get(uid), sup1 = ["/paysupport", "/support", "/terms"].includes(cmd) || (!cmd && st1 && (st1.kind === "paysupport" || st1.kind === "ticket"));
    if (await this.gates.guard(uid, { arg: cmd === "/start" ? arg : "", support: sup1 })) return;
    if (cmd) this.state.delete(uid);
    if (this.isAdmin(uid) && (await this.admin.onMessage(m, cmd, arg))) return;
    if (cmd === "/start") {
      if (arg && !/^ref_\d+$/.test(arg)) return this.uploader.deliver(uid, arg);
      return this.showMenu(uid);
    }
    if (cmd === "/menu") return this.showMenu(uid);
    if (cmd === "/help") return this.send(uid, this.t("help"), { reply_markup: this.backKb() });
    if (cmd === "/terms") return this.send(uid, this.termsText(), { reply_markup: this.backKb() });
    if (cmd === "/paysupport") return this.paySupport(m, arg);
    if (cmd === "/support") return this.support(m, arg);
    if (cmd === "/balance") return this.send(uid, this.balanceText(uid), { reply_markup: this.balanceKb() });
    if (cmd === "/buy") return this.showBuy(uid);
    if (cmd === "/invite") return this.send(uid, this.inviteText(uid), { reply_markup: this.backKb() });
    if (cmd === "/my") return this.showLibrary(uid, 0);
    if (cmd === "/glossary") return this.showGlossary(uid);
    if (cmd === "/cancel") { this.state.delete(uid); return this.send(uid, this.t("cancelled")); }
    const st = this.state.get(uid);
    if (st) return this.onState(m, st);
    if (m.photo && this.paybot.openOrderFor(uid)) return this.paybot.onReceipt(m, null); // a receipt sent without pressing «ارسال رسید»
    if (stt.mediaOf(m)) return this.media.onMedia(m);
    if (m.document) return this.onDocument(m);
    if (cmd) return this.send(uid, this.t("unknown"));
    return this.send(uid, this.t("unknown"));
  }

  /* ---------- the inline menu (instead of typing commands) ---------- */
  menuKb(uid) {
    const B = (k) => this.t("btn." + k);
    const kb = [[{ text: B("translate"), callback_data: "w:tr" }]];
    if (this.settings.get("stt_enabled") !== false) kb.push([{ text: B("media"), callback_data: "w:st" }]);
    const sell = [];
    if (this.settings.plans.list(true).length) sell.push({ text: B("plans"), callback_data: "p:l" });
    sell.push({ text: B("wallet"), callback_data: "p:wal" });
    kb.push(sell,
      [{ text: B("library"), callback_data: "u:my" }, { text: B("balance"), callback_data: "u:bal" }],
      this.settings.get("pay_stars_enabled") !== false ? [{ text: B("buy"), callback_data: "buyl" }, { text: B("invite"), callback_data: "u:inv" }] : [{ text: B("invite"), callback_data: "u:inv" }],
      [{ text: B("glossary"), callback_data: "u:gl" }, { text: B("help"), callback_data: "u:help" }],
      [{ text: this.t("sup.btn.menu"), callback_data: "u:tk" }],
      [{ text: B("terms"), callback_data: "u:terms" }, { text: B("support"), callback_data: "u:sup" }]
    );
    if (this.isAdmin(uid)) {
      const row = [{ text: this.t("ui.btn.admin"), callback_data: "a:main" }];
      if (/^https:\/\//.test(this.cfg.publicUrl || "")) row.push({ text: this.t("ui.btn.panel"), url: this.cfg.publicUrl + "/admin" });
      kb.push(row);
    }
    return { inline_keyboard: kb };
  }
  backKb() { return { inline_keyboard: [[{ text: this.t("btn.menu"), callback_data: "u:menu" }]] }; }
  balanceKb() { return { inline_keyboard: [[{ text: this.t("btn.buy"), callback_data: "buyl" }, { text: this.t("btn.invite"), callback_data: "u:inv" }], [{ text: this.t("btn.menu"), callback_data: "u:menu" }]] }; }
  balanceText(uid) { return fmt(this.t("balance"), { b: fa(this.store.user(uid).credits), price: this.priceText() }); }
  inviteText(uid) { return fmt(this.t("invite"), { link: "https://t.me/" + this.username + "?start=ref_" + uid, n: fa(this.settings.get("ref_bonus_new")), r: fa(this.settings.get("ref_bonus")) }) + this.gates.inviteStats(uid); }
  showMenu(uid, msg) {
    const text = this.settings.get("welcome") || this.t("welcome"), extra = { reply_markup: this.menuKb(uid) };
    return msg ? this.edit(msg.chat.id, msg.message_id, text, extra) : this.send(uid, text, extra);
  }
  /* u:<act> — the menu's buttons; a screen is edited in place, a file or invoice comes as a new message */
  async onMenuCb(q, act, ans) {
    const uid = q.from.id, msg = q.message;
    await ans();
    const show = (text, kb) => (msg ? this.edit(msg.chat.id, msg.message_id, text, { reply_markup: kb }) : this.send(uid, text, { reply_markup: kb }));
    if (act === "menu") { this.state.delete(uid); return this.showMenu(uid, msg); }
    if (act === "bal") return show(this.balanceText(uid), this.balanceKb());
    if (act === "inv") return show(this.inviteText(uid), this.backKb());
    if (act === "help") return show(this.t("help"), this.backKb());
    if (act === "terms") return show(this.termsText(), this.backKb());
    if (act === "my") return this.showLibrary(uid, 0, msg);
    if (act === "gl") return this.showGlossary(uid, msg);
    if (act === "tk") { const sc = this.tickets.screen(uid); if (sc.ask) this.state.set(uid, { kind: "ticket" }); return show(sc.text, sc.kb); }
    if (act === "sup") { this.state.set(uid, { kind: "paysupport" }); return show(fmt(this.t("supAsk"), { text: this.settings.get("support") }), { inline_keyboard: [[{ text: this.t("btn.cancel"), callback_data: "u:menu" }]] }); }
  }

  /* ---------- the guided start of the two main jobs (w:tr subtitle translation, w:st video/audio → subtitle) ----------
     A short screen says what to send, the limits and the price (from settings), the user's credit, and lets them set the
     options the cards already have; the choices are saved as the user's prefs (the same ones the batch/media cards
     start from) and a waiting state takes the next file. A file sent without the guide works as before. */
  guideCancelKb() { return { inline_keyboard: [[{ text: this.t("btn.cancel"), callback_data: "w:x" }, { text: this.t("btn.menu"), callback_data: "u:menu" }]] }; }
  guideView(uid, kind, sub) {
    const s = this.settings, p = this.store.prefs(uid), bal = fa(this.store.user(uid).credits);
    const toneId = ZLLM.TONES[p.tone] ? p.tone : "natural";
    const mdl = this.effModel(uid, { model: p.model, mp: p.mp }), modelId = mdl ? mdl.id : s.get("default_model");
    const ser = p.series ? this.store.get("SELECT name FROM series WHERE id=? AND user_id=?", p.series, uid) : null;
    const norm = p.norm !== false;
    const P = "w:" + kind + ":", back = [this.backBtn(P + "bk")];
    const grid = (items) => items.reduce((rows, x, i) => { if (i % 3 === 0) rows.push([]); rows[rows.length - 1].push(x); return rows; }, []);
    if (sub === "tone") return { kb: this.toneKb(P, toneId, back) };
    if (sub === "model") return { kb: this.modelKb(P, uid, modelId, back) };
    if (sub === "series") return { kb: this.seriesKb(P, uid, p.series, back) };
    const sttLang = p.sttLang || s.get("stt_lang") || "auto";
    if (sub === "lang") return { kb: grid(LANGS.map(([k]) => ({ text: this.sel(sttLang === k, this.langName(k)), callback_data: P + "l:" + k }))).concat([back]) };
    const trRows = this.optRows(P, toneId, mdl, ser, norm);
    const settings = this.t("ui.guideSettings", { tone: this.toneName(toneId), model: mdl ? mdl.title : "—", mult: mdl && mdl.mult !== 1 ? this.t("ui.guideMult", { mult: fa(mdl.mult) }) : "", gloss: ser ? ser.name : this.t("ui.guideNoGloss") });
    let text, kb;
    if (kind === "tr") {
      const price = s.get("price_mode") === "kchar" ? this.t("ui.guideTrKchar", { n: fa(s.get("price_per_kchar")) }) : this.t("ui.guideTrLine", { n: fa(s.get("price_per_line")) });
      text = this.t("ui.guideTr", { maxKb: fa(s.get("max_file_kb")), maxLines: fa(s.get("max_lines")), maxFiles: fa(s.get("max_batch_files")), price, min: fa(s.get("min_cost")),
        mult: mdl && mdl.mult !== 1 ? this.t("ui.guideTrMult", { mult: fa(mdl.mult) }) : "", balance: bal, settings });
      kb = trRows;
    } else {
      if (s.get("stt_enabled") === false) return { text: this.t("ui.guideStOff"), kb: [[{ text: this.t("btn.menu"), callback_data: "u:menu" }]] };
      const faMode = (p.sttMode || "fa") === "fa", langName = this.langName(sttLang);
      text = this.t("ui.guideSt", { maxMb: fa(this.cfg.maxDownloadMb), maxMin: fa(this.planconf.view(this.rcFor(uid)).get("stt_max_min")), price: fa(s.get("stt_price_min")), priceFa: fa(s.get("stt_tr_price_min")),
        mult: mdl && mdl.mult !== 1 ? this.t("ui.guideStMult", { mult: fa(mdl.mult) }) : "", balance: bal, output: this.t(faMode ? "ui.outFa" : "ui.outSrc"), lang: langName,
        settings: faMode ? this.t("ui.guideStSettings", { settings }) : "", warn: this.stt.ready() ? "" : this.t("ui.guideSttNotReady") });
      kb = [[{ text: this.sel(faMode, this.t("ui.btn.modeFa")), callback_data: P + "md:fa" }, { text: this.sel(!faMode, this.t("ui.btn.modeSrc")), callback_data: P + "md:src" }],
        [{ text: this.t("ui.btn.langMenu", { lang: langName }), callback_data: P + "lm" }]];
      if (faMode) kb = kb.concat(trRows);
    }
    kb = kb.concat(this.guideCancelKb().inline_keyboard);
    return { text, kb };
  }
  /* kind "tr" | "st": the guide screen (a new message, or the menu message edited in place) + the waiting state */
  showGuide(uid, kind, msg) {
    const v = this.guideView(uid, kind);
    if (kind === "tr" || this.settings.get("stt_enabled") !== false) this.state.set(uid, { kind: kind === "tr" ? "want_sub" : "want_media" });
    const extra = { reply_markup: { inline_keyboard: v.kb } };
    return msg ? this.edit(msg.chat.id, msg.message_id, v.text, extra) : this.send(uid, v.text, extra);
  }
  /* w:tr · w:st · w:<kind>:<act>[:<val>] · w:x */
  async onGuideCb(q, d, ans) {
    const uid = q.from.id, msg = q.message, [kind, act, val] = d.split(":");
    if (kind === "x") {
      this.state.delete(uid);
      await ans(this.t("cancelled"));
      return msg ? this.edit(msg.chat.id, msg.message_id, this.t("guideCancelled"), { reply_markup: this.backKb() }) : this.send(uid, this.t("guideCancelled"), { reply_markup: this.backKb() });
    }
    if (kind !== "tr" && kind !== "st") return ans();
    await ans();
    if (!act || act === "bk") return this.showGuide(uid, kind, msg);
    const p = this.store.prefs(uid);
    let sub = null;
    if (act === "tm") sub = "tone"; else if (act === "mm") sub = "model"; else if (act === "sm") sub = "series"; else if (act === "lm" && kind === "st") sub = "lang";
    else if (act === "t" && ZLLM.TONES[val]) p.tone = val;
    else if (act === "m" && this.engine.models(uid).some((x) => x.id === val)) { p.model = val; p.mp = true; }
    else if (act === "s") { const id = Number(val) || 0; p.series = id && this.store.get("SELECT id FROM series WHERE id=? AND user_id=?", id, uid) ? id : 0; }
    else if (act === "n") p.norm = p.norm === false;
    else if (act === "md" && kind === "st" && (val === "fa" || val === "src")) p.sttMode = val;
    else if (act === "l" && kind === "st" && LANGS.some(([k]) => k === val)) p.sttLang = val;
    if (sub) {
      const kb = this.guideView(uid, kind, sub).kb, text = this.guideView(uid, kind).text;
      return msg ? this.edit(msg.chat.id, msg.message_id, text, { reply_markup: { inline_keyboard: kb } }) : this.send(uid, text, { reply_markup: { inline_keyboard: kb } });
    }
    this.store.setPrefs(uid, p);
    return this.showGuide(uid, kind, msg);
  }

  /* ---------- payments ---------- */
  /* msg: the menu message a button was on — the screen replaces it (one message instead of a new one per tap) */
  async showBuy(uid, msg) {
    const out = (text, extra) => (msg ? this.edit(msg.chat.id, msg.message_id, text, Object.assign({ reply_markup: this.backKb() }, extra || {})) : this.send(uid, text, extra));
    if (this.settings.get("pay_stars_enabled") === false) return out(this.t("noPkg"));
    const p = this.billing.packages();
    if (!p.length) return out(this.t("noPkg"));
    return out(this.t("buy") + "\n\n" + this.t("ui.buyInfo", { b: fa(this.store.user(uid).credits), price: this.priceText() }), {
      reply_markup: { inline_keyboard: p.map((x) => [{ text: this.t(x.title ? "ui.btn.pkgTitled" : "ui.btn.pkg", { stars: fa(x.stars), credits: fa(x.credits), title: x.title || "" }), callback_data: "buy:" + x.id }]).concat(msg ? [[{ text: this.t("btn.menu"), callback_data: "u:menu" }]] : []) }
    });
  }
  async onPaid(m) {
    const r = this.billing.paid(m);
    if (r.dup) return;
    if (r.plan) {
      await this.send(m.from.id, this.t("pay.starsPaid", { title: r.plan.title, until: fa(require("./jalali").jday(r.sub.endsAt)) }));
      for (const a of this.cfg.admins) { try { await this.send(a, "⭐ خرید پلن با Stars: «" + r.plan.title + "» " + fa(r.stars) + " Stars از " + (m.from.username ? "@" + m.from.username : m.from.id) + "\nشناسهٔ پرداخت: " + m.successful_payment.telegram_payment_charge_id); } catch { /* ok */ } }
      return;
    }
    await this.send(m.from.id, fmt(this.t("paid"), { c: fa(r.credits), b: fa(r.balance) }));
    if (r.refPaid) { try { await this.send(r.refPaid.to, this.t("ui.refPaid", { n: fa(r.refPaid.bonus) })); } catch { /* inviter left */ } }
    for (const a of this.cfg.admins) { try { await this.send(a, "⭐ پرداخت تازه: " + fa(r.stars) + " Stars از " + (m.from.username ? "@" + m.from.username : m.from.id) + " (" + fa(r.credits) + " اعتبار)\nشناسهٔ پرداخت: " + m.successful_payment.telegram_payment_charge_id); } catch { /* ok */ } }
  }
  /* payment support: a message (text, or a photo / file — a receipt screenshot) to a ticket of topic «payment»; the
     admins get it with the user's last Stars payments */
  async paySupport(m, arg) {
    const uid = m.from.id;
    if (!arg && !fileOf(m)) { this.state.set(uid, { kind: "paysupport" }); return this.send(uid, fmt(this.t("supAsk"), { text: this.settings.get("support") }), { reply_markup: { inline_keyboard: [[{ text: this.t("btn.cancel"), callback_data: "u:menu" }]] } }); }
    const pays = this.store.all("SELECT * FROM payments WHERE user_id=? ORDER BY id DESC LIMIT 5", uid);
    const extra = "پرداخت‌ها:\n" + (pays.map((p) => "• " + fa(p.stars) + "⭐ " + p.status + " " + p.charge_id).join("\n") || "—"); // admin-only
    let r;
    try { r = this.tickets.add(uid, Object.assign({}, m, { text: arg || m.caption || "" }), "payment"); } catch (e) { if (!e.user) throw e; return this.send(uid, e.message); }
    await this.tickets.notifyAdmins(r, m.from, extra);
    return this.send(uid, this.t("paySupportSent"), { reply_markup: this.backKb() });
  }
  /* /support [text]: the support screen (the open ticket, or the question), or a message straight to the ticket */
  async support(m, arg) {
    const uid = m.from.id;
    if (arg) return this.tickets.fromUser(Object.assign({}, m, { text: arg }));
    const sc = this.tickets.screen(uid);
    if (sc.ask) this.state.set(uid, { kind: "ticket" });
    return this.send(uid, sc.text, { reply_markup: sc.kb });
  }

  /* ---------- a subtitle file → the open batch ---------- */
  openBatch(uid, src = "bot") { return this.store.get("SELECT * FROM batches WHERE user_id=? AND status='open' AND COALESCE(src,'bot')=? ORDER BY id DESC LIMIT 1", uid, src); }
  /* the largest subtitle file uid may send (the plan's / user's max_file_kb) */
  subMaxBytes(uid) { return Number(this.planconf.view(this.rcFor(uid)).get("max_file_kb")) * 1024; }
  /* a subtitle file (bytes) → a draft in the user's open batch of that source («bot»: the chat's card, «app»: the mini
     app's) → {batch, draft} or {error: text, plans: true when a plan would help}. The same limits for both: the file
     size and line count (plan / user / settings), the plan's per-file rules, the batch size. */
  addDraft(uid, name, buf, size, chatId, src = "bot") {
    const lim = this.planconf.view(this.rcFor(uid));
    if (!subs.isSubName(name)) return { error: this.t("notSub") };
    if (size > Number(lim.get("max_file_kb")) * 1024) return { error: this.t("tooBig") };
    let cues;
    try { cues = subs.parse(subs.decode(buf)); } catch { return { error: this.t("notSub") }; }
    if (!cues.length) return { error: this.t("empty") };
    const maxL = Number(lim.get("max_lines"));
    if (cues.length > maxL) return { error: fmt(this.t("tooMany"), { n: fa(maxL) }) };
    /* the per-file limits of the user's plan (when a plan would pay for it) */
    const pe = this.settings.plans.decide(uid, { each: { max_file_kb: Math.ceil((size || 0) / 1024), max_lines: cues.length }, features: ["sub_translate"] }, { admin: this.isAdmin(uid) });
    if (pe.deny) return { error: pe.deny === "need_plan" ? this.t("pay.needPlan") : "⚠️ " + pe.deny, plans: true };
    let b = this.openBatch(uid, src);
    if (b && nowS() - b.created_at > 6 * 3600) { this.store.run("UPDATE batches SET status='cancelled' WHERE id=?", b.id); b = null; }
    if (b && this.store.get("SELECT COUNT(*) AS n FROM drafts WHERE batch_id=?", b.id).n >= Number(this.settings.get("max_batch_files"))) return { error: fmt(this.t("batchFull"), { n: fa(this.settings.get("max_batch_files")) }) };
    if (!b) {
      const p = this.store.prefs(uid);
      const opts = Object.assign({ tone: p.tone || "natural", model: p.model || this.settings.get("default_model"), mp: !!p.mp, series: p.series || 0, norm: p.norm !== false }, fromPrefs(p, this.settings));
      const id = Number(this.store.run("INSERT INTO batches(user_id,chat_id,opts,created_at,src) VALUES(?,?,?,?,?)", uid, chatId, JSON.stringify(opts), nowS(), src).lastInsertRowid);
      b = this.store.get("SELECT * FROM batches WHERE id=?", id);
    }
    const sz = sourceSize(cues);
    const did = Number(this.store.run("INSERT INTO drafts(batch_id,user_id,name,cues,lines,chars,created_at) VALUES(?,?,?,?,?,?,?)", b.id, uid, name, JSON.stringify(cues.map((c) => ({ start: c.start, end: c.end, original: c.original }))), sz.lines, sz.chars, nowS()).lastInsertRowid);
    return { batch: b, draft: did };
  }
  /* the card options both cards share (tone, model, glossary, spelling normalization): act + val → true when o changed */
  cardAct(o, uid, act, val) {
    if (act === "t" && ZLLM.TONES[val]) { o.tone = val; return true; }
    if (act === "m" && this.engine.models(uid).some((x) => x.id === val)) { o.model = val; o.mp = true; return true; }
    if (act === "s") { const id = Number(val) || 0; o.series = id && this.store.get("SELECT id FROM series WHERE id=? AND user_id=?", id, uid) ? id : 0; return true; }
    if (act === "n") { o.norm = !o.norm; return true; }
    return false;
  }
  /* a batch card's options were changed: saved on the batch and as the user's prefs (the next card starts from them) */
  saveBatchOpts(b, o) {
    this.store.run("UPDATE batches SET opts=? WHERE id=?", JSON.stringify(o), b.id);
    const p = this.store.prefs(b.user_id); Object.assign(p, { tone: o.tone, model: o.model, mp: !!o.mp, series: o.series, norm: o.norm }); toPrefs(o, p); this.store.setPrefs(b.user_id, p);
  }
  async onDocument(m) {
    const uid = m.from.id, d = m.document, name = d.file_name || "subtitle.srt";
    if (/\.(json|csv|txt)$/i.test(name)) return this.send(uid, this.t("ui.glossFileHint"));
    if (!subs.isSubName(name)) return this.send(uid, this.t("notSub"));
    const maxB = this.subMaxBytes(uid);
    if (d.file_size && d.file_size > maxB) return this.send(uid, this.t("tooBig"));
    let buf;
    try { buf = await this.tg.download(d.file_id, maxB); }
    catch (e) { if (e instanceof TgError && e.code === 413) return this.send(uid, this.t("tooBig")); throw e; }
    const r = this.addDraft(uid, name, buf, d.file_size || buf.length, m.chat.id, "bot");
    if (r.error) return this.send(uid, r.error, r.plans ? { reply_markup: { inline_keyboard: [[{ text: this.t("btn.plans"), callback_data: "p:l" }, { text: this.t("btn.menu"), callback_data: "u:menu" }]] } } : undefined);
    const b = r.batch;
    /* one summary message per batch: the old one is replaced so the buttons stay at the bottom of the chat */
    if (b.msg_id) { try { await this.tg.call("deleteMessage", { chat_id: b.chat_id, message_id: b.msg_id }); } catch { /* too old */ } }
    const v = this.batchView(b.id);
    const sent = await this.send(b.chat_id, v.text, { parse_mode: "HTML", reply_markup: v.kb });
    this.store.run("UPDATE batches SET msg_id=? WHERE id=?", sent.message_id, b.id);
  }
  /* a batch's options as features.js quotes them, per file: base = one language's translation cost */
  batchQuote(o, d, base) { return this.settings.features.quote(quoteOpts(o, false), { cost: base, lines: d.lines, translate: true }); }
  /* what a batch needs from a plan (plans.js decide) */
  batchNeed(b, drafts) {
    const o0 = JSON.parse(b.opts), rc = this.rcFor(b.user_id, o0), o = this.planconf.apply(rc, o0), n = drafts.length, sum = (k) => drafts.reduce((a, d) => a + (d[k] || 0), 0);
    const q = this.settings.features.quote(quoteOpts(o, false), { translate: true });
    return { metrics: { sub_files: n, sub_lines: sum("lines"), sub_chars: sum("chars"), jobs_day: n }, each: { max_batch: n, max_lines: drafts.reduce((a, d) => Math.max(a, d.lines || 0), 0) },
      features: ["sub_translate"].concat(o.series ? ["glossary"] : [], q.features), tone: o.tone, model: this.needModel(rc), jobs: n, tokens: true, langs: q.langs, formats: q.formats };
  }
  /* each file: one language's cost (the price mode × the resolved model's multiplier) + the options' prices (with the
     plan's forced review / line rules applied) */
  batchCost(b, drafts) {
    const o0 = JSON.parse(b.opts), rc = this.rcFor(b.user_id, o0), o = this.planconf.apply(rc, o0), m = this.effModel(b.user_id, o0, rc), mult = m ? m.mult : 1;
    return drafts.map((d) => { const base = cost(this.settings, d.lines, d.chars, mult); return this.users.price(base + this.batchQuote(o, d, base).extra, rc); });
  }
  batchView(id, view) {
    const b = this.store.get("SELECT * FROM batches WHERE id=?", id), o = JSON.parse(b.opts);
    const drafts = this.store.all("SELECT id,name,lines,chars FROM drafts WHERE batch_id=? ORDER BY id", id);
    const ent = drafts.length ? this.settings.plans.decide(b.user_id, this.batchNeed(b, drafts), { admin: this.isAdmin(b.user_id) }) : { via: "credits" };
    const byPlan = ent.via === "plan";
    const costs = byPlan ? drafts.map(() => 0) : this.batchCost(b, drafts), total = costs.reduce((a, c) => a + c, 0), bal = this.store.user(b.user_id).credits;
    const rc = this.rcFor(b.user_id, o), oa = this.planconf.apply(rc, o), m = this.effModel(b.user_id, o, rc), toneId = ZLLM.TONES[o.tone] ? o.tone : "natural";
    const ser = o.series ? this.store.get("SELECT name FROM series WHERE id=? AND user_id=?", o.series, b.user_id) : null;
    const lines = [drafts.length > 1 ? this.t("ui.batchMany", { n: fa(drafts.length) }) : this.t("ui.batchOne"), ""];
    drafts.slice(0, 30).forEach((d, i) => lines.push(this.t("ui.batchFile", { name: esc(d.name), lines: fa(d.lines), cost: fa(costs[i]) })));
    lines.push("", this.t("ui.cardTone", { tone: esc(this.toneName(toneId)), hint: esc(this.toneHint(toneId)) }), this.t("ui.cardModel", { model: esc(m ? m.title : "—") }),
      this.t("ui.cardGloss", { gloss: esc(ser ? ser.name : this.t("ui.noGloss")) }), this.t("ui.cardNorm", { state: this.t(o.norm ? "ui.on" : "ui.off") }));
    lines.push(...this.options.summary(oa, false));
    const ref = this.options.refusedLine(o, b.user_id, false, true);
    if (ref.line) lines.push(ref.line);
    if (!byPlan && drafts.length) {
      const mult = m ? m.mult : 1, extra = drafts.reduce((a, d) => a + this.batchQuote(oa, d, cost(this.settings, d.lines, d.chars, mult)).extra, 0);
      if (extra > 0) lines.push(this.t("opt.sumExtra", { n: fa(extra) }));
    }
    if (byPlan) lines.push("", this.t("ui.byPlan", { plan: esc(ent.sub.title) }));
    else if (ent.deny) lines.push("", "⚠️ " + esc(ent.deny === "need_plan" ? this.t("pay.needPlan") : ent.deny));
    else {
      lines.push("", this.t("ui.batchCost", { cost: fa(total), balance: fa(bal) }));
      if (ent.why) lines.push(this.t("ui.planWhy", { why: esc(ent.why) }));
      if (bal < total) lines.push(this.t("ui.lowCredit"));
    }
    const P = "b:" + id + ":", back = [this.backBtn(P + "bk")], cancel = { text: this.t("ui.btn.cancelJob"), callback_data: P + "x" };
    let kb;
    if (view === "tone") kb = this.toneKb(P, o.tone, back);
    else if (view === "model") kb = this.modelKb(P, b.user_id, m ? m.id : o.model, back);
    else if (view === "series") kb = this.seriesKb(P, b.user_id, o.series, back);
    else if (view && view.startsWith("o")) kb = this.options.keyboard(P, o, b.user_id, false, view.slice(1), true);
    else kb = this.optRows(P, toneId, m, ser, o.norm).concat([[{ text: this.t("opt.btn.more"), callback_data: P + "o" }],
      ent.deny || ref.bad.length ? [{ text: this.t("btn.plans"), callback_data: "p:l" }, cancel]
        : byPlan ? [{ text: this.t("ui.btn.startPlan"), callback_data: P + "go" }, cancel]
          : bal < total ? [{ text: this.t("btn.buy"), callback_data: "buyl" }, cancel] : [{ text: this.t("ui.btn.start", { cost: fa(total) }), callback_data: P + "go" }, cancel]
    ]);
    return { text: lines.join("\n"), kb: { inline_keyboard: kb }, total, drafts, costs, opts: o, batch: b, ent, refused: ref.bad, rc };
  }

  /* ---------- callbacks ---------- */
  async onCallback(q) {
    const uid = q.from.id, data = String(q.data || ""), msg = q.message;
    const ans = (text, alert) => this.tg.call("answerCallbackQuery", { callback_query_id: q.id, text, show_alert: !!alert }).catch(() => {});
    const { user } = this.store.touchUser(q.from);
    if (user.banned && !this.isAdmin(uid)) {
      const sup = data === "u:sup" || data === "u:tk" || data.startsWith("t:");
      if (!(data === "u:terms" && this.users.banAllows("terms")) && !(sup && this.users.banAllows("support"))) return ans(this.users.bannedText(user).slice(0, 190), true);
    }
    if (data.startsWith("gt:")) return this.gates.onCallback(q, data.slice(3), ans);
    if (data.startsWith("ap:") && this.isAdmin(uid)) return this.can(uid, "users.edit") ? this.admin.onApprove(q, data.slice(3), ans) : ans(this.admin.deniedText("users.edit").slice(0, 190), true);
    if (await this.gates.guardCb(q, ans, { support: data === "u:sup" || data === "u:tk" || data === "u:terms" || data.startsWith("t:") })) return;
    if (data.startsWith("a:") && this.isAdmin(uid)) return this.admin.onCallback(q, ans);
    if (data.startsWith("r:") && this.isAdmin(uid)) return this.can(uid, "receipts.review") ? this.paybot.onReviewCb(q, data.slice(2), ans) : ans(this.admin.deniedText("receipts.review").slice(0, 190), true);
    if (data.startsWith("p:")) return this.paybot.onCallback(q, data.slice(2), ans);
    if (data.startsWith("buy:")) { await ans(); return this.billing.sendInvoice(uid, uid, data.slice(4)); }
    if (data === "buyl") { await ans(); return this.showBuy(uid, msg); }
    if (data.startsWith("u:")) return this.onMenuCb(q, data.slice(2), ans);
    if (data === "t:w") { await ans(); this.state.set(uid, { kind: "ticket" }); const kb = { reply_markup: { inline_keyboard: [[{ text: this.t("btn.cancel"), callback_data: "u:menu" }]] } }; return msg ? this.edit(msg.chat.id, msg.message_id, this.t("sup.ask"), kb) : this.send(uid, this.t("sup.ask"), kb); }
    if (data.startsWith("t:c:")) { await ans(); const tk = await this.tickets.closeByUser(uid, Number(data.slice(4))); return tk ? this.send(uid, this.t("sup.closed", { id: tk.id })) : null; }
    if (data.startsWith("w:")) return this.onGuideCb(q, data.slice(2), ans);
    if (data.startsWith("dl:")) { await ans(); return this.redownload(uid, data.slice(3)); }
    if (data.startsWith("jb:")) { await ans(); return this.jobScreens.show(uid, data.slice(3), msg); }
    if (data.startsWith("jd:")) { await ans(); return this.jobScreens.download(uid, data.slice(3)); }
    if (data.startsWith("jv:")) { await ans(); return this.jobScreens.video(uid, data.slice(3)); }
    if (data.startsWith("jr:")) { await ans(); return this.rerun(uid, data.slice(3)); }
    if (data.startsWith("jc:")) { const r = await this.jobScreens.cancel(uid, data.slice(3)); await ans(r.text, !r.ok); return r.ok ? this.jobScreens.show(uid, data.slice(3), msg) : null; }
    if (data.startsWith("my:")) { await ans(); return this.showLibrary(uid, Number(data.slice(3)) || 0, msg); }
    if (data.startsWith("g:")) return this.onGlossCb(q, data.slice(2), ans);
    if (data.startsWith("v:")) return this.media.onCallback(q, data, ans);
    if (data.startsWith("b:")) {
      const [, sid, act, val] = data.split(":"), id = Number(sid);
      const b = this.store.get("SELECT * FROM batches WHERE id=? AND user_id=?", id, uid);
      if (!b) return ans(this.t("gone"));
      if (act === "c") { const r = this.running.get(id); if (r) { r.cancel = true; return ans(this.t("media.cancelling")); } return ans(this.t("gone")); }
      if (b.status !== "open") return ans(b.status === "running" ? this.t("ui.batchRunning") : this.t("gone"));
      const o = JSON.parse(b.opts), save = () => this.saveBatchOpts(b, o);
      let view = null;
      if (act === "tm") view = "tone"; else if (act === "mm") view = "model"; else if (act === "sm") view = "series";
      else if (this.cardAct(o, uid, act, val)) save();
      else if (act === "o") {
        const r = this.options.act(data.split(":").slice(3), o, uid, false);
        if (r.alert) return ans(r.alert, true);
        if (r.ask) { this.state.set(uid, { kind: "opt_ctx", card: "b", id, chat: msg.chat.id, mid: msg.message_id }); await ans(); return this.send(uid, this.t("opt.ctxAsk", { n: fa(this.settings.features.cap("context") || 1500) }), { reply_markup: { inline_keyboard: [[{ text: this.t("btn.cancel"), callback_data: "w:x" }]] } }); }
        save(); view = "o" + (r.sub || "");
      }
      else if (act === "x") {
        this.store.run("UPDATE batches SET status='cancelled' WHERE id=?", id);
        this.store.run("DELETE FROM drafts WHERE batch_id=?", id);
        await ans(this.t("cancelled"));
        return this.edit(msg.chat.id, msg.message_id, this.t("ui.cardCancelled"), { reply_markup: this.backKb() });
      } else if (act === "go") return this.startBatch(b, q, ans);
      await ans();
      const v = this.batchView(id, view);
      return this.edit(msg.chat.id, msg.message_id, v.text, { parse_mode: "HTML", reply_markup: v.kb });
    }
    return ans();
  }

  /* ---------- running a batch ---------- */
  async startBatch(b, q, ans) {
    const chat = q.message.chat.id, mid = q.message.message_id, r = this.beginBatch(b, chat, mid);
    if (r.error) return ans(r.error, true);
    await ans(this.t("started"));
    await this.edit(chat, mid, this.t("queued"));
    r.run();
  }
  /* «شروع» of a batch card, from the chat or the mini app: every check, the charge (credits or the plan's quotas) and the
     job rows → {error: text} or {ok, jobs, total, run()}; run() starts the work (after the caller has shown «queued»).
     mid: the progress message to edit (null from the mini app: progress is read from app.live) */
  beginBatch(b, chat, mid) {
    const uid = b.user_id, v = this.batchView(b.id);
    if (b.status !== "open" || !v.drafts.length) return { error: this.t("gone") };
    if (v.ent.deny) return { error: v.ent.deny === "need_plan" ? this.t("pay.needPlan") : v.ent.deny };
    if (v.refused.length) return { error: this.options.refusedLine(v.opts, uid, false, true).line };
    const s = this.store, plan = v.ent.via === "plan" ? v.ent.sub : null;
    /* the models and quality this job uses, fixed now (the paying subscription's plan, the user's override, settings) */
    const rc = v.rc = this.rcFor(uid, v.opts, plan), trm = rc.models.translate || {};
    if (!trm.id || !this.engine.ready(trm.id)) return { error: this.t("notReady") };
    const lim = this.users.limitDeny(uid, rc, v.drafts.length);
    if (lim) return { error: lim };
    try {
      s.tx(() => {
        if (!plan) s.addCredits(uid, -v.total, "batch", b.id);
        s.run("UPDATE batches SET status='running', cost=? WHERE id=?", v.total, b.id);
        v.drafts.forEach((d, i) => {
          s.run("INSERT INTO jobs(id,user_id,batch_id,source,name,status,lines,chars,cost,model,provider,opts,draft_id,chat_id,msg_id,created_at) VALUES(?,?,?,'bot',?,'queued',?,?,?,?,?,?,?,?,?,?)",
            d.jobId = jobId(), uid, b.id, d.name, d.lines, d.chars, v.costs[i], trm.model || "", trm.provider || "", JSON.stringify(v.opts), d.id, chat, mid, nowS());
          s.run("UPDATE jobs SET resolved=? WHERE id=?", JSON.stringify(rc), d.jobId);
          /* the source is kept with the job: «اجرای دوباره» and resuming after a restart read it */
          this.jobLog.saveInput(d.jobId, "cues", s.get("SELECT cues FROM drafts WHERE id=?", d.id).cues);
          this.jobLog.add(d.jobId, this.t("job.log_queued"));
          this.logResolved(d.jobId, rc);
        });
        /* paid by the plan: each file's share of its quotas, one ledger entry per job (released if the job fails) */
        if (plan) v.drafts.forEach((d) => this.settings.plans.consume(plan, uid, { sub_files: 1, sub_lines: d.lines, sub_chars: d.chars, jobs_day: 1 }, "job:" + d.jobId));
      });
    } catch (e) {
      if (e.code === "NO_CREDIT") return { error: fmt(this.t("noCredit"), { c: fa(v.total), b: fa(e.balance) }) };
      throw e;
    }
    return { ok: true, total: v.total, jobs: v.drafts.map((d) => d.jobId), run: () => this.track(this.runBatch(b.id, chat, mid, v)) };
  }
  /* the live progress of running jobs for the mini app: job id → {p (0…1), stage, at} (in memory; the job row has the rest) */
  setLive(jid, p, stage) { if (!this.live) this.live = new Map(); const o = this.live.get(jid) || {}; this.live.set(jid, { p: Math.max(o.p || 0, Math.min(1, p || 0)), stage: stage != null ? stage : o.stage || "", at: Date.now() }); }
  liveOf(jid) { return (this.live && this.live.get(jid)) || null; }
  endLive(jid) { if (this.live) this.live.delete(jid); }
  /* one file in every target language → [{lang, out, translated, reviewed}], usage, usd; a later language that fails is
     left out (its share comes back), the first one failing fails the file */
  async translateAll(cues, o0, uid, name, onProgress, cancelled, jid, rc) {
    /* rc (planconf.js): the job's resolved models and quality — the plan's forced review / line rules, the review model,
       temperature, thinking, retries, batch size and priority; without it (an old job) the card's options as they are */
    const o = rc ? this.planconf.apply(rc, o0) : o0, conf = rc ? this.planconf.llm(rc) : null, modelId = rc && rc.models.translate ? rc.models.translate.id : o.model;
    const langs = o.langs && o.langs.length ? o.langs : ["fa"], prof = o.rules ? this.settings.features.profile(o.rules) : null, res = [], usage = { in: 0, out: 0 };
    let usd = 0, lost = 0, model = "", provider = "";
    for (let k = 0; k < langs.length; k++) {
      const lang = langs[k];
      try {
        const r = await this.engine.translate(cues, { model: modelId, tone: o.tone, seriesId: o.series, userId: uid, normalize: o.norm, name, lang, langName: this.targetEn(lang), rtl: this.targetRtl(lang),
          rules: prof, review: !!o.review, style: o.style, profanity: o.prof, context: o.ctx, conf }, (d, n) => onProgress((k + (n ? d / n : 1)) / langs.length), cancelled);
        res.push({ lang, out: r.out, translated: r.translated, reviewed: r.reviewed });
        usage.in += r.usage.in; usage.out += r.usage.out; usd += r.usd; model = r.model; provider = r.provider;
        if (jid) { this.jobLog.add(jid, this.t("job.log_lang", { lang: this.targetName(lang), done: fa(r.translated), lines: fa(cues.length) })); if (r.reviewed) this.jobLog.add(jid, this.t("job.log_review", { lang: this.targetName(lang), n: fa(r.reviewed) })); }
      } catch (e) {
        if (!k || (e && e.status === -1)) { const u = e.usage || { in: 0, out: 0 }; e.usage = { in: usage.in + u.in, out: usage.out + u.out }; e.usd = usd + (e.usd || 0); throw e; }
        lost++;
        if (jid) this.jobLog.add(jid, this.t("job.log_failed", { error: this.targetName(lang) + ": " + String(e.fa || e.message || e).slice(0, 150) }));
      }
    }
    return { tracks: res, usage, usd, lost, langs: langs.length, model, provider };
  }
  /* the files of one finished translation: every language × every format (bilingual when chosen); → the first sent message */
  async sendTracks(chat, base, tracks, srcTrack, o, caption) {
    let first = null;
    const fmts = o.fmts && o.fmts.length ? o.fmts : ["srt"];
    for (const tr of tracks) {
      for (const f of fmts) {
        let track = tr.track;
        if (o.dual && srcTrack) track = FMT.zip(track, srcTrack);
        const r = FMT.render(f, track, { bilingual: !!(o.dual && srcTrack), rtl: this.targetRtl(tr.lang), style: this.assStyle(), speakers: tr.spk ? this.settings.get("spk_format") : null });
        const sent = await this.tg.upload("sendDocument", { chat_id: chat, caption }, { document: { buffer: Buffer.from(r.text, "utf8"), name: FMT.fileName(base, tr.lang, f, !!(o.dual && srcTrack)), type: r.mime } });
        if (!first) first = sent;
      }
    }
    return first;
  }
  async runBatch(batchId, chat, mid, v, resume) {
    const s = this.store, n = v.drafts.length, prog = v.drafts.map(() => 0), st = v.drafts.map(() => "⏳");
    const ctl = { cancel: false }, cancelled = () => ctl.cancel;
    this.running.set(batchId, ctl);
    const cancelKb = { inline_keyboard: [[{ text: this.t("ui.btn.cancelJob"), callback_data: "b:" + batchId + ":c" }]] };
    let lastEdit = 0, timer = null;
    const render = () => {
      const done = prog.reduce((a, x) => a + x, 0) / n;
      const rows = [this.t("ui.progress", { p: fa(Math.round(done * 100)) }), bar(done), ""];
      v.drafts.slice(0, 25).forEach((d, i) => rows.push(st[i] + " " + d.name + (st[i] === "🔄" ? " — " + fa(Math.round(prog[i] * 100)) + "٪" : "")));
      return rows.join("\n");
    };
    const flush = async (force) => {
      if (!mid) return; // the mini app reads app.live
      const t = Date.now();
      if (!force && t - lastEdit < 3000) { if (!timer) timer = setTimeout(() => { timer = null; flush(true).catch(() => {}); }, 3000 - (t - lastEdit)); return; }
      lastEdit = t;
      try { await this.edit(chat, mid, render(), { reply_markup: cancelKb }); } catch (e) { this.log("progress edit:", e.message); }
    };
    const rc = v.rc || null, par = Math.max(1, Number(rc ? rc.q.batch_parallel : this.settings.get("batch_parallel")) || 2), o = v.opts;
    const res = await ZFJ.runAll(v.drafts, par, async (d, i) => {
      /* maintenance: queued files wait here and go on when it is turned off */
      await this.gates.waitOpen(v.batch.user_id, cancelled, () => this.jobLog.add(d.jobId, this.t("gate.logMaint")));
      const j0 = s.get("SELECT status FROM jobs WHERE id=?", d.jobId);
      if (j0 && (j0.status === "done" || j0.status === "failed" || j0.status === "cancelled")) { st[i] = j0.status === "done" ? "✅" : "❌"; prog[i] = 1; if (j0.status === "done") return { ok: true }; throw new Error(j0.status); }
      const inp = this.jobLog.input(d.jobId), dr = s.get("SELECT cues FROM drafts WHERE id=?", d.id);
      const cues = inp && inp.kind === "cues" ? inp.data : JSON.parse(dr.cues);
      s.run("UPDATE jobs SET status='running' WHERE id=?", d.jobId);
      this.jobLog.add(d.jobId, this.t(resume ? "job.log_resumed" : "job.log_started", { n: fa(resume || 0) }));
      st[i] = "🔄"; flush(false);
      try {
        if (cancelled()) throw Object.assign(new ZLLM.ApiError(this.t("cancelled"), "cancelled", -1), { cancelled: true });
        this.setLive(d.jobId, 0, "running");
        const r = await this.translateAll(cues, o, v.batch.user_id, d.name, (f) => { prog[i] = f; this.setLive(d.jobId, f); flush(false); }, cancelled, d.jobId, rc);
        const first = r.tracks[0], tracks = r.tracks.map((x) => ({ lang: x.lang, track: cues.map((c, k) => ({ start: c.start, end: c.end, text: x.out[k] })) }));
        const translated = Math.min(...r.tracks.map((x) => x.translated));
        const srt = subs.toSrt(cues, first.out), srcTrack = cues.map((c) => ({ start: c.start, end: c.end, text: c.original }));
        let keep = earned(v.costs[i], d.lines, translated);
        if (r.lost) keep = Math.max(0, keep - Math.floor(v.costs[i] * r.lost / r.langs));
        const back = Math.max(0, v.costs[i] - keep);
        const outputs = { tracks: Object.fromEntries(r.tracks.map((x) => [x.lang, subs.toSrt(cues, x.out)])), src: subs.toSrt(cues, cues.map((c) => c.original)) };
        s.tx(() => {
          s.run("UPDATE jobs SET status='done', done=lines, translated=?, tokens_in=?, tokens_out=?, usd=?, result=?, outputs=?, refunded=?, model=COALESCE(NULLIF(?,''),model), provider=COALESCE(NULLIF(?,''),provider), finished_at=? WHERE id=?", translated, r.usage.in, r.usage.out, r.usd, srt, JSON.stringify(outputs), back, r.model || "", r.provider || "", nowS(), d.jobId);
          if (back > 0) s.addCredits(v.batch.user_id, back, "refund_partial", d.jobId);
        });
        const ps = this.settings.plans.paidBy("job:" + d.jobId);
        if (ps) this.settings.plans.consume({ id: ps }, v.batch.user_id, { tokens: r.usage.in + r.usage.out }, "job:" + d.jobId + ":tok");
        this.jobLog.add(d.jobId, this.t("job.log_done", { n: fa(translated) }));
        if (back > 0) this.jobLog.add(d.jobId, this.t("job.log_refund", { n: fa(back) }));
        prog[i] = 1; st[i] = "✅";
        const caption = this.t(back > 0 ? "ui.fileCaptionBack" : "ui.fileCaption", { name: d.name, done: fa(translated), lines: fa(d.lines), back: fa(back) });
        this.endLive(d.jobId);
        /* a mini app job is done once it is stored: a chat the bot cannot write to (never started) does not undo it */
        const sent = await this.deliver(v.batch.src, () => this.sendTracks(chat, subs.faName(d.name).replace(/\.fa\.srt$/, ""), tracks, srcTrack, o, caption));
        if (sent && sent.document) s.run("UPDATE jobs SET result_file_id=? WHERE id=?", sent.document.file_id, d.jobId);
        return r;
      } catch (e) {
        const u = e.usage || { in: 0, out: 0 }, stopped = ctl.cancel;
        this.endLive(d.jobId);
        s.tx(() => {
          s.run("UPDATE jobs SET status=?, error=?, tokens_in=?, tokens_out=?, usd=?, refunded=cost, finished_at=? WHERE id=? AND status IN ('queued','running')", stopped ? "cancelled" : "failed", String(e.fa || e.message || e).slice(0, 300), u.in, u.out, e.usd || 0, nowS(), d.jobId);
          if (v.costs[i] > 0) s.addCredits(v.batch.user_id, v.costs[i], stopped ? "refund_cancel" : "refund_failed", d.jobId, true);
          this.settings.plans.release("job:" + d.jobId);
        });
        this.jobLog.add(d.jobId, stopped ? this.t("job.log_cancelled") : this.t("job.log_failed", { error: String(e.fa || e.message || e).slice(0, 200) }));
        st[i] = stopped ? "✖️" : "❌"; prog[i] = 1;
        this.log("job", d.jobId, stopped ? "cancelled" : "failed:", e.raw || e.message);
        if (!stopped && (mid || v.batch.src !== "app")) { try { await this.send(chat, this.t("ui.fileFailed", { name: d.name, error: String(e.fa || this.t("ui.serviceError")), refund: v.costs[i] > 0 ? this.t("ui.refundCredits", { n: fa(v.costs[i]) }) : this.t("ui.refundPlan") })); } catch { /* ok */ } }
        if (e.config || e.quota) for (const a of this.cfg.admins) { try { await this.send(a, "⚠️ ترجمه به‌خاطر کلید یا اعتبار سرویس مدل انجام نشد: " + String(e.raw || e.fa).slice(0, 300)); } catch { /* ok */ } }
        throw e;
      }
    });
    if (timer) clearTimeout(timer);
    this.running.delete(batchId);
    s.run("UPDATE batches SET status='done' WHERE id=?", batchId);
    s.run("DELETE FROM drafts WHERE batch_id=?", batchId);
    const ok = res.filter((r) => r && r.ok).length;
    const rows = [this.t(ok === n ? "ui.doneAll" : "ui.doneSome", { ok: fa(ok), n: fa(n) }), ""];
    v.drafts.slice(0, 25).forEach((d, i) => rows.push(st[i] + " " + d.name));
    rows.push("", this.t("ui.doneFoot", { b: fa(s.user(v.batch.user_id).credits) }));
    if (mid) { try { await this.edit(chat, mid, rows.join("\n"), { reply_markup: this.backKb() }); } catch (e) { this.log("final edit:", e.message); } }
  }
  /* a queued or running job (the job screen's «لغو», the panel): the batch or media job is told to stop → true */
  cancelJob(j) {
    if (j.source === "stt") { const m = this.store.get("SELECT id FROM media WHERE job_id=?", j.id); const r = m && this.media.running.get(m.id); if (r) { r.cancel = true; return true; } return false; }
    const r = j.batch_id && this.running.get(j.batch_id);
    if (r) { r.cancel = true; return true; }
    return false;
  }
  /* «اجرای دوباره»: a new card from the job's stored input and options (charged again when started) */
  async rerun(uid, id) {
    const j = this.store.get("SELECT * FROM jobs WHERE id=? AND user_id=?", id, uid);
    if (!j) return this.send(uid, this.t("gone"));
    if (j.source === "stt") return this.media.rerun(uid, j);
    const b = this.rerunDraft(uid, j, "bot");
    if (!b) return this.send(uid, this.t("job.noInput"));
    if (b.msg_id) { try { await this.tg.call("deleteMessage", { chat_id: b.chat_id, message_id: b.msg_id }); } catch { /* too old */ } }
    const v = this.batchView(b.id), sent = await this.send(b.chat_id, v.text, { parse_mode: "HTML", reply_markup: v.kb });
    this.store.run("UPDATE batches SET msg_id=? WHERE id=?", sent.message_id, b.id);
    return sent;
  }

  /* a subtitle job's stored input as a new draft in the open batch of source src (a new batch with the job's options
     when there is none) → the batch, or null without a stored input */
  rerunDraft(uid, j, src) {
    const inp = this.jobLog.input(j.id);
    if (!inp || inp.kind !== "cues" || !inp.data.length) return null;
    const o = JSON.parse(j.opts || "{}");
    let b = this.openBatch(uid, src);
    if (!b) {
      const bid = Number(this.store.run("INSERT INTO batches(user_id,chat_id,opts,created_at,src) VALUES(?,?,?,?,?)", uid, uid, JSON.stringify(Object.assign({}, o, { ctx: o.ctx || "" })), nowS(), src).lastInsertRowid);
      b = this.store.get("SELECT * FROM batches WHERE id=?", bid);
    }
    const cues = inp.data, sz = sourceSize(cues);
    this.store.run("INSERT INTO drafts(batch_id,user_id,name,cues,lines,chars,created_at) VALUES(?,?,?,?,?,?,?)", b.id, uid, j.name, JSON.stringify(cues), sz.lines, sz.chars, nowS());
    return b;
  }

  /* ---------- library ---------- */
  async showLibrary(uid, off, msg) {
    const rows = this.store.all("SELECT id,name,status,lines,translated,created_at FROM jobs WHERE user_id=? AND source IN ('bot','stt') ORDER BY created_at DESC, rowid DESC LIMIT 11 OFFSET ?", uid, off);
    if (!rows.length && !off) return msg ? this.edit(msg.chat.id, msg.message_id, this.t("libEmpty"), { reply_markup: this.backKb() }) : this.send(uid, this.t("libEmpty"), { reply_markup: this.backKb() });
    const more = rows.length > 10, list = rows.slice(0, 10);
    const kb = list.map((j) => [{ text: this.t(j.status === "done" ? "ui.btn.libDone" : j.status === "failed" ? "ui.btn.libFailed" : "ui.btn.libWait", { name: j.name.slice(0, 40), lines: fa(j.lines) }), callback_data: j.status === "done" ? "dl:" + j.id : "jb:" + j.id }].concat(j.status === "done" ? [{ text: this.t("ui.btn.libInfo"), callback_data: "jb:" + j.id }] : []));
    const nav = [];
    if (off > 0) nav.push({ text: this.t("ui.btn.newer"), callback_data: "my:" + Math.max(0, off - 10) });
    if (more) nav.push({ text: this.t("ui.btn.older"), callback_data: "my:" + (off + 10) });
    if (nav.length) kb.push(nav);
    kb.push([{ text: this.t("btn.menu"), callback_data: "u:menu" }]);
    const extra = { reply_markup: { inline_keyboard: kb } };
    if (msg) return this.edit(msg.chat.id, msg.message_id, this.t("lib"), extra);
    return this.send(uid, this.t("lib"), extra);
  }
  async redownload(uid, id) {
    const j = this.store.get("SELECT * FROM jobs WHERE id=? AND user_id=?", id, uid);
    if (j && j.source === "stt" && j.status === "done") return this.redownloadStt(uid, j);
    if (!j || j.status !== "done" || !j.result) return this.send(uid, this.t("gone"));
    if (j.result_file_id) {
      try { return await this.tg.call("sendDocument", { chat_id: uid, document: j.result_file_id, caption: j.name }); } catch (e) { this.log("resend by file_id:", e.message); }
    }
    const sent = await this.tg.upload("sendDocument", { chat_id: uid, caption: j.name }, { document: { buffer: Buffer.from("\ufeff" + j.result, "utf8"), name: subs.faName(j.name), type: "application/x-subrip" } });
    if (sent && sent.document) this.store.run("UPDATE jobs SET result_file_id=? WHERE id=?", sent.document.file_id, j.id);
    return sent;
  }

  /* a video/audio job: the Persian SRT (when there is one) and the source-language SRT */
  async redownloadStt(uid, j) {
    let srcLang = "src"; try { srcLang = JSON.parse(j.opts || "{}").srcLang || "src"; } catch { /* old row */ }
    const base = stt.baseName(j.name), files = [];
    if (j.result) files.push({ text: j.result, fid: j.result_file_id, col: "result_file_id", name: base + ".fa.srt" });
    if (j.result_src) files.push({ text: j.result_src, fid: j.result_src_file_id, col: "result_src_file_id", name: base + "." + srcLang + ".srt" });
    if (!files.length) return this.send(uid, this.t("gone"));
    for (const f of files) {
      if (f.fid) { try { await this.tg.call("sendDocument", { chat_id: uid, document: f.fid, caption: j.name }); continue; } catch (e) { this.log("resend by file_id:", e.message); } }
      const sent = await this.tg.upload("sendDocument", { chat_id: uid, caption: j.name }, { document: { buffer: Buffer.from("\ufeff" + f.text, "utf8"), name: f.name, type: "application/x-subrip" } });
      if (sent && sent.document) this.store.run("UPDATE jobs SET " + f.col + "=? WHERE id=?", sent.document.file_id, j.id);
    }
  }

  /* ---------- glossaries ---------- */
  async showGlossary(uid, msg) {
    const list = this.store.all("SELECT id,name,glossary,chars FROM series WHERE user_id=? ORDER BY id DESC LIMIT 30", uid);
    const kb = list.map((x) => [{ text: this.t("ui.btn.glossItem", { name: x.name, terms: fa(gloss.glossLines(x.glossary).length), chars: fa(JSON.parse(x.chars || "[]").length) }), callback_data: "g:o:" + x.id }]);
    kb.push([{ text: this.t("ui.btn.glossNew"), callback_data: "g:new" }], [{ text: this.t("btn.menu"), callback_data: "u:menu" }]);
    const extra = { reply_markup: { inline_keyboard: kb } };
    return msg ? this.edit(msg.chat.id, msg.message_id, this.t("glossMenu"), extra) : this.send(uid, this.t("glossMenu"), extra);
  }
  async onGlossCb(q, d, ans) {
    const uid = q.from.id, msg = q.message, [act, sid] = d.split(":"), id = Number(sid);
    await ans();
    if (act === "new") { this.state.set(uid, { kind: "series_name" }); return this.send(uid, this.t("glossAskName")); }
    if (act === "back") return this.showGlossary(uid, msg);
    const s = this.store.get("SELECT * FROM series WHERE id=? AND user_id=?", id, uid);
    if (!s) return this.send(uid, this.t("gone"));
    if (act === "o") {
      const g = gloss.glossLines(s.glossary), chars = JSON.parse(s.chars || "[]");
      const text = this.t("ui.glossView", { name: esc(s.name), terms: fa(g.length), chars: fa(chars.length), list: esc(g.slice(0, 40).join("\n") || this.t("ui.glossEmpty")) + (g.length > 40 ? "\n…" : "") });
      return this.edit(msg.chat.id, msg.message_id, text, { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: this.t("ui.btn.glossAdd"), callback_data: "g:add:" + id }], [{ text: this.t("ui.btn.glossExport"), callback_data: "g:exp:" + id }, { text: this.t("ui.btn.glossDelete"), callback_data: "g:del:" + id }], [this.backBtn("g:back")]] } });
    }
    if (act === "add") { this.state.set(uid, { kind: "series_add", id }); return this.send(uid, this.t("glossAdd")); }
    if (act === "del") { this.store.run("DELETE FROM series WHERE id=? AND user_id=?", id, uid); return this.showGlossary(uid, msg); }
    if (act === "exp") {
      const pack = { app: "zirnevis-farsi", kind: "glossary-pack", version: 1, savedAt: new Date().toISOString(), series: { name: s.name },
        glossary: gloss.glossLines(s.glossary).map(gloss.glossParse).filter((o) => o.term).map((o) => ({ term: o.term, tr: o.tr, note: o.note })),
        chars: JSON.parse(s.chars || "[]"), pairs: JSON.parse(s.pairs || "[]") };
      return this.tg.upload("sendDocument", { chat_id: uid }, { document: { buffer: Buffer.from(JSON.stringify(pack, null, 1), "utf8"), name: "glossary-pack-" + s.name.replace(/[^\w\u0600-\u06FF-]+/g, "_") + ".json", type: "application/json" } });
    }
  }
  async onState(m, st) {
    const uid = m.from.id, text = String(m.text || "").trim();
    if (String(st.kind).startsWith("pay_")) return this.paybot.onState(m, st);
    if (st.kind === "want_sub" || st.kind === "want_media") {
      /* the guide only waits for a file: whatever file comes goes to its normal flow (a video sent from the subtitle
         guide still gets its card), and the options chosen in the guide are already the user's prefs */
      if (stt.mediaOf(m)) { this.state.delete(uid); return this.media.onMedia(m); }
      if (m.document) { this.state.delete(uid); return this.onDocument(m); }
      return this.send(uid, st.kind === "want_sub" ? this.t("wantSub") : this.t("wantMedia"), { reply_markup: this.guideCancelKb() });
    }
    if (st.kind === "opt_ctx") {
      if (!text) return this.send(uid, this.t("opt.ctxEmpty"), { reply_markup: { inline_keyboard: [[{ text: this.t("btn.cancel"), callback_data: "w:x" }]] } });
      this.state.delete(uid);
      const n = this.settings.features.cap("context") || 1500, ctx = text.slice(0, n);
      if (st.card === "v") return this.media.setContext(uid, st, ctx);
      const b = this.store.get("SELECT * FROM batches WHERE id=? AND user_id=? AND status='open'", st.id, uid);
      if (!b) return this.send(uid, this.t("gone"));
      const o = JSON.parse(b.opts); o.ctx = ctx;
      this.store.run("UPDATE batches SET opts=? WHERE id=?", JSON.stringify(o), b.id);
      await this.send(uid, this.t("opt.ctxSaved"), { noMenu: true });
      const v = this.batchView(b.id);
      try { await this.edit(st.chat, st.mid, v.text, { parse_mode: "HTML", reply_markup: v.kb }); } catch { /* the card is gone */ }
      return;
    }
    if (st.kind === "sync_sub") {
      if (m.document && subs.isSubName(m.document.file_name)) { this.state.delete(uid); return this.media.attachSync(m, st); }
      return this.send(uid, this.t("media.syncAsk"), { reply_markup: this.guideCancelKb() });
    }
    if (st.kind === "ticket") {
      if (!text && !fileOf(m)) return this.send(uid, this.t("sup.empty"), { reply_markup: { inline_keyboard: [[{ text: this.t("btn.cancel"), callback_data: "u:menu" }]] } });
      this.state.delete(uid);
      return this.tickets.fromUser(m);
    }
    if (st.kind === "paysupport") {
      if (!text && fileOf(m)) { this.state.delete(uid); return this.paySupport(m, ""); }
      if (!text) return this.send(uid, this.t("ui.supEmpty"), { reply_markup: { inline_keyboard: [[{ text: this.t("btn.cancel"), callback_data: "u:menu" }]] } });
      this.state.delete(uid);
      return this.paySupport(m, text.slice(0, 3000));
    }
    if (st.kind === "series_name") {
      if (!text) return this.send(uid, this.t("glossAskName"));
      const id = Number(this.store.run("INSERT INTO series(user_id,name,created_at) VALUES(?,?,?)", uid, text.slice(0, 60), nowS()).lastInsertRowid);
      this.state.set(uid, { kind: "series_add", id });
      return this.send(uid, this.t("ui.glossCreated", { name: text.slice(0, 60) }) + "\n\n" + this.t("glossAdd"));
    }
    if (st.kind === "series_add") {
      const s = this.store.get("SELECT * FROM series WHERE id=? AND user_id=?", st.id, uid);
      if (!s) { this.state.delete(uid); return this.send(uid, this.t("gone")); }
      let P;
      try {
        if (m.document) {
          if (m.document.file_size > 1024 * 1024) return this.send(uid, this.t("tooBig"));
          P = gloss.readPack(subs.decode(await this.tg.download(m.document.file_id, 1024 * 1024)), m.document.file_name);
        } else P = gloss.readPack(text);
      } catch { return this.send(uid, this.t("ui.glossBad")); }
      if (!P.glossary.length && !P.chars.length) return this.send(uid, this.t("ui.glossNoTerms"));
      const mg = gloss.merge({ glossary: s.glossary, chars: JSON.parse(s.chars || "[]"), pairs: JSON.parse(s.pairs || "[]") }, P);
      this.store.run("UPDATE series SET glossary=?, chars=?, pairs=? WHERE id=?", mg.glossary, JSON.stringify(mg.chars), JSON.stringify(mg.pairs), s.id);
      this.state.delete(uid);
      return this.send(uid, this.t("ui.glossUpdated", { name: s.name, terms: fa(P.glossary.length), chars: fa(P.chars.length), added: fa(mg.added) }));
    }
    this.state.delete(uid);
    return this.send(uid, this.t("unknown"));
  }

  /* ---------- no commands in Telegram's menu ----------
     Everything is an inline button of the menu. The command list an older version set (for everyone, private chats
     and each admin's chat) is deleted; typed commands (/start, /terms, /paysupport, /buy, /panel, …) still work
     silently. The name stays: the runner and the web panel call it after start and after the admin list changes. */
  async setCommands() {
    await this.tg.call("deleteMyCommands", {});
    try { await this.tg.call("deleteMyCommands", { scope: { type: "all_private_chats" } }); } catch { /* never set */ }
    for (const a of this.cfg.admins) {
      try { await this.tg.call("deleteMyCommands", { scope: { type: "chat", chat_id: a } }); } catch { /* admin never started the bot */ }
    }
  }
}

module.exports = { App, T, userGone, links };
