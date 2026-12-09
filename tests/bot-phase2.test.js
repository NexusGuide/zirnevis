// node --test tests/bot-phase2.test.js — phase 2: the app's options in the bot. Features (on/off, access, price, cap; the
// per-plan flags of phase 3 enforced), the shared prompt (target language, censor, review, speakers), the subtitle files
// (SRT / VTT / ASS / TXT, bilingual, speaker labels), the subtitle card with «⚙️ گزینه‌های بیشتر» (several target
// languages, formats, review, style), the job screen (log, download in another format, rerun, cancel), resuming after a
// restart, and the panel (/admin/features, /admin/jobs/<id>, JSON routes). With ffmpeg: syncing a subtitle to the audio,
// speaker labels and burn-in.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { makeApp, msg, cb, SRT, ADMIN, USER } = require("./bot-fixtures");
const { ZLLM } = require("../bot/src/shared");
const F = require("../bot/src/formats");
const { FEATS } = require("../bot/src/features");

const WHO = { actor: "web:owner", ip: "1.2.3.4" };
let hasFfmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); } catch { hasFfmpeg = false; }
let hasLibass = false;
try { hasLibass = /\ssubtitles\s/.test(execFileSync("ffmpeg", ["-hide_banner", "-filters"], { stdio: ["ignore", "pipe", "ignore"] }).toString()); } catch { /* no ffmpeg */ }

const kbOf = (call) => call.params.reply_markup.inline_keyboard.flat();
const btn = (call, re) => kbOf(call).find((b) => re.test(b.callback_data));
const doc = (uid, name, fileId) => msg(uid, undefined, { document: { file_id: fileId, file_name: name, file_size: 200 } });

/* an OpenAI-compatible fake: translations «<lang> <id>», the review pass «بهتر <id>», speakers alternate A/B, Whisper as in bot-stt */
function smartFetch(opt = {}) {
  const log = [];
  const f = async (url, init) => {
    if (/audio\/transcriptions$/.test(url)) {
      log.push({ url, stt: true });
      if (opt.hangStt) return new Promise(() => {});
      return Response.json({ language: "english", text: "Hello there. How are you? I am fine.", segments: [{ start: 0.4, end: 2.8, text: " Hello there. How are you?", no_speech_prob: 0.01, avg_logprob: -0.2 }, { start: 5.4, end: 7.5, text: " I am fine, thank you.", no_speech_prob: 0.01, avg_logprob: -0.2 }] });
    }
    const body = JSON.parse(init.body); log.push({ url, body });
    if (Array.isArray(body.messages[0].content)) {
      /* audio sent to a chat model */
      if (opt.hangAudio) return new Promise(() => {});
      return Response.json({ choices: [{ message: { content: JSON.stringify([{ start: 1.1, end: 3.3, text: "Chat heard this." }, { start: 6.1, end: 8.8, text: "And this too." }]) }, finish_reason: "stop" }], usage: { prompt_tokens: 300, completion_tokens: 40 } });
    }
    if (opt.hang && !/senior subtitle editor/.test(body.messages[0].content)) return new Promise(() => {});
    const sys = String(body.messages[0].content), user = JSON.parse(body.messages[1].content);
    const ok = (content, u) => Response.json({ choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) }, finish_reason: "stop" }], usage: u || { prompt_tokens: 100, completion_tokens: 40 } });
    if (/senior subtitle editor/.test(sys)) return ok({ t: user.cues.map((x) => ({ id: x.id, fa: "بهتر " + x.id })) });
    if (/label who speaks/.test(sys)) return ok(JSON.stringify(user.cues.map((_, i) => (i % 2 ? "B" : "A"))));
    if (/proofread/.test(sys)) return ok({ t: user.lines.map((x) => ({ id: x.id, text: x.text })) });
    const lang = /fluent English/.test(sys) ? "EN" : /fluent Arabic/.test(sys) ? "AR" : "FA";
    return ok({ t: user.lines.map((x) => ({ id: x.id, fa: lang === "FA" ? "فارسی " + x.id : lang === "AR" ? "عربي " + x.id : "English " + x.id })) });
  };
  f.log = log;
  return f;
}

