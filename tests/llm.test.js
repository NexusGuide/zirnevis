// node --test tests/llm.test.js — zf-llm.js: request building, error mapping and the translation loop, with a mocked fetch
const { test } = require("node:test");
const assert = require("node:assert/strict");
const L = require("../zf-llm.js");

function resp(status, obj, headers) {
  return new Response(typeof obj === "string" ? obj : JSON.stringify(obj), { status, headers: Object.assign({ "content-type": "application/json" }, headers || {}) });
}
function answer(content, finish, usage) { return resp(200, { choices: [{ message: { content }, finish_reason: finish || "stop" }], usage: usage || { prompt_tokens: 10, completion_tokens: 5 } }); }
const noSleep = () => Promise.resolve();

test("presets: the five services the app offers, all OpenAI-compatible bases", () => {
  assert.deepEqual(Object.keys(L.PRESETS).sort(), ["deepseek", "gemini", "groq", "openai", "openrouter"]);
  assert.match(L.PRESETS.gemini.base, /generativelanguage\.googleapis\.com\/v1beta\/openai$/);
});

test("chatRequest: URL, auth header, JSON mode, max_tokens and the «no thinking» switch per model family", () => {
  const prof = { base: "https://api.deepseek.com/", key: "sk-a, sk-b" };
  const r = L.chatRequest(prof, { model: "deepseek-v4-pro", messages: [] }, { json: true, maxTok: 900 });
  assert.equal(r.url, "https://api.deepseek.com/chat/completions");
  assert.equal(r.init.headers.Authorization, "Bearer sk-a");
  const b = JSON.parse(r.init.body);
  assert.deepEqual(b.response_format, { type: "json_object" });
  assert.equal(b.max_tokens, 900);
  assert.deepEqual(b.thinking, { type: "disabled" });
  assert.equal(r.thinking, true);
  assert.equal(JSON.parse(L.chatRequest(prof, { model: "gpt-5-mini" }, {}).init.body).reasoning_effort, "minimal");
  assert.equal(JSON.parse(L.chatRequest(prof, { model: "gemini-2.5-flash" }, {}).init.body).reasoning_effort, "none");
  assert.equal(JSON.parse(L.chatRequest(prof, { model: "llama-3.3-70b-versatile" }, {}).init.body).reasoning_effort, undefined);
  // OpenRouter ids take one switch: reasoning.effort; OpenRouter gets its attribution headers
  const or = L.chatRequest({ base: "https://openrouter.ai/api/v1", key: "k" }, { model: "deepseek/deepseek-v4-pro" }, {});
  assert.deepEqual(JSON.parse(or.init.body).reasoning, { effort: "none" });
  assert.ok(or.init.headers["HTTP-Referer"]);
  // thinking left on: DeepSeek V4 low effort
  assert.deepEqual(JSON.parse(L.chatRequest(prof, { model: "deepseek-v4-pro" }, { noThink: false }).init.body).reasoning_effort, "low");
  // remembered refusals
  const P = new L.Prefs(); P.of("x-model").rf = 1; P.of("x-model").mct = 1;
  const b2 = JSON.parse(L.chatRequest(prof, { model: "x-model" }, { json: true, maxTok: 50, prefs: P }).init.body);
  assert.equal(b2.response_format, undefined); assert.equal(b2.max_completion_tokens, 50); assert.equal(b2.max_tokens, undefined);
  // invisible marks pasted around a key or URL are dropped
  assert.equal(L.chatRequest({ base: "\u200fhttps://a.b/v1\u200e", key: "\u200esk-x" }, { model: "m" }, {}).init.headers.Authorization, "Bearer sk-x");
});

