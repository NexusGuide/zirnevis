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
const { MediaFlow } = require("./media");
const stt = require("./stt");
const subs = require("./subs");
const gloss = require("./gloss");
const links = require("./links");
const { ZFJ, ZLLM } = require("./shared");

const T = {
  welcome: "سلام! 👋 من ربات «زیرنویس فارسی» هستم.\n\n📄 فایل زیرنویس (SRT، VTT یا ASS) بفرستید تا به فارسی روان ترجمه‌اش کنم؛ چند فایل (یک فصل کامل) را هم می‌شود با هم فرستاد.\n🎙 ویدیو یا صدا بفرستید تا از گفتارش زیرنویس (زبان اصلی و فارسی) بسازم.\n\nبقیهٔ کارها با دکمه‌های زیر:",
  help: "📘 راهنما\n\n۱. فایل زیرنویس انگلیسی (یا هر زبان دیگر) را بفرستید؛ چند فایل با هم = ترجمهٔ گروهی یک فصل.\n۲. لحن، مدل و واژه‌نامهٔ مجموعه را با دکمه‌ها انتخاب کنید و «شروع ترجمه» را بزنید.\n۳. هزینه پیش از شروع نشان داده می‌شود؛ خط‌هایی که ترجمه نشوند اعتبارشان برمی‌گردد.\n۴. 🎙 ویدیو یا صدا بفرستید (ویدیو، فایل صوتی، یادداشت صوتی یا فایل): از گفتارش زیرنویس زبان اصلی ساخته می‌شود و اگر بخواهید به فارسی ترجمه می‌شود؛ هزینه بر اساس دقیقه است.\n\n📚 کتابخانه: کارهای قبلی و دانلود دوباره · 📖 واژه‌نامه: اسم‌ها و اصطلاح‌های هر مجموعه (فایل بستهٔ مشترک برنامه را هم می‌پذیرد) · 🛒 خرید با Telegram Stars · 🎁 لینک دعوت\nهمهٔ این‌ها در منوی /start هستند.",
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
  unknown: "برای ترجمه، فایل زیرنویس بفرستید؛ برای ساخت زیرنویس، ویدیو یا صدا. منو: /start",
  supAsk: "🧾 پشتیبانی پرداخت\n\n{text}\n\nپیامتان را همین‌جا بنویسید (یک پیام)؛ با فهرست پرداخت‌هایتان برای پشتیبانی فرستاده می‌شود."
};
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
    this.engine = new Engine({ store: this.store, settings: this.settings, fetch: this.fetch, log: this.log });
    this.uploader = new Uploader({ store: this.store, settings: this.settings, tg: this.tg, cfg, log: this.log });
    this.stt = new SttEngine({ settings: this.settings, engine: this.engine, fetch: this.fetch, dataDir: cfg.dataDir, log: this.log });
    this.media = new MediaFlow(this);
    this.admin = new Admin(this);
    this.me = null;
    this.queues = new Map();   // user id → promise chain
    this.state = new Map();    // user id → {kind, …} waiting for a text/file from that user
    this.running = new Map();  // batch id → {cancel}
    this.bg = new Set();       // background work (tests wait for it)
  }
  isAdmin(uid) { return this.cfg.admins.includes(Number(uid)); }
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
      });
    }
    s.run("UPDATE batches SET status='failed' WHERE status='running'");
    this.media.recover();
  }
  track(p) { this.bg.add(p); p.finally(() => this.bg.delete(p)); return p; }
  async idle() { while (this.bg.size) await Promise.allSettled([...this.bg]); }
  send(chatId, text, extra) { return this.tg.call("sendMessage", Object.assign({ chat_id: chatId, text, disable_web_page_preview: true }, extra || {})); }
  async edit(chatId, msgId, text, extra) {
    try { return await this.tg.call("editMessageText", Object.assign({ chat_id: chatId, message_id: msgId, text, disable_web_page_preview: true }, extra || {})); }
    catch (e) { if (!notModified(e)) throw e; return null; }
  }
  priceText() {
    const s = this.settings;
    const sub = s.get("price_mode") === "kchar" ? fa(s.get("price_per_kchar")) + " اعتبار برای هر ۱۰۰۰ نویسهٔ متن اصلی" : fa(s.get("price_per_line")) + " اعتبار برای هر خط زیرنویس";
    if (s.get("stt_enabled") === false) return sub;
    return sub + "\nویدیو/صدا: " + fa(s.get("stt_price_min")) + " اعتبار برای هر دقیقه (فقط زبان اصلی)، " + fa(s.get("stt_tr_price_min")) + " اعتبار با ترجمهٔ فارسی";
  }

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
      if (w.trial || w.refBonus) await this.send(uid, "🎁 " + fa(w.trial + w.refBonus) + " اعتبار هدیه برای شروع به حساب شما اضافه شد.");
    }
    if (m.successful_payment) return this.onPaid(m);
    const cmd = text.startsWith("/") ? text.split(/\s+/)[0].split("@")[0].toLowerCase() : "";
    const arg = cmd ? text.slice(text.indexOf(cmd) + cmd.length).replace(/^@\S+/, "").trim() : "";
    if (user.banned && !this.isAdmin(uid) && cmd !== "/terms" && cmd !== "/paysupport") return this.send(uid, T.banned);
    if (cmd) this.state.delete(uid);
    if (this.isAdmin(uid) && (await this.admin.onMessage(m, cmd, arg))) return;
    if (cmd === "/start") {
      if (arg && !/^ref_\d+$/.test(arg)) return this.uploader.deliver(uid, arg);
      return this.showMenu(uid);
    }
    if (cmd === "/menu") return this.showMenu(uid);
    if (cmd === "/help") return this.send(uid, T.help, { reply_markup: this.backKb() });
    if (cmd === "/terms") return this.send(uid, "📜 شرایط استفاده\n\n" + this.settings.get("terms"), { reply_markup: this.backKb() });
    if (cmd === "/paysupport") return this.paySupport(m, arg);
    if (cmd === "/balance") return this.send(uid, this.balanceText(uid), { reply_markup: this.balanceKb() });
    if (cmd === "/buy") return this.showBuy(uid);
    if (cmd === "/invite") return this.send(uid, this.inviteText(uid), { reply_markup: this.backKb() });
    if (cmd === "/my") return this.showLibrary(uid, 0);
    if (cmd === "/glossary") return this.showGlossary(uid);
    if (cmd === "/cancel") { this.state.delete(uid); return this.send(uid, T.cancelled); }
    const st = this.state.get(uid);
    if (st) return this.onState(m, st);
    if (stt.mediaOf(m)) return this.media.onMedia(m);
    if (m.document) return this.onDocument(m);
    if (cmd) return this.send(uid, T.unknown);
    return this.send(uid, T.unknown);
  }

  /* ---------- the inline menu (instead of typing commands) ---------- */
  menuKb(uid) {
    const kb = [
      [{ text: "📚 کتابخانهٔ من", callback_data: "u:my" }, { text: "💰 اعتبار من", callback_data: "u:bal" }],
      [{ text: "🛒 خرید اعتبار", callback_data: "buyl" }, { text: "🎁 دعوت دوستان", callback_data: "u:inv" }],
      [{ text: "📖 واژه‌نامه‌ها", callback_data: "u:gl" }, { text: "📘 راهنما", callback_data: "u:help" }],
      [{ text: "📜 شرایط استفاده", callback_data: "u:terms" }, { text: "🧾 پشتیبانی پرداخت", callback_data: "u:sup" }]
    ];
    if (this.isAdmin(uid)) {
      const row = [{ text: "🛠 مدیریت", callback_data: "a:main" }];
      if (/^https:\/\//.test(this.cfg.publicUrl || "")) row.push({ text: "🌐 پنل وب", url: this.cfg.publicUrl + "/admin" });
      kb.push(row);
    }
    return { inline_keyboard: kb };
  }
  backKb() { return { inline_keyboard: [[{ text: "↩️ منو", callback_data: "u:menu" }]] }; }
  balanceKb() { return { inline_keyboard: [[{ text: "🛒 خرید اعتبار", callback_data: "buyl" }, { text: "🎁 دعوت دوستان", callback_data: "u:inv" }], [{ text: "↩️ منو", callback_data: "u:menu" }]] }; }
  balanceText(uid) { return fmt(T.balance, { b: fa(this.store.user(uid).credits), price: this.priceText() }); }
  inviteText(uid) { return fmt(T.invite, { link: "https://t.me/" + this.username + "?start=ref_" + uid, n: fa(this.settings.get("ref_bonus_new")), r: fa(this.settings.get("ref_bonus")) }); }
  showMenu(uid, msg) {
    const text = this.settings.get("welcome") || T.welcome, extra = { reply_markup: this.menuKb(uid) };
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
    if (act === "help") return show(T.help, this.backKb());
    if (act === "terms") return show("📜 شرایط استفاده\n\n" + this.settings.get("terms"), this.backKb());
    if (act === "my") return this.showLibrary(uid, 0, msg);
    if (act === "gl") return this.showGlossary(uid, msg);
    if (act === "sup") { this.state.set(uid, { kind: "paysupport" }); return show(fmt(T.supAsk, { text: this.settings.get("support") }), { inline_keyboard: [[{ text: "✖️ انصراف", callback_data: "u:menu" }]] }); }
  }

  /* ---------- payments ---------- */
  async showBuy(uid) {
    const p = this.billing.packages();
    if (!p.length) return this.send(uid, T.noPkg);
    return this.send(uid, T.buy + "\n\nاعتبار فعلی: " + fa(this.store.user(uid).credits) + "\nهزینه: " + this.priceText(), {
      reply_markup: { inline_keyboard: p.map((x) => [{ text: "⭐ " + fa(x.stars) + " ← " + fa(x.credits) + " اعتبار" + (x.title ? " (" + x.title + ")" : ""), callback_data: "buy:" + x.id }]) }
    });
  }
  async onPaid(m) {
    const r = this.billing.paid(m);
    if (r.dup) return;
    await this.send(m.from.id, fmt(T.paid, { c: fa(r.credits), b: fa(r.balance) }));
    if (r.refPaid) { try { await this.send(r.refPaid.to, "🎉 یکی از دوستانی که دعوت کرده بودید خرید کرد؛ " + fa(r.refPaid.bonus) + " اعتبار هدیه گرفتید."); } catch { /* inviter left */ } }
    for (const a of this.cfg.admins) { try { await this.send(a, "⭐ پرداخت تازه: " + fa(r.stars) + " Stars از " + (m.from.username ? "@" + m.from.username : m.from.id) + " (" + fa(r.credits) + " اعتبار)\nشناسهٔ پرداخت: " + m.successful_payment.telegram_payment_charge_id); } catch { /* ok */ } }
  }
  async paySupport(m, arg) {
    const uid = m.from.id;
    if (!arg) { this.state.set(uid, { kind: "paysupport" }); return this.send(uid, fmt(T.supAsk, { text: this.settings.get("support") }), { reply_markup: { inline_keyboard: [[{ text: "✖️ انصراف", callback_data: "u:menu" }]] } }); }
    const pays = this.store.all("SELECT * FROM payments WHERE user_id=? ORDER BY id DESC LIMIT 5", uid);
    const who = (m.from.username ? "@" + m.from.username + " " : "") + m.from.id;
    const txt = "🧾 پشتیبانی پرداخت از " + who + ":\n" + arg + "\n\nپرداخت‌ها:\n" + (pays.map((p) => "• " + fa(p.stars) + "⭐ " + p.status + " " + p.charge_id).join("\n") || "—");
    for (const a of this.cfg.admins) { try { await this.send(a, txt, { reply_markup: { inline_keyboard: [[{ text: "💬 پاسخ", callback_data: "a:rp:" + m.from.id }, { text: "👤 کاربر", callback_data: "a:ui:" + m.from.id }]] } }); } catch { /* ok */ } }
    return this.send(uid, T.paySupportSent, { reply_markup: this.backKb() });
  }

  /* ---------- a subtitle file → the open batch ---------- */
  openBatch(uid) { return this.store.get("SELECT * FROM batches WHERE user_id=? AND status='open' ORDER BY id DESC LIMIT 1", uid); }
  async onDocument(m) {
    const uid = m.from.id, d = m.document, name = d.file_name || "subtitle.srt";
    if (/\.(json|csv|txt)$/i.test(name)) return this.send(uid, "برای افزودن واژه‌نامه، اول «📖 واژه‌نامه‌ها» را در منو بزنید و مجموعه را انتخاب کنید، بعد همین فایل را بفرستید.");
    if (!subs.isSubName(name)) return this.send(uid, T.notSub);
    const maxB = Number(this.settings.get("max_file_kb")) * 1024;
    if (d.file_size && d.file_size > maxB) return this.send(uid, T.tooBig);
    let cues;
    try { cues = subs.parse(subs.decode(await this.tg.download(d.file_id, maxB))); }
    catch (e) { if (e instanceof TgError && e.code === 413) return this.send(uid, T.tooBig); throw e; }
    if (!cues.length) return this.send(uid, T.empty);
    const maxL = Number(this.settings.get("max_lines"));
    if (cues.length > maxL) return this.send(uid, fmt(T.tooMany, { n: fa(maxL) }));
    let b = this.openBatch(uid);
    if (b && nowS() - b.created_at > 6 * 3600) { this.store.run("UPDATE batches SET status='cancelled' WHERE id=?", b.id); b = null; }
    if (b && this.store.get("SELECT COUNT(*) AS n FROM drafts WHERE batch_id=?", b.id).n >= Number(this.settings.get("max_batch_files"))) return this.send(uid, fmt(T.batchFull, { n: fa(this.settings.get("max_batch_files")) }));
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
  batchCost(b, drafts) {
    const o = JSON.parse(b.opts), m = this.engine.model(o.model), mult = m ? m.mult : 1;
    return drafts.map((d) => cost(this.settings, d.lines, d.chars, mult));
  }
  batchView(id, view) {
    const b = this.store.get("SELECT * FROM batches WHERE id=?", id), o = JSON.parse(b.opts);
    const drafts = this.store.all("SELECT id,name,lines,chars FROM drafts WHERE batch_id=? ORDER BY id", id);
    const costs = this.batchCost(b, drafts), total = costs.reduce((a, c) => a + c, 0), bal = this.store.user(b.user_id).credits;
    const m = this.engine.model(o.model), tone = ZLLM.TONES[o.tone] || ZLLM.TONES.natural;
    const ser = o.series ? this.store.get("SELECT name FROM series WHERE id=? AND user_id=?", o.series, b.user_id) : null;
    const lines = [drafts.length > 1 ? "🎬 <b>ترجمهٔ گروهی: " + fa(drafts.length) + " فایل</b>" : "🎬 <b>ترجمهٔ زیرنویس</b>", ""];
    drafts.slice(0, 30).forEach((d, i) => lines.push("• " + esc(d.name) + " — " + fa(d.lines) + " خط — " + fa(costs[i]) + " اعتبار"));
    lines.push("", "لحن: " + tone.fa + " — <i>" + esc(tone.h) + "</i>", "مدل: " + esc(m ? m.title : "—"), "واژه‌نامه: " + esc(ser ? ser.name : "بدون واژه‌نامه"), "یکدست‌سازی املایی: " + (o.norm ? "روشن" : "خاموش"));
    lines.push("", "هزینه: <b>" + fa(total) + "</b> اعتبار · اعتبار شما: " + fa(bal));
    if (bal < total) lines.push("⚠️ اعتبار کافی نیست؛ اول «🛒 خرید اعتبار».");
    const P = "b:" + id + ":";
    let kb;
    if (view === "tone") kb = TONE_ORDER.map((k) => ({ text: (o.tone === k ? "✓ " : "") + ZLLM.TONES[k].fa, callback_data: P + "t:" + k })).reduce((rows, x, i) => { if (i % 3 === 0) rows.push([]); rows[rows.length - 1].push(x); return rows; }, []).concat([[{ text: "↩️ بازگشت", callback_data: P + "bk" }]]);
    else if (view === "model") kb = this.engine.models().map((x) => [{ text: (o.model === x.id ? "✓ " : "") + x.title + (x.mult !== 1 ? " (×" + fa(x.mult) + ")" : ""), callback_data: P + "m:" + x.id }]).concat([[{ text: "↩️ بازگشت", callback_data: P + "bk" }]]);
    else if (view === "series") kb = [[{ text: (!o.series ? "✓ " : "") + "بدون واژه‌نامه", callback_data: P + "s:0" }]].concat(this.store.all("SELECT id,name FROM series WHERE user_id=? ORDER BY id DESC LIMIT 20", b.user_id).map((x) => [{ text: (o.series === x.id ? "✓ " : "") + x.name, callback_data: P + "s:" + x.id }])).concat([[{ text: "↩️ بازگشت", callback_data: P + "bk" }]]);
    else kb = [
      [{ text: "🎭 لحن: " + tone.fa, callback_data: P + "tm" }, { text: "🤖 " + (m ? m.title : "مدل"), callback_data: P + "mm" }],
      [{ text: "📖 " + (ser ? ser.name : "واژه‌نامه"), callback_data: P + "sm" }, { text: (o.norm ? "✅" : "⬜") + " یکدست‌سازی", callback_data: P + "n" }],
      bal < total ? [{ text: "🛒 خرید اعتبار", callback_data: "buyl" }, { text: "✖️ لغو", callback_data: P + "x" }] : [{ text: "▶️ شروع ترجمه (" + fa(total) + " اعتبار)", callback_data: P + "go" }, { text: "✖️ لغو", callback_data: P + "x" }]
    ];
    return { text: lines.join("\n"), kb: { inline_keyboard: kb }, total, drafts, costs, opts: o, batch: b };
  }

  /* ---------- callbacks ---------- */
  async onCallback(q) {
    const uid = q.from.id, data = String(q.data || ""), msg = q.message;
    const ans = (text, alert) => this.tg.call("answerCallbackQuery", { callback_query_id: q.id, text, show_alert: !!alert }).catch(() => {});
    const { user } = this.store.touchUser(q.from);
    if (user.banned && !this.isAdmin(uid)) return ans(T.banned, true);
    if (data.startsWith("a:") && this.isAdmin(uid)) return this.admin.onCallback(q, ans);
    if (data.startsWith("buy:")) { await ans(); return this.billing.sendInvoice(uid, uid, data.slice(4)); }
    if (data === "buyl") { await ans(); return this.showBuy(uid); }
    if (data.startsWith("u:")) return this.onMenuCb(q, data.slice(2), ans);
    if (data.startsWith("dl:")) { await ans(); return this.redownload(uid, data.slice(3)); }
    if (data.startsWith("my:")) { await ans(); return this.showLibrary(uid, Number(data.slice(3)) || 0, msg); }
    if (data.startsWith("g:")) return this.onGlossCb(q, data.slice(2), ans);
    if (data.startsWith("v:")) return this.media.onCallback(q, data, ans);
    if (data.startsWith("b:")) {
      const [, sid, act, val] = data.split(":"), id = Number(sid);
      const b = this.store.get("SELECT * FROM batches WHERE id=? AND user_id=?", id, uid);
      if (!b) return ans(T.gone);
      if (b.status !== "open") return ans(b.status === "running" ? "این دسته در حال ترجمه است." : T.gone);
      const o = JSON.parse(b.opts), save = () => { this.store.run("UPDATE batches SET opts=? WHERE id=?", JSON.stringify(o), id); const p = this.store.prefs(uid); Object.assign(p, { tone: o.tone, model: o.model, series: o.series, norm: o.norm }); this.store.setPrefs(uid, p); };
      let view = null;
      if (act === "tm") view = "tone"; else if (act === "mm") view = "model"; else if (act === "sm") view = "series";
      else if (act === "t" && ZLLM.TONES[val]) { o.tone = val; save(); }
      else if (act === "m" && this.engine.models().some((x) => x.id === val)) { o.model = val; save(); }
      else if (act === "s") { o.series = Number(val) || 0; save(); }
      else if (act === "n") { o.norm = !o.norm; save(); }
      else if (act === "x") {
        this.store.run("UPDATE batches SET status='cancelled' WHERE id=?", id);
        this.store.run("DELETE FROM drafts WHERE batch_id=?", id);
        await ans(T.cancelled);
        return this.edit(msg.chat.id, msg.message_id, "✖️ " + T.cancelled);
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
    if (!v.drafts.length) return ans(T.gone);
    if (!this.engine.ready(v.opts.model)) return ans(T.notReady, true);
    const s = this.store;
    try {
      s.tx(() => {
        s.addCredits(uid, -v.total, "batch", b.id);
        s.run("UPDATE batches SET status='running', cost=? WHERE id=?", v.total, b.id);
        v.drafts.forEach((d, i) => s.run("INSERT INTO jobs(id,user_id,batch_id,source,name,status,lines,chars,cost,model,provider,opts,created_at) VALUES(?,?,?,'bot',?,'queued',?,?,?,?,?,?,?)",
          d.jobId = jobId(), uid, b.id, d.name, d.lines, d.chars, v.costs[i], (this.engine.model(v.opts.model) || {}).model || "", (this.engine.model(v.opts.model) || {}).provider || "", JSON.stringify(v.opts), nowS()));
      });
    } catch (e) {
      if (e.code === "NO_CREDIT") return ans(fmt(T.noCredit, { c: fa(v.total), b: fa(e.balance) }), true);
      throw e;
    }
    await ans(T.started);
    const chat = q.message.chat.id, mid = q.message.message_id;
    await this.edit(chat, mid, T.queued);
    this.track(this.runBatch(b.id, chat, mid, v));
  }
  async runBatch(batchId, chat, mid, v) {
    const s = this.store, n = v.drafts.length, prog = v.drafts.map(() => 0), st = v.drafts.map(() => "⏳");
    let lastEdit = 0, timer = null;
    const render = () => {
      const done = prog.reduce((a, x) => a + x, 0) / n;
      const rows = ["🔄 در حال ترجمه… " + fa(Math.round(done * 100)) + "٪", bar(done), ""];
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
        prog[i] = 1; st[i] = "✅";
        const sent = await this.tg.upload("sendDocument", { chat_id: chat, caption: "✅ " + d.name + "\n" + fa(r.translated) + " از " + fa(d.lines) + " خط ترجمه شد" + (back > 0 ? " · " + fa(back) + " اعتبار برگشت" : "") }, { document: { buffer: Buffer.from("\ufeff" + srt, "utf8"), name: subs.faName(d.name), type: "application/x-subrip" } });
        if (sent && sent.document) s.run("UPDATE jobs SET result_file_id=? WHERE id=?", sent.document.file_id, d.jobId);
        return r;
      } catch (e) {
        const u = e.usage || { in: 0, out: 0 };
        s.tx(() => {
          s.run("UPDATE jobs SET status='failed', error=?, tokens_in=?, tokens_out=?, usd=?, refunded=cost, finished_at=? WHERE id=?", String(e.fa || e.message || e).slice(0, 300), u.in, u.out, e.usd || 0, nowS(), d.jobId);
          s.addCredits(v.batch.user_id, v.costs[i], "refund_failed", d.jobId, true);
        });
        st[i] = "❌"; prog[i] = 1;
        this.log("job", d.jobId, "failed:", e.raw || e.message);
        try { await this.send(chat, "❌ " + d.name + ": ترجمه انجام نشد (" + String(e.fa || "خطای سرویس ترجمه") + ").\nاعتبار این فایل (" + fa(v.costs[i]) + ") برگشت داده شد."); } catch { /* ok */ }
        if (e.config || e.quota) for (const a of this.cfg.admins) { try { await this.send(a, "⚠️ ترجمه به‌خاطر کلید یا اعتبار سرویس مدل انجام نشد: " + String(e.raw || e.fa).slice(0, 300)); } catch { /* ok */ } }
        throw e;
      }
    });
    if (timer) clearTimeout(timer);
    s.run("UPDATE batches SET status='done' WHERE id=?", batchId);
    s.run("DELETE FROM drafts WHERE batch_id=?", batchId);
    const ok = res.filter((r) => r && r.ok).length;
    const rows = [(ok === n ? "✅ ترجمه تمام شد: " : "ترجمه تمام شد: ") + fa(ok) + " از " + fa(n) + " فایل", ""];
    v.drafts.slice(0, 25).forEach((d, i) => rows.push(st[i] + " " + d.name));
    rows.push("", "اعتبار فعلی: " + fa(s.user(v.batch.user_id).credits) + " · دانلود دوباره از «📚 کتابخانهٔ من»");
    try { await this.edit(chat, mid, rows.join("\n")); } catch (e) { this.log("final edit:", e.message); }
  }

  /* ---------- library ---------- */
  async showLibrary(uid, off, msg) {
    const rows = this.store.all("SELECT id,name,status,lines,translated,created_at FROM jobs WHERE user_id=? AND source IN ('bot','stt') ORDER BY created_at DESC, rowid DESC LIMIT 11 OFFSET ?", uid, off);
    if (!rows.length && !off) return msg ? this.edit(msg.chat.id, msg.message_id, T.libEmpty, { reply_markup: this.backKb() }) : this.send(uid, T.libEmpty, { reply_markup: this.backKb() });
    const more = rows.length > 10, list = rows.slice(0, 10);
    const kb = list.map((j) => [{ text: (j.status === "done" ? "⬇️ " : j.status === "failed" ? "❌ " : "⏳ ") + j.name.slice(0, 40) + " · " + fa(j.lines) + " خط", callback_data: j.status === "done" ? "dl:" + j.id : "my:" + off }]);
    const nav = [];
    if (off > 0) nav.push({ text: "« جدیدتر", callback_data: "my:" + Math.max(0, off - 10) });
    if (more) nav.push({ text: "قدیمی‌تر »", callback_data: "my:" + (off + 10) });
    if (nav.length) kb.push(nav);
    kb.push([{ text: "↩️ منو", callback_data: "u:menu" }]);
    const extra = { reply_markup: { inline_keyboard: kb } };
    if (msg) return this.edit(msg.chat.id, msg.message_id, T.lib, extra);
    return this.send(uid, T.lib, extra);
  }
  async redownload(uid, id) {
    const j = this.store.get("SELECT * FROM jobs WHERE id=? AND user_id=?", id, uid);
    if (j && j.source === "stt" && j.status === "done") return this.redownloadStt(uid, j);
    if (!j || j.status !== "done" || !j.result) return this.send(uid, T.gone);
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
    if (!files.length) return this.send(uid, T.gone);
    for (const f of files) {
      if (f.fid) { try { await this.tg.call("sendDocument", { chat_id: uid, document: f.fid, caption: j.name }); continue; } catch (e) { this.log("resend by file_id:", e.message); } }
      const sent = await this.tg.upload("sendDocument", { chat_id: uid, caption: j.name }, { document: { buffer: Buffer.from("\ufeff" + f.text, "utf8"), name: f.name, type: "application/x-subrip" } });
      if (sent && sent.document) this.store.run("UPDATE jobs SET " + f.col + "=? WHERE id=?", sent.document.file_id, j.id);
    }
  }

  /* ---------- glossaries ---------- */
  async showGlossary(uid, msg) {
    const list = this.store.all("SELECT id,name,glossary,chars FROM series WHERE user_id=? ORDER BY id DESC LIMIT 30", uid);
    const kb = list.map((x) => [{ text: x.name + " (" + fa(gloss.glossLines(x.glossary).length) + " واژه، " + fa(JSON.parse(x.chars || "[]").length) + " شخصیت)", callback_data: "g:o:" + x.id }]);
    kb.push([{ text: "➕ مجموعهٔ تازه", callback_data: "g:new" }], [{ text: "↩️ منو", callback_data: "u:menu" }]);
    const extra = { reply_markup: { inline_keyboard: kb } };
    return msg ? this.edit(msg.chat.id, msg.message_id, T.glossMenu, extra) : this.send(uid, T.glossMenu, extra);
  }
  async onGlossCb(q, d, ans) {
    const uid = q.from.id, msg = q.message, [act, sid] = d.split(":"), id = Number(sid);
    await ans();
    if (act === "new") { this.state.set(uid, { kind: "series_name" }); return this.send(uid, T.glossAskName); }
    if (act === "back") return this.showGlossary(uid, msg);
    const s = this.store.get("SELECT * FROM series WHERE id=? AND user_id=?", id, uid);
    if (!s) return this.send(uid, T.gone);
    if (act === "o") {
      const g = gloss.glossLines(s.glossary), chars = JSON.parse(s.chars || "[]");
      const text = "📖 <b>" + esc(s.name) + "</b>\n" + fa(g.length) + " واژه · " + fa(chars.length) + " شخصیت\n\n" + esc(g.slice(0, 40).join("\n") || "(خالی)") + (g.length > 40 ? "\n…" : "");
      return this.edit(msg.chat.id, msg.message_id, text, { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "➕ افزودن واژه یا فایل", callback_data: "g:add:" + id }], [{ text: "⬇️ خروجی JSON", callback_data: "g:exp:" + id }, { text: "🗑 حذف", callback_data: "g:del:" + id }], [{ text: "↩️ بازگشت", callback_data: "g:back" }]] } });
    }
    if (act === "add") { this.state.set(uid, { kind: "series_add", id }); return this.send(uid, T.glossAdd); }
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
    if (st.kind === "paysupport") {
      if (!text) return this.send(uid, "متن پیام را بنویسید، یا «انصراف».", { reply_markup: { inline_keyboard: [[{ text: "✖️ انصراف", callback_data: "u:menu" }]] } });
      this.state.delete(uid);
      return this.paySupport(m, text.slice(0, 3000));
    }
    if (st.kind === "series_name") {
      if (!text) return this.send(uid, T.glossAskName);
      const id = Number(this.store.run("INSERT INTO series(user_id,name,created_at) VALUES(?,?,?)", uid, text.slice(0, 60), nowS()).lastInsertRowid);
      this.state.set(uid, { kind: "series_add", id });
      return this.send(uid, "مجموعهٔ «" + text.slice(0, 60) + "» ساخته شد.\n\n" + T.glossAdd);
    }
    if (st.kind === "series_add") {
      const s = this.store.get("SELECT * FROM series WHERE id=? AND user_id=?", st.id, uid);
      if (!s) { this.state.delete(uid); return this.send(uid, T.gone); }
      let P;
      try {
        if (m.document) {
          if (m.document.file_size > 1024 * 1024) return this.send(uid, T.tooBig);
          P = gloss.readPack(subs.decode(await this.tg.download(m.document.file_id, 1024 * 1024)), m.document.file_name);
        } else P = gloss.readPack(text);
      } catch { return this.send(uid, "این فایل یا متن خوانده نشد. «term = ترجمه» در هر خط، یا فایل JSON/CSV بستهٔ مجموعه بفرستید."); }
      if (!P.glossary.length && !P.chars.length) return this.send(uid, "واژه‌ای پیدا نشد. قالب هر خط: «term = ترجمه»");
      const mg = gloss.merge({ glossary: s.glossary, chars: JSON.parse(s.chars || "[]"), pairs: JSON.parse(s.pairs || "[]") }, P);
      this.store.run("UPDATE series SET glossary=?, chars=?, pairs=? WHERE id=?", mg.glossary, JSON.stringify(mg.chars), JSON.stringify(mg.pairs), s.id);
      this.state.delete(uid);
      return this.send(uid, "✅ واژه‌نامهٔ «" + s.name + "» به‌روز شد: " + fa(P.glossary.length) + " واژه و " + fa(P.chars.length) + " شخصیت (" + fa(mg.added) + " مورد تازه).\nهنگام ترجمه از دکمهٔ «📖 واژه‌نامه» انتخابش کنید.");
    }
    this.state.delete(uid);
    return this.send(uid, T.unknown);
  }

  /* ---------- commands shown in Telegram's menu ---------- */
  async setCommands() {
    /* everything else is a button of the /start menu; /terms and /paysupport stay because Telegram asks bots that sell for them */
    const user = [["start", "منوی ربات"], ["buy", "خرید اعتبار"], ["help", "راهنما"], ["terms", "شرایط استفاده"], ["paysupport", "پشتیبانی پرداخت"]];
    await this.tg.call("setMyCommands", { commands: user.map(([command, description]) => ({ command, description })) });
    const adm = [["start", "منوی ربات"], ["panel", "مدیریت"]].concat(user.slice(1));
    for (const a of this.cfg.admins) {
      try { await this.tg.call("setMyCommands", { commands: adm.map(([command, description]) => ({ command, description })), scope: { type: "chat", chat_id: a } }); } catch { /* admin never started the bot */ }
    }
  }
}

module.exports = { App, T, userGone, links };
