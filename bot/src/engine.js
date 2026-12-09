/* The translation engine shared by the chat flow and the HTTP API: one file = one zf-jobs job, translated with the app's
   pipeline (zf-llm translateTexts → ID protocol, the app's prompt and line rules, faBreak + faNormalize, optional zf-fa
   «یکدست‌سازی»). A global semaphore keeps at most `max_parallel` files translating on the whole bot.
   Models come from the catalog (catalog.js) and keys from the provider pool (pool.js): each request tries the entry's
   model and then its fallbacks, which may be on other providers, each with that provider's usable keys in the order of
   its rotation strategy; the pool records every answer on the key that served it. */
"use strict";
const { ZTR, ZFJ, ZLLM, zfa } = require("./shared");
const gloss = require("./gloss");

function noKeyError(t) {
  const e = new ZLLM.ApiError("سرویس «" + (t.provider || "?") + "» کلید آماده‌ای برای مدل «" + (t.model || "?") + "» ندارد.", "no usable key: " + (t.provider || "") + "|" + (t.model || ""), 503);
  e.config = true;
  return e;
}

/* at most n at once; waiting work leaves the queue by priority (higher first: a plan's «priority in the queue»), then in
   the order it came */
class Semaphore {
  constructor(n) { this.n = n; this.busy = 0; this.q = []; this.seq = 0; }
  setLimit(n) { this.n = Math.max(1, n | 0); this.pump(); }
  pump() {
    while (this.busy < this.n && this.q.length) {
      let b = 0;
      for (let i = 1; i < this.q.length; i++) if (this.q[i].p > this.q[b].p) b = i;
      this.busy++; this.q.splice(b, 1)[0].r();
    }
  }
  async use(fn, prio) {
    await new Promise((r) => { this.q.push({ r, p: Number(prio) || 0, s: this.seq++ }); this.pump(); });
    try { return await fn(); } finally { this.busy--; this.pump(); }
  }
  get waiting() { return this.q.length; }
}
/* an error worth another try of the whole model chain (llm_retries): rate limit, server error, dropped connection */
function passing(e) { return !!e && e.status !== -1 && !e.config && !e.quota && (e.status === 429 || e.status >= 500 || e.status === 0); }

