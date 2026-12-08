/* Speech to text, the DOM-free part: the same steps as the app's «Whisper + ترجمه» path in index.html, on top of the
   shared zf-core.js helpers (adaptive energy VAD, chunk plans cut in the quietest moment, hallucination filter, word
   timings → cues by the line rules, seam dedupe between chunks). Nothing here touches the disk or the network, so the
   tests run it directly; transcribe.js does the ffmpeg / HTTP / whisper.cpp work around it.

   Times are seconds. The audio is mono 16 kHz signed 16-bit PCM (what ffmpeg writes for the bot); its loudness envelope
   is one RMS value per 30 ms frame, which zf-core's VAD and quietIndex read as a signal of rate 1 / 0.03. */
"use strict";
const { ZFC, ZTR } = require("./shared");

const RATE = 16000;            // samples per second of the PCM ffmpeg writes
const FRAME = 0.03;            // seconds per envelope frame (zf-core vadRegions' frame)
const ENV_RATE = 1 / FRAME;    // envelope "samples" per second
const BYTES_PER_SEC = RATE * 2;

/* the bot's cue rules: the app's defaults (2 lines × 42 characters, 17 characters a second, 0.8–7 s) */
function cueRules() {
  const R = ZTR.rules(null, {});
  return Object.assign({}, R, { cps: R.cpsEn });
}

/* ---------- envelope ---------- */
/* streaming RMS: feed PCM byte buffers, read one RMS per 30 ms frame. A 3-hour file is ~360 000 floats. */
class Envelope {
  constructor() { this.F = Math.round(RATE * FRAME); this.vals = []; this.sum = 0; this.n = 0; this.carry = null; }
  push(buf) {
    if (this.carry) { buf = Buffer.concat([this.carry, buf]); this.carry = null; }
    const even = buf.length - (buf.length % 2);
    for (let i = 0; i < even; i += 2) {
      const x = buf.readInt16LE(i) / 32768;
      this.sum += x * x;
      if (++this.n === this.F) { this.vals.push(Math.sqrt(this.sum / this.F)); this.sum = 0; this.n = 0; }
    }
    if (even < buf.length) this.carry = buf.subarray(even);
  }
  result() { return Float32Array.from(this.vals); }
}
function envelopeOf(pcm) { const e = new Envelope(); e.push(pcm); return e.result(); }

/* ---------- chunk plan ---------- */
/* env: envelope (Float32Array) · total: seconds · opt: {max (s of audio per request), vad (cut silences out), overlap}
   → {chunks: [{parts|null, a, b, own, dur}], regions (speech regions or null), removed (0..1 of the audio cut out)}
   VAD on: speech regions packed into ≤ max s buffers (a region is only cut when it is longer than a chunk, then in its
   quietest moment); no contrast (steady music/noise) or VAD off: fixed chunks cut in the quietest moment of the last
   40 s, overlapping their neighbours by `overlap` s (mergeSeams removes the repeats). As in the app. */
