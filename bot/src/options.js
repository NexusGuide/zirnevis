/* «⚙️ گزینه‌های بیشتر» on the subtitle card and the video/audio card (phase 2): the app's translation, speech and output
   options as inline buttons. Each option is a feature (features.js): an option the admin switched off is not shown, one
   for subscribers only or not available on this server is shown with a mark and answers why; the card's price includes
   each chosen option's price. The choices are the card's opts (and the user's prefs, so the next card starts from them):
     langs [codes] · style faithful|balanced|free · prof keep|soften|censor · ctx (text) · review · rules (profile id) ·
     fmts [srt vtt ass txt] · dual · and on the video card: chat (audio-chat model) · spk · vad · burn · dub · ocr */
"use strict";
const TX = require("./texts");
const { FORMATS, STYLES, PROFANITY } = require("./features");

const O = {
  screen: "⚙️ <b>گزینه‌های بیشتر</b>\nهر گزینه را بزنید تا عوض شود؛ قیمت گزینه‌های پولی روی کارت حساب می‌شود.",
  ctxAsk: "📝 دربارهٔ ویدیو چند جمله بنویسید (موضوع، گوینده‌ها، لحن)؛ به مدل ترجمه گفته می‌شود. حداکثر {n} نویسه.",
  ctxSaved: "✅ توضیح ذخیره شد.",
  ctxEmpty: "متن توضیح را بفرستید، یا «انصراف».",
  needPlan: "این گزینه فقط برای مشترکان پلنی است که آن را دارد.",
  adminOnly: "این گزینه فعلاً فقط برای ادمین‌هاست.",
  unavailable: "این گزینه روی این سرور در دسترس نیست: {why}",
  tooManyLangs: "حداکثر {n} زبان مقصد در یک کار.",
  refused: "⚠️ این گزینه‌ها برای شما فعال نیست: {list}",
  sumLangs: "🌐 زبان مقصد: {langs}",
  sumStyle: "سبک: {style}",
  sumProf: "واژه‌های رکیک: {prof}",
  sumCtx: "📝 توضیح ویدیو: دارد",
  sumReview: "🔍 بازبینی دور دوم: روشن",
  sumRules: "📏 قواعد خط: {rules}",
  sumFmts: "📄 قالب: {fmts}",
  sumDual: "🔀 دوزبانه",
  sumChat: "🗣 گفتار با مدل چت صوتی",
  sumSpk: "👥 برچسب گوینده",
  sumVadOff: "🔇 حذف سکوت: خاموش",
  sumBurn: "🔥 زیرنویس سوخته روی ویدیو",
  sumExtra: "➕ گزینه‌ها: {n} اعتبار",
  style_faithful: "وفادار", style_balanced: "متعادل", style_free: "آزاد/بومی",
  prof_keep: "بدون تغییر", prof_soften: "ملایم", prof_censor: "سانسور با ∗",
  na_dubbing: "این سرور موتور تبدیل متن به گفتار ندارد.", na_ocr: "این سرور موتور خواندن متن از تصویر ندارد.", na_burn_in: "ffmpeg این سرور زیرنویس سوخته نمی‌سازد.", na_stt_chat: "مدل چت صوتی تنظیم نشده."
};
TX.register("opt", "گزینه‌های بیشتر (ترجمه، گفتار، خروجی)", "opt.", O, {
  screen: "صفحهٔ گزینه‌ها (HTML)", ctxAsk: "درخواست توضیح ویدیو ({n})", ctxSaved: "توضیح ذخیره شد", ctxEmpty: "توضیح خالی", needPlan: "فقط مشترکان پلن (هشدار دکمه)", adminOnly: "فقط ادمین (هشدار دکمه)",
  unavailable: "روی این سرور نیست ({why})", tooManyLangs: "زبان‌های زیاد ({n})", refused: "گزینه‌های غیرمجاز روی کارت ({list})", sumLangs: "کارت: زبان مقصد ({langs})", sumStyle: "کارت: سبک ({style})",
  sumProf: "کارت: واژه‌های رکیک ({prof})", sumCtx: "کارت: توضیح ویدیو", sumReview: "کارت: بازبینی", sumRules: "کارت: قواعد خط ({rules})", sumFmts: "کارت: قالب ({fmts})", sumDual: "کارت: دوزبانه",
  sumChat: "کارت: مدل چت صوتی", sumSpk: "کارت: برچسب گوینده", sumVadOff: "کارت: حذف سکوت خاموش", sumBurn: "کارت: زیرنویس سوخته", sumExtra: "کارت: هزینهٔ گزینه‌ها ({n})",
  style_faithful: "نام سبک: وفادار", style_balanced: "نام سبک: متعادل", style_free: "نام سبک: آزاد", prof_keep: "رکیک: بدون تغییر", prof_soften: "رکیک: ملایم", prof_censor: "رکیک: سانسور",
  na_dubbing: "دلیل: دوبله روی سرور نیست", na_ocr: "دلیل: OCR روی سرور نیست", na_burn_in: "دلیل: زیرنویس سوخته روی سرور نیست", na_stt_chat: "دلیل: مدل چت صوتی تنظیم نشده"
});
/* the options' names as users see them (in «not allowed» lines) */
TX.register("optname", "نام گزینه‌ها برای کاربر", "opt.name.", Object.fromEntries(Object.entries(require("./features").FEATS).map(([k, v]) => [k, v.t])), Object.fromEntries(Object.entries(require("./features").FEATS).map(([k, v]) => [k, v.t + " (" + k + ")"])));
const OB = {
  more: "⚙️ گزینه‌های بیشتر", langs: "🌐 زبان مقصد: {langs}", style: "✍️ سبک: {style}", prof: "🤬 رکیک: {prof}", ctx: "📝 دربارهٔ ویدیو", ctxOn: "📝 دربارهٔ ویدیو ✓", ctxClear: "🗑 پاک کردن توضیح",
  reviewOn: "✅ بازبینی دور دوم", reviewOff: "⬜ بازبینی دور دوم", rules: "📏 قواعد خط: {rules}", fmts: "📄 قالب: {fmts}", dualOn: "✅ دوزبانه", dualOff: "⬜ دوزبانه",
  chatOn: "✅ گفتار با مدل چت صوتی", chatOff: "⬜ گفتار با مدل چت صوتی", spkOn: "✅ برچسب گوینده", spkOff: "⬜ برچسب گوینده", vadOn: "✅ حذف سکوت", vadOff: "⬜ حذف سکوت",
  burnOn: "✅ زیرنویس سوخته", burnOff: "⬜ زیرنویس سوخته", dub: "🎙 دوبله", ocr: "🖼 زیرنویس از تصویر (OCR)", locked: "💎 {label}", na: "🚫 {label}", done: "✔️ تمام"
};
TX.register("optbtn", "دکمه‌های گزینه‌های بیشتر", "opt.btn.", OB, {
  more: "گزینه‌های بیشتر", langs: "زبان مقصد ({langs})", style: "سبک ({style})", prof: "رکیک ({prof})", ctx: "دربارهٔ ویدیو", ctxOn: "دربارهٔ ویدیو (دارد)", ctxClear: "پاک کردن توضیح", reviewOn: "بازبینی روشن", reviewOff: "بازبینی خاموش",
  rules: "قواعد خط ({rules})", fmts: "قالب ({fmts})", dualOn: "دوزبانه روشن", dualOff: "دوزبانه خاموش", chatOn: "چت صوتی روشن", chatOff: "چت صوتی خاموش", spkOn: "گوینده روشن", spkOff: "گوینده خاموش", vadOn: "حذف سکوت روشن",
  vadOff: "حذف سکوت خاموش", burnOn: "سوخته روشن", burnOff: "سوخته خاموش", dub: "دوبله", ocr: "OCR", locked: "گزینهٔ پلن ({label})", na: "گزینهٔ در دسترس نیست ({label})", done: "پایان گزینه‌ها"
});

