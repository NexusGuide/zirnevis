// node --test tests/bot-flow.test.js — the chat flows with a mocked Telegram and a mocked model service:
// file → options → translate → Persian SRT; season batch; library; glossary; uploader links (force-join, auto-delete, revoke); broadcast
const { test } = require("node:test");
const assert = require("node:assert/strict");
const links = require("../bot/src/links");
const { makeApp, fakeModel, msg, cb, SRT, SECRET, ADMIN, USER } = require("./bot-fixtures");

function doc(uid, name, fileId) { return msg(uid, undefined, { document: { file_id: fileId, file_name: name, file_size: 200 } }); }
function batchKb(tg) { return tg.of("sendMessage").filter((c) => c.params.reply_markup && /b:\d+:/.test(JSON.stringify(c.params.reply_markup))).pop(); }
function btn(call, re) { return call.params.reply_markup.inline_keyboard.flat().find((b) => re.test(b.callback_data)); }

test("one file: estimate → tone/model/glossary buttons → start → progress edits → Persian SRT; credits charged; /my re-download", async () => {
  const model = fakeModel();
  const { app, tg } = makeApp({ fetch: model });
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  const c0 = app.store.user(USER).credits;
  tg.files.F1 = SRT;
  await app.handleUpdate(doc(USER, "Friends.S01E01.srt", "F1"));
  let card = batchKb(tg);
  assert.match(card.params.text, /Friends\.S01E01\.srt/);
  assert.match(card.params.text, /۳ خط/);
  // tone submenu, pick «محاوره‌ای»
  await app.handleUpdate(cb(USER, btn(card, /:tm$/).callback_data, { message_id: card.params.message_id || 1, chat: { id: USER } }));
  const toneEdit = tg.last("editMessageText");
  const coll = toneEdit.params.reply_markup.inline_keyboard.flat().find((b) => /:t:colloquial$/.test(b.callback_data));
  await app.handleUpdate(cb(USER, coll.callback_data));
  assert.match(tg.last("editMessageText").params.text, /محاوره‌ای/);
  assert.equal(app.store.prefs(USER).tone, "colloquial", "remembered for next time");
  const startBtn = tg.last("editMessageText").params.reply_markup.inline_keyboard.flat().find((b) => /:go$/.test(b.callback_data));
  await app.handleUpdate(cb(USER, startBtn.callback_data, { message_id: 77, chat: { id: USER } }));
  await app.idle();
  const sent = tg.of("sendDocument").pop();
  assert.equal(sent.params.chat_id, USER);
  assert.equal(sent.files.document.name, "Friends.S01E01.fa.srt");
  const srt = sent.files.document.data.toString("utf8").replace(/^\ufeff/, "");
  assert.match(srt, /^1\n00:00:01,000 --> 00:00:02,500\nترجمهٔ خط 0\n/);
  assert.equal((srt.match(/-->/g) || []).length, 3);
  // the prompt was the app's, with the chosen tone
  const sys = model.log[0].body.messages[0].content;
  assert.ok(sys.includes("Return ONLY a JSON object")); assert.ok(sys.includes("Tehrani (محاوره‌ای)"));
  assert.equal(model.log[0].headers.Authorization, "Bearer sk-test");
  // progress went into the same message, ending with the summary
  const edits = tg.of("editMessageText").filter((c) => c.params.message_id === 77).map((c) => c.params.text);
  assert.match(edits[0], /صف/); assert.match(edits[edits.length - 1], /ترجمه تمام شد/);
  // charged 3 lines (min_cost 5)
  assert.equal(app.store.user(USER).credits, c0 - 5);
  const job = app.store.get("SELECT * FROM jobs WHERE user_id=?", USER);
  assert.equal(job.status, "done"); assert.equal(job.translated, 3); assert.ok(job.tokens_in > 0); assert.ok(job.usd > 0);
  // library + re-download by file_id
  await app.handleUpdate(msg(USER, "/my"));
  const lib = tg.last("sendMessage");
  const dl = btn(lib, /^dl:/);
  await app.handleUpdate(cb(USER, dl.callback_data));
  assert.equal(tg.last("sendDocument").params.document, job.result_file_id);
});

