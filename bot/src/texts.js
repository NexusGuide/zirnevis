/* The texts and button labels the bot shows users, editable in the panel (/admin/texts) and effective at once.
   Each module registers its defaults with register(group, prefix, defaults, labels); the admin's versions are the
   setting `texts` ({key: text}); an empty or missing value means the default. {name} placeholders are filled by
   Texts.get(key, vars) — a placeholder the admin leaves out is simply not shown. {name}, {username}, {id}, {balance},
   {wallet} and {bot} work in every text (GLOBAL): they are the user the bot is answering. A key with "btn." in it is an inline
   button label (one line, at most 64 characters). Nothing the bot shows a user is written inline in the code: the
   menus, cards, guides, progress lines, captions, tone and language names, and the button templates around model
   titles (the titles themselves are the catalog's, edited at /admin/models) all come from here. */
"use strict";

const REG = new Map();   // key → {group, def, label}
const GROUPS = new Map(); // group → title
function register(group, title, prefix, defaults, labels) {
  GROUPS.set(group, title);
  for (const [k, def] of Object.entries(defaults)) REG.set(prefix + k, { group, def: String(def), label: (labels && labels[k]) || k });
}
function fmt(s, o) { return String(s).replace(/\{(\w+)\}/g, (m, k) => (o && o[k] != null ? o[k] : m)); }
function isButton(key) { return String(key).includes("btn."); }
function vars(s) { return [...new Set((String(s).match(/\{\w+\}/g) || []))]; }

/* placeholders every text may use, filled for the user the bot is talking to (Texts.ctx, from the app's async context);
   a text's own placeholder of the same name wins (e.g. {name} of a file) */
const GLOBAL = { name: "نام کاربر", username: "نام کاربری (‎@…‎)", id: "شناسهٔ عددی کاربر", balance: "اعتبار کاربر", wallet: "کیف پول کاربر (تومان)", bot: "نام کاربری ربات" };
const GLOBAL_RE = /\{(name|username|id|balance|wallet|bot)\}/;
/* sample values for the panel's live preview */
const SAMPLES = { name: "مهدی", username: "@mahdi", id: "123456789", balance: "۱٬۲۰۰", wallet: "۲۵۰٬۰۰۰", bot: "@ZirnevisBot", b: "۱٬۲۰۰", c: "۳۰", n: "۵", r: "۲۰۰", link: "https://t.me/ZirnevisBot?start=ref_123", title: "پلن طلایی",
  amount: "۵۰٬۰۰۰", count: "۳", active: "۲", friend: "سارا", price: "۱ اعتبار برای هر خط", cost: "۴۲", lines: "۴۲۰", done: "۴۲۰", ok: "۲", p: "۵۵", plan: "طلایی", text: "متن نمونه", rules: "• قانون نمونه", channels: "• کانال ما", until: "۱۴۰۵/۱۰/۰۱", code: "AB12" };

class Texts {
  /* ctx(): {name, username, id, balance, wallet, bot} of the current user, or null */
  constructor(settings, ctx) { this.settings = settings; this.ctx = ctx || null; }
  overrides() { const v = this.settings && this.settings.get("texts"); return v && typeof v === "object" ? v : {}; }
  raw(key) { const o = this.overrides()[key]; if (typeof o === "string" && o.trim()) return o; const r = REG.get(key); return r ? r.def : key; }
  get(key, o) {
    const s = this.raw(key);
    if (this.ctx && GLOBAL_RE.test(s)) { const g = this.ctx(); if (g) return fmt(s, Object.assign({}, g, o || {})); }
    return o ? fmt(s, o) : s;
  }
  /* the panel's list: [{key, group, label, def, value, custom, vars, button}] */
  list() {
    const ov = this.overrides();
    return [...REG.entries()].map(([key, r]) => ({ key, group: r.group, groupTitle: GROUPS.get(r.group) || r.group, label: r.label, def: r.def, value: typeof ov[key] === "string" && ov[key].trim() ? ov[key] : "", custom: typeof ov[key] === "string" && !!ov[key].trim(), vars: vars(r.def), globals: Object.keys(GLOBAL).map((k) => "{" + k + "}").filter((k) => !vars(r.def).includes(k)), button: isButton(key) }));
  }
  /* save the posted values ({key: text}); empty = back to the default; buttons are limited to 64 characters */
  save(values, who) {
    const cur = Object.assign({}, this.overrides()), errs = [];
    for (const [k, v] of Object.entries(values || {})) {
      const r = REG.get(k);
      if (!r) continue;
      const t = String(v == null ? "" : v).replace(/\r\n/g, "\n");
      if (!t.trim() || t === r.def) { delete cur[k]; continue; }
      if (isButton(k) && (t.length > 64 || t.includes("\n"))) { errs.push("«" + r.label + "»: متن دکمه یک خط و حداکثر ۶۴ نویسه."); continue; }
      if (t.length > 3500) { errs.push("«" + r.label + "»: حداکثر ۳۵۰۰ نویسه."); continue; }
      cur[k] = t;
    }
    if (errs.length) { const e = new Error(errs.join(" · ")); e.user = true; throw e; }
    this.settings.set("texts", cur, who);
    return cur;
  }
}

module.exports = { Texts, register, fmt, vars, isButton, REG, GROUPS, GLOBAL, SAMPLES };
