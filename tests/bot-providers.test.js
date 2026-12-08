// node --test tests/bot-providers.test.js — phase 1 (migration 4 itself is in tests/bot-migrate.test.js): provider and
// key CRUD with audit entries (secrets masked, secret headers encrypted), rotation strategies (fill, rr, weighted), daily caps and model limits, cooldown after 429/quota and
// auto-disable on an invalid key (401, 403 with "invalid key" but not a region refusal), the engine and speech to text
// on the key pool, cross-provider fallback for translation, and catalog visibility (bot menus, /v1/info).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const { Store } = require("../bot/src/db");
const { Settings } = require("../bot/src/config");
const { keyVerdict, parseHeaders, dayOf } = require("../bot/src/pool");
const { mask: auditMask } = require("../bot/src/audit");
const { SttEngine } = require("../bot/src/transcribe");
const { makeApp, fakeModel, msg, cb, ADMIN, USER } = require("./bot-fixtures");

const ENV = { ZBOT_MASTER_KEY: crypto.randomBytes(32).toString("base64") };
const quiet = () => {};
const who = { actor: "web:owner", ip: "203.0.113.9" };
function mem(seeds) { const s = new Store(":memory:", { env: ENV, log: quiet }); return { s, st: new Settings(s, { seedKeys: seeds || {} }) }; }
const ok = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { "content-type": "application/json" } });
const err = (status, message) => new Response(JSON.stringify({ error: { message } }), { status });
const chatOk = (text, usage) => ok({ choices: [{ message: { content: text }, finish_reason: "stop" }], usage: usage || { prompt_tokens: 10, completion_tokens: 5 } });

test("providers and keys: CRUD with an audit entry for each change, secrets masked, secret headers encrypted", () => {
  const { s, st } = mem(), pool = st.pool;
  const p = pool.saveProvider({ id: "myproxy", name: "پراکسی", type: "openai", base: "https://proxy.example.com/v1/", headers: "X-Org: team1\nX-Api-Key: abcdefghijklmnop1234567890", timeout: 30, strategy: "rr" }, who);
  assert.equal(p.base, "https://proxy.example.com/v1");
  const stored = JSON.parse(s.get("SELECT headers FROM providers WHERE id='myproxy'").headers);
  assert.equal(stored["X-Org"], "team1"); assert.match(stored["X-Api-Key"], /^enc:v1:/, "a secret-looking header is encrypted");
  assert.equal(pool.profile("myproxy").headers["X-Api-Key"], "abcdefghijklmnop1234567890", "decrypted at use");
  assert.equal(pool.profile("myproxy").timeoutMs, 30000);
  assert.deepEqual(p.headers.map((h) => [h.name, h.shown]), [["X-Org", "team1"], ["X-Api-Key", "…7890"]]);
  /* a header shown as …last4 posted back keeps the stored value */
  pool.saveProvider({ id: "myproxy", headers: "X-Org: team2\nX-Api-Key: …7890" }, who);
  assert.equal(pool.profile("myproxy").headers["X-Api-Key"], "abcdefghijklmnop1234567890");
  assert.throws(() => pool.saveProvider({ id: "Bad Id", name: "x", base: "https://a" }, who), /شناسهٔ سرویس/);
  assert.throws(() => pool.saveProvider({ id: "nobase", name: "x" }, who), /آدرس پایه/);
  assert.throws(() => pool.saveProvider({ id: "x2", name: "x", base: "ftp://a" }, who), /http/);
  assert.throws(() => pool.saveProvider({ id: "x3", name: "x", base: "https://a", headers: "Authorization: x" }, who), /خود ربات/);
  assert.throws(() => pool.deleteProvider("openai", who), /داخلی/);
  const k1 = pool.addKey("myproxy", "sk-proxy-key-0001", { label: "اول", dailyReqCap: 10, models: "gpt-4o-mini, gpt-4.1" }, who);
  assert.throws(() => pool.addKey("myproxy", "sk-proxy-key-0001", {}, who), /از قبل/);
  assert.throws(() => pool.addKey("myproxy", "has space", {}, who), /فاصله/);
  const v = pool.keyView(pool.keyRow(k1));
  assert.equal(v.mask, "…0001"); assert.deepEqual(v.models, ["gpt-4o-mini", "gpt-4.1"]); assert.equal(v.dailyReqCap, 10);
  pool.updateKey(k1, { label: "اصلی", weight: 3, priority: 5, secret: "sk-proxy-key-0009" }, who);
  assert.equal(pool.keyView(pool.keyRow(k1)).mask, "…0009");
  assert.throws(() => pool.updateKey(k1, { priority: "-3" }, who), /اولویت/);
  pool.deleteKey(k1, who);
  assert.equal(pool.keys("myproxy").length, 0);
  st.catalog.save({ id: "px", title: "پراکسی", provider: "myproxy", model: "m" }, who);
  assert.throws(() => pool.deleteProvider("myproxy", who), /کاتالوگ/);
  st.catalog.delete("px", who);
  pool.deleteProvider("myproxy", who);
  const log = s.all("SELECT * FROM admin_audit ORDER BY id");
  assert.deepEqual(log.map((r) => r.action), ["provider.add", "provider.update", "key.add", "key.update", "key.delete", "catalog.add", "catalog.delete", "provider.delete"]);
  assert.ok(log.every((r) => r.actor === "web:owner" && r.ip === "203.0.113.9"));
  const all = JSON.stringify(log);
  for (const secret of ["sk-proxy-key-0001", "sk-proxy-key-0009", "abcdefghijklmnop1234567890"]) assert.ok(!all.includes(secret), "never a secret in the audit log: " + secret);
  assert.match(log[2].after, /…0001/);
  assert.equal(JSON.parse(log[3].before).label, "اول"); assert.equal(JSON.parse(log[3].after).label, "اصلی");
  /* settings changes are audited too (with who); masking by name and by shape */
  st.set("min_cost", 9, { actor: "tg:1000" });
  const last = s.get("SELECT * FROM admin_audit ORDER BY id DESC LIMIT 1");
  assert.deepEqual([last.actor, last.action, last.target, last.after], ["tg:1000", "setting.set", "min_cost", "9"]);
  assert.deepEqual(auditMask({ token: "123:ABC", nested: { api_key: "zzzzzzzz1234" }, plain: "hello", k: "sk-abcdefghijklmnop" }), { token: "…BC", nested: { api_key: "…1234" }, plain: "hello", k: "…mnop" });
  assert.deepEqual(parseHeaders("A: 1\n\nB-c: two words"), { A: "1", "B-c": "two words" });
  s.close();
});

