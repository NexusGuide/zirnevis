/* The job queue of phase 2, around the jobs table: a log per job (job_logs, shown to the user under the job and to the
   admin in the panel), the job's input kept for «اجرای دوباره» and for resuming after a restart (job_inputs), the job
   screen in «📚 کتابخانهٔ من» (status, options, log; download in every allowed format and language, bilingual, the
   burned video; run again; cancel), and the clean-up of old logs and inputs (setting job_log_keep_days).
   Resuming itself is App.recover (subtitle batches) and MediaFlow.recover (video/audio): a job cut by a restart runs
   again from its stored input, charged once, at most job_resume_max times. */
"use strict";
const { fa } = require("./billing");
const F = require("./formats");
const TX = require("./texts");

const J = {
  title: "📄 <b>{name}</b>",
  status: "وضعیت: {status}",
  stQueued: "⏳ در صف",
  stRunning: "🔄 در حال اجرا",
  stDone: "✅ انجام شد",
  stFailed: "❌ ناموفق",
  stCancelled: "✖️ لغو شد",
  when: "زمان: {date}",
  cost: "هزینه: {cost} اعتبار{back}",
  costBack: " ({n} برگشت)",
  langs: "زبان‌ها: {langs}",
  error: "خطا: {error}",
  logHead: "گزارش:",
  logLine: "• {text}",
  noLog: "(گزارشی نیست)",
  cancelAsked: "درخواست لغو ثبت شد.",
  notRunning: "این کار در حال اجرا نیست.",
  noInput: "ورودی این کار دیگر نگه داشته نشده؛ فایل را دوباره بفرستید.",
  notAllowed: "این قالب یا زبان برای شما فعال نیست.",
  log_queued: "در صف قرار گرفت",
  log_started: "شروع شد",
  log_resumed: "پس از راه‌اندازی دوبارهٔ ربات دوباره شروع شد (بار {n})",
  log_done: "تمام شد: {n} خط",
  log_failed: "ناموفق: {error}",
  log_cancelled: "لغو شد",
  log_refund: "{n} اعتبار برگشت",
  log_lang: "ترجمه به {lang}: {done} از {lines} خط",
  log_review: "بازبینی دور دوم ({lang}): {n} خط بهتر شد",
  log_stt: "گفتار به متن: {n} خط ({engine})",
  log_spk: "برچسب گوینده: {n} گوینده",
  log_sync: "همگام‌سازی: جابه‌جایی {offset} ثانیه، اطمینان {conf}٪",
  log_burn: "ویدیوی زیرنویس‌دار ساخته شد ({mb} مگابایت)",
  log_burnFail: "زیرنویس سوخته ساخته نشد: {error}",
  log_note: "{text}",
  log_models: "مدل‌ها: {list}",
  log_modelFb: "مدل «{from}» برای {role} در دسترس نبود؛ «{to}» به کار رفت",
  noModel: "هیچ",
  role_translate: "ترجمه",
  role_review: "بازبینی",
  role_stt: "گفتار به متن",
  role_stt_chat: "چت صوتی",
  role_proofread: "بازبینی متن گفتار",
  role_speakers: "برچسب گوینده",
  synced: "زیرنویس همگام‌شده"
};
TX.register("job", "کارها: صفحهٔ کار، گزارش و صف", "job.", J, {
  title: "صفحهٔ کار: عنوان ({name}، HTML)", status: "وضعیت ({status})", stQueued: "وضعیت: در صف", stRunning: "وضعیت: در حال اجرا", stDone: "وضعیت: انجام شد", stFailed: "وضعیت: ناموفق", stCancelled: "وضعیت: لغو",
  when: "زمان ({date})", cost: "هزینه ({cost} {back})", costBack: "اعتبار برگشتی ({n})", langs: "زبان‌ها ({langs})", error: "خطا ({error})", logHead: "عنوان گزارش", logLine: "هر خط گزارش ({text})", noLog: "گزارش خالی",
  cancelAsked: "لغو ثبت شد", notRunning: "کار در جریان نیست", noInput: "ورودی کار نیست", notAllowed: "قالب/زبان مجاز نیست",
  log_queued: "گزارش: در صف", log_started: "گزارش: شروع", log_resumed: "گزارش: ادامه پس از ری‌استارت ({n})", log_done: "گزارش: پایان ({n})", log_failed: "گزارش: ناموفق ({error})", log_cancelled: "گزارش: لغو",
  log_refund: "گزارش: برگشت اعتبار ({n})", log_lang: "گزارش: ترجمهٔ یک زبان ({lang} {done} {lines})", log_review: "گزارش: بازبینی ({lang} {n})", log_stt: "گزارش: گفتار به متن ({n} {engine})", log_spk: "گزارش: گوینده‌ها ({n})",
  log_sync: "گزارش: همگام‌سازی ({offset} {conf})", log_burn: "گزارش: زیرنویس سوخته ({mb})", log_burnFail: "گزارش: زیرنویس سوخته نشد ({error})", log_note: "گزارش: یادداشت ({text})", log_models: "گزارش: مدل‌های به‌کاررفته ({list})", log_modelFb: "گزارش: جایگزینی مدل حذف/خاموش‌شده ({from} {role} {to})", noModel: "نام «هیچ مدلی»",
  role_translate: "نام نقش: ترجمه", role_review: "نام نقش: بازبینی", role_stt: "نام نقش: گفتار به متن", role_stt_chat: "نام نقش: چت صوتی", role_proofread: "نام نقش: بازبینی متن گفتار", role_speakers: "نام نقش: برچسب گوینده", synced: "نام خروجی همگام‌سازی"
});
const J_BTN = { dl: "⬇️ {lang} · {fmt}", dlDual: "⬇️ دوزبانه · {fmt}", dlSrc: "⬇️ متن اصلی · {fmt}", dlVideo: "🎬 ویدیوی زیرنویس‌دار", rerun: "🔁 اجرای دوباره", cancel: "✖️ لغو کار", refresh: "🔄 تازه کردن", back: "↩️ کتابخانه" };
TX.register("jobbtn", "کارها: دکمه‌ها", "job.btn.", J_BTN, { dl: "دانلود یک زبان و قالب ({lang} {fmt})", dlDual: "دانلود دوزبانه ({fmt})", dlSrc: "دانلود متن اصلی ({fmt})", dlVideo: "ویدیوی زیرنویس‌دار", rerun: "اجرای دوباره", cancel: "لغو کار", refresh: "تازه کردن", back: "بازگشت به کتابخانه" });

