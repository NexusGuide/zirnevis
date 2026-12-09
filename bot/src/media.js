/* Video/audio → subtitle in the chat: a user sends a video, audio, voice note or a video/audio file; the bot shows a card
   (length, output, spoken language, tone/model/glossary as in the subtitle card, cost) and on «شروع» charges the
   credits, transcribes (transcribe.js), optionally proofreads and translates with the subtitle pipeline (engine.js),
   and sends the SRT file(s). A failed job gives every credit back; temp files live in DATA_DIR/tmp/m<id> and are
   removed after the job, on failure and at start. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { TgError } = require("./tg");
const { fa } = require("./billing");
const { Semaphore } = require("./engine");
const { ZLLM } = require("./shared");
const subs = require("./subs");
const S = require("./stt");
const { probe, jobDir, SttError } = require("./transcribe");
const { syncToAudio } = require("./sync");
const { burn: burnIn } = require("./burn");
const TX = require("./texts");
const { fromPrefs, toPrefs, quoteOpts } = require("./options");
const FMT = require("./formats");

const LANGS = [["auto", "تشخیص خودکار"], ["en", "انگلیسی"], ["ar", "عربی"], ["tr", "ترکی"], ["fr", "فرانسوی"], ["de", "آلمانی"], ["es", "اسپانیایی"], ["it", "ایتالیایی"], ["ru", "روسی"], ["ko", "کره‌ای"], ["ja", "ژاپنی"], ["zh", "چینی"], ["hi", "هندی"], ["pt", "پرتغالی"], ["fa", "فارسی"]];
const LANG_FA = Object.fromEntries(LANGS);
const TONE_ORDER = ["natural", "colloquial", "tehrani", "formal", "cinematic", "humor", "teen", "anime", "kids", "dub", "literary", "news", "edu"];
const M = {
  off: "تبدیل ویدیو و صدا به زیرنویس فعلاً خاموش است.",
  notReady: "سرویس گفتار به متن هنوز راه‌اندازی نشده است؛ کمی بعد دوباره امتحان کنید.",
  tooBigPublic: "این فایل {s} مگابایت است، ولی ربات روی سرور عمومی تلگرام فقط فایل‌های تا {m} مگابایت را می‌تواند بگیرد.\n\nراه‌ها: فایل کوتاه‌تر یا فشرده‌تر بفرستید، یا فقط صدای آن را (مثلاً MP3 یا یادداشت صوتی) بفرستید.\n(برای فایل‌های تا ۲۰۰۰ مگابایت، مدیر ربات باید «سرور Bot API شخصی» را روشن کند.)",
  tooBigLocal: "این فایل {s} مگابایت است؛ بیشترین حجم فایل {m} مگابایت است.",
  tooLong: "این فایل {d} دقیقه است؛ بیشترین مدت {m} دقیقه است. فایل را چند تکه کنید.",
  checking: "⏳ در حال بررسی فایل…",
  noAudio: "در این فایل صدایی پیدا نشد.",
  busy: "الان کارهای زیادی در صف است؛ چند دقیقه دیگر دوباره «شروع» را بزنید.",
  noCredit: "اعتبار کافی نیست: این کار {c} اعتبار لازم دارد و اعتبار شما {b} است.",
  gone: "این کار دیگر نیست.",
  cancelled: "لغو شد.",
  realLonger: "مدت واقعی این فایل {d} دقیقه است (بیشتر از مدتی که تلگرام گزارش داد) و هزینه‌اش {c} اعتبار می‌شود، ولی اعتبار شما {b} است.",
  localPath: "فایل روی سرور Bot API شخصی هست ولی ربات اجازهٔ خواندنش را ندارد. مدیر ربات: همان خط نصب (install.sh) را یک بار دیگر اجرا کنید و «به‌روزرسانی با حفظ تنظیمات» را بزنید تا docker-compose.yml تازه نوشته شود (سرور Bot API باید با همان کاربر ربات اجرا شود).",
  fetchFailed: "این فایل دریافت نشد؛ دوباره بفرستید.",
  title: "🎙 <b>ویدیو و صدا به زیرنویس</b>",
  file: "• {name} — {dur}",
  output: "خروجی: {out}",
  outFa: "زیرنویس فارسی + زیرنویس زبان اصلی",
  outSrc: "فقط زیرنویس زبان اصلی",
  lang: "زبان گفتار: {lang}",
  model: "مدل ترجمه: {model}",
  byPlan: "💎 از سهمیهٔ پلن «{plan}» ({min} دقیقه)",
  cost: "هزینه: <b>{cost}</b> اعتبار ({min} دقیقه) · اعتبار شما: {balance}",
  modelNotReady: "⚠️ مدل ترجمه آماده نیست؛ «فقط زبان اصلی» را انتخاب کنید یا بعداً امتحان کنید.",
  modelNotReadyShort: "مدل ترجمه آماده نیست؛ «فقط زبان اصلی» را انتخاب کنید.",
  cancelling: "در حال لغو…",
  processing: "این فایل در حال پردازش است.",
  started: "شروع شد؛ نتیجه همین‌جا می‌آید.",
  queued: "⏳ در صف…",
  progress: "🎙 {name}\nدر حال ساخت زیرنویس… {p}٪",
  stQueue: "⏳ در صف",
  stQueueAhead: "⏳ در صف؛ {n} کار جلوتر از شماست",
  stDownload: "📥 دریافت فایل از تلگرام…",
  downloadFailed: "فایل از تلگرام دریافت نشد.",
  stExtract: "🎧 استخراج صدا…",
  stStt: "🗣 تبدیل گفتار به متن…",
  stSttPart: "🗣 تبدیل گفتار به متن — بخش {i} از {n}…",
  stRetry: "🗣 سرویس گفتار شلوغ است؛ تلاش دوباره تا {s} ثانیهٔ دیگر…",
  noSpeech: "گفتاری در این فایل پیدا نشد.",
  silence: "{p}٪ سکوت حذف شد",
  stProof: "✍️ بازبینی متن گفتار (غلط‌های شنیداری و نشانه‌گذاری)…",
  stProofN: "✍️ بازبینی متن گفتار… {d} از {n}",
  proofed: "{n} خط بازبینی شد",
  stTr: "🇮🇷 ترجمه به فارسی…",
  stTrN: "🇮🇷 ترجمه به فارسی… {d} از {n}",
  trFailed: "ترجمه انجام نشد ({error})؛ هزینهٔ ترجمه برگشت",
  trError: "خطای سرویس ترجمه",
  stSend: "📤 ارسال فایل‌ها…",
  capFa: "✅ {name}\nزیرنویس فارسی · {done} از {lines} خط",
  capSrc: "✅ زیرنویس زبان اصلی{lang} · {lines} خط",
  capSrcWithFa: "📝 زیرنویس زبان اصلی{lang} · {lines} خط",
  capLang: " ({lang})",
  done: "✅ زیرنویس آماده شد: {name}\nمدت: {dur} · {lines} خط",
  doneNotes: "ℹ️ {notes}",
  doneBack: "{n} اعتبار برگشت داده شد.",
  doneFoot: "اعتبار فعلی: {b} · دانلود دوباره از «📚 کتابخانهٔ من»",
  cancelledBack: "✖️ لغو شد؛ {n} اعتبار برگشت داده شد.",
  failed: "❌ {name}: زیرنویس ساخته نشد ({error}).\nاعتبار این کار ({n}) برگشت داده شد.",
  serviceError: "خطای سرویس",
  planNoCover: "مدت واقعی این فایل {min} دقیقه است و {why}",
  planNoCoverWhy: "پلن آن را پوشش نمی‌دهد",
  outSync: "همگام‌سازی زیرنویس موجود با صدای همین فایل",
  syncAsk: "📄 فایل زیرنویسی را که باید با صدای این فایل همگام شود بفرستید (SRT، VTT یا ASS). یا «✖️ انصراف» را بزنید.",
  syncHave: "زیرنویس برای همگام‌سازی: {name} ({n} خط)",
  syncNone: "زیرنویس برای همگام‌سازی: هنوز نفرستاده‌اید",
  syncNeed: "اول فایل زیرنویس را بفرستید.",
  syncGot: "✅ زیرنویس رسید؛ حالا روی کارت «شروع» را بزنید.",
  syncTooLong: "همگام‌سازی برای فایل‌های تا {m} دقیقه است.",
  stSync: "🔄 همگام‌سازی زیرنویس با صدا…",
  synced: "جابه‌جایی {offset} ثانیه، اطمینان {conf}٪",
  syncedSplits: "، {n} نقطهٔ برش",
  capSync: "✅ {name}\nزیرنویس همگام‌شده · {lines} خط",
  stSpk: "👥 تشخیص گوینده‌ها…",
  stBurn: "🔥 ساخت ویدیو با زیرنویس… {p}٪",
  capBurn: "🎬 {name} با زیرنویس",
  burnTooBig: "ویدیوی زیرنویس‌دار {s} مگابایت شد و از حد ارسال ربات ({m} مگابایت) بزرگ‌تر است؛ هزینه‌اش ({n}) برگشت",
  burnFailed: "ویدیوی زیرنویس‌دار ساخته نشد ({error})؛ هزینه‌اش ({n}) برگشت",
  burnNoVideo: "این فایل تصویر ندارد؛ هزینهٔ زیرنویس سوخته ({n}) برگشت",
  burnTooLong: "زیرنویس سوخته برای ویدیوهای تا {m} دقیقه است.",
  spkFound: "{n} گوینده"
};
TX.register("media", "ویدیو و صدا به زیرنویس", "media.", M, {
  off: "خاموش است", notReady: "گفتار به متن آماده نیست", tooBigPublic: "فایل بزرگ، سرور عمومی ({s} {m})", tooBigLocal: "فایل بزرگ ({s} {m})", tooLong: "فایل طولانی ({d} {m})", checking: "در حال بررسی",
  noAudio: "صدا ندارد", busy: "صف شلوغ", noCredit: "اعتبار کافی نیست ({c} {b})", gone: "کار دیگر نیست", cancelled: "لغو شد", realLonger: "مدت واقعی بیشتر ({d} {c} {b})", localPath: "مشکل دسترسی فایل محلی",
  fetchFailed: "فایل دریافت نشد", title: "کارت: عنوان (HTML)", file: "کارت: فایل ({name} {dur})", output: "کارت: خروجی ({out})", outFa: "خروجی فارسی + اصلی", outSrc: "خروجی فقط زبان اصلی", lang: "کارت: زبان گفتار ({lang})",
  model: "کارت: مدل ترجمه ({model})", byPlan: "کارت: از پلن ({plan} {min})", cost: "کارت: هزینه ({cost} {min} {balance}، HTML)", modelNotReady: "کارت: مدل ترجمه آماده نیست", modelNotReadyShort: "مدل ترجمه آماده نیست (هشدار دکمه)",
  cancelling: "در حال لغو", processing: "در حال پردازش", started: "شروع شد (هشدار دکمه)", queued: "در صف", progress: "پیشرفت ({name} {p})", stQueue: "مرحله: در صف", stQueueAhead: "مرحله: کارهای جلوتر ({n})",
  stDownload: "مرحله: دریافت فایل", downloadFailed: "دریافت از تلگرام نشد", stExtract: "مرحله: استخراج صدا", stStt: "مرحله: گفتار به متن", stSttPart: "مرحله: گفتار به متن، چند بخش ({i} {n})",
  stRetry: "مرحله: تلاش دوباره ({s})", noSpeech: "گفتاری نیست", silence: "یادداشت: سکوت حذف شد ({p})", stProof: "مرحله: بازبینی", stProofN: "مرحله: بازبینی ({d} {n})", proofed: "یادداشت: خط‌های بازبینی‌شده ({n})",
  stTr: "مرحله: ترجمه", stTrN: "مرحله: ترجمه ({d} {n})", trFailed: "یادداشت: ترجمه نشد ({error})", trError: "خطای سرویس ترجمه (پیش‌فرض)", stSend: "مرحله: ارسال فایل‌ها", capFa: "توضیح فایل فارسی ({name} {done} {lines})",
  capSrc: "توضیح فایل زبان اصلی ({lang} {lines})", capSrcWithFa: "توضیح فایل زبان اصلی کنار فارسی ({lang} {lines})", capLang: "نام زبان در توضیح فایل ({lang})", done: "پایان ({name} {dur} {lines})",
  doneNotes: "پایان: یادداشت‌ها ({notes})", doneBack: "پایان: اعتبار برگشتی ({n})", doneFoot: "پایان: اعتبار فعلی ({b})", cancelledBack: "لغو با برگشت اعتبار ({n})", failed: "ساخته نشد ({name} {error} {n})",
  serviceError: "خطای سرویس (پیش‌فرض)", planNoCover: "مدت واقعی بیشتر از پلن ({min} {why})", planNoCoverWhy: "پلن پوشش نمی‌دهد",
  outSync: "خروجی: همگام‌سازی", syncAsk: "درخواست زیرنویس برای همگام‌سازی", syncHave: "کارت: زیرنویس همگام‌سازی ({name} {n})", syncNone: "کارت: زیرنویس همگام‌سازی نرسیده", syncNeed: "اول زیرنویس (هشدار دکمه)",
  syncGot: "زیرنویس همگام‌سازی رسید", syncTooLong: "همگام‌سازی: فایل طولانی ({m})", stSync: "مرحله: همگام‌سازی", synced: "یادداشت: نتیجهٔ همگام‌سازی ({offset} {conf})", syncedSplits: "یادداشت: نقطه‌های برش ({n})",
  capSync: "توضیح فایل همگام‌شده ({name} {lines})", stSpk: "مرحله: تشخیص گوینده", stBurn: "مرحله: زیرنویس سوخته ({p})", capBurn: "توضیح ویدیوی زیرنویس‌دار ({name})",
  burnTooBig: "یادداشت: ویدیوی زیرنویس‌دار بزرگ ({s} {m} {n})", burnFailed: "یادداشت: زیرنویس سوخته ساخته نشد ({error} {n})", burnNoVideo: "یادداشت: فایل تصویر ندارد ({n})", burnTooLong: "زیرنویس سوخته: ویدیوی طولانی ({m})", spkFound: "یادداشت: تعداد گوینده ({n})"
});
/* the card's buttons (tone, model, glossary, spoken language, output use the shared «ui.btn.*» ones) */
const M_BTN = { start: "▶️ شروع ({cost} اعتبار)", startPlan: "▶️ شروع (از پلن)", cancel: "✖️ لغو", modeSync: "🔄 همگام‌سازی", syncSend: "📄 فرستادن زیرنویس" };
TX.register("mediabtn", "دکمه‌های ویدیو و صدا", "media.btn.", M_BTN, { start: "شروع ({cost})", startPlan: "شروع از پلن", cancel: "لغو", modeSync: "خروجی: همگام‌سازی زیرنویس موجود", syncSend: "فرستادن زیرنویس برای همگام‌سازی" });
/* the spoken languages' names (buttons and cards) */
TX.register("lang", "نام زبان‌های گفتار", "lang.btn.", Object.fromEntries(LANGS), Object.fromEntries(LANGS.map(([k, t]) => [k, t + " (" + k + ")"])));
function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
function fmt(s, o) { return String(s).replace(/\{(\w+)\}/g, (m, k) => (o[k] != null ? o[k] : m)); }
function bar(p) { const n = Math.round(Math.max(0, Math.min(1, p)) * 10); return "▓".repeat(n) + "░".repeat(10 - n); }
function nowS() { return Math.floor(Date.now() / 1000); }
function mb(n) { return fa(Math.ceil((Number(n) || 0) / 1048576)); }

