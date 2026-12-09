/* Panel pages and JSON routes of phase 2 (mixed into Panel like pages-p1.js / pages-p3.js): the options of the app in the
   bot (/admin/features: every option's on/off, who may use it, price, unit and cap, with what this server can do; the
   lists and the burn-in and queue settings are the «feat» settings group at /admin/settings/feat), and one job
   (/admin/jobs/<id>: options, outputs, the job log, cancel a running job). Every change goes through Features.save /
   Settings.set (admin_audit); cancelling a job is audited as «job.cancel». JSON under /api/admin/* (session + X-CSRF). */
"use strict";
const V = require("./views");
const { fromSession } = require("../audit");
const { FEATS, ACCESS, PER, AREA, probeBurn } = require("../features");
const { outputsOf } = require("../jobs");
const { Redirect, UserError } = require("./pages-p1");

const { esc, faNum, when, card, btn, confirmBtn, table, empty, alert, badge, hidden, kv, toggle } = V;
const FEAT_TABS = [["/admin/features", "قابلیت‌ها، دسترسی و قیمت", "layers"], ["/admin/settings/feat", "زبان‌ها، قواعد خط، سوخته و صف", "sliders"]];
const ACTIONS_P2 = { "job.cancel": "لغو کار" };
const JOB_ST = { queued: ["در صف", "info"], running: ["در حال اجرا", "brand"], done: ["موفق", "good"], failed: ["ناموفق", "bad"], cancelled: ["لغوشده", "warn"] };

function who(c) { return fromSession(c.sess, c.ip); }
function bodyOf(c) { return c.body && typeof c.body === "object" ? c.body : {}; }
function sel(name, val, opts, label) { return '<select class="select" name="' + esc(name) + '" aria-label="' + esc(label) + '">' + opts.map(([k, t]) => '<option value="' + esc(k) + '"' + (String(k) === String(val) ? " selected" : "") + ">" + esc(t) + "</option>").join("") + "</select>"; }
function num(name, val, label) { return '<input class="input" name="' + esc(name) + '" value="' + esc(val) + '" dir="ltr" inputmode="numeric" aria-label="' + esc(label) + '">'; }

