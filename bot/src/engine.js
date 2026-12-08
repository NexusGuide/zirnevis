/* The translation engine shared by the chat flow and the HTTP API: one file = one zf-jobs job, translated with the app's
   pipeline (zf-llm translateTexts → ID protocol, the app's prompt and line rules, faBreak + faNormalize, optional zf-fa
   «یکدست‌سازی»). A global semaphore keeps at most `max_parallel` files translating on the whole bot. */
"use strict";
const { ZTR, ZFJ, ZLLM, zfa } = require("./shared");
const gloss = require("./gloss");
const { mask } = require("./secrets");

/* the key of an Authorization: Bearer header (object or Headers) */
function bearer(h) {
  if (!h) return "";
  const v = typeof h.get === "function" ? h.get("authorization") : h.Authorization || h.authorization || "";
  const m = /^Bearer\s+(\S+)/i.exec(String(v || ""));
  return m ? m[1] : "";
}

class Semaphore {
  constructor(n) { this.n = n; this.busy = 0; this.q = []; }
  setLimit(n) { this.n = Math.max(1, n | 0); this.pump(); }
  pump() { while (this.busy < this.n && this.q.length) { this.busy++; this.q.shift()(); } }
  async use(fn) {
    await new Promise((r) => { this.q.push(r); this.pump(); });
    try { return await fn(); } finally { this.busy--; this.pump(); }
  }
  get waiting() { return this.q.length; }
}