test("season batch: several files go into one batch, translated with zf-jobs runAll; a failing file is refunded", async () => {
  let calls = 0;
  const model = async (url, init) => {
    const body = JSON.parse(init.body), items = JSON.parse(body.messages[1].content).lines;
    calls++;
    if (items.some((x) => /BROKEN/.test(x.text))) return new Response(JSON.stringify({ error: { message: "invalid api key" } }), { status: 401 });
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ t: items.map((x) => ({ id: x.id, fa: "فا " + x.id })) }) }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10 } }), { status: 200 });
  };
  const { app, tg } = makeApp({ fetch: model });
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  const c0 = app.store.user(USER).credits;
  tg.files.A = SRT; tg.files.B = SRT.replace("Hello there.", "Hi."); tg.files.C = "1\n00:00:01,000 --> 00:00:02,000\nBROKEN line\n";
  // an album arrives as parallel updates; the per-user queue keeps one batch
  await Promise.all([app.handleUpdate(doc(USER, "S01E01.srt", "A")), app.handleUpdate(doc(USER, "S01E02.vtt", "B")), app.handleUpdate(doc(USER, "S01E03.ass", "C"))]);
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM batches WHERE user_id=?", USER).n, 1);
  const card = batchKb(tg);
  assert.match(card.params.text, /ترجمهٔ گروهی: ۳ فایل/);
  assert.ok(tg.of("deleteMessage").length >= 2, "older cards replaced");
  await app.handleUpdate(cb(USER, btn(card, /:go$/).callback_data, { message_id: 88, chat: { id: USER } }));
  await app.idle();
  const docs = tg.of("sendDocument").map((c) => c.files.document.name).sort();
  assert.deepEqual(docs, ["S01E01.fa.srt", "S01E02.fa.srt"]);
  assert.ok(tg.of("sendMessage").some((c) => /S01E03\.ass: ترجمه انجام نشد/.test(c.params.text)));
  assert.ok(tg.of("sendMessage").some((c) => c.params.chat_id === ADMIN && /کلید یا اعتبار/.test(c.params.text)), "admins hear about a key problem");
  assert.equal(app.store.user(USER).credits, c0 - 10, "two files of 5; the failed one refunded");
  assert.match(tg.of("editMessageText").filter((c) => c.params.message_id === 88).pop().params.text, /۲ از ۳ فایل/);
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM drafts").n, 0);
});

test("not enough credit: the card offers /buy instead of start; a non-subtitle file is refused; the bot is not ready without a key", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  app.store.run("UPDATE users SET credits=1 WHERE id=?", USER);
  tg.files.F = SRT;
  await app.handleUpdate(doc(USER, "x.srt", "F"));
  const card = batchKb(tg);
  assert.ok(btn(card, /^buyl$/)); assert.ok(!btn(card, /:go$/));
  await app.handleUpdate(doc(USER, "notes.pdf", "F"));
  assert.match(tg.last("sendMessage").params.text, /زیرنویس نیست/);
  /* a video file goes to speech to text (not ready here: no Groq/OpenAI key) */
  await app.handleUpdate(doc(USER, "movie.mkv", "F"));
  assert.match(tg.last("sendMessage").params.text, /گفتار به متن هنوز راه‌اندازی نشده/);
  app.store.run("UPDATE users SET credits=100 WHERE id=?", USER);
  app.settings.set("providers", {});
  await app.handleUpdate(cb(USER, btn(card, /:x$/).callback_data.replace(":x", ":go")));
  assert.match(tg.last("answerCallbackQuery").params.text, /راه‌اندازی نشده/);
  assert.equal(app.store.user(USER).credits, 100, "nothing charged");
});