const methods = {
  routeP2(c) {
    const p = c.p, get = c.req.method === "GET";
    if (p === "/admin/features") return get ? this.featuresPage(c) : this.featuresSave(c);
    if (p === "/admin/jobs/cancel" && !get) return this.jobCancel(c);
    const m = /^\/admin\/jobs\/([A-Za-z0-9_-]{1,40})$/.exec(p);
    if (m && get) return this.jobPage(c, m[1]);
    return null;
  },
  get features() { return this.app.settings.features; },

  /* ---------- options: on/off, access, price, cap ---------- */
  featuresPage(c, error, vals) {
    probeBurn().catch(() => {});
    const all = this.features.all(), v = (id, k, d) => (vals && vals["f_" + id + "_" + k] != null ? vals["f_" + id + "_" + k] : d);
    let html = alert("info", "هر گزینهٔ برنامه که در ربات هست: خاموش = در ربات دیده نمی‌شود؛ «فقط مشترکان پلن» = کاربری که پلن فعالش این قابلیت را دارد (در <a href=\"/admin/plans\">پلن‌ها</a> روشنش کنید)؛ قیمت به هزینهٔ هر کار اضافه می‌شود (عدد صحیح اعتبار). کاری که پلن هزینه‌اش را می‌دهد، قیمت گزینه را از پلن می‌گیرد.", { raw: true, compact: true });
    for (const area of Object.keys(AREA)) {
      const rows = all.filter((x) => x.area === area).map((x) => [
        '<span class="cell-title">' + esc(x.title) + '</span><span class="cell-sub ltr">' + esc(x.id) + (x.plan ? " · plan: " + esc(x.plan) : "") + "</span>" + (x.available ? '<span class="cell-err">' + esc(x.available) + "</span>" : ""),
        toggle("f_" + x.id + "_on", "روشن", v(x.id, "on", x.on ? "on" : "off") === "on", ""),
        sel("f_" + x.id + "_access", v(x.id, "access", x.access), Object.entries(ACCESS), "دسترسی " + x.title),
        num("f_" + x.id + "_price", v(x.id, "price", x.price), "قیمت " + x.title),
        sel("f_" + x.id + "_per", v(x.id, "per", x.per), Object.entries(PER), "واحد قیمت " + x.title),
        x.capT ? num("f_" + x.id + "_cap", v(x.id, "cap", x.cap), x.capT) + '<span class="cell-sub">' + esc(x.capT) + " (۰ = بی‌سقف)</span>" : "—",
        x.available ? badge(false, "روی این سرور نیست", "bad") : x.on ? badge(true, "فعال") : badge(false, "خاموش", "plain")
      ]);
      html += card(AREA[area], table(["گزینه", "روشن", "دسترسی", { t: "قیمت (اعتبار)", cls: "num" }, "واحد", "سقف", "وضعیت"], rows), { icon: area === "tr" ? "message" : area === "stt" ? "mic" : "file", flush: true });
    }
    html = '<form method="post" action="/admin/features">' + V.csrf(c.sess) + html + card("", '<div class="btn-row">' + btn("ذخیره", { icon: "check" }) + "</div>") + "</form>";
    return { title: "قابلیت‌ها و گزینه‌های ربات", desc: "گزینه‌های برنامه در ربات: زبان مقصد و چندزبانه، سبک، ملایم‌سازی، توضیح ویدیو، بازبینی دوم، قواعد خط، گفتار با مدل چت صوتی، برچسب گوینده، حذف سکوت، همگام‌سازی، قالب‌ها، دوزبانه، زیرنویس سوخته، دوبله و OCR.", tabs: FEAT_TABS, body: html, error };
  },
  featuresSave(c) {
    const f = c.form, vals = {};
    for (const id of Object.keys(FEATS)) vals[id] = { on: f["f_" + id + "_on"] === "on", access: f["f_" + id + "_access"], price: f["f_" + id + "_price"], per: f["f_" + id + "_per"], cap: f["f_" + id + "_cap"] };
    try { this.features.save(vals, who(c)); } catch (e) { if (!e.user) throw e; return Object.assign(this.featuresPage(c, e.message, f), { status: 400 }); }
    return new Redirect("/admin/features?m=saved");
  },

  /* ---------- one job ---------- */
  jobPage(c, id) {
    const j = this.s.get("SELECT j.*, u.username, u.first_name FROM jobs j LEFT JOIN users u ON u.id=j.user_id WHERE j.id=?", id);
    if (!j) return null;
    const st = JOB_ST[j.status] || [j.status, "plain"], out = outputsOf(j), o = out.opts || {};
    const opts = [["زبان‌های مقصد", (o.langs || []).join("، ") || "—"], ["سبک", o.style || "—"], ["واژه‌های رکیک", o.prof || "—"], ["بازبینی دوم", o.review ? "روشن" : "خاموش"], ["قواعد خط", o.rules || "پیش‌فرض"],
      ["قالب‌ها", (o.fmts || ["srt"]).join("، ")], ["دوزبانه", o.dual ? "بله" : "نه"], ["حالت", o.mode || "—"], ["مدل چت صوتی", o.chat ? "بله" : "نه"], ["برچسب گوینده", o.spk ? "بله" : "نه"], ["زیرنویس سوخته", o.burn ? "بله" : "نه"]];
    let html = '<div class="grid g2">' + card("کار", kv([["شناسه", '<span class="mono">' + esc(j.id) + "</span>"], ["فایل", esc(j.name)], ["کاربر", '<a href="/admin/users/' + j.user_id + '">' + esc(j.first_name || j.username || j.user_id) + "</a>"],
      ["وضعیت", badge(j.status === "done", st[0], st[1])], ["زمان", when(j.created_at)], ["هزینه", faNum(j.cost) + " اعتبار" + (j.refunded ? " (" + faNum(j.refunded) + " برگشتی)" : "")], ["دفعهٔ ادامه پس از ری‌استارت", faNum(j.attempts || 0)],
      ["خروجی‌ها", esc(out.tracks.map((x) => x.lang).join("، ") || "—") + (out.video ? " + ویدیو" : "")], j.error ? ["خطا / یادداشت", esc(j.error)] : null]), { icon: "layers" }) +
      card("گزینه‌ها", kv(opts.map(([k, v]) => [k, esc(v)])), { icon: "sliders" }) + "</div>";
    /* the models and quality the job actually used (planconf.js, fixed at its start) */
    let rc = null; try { rc = j.resolved ? JSON.parse(j.resolved) : null; } catch { rc = null; }
    html += card("مدل و کیفیت به‌کاررفته", this.resolvedHtml(rc), { icon: "cpu", flush: true, desc: j.model ? "مدلی که پاسخ داد: " + j.provider + " | " + j.model : "" });
    const lg = this.app.jobLog.list(j.id, 200);
    html += card("گزارش کار", table(["زمان", "رویداد"], lg.map((x) => [when(x.at), esc(x.text)]), { empty: empty("file", "گزارشی نیست", "") }), { icon: "file", flush: true,
      action: j.status === "queued" || j.status === "running" ? confirmBtn({ label: "لغو کار", icon: "ban", size: "sm", title: "این کار لغو شود؟", text: "اعتبار یا سهمیهٔ کار به کاربر برمی‌گردد.", action: "/admin/jobs/cancel", sess: c.sess, hidden: { id: j.id }, confirm: "لغو کار" }) : "" });
    return { title: "کار " + j.id, desc: esc(j.name), body: html, crumbs: [["/admin/jobs", "کارها"]] };
  },
  jobCancel(c) {
    const id = String(c.form.id || ""), j = this.s.get("SELECT * FROM jobs WHERE id=?", id);
    if (!j) return null;
    const ok = (j.status === "queued" || j.status === "running") && this.app.cancelJob(j);
    if (ok) this.app.settings.audit.log(who(c), "job.cancel", j.id, { status: j.status }, { status: "cancelling" });
    return new Redirect("/admin/jobs/" + encodeURIComponent(j.id) + "?m=" + (ok ? "saved" : "ban"));
  }
};

