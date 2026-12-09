// node --test tests/bot-panel-p4b.test.js — phase 4B in the web panel (web/pages-p4b.js): a broadcast with a photo
// upload and buttons for a filtered audience, the test send, a Jalali schedule, start, live counts over JSON (session +
// X-CSRF), pause / resume / cancel; every action audited.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Api } = require("../bot/src/api");
const J = require("../bot/src/jalali");
const { makeApp, msg, ADMIN, USER } = require("./bot-fixtures");

const csrfOf = (html) => (/name="csrf" value="([^"]+)"/.exec(html) || [])[1];
const audit = (app, action) => app.store.all("SELECT * FROM admin_audit WHERE action=? ORDER BY id", action);
function multipart(fields, files) {
  const b = "----zbtest" + Math.random().toString(16).slice(2), parts = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from("--" + b + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + v + "\r\n"));
  for (const [k, f] of Object.entries(files || {})) parts.push(Buffer.from("--" + b + '\r\nContent-Disposition: form-data; name="' + k + '"; filename="' + f.name + '"\r\nContent-Type: ' + f.type + "\r\n\r\n"), f.data, Buffer.from("\r\n"));
  parts.push(Buffer.from("--" + b + "--\r\n"));
  return { body: Buffer.concat(parts), type: "multipart/form-data; boundary=" + b };
}