test("series glossary: create, add lines and an app glossary-pack file, used in the prompt", async () => {
  const model = fakeModel();
  const { app, tg } = makeApp({ fetch: model });
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  await app.handleUpdate(msg(USER, "/glossary"));
  await app.handleUpdate(cb(USER, "g:new"));
  await app.handleUpdate(msg(USER, "Friends"));
  await app.handleUpdate(msg(USER, "Hello = درود\nthere = آنجا"));
  const s = app.store.get("SELECT * FROM series WHERE user_id=?", USER);
  assert.equal(s.glossary, "Hello = درود\nthere = آنجا");
  const pack = { app: "zirnevis-farsi", kind: "glossary-pack", version: 1, series: { name: "Friends" }, glossary: [{ term: "Ross", tr: "راس", note: "" }], chars: [{ name: "Ross", al: ["ROSS"], g: "m", reg: "to", note: "" }], pairs: [] };
  tg.files.P = JSON.stringify(pack);
  await app.handleUpdate(cb(USER, "g:add:" + s.id));
  await app.handleUpdate(doc(USER, "glossary-pack-Friends.json", "P"));
  const s2 = app.store.get("SELECT * FROM series WHERE id=?", s.id);
  assert.match(s2.glossary, /Ross = راس/);
  assert.equal(JSON.parse(s2.chars)[0].name, "Ross");
  // CSV of the app (typed) too
  tg.files.Q = "\ufefftype,term,translation,note,gender,aliases,register\r\nterm,Monica,مونیکا,,,,\r\n";
  await app.handleUpdate(cb(USER, "g:add:" + s.id));
  await app.handleUpdate(doc(USER, "pack.csv", "Q"));
  assert.match(app.store.get("SELECT glossary FROM series WHERE id=?", s.id).glossary, /Monica = مونیکا/);
  // pick it on a file and translate
  tg.files.F = SRT;
  await app.handleUpdate(doc(USER, "e1.srt", "F"));
  const card = batchKb(tg);
  await app.handleUpdate(cb(USER, btn(card, /:sm$/).callback_data));
  const pick = tg.last("editMessageText").params.reply_markup.inline_keyboard.flat().find((b) => b.callback_data.endsWith(":s:" + s.id));
  await app.handleUpdate(cb(USER, pick.callback_data));
  const go = tg.last("editMessageText").params.reply_markup.inline_keyboard.flat().find((b) => /:go$/.test(b.callback_data));
  await app.handleUpdate(cb(USER, go.callback_data));
  await app.idle();
  const sys = model.log[0].body.messages[0].content;
  assert.ok(sys.includes("Hello = درود"), "the batch's glossary terms go into the prompt");
  assert.ok(!sys.includes("Monica = مونیکا"), "terms the batch does not mention stay out");
  // export as the app's pack format
  await app.handleUpdate(cb(USER, "g:exp:" + s.id));
  const exp = JSON.parse(tg.last("sendDocument").files.document.data.toString());
  assert.equal(exp.kind, "glossary-pack"); assert.ok(exp.glossary.some((g) => g.term === "Ross"));
});