/* the option keys of a card's opts, from the user's prefs (each card starts from the last choices) */
function fromPrefs(p, settings) {
  return { langs: Array.isArray(p.langs) && p.langs.length ? p.langs.slice(0, 10) : ["fa"], style: STYLES.includes(p.style) ? p.style : "balanced", prof: PROFANITY.includes(p.prof) ? p.prof : "keep",
    ctx: "", review: !!p.review, rules: p.rules || "", fmts: Array.isArray(p.fmts) && p.fmts.length ? p.fmts.filter((f) => FORMATS.includes(f)) : ["srt"], dual: !!p.dual,
    chat: !!p.chat, spk: !!p.spk, vad: p.vad != null ? !!p.vad : settings.get("stt_vad") !== false, burn: !!p.burn, dub: false, ocr: false };
}
const PREF_KEYS = ["langs", "style", "prof", "review", "rules", "fmts", "dual", "chat", "spk", "vad", "burn"];
function toPrefs(o, p) { for (const k of PREF_KEYS) if (o[k] !== undefined) p[k] = o[k]; return p; }
/* card opts → the features.js quote shape */
function quoteOpts(o, media) {
  return { langs: o.langs, style: o.style, profanity: o.prof, context: o.ctx, review: o.review, rules: o.rules, formats: o.fmts, bilingual: o.dual,
    chat: media && o.chat, speakers: media && o.spk, vadOff: media && o.vad === false, burn: media && o.burn, dub: media && o.dub, ocr: media && o.ocr, sync: media && o.mode === "sync" };
}

