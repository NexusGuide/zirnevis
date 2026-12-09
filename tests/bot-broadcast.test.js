// node --test tests/bot-broadcast.test.js — phase 4B broadcast (bot/src/broadcast.js): drafts with media, captions and
// URL buttons, audience filters (tag, language), a test send to the admins first, the rate limit with a 429's retry_after,
// users who blocked the bot marked inactive, pause / resume / cancel, schedules, and a restart that resumes the queue
// where it stopped; every action audited.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { TgError } = require("../bot/src/tg");
const { App } = require("../bot/src/app");
const B = require("../bot/src/broadcast");
const J = require("../bot/src/jalali");
const { makeApp, msg, ADMIN, USER } = require("./bot-fixtures");

const W = { actor: "web:owner" };
const audit = (app, action) => app.store.all("SELECT * FROM admin_audit WHERE action=? ORDER BY id", action);
async function users(app, ids, extra) { for (const id of ids) await app.handleUpdate(msg(id, "/start", extra && extra[id] ? { from: Object.assign({ id, first_name: "U" + id, username: "u" + id }, extra[id]) } : undefined)); }

test("buttons and filters: «title | url» rows, «||» in a row, bad lines refused; only known filter keys kept", () => {
  const rows = B.parseButtons("کانال ما | https://t.me/zf\nسایت | https://example.com || راهنما | tg://resolve?domain=zf\n");
  assert.deepEqual(rows, [[{ text: "کانال ما", url: "https://t.me/zf" }], [{ text: "سایت", url: "https://example.com" }, { text: "راهنما", url: "tg://resolve?domain=zf" }]]);
  assert.equal(B.buttonsText(rows), "کانال ما | https://t.me/zf\nسایت | https://example.com || راهنما | tg://resolve?domain=zf");
  assert.deepEqual(B.parseButtons(rows), rows, "rows round-trip");
  assert.throws(() => B.parseButtons("بدون نشانی"), /متن دکمه \| نشانی/);
  assert.throws(() => B.parseButtons("x | javascript:alert(1)"), /https/);
  assert.throws(() => B.parseButtons("x".repeat(70) + " | https://a.b"), /۶۴/);
  assert.deepEqual(B.normFilter({ tag: " vip ", lang: "fa", evil: "1; DROP", plan: "" }), { tag: "vip", lang: "fa" });
  assert.equal(B.kindOf("image/png", "a.png"), "photo"); assert.equal(B.kindOf("image/gif", "a.gif"), "animation"); assert.equal(B.kindOf("video/mp4", "a.mp4"), "video"); assert.equal(B.kindOf("application/pdf", "a.pdf"), "document");
  const t = J.parseAt("1405/09/20", "21:30");
  assert.equal(J.jdatetime(t), "1405/09/20 21:30"); assert.equal(J.parseAt("1405/09/20", "25:00"), null); assert.equal(J.parseAt("bad", "10:00"), null);
});

test("broadcast: draft → test to admins → start; filters by tag and language; buttons, {name}; 429 waits and retries, 403 marks the user inactive", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await users(app, [ADMIN, USER, 2001, 2002, 2003], { 2001: { language_code: "en" }, 2002: { language_code: "fa" }, 2003: { language_code: "fa-IR" } });
  assert.equal(app.store.user(2003).lang, "fa-IR", "the Telegram language is kept");
  app.users.setTags(2002, "vip", W); app.users.setTags(2003, "vip", W);
  app.settings.set("broadcast_rate", 25);
  const bc = app.broadcasts;
  assert.throws(() => bc.create({ text: "" }, W), /متن پیام/);
  assert.throws(() => bc.create({ text: "x", buttons: "bad" }, W), /نشانی/);
  const d = bc.create({ text: "سلام {name}!", buttons: "کانال | https://t.me/zf", filter: { tag: "vip", lang: "fa" } }, W);
  assert.equal(d.status, "draft"); assert.equal(d.kind, "text");
  assert.equal(bc.audience(d.filter), 2);
  assert.equal(bc.audience({ lang: "en" }), 1);
  assert.throws(() => bc.start(d.id, W), /آزمایشی/, "a test send comes first");
  const t0 = tg.calls.length, r = await bc.test(d.id, W);
  assert.equal(r.ok, 1);
  const test1 = tg.calls.slice(t0).find((c) => c.method === "sendMessage");
  assert.equal(test1.params.chat_id, ADMIN); assert.equal(test1.params.text, "سلام U" + ADMIN + "!");
  assert.deepEqual(test1.params.reply_markup, { inline_keyboard: [[{ text: "کانال", url: "https://t.me/zf" }]] });
  let n429 = 0;
  tg.fail.sendMessage = (p) => {
    if (p.chat_id === 2002 && !n429++) return new TgError(429, "Too Many Requests: retry after 1", 1);
    if (p.chat_id === 2003) return new TgError(403, "Forbidden: bot was blocked by the user");
    return null;
  };
  const s0 = tg.calls.length, t = Date.now();
  bc.start(d.id, W);
  await app.idle();
  const sends = tg.calls.slice(s0).filter((c) => c.method === "sendMessage");
  assert.deepEqual(sends.map((c) => c.params.chat_id), [2002, 2003, 2002], "only the filtered users; the 429 user again after its wait");
  assert.ok(Date.now() - t >= 900, "retry_after was respected");
  assert.equal(sends[2].params.text, "سلام U2002!");
  const v = bc.view(bc.row(d.id));
  assert.equal(v.status, "done"); assert.deepEqual([v.counts.sent, v.counts.blocked, v.counts.failed, v.counts.pending], [1, 1, 0, 0]);
  assert.equal(app.store.user(2003).blocked, 1, "blocked the bot → inactive");
  assert.equal(bc.audience({}), 4, "the next broadcast skips them (3 users + the admin)");
  assert.deepEqual(audit(app, "broadcast.create").length, 1); assert.equal(audit(app, "broadcast.test").length, 1); assert.equal(audit(app, "broadcast.start").length, 1);
});

