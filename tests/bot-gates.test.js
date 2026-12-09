// node --test tests/bot-gates.test.js — phase 4B gates (bot/src/gates.js): maintenance (admins exempt, queued jobs wait),
// new-user approval (Telegram buttons, first decision wins, audited), versioned rules, mandatory channels (join buttons,
// «عضو شدم» re-check, a channel the bot cannot see lets users through and tells the admins), the invite reward through
// Wallet.move (idempotent, no self-invite), {name}/{balance} in every text, and a blocked user's queued jobs cancelled.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { TgError } = require("../bot/src/tg");
const { parseChannels, channelsText } = require("../bot/src/gates");
const { makeApp, msg, cb, ADMIN, USER, SRT } = require("./bot-fixtures");

const audit = (app, action) => app.store.all("SELECT * FROM admin_audit WHERE action=? ORDER BY id", action);
const lastText = (tg, chat) => { const a = tg.calls.filter((c) => (c.method === "sendMessage" || c.method === "editMessageText") && c.params.chat_id === chat); return a.length ? a[a.length - 1].params : null; };
const W = { actor: "web:owner" };

test("channels: @name, t.me links, -100 ids with an invite link; bad lines refused; round trip", () => {
  const l = parseChannels("@zf_news خبرهای زیرنویس\nhttps://t.me/zf_chat\n-1001234567890 https://t.me/+AbCdEf کانال خصوصی");
  assert.deepEqual(l, [{ chat: "@zf_news", url: "https://t.me/zf_news", title: "خبرهای زیرنویس" }, { chat: "@zf_chat", url: "https://t.me/zf_chat", title: "@zf_chat" }, { chat: "-1001234567890", url: "https://t.me/+AbCdEf", title: "کانال خصوصی" }]);
  assert.deepEqual(parseChannels(channelsText(l)), l);
  assert.throws(() => parseChannels("-1001234567890"), /لینک دعوت/);
  assert.throws(() => parseChannels("hello"), /@نام‌کانال/);
  assert.deepEqual(parseChannels("-"), []);
});

test("maintenance: users get the editable text (messages and buttons), admins are exempt; a queued job waits and goes on", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  app.settings.set("maintenance", true, W);
  app.texts.save({ "gate.maintenance": "🛠 تعمیر تا ساعت ۸، {name} عزیز" }, W);
  await app.handleUpdate(msg(USER, "/menu"));
  assert.equal(lastText(tg, USER).text, "🛠 تعمیر تا ساعت ۸، U" + USER + " عزیز", "{name} filled for the user");
  await app.handleUpdate(cb(USER, "u:bal"));
  const a = tg.last("answerCallbackQuery");
  assert.equal(a.params.show_alert, true); assert.match(a.params.text, /تعمیر/);
  await app.handleUpdate(msg(ADMIN, "/start"));
  assert.ok(lastText(tg, ADMIN).reply_markup.inline_keyboard.some((r) => r.some((b) => b.callback_data === "a:main")), "the admin still gets the menu");
  /* a job queued before maintenance waits */
  app.settings.set("maintenance", false, W);
  app.gates.pollMs = 20;
  await app.handleUpdate(msg(USER, "", { document: { file_id: "SRT1", file_name: "a.srt", file_size: 100 } }));
  tg.files.SRT1 = SRT;
  await app.handleUpdate(msg(USER, "", { document: { file_id: "SRT1", file_name: "a.srt", file_size: 100 } }));
  const b = app.store.get("SELECT * FROM batches WHERE user_id=? AND status='open' ORDER BY id DESC", USER);
  /* maintenance starts right after the job was queued (the «started» answer comes just before the job runs) */
  tg.fail.answerCallbackQuery = (p) => { if (/ترجمه شروع شد/.test(p.text || "")) app.settings.set("maintenance", true, W); return null; };
  await app.handleUpdate(cb(USER, "b:" + b.id + ":go", { message_id: b.msg_id, chat: { id: USER } }));
  delete tg.fail.answerCallbackQuery;
  await new Promise((r) => setTimeout(r, 120));
  const j = app.store.get("SELECT * FROM jobs WHERE batch_id=?", b.id);
  assert.equal(j.status, "queued", "waits while maintenance is on");
  assert.ok(app.jobLog.list(j.id, 10).some((x) => /تعمیر/.test(x.text)), "the job log says why");
  app.settings.set("maintenance", false, W);
  await app.idle();
  assert.equal(app.store.get("SELECT status FROM jobs WHERE id=?", j.id).status, "done");
  assert.equal(audit(app, "setting.set").filter((x) => x.target === "maintenance").length, 4);
});