class Options {
  constructor(app) { this.app = app; }
  get F() { return this.app.settings.features; }
  t(k, v) { return this.app.t(k, v); }
  langNames(o) { return (o.langs || ["fa"]).map((c) => this.app.targetName(c)).join("، "); }
  /* a feature's button: hidden when off, marked when locked or not on this server */
  gate(id, uid, label, data) {
    const a = this.F.allowed(id, uid, this.app.isAdmin(uid));
    if (a.ok) return { text: label, callback_data: data };
    if (a.why === "off") return null;
    return { text: this.t(a.why === "unavailable" ? "opt.btn.na" : "opt.btn.locked", { label }), callback_data: data.replace(/:o:.*$/, ":o:no:" + this.F_ID(id)) };
  }
  F_ID(id) { return id; }
  /* the summary lines on the card (only what differs from the defaults) */
  summary(o, media) {
    const L = [];
    if (!(o.langs || []).every((c) => c === "fa") || (o.langs || []).length > 1) L.push(this.t("opt.sumLangs", { langs: esc(this.langNames(o)) }));
    if (o.style && o.style !== "balanced") L.push(this.t("opt.sumStyle", { style: this.t("opt.style_" + o.style) }));
    if (o.prof && o.prof !== "keep") L.push(this.t("opt.sumProf", { prof: this.t("opt.prof_" + o.prof) }));
    if (o.ctx) L.push(this.t("opt.sumCtx"));
    if (o.review) L.push(this.t("opt.sumReview"));
    if (o.rules) { const p = this.F.profile(o.rules); if (p) L.push(this.t("opt.sumRules", { rules: esc(p.title) })); }
    if ((o.fmts || []).some((f) => f !== "srt")) L.push(this.t("opt.sumFmts", { fmts: o.fmts.map((f) => f.toUpperCase()).join("، ") }));
    if (o.dual) L.push(this.t("opt.sumDual"));
    if (media) {
      if (o.chat) L.push(this.t("opt.sumChat"));
      if (o.spk) L.push(this.t("opt.sumSpk"));
      if (o.vad === false) L.push(this.t("opt.sumVadOff"));
      if (o.burn) L.push(this.t("opt.sumBurn"));
    }
    return L;
  }
  /* the options screen (or one picker): P = the card's callback prefix («b:<id>:» or «v:<id>:») */
  keyboard(P, o, uid, media, sub, translate) {
    const B = (k, v) => this.t("opt.btn." + k, v), back = [this.app.backBtn(P + "o")], done = [{ text: B("done"), callback_data: P + "bk" }];
    const grid = (items, n) => items.reduce((rows, x, i) => { if (i % n === 0) rows.push([]); rows[rows.length - 1].push(x); return rows; }, []);
    if (sub === "lg") return grid(this.F.targets().map((x) => ({ text: this.app.sel((o.langs || []).includes(x.code), x.name), callback_data: P + "o:l:" + x.code })), 3).concat([back]);
    if (sub === "st") return [STYLES.map((s) => ({ text: this.app.sel(o.style === s, this.t("opt.style_" + s)), callback_data: P + "o:s:" + s }))].concat([back]);
    if (sub === "pf") return [PROFANITY.map((s) => ({ text: this.app.sel(o.prof === s, this.t("opt.prof_" + s)), callback_data: P + "o:p:" + s }))].concat([back]);
    if (sub === "lr") return [[{ text: this.app.sel(!o.rules, this.t("ui.guideNoGloss")), callback_data: P + "o:r:-" }]].concat(this.F.profiles().map((x) => [{ text: this.app.sel(o.rules === x.id, x.title + " (" + x.cpl + "×" + x.lines + ")"), callback_data: P + "o:r:" + x.id }])).concat([back]);
    if (sub === "fm") return [this.F.formats().map((f) => ({ text: this.app.sel((o.fmts || []).includes(f), f.toUpperCase()), callback_data: P + "o:f:" + f }))].concat([back]);
    const rows = [], push = (...bs) => { const r = bs.filter(Boolean); if (r.length) rows.push(r); };
    if (translate !== false) {
      push(this.gate("targets", uid, B("langs", { langs: this.langNames(o) }), P + "o:lg"));
      push(this.gate("style", uid, B("style", { style: this.t("opt.style_" + (o.style || "balanced")) }), P + "o:st"), this.gate("profanity", uid, B("prof", { prof: this.t("opt.prof_" + (o.prof || "keep")) }), P + "o:pf"));
      push(this.gate("context", uid, B(o.ctx ? "ctxOn" : "ctx"), P + "o:cx"), o.ctx ? { text: B("ctxClear"), callback_data: P + "o:c0" } : null);
      push(this.gate("review", uid, B(o.review ? "reviewOn" : "reviewOff"), P + "o:rv"));
      const pr = o.rules && this.F.profile(o.rules);
      push(this.gate("line_rules", uid, B("rules", { rules: pr ? pr.title : this.t("ui.guideNoGloss") }), P + "o:lr"));
    }
    push(this.gate("formats", uid, B("fmts", { fmts: (o.fmts || ["srt"]).map((f) => f.toUpperCase()).join("،") }), P + "o:fm"), translate !== false ? this.gate("bilingual", uid, B(o.dual ? "dualOn" : "dualOff"), P + "o:du") : null);
    if (media) {
      if (o.mode !== "sync") {
        push(this.gate("stt_chat", uid, B(o.chat ? "chatOn" : "chatOff"), P + "o:ch"));
        push(this.gate("speakers", uid, B(o.spk ? "spkOn" : "spkOff"), P + "o:sp"), this.gate("vad", uid, B(o.vad !== false ? "vadOn" : "vadOff"), P + "o:vd"));
      }
      push(this.gate("burn_in", uid, B(o.burn ? "burnOn" : "burnOff"), P + "o:bu"));
      push(this.gate("dubbing", uid, B("dub"), P + "o:db"), this.gate("ocr", uid, B("ocr"), P + "o:oc"));
    }
    return rows.concat([done]);
  }
  /* one press: parts = what follows «o» in the callback → {sub} (a picker to show), {alert} (answer with this), {ask} (wait
     for a text) or {} (opts changed; save and show the options screen) */
  act(parts, o, uid, media) {
    const [a, v] = parts, F = this.F, admin = this.app.isAdmin(uid);
    const deny = (id) => { const r = F.allowed(id, uid, admin); if (r.ok) return null; return { alert: r.why === "unavailable" ? this.t("opt.unavailable", { why: TX.REG.has("opt.na_" + id) ? this.t("opt.na_" + id) : "" }) : r.why === "admin" ? this.t("opt.adminOnly") : this.t("opt.needPlan") }; };
    if (!a) return {};
    if (a === "no") { const d = deny(v); return d || {}; }
    if (["lg", "st", "pf", "lr", "fm"].includes(a)) return { sub: a };
    if (a === "l") {
      if (!F.target(v)) return {};
      const cur = (o.langs || ["fa"]).slice(), i = cur.indexOf(v);
      if (i >= 0) { if (cur.length > 1) cur.splice(i, 1); }
      else {
        if (v !== "fa") { const d = deny("targets"); if (d) return d; }
        if (cur.length >= 1) { const d = deny("multi_lang"); if (d) { o.langs = [v]; return { sub: "lg" }; } const cap = F.cap("multi_lang"); if (cap && cur.length >= cap) return { alert: this.t("opt.tooManyLangs", { n: cap }) }; }
        cur.push(v);
      }
      o.langs = cur;
      return { sub: "lg" };
    }
    if (a === "s" && STYLES.includes(v)) { const d = v !== "balanced" && deny("style"); if (d) return d; o.style = v; return { sub: "st" }; }
    if (a === "p" && PROFANITY.includes(v)) { const d = v !== "keep" && deny("profanity"); if (d) return d; o.prof = v; return { sub: "pf" }; }
    if (a === "r") { if (v === "-") o.rules = ""; else { const d = deny("line_rules"); if (d) return d; if (F.profiles().some((x) => x.id === v)) o.rules = v; } return { sub: "lr" }; }
    if (a === "f" && FORMATS.includes(v)) {
      if (v === "srt" && (o.fmts || []).length <= 1) return { sub: "fm" };
      const d = v !== "srt" && deny("formats"); if (d) return d;
      const cur = (o.fmts || ["srt"]).slice(), i = cur.indexOf(v);
      if (i >= 0) { if (cur.length > 1) cur.splice(i, 1); } else if (F.formats().includes(v)) cur.push(v);
      o.fmts = FORMATS.filter((f) => cur.includes(f));
      return { sub: "fm" };
    }
    const toggle = (key, id) => { if (!o[key]) { const d = deny(id); if (d) return d; } o[key] = !o[key]; return {}; };
    if (a === "cx") { const d = deny("context"); if (d) return d; return { ask: "ctx" }; }
    if (a === "c0") { o.ctx = ""; return {}; }
    if (a === "rv") return toggle("review", "review");
    if (a === "du") return toggle("dual", "bilingual");
    if (media && a === "ch") return toggle("chat", "stt_chat");
    if (media && a === "sp") return toggle("spk", "speakers");
    if (media && a === "vd") { if (o.vad !== false) { const d = deny("vad"); if (d) return d; o.vad = false; } else o.vad = true; return {}; }
    if (media && a === "bu") return toggle("burn", "burn_in");
    if (media && a === "db") return toggle("dub", "dubbing");
    if (media && a === "oc") return toggle("ocr", "ocr");
    return {};
  }
  /* the user's options that are no longer allowed (the admin changed something since) → a line for the card, or "" */
  refusedLine(o, uid, media, translate) {
    const bad = this.F.refused(quoteOpts(o, media), uid, this.app.isAdmin(uid), translate);
    if (!bad.length) return { bad, line: "" };
    return { bad, line: this.t("opt.refused", { list: bad.map((id) => this.t("opt.name." + id)).join("، ") }) };
  }
}
function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

module.exports = { Options, fromPrefs, toPrefs, quoteOpts, PREF_KEYS, O, OB };
