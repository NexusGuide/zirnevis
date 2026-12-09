/* Phase 2: the options of the app in the bot — each one a «feature» the admin controls from the panel (/admin/features):
   on/off, who may use it (everyone, subscribers of a plan that includes it, admins only), its price in credits (per job,
   per started minute, per subtitle line, or a percentage of the job's translation cost) and a cap (what the cap counts is
   the feature's own: languages in one job, minutes of video, characters of context…). Nothing is hardcoded: the defaults
   below are the start; the admin's version is the setting `features` ({id: {on, access, price, per, cap}}).

   The per-plan flags of phase 3 (plans.js FEATURES: speakers, burn_in, dubbing, ocr, export_formats, target_langs) are
   enforced here and in Plans.check: a job paid by a plan needs the plan's flag; with access «plan» a job paid with credits
   needs an active subscription whose plan has the flag too.

   Server limits: burn-in needs ffmpeg with libass (checked once with `ffmpeg -filters`); dubbing and OCR need engines
   this server does not have (no TTS, no OCR model), so they are plumbing only — the option shows and answers «not
   available on this server», the admin sees why. */
"use strict";
const { spawn } = require("node:child_process");
const { UserError } = require("./wallet");

/* id → {t: title, area: tr | stt | out, plan: the plan feature key (plans.js FEATURES) or null, capT: what the cap counts
   (null: no cap), def: the default {on, access, price, per, cap}} */
const FEATS = {
  targets: { t: "زبان مقصد غیر فارسی", area: "tr", plan: "target_langs", capT: null, def: { on: true, access: "all", price: 0, per: "job", cap: 0 } },
  multi_lang: { t: "خروجی چندزبانه (چند زبان در یک کار)", area: "tr", plan: "target_langs", capT: "بیشترین زبان مقصد در یک کار", def: { on: true, access: "all", price: 100, per: "pct", cap: 3 } },
  style: { t: "سبک ترجمه (وفادار، متعادل، آزاد)", area: "tr", plan: null, capT: null, def: { on: true, access: "all", price: 0, per: "job", cap: 0 } },
  profanity: { t: "ملایم‌سازی یا سانسور واژه‌های رکیک", area: "tr", plan: null, capT: null, def: { on: true, access: "all", price: 0, per: "job", cap: 0 } },
  context: { t: "دربارهٔ ویدیو (توضیح برای مدل)", area: "tr", plan: null, capT: "بیشترین نویسهٔ توضیح", def: { on: true, access: "all", price: 0, per: "job", cap: 1500 } },
  review: { t: "بازبینی دور دوم ترجمه", area: "tr", plan: null, capT: null, def: { on: true, access: "all", price: 50, per: "pct", cap: 0 } },
  line_rules: { t: "قواعد خط (نویسه در خط، تعداد خط، CPS)", area: "tr", plan: null, capT: null, def: { on: true, access: "all", price: 0, per: "job", cap: 0 } },
  stt_chat: { t: "گفتار به متن با مدل چت صوتی", area: "stt", plan: null, capT: "بیشترین مدت (دقیقه)", def: { on: true, access: "all", price: 0, per: "min", cap: 120 } },
  speakers: { t: "برچسب گوینده", area: "stt", plan: "speakers", capT: null, def: { on: true, access: "all", price: 2, per: "min", cap: 0 } },
  vad: { t: "حذف سکوت (انتخاب کاربر)", area: "stt", plan: null, capT: null, def: { on: true, access: "all", price: 0, per: "job", cap: 0 } },
  sync: { t: "همگام‌سازی زیرنویس موجود با صدا", area: "stt", plan: null, capT: "بیشترین مدت (دقیقه)", def: { on: true, access: "all", price: 10, per: "job", cap: 240 } },
  formats: { t: "قالب‌های خروجی (SRT، VTT، ASS، TXT)", area: "out", plan: "export_formats", capT: null, def: { on: true, access: "all", price: 0, per: "job", cap: 0 } },
  bilingual: { t: "زیرنویس دوزبانه (ترجمه + متن اصلی)", area: "out", plan: null, capT: null, def: { on: true, access: "all", price: 0, per: "job", cap: 0 } },
  burn_in: { t: "زیرنویس سوخته (چسباندن روی ویدیو)", area: "out", plan: "burn_in", capT: "بیشترین مدت ویدیو (دقیقه)", def: { on: true, access: "all", price: 3, per: "min", cap: 60 } },
  dubbing: { t: "دوبله (متن به گفتار)", area: "out", plan: "dubbing", capT: "بیشترین مدت (دقیقه)", def: { on: false, access: "plan", price: 30, per: "min", cap: 30 } },
  ocr: { t: "زیرنویس از تصویر ویدیو (OCR)", area: "stt", plan: "ocr", capT: "بیشترین مدت (دقیقه)", def: { on: false, access: "plan", price: 10, per: "min", cap: 60 } }
};
const ACCESS = { all: "همه", plan: "فقط مشترکان پلنی که آن را دارد", admin: "فقط ادمین‌ها" };
const PER = { job: "هر کار", min: "هر دقیقه", line: "هر خط", pct: "درصدِ هزینهٔ ترجمه" };
const AREA = { tr: "ترجمه", stt: "گفتار و صدا", out: "خروجی" };
const FORMATS = ["srt", "vtt", "ass", "txt"];
const STYLES = ["faithful", "balanced", "free"];
const PROFANITY = ["keep", "soften", "censor"];