test("approval: a new user waits; admins get approve/reject buttons; the first decision wins; approved → menu; audited", async () => {
  const { app, tg } = makeApp();
  await app.init();
  app.settings.set("approval_mode", true, W);
  await app.handleUpdate(msg(USER, "/start"));
  assert.equal(app.store.user(USER).approval, "pending");
  assert.match(lastText(tg, USER).text, /تأیید مدیر/);
  const note = tg.calls.find((c) => c.method === "sendMessage" && c.params.chat_id === ADMIN && /در انتظار تأیید/.test(c.params.text));
  assert.ok(note, "the admins were told");
  assert.deepEqual(note.params.reply_markup.inline_keyboard[0].map((x) => x.callback_data), ["ap:" + USER + ":ok", "ap:" + USER + ":no"]);
  await app.handleUpdate(cb(USER, "u:bal"));
  assert.match(lastText(tg, USER).text, /تأیید مدیر/, "buttons are gated too");
  await app.handleUpdate(cb(USER, "ap:" + USER + ":ok"));
  assert.equal(app.store.user(USER).approval, "pending", "a user cannot approve themselves");
  await app.handleUpdate(cb(ADMIN, "ap:" + USER + ":ok", { message_id: 5, chat: { id: ADMIN }, text: "x" }));
  assert.equal(app.store.user(USER).approval, "approved");
  assert.ok(tg.calls.some((c) => c.method === "sendMessage" && c.params.chat_id === USER && /تأیید شد/.test(c.params.text)));
  assert.ok(lastText(tg, USER).reply_markup.inline_keyboard.some((r) => r.some((b) => b.callback_data === "w:tr")), "then the menu");
  await app.handleUpdate(cb(ADMIN, "ap:" + USER + ":no", { message_id: 5, chat: { id: ADMIN }, text: "x" }));
  assert.equal(app.store.user(USER).approval, "approved", "the first decision wins");
  assert.match(tg.last("answerCallbackQuery").params.text, /قبلاً/);
  assert.equal(audit(app, "user.approve").length, 1); assert.equal(audit(app, "user.reject").length, 0);
  /* rejected from the panel side: stays out even when approval is turned off */
  await app.handleUpdate(msg(2001, "/start"));
  await app.gates.decide(2001, false, W);
  app.settings.set("approval_mode", false, W);
  await app.handleUpdate(msg(2001, "/menu"));
  assert.match(lastText(tg, 2001).text, /پذیرفته نشد/);
  assert.equal(audit(app, "user.reject").length, 1);
  await app.handleUpdate(msg(2002, "/start"));
  assert.equal(app.store.user(2002).approval, null, "approval off → nobody waits");
});

test("rules: accept once; a new version asks again; an old button shows the new rules", async () => {
  const { app, tg } = makeApp();
  await app.init();
  app.settings.set("rules_enabled", true, W); app.settings.set("rules_text", "• احترام", W);
  await app.handleUpdate(msg(USER, "/start"));
  const r1 = lastText(tg, USER);
  assert.match(r1.text, /قوانین استفاده/); assert.match(r1.text, /• احترام/);
  assert.equal(r1.reply_markup.inline_keyboard[0][0].callback_data, "gt:acc:1");
  await app.handleUpdate(cb(USER, "gt:acc:1"));
  assert.equal(app.store.user(USER).rules_ver, 1);
  assert.ok(lastText(tg, USER).reply_markup.inline_keyboard.some((r) => r.some((b) => b.callback_data === "w:tr")), "the menu (edited in place)");
  await app.handleUpdate(msg(USER, "/menu"));
  assert.ok(lastText(tg, USER).reply_markup.inline_keyboard.some((r) => r.some((b) => b.callback_data === "w:tr")));
  app.settings.set("rules_version", 2, W); app.settings.set("rules_text", "• احترام\n• بدون اسپم", W);
  await app.handleUpdate(msg(USER, "/menu"));
  assert.match(lastText(tg, USER).text, /به‌روز شده/);
  await app.handleUpdate(cb(USER, "gt:acc:1"));
  assert.equal(app.store.user(USER).rules_ver, 1, "an old button does not accept the new rules");
  await app.handleUpdate(cb(USER, "gt:acc:2"));
  assert.equal(app.store.user(USER).rules_ver, 2);
  await app.handleUpdate(msg(USER, "/terms"));
  assert.match(lastText(tg, USER).text, /شرایط استفاده/, "the terms stay open");
});

