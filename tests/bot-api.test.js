// node --test tests/bot-api.test.js — HTTP API v1 (docs/bot-api.md) against a mocked Telegram: auth, CORS, info,
// resumable uploads → signed link, links, translate jobs billed to the key owner, rate limit
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Api } = require("../bot/src/api");
const connect = require("../bot/src/connect");
const links = require("../bot/src/links");
const { makeApp, fakeModel, SECRET, ADMIN } = require("./bot-fixtures");

let app, tg, api, base, key, revokedKey;
before(async () => {
  ({ app, tg } = makeApp({ env: { MAX_UPLOAD_MB: "1", CHUNK_MB: "1", API_RATE_PER_MIN: "1000" }, fetch: fakeModel() }));
  await app.init();
  app.store.touchUser({ id: ADMIN, username: "boss" });
  key = connect.newKey(); revokedKey = connect.newKey();
  app.store.run("INSERT INTO api_keys(hash,label,owner_id,created_at) VALUES(?,?,?,0)", connect.hashKey(key), "test", ADMIN);
  app.store.run("INSERT INTO api_keys(hash,label,owner_id,created_at,revoked) VALUES(?,?,?,0,1)", connect.hashKey(revokedKey), "old", ADMIN);
  api = new Api(app);
  const a = await api.listen(0, "127.0.0.1");
  base = "http://127.0.0.1:" + a.port;
});
after(async () => { await api.close(); await app.idle(); app.store.close(); });

const H = (k, extra) => Object.assign({ Authorization: "Bearer " + (k || key), "Content-Type": "application/json" }, extra || {});
async function j(method, p, body, k, extra) {
  const r = await fetch(base + p, { method, headers: H(k, extra), body: body == null ? undefined : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
}

test("auth: 401 without or with a bad key, 403 revoked, errors carry a Persian message", async () => {
  const r0 = await fetch(base + "/api/v1/info");
  assert.equal(r0.status, 401);
  const b0 = await r0.json();
  assert.equal(b0.ok, false); assert.equal(b0.error, "unauthorized"); assert.match(b0.message, /[\u0600-\u06FF]/);
  assert.equal((await j("GET", "/api/v1/info", null, "zfk_" + "A".repeat(43))).status, 401);
  const r = await j("GET", "/api/v1/info", null, revokedKey);
  assert.equal(r.status, 403); assert.equal(r.body.error, "revoked");
  assert.ok(app.store.get("SELECT last_used FROM api_keys WHERE hash=?", connect.hashKey(key)).last_used == null);
});

test("CORS: the app's origins (Capacitor, localhost, GitHub Pages) get preflight answers; others do not", async () => {
  for (const o of ["capacitor://localhost", "https://localhost", "http://localhost", "https://nexusguide.github.io"]) {
    const r = await fetch(base + "/api/v1/uploads", { method: "OPTIONS", headers: { Origin: o, "Access-Control-Request-Method": "PUT" } });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get("access-control-allow-origin"), o);
    assert.match(r.headers.get("access-control-allow-headers"), /Upload-Offset/);
  }
  const bad = await fetch(base + "/api/v1/info", { method: "OPTIONS", headers: { Origin: "https://evil.example" } });
  assert.equal(bad.headers.get("access-control-allow-origin"), null);
});

test("GET /info", async () => {
  const r = await j("GET", "/api/v1/info");
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true); assert.equal(r.body.version, 1);
  assert.deepEqual(r.body.bot, { id: 42, username: "ZfTestBot" });
  assert.deepEqual(r.body.channels, [{ id: "-1001234567890", title: "ذخیره" }]);
  assert.equal(r.body.default_channel, "-1001234567890");
  assert.equal(r.body.max_upload_mb, 1);
  assert.deepEqual(r.body.features, { upload: true, links: true, translate: false });
});

