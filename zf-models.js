/* zf-models.js — DOM-free model-list helpers of «زیرنویس», shared by the web app (window.ZMOD; index.html › modelUrls /
   parseModels call these) and the Telegram bot's panel (module.exports, bot/src/pool.js and conntest.js).
   - modelUrls(base): where a provider may serve its model list (<base>/models, then /v1/models, /api/v1/models … at the
     same origin; some OpenAI-compatible providers serve it outside <base>/models)
   - parseModels(data): the app's rule: data[] (OpenAI, Anthropic, Groq, OpenRouter, Together…), models[] (Gemini native,
     Ollama), or a bare array; id | name | model; unique; sorted case-insensitively
   - parseModelsInfo(data): the same list with what each answer tells about a model (display name, context window, owner,
     Gemini's supportedGenerationMethods, OpenRouter's modalities and prices, Groq's active flag) and a capability guess
   - caps(id, info): {text, stt, tts, vision, audio, kind} from the name (the app's isSpeechModel / NOT_CHAT_RE /
     audioChatModel rules) and the metadata
   - fetchModels(prof, o): tries modelUrls in order with the key (Bearer, plus x-goog-api-key for Gemini) and stops on
     401 / 402 / 403 / 429 like the app; network through an injectable fetch
   - isDsAsr / dsAsrUrl: DeepSeek's speech-to-text route (/v1/tools/asr) */
