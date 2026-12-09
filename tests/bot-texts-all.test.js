// node --test tests/bot-texts-all.test.js — every text and button a user sees in the bot is in the texts registry
// (texts.js), so the admin edits it at /admin/texts: tone and spoken-language names, the button templates around model
// titles, the guides, the subtitle and video cards, progress and captions, the library and glossaries, plans and orders,
// refused payment steps, the Stars invoice and the file links. A change applies at once and is in the audit log.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const TX = require("../bot/src/texts");
const { ZLLM } = require("../bot/src/shared");
const { LANGS } = require("../bot/src/media");
const links = require("../bot/src/links");
const { makeApp, msg, cb, SRT, ADMIN, USER } = require("./bot-fixtures");

const WHO = { actor: "web:owner", ip: "1.2.3.4" };
const M1 = { message_id: 9, chat: { id: USER } };
const SRC = path.join(__dirname, "..", "bot", "src");
const buttons = (call) => call.params.reply_markup.inline_keyboard.flat();
const texts = (call) => buttons(call).map((b) => b.text);
const audits = (app) => app.store.all("SELECT * FROM admin_audit WHERE action='setting.set' AND target='texts' ORDER BY id");
const doc = (uid, name, fileId) => msg(uid, undefined, { document: { file_id: fileId, file_name: name, file_size: 200 } });

/* a Persian word inside a string literal — the texts registry is the only place one may live (besides admin-only
   messages, which are marked or go to cfg.admins / alertAdmins) */
const FA_WORD = /"(?:[^"\\]|\\.)*[\u0621-\u064A\u067E\u0686\u0698\u06A9\u06AF\u06CC](?:[^"\\]|\\.)*"/;
function inlineFa(file, from, to) {
  const lines = fs.readFileSync(path.join(SRC, file), "utf8").split("\n"), bad = [];
  let inComment = false, inDefaults = false, on = !from;
  lines.forEach((raw, i) => {
    if (from && from.test(raw)) on = true;
    if (to && to.test(raw)) on = false;
    let l = raw;
    if (inComment) { const e = l.indexOf("*/"); if (e < 0) return; l = l.slice(e + 2); inComment = false; }
    l = l.replace(/\/\*.*?\*\//g, "");
    const s = l.indexOf("/*"); if (s >= 0) { inComment = !l.includes("*/", s); l = l.slice(0, s); }
    /* the defaults: const X = { … }; objects and TX.register(…) calls */
    if (/^(const [A-Z_]+ = \{|TX\.register\()/.test(l.trim())) { inDefaults = !/(\};|\}\);|\);)\s*$/.test(l.trim()); return; }
    if (inDefaults) { if (/^(\};|\}\);)/.test(l.trim())) inDefaults = false; return; }
    if (!on || /^\s*(\/\/|\*)/.test(l) || /\/\/ admin-only/.test(l) || /cfg\.admins|alertAdmins\(|\.log\(/.test(l)) return;
    if (/^const LANGS = /.test(l)) return;
    if (FA_WORD.test(l)) bad.push(file + ":" + (i + 1) + ": " + raw.trim().slice(0, 120));
  });
  return bad;
}

test("no user-facing text or button is written inline: app, media, paybot (user side), uploader (delivery), billing, options, jobs", () => {
  const bad = [].concat(inlineFa("app.js"), inlineFa("media.js"), inlineFa("paybot.js", null, /admins: review/), inlineFa("uploader.js", null, /^\s*statsText\(\)/), inlineFa("billing.js"), inlineFa("options.js"), inlineFa("jobs.js"), inlineFa("users.js", /---------- per-user limits/, /---------- direct messages from the admin/), inlineFa("tickets.js", /---------- the user side/, /---------- the admins/));
  assert.deepEqual(bad, []);
});