test("mandatory channels: join buttons, «عضو شدم» re-checks, a /start link waits; a channel the bot cannot see lets users in and warns admins", async () => {
  const { app, tg } = makeApp();
  await app.init();
  app.settings.set("join_channels", parseChannels("@zf_news خبرها\n-1009876543210 https://t.me/+Inv کانال دوم"), W);
  tg.members[USER] = "left";
  await app.handleUpdate(msg(USER, "/start"));
  const g = lastText(tg, USER);
  assert.match(g.text, /۲ کانال/); assert.match(g.text, /• خبرها/);
  assert.deepEqual(g.reply_markup.inline_keyboard.map((r) => r[0].url || r[0].callback_data), ["https://t.me/zf_news", "https://t.me/+Inv", "gt:join"]);
  await app.handleUpdate(cb(USER, "gt:join"));
  assert.equal(tg.last("answerCallbackQuery").params.show_alert, true, "still not a member");
  tg.members[USER] = "member";
  await app.handleUpdate(cb(USER, "gt:join"));
  assert.ok(lastText(tg, USER).reply_markup.inline_keyboard.some((r) => r.some((b) => b.callback_data === "w:tr")));
  const n = tg.of("getChatMember").length;
  await app.handleUpdate(msg(USER, "/menu"));
  assert.equal(tg.of("getChatMember").length, n, "a confirmed membership is cached");
  /* admins are exempt */
  tg.members[ADMIN] = "left";
  await app.handleUpdate(msg(ADMIN, "/start"));
  assert.ok(lastText(tg, ADMIN).reply_markup.inline_keyboard.some((r) => r.some((b) => b.callback_data === "a:main")));
  /* the bot is not an admin of the channel: users pass, admins are warned once */
  tg.members[2001] = "left";
  tg.fail.getChatMember = new TgError(400, "Bad Request: member list is inaccessible");
  await app.handleUpdate(msg(2001, "/start"));
  await app.handleUpdate(msg(2001, "/menu"));
  assert.ok(lastText(tg, 2001).reply_markup.inline_keyboard.some((r) => r.some((b) => b.callback_data === "w:tr")), "not locked out");
  const warns = tg.calls.filter((c) => c.method === "sendMessage" && c.params.chat_id === ADMIN && /نمی‌تواند عضویت/.test(c.params.text));
  assert.equal(warns.length, 2, "one warning per channel");
  const chk = await app.gates.checkBot();
  assert.equal(chk.length, 2); assert.ok(chk.every((x) => !x.ok && x.error));
  delete tg.fail.getChatMember;
  /* a file link asked for behind the gate is delivered afterwards */
  tg.members[2002] = "left";
  const links = require("../bot/src/links"), { SECRET } = require("./bot-fixtures");
  const code = links.makeCode(SECRET, "-1001234567890", [7]);
  await app.handleUpdate(msg(2002, "/start " + code));
  const copies = () => tg.calls.filter((c) => /^copyMessages?$/.test(c.method) && c.params.chat_id === 2002).length;
  assert.equal(copies(), 0);
  tg.members[2002] = "member";
  await app.handleUpdate(cb(2002, "gt:join"));
  await app.idle();
  assert.equal(copies(), 1, "the file comes once the user joined");
});