test("uploads: resumable by offset, 409 on a wrong offset, finish → channel post + signed link", async () => {
  const data = crypto.randomBytes(300000);
  const c = await j("POST", "/api/v1/uploads", { name: "قسمت ۱.mp4", size: data.length, mime: "video/mp4", kind: "video", caption: "S01E01" });
  assert.equal(c.status, 200); assert.ok(c.body.id); assert.equal(c.body.chunk_size, 1024 * 1024);
  const id = c.body.id;
  // a chunk at the wrong offset
  let r = await j("PUT", "/api/v1/uploads/" + id, data.subarray(0, 10), null, { "Upload-Offset": "5", "Content-Type": "application/octet-stream" });
  assert.equal(r.status, 409); assert.equal(r.body.offset, 0);
  r = await j("PUT", "/api/v1/uploads/" + id, data.subarray(0, 100000), null, { "Upload-Offset": "0", "Content-Type": "application/octet-stream" });
  assert.deepEqual(r.body, { ok: true, offset: 100000 });
  r = await j("POST", "/api/v1/uploads/" + id + "/finish", {});
  assert.equal(r.status, 409); assert.equal(r.body.error, "incomplete");
  // the client lost track: GET tells where to go on
  r = await j("GET", "/api/v1/uploads/" + id);
  assert.deepEqual(r.body, { ok: true, offset: 100000, size: data.length });
  r = await j("PUT", "/api/v1/uploads/" + id, data.subarray(100000), null, { "Upload-Offset": "100000", "Content-Type": "application/octet-stream" });
  assert.equal(r.body.offset, data.length);
  r = await j("PUT", "/api/v1/uploads/" + id, Buffer.from("x"), null, { "Upload-Offset": String(data.length), "Content-Type": "application/octet-stream" });
  assert.equal(r.status, 413, "never past the declared size");
  r = await j("POST", "/api/v1/uploads/" + id + "/finish", {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const call = tg.last("sendVideo");
  assert.equal(call.params.chat_id, "-1001234567890"); assert.equal(call.params.caption, "S01E01"); assert.equal(call.params.supports_streaming, true);
  assert.ok(call.files.video.data.equals(data), "the exact bytes reach Telegram");
  assert.equal(call.files.video.name, "قسمت ۱.mp4");
  assert.equal(r.body.chat_id, "-1001234567890");
  assert.match(r.body.link, /^https:\/\/t\.me\/ZfTestBot\?start=/);
  const code = r.body.link.split("start=")[1];
  assert.deepEqual(links.parseCode(SECRET, code), { chatId: "-1001234567890", ids: [r.body.message_id], exp: 0 });
  assert.equal(r.body.post_url, "https://t.me/c/1234567890/" + r.body.message_id);
  // finish again returns the same answer without a second post
  const n = tg.of("sendVideo").length;
  const again = await j("POST", "/api/v1/uploads/" + id + "/finish", {});
  assert.deepEqual(again.body, r.body); assert.equal(tg.of("sendVideo").length, n);
  // the link works in the bot (delivery = copyMessages from the channel)
  await app.handleUpdate({ update_id: 1, message: { message_id: 1, from: { id: 5555 }, chat: { id: 5555, type: "private" }, text: "/start " + code } });
  assert.deepEqual(tg.last("copyMessages").params.message_ids, [r.body.message_id]);
});

test("uploads: 413 over max_upload_mb, a subtitle goes as a document, another key cannot see the upload, a foreign channel is refused", async () => {
  let r = await j("POST", "/api/v1/uploads", { name: "big.mkv", size: 2 * 1024 * 1024, kind: "video" });
  assert.equal(r.status, 413); assert.equal(r.body.error, "too_large");
  r = await j("POST", "/api/v1/uploads", { name: "a.srt", size: 3, kind: "subtitle", channel: "-100999" });
  assert.equal(r.status, 403); assert.equal(r.body.error, "channel_not_allowed");
  r = await j("POST", "/api/v1/uploads", { name: "a.srt", size: 3, kind: "subtitle", channel: "-1001234567890" });
  const id = r.body.id;
  const other = connect.newKey();
  app.store.run("INSERT INTO api_keys(hash,label,owner_id,created_at) VALUES(?,?,?,0)", connect.hashKey(other), "other", ADMIN);
  assert.equal((await j("GET", "/api/v1/uploads/" + id, null, other)).status, 404);
  await j("PUT", "/api/v1/uploads/" + id, Buffer.from("abc"), null, { "Upload-Offset": "0", "Content-Type": "application/octet-stream" });
  r = await j("POST", "/api/v1/uploads/" + id + "/finish", {});
  assert.equal(r.status, 200);
  assert.equal(tg.last("sendDocument").files.document.data.toString(), "abc");
});

test("POST /links: signed link for channel messages, with optional expiry", async () => {
  let r = await j("POST", "/api/v1/links", { chat_id: -1001234567890, message_ids: [5, 6] });
  assert.equal(r.status, 200);
  const code = r.body.link.split("start=")[1];
  assert.deepEqual(links.parseCode(SECRET, code).ids, [5, 6]);
  r = await j("POST", "/api/v1/links", { chat_id: "-1001234567890", message_ids: [5], days: 2 });
  const exp = links.parseCode(SECRET, r.body.link.split("start=")[1]).exp;
  assert.ok(exp > Date.now() / 1000 + 86400 && exp < Date.now() / 1000 + 3 * 86400);
  assert.equal((await j("POST", "/api/v1/links", { chat_id: -1001234567890, message_ids: [] })).status, 400);
  assert.equal((await j("POST", "/api/v1/links", { chat_id: -100777, message_ids: [1] })).status, 403);
});

test("translate: off by default; when on, the job bills the key owner and returns {id, fa} segments", async () => {
  const segs = [{ id: "a", text: "Hello.", start: 1, end: 2 }, { id: "b", text: "Bye.", start: 3, end: 4 }];
  let r = await j("POST", "/api/v1/translate", { segments: segs, src: "en", settings: {} });
  assert.equal(r.status, 403); assert.equal(r.body.error, "translate_disabled");
  app.settings.set("api_translate", true);
  assert.equal((await j("GET", "/api/v1/info")).body.features.translate, true);
  app.store.run("UPDATE users SET credits=3 WHERE id=?", ADMIN);
  r = await j("POST", "/api/v1/translate", { segments: segs, src: "en", settings: {} });
  assert.equal(r.status, 402); assert.equal(r.body.error, "no_credit");
  app.store.run("UPDATE users SET credits=100 WHERE id=?", ADMIN);
  r = await j("POST", "/api/v1/translate", { segments: segs, src: "en", settings: { tone: "colloquial", glossary: "Hello = درود" } });
  assert.equal(r.status, 200); assert.ok(r.body.job);
  await app.idle();
  const s = await j("GET", "/api/v1/jobs/" + r.body.job);
  assert.equal(s.body.status, "done"); assert.equal(s.body.progress, 1);
  assert.deepEqual(s.body.segments.map((x) => x.id), ["a", "b"]);
  assert.ok(s.body.segments.every((x) => /ترجمهٔ خط/.test(x.fa)));
  assert.equal(app.store.user(ADMIN).credits, 100 - s.body.cost);
  const row = app.store.get("SELECT * FROM jobs WHERE id=?", r.body.job);
  assert.ok(row.tokens_in > 0 && row.usd > 0, "cost tracked");
  assert.equal((await j("GET", "/api/v1/jobs/nope")).status, 404);
});

test("rate limit: 429 with Retry-After", async () => {
  const k = connect.newKey();
  app.store.run("INSERT INTO api_keys(hash,label,owner_id,created_at) VALUES(?,?,?,0)", connect.hashKey(k), "rl", ADMIN);
  api.cfg.apiRatePerMin = 3;
  try {
    for (let i = 0; i < 3; i++) assert.equal((await j("GET", "/api/v1/info", null, k)).status, 200);
    const r = await j("GET", "/api/v1/info", null, k);
    assert.equal(r.status, 429); assert.equal(r.body.error, "rate_limited"); assert.ok(Number(r.headers.get("retry-after")) > 0);
  } finally { api.cfg.apiRatePerMin = 1000; }
});

test("panel «اتصال برنامه»: a new key gives a working connection code (and a QR when available), revoke works", async () => {
  await app.handleUpdate({ update_id: 2, callback_query: { id: "q", from: { id: ADMIN }, data: "a:nk", message: { message_id: 1, chat: { id: ADMIN } } } });
  await app.handleUpdate({ update_id: 3, message: { message_id: 9, from: { id: ADMIN }, chat: { id: ADMIN, type: "private" }, text: "گوشی" } });
  const t = tg.of("sendMessage").map((c) => c.params.text).find((x) => /zfb1\./.test(x));
  const code = /(zfb1\.[A-Za-z0-9_-]+)/.exec(t)[1], conn = connect.decodeConn(code);
  assert.equal(conn.u, "https://bot.example.com"); assert.equal(conn.n, "گوشی");
  assert.equal((await j("GET", "/api/v1/info", null, conn.k)).status, 200, "the new key works");
  if (require("../bot/src/qr").available()) {
    const ph = tg.last("sendPhoto");
    assert.ok(ph && ph.files.photo.data.subarray(1, 4).toString() === "PNG");
  }
  const id = app.store.get("SELECT id FROM api_keys WHERE hash=?", connect.hashKey(conn.k)).id;
  await app.handleUpdate({ update_id: 4, callback_query: { id: "q2", from: { id: ADMIN }, data: "a:kr:" + id, message: { message_id: 1, chat: { id: ADMIN } } } });
  assert.equal((await j("GET", "/api/v1/info", null, conn.k)).status, 403);
});

test("translate (phase 4A): a blocked key owner runs nothing; the owner's daily job limit applies", async () => {
  app.settings.set("api_translate", true);
  const k = connect.newKey(), owner = 7007, segs = [{ id: "a", text: "Hi.", start: 1, end: 2 }];
  app.store.touchUser({ id: owner, username: "keyowner" });
  app.store.run("UPDATE users SET credits=1000 WHERE id=?", owner);
  app.store.run("INSERT INTO api_keys(hash,label,owner_id,created_at) VALUES(?,?,?,0)", connect.hashKey(k), "p4", owner);
  app.users.ban(owner, true, "test", { actor: "web:owner" });
  let r = await j("POST", "/api/v1/translate", { segments: segs, src: "en", settings: {} }, k);
  assert.equal(r.status, 403); assert.equal(r.body.error, "banned");
  app.users.ban(owner, false, "", { actor: "web:owner" });
  app.planconf.setUser(owner, { q: { jobs_day: 1 } }, { actor: "web:owner" });
  r = await j("POST", "/api/v1/translate", { segments: segs, src: "en", settings: {} }, k);
  assert.equal(r.status, 200);
  await app.idle();
  r = await j("POST", "/api/v1/translate", { segments: segs, src: "en", settings: {} }, k);
  assert.equal(r.status, 429); assert.equal(r.body.error, "limit");
});
