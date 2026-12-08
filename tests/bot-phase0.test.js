// node --test tests/bot-phase0.test.js — the Phase 0 fixes: STT key rotation starts at the first key, keys that ran out
// come back after key_cooldown_min (and the panel shows each key's state), app API keys bound to a chosen owner, the API
// honouring tone/model/style/context (and the app sending them), payment-support messages and replies stored, and the
// panel's JSON routes (/api/admin/*: session + X-CSRF; CSP connect-src 'self').
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Api } = require("../bot/src/api");
const connect = require("../bot/src/connect");
const { SttEngine } = require("../bot/src/transcribe");
const { ZLLM } = require("../bot/src/shared");
const { makeApp, fakeModel, msg, cb, ADMIN, USER } = require("./bot-fixtures");

const COOKIE = "__Host-zb_s";
async function serve(extra) {
  const ctx = makeApp(extra);
  await ctx.app.init();
  ctx.api = new Api(ctx.app);
  const a = await ctx.api.listen(0, "127.0.0.1");
  ctx.base = "http://127.0.0.1:" + a.port;
  ctx.close = async () => { await ctx.api.close(); await ctx.app.idle(); ctx.app.store.close(); };
  return ctx;
}

test("STT: key rotation starts at the first key and goes round", async () => {
  const used = [];
  const f = async (url, init) => { used.push(init.headers.Authorization); return new Response(JSON.stringify({ text: "hi", segments: [{ start: 0, end: 1, text: "hi" }] }), { status: 200 }); };
  const { app } = makeApp();
  const stt = new SttEngine({ settings: app.settings, engine: app.engine, fetch: f, dataDir: app.cfg.dataDir });
  const o = {};
  for (let i = 0; i < 4; i++) await stt.apiTranscribe({ svc: "groq", model: "whisper-large-v3" }, { base: "https://stt.example/v1", key: "k1,k2,k3" }, Buffer.alloc(10), o);
  assert.deepEqual(used, ["Bearer k1", "Bearer k2", "Bearer k3", "Bearer k1"]);
  app.store.close();
});

test("keys that ran out rest for key_cooldown_min, then are tried again; the panel lists each key's state and last error (masked)", async () => {
  const calls = [];
  const good = fakeModel();
  const f = async (url, init) => {
    const k = /Bearer (\S+)/.exec(init.headers.Authorization)[1]; calls.push(k);
    if (k === "sk-dead-AAAA") return new Response(JSON.stringify({ error: { message: "Insufficient Balance" } }), { status: 402 });
    return good(url, init);
  };
  const ctx = await serve({ fetch: f });
  const { app } = ctx;
  try {
    app.settings.set("providers", { deepseek: { key: "sk-dead-AAAA,sk-live-BBBB" } });
    const cues = [{ start: 1, end: 2, original: "Hello." }];
    const r = await app.engine.translate(cues, {});
    assert.match(r.out[0], /ترجمهٔ خط/);
    assert.deepEqual(calls.slice(0, 2), ["sk-dead-AAAA", "sk-live-BBBB"], "the empty key is skipped for the next one");
    let ks = app.engine.keyStates();
    const dead = ks.find((k) => k.mask === "…AAAA"), live = ks.find((k) => k.mask === "…BBBB");
    assert.equal(dead.state, "cooling"); assert.equal(dead.error.status, 402); assert.match(dead.error.msg, /Insufficient/);
    assert.ok(Math.abs(dead.until - (Date.now() + 60 * 60000)) < 5000, "default cooldown 60 min");
    assert.equal(live.state, "ok");
    assert.ok(!JSON.stringify(ks).includes("sk-dead-AAAA"), "states never carry the key");
    /* while resting it is not tried */
    calls.length = 0; await app.engine.translate(cues, {});
    assert.deepEqual(calls, ["sk-live-BBBB"]);
    /* the panel's keys page shows it (HH:MM on the panel clock), never the key */
    const sess = ctx.api.panel.auth.createSession({ userId: null, tgId: ADMIN });
    const page = await (await fetch(ctx.base + "/admin/keys", { headers: { Cookie: COOKIE + "=" + sess.id } })).text();
    assert.match(page, /وضعیت کلیدها/); assert.match(page, /در استراحت تا/); assert.match(page, /…AAAA/);
    assert.ok(!page.includes("sk-dead-AAAA") && !page.includes("sk-live-BBBB"));
    /* the setting shortens the rest; after it the key is tried again */
    app.settings.set("key_cooldown_min", 5);
    /* the key rested since 6 minutes ago with a 5-minute rest: its cool_until (kept in provider_keys) is past */
    app.store.run("UPDATE provider_keys SET cool_until=? WHERE last4='AAAA'", Date.now() - 60000);
    ks = app.engine.keyStates();
    assert.equal(ks.find((k) => k.mask === "…AAAA").state, "ok");
    calls.length = 0; await app.engine.translate(cues, {});
    assert.equal(calls[0], "sk-dead-AAAA", "revived");
    /* the Telegram setting validates the minutes */
    await app.handleUpdate(cb(ADMIN, "a:e:key_cooldown_min"));
    await app.handleUpdate(msg(ADMIN, "۱۲۰"));
    assert.equal(app.settings.get("key_cooldown_min"), 120);
  } finally { await ctx.close(); }
});

