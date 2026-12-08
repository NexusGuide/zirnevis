/* Connection test of a provider key, the app's three steps (index.html «تست اتصال»):
     1. the model list (zf-models.js fetchModels: <base>/models and the other places a provider may serve it)
     2. a tiny chat request ("Reply with: OK", max_tokens 5; sent again without max_tokens on a 400)
     3. speech to text on half a second of silence (a WAV) at /audio/transcriptions — or DeepSeek's /v1/tools/asr for
        deepseek-asr — only when an STT model is known (given, in the catalog for this provider, or the provider's usual one)
   Each step: ok, latency, HTTP status, the URL path and a Persian explanation of a failure (classify()). A result is
   noted on the key (last error / last good answer, and an invalid key is disabled) through Pool.note.
   testAll runs every enabled key of every enabled provider with limited concurrency. Nothing here calls a real service
   in tests: the fetch is injected. */
"use strict";
const { ZLLM, ZFC, ZMOD } = require("./shared");
const S = require("./stt");

/* the usual speech-to-text model of a provider, when nothing else says */
const STT_DEFAULT = { groq: "whisper-large-v3", openai: "whisper-1", sttcustom: "whisper-1" };

/* an error (an HTTP status + body, or a thrown network error) → {kind, fa} */
function classify(status, text, extra) {
  const t = String(text || "").slice(0, 3000), x = extra || {};
  if (x.timeout || /ETIMEDOUT|timed? ?out|timeout/i.test(t) && !status) return { kind: "timeout", fa: "سرویس در مهلت تعیین‌شده پاسخ نداد (timeout). مهلت پاسخ سرویس را بیشتر کنید یا بعداً امتحان کنید." };
  if (!status) return { kind: "network", fa: "اتصال برقرار نشد: آدرس پایه، DNS یا دسترسی اینترنت سرور را بررسی کنید." };
  if (/location is not supported|unsupported_country|not available in your (country|region)|region.{0,20}(not supported|blocked|unavailable)|country.{0,20}(not supported|blocked)|territory/i.test(t))
    return { kind: "region", fa: "سرویس از کشور یا منطقهٔ این سرور پشتیبانی نمی‌کند (محدودیت منطقه‌ای). سرور را در منطقهٔ دیگری بگذارید یا از یک پراکسی/آدرس پایهٔ دیگر استفاده کنید." };
  if (status === 401) return { kind: "invalid_key", fa: "کلید API نامعتبر است (۴۰۱): کلید را دوباره کپی کنید یا کلید تازه بسازید." };
  if (status === 403) {
    if (/invalid.{0,20}key|api.?key.{0,20}(invalid|not valid)|API_KEY_INVALID|incorrect api key/i.test(t)) return { kind: "invalid_key", fa: "کلید API نامعتبر است (۴۰۳)." };
    return { kind: "forbidden", fa: "دسترسی رد شد (۴۰۳): این کلید اجازهٔ این مدل یا این کار را ندارد." };
  }
  if (status === 404) return { kind: "not_found", fa: "مسیر یا مدل پیدا نشد (۴۰۴): نام مدل یا آدرس پایه را بررسی کنید." };
  if (status === 405) return { kind: "not_found", fa: "این مسیر روی این سرویس نیست (۴۰۵)." };
  if (ZFC.ovlHit(status, t)) return { kind: "busy", fa: "مدل الان شلوغ است (" + status + "). کمی بعد دوباره امتحان کنید." };
  if (status === 402 || ZFC.quotaHit(status, t)) return { kind: "quota", fa: "اعتبار یا سهمیهٔ این کلید تمام شده (" + status + "). حساب سرویس را شارژ کنید یا تا شروع دورهٔ بعد صبر کنید." };
  if (status === 429) return { kind: "rate_limit", fa: "محدودیت تعداد درخواست (۴۲۹): درخواست‌ها زیاد بوده؛ کمی بعد دوباره امتحان کنید." };
  if (status === 400 || status === 422) {
    if (/model.{0,40}(not found|does not exist|not exist|invalid|unknown|not supported)|no such model|unknown model/i.test(t)) return { kind: "not_found", fa: "این مدل روی این سرویس نیست (" + status + ")." };
    return { kind: "bad_request", fa: "سرویس درخواست را نپذیرفت (" + status + "): شاید این مدل این نوع درخواست را پشتیبانی نمی‌کند." };
  }
  if (status >= 500) return { kind: "server", fa: "سرور سرویس خطا داد (" + status + "). کمی بعد دوباره امتحان کنید." };
  return { kind: "error", fa: ZLLM.faForStatus(status) };
}
function snippet(text) { let d = null; try { d = JSON.parse(text); } catch { d = null; } return ZLLM.errMsg(d, text, "").replace(/\s+/g, " ").slice(0, 200); }
function pathOf(url) { return String(url || "").replace(/^https?:\/\/[^/]+/i, "") || "/"; }