test("broadcast: a document uploaded once and then sent by file_id; a failing user is retried, then failed; pause, resume, cancel", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await users(app, [USER, 2001, 2002]);
  app.settings.set("broadcast_rate", 25); app.settings.set("bc_retries", 1);
  const bc = app.broadcasts;
  const d = bc.create({ text: "فایل تازه برای {name}", file: { buffer: Buffer.from("%PDF-1.4 x"), name: "guide.pdf", type: "application/pdf" } }, W);
  assert.equal(d.kind, "document"); assert.ok(bc.row(d.id).file_path);
  await bc.test(d.id, W);
  const up = tg.last("sendDocument");
  assert.equal(up.params.chat_id, ADMIN); assert.ok(up.files.document, "the test send uploaded the file");
  const fid = bc.row(d.id).file_id;
  assert.match(fid, /^F\d+$/);
  tg.fail.sendDocument = (p) => (p.chat_id === 2001 ? new TgError(500, "Internal Server Error") : null);
  bc.start(d.id, W);
  await app.idle();
  const sent = tg.of("sendDocument").slice(1);
  assert.ok(sent.every((c) => c.params.document === fid && !c.files), "the rest by file_id");
  assert.equal(sent.filter((c) => c.params.chat_id === 2001).length, 2, "tried twice (bc_retries = 1)");
  const c = bc.counts(d.id);
  assert.equal(c.failed, 1); assert.equal(c.sent, 2);
  assert.equal(bc.row(d.id).file_path && require("node:fs").existsSync(bc.row(d.id).file_path), false, "the upload is removed when done");
  /* pause / resume / cancel */
  const p = bc.create({ text: "دوم" }, W);
  await bc.test(p.id, W);
  bc.begin(bc.row(p.id), W, "broadcast.start");
  bc.pause(p.id, W);
  assert.throws(() => bc.pause(p.id, W), /وضعیت فعلی/);
  await bc.kick(); await app.idle();
  assert.equal(bc.counts(p.id).pending, 3, "nothing goes out while paused");
  bc.resume(p.id, W); await app.idle();
  assert.equal(bc.counts(p.id).sent, 3); assert.equal(bc.row(p.id).status, "done");
  const x = bc.create({ text: "سوم" }, W);
  bc.cancel(x.id, W);
  assert.throws(() => bc.start(x.id, W), /آزمایشی|پیش‌نویس/);
  for (const a of ["broadcast.pause", "broadcast.resume", "broadcast.cancel"]) assert.equal(audit(app, a).length, 1, a);
  bc.remove(x.id, W);
  assert.equal(bc.row(x.id), undefined);
});

test("broadcast: a schedule starts when due; a restart resumes a running broadcast from its pending users only", async () => {
  const { app, tg, cfg } = makeApp();
  await app.init();
  await users(app, [USER, 2001, 2002, 2003]);
  app.settings.set("broadcast_rate", 25);
  const bc = app.broadcasts;
  const s = bc.create({ text: "زمان‌بندی" }, W);
  assert.throws(() => bc.schedule(s.id, Math.floor(Date.now() / 1000) + 3600, W), /آزمایشی/);
  await bc.test(s.id, W);
  assert.throws(() => bc.schedule(s.id, 1000, W), /آینده/);
  const at = J.parseAt(J.jday(Math.floor(Date.now() / 1000) + 2 * 86400), "09:15");
  const v = bc.schedule(s.id, at, W);
  assert.equal(v.status, "scheduled"); assert.match(v.scheduled, / 09:15$/);
  bc.tick(); await app.idle();
  assert.equal(bc.row(s.id).status, "scheduled", "not yet due");
  app.store.run("UPDATE broadcasts SET scheduled_at=? WHERE id=?", Math.floor(Date.now() / 1000) - 1, s.id);
  const n0 = tg.of("sendMessage").length;
  bc.tick(); await app.idle();
  assert.equal(bc.row(s.id).status, "done"); assert.equal(tg.of("sendMessage").length - n0, 4);
  /* running when the process stopped: two users were already sent */
  const r = bc.create({ text: "پس از ری‌استارت" }, W);
  await bc.test(r.id, W);
  bc.begin(bc.row(r.id), W, "broadcast.start");
  app.store.run("UPDATE broadcast_targets SET status='sent' WHERE broadcast_id=? AND user_id IN (?,?)", r.id, USER, 2001);
  const tg2 = new (require("./bot-fixtures").FakeTg)();
  const app2 = new App({ cfg, tg: tg2, store: app.store, log: () => {} });
  await app2.init();
  await app2.idle();
  app2.broadcasts.stopTimer(); app.broadcasts.stopTimer();
  assert.deepEqual(tg2.of("sendMessage").map((c) => c.params.chat_id).sort(), [2002, 2003], "only the pending users");
  assert.equal(app2.broadcasts.row(r.id).status, "done");
});
