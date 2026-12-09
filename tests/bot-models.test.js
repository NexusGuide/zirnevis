// node --test tests/bot-models.test.js — zf-models.js (the app's model-list rules, now shared by the app and the bot):
// modelUrls, parseModels / parseModelsInfo for each answer shape (OpenAI, Gemini native and its OpenAI-compatible
// endpoint, Anthropic, OpenRouter, Groq, Together, Ollama, a bare array), the capability guess, fetchModels' order and
// stop rules; index.html delegating to it; and the connection test (conntest.js): error classification in Persian and
// the three steps against a mocked fetch, testSavedKey / testAll. No real service is called.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Z = require("../zf-models.js");
const C = require("../bot/src/conntest");
const { makeApp } = require("./bot-fixtures");

const ok = (obj, status) => new Response(JSON.stringify(obj), { status: status || 200 });
const err = (status, message) => new Response(JSON.stringify({ error: { message } }), { status });

test("modelUrls: the app's order (<base>/models first, then /v1/models, /api/v1/models … at the same origin)", () => {
  assert.deepEqual(Z.modelUrls("https://api.example.com/v1/"), ["https://api.example.com/v1/models", "https://api.example.com/v1/v1/models".replace("/v1/v1", "/v1"), "https://api.example.com/api/v1/models", "https://api.example.com/models"].filter((x, i, a) => a.indexOf(x) === i));
  assert.deepEqual(Z.modelUrls("https://openrouter.ai/api/v1"), ["https://openrouter.ai/api/v1/models", "https://openrouter.ai/v1/models", "https://openrouter.ai/models"]);
  assert.deepEqual(Z.modelUrls("https://generativelanguage.googleapis.com/v1beta/openai"), ["https://generativelanguage.googleapis.com/v1beta/openai/models", "https://generativelanguage.googleapis.com/v1beta/openai/v1/models", "https://generativelanguage.googleapis.com/api/v1/models", "https://generativelanguage.googleapis.com/v1/models"]);
  assert.deepEqual(Z.modelUrls("not a url"), ["not a url/models"]);
});

test("parseModels: data[], models[], a bare array; id | name | model; unique; sorted without case", () => {
  assert.deepEqual(Z.parseModels({ object: "list", data: [{ id: "gpt-4o" }, { id: "GPT-3.5" }, { id: "gpt-4o" }, { id: "a-model" }] }), ["a-model", "GPT-3.5", "gpt-4o"]);
  assert.deepEqual(Z.parseModels({ models: [{ name: "models/gemini-2.5-flash" }, { name: "models/embedding-001" }] }), ["models/embedding-001", "models/gemini-2.5-flash"]);
  assert.deepEqual(Z.parseModels({ models: [{ name: "llama3:latest", model: "llama3:latest" }] }), ["llama3:latest"], "Ollama /api/tags");
  assert.deepEqual(Z.parseModels(["b", "a", { model: "c" }, null, {}]), ["a", "b", "c"]);
  assert.deepEqual(Z.parseModels(null), []); assert.deepEqual(Z.parseModels({ error: "x" }), []);
});

