// node --test tests/bot-stt.test.js — video/audio → subtitle in the bot: chunk plan from the loudness envelope, seam
// stitching, cues from word times by the line rules, whisper.cpp JSON, hallucination filter, proofread guard, pricing,
// the admin's engine list; and (when ffmpeg is installed) the whole chat flow with a mocked Telegram, a mocked
// /audio/transcriptions and a mocked translation model: card → start → progress → Persian + source SRT, refunds.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const S = require("../bot/src/stt");
const { makeApp, msg, cb, USER, ADMIN } = require("./bot-fixtures");

const near = (a, b, eps = 0.05) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
/* an envelope (one RMS per 30 ms) with speech at amp in the given spans and a quiet floor elsewhere */
function env(total, spans, amp = 0.2, floor = 0.001) {
  const n = Math.round(total / S.FRAME), e = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i * S.FRAME; e[i] = spans.some(([a, b]) => t >= a && t < b) ? amp : floor * (1 + 0.3 * Math.sin(i)); }
  return e;
}

test("Envelope: streaming RMS over odd buffer splits equals one pass", () => {
  const pcm = Buffer.alloc(16000 * 2 * 2); // 2 s
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(8000 * Math.sin(i / 7)), i * 2);
  const one = S.envelopeOf(pcm), e = new S.Envelope();
  e.push(pcm.subarray(0, 1001)); e.push(pcm.subarray(1001, 33333)); e.push(pcm.subarray(33333));
  const two = e.result();
  assert.equal(one.length, Math.floor(32000 / 480));
  assert.deepEqual(Array.from(two), Array.from(one));
  near(one[10], 8000 / 32768 / Math.SQRT2, 0.01);
});

test("planChunks VAD on: silences cut out, regions packed into ≤ max s, owns tile the timeline, byte ranges follow the parts", () => {
  const e = env(1500, [[10, 200], [320, 500], [705, 1000], [1100, 1400]]);
  const plan = S.planChunks(e, 1500, { max: 600, vad: true });
  assert.ok(plan.regions && plan.regions.length >= 2);
  assert.ok(plan.chunks.length >= 2);
  assert.ok(plan.chunks.every((c) => c.dur <= 600 + 1e-6));
  assert.equal(plan.chunks[0].own[0], 0);
  assert.equal(plan.chunks[plan.chunks.length - 1].own[1], 1500);
  for (let i = 1; i < plan.chunks.length; i++) near(plan.chunks[i].own[0], plan.chunks[i - 1].own[1], 1e-9);
  assert.ok(plan.removed > 0.05, "leading/trailing silence removed");
  const r = S.chunkRanges(plan.chunks[0]);
  assert.equal(r.length, plan.chunks[0].parts.length);
  assert.equal(r[0][0], Math.round(plan.chunks[0].parts[0].o * 16000) * 2);
  const regs = S.chunkRegions(plan.chunks[0], plan.regions);
  assert.deepEqual(regs[0], [0, plan.chunks[0].parts[0].len]);
});

test("planChunks VAD off / steady sound: fixed chunks cut in the quietest moment, 3 s overlap", () => {
  const spans = [[0, 590], [591.2, 1300]]; // a pause at ~590.6 s
  const plan = S.planChunks(env(1300, spans), 1300, { max: 600, vad: false });
  assert.equal(plan.chunks.length, 3);
  near(plan.chunks[0].own[1], 590.6, 0.4);
  near(plan.chunks[1].a, plan.chunks[0].own[1] - 3, 0.01);
  near(plan.chunks[0].b, plan.chunks[0].own[1] + 3, 0.01);
  const steady = S.planChunks(env(100, [[0, 100]]), 100, { max: 600, vad: true });
  assert.equal(steady.chunks.length, 1); assert.equal(steady.chunks[0].parts, null);
  const silent = S.planChunks(new Float32Array(3000), 90, { max: 600 });
  assert.equal(silent.chunks.length, 0); assert.ok(silent.silent);
});

test("wavHeader: a valid 16 kHz mono 16-bit header", () => {
  const h = S.wavHeader(32000);
  assert.equal(h.toString("ascii", 0, 4), "RIFF"); assert.equal(h.readUInt32LE(24), 16000); assert.equal(h.readUInt16LE(22), 1); assert.equal(h.readUInt32LE(40), 32000);
});