class MediaFlow {
  constructor(app) {
    this.app = app;
    this.sem = new Semaphore(Number(app.settings.get("stt_parallel")) || 1);
    this.running = new Map(); // media id → {cancel}
  }
  get s() { return this.app.store; }
  get st() { return this.app.settings; }
  get maxBytes() { return (Number(this.app.cfg.maxDownloadMb) || 20) * 1048576; }
  translateReady(modelId) { return this.app.engine.ready(modelId); }
  /* the transcript proofread: rc's stt_proofread (plan / user / settings) — on, off, or auto (on when the translation
     model is ready) */
  proofOn(rc) { const v = rc.q.stt_proofread, t = rc.models.translate; return v === "on" || (v === "auto" && !!t && this.translateReady(t.id)); }
  /* the catalog entry of the resolved speech-to-text model (null: the global chain) */
  sttEntry(rc) { const m = rc && rc.models.stt; return m && this.app.settings.catalog ? this.app.settings.catalog.get(m.id) : null; }
  dir(id) { return jobDir(this.app.cfg.dataDir, "m" + id); }
  rmDir(id) { try { fs.rmSync(path.join(this.app.cfg.dataDir, "tmp", "m" + id), { recursive: true, force: true }); } catch { /* gone */ } }
  /* the mini app keeps an uploaded video/audio in DATA_DIR/app-files (no Telegram file to fetch again); gone after the job */
  appDir() { return path.join(this.app.cfg.dataDir, "app-files"); }
  dropAppFile(row) {
    if (!row || row.src !== "app" || !row.path || path.dirname(row.path) !== this.appDir()) return;
    try { fs.unlinkSync(row.path); } catch { /* gone */ }
    this.s.run("UPDATE media SET path=NULL WHERE id=?", row.id);
  }

