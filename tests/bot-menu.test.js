// node --test tests/bot-menu.test.js — the main menu: the two main jobs as full-width buttons with a guided step,
// no slash commands anywhere in the visible UI, a «منو» button on every reply, payment support, admin refund by id
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { makeApp, msg, cb, SRT, ADMIN, USER } = require("./bot-fixtures");
const { T } = require("../bot/src/app");
const { DEFAULTS } = require("../bot/src/config");

function doc(uid, name, fileId) { return msg(uid, undefined, { document: { file_id: fileId, file_name: name, file_size: 200 } }); }
const M1 = { message_id: 9, chat: { id: USER } };
const datas = (call) => call.params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
const SLASH = /(^|[\s(«])\/[a-z]{3,}/;

test("menu: «ترجمهٔ زیرنویس» and «ویدیو/صدا به زیرنویس» are the first two full-width rows; admins get the admin row", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  const menu = tg.last("sendMessage");
  const kb = menu.params.reply_markup.inline_keyboard;
  assert.deepEqual(kb[0].map((b) => [b.text, b.callback_data]), [["🎬 ترجمهٔ زیرنویس", "w:tr"]]);
  assert.deepEqual(kb[1].map((b) => [b.text, b.callback_data]), [["🎙 ویدیو/صدا به زیرنویس", "w:st"]]);
  for (const d of ["u:my", "u:bal", "buyl", "u:inv", "u:gl", "u:help", "u:terms", "u:sup"]) assert.ok(datas(menu).includes(d), d);
  assert.ok(!datas(menu).includes("a:main"));
  assert.match(menu.params.text, /ترجمهٔ زیرنویس/);
  assert.doesNotMatch(menu.params.text, SLASH);
  await app.handleUpdate(msg(ADMIN, "/start"));
  assert.ok(datas(tg.last("sendMessage")).includes("a:main"), "admin row");
  /* speech to text switched off → no button for it */
  app.settings.set("stt_enabled", false);
  await app.handleUpdate(msg(USER, "/start"));
  assert.ok(!datas(tg.last("sendMessage")).includes("w:st"));
});

test("subtitle guide: formats, limits, price and credit from settings; options saved; the next file runs with them", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  app.settings.set("max_file_kb", 2048); app.settings.set("price_per_line", 2);
  await app.handleUpdate(cb(USER, "w:tr", M1));
  let g = tg.last("editMessageText");
  assert.match(g.params.text, /SRT، VTT، ASS/);
  assert.match(g.params.text, /۲۰۴۸ کیلوبایت/);
  assert.match(g.params.text, /۶۰۰۰ خط/);
  assert.match(g.params.text, /تا ۳۰ فایل/);
  assert.match(g.params.text, /۲ اعتبار برای هر خط/);
  assert.match(g.params.text, /اعتبار شما: ۳۰۰/);
  assert.ok(datas(g).includes("w:x") && datas(g).includes("u:menu"), "cancel and back to menu");
  assert.deepEqual(app.state.get(USER), { kind: "want_sub" });
  /* tone submenu → pick «محاوره‌ای»; glossary → none; model list */
  await app.handleUpdate(cb(USER, "w:tr:tm", M1));
  assert.ok(datas(tg.last("editMessageText")).includes("w:tr:t:colloquial"));
  await app.handleUpdate(cb(USER, "w:tr:t:colloquial", M1));
  await app.handleUpdate(cb(USER, "w:tr:n", M1));
  await app.handleUpdate(cb(USER, "w:tr:m:pro", M1));
  g = tg.last("editMessageText");
  assert.match(g.params.text, /محاوره‌ای/);
  assert.match(g.params.text, /باکیفیت/);
  const p = app.store.prefs(USER);
  assert.equal(p.tone, "colloquial"); assert.equal(p.model, "pro"); assert.equal(p.norm, false);
  assert.equal(app.state.get(USER).kind, "want_sub", "still waiting");
  /* text while waiting: a hint, still waiting */
  await app.handleUpdate(msg(USER, "سلام"));
  assert.equal(tg.last("sendMessage").params.text, T.wantSub);
  assert.ok(datas(tg.last("sendMessage")).includes("w:x"));
  /* the file: the subtitle card opens with the chosen options, the waiting state ends */
  tg.files.F1 = SRT;
  await app.handleUpdate(doc(USER, "Show.S01E01.srt", "F1"));
  const card = tg.last("sendMessage");
  assert.match(card.params.text, /Show\.S01E01\.srt/);
  assert.match(card.params.text, /لحن: محاوره‌ای/);
  assert.match(card.params.text, /مدل: باکیفیت/);
  assert.match(card.params.text, /یکدست‌سازی املایی: خاموش/);
  assert.equal(app.state.get(USER), undefined);
});