test("chunkCues: word times mapped through the splice map, punctuation from the segment text, cues within 2 × 42 characters", () => {
  /* a chunk made of two parts: chunk 0–10 s = original 100–110, chunk 10–20 s = original 300–310 */
  const ch = { parts: [{ c: 0, o: 100, len: 10 }, { c: 10, o: 300, len: 10 }], own: [0, 400], dur: 20 };
  const text1 = "Hello there, my friend. How are you doing today? I hope everything is going well with you and your family.";
  const w1 = text1.replace(/[.,?]/g, "").split(" ");
  const words = w1.map((w, i) => ({ start: 0.5 + i * 0.4, end: 0.5 + i * 0.4 + 0.3, word: w }));
  const words2 = [{ start: 11, end: 11.4, word: "Goodbye" }];
  const segs = [{ start: 0.5, end: 9, text: text1 }, { start: 11, end: 11.4, text: "Goodbye!" }];
  segs.words = words.concat(words2);
  const cues = S.chunkCues(segs, ch, true, S.cueRules());
  assert.ok(cues.length >= 2);
  assert.ok(cues.every((c) => c.text.length <= 84), JSON.stringify(cues));
  near(cues[0].start, 100.5, 1e-6);
  assert.match(cues[0].text, /^Hello there,/);
  const last = cues[cues.length - 1];
  assert.equal(last.text, "Goodbye!"); near(last.start, 301, 1e-6);
  assert.ok(cues.some((c) => /today\?/.test(c.text)), "punctuation restored");
  /* without words: one cue per segment, offset chunks shift by their offset */
  const c2 = S.chunkCues([{ start: 1, end: 2, text: "Hi" }], { parts: null, offset: 597, own: [600, 1200], dur: 606 }, false, S.cueRules());
  assert.deepEqual(c2, [{ start: 598, end: 599, text: "Hi" }]);
});

test("stitch: overlap between chunks → the repeat at the seam is dropped, order and gaps cleaned", () => {
  const a = [{ start: 590, end: 592, text: "We should go now." }, { start: 598, end: 600.5, text: "Wait for me, please." }];
  const b = [{ start: 598.1, end: 600.6, text: "Wait for me, please." }, { start: 601, end: 603, text: "Okay." }];
  const out = S.stitch([a, b], [[0, 600], [600, 1200]], 1200);
  assert.deepEqual(out.map((c) => c.text), ["We should go now.", "Wait for me, please.", "Okay."]);
  assert.ok(out[1].end <= out[2].start);
});

test("sttPost: Whisper hallucinations dropped (outro credits, a line looping in silence), words inside dropped spans go too", () => {
  const raw = {
    segments: [
      { start: 0, end: 3, text: "This is real speech.", no_speech_prob: 0.01, avg_logprob: -0.2 },
      { start: 3, end: 6, text: "Thank you. Thank you. Thank you. Thank you.", no_speech_prob: 0.1, avg_logprob: -0.3 },
      { start: 50, end: 53, text: "Subtitles by the Amara.org community", no_speech_prob: 0.5, avg_logprob: -0.9 },
      { start: 54, end: 56, text: "Hello", no_speech_prob: 0.1, avg_logprob: -0.3 }
    ],
    words: [{ start: 0, end: 1, word: "This" }, { start: 50.5, end: 51, word: "Subtitles" }, { start: 54.2, end: 54.6, word: "Hello" }],
    lang: "en"
  };
  const out = S.sttPost(raw, 60, [[0, 7], [53.5, 57]], S.cueRules());
  assert.ok(!out.some((s) => /Amara/.test(s.text)));
  assert.ok(out.some((s) => s.text === "This is real speech."));
  assert.ok(out.loop, "the repeated phrase was collapsed");
  assert.ok(!out.words.some((w) => w.word === "Subtitles"));
  /* a text-only answer (gpt-4o-transcribe) is spread over the speech regions */
  const t = S.sttPost({ segments: [], words: [], textOnly: "One sentence here. Another one there." }, 20, [[2, 6], [10, 14]], S.cueRules());
  assert.equal(t.length, 2); assert.ok(t[0].start >= 2 && t[1].start >= 6);
});