/* half a second of silence, 16 kHz mono PCM */
function silentWav() { const n = Math.round(S.RATE / 2) * 2; return Buffer.concat([S.wavHeader(n), Buffer.alloc(n)]); }

/* one key. o: {provider (Pool.profile), key (plaintext), model, sttModel, fetch, steps: ["models","chat","stt"], catalogStt}
   → {ok, steps: [{step, ok, skipped, ms, status, path, count, kind, fa, detail}]} */
async function testKey(o) {
  const F = o.fetch, prof = o.provider, base = prof.base, key = o.key, steps = o.steps || ["models", "chat", "stt"];
  const H = Object.assign({}, prof.headers || {}, key ? { Authorization: "Bearer " + key } : {});
  const out = [], scrub = (t) => (key ? String(t || "").split(key).join("…") : String(t || ""));
  const run = async (step, fn) => {
    const t0 = Date.now();
    try { const r = await fn(); out.push(Object.assign({ step, ok: true, ms: Date.now() - t0 }, r)); }
    catch (e) {
      const c = e && e.skipped ? null : classify(e && e.status, e && e.text, e);
      out.push(c ? { step, ok: false, ms: Date.now() - t0, status: (e && e.status) || 0, path: pathOf(e && e.url), kind: c.kind, fa: c.fa, detail: scrub(snippet(e && e.text) || String((e && e.message) || "").slice(0, 200)) }
        : { step, ok: false, skipped: true, ms: 0, fa: e.fa });
    }
  };
  const httpErr = (res, txt, url) => Object.assign(new Error("HTTP " + res.status), { status: res.status, text: txt, url });
  const netErr = (e, url) => Object.assign(new Error(String((e && e.message) || e)), { status: 0, text: String((e && e.message) || e), url, timeout: !!(e && e.timeout) });
  let models = [];
  if (steps.includes("models")) await run("models", async () => {
    const r = await ZMOD.fetchModels({ base, key, type: prof.type, headers: prof.headers }, { fetch: F });
    models = ZMOD.withExtras(base, ZMOD.parseModels(r.data));
    return { status: r.status, path: pathOf(r.url), count: models.length, fa: models.length ? "لیست مدل‌ها برگشت: " + models.length.toLocaleString("fa-IR") + " مدل." : "پاسخ داد ولی لیست مدلی نداشت." };
  });
  const model = o.model || (ZLLM.PRESETS[prof.id] && ZLLM.PRESETS[prof.id].tr) || models.find((m) => ZMOD.caps(m).text) || "";
  if (steps.includes("chat")) await run("chat", async () => {
    if (!model) throw Object.assign(new Error("no model"), { skipped: true, fa: "مدلی برای تست گفتگو مشخص نیست؛ یک مدل انتخاب کنید." });
    const url = base.replace(/\/+$/, "") + "/chat/completions", body = { model: ZMOD.bare(model), max_tokens: 5, messages: [{ role: "user", content: "Reply with: OK" }] };
    const send = async (b) => { let res, txt; try { res = await F(url, { method: "POST", headers: Object.assign({ "Content-Type": "application/json" }, H), body: JSON.stringify(b) }); txt = await res.text(); } catch (e) { throw netErr(e, url); } return { res, txt }; };
    let { res, txt } = await send(body);
    if (res.status === 400) { const b2 = Object.assign({}, body); delete b2.max_tokens; ({ res, txt } = await send(b2)); }
    if (!res.ok) throw httpErr(res, txt, url);
    let answer = ""; try { answer = ZLLM.contentOf(JSON.parse(txt), txt).trim().slice(0, 30); } catch { answer = ""; }
    return { status: res.status, path: pathOf(url), model: ZMOD.bare(model), fa: "گفتگو با «" + ZMOD.bare(model) + "» کار می‌کند" + (answer ? " (پاسخ: " + answer + ")" : "") + "." };
  });
  const sttModel = o.sttModel || o.catalogStt || STT_DEFAULT[prof.id] || models.find((m) => ZMOD.caps(m).stt && !/tts/i.test(m)) || "";
  if (steps.includes("stt")) await run("stt", async () => {
    if (!sttModel) throw Object.assign(new Error("no stt"), { skipped: true, fa: "مدل گفتار به متن برای این سرویس مشخص نیست؛ این مرحله اجرا نشد." });
    const ds = ZMOD.isDsAsr(sttModel), url = ds ? ZMOD.dsAsrUrl(base) : base.replace(/\/+$/, "") + "/audio/transcriptions";
    const fd = new FormData();
    fd.append("file", new Blob([silentWav()], { type: "audio/wav" }), "probe.wav");
    if (!ds) { fd.append("model", sttModel); fd.append("response_format", "json"); }
    let res, txt;
    try { res = await F(url, { method: "POST", headers: H, body: fd }); txt = await res.text(); } catch (e) { throw netErr(e, url); }
    if (!res.ok) throw httpErr(res, txt, url);
    return { status: res.status, path: pathOf(url), model: sttModel, fa: "گفتار به متن با «" + sttModel + "» کار می‌کند." };
  });
  const real = out.filter((s) => !s.skipped);
  return { ok: real.length > 0 && real.every((s) => s.ok), model: model ? ZMOD.bare(model) : "", sttModel, steps: out };
}