test("rotation: fill-first, round-robin, weighted; caps per day; keys limited to some models", () => {
  const { s, st } = mem(), pool = st.pool;
  const a = pool.addKey("openai", "sk-a-000000000001", { priority: 1, weight: 1 }), b = pool.addKey("openai", "sk-b-000000000002", { priority: 2, weight: 3 }), c = pool.addKey("openai", "sk-c-000000000003", { priority: 3, weight: 0 });
  const first = () => pool.usable("openai", "gpt-4o-mini")[0].id;
  assert.deepEqual([first(), first(), first()], [a, a, a], "fill: always the first by priority");
  pool.saveProvider({ id: "openai", strategy: "rr" });
  assert.deepEqual([first(), first(), first(), first()], [a, b, c, a], "rr: the next one each time");
  assert.deepEqual(pool.usable("openai", "x").map((k) => k.id).length, 3, "the rest follow in order");
  pool.saveProvider({ id: "openai", strategy: "weighted" });
  const seq = [0.1, 0.3, 0.9, 0.99];
  pool.random = () => seq.shift();
  assert.deepEqual([first(), first(), first(), first()], [a, b, b, b], "weighted: 1:3:0 → a 25%, b 75%, c never first");
  pool.saveProvider({ id: "openai", strategy: "fill" });
  /* a daily request cap and a token cap */
  pool.updateKey(a, { dailyReqCap: 2 });
  pool.note(a, { ok: true, model: "gpt-4o-mini", usage: { in: 10, out: 5 } });
  assert.equal(first(), a);
  pool.note(a, { ok: false, status: 500, text: "boom", model: "gpt-4o-mini" });
  assert.equal(pool.keyView(pool.keyRow(a)).capped, "req"); assert.equal(first(), b, "a is at its cap: b");
  pool.updateKey(b, { dailyTokCap: 100 });
  pool.note(b, { ok: true, model: "gpt-4o-mini", usage: { in: 80, out: 30 } });
  assert.equal(first(), c, "b used 110 of 100 tokens");
  assert.deepEqual(pool.keyView(pool.keyRow(b)).today, { req: 1, err: 0, tokIn: 80, tokOut: 30, usd: pool.keyView(pool.keyRow(b)).today.usd });
  /* a key limited to some models */
  pool.updateKey(c, { models: "whisper-1" });
  assert.deepEqual(pool.usable("openai", "gpt-4o-mini").map((k) => k.id), [], "no key for that model today");
  assert.deepEqual(pool.usable("openai", "whisper-1").map((k) => k.id), [c]);
  /* the day key follows the panel clock */
  assert.match(dayOf(), /^\d{4}-\d\d-\d\d$/);
  assert.equal(s.get("SELECT day FROM key_usage LIMIT 1").day, dayOf());
  s.close();
});