function planChunks(env, total, opt) {
  opt = opt || {};
  const max = Math.max(30, Number(opt.max) || 600), overlap = opt.overlap == null ? 3 : opt.overlap;
  const cutAt = (a, b) => ZFC.quietIndex(env, ENV_RATE, a, b, 0.2);
  let regs = env && env.length >= 2 ? ZFC.vadRegions(env, ENV_RATE) : null;
  if (regs === null && env && env.length >= 2) return { chunks: [], regions: [], removed: 1, silent: true };
  if (regs && regs.length === 1 && regs[0][0] <= 0.01 && regs[0][1] >= total - 0.01) regs = null; // nothing to tell apart
  if (regs) regs = regs.map((r) => [Math.max(0, r[0]), Math.min(total, r[1])]).filter((r) => r[1] - r[0] > 0.05);
  if (regs && opt.vad !== false && regs.length) {
    const kept = regs.reduce((s, r) => s + r[1] - r[0], 0);
    const ch = ZFC.packRegions(regs, { max, gap: 0.4, win: 20, total, cutAt });
    return { chunks: ch.map((c) => ({ parts: c.parts, own: c.own, dur: c.len })), regions: regs, removed: Math.max(0, 1 - kept / total) };
  }
  const ch = ZFC.fixedChunks(total, { max, overlap, win: 20, cutAt });
  return { chunks: ch.map((c) => ({ parts: null, a: c.a, b: c.b, offset: c.a, own: c.own, dur: c.b - c.a })), regions: regs, removed: 0 };
}
/* the byte ranges of the PCM file a chunk is made of */
function chunkRanges(ch) {
  const at = (t) => Math.max(0, Math.round(t * RATE)) * 2;
  if (ch.parts) return ch.parts.map((p) => [at(p.o), at(p.o + p.len)]);
  return [[at(ch.a), at(ch.b)]];
}
/* speech regions of one chunk in its own time base (hallucination filter, text-only answers) — index.html chunkRegions */
function chunkRegions(ch, regs) {
  if (ch.parts) return ch.parts.map((p) => [p.c, p.c + p.len]);
  if (!regs) return null;
  const a = ch.offset, b = ch.offset + ch.dur, out = [];
  regs.forEach((r) => { const x = Math.max(a, r[0]), y = Math.min(b, r[1]); if (y > x) out.push([x - a, y - a]); });
  return out;
}
function wavHeader(dataBytes, rate) {
  rate = rate || RATE;
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + dataBytes, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(dataBytes, 40);
  return h;
}

/* ---------- answers → segments ---------- */
/* an OpenAI-compatible /audio/transcriptions answer (verbose_json, json or text) → {segments, words, textOnly, lang}
   (index.html transcribeRaw) */
function parseApiAnswer(d) {
  if (typeof d === "string") { const t = d.trim(); return { segments: [], words: [], textOnly: t, lang: "" }; }
  d = d || {};
  const dl = typeof d.language === "string" ? d.language.trim() : "";
  const wl = Array.isArray(d.words) ? d.words.filter((w) => w && isFinite(Number(w.start)) && isFinite(Number(w.end)) && String(w.word || "").trim()).map((w) => ({ start: Number(w.start), end: Number(w.end), word: String(w.word) })) : [];
  let segments = [];
  if (Array.isArray(d.segments) && d.segments.length) {
    segments = d.segments.map((s) => ({ start: Number(s.start), end: Number(s.end), text: String(s.text || ""), no_speech_prob: s.no_speech_prob, avg_logprob: s.avg_logprob, compression_ratio: s.compression_ratio }));
    /* words given inside segments (some servers) */
    if (!wl.length) d.segments.forEach((s) => (Array.isArray(s.words) ? s.words : []).forEach((w) => { if (w && isFinite(Number(w.start)) && isFinite(Number(w.end)) && String(w.word || w.text || "").trim()) wl.push({ start: Number(w.start), end: Number(w.end), word: String(w.word || w.text) }); }));
  } else if (wl.length) segments = [{ start: wl[0].start, end: wl[wl.length - 1].end, text: String(d.text || "") }];
  const textOnly = !segments.length && typeof d.text === "string" ? d.text.trim() : "";
  return { segments, words: wl, textOnly, lang: ZFC.langIso(dl), langProb: Number(d.language_probability) };
}
/* whisper.cpp `whisper-cli -ojf` JSON → the same shape. Tokens carry centisecond times (t0/t1 as offsets in ms) and,
   with -dtw, DTW times (t_dtw*, centiseconds) which are better at word edges; special tokens ([_BEG_], [_TT_n], <|…|>)
   are skipped, and a token starting with a space starts a new word. */
