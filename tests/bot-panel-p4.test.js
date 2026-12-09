// node --test tests/bot-panel-p4.test.js — phase 4A in the web panel (web/pages-p4.js): the users list with filters
// (tag, plan, status, activity, balance), the full user page (Jalali dates, source, plan, wallet, orders, tags, notes,
// block with a reason, limits, direct message with a file), the support inbox (thread, photos, reply with a file,
// statuses), the JSON routes (session + X-CSRF) and the multipart reader; every change audited.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Api } = require("../bot/src/api");
const { parse } = require("../bot/src/web/multipart");
const J = require("../bot/src/jalali");
const V = require("../bot/src/web/views");
const { makeApp, msg, USER } = require("./bot-fixtures");

const audit = (app, action) => app.store.all("SELECT * FROM admin_audit WHERE action=? ORDER BY id", action);
const csrfOf = (html) => (/name="csrf" value="([^"]+)"/.exec(html) || [])[1];

function multipart(fields, files) {
  const b = "----zbtest" + Math.random().toString(16).slice(2), parts = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from("--" + b + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + v + "\r\n"));
  for (const [k, f] of Object.entries(files || {})) parts.push(Buffer.from("--" + b + '\r\nContent-Disposition: form-data; name="' + k + '"; filename="' + f.name + '"\r\nContent-Type: ' + f.type + "\r\n\r\n"), f.data, Buffer.from("\r\n"));
  parts.push(Buffer.from("--" + b + "--\r\n"));
  return { body: Buffer.concat(parts), type: "multipart/form-data; boundary=" + b };
}

test("multipart reader: fields, a file with its name and type, an empty file input left out", () => {
  const m = multipart({ csrf: "c1", text: "سلام\nدنیا" }, { file: { name: "C:\\x\\a.png", type: "image/png", data: Buffer.from([0x89, 0x50, 1, 2, 13, 10]) } });
  const b = /boundary=(.+)$/.exec(m.type)[1];
  const r = parse(m.body, b);
  assert.deepEqual(r.fields, { csrf: "c1", text: "سلام\nدنیا" });
  assert.equal(r.files.file.name, "a.png"); assert.equal(r.files.file.type, "image/png"); assert.deepEqual([...r.files.file.buffer], [0x89, 0x50, 1, 2, 13, 10]);
  const e = multipart({ a: "1" }, { file: { name: "", type: "application/octet-stream", data: Buffer.alloc(0) } });
  assert.deepEqual(parse(e.body, /boundary=(.+)$/.exec(e.type)[1]).files, {});
});