  /* ---------- a media message → card ---------- */
  async onMedia(m) {
    const uid = m.from.id, info = S.mediaOf(m), app = this.app;
    if (this.st.get("stt_enabled") === false) return app.send(uid, this.app.t("media.off"));
    if (info.size && info.size > this.maxBytes) return app.send(uid, fmt(app.cfg.localApi ? this.app.t("media.tooBigLocal") : this.app.t("media.tooBigPublic"), { s: mb(info.size), m: fa(app.cfg.maxDownloadMb) }));
    const big = app.users.mediaDeny(uid, info.size);
    if (big) return app.send(uid, big);
    const rc0 = app.rcFor(uid);
    if (!app.stt.ready(this.sttEntry(rc0))) return app.send(uid, this.app.t("media.notReady"));
    const opts = this.cardOpts(uid);
    const id = Number(this.s.run("INSERT INTO media(user_id,chat_id,file_id,size,name,kind,duration,opts,created_at) VALUES(?,?,?,?,?,?,?,?,?)", uid, m.chat.id, info.file_id, info.size, info.name, info.kind, info.duration, JSON.stringify(opts), nowS()).lastInsertRowid);
    let duration = info.duration, wait = null;
    if (!duration) {
      this.trimOpen(uid, 1);
      /* a file without a length (sent as a document): fetch it now and measure it, so the card can show the price */
      wait = await app.send(uid, this.app.t("media.checking"));
      try {
        const got = await app.tg.downloadTo(info.file_id, path.join(this.dir(id), "input" + (path.extname(info.name) || ".bin")), this.maxBytes);
        const pr = await probe(got.path);
        if (!pr.hasAudio) { this.s.run("UPDATE media SET status='cancelled' WHERE id=?", id); this.rmDir(id); return app.edit(uid, wait.message_id, this.app.t("media.noAudio"), { reply_markup: app.backKb() }); }
        duration = pr.duration;
        this.s.run("UPDATE media SET duration=?, path=?, size=? WHERE id=?", duration, got.path, got.size, id);
      } catch (e) {
        this.s.run("UPDATE media SET status='cancelled' WHERE id=?", id); this.rmDir(id);
        const t = e instanceof TgError && e.code === 413 ? fmt(app.cfg.localApi ? this.app.t("media.tooBigLocal") : this.app.t("media.tooBigPublic"), { s: mb(info.size), m: fa(app.cfg.maxDownloadMb) }) : e.localPath ? this.app.t("media.localPath") : e instanceof SttError ? e.fa : this.app.t("media.fetchFailed");
        app.log("media check:", e.message);
        return app.edit(uid, wait.message_id, t, { reply_markup: app.backKb() });
      }
    }
    const maxMin = Number(app.planconf.view(rc0).get("stt_max_min")) || 240;
    if (duration > maxMin * 60) { this.s.run("UPDATE media SET status='cancelled' WHERE id=?", id); this.rmDir(id); const t = fmt(this.app.t("media.tooLong"), { d: fa(Math.ceil(duration / 60)), m: fa(maxMin) }); return wait ? app.edit(uid, wait.message_id, t, { reply_markup: app.backKb() }) : app.send(uid, t); }
    const v = this.view(id);
    let sent;
    if (wait) { await app.edit(uid, wait.message_id, v.text, { parse_mode: "HTML", reply_markup: v.kb }); sent = wait; }
    else sent = await app.send(uid, v.text, { parse_mode: "HTML", reply_markup: v.kb });
    this.s.run("UPDATE media SET msg_id=? WHERE id=?", sent.message_id, id);
  }
  /* the price of a job: the minutes (source only, or with the translation × the model's multiplier) + each option's price
     (features.js; a percentage option counts on the translation part) → {total, base, trPart, extra, q}. A sync job costs
     only its options (no speech to text, no model). secs: another length than the card's (the measured one). */
  costParts(row, o0, secs, rc0) {
    const dur = secs != null ? secs : row.duration, mins = Math.max(1, Math.ceil((Number(dur) || 0) / 60 - 1e-9)), F = this.st.features;
    const rc = rc0 || this.app.rcFor(row.user_id, o0), o = this.app.planconf.apply(rc, o0);
    if (o.mode === "sync") { const q = F.quote(quoteOpts(o, true), { mins, translate: false }), total = this.app.users.price(q.extra, rc); return { total, base: 0, trPart: 0, extra: total, q }; }
    const faMode = o.mode === "fa", mdl = this.app.effModel(row.user_id, o0, rc), mult = mdl ? mdl.mult : 1;
    const base = S.sttCost(this.st, dur, faMode, mult), trPart = faMode ? Math.max(0, base - S.sttCost(this.st, dur, false, 1)) : 0;
    const q = F.quote(quoteOpts(o, true), { cost: trPart, mins, translate: faMode });
    /* the user's price percent (planconf price_pct) scales the whole price and each part of it */
    const U = this.app.users, total = U.price(base + q.extra, rc), pb = Math.min(total, U.price(base, rc));
    return { total, base: pb, trPart: Math.min(pb, U.price(trPart, rc)), extra: total - pb, q };
  }
  cost(row, o, secs, rc) { return this.costParts(row, o, secs, rc).total; }
  /* what this job needs from a plan (plans.js decide) */
  need(row, o) {
    const mins = Math.max(1, Math.ceil((Number(row.duration) || 0) / 60 - 1e-9)), faMode = o.mode === "fa", rc = this.app.rcFor(row.user_id, o);
    const q = this.costParts(row, o, null, rc).q;
    return { metrics: { media_min: mins, media_min_day: mins, jobs_day: 1 }, each: { max_media_min: mins, max_media_mb: Math.ceil((Number(row.size) || 0) / 1048576) },
      features: [faMode ? "media_fa" : "media_src"].concat(faMode && o.series ? ["glossary"] : [], q.features), tone: faMode ? o.tone : null, model: faMode ? this.app.needModel(rc) : null, jobs: 1, tokens: faMode || !!o.spk,
      langs: q.langs, formats: q.formats };
  }
  entitle(row, o) { return this.app.settings.plans.decide(row.user_id, this.need(row, o), { admin: this.app.isAdmin(row.user_id) }); }
  view(id, sub) {
    const row = this.s.get("SELECT * FROM media WHERE id=?", id), o = JSON.parse(row.opts), app = this.app;
    const ent = this.entitle(row, o), byPlan = ent.via === "plan";
    const total = byPlan ? 0 : this.cost(row, o), bal = this.s.user(row.user_id).credits, faMode = o.mode === "fa", sync = o.mode === "sync";
    const rc = app.rcFor(row.user_id, o), oa = app.planconf.apply(rc, o), mdl = app.effModel(row.user_id, o, rc), toneId = ZLLM.TONES[o.tone] ? o.tone : "natural", T = (k, v) => app.t(k, v);
    const ser = o.series ? this.s.get("SELECT name FROM series WHERE id=? AND user_id=?", o.series, row.user_id) : null;
    const mins = fa(Math.max(1, Math.ceil(row.duration / 60 - 1e-9)));
    const inp = sync && row.input ? JSON.parse(row.input) : null;
    const lines = [T("media.title"), "", T("media.file", { name: esc(row.name), dur: fa(S.fmtDur(row.duration)) }), "",
      T("media.output", { out: T(faMode ? "media.outFa" : sync ? "media.outSync" : "media.outSrc") })];
    if (sync) lines.push(inp ? T("media.syncHave", { name: esc(inp.name), n: fa(inp.cues.length) }) : T("media.syncNone"));
    else lines.push(T("media.lang", { lang: esc(app.langName(o.lang)) }));
    if (faMode) lines.push(T("ui.cardTone", { tone: esc(app.toneName(toneId)), hint: esc(app.toneHint(toneId)) }), T("media.model", { model: esc(mdl ? mdl.title : "—") }),
      T("ui.cardGloss", { gloss: esc(ser ? ser.name : T("ui.noGloss")) }), T("ui.cardNorm", { state: T(o.norm ? "ui.on" : "ui.off") }));
    lines.push(...app.options.summary(faMode ? oa : Object.assign({}, oa, { langs: ["fa"], style: "balanced", prof: "keep", ctx: "", review: false, rules: "", dual: false }), true));
    const ref = app.options.refusedLine(o, row.user_id, true, faMode);
    if (ref.line) lines.push(ref.line);
    const extra = byPlan ? 0 : this.costParts(row, o).extra;
    if (extra > 0 && !sync) lines.push(T("opt.sumExtra", { n: fa(extra) }));
    if (byPlan) lines.push("", T("media.byPlan", { plan: esc(ent.sub.title), min: mins }));
    else if (ent.deny) lines.push("", "⚠️ " + esc(ent.deny === "need_plan" ? app.t("pay.needPlan") : ent.deny));
    else lines.push("", T("media.cost", { cost: fa(total), min: mins, balance: fa(bal) }) + (ent.why ? "\n" + T("ui.planWhy", { why: esc(ent.why) }) : ""));
    if (faMode && !(mdl && this.translateReady(mdl.id))) lines.push(T("media.modelNotReady"));
    if (!byPlan && !ent.deny && bal < total) lines.push(T("ui.lowCredit"));
    const P = "v:" + id + ":", back = [app.backBtn(P + "bk")], cancel = { text: T("media.btn.cancel"), callback_data: P + "x" };
    let kb;
    if (sub === "lang") kb = LANGS.map(([k]) => ({ text: app.sel(o.lang === k, app.langName(k)), callback_data: P + "l:" + k })).reduce((rows, x, i) => { if (i % 3 === 0) rows.push([]); rows[rows.length - 1].push(x); return rows; }, []).concat([back]);
    else if (sub === "tone") kb = app.toneKb(P, o.tone, back);
    else if (sub === "model") kb = app.modelKb(P, row.user_id, mdl ? mdl.id : o.model, back);
    else if (sub === "series") kb = app.seriesKb(P, row.user_id, o.series, back);
    else if (sub && sub.startsWith("o")) kb = app.options.keyboard(P, o, row.user_id, true, sub.slice(1), faMode);
    else {
      const modes = [{ text: app.sel(faMode, T("ui.btn.modeFa")), callback_data: P + "md:fa" }, { text: app.sel(o.mode === "src", T("ui.btn.modeSrc")), callback_data: P + "md:src" }];
      kb = [modes];
      const sy = this.st.features.allowed("sync", row.user_id, app.isAdmin(row.user_id));
      if (sy.ok || sync) kb.push([{ text: app.sel(sync, T("media.btn.modeSync")), callback_data: P + "md:sync" }].concat(sync ? [{ text: T("media.btn.syncSend"), callback_data: P + "ss" }] : []));
      if (!sync) kb.push([{ text: T("ui.btn.langMenu", { lang: app.langName(o.lang) }), callback_data: P + "lm" }]);
      if (faMode) kb.push(...app.optRows(P, toneId, mdl, ser, o.norm));
      kb.push([{ text: T("opt.btn.more"), callback_data: P + "o" }]);
      kb.push(ent.deny || ref.bad.length ? [{ text: app.t("btn.plans"), callback_data: "p:l" }, cancel]
        : byPlan ? [{ text: T("media.btn.startPlan"), callback_data: P + "go" }, cancel]
          : bal < total ? [{ text: T("btn.buy"), callback_data: "buyl" }, cancel] : [{ text: T("media.btn.start", { cost: fa(total) }), callback_data: P + "go" }, cancel]);
    }
    return { text: lines.join("\n"), kb: { inline_keyboard: kb }, total, opts: o, row, ent, refused: ref.bad };
  }