test("panel: a new app API key is bound to the chosen owner (an admin by default) and the API bills that user", async () => {
  const ctx = await serve();
  const { app, base } = ctx;
  try {
    app.store.touchUser({ id: USER, username: "buyer" });
    app.store.touchUser({ id: ADMIN, username: "boss" });
    const sess = ctx.api.panel.auth.createSession({ tgId: ADMIN });
    const H = { Cookie: COOKIE + "=" + sess.id };
    const page = await (await fetch(base + "/admin/apikeys", { headers: H })).text();
    const sel = /<select[^>]*name="owner"[\s\S]*?<\/select>/.exec(page)[0];
    assert.match(sel, new RegExp('<option value="' + ADMIN + '" selected>ادمین'), "an admin is the default");
    assert.match(sel, /@buyer/);
    const post = (form) => fetch(base + "/admin/apikeys/new", { method: "POST", redirect: "manual", headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded", Origin: base }, H), body: new URLSearchParams(Object.assign({ csrf: sess.csrf }, form)).toString() });
    assert.equal((await post({ label: "x", owner: "abc" })).status, 400);
    assert.equal((await post({ label: "x", owner: "999999" })).status, 400, "not an admin or a user of the bot");
    const r = await post({ label: "گوشی خریدار", owner: String(USER) });
    assert.equal(r.status, 200);
    const key = /zfk_[A-Za-z0-9_-]+/.exec(await r.text())[0];
    assert.equal(app.store.get("SELECT owner_id FROM api_keys WHERE hash=?", connect.hashKey(key)).owner_id, USER);
    app.settings.set("api_translate", true);
    app.store.run("UPDATE users SET credits=100 WHERE id IN (?,?)", USER, ADMIN);
    const before = app.store.user(USER).credits, adminBefore = app.store.user(ADMIN).credits;
    const t = await (await fetch(base + "/api/v1/translate", { method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: JSON.stringify({ segments: [{ id: "a", text: "Hi.", start: 1, end: 2 }], settings: {} }) })).json();
    assert.ok(t.ok, JSON.stringify(t)); await app.idle();
    assert.ok(app.store.user(USER).credits < before, "the owner pays"); assert.equal(app.store.user(ADMIN).credits, adminBefore, "not the first admin");
  } finally { await ctx.close(); }
});

test("API translate honours tone, model, style, context and profanity; the app sends them", async () => {
  const model = fakeModel();
  const ctx = await serve({ fetch: model });
  const { app, base } = ctx;
  try {
    app.settings.set("api_translate", true);
    app.store.touchUser({ id: ADMIN }); app.store.run("UPDATE users SET credits=10000 WHERE id=?", ADMIN);
    const key = connect.newKey();
    app.store.run("INSERT INTO api_keys(hash,label,owner_id,created_at) VALUES(?,?,?,0)", connect.hashKey(key), "t", ADMIN);
    const go = async (settings) => {
      model.log.length = 0;
      const r = await (await fetch(base + "/api/v1/translate", { method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: JSON.stringify({ segments: [{ id: "a", text: "Hello.", start: 1, end: 2 }], settings }) })).json();
      assert.ok(r.ok, JSON.stringify(r)); await app.idle();
      return { job: app.store.get("SELECT * FROM jobs WHERE id=?", r.job), req: model.log[0].body };
    };
    /* the provider model name of a catalog entry (what the app sends) picks that entry */
    let { job, req } = await go({ tone: "colloquial", model: "deepseek-v4-pro", style: "free", context: "A documentary about space", profanity: "soften" });
    const sys = req.messages[0].content;
    assert.equal(req.model, "deepseek-v4-pro"); assert.equal(job.model, "deepseek-v4-pro");
    assert.ok(sys.includes(ZLLM.STYLES.free.trim()), "style");
    assert.match(sys, /Context about the video: A documentary about space/);
    assert.ok(sys.includes(ZLLM.TONES.colloquial.p), "tone");
    assert.match(sys, /Profanity: soften/);
    /* a catalog id works too; unknown values fall back to the defaults */
    ({ req } = await go({ model: "pro" })); assert.equal(req.model, "deepseek-v4-pro");
    ({ req } = await go({ model: "gpt-nope", tone: "nope", style: "wild" }));
    assert.equal(req.model, "deepseek-flash"); assert.ok(req.messages[0].content.includes(ZLLM.STYLES.balanced.trim()));
    /* GET /info lists the catalog */
    const info = await (await fetch(base + "/api/v1/info", { headers: { Authorization: "Bearer " + key } })).json();
    assert.deepEqual(info.models.map((m) => m.id), ["eco", "pro"]);
  } finally { await ctx.close(); }
  /* the app's «ترجمه با اعتبار ربات» puts them in settings (index.html › botTranslateAll) */
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const fn = html.slice(html.indexOf("async function botTranslateAll"), html.indexOf("function ofSay"));
  for (const k of ['tone: $("tone").value', 'style: $("qStyle").value', 'context: $("context").value', '$("trModel").value', 'settings.profanity = "soften"']) assert.ok(fn.includes(k), k);
});

test("payment support: the user's message and the admin's replies are stored in support_messages", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  await app.handleUpdate(cb(USER, "u:sup", { message_id: 9, chat: { id: USER } }));
  await app.handleUpdate(msg(USER, "پرداخت کردم ولی اعتبار نیامد"));
  let th = app.store.supportThread(USER);
  assert.equal(th.length, 1); assert.equal(th[0].direction, "in"); assert.equal(th[0].topic, "payment"); assert.match(th[0].text, /اعتبار نیامد/);
  /* the «💬 reply» button, then /reply */
  await app.handleUpdate(cb(ADMIN, "a:rp:" + USER));
  await app.handleUpdate(msg(ADMIN, "بررسی شد، اضافه شد."));
  await app.handleUpdate(msg(ADMIN, "/reply " + USER + " یک پیام دیگر"));
  th = app.store.supportThread(USER);
  assert.deepEqual(th.map((x) => [x.direction, x.admin_id, x.text]), [["in", null, "پرداخت کردم ولی اعتبار نیامد"], ["out", ADMIN, "بررسی شد، اضافه شد."], ["out", ADMIN, "یک پیام دیگر"]]);
  assert.ok(tg.of("sendMessage").some((c) => c.params.chat_id === USER && /یک پیام دیگر/.test(c.params.text)));
  await app.idle(); app.store.close();
});

test("/api/admin/*: needs a panel session and X-CSRF; health gives the version, schema and masked key states; CSP allows connect-src 'self'", async () => {
  const ctx = await serve();
  const { app, base } = ctx;
  try {
    app.settings.set("providers", { deepseek: { key: "sk-secret-health-9999" } });
    const sess = ctx.api.panel.auth.createSession({ tgId: ADMIN });
    const get = (p, h) => fetch(base + p, { headers: h || {} });
    let r = await get("/api/admin/health");
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "unauthorized");
    r = await get("/api/admin/health", { Cookie: COOKIE + "=" + sess.id });
    assert.equal(r.status, 403, "no X-CSRF"); assert.equal((await r.json()).error, "csrf");
    r = await get("/api/admin/health", { Cookie: COOKIE + "=" + sess.id, "X-CSRF": "x" + sess.csrf.slice(1) });
    assert.equal(r.status, 403, "a wrong token");
    const other = ctx.api.panel.auth.createSession({ tgId: ADMIN });
    r = await get("/api/admin/health", { Cookie: COOKIE + "=" + sess.id, "X-CSRF": other.csrf });
    assert.equal(r.status, 403, "another session's token");
    r = await get("/api/admin/health", { Cookie: COOKIE + "=" + sess.id, "X-CSRF": sess.csrf });
    assert.equal(r.status, 200); assert.match(r.headers.get("content-type"), /application\/json/); assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.headers.get("access-control-allow-origin"), null, "no CORS on admin routes");
    const txt = await r.text(), h = JSON.parse(txt);
    assert.equal(h.ok, true); assert.ok(h.version); assert.equal(h.schema, h.schema_latest);
    assert.deepEqual(h.keys.map((k) => [k.provider, k.mask, k.state]), [["deepseek", "…9999", "ok"]]);
    assert.ok(!txt.includes("sk-secret-health"), "never the key");
    r = await get("/api/admin/nope", { Cookie: COOKIE + "=" + sess.id, "X-CSRF": sess.csrf });
    assert.equal(r.status, 404);
    r = await fetch(base + "/api/admin/health", { method: "POST", headers: { Cookie: COOKIE + "=" + sess.id, "X-CSRF": sess.csrf, Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" });
    assert.equal(r.status, 403, "a write from another origin");
    /* the panel page carries the token for its scripts, and its CSP lets them call these routes */
    r = await get("/admin", { Cookie: COOKIE + "=" + sess.id });
    assert.match(r.headers.get("content-security-policy"), /connect-src 'self'/);
    assert.ok((await r.text()).includes('<meta name="zb-csrf" content="' + sess.csrf + '">'));
    /* backups page: the note about the master key; a download has no plaintext key */
    r = await fetch(base + "/admin/backups/new", { method: "POST", redirect: "manual", headers: { Cookie: COOKIE + "=" + sess.id, Origin: base, "Content-Type": "application/x-www-form-urlencoded" }, body: "csrf=" + sess.csrf });
    assert.equal(r.status, 303);
    const page = await (await get("/admin/backups", { Cookie: COOKIE + "=" + sess.id })).text();
    assert.match(page, /همان کلید اصلی/);
    const name = /bot-[\w-]+\.db/.exec(page)[0];
    const buf = Buffer.from(await (await get("/admin/backups/dl/" + name, { Cookie: COOKIE + "=" + sess.id })).arrayBuffer());
    assert.equal(buf.subarray(0, 15).toString(), "SQLite format 3"); assert.ok(!buf.includes("sk-secret-health-9999"));
  } finally { await ctx.close(); }
});