test("key verdicts: 429 and quota → cooling for key_cooldown_min; 401 → disabled with a Persian reason; 403 region → untouched; cooling ends", async () => {
  assert.equal(keyVerdict(401, "x").state, "disabled"); assert.match(keyVerdict(401, "x").reason, /نامعتبر/);
  assert.equal(keyVerdict(403, '{"error":{"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}').state, "disabled");
  assert.equal(keyVerdict(403, "User location is not supported for the API use."), null, "a region block is not the key's fault");
  assert.equal(keyVerdict(403, "API key invalid; country not supported"), null);
  assert.equal(keyVerdict(402, "Insufficient Balance").state, "cooling");
  assert.equal(keyVerdict(429, "Rate limit reached").state, "cooling");
  assert.equal(keyVerdict(503, "The model is overloaded"), null, "a busy model is not the key's fault");
  assert.equal(keyVerdict(500, "oops"), null);
  const { s, st } = mem(), pool = st.pool;
  let now = 1_800_000_000_000; pool.now = () => now;
  st.set("key_cooldown_min", 10);
  const a = pool.addKey("groq", "gsk-aaaa-1111", {}), b = pool.addKey("groq", "gsk-bbbb-2222", {}), c = pool.addKey("groq", "gsk-cccc-3333", {});
  const answers = { "gsk-aaaa-1111": () => err(429, "Rate limit reached for requests"), "gsk-bbbb-2222": () => err(401, "Invalid API Key"), "gsk-cccc-3333": () => ok({ data: [] }) };
  const F = pool.fetchFor("groq", async (url, init) => answers[init.headers.Authorization.slice(7)]());
  pool.usable("groq", ""); // decrypt (the pool learns which plaintext is which key)
  for (const k of ["gsk-aaaa-1111", "gsk-bbbb-2222", "gsk-cccc-3333"]) await F("https://api.groq.com/openai/v1/models", { headers: { Authorization: "Bearer " + k } });
  const v = (id) => pool.keyView(pool.keyRow(id));
  assert.equal(v(a).state, "cooling"); assert.equal(v(a).until, now + 10 * 60000); assert.match(v(a).reason, /۴۲۹/);
  assert.equal(v(b).state, "disabled"); assert.match(v(b).reason, /کلید نامعتبر است/); assert.equal(v(b).error.status, 401);
  assert.equal(v(c).state, "ok"); assert.ok(v(c).okAt);
  assert.ok(s.get("SELECT 1 FROM admin_audit WHERE action='key.auto_disable' AND target=?", "groq#" + b), "the automatic disable is audited");
  assert.deepEqual(pool.usable("groq", "").map((k) => k.id), [c, a], "ready keys first, the resting one last, the disabled one never");
  now += 11 * 60000;
  assert.equal(v(a).state, "ok", "cooling is over");
  assert.deepEqual(pool.usable("groq", "").map((k) => k.id), [a, c]);
  /* enabling a disabled key (or reset) clears the error state */
  pool.updateKey(b, { enabled: true });
  assert.equal(v(b).state, "ok");
  pool.note(b, { ok: false, status: 401, text: "bad" }); pool.resetKey(b, who);
  assert.equal(v(b).state, "ok");
  /* the provider timeout: a hanging answer is cut and noted */
  pool.saveProvider({ id: "groq", timeout: 1 });
  const slow = pool.fetchFor("groq", (url, init) => new Promise((res, rej) => init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))));
  await assert.rejects(slow("https://api.groq.com/openai/v1/models", { headers: { Authorization: "Bearer gsk-cccc-3333" } }), /ETIMEDOUT/);
  assert.match(v(c).error.msg, /ETIMEDOUT/);
  /* never the key in a stored error */
  const F2 = pool.fetchFor("groq", async () => err(400, "bad key gsk-cccc-3333 here"));
  await F2("https://x/models", { headers: { Authorization: "Bearer gsk-cccc-3333" } });
  assert.ok(!v(c).error.msg.includes("gsk-cccc-3333"));
  s.close();
});