test("parseApiAnswer: verbose_json with words, words nested in segments, plain json text", () => {
  const a = S.parseApiAnswer({ language: "english", text: "Hi.", segments: [{ start: 0, end: 1, text: " Hi.", no_speech_prob: 0.1 }], words: [{ start: 0.1, end: 0.5, word: "Hi" }] });
  assert.equal(a.lang, "en"); assert.equal(a.words.length, 1); assert.equal(a.segments[0].no_speech_prob, 0.1);
  const b = S.parseApiAnswer({ segments: [{ start: 0, end: 1, text: "Yo", words: [{ start: 0, end: 0.4, word: "Yo" }] }] });
  assert.equal(b.words.length, 1);
  const c = S.parseApiAnswer({ text: "Only text." });
  assert.equal(c.textOnly, "Only text."); assert.equal(c.segments.length, 0);
});

test("parseWhisperCpp: tokens → words (a leading space starts a word), special tokens skipped, DTW times preferred", () => {
  const j = {
    result: { language: "en" },
    transcription: [{
      offsets: { from: 0, to: 2400 }, text: " Hello, world!",
      tokens: [
        { text: "[_BEG_]", offsets: { from: 0, to: 0 }, t_dtw: -1 },
        { text: " Hello", offsets: { from: 100, to: 600 }, t_dtw: -1 },
        { text: ",", offsets: { from: 600, to: 650 }, t_dtw: -1 },
        { text: " wor", offsets: { from: 700, to: 900 }, t_dtw: 95, t_dtw_start: 72 },
        { text: "ld!", offsets: { from: 900, to: 1200 }, t_dtw: 118 },
        { text: "[_TT_120]", offsets: { from: 1200, to: 1200 }, t_dtw: -1 }
      ]
    }]
  };
  const r = S.parseWhisperCpp(j);
  assert.equal(r.lang, "en");
  assert.deepEqual(r.words.map((w) => w.word), ["Hello,", "world!"]);
  near(r.words[0].start, 0.1); near(r.words[0].end, 0.65);
  near(r.words[1].start, 0.72); near(r.words[1].end, 1.18);
  near(r.segments[0].end, 2.4);
});

test("acceptFix: small corrections kept; translations, rewrites and merged neighbours rejected", () => {
  assert.equal(S.acceptFix("i think their going home", "I think they're going home."), "I think they're going home.");
  assert.equal(S.acceptFix("hello there", "سلام"), "hello there");
  assert.equal(S.acceptFix("yes", "Yes, and then we went to the store and bought a lot of things for the party."), "yes");
  assert.equal(S.acceptFix("ok", ""), "ok");
});

test("sttCost: per started minute, translation price × model multiplier, at least min_cost", () => {
  const vals = { stt_price_min: 5, stt_tr_price_min: 15, min_cost: 5 };
  const st = { get: (k) => vals[k] };
  assert.equal(S.sttCost(st, 61, false, 1), 10);
  assert.equal(S.sttCost(st, 61, true, 1), 30);
  assert.equal(S.sttCost(st, 61, true, 2), 60);
  assert.equal(S.sttCost(st, 5, false, 1), 5);
  assert.equal(S.sttCost(st, 600, true, 1), 150);
  vals.stt_price_min = 0.5;
  assert.equal(S.sttCost(st, 600, false, 1), 5);
});

test("parseChain / showChain / mediaOf", () => {
  const c = S.parseChain("groq | whisper-large-v3\nopenai | gpt-4o-transcribe\nlocal | large-v3\nsttcustom | my-whisper", { groq: {}, openai: {} });
  assert.deepEqual(c.map((x) => x.svc), ["groq", "openai", "local", "sttcustom"]);
  assert.throws(() => S.parseChain("local | huge", {}), /مدل محلی/);
  assert.throws(() => S.parseChain("nope | x", { groq: {} }), /سرویس/);
  assert.match(S.showChain(c), /^1️⃣ groq \| whisper-large-v3\n↪️ openai/);
  assert.ok(S.textOnlyModel("gpt-4o-transcribe")); assert.ok(!S.textOnlyModel("whisper-large-v3"));
  assert.equal(S.mediaOf({ video: { file_id: "a", file_size: 9, duration: 12 } }).duration, 12);
  assert.equal(S.mediaOf({ voice: { file_id: "v", duration: 3 } }).kind, "voice");
  assert.equal(S.mediaOf({ document: { file_id: "d", file_name: "movie.mkv" } }).kind, "document");
  assert.equal(S.mediaOf({ document: { file_id: "d", file_name: "x.bin", mime_type: "audio/mpeg" } }).kind, "document");
  assert.equal(S.mediaOf({ document: { file_id: "d", file_name: "subs.srt" } }), null);
});