function int(v, name, min, max) {
  const n = Number(String(v == null ? "" : v).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٬,\s]/g, ""));
  if (!Number.isSafeInteger(n) || n < (min || 0) || (max != null && n > max)) throw new UserError("«" + name + "»: عدد صحیح " + (min || 0) + (max != null ? " تا " + max : " یا بیشتر") + ".");
  return n;
}
function boolOf(v) { return v === true || v === "on" || v === 1 || v === "1" || v === "true"; }

/* ffmpeg with the libass «subtitles» filter (burn-in), checked once */
let burnOk = null;
function probeBurn(run) {
  if (burnOk != null) return Promise.resolve(burnOk);
  return new Promise((resolve) => {
    let out = "", p;
    const done = (v) => { burnOk = v; resolve(v); };
    try { p = (run || spawn)("ffmpeg", ["-hide_banner", "-filters"], { stdio: ["ignore", "pipe", "ignore"] }); } catch { return done(false); }
    p.stdout.on("data", (d) => { out += d; });
    p.on("error", () => done(false));
    p.on("close", () => done(/\ssubtitles\s/.test(out)));
  });
}

class Features {
  /* settings: Settings (get/set/plans/audit) */
  constructor(settings) { this.settings = settings; }
  get plans() { return this.settings.plans; }
  /* the admin's version merged over the defaults: {id: {on, access, price, per, cap}} */
  conf(id) {
    const d = FEATS[id];
    if (!d) return null;
    const all = this.settings.get("features"), x = all && typeof all === "object" && all[id] && typeof all[id] === "object" ? all[id] : {};
    return Object.assign({}, d.def, x);
  }
  all() { return Object.keys(FEATS).map((id) => Object.assign({ id, title: FEATS[id].t, area: FEATS[id].area, plan: FEATS[id].plan, capT: FEATS[id].capT, available: this.available(id) }, this.conf(id))); }
  /* the panel's form → the setting; every value checked; audited by Settings.set */
  save(vals, who) {
    const out = {};
    for (const id of Object.keys(FEATS)) {
      const v = vals && vals[id];
      if (!v) { out[id] = this.conf(id); continue; }
      const access = String(v.access || "all");
      if (!ACCESS[access]) throw new UserError("«" + FEATS[id].t + "»: دسترسی نادرست.");
      const per = String(v.per || FEATS[id].def.per);
      if (!PER[per]) throw new UserError("«" + FEATS[id].t + "»: واحد قیمت نادرست.");
      out[id] = { on: boolOf(v.on), access, price: int(v.price == null || v.price === "" ? 0 : v.price, FEATS[id].t + " / قیمت", 0, 1000000), per, cap: FEATS[id].capT ? int(v.cap == null || v.cap === "" ? 0 : v.cap, FEATS[id].t + " / سقف", 0, 100000) : 0 };
    }
    this.settings.set("features", out, who);
    return out;
  }
  /* what this server can do: "" or why not (Persian, for the panel and the user) */
  available(id, uid) {
    if (id === "dubbing") return "این سرور موتور تبدیل متن به گفتار (TTS) ندارد.";
    if (id === "ocr") return "این سرور موتور خواندن متن از تصویر (OCR) ندارد.";
    if (id === "burn_in" && burnOk === false) return "ffmpeg این سرور فیلتر subtitles (libass) ندارد.";
    if (id === "stt_chat") {
      /* the audio-chat model of the user's plan or special override counts too (planconf.js) */
      let m = this.settings.get("stt_chat_model");
      if (!m && uid != null && this.settings.planconf) { try { const r = this.settings.planconf.resolve(uid).models.stt_chat; m = r ? r.id : ""; } catch { /* no tables yet */ } }
      if (!m) return "مدل چت صوتی در تنظیمات انتخاب نشده.";
    }
    return "";
  }
  /* may uid use feature id → {ok: true} | {ok: false, why: off | admin | plan | unavailable, text} */
  allowed(id, uid, isAdmin) {
    const c = this.conf(id), d = FEATS[id];
    if (!c) return { ok: false, why: "off" };
    const na = this.available(id, uid);
    if (na) return { ok: false, why: "unavailable", text: na };
    if (!c.on) return { ok: false, why: "off" };
    if (c.access === "admin" && !isAdmin) return { ok: false, why: "admin" };
    if (c.access === "plan" && !isAdmin) {
      const subs = this.plans ? this.plans.active(uid) : [];
      const has = subs.some((s) => !d.plan || (s.features[d.plan] && s.features[d.plan].on));
      if (!has) return { ok: false, why: "plan" };
    }
    return { ok: true };
  }
  on(id, uid, isAdmin) { return this.allowed(id, uid, isAdmin).ok; }
  /* the extra credits of feature id for a job: base {cost (the job's translation part), mins, lines} */
  price(id, base) {
    const c = this.conf(id);
    if (!c || !c.price) return 0;
    const b = base || {};
    if (c.per === "min") return Math.ceil(c.price * Math.max(1, Number(b.mins) || 1));
    if (c.per === "line") return Math.ceil(c.price * (Number(b.lines) || 0));
    if (c.per === "pct") return Math.ceil(c.price * (Number(b.cost) || 0) / 100);
    return Math.round(c.price);
  }
  cap(id) { const c = this.conf(id); return c && c.cap > 0 ? c.cap : 0; }