const API = {
  "GET /api/admin/features": function () { return { features: this.features.all(), access: ACCESS, per: PER, areas: AREA, targets: this.features.targets(), profiles: this.features.profiles(), formats: this.features.formats() }; },
  "POST /api/admin/features/save": function (c) { const b = bodyOf(c); return this.apiWrap(() => ({ features: this.features.save(b.features || b, who(c)) })); },
  "GET /api/admin/jobs/get": function (c) {
    const j = this.s.get("SELECT * FROM jobs WHERE id=?", String(c.url.searchParams.get("id") || ""));
    if (!j) throw new UserError("چنین کاری نیست.");
    const { result, result_src, outputs, ...rest } = j; // the subtitles themselves stay out of the JSON
    return { job: Object.assign(rest, { opts: JSON.parse(j.opts || "{}"), resolved: j.resolved ? JSON.parse(j.resolved) : null, outputs: outputsOf(j).tracks.map((x) => x.lang), hasResult: !!result, hasSource: !!result_src, video: !!(outputs && /"video"/.test(outputs)) }), log: this.app.jobLog.list(j.id, 200) };
  },
  "POST /api/admin/jobs/cancel": function (c) {
    const b = bodyOf(c), j = this.s.get("SELECT * FROM jobs WHERE id=?", String(b.id || ""));
    if (!j) throw new UserError("چنین کاری نیست.");
    const ok = (j.status === "queued" || j.status === "running") && this.app.cancelJob(j);
    if (ok) this.app.settings.audit.log(who(c), "job.cancel", j.id, { status: j.status }, { status: "cancelling" });
    return { cancelling: ok };
  }
};

module.exports = { methods, API, FEAT_TABS, ACTIONS_P2 };