test("video/audio guide: limits and per-minute prices; output mode and spoken language saved; cancel clears the wait", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  await app.handleUpdate(cb(USER, "w:st", M1));
  let g = tg.last("editMessageText");
  assert.match(g.params.text, /ویدیو\/صدا به زیرنویس/);
  assert.match(g.params.text, /MP4/);
  assert.match(g.params.text, /۲۰ مگابایت/);
  assert.match(g.params.text, /۲۴۰ دقیقه/);
  assert.match(g.params.text, /۵ اعتبار فقط زبان اصلی، ۱۵ اعتبار با ترجمهٔ فارسی/);
  assert.deepEqual(app.state.get(USER), { kind: "want_media" });
  await app.handleUpdate(cb(USER, "w:st:md:src", M1));
  g = tg.last("editMessageText");
  assert.match(g.params.text, /فقط زیرنویس زبان اصلی/);
  assert.ok(!datas(g).includes("w:st:tm"), "no tone in source-only mode");
  await app.handleUpdate(cb(USER, "w:st:lm", M1));
  assert.ok(datas(tg.last("editMessageText")).includes("w:st:l:en"));
  await app.handleUpdate(cb(USER, "w:st:l:en", M1));
  assert.match(tg.last("editMessageText").params.text, /زبان گفتار: انگلیسی/);
  assert.equal(app.store.prefs(USER).sttMode, "src");
  assert.equal(app.store.prefs(USER).sttLang, "en");
  await app.handleUpdate(msg(USER, "کجا بفرستم؟"));
  assert.equal(tg.last("sendMessage").params.text, T.wantMedia);
  await app.handleUpdate(cb(USER, "w:x", M1));
  assert.equal(app.state.get(USER), undefined);
  assert.equal(tg.last("editMessageText").params.text, T.guideCancelled);
  assert.ok(datas(tg.last("editMessageText")).includes("u:menu"));
  /* a subtitle sent while the media guide waits still goes to translation */
  await app.handleUpdate(cb(USER, "w:st", M1));
  tg.files.F2 = SRT;
  await app.handleUpdate(doc(USER, "a.srt", "F2"));
  assert.match(tg.last("sendMessage").params.text, /a\.srt/);
  assert.equal(app.state.get(USER), undefined);
});

test("no slash commands in the UI: none registered, none in texts; old commands still work silently; «منو» on replies", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.setCommands();
  assert.equal(tg.of("setMyCommands").length, 0);
  assert.ok(tg.of("deleteMyCommands").length >= 2);
  for (const k of ["welcome", "help", "unknown", "supAsk", "libEmpty", "wantSub", "wantMedia", "guideCancelled", "paySupportSent"]) assert.doesNotMatch(T[k], SLASH, k);
  assert.doesNotMatch(DEFAULTS.terms, SLASH); assert.match(DEFAULTS.terms, /پشتیبانی پرداخت/);
  assert.doesNotMatch(DEFAULTS.support, SLASH);
  await app.handleUpdate(msg(USER, "/start"));
  const before = tg.calls.length;
  for (const c of ["/help", "/balance", "/buy", "/invite", "/my", "/glossary", "/terms", "/menu", "/cancel", "/whatever", "متن بی‌ربط"]) await app.handleUpdate(msg(USER, c));
  await app.handleUpdate(doc(USER, "x.pdf", "F9"));
  const sent = tg.calls.slice(before).filter((c) => c.method === "sendMessage");
  assert.ok(sent.length >= 12);
  for (const s of sent) {
    assert.ok(s.params.reply_markup && s.params.reply_markup.inline_keyboard.length, "buttons on: " + s.params.text.slice(0, 40));
    assert.doesNotMatch(s.params.text, SLASH, s.params.text.slice(0, 60));
  }
  assert.match(sent.find((s) => /شرایط استفاده/.test(s.params.text)).params.text, /دکمهٔ «🧾 پشتیبانی پرداخت»/);
});

test("payment support: /paysupport and the button both ask for one message (not the terms text) and reach the admin", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  await app.handleUpdate(msg(USER, "/terms"));
  await app.handleUpdate(msg(USER, "/paysupport"));
  let ask = tg.last("sendMessage");
  assert.match(ask.params.text, /^🧾 پشتیبانی پرداخت/);
  assert.doesNotMatch(ask.params.text, /شرایط استفاده|اعتبار خریداری‌شده/);
  assert.deepEqual(app.state.get(USER), { kind: "paysupport" });
  await app.handleUpdate(cb(USER, "u:sup", M1));
  ask = tg.last("editMessageText");
  assert.match(ask.params.text, /^🧾 پشتیبانی پرداخت/);
  assert.doesNotMatch(ask.params.text, SLASH);
  await app.handleUpdate(msg(USER, "پرداخت کردم ولی اعتبار نیامد"));
  assert.equal(tg.last("sendMessage").params.text, T.paySupportSent);
  assert.ok(tg.of("sendMessage").some((c) => c.params.chat_id === ADMIN && /اعتبار نیامد/.test(c.params.text)));
});

test("admin: refund by payment id is a button (no /refund needed); the payments screen offers it", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(ADMIN, "/start"));
  await app.handleUpdate(cb(ADMIN, "a:pay", { message_id: 5, chat: { id: ADMIN } }));
  assert.ok(datas(tg.last("editMessageText")).includes("a:rfid"));
  await app.handleUpdate(cb(ADMIN, "a:rfid", { message_id: 5, chat: { id: ADMIN } }));
  assert.equal(app.state.get(ADMIN).kind, "adm_refund");
  await app.handleUpdate(msg(ADMIN, "no-such-charge"));
  assert.match(tg.last("sendMessage").params.text, /بازپرداخت نشد/);
  assert.equal(app.state.get(ADMIN), undefined);
  /* the old typed commands answer with buttons, not with a command syntax */
  await app.handleUpdate(msg(ADMIN, "/refund"));
  assert.doesNotMatch(tg.last("sendMessage").params.text, SLASH);
  await app.handleUpdate(msg(ADMIN, "/reply"));
  assert.doesNotMatch(tg.last("sendMessage").params.text, SLASH);
});
