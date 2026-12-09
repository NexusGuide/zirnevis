// node --test tests/bot-users.test.js — phase 4A in the bot (bot/src/users.js, bot/src/tickets.js): tags and private
// notes, blocking with a reason (the editable text, the optional reason, ban_support), the first source of a user, the
// per-user limits that override the plan (daily jobs, jobs at once, the largest video/audio, a price percent), the
// admin's direct messages, and support tickets (open from the bot, files by file_id, admin replies from the bot,
// statuses open → answered → closed, the user notified); every admin change audited.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { makeApp, msg, cb, SRT, ADMIN, USER } = require("./bot-fixtures");

const WHO = { actor: "web:owner", ip: "1.2.3.4" };
const M1 = { message_id: 9, chat: { id: USER } };
const audit = (app, action) => app.store.all("SELECT * FROM admin_audit WHERE action=? ORDER BY id", action);
const doc = (uid, name, fileId) => msg(uid, undefined, { document: { file_id: fileId, file_name: name, file_size: 200 } });
const toUser = (tg) => tg.calls.filter((c) => c.params && c.params.chat_id === USER);
const datas = (call) => call.params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);

test("tags, notes and the first source: clean case-insensitive tags, private notes, audited; /start payloads recorded", async () => {
  const { app } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start ref_" + ADMIN));
  await app.handleUpdate(msg(3001, "/start ads_insta"));
  await app.handleUpdate(msg(3002, "/start"));
  assert.equal(app.store.user(USER).src, "ref:" + ADMIN); assert.equal(app.store.user(3001).src, "start:ads_insta"); assert.equal(app.store.user(3002).src, "direct");
  const U = app.users;
  const set = U.setTags(USER, "VIP، #خرید زیاد, vip ,", WHO);
  assert.equal(set.length, 2); assert.ok(set.includes("VIP") && set.includes("خرید زیاد")); assert.deepEqual(U.tags(USER), set);
  assert.throws(() => U.setTags(USER, "x".repeat(40), WHO), /بلند/);
  assert.throws(() => U.setTags(USER, Array.from({ length: 21 }, (_, i) => "t" + i), WHO), /۲۰|20/);
  U.setTags(3001, ["vip"], WHO);
  assert.deepEqual(U.allTags().find((x) => x.tag.toLowerCase() === "vip").n, 2);
  const a = audit(app, "user.tags");
  assert.equal(a.length, 2); assert.equal(a[0].actor, "web:owner"); assert.deepEqual(JSON.parse(a[0].before), []);
  const nid = U.addNote(USER, "  پرداخت‌های زیاد؛ مراقب باشید  ", WHO);
  assert.equal(U.notes(USER)[0].text, "پرداخت‌های زیاد؛ مراقب باشید");
  assert.throws(() => U.addNote(USER, " ", WHO), /یادداشت/);
  U.deleteNote(USER, nid, WHO);
  assert.equal(U.notes(USER).length, 0);
  assert.equal(audit(app, "user.note_add").length, 1); assert.equal(audit(app, "user.note_delete").length, 1);
  /* search by tag, status and balance */
  app.store.run("UPDATE users SET credits=500 WHERE id=?", 3001);
  assert.deepEqual(U.search({ tag: "VIP" }).rows.map((r) => r.id).sort(), [USER, 3001].sort());
  assert.deepEqual(U.search({ tag: "vip", cmin: "۴۰۰" }).rows.map((r) => r.id), [3001]);
  assert.equal(U.search({ status: "admin" }).total, 0);
  assert.ok(U.search({ seen: 1 }).total >= 3); assert.equal(U.search({ idle: 1 }).total, 0);
  assert.equal(U.search({ plan: "none" }).total, U.search({}).total);
  await app.idle(); app.store.close();
});

