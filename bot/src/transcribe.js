/* Speech to text, the I/O part: ffprobe/ffmpeg (mono 16 kHz PCM + its loudness envelope), one request per chunk to the
   admin's chain of engines (OpenAI-compatible /audio/transcriptions: Groq, OpenAI, any base URL; or whisper.cpp on this
   server's CPU), the optional LLM proofread, and the local model files (downloaded on demand into DATA_DIR/models).
   The steps between are stt.js (the app's logic from zf-core.js). */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { ZLLM, ZTR, ZFC } = require("./shared");
const S = require("./stt");

const HF = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-";
const WHISPER_BIN = process.env.WHISPER_BIN || "whisper-cli";
const DTW = { tiny: "tiny", base: "base", small: "small", medium: "medium", "medium-q5_0": "medium", "large-v3": "large.v3", "large-v3-q5_0": "large.v3", "large-v3-turbo": "large.v3.turbo", "large-v3-turbo-q5_0": "large.v3.turbo" };

class SttError extends Error {
  constructor(fa, raw, extra) { super(fa); this.fa = fa; this.raw = raw || fa; Object.assign(this, extra || {}); }
}

/* run a program → {code, out, err}; kill on cancel() or after timeout ms */
function run(cmd, args, opt = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { reject(e); return; }
    let out = [], err = "", done = false;
    const t = opt.timeout ? setTimeout(() => { try { p.kill("SIGKILL"); } catch { /* gone */ } }, opt.timeout) : null;
    const iv = opt.cancelled ? setInterval(() => { if (opt.cancelled()) { try { p.kill("SIGKILL"); } catch { /* gone */ } } }, 1000) : null;
    p.stdout.on("data", (d) => { if (opt.onData) opt.onData(d); else out.push(d); });
    p.stderr.on("data", (d) => { err += d; if (err.length > 200000) err = err.slice(-100000); if (opt.onErr) opt.onErr(String(d)); });
    p.on("error", (e) => { if (done) return; done = true; if (t) clearTimeout(t); if (iv) clearInterval(iv); reject(e); });
    p.on("close", (code) => { if (done) return; done = true; if (t) clearTimeout(t); if (iv) clearInterval(iv); resolve({ code, out: Buffer.concat(out), err }); });
  });
}

/* ---------- ffmpeg ---------- */
async function probe(file) {
  const r = await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file,pipe", "-show_entries", "format=duration:stream=codec_type", "-of", "json", file], { timeout: 120000 });
  if (r.code !== 0) throw new SttError("این فایل خوانده نشد؛ شاید خراب است یا قالبش پشتیبانی نمی‌شود.", "ffprobe: " + r.err.slice(-400));
  let j = {}; try { j = JSON.parse(String(r.out)); } catch { /* empty */ }
  const duration = Number(j.format && j.format.duration) || 0;
  const hasAudio = (j.streams || []).some((s) => s.codec_type === "audio");
  return { duration, hasAudio };
}
/* the media → mono 16 kHz s16le PCM at `out` and its envelope (one RMS per 30 ms). maxSecs: no more audio than this
   (what was paid for). Only local files are opened (-protocol_whitelist): a playlist (HLS/concat) sent as a "video"
   cannot make ffmpeg fetch URLs or other files on this server. */
async function extractPcm(file, out, cancelled, onSecs, maxSecs) {
  const env = new S.Envelope(), ws = fs.createWriteStream(out);
  let bytes = 0, lastT = 0;
  const r = await run("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file,pipe", "-i", file].concat(maxSecs > 0 ? ["-t", String(Math.ceil(maxSecs))] : [], ["-vn", "-sn", "-dn", "-ac", "1", "-ar", String(S.RATE), "-f", "s16le", "-acodec", "pcm_s16le", "pipe:1"]), {
    cancelled,
    onData: (d) => { env.push(d); bytes += d.length; ws.write(d); const t = bytes / S.BYTES_PER_SEC; if (onSecs && t - lastT > 30) { lastT = t; onSecs(t); } }
  });
  await new Promise((res) => ws.end(res));
  if (cancelled && cancelled()) throw new SttError("لغو شد.", "cancelled", { cancelled: true });
  if (r.code !== 0 || !bytes) throw new SttError("صدای این فایل استخراج نشد؛ شاید فایل صدا ندارد یا خراب است.", "ffmpeg: " + r.err.slice(-400));
  return { env: env.result(), secs: bytes / S.BYTES_PER_SEC };
}
/* one chunk as a WAV buffer, read from the PCM file */
function chunkWav(pcmPath, ch) {
  const fd = fs.openSync(pcmPath, "r");
  try {
    const parts = S.chunkRanges(ch).map(([a, b]) => { const n = Math.max(0, b - a), buf = Buffer.alloc(n); const got = n ? fs.readSync(fd, buf, 0, n, a) : 0; return buf.subarray(0, got); });
    const n = parts.reduce((s, p) => s + p.length, 0);
    return Buffer.concat([S.wavHeader(n)].concat(parts));
  } finally { fs.closeSync(fd); }
}