async function panel(app) {
  const api = new Api(app), a = await api.listen(0, "127.0.0.1"), base = "http://127.0.0.1:" + a.port;
  const auth = api.panel.auth;
  auth.completeSetup(auth.newSetupToken(), "owner", "a long pass phrase");
  const se = auth.createSession({ userId: 1 }), H = { Cookie: "__Host-zb_s=" + se.id, Origin: base };
  const get = async (p) => { const r = await fetch(base + p, { headers: H, redirect: "manual" }); return { status: r.status, loc: r.headers.get("location"), text: await r.text() }; };
  const post = async (p, form) => { const r = await fetch(base + p, { method: "POST", redirect: "manual", body: new URLSearchParams(form).toString(), headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded" }, H) }); return { status: r.status, loc: r.headers.get("location"), text: await r.text() }; };
  const postMp = async (p, fields, files) => { const m = multipart(fields, files); const r = await fetch(base + p, { method: "POST", redirect: "manual", body: m.body, headers: Object.assign({ "Content-Type": m.type }, H) }); return { status: r.status, loc: r.headers.get("location"), text: await r.text() }; };
  const japi = async (method, p, body, noCsrf) => { const r = await fetch(base + p, { method, headers: Object.assign(noCsrf ? {} : { "X-CSRF": se.csrf }, { "Content-Type": "application/json" }, H), body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: JSON.parse(await r.text()) }; };
  return { api, get, post, postMp, japi, close: () => api.close() };
}

test("panel broadcast: photo upload with buttons for a tag, test send, Jalali schedule, start, counts, pause/resume/cancel, JSON; audited", async () => {
  const { app, tg } = makeApp();
  await app.init();
  app.broadcasts.stopTimer();
  app.settings.set("broadcast_rate", 25);
  for (const u of [ADMIN, USER, 3001, 3002]) await app.handleUpdate(msg(u, "/start"));
  app.users.setTags(3001, "vip", { actor: "web:owner" }); app.users.setTags(3002, "vip", { actor: "web:owner" });
  const P = await panel(app);
  try {
    const page = await P.get("/admin/broadcast");
    assert.equal(page.status, 200);
    assert.match(page.text, /enctype="multipart\/form-data"/); assert.match(page.text, /زبان تلگرام کاربر/);
    const csrf = csrfOf(page.text);
    const bad = await P.postMp("/admin/broadcast/new", { csrf, text: "x", buttons: "بی‌نشانی" });
    assert.equal(bad.status, 400); assert.match(bad.text, /متن دکمه \| نشانی/);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3]);
    const r = await P.postMp("/admin/broadcast/new", { csrf, title: "اطلاعیهٔ پاییز", text: "سلام {name}", buttons: "کانال | https://t.me/zf", tag: "vip", kind: "auto", html: "off" }, { file: { name: "poster.png", type: "image/png", data: png } });
    assert.equal(r.status, 303);
    const id = Number(/\/admin\/broadcast\/(\d+)/.exec(r.loc)[1]);
    const b = app.broadcasts.row(id);
    assert.equal(b.kind, "photo"); assert.equal(b.status, "draft"); assert.deepEqual(JSON.parse(b.filter), { tag: "vip" });
    let v = await P.get("/admin/broadcast/" + id);
    assert.equal(v.status, 200);
    assert.match(v.text, /ارسال آزمایشی به ادمین‌ها/); assert.match(v.text, /برچسب «vip»/); assert.match(v.text, /https:\/\/t\.me\/zf/); assert.match(v.text, /سلام \{name\}/);
    assert.doesNotMatch(v.text, /style="/, "no inline styles (CSP)");
    const noTest = await P.post("/admin/broadcast/action", { csrf, id, act: "start" });
    assert.equal(noTest.status, 400); assert.match(noTest.text, /آزمایشی/);
    const t = await P.post("/admin/broadcast/action", { csrf, id, act: "test" });
    assert.equal(t.status, 303);
    const up = tg.of("sendPhoto");
    assert.ok(up.length >= 1 && up[0].params.chat_id === ADMIN && up[0].files && up[0].files.photo, "the test went to the admin with the uploaded photo");
    assert.equal(up[0].params.caption, "سلام U" + ADMIN);
    /* schedule with a Jalali date and time, then back to a draft */
    const at = Math.floor(Date.now() / 1000) + 3 * 86400, date = J.jday(at);
    const sc = await P.post("/admin/broadcast/action", { csrf, id, act: "schedule", date: date.replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]), time: "۰۸:۳۰" });
    assert.equal(sc.status, 303);
    assert.equal(app.broadcasts.row(id).scheduled_at, J.parseAt(date, "08:30"));
    v = await P.get("/admin/broadcast/" + id);
    assert.match(v.text, /زمان‌بندی‌شده/);
    assert.equal((await P.post("/admin/broadcast/action", { csrf, id, act: "schedule", date: "1405/13/40", time: "08:30" })).status, 400);
    await P.post("/admin/broadcast/action", { csrf, id, act: "unschedule" });
    assert.equal(app.broadcasts.row(id).status, "draft");
    /* start: the two vip users */
    const n0 = tg.calls.length;
    assert.equal((await P.post("/admin/broadcast/action", { csrf, id, act: "start" })).status, 303);
    await app.idle();
    const sent = tg.calls.slice(n0).filter((c) => /^send(Photo|Message)$/.test(c.method));
    assert.deepEqual(sent.map((c) => c.params.chat_id).sort(), [3001, 3002]);
    assert.equal((await P.japi("GET", "/api/admin/broadcasts/get?id=" + id)).json.broadcast.counts.sent, 2);
    v = await P.get("/admin/broadcast/" + id);
    assert.match(v.text, /تمام‌شده/);
    /* JSON: create (text), audience, test, start → pause → resume, cancel; CSRF needed */
    assert.equal((await P.japi("POST", "/api/admin/broadcasts", { text: "x" }, true)).status, 403);
    assert.equal((await P.japi("GET", "/api/admin/broadcasts/audience?lang=none")).json.users, 4);
    const j = await P.japi("POST", "/api/admin/broadcasts", { text: "دوم", buttons: "سایت | https://example.com", filter: { seen: "7" } });
    assert.equal(j.status, 200); const id2 = j.json.broadcast.id;
    assert.equal((await P.japi("POST", "/api/admin/broadcasts/action", { id: id2, act: "test" })).json.test.ok, 1);
    app.broadcasts.begin(app.broadcasts.row(id2), { actor: "web:owner" }, "broadcast.start");
    assert.equal((await P.japi("POST", "/api/admin/broadcasts/action", { id: id2, act: "pause" })).json.broadcast.status, "paused");
    assert.equal((await P.japi("POST", "/api/admin/broadcasts/action", { id: id2, act: "cancel" })).json.broadcast.status, "cancelled");
    assert.equal((await P.japi("POST", "/api/admin/broadcasts/action", { id: id2, act: "resume" })).status, 400);
    const list = await P.japi("GET", "/api/admin/broadcasts");
    assert.equal(list.json.broadcasts.length, 2);
    for (const a of ["broadcast.create", "broadcast.test", "broadcast.schedule", "broadcast.unschedule", "broadcast.start", "broadcast.pause", "broadcast.cancel"]) assert.ok(audit(app, a).length >= 1, a);
    const al = await P.get("/admin/audit");
    assert.match(al.text, /شروع پیام همگانی/);
    /* delete a finished one */
    assert.equal((await P.post("/admin/broadcast/action", { csrf, id, act: "delete" })).loc, "/admin/broadcast?m=deleted");
  } finally { await P.close(); }
});

test("panel gates: maintenance and its message, approvals, rules version, channel check, settings; texts editor with variables and preview", async () => {
  const { app, tg } = makeApp();
  await app.init();
  app.broadcasts.stopTimer();
  const P = await panel(app);
  try {
    app.settings.set("approval_mode", true, { actor: "web:owner" });
    await app.handleUpdate(msg(USER, "/start"));
    await app.handleUpdate(msg(3001, "/start"));
    let g = await P.get("/admin/gates");
    assert.equal(g.status, 200);
    assert.match(g.text, /کاربران در انتظار تأیید/); assert.match(g.text, new RegExp("/admin/users/" + USER));
    assert.match(g.text, /class="count"[^>]*>۲</, "the sidebar badge counts the waiting users");
    const csrf = csrfOf(g.text);
    assert.equal((await P.post("/admin/gates/decide", { csrf, id: USER, ok: 1 })).status, 303);
    assert.equal(app.store.user(USER).approval, "approved");
    await P.post("/admin/gates/decide", { csrf, id: 3001, ok: 0 });
    assert.equal(app.store.user(3001).approval, "rejected");
    g = await P.get("/admin/gates");
    assert.match(g.text, /ردشده‌ها/);
    await P.post("/admin/gates/decide", { csrf, id: 3001, ok: 1 });
    assert.equal(app.store.user(3001).approval, "approved", "the panel can turn a decision around");
    /* maintenance */
    await P.post("/admin/gates/maint", { csrf, on: "1" });
    assert.equal(app.settings.get("maintenance"), true);
    await P.post("/admin/gates/maint", { csrf, text: "1", msg: "🛠 تا یک ساعت دیگر" });
    assert.equal(app.texts.raw("gate.maintenance"), "🛠 تا یک ساعت دیگر");
    await app.handleUpdate(msg(USER, "/menu"));
    assert.equal(tg.last("sendMessage").params.text, "🛠 تا یک ساعت دیگر");
    g = await P.get("/admin/gates");
    assert.match(g.text, /حالت تعمیر روشن است/); assert.match(g.text, /data-tx-prev-for="f_msg"/);
    assert.equal((await P.japi("POST", "/api/admin/gates/maintenance", { on: false })).json.maintenance, false);
    /* rules version */
    await P.post("/admin/gates/rules-bump", { csrf });
    assert.equal(app.settings.get("rules_version"), 2);
    /* settings: channels and the reward (validated), then the bot check */
    const sp = await P.get("/admin/settings/gates");
    assert.equal(sp.status, 200); assert.match(sp.text, /کانال‌های عضویت اجباری/);
    const bad = await P.post("/admin/settings/gates", { csrf: csrfOf(sp.text), _sec: "join", join_channels: "-100123456789", join_cache_sec: "600" });
    assert.equal(bad.status, 400); assert.match(bad.text, /لینک دعوت/);
    assert.equal((await P.post("/admin/settings/gates", { csrf: csrfOf(sp.text), _sec: "join", join_channels: "@zf_news خبرها", join_cache_sec: "60" })).status, 303);
    assert.deepEqual(app.settings.get("join_channels"), [{ chat: "@zf_news", url: "https://t.me/zf_news", title: "خبرها" }]);
    await P.post("/admin/settings/gates", { csrf: csrfOf(sp.text), _sec: "ref", ref_reward_toman: "۵۰۰۰", ref_reward_max: "0" });
    assert.equal(app.settings.get("ref_reward_toman"), 5000);
    tg.members[42] = "administrator";
    const chk = await P.post("/admin/gates/check", { csrf });
    assert.match(chk.text, /ربات ادمین است/);
    const j = await P.japi("GET", "/api/admin/gates");
    assert.equal(j.json.channels.length, 1); assert.equal(j.json.rules.version, 2);
    for (const a of ["user.approve", "user.reject"]) assert.ok(audit(app, a).length >= 1, a);
    assert.ok(audit(app, "setting.set").some((x) => x.target === "join_channels"));
    /* texts editor: variable chips (own + global) and a preview box per field */
    const tx = await P.get("/admin/texts?g=gate");
    assert.equal(tx.status, 200);
    assert.match(tx.text, /data-tx-samples="/); assert.match(tx.text, /data-tx-var="\{friend\}"/); assert.match(tx.text, /data-tx-var="\{balance\}"/);
    assert.match(tx.text, /data-tx-prev-for="t_gate_maintenance"/);
    const ui = await P.get("/admin/texts?g=ui");
    assert.match(ui.text, /data-html="1"/, "HTML texts preview their tags");
  } finally { await P.close(); }
});