test("engine: an invalid key is disabled and the next one serves the same job; usage lands on the key that answered", async () => {
  const calls = [], good = fakeModel();
  const f = async (url, init) => {
    const k = init.headers.Authorization.slice(7); calls.push(k);
    if (k === "sk-bad-AAAA") return err(401, "Incorrect API key provided");
    return good(url, init);
  };
  const { app } = makeApp({ fetch: f });
  app.settings.set("providers", { deepseek: { key: "sk-bad-AAAA,sk-good-BBBB" } });
  const r = await app.engine.translate([{ start: 1, end: 2, original: "Hello." }], {});
  assert.match(r.out[0], /ترجمهٔ خط/);
  assert.deepEqual(calls, ["sk-bad-AAAA", "sk-good-BBBB"]);
  const ks = app.engine.keyStates();
  assert.equal(ks.find((k) => k.mask === "…AAAA").state, "disabled");
  const g = ks.find((k) => k.mask === "…BBBB");
  assert.equal(g.today.req, 1); assert.equal(g.today.tokIn, 1000); assert.equal(g.today.tokOut, 400); assert.ok(g.today.usd > 0);
  calls.length = 0; await app.engine.translate([{ start: 1, end: 2, original: "Hi." }], {});
  assert.deepEqual(calls, ["sk-good-BBBB"], "the disabled key is not tried again");
  app.store.close();
});

test("engine: translation falls back across providers (catalog fallbacks) and remembers a lasting failure within the job", async () => {
  const calls = [], good = fakeModel();
  const f = async (url, init) => {
    const body = JSON.parse(init.body); calls.push(new URL(url).host + "|" + body.model);
    if (/deepseek/.test(url)) return err(402, "Insufficient Balance");
    return good(url, init);
  };
  const { app } = makeApp({ fetch: f });
  app.settings.set("providers", { deepseek: { key: "sk-ds-1" }, groq: { key: "gsk-1" } });
  app.settings.catalog.save({ id: "eco", fallbacks: "groq | llama-3.3-70b-versatile" }, who);
  const cues = Array.from({ length: 45 }, (_, i) => ({ start: i, end: i + 0.9, original: "Line " + i + "." }));
  const r = await app.engine.translate(cues, { model: "eco" });
  assert.equal(r.translated, 45);
  assert.equal(r.provider, "groq"); assert.equal(r.model, "llama-3.3-70b-versatile");
  assert.equal(calls.filter((c) => /deepseek/.test(c)).length, 1, "the empty provider is tried once, then skipped for the rest of the job");
  assert.ok(calls.filter((c) => /groq/.test(c)).length >= 2, "both batches went to the fallback");
  /* a primary without any usable key goes straight to the fallback; no target at all → a clear error */
  calls.length = 0;
  app.settings.set("providers", { groq: { key: "gsk-1" } });
  assert.ok(app.engine.ready("eco"));
  await app.engine.translate([{ start: 1, end: 2, original: "Hi." }], { model: "eco" });
  assert.deepEqual(calls.map((c) => c.split("|")[0]), ["api.groq.com"]);
  app.settings.set("providers", {});
  assert.equal(app.engine.ready("eco"), false);
  await assert.rejects(app.engine.translate([{ start: 1, end: 2, original: "Hi." }], { model: "eco" }), /راه‌اندازی نشده/);
  /* a switched-off provider is skipped like one without keys */
  app.settings.set("providers", { deepseek: { key: "sk-ds-2" }, groq: { key: "gsk-1" } });
  app.settings.pool.saveProvider({ id: "deepseek", enabled: false }, who);
  calls.length = 0;
  await app.engine.translate([{ start: 1, end: 2, original: "Hi." }], { model: "eco" });
  assert.deepEqual(calls.map((c) => c.split("|")[0]), ["api.groq.com"]);
  app.store.close();
});

