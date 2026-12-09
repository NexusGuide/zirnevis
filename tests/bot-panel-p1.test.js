// node --test tests/bot-panel-p1.test.js — the phase-1 panel over real HTTP: providers (add a custom one, settings,
// keys: add several, edit, reset, delete), the model catalog (add, edit, move, delete, errors), usage and the audit log
// (entries for every change, by the panel user, filter), and the JSON routes the page scripts call (model list with
// capabilities, «add to catalog», key test, test all, usage, audit) — each needs the session and X-CSRF. Keys never
// appear in a page or an answer. The model service is a mocked fetch.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Api } = require("../bot/src/api");
const V = require("../bot/src/web/views");
const { makeApp } = require("./bot-fixtures");

const ok = (obj) => new Response(JSON.stringify(obj), { status: 200 });
const err = (status, message) => new Response(JSON.stringify({ error: { message } }), { status });
function service(url, init) {
  const k = ((init && init.headers && (init.headers.Authorization || init.headers.authorization)) || "").slice(7);
  if (/bad/.test(k)) return err(401, "Incorrect API key provided");
  if (/\/models$/.test(url)) return ok({ data: [{ id: "gpt-4o-mini", owned_by: "openai" }, { id: "whisper-1" }, { id: "tts-1" }, { id: "text-embedding-3-small" }] });
  if (/chat\/completions/.test(url)) return ok({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } });
  if (/audio\/transcriptions/.test(url)) return ok({ text: "" });
  return err(404, "not found");
}
class Client {
  constructor(base, sid) { this.base = base; this.sid = sid; }
  async get(p) { const r = await fetch(this.base + p, { headers: { Cookie: "__Host-zb_s=" + this.sid }, redirect: "manual" }); return { status: r.status, loc: r.headers.get("location"), text: await r.text() }; }
  async post(p, form) { const r = await fetch(this.base + p, { method: "POST", redirect: "manual", body: new URLSearchParams(form).toString(), headers: { Cookie: "__Host-zb_s=" + this.sid, "Content-Type": "application/x-www-form-urlencoded", Origin: this.base } }); return { status: r.status, loc: r.headers.get("location"), text: await r.text() }; }
  async api(method, p, body, csrf) {
    const h = { Cookie: "__Host-zb_s=" + this.sid, Origin: this.base };
    if (csrf !== false) h["X-CSRF"] = csrf || this.csrf;
    if (body !== undefined) h["Content-Type"] = "application/json";
    const r = await fetch(this.base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    return { status: r.status, text, json: JSON.parse(text) };
  }
}

async function serve() {
  const ctx = makeApp({ fetch: async (u, i) => service(u, i) });
  await ctx.app.init();
  ctx.api = new Api(ctx.app);
  const a = await ctx.api.listen(0, "127.0.0.1");
  ctx.base = "http://127.0.0.1:" + a.port;
  const auth = ctx.api.panel.auth;
  auth.completeSetup(auth.newSetupToken(), "owner", "a long pass phrase");
  const se = auth.createSession({ userId: 1 });
  ctx.c = new Client(ctx.base, se.id); ctx.c.csrf = se.csrf;
  ctx.close = async () => { await ctx.api.close(); await ctx.app.idle(); ctx.app.store.close(); };
  return ctx;
}

test("sidebar: the new pages are in the menu (providers, catalog, usage, audit)", () => {
  const hrefs = V.NAV.flatMap((g) => g.items.map((i) => i.href));
  for (const h of ["/admin/providers", "/admin/catalog", "/admin/usage", "/admin/audit"]) assert.ok(hrefs.includes(h), h);
});

test("panel providers: add a custom provider, keys (several at once, edit, reset, delete), every change audited, keys never shown", async () => {
  const ctx = await serve();
  const { c, app } = ctx, csrf = c.csrf;
  try {
    let r = await c.get("/admin/providers");
    assert.equal(r.status, 200);
    for (const n of ["DeepSeek", "OpenAI", "Gemini", "Groq", "OpenRouter"]) assert.match(r.text, new RegExp(n));
    assert.match(r.text, /data-test-all/);
    /* no CSRF → refused, nothing saved */
    r = await c.post("/admin/providers/save", { create: "1", id: "myproxy", name: "پراکسی", base: "https://p.example/v1" });
    assert.equal(r.status, 403); assert.equal(app.settings.pool.has("myproxy"), false);
    r = await c.post("/admin/providers/save", { csrf, create: "1", id: "my proxy", name: "x", base: "https://p.example/v1" });
    assert.equal(r.status, 400); assert.match(r.text, /شناسهٔ سرویس/);
    r = await c.post("/admin/providers/save", { csrf, create: "1", id: "myproxy", name: "پراکسی <b>من</b>", type: "openai", base: "https://p.example/v1", timeout: "30", strategy: "rr", headers: "X-Org: t1\nX-Api-Key: zzzzzzzzzzzzzzzzzzzzzz123456", notes: "" });
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin/providers/myproxy?m=saved");
    r = await c.get("/admin/providers/myproxy");
    assert.equal(r.status, 200);
    assert.ok(r.text.includes("پراکسی &lt;b&gt;من&lt;/b&gt;"), "escaped"); assert.ok(!r.text.includes("<b>من</b>"));
    assert.ok(!r.text.includes("zzzzzzzzzzzzzzzzzzzzzz123456"), "a secret header is shown masked"); assert.match(r.text, /…3456/);
    assert.match(r.text, /data-fetch-models="myproxy"/);
    /* two keys at once */
    r = await c.post("/admin/providers/key-add", { csrf, provider: "myproxy", secret: "sk-first-key-1111\nsk-second-key-2222", label: "حساب", dailyReqCap: "100", models: "" });
    assert.equal(r.status, 303);
    const ks = app.settings.pool.keys("myproxy");
    assert.deepEqual(ks.map((k) => [k.label, k.mask, k.dailyReqCap]), [["حساب 1", "…1111", 100], ["حساب 2", "…2222", 100]]);
    r = await c.get("/admin/providers/myproxy");
    assert.ok(!r.text.includes("sk-first-key-1111") && !r.text.includes("sk-second-key-2222")); assert.match(r.text, /…1111/); assert.match(r.text, /data-test-key="/);
    r = await c.post("/admin/providers/key-add", { csrf, provider: "myproxy", secret: "sk-first-key-1111" });
    assert.equal(r.status, 400); assert.match(r.text, /از قبل/);
    r = await c.post("/admin/providers/key-save", { csrf, id: String(ks[0].id), provider: "myproxy", label: "اصلی", priority: "1", weight: "5", dailyReqCap: "0", dailyTokCap: "50000", models: "gpt-4o-mini", secret: "", enabled: "off" });
    assert.equal(r.status, 303);
    const k0 = app.settings.pool.keyView(app.settings.pool.keyRow(ks[0].id));
    assert.deepEqual([k0.label, k0.weight, k0.dailyTokCap, k0.models, k0.enabled, k0.mask], ["اصلی", 5, 50000, ["gpt-4o-mini"], false, "…1111"]);
    app.settings.pool.note(ks[1].id, { ok: false, status: 401, text: "bad key" });
    r = await c.get("/admin/providers/myproxy");
    assert.match(r.text, /غیرفعال \(خطا\)/); assert.match(r.text, /بازنشانی/);
    r = await c.post("/admin/providers/key-reset", { csrf, id: String(ks[1].id) });
    assert.equal(r.status, 303); assert.equal(app.settings.pool.keyView(app.settings.pool.keyRow(ks[1].id)).state, "ok");
    r = await c.post("/admin/providers/key-delete", { csrf, id: String(ks[1].id) });
    assert.equal(r.status, 303); assert.equal(app.settings.pool.keys("myproxy").length, 1);
    /* settings of a built-in provider: base override, switched off */
    r = await c.post("/admin/providers/save", { csrf, id: "openai", name: "OpenAI", base: "https://oa-proxy.example/v1", timeout: "0", strategy: "weighted", headers: "", notes: "از پراکسی", enabled: "off" });
    assert.equal(r.status, 303);
    assert.deepEqual([app.settings.pool.profile("openai").base, app.settings.pool.profile("openai").enabled, app.settings.pool.profile("openai").strategy], ["https://oa-proxy.example/v1", false, "weighted"]);
    r = await c.post("/admin/providers/delete", { csrf, id: "openai" });
    assert.equal(r.status, 400); assert.match(r.text, /داخلی حذف نمی‌شود/);
    r = await c.post("/admin/providers/delete", { csrf, id: "myproxy" });
    assert.equal(r.status, 303); assert.equal(app.settings.pool.has("myproxy"), false);
    /* the audit log: who, what, never a key */
    const log = app.store.all("SELECT * FROM admin_audit WHERE actor='web:owner' ORDER BY id");
    assert.deepEqual([...new Set(log.map((x) => x.action))], ["provider.add", "key.add", "key.update", "key.reset", "key.delete", "provider.update", "provider.delete"]);
    assert.ok(log.every((x) => x.ip === "127.0.0.1"));
    assert.ok(!JSON.stringify(log).includes("sk-first-key-1111") && !JSON.stringify(log).includes("zzzzzzzzzzzzzzzzzzzzzz123456"));
    r = await c.get("/admin/audit");
    assert.equal(r.status, 200); assert.match(r.text, /افزودن کلید/); assert.match(r.text, /web:owner/); assert.ok(!r.text.includes("sk-first-key-1111"));
    r = await c.get("/admin/audit?action=provider.delete");
    assert.match(r.text, /حذف سرویس/); assert.ok(!/افزودن کلید<span/.test(r.text), "filtered by action");
  } finally { await ctx.close(); }
});

test("panel catalog: add, edit (fallbacks on other providers, visibility), move, delete; Persian errors; the quick key form and settings changes are audited", async () => {
  const ctx = await serve();
  const { c, app } = ctx, csrf = c.csrf;
  try {
    let r = await c.get("/admin/catalog");
    assert.equal(r.status, 200); assert.match(r.text, /اقتصادی/); assert.match(r.text, /گفتار به متن/);
    r = await c.post("/admin/catalog/save", { csrf, create: "1", id: "fast", title: "سریع", role: "translate", provider: "nowhere", model: "m", mult: "1", fallbacks: "", visibility: "all", users: "", enabled: "on" });
    assert.equal(r.status, 400); assert.match(r.text, /تعریف نشده/);
    r = await c.post("/admin/catalog/save", { csrf, create: "1", id: "fast", title: "سریع", description: "برای فیلم", role: "translate", provider: "groq", model: "llama-3.3-70b-versatile", mult: "1.5", fallbacks: "deepseek | deepseek-flash\nopenrouter | google/gemini-2.5-flash", visibility: "users", users: "2000, 3000", enabled: "on" });
    assert.equal(r.status, 303);
    const e = app.settings.catalog.get("fast");
    assert.deepEqual([e.mult, e.visibility, e.users, e.fallbacks.length, e.description], [1.5, "users", [2000, 3000], 2, "برای فیلم"]);
    r = await c.post("/admin/catalog/save", { csrf, create: "1", id: "fast", title: "x", role: "translate", provider: "groq", model: "m" });
    assert.equal(r.status, 400); assert.match(r.text, /این شناسه/);
    r = await c.get("/admin/catalog?edit=fast");
    assert.match(r.text, /ویرایش «سریع»/); assert.match(r.text, /openrouter \| google\/gemini-2.5-flash/);
    r = await c.post("/admin/catalog/save", { csrf, id: "fast", title: "سریع‌تر", role: "translate", provider: "groq", model: "llama-3.3-70b-versatile", mult: "2", fallbacks: "", visibility: "all", users: "", enabled: "on" });
    assert.equal(r.status, 303); assert.equal(app.settings.catalog.get("fast").title, "سریع‌تر"); assert.deepEqual(app.settings.catalog.get("fast").fallbacks, []);
    const order = () => app.settings.catalog.list("translate").map((x) => x.id);
    assert.deepEqual(order(), ["eco", "pro", "fast"]);
    r = await c.post("/admin/catalog/move", { csrf, id: "fast", dir: "-1" });
    assert.equal(r.status, 303); assert.deepEqual(order(), ["eco", "fast", "pro"]);
    assert.deepEqual(app.engine.models().map((m) => m.id), ["eco", "fast", "pro"], "the bot's menus follow the catalog order");
    r = await c.post("/admin/catalog/delete", { csrf, id: "fast" });
    assert.equal(r.status, 303); assert.deepEqual(order(), ["eco", "pro"]);
    /* the quick key form (old) and a settings section: audited as the panel user */
    r = await c.post("/admin/keys", { csrf, key_deepseek: "sk-quick-9999" });
    assert.equal(r.status, 303);
    r = await c.post("/admin/settings/price", { csrf, _sec: "pricing", min_cost: "8" });
    assert.equal(r.status, 303);
    const acts = app.store.all("SELECT action, target FROM admin_audit WHERE actor='web:owner'").map((x) => x.action + ":" + x.target);
    for (const a of ["catalog.add:fast", "catalog.update:fast", "catalog.move:fast", "catalog.delete:fast", "setting.set:min_cost"]) assert.ok(acts.includes(a), a);
    assert.ok(acts.some((a) => /^key\.add:deepseek#/.test(a)));
    /* the models settings tab links to the catalog */
    r = await c.get("/admin/settings/models");
    assert.match(r.text, /href="\/admin\/catalog"/);
  } finally { await ctx.close(); }
});

test("JSON routes: model list with capabilities, add to catalog, key test, test all, usage, audit — session + X-CSRF; no key in any answer", async () => {
  const ctx = await serve();
  const { c, app } = ctx;
  try {
    app.settings.set("providers", { openai: { key: "sk-good-oa-1234" }, groq: { key: "gsk-bad-key-0000" } });
    let r = await c.api("GET", "/api/admin/providers/models?provider=openai", undefined, false);
    assert.equal(r.status, 403, "no X-CSRF");
    r = await c.api("GET", "/api/admin/providers/models?provider=openai");
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.models.map((m) => [m.model, m.caps.kind]), [["gpt-4o-mini", "text"], ["text-embedding-3-small", "embed"], ["tts-1", "tts"], ["whisper-1", "stt"]]);
    assert.equal(r.json.models.find((m) => m.model === "whisper-1").inCatalog, true, "whisper-1 is in the STT chain");
    assert.equal(r.json.url, "https://api.openai.com/v1/models");
    r = await c.api("GET", "/api/admin/providers/models?provider=groq");
    assert.equal(r.status, 400); assert.match(r.json.message, /نامعتبر/);
    assert.equal(app.engine.keyStates().find((k) => k.provider === "groq").state, "disabled", "the refused key was disabled");
    r = await c.api("GET", "/api/admin/providers/models?provider=nope");
    assert.equal(r.status, 400); assert.match(r.json.message, /چنین سرویسی/);
    /* add to catalog: role from the capability, a free id */
    r = await c.api("POST", "/api/admin/catalog/add", { provider: "openai", model: "gpt-4o-mini" });
    assert.equal(r.status, 200); assert.deepEqual([r.json.entry.id, r.json.entry.role, r.json.entry.provider], ["gpt-4o-mini", "translate", "openai"]);
    r = await c.api("POST", "/api/admin/catalog/add", { provider: "openai", model: "gpt-4o-mini" });
    assert.equal(r.json.entry.id, "gpt-4o-mini-2");
    r = await c.api("POST", "/api/admin/catalog/add", { provider: "openai", model: "whisper-1" });
    assert.equal(r.json.entry.role, "stt");
    r = await c.api("POST", "/api/admin/catalog/add", { provider: "openai", model: "x" }, false);
    assert.equal(r.status, 403);
    /* key tests */
    const oa = app.settings.pool.keys("openai")[0];
    r = await c.api("POST", "/api/admin/keys/test", { key: oa.id, model: "gpt-4o-mini" });
    assert.equal(r.status, 200); assert.equal(r.json.result.ok, true);
    assert.deepEqual(r.json.result.steps.map((s) => [s.step, s.ok]), [["models", true], ["chat", true], ["stt", true]]);
    assert.ok(!r.text.includes("sk-good-oa-1234"));
    r = await c.api("POST", "/api/admin/keys/test", { key: 99999 });
    assert.equal(r.status, 400);
    app.settings.pool.resetKey(app.settings.pool.keys("groq")[0].id);
    r = await c.api("POST", "/api/admin/keys/test-all", {});
    assert.equal(r.status, 200); assert.equal(r.json.results.length, 2);
    assert.deepEqual(r.json.results.map((x) => [x.provider, x.result.ok]).sort(), [["groq", false], ["openai", true]]);
    assert.equal(r.json.results.find((x) => x.provider === "groq").key.state, "disabled");
    assert.ok(!r.text.includes("gsk-bad-key-0000") && !r.text.includes("sk-good-oa-1234"));
    /* usage: today's requests per key and per model */
    r = await c.api("GET", "/api/admin/usage?days=7");
    assert.equal(r.status, 200); assert.equal(r.json.days.length, 7);
    const ku = r.json.keys.find((k) => k.key_id === oa.id);
    assert.ok(ku.req >= 3, "the model list, and one entry per test"); assert.ok(r.json.models.some((m) => m.model === "gpt-4o-mini"));
    assert.equal(typeof r.json.health.by.disabled, "number");
    let page = await c.get("/admin/usage");
    assert.equal(page.status, 200); assert.match(page.text, /به تفکیک کلید/); assert.match(page.text, /gpt-4o-mini/); assert.ok(!page.text.includes("sk-good-oa-1234"));
    /* audit over JSON */
    r = await c.api("GET", "/api/admin/audit?action=catalog.add");
    assert.equal(r.status, 200); assert.equal(r.json.entries.length, 3); assert.ok(r.json.entries.every((x) => x.actor === "web:owner"));
    /* CRUD over JSON keeps the same rules */
    r = await c.api("POST", "/api/admin/keys/add", { provider: "openai", secret: "sk-json-added-5555", label: "json" });
    assert.equal(r.status, 200); assert.equal(r.json.key.mask, "…5555"); assert.ok(!r.text.includes("sk-json-added-5555"));
    r = await c.api("POST", "/api/admin/keys/add", { provider: "openai", secret: "sk-json-added-5555" });
    assert.equal(r.status, 400); assert.match(r.json.message, /از قبل/);
    r = await c.api("GET", "/api/admin/providers");
    assert.ok(r.json.providers.find((p) => p.id === "openai").keys.length === 2); assert.ok(!r.text.includes("sk-json-added-5555"));
    page = await c.get("/admin/providers/openai");
    assert.ok(!page.text.includes("sk-json-added-5555") && !page.text.includes("sk-good-oa-1234"));
  } finally { await ctx.close(); }
});
