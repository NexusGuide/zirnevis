/* The bot: one App wires the store, settings, Telegram client, billing, engine, uploader, admin panel and HTTP API, and
   routes every update. Users get Persian menus; each user's updates run one after another (a season sent as an album
   arrives as several updates at once), different users in parallel. */
"use strict";
const crypto = require("node:crypto");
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
  pkgTitled: "⭐ {stars} ← {credits} اعتبار ({title})", libDone: "⬇️ {name} · {lines} خط", libFailed: "❌ {name} · {lines} خط", libWait: "⏳ {name} · {lines} خط", newer: "« جدیدتر", older: "قدیمی‌تر »",
  glossItem: "{name} ({terms} واژه، {chars} شخصیت)", glossNew: "➕ مجموعهٔ تازه", glossAdd: "➕ افزودن واژه یا فایل", glossExport: "⬇️ خروجی JSON", glossDelete: "🗑 حذف", admin: "🛠 مدیریت", panel: "🌐 پنل وب"
};
TX.register("uibtn", "دکمه‌های راهنما، کارت‌ها، کتابخانه و واژه‌نامه", "ui.btn.", UI_BTN, {
  back: "بازگشت", selected: "نشان گزینهٔ انتخاب‌شده ({label})", toneMenu: "دکمهٔ لحن ({tone})", modelMenu: "دکمهٔ مدل ({model})", modelNone: "دکمهٔ مدل (بی‌مدل)", model: "هر مدل در فهرست ({title})",
  modelMult: "هر مدل با ضریب ({title} {mult})", glossMenu: "دکمهٔ واژه‌نامه ({name})", glossNone: "دکمهٔ واژه‌نامه (بی‌واژه‌نامه)", noGloss: "گزینهٔ بدون واژه‌نامه", normOn: "یکدست‌سازی روشن", normOff: "یکدست‌سازی خاموش",
  modeFa: "خروجی فارسی + اصلی", modeSrc: "خروجی فقط زبان اصلی", langMenu: "دکمهٔ زبان گفتار ({lang})", cancelJob: "لغو کارت", start: "شروع ترجمه ({cost})", startPlan: "شروع ترجمه از پلن",
  pkg: "بستهٔ Stars ({stars} {credits})", pkgTitled: "بستهٔ Stars با نام ({stars} {credits} {title})", libDone: "کتابخانه: آماده ({name} {lines})", libFailed: "کتابخانه: ناموفق ({name} {lines})",
  libWait: "کتابخانه: در جریان ({name} {lines})", newer: "کتابخانه: جدیدتر", older: "کتابخانه: قدیمی‌تر", glossItem: "هر مجموعه ({name} {terms} {chars})", glossNew: "مجموعهٔ تازه", glossAdd: "افزودن واژه",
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
    this.texts = new TX.Texts(this.settings);
    this.payments = new Payments({ store: this.store, settings: this.settings, wallet: this.settings.wallet, plans: this.settings.plans, log: this.log });
    this.paybot = new PayBot(this);
    this.billing.texts = this.texts;
    this.me = null;
    this.queues = new Map();   // user id → promise chain
    this.state = new Map();    // user id → {kind, …} waiting for a text/file from that user
    this.running = new Map();  // batch id → {cancel}
    this.bg = new Set();       // background work (tests wait for it)
  }
  isAdmin(uid) { return this.cfg.admins.includes(Number(uid)); }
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
  get username() { return (this.me && this.me.username) || ""; }
  async init() {
    this.me = await this.tg.call("getMe");
    this.uploader.username = this.me.username;
    /* once per process: a new token from the panel restarts the bot side, not the jobs already running */
    if (!this.recovered) {
      this.recovered = true;
      this.recover();
      /* nothing survives a restart in DATA_DIR/tmp (jobs were failed and refunded above) */
      const n = cleanTmp(this.cfg.dataDir);
      if (n) this.log("temp folders removed:", n);
      this.stt.whisperAvailable().catch(() => {});
    }
    return this.me;
  }
  /* jobs cut by a restart: marked failed and their credits returned (resuming is phase 2) */
  recover() {
    const s = this.store;
    for (const j of s.all("SELECT * FROM jobs WHERE status IN ('queued','running')")) {
      s.tx(() => {
        const back = j.cost - j.refunded;
        s.run("UPDATE jobs SET status='failed', error='restart', refunded=cost, finished_at=? WHERE id=?", nowS(), j.id);
        if (back > 0) s.addCredits(j.user_id, back, "refund_restart", j.id, true);
        this.settings.plans.release("job:" + j.id); this.settings.plans.release("job:" + j.id + ":extra");
      });
    }
    s.run("UPDATE batches SET status='failed' WHERE status='running'");
    this.media.recover();
  }
  track(p) { this.bg.add(p); p.finally(() => this.bg.delete(p)); return p; }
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
    const p = prev.then(() => this.route(u)).catch((e) => this.log("update", u.update_id, "error:", e && (e.stack || e.message || e)));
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
    if (isNew) {
      const ref = /^\/start\s+ref_(\d+)/.exec(text);
      const w = this.billing.welcomeNew(uid, ref ? Number(ref[1]) : null);
      if (w.trial || w.refBonus) await this.send(uid, this.t("ui.giftStart", { n: fa(w.trial + w.refBonus) }), { noMenu: true }); // the menu comes right after
    }
    if (m.successful_payment) return this.onPaid(m);
    const cmd = text.startsWith("/") ? text.split(/\s+/)[0].split("@")[0].toLowerCase() : "";
    const arg = cmd ? text.slice(text.indexOf(cmd) + cmd.length).replace(/^@\S+/, "").trim() : "";
    if (user.banned && !this.isAdmin(uid) && cmd !== "/terms" && cmd !== "/paysupport") return this.send(uid, this.t("banned"), { noMenu: true });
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
  inviteText(uid) { return fmt(this.t("invite"), { link: "https://t.me/" + this.username + "?start=ref_" + uid, n: fa(this.settings.get("ref_bonus_new")), r: fa(this.settings.get("ref_bonus")) }); }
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
    const mdl = this.engine.model(p.model, uid), modelId = mdl ? mdl.id : s.get("default_model");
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
      text = this.t("ui.guideSt", { maxMb: fa(this.cfg.maxDownloadMb), maxMin: fa(s.get("stt_max_min")), price: fa(s.get("stt_price_min")), priceFa: fa(s.get("stt_tr_price_min")),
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
    else if (act === "m" && this.engine.models(uid).some((x) => x.id === val)) p.model = val;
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
  async showBuy(uid) {
    if (this.settings.get("pay_stars_enabled") === false) return this.send(uid, this.t("noPkg"));
    const p = this.billing.packages();
    if (!p.length) return this.send(uid, this.t("noPkg"));
    return this.send(uid, this.t("buy") + "\n\n" + this.t("ui.buyInfo", { b: fa(this.store.user(uid).credits), price: this.priceText() }), {
      reply_markup: { inline_keyboard: p.map((x) => [{ text: this.t(x.title ? "ui.btn.pkgTitled" : "ui.btn.pkg", { stars: fa(x.stars), credits: fa(x.credits), title: x.title || "" }), callback_data: "buy:" + x.id }]) }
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
  async paySupport(m, arg) {
    const uid = m.from.id;
    if (!arg) { this.state.set(uid, { kind: "paysupport" }); return this.send(uid, fmt(this.t("supAsk"), { text: this.settings.get("support") }), { reply_markup: { inline_keyboard: [[{ text: this.t("btn.cancel"), callback_data: "u:menu" }]] } }); }
    const pays = this.store.all("SELECT * FROM payments WHERE user_id=? ORDER BY id DESC LIMIT 5", uid);
    const who = (m.from.username ? "@" + m.from.username + " " : "") + m.from.id;
    this.store.supportAdd(uid, "in", arg, { tgMessageId: m.message_id });
    const txt = "🧾 پشتیبانی پرداخت از " + who + ":\n" + arg + "\n\nپرداخت‌ها:\n" + (pays.map((p) => "• " + fa(p.stars) + "⭐ " + p.status + " " + p.charge_id).join("\n") || "—"); // admin-only
    for (const a of this.cfg.admins) { try { await this.send(a, txt, { reply_markup: { inline_keyboard: [[{ text: "💬 پاسخ", callback_data: "a:rp:" + m.from.id }, { text: "👤 کاربر", callback_data: "a:ui:" + m.from.id }]] } }); } catch { /* ok */ } }
    return this.send(uid, this.t("paySupportSent"), { reply_markup: this.backKb() });
  }

  /* ---------- a subtitle file → the open batch ---------- */
  openBatch(uid) { return this.store.get("SELECT * FROM batches WHERE user_id=? AND status='open' ORDER BY id DESC LIMIT 1", uid); }
  async onDocument(m) {
    const uid = m.from.id, d = m.document, name = d.file_name || "subtitle.srt";
    if (/\.(json|csv|txt)$/i.test(name)) return this.send(uid, this.t("ui.glossFileHint"));
    if (!subs.isSubName(name)) return this.send(uid, this.t("notSub"));
    const maxB = Number(this.settings.get("max_file_kb")) * 1024;
    if (d.file_size && d.file_size > maxB) return this.send(uid, this.t("tooBig"));
    let cues;
    try { cues = subs.parse(subs.decode(await this.tg.download(d.file_id, maxB))); }
    catch (e) { if (e instanceof TgError && e.code === 413) return this.send(uid, this.t("tooBig")); throw e; }
    if (!cues.length) return this.send(uid, this.t("empty"));
    const maxL = Number(this.settings.get("max_lines"));
    if (cues.length > maxL) return this.send(uid, fmt(this.t("tooMany"), { n: fa(maxL) }));
    /* the per-file limits of the user's plan (when a plan would pay for it) */
    const pe = this.settings.plans.decide(uid, { each: { max_file_kb: Math.ceil((d.file_size || 0) / 1024), max_lines: cues.length }, features: ["sub_translate"] }, { admin: this.isAdmin(uid) });
    if (pe.deny) return this.send(uid, pe.deny === "need_plan" ? this.t("pay.needPlan") : "⚠️ " + pe.deny, { reply_markup: { inline_keyboard: [[{ text: this.t("btn.plans"), callback_data: "p:l" }, { text: this.t("btn.menu"), callback_data: "u:menu" }]] } });
    let b = this.openBatch(uid);
    if (b && nowS() - b.created_at > 6 * 3600) { this.store.run("UPDATE batches SET status='cancelled' WHERE id=?", b.id); b = null; }
    if (b && this.store.get("SELECT COUNT(*) AS n FROM drafts WHERE batch_id=?", b.id).n >= Number(this.settings.get("max_batch_files"))) return this.send(uid, fmt(this.t("batchFull"), { n: fa(this.settings.get("max_batch_files")) }));
    if (!b) {
      const p = this.store.prefs(uid);
      const opts = { tone: p.tone || "natural", model: p.model || this.settings.get("default_model"), series: p.series || 0, norm: p.norm !== false };
      const id = Number(this.store.run("INSERT INTO batches(user_id,chat_id,opts,created_at) VALUES(?,?,?,?)", uid, m.chat.id, JSON.stringify(opts), nowS()).lastInsertRowid);
      b = this.store.get("SELECT * FROM batches WHERE id=?", id);
    }
    const sz = sourceSize(cues);
    this.store.run("INSERT INTO drafts(batch_id,user_id,name,cues,lines,chars,created_at) VALUES(?,?,?,?,?,?,?)", b.id, uid, name, JSON.stringify(cues.map((c) => ({ start: c.start, end: c.end, original: c.original }))), sz.lines, sz.chars, nowS());
    /* one summary message per batch: the old one is replaced so the buttons stay at the bottom of the chat */
    if (b.msg_id) { try { await this.tg.call("deleteMessage", { chat_id: b.chat_id, message_id: b.msg_id }); } catch { /* too old */ } }
    const v = this.batchView(b.id);
    const sent = await this.send(b.chat_id, v.text, { parse_mode: "HTML", reply_markup: v.kb });
    this.store.run("UPDATE batches SET msg_id=? WHERE id=?", sent.message_id, b.id);
  }
  /* what a batch needs from a plan (plans.js decide) */
  batchNeed(b, drafts) {
    const o = JSON.parse(b.opts), m = this.engine.model(o.model, b.user_id), n = drafts.length, sum = (k) => drafts.reduce((a, d) => a + (d[k] || 0), 0);
    return { metrics: { sub_files: n, sub_lines: sum("lines"), sub_chars: sum("chars"), jobs_day: n }, each: { max_batch: n, max_lines: drafts.reduce((a, d) => Math.max(a, d.lines || 0), 0) },
      features: ["sub_translate"].concat(o.series ? ["glossary"] : []), tone: o.tone, model: m ? m.id : null, jobs: n, tokens: true };
  }
  batchCost(b, drafts) {
    const o = JSON.parse(b.opts), m = this.engine.model(o.model, b.user_id), mult = m ? m.mult : 1;
    return drafts.map((d) => cost(this.settings, d.lines, d.chars, mult));
  }
  batchView(id, view) {
    const b = this.store.get("SELECT * FROM batches WHERE id=?", id), o = JSON.parse(b.opts);
    const drafts = this.store.all("SELECT id,name,lines,chars FROM drafts WHERE batch_id=? ORDER BY id", id);
    const ent = drafts.length ? this.settings.plans.decide(b.user_id, this.batchNeed(b, drafts), { admin: this.isAdmin(b.user_id) }) : { via: "credits" };
    const byPlan = ent.via === "plan";
    const costs = byPlan ? drafts.map(() => 0) : this.batchCost(b, drafts), total = costs.reduce((a, c) => a + c, 0), bal = this.store.user(b.user_id).credits;
    const m = this.engine.model(o.model, b.user_id), toneId = ZLLM.TONES[o.tone] ? o.tone : "natural";
    const ser = o.series ? this.store.get("SELECT name FROM series WHERE id=? AND user_id=?", o.series, b.user_id) : null;
    const lines = [drafts.length > 1 ? this.t("ui.batchMany", { n: fa(drafts.length) }) : this.t("ui.batchOne"), ""];
    drafts.slice(0, 30).forEach((d, i) => lines.push(this.t("ui.batchFile", { name: esc(d.name), lines: fa(d.lines), cost: fa(costs[i]) })));
    lines.push("", this.t("ui.cardTone", { tone: esc(this.toneName(toneId)), hint: esc(this.toneHint(toneId)) }), this.t("ui.cardModel", { model: esc(m ? m.title : "—") }),
      this.t("ui.cardGloss", { gloss: esc(ser ? ser.name : this.t("ui.noGloss")) }), this.t("ui.cardNorm", { state: this.t(o.norm ? "ui.on" : "ui.off") }));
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
    else if (view === "model") kb = this.modelKb(P, b.user_id, o.model, back);
    else if (view === "series") kb = this.seriesKb(P, b.user_id, o.series, back);
    else kb = this.optRows(P, toneId, m, ser, o.norm).concat([
      ent.deny ? [{ text: this.t("btn.plans"), callback_data: "p:l" }, cancel]
        : byPlan ? [{ text: this.t("ui.btn.startPlan"), callback_data: P + "go" }, cancel]
          : bal < total ? [{ text: this.t("btn.buy"), callback_data: "buyl" }, cancel] : [{ text: this.t("ui.btn.start", { cost: fa(total) }), callback_data: P + "go" }, cancel]
    ]);
    return { text: lines.join("\n"), kb: { inline_keyboard: kb }, total, drafts, costs, opts: o, batch: b, ent };
  }

  /* ---------- callbacks ---------- */
  async onCallback(q) {
    const uid = q.from.id, data = String(q.data || ""), msg = q.message;
    const ans = (text, alert) => this.tg.call("answerCallbackQuery", { callback_query_id: q.id, text, show_alert: !!alert }).catch(() => {});
    const { user } = this.store.touchUser(q.from);
    if (user.banned && !this.isAdmin(uid)) return ans(this.t("banned"), true);
    if (data.startsWith("a:") && this.isAdmin(uid)) return this.admin.onCallback(q, ans);
    if (data.startsWith("r:") && this.isAdmin(uid)) return this.paybot.onReviewCb(q, data.slice(2), ans);
    if (data.startsWith("p:")) return this.paybot.onCallback(q, data.slice(2), ans);
    if (data.startsWith("buy:")) { await ans(); return this.billing.sendInvoice(uid, uid, data.slice(4)); }
    if (data === "buyl") { await ans(); return this.showBuy(uid); }
    if (data.startsWith("u:")) return this.onMenuCb(q, data.slice(2), ans);
    if (data.startsWith("w:")) return this.onGuideCb(q, data.slice(2), ans);
    if (data.startsWith("dl:")) { await ans(); return this.redownload(uid, data.slice(3)); }
    if (data.startsWith("my:")) { await ans(); return this.showLibrary(uid, Number(data.slice(3)) || 0, msg); }
    if (data.startsWith("g:")) return this.onGlossCb(q, data.slice(2), ans);
    if (data.startsWith("v:")) return this.media.onCallback(q, data, ans);
    if (data.startsWith("b:")) {
      const [, sid, act, val] = data.split(":"), id = Number(sid);
      const b = this.store.get("SELECT * FROM batches WHERE id=? AND user_id=?", id, uid);
      if (!b) return ans(this.t("gone"));
      if (b.status !== "open") return ans(b.status === "running" ? this.t("ui.batchRunning") : this.t("gone"));
      const o = JSON.parse(b.opts), save = () => { this.store.run("UPDATE batches SET opts=? WHERE id=?", JSON.stringify(o), id); const p = this.store.prefs(uid); Object.assign(p, { tone: o.tone, model: o.model, series: o.series, norm: o.norm }); this.store.setPrefs(uid, p); };
      let view = null;
      if (act === "tm") view = "tone"; else if (act === "mm") view = "model"; else if (act === "sm") view = "series";
      else if (act === "t" && ZLLM.TONES[val]) { o.tone = val; save(); }
      else if (act === "m" && this.engine.models(uid).some((x) => x.id === val)) { o.model = val; save(); }
      else if (act === "s") { o.series = Number(val) || 0; save(); }
      else if (act === "n") { o.norm = !o.norm; save(); }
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
    const uid = b.user_id, v = this.batchView(b.id);
    if (!v.drafts.length) return ans(this.t("gone"));
    if (!this.engine.ready(v.opts.model)) return ans(this.t("notReady"), true);
    if (v.ent.deny) return ans(v.ent.deny === "need_plan" ? this.t("pay.needPlan") : v.ent.deny, true);
    const s = this.store, plan = v.ent.via === "plan" ? v.ent.sub : null;
    try {
      s.tx(() => {
        if (!plan) s.addCredits(uid, -v.total, "batch", b.id);
        s.run("UPDATE batches SET status='running', cost=? WHERE id=?", v.total, b.id);
        v.drafts.forEach((d, i) => s.run("INSERT INTO jobs(id,user_id,batch_id,source,name,status,lines,chars,cost,model,provider,opts,created_at) VALUES(?,?,?,'bot',?,'queued',?,?,?,?,?,?,?)",
          d.jobId = jobId(), uid, b.id, d.name, d.lines, d.chars, v.costs[i], (this.engine.model(v.opts.model) || {}).model || "", (this.engine.model(v.opts.model) || {}).provider || "", JSON.stringify(v.opts), nowS()));
        /* paid by the plan: each file's share of its quotas, one ledger entry per job (released if the job fails) */
        if (plan) v.drafts.forEach((d) => this.settings.plans.consume(plan, uid, { sub_files: 1, sub_lines: d.lines, sub_chars: d.chars, jobs_day: 1 }, "job:" + d.jobId));
      });
    } catch (e) {
      if (e.code === "NO_CREDIT") return ans(fmt(this.t("noCredit"), { c: fa(v.total), b: fa(e.balance) }), true);
      throw e;
    }
    await ans(this.t("started"));
    const chat = q.message.chat.id, mid = q.message.message_id;
    await this.edit(chat, mid, this.t("queued"));
    this.track(this.runBatch(b.id, chat, mid, v));
  }
  async runBatch(batchId, chat, mid, v) {
    const s = this.store, n = v.drafts.length, prog = v.drafts.map(() => 0), st = v.drafts.map(() => "⏳");
    let lastEdit = 0, timer = null;
    const render = () => {
      const done = prog.reduce((a, x) => a + x, 0) / n;
      const rows = [this.t("ui.progress", { p: fa(Math.round(done * 100)) }), bar(done), ""];
      v.drafts.slice(0, 25).forEach((d, i) => rows.push(st[i] + " " + d.name + (st[i] === "🔄" ? " — " + fa(Math.round(prog[i] * 100)) + "٪" : "")));
      return rows.join("\n");
    };
    const flush = async (force) => {
      const t = Date.now();
      if (!force && t - lastEdit < 3000) { if (!timer) timer = setTimeout(() => { timer = null; flush(true).catch(() => {}); }, 3000 - (t - lastEdit)); return; }
      lastEdit = t;
      try { await this.edit(chat, mid, render()); } catch (e) { this.log("progress edit:", e.message); }
    };
    const par = Math.max(1, Number(this.settings.get("batch_parallel")) || 2);
    const res = await ZFJ.runAll(v.drafts, par, async (d, i) => {
      const cues = JSON.parse(s.get("SELECT cues FROM drafts WHERE id=?", d.id).cues);
      s.run("UPDATE jobs SET status='running' WHERE id=?", d.jobId);
      st[i] = "🔄"; flush(false);
      try {
        const r = await this.engine.translate(cues, { model: v.opts.model, tone: v.opts.tone, seriesId: v.opts.series, userId: v.batch.user_id, normalize: v.opts.norm, name: d.name }, (dn, tot) => { prog[i] = tot ? dn / tot : 1; flush(false); });
        const srt = subs.toSrt(cues, r.out), keep = earned(v.costs[i], d.lines, r.translated), back = v.costs[i] - keep;
        s.tx(() => {
          s.run("UPDATE jobs SET status='done', done=lines, translated=?, tokens_in=?, tokens_out=?, usd=?, result=?, refunded=?, finished_at=? WHERE id=?", r.translated, r.usage.in, r.usage.out, r.usd, srt, back, nowS(), d.jobId);
          if (back > 0) s.addCredits(v.batch.user_id, back, "refund_partial", d.jobId);
        });
        const ps = this.settings.plans.paidBy("job:" + d.jobId);
        if (ps) this.settings.plans.consume({ id: ps }, v.batch.user_id, { tokens: r.usage.in + r.usage.out }, "job:" + d.jobId + ":tok");
        prog[i] = 1; st[i] = "✅";
        const sent = await this.tg.upload("sendDocument", { chat_id: chat, caption: this.t(back > 0 ? "ui.fileCaptionBack" : "ui.fileCaption", { name: d.name, done: fa(r.translated), lines: fa(d.lines), back: fa(back) }) }, { document: { buffer: Buffer.from("\ufeff" + srt, "utf8"), name: subs.faName(d.name), type: "application/x-subrip" } });
        if (sent && sent.document) s.run("UPDATE jobs SET result_file_id=? WHERE id=?", sent.document.file_id, d.jobId);
        return r;
      } catch (e) {
        const u = e.usage || { in: 0, out: 0 };
        s.tx(() => {
          s.run("UPDATE jobs SET status='failed', error=?, tokens_in=?, tokens_out=?, usd=?, refunded=cost, finished_at=? WHERE id=?", String(e.fa || e.message || e).slice(0, 300), u.in, u.out, e.usd || 0, nowS(), d.jobId);
          if (v.costs[i] > 0) s.addCredits(v.batch.user_id, v.costs[i], "refund_failed", d.jobId, true);
          this.settings.plans.release("job:" + d.jobId);
        });
        st[i] = "❌"; prog[i] = 1;
        this.log("job", d.jobId, "failed:", e.raw || e.message);
        try { await this.send(chat, this.t("ui.fileFailed", { name: d.name, error: String(e.fa || this.t("ui.serviceError")), refund: v.costs[i] > 0 ? this.t("ui.refundCredits", { n: fa(v.costs[i]) }) : this.t("ui.refundPlan") })); } catch { /* ok */ }
        if (e.config || e.quota) for (const a of this.cfg.admins) { try { await this.send(a, "⚠️ ترجمه به‌خاطر کلید یا اعتبار سرویس مدل انجام نشد: " + String(e.raw || e.fa).slice(0, 300)); } catch { /* ok */ } }
        throw e;
      }
    });
    if (timer) clearTimeout(timer);
    s.run("UPDATE batches SET status='done' WHERE id=?", batchId);
    s.run("DELETE FROM drafts WHERE batch_id=?", batchId);
    const ok = res.filter((r) => r && r.ok).length;
    const rows = [this.t(ok === n ? "ui.doneAll" : "ui.doneSome", { ok: fa(ok), n: fa(n) }), ""];
    v.drafts.slice(0, 25).forEach((d, i) => rows.push(st[i] + " " + d.name));
    rows.push("", this.t("ui.doneFoot", { b: fa(s.user(v.batch.user_id).credits) }));
    try { await this.edit(chat, mid, rows.join("\n"), { reply_markup: this.backKb() }); } catch (e) { this.log("final edit:", e.message); }
  }

  /* ---------- library ---------- */
  async showLibrary(uid, off, msg) {
    const rows = this.store.all("SELECT id,name,status,lines,translated,created_at FROM jobs WHERE user_id=? AND source IN ('bot','stt') ORDER BY created_at DESC, rowid DESC LIMIT 11 OFFSET ?", uid, off);
    if (!rows.length && !off) return msg ? this.edit(msg.chat.id, msg.message_id, this.t("libEmpty"), { reply_markup: this.backKb() }) : this.send(uid, this.t("libEmpty"), { reply_markup: this.backKb() });
    const more = rows.length > 10, list = rows.slice(0, 10);
    const kb = list.map((j) => [{ text: this.t(j.status === "done" ? "ui.btn.libDone" : j.status === "failed" ? "ui.btn.libFailed" : "ui.btn.libWait", { name: j.name.slice(0, 40), lines: fa(j.lines) }), callback_data: j.status === "done" ? "dl:" + j.id : "my:" + off }]);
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
    if (st.kind === "paysupport") {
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