test("invite reward: toman to the inviter's wallet once (Wallet.move idempotency), after the gates; no self-invite; cap; stats under the link; {balance} in texts", async () => {
  const { app, tg } = makeApp();
  await app.init();
  app.settings.set("ref_reward_toman", 5000, W); app.settings.set("ref_reward_max", 2, W);
  app.settings.set("rules_enabled", true, W);
  await app.handleUpdate(msg(USER, "/start"));
  await app.handleUpdate(cb(USER, "gt:acc:1"));
  await app.handleUpdate(msg(USER, "/start ref_" + USER));
  assert.equal(app.store.user(USER).wallet, 0, "a self-invite pays nothing");
  await app.handleUpdate(msg(2001, "/start ref_" + USER));
  await app.idle();
  assert.equal(app.store.user(USER).wallet, 0, "not before the invited user passes the gates");
  await app.handleUpdate(cb(2001, "gt:acc:1"));
  await app.idle();
  assert.equal(app.store.user(USER).wallet, 5000);
  assert.ok(tg.calls.some((c) => c.method === "sendMessage" && c.params.chat_id === USER && /۵۰۰۰ تومان/.test(c.params.text)));
  const tx = app.store.all("SELECT * FROM wallet_tx WHERE user_id=?", USER);
  assert.equal(tx.length, 1); assert.equal(tx[0].kind, "referral"); assert.equal(tx[0].idem, "ref:2001");
  assert.equal((await app.gates.reward(2001)).dup, true, "a second try is a no-op");
  assert.equal(app.store.user(USER).wallet, 5000);
  for (const id of [2002, 2003]) { await app.handleUpdate(msg(id, "/start ref_" + USER)); await app.handleUpdate(cb(id, "gt:acc:1")); }
  await app.idle();
  assert.equal(app.store.user(USER).wallet, 10000, "at most ref_reward_max rewarded invites");
  await app.handleUpdate(cb(USER, "u:inv"));
  const inv = lastText(tg, USER).text;
  assert.match(inv, /دعوت کرده‌اید: ۳ \(فعال: ۳\)/); assert.match(inv, /پاداش گرفته‌اید: ۱۰۰۰۰ تومان/);
  app.texts.save({ "balance": "💰 {name}، اعتبار شما {b} است (کیف پول {wallet} تومان)" }, W);
  await app.handleUpdate(msg(USER, "/balance"));
  assert.match(lastText(tg, USER).text, new RegExp("U" + USER + "، اعتبار شما .+ \\(کیف پول ۱۰۰۰۰ تومان\\)"));
});

test("blocking a user cancels their queued jobs with a refund (audited); after a restart they are not resumed", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  const c0 = app.store.user(USER).credits;
  app.store.addCredits(USER, -30, "batch", 1);
  app.store.run("INSERT INTO jobs(id,user_id,status,lines,cost,created_at) VALUES('jq1',?,'queued',30,30,0)", USER);
  app.store.run("INSERT INTO jobs(id,user_id,status,lines,cost,created_at) VALUES('jd1',?,'done',30,30,0)", USER);
  app.users.ban(USER, true, "تقلب", W);
  assert.equal(app.store.get("SELECT status FROM jobs WHERE id='jq1'").status, "cancelled");
  assert.equal(app.store.get("SELECT status FROM jobs WHERE id='jd1'").status, "done");
  assert.equal(app.store.user(USER).credits, c0, "refunded");
  const a = audit(app, "user.jobs_cancel");
  assert.equal(a.length, 1); assert.deepEqual(JSON.parse(a[0].after).jobs, ["jq1"]);
  /* a running job of a blocked user found after a restart is cancelled, not resumed */
  app.store.addCredits(USER, -20, "batch", 2);
  app.store.run("INSERT INTO jobs(id,user_id,status,lines,cost,created_at,source) VALUES('jr2',?,'running',20,20,0,'bot')", USER);
  app.recover();
  assert.equal(app.store.get("SELECT status FROM jobs WHERE id='jr2'").status, "cancelled");
  assert.equal(app.store.user(USER).credits, c0);
  void tg;
});