test("mapError: busy model, out of credit, daily quota, bad key, 413, plain rate limit", () => {
  const busy = L.mapError(503, JSON.stringify({ error: { message: "The model is overloaded. Please try again later." } }), {}, "gemini-3.5-flash");
  assert.ok(busy.ovl); assert.ok(!busy.quota); assert.match(busy.fa, /شلوغ/);
  const credit = L.mapError(402, JSON.stringify({ error: { message: "Insufficient Balance" } }), {});
  assert.ok(credit.quota); assert.equal(credit.status, 402);
  assert.ok(L.mapError(429, "Quota exceeded for metric: requests per day", {}).quota);
  const rpm = L.mapError(429, "Rate limit reached: requests per min (RPM)", { "retry-after": "7" });
  assert.ok(!rpm.quota); assert.equal(rpm.retryMs, 7000);
  assert.ok(L.mapError(401, "{}", {}).quota);
  assert.equal(L.mapError(413, "too big", {}).status, 413);
  assert.equal(L.mapError(500, "oops", {}).fa, L.faForStatus(500));
});

test("chat: next key on a rate limit, the used-up key is skipped next time", async () => {
  const seen = [];
  const f = async (url, init) => {
    seen.push(init.headers.Authorization);
    if (init.headers.Authorization === "Bearer k1") return resp(402, { error: { message: "insufficient credit" } });
    return answer("سلام");
  };
  const dead = {};
  const r = await L.chat({ base: "https://x/v1", key: "k1,k2" }, { model: "m", messages: [] }, { fetch: f, sleep: noSleep, dead });
  assert.equal(r.text, "سلام");
  assert.deepEqual(seen, ["Bearer k1", "Bearer k2"]);
  assert.ok(dead.k1);
  seen.length = 0;
  await L.chat({ base: "https://x/v1", key: "k1,k2" }, { model: "m", messages: [] }, { fetch: f, sleep: noSleep, dead });
  assert.deepEqual(seen, ["Bearer k2"]);
});

test("chat: a refused response_format / thinking switch is dropped and remembered", async () => {
  const bodies = [];
  const f = async (url, init) => {
    const b = JSON.parse(init.body); bodies.push(b);
    if (b.thinking) return resp(400, { error: { message: "unknown field: thinking" } });
    if (b.response_format) return resp(400, { error: { message: "response_format json_object is not supported" } });
    return answer('{"t":[]}');
  };
  const prefs = new L.Prefs();
  await L.chat({ base: "https://x", key: "k" }, { model: "deepseek-v4-pro", messages: [] }, { fetch: f, json: true, prefs, sleep: noSleep });
  assert.equal(bodies.length, 3);
  assert.ok(prefs.think["deepseek-v4-pro"]); assert.ok(prefs.of("deepseek-v4-pro").rf);
  bodies.length = 0;
  await L.chat({ base: "https://x", key: "k" }, { model: "deepseek-v4-pro", messages: [] }, { fetch: f, json: true, prefs, sleep: noSleep });
  assert.equal(bodies.length, 1, "the second request goes out without them");
});

test("chat: 5xx retried, a busy model moves to the next model, quota is not retried", async () => {
  let n = 0;
  const flaky = async () => (++n < 3 ? resp(500, "boom") : answer("ok"));
  const waits = [];
  const r = await L.chat({ base: "https://x", key: "k" }, { model: "m" }, { fetch: flaky, sleep: (ms) => { waits.push(ms); return Promise.resolve(); } });
  assert.equal(r.text, "ok"); assert.equal(n, 3); assert.deepEqual(waits, [3000, 6000]);

  const models = [];
  const busy = async (url, init) => { const m = JSON.parse(init.body).model; models.push(m); return m === "a" ? resp(503, { error: { message: "high demand" } }) : answer("from " + m); };
  const r2 = await L.chat({ base: "https://x", key: "k", fb: ["b"] }, { model: "a" }, { fetch: busy, sleep: noSleep });
  assert.equal(r2.text, "from b"); assert.equal(r2.model, "b"); assert.deepEqual(models, ["a", "a", "b"]);

  let q = 0;
  await assert.rejects(L.chat({ base: "https://x", key: "k" }, { model: "m" }, { fetch: async () => { q++; return resp(429, "You exceeded your current quota, please check your plan and billing"); }, sleep: noSleep }), (e) => e.quota === true);
  assert.equal(q, 1);
  await assert.rejects(L.chat({ base: "https://x", key: "k" }, { model: "m" }, { fetch: async () => { throw new TypeError("fetch failed"); }, sleep: noSleep }), (e) => e.status === 0 && /^Network error/.test(e.raw));
});

