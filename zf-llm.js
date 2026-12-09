/* zf-llm.js — DOM-free calls to the translation models of «زیرنویس» (DeepSeek, OpenAI and any OpenAI-compatible service,
   Gemini through its OpenAI-compatible endpoint, Groq, OpenRouter), shared by the web app (window.ZLLM) and the Telegram bot
   (module.exports). Nothing here touches the page or storage; the network goes through an injectable fetch.
   The rules are the ones the page uses (index.html apiCall0x / withRetry / chatCallFull / trAsk / trBatchIds / trIds /
   translateSeq), moved here so both can share them:
   - PRESETS: ready-made providers (base URL + default translation model)
   - request building: chatRequest() (Authorization, JSON mode, max_tokens, «بدون فکر کردن» switches per model family)
   - answers: contentOf(), usageOf(), mapError() (ApiError with .quota / .ovl / .noAudio, using ZFC.quotaHit / ZFC.ovlHit)
   - chat(): one request with key rotation (several keys), retries (429 / 5xx / dropped connection), busy-model fallbacks and
     the 400 fallbacks (a refused thinking switch, response_format or max_tokens is remembered per model and sent without it)
   - the subtitle prompt (TONES, FA_CRAFT, TR_CUES from zf-prompt.js, ZTR.ID_PROMPT) and translateTexts(): the ID protocol in batches of 40 with
     previous / fixed / next context, halves on a cut answer, missing ids asked again alone, English leaks asked again
   - PRICES + usd(): a rough cost of a request from its token usage (list prices, USD per million tokens) */