test("parseModelsInfo + caps: each provider's metadata and the capability guess (text, STT, TTS, vision, audio)", () => {
  /* OpenAI */
  const oa = Z.parseModelsInfo({ data: [{ id: "gpt-4o-mini", owned_by: "system" }, { id: "whisper-1" }, { id: "tts-1-hd" }, { id: "text-embedding-3-small" }, { id: "dall-e-3" }, { id: "gpt-4o-transcribe" }, { id: "gpt-4o-mini-audio-preview" }, { id: "omni-moderation-latest" }] });
  const k = (list) => Object.fromEntries(list.map((m) => [m.model, m.caps.kind]));
  assert.deepEqual(k(oa), { "dall-e-3": "image", "gpt-4o-mini": "text", "gpt-4o-mini-audio-preview": "text", "gpt-4o-transcribe": "stt", "omni-moderation-latest": "other", "text-embedding-3-small": "embed", "tts-1-hd": "tts", "whisper-1": "stt" });
  assert.equal(oa.find((m) => m.model === "gpt-4o-mini").caps.vision, true);
  assert.equal(oa.find((m) => m.model === "gpt-4o-mini-audio-preview").caps.audio, true);
  assert.equal(oa.find((m) => m.model === "gpt-4o-mini").owner, "system");
  /* Gemini native: names with models/, supportedGenerationMethods, token limits */
  const gm = Z.parseModelsInfo({ models: [{ name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", inputTokenLimit: 1048576, supportedGenerationMethods: ["generateContent", "countTokens"] }, { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] }, { name: "models/gemini-2.5-flash-preview-tts", supportedGenerationMethods: ["generateContent"] }] });
  assert.deepEqual(gm.map((m) => [m.model, m.caps.kind, m.ctx]), [["gemini-2.5-flash", "text", 1048576], ["gemini-2.5-flash-preview-tts", "tts", 0], ["text-embedding-004", "embed", 0]]);
  assert.equal(gm[0].name, "Gemini 2.5 Flash"); assert.equal(gm[0].id, "models/gemini-2.5-flash"); assert.equal(gm[0].caps.audio, true);
  /* Gemini's OpenAI-compatible endpoint */
  assert.deepEqual(Z.parseModelsInfo({ object: "list", data: [{ id: "models/gemini-3.5-flash", object: "model", owned_by: "google" }] }).map((m) => [m.model, m.caps.kind]), [["gemini-3.5-flash", "text"]]);
  /* Anthropic: data[] with display_name */
  const an = Z.parseModelsInfo({ data: [{ type: "model", id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5", created_at: "2025-09-29T00:00:00Z" }], has_more: false });
  assert.deepEqual([an[0].model, an[0].name, an[0].caps.kind, an[0].caps.vision], ["claude-sonnet-4-5", "Claude Sonnet 4.5", "text", true]);
  /* OpenRouter: modalities and prices per token */
  const orr = Z.parseModelsInfo({ data: [
    { id: "google/gemini-2.5-flash", name: "Google: Gemini 2.5 Flash", context_length: 1048576, architecture: { input_modalities: ["text", "image", "audio"], output_modalities: ["text"] }, pricing: { prompt: "0.0000003", completion: "0.0000025" } },
    { id: "openai/gpt-5-image", architecture: { input_modalities: ["text", "image"], output_modalities: ["image", "text"] }, pricing: { prompt: "0.00001", completion: "0.00001" } },
    { id: "meta-llama/llama-3.3-70b-instruct:free", architecture: { input_modalities: ["text"], output_modalities: ["text"] } }] });
  const g = orr.find((m) => m.id === "google/gemini-2.5-flash");
  assert.deepEqual([g.caps.kind, g.caps.vision, g.caps.audio, g.ctx, g.price], ["text", true, true, 1048576, [0.3, 2.5]]);
  assert.equal(orr.find((m) => /llama/.test(m.id)).caps.vision, false, "text-only input → no vision");
  assert.equal(orr.find((m) => /gpt-5-image/.test(m.id)).caps.kind, "text", "text out as well → still a text model");
  /* Groq: active flag, context_window, whisper and playai tts */
  const gq = Z.parseModelsInfo({ object: "list", data: [{ id: "llama-3.3-70b-versatile", owned_by: "Meta", active: true, context_window: 131072 }, { id: "whisper-large-v3", active: true }, { id: "playai-tts", active: true }, { id: "old-model", active: false }] });
  assert.deepEqual(gq.map((m) => [m.model, m.caps.kind, m.active]), [["llama-3.3-70b-versatile", "text", true], ["old-model", "text", false], ["playai-tts", "tts", true], ["whisper-large-v3", "stt", true]]);
  assert.equal(gq[0].ctx, 131072);
  /* Together / DeepSeek / Ollama / bare */
  assert.deepEqual(Z.parseModelsInfo([{ id: "deepseek-ai/DeepSeek-V3", type: "chat", context_length: 131072 }]).map((m) => m.caps.kind), ["text"]);
  assert.deepEqual(Z.parseModelsInfo({ models: [{ name: "qwen2.5-vl:7b", model: "qwen2.5-vl:7b" }] })[0].caps.vision, true);
  assert.deepEqual(Z.caps("deepseek-asr").kind, "stt");
  assert.deepEqual(Z.withExtras("https://api.deepseek.com", ["deepseek-flash"]), ["deepseek-flash", "deepseek-asr"], "the app's extra for DeepSeek");
  assert.deepEqual(Z.withExtras("https://api.openai.com/v1", ["gpt-4o"]), ["gpt-4o"]);
  assert.equal(Z.isDsAsr("deepseek/deepseek-asr"), true); assert.equal(Z.dsAsrUrl("https://api.deepseek.com/v1"), "https://api.deepseek.com/v1/tools/asr");
});

test("fetchModels: tries the URLs in order, skips an empty list, stops on 401/402/403/429, Bearer + x-goog-api-key for Gemini", async () => {
  const seen = [];
  const f = async (url, init) => {
    seen.push([url, init.headers.Authorization, init.headers["x-goog-api-key"], init.headers["X-Extra"]]);
    if (url.endsWith("/v1/models") && !url.includes("/api/")) return ok({ data: [] });
    if (url.endsWith("/api/v1/models")) return ok({ data: [{ id: "m1" }] });
    return err(404, "nope");
  };
  const r = await Z.fetchModels({ base: "https://h.example/v1", key: "k1", headers: { "X-Extra": "1" } }, { fetch: f });
  assert.equal(r.url, "https://h.example/api/v1/models"); assert.deepEqual(Z.parseModels(r.data), ["m1"]);
  assert.deepEqual(seen.map((x) => x[0]), ["https://h.example/v1/models", "https://h.example/api/v1/models"], "the empty /v1/models answer is skipped");
  assert.deepEqual(seen[0].slice(1), ["Bearer k1", undefined, "1"]);
  seen.length = 0;
  await assert.rejects(Z.fetchModels({ base: "https://generativelanguage.googleapis.com/v1beta/openai", key: "AIzaKEY", type: "gemini" }, { fetch: async (url, init) => { seen.push(init.headers["x-goog-api-key"]); return err(401, "API key not valid"); } }), (e) => e.status === 401 && /API key not valid/.test(e.text));
  assert.deepEqual(seen, ["AIzaKEY"], "401 stops at the first URL");
  for (const st of [402, 403, 429]) { let n = 0; await assert.rejects(Z.fetchModels({ base: "https://h.example/v1", key: "k" }, { fetch: async () => { n++; return err(st, "x"); } }), (e) => e.status === st); assert.equal(n, 1); }
  let n = 0;
  await assert.rejects(Z.fetchModels({ base: "https://h.example/v1", key: "k" }, { fetch: async () => { n++; throw new Error("ECONNREFUSED"); } }), (e) => e.status === 0);
  assert.equal(n, Z.modelUrls("https://h.example/v1").length, "a network error tries every URL");
  assert.equal(n, 3);
});

test("the app uses zf-models.js: index.html delegates modelUrls/parseModels, loads the script, and the service worker precaches it", () => {
  const root = path.join(__dirname, "..");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8"), sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.match(html, /function modelUrls\(base\) \{ return ZMOD\.modelUrls\(cleanTok\(base\)\); \}/);
  assert.match(html, /function parseModels\(d\) \{ return ZMOD\.parseModels\(d\); \}/);
  assert.ok(html.indexOf('<script src="zf-models.js"></script>') > 0 && html.indexOf('<script src="zf-models.js"></script>') < html.indexOf("function modelUrls"));
  assert.match(sw, /'\.\/zf-models\.js'/);
  assert.match(fs.readFileSync(path.join(root, "scripts", "copy-web.mjs"), "utf8"), /"zf-models\.js"/, "the Android build copies it");
  /* the same module object in a browser-like global */
  const vm = require("node:vm"), win = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, "zf-models.js"), "utf8"), { window: win, URL });
  assert.equal(JSON.stringify(win.ZMOD.parseModels({ data: [{ id: "b" }, { id: "a" }] })), '["a","b"]');
});

test("connection test: errors classified with a Persian explanation (invalid key, quota, region, 404 model, rate limit, timeout…)", () => {
  const k = (s, t, x) => C.classify(s, t, x).kind;
  assert.equal(k(401, "Incorrect API key"), "invalid_key"); assert.match(C.classify(401, "").fa, /نامعتبر/);
  assert.equal(k(403, '{"error":{"message":"API key not valid"}}'), "invalid_key");
  assert.equal(k(403, "Permission denied on model"), "forbidden");
  assert.equal(k(400, "User location is not supported for the API use."), "region"); assert.match(C.classify(400, "User location is not supported").fa, /منطقه/);
  assert.equal(k(403, '{"error":{"code":"unsupported_country_region_territory"}}'), "region");
  assert.equal(k(402, "Insufficient Balance"), "quota"); assert.equal(k(429, "You exceeded your current quota, please check your plan"), "quota");
  assert.equal(k(429, "Rate limit reached for requests per minute"), "rate_limit"); assert.match(C.classify(429, "Rate limit").fa, /۴۲۹/);
  assert.equal(k(404, "model not found"), "not_found"); assert.match(C.classify(404, "").fa, /۴۰۴/);
  assert.equal(k(400, "The model `gpt-9` does not exist"), "not_found");
  assert.equal(k(400, "unsupported parameter"), "bad_request");
  assert.equal(k(503, "The model is overloaded. Please try again later."), "busy");
  assert.equal(k(500, "oops"), "server");
  assert.equal(k(0, "ETIMEDOUT", { timeout: true }), "timeout"); assert.match(C.classify(0, "", { timeout: true }).fa, /timeout/);
  assert.equal(k(0, "getaddrinfo ENOTFOUND"), "network");
  assert.equal(C.silentWav().length, 44 + 16000, "half a second of 16 kHz mono silence");
});

test("connection test: the three steps with latency and HTTP code; 400 → chat again without max_tokens; DeepSeek ASR route; STT skipped when no model is known", async () => {
  const seen = [];
  const f = async (url, init) => {
    const u = new URL(url); seen.push(u.pathname + (init.body && typeof init.body === "string" && JSON.parse(init.body).max_tokens ? "+mt" : ""));
    if (u.pathname.endsWith("/models")) return ok({ data: [{ id: "gpt-4o-mini" }, { id: "whisper-1" }] });
    if (u.pathname.endsWith("/chat/completions")) return JSON.parse(init.body).max_tokens ? err(400, "max_tokens is not supported") : ok({ choices: [{ message: { content: "OK" } }] });
    if (u.pathname.endsWith("/audio/transcriptions")) { assert.ok(init.body.get("file")); assert.equal(init.body.get("model"), "whisper-1"); return ok({ text: "" }); }
    return err(404, "no");
  };
  const r = await C.testKey({ provider: { id: "openai", base: "https://api.openai.com/v1", headers: {} }, key: "sk-x", fetch: f });
  assert.equal(r.ok, true);
  assert.deepEqual(r.steps.map((s) => [s.step, s.ok, s.status]), [["models", true, 200], ["chat", true, 200], ["stt", true, 200]]);
  assert.deepEqual(seen, ["/v1/models", "/v1/chat/completions+mt", "/v1/chat/completions", "/v1/audio/transcriptions"]);
  assert.equal(r.steps[0].count, 2); assert.match(r.steps[1].fa, /OK/); assert.ok(r.steps.every((s) => typeof s.ms === "number"));
  /* a bad key: models 401, chat 401 explained; the STT probe uses DeepSeek's route for deepseek-asr */
  const bad = await C.testKey({ provider: { id: "deepseek", base: "https://api.deepseek.com", headers: {} }, key: "sk-bad", sttModel: "deepseek-asr", fetch: async (url) => (/tools\/asr/.test(url) ? ok({ text: "" }) : err(401, "Authentication Fails")) });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.steps.map((s) => [s.step, s.ok, s.kind || "", s.path]), [["models", false, "invalid_key", "/models"], ["chat", false, "invalid_key", "/chat/completions"], ["stt", true, "", "/v1/tools/asr"]]);
  /* no STT model known for this provider → the step is skipped, not failed */
  const ds = await C.testKey({ provider: { id: "myp", base: "https://p.example/v1", headers: {} }, key: "k", model: "m1", fetch: async (url) => (/models$/.test(url) ? ok({ data: [{ id: "m1" }] }) : ok({ choices: [{ message: { content: "OK" } }] })) });
  assert.equal(ds.ok, true); assert.equal(ds.steps[2].skipped, true); assert.match(ds.steps[2].fa, /مشخص نیست/);
  /* a timeout */
  const slow = await C.testKey({ provider: { id: "openai", base: "https://api.openai.com/v1", headers: {} }, key: "k", steps: ["models"], fetch: async () => { throw Object.assign(new Error("ETIMEDOUT after 1 s"), { timeout: true }); } });
  assert.equal(slow.steps[0].kind, "timeout");
});

test("testSavedKey / testAll: the outcome lands on the key (an invalid key is disabled), limited concurrency, nothing for switched-off keys", async () => {
  let live = 0, peak = 0;
  const f = async (url, init) => {
    live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); live--;
    const k = (init.headers.Authorization || "").slice(7);
    if (k.startsWith("sk-bad")) return err(401, "Incorrect API key provided: " + k);
    if (/models$/.test(url)) return ok({ data: [{ id: "deepseek-flash" }] });
    if (/chat/.test(url)) return ok({ choices: [{ message: { content: "OK" } }] });
    if (/tools\/asr/.test(url)) return ok({ text: "" }); // the deepseek-asr the app adds to DeepSeek's list
    return err(404, "not here");
  };
  const { app } = makeApp({ fetch: f });
  const pool = app.settings.pool;
  app.settings.set("providers", {});
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push(pool.addKey("deepseek", "sk-good-" + i + "0000000", {}));
  const bad = pool.addKey("deepseek", "sk-bad-00000000", {});
  const off = pool.addKey("groq", "gsk-off-0000000", { enabled: false });
  const one = await C.testSavedKey(app, bad);
  assert.equal(one.result.ok, false); assert.equal(one.key.state, "disabled"); assert.ok(!JSON.stringify(one).includes("sk-bad-00000000"), "the answer never carries the key");
  pool.resetKey(bad);
  const all = await C.testAll(app, { limit: 3 });
  assert.equal(all.length, 7, "every enabled key of an enabled provider"); assert.ok(!all.some((r) => r.key.id === off));
  assert.ok(peak <= 3, "at most 3 at once (" + peak + ")");
  assert.ok(all.filter((r) => r.key.id !== bad).every((r) => r.result.ok));
  assert.equal(all.find((r) => r.key.id === bad).key.state, "disabled");
  assert.ok(pool.keyView(pool.keyRow(ids[0])).okAt > 0, "a good test is the key's last good answer");
  app.store.close();
});