  /* a new card's options: the user's last choices (prefs) */
  cardOpts(uid) {
    const p = this.s.prefs(uid);
    return Object.assign({ mode: p.sttMode === "src" ? "src" : "fa", lang: p.sttLang || this.st.get("stt_lang") || "auto", tone: p.tone || "natural", model: p.model || this.st.get("default_model"), mp: !!p.mp, series: p.series || 0, norm: p.norm !== false }, fromPrefs(p, this.st));
  }
  /* the subtitle a sync card re-times (bytes of an SRT/VTT/ASS) → null, or why not */
  setSyncInput(row, name, buf, size) {
    const app = this.app;
    if (size > Number(this.st.get("max_file_kb")) * 1024) return app.t("tooBig");
    let cues;
    try { cues = subs.parse(subs.decode(buf)); } catch { return app.t("notSub"); }
    if (!cues.length) return app.t("empty");
    this.s.run("UPDATE media SET input=? WHERE id=?", JSON.stringify({ name: name || "subtitle.srt", cues: cues.map((c) => ({ start: c.start, end: c.end, original: c.original })) }), row.id);
    return null;
  }
  /* the card's options were changed: saved on the card and as the user's prefs (the next card starts from them) */
  saveOpts(row, o) {
    this.s.run("UPDATE media SET opts=? WHERE id=?", JSON.stringify(o), row.id);
    const p = this.s.prefs(row.user_id); Object.assign(p, { sttMode: o.mode === "sync" ? p.sttMode : o.mode, sttLang: o.lang, tone: o.tone, model: o.model, mp: !!o.mp, series: o.series, norm: o.norm }); toPrefs(o, p); this.s.setPrefs(row.user_id, p);
  }
  /* «همگام‌سازی» for this card: null, or why not */
  syncDeny(row, uid) {
    const app = this.app, a = this.st.features.allowed("sync", uid, app.isAdmin(uid));
    if (!a.ok) return a.why === "plan" ? app.t("opt.needPlan") : a.why === "admin" ? app.t("opt.adminOnly") : app.t("gone");
    const cap = this.st.features.cap("sync");
    if (cap && row.duration > cap * 60) return app.t("media.syncTooLong", { m: fa(cap) });
    return null;
  }
  /* ---------- buttons ---------- */
  async onCallback(q, data, ans) {
    const uid = q.from.id, msg = q.message, [, sid, act, val] = data.split(":"), id = Number(sid), app = this.app;
    const row = this.s.get("SELECT * FROM media WHERE id=? AND user_id=?", id, uid);
    if (!row) return ans(this.app.t("media.gone"));
    if (act === "c") { // cancel a queued or running job
      const r = this.running.get(id);
      if (r) { r.cancel = true; return ans(this.app.t("media.cancelling")); }
      return ans(this.app.t("media.gone"));
    }
    if (row.status !== "open") return ans(row.status === "running" || row.status === "queued" ? this.app.t("media.processing") : this.app.t("media.gone"));
    const o = JSON.parse(row.opts);
    const save = () => this.saveOpts(row, o);
    let sub = null;
    if (act === "lm") sub = "lang"; else if (act === "tm") sub = "tone"; else if (act === "mm") sub = "model"; else if (act === "sm") sub = "series";
    else if (act === "md" && (val === "fa" || val === "src")) { o.mode = val; save(); }
    else if (act === "md" && val === "sync") {
      const deny = this.syncDeny(row, uid);
      if (deny) return ans(deny, true);
      o.mode = "sync"; save();
      if (!row.input) { this.app.state.set(uid, { kind: "sync_sub", id, chat: msg.chat.id, mid: msg.message_id }); await ans(); await app.edit(msg.chat.id, msg.message_id, this.view(id).text, { parse_mode: "HTML", reply_markup: this.view(id).kb }); return app.send(uid, app.t("media.syncAsk"), { reply_markup: app.guideCancelKb() }); }
    }
    else if (act === "ss") { this.app.state.set(uid, { kind: "sync_sub", id, chat: msg.chat.id, mid: msg.message_id }); await ans(); return app.send(uid, app.t("media.syncAsk"), { reply_markup: app.guideCancelKb() }); }
    else if (act === "o") {
      const r = app.options.act(data.split(":").slice(3), o, uid, true);
      if (r.alert) return ans(r.alert, true);
      if (r.ask) { this.app.state.set(uid, { kind: "opt_ctx", card: "v", id, chat: msg.chat.id, mid: msg.message_id }); await ans(); return app.send(uid, app.t("opt.ctxAsk", { n: fa(this.st.features.cap("context") || 1500) }), { reply_markup: { inline_keyboard: [[{ text: app.t("btn.cancel"), callback_data: "w:x" }]] } }); }
      save(); sub = "o" + (r.sub || "");
    }
    else if (act === "l" && LANG_FA[val]) { o.lang = val; save(); }
    else if (app.cardAct(o, uid, act, val)) save();
    else if (act === "x") {
      this.s.run("UPDATE media SET status='cancelled' WHERE id=?", id); this.rmDir(id);
      await ans(this.app.t("media.cancelled"));
      return app.edit(msg.chat.id, msg.message_id, this.app.t("ui.cardCancelled"), { reply_markup: app.backKb() });
    } else if (act === "go") return this.start(row, q, ans);
    await ans();
    const v = this.view(id, sub);
    return app.edit(msg.chat.id, msg.message_id, v.text, { parse_mode: "HTML", reply_markup: v.kb });
  }