function nowS() { return Math.floor(Date.now() / 1000); }
function jparse(v, d) { try { const x = JSON.parse(v); return x == null ? d : x; } catch { return d; } }
function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
const LOG_MAX = 200;

class JobLog {
  constructor(store) { this.s = store; }
  /* one line in job id's log (key: a «job.log_*» text, vars) — stored as the rendered line, so it reads the same later */
  add(id, text) {
    if (!id || !text) return;
    try {
      this.s.run("INSERT INTO job_logs(job_id,at,text) VALUES(?,?,?)", String(id), nowS(), String(text).slice(0, 500));
      const n = this.s.get("SELECT COUNT(*) AS n FROM job_logs WHERE job_id=?", String(id)).n;
      if (n > LOG_MAX) this.s.run("DELETE FROM job_logs WHERE job_id=? AND id IN (SELECT id FROM job_logs WHERE job_id=? ORDER BY id LIMIT ?)", String(id), String(id), n - LOG_MAX);
    } catch { /* a log line must never stop a job */ }
  }
  list(id, limit = 50) { return this.s.all("SELECT at, text FROM (SELECT * FROM job_logs WHERE job_id=? ORDER BY id DESC LIMIT ?) ORDER BY id", String(id), limit); }
  saveInput(id, kind, data) { this.s.run("INSERT INTO job_inputs(job_id,kind,data,created_at) VALUES(?,?,?,?) ON CONFLICT(job_id) DO UPDATE SET kind=excluded.kind, data=excluded.data", String(id), kind, typeof data === "string" ? data : JSON.stringify(data), nowS()); }
  input(id) { const r = this.s.get("SELECT kind, data FROM job_inputs WHERE job_id=?", String(id)); return r ? { kind: r.kind, data: r.kind === "cues" ? jparse(r.data, []) : r.data } : null; }
  /* logs and inputs of jobs that finished more than `days` ago */
  sweep(days) {
    const t = nowS() - Math.max(1, Number(days) || 30) * 86400;
    const a = this.s.run("DELETE FROM job_logs WHERE job_id IN (SELECT id FROM jobs WHERE status IN ('done','failed','cancelled') AND COALESCE(finished_at, created_at) < ?)", t).changes;
    const b = this.s.run("DELETE FROM job_inputs WHERE job_id IN (SELECT id FROM jobs WHERE status IN ('done','failed','cancelled') AND COALESCE(finished_at, created_at) < ?)", t).changes;
    return Number(a) + Number(b);
  }
}