test("panel: users list filters, the full user page, tags, notes, block with a reason, direct message with a photo, tickets, JSON routes; all audited", async () => {
  const { app, tg } = makeApp();
  await app.init();
  const api = new Api(app), a = await api.listen(0, "127.0.0.1"), base = "http://127.0.0.1:" + a.port;
  const auth = api.panel.auth;
  auth.completeSetup(auth.newSetupToken(), "owner", "a long pass phrase");
  const se = auth.createSession({ userId: 1 }), H = { Cookie: "__Host-zb_s=" + se.id, Origin: base };
  const get = async (p) => { const r = await fetch(base + p, { headers: H, redirect: "manual" }); return { status: r.status, loc: r.headers.get("location"), text: await r.text() }; };
  const post = async (p, form) => { const r = await fetch(base + p, { method: "POST", redirect: "manual", body: new URLSearchParams(form).toString(), headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded" }, H) }); return { status: r.status, loc: r.headers.get("location"), text: await r.text() }; };
  const postMp = async (p, fields, files) => { const m = multipart(fields, files); const r = await fetch(base + p, { method: "POST", redirect: "manual", body: m.body, headers: Object.assign({ "Content-Type": m.type }, H) }); return { status: r.status, loc: r.headers.get("location"), text: await r.text() }; };
  const japi = async (method, p, body, noCsrf) => { const r = await fetch(base + p, { method, headers: Object.assign(noCsrf ? {} : { "X-CSRF": se.csrf }, { "Content-Type": "application/json" }, H), body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: JSON.parse(await r.text()) }; };
  try {
    await app.handleUpdate(msg(USER, "/start ads_x"));
    await app.handleUpdate(msg(3001, "/start"));
    app.store.run("UPDATE users SET credits=900, wallet=250000 WHERE id=?", 3001);
    app.settings.plans.save({ id: "gold", title: "طلایی", price: 100000, days: 30 }, { actor: "web:owner" }, true);
    app.settings.plans.grant(USER, "gold", { idem: "t1", source: "admin", who: { actor: "web:owner" } });
    /* the user's page */
    let r = await get("/admin/users/" + USER);
    assert.equal(r.status, 200);
    const csrf = csrfOf(r.text);
    for (const re of [/شناسهٔ تلگرام/, /start:ads_x|ads_x/, /پلن: طلایی/, /کیف پول/, /برچسب‌ها/, /یادداشت‌های خصوصی/, /پیام مستقیم به کاربر/, /تیکت‌های پشتیبانی/, /سفارش‌ها و رسیدها/, /enctype="multipart\/form-data"/, /name="c_q_jobs_day"/, /name="c_q_price_pct"/])
      assert.match(r.text, re);
    assert.ok(r.text.includes(V.fa(J.jday(app.store.user(USER).created_at))), "the join date in Jalali");
    /* tags, notes */
    r = await post("/admin/users/tags", { csrf, id: String(USER), tags: "VIP، خرید زیاد" });
    assert.equal(r.status, 303);
    assert.deepEqual(app.users.tags(USER).sort(), ["VIP", "خرید زیاد"].sort());
    r = await post("/admin/users/tags", { csrf, id: String(USER), tags: "x".repeat(50) });
    assert.equal(r.status, 400); assert.match(r.text, /بلند/);
    r = await post("/admin/users/note", { csrf, id: String(USER), text: "مشتری قدیمی" });
    assert.equal(r.status, 303);
    const note = app.users.notes(USER)[0];
    r = await get("/admin/users/" + USER);
    assert.match(r.text, /مشتری قدیمی/);
    r = await post("/admin/users/note-delete", { csrf, id: String(USER), note: String(note.id) });
    assert.equal(r.status, 303); assert.equal(app.users.notes(USER).length, 0);
    /* filters: tag, plan, status, balance, activity */
    r = await get("/admin/users?tag=VIP");
    assert.match(r.text, /u2000/); assert.ok(!r.text.includes("u3001"));
    r = await get("/admin/users?plan=gold");
    assert.match(r.text, /u2000/); assert.ok(!r.text.includes("u3001"));
    r = await get("/admin/users?plan=none");
    assert.match(r.text, /u3001/);
    r = await get("/admin/users?wmin=100000");
    assert.match(r.text, /u3001/); assert.ok(!r.text.includes(">U2000<"));
    r = await get("/admin/users?idle=30");
    assert.match(r.text, /کاربری با این مشخصات پیدا نشد/);
    /* block with a reason, then unblock */
    r = await post("/admin/users/ban", { csrf, id: String(USER), on: "1", reason: "" });
    assert.equal(r.status, 400); assert.match(r.text, /دلیل/);
    r = await post("/admin/users/ban", { csrf, id: String(USER), on: "1", reason: "تقلب در رسید" });
    assert.equal(r.status, 303); assert.equal(app.store.user(USER).ban_reason, "تقلب در رسید");
    r = await get("/admin/users/" + USER);
    assert.match(r.text, /دلیل مسدودی: تقلب در رسید/);
    r = await get("/admin/users?status=banned");
    assert.match(r.text, /u2000/); assert.ok(!r.text.includes("u3001"));
    r = await post("/admin/users/ban", { csrf, id: String(USER), on: "0" });
    assert.equal(app.store.user(USER).banned, 0);
    assert.equal(audit(app, "user.ban")[0].actor, "web:owner"); assert.equal(audit(app, "user.unban").length, 1);
    /* direct message: text, then a photo upload */
    r = await postMp("/admin/users/message", { csrf, id: String(USER), text: "سلام از پشتیبانی" });
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin/users/" + USER + "?m=sent#user-msg");
    assert.equal(tg.of("sendMessage").filter((x) => x.params.chat_id === USER).pop().params.text, app.t("dm.text", { text: "سلام از پشتیبانی" }));
    r = await postMp("/admin/users/message", { csrf, id: String(USER), text: "رسید شما", file_id: "", kind: "photo" }, { file: { name: "r.jpg", type: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 1, 2]) } });
    assert.equal(r.status, 303);
    const up = tg.last("sendPhoto");
    assert.equal(up.params.chat_id, USER); assert.equal(up.files.photo.name, "r.jpg"); assert.deepEqual([...up.files.photo.data], [0xff, 0xd8, 0xff, 1, 2]); assert.match(up.params.caption, /رسید شما/);
    r = await postMp("/admin/users/message", { csrf, id: String(USER), text: "" });
    assert.equal(r.status, 400);
    r = await postMp("/admin/users/message", { id: String(USER), text: "no csrf" });
    assert.equal(r.status, 403, "a multipart form needs the CSRF token too");
    assert.equal(audit(app, "user.message").length, 2);
    r = await get("/admin/users/" + USER);
    assert.match(r.text, /سلام از پشتیبانی/);
    /* tickets: the user writes with a photo, the admin answers from the panel with a file, then closes it */
    await app.handleUpdate(msg(USER, "/support"));
    await app.handleUpdate(msg(USER, undefined, { photo: [{ file_id: "PH_SMALL_00000" }, { file_id: "PH_BIG_0000000" }], caption: "صفحهٔ خطا" }));
    const tk = app.tickets.openOf(USER);
    tg.files.PH_BIG_0000000 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]);
    r = await get("/admin/tickets");
    assert.match(r.text, /صفحهٔ خطا/); assert.match(r.text, new RegExp('href="/admin/tickets/' + tk.id + '"'));
    r = await get("/admin/");
    assert.match(r.text, /تیکت در انتظار پاسخ/, "the sidebar counts open tickets");
    r = await get("/admin/tickets/" + tk.id);
    assert.equal(r.status, 200); assert.match(r.text, /صفحهٔ خطا/);
    const mid = app.tickets.messages(tk.id)[0].id;
    assert.match(r.text, new RegExp('src="/admin/tickets/file/' + mid + '"'));
    const img = await fetch(base + "/admin/tickets/file/" + mid, { headers: H });
    assert.equal(img.status, 200); assert.equal(img.headers.get("content-type"), "image/png");
    r = await postMp("/admin/tickets/reply", { csrf, id: String(tk.id), text: "این راهنما را ببینید" }, { file: { name: "guide.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.4") } });
    assert.equal(r.status, 303);
    assert.equal(app.tickets.get(tk.id).status, "answered");
    const sd = tg.last("sendDocument");
    assert.equal(sd.params.chat_id, USER); assert.equal(sd.files.document.name, "guide.pdf"); assert.match(sd.params.caption, /این راهنما را ببینید/);
    const out = app.tickets.messages(tk.id).pop();
    assert.equal(out.direction, "out"); assert.match(out.file_id, /^F\d+$/, "the file_id Telegram gave back is kept"); assert.equal(out.file_kind, "document");
    r = await post("/admin/tickets/status", { csrf, id: String(tk.id), status: "closed" });
    assert.equal(r.status, 303); assert.equal(app.tickets.get(tk.id).status, "closed");
    assert.equal(tg.of("sendMessage").filter((x) => x.params.chat_id === USER).pop().params.text, app.t("sup.closed", { id: tk.id }));
    r = await post("/admin/tickets/status", { csrf, id: String(tk.id), status: "weird" });
    assert.equal(r.status, 400);
    r = await get("/admin/tickets?status=closed");
    assert.match(r.text, /صفحهٔ خطا/);
    assert.equal(audit(app, "ticket.reply")[0].actor, "web:owner"); assert.equal(audit(app, "ticket.status").length, 1);
    r = await get("/admin/audit");
    assert.match(r.text, /پاسخ تیکت/); assert.match(r.text, /مسدود کردن کاربر/);
    /* JSON */
    let j = await japi("GET", "/api/admin/users?tag=vip", null, true);
    assert.equal(j.status, 403, "X-CSRF needed");
    j = await japi("GET", "/api/admin/users?tag=vip");
    assert.equal(j.status, 200); assert.deepEqual(j.json.users.map((x) => x.id), [USER]);
    j = await japi("GET", "/api/admin/users/profile?id=" + USER);
    assert.equal(j.json.user.source, "start:ads_x"); assert.equal(j.json.user.plan.id, "gold"); assert.ok(j.json.user.tickets.length && j.json.user.messages.length); assert.deepEqual(j.json.user.limits, { jobsDay: 0, concurrent: 0, mediaMb: 0, pricePct: 100 });
    j = await japi("POST", "/api/admin/users/ban", { id: 3001, on: true, reason: "api" });
    assert.equal(j.json.banned, true);
    j = await japi("POST", "/api/admin/users/ban", { id: 3001, on: true });
    assert.equal(j.status, 400); assert.equal(j.json.error, "invalid");
    j = await japi("POST", "/api/admin/users/tags", { id: 3001, tags: ["a", "b"] });
    assert.deepEqual(j.json.tags, ["a", "b"]);
    j = await japi("POST", "/api/admin/users/note", { id: 3001, text: "api note" });
    assert.ok(j.json.note > 0);
    j = await japi("POST", "/api/admin/users/message", { id: 3001, text: "api msg" });
    assert.equal(j.json.message.status, "sent");
    await app.handleUpdate(msg(3001, "/support سلام"));
    j = await japi("GET", "/api/admin/tickets?status=open");
    assert.equal(j.json.counts.open, 1);
    const t2 = j.json.tickets[0].id;
    j = await japi("POST", "/api/admin/tickets/reply", { id: t2, text: "پاسخ api" });
    assert.equal(j.json.message.direction, "out");
    j = await japi("GET", "/api/admin/tickets/get?id=" + t2);
    assert.equal(j.json.ticket.status, "answered"); assert.equal(j.json.messages.length, 2);
    j = await japi("POST", "/api/admin/tickets/status", { id: t2, status: "closed" });
    assert.equal(j.json.ticket.status, "closed");
    /* the settings section */
    r = await get("/admin/settings/other");
    assert.match(r.text, /name="user_jobs_day"/); assert.match(r.text, /name="ban_support"/);
  } finally { await api.close(); await app.idle(); app.store.close(); }
});