(function (root) {
  "use strict";
  var ZFC = root.ZFC || (typeof require === "function" ? require("./zf-core.js") : null);
  var ZTR = root.ZTR || (typeof require === "function" ? require("./zf-tr.js") : null);
  var ZPR = root.ZPR || (typeof require === "function" ? require("./zf-prompt.js") : null);

  var PRESETS = {
    deepseek: { name: "DeepSeek", base: "https://api.deepseek.com", tr: "deepseek-v4-pro" },
    openai: { name: "OpenAI", base: "https://api.openai.com/v1", tr: "gpt-4o-mini" },
    gemini: { name: "Gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai", tr: "gemini-3.5-flash" },
    groq: { name: "Groq", base: "https://api.groq.com/openai/v1", tr: "llama-3.3-70b-versatile" },
    openrouter: { name: "OpenRouter", base: "https://openrouter.ai/api/v1", tr: "google/gemini-2.5-flash" }
  };

  /* ---------- errors ---------- */
  function ApiError(fa, raw, status, retryMs) { this.fa = fa; this.raw = raw; this.status = status; this.retryMs = retryMs || 0; this.message = fa; }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;
  ApiError.prototype.name = "ApiError";
  var NET_FA = "اتصال به سرویس‌دهنده برقرار نشد. Base URL و اینترنت را بررسی کنید.";
  function toFa(n) { return String(n).replace(/\d/g, function (d) { return "۰۱۲۳۴۵۶۷۸۹"[+d]; }); }
  function faForStatus(status) {
    if (status === 401) return "کلید API پذیرفته نشد (۴۰۱). کلید را بررسی کنید.";
    if (status === 403) return "دسترسی رد شد (۴۰۳). این کلید اجازهٔ این مدل یا این کار را ندارد.";
    if (status === 404) return "آدرس یا مدل پیدا نشد (۴۰۴). Base URL و نام مدل را بررسی کنید؛ شاید سرویس‌دهنده این مسیر را ندارد.";
    if (status === 400) return "سرویس‌دهنده درخواست را نپذیرفت (۴۰۰). شاید این مدل این نوع ورودی را پشتیبانی نمی‌کند.";
    if (status === 429) return "محدودیت تعداد درخواست یا سهمیه (۴۲۹). کمی بعد دوباره امتحان کنید.";
    if (status >= 500) return "سرور سرویس‌دهنده خطا داد. کمی بعد دوباره امتحان کنید.";
    return "خطا در ارتباط با سرویس‌دهنده (" + toFa(status) + ").";
  }
  function errMsg(data, txt, fallback) {
    if (data && data.error) {
      if (typeof data.error === "string") return data.error;
      if (data.error.message) return String(data.error.message);
    }
    if (data && (data.message || data.detail)) return String(data.message || (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)));
    return (txt || "").slice(0, 600) || fallback || "";
  }
  function header(h, name) {
    if (!h) return "";
    if (typeof h.get === "function") return h.get(name) || "";
    var k = Object.keys(h).filter(function (x) { return x.toLowerCase() === name.toLowerCase(); })[0];
    return k ? String(h[k]) : "";
  }
  /* a failed answer → ApiError, by the page's rules: busy model (.ovl), out of credit / quota / refused key (.quota),
     no audio (.noAudio), 413, else the status's Persian text. `model` names the busy model in the message. */
  function mapError(status, txt, headers, model, audioReq) {
    var data = null; try { data = JSON.parse(txt); } catch (e) { /* not JSON */ }
    var msg = errMsg(data, txt, ""), ra = parseFloat(header(headers, "retry-after")) || 0, big = msg + " " + String(txt || "").slice(0, 1500);
    if (ZFC.ovlHit(status, big)) {
      var oe = new ApiError((model ? "مدل «" + model + "»" : "مدل") + " الان شلوغ است (" + toFa(status) + "، high demand). کمی بعد دوباره امتحان کنید.", "HTTP " + status + ": " + msg, status, ra * 1000);
      oe.ovl = true; oe.model = model || ""; return oe;
    }
    var tx6 = msg + " " + String(txt || "").slice(0, 600);
    if (((status === 400 || status === 422) && /input_audio|audio input|does not support audio|unknown variant/i.test(tx6) && /input_audio|audio/i.test(tx6)) || (audioReq && ZFC.audioRefusal(status, tx6))) {
      var ae = new ApiError("این مدل صدا نمی‌پذیرد.", "HTTP " + status + ": " + msg, status); ae.noAudio = true; return ae;
    }
    if (status === 413) return new ApiError("سرویس‌دهنده این درخواست را بزرگ‌تر از حد مجازش دانست (۴۱۳).", "HTTP 413: " + msg, 413);
    var he = new ApiError(faForStatus(status), "HTTP " + status + ": " + msg, status, ra * 1000);
    if (ZFC.quotaHit(status, big)) he.quota = true;
    return he;
  }

  /* ---------- request ---------- */
  function cleanTok(v) { return String(v || "").replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00A0]/g, "").trim(); }
  /* several keys in one field ("sk-a, sk-b") */
  function keysOf(raw) { return (Array.isArray(raw) ? raw : cleanTok(raw).split(/[\s,،;]+/)).map(cleanTok).filter(Boolean); }
  function bareModel(m) { return String(m || "").toLowerCase().replace(/^.*\//, ""); }
  /* OpenRouter-style ids ("vendor/model") take one switch: reasoning: { effort } */
  function routerThink(model, o) {
    if (!o || String(model || "").indexOf("/") < 0) return o;
    var e = o.reasoning_effort || (o.thinking && o.thinking.type === "disabled" ? "none" : null);
    return e ? { reasoning: { effort: e } } : o;
  }
  /* «بدون فکر کردن»: reasoning models spend 2-5x the answer's tokens thinking, which translation rarely needs */
  function thinkParams(model, bad) {
    var m = bareModel(model);
    if (!m || (bad && bad[m])) return null;
    var o = null;
    if (/^gpt-6|^gpt-5\.[1-9]/.test(m)) o = { reasoning_effort: "none" };
    else if (/^gpt-5(-mini|-nano)?(-\d{4}-\d\d-\d\d)?$/.test(m)) o = { reasoning_effort: "minimal" };
    else if (/^o\d/.test(m)) o = { reasoning_effort: "low" };
    else if (/^deepseek-(flash|v4)/.test(m)) o = { thinking: { type: "disabled" } };
    else if (/^gemini-2\.5-flash/.test(m)) o = { reasoning_effort: "none" };
    else if (/^gemini-2\.5-pro/.test(m)) o = { reasoning_effort: "low" };
    else if (/^gemini-[3-9]/.test(m) && !/transcribe|tts|live|image/.test(m)) o = { reasoning_effort: "minimal" };
    return routerThink(model, o);
  }
  /* thinking left on: DeepSeek V4 defaults to "high" effort; "low" gave the same translation quality in tests */
  function thinkOnParams(model, bad) {
    var m = bareModel(model);
    if (!m || (bad && bad[m])) return null;
    return routerThink(model, /^deepseek-(flash|v4)/.test(m) ? { thinking: { type: "enabled" }, reasoning_effort: "low" } : null);
  }
  function thinkingOn(model, noThink) { var m = bareModel(model); return !noThink || !!thinkOnParams(model) || /^o\d|^gpt-5|reason|-r1|thinking|^qwq/.test(m); }
  /* memo of what each model refused (shared across calls): think, rf (response_format), mt (max_tokens), mct (wants max_completion_tokens),
     nt (temperature) */
  function Prefs() { this.think = {}; this.m = {}; }
  Prefs.prototype.of = function (model) { var k = bareModel(model); return this.m[k] = this.m[k] || {}; };
  /* prof: { base, key, headers? } · body: chat body · o: { json, maxTok, noThink (default true), prefs } → { url, init } */
  function chatRequest(prof, body, o) {
    o = o || {};
    var prefs = o.prefs || new Prefs(), P = prefs.of(body.model), b = Object.assign({}, body);
    /* reasoning models take only the default temperature (ZTR.noTemp); a model that refused one is remembered (P.nt) */
    if (b.temperature != null && (P.nt || ZTR.noTemp(b.model))) delete b.temperature;
    if (o.json && !P.rf) b.response_format = { type: "json_object" };
    if (o.maxTok && !P.mt) { if (P.mct) b.max_completion_tokens = o.maxTok; else b.max_tokens = o.maxTok; }
    var tp = o.noThink === false ? thinkOnParams(b.model, prefs.think) : thinkParams(b.model, prefs.think);
    if (tp && !o.plain) Object.assign(b, tp);
    var h = Object.assign({ "Content-Type": "application/json", Authorization: "Bearer " + cleanTok(o.key != null ? o.key : keysOf(prof.key)[0] || "") }, prof.headers || {});
    if (/openrouter\.ai/i.test(prof.base || "")) { h["HTTP-Referer"] = h["HTTP-Referer"] || "https://nexusguide.github.io/zirnevis/"; h["X-Title"] = h["X-Title"] || "Zirnevis"; }
    return { url: cleanTok(prof.base).replace(/\/+$/, "") + "/chat/completions", init: { method: "POST", headers: h, body: JSON.stringify(b) }, thinking: !!(tp && !o.plain) };
  }
  function contentOf(data, txt) {
    var c = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (Array.isArray(c)) c = c.map(function (p) { return typeof p === "string" ? p : (p && p.text) || ""; }).join("");
    if (typeof c !== "string") throw new ApiError("پاسخ مدل خالی یا ناشناخته بود.", String(txt || "").slice(0, 600), 200);
    return c;
  }
  function usageOf(data) {
    var u = (data && (data.usage || data.usageMetadata)) || {};
    return { in: +(u.prompt_tokens || u.input_tokens || u.promptTokenCount || 0) || 0, out: +(u.completion_tokens || u.output_tokens || u.candidatesTokenCount || 0) || 0 };
  }

  /* ---------- retries ---------- */
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  /* 429 / 5xx: twice; a dropped connection: three times with longer waits; never a quota error. ro: { fast, sleep } */
  async function withRetry(fn, onRetry, ro) {
    ro = ro || {};
    var attempt = 0, wait0 = ro.sleep || sleep;
    while (true) {
      try { return await fn(); }
      catch (e) {
        var raw = String((e && e.message) || e);
        var err = e instanceof ApiError ? e : ZFC.netDrop(raw) || /fetch failed|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|network/i.test(raw) ? new ApiError(NET_FA, "Network error: " + raw, 0) : new ApiError("خطای غیرمنتظره.", raw, 0);
        var net = err.status === 0 && /^Network error/.test(err.raw || "");
        var retryable = !err.quota && (err.status === 429 || err.status >= 500 || net);
        if (err.ovl && ro.noOvlRetry) retryable = false;
        if (!retryable || attempt >= (err.ovl && ro.fast ? 1 : net ? 3 : 2)) throw err;
        attempt++;
        var wait = err.ovl && ro.fast ? 6000 : err.status === 429 ? Math.min(60000, Math.max(err.retryMs, 8000 * attempt)) : net ? [5000, 12000, 25000][attempt - 1] : 3000 * attempt;
        if (onRetry) { try { onRetry(err, wait, attempt); } catch (x) { /* a progress note must not stop the job */ } }
        await wait0(wait);
      }
    }
  }

  /* ---------- one chat request ----------
     prof: { base, key (one or several keys), headers?, fb: [models to try when the model is busy] }
     body: { model, messages, temperature? } (temperature left out for reasoning models, and dropped once a model refuses it)
     o: { fetch, json, maxTok, noThink, prefs, onRetry, sleep, signal, dead (keys that ran out: {key: time}) }
     → { text, finish, usage: {in, out}, model, raw } */
  async function chat(prof, body, o) {
    o = o || {};
    var F = o.fetch || (typeof fetch === "function" ? fetch : null);
    if (!F) throw new ApiError("fetch در دسترس نیست.", "no fetch", 0);
    var prefs = o.prefs = o.prefs || new Prefs(), keys = keysOf(prof.key), dead = o.dead || {};
    if (!keys.length) throw new ApiError("کلید API تنظیم نشده.", "no key", 401);
    var models = [body.model].concat((prof.fb || []).filter(function (m) { return m && m !== body.model; })), lastErr = null;
    for (var mi = 0; mi < models.length; mi++) {
      var b = Object.assign({}, body, { model: models[mi] });
      try {
        return await withRetry(function () { return once(b); }, o.onRetry, { fast: mi < models.length - 1, noOvlRetry: false, sleep: o.sleep });
      } catch (e) {
        lastErr = e;
        if (!(e instanceof ApiError) || !e.ovl || mi === models.length - 1) throw e;
        if (o.onRetry) { try { o.onRetry(e, 0, 0); } catch (x) { /* note only */ } }
      }
    }
    throw lastErr;

    async function once(b) {
      var alive = keys.filter(function (k) { return !dead[k]; }), tried = 0;
      if (!alive.length) alive = keys.slice();
      while (true) {
        var key = alive[tried % alive.length], plain = false;
        var res, txt, req;
        for (var degrade = 0; degrade < 6; degrade++) {
          req = chatRequest(prof, b, { json: o.json, maxTok: o.maxTok, noThink: o.noThink, prefs: prefs, key: key, plain: plain });
          try { res = await F(req.url, Object.assign({}, req.init, o.signal ? { signal: o.signal } : {})); }
          catch (e) {
            if (e && e.name === "AbortError") { var ce = new ApiError("کار لغو شد.", "cancelled", -1); throw ce; }
            throw new ApiError(NET_FA, "Network error: " + String((e && e.message) || e) + " · " + req.url, 0);
          }
          try { txt = await res.text(); } catch (e) { throw new ApiError(NET_FA, "Network error while reading the answer: " + String((e && e.message) || e), 0); }
          if (res.ok || (res.status !== 400 && res.status !== 422)) break;
          /* 400 fallbacks, remembered per model (the page's chatCallFull + trAsk) */
          var raw = String(txt || ""), P = prefs.of(b.model);
          /* a refused temperature first: the thinking fallback below would otherwise take the blame for it */
          if (b.temperature != null && !P.nt && ZTR.tempRefused(res.status, raw)) { P.nt = 1; continue; }
          if (req.thinking && !(/response_format|json_object|json mode|max_(completion_)?tokens|max_output_tokens/i.test(raw) && !/reason|think|effort/i.test(raw))) { prefs.think[bareModel(b.model)] = 1; plain = true; continue; }
          if (o.maxTok && !P.mt && !P.mct && /max_completion_tokens/i.test(raw)) { P.mct = 1; continue; }
          if (o.maxTok && !P.mt && /max_(completion_|output_)?tokens/i.test(raw)) { P.mt = 1; continue; }
          if (o.json && !P.rf && /response_format|json_object|json mode|json/i.test(raw)) { P.rf = 1; continue; }
          if (o.json && !P.rf) { P.rf = 1; continue; }
          break;
        }
        if (!res.ok) {
          var err = mapError(res.status, txt, res.headers, b.model);
          /* another key: on a rate limit or a key that ran out (never on a busy model) */
          if (keys.length > 1 && !err.ovl && (res.status === 429 || err.quota) && tried < alive.length - 1) {
            if (err.quota) dead[key] = Date.now();
            tried++;
            if (o.onRetry) { try { o.onRetry(err, 0, 0); } catch (x) { /* note only */ } }
            continue;
          }
          throw err;
        }
        var data = null; try { data = JSON.parse(txt); } catch (e) { /* checked by contentOf */ }
        var ch = data && data.choices && data.choices[0];
        return { text: contentOf(data, txt), finish: ch ? String(ch.finish_reason || ch.finishReason || "") : "", usage: usageOf(data), model: b.model, raw: txt };
      }
    }
  }

  /* ---------- the subtitle prompt: TONES, FA_CRAFT, TR_CUES and the line rule come from zf-prompt.js (one copy for page and bot) ---------- */
  var TONES = ZPR.TONES, FA_CRAFT = ZPR.FA_CRAFT, TR_CUES = ZPR.TR_CUES;
  var STYLES = {
    faithful: " Translation style: FAITHFUL. Stay close to the source wording and structure; keep idioms literal where still understandable; never add or drop meaning.",
    balanced: " Translation style: BALANCED. Accurate meaning in natural phrasing; adapt idioms only when a literal rendering would confuse.",
    free: " Translation style: FREE / LOCALIZED. Write it the way a native viewer would say it; replace idioms, jokes, wordplay and cultural references with natural local equivalents that keep the intent and humour."
  };
  var REGP = { to: "informal «تو»: singular second person in pronouns and verbs (e.g. «تو»، «می‌دونی»، «بیا»، «بهت»)", shoma: "formal, polite «شما»: plural second person in pronouns and verbs (e.g. «شما»، «می‌دونید/می‌دانید»، «بفرمایید»، «بهتون»)", mixed: "a mix: «تو» or «شما» depending on whom they speak to; follow the pair rules below, otherwise what fits the relationship" };
  var REG_FA = { to: "تو", shoma: "شما", mixed: "ترکیبی" };
  /* characters of a series (glossary pack: {name, al, g, reg, note} with ids, pairs {a, b, reg, both}) → the page's charPrompt text */
  function charPrompt(chars, pairs, texts, spk) {
    var C = (chars || []).filter(function (c) { return c && c.name; }).map(function (c, i) { return Object.assign({ id: c.id || "c" + i, al: [] }, c); });
    if (!C.length) return "";
    var used = texts ? ZTR.charsFor(C, pairs || [], texts, spk || []) : null;
    if (used && !Object.keys(used).length) return "";
    var byId = {}; C.forEach(function (c) { byId[c.id] = c; byId[c.name] = c; });
    var list = C.filter(function (c) { return !used || used[c.id]; }).slice(0, 16);
    var x = " Characters and forms of address (keep each character's Persian register consistent in every line they say; speaker labels map to these names):";
    list.forEach(function (c) { x += " - " + c.name + (c.al && c.al.length ? " (labels: " + c.al.join(", ") + ")" : "") + (c.g ? (c.g === "m" ? " [male]" : " [female]") : "") + (c.reg && REGP[c.reg] ? ": addresses others with " + REGP[c.reg] : "") + (c.note ? "; note: " + c.note : "") + "."; });
    (pairs || []).forEach(function (r) {
      var A = byId[r.a], B = byId[r.b];
      if (!A || !B || (used && !used[A.id] && !used[B.id])) return;
      x += " Rule: when " + A.name + " speaks to " + B.name + ", use «" + REG_FA[r.reg] + "»" + (r.both ? " (the same when " + B.name + " speaks to " + A.name + ")" : "") + "; this overrides the speaker's default.";
    });
    return x;
  }
  /* target languages the subtitle may be translated into: code → the name the model reads, right-to-left script, and
     whether the Persian finishing (faNormalize, the «را»/ezafe break rule, FA_CRAFT) applies. The page's «زبان مقصد»
     list (index.html tgtName) uses the same names. */
  var TARGETS = {
    fa: { name: "Persian (Farsi)", rtl: true }, en: { name: "English", rtl: false }, ar: { name: "Arabic", rtl: true }, tr: { name: "Turkish", rtl: false },
    ku: { name: "Kurdish (Sorani, Arabic script)", rtl: true }, ps: { name: "Pashto", rtl: true }, fr: { name: "French", rtl: false }, de: { name: "German", rtl: false },
    es: { name: "Spanish", rtl: false }, ru: { name: "Russian", rtl: false }, it: { name: "Italian", rtl: false }, pt: { name: "Portuguese", rtl: false },
    zh: { name: "Chinese (Simplified)", rtl: false }, ja: { name: "Japanese", rtl: false }, ko: { name: "Korean", rtl: false }, hi: { name: "Hindi", rtl: false }, ur: { name: "Urdu", rtl: true }
  };
  function isFaTarget(lang) { return !lang || String(lang).toLowerCase().split(/[-_]/)[0] === "fa"; }
  /* lang → the name for the prompt: a known code, else whatever the caller gave (the bot's admin may add a language with its own name) */
  function targetName(lang, name) { if (isFaTarget(lang)) return TARGETS.fa.name; var t = TARGETS[String(lang).toLowerCase()]; return name || (t ? t.name : String(lang)); }
  function targetRtl(lang, rtl) { if (rtl != null) return !!rtl; var t = TARGETS[String(lang || "fa").toLowerCase()]; return t ? t.rtl : false; }
  /* the extra lines of the page's «کیفیت ترجمه» (index.html qExtras): style, profanity (keep / soften / censor), sound tags */
  function qualityExtras(o) {
    var x = STYLES[o.style] || STYLES.balanced;
    if (o.profanity === "soften") x += " Profanity: soften swear words and vulgar language into milder, broadcast-safe equivalents while keeping the tone.";
    else if (o.profanity === "censor") x += " Profanity: keep the meaning but write every swear word as its first letter followed by ∗ characters (e.g. f∗∗∗).";
    if (o.sdh) x += " Sound tags: include and keep non-speech sounds (music, laughter, applause, door, etc.) as short tags in square brackets, written in the target language (for Persian e.g. [موسیقی] [خنده] [تشویق]).";
    return x;
  }
  /* o: { tone, style, profanity (keep | soften | censor), sdh, glossary: ["term = tr", …], chars, pairs, context, rules (ZTR.rules),
       texts (the batch's source lines), spk, lang (target code, default fa), langName (its name for the model) } */
  function systemPrompt(o) {
    o = o || {};
    var R = o.rules || ZTR.rules(null, {}), fa = isFaTarget(o.lang), name = targetName(o.lang, o.langName);
    var x = "You translate subtitles into natural, fluent " + name + "." + ZTR.ID_PROMPT + TR_CUES;
    var tk = TONES[o.tone] ? o.tone : "natural";
    /* the craft rules' examples follow the tone's register (zf-prompt.js faCraft); they are Persian, so only for Persian */
    if (fa) x += ZPR.faCraft(tk) + " Tone: write " + TONES[tk].p + ".";
    else x += " IMPORTANT: the target language is " + name + ", not Persian; write every subtitle in " + name + " (the JSON field named \"fa\" just means the translation). Tone: the " + name + " equivalent of " + TONES[tk].p + ".";
    var g = ZTR.glossUsable(o.glossary || []);
    if (o.texts) g = ZTR.glossFor(g, o.texts);
    if (g.length) x += " Always use this glossary (source = " + (fa ? "Persian" : "translation") + "): " + g.join("; ") + ".";
    if (o.context) x += " Context about the video: " + String(o.context).slice(0, 1500);
    /* the line rule of the target (zf-prompt.js picks the Persian or the neutral break rule by language) */
    x += ZPR.fitRule(R, ZTR.cpsOf(R, targetRtl(o.lang, o.rtl)), fa ? "fa" : String(o.lang));
    x += qualityExtras(o);
    return x + charPrompt(o.chars, o.pairs, o.texts, o.spk);
  }
  var HAS_FA = /[\u0600-\u06FF]/;
  function flat(t) { return String(t == null ? "" : t).replace(/\s+/g, " ").trim(); }
  /* English left in a Persian translation (ZTR.leakLatin; tone «آموزشی» may keep a Latin term in parentheses) */
  function leakLatin(t, tone) { return ZTR.leakLatin(t, tone); }
  var TR_SIZE = 40, TR_PREV = 6, TR_NEXT = 3;

  /* texts: source lines; segs: [{start, end, spk?}] in the same order (times give dur/max); o: {
       ask(body, {json, maxTok}) → {text, finish, usage}   (usually: function (b, f) { return chat(prof, b, Object.assign({}, opts, f)); })
       model, tone, style, glossary, chars, pairs, context, rules, noThink, onProgress(done, total), cancelled() → bool, cache {} }
     → { out: [fa | ""], usage: {in, out}, requests } */
  async function translateTexts(texts, segs, o) {
    o = o || {};
    var R = o.rules || ZTR.rules(null, {}), out = new Array(texts.length), usage = { in: 0, out: 0 }, requests = 0, size = o.size || TR_SIZE;
    var cache = o.cache || {}, faTgt = isFaTarget(o.lang), rtl = targetRtl(o.lang, o.rtl);
    function item(i) {
      var x = { id: i, text: flat(texts[i]) }, s = segs && segs[i];
      if (s && isFinite(s.end - s.start) && s.end > s.start) { var d = s.end - s.start; x.dur = +d.toFixed(1); x.max = ZTR.cueMax(d, R, rtl); }
      if (s && s.spk) x.spk = String(s.spk);
      return x;
    }
    function ctxOf(ids, known, near) {
      var c = ZTR.ctxIds(ids, texts.length, { prev: TR_PREV, next: TR_NEXT, near: near });
      var one = function (i) { var x = { id: i, src: flat(texts[i]) }, f = known(i); if (f) x.fa = flat(f); return x; };
      return { previous: c.prev.map(one), fixed: c.mid.map(one).filter(function (x) { return x.fa; }), next: c.next.map(one) };
    }
    async function batch(items, ctx, big) {
      var spk = items.map(function (x) { return x.spk || ""; }), src = items.map(function (x) { return x.text; });
      ctx.previous.concat(ctx.fixed, ctx.next).forEach(function (x) { src.push(x.src); });
      var sys = systemPrompt({ tone: o.tone, style: o.style, glossary: o.glossary, chars: o.chars, pairs: o.pairs, context: o.context, rules: R, texts: src, spk: spk.some(Boolean) ? spk : null, profanity: o.profanity, sdh: o.sdh, lang: o.lang, langName: o.langName, rtl: o.rtl });
      var user = JSON.stringify({ previous: ctx.previous, lines: items, fixed: ctx.fixed, next: ctx.next });
      var body = { model: o.model, temperature: 0.2, messages: [{ role: "system", content: sys }, { role: "user", content: user }] };
      var key = ZTR.cacheKey([o.model, 0.2, sys, user]), ids = items.map(function (x) { return x.id; }), text = cache[key], finish = "";
      if (text == null) {
        requests++;
        var r = await o.ask(body, { json: true, maxTok: ZTR.outBudget(items, (thinkingOn(o.model, o.noThink !== false) ? 3 : 1) * (big ? 3 : 1)) });
        text = r.text; finish = r.finish;
        if (r.usage) { usage.in += r.usage.in || 0; usage.out += r.usage.out || 0; }
      }
      var m = ZTR.matchIds(ZTR.parseIdOut(text), ids);
      /* an echo of the source is not a translation, unless the line is only names/brands (Netflix, NASA!), which stay as they are */
      if (faTgt) items.forEach(function (x) { var t = m.got[x.id]; if (t && !HAS_FA.test(t) && ZTR.echoOf(t, x.text) && /[A-Za-z]{3}/.test(t) && !ZTR.keepAsIs(x.text)) { delete m.got[x.id]; m.missing.push(x.id); } });
      if (!m.missing.length && !ZTR.finishLen(finish)) cache[key] = text;
      return { got: m.got, missing: m.missing, finish: finish };
    }
    async function trIds(ids, known, depth) {
      depth = depth || 0;
      var got = {}, todo = ids.slice(), round = 0, big = false;
      var kn = function (i) { return got[i] || known(i); };
      while (todo.length && round < 3) {
        if (o.cancelled && o.cancelled()) throw new ApiError("کار لغو شد.", "cancelled", -1);
        var r;
        try { r = await batch(todo.map(item), ctxOf(todo, kn, round ? 2 : null), big); }
        catch (e) { if (round === 2 || !(e instanceof ApiError) || e.status <= 0 || e.status === 401 || e.status === 402 || e.status === 403 || e.quota) throw e; r = { got: {}, missing: todo.slice(), finish: "" }; }
        Object.keys(r.got).forEach(function (k) { got[k] = r.got[k]; });
        var miss = r.missing;
        if (ZTR.finishLen(r.finish) && miss.length > 1 && depth < 6) {
          var hs = ZTR.halves(miss);
          for (var h = 0; h < hs.length; h++) { var sub = await trIds(hs[h], kn, depth + 1); Object.keys(sub).forEach(function (k) { got[k] = sub[k]; }); }
          miss = miss.filter(function (i) { return !(i in got); });
        } else if (ZTR.finishLen(r.finish)) big = true;
        todo = miss; round++;
      }
      return got;
    }
    var rest = [];
    for (var i = 0; i < texts.length; i++) { if (flat(texts[i])) rest.push(i); else out[i] = ""; }
    var done = 0, known = function (i) { return out[i]; };
    if (o.onProgress) o.onProgress(0, rest.length);
    for (var k = 0; k < rest.length; k += size) {
      var ids = rest.slice(k, k + size);
      var got = await trIds(ids, known);
      for (var q = 0; q < ids.length; q++) {
        var j = ids[q]; if (!faTgt || !got[j] || !leakLatin(got[j], o.tone)) continue;
        try { var re1 = await trIds([j], function (x) { return x === j ? undefined : got[x] || out[x]; }); if (re1[j] && !leakLatin(re1[j], o.tone)) got[j] = re1[j]; }
        catch (e) { if (e instanceof ApiError && (e.status < 0 || e.quota)) throw e; }
      }
      ids.forEach(function (j) { out[j] = got[j] || ""; });
      done += ids.length;
      if (o.onProgress) o.onProgress(Math.min(done, rest.length), rest.length);
    }
    return { out: out, usage: usage, requests: requests };
  }
  /* ---------- the second pass: a senior editor reviews the translation (the page's «بازبینی دور دوم», REV_SYS) ----------
     src / out: source and translated lines in the same order; o: { ask, model, lang, langName, glossary, rules, tone, size,
     onProgress(done, total), cancelled } → { out (the reviewed lines; a line the model left out or emptied stays as it was),
     changed, usage }. Context: the 4 cues before and 2 after each batch. */
  var REV_IDS = " Return ONLY a JSON object {\"t\": [{\"id\": <the cue's id>, \"fa\": \"<new text>\"}]} with exactly one entry for every cue to edit, using its id; never skip or invent ids, never leave fa empty.";
  function reviewPrompt(o) {
    var name = targetName(o.lang, o.langName), R = o.rules || ZTR.rules(null, {});
    var x = "You are a senior subtitle editor polishing a " + name + " subtitle translation. The user message is JSON {previous, cues, next}; each cue has \"id\", \"source\" (original, may be null) and \"text\" (current translation). Improve ONLY the cues in \"cues\": fix mistranslations, make wording fluent and natural, keep names, terms and register consistent across cues and with the glossary, keep each cue short enough to read. If a cue is already good, return it unchanged. \"previous\" and \"next\" are context only." + REV_IDS + " No extra text.";
    var g = ZTR.glossUsable(o.glossary || []);
    if (g.length) x += " Glossary (source = translation): " + g.join("; ") + ".";
    x += ZPR.fitRule(R, ZTR.cpsOf(R, targetRtl(o.lang, o.rtl)), isFaTarget(o.lang) ? "fa" : String(o.lang));
    if (TONES[o.tone] && isFaTarget(o.lang)) x += " Keep the register: " + TONES[o.tone].p + ".";
    return x;
  }
  async function reviewTexts(src, out, o) {
    o = o || {};
    var res = out.slice(), usage = { in: 0, out: 0 }, changed = 0, size = o.size || 20, sys = reviewPrompt(o);
    var idx = []; for (var i = 0; i < res.length; i++) if (flat(res[i])) idx.push(i);
    var cue = function (i) { return { id: i, source: flat(src[i]) || null, text: flat(res[i]) }; };
    for (var k = 0; k < idx.length; k += size) {
      if (o.cancelled && o.cancelled()) throw new ApiError("کار لغو شد.", "cancelled", -1);
      var ids = idx.slice(k, k + size), a = ids[0], b = ids[ids.length - 1];
      var prev = [], next = [];
      for (var p = Math.max(0, a - 4); p < a; p++) if (flat(res[p])) prev.push(cue(p));
      for (var n = b + 1; n < Math.min(res.length, b + 3); n++) if (flat(res[n])) next.push(cue(n));
      try {
        var r = await o.ask({ model: o.model, temperature: 0.2, messages: [{ role: "system", content: sys }, { role: "user", content: JSON.stringify({ previous: prev, cues: ids.map(cue), next: next }) }] }, { json: true, maxTok: ZTR.outBudget(ids.map(function (j) { return { text: res[j] }; }), 2) });
        if (r.usage) { usage.in += r.usage.in || 0; usage.out += r.usage.out || 0; }
        var got = ZTR.matchIds(ZTR.parseIdOut(r.text), ids).got;
        ids.forEach(function (j) { var t = got[j]; if (t != null && flat(t) && flat(t) !== flat(res[j])) { res[j] = String(t); changed++; } });
      } catch (e) { if (e instanceof ApiError && (e.status < 0 || e.quota || e.status === 401 || e.status === 403)) throw e; /* this batch keeps the first translation */ }
      if (o.onProgress) o.onProgress(Math.min(idx.length, k + size), idx.length);
    }
    return { out: res, changed: changed, usage: usage };
  }

  /* ---------- who speaks: the page's detectSpeakers (Whisper mode: from the words and the timing) ----------
     cues: [{start, end, text}] → { ids: ["A", "B", …] one per cue ("" when unknown), ok, usage }; o: { ask, model, size, onProgress } */
  var SPK_SYS = "You label who speaks each subtitle cue in a transcript, using wording, turn-taking and timing. Return ONLY a JSON array of short speaker ids (\"A\", \"B\", \"C\"…), exactly one per cue in \"cues\", same length and order. Use the same id for the same person throughout and stay consistent with the ids in \"previous\". No extra text.";
  function parseArr(text) {
    var t = String(text == null ? "" : text).trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    try { var v = JSON.parse(t); if (Array.isArray(v)) return v; if (v && typeof v === "object") { for (var k in v) if (Array.isArray(v[k])) return v[k]; } } catch (e) { /* below */ }
    var a = t.indexOf("["), b = t.lastIndexOf("]");
    if (a >= 0 && b > a) { try { var w = JSON.parse(t.slice(a, b + 1)); if (Array.isArray(w)) return w; } catch (e2) { /* not JSON */ } }
    return null;
  }
  async function labelSpeakers(cues, o) {
    o = o || {};
    var SIZE = o.size || 120, ids = [], ok = true, usage = { in: 0, out: 0 };
    for (var i = 0; i < cues.length; i += SIZE) {
      if (o.cancelled && o.cancelled()) throw new ApiError("کار لغو شد.", "cancelled", -1);
      var batch = cues.slice(i, i + SIZE).map(function (s) { return { start: +(+s.start).toFixed(2), end: +(+s.end).toFixed(2), text: flat(s.text || s.original) }; });
      var prev = cues.slice(Math.max(0, i - 6), i).map(function (s, k) { return { text: flat(s.text || s.original), speaker: ids[Math.max(0, i - 6) + k] || "" }; });
      var arr = null;
      try {
        var r = await o.ask({ model: o.model, temperature: 0, messages: [{ role: "system", content: SPK_SYS }, { role: "user", content: JSON.stringify({ previous: prev, cues: batch }) }] }, { json: false });
        if (r.usage) { usage.in += r.usage.in || 0; usage.out += r.usage.out || 0; }
        arr = parseArr(r.text);
      } catch (e) { if (e instanceof ApiError && (e.status < 0 || e.quota)) throw e; arr = null; }
      if (!arr || arr.length !== batch.length) { ok = false; arr = batch.map(function () { return ""; }); }
      arr.forEach(function (x) { ids.push(String(x == null ? "" : typeof x === "object" ? x.speaker || x.id || "" : x).trim().slice(0, 8)); });
      if (o.onProgress) o.onProgress(Math.min(cues.length, i + SIZE), cues.length);
    }
    return { ids: ids, ok: ok, usage: usage };
  }

  /* ---------- audio straight to a chat model (the page's «mode B», transcription only) ----------
     o: { lang (spoken language code or ""), langName, speakers, prevSpk } → the user prompt that goes with the audio */
  function audioPrompt(o) {
    o = o || {};
    var x = "Transcribe every word spoken in this audio, in the original language. Return ONLY a JSON array of subtitle segments like [{\"start\":0.0,\"end\":2.5,\"text\":\"...\"}], one segment per spoken sentence or short phrase, in the order they are spoken. start and end are seconds relative to the start of THIS audio clip: start is the moment the first word of that line is heard, end the moment its last word ends; listen for the exact moment, do not estimate from the text length. Do not translate, summarise or add anything that is not said; return [] when nobody speaks.";
    if (o.lang) x += " The spoken language is " + (o.langName || (TARGETS[o.lang] && TARGETS[o.lang].name) || o.lang) + ".";
    if (o.speakers) {
      x += " Also add a \"speaker\" field to every segment: a short id such as \"A\", \"B\", \"C\" for who is speaking, used consistently for the same voice.";
      if (o.prevSpk && o.prevSpk.length) x += " This audio continues directly from the previous part. Speakers already identified there: " + JSON.stringify(o.prevSpk) + ". Reuse exactly these ids for the same voices; give a new id only to a voice that is clearly not one of them.";
    }
    return x;
  }

  /* the page's finishing touch for one translated line: line breaks by the rules, then the Persian spelling clean-up
     (ZTR.faNormalize: the same normalizer as «یکدست‌سازی», zf-tr.js normalize); another target only gets the line breaks */
  function fit(text, rules, lang) { var t = ZTR.faBreak(text, rules || ZTR.rules(null, {})); return isFaTarget(lang) ? ZTR.faNormalize(t) : t; }

  /* ---------- cost ---------- */
  /* rough list prices, USD per million tokens [input, output]; first match wins; the bot's admin can override them */
  var PRICES = [
    [/deepseek-v4-pro/i, 0.55, 2.2], [/deepseek/i, 0.28, 0.42],
    [/gpt-4o-mini/i, 0.15, 0.6], [/gpt-4\.1-mini/i, 0.4, 1.6], [/gpt-4\.1-nano/i, 0.1, 0.4], [/gpt-5-mini/i, 0.25, 2], [/gpt-5-nano/i, 0.05, 0.4], [/gpt-4o|gpt-4\.1|gpt-5/i, 2.5, 10],
    [/gemini.*flash-lite/i, 0.1, 0.4], [/gemini.*flash/i, 0.3, 2.5], [/gemini.*pro/i, 1.25, 10],
    [/llama-3\.3-70b/i, 0.59, 0.79], [/llama.*8b/i, 0.05, 0.08], [/qwen|mistral|llama/i, 0.3, 0.6]
  ];
  /* usage {in, out} of `model` → USD (0 when the model is unknown); table: [[regex|string, in, out], …] tried before PRICES */
  function usd(model, usage, table) {
    var all = (table || []).concat(PRICES), m = String(model || "");
    for (var i = 0; i < all.length; i++) {
      var re = all[i][0] instanceof RegExp ? all[i][0] : new RegExp(String(all[i][0]), "i");
      if (re.test(m)) return ((usage.in || 0) * all[i][1] + (usage.out || 0) * all[i][2]) / 1e6;
    }
    return 0;
  }

  var ZLLM = {
    PRESETS: PRESETS, ApiError: ApiError, NET_FA: NET_FA, faForStatus: faForStatus, errMsg: errMsg, mapError: mapError,
    cleanTok: cleanTok, keysOf: keysOf, thinkParams: thinkParams, thinkOnParams: thinkOnParams, thinkingOn: thinkingOn, Prefs: Prefs,
    chatRequest: chatRequest, contentOf: contentOf, usageOf: usageOf, withRetry: withRetry, chat: chat,
    TONES: TONES, STYLES: STYLES, FA_CRAFT: FA_CRAFT, TR_CUES: TR_CUES, charPrompt: charPrompt, systemPrompt: systemPrompt, leakLatin: leakLatin,
    translateTexts: translateTexts, fit: fit, PRICES: PRICES, usd: usd,
    TARGETS: TARGETS, isFaTarget: isFaTarget, targetName: targetName, targetRtl: targetRtl, qualityExtras: qualityExtras,
    reviewPrompt: reviewPrompt, reviewTexts: reviewTexts, SPK_SYS: SPK_SYS, parseArr: parseArr, labelSpeakers: labelSpeakers, audioPrompt: audioPrompt
  };
  root.ZLLM = ZLLM;
  if (typeof module !== "undefined" && module.exports) module.exports = ZLLM;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