/* ---------- the engine ---------- */
class SttEngine {
  constructor({ settings, engine, fetch: f, dataDir, log = () => {}, runner }) {
    this.settings = settings; this.engine = engine; this.fetch = f || globalThis.fetch; this.log = log;
    this.dataDir = dataDir; this.run = runner || run;
    this.downloads = new Map(); // model → {got, total}
    this.binOk = null;
  }
  get modelsDir() { return path.join(this.dataDir, "models"); }
  modelPath(name) { return path.join(this.modelsDir, "ggml-" + name + ".bin"); }
  hasModel(name) { try { return fs.statSync(this.modelPath(name)).size > 1e6; } catch { return false; } }
  async whisperAvailable() {
    if (this.binOk != null) return this.binOk;
    try { const r = await this.run(WHISPER_BIN, ["-h"], { timeout: 10000 }); this.binOk = r.code === 0 || /usage/i.test(r.err + r.out); }
    catch { this.binOk = false; }
    return this.binOk;
  }
  /* {base, key: [usable keys in order], headers, timeoutMs, fetch} of an API engine (a provider of the pool), or null when
     it cannot run (no such provider, switched off, no usable key). A custom provider with no key at all is a keyless server
     (a local Whisper), as «sttcustom» was. o.peek: no round-robin step (a status check) */
  apiProfile(e, o = {}) {
    const pool = this.settings.pool, p = pool.profile(e.svc);
    if (!p || !p.enabled || !p.base) return null;
    const ks = pool.usable(e.svc, e.model, o);
    if (!ks.length) {
      const any = this.settings.store.get("SELECT COUNT(*) AS n FROM provider_keys WHERE provider_id=?", e.svc).n;
      if (any || ZLLM.PRESETS[e.svc]) return null;
    }
    return { base: p.base, key: ks.map((k) => k.key), headers: p.headers, timeoutMs: p.timeoutMs, fetch: pool.fetchFor(e.svc, this.fetch) };
  }
  /* the chain the admin set (or the chain of catalog entry `entry`: a plan's / user's speech-to-text model, planconf.js),
     each with whether it can run now */
  chain(entry) {
    const list = entry && this.settings.catalog ? this.settings.catalog.targets(entry).map((t) => ({ svc: t.provider, model: t.model })) : this.settings.get("stt_chain") || [];
    return list.map((e) => {
      if (e.svc === "local") return Object.assign({}, e, { ok: this.hasModel(e.model) && this.binOk !== false, why: this.hasModel(e.model) ? (this.binOk === false ? "whisper-cli نیست" : "") : "مدل دانلود نشده" });
      const p = this.apiProfile(e, { peek: true });
      const prov = this.settings.pool.row(e.svc);
      return Object.assign({}, e, { ok: !!p, why: p ? "" : !prov ? "سرویس تعریف نشده" : !prov.enabled ? "سرویس خاموش است" : "کلید ندارد" });
    });
  }
  ready(entry) { return this.settings.get("stt_enabled") !== false && this.chain(entry).some((e) => e.ok); }