/* the panel's test of one saved key (and optional model): decrypt, run, note the outcome on the key.
   app: the App (settings.pool / catalog, fetch) → {key: keyView, provider, result} */
async function testSavedKey(app, keyId, o = {}) {
  const pool = app.settings.pool, row = pool.keyRow(keyId);
  if (!row) throw new Error("چنین کلیدی نیست.");
  const prov = pool.profile(row.provider_id);
  if (!prov || !prov.base) throw new Error("سرویس این کلید آدرس پایه ندارد.");
  const key = pool.dec(row.secret);
  if (!key) throw new Error("این کلید با کلید اصلی فعلی باز نشد؛ دوباره واردش کنید.");
  const cat = app.settings.catalog ? app.settings.catalog.list("stt").map((e) => app.settings.catalog.targets(e)).flat().find((t) => t.provider === row.provider_id) : null;
  const base = o.fetch || app.fetch || globalThis.fetch, tmo = prov.timeoutMs || 20000;
  /* the provider timeout (20 s when none) — a hanging service must not hold the panel */
  const F = async (url, init) => {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), tmo);
    try { return await base(url, Object.assign({}, init, { signal: ctl.signal })); }
    catch (e) { if (ctl.signal.aborted) throw Object.assign(new Error("ETIMEDOUT after " + Math.round(tmo / 1000) + " s"), { timeout: true }); throw e; }
    finally { clearTimeout(t); }
  };
  const result = await testKey({ provider: prov, key, model: o.model, sttModel: o.sttModel, catalogStt: cat ? cat.model : "", fetch: F, steps: o.steps });
  /* the outcome on the key: a failure is its last error (an invalid key is disabled by the pool's rules); success → ok */
  /* only what is about the key itself is noted (a missing STT route is not the key's fault) */
  const bad = result.steps.find((s) => !s.ok && !s.skipped && ["invalid_key", "quota", "rate_limit", "forbidden", "region"].includes(s.kind));
  if (bad) pool.note(row.id, { ok: false, status: bad.status, text: bad.detail || bad.fa, model: result.model, ms: bad.ms });
  else if (result.steps.some((s) => s.ok && (s.step === "models" || s.step === "chat"))) pool.note(row.id, { ok: true, status: 200, model: result.steps.some((s) => s.step === "chat" && s.ok) ? result.model : "", ms: result.steps.reduce((a, s) => a + (s.ms || 0), 0) });
  return { key: pool.keyView(pool.keyRow(row.id)), provider: row.provider_id, result };
}

/* every enabled key of every enabled provider, `limit` at a time → [{key, provider, result} | {key, provider, error}] */
async function testAll(app, o = {}) {
  const pool = app.settings.pool, limit = Math.max(1, Math.min(8, o.limit || 4));
  const provs = pool.list().filter((p) => p.enabled && p.effectiveBase).map((p) => p.id);
  const keys = pool.allKeys().filter((k) => k.enabled && provs.includes(k.provider) && (!o.provider || k.provider === o.provider));
  const out = new Array(keys.length);
  let i = 0;
  const worker = async () => {
    while (i < keys.length) {
      const j = i++, k = keys[j];
      try { out[j] = await testSavedKey(app, k.id, { fetch: o.fetch, steps: o.steps }); }
      catch (e) { out[j] = { key: k, provider: k.provider, error: String((e && e.message) || e) }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, keys.length) }, worker));
  return out;
}

module.exports = { classify, testKey, testSavedKey, testAll, silentWav, STT_DEFAULT };
