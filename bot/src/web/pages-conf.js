/* Panel parts of the per-plan / per-user model and quality configuration (planconf.js, migration 7), mixed into Panel
   like pages-p1/p2/p3.js: the «مدل‌ها و کیفیت» section of the plan form (saved with the plan through Plans.save →
   admin_audit «plan.update»), the special override on the user page (/admin/users/config → PlanConf.setUser →
   admin_audit «user.config») with what applies to that user now, and the «مدل و کیفیت به‌کاررفته» card of a job page
   (jobs.resolved). Every value has «پیش‌فرض» (inherit): the plan inherits the global settings, the user override
   inherits the plan. JSON under /api/admin/* (session + X-CSRF). */
"use strict";
const V = require("./views");
const { fromSession } = require("../audit");
const { ROLES, Q, AREAS, SRC_FA } = require("../planconf");
const { Redirect, UserError } = require("./pages-p1");

const { esc, faNum, card, field, grid, table, kv, hidden, btn } = V;
const ACTIONS_CONF = { "user.config": "تنظیم ویژهٔ مدل و کیفیت کاربر" };

function who(c) { return fromSession(c.sess, c.ip); }
function bodyOf(c) { return c.body && typeof c.body === "object" ? c.body : {}; }

const methods = {
  routeConf(c) {
    const p = c.p, get = c.req.method === "GET";
    if (p === "/admin/users/config" && !get) return this.userConfSave(c);
    return null;
  },
  get planconf() { return this.app.settings.planconf; },

  /* a global quality value as the admin reads it */
  confGlobalText(k) {
    const d = Q[k], v = this.planconf.globalQ(k);
    if (v == null || v === "") return k === "temperature" ? "پیش‌فرض پرامپت" : k === "line_profile" ? "پیش‌فرض برنامه" : "—";
    if (d.type === "choice") { const o = d.opts.find(([x]) => x === v); return o ? o[1] : String(v); }
    if (d.type === "profile") { const pr = this.app.settings.features.profiles().find((x) => x.id === v); return pr ? pr.title : String(v); }
    return faNum(v) + (d.u ? " " + d.u : "");
  },
  /* the fields of a config (conf: {models, q}); vals: the posted form after an error; scope: plan | user */
  confFields(conf, vals, scope) {
    const C = conf || { models: {}, q: {} }, v = vals || {}, cat = this.app.settings.catalog.list();
    const inh = scope === "user" ? "— مثل پلن کاربر —" : "— پیش‌فرض کلی —";
    const val = (name, d) => (v[name] != null ? v[name] : d == null ? "" : d);
    const opt = (e) => [e.id, e.title + " (" + e.provider + " | " + e.model + ")" + (e.enabled ? "" : " — خاموش")];
    const rows = Object.entries(ROLES).map(([role, R]) => {
      const m = C.models[role] || {}, list = cat.filter((e) => R.cat.includes(e.role)).map(opt);
      for (const id of [m.id, m.fb]) if (id && !list.some(([x]) => x === id)) list.push([id, id + " — در کاتالوگ نیست"]);
      const g = this.planconf.globalEntry(role, this.planconf.globalEntry("translate") ? this.planconf.globalEntry("translate").id : null);
      const gtxt = scope === "user" ? "" : " (" + (g ? g.title : role === "proofread" ? "خودکار" : role === "stt_chat" ? "خاموش" : "—") + ")";
      return ['<span class="cell-title">' + esc(R.t) + '</span><span class="cell-sub">' + esc(R.h || "") + "</span>",
        '<select class="select" name="c_m_' + role + '" aria-label="' + esc("مدل " + R.t) + '">' + [["", inh + gtxt]].concat(list).map(([k, t]) => '<option value="' + esc(k) + '"' + (String(k) === String(val("c_m_" + role, m.id)) ? " selected" : "") + ">" + esc(t) + "</option>").join("") + "</select>",
        '<select class="select" name="c_fb_' + role + '" aria-label="' + esc("جایگزین " + R.t) + '">' + [["", "— بدون جایگزین —"]].concat(list).map(([k, t]) => '<option value="' + esc(k) + '"' + (String(k) === String(val("c_fb_" + role, m.fb)) ? " selected" : "") + ">" + esc(t) + "</option>").join("") + "</select>"];
    });
    let html = '<p class="help">برای هر نقش مدل کاتالوگ و یک جایگزین؛ اگر مدل حذف یا خاموش شود، جایگزین و بعد ' + (scope === "user" ? "تنظیم پلن و پیش‌فرض کلی" : "پیش‌فرض کلی") + " به کار می‌رود و در گزارش کار ثبت می‌شود. همگام‌سازی زیرنویس با صدا آفلاین است و مدل ندارد.</p>" +
      table(["نقش", "مدل", "جایگزین"], rows, { cards: true });
    const profiles = this.app.settings.features.profiles();
    for (const [area, title] of Object.entries(AREAS)) {
      const keys = Object.keys(Q).filter((k) => Q[k].area === area);
      if (!keys.length) continue;
      html += '<h4 class="mt-4">' + esc(title) + "</h4>" + grid(keys.map((k) => {
        const d = Q[k], cur = C.q[k] != null ? C.q[k] : "", name = "c_q_" + k, help = (scope === "user" ? "خالی = مثل پلن" : "خالی = پیش‌فرض کلی: " + this.confGlobalText(k)) + (d.h ? " — " + d.h : "");
        if (d.type === "choice" || d.type === "profile") {
          const opts = d.type === "choice" ? d.opts : profiles.map((p) => [p.id, p.title + " (" + p.id + ")"]);
          return field(name, d.t, { type: "select", value: val(name, cur), options: [["", inh]].concat(opts), help });
        }
        return field(name, d.t, { value: val(name, cur), dir: "ltr", inputmode: d.type === "dec" ? "decimal" : "numeric", suffix: d.u, placeholder: d.min + "–" + d.max, help });
      }).join(""));
    }
    return html;
  },
  /* the posted fields → the raw config planconf.normalize checks */
  confFromForm(f) {
    const models = {}, q = {};
    for (const role of Object.keys(ROLES)) { const id = String(f["c_m_" + role] || "").trim(), fb = String(f["c_fb_" + role] || "").trim(); if (id || fb) models[role] = { id, fb }; }
    for (const k of Object.keys(Q)) { const x = String(f["c_q_" + k] == null ? "" : f["c_q_" + k]).trim(); if (x) q[k] = x; }
    return { models, q };
  },
  /* a resolved configuration (planconf.resolve, or a job's jobs.resolved) as a table for the admin */
  resolvedHtml(rc) {
    if (!rc) return '<p class="small muted card-body">ثبت نشده (کاری از پیش از این نسخه).</p>';
    const src = (x) => '<span class="cell-sub">' + esc(SRC_FA[x] || x || "") + "</span>";
    const mrows = Object.entries(ROLES).map(([role, R]) => { const m = rc.models[role]; return [esc(R.t), m ? '<span class="cell-title">' + esc(m.title) + '</span><span class="cell-sub ltr">' + esc(m.id + " · " + m.provider + " | " + m.model) + "</span>" : '<span class="muted">' + (role === "proofread" ? "خودکار" : "—") + "</span>", m ? src(m.src) : src("global")]; });
    const qtxt = (k) => { const d = Q[k], x = rc.q[k]; if (x == null || x === "") return "پیش‌فرض"; if (d.type === "choice") { const o = d.opts.find(([a]) => a === x); return o ? o[1] : String(x); } return d.type === "profile" ? String(x) : faNum(x) + (d.u ? " " + d.u : ""); };
    const qrows = Object.keys(Q).map((k) => [esc(Q[k].t), esc(qtxt(k)), src(rc.qsrc && rc.qsrc[k])]);
    const fb = (rc.fb || []).map((f) => "<li>" + esc((ROLES[f.role] || {}).t || f.role) + ": «" + esc(f.from) + "» در دسترس نبود ← «" + esc(f.to || "هیچ") + "»</li>").join("");
    return '<div class="card-body">' + kv([["پلن", rc.plan ? '<a href="/admin/plans?edit=' + encodeURIComponent(rc.plan) + '#plan-form" class="mono">' + esc(rc.plan) + "</a>" : "بدون پلن"], ["تنظیم ویژهٔ کاربر", rc.user ? "دارد" : "ندارد"]]) +
      (fb ? '<ul class="list small warn-t">' + fb + "</ul>" : "") + "</div>" + table(["نقش", "مدل", "از"], mrows) + table(["تنظیم", "مقدار", "از"], qrows);
  },

  /* ---------- the user page: the special override ---------- */
  userConfHtml(c, u, vals) {
    const row = this.planconf.userRow(u.id), conf = row ? JSON.parse(row.config || "{}") : null;
    const f = '<form method="post" action="/admin/users/config">' + V.csrf(c.sess) + hidden({ id: u.id }) +
      card("تنظیم ویژهٔ مدل و کیفیت این کاربر", this.confFields(conf, vals, "user") + grid(field("c_note", "یادداشت (چرا)", { full: true, value: vals && vals.c_note != null ? vals.c_note : row ? row.note : "" })),
        { icon: "sliders", desc: "بر پلن و تنظیمات کلی مقدم است؛ همه را خالی کنید تا حذف شود. هر تغییر در «گزارش تغییرات» ثبت می‌شود.", foot: '<div class="btn-row">' + btn("ذخیره", { icon: "check" }) + "</div>" }) + "</form>";
    return f + card("آنچه الان برای این کاربر اعمال می‌شود", this.resolvedHtml(this.planconf.resolve(u.id)), { icon: "activity", flush: true });
  },
  userConfSave(c) {
    const f = c.form, id = Number(f.id);
    try {
      if (!this.s.user(id)) throw new UserError("چنین کاربری نیست.");
      this.planconf.setUser(id, this.confFromForm(f), who(c), f.c_note);
    } catch (e) { if (!e.user) throw e; return Object.assign(this.userPage(c, id, e.message, f) || {}, { status: 400 }); }
    return new Redirect("/admin/users/" + id + "?m=saved#user-conf");
  }
};

const API = {
  "GET /api/admin/planconf": function () {
    return { roles: ROLES, quality: Q, areas: AREAS, globals: Object.fromEntries(Object.keys(Q).map((k) => [k, this.planconf.globalQ(k)])), catalog: this.app.settings.catalog.list().map((e) => ({ id: e.id, title: e.title, role: e.role, enabled: e.enabled })) };
  },
  "GET /api/admin/users/config": function (c) {
    const id = Number(c.url.searchParams.get("id"));
    if (!this.s.user(id)) throw new UserError("چنین کاربری نیست.");
    const row = this.planconf.userRow(id);
    return { config: row ? JSON.parse(row.config || "{}") : null, note: row ? row.note : "", resolved: this.planconf.resolve(id) };
  },
  "POST /api/admin/users/config": function (c) {
    const b = bodyOf(c);
    return this.apiWrap(() => { if (!this.s.user(Number(b.id))) throw new UserError("چنین کاربری نیست."); return { config: this.planconf.setUser(Number(b.id), b.config || {}, who(c), b.note) }; });
  }
};

module.exports = { methods, API, ACTIONS_CONF };