  /* POST one chunk to /audio/transcriptions → raw answer (parseApiAnswer shape) */
  async apiTranscribe(e, prof, wav, o) {
    const textOnly = S.textOnlyModel(e.model), keys = ZLLM.keysOf(prof.key), F = prof.fetch || this.fetch;
    const url = ZLLM.cleanTok(prof.base).replace(/\/+$/, "") + "/audio/transcriptions";
    return ZLLM.withRetry(async () => {
      const fd = new FormData();
      fd.append("file", new Blob([wav], { type: "audio/wav" }), "chunk.wav");
      fd.append("model", e.model);
      fd.append("temperature", "0");
      if (textOnly) fd.append("response_format", "json");
      else {
        fd.append("response_format", "verbose_json");
        if (o.words) fd.append("timestamp_granularities[]", "word");
        fd.append("timestamp_granularities[]", "segment");
      }
      if (o.lang) fd.append("language", o.lang);
      if (o.prompt) fd.append("prompt", o.prompt);
      /* round robin over the keys, one per try, starting at the first key */
      const i = o.attempt || 0; o.attempt = i + 1;
      const key = keys.length ? keys[i % keys.length] : "";
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), prof.timeoutMs > 0 ? prof.timeoutMs : 15 * 60 * 1000);
      if (t.unref) t.unref(); // a request's timeout never keeps the process alive on its own
      let res, txt;
      try {
        res = await F(url, { method: "POST", headers: Object.assign({}, prof.headers || {}, key ? { Authorization: "Bearer " + key } : {}), body: fd, signal: ctl.signal });
        txt = await res.text();
      } catch (er) { throw new ZLLM.ApiError(ZLLM.NET_FA, "Network error: " + String((er && er.message) || er) + " · " + url, 0); }
      finally { clearTimeout(t); }
      if (!res.ok) throw ZLLM.mapError(res.status, txt, res.headers, e.model); // the pool's fetch noted it on the key
      let d; try { d = JSON.parse(txt); } catch { d = txt; }
      return S.parseApiAnswer(d);
    }, o.onRetry);
  }
  /* one chunk on an API engine; a key the provider refused (401/403, now disabled by the pool) → the next usable key */
  async apiChunk(e, wav, o) {
    let prev = "";
    for (let i = 0; ; i++) {
      const prof = this.apiProfile(e);
      if (!prof) throw new SttError("«" + e.svc + "» کلید آماده‌ای ندارد.", "no usable key: " + e.svc, { config: true });
      const ids = prof.key.join(",");
      try { return await this.apiTranscribe(e, prof, wav, o); }
      catch (er) {
        if (!(er && (er.status === 401 || er.status === 403)) || i >= 5 || ids === prev) throw er;
        prev = ids;
        const next = this.apiProfile(e, { peek: true });
        if (!next || next.key.join(",") === ids) throw er;
        o.attempt = 0;
      }
    }
  }
  /* whisper.cpp on one chunk */
  async localTranscribe(e, wav, o, dir) {
    if (!(await this.whisperAvailable())) throw new SttError("whisper.cpp روی این سرور نصب نیست.", "no whisper-cli", { config: true });
    if (!this.hasModel(e.model)) throw new SttError("مدل محلی «" + e.model + "» هنوز دانلود نشده.", "model missing", { config: true });
    const wavPath = path.join(dir, "local-chunk.wav"), outBase = path.join(dir, "local-out");
    fs.writeFileSync(wavPath, wav);
    const threads = Number(this.settings.get("stt_local_threads")) || Math.max(1, os.cpus().length);
    const args = ["-m", this.modelPath(e.model), "-f", wavPath, "-l", o.lang || "auto", "-t", String(threads), "-ojf", "-of", outBase, "-np", "-sns", "-bs", "5", "-bo", "5"];
    /* DTW word times are better at word edges; whisper.cpp turns DTW off under flash attention, so that goes off */
    if (DTW[e.model]) args.push("-dtw", DTW[e.model], "-nfa");
    if (o.prompt) args.push("--prompt", o.prompt);
    const r = await this.run(WHISPER_BIN, args, { cancelled: o.cancelled, timeout: 6 * 3600 * 1000 });
    try { fs.unlinkSync(wavPath); } catch { /* ok */ }
    if (o.cancelled && o.cancelled()) throw new SttError("لغو شد.", "cancelled", { cancelled: true });
    if (r.code !== 0) throw new SttError("whisper.cpp خطا داد.", "whisper-cli exit " + r.code + ": " + String(r.err).slice(-500));
    let j; try { j = JSON.parse(fs.readFileSync(outBase + ".json", "utf8")); } catch (er) { throw new SttError("خروجی whisper.cpp خوانده نشد.", String(er.message)); }
    finally { try { fs.unlinkSync(outBase + ".json"); } catch { /* ok */ } }
    return S.parseWhisperCpp(j);
  }
  /* one chunk with the first engine of the chain that answers; an engine that fails for a reason that is not about this
     audio (key, quota, missing route, server down after retries) is skipped for the rest of the job */
  async transcribeChunk(wav, o, dir, state) {
    const list = this.chain(state.entry).filter((e) => e.ok && !state.skip.has(e.svc + "|" + e.model));
    if (!list.length) throw state.lastErr || new SttError("هیچ سرویس گفتار به متنی آماده نیست (کلید یا مدل تنظیم نشده).", "no stt engine", { config: true });
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      try {
        const raw = e.svc === "local" ? await this.localTranscribe(e, wav, o, dir) : await this.apiChunk(e, wav, o);
        state.used = e;
        return raw;
      } catch (er) {
        if (er && er.cancelled) throw er;
        state.lastErr = er;
        this.log("stt", e.svc, e.model, "failed:", (er && (er.raw || er.message)) || er);
        state.notes.add("«" + e.svc + " | " + e.model + "» کار نکرد" + (i < list.length - 1 ? "؛ سرویس بعدی به کار رفت" : ""));
        state.skip.add(e.svc + "|" + e.model);
        if (er && (er.quota || er.status === 401 || er.status === 403 || er.config)) state.adminAlert = er;
        if (i === list.length - 1) throw er;
      }
    }
    throw state.lastErr;
  }

  /* the whole file → {cues: [{start, end, text}], lang, engine, secs, notes, removed}
     o: {lang (iso or ""), words, vad, chunkSec, dir (temp dir), cancelled, onProgress(stage, done, total), maxSecs,
     entry (the catalog stt entry to use; default the global chain)} */
  async transcribeFile(file, o) {
    const dir = o.dir, pcm = path.join(dir, "audio.pcm"), prog = o.onProgress || (() => {});
    prog("extract", 0, 1);
    const { env, secs } = await extractPcm(file, pcm, o.cancelled, (t) => prog("extract", t, o.duration || 0), o.maxSecs);
    const R = S.cueRules();
    const plan = S.planChunks(env, secs, { max: Math.min(720, Math.max(60, Number(o.chunkSec) || 600)), vad: o.vad !== false, overlap: 3 });
    const state = { skip: new Set(), notes: new Set(), lastErr: null, used: null, adminAlert: null, entry: o.entry || null };
    const lists = [];
    let lang = o.lang || "", prevCues = null, loopPrev = false;
    for (let i = 0; i < plan.chunks.length; i++) {
      if (o.cancelled && o.cancelled()) throw new SttError("لغو شد.", "cancelled", { cancelled: true });
      prog("stt", i, plan.chunks.length);
      const ch = plan.chunks[i], wav = chunkWav(pcm, ch), regs = S.chunkRegions(ch, plan.regions);
      /* context carry: the end of the previous chunk's text as the prompt, dropped after a decoder loop (index.html) */
      const prompt = prevCues && prevCues.length && !loopPrev ? ZFC.promptTail(prevCues, 200) : "";
      const raw = await this.transcribeChunk(wav, { lang, words: o.words !== false, prompt, cancelled: o.cancelled, onRetry: o.onRetry }, dir, state);
      const segs = S.sttPost(raw, ch.dur, regs, R);
      /* language lock: the first chunk with enough confident speech fixes the language for the rest (index.html) */
      if (!lang && segs.lang && ZFC.langConfident(segs, segs.langProb)) lang = segs.lang;
      if (o.words !== false && !(segs.words && segs.words.length) && segs.length) state.notes.add("زمان کلمه‌ها برنگشت؛ زمان‌بندی بخش‌ها به کار رفت");
      const cues = S.chunkCues(segs, ch, o.words !== false, R);
      lists.push(cues);
      prevCues = cues; loopPrev = !!segs.loop;
    }
    prog("stt", plan.chunks.length, plan.chunks.length);
    try { fs.unlinkSync(pcm); } catch { /* ok */ }
    const cues = S.stitch(lists, plan.chunks.map((c) => c.own), secs);
    return { cues, lang, engine: state.used, secs, notes: [...state.notes], removed: plan.removed, adminAlert: state.adminAlert };
  }

  /* phase 2 «گفتار با مدل چت صوتی» (the app's mode B, transcription only): each chunk (stt_chat_chunk_sec, cut at the
     quietest moment, silences packed out like the Whisper path) goes as a WAV to the catalog model `stt_chat_model` with
     ZLLM.audioPrompt; its [{start, end, text}] is checked with zf-core fixChatTimes and becomes cues by the same steps as a
     Whisper answer without word times (sttPost → chunkCues). Same result shape as transcribeFile. */
  chatModel(modelId) {
    const id = modelId || this.settings.get("stt_chat_model"), cat = this.settings.catalog;
    const e = id && cat ? cat.get(id) : null;
    return e && e.enabled !== false && this.engine.profile(e) ? e : null;
  }
  async transcribeChat(file, o) {
    const m = this.chatModel(o.chatModel);
    if (!m) throw new SttError("مدل چت صوتی آماده نیست.", "no stt_chat_model", { config: true });
    const dir = o.dir, pcm = path.join(dir, "audio.pcm"), prog = o.onProgress || (() => {});
    prog("extract", 0, 1);
    const { env, secs } = await extractPcm(file, pcm, o.cancelled, (t) => prog("extract", t, o.duration || 0), o.maxSecs);
    const R = S.cueRules(), st = { skip: new Set(), retries: o.retries };
    const plan = S.planChunks(env, secs, { max: Math.min(600, Math.max(15, Number(o.chatChunkSec || this.settings.get("stt_chat_chunk_sec")) || 120)), vad: o.vad !== false, overlap: 1 });
    const lists = [], notes = new Set();
    for (let i = 0; i < plan.chunks.length; i++) {
      if (o.cancelled && o.cancelled()) throw new SttError("لغو شد.", "cancelled", { cancelled: true });
      prog("stt", i, plan.chunks.length);
      const ch = plan.chunks[i], wav = chunkWav(pcm, ch), regs = S.chunkRegions(ch, plan.regions);
      const body = { model: m.model, temperature: 0, messages: [{ role: "user", content: [{ type: "text", text: ZLLM.audioPrompt({ lang: o.lang }) }, { type: "input_audio", input_audio: { data: wav.toString("base64"), format: "wav" } }] }] };
      let arr = null;
      try { const r = await this.engine.ask(m, body, { json: false, onRetry: o.onRetry }, st); arr = ZLLM.parseArr(r.text); }
      catch (er) { if (er && er.status === -1) throw new SttError("لغو شد.", "cancelled", { cancelled: true }); throw er; }
      if (!arr) { notes.add("پاسخ مدل چت صوتی برای یک بخش خوانده نشد"); arr = []; }
      const items = ZFC.fixChatTimes(arr, ch.dur).items;
      const raw = { segments: items.map((x) => ({ start: x.start, end: isFinite(x.end) ? x.end : x.start + 2, text: String(x.text || x.src || "") })), words: [], textOnly: "", lang: "" };
      lists.push(S.chunkCues(S.sttPost(raw, ch.dur, regs, R), ch, false, R));
    }
    prog("stt", plan.chunks.length, plan.chunks.length);
    try { fs.unlinkSync(pcm); } catch { /* ok */ }
    const cues = S.stitch(lists, plan.chunks.map((c) => c.own), secs);
    return { cues, lang: o.lang || "", engine: { svc: m.provider, model: m.model }, secs, notes: [...notes], removed: plan.removed, adminAlert: null };
  }

  /* LLM proofread of the recognised text (timing untouched) with the translation model `modelId`; returns new texts.
     A batch that fails keeps its recognised text. conf: {model (a catalog id chosen by planconf.js), retries, noThink} */
  async proofread(cues, modelId, lang, onProgress, cancelled, conf) {
    const C = conf || {}, cat = this.settings.catalog;
    /* the plan's / user's / settings' proofread model when it is ready; else a catalog entry with the role «proofread»
       (enabled); else the translation model */
    const chosen = C.model && cat ? cat.get(C.model) : null;
    const pr = chosen && chosen.enabled && this.engine.profile(chosen) ? chosen : cat ? cat.list("proofread").find((x) => x.enabled && this.engine.profile(x)) : null;
    const m = pr || this.engine.model(modelId), prof = this.engine.profile(m), st = { skip: new Set(), retries: C.retries }, nt = C.noThink != null ? { noThink: C.noThink } : {};
    if (!prof) return { texts: cues.map((c) => c.text), usage: { in: 0, out: 0 }, changed: 0, skipped: true };
    const texts = cues.map((c) => c.text), usage = { in: 0, out: 0 };
    let changed = 0;
    for (let a = 0; a < cues.length; a += S.PROOF_SIZE) {
      if (cancelled && cancelled()) break;
      const ids = [], lines = [];
      for (let i = a; i < Math.min(cues.length, a + S.PROOF_SIZE); i++) { ids.push(i); lines.push({ id: i, text: texts[i] }); }
      const before = cues.slice(Math.max(0, a - 4), a).map((c, k) => ({ id: Math.max(0, a - 4) + k, text: c.text }));
      const after = cues.slice(a + S.PROOF_SIZE, a + S.PROOF_SIZE + 3).map((c, k) => ({ id: a + S.PROOF_SIZE + k, text: c.text }));
      try {
        const r = await this.engine.ask(m, { model: m.model, temperature: 0, messages: [{ role: "system", content: S.proofPrompt(lang) }, { role: "user", content: JSON.stringify({ previous: before, lines, next: after }) }] },
          Object.assign({ json: true, maxTok: ZTR.outBudget(lines.map((x) => ({ text: x.text })), 2) }, nt), st);
        if (r.usage) { usage.in += r.usage.in || 0; usage.out += r.usage.out || 0; }
        const got = ZTR.matchIds(ZTR.parseIdOut(r.text), ids).got;
        ids.forEach((id) => { if (got[id] != null) { const t = S.acceptFix(texts[id], got[id]); if (t !== texts[id]) { texts[id] = t; changed++; } } });
      } catch (er) { this.log("proofread batch failed:", (er && (er.raw || er.message)) || er); }
      if (onProgress) onProgress(Math.min(cues.length, a + S.PROOF_SIZE), cues.length);
    }
    return { texts, usage, changed, model: m.model, id: m.id };
  }

  /* ---------- local models ---------- */
  async downloadModel(name, onProgress) {
    if (!S.LOCAL_MODELS.includes(name)) throw new Error("unknown model " + name);
    if (this.downloads.has(name)) return this.downloads.get(name).promise;
    const st = { got: 0, total: 0 };
    st.promise = (async () => {
      fs.mkdirSync(this.modelsDir, { recursive: true });
      const part = this.modelPath(name) + ".part";
      const res = await this.fetch(HF + name + ".bin", { redirect: "follow" });
      if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
      st.total = Number(res.headers.get("content-length")) || 0;
      const ws = fs.createWriteStream(part);
      let last = 0;
      for await (const chunk of res.body) {
        st.got += chunk.length;
        if (!ws.write(chunk)) await new Promise((r) => ws.once("drain", r));
        if (onProgress && Date.now() - last > 5000) { last = Date.now(); onProgress(st.got, st.total); }
      }
      await new Promise((r) => ws.end(r));
      if (st.total && st.got !== st.total) { try { fs.unlinkSync(part); } catch { /* ok */ } throw new Error("incomplete download"); }
      fs.renameSync(part, this.modelPath(name));
      return { size: st.got };
    })().finally(() => this.downloads.delete(name));
    this.downloads.set(name, st);
    return st.promise;
  }
  deleteModel(name) { try { fs.unlinkSync(this.modelPath(name)); return true; } catch { return false; } }
  localModels() { try { return fs.readdirSync(this.modelsDir).filter((f) => /^ggml-.*\.bin$/.test(f)).map((f) => ({ name: f.slice(5, -4), size: fs.statSync(path.join(this.modelsDir, f)).size })); } catch { return []; } }
}

/* temp files: DATA_DIR/tmp, one folder per job, removed after the job and (all of it) at start */
function tmpRoot(dataDir) { return path.join(dataDir, "tmp"); }
function cleanTmp(dataDir, olderThanSec) {
  const root = tmpRoot(dataDir);
  let n = 0;
  try {
    for (const f of fs.readdirSync(root)) {
      const p = path.join(root, f);
      try {
        if (olderThanSec && Date.now() - fs.statSync(p).mtimeMs < olderThanSec * 1000) continue;
        fs.rmSync(p, { recursive: true, force: true }); n++;
      } catch { /* in use or gone */ }
    }
  } catch { /* no tmp yet */ }
  return n;
}
function jobDir(dataDir, id) { const d = path.join(tmpRoot(dataDir), id); fs.mkdirSync(d, { recursive: true }); return d; }

module.exports = { SttEngine, SttError, run, probe, extractPcm, chunkWav, cleanTmp, jobDir, tmpRoot, HF };