class Engine {
  constructor({ store, settings, fetch: f, log = () => {} }) {
    this.store = store; this.settings = settings; this.fetch = f; this.log = log;
    this.sem = new Semaphore(Number(settings.get("max_parallel")) || 4);
    this.prefs = new ZLLM.Prefs();   // what each model refused (JSON mode, max_tokens, thinking switch), shared by all jobs
    this.dead = {};                  // keys that ran out: key → ms (zf-llm skips them); revived after key_cooldown_min
    this.keyErr = {};                // key → {at, status, msg}: the last error a provider answered for that key
    this.keyOk = {};                 // key → ms of its last good answer
    this.rules = ZTR.rules(null, {}); // the app's defaults: 2 lines × 42 characters, 17 characters a second
    /* every model call goes through here so the panel can show each key's last error */
    this.keyFetch = async (url, init) => {
      const F = this.fetch || globalThis.fetch, res = await F(url, init), key = bearer(init && init.headers);
      if (key) {
        if (res.ok) this.keyOk[key] = Date.now();
        else { let t = ""; try { t = await res.clone().text(); } catch { /* no body */ } this.noteKey(key, { status: res.status, raw: t }); }
      }
      return res;
    };
  }
  cooldownMs() { const n = Number(this.settings.get("key_cooldown_min")); return (Number.isFinite(n) && n > 0 ? n : 60) * 60000; }
  /* drop the keys whose cooldown is over (they get tried again) → the dead map zf-llm reads */
  reviveDead(now = Date.now()) {
    const cd = this.cooldownMs();
    for (const k of Object.keys(this.dead)) if (now - this.dead[k] >= cd) delete this.dead[k];
    return this.dead;
  }
  noteKey(key, e) {
    const raw = String((e && (e.raw || e.fa || e.message)) || "").replace(/\s+/g, " ").replace(key, "…").slice(0, 160);
    this.keyErr[key] = { at: Date.now(), status: (e && e.status) || 0, msg: raw };
  }
  /* each provider key: {provider, mask, state: "ok" | "cooling", until (ms), error: {at, status, msg} | null, okAt} — never the key */
  keyStates(now = Date.now()) {
    this.reviveDead(now);
    const cd = this.cooldownMs(), P = this.settings.providers(), out = [];
    const add = (provider, field) => ZLLM.keysOf(field).forEach((k, i) => out.push({
      provider, n: i + 1, mask: mask(k), state: this.dead[k] ? "cooling" : "ok", until: this.dead[k] ? this.dead[k] + cd : 0,
      error: this.keyErr[k] || null, okAt: this.keyOk[k] || 0
    }));
    for (const p of Object.keys(P)) if (P[p] && P[p].key) add(p, P[p].key);
    const sc = this.settings.sttCustom ? this.settings.sttCustom() : {};
    if (sc && sc.key) add("sttcustom", sc.key);
    return out;
  }
  models() { return (this.settings.get("models") || []).filter((m) => m && m.id && m.model); }
  model(id) {
    const all = this.models();
    return all.find((m) => m.id === id) || all.find((m) => m.id === this.settings.get("default_model")) || all[0] || null;
  }
  /* a model entry → {base, key, fb} or null when its provider has no key yet */
  profile(m) {
    if (!m) return null;
    const p = this.settings.providers()[m.provider] || {}, preset = ZLLM.PRESETS[m.provider];
    const base = p.base || (preset && preset.base) || "";
    if (!base || !ZLLM.keysOf(p.key).length) return null;
    return { base, key: p.key, fb: Array.isArray(m.fb) ? m.fb : [] };
  }
  ready(modelId) { return !!this.profile(this.model(modelId)); }
  /* cues: [{start, end, original}] · o: {model (id), tone, style, profanity, seriesId, userId, normalize, context, glossary (extra lines)}
     → {out: [fitted fa | the source line when untranslated], translated, usage, usd, model, provider} ; onProgress(done, total) */
  async translate(cues, o, onProgress, cancelled) {
    const m = this.model(o.model), prof = this.profile(m);
    if (!prof) { const e = new ZLLM.ApiError("سرویس ترجمه هنوز راه‌اندازی نشده (کلید مدل تنظیم نیست).", "no provider key", 503); e.config = true; throw e; }
    this.sem.setLimit(Number(this.settings.get("max_parallel")) || 4);
    let series = null;
    if (o.seriesId) {
      const row = this.store.get("SELECT * FROM series WHERE id=? AND user_id=?", o.seriesId, o.userId);
      if (row) series = { glossary: row.glossary, chars: JSON.parse(row.chars || "[]"), pairs: JSON.parse(row.pairs || "[]") };
    }
    const parts = gloss.promptParts(series);
    const extra = Array.isArray(o.glossary) ? o.glossary : gloss.glossLines(o.glossary || "");
    const glossary = parts.glossary.concat(extra.filter((l) => String(l).indexOf("=") > 0));
    const job = ZFJ.createJob({ key: o.key || "", name: o.name || "", segments: cues.map((c) => ({ start: c.start, end: c.end, original: c.original, text: "", spk: c.spk })) });
    const usage = { in: 0, out: 0 };
    const R = this.rules, normalize = o.normalize !== false;
    const fit = (t) => { let x = ZLLM.fit(t, R); if (normalize) { try { x = zfa().normalize(x); } catch { /* keep the line as fitted */ } } return x; };
    await this.sem.use(() => ZFJ.translateJob(job, {
      translate: async (texts, _job, prog) => {
        const r = await ZLLM.translateTexts(texts, job.segments, {
          model: m.model, tone: o.tone, style: o.style, glossary, chars: parts.chars, pairs: parts.pairs, context: o.context, profanity: o.profanity, rules: R,
          onProgress: (d, n) => { prog(d, n); if (onProgress) onProgress(d, n); },
          cancelled,
          ask: (body, f) => ZLLM.chat(prof, body, Object.assign({ fetch: this.keyFetch, prefs: this.prefs, dead: this.reviveDead(), onRetry: (e) => this.log("retry", m.model, e.raw || e.fa) }, f))
        });
        usage.in += r.usage.in; usage.out += r.usage.out;
        return r.out;
      },
      fit
    }));
    const usd = ZLLM.usd(m.model, usage, this.settings.get("model_prices") || []);
    if (job.st !== "done") { const e = job.error || new Error(job.msg || "failed"); e.usage = usage; e.usd = usd; e.model = m.model; throw e; }
    /* never an empty subtitle: a line the model left untranslated keeps its source text (still counted as untranslated in
       `translated`, so it is not charged) */
    const out = job.segments.map((s) => String(s.text || "") || String(s.original || ""));
    return { out, translated: job.lines, usage, usd, model: m.model, provider: m.provider };
  }
}

module.exports = { Engine, Semaphore };