test("speech to text on the pool: any provider in the chain, extra headers, a keyless custom server, a refused key → the next key", async () => {
  const seen = [];
  const f = async (url, init) => {
    const k = (init.headers.Authorization || "").slice(7); seen.push(new URL(url).host + "|" + k + "|" + (init.headers["X-Org"] || ""));
    if (k === "gsk-bad-0000") return err(401, "Invalid API Key");
    return ok({ text: "hi", segments: [{ start: 0, end: 1, text: "hi" }] });
  };
  const { app } = makeApp({ fetch: f });
  const pool = app.settings.pool;
  pool.saveProvider({ id: "mywhisper", name: "ویسپر خودم", base: "http://whisper.lan:8000/v1", headers: "X-Org: home" }, who);
  app.settings.set("stt_chain", [{ svc: "mywhisper", model: "large-v3" }, { svc: "groq", model: "whisper-large-v3" }]);
  const stt = new SttEngine({ settings: app.settings, engine: app.engine, fetch: f, dataDir: app.cfg.dataDir });
  assert.deepEqual(stt.chain().map((e) => [e.svc, e.ok, e.why]), [["mywhisper", true, ""], ["groq", false, "کلید ندارد"]]);
  await stt.apiChunk({ svc: "mywhisper", model: "large-v3" }, Buffer.alloc(10), {});
  assert.deepEqual(seen, ["whisper.lan:8000||home"], "keyless, with the provider's header");
  app.settings.set("providers", { deepseek: { key: "sk-test" }, groq: { key: "gsk-bad-0000,gsk-good-1111" } });
  seen.length = 0;
  await stt.apiChunk({ svc: "groq", model: "whisper-large-v3" }, Buffer.alloc(10), {});
  assert.deepEqual(seen.map((x) => x.split("|")[1]), ["gsk-bad-0000", "gsk-good-1111"]);
  assert.equal(app.engine.keyStates().find((k) => k.mask === "…0000").state, "disabled");
  /* the Telegram parser accepts a provider of the pool in the chain */
  await app.handleUpdate(msg(ADMIN, "/start"));
  await app.handleUpdate(cb(ADMIN, "a:e:stt_chain"));
  await app.handleUpdate(msg(ADMIN, "mywhisper | large-v3\ngroq | whisper-large-v3"));
  assert.deepEqual(app.settings.get("stt_chain"), [{ svc: "mywhisper", model: "large-v3" }, { svc: "groq", model: "whisper-large-v3" }]);
  await app.handleUpdate(cb(ADMIN, "a:e:stt_chain"));
  await app.handleUpdate(msg(ADMIN, "nowhere | x"));
  assert.match(app.tg.last("sendMessage").params.text, /سرویس یکی از/);
  app.store.close();
});

test("catalog: visibility (all / some users; admins see all), disabled entries hidden, bot menus and /v1/info read it; the old models text with a cross-provider fallback", async () => {
  const { app, tg } = makeApp();
  const cat = app.settings.catalog;
  cat.save({ id: "vip", title: "ویژه", role: "translate", provider: "deepseek", model: "deepseek-v4-pro", mult: 3, visibility: "users", users: String(USER), description: "فقط برای شما" }, who);
  cat.save({ id: "off", title: "خاموش", role: "translate", provider: "deepseek", model: "x", enabled: false }, who);
  cat.save({ id: "plan", title: "پلنی", role: "translate", provider: "deepseek", model: "y", visibility: "plans", plans: "gold" }, who);
  assert.deepEqual(app.engine.models(USER).map((m) => m.id), ["eco", "pro", "vip"]);
  assert.deepEqual(app.engine.models(3333).map((m) => m.id), ["eco", "pro"], "another user: no vip, no plan-only, no disabled");
  assert.deepEqual(app.engine.models(ADMIN).map((m) => m.id), ["eco", "pro", "vip", "plan"], "admins see every enabled entry");
  assert.equal(app.engine.model("vip", 3333).id, "eco", "a hidden id → the default");
  assert.throws(() => cat.save({ id: "bad", provider: "nowhere", model: "m" }, who), /تعریف نشده/);
  assert.throws(() => cat.save({ id: "bad", provider: "deepseek", model: "m", fallbacks: "local | large-v3" }, who), /فقط برای گفتار/);
  assert.throws(() => cat.save({ id: "bad", provider: "deepseek", model: "m", users: "abc", visibility: "users" }, who), /عددی/);
  /* the bot's model menu for the user */
  app.store.touchUser({ id: USER, username: "u" });
  await app.handleUpdate(msg(USER, "/start"));
  await app.handleUpdate(cb(USER, "w:tr"));
  await app.handleUpdate(cb(USER, "w:tr:mm"));
  const kb = tg.last("editMessageText") || tg.last("sendMessage");
  const labels = JSON.stringify(kb.params.reply_markup);
  assert.match(labels, /ویژه/); assert.ok(!/خاموش|پلنی/.test(labels));
  /* the old «models» text: a fallback "provider:model" is on another provider; description and visibility survive */
  app.settings.set("models", [{ id: "vip", title: "ویژه۲", provider: "deepseek", model: "deepseek-v4-pro", mult: 3, fb: ["groq:llama-3.3-70b-versatile", "deepseek-flash"] }, { id: "eco", title: "اقتصادی", provider: "deepseek", model: "deepseek-flash", mult: 1 }]);
  const vip = cat.get("vip");
  assert.equal(vip.title, "ویژه۲"); assert.equal(vip.description, "فقط برای شما"); assert.equal(vip.visibility, "users");
  assert.deepEqual(vip.fallbacks, [{ provider: "groq", model: "llama-3.3-70b-versatile" }, { provider: "deepseek", model: "deepseek-flash" }]);
  assert.deepEqual(app.settings.get("models").map((m) => m.id), ["vip", "eco"], "entries left out are removed, the order follows the text");
  assert.deepEqual(app.settings.get("models")[0].fb, ["groq:llama-3.3-70b-versatile", "deepseek-flash"]);
  /* /v1/info lists what the key's owner may see */
  const { Api } = require("../bot/src/api");
  const connect = require("../bot/src/connect");
  const key = connect.newKey();
  app.store.run("INSERT INTO api_keys(hash,label,owner_id,created_at) VALUES(?,?,?,?)", connect.hashKey(key), "t", 3333, 0);
  await app.init();
  const api = new Api(app), a = await api.listen(0, "127.0.0.1");
  try {
    const j = await (await fetch("http://127.0.0.1:" + a.port + "/api/v1/info", { headers: { Authorization: "Bearer " + key } })).json();
    assert.deepEqual(j.models.map((m) => m.id), ["eco"], "the owner (not vip) sees only what is for everyone");
    cat.save({ id: "vip", users: "3333," + USER }, who);
    const j2 = await (await fetch("http://127.0.0.1:" + a.port + "/api/v1/info", { headers: { Authorization: "Bearer " + key } })).json();
    assert.deepEqual(j2.models.map((m) => m.id), ["vip", "eco"]); assert.equal(j2.models[0].description, "فقط برای شما");
  } finally { await api.close(); await app.idle(); app.store.close(); }
});