test("registry: every tone and spoken language, the card and guide buttons; button keys are one line of at most 64 characters", async () => {
  const { app } = makeApp();
  await app.init();
  const keys = new Set(app.texts.list().map((x) => x.key));
  for (const k of Object.keys(ZLLM.TONES)) { assert.ok(keys.has("tone.btn." + k), k); assert.ok(keys.has("tone.hint." + k), k); }
  for (const [k] of LANGS) assert.ok(keys.has("lang.btn." + k), k);
  for (const k of ["ui.btn.toneMenu", "ui.btn.modelMenu", "ui.btn.model", "ui.btn.modelMult", "ui.btn.selected", "ui.btn.start", "media.btn.start", "ui.guideTr", "ui.guideSt", "media.progress",
    "pay.btn.planItem", "pay.err.NO_CARD", "sup.btn.menu", "sup.reply", "lim.jobsDay", "ban.why", "dm.text", "stars.pkgDesc", "up.join", "up.btn.join", "ui.btn.admin"]) assert.ok(keys.has(k), k);
  for (const x of app.texts.list()) { assert.equal(x.button, x.key.includes("btn."), x.key); if (x.button) assert.ok(x.def.length <= 64 && !x.def.includes("\n"), x.key); }
  assert.throws(() => app.texts.save({ "tone.btn.natural": "a\nb" }, WHO), /۶۴/);
  assert.throws(() => app.texts.save({ "ui.btn.modelMenu": "x".repeat(65) }, WHO), /۶۴/);
  /* the defaults are what the bot showed before: a tone's name and description come from the prompt module */
  assert.equal(app.toneName("formal"), ZLLM.TONES.formal.fa);
  assert.equal(app.t("tone.hint.formal"), ZLLM.TONES.formal.h);
  assert.equal(app.langName("en"), "انگلیسی");
});

test("subtitle guide and card: tone, model, glossary and buttons follow the panel at once, audited; reset brings the defaults back", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  const before = audits(app).length;
  app.texts.save({
    "tone.btn.colloquial": "🗣 خودمونی", "tone.hint.colloquial": "مثل حرف زدن با دوست", "ui.btn.toneMenu": "لحن ← {tone}", "ui.btn.modelMenu": "مدل ← {model}", "ui.btn.selected": "● {label}",
    "ui.btn.model": "[{title}]", "ui.btn.modelMult": "[{title} ×{mult}]", "ui.btn.glossNone": "واژه‌نامه؟", "ui.btn.normOn": "یکدست ✔", "ui.btn.back": "« برگرد", "ui.btn.noGloss": "هیچ",
    "ui.guideTr": "راهنمای تازه: تا {maxFiles} فایل · {price} · {settings}", "ui.guideSettings": "[{tone}|{model}|{gloss}]", "ui.guideNoGloss": "خالی",
    "ui.batchOne": "<b>کارت من</b>", "ui.cardTone": "لحن من: {tone} ({hint})", "ui.btn.start": "برو ({cost})", "ui.btn.cancelJob": "نه", "btn.cancel": "بی‌خیال"
  }, WHO);
  assert.equal(audits(app).length, before + 1, "one audited change");
  assert.match(audits(app).pop().after, /خودمونی/);
  await app.handleUpdate(cb(USER, "w:tr", M1));
  let g = tg.last("editMessageText");
  const nat = ZLLM.TONES.natural.fa;
  assert.ok(g.params.text.startsWith("راهنمای تازه: تا ۳۰ فایل · ۱ اعتبار برای هر خط · [" + nat + "|"), g.params.text);
  assert.match(g.params.text, /\|خالی\]$/);
  assert.ok(texts(g).includes("لحن ← " + nat)); assert.ok(texts(g).some((t) => /^مدل ← /.test(t))); assert.ok(texts(g).includes("واژه‌نامه؟")); assert.ok(texts(g).includes("یکدست ✔")); assert.ok(texts(g).includes("بی‌خیال"));
  await app.handleUpdate(cb(USER, "w:tr:tm", M1));
  g = tg.last("editMessageText");
  assert.ok(texts(g).includes("● " + nat), "the chosen tone"); assert.ok(texts(g).includes("🗣 خودمونی")); assert.ok(texts(g).includes("« برگرد"));
  await app.handleUpdate(cb(USER, "w:tr:t:colloquial", M1));
  await app.handleUpdate(cb(USER, "w:tr:mm", M1));
  g = tg.last("editMessageText");
  const models = app.engine.models(USER);
  for (const x of models) assert.ok(texts(g).some((t) => t.includes(x.mult !== 1 ? "[" + x.title + " ×" : "[" + x.title + "]")), x.id);
  assert.ok(texts(g).some((t) => /^● \[/.test(t)), "the chosen model");
  await app.handleUpdate(cb(USER, "w:tr:sm", M1));
  assert.ok(texts(tg.last("editMessageText")).includes("● هیچ"));
  /* the card */
  tg.files.F1 = SRT;
  await app.handleUpdate(doc(USER, "A.srt", "F1"));
  const card = tg.last("sendMessage");
  assert.match(card.params.text, /^<b>کارت من<\/b>/); assert.match(card.params.text, /لحن من: 🗣 خودمونی \(مثل حرف زدن با دوست\)/);
  assert.ok(texts(card).includes("لحن ← 🗣 خودمونی")); assert.ok(texts(card).some((t) => /^برو \(/.test(t))); assert.ok(texts(card).includes("نه"));
  /* back to the defaults */
  app.texts.save({ "tone.btn.colloquial": "", "ui.btn.toneMenu": "", "ui.batchOne": "" }, WHO);
  await app.handleUpdate(cb(USER, buttons(card).find((b) => /:tm$/.test(b.callback_data)).callback_data.replace(/:tm$/, ":bk"), M1));
  const c2 = tg.last("editMessageText");
  assert.match(c2.params.text, /🎬 <b>ترجمهٔ زیرنویس<\/b>/); assert.ok(texts(c2).includes("🎭 لحن: " + ZLLM.TONES.colloquial.fa));
});

