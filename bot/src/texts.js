/* The texts and button labels the bot shows users, editable in the panel (/admin/texts) and effective at once.
   Each module registers its defaults with register(group, prefix, defaults, labels); the admin's versions are the
   setting `texts` ({key: text}); an empty or missing value means the default. {name} placeholders are filled by
   Texts.get(key, vars) — a placeholder the admin leaves out is simply not shown. */
"use strict";

const REG = new Map();   // key → {group, def, label}
const GROUPS = new Map(); // group → title
function register(group, title, prefix, defaults, labels) {
  GROUPS.set(group, title);
  for (const [k, def] of Object.entries(defaults)) REG.set(prefix + k, { group, def: String(def), label: (labels && labels[k]) || k });
}
function fmt(s, o) { return String(s).replace(/\{(\w+)\}/g, (m, k) => (o && o[k] != null ? o[k] : m)); }
function vars(s) { return [...new Set((String(s).match(/\{\w+\}/g) || []))]; }

class Texts {
  constructor(settings) { this.settings = settings; }
  overrides() { const v = this.settings && this.settings.get("texts"); return v && typeof v === "object" ? v : {}; }
  raw(key) { const o = this.overrides()[key]; if (typeof o === "string" && o.trim()) return o; const r = REG.get(key); return r ? r.def : key; }
  get(key, o) { return o ? fmt(this.raw(key), o) : this.raw(key); }
  /* the panel's list: [{key, group, label, def, value, custom, vars}] */
  list() {
    const ov = this.overrides();
    return [...REG.entries()].map(([key, r]) => ({ key, group: r.group, groupTitle: GROUPS.get(r.group) || r.group, label: r.label, def: r.def, value: typeof ov[key] === "string" && ov[key].trim() ? ov[key] : "", custom: typeof ov[key] === "string" && !!ov[key].trim(), vars: vars(r.def) }));
  }
  /* save the posted values ({key: text}); empty = back to the default; buttons are limited to 64 characters */
  save(values, who) {
    const cur = Object.assign({}, this.overrides()), errs = [];
    for (const [k, v] of Object.entries(values || {})) {
      const r = REG.get(k);
      if (!r) continue;
      const t = String(v == null ? "" : v).replace(/\r\n/g, "\n");
      if (!t.trim() || t === r.def) { delete cur[k]; continue; }
      if (k.includes("btn.") && t.length > 64) { errs.push("«" + r.label + "»: متن دکمه حداکثر ۶۴ نویسه."); continue; }
      if (t.length > 3500) { errs.push("«" + r.label + "»: حداکثر ۳۵۰۰ نویسه."); continue; }
      cur[k] = t;
    }
    if (errs.length) { const e = new Error(errs.join(" · ")); e.user = true; throw e; }
    this.settings.set("texts", cur, who);
    return cur;
  }
}

module.exports = { Texts, register, fmt, vars, REG, GROUPS };