/* ---------- the chat flow (needs ffmpeg) ---------- */
let hasFfmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); } catch { hasFfmpeg = false; }
function makeWav(dir) {
  const f = path.join(dir, "speech.wav");
  /* 20 s: 440 Hz bursts 0–3, 5–8, 10–13, 15–18 s, digital silence between */
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc='0.3*sin(2*PI*440*t)*lt(mod(t,5),3)':s=16000:d=20", "-ac", "1", f]);
  return fs.readFileSync(f);
}
function sttFetch(opt = {}) {
  const log = [];
  const f = async (url, init) => {
    if (/audio\/transcriptions$/.test(url)) {
      const fd = init.body, form = {};
      for (const [k, v] of fd.entries()) form[k] = form[k] ? [].concat(form[k], v) : v;
      log.push({ url, form, headers: init.headers, wavBytes: form.file.size });
      if (opt.sttStatus) return new Response(JSON.stringify({ error: { message: "Invalid API Key" } }), { status: opt.sttStatus });
      const words = "Hello there my friend how are you".split(" ").map((w, i) => ({ word: w, start: 0.4 + i * 0.35, end: 0.7 + i * 0.35 }));
      const w2 = "I am fine thank you".split(" ").map((w, i) => ({ word: w, start: 3.6 + i * 0.4, end: 3.9 + i * 0.4 }));
      return Response.json({ language: "english", text: "Hello there, my friend. How are you? I am fine, thank you.", segments: [{ start: 0.4, end: 2.8, text: " Hello there, my friend. How are you?", no_speech_prob: 0.01, avg_logprob: -0.2 }, { start: 3.6, end: 5.5, text: " I am fine, thank you.", no_speech_prob: 0.01, avg_logprob: -0.2 }], words: words.concat(w2) });
    }
    const body = JSON.parse(init.body); log.push({ url, body });
    const sys = body.messages[0].content, items = JSON.parse(body.messages[1].content).lines;
    if (/proofread/.test(sys)) return Response.json({ choices: [{ message: { content: JSON.stringify({ t: items.map((x) => ({ id: x.id, text: x.text.replace("Hello there", "Hello, there") })) }) }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 20 } });
    if (opt.trStatus) return new Response(JSON.stringify({ error: { message: "boom" } }), { status: opt.trStatus });
    return Response.json({ choices: [{ message: { content: JSON.stringify({ t: items.map((x) => ({ id: x.id, fa: "فارسی " + x.id })) }) }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 40 } });
  };
  f.log = log;
  return f;
}
async function setup(opt = {}) {
  const fetch = sttFetch(opt);
  const ctx = makeApp({ fetch, env: opt.env });
  ctx.app.settings.set("providers", { deepseek: { key: "sk-test" }, groq: { key: "gsk-test" } });
  await ctx.app.init();
  await ctx.app.handleUpdate(msg(USER, "/start"));
  ctx.fetch = fetch;
  return ctx;
}
const card = (tg) => tg.of("sendMessage").concat(tg.of("editMessageText")).filter((c) => c.params.reply_markup && /v:\d+:go/.test(JSON.stringify(c.params.reply_markup))).pop();
const btn = (call, re) => call.params.reply_markup.inline_keyboard.flat().find((b) => re.test(b.callback_data));

test("flow: audio file → card with minutes and cost → start → word-timed source SRT + proofread + Persian SRT; tmp removed", { skip: !hasFfmpeg && "ffmpeg not installed" }, async () => {
  const { app, tg, dir, fetch } = await setup();
  tg.files.A1 = makeWav(dir);
  const c0 = app.store.user(USER).credits;
  await app.handleUpdate(msg(USER, undefined, { document: { file_id: "A1", file_name: "Talk.wav", mime_type: "audio/wav", file_size: tg.files.A1.length } }));
  const k = card(tg);
  assert.ok(k, "card shown");
  assert.match(k.params.text, /ویدیو و صدا به زیرنویس/);
  assert.match(k.params.text, /۰:۲۰/);
  assert.match(k.params.text, /هزینه: <b>۱۵<\/b>/, "1 started minute × 15");
  /* spoken language → English */
  const mid = { message_id: k.params.message_id || 500, chat: { id: USER } };
  await app.handleUpdate(cb(USER, btn(k, /:lm$/).callback_data, mid));
  const langKb = tg.last("editMessageText");
  await app.handleUpdate(cb(USER, btn(langKb, /:l:en$/).callback_data, mid));
  assert.match(tg.last("editMessageText").params.text, /زبان گفتار: انگلیسی/);
  await app.handleUpdate(cb(USER, btn(tg.last("editMessageText"), /:go$/).callback_data, { message_id: 501, chat: { id: USER } }));
  await app.idle();
  const st = fetch.log.filter((x) => /transcriptions/.test(x.url));
  assert.equal(st.length, 1, "20 s is one chunk");
  assert.equal(st[0].form.model, "whisper-large-v3");
  assert.equal(st[0].form.language, "en");
  assert.equal(st[0].form.response_format, "verbose_json");
  assert.deepEqual([].concat(st[0].form["timestamp_granularities[]"]), ["word", "segment"]);
  assert.equal(st[0].headers.Authorization, "Bearer gsk-test");
  assert.ok(st[0].wavBytes < 20 * 32000 + 100, "silence was cut out before sending");
  const docs = tg.of("sendDocument");
  const faDoc = docs.find((d) => /\.fa\.srt$/.test(d.files.document.name)), srcDoc = docs.find((d) => /\.en\.srt$/.test(d.files.document.name));
  assert.ok(faDoc && srcDoc, docs.map((d) => d.files.document.name).join(","));
  const src = srcDoc.files.document.data.toString("utf8").replace(/^\ufeff/, "");
  assert.match(src, /^1\n00:00:00,\d{3} --> /);
  assert.match(src, /Hello, there/, "proofread applied");
  const fsrt = faDoc.files.document.data.toString("utf8");
  assert.match(fsrt, /فارسی 0/);
  assert.equal((fsrt.match(/-->/g) || []).length, (src.match(/-->/g) || []).length, "same timing as the source");
  assert.equal(app.store.user(USER).credits, c0 - 15);
  const job = app.store.get("SELECT * FROM jobs WHERE source='stt'");
  assert.equal(job.status, "done"); assert.ok(job.result && job.result_src); assert.ok(job.tokens_in > 0);
  const edits = tg.of("editMessageText").filter((c) => c.params.message_id === 501).map((c) => c.params.text);
  assert.match(edits[edits.length - 1], /زیرنویس آماده شد/);
  assert.deepEqual(fs.readdirSync(path.join(dir, "tmp")), [], "temp files removed");
  /* library re-download sends both files */
  await app.handleUpdate(msg(USER, "/my"));
  const dl = tg.last("sendMessage").params.reply_markup.inline_keyboard.flat().find((b) => /^dl:s/.test(b.callback_data));
  const before = tg.of("sendDocument").length;
  await app.handleUpdate(cb(USER, dl.callback_data));
  assert.equal(tg.of("sendDocument").length - before, 2);
});

test("flow: source only; the STT key is refused → everything refunded, admin told, tmp removed", { skip: !hasFfmpeg && "ffmpeg not installed" }, async () => {
  const { app, tg, dir } = await setup({ sttStatus: 401 });
  app.settings.set("stt_chain", [{ svc: "groq", model: "whisper-large-v3" }]);
  tg.files.A2 = makeWav(dir);
  const c0 = app.store.user(USER).credits;
  await app.handleUpdate(msg(USER, undefined, { audio: { file_id: "A2", file_name: "a.wav", duration: 20, file_size: tg.files.A2.length } }));
  let k = card(tg);
  const mid = { message_id: 600, chat: { id: USER } };
  await app.handleUpdate(cb(USER, btn(k, /:md:src$/).callback_data, mid));
  k = tg.last("editMessageText");
  assert.match(k.params.text, /فقط زیرنویس زبان اصلی/);
  assert.match(k.params.text, /هزینه: <b>۵<\/b>/);
  await app.handleUpdate(cb(USER, btn(k, /:go$/).callback_data, { message_id: 601, chat: { id: USER } }));
  await app.idle();
  assert.equal(app.store.user(USER).credits, c0);
  assert.equal(app.store.get("SELECT status FROM jobs WHERE source='stt'").status, "failed");
  assert.match(tg.of("editMessageText").filter((c) => c.params.message_id === 601).pop().params.text, /برگشت داده شد/);
  assert.ok(tg.of("sendMessage").some((c) => c.params.chat_id === ADMIN && /گفتار به متن/.test(c.params.text)));
  assert.deepEqual(fs.readdirSync(path.join(dir, "tmp")), []);
});

test("flow: translation fails → the source SRT is still sent and the translation part refunded", { skip: !hasFfmpeg && "ffmpeg not installed" }, async () => {
  const { app, tg, dir } = await setup({ trStatus: 400 });
  app.settings.set("stt_proofread", false);
  tg.files.A3 = makeWav(dir);
  const c0 = app.store.user(USER).credits;
  await app.handleUpdate(msg(USER, undefined, { video: { file_id: "A3", file_name: "v.mp4", duration: 20, file_size: tg.files.A3.length } }));
  await app.handleUpdate(cb(USER, btn(card(tg), /:go$/).callback_data, { message_id: 701, chat: { id: USER } }));
  await app.idle();
  const names = tg.of("sendDocument").map((d) => d.files.document.name);
  assert.ok(names.some((n) => /\.(en|src)\.srt$/.test(n)) && !names.some((n) => /\.fa\.srt$/.test(n)), names.join(","));
  assert.equal(app.store.user(USER).credits, c0 - 5, "only the transcription minute is kept");
});

test("too big for the public Bot API: a Persian explanation, nothing downloaded; queue limit", async () => {
  const { app, tg } = await setup();
  await app.handleUpdate(msg(USER, undefined, { video: { file_id: "BIG", file_name: "big.mp4", duration: 3600, file_size: 300 * 1048576 } }));
  const t = tg.last("sendMessage").params.text;
  assert.match(t, /۳۰۰ مگابایت/); assert.match(t, /۲۰ مگابایت/); assert.match(t, /Bot API شخصی/);
  assert.equal(tg.of("getFile").length, 0);
  /* too long */
  await app.handleUpdate(msg(USER, undefined, { audio: { file_id: "LONG", duration: 300 * 60, file_size: 1000 } }));
  assert.match(tg.last("sendMessage").params.text, /بیشترین مدت/);
  /* the queue is full */
  app.settings.set("stt_queue_max", 0);
  await app.handleUpdate(msg(USER, undefined, { audio: { file_id: "Q", duration: 30, file_size: 1000 } }));
  await app.handleUpdate(cb(USER, btn(card(tg), /:go$/).callback_data, { message_id: 801, chat: { id: USER } }));
  const ans = tg.last("answerCallbackQuery");
  assert.match(ans.params.text, /صف/);
});

test("admin /panel: the speech-to-text group lists the engines and their state, edits the chain and prices", async () => {
  const { app, tg } = await setup();
  await app.handleUpdate(msg(ADMIN, "/start"));
  await app.handleUpdate(cb(ADMIN, "a:g:stt"));
  const g = tg.last("editMessageText");
  assert.match(g.params.text, /گفتار به متن/);
  assert.match(g.params.text, /✅ اصلی: groq \| whisper-large-v3/);
  assert.match(g.params.text, /⚠️ جایگزین: openai \| whisper-1 — کلید ندارد/);
  await app.handleUpdate(cb(ADMIN, "a:e:stt_chain"));
  await app.handleUpdate(msg(ADMIN, "openai | gpt-4o-transcribe\nlocal | large-v3"));
  assert.deepEqual(app.settings.get("stt_chain"), [{ svc: "openai", model: "gpt-4o-transcribe" }, { svc: "local", model: "large-v3" }]);
  const after = tg.last("sendMessage").params;
  assert.match(after.text, /مدل دانلود نشده/);
  assert.ok(after.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "a:dl:large-v3"));
  await app.handleUpdate(cb(ADMIN, "a:e:stt_tr_price_min"));
  await app.handleUpdate(msg(ADMIN, "۲۰"));
  assert.equal(app.settings.get("stt_tr_price_min"), 20);
  await app.handleUpdate(cb(ADMIN, "a:k:sttcustom"));
  await app.handleUpdate(msg(ADMIN, "http://whisper:8000/v1"));
  assert.deepEqual(app.settings.get("stt_custom"), { base: "http://whisper:8000/v1", key: "" });
});

test("flow: a video that claims a shorter length than it has → the extra minutes are charged, or the job stops with a full refund", { skip: !hasFfmpeg && "ffmpeg not installed" }, async () => {
  const { app, tg, dir } = await setup();
  app.settings.set("stt_proofread", false);
  const f = path.join(dir, "long.wav");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc='0.3*sin(2*PI*440*t)*lt(mod(t,5),3)':s=16000:d=150", "-ac", "1", f]);
  tg.files.L1 = fs.readFileSync(f); tg.files.L2 = tg.files.L1;
  /* enough credit: 1 minute on the card (15), 3 minutes in the file (45) */
  const c0 = app.store.user(USER).credits;
  await app.handleUpdate(msg(USER, undefined, { video: { file_id: "L1", file_name: "fake.mp4", duration: 10, file_size: tg.files.L1.length } }));
  assert.match(card(tg).params.text, /هزینه: <b>۱۵<\/b>/);
  await app.handleUpdate(cb(USER, btn(card(tg), /:go$/).callback_data, { message_id: 901, chat: { id: USER } }));
  await app.idle();
  const j1 = app.store.get("SELECT * FROM jobs WHERE source='stt' ORDER BY rowid DESC LIMIT 1");
  assert.equal(j1.status, "done"); assert.equal(j1.cost, 45);
  assert.equal(app.store.user(USER).credits, c0 - 45);
  /* not enough credit for the real length → nothing kept */
  app.store.run("UPDATE users SET credits=20 WHERE id=?", USER);
  await app.handleUpdate(msg(USER, undefined, { video: { file_id: "L2", file_name: "fake2.mp4", duration: 10, file_size: tg.files.L2.length } }));
  await app.handleUpdate(cb(USER, btn(card(tg), /:go$/).callback_data, { message_id: 902, chat: { id: USER } }));
  await app.idle();
  assert.equal(app.store.user(USER).credits, 20);
  assert.match(tg.of("editMessageText").filter((c) => c.params.message_id === 902).pop().params.text, /مدت واقعی این فایل ۳ دقیقه/);
  /* longer than stt_max_min → stops, refunded */
  app.settings.set("stt_max_min", 2);
  app.store.run("UPDATE users SET credits=500 WHERE id=?", USER);
  await app.handleUpdate(msg(USER, undefined, { audio: { file_id: "L1", file_name: "l.wav", duration: 30, file_size: tg.files.L1.length } }));
  await app.handleUpdate(cb(USER, btn(card(tg), /:go$/).callback_data, { message_id: 903, chat: { id: USER } }));
  await app.idle();
  assert.equal(app.store.user(USER).credits, 500);
  assert.match(tg.of("editMessageText").filter((c) => c.params.message_id === 903).pop().params.text, /بیشترین مدت/);
  assert.deepEqual(fs.readdirSync(path.join(dir, "tmp")), []);
});

test("extractPcm: never more audio than maxSecs; a playlist cannot make ffmpeg open a URL", { skip: !hasFfmpeg && "ffmpeg not installed" }, async () => {
  const { extractPcm, probe } = require("../bot/src/transcribe");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "zfpcm-"));
  const f = path.join(dir, "a.wav");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=440:d=10", "-ac", "1", f]);
  const r = await extractPcm(f, path.join(dir, "a.pcm"), null, null, 4);
  assert.ok(Math.abs(r.secs - 4) < 0.1, String(r.secs));
  const pl = path.join(dir, "x.m3u8");
  fs.writeFileSync(pl, "#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nhttp://127.0.0.1:9/secret.ts\n#EXT-X-ENDLIST\n");
  await assert.rejects(() => extractPcm(pl, path.join(dir, "b.pcm")));
  await assert.rejects(() => probe(pl));
});

test("media cards: only the newest unstarted cards keep their downloaded file", { skip: !hasFfmpeg && "ffmpeg not installed" }, async () => {
  const { app, tg, dir } = await setup();
  const wav = makeWav(dir);
  for (const id of ["D1", "D2", "D3", "D4"]) { tg.files[id] = wav; await app.handleUpdate(msg(USER, undefined, { document: { file_id: id, file_name: id + ".wav", mime_type: "audio/wav", file_size: wav.length } })); }
  const withFile = app.store.all("SELECT id FROM media WHERE path IS NOT NULL");
  assert.equal(withFile.length, 2);
  assert.equal(fs.readdirSync(path.join(dir, "tmp")).length, 2);
});