test("progress, captions, library and glossary buttons; the admin row; Stars packages and the invoice", async () => {
  const { app, tg } = makeApp();
  await app.init();
  app.texts.save({ "ui.progress": "در کار… {p}٪", "ui.fileCaption": "تمام: {name} ({done}/{lines})", "ui.doneAll": "همه ({ok}/{n}) آماده", "ui.btn.libDone": "📥 {name}", "ui.btn.glossNew": "+ تازه",
    "ui.btn.admin": "⚙️ ادمین", "ui.btn.pkg": "{stars}⭐ = {credits}", "ui.btn.pkgTitled": "{title}: {stars}⭐", "stars.pkgDesc": "بستهٔ {credits}تایی", "ui.btn.glossItem": "{name} · {terms}" }, WHO);
  tg.files.F1 = SRT;
  await app.handleUpdate(doc(USER, "A.srt", "F1"));
  const card = tg.last("sendMessage");
  await app.handleUpdate(cb(USER, buttons(card).find((b) => /:go$/.test(b.callback_data)).callback_data, { message_id: card.params.message_id || 300, chat: { id: USER } }));
  await app.idle();
  assert.ok(tg.of("editMessageText").some((c) => /^در کار… /.test(c.params.text)), "progress");
  assert.match(tg.last("sendDocument").params.caption, /^تمام: A\.srt \(۳\/۳\)$/);
  assert.match(tg.last("editMessageText").params.text, /^همه \(۱\/۱\) آماده/);
  await app.handleUpdate(msg(USER, "/my"));
  assert.ok(texts(tg.last("sendMessage")).includes("📥 A.srt"));
  app.store.run("INSERT INTO series(user_id,name,glossary,created_at) VALUES(?,?,?,?)", USER, "Friends", "Monica = مونیکا", 1);
  await app.handleUpdate(msg(USER, "/glossary"));
  assert.ok(texts(tg.last("sendMessage")).includes("+ تازه")); assert.ok(texts(tg.last("sendMessage")).includes("Friends · ۱"));
  await app.handleUpdate(msg(ADMIN, "/start"));
  assert.ok(texts(tg.last("sendMessage")).includes("⚙️ ادمین"));
  app.settings.set("packages", [{ id: "p1", stars: 50, credits: 500, title: "" }, { id: "p2", stars: 90, credits: 1000, title: "ویژه" }], WHO);
  await app.handleUpdate(msg(USER, "/buy"));
  const kb = texts(tg.last("sendMessage"));
  assert.ok(kb.includes("۵۰⭐ = ۵۰۰"), kb.join(",")); assert.ok(kb.includes("ویژه: ۹۰⭐"));
  await app.handleUpdate(cb(USER, "buy:p1"));
  assert.equal(tg.last("sendInvoice").params.description, "بستهٔ ۵۰۰تایی");
});