  /* ---------- the lists the admin edits ---------- */
  /* target languages: [{code, name (shown to users), en (the name the model reads), rtl}] */
  targets() { return (this.settings.get("target_langs") || []).filter((x) => x && x.code); }
  target(code) { return this.targets().find((x) => x.code === code) || null; }
  /* line-rule profiles: [{id, title, cpl, lines, cps, minDur, maxDur}] */
  profiles() { return (this.settings.get("line_profiles") || []).filter((x) => x && x.id); }
  profile(id) { const all = this.profiles(); return all.find((x) => x.id === id) || all[0] || null; }
  /* export formats the admin offers */
  formats() { const f = this.settings.get("out_formats"); return (Array.isArray(f) ? f : FORMATS).filter((x) => FORMATS.includes(x)); }

  /* a job's options → what they cost and what a plan must include.
     o: {langs: [codes], style, profanity, context, review, rules, formats: [..], bilingual, speakers, chat, sync, burn, dub, ocr}
     base: {cost (translation part of one language), mins, lines, translate (bool)} → {extra, lines: [[id, credits]], features: [plan keys], langs, formats} */
  quote(o, base) {
    const items = [], b = base || {}, feats = new Set(), langs = (o.langs || ["fa"]).slice();
    const add = (id, n) => { if (n > 0) items.push([id, n]); const pk = FEATS[id] && FEATS[id].plan; if (pk && pk !== "target_langs" && pk !== "export_formats") feats.add(pk); };
    if (b.translate !== false && langs.length) {
      if (langs.some((l) => l !== "fa")) add("targets", this.price("targets", b));
      if (langs.length > 1) add("multi_lang", this.price("multi_lang", b) * (langs.length - 1));
      if (o.style && o.style !== "balanced") add("style", this.price("style", b));
      if (o.profanity && o.profanity !== "keep") add("profanity", this.price("profanity", b));
      if (o.context) add("context", this.price("context", b));
      if (o.review) add("review", this.price("review", b) * langs.length);
      if (o.rules) add("line_rules", this.price("line_rules", b));
    }
    if (o.chat) add("stt_chat", this.price("stt_chat", b));
    if (o.speakers) add("speakers", this.price("speakers", b));
    if (o.vadOff) add("vad", this.price("vad", b));
    if (o.sync) add("sync", this.price("sync", b));
    const formats = (o.formats && o.formats.length ? o.formats : ["srt"]).slice();
    if (formats.some((f) => f !== "srt")) add("formats", this.price("formats", b));
    if (o.bilingual) add("bilingual", this.price("bilingual", b));
    if (o.burn) add("burn_in", this.price("burn_in", b));
    if (o.dub) add("dubbing", this.price("dubbing", b));
    if (o.ocr) add("ocr", this.price("ocr", b));
    return { extra: items.reduce((a, x) => a + x[1], 0), lines: items, features: [...feats], langs: b.translate === false ? [] : langs, formats };
  }
  /* every option the job uses that uid may not use → [ids] (the card refuses to start; the menu hides them) */
  refused(o, uid, isAdmin, translate) {
    const bad = [], chk = (id, used) => { if (used && !this.on(id, uid, isAdmin)) bad.push(id); };
    const langs = o.langs || ["fa"];
    if (translate !== false) {
      chk("targets", langs.some((l) => l !== "fa"));
      chk("multi_lang", langs.length > 1);
      const capL = this.cap("multi_lang");
      if (capL && langs.length > capL) bad.push("multi_lang");
      chk("style", o.style && o.style !== "balanced");
      chk("profanity", o.profanity && o.profanity !== "keep");
      chk("context", !!o.context);
      chk("review", !!o.review);
      chk("line_rules", !!o.rules);
    }
    chk("stt_chat", !!o.chat); chk("speakers", !!o.speakers); chk("vad", !!o.vadOff); chk("sync", !!o.sync);
    chk("formats", (o.formats || []).some((f) => f !== "srt")); chk("bilingual", !!o.bilingual); chk("burn_in", !!o.burn); chk("dubbing", !!o.dub); chk("ocr", !!o.ocr);
    return [...new Set(bad)];
  }
}

module.exports = { Features, FEATS, ACCESS, PER, AREA, FORMATS, STYLES, PROFANITY, probeBurn, _resetBurn: () => { burnOk = null; }, _setBurn: (v) => { burnOk = v; } };