test("Telegram admin: a key set from the menu is audited as tg:<id>, its message deleted; custom providers get a key button", async () => {
  const { app, tg } = makeApp();
  app.settings.pool.saveProvider({ id: "myproxy", name: "پراکسی", base: "https://p.example/v1" }, who);
  await app.handleUpdate(msg(ADMIN, "/start"));
  await app.handleUpdate(cb(ADMIN, "a:g:models"));
  const kb = JSON.stringify(tg.last("editMessageText").params.reply_markup);
  assert.match(kb, /a:k:myproxy/);
  await app.handleUpdate(cb(ADMIN, "a:k:myproxy"));
  await app.handleUpdate(msg(ADMIN, "sk-telegram-key-7777"));
  assert.equal(app.settings.providers().myproxy.key, "sk-telegram-key-7777");
  assert.ok(tg.of("deleteMessage").length >= 1, "the message with the key is deleted");
  const row = app.store.get("SELECT * FROM admin_audit WHERE action='key.add' AND target LIKE 'myproxy#%'");
  assert.equal(row.actor, "tg:" + ADMIN); assert.ok(!JSON.stringify(row).includes("sk-telegram-key-7777"));
  await app.handleUpdate(cb(ADMIN, "a:e:min_cost"));
  await app.handleUpdate(msg(ADMIN, "7"));
  assert.equal(app.store.get("SELECT actor FROM admin_audit WHERE action='setting.set' AND target='min_cost'").actor, "tg:" + ADMIN);
  app.store.close();
});

test(".env seed keys: added once to an empty built-in provider; a provider left out of the old shape keeps it", () => {
  const { s, st } = mem({ groq: "gsk-from-env-7777" });
  assert.equal(st.providers().groq.key, "gsk-from-env-7777");
  assert.equal(st.pool.keys("groq")[0].source, "env");
  st.set("providers", { deepseek: { key: "sk-1" } });
  assert.equal(st.providers().groq.key, "gsk-from-env-7777");
  st.pool.deleteKey(st.pool.keys("groq")[0].id, who);
  const again = new Settings(s, { seedKeys: { groq: "gsk-from-env-7777" } });
  assert.equal(again.pool.keys("groq").length, 0, "deleting the seeded key sticks");
  const changed = new Settings(s, { seedKeys: { groq: "gsk-new-env-8888" } });
  assert.equal(changed.pool.keys("groq")[0].mask, "…8888", "a new .env value is seeded");
  s.close();
});