test("systemPrompt: the app's prompt parts (ID protocol, craft, tone, glossary for the batch only, line rules, characters)", () => {
  const p = L.systemPrompt({ tone: "colloquial", glossary: ["Monica = مونیکا", "Ross = راس"], texts: ["Monica is here"], chars: [{ id: "c0", name: "Monica", al: ["MON"], g: "f", reg: "to" }], pairs: [], spk: null });
  assert.ok(p.includes('{"t": [{"id"'));
  assert.ok(p.includes("Work like a professional Persian film subtitler"));
  assert.ok(p.includes(L.TONES.colloquial.p));
  assert.ok(p.includes("Monica = مونیکا")); assert.ok(!p.includes("Ross = راس"), "only terms the batch mentions");
  assert.ok(/at most 2 line\(s\) of at most 42 characters/.test(p));
  assert.ok(p.includes("Monica (labels: MON) [female]"));
});

test("translateTexts: ID protocol batches, missing ids asked again, a cut answer split in halves, usage summed", async () => {
  const texts = Array.from({ length: 50 }, (_, i) => "line " + i);
  const segs = texts.map((_, i) => ({ start: i * 2, end: i * 2 + 1.5 }));
  let calls = 0, dropped = false, cut = false;
  const ask = async (body, f) => {
    calls++;
    assert.ok(f.json && f.maxTok > 0);
    const u = JSON.parse(body.messages[1].content);
    let items = u.lines;
    if (items.length === 10 && !cut) { cut = true; return { text: '{"t":[{"id":' + items[0].id + ',"fa":"x', finish: "length", usage: { in: 1, out: 1 } }; }
    if (!dropped && items.length === 40) { dropped = true; items = items.filter((x) => x.id !== 7); }
    assert.ok(items.every((x) => x.max > 0 && x.dur === 1.5));
    return { text: JSON.stringify({ t: items.map((x) => ({ id: x.id, fa: "خط " + x.id })) }), finish: "stop", usage: { in: 10, out: 5 } };
  };
  const prog = [];
  const r = await L.translateTexts(texts, segs, { ask, model: "deepseek-v4-pro", onProgress: (d, n) => prog.push([d, n]) });
  assert.equal(r.out.length, 50);
  assert.ok(r.out.every((t, i) => t === "خط " + i), "every line translated, in place");
  assert.ok(calls >= 4);
  assert.deepEqual(prog[0], [0, 50]); assert.deepEqual(prog[prog.length - 1], [50, 50]);
  assert.ok(r.usage.in >= 30);
});

test("translateTexts: an English leak is asked again alone; a quota error stops the job", async () => {
  let n = 0;
  const ask = async (body) => {
    const items = JSON.parse(body.messages[1].content).lines; n++;
    return { text: JSON.stringify({ t: items.map((x) => ({ id: x.id, fa: n === 1 && x.id === 1 ? "این یک secret است" : "ترجمه " + x.id })) }), finish: "stop" };
  };
  const r = await L.translateTexts(["a", "b", "c"], null, { ask, model: "m" });
  assert.equal(r.out[1], "ترجمه 1"); assert.equal(n, 2);
  const q = new L.ApiError("x", "y", 402); q.quota = true;
  await assert.rejects(L.translateTexts(["a"], null, { ask: async () => { throw q; }, model: "m" }), (e) => e.quota);
});

test("fit + usd", () => {
  const t = L.fit("این یک جملهٔ نسبتاً بلند است که باید در دو خط شکسته شود تا خواندنش آسان باشد");
  assert.ok(t.includes("\n"));
  assert.ok(Math.abs(L.usd("deepseek-flash", { in: 1e6, out: 1e6 }) - 0.70) < 1e-9);
  assert.equal(L.usd("unknown-model", { in: 1e6, out: 0 }), 0);
  assert.equal(L.usd("my-model", { in: 1e6, out: 0 }, [["my-model", 2, 3]]), 2);
});