  async start(row, q, ans) {
    const chat = q.message.chat.id, mid = q.message.message_id, r = this.begin(row, chat, mid);
    if (r.error) return ans(r.error, true);
    await ans(this.app.t("media.started"));
    await this.app.edit(chat, mid, this.app.t("media.queued"), { reply_markup: this.cancelKb(row.id) });
    r.run();
  }
  /* «شروع» of a video/audio card, from the chat or the mini app: every check, the charge and the job row → {error: text}
     or {ok, job, total, run()}; mid: the card message (null from the mini app) */
  begin(row0, chat, mid) {
    const app = this.app, s = this.s, row = s.get("SELECT * FROM media WHERE id=?", row0.id);
    if (!row || row.status !== "open") return { error: app.t("media.gone") };
    const v = this.view(row.id), o = v.opts;
    /* the models and quality this job uses, fixed now: the paying subscription's plan, the user's override, settings */
    const rc = app.rcFor(row.user_id, o, v.ent.via === "plan" ? v.ent.sub : null), trm = rc.models.translate || {};
    if (o.mode !== "sync" && !app.stt.ready(this.sttEntry(rc))) return { error: app.t("media.notReady") };
    if (o.mode === "fa" && !(trm.id && this.translateReady(trm.id))) return { error: app.t("media.modelNotReadyShort") };
    if (o.mode === "sync" && !row.input) return { error: app.t("media.syncNeed") };
    if (v.refused.length) return { error: app.options.refusedLine(o, row.user_id, true, o.mode === "fa").line };
    const bcap = this.st.features.cap("burn_in");
    if (o.burn && bcap && row.duration > bcap * 60) return { error: app.t("media.burnTooLong", { m: fa(bcap) }) };
    const busy = s.get("SELECT COUNT(*) AS n FROM media WHERE status IN ('queued','running')").n;
    const qmax = Number(this.st.get("stt_queue_max"));
    if (busy >= (Number.isFinite(qmax) ? qmax : 10)) return { error: app.t("media.busy") };
    if (v.ent.deny) return { error: v.ent.deny === "need_plan" ? app.t("pay.needPlan") : v.ent.deny };
    const lim = app.users.limitDeny(row.user_id, rc, 1) || app.users.mediaDeny(row.user_id, row.size);
    if (lim) return { error: lim };
    const plan = v.ent.via === "plan" ? v.ent.sub : null;
    const jid = "s" + crypto.randomBytes(6).toString("hex"), mdl = trm;
    try {
      s.tx(() => {
        if (plan) app.settings.plans.consume(plan, row.user_id, v.ent.amounts, "job:" + jid);
        else s.addCredits(row.user_id, -v.total, "stt", jid);
        s.run("UPDATE media SET status='queued', cost=?, job_id=? WHERE id=?", v.total, jid, row.id);
        s.run("INSERT INTO jobs(id,user_id,source,name,status,cost,model,provider,opts,secs,chat_id,msg_id,created_at) VALUES(?,?,'stt',?,'queued',?,?,?,?,?,?,?,?)",
          jid, row.user_id, row.name, v.total, o.mode === "fa" ? mdl.model || "" : "", o.mode === "fa" ? mdl.provider || "" : "", JSON.stringify(o), row.duration, chat, mid || null, nowS());
        s.run("UPDATE jobs SET resolved=? WHERE id=?", JSON.stringify(rc), jid);
        app.jobLog.add(jid, app.t("job.log_queued"));
        app.logResolved(jid, rc);
      });
    } catch (e) {
      if (e.code === "NO_CREDIT") return { error: fmt(app.t("media.noCredit"), { c: fa(v.total), b: fa(e.balance) }) };
      throw e;
    }
    this.running.set(row.id, { cancel: false });
    return { ok: true, job: jid, total: v.total, run: () => app.track(this.run(row.id, chat, mid, v.total, o, jid)) };
  }
  cancelKb(id) { return { inline_keyboard: [[{ text: this.app.t("media.btn.cancel"), callback_data: "v:" + id + ":c" }]] }; }