test("block with a reason: nothing runs, the editable text (and the reason when asked), support stays open unless switched off; admins never blocked", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  assert.throws(() => app.users.ban(USER, true, " ", WHO), /دلیل/);
  app.store.touchUser({ id: ADMIN, first_name: "A" });
  assert.throws(() => app.users.ban(ADMIN, true, "x", WHO), /ادمین/);
  app.users.ban(USER, true, "رسید جعلی", WHO);
  const u = app.store.user(USER);
  assert.equal(u.banned, 1); assert.equal(u.ban_reason, "رسید جعلی"); assert.equal(u.banned_by, "web:owner"); assert.ok(u.banned_at > 0);
  const a = audit(app, "user.ban")[0];
  assert.deepEqual(JSON.parse(a.before), { banned: false, reason: null }); assert.deepEqual(JSON.parse(a.after), { banned: true, reason: "رسید جعلی" });
  await app.handleUpdate(doc(USER, "a.srt", "F1"));
  tg.files.F1 = SRT;
  assert.equal(tg.last("sendMessage").params.text, app.t("banned"));
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM batches").n, 0, "nothing runs");
  await app.handleUpdate(cb(USER, "u:bal", M1));
  assert.equal(tg.last("answerCallbackQuery").params.show_alert, true);
  /* the admin edits the text and shows the reason */
  app.texts.save({ banned: "حساب شما بسته شده." }, WHO);
  app.settings.set("ban_show_reason", true, WHO);
  await app.handleUpdate(msg(USER, "/balance"));
  assert.equal(tg.last("sendMessage").params.text, "حساب شما بسته شده.\n\nدلیل: رسید جعلی");
  /* an appeal through support works while ban_support is on */
  await app.handleUpdate(msg(USER, "/support لطفاً بررسی کنید"));
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM tickets WHERE user_id=?", USER).n, 1);
  app.settings.set("ban_support", false, WHO);
  await app.handleUpdate(msg(USER, "/support باز هم"));
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM support_messages WHERE user_id=?", USER).n, 1, "with ban_support off nothing at all");
  await app.handleUpdate(msg(USER, "/terms"));
  assert.match(tg.last("sendMessage").params.text, /بسته شده/);
  app.users.ban(USER, false, "", WHO);
  assert.equal(app.store.user(USER).banned, 0); assert.equal(app.store.user(USER).ban_reason, null);
  assert.equal(audit(app, "user.unban").length, 1);
  await app.idle(); app.store.close();
});