test("video/audio card: spoken language names, output buttons, start and cancel follow the panel at once", async () => {
  const { app, tg } = makeApp();
  app.settings.set("providers", { deepseek: { key: "sk-test" }, groq: { key: "gsk-test" } });
  await app.init();
  app.texts.save({ "lang.btn.en": "English 🇬🇧", "media.title": "<b>کارت صدا</b>", "media.btn.start": "شروع کن ({cost})", "media.btn.cancel": "لغوش کن", "ui.btn.modeSrc": "فقط اصلی", "ui.btn.langMenu": "زبان: {lang}", "media.lang": "گفتار به {lang}" }, WHO);
  await app.handleUpdate(msg(USER, undefined, { voice: { file_id: "V1", duration: 30, file_size: 5000 } }));
  let k = tg.last("sendMessage");
  assert.match(k.params.text, /^<b>کارت صدا<\/b>/);
  assert.ok(texts(k).some((t) => /^شروع کن \(/.test(t))); assert.ok(texts(k).includes("لغوش کن")); assert.ok(texts(k).includes("فقط اصلی"));
  const mid = { message_id: 7, chat: { id: USER } };
  await app.handleUpdate(cb(USER, buttons(k).find((b) => /:lm$/.test(b.callback_data)).callback_data, mid));
  k = tg.last("editMessageText");
  assert.ok(texts(k).includes("English 🇬🇧"));
  await app.handleUpdate(cb(USER, buttons(k).find((b) => /:l:en$/.test(b.callback_data)).callback_data, mid));
  k = tg.last("editMessageText");
  assert.match(k.params.text, /گفتار به English 🇬🇧/); assert.ok(texts(k).includes("زبان: English 🇬🇧"));
});

test("plans and orders: plan buttons, quota lines, order lines and a refused step use the panel's texts", async () => {
  const { app, tg } = makeApp();
  await app.init();
  app.settings.plans.save({ id: "basic", title: "پایه", price: 100000, days: 30, quotas: { sub_files: { on: true, limit: 10 }, jobs_day: { on: true, limit: null } }, features: { sub_translate: { on: true } } }, WHO, true);
  app.texts.save({ "pay.btn.planItem": "{title} به {price}", "pay.quotaLine": "◦ {title} = {value}", "pay.quotaLineDay": "◦ {title} = {value} هر روز", "pay.unlimited": "بی‌سقف", "pay.err.NO_CARD": "کارت نداریم، بعداً بیایید." }, WHO);
  await app.handleUpdate(cb(USER, "p:l", M1));
  assert.ok(texts(tg.last("editMessageText")).includes("پایه به ۱۰۰٬۰۰۰"));
  await app.handleUpdate(cb(USER, "p:v:basic", M1));
  const v = tg.last("editMessageText").params.text;
  assert.match(v, /◦ ترجمهٔ فایل زیرنویس = ۱۰ فایل/); assert.match(v, /◦ تعداد کار در روز = بی‌سقف هر روز/);
  /* no bank card → the refused step's text is the admin's */
  const calls = [];
  const orig = tg.call.bind(tg);
  tg.call = async (m, p) => { if (m === "answerCallbackQuery") calls.push(p); return orig(m, p); };
  await app.handleUpdate(cb(USER, "p:c:basic", M1));
  assert.equal(calls.pop().text, "کارت نداریم، بعداً بیایید.");
});

test("file links: the uploader's texts and buttons are editable too", async () => {
  const { app, tg, cfg } = makeApp({ env: { FORCE_JOIN: "@chan" } });
  await app.init();
  app.texts.save({ "up.bad": "لینک خراب است.", "up.join": "اول عضو شو.", "up.btn.join": "عضو می‌شوم", "up.btn.retry": "دوباره", "btn.menu": "🏠 خانه" }, WHO);
  await app.handleUpdate(msg(USER, "/start bad_code_xyz"));
  let m = tg.last("sendMessage");
  assert.equal(m.params.text, "لینک خراب است."); assert.deepEqual(texts(m), ["🏠 خانه"]);
  tg.members[USER] = "left";
  app.uploader.last.clear(); // the per-user rate limit
  await app.handleUpdate(msg(USER, "/start " + links.makeCode(cfg.linkSecret, -1001234567890, [5])));
  m = tg.last("sendMessage");
  assert.equal(m.params.text, "اول عضو شو."); assert.ok(texts(m).includes("عضو می‌شوم")); assert.ok(texts(m).includes("دوباره"));
});

test("panel: the new groups are listed, buttons are one-line inputs, a save applies at once and is audited", async () => {
  const { Api } = require("../bot/src/api");
  const { app, tg } = makeApp();
  await app.init();
  const api = new Api(app);
  const a = await api.listen(0, "127.0.0.1"), base = "http://127.0.0.1:" + a.port;
  const auth = api.panel.auth;
  auth.completeSetup(auth.newSetupToken(), "owner", "a long pass phrase");
  const se = auth.createSession({ userId: 1 });
  const hdr = { Cookie: "__Host-zb_s=" + se.id };
  try {
    let r = await fetch(base + "/admin/texts?g=tone", { headers: hdr });
    let html = await r.text();
    assert.match(html, /نام لحن‌ها/); assert.match(html, /توضیح لحن‌ها/); assert.match(html, /نام زبان‌های گفتار/); assert.match(html, /دکمه‌های راهنما، کارت‌ها/);
    assert.match(html, /<input class="input"[^>]*name="t:tone\.btn\.natural"[^>]*maxlength="64"/);
    r = await fetch(base + "/admin/texts?g=ui", { headers: hdr }); html = await r.text();
    assert.match(html, /<textarea[^>]*name="t:ui\.guideTr"/);
    r = await fetch(base + "/admin/texts", { method: "POST", redirect: "manual", headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded", Origin: base }, hdr),
      body: new URLSearchParams({ csrf: se.csrf, g: "tone", "t:tone.btn.formal": "🎩 رسمی‌تر" }).toString() });
    assert.equal(r.status, 303);
    assert.equal(app.toneName("formal"), "🎩 رسمی‌تر");
    const last = audits(app).pop();
    assert.equal(last.actor, "web:owner"); assert.match(last.after, /رسمی‌تر/);
    await app.handleUpdate(cb(USER, "w:tr:tm", M1));
    assert.ok(texts(tg.last("editMessageText")).includes("🎩 رسمی‌تر"));
    for (const g of ["ui", "uibtn", "tone", "tonehint", "lang", "mediabtn", "payerr", "stars", "up", "upbtn"]) {
      r = await fetch(base + "/admin/texts?g=" + g, { headers: hdr });
      assert.equal(r.status, 200, g);
    }
  } finally { await api.close(); await app.idle(); app.store.close(); }
});

/* the registry keeps registering in one place: a module adding texts calls TX.register at load */
test("texts.js: isButton and list() expose what the panel needs", () => {
  assert.equal(TX.isButton("ui.btn.back"), true); assert.equal(TX.isButton("ui.guideTr"), false);
  const t = new TX.Texts(null);
  assert.equal(t.get("ui.btn.selected", { label: "x" }), "✓ x");
});