(function (root) {
  "use strict";

  function cleanTok(v) { return String(v || "").replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00A0]/g, "").trim(); }

  /* the app's modelUrls (index.html) */
  function modelUrls(base) {
    base = cleanTok(base).replace(/\/+$/, "");
    var out = [base + "/models"], origin = "";
    try { origin = new URL(base).origin; } catch (e) { origin = ""; }
    var rt = base.replace(/\/(api\/)?v\d+$/i, "");
    [rt + "/v1/models", origin + "/api/v1/models", origin + "/v1/models", rt + "/models"].forEach(function (u) {
      if (origin && out.indexOf(u) < 0) out.push(u);
    });
    return out;
  }

  function listOf(d) { return Array.isArray(d) ? d : d && Array.isArray(d.data) ? d.data : d && Array.isArray(d.models) ? d.models : []; }
  /* the app's parseModels (index.html) */
  function parseModels(d) {
    var seen = {}, out = [];
    listOf(d).forEach(function (m) {
      var id = typeof m === "string" ? m : m && (m.id || m.name || m.model);
      if (id && !seen[id]) { seen[id] = 1; out.push(String(id)); }
    });
    return out.sort(function (a, b) { return a.toLowerCase().localeCompare(b.toLowerCase()); });
  }

  /* the app's name rules (index.html isSpeechModel, NOT_CHAT_RE, audioChatModel) */
  var SPEECH_RE = /whisper|transcri|stt|speech|asr|paraformer|sensevoice|canary|parakeet/i;
  var NOT_CHAT_RE = /whisper|transcri|tts|embed|image|dall|moderation|realtime|rerank|search|guard|vision-preview|-audio-preview-tts/i;
  var TTS_RE = /(^|[-_/.])tts([-_.]|$)|text-to-speech|playai|eleven|-audio-preview-tts|speech-synth/i;
  var EMBED_RE = /embed|rerank/i;
  var IMAGE_RE = /dall-e|imagen|image-gen|gpt-image|flux|stable-diffusion|sdxl|-image(-preview)?$/i;
  var VISION_RE = /vision|(^|[-_/])vl([-_]|$)|gpt-4o|gpt-4\.1|gpt-[5-9]|^o[1-9]|gemini|claude-3|claude-(sonnet|opus|haiku)|llava|pixtral|qwen[\d.]*-?vl|llama-4|grok-[\d.]+-?vision|gemma-3/i;
  function isSpeechModel(m) { return SPEECH_RE.test(String(m || "")); }
  function audioChatModel(m) { return /gemini|gpt-4o(-mini)?-audio|gpt-audio|voxtral|qwen.*omni|phi-4-multimodal/i.test(m) && !isSpeechModel(m); }
  function bare(id) { return String(id || "").trim().replace(/^models\//, ""); }

  /* capability guess: kind is the main use (text | stt | tts | embed | image | other) */
  function caps(id, info) {
    info = info || {};
    var m = bare(id), lo = m.toLowerCase();
    var inMod = (info.inMod || []).map(String), outMod = (info.outMod || []).map(String), methods = (info.methods || []).map(String);
    var tts = TTS_RE.test(lo) || (outMod.indexOf("audio") >= 0 && outMod.indexOf("text") < 0);
    var stt = !tts && (isSpeechModel(lo) || /deepseek[-_]?asr/i.test(lo));
    var embed = EMBED_RE.test(lo) || (methods.length > 0 && methods.indexOf("generateContent") < 0 && methods.some(function (x) { return /embed/i.test(x); }));
    var image = outMod.length > 0 ? outMod.indexOf("image") >= 0 && outMod.indexOf("text") < 0 : IMAGE_RE.test(lo);
    var text = !tts && !stt && !embed && !image && !NOT_CHAT_RE.test(lo);
    if (methods.length && methods.indexOf("generateContent") < 0 && !stt && !tts) text = false;
    if (outMod.length && outMod.indexOf("text") >= 0 && !stt && !tts && !embed) text = true;
    var vision = text && (inMod.length ? inMod.indexOf("image") >= 0 : VISION_RE.test(lo));
    var audio = text && (inMod.length ? inMod.indexOf("audio") >= 0 : audioChatModel(lo));
    var kind = tts ? "tts" : stt ? "stt" : embed ? "embed" : image ? "image" : text ? "text" : "other";
    return { text: text, stt: stt, tts: tts, vision: vision, audio: audio, kind: kind };
  }

  function num(v) { var n = Number(v); return isFinite(n) && n > 0 ? n : 0; }
  /* each model of a list answer → { id, model (without Gemini's "models/"), name, ctx, owner, active, methods, inMod, outMod,
     price: [usd per 1M in, usd per 1M out] | null, caps } */
  function parseModelsInfo(d) {
    var seen = {}, out = [];
    listOf(d).forEach(function (m) {
      var o = typeof m === "string" ? { id: m } : m || {};
      var id = o.id || o.name || o.model;
      if (!id || seen[id]) return;
      seen[id] = 1;
      var arch = o.architecture || {}, pr = o.pricing || {};
      var x = {
        id: String(id), model: bare(id),
        name: String(o.display_name || o.displayName || (o.name && o.name !== id ? o.name : "") || ""),
        ctx: num(o.context_length || o.context_window || o.inputTokenLimit || (o.top_provider && o.top_provider.context_length)),
        owner: String(o.owned_by || o.owner || o.organization || ""),
        active: o.active !== false,
        methods: Array.isArray(o.supportedGenerationMethods) ? o.supportedGenerationMethods : [],
        inMod: Array.isArray(arch.input_modalities) ? arch.input_modalities : Array.isArray(o.input_modalities) ? o.input_modalities : [],
        outMod: Array.isArray(arch.output_modalities) ? arch.output_modalities : Array.isArray(o.output_modalities) ? o.output_modalities : [],
        price: pr.prompt != null || pr.completion != null ? [Math.round(Number(pr.prompt || 0) * 1e6 * 1000) / 1000, Math.round(Number(pr.completion || 0) * 1e6 * 1000) / 1000] : null
      };
      x.caps = caps(x.model, x);
      out.push(x);
    });
    return out.sort(function (a, b) { return a.model.toLowerCase().localeCompare(b.model.toLowerCase()); });
  }

  function isGemBase(b) { return /generativelanguage\.googleapis\.com/i.test(String(b || "")); }
  function isDsAsr(m) { return /^deepseek[-_]?asr$/i.test(String(m || "").replace(/^.*\//, "")); }
  function dsAsrUrl(base) { var o = ""; try { o = new URL(cleanTok(base)).origin; } catch (e) { o = ""; } return (o || "https://api.deepseek.com") + "/v1/tools/asr"; }
  /* the ids the app adds to a list: deepseek-asr for api.deepseek.com (its list leaves it out) */
  function withExtras(base, ids) { ids = ids.slice(); if (ids.length && /deepseek\.com/i.test(String(base || "")) && ids.indexOf("deepseek-asr") < 0) ids.push("deepseek-asr"); return ids; }

  /* prof: { base, key, type ("openai" | "gemini"), headers } · o: { fetch, timeoutMs }
     → { url, data, text, status, ms }; a failure throws an Error with .status (0 = no answer), .text and .url */
  async function fetchModels(prof, o) {
    o = o || {};
    var F = o.fetch || (typeof fetch === "function" ? fetch : null), urls = modelUrls(prof.base), first = null;
    var key = cleanTok(prof.key);
    var h = Object.assign({}, prof.headers || {});
    if (key) h.Authorization = "Bearer " + key;
    if (key && (prof.type === "gemini" || isGemBase(prof.base))) h["x-goog-api-key"] = key;
    for (var i = 0; i < urls.length; i++) {
      var t0 = Date.now(), res, txt;
      try {
        res = await F(urls[i], { method: "GET", headers: h });
        txt = await res.text();
      } catch (e) {
        var ne = new Error(String((e && e.message) || e)); ne.status = 0; ne.text = ""; ne.url = urls[i]; ne.timeout = !!(e && e.timeout);
        if (ne.timeout) throw ne;
        if (!first) first = ne;
        continue;
      }
      var data = null; try { data = JSON.parse(txt); } catch (e) { data = null; }
      if (res.ok) {
        if (parseModels(data).length || i === urls.length - 1) return { url: urls[i], data: data, text: txt, status: res.status, ms: Date.now() - t0 };
        continue;
      }
      var er = new Error("HTTP " + res.status); er.status = res.status; er.text = txt; er.url = urls[i]; er.headers = res.headers;
      if (!first) first = er;
      if (res.status === 401 || res.status === 402 || res.status === 403 || res.status === 429) throw er;
    }
    throw first || Object.assign(new Error("no model list"), { status: 0, text: "", url: urls[0] });
  }

  var api = { modelUrls: modelUrls, parseModels: parseModels, parseModelsInfo: parseModelsInfo, caps: caps, isSpeechModel: isSpeechModel, audioChatModel: audioChatModel, bare: bare, fetchModels: fetchModels, isDsAsr: isDsAsr, dsAsrUrl: dsAsrUrl, isGemBase: isGemBase, withExtras: withExtras, cleanTok: cleanTok, NOT_CHAT_RE: NOT_CHAT_RE };
  root.ZMOD = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