test("per-user limits: the user's override beats the plan and the global default — daily jobs, jobs at once, video size, price percent", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  app.store.addCredits(USER, 10000, "admin", "t", true);
  const pc = app.planconf;
  assert.deepEqual(app.users.limits(USER), { jobsDay: 0, concurrent: 0, mediaMb: 0, pricePct: 100 });
  app.settings.set("user_jobs_day", 5, WHO);
  assert.equal(app.users.limits(USER).jobsDay, 5, "the global default");
  pc.setUser(USER, { q: { jobs_day: 1, price_pct: 50 } }, WHO, "test");
  assert.equal(app.users.limits(USER).jobsDay, 1); assert.equal(app.users.limits(USER).pricePct, 50);
  /* the price percent halves the card's cost */
  tg.files.F1 = SRT;
  await app.handleUpdate(doc(USER, "a.srt", "F1"));
  const b = app.store.get("SELECT * FROM batches WHERE user_id=? ORDER BY id DESC", USER);
  const full = (() => { pc.setUser(USER, { q: { jobs_day: 1 } }, WHO); const c = app.batchCost(b, app.store.all("SELECT * FROM drafts WHERE batch_id=?", b.id))[0]; pc.setUser(USER, { q: { jobs_day: 1, price_pct: 50 } }, WHO); return c; })();
  const half = app.batchCost(b, app.store.all("SELECT * FROM drafts WHERE batch_id=?", b.id))[0];
  assert.equal(half, Math.round(full / 2));
  /* the first job of the day runs, the second is refused */
  await app.handleUpdate(cb(USER, "b:" + b.id + ":go", { message_id: 5, chat: { id: USER } }));
  await app.idle();
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM jobs WHERE user_id=?", USER).n, 1);
  tg.files.F2 = SRT;
  await app.handleUpdate(doc(USER, "b.srt", "F2"));
  const b2 = app.store.get("SELECT * FROM batches WHERE user_id=? AND status='open' ORDER BY id DESC", USER);
  await app.handleUpdate(cb(USER, "b:" + b2.id + ":go", { message_id: 6, chat: { id: USER } }));
  const ans = tg.last("answerCallbackQuery");
  assert.equal(ans.params.text, app.t("lim.jobsDay", { n: "۱" })); assert.equal(ans.params.show_alert, true);
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM jobs WHERE user_id=?", USER).n, 1);
  /* jobs at once */
  pc.setUser(USER, { q: { concurrent_jobs: 1 } }, WHO);
  app.store.run("INSERT INTO jobs(id,user_id,name,status,created_at) VALUES('busy',?,'x','running',0)", USER);
  assert.equal(app.users.limitDeny(USER, pc.resolve(USER)), app.t("lim.concurrent", { n: "۱" }));
  assert.equal(app.users.limitDeny(ADMIN, pc.resolve(ADMIN)), null, "admins are not limited");
  /* the largest video for this user */
  pc.setUser(USER, { q: { media_max_mb: 2 } }, WHO);
  await app.handleUpdate(msg(USER, undefined, { video: { file_id: "V1", file_unique_id: "v1", duration: 60, file_size: 5 * 1048576, mime_type: "video/mp4" } }));
  assert.match(tg.last("sendMessage").params.text, /۲ مگابایت/);
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM media").n, 0);
  assert.throws(() => pc.setUser(USER, { q: { jobs_day: -1 } }, WHO), /عدد صحیح/);
  assert.ok(audit(app, "user.config").length >= 4);
  await app.idle(); app.store.close();
});

test("admin direct message: text, or a photo by file_id; stored sent or failed; audited", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  await assert.rejects(app.users.message(USER, { text: " " }, WHO), /متن/);
  let r = await app.users.message(USER, { text: "سلام، اعتبار شما شارژ شد." }, WHO);
  assert.equal(r.status, "sent"); assert.equal(r.kind, "text");
  assert.equal(toUser(tg).pop().params.text, app.t("dm.text", { text: "سلام، اعتبار شما شارژ شد." }));
  r = await app.users.message(USER, { text: "رسید", fileId: "AgACAgQAAxkBAAIB_photo", kind: "photo" }, WHO);
  assert.equal(r.kind, "photo"); assert.equal(tg.last("sendPhoto").params.photo, "AgACAgQAAxkBAAIB_photo");
  r = await app.users.message(USER, { text: "فایل", file: { buffer: Buffer.from("hello"), name: "a.txt", type: "text/plain" } }, WHO);
  assert.equal(r.kind, "document"); assert.equal(tg.last("sendDocument").files.document.name, "a.txt");
  tg.fail.sendMessage = new Error("Forbidden: bot was blocked by the user");
  r = await app.users.message(USER, { text: "دوباره" }, WHO);
  assert.equal(r.status, "failed"); assert.match(r.error, /blocked/);
  delete tg.fail.sendMessage;
  assert.equal(app.users.messages(USER).length, 4);
  const a = audit(app, "user.message");
  assert.equal(a.length, 4); assert.equal(JSON.parse(a[3].after).status, "failed");
  await app.idle(); app.store.close();
});