function parseWhisperCpp(j) {
  j = j || {};
  const segs = [], words = [];
  for (const s of j.transcription || []) {
    const off = s.offsets || {};
    const text = String(s.text || "");
    segs.push({ start: Number(off.from) / 1000, end: Number(off.to) / 1000, text });
    let cur = null;
    for (const t of s.tokens || []) {
      const tx = String(t.text || "");
      if (!tx || /^\s*(\[_|<\|)/.test(tx)) continue;
      const o = t.offsets || {};
      let a = Number(o.from) / 1000, b = Number(o.to) / 1000;
      if (Number(t.t_dtw) >= 0) { b = Number(t.t_dtw) / 100; if (Number(t.t_dtw_start) >= 0) a = Number(t.t_dtw_start) / 100; }
      if (!isFinite(a) || !isFinite(b)) continue;
      if (!cur || /^\s/.test(tx)) { if (cur && cur.word.trim()) words.push(cur); cur = { start: a, end: Math.max(a, b), word: tx.trim() }; }
      else { cur.word += tx; cur.end = Math.max(cur.end, b); }
    }
    if (cur && cur.word.trim()) words.push(cur);
  }
  const lang = j.result && j.result.language ? ZFC.langIso(j.result.language) : "";
  return { segments: segs.filter((s) => isFinite(s.start) && isFinite(s.end)), words: words.filter((w) => /[\p{L}\p{N}]/u.test(w.word)), textOnly: "", lang };
}
/* hallucination filter + text-only fallback (index.html sttPost) → segments with .words, .lang, .loop, .dropped */
function sttPost(raw, dur, regions, R) {
  let segs = raw.segments || [];
  if (raw.textOnly) segs = ZFC.distributeText(raw.textOnly, regions && regions.length ? regions : [[0, dur]], R);
  const f = ZFC.halluFilter(segs, { regions: regions || null });
  const out = f.segs;
  const spans = f.dropped.slice();
  out.forEach((s) => { if (s.collapsed) spans.push([Number(s.start), Number(s.end)]); });
  out.words = raw.words && raw.words.length ? ZFC.wordsOutside(raw.words, spans) : [];
  out.lang = raw.lang || ""; out.langProb = raw.langProb;
  out.loop = f.loop; out.dropped = f.n;
  return out;
}
/* one chunk's filtered segments → cues in original time. With word times: words get their punctuation from the segment
   text (alignTokens) and segmentWords splits them by reading speed, durations, line space and sentence breaks; a
   collapsed (decoder-loop) segment keeps its cleaned text. Without: each segment is one cue, split at joints between
   spliced speech regions (mapSeg). index.html, the `mode === "whisper"` branch. */
function chunkCues(segs, ch, wantWords, R) {
  const map = ch.parts || null, off = ch.parts ? 0 : ch.offset || 0;
  let words = wantWords && segs.words && segs.words.length ? segs.words : null;
  let cues;
  if (words) {
    const ws = words.map((w) => ({ start: ZFC.mapTime(map, off, Number(w.start), false), end: ZFC.mapTime(map, off, Number(w.end), true), word: w.word }));
    const toks = ZFC.alignTokens(ws, segs.filter((s) => !s.collapsed).map((s) => String(s.text || "")));
    cues = ZFC.segmentWords(ws.map((w, i) => ({ start: w.start, end: w.end, text: toks[i] })), R);
    segs.forEach((s) => { if (s.collapsed) cues = cues.concat(ZFC.mapSeg(map, off, Number(s.start), Number(s.end), String(s.text || "").trim())); });
    cues.sort((x, y) => x.start - y.start);
  } else {
    cues = [];
    segs.forEach((s) => {
      const a = Number(s.start); let b = Number(s.end); const t = String(s.text || "").trim();
      if (!isFinite(a) || !t) return;
      if (!isFinite(b)) b = a + 3;
      ZFC.mapSeg(map, off, a, Math.max(a, b), t).forEach((pc) => cues.push(pc));
    });
  }
  return cues.map((c) => ({ start: c.start, end: c.end, text: String(c.text || "").trim() })).filter((c) => c.text);
}
/* index.html cleanSegments: in order, inside 0…total, every cue at least 0.2 s (else a reading-time length), no overlaps */
function cleanCues(list, total) {
  list.sort((a, b) => a.start - b.start);
  const out = [];
  for (const s of list) {
    s.start = Math.max(0, s.start);
    if (total) s.start = Math.min(s.start, Math.max(0, total - 0.5));
    if (!(s.end > s.start + 0.2)) s.end = s.start + Math.min(6, Math.max(1.5, (s.text || "").length / 15));
    if (total) s.end = Math.min(s.end, total);
    if (s.end <= s.start) s.end = s.start + 0.5;
    out.push(s);
  }
  for (let j = 0; j < out.length - 1; j++) if (out[j].end > out[j + 1].start && out[j + 1].start > out[j].start + 0.2) out[j].end = out[j + 1].start;
  return out;
}
/* every chunk's cues → one list: midpoint rule + repeat trimming at each seam (zf-core mergeSeams), then cleanCues */
function stitch(lists, owns, total) {
  return cleanCues(ZFC.mergeSeams(lists.map((l) => (l || []).map((c) => Object.assign({}, c))), owns), total);
}
/* cues → SRT; `texts` (same order) replaces the cue text when given; lines are broken by the line rules */
function toSrt(cues, texts, R) {
  R = R || cueRules();
  return cues.map((c, i) => {
    const t = String((texts && texts[i]) || c.text || c.original || "").trim();
    return String(i + 1) + "\n" + ZFC.srtTime(c.start) + " --> " + ZFC.srtTime(c.end) + "\n" + ZTR.faBreak(t, R) + "\n";
  }).join("\n");
}

/* ---------- proofreading (LLM, before translation) ---------- */
const PROOF_SIZE = 60;
function proofPrompt(lang) {
  return "You proofread an automatic speech-recognition (Whisper) transcript of a video" + (lang ? " in language \"" + lang + "\"" : "") + ". "
    + "Each item is one timed subtitle cue. Fix only recognition errors: misheard or misspelled words (use the surrounding cues as context), "
    + "inconsistent spelling of the same name, missing or wrong punctuation and capitalisation. "
    + "Do NOT translate, paraphrase, summarise, censor or add words that were not said; keep fillers and repetitions that are real speech; "
    + "never merge, split, drop or reorder items, and never move words from one item to another (the timing depends on it). "
    + "If an item is already correct, return it unchanged. "
    + "Return ONLY a JSON object {\"t\":[{\"id\":<id>,\"text\":\"<corrected>\"}]} with every id of \"lines\".";
}
/* a correction is kept only when it is close to what was said (character trigrams ≥ 0.5) and not much longer/shorter;
   anything else (a translation, a rewrite, a merged neighbour) keeps the recognised text */
function acceptFix(orig, fixed) {
  const a = String(orig || "").trim(), b = String(fixed || "").replace(/\s+/g, " ").trim();
  if (!b) return a;
  if (b === a) return a;
  const la = a.length, lb = b.length;
  if (lb > la * 1.6 + 8 || lb < la * 0.5 - 4) return a;
  if (ZFC.textSim(a, b) < 0.5) return a;
  return b;
}

/* ---------- pricing ---------- */
/* credits for `secs` seconds: per started minute × (stt_price_min, or stt_tr_price_min × the translation model's
   multiplier), at least min_cost */
function sttCost(settings, secs, translate, mult) {
  const mins = Math.max(1, Math.ceil((Number(secs) || 0) / 60 - 1e-9));
  const per = translate ? Number(settings.get("stt_tr_price_min") || 0) * (Number(mult) > 0 ? Number(mult) : 1) : Number(settings.get("stt_price_min") || 0);
  return Math.max(Math.round(Number(settings.get("min_cost") || 0)), Math.ceil(mins * per - 1e-9));
}

/* ---------- the media a user sent ---------- */
const MEDIA_EXT = /\.(mp4|mkv|mov|avi|webm|m4v|wmv|flv|ts|m2ts|mts|3gp|mpg|mpeg|mp3|m4a|aac|wav|flac|ogg|oga|opus|wma|amr|mka)$/i;
/* message → {file_id, size, name, duration (s or 0 when unknown), kind} or null */
function mediaOf(m) {
  if (!m) return null;
  const pick = (o, kind, def) => o && o.file_id ? { file_id: o.file_id, size: Number(o.file_size) || 0, name: o.file_name || def, duration: Number(o.duration) || 0, kind } : null;
  if (m.video) return pick(m.video, "video", "video.mp4");
  if (m.audio) return pick(m.audio, "audio", (m.audio.title ? m.audio.title.replace(/[\\/:*?"<>|]+/g, "_") + ".mp3" : "audio.mp3"));
  if (m.voice) return pick(m.voice, "voice", "voice.ogg");
  if (m.video_note) return pick(m.video_note, "video_note", "video_note.mp4");
  const d = m.document;
  if (d && (/^(video|audio)\//i.test(d.mime_type || "") || MEDIA_EXT.test(d.file_name || ""))) return pick(d, "document", "media");
  return null;
}
function baseName(name) { return String(name || "media").replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 80) || "media"; }
function fmtDur(secs) {
  secs = Math.round(Number(secs) || 0);
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60, p = (n) => String(n).padStart(2, "0");
  return h ? h + ":" + p(m) + ":" + p(s) : m + ":" + p(s);
}

/* the speech-to-text chain from the admin's text: one line per engine, in order (first = primary, the rest = fallbacks)
   «service | model» — service: groq, openai, custom (the translation's custom base), sttcustom (a base just for speech),
   any other preset, or local (whisper.cpp on this server; model = tiny … large-v3, large-v3-turbo, or a -q5_0 variant) */
const LOCAL_MODELS = ["tiny", "base", "small", "medium", "large-v3", "large-v3-turbo", "large-v3-q5_0", "large-v3-turbo-q5_0", "medium-q5_0"];
const LOCAL_LOW = /^(tiny|base|small)/;
function parseChain(text, presets) {
  return String(text).split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
    const p = l.split("|").map((x) => x.trim());
    const svc = String(p[0] || "").toLowerCase(), model = p[1] || "";
    if (!svc || !model) throw new Error("هر خط: «سرویس | مدل»، مثلاً groq | whisper-large-v3");
    if (svc === "local") { if (!LOCAL_MODELS.includes(model)) throw new Error("مدل محلی یکی از: " + LOCAL_MODELS.join("، ")); }
    else if (!["custom", "sttcustom"].includes(svc) && !(presets && presets[svc])) throw new Error("سرویس یکی از: groq، openai، custom، sttcustom، local" + (presets ? "، " + Object.keys(presets).join("، ") : ""));
    return { svc, model };
  });
}
function showChain(v) { return (v || []).map((e, i) => (i ? "↪️ " : "1️⃣ ") + e.svc + " | " + e.model).join("\n") || "—"; }
/* models that answer only text (no verbose_json, no word times) */
function textOnlyModel(model) { return /gpt-4o.*transcribe|transcribe.*gpt-4o/i.test(String(model || "")); }

module.exports = {
  RATE, FRAME, ENV_RATE, BYTES_PER_SEC, cueRules, Envelope, envelopeOf, planChunks, chunkRanges, chunkRegions, wavHeader,
  parseApiAnswer, parseWhisperCpp, sttPost, chunkCues, cleanCues, stitch, toSrt, PROOF_SIZE, proofPrompt, acceptFix, sttCost,
  mediaOf, baseName, fmtDur, MEDIA_EXT, LOCAL_MODELS, LOCAL_LOW, parseChain, showChain, textOnlyModel
};