test("features: defaults, validation and audit, who may use an option, prices per job / minute / line / percent, the quote", () => {
  const { app } = makeApp();
  const Fe = app.settings.features;
  assert.equal(Fe.conf("burn_in").on, true); assert.equal(Fe.conf("dubbing").on, false);
  assert.match(Fe.available("dubbing"), /TTS/); assert.match(Fe.available("ocr"), /OCR/); assert.match(Fe.available("stt_chat"), /مدل چت/);
  assert.equal(Fe.allowed("dubbing", USER, false).why, "unavailable");
  assert.throws(() => Fe.save({ burn_in: { on: "on", access: "everyone", price: 1, per: "min" } }, WHO), /دسترسی/);
  assert.throws(() => Fe.save({ burn_in: { on: "on", access: "all", price: -1, per: "min" } }, WHO), /قیمت/);
  assert.throws(() => Fe.save({ burn_in: { on: "on", access: "all", price: 1.5, per: "min" } }, WHO), /قیمت/);
  Fe.save({ burn_in: { on: "on", access: "plan", price: "۴", per: "min", cap: 30 }, review: { on: "on", access: "admin", price: 50, per: "pct" }, style: { on: "off", access: "all", price: 0, per: "job" } }, WHO);
  const a = app.store.all("SELECT * FROM admin_audit WHERE action='setting.set' AND target='features'");
  assert.equal(a.length, 1); assert.equal(a[0].actor, "web:owner"); assert.match(a[0].after, /"burn_in":\{"on":true,"access":"plan","price":4/);
  assert.equal(Fe.price("burn_in", { mins: 7 }), 28); assert.equal(Fe.cap("burn_in"), 30);
  assert.equal(Fe.price("review", { cost: 31 }), 16, "50 % of 31, rounded up");
  assert.deepEqual([Fe.allowed("style", USER).why, Fe.allowed("review", USER, false).why, Fe.allowed("review", ADMIN, true).ok, Fe.allowed("burn_in", USER, false).why], ["off", "admin", true, "plan"]);
  /* a subscriber whose plan has burn_in may use it; another plan does not open it */
  app.settings.plans.save({ id: "pro", title: "حرفه‌ای", price: 1000, days: 30, quotas: {}, features: { burn_in: { on: true } } }, WHO, true);
  app.settings.plans.save({ id: "lite", title: "سبک", price: 500, days: 30, quotas: {}, features: {} }, WHO, true);
  app.store.touchUser({ id: 3001 }); app.store.touchUser({ id: 3002 });
  app.settings.plans.grant(3001, "pro", { idem: "t1" }); app.settings.plans.grant(3002, "lite", { idem: "t2" });
  assert.equal(Fe.allowed("burn_in", 3001, false).ok, true); assert.equal(Fe.allowed("burn_in", 3002, false).why, "plan");
  /* a quote: two languages (100 % of one language's cost for the second), review (admin-only here but priced), formats */
  const q = Fe.quote({ langs: ["fa", "en"], review: true, formats: ["srt", "vtt"], burn: true }, { cost: 20, mins: 3, translate: true });
  assert.deepEqual(q.lines, [["multi_lang", 20], ["review", 20], ["burn_in", 12]]);
  assert.equal(q.extra, 52); assert.deepEqual(q.features, ["burn_in"]); assert.deepEqual(q.langs, ["fa", "en"]); assert.deepEqual(q.formats, ["srt", "vtt"]);
  assert.deepEqual(Fe.refused({ langs: ["fa", "en", "ar", "tr"], review: true }, USER, false, true).sort(), ["multi_lang", "review"], "more languages than the cap, review for admins only");
  for (const id of Object.keys(FEATS)) assert.ok(app.texts.list().some((x) => x.key === "opt.name." + id), "user-facing name of " + id);
});

test("plans: target languages other than Persian and formats other than SRT need the plan's flags (phase-3 flags enforced)", () => {
  const { app } = makeApp();
  const P = app.settings.plans;
  P.save({ id: "a", title: "A", price: 1, days: 30, quotas: { sub_files: { on: true, limit: null } }, features: { sub_translate: { on: true } } }, WHO, true);
  P.save({ id: "b", title: "B", price: 1, days: 30, quotas: { sub_files: { on: true, limit: null } }, features: { sub_translate: { on: true }, target_langs: { on: true, list: "en" }, export_formats: { on: true, list: "" } } }, WHO, true);
  const sa = P.get("a"), sb = P.get("b");
  const need = (langs, formats) => ({ metrics: { sub_files: 1 }, features: ["sub_translate"], langs, formats });
  const subA = P.grant(USER, "a", { idem: "x1" }), subB = P.grant(USER + 1, "b", { idem: "x2" });
  assert.equal(P.check(subA, USER, need(["fa"], ["srt"])), null);
  assert.match(P.check(subA, USER, need(["fa", "en"], ["srt"])), /زبان مقصد «en»/);
  assert.match(P.check(subA, USER, need(["fa"], ["srt", "vtt"])), /قالب «VTT»/);
  assert.equal(P.check(subB, USER + 1, need(["fa", "en"], ["srt", "vtt", "ass"])), null, "on + empty list = every format");
  assert.match(P.check(subB, USER + 1, need(["ar"], ["srt"])), /«ar»/);
  assert.ok(sa && sb);
});

test("formats: SRT, VTT, ASS and TXT; bilingual; speaker labels; an SRT read back", () => {
  const tr = [{ start: 1, end: 2.5, text: "سلام", spk: "A" }, { start: 3, end: 4, text: "خوبی؟", spk: "B" }], src = [{ text: "Hello" }, { text: "How are you?" }];
  const srt = F.render("srt", tr).text;
  assert.ok(srt.startsWith("\ufeff1\n00:00:01,000 --> 00:00:02,500\nسلام\n"));
  assert.match(F.render("vtt", tr).text, /^WEBVTT\n\n1\n00:00:01\.000 --> 00:00:02\.500\nسلام/);
  const ass = F.render("ass", F.zip(tr, src), { bilingual: true, rtl: true, style: { font: "Vazirmatn", size: 40 } }).text;
  assert.match(ass, /Style: Default,Vazirmatn,40,/); assert.match(ass, /Dialogue: 0,0:00:01\.00,0:00:02\.50,Default,,0,0,0,,\u202bسلام\\N\{\\rSource\}Hello/);
  assert.equal(F.render("txt", F.zip(tr, src), { bilingual: true }).text, "\ufeffسلام\nHello\nخوبی؟\nHow are you?\n");
  assert.match(F.render("srt", tr, { speakers: "label" }).text, /A: سلام[\s\S]*B: خوبی؟/);
  const dash = F.render("srt", tr, { speakers: "dash" }).text;
  assert.match(dash, /\nسلام\n/); assert.match(dash, /\n- خوبی؟\n/);
  assert.deepEqual(F.fromSrt(srt).map((c) => [c.start, c.end, c.text]), [[1, 2.5, "سلام"], [3, 4, "خوبی؟"]]);
  assert.equal(F.fileName("Ep 1", "en", "vtt", true), "Ep 1.en.dual.vtt");
});

test("shared prompt (zf-llm): another target language, censoring, sound tags; the review pass and speaker labels with any ask()", async () => {
  const en = ZLLM.systemPrompt({ lang: "en", tone: "formal", profanity: "censor", sdh: true });
  assert.match(en, /^You translate subtitles into natural, fluent English\./);
  assert.match(en, /IMPORTANT: the target language is English, not Persian/);
  assert.doesNotMatch(en, /professional Persian film subtitler/, "the Persian craft rules only for Persian");
  assert.match(en, /first letter followed by ∗/); assert.match(en, /Sound tags/); assert.doesNotMatch(en, /«را»/, "the Persian break rule only for Persian");
  const fa = ZLLM.systemPrompt({ tone: "natural" });
  assert.match(fa, /professional Persian film subtitler/); assert.match(fa, /«را»/);
  assert.equal(ZLLM.fit("hello world", null, "en"), "hello world");
  const asks = [];
  const ask = async (body) => { asks.push(body); const u = JSON.parse(body.messages[1].content); return { text: JSON.stringify({ t: u.cues.filter((x) => x.id !== 1).map((x) => ({ id: x.id, fa: x.text + "!" })) }), usage: { in: 5, out: 2 } }; };
  const rv = await ZLLM.reviewTexts(["a", "b", "c"], ["الف", "ب", ""], { ask, model: "m", size: 2 });
  assert.deepEqual(rv.out, ["الف!", "ب", ""]); assert.equal(rv.changed, 1); assert.deepEqual(rv.usage, { in: 5, out: 2 });
  assert.match(asks[0].messages[0].content, /senior subtitle editor polishing a Persian \(Farsi\)/);
  const sp = await ZLLM.labelSpeakers([{ start: 0, end: 1, text: "x" }, { start: 1, end: 2, text: "y" }], { ask: async () => ({ text: '```json\n["A","B"]\n```' }), model: "m" });
  assert.deepEqual(sp.ids, ["A", "B"]); assert.equal(sp.ok, true);
  const bad = await ZLLM.labelSpeakers([{ start: 0, end: 1, text: "x" }], { ask: async () => ({ text: "no" }), model: "m" });
  assert.deepEqual(bad, { ids: [""], ok: false, usage: { in: 0, out: 0 } });
  assert.deepEqual(ZLLM.parseArr('{"segments":[{"start":1}]}'), [{ start: 1 }]);
  assert.match(ZLLM.audioPrompt({ lang: "en" }), /The spoken language is English/);
});

test("subtitle card: «⚙️ گزینه‌های بیشتر» → Persian + English, SRT + VTT, review, free style; the price shows the options; files and the job screen", async () => {
  const fetch = smartFetch();
  const { app, tg } = makeApp({ fetch });
  await app.init();
  tg.files.F1 = SRT;
  await app.handleUpdate(doc(USER, "Ep1.srt", "F1"));
  let c = tg.last("sendMessage");
  const M = { message_id: 50, chat: { id: USER } };
  assert.match(c.params.text, /هزینه: <b>۵<\/b>/, "3 lines → the minimum 5");
  const P = btn(c, /:o$/).callback_data;
  await app.handleUpdate(cb(USER, P, M));
  let o = tg.last("editMessageText");
  assert.ok(kbOf(o).some((b) => /^🌐 زبان مقصد/.test(b.text)));
  assert.ok(kbOf(o).some((b) => /^🚫 /.test(b.text) && /دوبله/.test(b.text)) === false, "dubbing is off by default: hidden");
  await app.handleUpdate(cb(USER, P + ":lg", M));
  await app.handleUpdate(cb(USER, P + ":l:en", M));
  o = tg.last("editMessageText");
  assert.ok(kbOf(o).some((b) => b.text === "✓ انگلیسی") && kbOf(o).some((b) => b.text === "✓ فارسی"));
  await app.handleUpdate(cb(USER, P + ":fm", M));
  await app.handleUpdate(cb(USER, P + ":f:vtt", M));
  await app.handleUpdate(cb(USER, P + ":rv", M));
  await app.handleUpdate(cb(USER, P + ":st", M));
  await app.handleUpdate(cb(USER, P + ":s:free", M));
  await app.handleUpdate(cb(USER, P.replace(/:o$/, ":bk"), M));
  c = tg.last("editMessageText");
  assert.match(c.params.text, /🌐 زبان مقصد: فارسی، انگلیسی/); assert.match(c.params.text, /سبک: آزاد\/بومی/); assert.match(c.params.text, /بازبینی دور دوم: روشن/); assert.match(c.params.text, /قالب: SRT، VTT/);
  /* 5 for the file + 100 % (5) for the second language + 50 % review per language (⌈2.5⌉ × 2) */
  assert.match(c.params.text, /➕ گزینه‌ها: ۱۱ اعتبار/); assert.match(c.params.text, /هزینه: <b>۱۶<\/b>/);
  const c0 = app.store.user(USER).credits;
  await app.handleUpdate(cb(USER, btn(c, /:go$/).callback_data, M));
  await app.idle();
  const names = tg.of("sendDocument").map((d) => d.files.document.name).sort();
  assert.deepEqual(names, ["Ep1.en.srt", "Ep1.en.vtt", "Ep1.fa.srt", "Ep1.fa.vtt"]);
  const enSrt = tg.of("sendDocument").find((d) => d.files.document.name === "Ep1.en.srt").files.document.data.toString("utf8");
  assert.match(enSrt, /بهتر 0/, "the review pass replaced the first translation");
  const trSys = fetch.log.filter((x) => x.body && /You translate subtitles/.test(x.body.messages[0].content));
  assert.ok(trSys.some((x) => /fluent English/.test(x.body.messages[0].content) && /FREE \/ LOCALIZED/.test(x.body.messages[0].content)));
  assert.equal(app.store.user(USER).credits, c0 - 16);
  const job = app.store.get("SELECT * FROM jobs WHERE source='bot'");
  assert.equal(job.status, "done"); assert.deepEqual(Object.keys(JSON.parse(job.outputs).tracks), ["fa", "en"]);
  assert.deepEqual(JSON.parse(app.store.get("SELECT prefs FROM users WHERE id=?", USER).prefs).langs, ["fa", "en"], "the next card starts from these options");
  /* the job screen: the log, downloads in every format, run again */
  await app.handleUpdate(cb(USER, "jb:" + job.id, M));
  const js = tg.last("editMessageText");
  assert.match(js.params.text, /در صف قرار گرفت/); assert.match(js.params.text, /ترجمه به انگلیسی: ۳ از ۳ خط/); assert.match(js.params.text, /بازبینی دور دوم \(فارسی\)/); assert.match(js.params.text, /تمام شد/);
  assert.ok(kbOf(js).some((b) => b.callback_data === "jd:" + job.id + ":en:ass:0"));
  await app.handleUpdate(cb(USER, "jd:" + job.id + ":en:ass:0", M));
  const ass = tg.last("sendDocument");
  assert.equal(ass.files.document.name, "Ep1.en.ass"); assert.match(ass.files.document.data.toString("utf8"), /\[Events\][\s\S]*Dialogue: 0,0:00:01\.00/);
  await app.handleUpdate(cb(USER, "jd:" + job.id + ":fa:srt:1", M));
  const dual = tg.last("sendDocument").files.document;
  assert.equal(dual.name, "Ep1.fa.dual.srt"); assert.match(dual.data.toString("utf8"), /فارسی|بهتر/); assert.match(dual.data.toString("utf8"), /Hello there\./);
  await app.handleUpdate(cb(USER, "jr:" + job.id, M));
  const again = tg.last("sendMessage");
  assert.match(again.params.text, /Ep1\.srt — ۳ خط/); assert.match(again.params.text, /🌐 زبان مقصد: فارسی، انگلیسی/, "same options");
});

test("options locked or not on this server: 💎 / 🚫 marks answer why; a card with an option the user lost cannot start", async () => {
  const { app, tg } = makeApp({ fetch: smartFetch() });
  await app.init();
  const Fe = app.settings.features;
  Fe.save({ review: { on: "on", access: "plan", price: 0, per: "job" }, dubbing: { on: "on", access: "all", price: 0, per: "min" } }, WHO);
  const calls = [], orig = tg.call.bind(tg);
  tg.call = async (m, p) => { if (m === "answerCallbackQuery") calls.push(p); return orig(m, p); };
  tg.files.F1 = SRT;
  await app.handleUpdate(doc(USER, "A.srt", "F1"));
  const c = tg.last("sendMessage"), M = { message_id: 51, chat: { id: USER } }, P = btn(c, /:o$/).callback_data;
  await app.handleUpdate(cb(USER, P, M));
  const o = tg.last("editMessageText");
  const lock = kbOf(o).find((b) => /^💎 /.test(b.text));
  assert.ok(lock && /بازبینی/.test(lock.text), kbOf(o).map((b) => b.text).join(" | "));
  await app.handleUpdate(cb(USER, lock.callback_data, M));
  assert.equal(calls.pop().text, app.t("opt.needPlan"));
  /* the user had review on from before; the admin then made it plan-only → the card shows why and will not start */
  await app.handleUpdate(cb(USER, P.replace(/:o$/, ":x"), M));
  app.store.setPrefs(USER, Object.assign(app.store.prefs(USER), { review: true }));
  tg.files.F2 = SRT;
  await app.handleUpdate(doc(USER, "B.srt", "F2"));
  const c2 = tg.last("sendMessage");
  assert.match(c2.params.text, /این گزینه‌ها برای شما فعال نیست: بازبینی دور دوم ترجمه/);
  assert.ok(!kbOf(c2).some((b) => /:go$/.test(b.callback_data)), "no start button");
  /* dubbing switched on by the admin is still not on this server: the video card shows 🚫 and says so */
  app.settings.set("providers", { deepseek: { key: "sk-test" }, groq: { key: "gsk-test" } });
  await app.handleUpdate(msg(USER, undefined, { voice: { file_id: "V1", duration: 30, file_size: 5000 } }));
  const v = tg.last("sendMessage"), VP = btn(v, /^v:\d+:o$/).callback_data;
  await app.handleUpdate(cb(USER, VP, M));
  const vk = kbOf(tg.last("editMessageText")), na = vk.find((b) => /^🚫 .*دوبله/.test(b.text));
  assert.ok(na, vk.map((b) => b.text).join(" | "));
  assert.ok(vk.some((b) => /^🚫 .*چت صوتی/.test(b.text)), "no audio-chat model chosen → not available either");
  await app.handleUpdate(cb(USER, na.callback_data, M));
  assert.match(calls.pop().text, /روی این سرور در دسترس نیست: این سرور موتور تبدیل متن به گفتار ندارد/);
});

test("job queue: a batch cut by a restart runs again once (charged once); with resume off it fails and is refunded; cancel a running batch", async () => {
  const hang = smartFetch({ hang: true });
  const { app, tg, cfg } = makeApp({ fetch: hang });
  await app.init();
  tg.files.F1 = SRT;
  await app.handleUpdate(doc(USER, "R.srt", "F1"));
  const c = tg.last("sendMessage"), c0 = app.store.user(USER).credits;
  await app.handleUpdate(cb(USER, btn(c, /:go$/).callback_data, { message_id: 60, chat: { id: USER } }));
  await new Promise((r) => setTimeout(r, 30));
  const j = app.store.get("SELECT * FROM jobs WHERE source='bot'");
  assert.equal(j.status, "running"); assert.equal(app.store.user(USER).credits, c0 - 5);
  /* «restart»: a new process on the same database */
  const { App } = require("../bot/src/app");
  const app2 = new App({ cfg, store: app.store, tg, fetch: smartFetch(), log: () => {} });
  await app2.init();
  await app2.idle();
  const j2 = app.store.get("SELECT * FROM jobs WHERE id=?", j.id);
  assert.equal(j2.status, "done"); assert.equal(j2.attempts, 1); assert.equal(app.store.user(USER).credits, c0 - 5, "charged once");
  assert.ok(app2.jobLog.list(j.id).some((x) => /دوباره شروع شد/.test(x.text)));
  assert.match(tg.last("editMessageText").params.text, /ترجمه تمام شد/);
  /* resume off → failed and refunded */
  const b = makeApp({ fetch: smartFetch({ hang: true }) });
  await b.app.init();
  b.app.settings.set("job_resume", false);
  b.tg.files.F1 = SRT;
  await b.app.handleUpdate(doc(USER, "S.srt", "F1"));
  const cc = b.tg.last("sendMessage"), b0 = b.app.store.user(USER).credits;
  await b.app.handleUpdate(cb(USER, btn(cc, /:go$/).callback_data, { message_id: 61, chat: { id: USER } }));
  await new Promise((r) => setTimeout(r, 30));
  const b2 = new App({ cfg: b.cfg, store: b.app.store, tg: b.tg, fetch: smartFetch(), log: () => {} });
  await b2.init();
  assert.equal(b.app.store.get("SELECT status FROM jobs WHERE source='bot'").status, "failed");
  assert.equal(b.app.store.user(USER).credits, b0);
  /* cancel from the progress message of a running batch */
  const d = makeApp({ fetch: smartFetch({ hang: true }) });
  await d.app.init();
  d.tg.files.F1 = SRT;
  await d.app.handleUpdate(doc(USER, "T.srt", "F1"));
  const dc = d.tg.last("sendMessage"), d0 = d.app.store.user(USER).credits;
  await d.app.handleUpdate(cb(USER, btn(dc, /:go$/).callback_data, { message_id: 62, chat: { id: USER } }));
  await new Promise((r) => setTimeout(r, 30));
  const jd = d.app.store.get("SELECT * FROM jobs WHERE source='bot'");
  await d.app.handleUpdate(cb(USER, "jc:" + jd.id, { message_id: 63, chat: { id: USER } }));
  assert.equal(d.app.running.get(jd.batch_id).cancel, true);
});

test("panel: /admin/features saves every option (audited) and /admin/jobs/<id> shows the log; JSON routes", async () => {
  const { Api } = require("../bot/src/api");
  const { app } = makeApp({ fetch: smartFetch() });
  await app.init();
  const api = new Api(app);
  const a = await api.listen(0, "127.0.0.1"), base = "http://127.0.0.1:" + a.port;
  const auth = api.panel.auth;
  auth.completeSetup(auth.newSetupToken(), "owner", "a long pass phrase");
  const se = auth.createSession({ userId: 1 });
  const hdr = { Cookie: "__Host-zb_s=" + se.id };
  try {
    let r = await fetch(base + "/admin/features", { headers: hdr });
    let html = await r.text();
    assert.equal(r.status, 200);
    assert.match(html, /زیرنویس سوخته/); assert.match(html, /name="f_burn_in_price"/); assert.match(html, /این سرور موتور تبدیل متن به گفتار \(TTS\) ندارد/);
    const form = { csrf: se.csrf };
    for (const id of Object.keys(FEATS)) { const c = app.settings.features.conf(id); Object.assign(form, { ["f_" + id + "_on"]: c.on ? "on" : "off", ["f_" + id + "_access"]: c.access, ["f_" + id + "_price"]: String(c.price), ["f_" + id + "_per"]: c.per, ["f_" + id + "_cap"]: String(c.cap) }); }
    form.f_burn_in_price = "9"; form.f_speakers_access = "plan";
    r = await fetch(base + "/admin/features", { method: "POST", redirect: "manual", headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded", Origin: base }, hdr), body: new URLSearchParams(form).toString() });
    assert.equal(r.status, 303);
    assert.equal(app.settings.features.conf("burn_in").price, 9); assert.equal(app.settings.features.conf("speakers").access, "plan");
    form.f_burn_in_price = "x";
    r = await fetch(base + "/admin/features", { method: "POST", redirect: "manual", headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded", Origin: base }, hdr), body: new URLSearchParams(form).toString() });
    assert.equal(r.status, 400);
    r = await fetch(base + "/admin/settings/feat", { headers: hdr }); html = await r.text();
    assert.match(html, /name="target_langs"/); assert.match(html, /name="line_profiles"/); assert.match(html, /name="burn_crf"/); assert.match(html, /name="job_resume"/);
    /* a job and its log */
    app.store.run("INSERT INTO jobs(id,user_id,source,name,status,cost,opts,created_at) VALUES('jx1',?, 'bot','x.srt','done',5,'{\"langs\":[\"fa\",\"en\"]}',0)", USER);
    app.jobLog.add("jx1", "یک رویداد <b>");
    r = await fetch(base + "/admin/jobs/jx1", { headers: hdr }); html = await r.text();
    assert.equal(r.status, 200); assert.match(html, /یک رویداد &lt;b&gt;/); assert.match(html, /fa، en/);
    const J = (p, body) => fetch(base + p, { method: body ? "POST" : "GET", headers: Object.assign({ "X-CSRF": se.csrf, "Content-Type": "application/json", Origin: base }, hdr), body: body ? JSON.stringify(body) : undefined }).then((x) => x.json());
    const g = await J("/api/admin/features");
    assert.equal(g.ok, true); assert.ok(g.features.some((x) => x.id === "burn_in" && x.price === 9)); assert.ok(g.targets.some((x) => x.code === "en"));
    const sv = await J("/api/admin/features/save", { features: { burn_in: { on: true, access: "all", price: 2, per: "min", cap: 10 } } });
    assert.equal(sv.ok, true); assert.equal(app.settings.features.conf("burn_in").price, 2);
    const jg = await J("/api/admin/jobs/get?id=jx1");
    assert.equal(jg.ok, true); assert.equal(jg.job.id, "jx1"); assert.equal(jg.log.length, 1); assert.equal(jg.job.result, undefined);
    const jc = await J("/api/admin/jobs/cancel", { id: "jx1" });
    assert.equal(jc.ok, true); assert.equal(jc.cancelling, false, "a finished job is not cancelled");
  } finally { await api.close(); await app.idle(); app.store.close(); }
});

/* ---------- with ffmpeg ---------- */
function makeWav(dir) {
  const f = path.join(dir, "speech.wav");
  /* 30 s: 440 Hz «speech» at 1–3.5, 6–9, 12–13.5, 17–20.5, 24–27 s, silence between */
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc='0.3*sin(2*PI*440*t)*(between(t,1,3.5)+between(t,6,9)+between(t,12,13.5)+between(t,17,20.5)+between(t,24,27))':s=16000:d=30", "-ac", "1", f]);
  return fs.readFileSync(f);
}
function makeVideo(dir) {
  const f = path.join(dir, "clip.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=8", "-f", "lavfi", "-i", "aevalsrc='0.3*sin(2*PI*440*t)*lt(mod(t,5),3)':s=16000:d=8", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", f]);
  return fs.readFileSync(f);
}

test("sync: an existing subtitle 2 s late is re-timed to the audio (offline aligner), formats as chosen", { skip: !hasFfmpeg && "ffmpeg not installed" }, async () => {
  const { app, tg, dir } = makeApp({ fetch: smartFetch() });
  app.settings.set("providers", { deepseek: { key: "sk-test" }, groq: { key: "gsk-test" } });
  await app.init();
  tg.files.A1 = makeWav(dir);
  const late = [[1, 3.5], [6, 9], [12, 13.5], [17, 20.5], [24, 27]].map(([a, b], i) => (i + 1) + "\n" + F.render("srt", [{ start: a + 2, end: b + 2, text: "x" }]).text.replace(/^\ufeff1\n/, "").split("\n")[0] + "\nLine " + i + "\n").join("\n");
  tg.files.S1 = late;
  await app.handleUpdate(msg(USER, undefined, { audio: { file_id: "A1", file_name: "talk.wav", duration: 30, file_size: tg.files.A1.length } }));
  const k = tg.last("sendMessage"), M = { message_id: 70, chat: { id: USER } };
  await app.handleUpdate(cb(USER, btn(k, /:md:sync$/).callback_data, M));
  assert.match(tg.last("sendMessage").params.text, /همگام شود بفرستید/);
  await app.handleUpdate(doc(USER, "late.srt", "S1"));
  const card = tg.last("editMessageText");
  assert.match(card.params.text, /زیرنویس برای همگام‌سازی: late\.srt \(۵ خط\)/); assert.match(card.params.text, /هزینه: <b>۱۰<\/b>/);
  await app.handleUpdate(cb(USER, btn(card, /:go$/).callback_data, { message_id: 71, chat: { id: USER } }));
  await app.idle();
  const out = tg.of("sendDocument").pop();
  assert.equal(out.files.document.name, "talk.synced.srt");
  const cues = F.fromSrt(out.files.document.data.toString("utf8"));
  assert.equal(cues.length, 5);
  [1, 6, 12, 17, 24].forEach((t, i) => assert.ok(Math.abs(cues[i].start - t) < 0.3, "cue " + i + " at " + cues[i].start));
  const j = app.store.get("SELECT * FROM jobs WHERE source='stt'");
  assert.equal(j.status, "done"); assert.ok(app.jobLog.list(j.id).some((x) => /همگام‌سازی: جابه‌جایی -2/.test(x.text)), app.jobLog.list(j.id).map((x) => x.text).join(" | "));
  assert.deepEqual(fs.readdirSync(path.join(dir, "tmp")), []);
});

test("speech: speaker labels from the model, source-only in SRT + TXT; burn-in onto the video (libass)", { skip: !(hasFfmpeg && hasLibass) && "ffmpeg with libass not installed" }, async () => {
  const fetch = smartFetch();
  const { app, tg, dir } = makeApp({ fetch });
  app.settings.set("providers", { deepseek: { key: "sk-test" }, groq: { key: "gsk-test" } });
  app.settings.set("stt_proofread", false);
  await app.init();
  tg.files.V1 = makeVideo(dir);
  await app.handleUpdate(msg(USER, undefined, { video: { file_id: "V1", file_name: "clip.mp4", duration: 8, file_size: tg.files.V1.length } }));
  const k = tg.last("sendMessage"), M = { message_id: 80, chat: { id: USER } }, P = btn(k, /^v:\d+:o$/).callback_data;
  await app.handleUpdate(cb(USER, btn(k, /:md:src$/).callback_data, M));
  for (const a of ["sp", "bu", "fm", "f:txt"]) await app.handleUpdate(cb(USER, P + ":" + a, M));
  await app.handleUpdate(cb(USER, P.replace(/:o$/, ":bk"), M));
  const c = tg.last("editMessageText");
  assert.match(c.params.text, /👥 برچسب گوینده/); assert.match(c.params.text, /🔥 زیرنویس سوخته/);
  /* 5 a minute (source) + speakers 2/min + burn-in 3/min */
  assert.match(c.params.text, /هزینه: <b>۱۰<\/b>/);
  await app.handleUpdate(cb(USER, btn(c, /:go$/).callback_data, { message_id: 81, chat: { id: USER } }));
  await app.idle();
  const docs = tg.of("sendDocument").map((d) => d.files.document);
  const srt = docs.find((d) => d.name === "clip.en.srt"), txt = docs.find((d) => d.name === "clip.en.txt");
  assert.ok(srt && txt, docs.map((d) => d.name).join(","));
  assert.match(srt.data.toString("utf8"), /A: Hello/); assert.match(srt.data.toString("utf8"), /B: /);
  const vid = tg.of("sendVideo").pop();
  assert.ok(vid, "the burned video was sent");
  assert.equal(vid.files.video.name, "clip.sub.mp4"); assert.ok(vid.files.video.data.length > 1000);
  const j = app.store.get("SELECT * FROM jobs WHERE source='stt'");
  assert.equal(j.status, "done"); assert.ok(app.jobLog.list(j.id).some((x) => /ویدیوی زیرنویس‌دار ساخته شد/.test(x.text)));
  assert.ok(fetch.log.some((x) => x.body && /label who speaks/.test(x.body.messages[0].content)));
});

test("speech: «گفتار با مدل چت صوتی» sends the audio to the catalog model; a video job cut by a restart runs again", { skip: !hasFfmpeg && "ffmpeg not installed" }, async () => {
  const fetch = smartFetch();
  const { app, tg, dir } = makeApp({ fetch });
  app.settings.set("providers", { deepseek: { key: "sk-test" }, groq: { key: "gsk-test" } });
  app.settings.set("stt_proofread", false);
  app.settings.set("stt_chat_model", "eco");
  await app.init();
  tg.files.A1 = makeWav(dir);
  await app.handleUpdate(msg(USER, undefined, { audio: { file_id: "A1", file_name: "talk.wav", duration: 30, file_size: tg.files.A1.length } }));
  const k = tg.last("sendMessage"), M = { message_id: 90, chat: { id: USER } }, P = btn(k, /^v:\d+:o$/).callback_data;
  await app.handleUpdate(cb(USER, btn(k, /:md:src$/).callback_data, M));
  await app.handleUpdate(cb(USER, P + ":ch", M));
  await app.handleUpdate(cb(USER, P.replace(/:o$/, ":bk"), M));
  const c = tg.last("editMessageText");
  assert.match(c.params.text, /🗣 گفتار با مدل چت صوتی/);
  await app.handleUpdate(cb(USER, btn(c, /:go$/).callback_data, { message_id: 91, chat: { id: USER } }));
  await app.idle();
  const audio = fetch.log.filter((x) => x.body && Array.isArray(x.body.messages[0].content));
  assert.ok(audio.length >= 1 && audio[0].body.messages[0].content[1].type === "input_audio" && audio[0].body.messages[0].content[1].input_audio.format === "wav");
  assert.ok(!fetch.log.some((x) => x.stt), "no Whisper request");
  const src = tg.of("sendDocument").map((d) => d.files.document).find((d) => /\.srt$/.test(d.name));
  assert.match(src.data.toString("utf8"), /Chat heard this\./);
  /* resume: the transcription hangs, the bot restarts, the job runs again from the Telegram file */
  const h = makeApp({ fetch: smartFetch({ hangStt: true }) });
  h.app.settings.set("providers", { deepseek: { key: "sk-test" }, groq: { key: "gsk-test" } });
  h.app.settings.set("stt_proofread", false);
  await h.app.init();
  h.tg.files.A1 = makeWav(h.dir);
  await h.app.handleUpdate(msg(USER, undefined, { audio: { file_id: "A1", file_name: "talk.wav", duration: 30, file_size: h.tg.files.A1.length } }));
  const hk = h.tg.last("sendMessage"), c0 = h.app.store.user(USER).credits;
  await h.app.handleUpdate(cb(USER, btn(hk, /:md:src$/).callback_data, { message_id: 92, chat: { id: USER } }));
  await h.app.handleUpdate(cb(USER, btn(h.tg.last("editMessageText"), /:go$/).callback_data, { message_id: 93, chat: { id: USER } }));
  for (let i = 0; i < 100 && h.app.store.get("SELECT status FROM jobs WHERE source='stt'").status !== "running"; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(h.app.store.user(USER).credits, c0 - 5);
  const { App } = require("../bot/src/app");
  const h2 = new App({ cfg: h.cfg, store: h.app.store, tg: h.tg, fetch: smartFetch(), log: () => {} });
  await h2.init();
  await h2.idle();
  const j = h.app.store.get("SELECT * FROM jobs WHERE source='stt'");
  assert.equal(j.status, "done"); assert.equal(j.attempts, 1); assert.equal(h.app.store.user(USER).credits, c0 - 5, "charged once");
  assert.ok(h2.jobLog.list(j.id).some((x) => /دوباره شروع شد/.test(x.text)));
});