  /* ---------- the job ---------- */
  async run(id, chat, mid, cost, o, jid, resume) {
    const app = this.app, s = this.s, ctl = this.running.get(id) || { cancel: false }, cancelled = () => ctl.cancel;
    this.running.set(id, ctl);
    const row0 = s.get("SELECT * FROM media WHERE id=?", id);
    const T = (k, v) => app.t(k, v), L = (k, v) => app.jobLog.add(jid, T(k, v));
    /* the job's resolved models and quality (fixed at start; an older job without them resolves now) */
    const jr = s.get("SELECT resolved FROM jobs WHERE id=?", jid), rc = jr && jr.resolved ? JSON.parse(jr.resolved) : app.rcFor(row0.user_id, o);
    const sv = app.planconf.view(rc), conf = app.planconf.llm(rc), oa = app.planconf.apply(rc, o);
    let stage = T("media.stQueue"), p = 0, lastEdit = 0, timer = null, finished = false;
    const render = () => T("media.progress", { name: esc(row0.name), p: fa(Math.round(p * 100)) }) + "\n" + bar(p) + "\n\n" + stage;
    const flush = async (force) => {
      if (finished || !mid) return; // the mini app reads app.live
      const t = Date.now();
      if (!force && t - lastEdit < 4000) { if (!timer) timer = setTimeout(() => { timer = null; flush(true).catch(() => {}); }, 4000 - (t - lastEdit)); return; }
      lastEdit = t;
      try { await app.edit(chat, mid, render(), { reply_markup: this.cancelKb(id) }); } catch (e) { app.log("stt progress edit:", e.message); }
    };
    const set = (st, pp) => { stage = st; if (pp != null) p = Math.max(p, pp); app.setLive(jid, p, st); flush(false); };
    this.sem.setLimit(Number(this.st.get("stt_parallel")) || 1);
    if (this.sem.busy >= this.sem.n) set(T("media.stQueueAhead", { n: fa(this.sem.waiting + 1) }));
    const faMode = o.mode === "fa", sync = o.mode === "sync", langs = faMode ? (o.langs && o.langs.length ? o.langs : ["fa"]) : [];
    const srcEnd = faMode ? 0.65 : sync ? 0.9 : o.burn ? 0.8 : 0.95;
    const stop = () => { if (cancelled()) throw new SttError(this.app.t("media.cancelled"), "cancelled", { cancelled: true }); };
    try {
      await this.sem.use(async () => {
        /* maintenance: a queued job waits here and goes on when it is turned off */
        await app.gates.waitOpen(row0.user_id, cancelled, () => L("gate.logMaint"));
        stop();
        s.run("UPDATE media SET status='running' WHERE id=?", id);
        s.run("UPDATE jobs SET status='running' WHERE id=?", jid);
        L(resume ? "job.log_resumed" : "job.log_started", { n: fa(resume || 0) });
        const dir = this.dir(id);
        let file = row0.path && fs.existsSync(row0.path) ? row0.path : null;
        if (!file) {
          set(T("media.stDownload"), 0.01);
          try { file = (await app.tg.downloadTo(row0.file_id, path.join(dir, "input" + (path.extname(row0.name) || ".bin")), this.maxBytes)).path; }
          catch (e) {
            if (e instanceof TgError && e.code === 413) throw new SttError(fmt(app.cfg.localApi ? this.app.t("media.tooBigLocal") : this.app.t("media.tooBigPublic"), { s: mb(row0.size), m: fa(app.cfg.maxDownloadMb) }), e.message);
            if (e.localPath) throw new SttError(this.app.t("media.localPath"), e.message, { config: true });
            throw new SttError(T("media.downloadFailed"), e.message);
          }
        }
        /* the length Telegram gave is what the sender's app said (a video can claim 1 s and be 4 hours): measure the file,
           charge the difference or stop, and never transcribe more than was paid for */
        const paid = await this.checkLength(file, row0, o, jid, cost, sv);
        cost = paid.cost;
        const notes = [], base = S.baseName(row0.name), usage = { in: 0, out: 0 };
        let tracks = [], srcCues = null, srcLang = "src", secs = paid.secs, usd = 0, translated = 0, back = 0, engineName = "", spkIds = null;
        let realCost = cost;
        if (sync) {
          /* an existing subtitle re-timed to this audio (zf-avsync, offline) */
          const inp = JSON.parse(row0.input || "null");
          if (!inp || !inp.cues || !inp.cues.length) throw new SttError(T("media.syncNeed"), "no subtitle to sync");
          set(T("media.stSync"), 0.05);
          const r = await syncToAudio(file, inp.cues.map((c) => ({ start: c.start, end: c.end, text: c.original })), { dir, cancelled, maxSecs: paid.maxSecs, duration: paid.secs, onProgress: (stg, f) => set(T("media.stSync"), 0.05 + 0.8 * (stg === "extract" ? f * 0.8 : 0.8 + 0.2 * f)) });
          secs = r.secs || secs;
          notes.push(T("media.synced", { offset: fa(r.offset.toFixed(2)), conf: fa(r.conf) }) + (r.splits ? T("media.syncedSplits", { n: fa(r.splits) }) : ""));
          L("job.log_sync", { offset: r.offset.toFixed(2), conf: r.conf });
          srcCues = r.cues; srcLang = "synced";
          tracks = [{ lang: "synced", track: r.cues.map((c) => ({ start: c.start, end: c.end, text: c.text })) }];
        } else {
          const lang = o.lang && o.lang !== "auto" ? o.lang : "";
          const chatId = rc.models.stt_chat ? rc.models.stt_chat.id : null, useChat = !!o.chat && !!app.stt.chatModel(chatId);
          const tOpts = {
            lang, words: sv.get("stt_words") !== false, vad: oa.vad != null ? oa.vad !== false : this.st.get("stt_vad") !== false, chunkSec: sv.get("stt_chunk_sec"), dir, cancelled, duration: paid.secs, maxSecs: paid.maxSecs,
            entry: this.sttEntry(rc), chatModel: chatId, chatChunkSec: sv.get("stt_chat_chunk_sec"), retries: conf.retries,
            onProgress: (stg, d, n) => {
              if (stg === "extract") set(T("media.stExtract"), 0.03 + 0.07 * (n ? Math.min(1, d / n) : 0));
              else set(n > 1 ? T("media.stSttPart", { i: fa(Math.min(d + 1, n)), n: fa(n) }) : T("media.stStt"), 0.1 + (srcEnd - 0.1) * (n ? d / n : 0));
            },
            onRetry: (e, wait) => set(T("media.stRetry", { s: fa(Math.round(wait / 1000)) }))
          };
          const tr = useChat ? await app.stt.transcribeChat(file, tOpts) : await app.stt.transcribeFile(file, tOpts);
          if (tr.adminAlert) this.alertAdmins("⚠️ گفتار به متن: یک سرویس کار نکرد (کلید، سهمیه یا مدل): " + String(tr.adminAlert.raw || tr.adminAlert.fa || tr.adminAlert.message).slice(0, 300));
          if (!tr.cues.length) throw new SttError(T("media.noSpeech"), "no speech", { noSpeech: true });
          secs = tr.secs;
          /* the real length (Telegram's may be rounded or missing): never charge more, give back what a shorter file costs less */
          realCost = Math.min(cost, this.cost(row0, o, tr.secs, rc));
          back = cost - realCost;
          srcLang = tr.lang || lang || "src";
          let cues = tr.cues;
          engineName = tr.engine ? tr.engine.svc + " | " + tr.engine.model : "";
          notes.push(...tr.notes);
          if (tr.removed > 0.05) notes.push(T("media.silence", { p: fa(Math.round(tr.removed * 100)) }));
          L("job.log_stt", { n: fa(cues.length), engine: engineName });
          if (faMode && this.proofOn(rc)) {
            set(T("media.stProof"), srcEnd);
            const pr = await app.stt.proofread(cues, rc.models.translate ? rc.models.translate.id : o.model, srcLang === "src" ? "" : srcLang, (d, n) => set(T("media.stProofN", { d: fa(d), n: fa(n) }), srcEnd + 0.07 * (d / n)), cancelled,
              { model: rc.models.proofread ? rc.models.proofread.id : null, retries: conf.retries, noThink: conf.noThink });
            if (!pr.skipped) { cues = cues.map((c, i) => Object.assign({}, c, { text: pr.texts[i] })); usage.in += pr.usage.in; usage.out += pr.usage.out; if (pr.changed) notes.push(T("media.proofed", { n: fa(pr.changed) })); }
          }
          stop();
          if (o.spk) {
            set(T("media.stSpk"), faMode ? 0.72 : srcEnd);
            const sp = await app.engine.speakers(cues, rc.models.speakers ? rc.models.speakers.id : rc.models.translate ? rc.models.translate.id : o.model, cancelled, null, conf);
            usage.in += sp.usage.in; usage.out += sp.usage.out;
            if (sp.ids.some(Boolean)) { spkIds = sp.ids; cues = cues.map((c, i) => Object.assign({}, c, { spk: sp.ids[i] || "" })); const nS = new Set(sp.ids.filter(Boolean)).size; notes.push(T("media.spkFound", { n: fa(nS) })); L("job.log_spk", { n: fa(nS) }); }
          }
          srcCues = cues;
          if (faMode) {
            set(T("media.stTr"), 0.73);
            const segs = cues.map((c) => ({ start: c.start, end: c.end, original: c.text, spk: c.spk }));
            try {
              const r = await app.translateAll(segs, o, row0.user_id, row0.name, (f) => set(T("media.stTrN", { d: fa(Math.round(f * 100)), n: fa(100) }), 0.73 + (o.burn ? 0.12 : 0.24) * f), cancelled, jid, rc);
              translated = Math.min(...r.tracks.map((x) => x.translated)); usage.in += r.usage.in; usage.out += r.usage.out; usd = r.usd;
              tracks = r.tracks.map((x) => ({ lang: x.lang, track: cues.map((c, k) => ({ start: c.start, end: c.end, text: x.out[k], spk: c.spk })), spk: !!spkIds }));
              /* lines that did not translate, and languages that failed: their share of the translation part comes back */
              const trAll = Math.max(0, realCost - this.cost(row0, Object.assign({}, o, { mode: "src" }), tr.secs, rc));
              if (segs.length && translated < segs.length) back += Math.floor(trAll * (segs.length - translated) / segs.length);
              if (r.lost) back += Math.floor(trAll * r.lost / r.langs);
            } catch (e) {
              if (cancelled()) throw new SttError(this.app.t("media.cancelled"), "cancelled", { cancelled: true });
              /* the transcript is still worth sending: the translation part is refunded */
              app.log("stt job", jid, "translation failed:", e.raw || e.message);
              back = cost - Math.min(realCost, this.cost(row0, Object.assign({}, o, { mode: "src" }), tr.secs, rc));
              notes.push(T("media.trFailed", { error: String(e.fa || T("media.trError")) }));
              L("job.log_failed", { error: String(e.fa || e.message || e).slice(0, 200) });
              if (e.config || e.quota) this.alertAdmins("⚠️ ترجمهٔ زیرنویس ویدیو به‌خاطر کلید یا اعتبار سرویس مدل انجام نشد: " + String(e.raw || e.fa).slice(0, 300));
            }
          }
        }
        const srcTrack = srcCues.map((c) => ({ start: c.start, end: c.end, text: c.text, spk: c.spk }));
        const srcSrt = S.toSrt(srcCues);
        const faSrt = tracks.length && !sync ? subs.toSrt(srcCues.map((c) => ({ start: c.start, end: c.end })), tracks[0].track.map((x) => x.text)) : sync ? srcSrt : null;
        /* burn-in: the first language (or the source) drawn onto the video */
        let video = null;
        if (o.burn) {
          const burnPrice = this.st.features.price("burn_in", { mins: Math.max(1, Math.ceil(secs / 60 - 1e-9)) }), payBurn = app.settings.plans.paidBy("job:" + jid) ? 0 : burnPrice;
          const btrack = tracks.length ? tracks[0] : { lang: srcLang, track: srcTrack };
          set(T("media.stBurn", { p: fa(0) }), 0.86);
          try {
            const out = path.join(dir, "burned.mp4");
            const r = await burnIn(file, o.dual && tracks.length ? FMT.zip(btrack.track, srcTrack) : btrack.track, out, { settings: sv, dir, cancelled, maxSecs: paid.maxSecs, duration: secs, rtl: app.targetRtl(btrack.lang), bilingual: !!(o.dual && tracks.length), speakers: spkIds ? this.st.get("spk_format") : null, onProgress: (f) => set(T("media.stBurn", { p: fa(Math.round(f * 100)) }), 0.86 + 0.1 * f) });
            const lim = (Number(app.cfg.maxUploadMb) || 50) * 1048576;
            if (r.size > lim) { back += payBurn; notes.push(T("media.burnTooBig", { s: mb(r.size), m: fa(app.cfg.maxUploadMb), n: fa(payBurn) })); L("job.log_burnFail", { error: "size " + mb(r.size) + " MB" }); }
            else video = r;
          } catch (e) {
            if (e && e.cancelled) throw e;
            back += payBurn;
            notes.push(e && e.noVideo ? T("media.burnNoVideo", { n: fa(payBurn) }) : T("media.burnFailed", { error: String((e && e.fa) || (e && e.message) || e).slice(0, 120), n: fa(payBurn) }));
            L("job.log_burnFail", { error: String((e && (e.raw || e.message)) || e).slice(0, 200) });
          }
        }
        set(T("media.stSend"), 0.98);
        back = Math.max(0, Math.min(cost, back));
        const outputs = { tracks: Object.fromEntries(tracks.map((x) => [x.lang, subs.toSrt(x.track, x.track.map((c) => c.text))])), src: sync ? null : srcSrt, spk: spkIds };
        s.tx(() => {
          s.run("UPDATE jobs SET status='done', lines=?, done=?, translated=?, chars=?, tokens_in=?, tokens_out=?, usd=?, result=?, result_src=?, outputs=?, refunded=?, secs=?, provider=COALESCE(NULLIF(provider,''),?), error=?, opts=?, finished_at=? WHERE id=?",
            srcCues.length, srcCues.length, translated, srcCues.reduce((a, c) => a + String(c.text || "").length, 0), usage.in, usage.out, usd, faSrt, sync ? null : srcSrt, JSON.stringify(outputs), back, secs, engineName, notes.join(" · ").slice(0, 300) || null, JSON.stringify(Object.assign({}, o, { srcLang })), nowS(), jid);
          s.run("UPDATE media SET status='done' WHERE id=?", id);
          if (back > 0) s.addCredits(row0.user_id, back, "refund_partial", jid);
          const ps = app.settings.plans.paidBy("job:" + jid);
          if (ps && usage.in + usage.out > 0) app.settings.plans.consume({ id: ps }, row0.user_id, { tokens: usage.in + usage.out }, "job:" + jid + ":tok");
        });
        L("job.log_done", { n: fa(srcCues.length) });
        if (back > 0) L("job.log_refund", { n: fa(back) });
        app.endLive(jid);
        const fmts = o.fmts && o.fmts.length ? o.fmts : ["srt"];
        /* a mini app job is done once it is stored: a chat the bot cannot write to does not undo it (App.deliver) */
        await app.deliver(row0.src, async () => {
        if (sync) {
          const sent = await app.sendTracks(chat, base, tracks, null, Object.assign({}, o, { dual: false }), T("media.capSync", { name: row0.name, lines: fa(srcCues.length) }));
          if (sent && sent.document) s.run("UPDATE jobs SET result_file_id=? WHERE id=?", sent.document.file_id, jid);
        } else {
          if (tracks.length) {
            const sent = await app.sendTracks(chat, base, tracks, o.dual ? srcTrack : null, o, T("media.capFa", { name: row0.name, done: fa(translated), lines: fa(srcCues.length) }));
            if (sent && sent.document) s.run("UPDATE jobs SET result_file_id=? WHERE id=?", sent.document.file_id, jid);
          }
          const cap = T(tracks.length ? "media.capSrcWithFa" : "media.capSrc", { lang: srcLang !== "src" ? T("media.capLang", { lang: app.langName(srcLang) }) : "", lines: fa(srcCues.length) });
          let first = null;
          for (const f of fmts) {
            const r = FMT.render(f, srcTrack, { speakers: spkIds ? this.st.get("spk_format") : null, style: app.assStyle() });
            const sent2 = await app.tg.upload("sendDocument", { chat_id: chat, caption: cap }, { document: { buffer: Buffer.from(r.text, "utf8"), name: FMT.fileName(base, srcLang, f, false), type: r.mime } });
            if (!first) first = sent2;
          }
          if (first && first.document) s.run("UPDATE jobs SET result_src_file_id=? WHERE id=?", first.document.file_id, jid);
        }
        if (video) {
          const sentV = await app.tg.upload("sendVideo", { chat_id: chat, caption: T("media.capBurn", { name: row0.name }), supports_streaming: true, width: video.width, height: video.height }, { video: { path: video.path, name: base + ".sub.mp4", type: "video/mp4" } });
          const fid = sentV && (sentV.video ? sentV.video.file_id : sentV.document ? sentV.document.file_id : null);
          if (fid) { outputs.video = fid; s.run("UPDATE jobs SET outputs=? WHERE id=?", JSON.stringify(outputs), jid); }
          L("job.log_burn", { mb: mb(video.size) });
        }
        });
        finished = true; if (timer) clearTimeout(timer);
        const done = [T("media.done", { name: esc(row0.name), dur: fa(S.fmtDur(secs)), lines: fa(srcCues.length) })];
        if (notes.length) done.push(T("media.doneNotes", { notes: notes.join(" · ") }));
        if (back > 0) done.push(T("media.doneBack", { n: fa(back) }));
        done.push("", T("media.doneFoot", { b: fa(s.user(row0.user_id).credits) }));
        if (mid) { try { await app.edit(chat, mid, done.join("\n"), { reply_markup: app.backKb() }); } catch (e) { app.log("stt final edit:", e.message); } }
      }, conf.priority);
    } catch (e) {
      finished = true; if (timer) clearTimeout(timer);
      app.endLive(jid);
      const j = s.get("SELECT cost, refunded FROM jobs WHERE id=?", jid) || { cost, refunded: 0 }, backAll = j.cost - j.refunded;
      s.tx(() => {
        s.run("UPDATE jobs SET status=?, error=?, refunded=cost, finished_at=? WHERE id=?", e.cancelled ? "cancelled" : "failed", String(e.fa || e.message || e).slice(0, 300), nowS(), jid);
        s.run("UPDATE media SET status=? WHERE id=?", e.cancelled ? "cancelled" : "failed", id);
        if (backAll > 0) s.addCredits(row0.user_id, backAll, e.cancelled ? "refund_cancel" : "refund_failed", jid, true);
        app.settings.plans.release("job:" + jid); app.settings.plans.release("job:" + jid + ":extra");
      });
      app.jobLog.add(jid, e.cancelled ? T("job.log_cancelled") : T("job.log_failed", { error: String(e.fa || e.message || e).slice(0, 200) }));
      app.log("stt job", jid, e.cancelled ? "cancelled" : "failed:", e.raw || e.message);
      const t = e.cancelled ? T("media.cancelledBack", { n: fa(backAll) }) : T("media.failed", { name: esc(row0.name), error: esc(e.fa || T("media.serviceError")), n: fa(backAll) });
      if (mid) { try { await app.edit(chat, mid, t, { reply_markup: app.backKb() }); } catch { try { await app.send(chat, t); } catch { /* ok */ } } }
      if (!e.cancelled && (e.config || e.quota || e.status === 401)) this.alertAdmins("⚠️ گفتار به متن انجام نشد: " + String(e.raw || e.fa || e.message).slice(0, 300));
    } finally {
      this.running.delete(id);
      this.rmDir(id);
      this.dropAppFile(row0);
    }
  }
  /* → {cost, secs, maxSecs}: ffprobe's length of the file; longer than what the card charged → the extra minutes are
     charged now (or the job stops with a full refund); longer than stt_max_min → stops. An unknown length (some
     streams) → transcribe at most the minutes already paid. */
  async checkLength(file, row, o, jid, cost, sv) {
    const app = this.app, s = this.s;
    const maxMin = Number((sv || this.st).get("stt_max_min")) || 240;
    const paidSecs = Math.max(1, Math.ceil((Number(row.duration) || 0) / 60 - 1e-9)) * 60;
    let pr = null;
    try { pr = await probe(file); } catch (e) { app.log("stt probe:", e.raw || e.message); }
    if (pr && !pr.hasAudio) throw new SttError(this.app.t("media.noAudio"), "no audio stream");
    const real = pr && pr.duration > 0 ? pr.duration : 0;
    if (!real) return { cost, secs: row.duration, maxSecs: paidSecs };
    if (real > maxMin * 60 + 1) throw new SttError(fmt(this.app.t("media.tooLong"), { d: fa(Math.ceil(real / 60)), m: fa(maxMin) }), "too long " + real);
    /* a few seconds over Telegram's rounded length is not a longer file */
    const P = app.settings.plans, ps = P.paidBy("job:" + jid);
    if (ps) {
      const paidMin = Math.max(1, Math.ceil((Number(row.duration) || 0) / 60 - 1e-9)), realMin = Math.max(1, Math.ceil(Math.max(Number(row.duration) || 0, real - 3) / 60 - 1e-9));
      if (realMin > paidMin) {
        const sub = P.subView(s.get("SELECT * FROM subscriptions WHERE id=?", ps)), extra = realMin - paidMin;
        const why = sub && P.check(sub, row.user_id, { metrics: { media_min: extra, media_min_day: extra }, each: { max_media_min: realMin } });
        if (!sub || why) throw new SttError(app.t("media.planNoCover", { min: fa(realMin), why: why || app.t("media.planNoCoverWhy") }), "plan does not cover the real length " + real);
        P.consume(sub, row.user_id, { media_min: extra, media_min_day: extra }, "job:" + jid + ":extra");
        s.run("UPDATE jobs SET secs=? WHERE id=?", real, jid); s.run("UPDATE media SET duration=? WHERE id=?", real, row.id);
        return { cost, secs: real, maxSecs: real + 2 };
      }
      return { cost, secs: real, maxSecs: Math.max(real + 2, paidMin * 60) };
    }
    const jr = s.get("SELECT resolved FROM jobs WHERE id=?", jid), rcj = jr && jr.resolved ? JSON.parse(jr.resolved) : null;
    const need = this.cost(row, o, Math.max(Number(row.duration) || 0, real - 3), rcj || undefined);
    if (need > cost) {
      try {
        s.tx(() => {
          s.addCredits(row.user_id, -(need - cost), "stt_extra", jid);
          s.run("UPDATE jobs SET cost=?, secs=? WHERE id=?", need, real, jid);
          s.run("UPDATE media SET cost=?, duration=? WHERE id=?", need, real, row.id);
        });
      } catch (e) {
        if (e.code === "NO_CREDIT") throw new SttError(fmt(this.app.t("media.realLonger"), { d: fa(Math.ceil(real / 60)), c: fa(need), b: fa(e.balance + cost) }), "no credit for the real length " + real);
        throw e;
      }
      return { cost: need, secs: real, maxSecs: real + 2 };
    }
    return { cost, secs: real, maxSecs: Math.max(real + 2, paidSecs) };
  }
  /* a user's media cards that were never started keep their downloaded file at most for the newest `keep` of them, so
     sending many large documents cannot fill the disk (an older card downloads again if it is started) */
  trimOpen(uid, keep = 2) {
    const rows = this.s.all("SELECT id FROM media WHERE user_id=? AND status='open' AND path IS NOT NULL ORDER BY id DESC", uid);
    for (const r of rows.slice(keep)) { this.rmDir(r.id); this.s.run("UPDATE media SET path=NULL WHERE id=?", r.id); }
  }
  /* temp folders of cards nobody started (and anything else left over) older than `hours`; running jobs are kept */
  sweep(hours = 6) {
    const root = path.join(this.app.cfg.dataDir, "tmp");
    let n = 0;
    try {
      for (const f of fs.readdirSync(root)) {
        const m = /^m(\d+)$/.exec(f);
        if (m && this.running.has(Number(m[1]))) continue;
        const p = path.join(root, f);
        try { if (Date.now() - fs.statSync(p).mtimeMs < hours * 3600 * 1000) continue; fs.rmSync(p, { recursive: true, force: true }); n++; } catch { /* gone */ }
        if (m) this.s.run("UPDATE media SET path=NULL WHERE id=?", Number(m[1]));
      }
    } catch { /* no tmp */ }
    return n;
  }
  async alertAdmins(text) { for (const a of this.app.cfg.admins) { try { await this.app.send(a, text); } catch { /* ok */ } } }
  /* after a restart: a video/audio job that was waiting or running runs again (job_resume; charged once, the file is
     fetched from Telegram again) at most job_resume_max times; otherwise it fails and its credits and quota come back */
  recover() {
    const app = this.app, s = this.s, resume = this.st.get("job_resume") !== false, max = Number(this.st.get("job_resume_max"));
    this.resuming = [];
    for (const r of s.all("SELECT * FROM media WHERE status IN ('queued','running')")) {
      const j = r.job_id ? s.get("SELECT * FROM jobs WHERE id=?", r.job_id) : null;
      /* a mini app file (no Telegram file_id) is kept on disk outside tmp/ and is the job's input again */
      const own = r.src === "app" && !r.file_id && r.path && fs.existsSync(r.path);
      if (j && (j.status === "queued" || j.status === "running") && resume && !app.bannedNow(j.user_id) && j.attempts < (Number.isFinite(max) ? max : 2) && j.chat_id && (j.msg_id || own) && (r.file_id || own)) {
        s.run("UPDATE jobs SET status='queued', attempts=attempts+1 WHERE id=?", j.id);
        s.run("UPDATE media SET status='queued', path=? WHERE id=?", own ? r.path : null, r.id);
        this.resuming.push({ id: r.id, j });
        continue;
      }
      s.run("UPDATE media SET status='failed' WHERE id=?", r.id);
      this.dropAppFile(r);
      if (j && (j.status === "queued" || j.status === "running")) app.failJob(j, app.bannedNow(j.user_id) ? "banned" : "restart", app.bannedNow(j.user_id) ? "cancelled" : "failed");
    }
    /* a job row left queued/running without its card (an old crash) */
    for (const j of s.all("SELECT * FROM jobs WHERE status IN ('queued','running') AND source='stt'")) if (!this.resuming.some((x) => x.j.id === j.id)) app.failJob(j, "restart");
    s.run("UPDATE media SET status='cancelled', path=NULL WHERE status='open' AND created_at<?", nowS() - 86400);
  }
  resumeAll() {
    for (const { id, j } of this.resuming || []) {
      this.running.set(id, { cancel: false });
      this.app.track(this.run(id, j.chat_id, j.msg_id, j.cost, JSON.parse(j.opts || "{}"), j.id, j.attempts + 1));
    }
    this.resuming = [];
  }
  /* «اجرای دوباره» of a video/audio job: a new card from the same Telegram file and options */
  async rerun(uid, j) {
    const app = this.app, id = this.rerunRow(uid, j, "bot");
    if (!id) return app.send(uid, app.t("job.noInput"));
    const v = this.view(id), sent = await app.send(uid, v.text, { parse_mode: "HTML", reply_markup: v.kb });
    this.s.run("UPDATE media SET msg_id=? WHERE id=?", sent.message_id, id);
    return sent;
  }
  /* a new card (of source src) from the Telegram file and options of job j → its id, or null (no Telegram file: a mini
     app upload is not kept after its job) */
  rerunRow(uid, j, src) {
    const old = this.s.get("SELECT * FROM media WHERE job_id=? AND user_id=?", j.id, uid);
    if (!old || !old.file_id) return null;
    return Number(this.s.run("INSERT INTO media(user_id,chat_id,file_id,size,name,kind,duration,opts,input,created_at,src) VALUES(?,?,?,?,?,?,?,?,?,?,?)", uid, old.chat_id, old.file_id, old.size, old.name, old.kind, old.duration, old.opts || "{}", old.input, nowS(), src || "bot").lastInsertRowid);
  }
  /* «دربارهٔ ویدیو» typed for a video card (App.onState) */
  async setContext(uid, st, ctx) {
    const app = this.app, row = this.s.get("SELECT * FROM media WHERE id=? AND user_id=? AND status='open'", st.id, uid);
    if (!row) return app.send(uid, app.t("media.gone"));
    const o = JSON.parse(row.opts); o.ctx = ctx;
    this.s.run("UPDATE media SET opts=? WHERE id=?", JSON.stringify(o), row.id);
    await app.send(uid, app.t("opt.ctxSaved"), { noMenu: true });
    const v = this.view(row.id);
    try { await app.edit(st.chat, st.mid, v.text, { parse_mode: "HTML", reply_markup: v.kb }); } catch { /* the card is gone */ }
  }
  /* the subtitle file for a sync card (App.onState «sync_sub») */
  async attachSync(m, st) {
    const app = this.app, uid = m.from.id, d = m.document, row = this.s.get("SELECT * FROM media WHERE id=? AND user_id=? AND status='open'", st.id, uid);
    if (!row) return app.send(uid, app.t("media.gone"));
    const maxB = Number(this.st.get("max_file_kb")) * 1024;
    if (d.file_size && d.file_size > maxB) return app.send(uid, app.t("tooBig"));
    let buf;
    try { buf = await app.tg.download(d.file_id, maxB); } catch { return app.send(uid, app.t("notSub")); }
    const err = this.setSyncInput(row, d.file_name, buf, d.file_size || buf.length);
    if (err) return app.send(uid, err);
    await app.send(uid, app.t("media.syncGot"), { noMenu: true });
    const v = this.view(row.id);
    try { await app.edit(st.chat, st.mid, v.text, { parse_mode: "HTML", reply_markup: v.kb }); } catch { const sent = await app.send(uid, v.text, { parse_mode: "HTML", reply_markup: v.kb }); this.s.run("UPDATE media SET msg_id=? WHERE id=?", sent.message_id, row.id); }
  }
}

module.exports = { MediaFlow, LANGS, M, M_BTN };