/* a finished job's files: {tracks: [{lang, track}], src: track | null, video: file_id | null} */
function outputsOf(j) {
  const o = jparse(j.outputs, null), opts = jparse(j.opts, {});
  const tracks = [], ids = o && Array.isArray(o.spk) ? o.spk : null;
  /* the speaker of each cue (when the job labelled them) goes back on the cues, so a download shows the labels again */
  const withSpk = (t) => (ids && t.length === ids.length ? t.map((c, i) => Object.assign(c, { spk: ids[i] || "" })) : t);
  if (o && o.tracks) for (const [lang, srt] of Object.entries(o.tracks)) tracks.push({ lang, track: withSpk(F.fromSrt(srt)) });
  else if (j.result) tracks.push({ lang: (opts.langs && opts.langs[0]) || "fa", track: F.fromSrt(j.result) });
  const srcSrt = (o && o.src) || j.result_src || null;
  return { tracks, src: srcSrt ? withSpk(F.fromSrt(srcSrt)) : null, srcLang: opts.srcLang || "src", video: o && o.video ? o.video : null, opts, speakers: !!ids };
}

class JobScreens {
  constructor(app) { this.app = app; }
  get s() { return this.app.store; }
  get log() { return this.app.jobLog; }
  t(k, v) { return this.app.t(k, v); }
  stName(st) { return this.t({ queued: "job.stQueued", running: "job.stRunning", done: "job.stDone", failed: "job.stFailed", cancelled: "job.stCancelled" }[st] || "job.stQueued"); }
  /* the formats this user may download: the admin's list ∩ the plan / feature rules (SRT always) */
  formatsFor(uid) {
    const f = this.app.settings.features, all = f.formats();
    if (!f.on("formats", uid, this.app.isAdmin(uid))) return ["srt"];
    return all;
  }
  view(uid, id) {
    const j = this.s.get("SELECT * FROM jobs WHERE id=? AND user_id=?", id, uid);
    if (!j) return null;
    const out = outputsOf(j), app = this.app, lines = [this.t("job.title", { name: esc(j.name) }), this.t("job.status", { status: this.stName(j.status) }),
      this.t("job.when", { date: fa(require("./jalali").jday(j.created_at)) }), this.t("job.cost", { cost: fa(j.cost), back: j.refunded ? this.t("job.costBack", { n: fa(j.refunded) }) : "" })];
    if (out.tracks.length) lines.push(this.t("job.langs", { langs: esc(out.tracks.map((x) => app.targetName(x.lang)).join("، ")) }));
    if (j.status === "failed" && j.error) lines.push(this.t("job.error", { error: esc(j.error) }));
    const lg = this.log.list(j.id, 12);
    lines.push("", this.t("job.logHead"));
    lines.push(lg.length ? lg.map((x) => this.t("job.logLine", { text: esc(x.text) })).join("\n") : this.t("job.noLog"));
    const kb = [], P = "jd:" + j.id + ":";
    if (j.status === "done") {
      const fm = this.formatsFor(uid);
      for (const tr of out.tracks.slice(0, 5)) kb.push(fm.map((f) => ({ text: this.t("job.btn.dl", { lang: app.targetName(tr.lang), fmt: f.toUpperCase() }), callback_data: P + tr.lang + ":" + f + ":0" })));
      if (out.src && out.tracks.length && app.settings.features.on("bilingual", uid, app.isAdmin(uid))) kb.push(fm.map((f) => ({ text: this.t("job.btn.dlDual", { fmt: f.toUpperCase() }), callback_data: P + out.tracks[0].lang + ":" + f + ":1" })));
      if (out.src) kb.push(fm.map((f) => ({ text: this.t("job.btn.dlSrc", { fmt: f.toUpperCase() }), callback_data: P + "src:" + f + ":0" })));
      if (out.video) kb.push([{ text: this.t("job.btn.dlVideo"), callback_data: "jv:" + j.id }]);
    }
    const row = [];
    if (j.status === "queued" || j.status === "running") row.push({ text: this.t("job.btn.cancel"), callback_data: "jc:" + j.id }, { text: this.t("job.btn.refresh"), callback_data: "jb:" + j.id });
    else row.push({ text: this.t("job.btn.rerun"), callback_data: "jr:" + j.id });
    kb.push(row, [{ text: this.t("job.btn.back"), callback_data: "my:0" }, { text: this.t("btn.menu"), callback_data: "u:menu" }]);
    return { text: lines.join("\n"), kb: { inline_keyboard: kb }, job: j };
  }
  async show(uid, id, msg) {
    const v = this.view(uid, id);
    if (!v) return this.app.send(uid, this.t("gone"));
    const extra = { parse_mode: "HTML", reply_markup: v.kb };
    return msg ? this.app.edit(msg.chat.id, msg.message_id, v.text, extra) : this.app.send(uid, v.text, extra);
  }
  /* jd:<job>:<lang | src>:<fmt>:<dual> */
  async download(uid, rest) {
    const [id, lang, fmt, dual] = rest.split(":"), app = this.app;
    const f = this.file(uid, id, lang, fmt, dual === "1");
    if (f.error) return app.send(uid, f.error);
    return app.tg.upload("sendDocument", { chat_id: uid, caption: f.job.name }, { document: { buffer: Buffer.from(f.text, "utf8"), name: f.name, type: f.mime } });
  }
  /* one output file of a finished job, rendered (the chat's «⬇️» buttons and the mini app's downloads) → {name, text, mime,
     job} or {error: text}. lang: a target language or «src»; the format and bilingual rules of the user's plan apply */
  file(uid, id, lang, fmt, dual) {
    const app = this.app, j = this.s.get("SELECT * FROM jobs WHERE id=? AND user_id=?", id, uid);
    if (!j || j.status !== "done") return { error: this.t("gone") };
    if (!this.formatsFor(uid).includes(fmt)) return { error: this.t("job.notAllowed") };
    const out = outputsOf(j), base = require("./stt").baseName(j.name).replace(/\.(srt|vtt|ass|ssa)$/i, "");
    let track, code = lang, rtl;
    if (lang === "src") { track = out.src; code = out.srcLang; rtl = false; }
    else { const tr = out.tracks.find((x) => x.lang === lang); track = tr && tr.track; rtl = app.targetRtl(lang); }
    if (!track) return { error: this.t("gone") };
    const bi = !!dual && !!out.src && app.settings.features.on("bilingual", uid, app.isAdmin(uid));
    if (bi) track = F.zip(track, out.src);
    const r = F.render(fmt, track, { bilingual: bi, rtl, style: app.assStyle(), speakers: out.speakers ? app.settings.get("spk_format") : null });
    return { name: F.fileName(base, code, fmt, bi), text: r.text, mime: r.mime, job: j };
  }
  async video(uid, id) {
    const j = this.s.get("SELECT * FROM jobs WHERE id=? AND user_id=?", id, uid), out = j ? outputsOf(j) : null;
    if (!out || !out.video) return this.app.send(uid, this.t("gone"));
    return this.app.tg.call("sendVideo", { chat_id: uid, video: out.video, caption: j.name });
  }
  /* jc:<job> — a queued or running job */
  async cancel(uid, id) {
    const j = this.s.get("SELECT * FROM jobs WHERE id=? AND user_id=?", id, uid);
    if (!j || (j.status !== "queued" && j.status !== "running")) return { ok: false, text: this.t("job.notRunning") };
    return this.app.cancelJob(j) ? { ok: true, text: this.t("job.cancelAsked") } : { ok: false, text: this.t("job.notRunning") };
  }
}

module.exports = { JobLog, JobScreens, outputsOf, J, J_BTN };