class Engine {
  /* isAdmin(uid): admins see every catalog entry */
  constructor({ store, settings, fetch: f, log = () => {}, isAdmin }) {
    this.store = store; this.settings = settings; this.fetch = f; this.log = log; this.isAdmin = isAdmin || (() => false);
    this.sem = new Semaphore(Number(settings.get("max_parallel")) || 4);
    this.prefs = new ZLLM.Prefs();   // what each model refused (JSON mode, max_tokens, thinking switch), shared by all jobs
    this.rules = ZTR.rules(null, {}); // the app's defaults: 2 lines × 42 characters, 17 characters a second
    this.retryDelayMs = 3000;         // the wait before the n-th extra try (× n) of llm_retries
  }
  get pool() { return this.settings.pool; }
  get catalog() { return this.settings.catalog; }
  cooldownMs() { return this.pool.cooldownMs(); }
  /* each provider key: {id, provider, n, label, mask, state: "ok" | "cooling" | "disabled", until (ms), reason,
     error: {at, status, msg} | null, okAt, enabled, capped, today} — never the key */
  keyStates() {
    const seen = {};
    return this.pool.allKeys().map((k) => Object.assign({}, k, { n: (seen[k.provider] = (seen[k.provider] || 0) + 1) }));
  }
  /* the translation models user `uid` may choose (enabled catalog entries of role translate it can see), old shape + description */
  models(uid) {
    const admin = uid == null || this.isAdmin(uid);
    return this.catalog.forUser("translate", uid, admin).map((e) => ({ id: e.id, title: e.title, description: e.description, provider: e.provider, model: e.model, mult: e.mult, fallbacks: e.fallbacks }));
  }
  /* catalog id → the entry; an unknown (or hidden) id → the default model → the first one */
  model(id, uid) {
    const all = this.models(uid);
    return all.find((m) => m.id === id) || all.find((m) => m.id === this.settings.get("default_model")) || all[0] || null;
  }
  /* one provider + model → what ZLLM.chat takes ({base, key: [usable keys in order], headers, fb}) or null (no usable key) */
  profileFor(provider, model) {
    const p = this.pool.profile(provider);
    if (!p || !p.enabled || !p.base) return null;
    const ks = this.pool.usable(provider, model);
    if (!ks.length) return null;
    return { base: p.base, key: ks.map((k) => k.key), ids: ks.map((k) => k.id), headers: p.headers, type: p.type, fb: [] };
  }
  /* a catalog entry → the first provider/model of its chain that has a usable key */
  profile(m) {
    if (!m) return null;
    for (const t of this.catalog.targets(m)) { if (this.pool.ready(t.provider, t.model)) { const p = this.pool.profile(t.provider); return { base: p.base, provider: t.provider, model: t.model }; } }
    return null;
  }
  ready(modelId, uid) { return !!this.profile(this.model(modelId, uid)); }
  /* one chat request for catalog entry `m`: its model, then each fallback (any provider), each with that provider's key
     pool (a key refused with 401/403 is disabled by the pool and the next key is tried). st: {skip: Set, used} shared by a
     job, so a target that failed for a lasting reason (key, quota, missing model) is not tried again in that job. */
  async ask(m, body, f, st) {
    st = st || { skip: new Set() };
    const retries = Math.max(0, Math.min(5, Number(st.retries) || 0));
    for (let a = 0; ; a++) {
      try { return await this.askOnce(m, body, f, st); }
      catch (e) {
        if (a >= retries || !passing(e)) throw e;
        this.log("retry " + (a + 1) + "/" + retries + " of", m && m.id, "after:", e && (e.raw || e.message));
        await new Promise((r) => { const t = setTimeout(r, this.retryDelayMs * (a + 1)); if (t.unref) t.unref(); });
      }
    }
  }
  async askOnce(m, body, f, st) {
    if (!st.skip) st.skip = new Set();
    const list = this.catalog.targets(m);
    let last = null;
    for (let i = 0; i < list.length; i++) {
      const t = list[i], tk = t.provider + "|" + t.model;
      if (st.skip.has(tk)) continue;
      let prev = "", tries = 0, failed = null;
      while (tries++ < 6) {
        const prof = this.profileFor(t.provider, t.model);
        if (!prof) { failed = failed || noKeyError(t); break; }
        const ids = prof.ids.join(",");
        if (ids === prev) break; // the same keys again: nothing would change
        prev = ids;
        try {
          const r = await ZLLM.chat(prof, Object.assign({}, body, { model: t.model }), Object.assign({
            fetch: this.pool.fetchFor(t.provider, this.fetch), prefs: this.prefs, dead: {},
            onRetry: (e) => this.log("retry", t.provider, t.model, e && (e.raw || e.fa))
          }, f));
          st.used = t;
          return r;
        } catch (e) {
          if (e && e.status === -1) throw e; // cancelled
          failed = e;
          if (!(e && (e.status === 401 || e.status === 403))) break;
        }
      }
      last = failed || last;
      if (last && (last.config || last.quota || [401, 402, 403, 404].includes(last.status))) st.skip.add(tk);
      if (i < list.length - 1) this.log("model fallback:", tk, "failed (" + ((last && (last.raw || last.message)) || "?") + "); next:", list[i + 1].provider + "|" + list[i + 1].model);
    }
    throw last || noKeyError(list[0] || {});
  }
  /* cues: [{start, end, original, spk?}] · o: {model (id), tone, style, profanity, sdh, seriesId, userId, normalize, context,
     glossary (extra lines), lang (target code, default fa), langName (the name the model reads), rtl, rules ({cpl, lines,
     cps, minDur, maxDur}: a line-rule profile; default the app's), review (a second pass by a senior editor),
     conf (planconf.js llm(): {review: catalog id of the review model, temperature, noThink, retries, size, priority})}
     → {out: [fitted line | the source line when untranslated], translated, reviewed, usage, usd, model, provider} ; onProgress(done, total) */
  async translate(cues, o, onProgress, cancelled) {
    const m = this.model(o.model), C = o.conf || {};
    if (!this.profile(m)) { const e = new ZLLM.ApiError("سرویس ترجمه هنوز راه‌اندازی نشده (کلید مدل تنظیم نیست).", "no provider key", 503); e.config = true; throw e; }
    const st = { skip: new Set(), used: null, retries: C.retries };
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
    const R = o.rules ? ZTR.rules(null, o.rules) : this.rules, faTgt = ZLLM.isFaTarget(o.lang), normalize = o.normalize !== false && faTgt;
    const tq = { lang: o.lang || "fa", langName: o.langName, rtl: o.rtl };
    const fit = (t) => { let x = ZLLM.fit(t, R, tq.lang); if (normalize) { try { x = zfa().normalize(x); } catch { /* keep the line as fitted */ } } return x; };
    const tune = (b) => (C.temperature != null ? Object.assign({}, b, { temperature: C.temperature }) : b);
    const nt = C.noThink != null ? { noThink: C.noThink } : {};
    const ask = (body, f) => this.ask(m, tune(body), Object.assign({}, f, nt), st);
    await this.sem.use(() => ZFJ.translateJob(job, {
      translate: async (texts, _job, prog) => {
        const r = await ZLLM.translateTexts(texts, job.segments, Object.assign({
          model: m.model, tone: o.tone, style: o.style, glossary, chars: parts.chars, pairs: parts.pairs, context: o.context, profanity: o.profanity, sdh: o.sdh, rules: R,
          size: C.size || undefined, noThink: C.noThink,
          onProgress: (d, n) => { prog(d, n); if (onProgress) onProgress(d, n); },
          cancelled, ask
        }, tq));
        usage.in += r.usage.in; usage.out += r.usage.out;
        return r.out;
      },
      fit
    }), C.priority);
    const usd0 = ZLLM.usd(m.model, usage, this.settings.get("model_prices") || []);
    if (job.st !== "done") { const e = job.error || new Error(job.msg || "failed"); e.usage = usage; e.usd = usd0; e.model = m.model; throw e; }
    /* never an empty subtitle: a line the model left untranslated keeps its source text (still counted as untranslated in
       `translated`, so it is not charged) */
    let out = job.segments.map((s) => String(s.text || "") || String(s.original || ""));
    let reviewed = 0;
    if (o.review) {
      const done = job.segments.map((s) => String(s.text || ""));
      try {
        /* the review model of the plan / user / settings (planconf.js); the translation model when none */
        const rm = C.review && C.review !== m.id ? this.model(C.review) : m, stR = rm === m ? st : { skip: new Set(), retries: C.retries };
        const askR = rm === m ? ask : (body, f) => this.ask(rm, tune(body), Object.assign({}, f, nt), stR);
        const rv = await this.sem.use(() => ZLLM.reviewTexts(cues.map((c) => c.original), done, Object.assign({ ask: askR, model: rm.model, glossary, rules: R, tone: o.tone, cancelled, onProgress: o.onReview }, tq)), C.priority);
        usage.in += rv.usage.in; usage.out += rv.usage.out;
        rv.out.forEach((t, i) => { if (done[i] && t !== done[i]) { out[i] = fit(t); reviewed++; } });
      } catch (e) { if (e && e.status === -1) throw e; this.log("review failed:", e && (e.raw || e.message)); }
    }
    const used = st.used || { provider: m.provider, model: m.model };
    return { out, translated: job.lines, reviewed, usage, usd: ZLLM.usd(used.model, usage, this.settings.get("model_prices") || []), model: used.model, provider: used.provider };
  }
  /* who speaks each cue (ZLLM.labelSpeakers) with catalog entry modelId → {ids, ok, usage} */
  async speakers(cues, modelId, cancelled, onProgress, conf) {
    const m = this.model(modelId), C = conf || {};
    if (!this.profile(m)) return { ids: cues.map(() => ""), ok: false, usage: { in: 0, out: 0 } };
    const st = { skip: new Set(), retries: C.retries }, nt = C.noThink != null ? { noThink: C.noThink } : {};
    const r = await this.sem.use(() => ZLLM.labelSpeakers(cues, { ask: (b, f) => this.ask(m, b, Object.assign({}, f, nt), st), model: m.model, cancelled, onProgress }), C.priority);
    return Object.assign(r, { model: m.id });
  }
}

module.exports = { Engine, Semaphore, passing };