test("uploader links: delivery, force-join, auto-delete (survives in SQLite), revoke, stats", async () => {
  const { app, tg } = makeApp({ env: { FORCE_JOIN: "@mychan", AUTO_DELETE: "60", PROTECT_CONTENT: "1" } });
  await app.init();
  const code = links.makeCode(SECRET, "-1001234567890", [11, 12]);
  tg.members[7000] = "left";
  await app.handleUpdate(msg(7000, "/start " + code));
  let m = tg.last("sendMessage");
  assert.match(m.params.text, /عضو کانال/);
  assert.equal(m.params.reply_markup.inline_keyboard[0][0].url, "https://t.me/mychan");
  assert.equal(m.params.reply_markup.inline_keyboard[1][0].url, "https://t.me/ZfTestBot?start=" + code);
  tg.members[7000] = "member";
  app.uploader.last.clear();
  await app.handleUpdate(msg(7000, "/start " + code));
  const cp = tg.last("copyMessages");
  assert.deepEqual(cp.params, { chat_id: 7000, from_chat_id: "-1001234567890", message_ids: [11, 12], protect_content: true });
  assert.match(tg.last("sendMessage").params.text, /پاک می‌شود/);
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM deletes").n, 1);
  app.store.run("UPDATE deletes SET due=0");
  await app.uploader.runDeletes();
  assert.equal(tg.last("deleteMessages").params.chat_id, 7000);
  assert.equal(tg.last("deleteMessages").params.message_ids.length, 3);
  // flood guard
  await app.handleUpdate(msg(7000, "/start " + code));
  assert.match(tg.last("sendMessage").params.text, /صبر/);
  // revoke by the admin
  await app.handleUpdate(msg(ADMIN, "/revoke https://t.me/ZfTestBot?start=" + code));
  app.uploader.last.clear();
  const before = tg.of("copyMessages").length;
  await app.handleUpdate(msg(7000, "/start " + code));
  assert.equal(tg.of("copyMessages").length, before);
  assert.match(tg.last("sendMessage").params.text, /باطل/);
  await app.handleUpdate(msg(ADMIN, "/unrevoke " + code));
  // forged and expired
  app.uploader.last.clear();
  await app.handleUpdate(msg(7001, "/start " + links.makeCode("another-secret-xxxxxxxx", "-1001234567890", [1])));
  assert.match(tg.last("sendMessage").params.text, /درست نیست/);
  await app.handleUpdate(msg(7002, "/start " + links.makeCode(SECRET, "-1001234567890", [1], Math.floor(Date.now() / 1000) - 10)));
  assert.match(tg.last("sendMessage").params.text, /مهلت/);
  await app.handleUpdate(msg(ADMIN, "/stats"));
  assert.match(tg.last("sendMessage").params.text, /دریافت کل: ۱/);
});

test("ALLOWED_CHATS and the copyMessage fallback of older Bot API servers", async () => {
  const { TgError } = require("../bot/src/tg");
  const { app, tg } = makeApp({ env: { ALLOWED_CHATS: "-1001111111111" } });
  await app.init();
  await app.handleUpdate(msg(7100, "/start " + links.makeCode(SECRET, "-1001234567890", [3])));
  assert.match(tg.last("sendMessage").params.text, /درست نیست/);
  const { app: a2, tg: t2 } = makeApp();
  await a2.init();
  t2.fail.copyMessages = new TgError(404, "Not Found: method not found");
  await a2.handleUpdate(msg(7101, "/start " + links.makeCode(SECRET, "-1001234567890", [3, 4])));
  assert.equal(t2.of("copyMessage").length, 2);
});

test("broadcast: copies the admin's message to every user at a limited rate, marks users who blocked the bot", async () => {
  const { TgError } = require("../bot/src/tg");
  const { app, tg } = makeApp();
  await app.init();
  for (const u of [USER, 2001, 2002]) await app.handleUpdate(msg(u, "/start"));
  app.settings.set("broadcast_rate", 25);
  tg.fail.copyMessage = (p) => (p.chat_id === 2001 ? new TgError(403, "Forbidden: bot was blocked by the user") : null);
  await app.handleUpdate(cb(ADMIN, "a:bc"));
  await app.handleUpdate(msg(ADMIN, "اطلاعیه"));
  await app.handleUpdate(cb(ADMIN, "a:bcgo"));
  await app.idle();
  const to = tg.of("copyMessage").map((c) => c.params.chat_id).sort();
  assert.ok(to.includes(USER) && to.includes(2002) && to.includes(ADMIN));
  assert.equal(app.store.user(2001).blocked, 1);
  assert.match(tg.last("sendMessage").params.text, /پیام همگانی تمام شد/);
});

test("a restart in the middle of a job returns its credits", async () => {
  const { app } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  const c0 = app.store.user(USER).credits;
  app.store.addCredits(USER, -40, "batch", 1);
  app.store.run("INSERT INTO jobs(id,user_id,status,lines,cost,created_at) VALUES('jr',?, 'running', 40, 40, 0)", USER);
  app.recover();
  assert.equal(app.store.user(USER).credits, c0);
  assert.equal(app.store.get("SELECT status FROM jobs WHERE id='jr'").status, "failed");
});