test("support tickets: the menu button and /support, files by file_id, the admin's reply from the bot, open → answered → closed, the user told", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  const menu = toUser(tg).filter((c) => c.params.reply_markup).pop();
  assert.ok(datas(menu).includes("u:tk"));
  await app.handleUpdate(cb(USER, "u:tk", M1));
  assert.equal(tg.last("editMessageText").params.text, app.t("sup.ask"));
  assert.deepEqual(app.state.get(USER), { kind: "ticket" });
  await app.handleUpdate(msg(USER, undefined, { photo: [{ file_id: "small" }, { file_id: "PHOTO_BIG_1234" }], caption: "این خطا را می‌بینم" }));
  const tk = app.tickets.openOf(USER);
  assert.equal(tk.status, "open"); assert.equal(tk.subject, "این خطا را می‌بینم");
  let ms = app.tickets.messages(tk.id);
  assert.equal(ms.length, 1); assert.equal(ms[0].file_id, "PHOTO_BIG_1234"); assert.equal(ms[0].file_kind, "photo"); assert.equal(ms[0].direction, "in");
  const toAdmin = tg.of("sendPhoto").find((c) => c.params.chat_id === ADMIN);
  assert.equal(toAdmin.params.photo, "PHOTO_BIG_1234"); assert.ok(datas(toAdmin).includes("a:tr:" + tk.id));
  assert.match(toUser(tg).pop().params.text, new RegExp("#" + tk.id));
  /* a second message goes to the same ticket */
  await app.handleUpdate(msg(USER, "/support یک نکتهٔ دیگر"));
  assert.equal(app.tickets.messages(tk.id).length, 2);
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM tickets").n, 1);
  /* the admin replies from the bot */
  await app.handleUpdate(cb(ADMIN, "a:tr:" + tk.id));
  assert.equal(app.state.get(ADMIN).kind, "adm_treply");
  await app.handleUpdate(msg(ADMIN, "درست شد، دوباره امتحان کنید."));
  assert.equal(app.tickets.get(tk.id).status, "answered");
  const rep = toUser(tg).pop();
  assert.equal(rep.params.text, app.t("sup.reply", { id: tk.id, text: "درست شد، دوباره امتحان کنید." }));
  assert.ok(datas(rep).includes("t:c:" + tk.id));
  ms = app.tickets.messages(tk.id);
  assert.deepEqual(ms.map((x) => x.direction), ["in", "in", "out"]); assert.equal(ms[2].admin_id, ADMIN);
  assert.equal(audit(app, "ticket.reply")[0].actor, "tg:" + ADMIN);
  /* the user writes again → open; the admin's ticket list and view */
  await app.handleUpdate(cb(USER, "t:w", M1));
  await app.handleUpdate(msg(USER, "هنوز نه"));
  assert.equal(app.tickets.get(tk.id).status, "open");
  await app.handleUpdate(cb(ADMIN, "a:tl", { message_id: 3, chat: { id: ADMIN } }));
  assert.ok(datas(tg.last("editMessageText")).includes("a:tv:" + tk.id));
  await app.handleUpdate(cb(ADMIN, "a:tv:" + tk.id, { message_id: 3, chat: { id: ADMIN } }));
  assert.match(tg.last("editMessageText").params.text, /هنوز نه/);
  /* the user closes it; a new message opens a new ticket; the admin closes that one */
  await app.handleUpdate(cb(USER, "t:c:" + tk.id, M1));
  assert.equal(app.tickets.get(tk.id).status, "closed"); assert.equal(app.tickets.get(tk.id).closed_by, "user:" + USER);
  await app.handleUpdate(msg(USER, "/support سؤال تازه"));
  const tk2 = app.tickets.openOf(USER);
  assert.notEqual(tk2.id, tk.id);
  await app.handleUpdate(cb(ADMIN, "a:tc:" + tk2.id));
  assert.equal(app.tickets.get(tk2.id).status, "closed");
  assert.equal(toUser(tg).pop().params.text, app.t("sup.closed", { id: tk2.id }));
  assert.equal(audit(app, "ticket.status").length, 1);
  /* someone else's ticket cannot be closed */
  assert.equal(await app.tickets.closeByUser(3001, tk2.id), null);
  /* payment support writes to a ticket of topic «payment» */
  await app.handleUpdate(cb(USER, "u:sup", M1));
  await app.handleUpdate(msg(USER, "پرداخت کردم"));
  assert.equal(app.tickets.openOf(USER).topic, "payment");
  await app.idle(); app.store.close();
});
