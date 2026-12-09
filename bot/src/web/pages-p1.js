/* Panel pages and JSON routes of phase 1: providers and their keys (/admin/providers, /admin/providers/<id>), the model
   catalog (/admin/catalog), usage (/admin/usage) and the audit log (/admin/audit). Mixed into Panel (panel.js):
   `methods` become Panel methods, `API` entries join ADMIN_API (session + X-CSRF, see Panel.adminApi).
   Forms post and redirect like the rest of the panel; the model list, «add to catalog» and the connection tests are
   fetch() calls from client.js to the JSON routes. Every value shown goes through esc(); no key is ever shown (…last4). */
"use strict";
const V = require("./views");
const { ZLLM, ZMOD } = require("../shared");
const { STRATEGIES, ROLES, TYPES, dayOf } = require("../pool");
const conntest = require("../conntest");
const { fromSession } = require("../audit");

const { esc, faNum, usd, when, card, stat, btn, form, confirmBtn, field, toggle, grid, table, empty, alert, badge, hidden, icon, toolbar } = V;

class Redirect { constructor(to) { this.to = to; } }
class UserError extends Error { constructor(m) { super(m); this.user = true; } }

const PROV_TABS = [["/admin/providers", "سرویس‌ها و کلیدها", "plug"], ["/admin/keys", "ورود سریع کلید", "key"], ["/admin/usage", "مصرف و سلامت", "activity"]];
const CAT_TABS = [["/admin/catalog", "کاتالوگ مدل‌ها", "layers"], ["/admin/settings/models", "تنظیمات مدل", "sliders"]];
const ACTION_FA = {
  "setting.set": "تغییر تنظیم", "server.set": "تنظیم سرور", "provider.add": "افزودن سرویس", "provider.update": "ویرایش سرویس", "provider.delete": "حذف سرویس",
  "key.add": "افزودن کلید", "key.update": "ویرایش کلید", "key.delete": "حذف کلید", "key.reset": "بازنشانی کلید", "key.auto_disable": "غیرفعال‌شدن خودکار کلید",
  "catalog.add": "افزودن مدل", "catalog.update": "ویرایش مدل", "catalog.delete": "حذف مدل", "catalog.move": "جابه‌جایی مدل",
  "apikey.add": "کلید اتصال برنامه", "apikey.revoke": "باطل کردن کلید برنامه", "security.tg_login": "ورود با تلگرام"
};
const KIND_FA = { text: "متن", stt: "گفتار به متن", tts: "متن به گفتار", embed: "embedding", image: "تصویر", other: "دیگر" };

function who(c) { return fromSession(c.sess, c.ip); }
function nameOf(pool, id) { const r = pool.row(id); return r ? r.name : id; }
function stateBadge(k) {
  if (!k.enabled) return badge(false, "خاموش", "plain");
  if (k.state === "disabled") return badge(false, "غیرفعال (خطا)", "bad");
  if (k.state === "cooling") return badge(false, "در استراحت تا " + V.date(Math.floor(k.until / 1000)).slice(-5), "warn");
  if (k.capped) return badge(false, k.capped === "req" ? "سقف درخواست امروز" : "سقف توکن امروز", "warn");
  return badge(true, "سالم");
}
function pct(a, b) { return b ? Math.round(a / b * 1000) / 10 : 0; }
function capText(used, cap) { return cap > 0 ? faNum(used) + " از " + faNum(cap) : faNum(used) + ' <span class="muted small">(بی‌سقف)</span>'; }
function lastErr(k) {
  if (!k.error) return '<span class="muted">—</span>';
  return '<span class="small">' + (k.error.status ? '<span class="mono">' + esc(k.error.status) + "</span> · " : "") + esc(k.error.msg || "") + '</span><span class="cell-sub">' + when(Math.floor(k.error.at / 1000)) + "</span>";
}
/* a dialog with a form inside (the confirm dialog's markup, no JavaScript needed) */
function dialog(label, title, inner, o = {}) {
  return '<details class="confirm"><summary class="btn btn-' + (o.kind || "secondary") + " btn-" + (o.size || "sm") + '">' + (o.icon ? icon(o.icon) : "") + "<span>" + esc(label) + "</span></summary>" +
    '<div class="modal modal-wide" role="dialog" aria-modal="true"><h3>' + esc(title) + "</h3>" + inner + "</div></details>";
}
function bodyOf(c) { return c.body && typeof c.body === "object" ? c.body : {}; }
function slug(m) { return String(m || "").toLowerCase().replace(/^models\//, "").replace(/^.*\//, "").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "model"; }

const methods = {
  /* null when the path is not one of these pages */
  routeP1(c) {
    const p = c.p, get = c.req.method === "GET";
    if (p === "/admin/providers" && get) return this.providersPage(c);
    if (p === "/admin/providers/save" && !get) return this.providerSave(c);
    if (p === "/admin/providers/delete" && !get) return this.providerDelete(c);
    if (p === "/admin/providers/key-add" && !get) return this.keyAdd(c);
    if (p === "/admin/providers/key-save" && !get) return this.keySave(c);
    if (p === "/admin/providers/key-delete" && !get) return this.keyDelete(c);
    if (p === "/admin/providers/key-reset" && !get) return this.keyReset(c);
    const m = /^\/admin\/providers\/([a-z][a-z0-9_-]{1,31})$/.exec(p);
    if (m && get) return this.providerPage(c, m[1]);
    if (p === "/admin/catalog" && get) return this.catalogPage(c);
    if (p === "/admin/catalog/save" && !get) return this.catalogSave(c);
    if (p === "/admin/catalog/delete" && !get) return this.catalogDelete(c);
    if (p === "/admin/catalog/move" && !get) return this.catalogMove(c);
    if (p === "/admin/usage" && get) return this.usagePage(c);
    if (p === "/admin/audit" && get) return this.auditPage(c);
    return null;
  },
  get pool() { return this.app.settings.pool; },
  get catalog() { return this.app.settings.catalog; },

  /* ---------- providers: the list ---------- */
  providersPage(c, error, vals) {
    const pool = this.pool, H = pool.health(), provs = pool.list();
    let html = '<div class="stats">' +
      stat({ label: "کلیدهای سالم", value: faNum(H.by.ok), icon: "ok", tone: "good", sub: "از " + faNum(H.total) + " کلید" }) +
      stat({ label: "در استراحت", value: faNum(H.by.cooling), icon: "clock", tone: H.by.cooling ? "warn" : "", sub: "پس از ۴۲۹ یا تمام شدن سهمیه" }) +
      stat({ label: "غیرفعال با خطا", value: faNum(H.by.disabled), icon: "error", tone: H.by.disabled ? "bad" : "", sub: "کلید نامعتبر (۴۰۱/۴۰۳)" }) +
      stat({ label: "به سقف روزانه رسیده", value: faNum(H.by.capped), icon: "zap", tone: H.by.capped ? "warn" : "", sub: faNum(H.by.off) + " کلید خاموش" }) + "</div>";
    if (H.attention.length) html += alert("warn", "این کلیدها رسیدگی می‌خواهند: " + H.attention.slice(0, 8).map((k) => '<a href="/admin/providers/' + esc(k.provider) + '">' + esc(nameOf(pool, k.provider)) + " " + esc(k.label) + ' <span class="mono">' + esc(k.mask) + "</span></a>").join("، "), { raw: true, compact: true });
    if (this.s.vault && this.s.vault.failed) html += alert("bad", "یک یا چند کلید با کلید اصلی فعلی (ZBOT_MASTER_KEY) باز نشد؛ آن کلیدها را دوباره وارد کنید.", { compact: true });
    const rows = provs.map((p) => {
      const ks = pool.keys(p.id), n = (f) => ks.filter(f).length;
      return ['<a href="/admin/providers/' + esc(p.id) + '"><span class="cell-title">' + esc(p.name) + '</span></a><span class="cell-sub ltr">' + esc(p.id) + (p.builtin ? " · داخلی" : " · سفارشی") + "</span>",
        esc(TYPES[p.type] || p.type), '<span class="mono small">' + esc(p.effectiveBase || "—") + "</span>",
        faNum(ks.length) + (n((k) => k.state === "disabled") ? " " + badge(false, faNum(n((k) => k.state === "disabled")) + " غیرفعال", "bad") : "") + (n((k) => k.state === "cooling") ? " " + badge(false, faNum(n((k) => k.state === "cooling")) + " در استراحت", "warn") : ""),
        esc(STRATEGIES[p.strategy] || p.strategy), p.enabled ? badge(true, "روشن") : badge(false, "خاموش", "plain"),
        btn("مدیریت", { href: "/admin/providers/" + p.id, kind: "secondary", size: "sm", icon: "sliders" })];
    });
    html += card("سرویس‌ها", table(["سرویس", "نوع", "آدرس پایه", "کلیدها", "چرخش کلید", "وضعیت", { t: "", cls: "act" }], rows), { icon: "plug", flush: true,
      desc: "پنج سرویس داخلی و هر تعداد سرویس سفارشی. برای هر سرویس چند کلید، سقف روزانه و روش چرخش در صفحهٔ «مدیریت» آن است." });
    html += card("تست اتصال همهٔ کلیدها", '<p class="small muted">برای هر کلید روشن: دریافت لیست مدل‌ها، یک پیام کوتاه و گفتار به متن با نیم ثانیه سکوت (اگر مدل گفتارش معلوم باشد). چند کلید هم‌زمان؛ نتیجه روی وضعیت کلید هم ثبت می‌شود و کلید نامعتبر غیرفعال می‌شود.</p>' +
      '<div class="btn-row mt-2">' + btn("تست همه", { type: "button", icon: "zap", attrs: ' data-test-all=""' }) + '</div><div id="test-all-out" class="mt-4" aria-live="polite"></div>', { icon: "zap" });
    const v = vals || {};
    html += card("افزودن سرویس سفارشی", form("/admin/providers/save", c.sess, hidden({ create: "1" }) + grid(
      field("id", "شناسه (انگلیسی، یکتا)", { dir: "ltr", value: v.id || "", placeholder: "myproxy", required: true, help: "۲ تا ۳۲ حرف کوچک انگلیسی، عدد، - یا _؛ در کاتالوگ و زنجیرهٔ گفتار به متن با همین نام می‌آید." }) +
      field("name", "نام نمایشی", { value: v.name || "", placeholder: "پراکسی من", required: true }) +
      field("type", "نوع", { type: "select", value: v.type || "openai", options: Object.entries(TYPES) }) +
      field("base", "آدرس پایه (Base URL)", { dir: "ltr", value: v.base || "", placeholder: "https://api.example.com/v1", icon: "globe", help: "برای نوع Gemini خالی = آدرس سازگار با OpenAI گوگل." }) +
      field("timeout", "مهلت پاسخ", { dir: "ltr", value: v.timeout || "0", suffix: "ثانیه", inputmode: "numeric", help: "۰ = پیش‌فرض" }) +
      field("strategy", "روش چرخش کلیدها", { type: "select", value: v.strategy || "fill", options: Object.entries(STRATEGIES) }) +
      field("headers", "هدرهای اضافه (هر خط «نام: مقدار»)", { type: "textarea", full: true, dir: "ltr", rows: 3, value: v.headers || "", help: "مقداری که شبیه کلید یا توکن باشد رمزگذاری‌شده نگه داشته می‌شود." }) +
      field("notes", "یادداشت", { type: "textarea", full: true, rows: 2, value: v.notes || "" })), "افزودن سرویس", { icon: "plus" }), { icon: "plus" });
    return { title: "سرویس‌ها و کلیدها", desc: 'سرویس‌دهنده‌های مدل، کلیدهایشان و سلامت آن‌ها. مدل‌هایی که کاربران می‌بینند: <a href="/admin/catalog">کاتالوگ مدل‌ها</a>.', tabs: PROV_TABS, body: html, error };
  },

  /* ---------- one provider: settings, keys, model list, tests ---------- */
  providerPage(c, id, error, vals) {
    const pool = this.pool, p = pool.view(pool.row(id));
    if (!p) return null;
    const ks = pool.keys(id), v = vals || {};
    const headersText = v.headers != null ? v.headers : p.headers.map((h) => h.name + ": " + h.shown).join("\n");
    let html = "";
    if (!p.enabled) html += alert("warn", "این سرویس خاموش است؛ هیچ درخواستی به آن فرستاده نمی‌شود.", { compact: true });
    if (!p.effectiveBase) html += alert("bad", "آدرس پایه ندارد.", { compact: true });
    /* keys */
    const rows = ks.map((k) => {
      const edit = dialog("ویرایش", "ویرایش کلید «" + k.label + "»", form("/admin/providers/key-save", c.sess, hidden({ id: k.id, provider: id }) + grid(
        field("label", "برچسب", { value: k.label }) +
        field("priority", "اولویت (کمتر = زودتر)", { dir: "ltr", value: k.priority, inputmode: "numeric" }) +
        field("weight", "وزن (برای چرخش وزنی)", { dir: "ltr", value: k.weight, inputmode: "numeric" }) +
        field("dailyReqCap", "سقف درخواست روزانه (۰ = بی‌سقف)", { dir: "ltr", value: k.dailyReqCap, inputmode: "numeric" }) +
        field("dailyTokCap", "سقف توکن روزانه (۰ = بی‌سقف)", { dir: "ltr", value: k.dailyTokCap, inputmode: "numeric" }) +
        field("models", "فقط این مدل‌ها (خالی = همه)", { dir: "ltr", value: k.models.join(", "), full: true, help: "شناسهٔ مدل‌ها با ویرگول" }) +
        field("secret", "کلید تازه (خالی = همین کلید)", { type: "password", dir: "ltr", full: true, placeholder: k.mask }) +
        toggle("enabled", "روشن", k.enabled, k.state === "disabled" ? "روشن کردن، حالت «غیرفعال با خطا» را پاک می‌کند." : "")), "ذخیره", { icon: "check" }), { icon: "sliders" });
      const acts = '<div class="btn-row">' + btn("تست", { type: "button", kind: "secondary", size: "sm", icon: "zap", attrs: ' data-test-key="' + k.id + '"' }) + edit +
        (k.state !== "ok" ? form("/admin/providers/key-reset", c.sess, hidden({ id: k.id, provider: id }), "بازنشانی", { cls: "inline", size: "sm", kind: "ghost", icon: "restore", foot: false }) : "") +
        confirmBtn({ icon: "trash", size: "sm", title: "کلید «" + k.label + "» حذف شود؟", text: "کلید " + esc(k.mask) + " از این سرویس پاک می‌شود (آمار مصرفش می‌ماند).", action: "/admin/providers/key-delete", sess: c.sess, hidden: { id: k.id, provider: id }, confirm: "حذف کلید" }) + "</div>";
      return ['<span class="cell-title">' + esc(k.label) + '</span><span class="cell-sub"><span class="mono">' + esc(k.mask) + "</span>" + (k.source === "env" ? " · از ‎.env‎" : "") + "</span>",
        stateBadge(k) + (k.state === "disabled" && k.reason ? '<span class="cell-sub">' + esc(k.reason) + "</span>" : k.state === "cooling" && k.reason ? '<span class="cell-sub">' + esc(k.reason) + "</span>" : ""),
        faNum(k.priority) + ' <span class="muted small">· وزن ' + faNum(k.weight) + "</span>",
        capText(k.today.req, k.dailyReqCap) + '<span class="cell-sub">توکن: ' + capText(k.today.tokIn + k.today.tokOut, k.dailyTokCap) + " · " + usd(k.today.usd) + "</span>",
        k.models.length ? '<span class="mono small">' + esc(k.models.join(", ")) + "</span>" : '<span class="muted small">همهٔ مدل‌ها</span>',
        lastErr(k) + (k.okAt ? '<span class="cell-sub">آخرین پاسخ سالم: ' + when(Math.floor(k.okAt / 1000)) + "</span>" : ""),
        acts + '<div class="test-out" id="test-' + k.id + '" aria-live="polite"></div>'];
    });
    html += card("کلیدها", table(["کلید", "وضعیت", "اولویت", "مصرف امروز", "مدل‌ها", "آخرین خطا", { t: "", cls: "act" }], rows,
      { empty: empty("key", "کلیدی ندارد", "از فرم پایین کلید اضافه کنید.") }), { icon: "key", flush: true,
      desc: "روش چرخش: «" + esc(STRATEGIES[p.strategy]) + "». کلیدی که ۴۲۹ یا «سهمیه تمام شد» بگیرد " + faNum(Number(this.app.settings.get("key_cooldown_min")) || 60) + " دقیقه کنار می‌رود؛ کلید نامعتبر (۴۰۱، یا ۴۰۳ با پیام کلید نامعتبر) خودکار غیرفعال می‌شود." });
    html += card("افزودن کلید", form("/admin/providers/key-add", c.sess, hidden({ provider: id }) + grid(
      field("secret", "کلید یا کلیدها (هر خط یکی)", { type: "textarea", full: true, dir: "ltr", rows: 2, required: true, placeholder: "sk-…" }) +
      field("label", "برچسب", { placeholder: "مثلاً حساب دوم" }) +
      field("priority", "اولویت", { dir: "ltr", placeholder: "خودکار", inputmode: "numeric" }) +
      field("weight", "وزن", { dir: "ltr", value: "1", inputmode: "numeric" }) +
      field("dailyReqCap", "سقف درخواست روزانه", { dir: "ltr", value: "0", inputmode: "numeric", help: "۰ = بی‌سقف" }) +
      field("dailyTokCap", "سقف توکن روزانه", { dir: "ltr", value: "0", inputmode: "numeric", help: "۰ = بی‌سقف" }) +
      field("models", "فقط این مدل‌ها (اختیاری)", { dir: "ltr", placeholder: "gpt-4o-mini, whisper-1" })), "افزودن", { icon: "plus" }),
    { icon: "plus", desc: "کلیدها رمزگذاری‌شده (AES-256-GCM) نگه داشته می‌شوند و فقط چهار نویسهٔ آخرشان نمایش داده می‌شود." });
    /* model list */
    html += card("لیست مدل‌های سرویس", '<p class="small muted">از خود سرویس با یکی از کلیدها خوانده می‌شود؛ کاربرد هر مدل از روی نام و اطلاعات سرویس حدس زده می‌شود.</p>' +
      '<div class="btn-row mt-2">' + btn("دریافت لیست مدل‌ها", { type: "button", icon: "download", attrs: ' data-fetch-models="' + esc(id) + '"' }) + "</div>" +
      '<div class="models-out mt-4" id="models-' + esc(id) + '" data-provider="' + esc(id) + '" aria-live="polite"></div>', { icon: "layers" });
    /* a test with chosen models */
    if (ks.length) html += card("تست اتصال با مدل دلخواه", '<div class="form-grid">' +
      field("t_key", "کلید", { type: "select", value: ks[0].id, options: ks.map((k) => [k.id, k.label + " " + k.mask]) }) +
      field("t_model", "مدل گفتگو", { dir: "ltr", placeholder: (ZLLM.PRESETS[id] && ZLLM.PRESETS[id].tr) || "gpt-4o-mini" }) +
      field("t_stt", "مدل گفتار به متن (اختیاری)", { dir: "ltr", placeholder: conntest.STT_DEFAULT[id] || "whisper-1" }) + "</div>" +
      '<div class="btn-row mt-4">' + btn("اجرای تست", { type: "button", icon: "zap", attrs: ' data-test-custom="' + esc(id) + '"' }) + '</div><div class="test-out mt-4" id="test-custom" aria-live="polite"></div>', { icon: "zap" });
    /* settings */
    html += card("تنظیمات سرویس", form("/admin/providers/save", c.sess, hidden({ id }) + grid(
      field("name", "نام نمایشی", { value: v.name != null ? v.name : p.name, required: true }) +
      (p.builtin ? field("type_ro", "نوع", { value: TYPES[p.type], attrs: " disabled" }) : field("type", "نوع", { type: "select", value: v.type || p.type, options: Object.entries(TYPES) })) +
      field("base", "آدرس پایه (Base URL)", { dir: "ltr", value: v.base != null ? v.base : p.base, placeholder: p.defaultBase || "https://api.example.com/v1", icon: "globe", help: p.defaultBase ? "خالی = آدرس پیش‌فرض: " + p.defaultBase : "" }) +
      field("timeout", "مهلت پاسخ", { dir: "ltr", value: v.timeout != null ? v.timeout : p.timeout, suffix: "ثانیه", inputmode: "numeric", help: "۰ = پیش‌فرض (گفتار به متن ۱۵ دقیقه)" }) +
      field("strategy", "روش چرخش کلیدها", { type: "segmented", full: true, value: v.strategy || p.strategy, options: Object.entries(STRATEGIES) }) +
      field("headers", "هدرهای اضافه (هر خط «نام: مقدار»)", { type: "textarea", full: true, dir: "ltr", rows: 3, value: headersText, help: "مقدار رمزگذاری‌شده با …چهار نویسهٔ آخر نشان داده می‌شود؛ دست نزنید تا همان بماند." }) +
      field("notes", "یادداشت", { type: "textarea", full: true, rows: 2, value: v.notes != null ? v.notes : p.notes }) +
      toggle("enabled", "سرویس روشن است", v.enabled != null ? v.enabled === "on" : p.enabled, "خاموش: هیچ درخواستی به این سرویس نمی‌رود و مدل‌های کاتالوگ به جایگزینشان می‌روند.")), "ذخیره", { icon: "check" }), { icon: "sliders" });
    if (!p.builtin) html += card("حذف سرویس", '<p class="small">سرویس و همهٔ کلیدهایش پاک می‌شوند. اگر در کاتالوگ به کار رفته باشد، اول آن مدل‌ها را عوض کنید.</p>', { icon: "trash",
      foot: confirmBtn({ label: "حذف سرویس", icon: "trash", title: "سرویس «" + p.name + "» حذف شود؟", text: "همهٔ کلیدهای این سرویس هم پاک می‌شوند.", action: "/admin/providers/delete", sess: c.sess, hidden: { id }, confirm: "حذف" }) });
    return { title: p.name, desc: '<span class="mono">' + esc(p.id) + "</span> · " + esc(TYPES[p.type]) + " · " + (p.builtin ? "سرویس داخلی" : "سرویس سفارشی"), tabs: PROV_TABS,
      actions: btn("همهٔ سرویس‌ها", { href: "/admin/providers", kind: "ghost", size: "sm", icon: "right" }), body: html, error };
  },
  providerSave(c) {
    const f = c.form, create = f.create === "1";
    try {
      if (create && this.pool.has(String(f.id || "").trim().toLowerCase())) throw new Error("سرویسی با این شناسه هست.");
      const p = this.pool.saveProvider({ id: f.id, name: f.name, type: f.type, base: f.base, headers: f.headers != null ? String(f.headers).replace(/\r\n/g, "\n") : undefined, timeout: f.timeout, notes: f.notes, strategy: f.strategy, enabled: f.enabled != null ? f.enabled === "on" : create ? true : undefined }, who(c));
      return new Redirect("/admin/providers/" + p.id + "?m=saved");
    } catch (e) {
      const page = create || !this.pool.has(f.id) ? this.providersPage(c, e.message, f) : this.providerPage(c, f.id, e.message, f);
      return Object.assign(page, { status: 400 });
    }
  },
  providerDelete(c) {
    try { this.pool.deleteProvider(String(c.form.id || ""), who(c)); }
    catch (e) { return Object.assign(this.pool.has(c.form.id) ? this.providerPage(c, c.form.id, e.message) : this.providersPage(c, e.message), { status: 400 }); }
    return new Redirect("/admin/providers?m=deleted");
  },
  keyOpts(f) { return { label: f.label, priority: f.priority, weight: f.weight, dailyReqCap: f.dailyReqCap, dailyTokCap: f.dailyTokCap, models: f.models, enabled: f.enabled != null ? f.enabled === "on" : undefined, secret: f.secret || undefined }; },
  keyAdd(c) {
    const f = c.form, id = String(f.provider || "");
    if (!this.pool.has(id)) return new Redirect("/admin/providers");
    try {
      const list = ZLLM.keysOf(String(f.secret || "").replace(/\r?\n/g, " "));
      if (!list.length) throw new Error("کلید را بنویسید.");
      this.s.tx(() => list.forEach((k, i) => this.pool.addKey(id, k, Object.assign(this.keyOpts(f), { secret: undefined, label: f.label ? (list.length > 1 ? f.label + " " + (i + 1) : f.label) : undefined }), who(c))));
    } catch (e) { return Object.assign(this.providerPage(c, id, e.message), { status: 400 }); }
    return new Redirect("/admin/providers/" + id + "?m=keys");
  },
  keySave(c) {
    const f = c.form, row = this.pool.keyRow(f.id);
    if (!row) return new Redirect("/admin/providers");
    try { this.pool.updateKey(row.id, this.keyOpts(f), who(c)); }
    catch (e) { return Object.assign(this.providerPage(c, row.provider_id, e.message), { status: 400 }); }
    return new Redirect("/admin/providers/" + row.provider_id + "?m=saved");
  },
  keyDelete(c) {
    const row = this.pool.keyRow(c.form.id);
    if (!row) return new Redirect("/admin/providers");
    this.pool.deleteKey(row.id, who(c));
    return new Redirect("/admin/providers/" + row.provider_id + "?m=deleted");
  },
  keyReset(c) {
    const row = this.pool.keyRow(c.form.id);
    if (!row) return new Redirect("/admin/providers");
    this.pool.resetKey(row.id, who(c));
    return new Redirect("/admin/providers/" + row.provider_id + "?m=saved");
  },

  /* ---------- the model catalog ---------- */
  catalogPage(c, error, vals) {
    const cat = this.catalog, pool = this.pool, edit = vals || (c.url.searchParams.get("edit") ? cat.get(c.url.searchParams.get("edit")) : null);
    const provOpts = pool.list().map((p) => [p.id, p.name + " (" + p.id + ")"]), def = this.app.settings.get("default_model");
    const mv = (id, dir, label, ic) => '<form method="post" action="/admin/catalog/move" class="inline">' + V.csrf(c.sess) + hidden({ id, dir }) + btn("", { kind: "ghost", size: "sm", icon: ic, title: label }) + "</form>";
    let html = "";
    for (const [role, label] of Object.entries(ROLES)) {
      const list = cat.list(role);
      if (!list.length && role !== "translate") continue;
      const rows = list.map((e, i) => {
        const ready = e.role === "tts" ? null : cat.targets(e).some((t) => t.provider === "local" || pool.ready(t.provider, t.model));
        return [
          '<span class="cell-title">' + esc(e.title) + (e.id === def && role === "translate" ? " " + badge(true, "پیش‌فرض", "brand") : "") + '</span><span class="cell-sub ltr">' + esc(e.id) + "</span>" + (e.description ? '<span class="cell-sub">' + esc(e.description) + "</span>" : ""),
          '<span class="mono small">' + esc(e.provider + " | " + e.model) + "</span>" + (e.fallbacks.length ? '<span class="cell-sub">جایگزین: <span class="mono">' + e.fallbacks.map((x) => esc(x.provider + " | " + x.model)).join(" ← ") + "</span></span>" : ""),
          "×" + faNum(e.mult),
          e.visibility === "all" ? badge(true, "همه", "plain") : e.visibility === "users" ? badge(false, faNum(e.users.length) + " کاربر", "info") : badge(false, "پلن: " + (e.plans.join("، ") || "—"), "info"),
          (e.enabled ? badge(true, "روشن") : badge(false, "خاموش", "plain")) + (ready === false ? " " + badge(false, "کلید آماده ندارد", "bad") : ""),
          '<div class="btn-row">' + (i > 0 ? mv(e.id, "-1", "بالاتر", "up") : "") + (i < list.length - 1 ? mv(e.id, "1", "پایین‌تر", "down") : "") +
          btn("ویرایش", { href: "/admin/catalog?edit=" + encodeURIComponent(e.id) + "#cat-form", kind: "secondary", size: "sm", icon: "sliders" }) +
          confirmBtn({ icon: "trash", size: "sm", title: "مدل «" + e.title + "» از کاتالوگ حذف شود؟", text: "کاربرانی که این مدل را انتخاب کرده‌اند به مدل پیش‌فرض می‌روند.", action: "/admin/catalog/delete", sess: c.sess, hidden: { id: e.id }, confirm: "حذف" }) + "</div>"];
      });
      html += card(label, table(["مدل", "سرویس | مدل سرویس", "ضریب قیمت", "دسترسی", "وضعیت", { t: "", cls: "act" }], rows, { empty: empty("layers", "مدلی نیست", "") }), { icon: role === "stt" ? "mic" : "layers", flush: true,
        desc: role === "translate" ? "مدل‌هایی که کاربر در منوی ربات و برنامه انتخاب می‌کند؛ ترتیب همین فهرست است." : role === "stt" ? "اولین مدل روشن این بخش زنجیرهٔ گفتار به متن است (اصلی و بعد جایگزین‌ها به ترتیب)." : role === "proofread" ? "اگر روشن باشد، بازبینی متن گفتار با این مدل انجام می‌شود." : "برای فازهای بعد (دوبله)؛ هنوز به کار نمی‌رود." });
    }
    const e = edit || {}, isEdit = !!(edit && edit.id && cat.get(edit.id) && !(vals && vals.create === "1"));
    const fb = Array.isArray(e.fallbacks) ? e.fallbacks.map((x) => x.provider + " | " + x.model).join("\n") : e.fallbacks || "";
    html += '<form method="post" action="/admin/catalog/save" id="cat-form">' + V.csrf(c.sess) + hidden(isEdit ? { id: e.id } : { create: "1" }) + card(isEdit ? "ویرایش «" + e.title + "»" : "افزودن مدل به کاتالوگ", grid(
      (isEdit ? field("id_ro", "شناسه", { dir: "ltr", value: e.id, attrs: " disabled" }) : field("id", "شناسه (انگلیسی، یکتا)", { dir: "ltr", value: e.id || "", required: true, placeholder: "fast" })) +
      field("title", "نام نمایشی", { value: e.title || "", required: true, placeholder: "سریع" }) +
      field("role", "کاربرد", { type: "select", value: e.role || "translate", options: Object.entries(ROLES) }) +
      field("provider", "سرویس", { type: "select", value: e.provider || "deepseek", options: provOpts.concat([["local", "whisper.cpp روی سرور (local، فقط گفتار)"]]) }) +
      field("model", "نام مدل در سرویس", { dir: "ltr", value: e.model || "", required: true, placeholder: "gpt-4o-mini" }) +
      field("mult", "ضریب قیمت", { dir: "ltr", value: e.mult != null ? e.mult : 1, inputmode: "decimal", help: "هزینهٔ کاربر × این عدد" }) +
      field("description", "توضیح برای کاربر", { type: "textarea", full: true, rows: 2, value: e.description || "" }) +
      field("fallbacks", "جایگزین‌ها به ترتیب (هر خط «سرویس | مدل»)", { type: "textarea", full: true, dir: "ltr", rows: 3, value: fb, help: "وقتی مدل اصلی کلید آماده نداشته باشد یا خطا بدهد، این‌ها به ترتیب امتحان می‌شوند؛ سرویس می‌تواند فرق کند." }) +
      field("visibility", "چه کسی ببیند", { type: "segmented", full: true, value: e.visibility || "all", options: [["all", "همهٔ کاربران"], ["users", "فقط کاربران مشخص"], ["plans", "مشترکان پلن‌های مشخص"]] }) +
      field("users", "شناسهٔ کاربران (برای «فقط کاربران مشخص»)", { dir: "ltr", full: true, value: Array.isArray(e.users) ? e.users.join(", ") : e.users || "", help: "شناسه‌های عددی تلگرام با ویرگول؛ ادمین‌ها همهٔ مدل‌ها را می‌بینند." }) +
      field("plans", "شناسهٔ پلن‌ها (برای «مشترکان پلن‌های مشخص»)", { dir: "ltr", full: true, value: Array.isArray(e.plans) ? e.plans.join(", ") : e.plans || "", help: "شناسهٔ پلن‌ها با ویرگول؛ فهرست پلن‌ها در «پلن‌های فروش»." }) +
      toggle("enabled", "روشن", e.enabled != null ? (typeof e.enabled === "string" ? e.enabled === "on" : !!e.enabled) : true)),
    { icon: isEdit ? "sliders" : "plus", foot: '<div class="btn-row">' + btn(isEdit ? "ذخیره" : "افزودن", { icon: "check" }) + (isEdit ? btn("انصراف", { href: "/admin/catalog", kind: "ghost" }) : "") + "</div>" }) + "</form>";
    return { title: "کاتالوگ مدل‌ها", desc: 'مدل‌هایی که کاربران می‌بینند و از کدام سرویس و کلید می‌آیند. مدل پیش‌فرض و قیمت توکن: <a href="/admin/settings/models">تنظیمات مدل</a>.', tabs: CAT_TABS, body: html, error };
  },
  catalogSave(c) {
    const f = c.form, create = f.create === "1";
    try {
      if (create && this.catalog.get(String(f.id || "").trim())) throw new Error("مدلی با این شناسه در کاتالوگ هست.");
      this.catalog.save({ id: f.id, title: f.title, description: f.description, role: f.role, provider: f.provider, model: f.model, mult: f.mult, fallbacks: String(f.fallbacks || "").replace(/\r\n/g, "\n"), visibility: f.visibility, users: f.users, plans: f.plans, enabled: f.enabled === "on" }, who(c));
    } catch (e) { return Object.assign(this.catalogPage(c, e.message, f), { status: 400 }); }
    return new Redirect("/admin/catalog?m=saved");
  },
  catalogDelete(c) {
    try { this.catalog.delete(String(c.form.id || ""), who(c)); } catch (e) { return Object.assign(this.catalogPage(c, e.message), { status: 400 }); }
    return new Redirect("/admin/catalog?m=deleted");
  },
  catalogMove(c) {
    try { this.catalog.move(String(c.form.id || ""), Number(c.form.dir) < 0 ? -1 : 1, who(c)); } catch (e) { return Object.assign(this.catalogPage(c, e.message), { status: 400 }); }
    return new Redirect("/admin/catalog");
  },

  /* ---------- usage and key health ---------- */
  usagePage(c) {
    const days = c.url.searchParams.get("d") === "7" ? 7 : 1, pool = this.pool, U = pool.usage(days), H = pool.health();
    const keys = new Map(pool.allKeys().map((k) => [k.id, k]));
    let html = '<div class="stats">' +
      stat({ label: "کلیدهای سالم", value: faNum(H.by.ok), icon: "ok", tone: "good", sub: "از " + faNum(H.total) }) +
      stat({ label: "در استراحت", value: faNum(H.by.cooling), icon: "clock", tone: H.by.cooling ? "warn" : "" }) +
      stat({ label: "غیرفعال با خطا", value: faNum(H.by.disabled), icon: "error", tone: H.by.disabled ? "bad" : "" }) +
      stat({ label: "سقف روزانه", value: faNum(H.by.capped), icon: "zap", tone: H.by.capped ? "warn" : "", sub: faNum(H.by.off) + " خاموش" }) + "</div>";
    const tot = U.keys.reduce((a, k) => ({ req: a.req + k.req, err: a.err + k.err, tin: a.tin + k.tin, tout: a.tout + k.tout, usd: a.usd + k.usd }), { req: 0, err: 0, tin: 0, tout: 0, usd: 0 });
    html += '<div class="toolbar"><div class="chips">' + [[1, "امروز"], [7, "۷ روز"]].map(([d, t]) => '<a class="chip' + (d === days ? " on" : "") + '" href="/admin/usage' + (d === 7 ? "?d=7" : "") + '">' + t + "</a>").join("") + "</div></div>";
    html += '<div class="stats">' + stat({ label: "درخواست‌ها", value: faNum(tot.req), icon: "activity", tone: "info" }) + stat({ label: "درصد خطا", value: faNum(pct(tot.err, tot.req)) + "٪", icon: "error", tone: tot.err ? "warn" : "" }) +
      stat({ label: "توکن ورودی / خروجی", value: V.faShort(tot.tin) + " / " + V.faShort(tot.tout), icon: "coins" }) + stat({ label: "هزینهٔ تقریبی", value: usd(tot.usd), icon: "coins", tone: "warn" }) + "</div>";
    const krow = U.keys.map((u) => {
      const k = keys.get(u.key_id);
      return [esc(nameOf(pool, u.provider)) + '<span class="cell-sub">' + (k ? esc(k.label) + ' <span class="mono">' + esc(k.mask) + "</span>" : "کلید حذف‌شده") + "</span>", k ? stateBadge(k) : badge(false, "حذف‌شده", "plain"),
        faNum(u.req), faNum(u.err) + ' <span class="muted small">(' + faNum(pct(u.err, u.req)) + "٪)</span>", faNum(u.tin) + " / " + faNum(u.tout), usd(u.usd), u.req ? faNum(Math.round(u.ms / u.req)) + " ms" : "—"];
    });
    html += card("به تفکیک کلید", table(["کلید", "وضعیت", { t: "درخواست", cls: "num" }, { t: "خطا", cls: "num" }, "توکن ورودی/خروجی", { t: "دلار", cls: "num" }, "میانگین تأخیر"], krow, { empty: empty("activity", "در این بازه درخواستی ثبت نشده", "") }), { icon: "key", flush: true });
    const mrow = U.models.map((u) => ['<span class="mono small">' + esc(u.model) + '</span><span class="cell-sub">' + esc(nameOf(pool, u.provider)) + "</span>", faNum(u.req), faNum(u.err) + ' <span class="muted small">(' + faNum(pct(u.err, u.req)) + "٪)</span>", faNum(u.tin) + " / " + faNum(u.tout), usd(u.usd)]);
    html += card("به تفکیک مدل", table(["مدل", { t: "درخواست", cls: "num" }, { t: "خطا", cls: "num" }, "توکن ورودی/خروجی", { t: "دلار", cls: "num" }], mrow, { empty: empty("layers", "در این بازه درخواستی ثبت نشده", "") }), { icon: "layers", flush: true,
      desc: "روز به وقت پنل (" + esc(V.TZ) + ")؛ امروز: " + esc(dayOf()) + ". دلار از روی قیمت تقریبی توکن‌ها." });
    return { title: "مصرف و سلامت کلیدها", desc: "درخواست، توکن، هزینه و درصد خطای هر کلید و هر مدل.", tabs: PROV_TABS, body: html };
  },

  /* ---------- the audit log ---------- */
  auditPage(c) {
    const q = c.url.searchParams, f = { q: (q.get("q") || "").trim().slice(0, 100), action: q.get("action") || "", actor: q.get("actor") || "", beforeId: Number(q.get("before")) || 0 };
    const A = this.app.settings.audit, rows = A.list(f, 50), actions = A.actions();
    const actors = this.s.all("SELECT DISTINCT actor FROM admin_audit ORDER BY actor LIMIT 50").map((r) => r.actor);
    const short = (v) => { if (v == null) return '<span class="muted">—</span>'; const t = String(v); return '<code class="small audit-v" dir="ltr">' + esc(t.length > 300 ? t.slice(0, 300) + "…" : t) + "</code>"; };
    let html = toolbar({ action: "/admin/audit", q: f.q, placeholder: "جست‌وجو در هدف و مقدارها…", selects: [
      ["action", f.action, [["", "همهٔ کارها"]].concat(actions.map((a) => [a, ACTION_FA[a] || a])), "کار"],
      ["actor", f.actor, [["", "همهٔ افراد"]].concat(actors.map((a) => [a, a])), "انجام‌دهنده"]] });
    html += card("", table(["زمان", "انجام‌دهنده", "کار", "هدف", "قبل", "بعد"], rows.map((r) => [when(Math.floor(r.at / 1000)) + '<span class="cell-sub">' + esc(V.date(Math.floor(r.at / 1000))) + "</span>",
      '<span class="mono small">' + esc(r.actor) + "</span>" + (r.ip ? '<span class="cell-sub ltr">' + esc(r.ip) + "</span>" : ""), esc(ACTION_FA[r.action] || r.action) + '<span class="cell-sub ltr">' + esc(r.action) + "</span>",
      '<span class="mono small">' + esc(r.target || "") + "</span>", short(r.before), short(r.after)]), { empty: empty("file", "چیزی ثبت نشده", "هر تغییری در تنظیمات، سرویس‌ها، کلیدها و مدل‌ها اینجا می‌آید.") }), { flush: true });
    if (rows.length === 50) { const u = new URLSearchParams(); for (const k of ["q", "action", "actor"]) if (f[k]) u.set(k, f[k]); u.set("before", rows[rows.length - 1].id); html += '<div class="pager"><span></span>' + btn("قدیمی‌ترها", { href: "/admin/audit?" + u.toString(), kind: "secondary", size: "sm", icon: "left" }) + "</div>"; }
    return { title: "گزارش تغییرات", desc: "چه کسی، کی و چه چیزی را در تنظیمات، سرویس‌ها، کلیدها و مدل‌ها عوض کرد. کلیدها همیشه پوشیده (…چهار نویسهٔ آخر) ثبت می‌شوند.", body: html };
  },

  /* ---------- JSON helpers ---------- */
  apiProviders() { return { providers: this.pool.list().map((p) => Object.assign(p, { keys: this.pool.keys(p.id) })) }; },
  async apiModels(c) {
    const id = String(c.url.searchParams.get("provider") || ""), pool = this.pool, prof = pool.profile(id);
    if (!prof) throw new UserError("چنین سرویسی نیست.");
    if (!prof.base) throw new UserError("این سرویس آدرس پایه ندارد.");
    const want = Number(c.url.searchParams.get("key")) || 0;
    let key = "";
    if (want) { const r = pool.keyRow(want); if (!r || r.provider_id !== id) throw new UserError("این کلید مال این سرویس نیست."); key = pool.plainOf(r); }
    else { const ks = pool.usable(id, "", { peek: true }); if (ks.length) key = ks[0].key; else if (pool.keys(id).length || ZLLM.PRESETS[id]) throw new UserError("این سرویس کلید آماده‌ای ندارد؛ اول یک کلید اضافه یا بازنشانی کنید."); }
    const F = pool.fetchFor(id, this.app.fetch, { timeoutMs: prof.timeoutMs || 20000 });
    let r;
    try { r = await ZMOD.fetchModels({ base: prof.base, key, type: prof.type, headers: prof.headers }, { fetch: F }); }
    catch (e) { const k = conntest.classify(e.status, e.text, e); throw new UserError("دریافت لیست مدل‌ها نشد: " + k.fa + (e.status ? " (HTTP " + e.status + ")" : "")); }
    let list = ZMOD.parseModelsInfo(r.data);
    for (const extra of ZMOD.withExtras(prof.base, list.map((x) => x.id))) if (!list.some((x) => x.id === extra)) list.push(ZMOD.parseModelsInfo([extra])[0]);
    const inCat = new Set(this.catalog.list().flatMap((e) => this.catalog.targets(e)).filter((t) => t.provider === id).map((t) => t.model));
    return { provider: id, url: r.url, ms: r.ms, models: list.map((m) => ({ id: m.id, model: m.model, name: m.name, ctx: m.ctx, owner: m.owner, active: m.active, price: m.price, caps: m.caps, kind: KIND_FA[m.caps.kind] || m.caps.kind, inCatalog: inCat.has(m.model) || inCat.has(m.id) })) };
  },
  apiCatalogAdd(c) {
    const b = bodyOf(c), provider = String(b.provider || ""), model = ZMOD.bare(String(b.model || "").trim());
    if (!this.pool.has(provider)) throw new UserError("چنین سرویسی نیست.");
    if (!model) throw new UserError("نام مدل خالی است.");
    const cp = ZMOD.caps(model), role = ROLES[b.role] ? b.role : cp.kind === "stt" ? "stt" : cp.kind === "tts" ? "tts" : "translate";
    let id = b.id ? String(b.id) : slug(model), n = 2;
    while (this.catalog.get(id)) id = slug(model).slice(0, 28) + "-" + n++;
    try { return { entry: this.catalog.save({ id, title: String(b.title || model).slice(0, 60), role, provider, model, mult: b.mult != null ? b.mult : 1 }, who(c)) }; }
    catch (e) { throw new UserError(e.message); }
  },
  async apiTestKey(c) {
    const b = bodyOf(c);
    try { const r = await conntest.testSavedKey(this.app, Number(b.key), { model: b.model ? String(b.model).trim() : "", sttModel: b.sttModel ? String(b.sttModel).trim() : "" }); return { key: r.key, provider: r.provider, result: r.result }; }
    catch (e) { throw new UserError(e.message); }
  },
  async apiTestAll(c) {
    const b = bodyOf(c), t0 = Date.now();
    const results = await conntest.testAll(this.app, { provider: b.provider ? String(b.provider) : "", limit: 4 });
    return { ms: Date.now() - t0, results: results.map((r) => Object.assign({ providerName: nameOf(this.pool, r.provider) }, r)) };
  },
  apiUsage(c) { const d = Number(c.url.searchParams.get("days")) === 7 ? 7 : 1; return Object.assign({ health: this.pool.health() }, this.pool.usage(d)); },
  apiAudit(c) {
    const q = c.url.searchParams;
    return { entries: this.app.settings.audit.list({ q: q.get("q") || "", action: q.get("action") || "", actor: q.get("actor") || "", beforeId: Number(q.get("before")) || 0 }, Number(q.get("limit")) || 50) };
  },
  /* CRUD over JSON (the same rules and audit as the forms) */
  apiWrap(fn) { try { return fn(); } catch (e) { throw e && e.user ? e : new UserError((e && e.message) || String(e)); } }
};

/* "METHOD /api/admin/…" → handler (this = Panel) */
const API = {
  "GET /api/admin/providers": function () { return this.apiProviders(); },
  "GET /api/admin/providers/models": function (c) { return this.apiModels(c); },
  "POST /api/admin/providers/save": function (c) { const b = bodyOf(c); return this.apiWrap(() => ({ provider: this.pool.saveProvider(b, who(c)) })); },
  "POST /api/admin/providers/delete": function (c) { const b = bodyOf(c); return this.apiWrap(() => { this.pool.deleteProvider(String(b.id || ""), who(c)); return {}; }); },
  "POST /api/admin/keys/add": function (c) { const b = bodyOf(c); return this.apiWrap(() => { const id = this.pool.addKey(String(b.provider || ""), String(b.secret || ""), b, who(c)); return { key: this.pool.keyView(this.pool.keyRow(id)) }; }); },
  "POST /api/admin/keys/update": function (c) { const b = bodyOf(c); return this.apiWrap(() => ({ key: this.pool.updateKey(Number(b.id), b, who(c)) })); },
  "POST /api/admin/keys/delete": function (c) { const b = bodyOf(c); return this.apiWrap(() => { this.pool.deleteKey(Number(b.id), who(c)); return {}; }); },
  "POST /api/admin/keys/reset": function (c) { const b = bodyOf(c); return this.apiWrap(() => { this.pool.resetKey(Number(b.id), who(c)); return {}; }); },
  "POST /api/admin/keys/test": function (c) { return this.apiTestKey(c); },
  "POST /api/admin/keys/test-all": function (c) { return this.apiTestAll(c); },
  "GET /api/admin/catalog": function () { return { entries: this.catalog.list(), default_model: this.app.settings.get("default_model") }; },
  "POST /api/admin/catalog/add": function (c) { return this.apiCatalogAdd(c); },
  "POST /api/admin/catalog/save": function (c) { const b = bodyOf(c); return this.apiWrap(() => ({ entry: this.catalog.save(b, who(c)) })); },
  "POST /api/admin/catalog/delete": function (c) { const b = bodyOf(c); return this.apiWrap(() => { this.catalog.delete(String(b.id || ""), who(c)); return {}; }); },
  "GET /api/admin/usage": function (c) { return this.apiUsage(c); },
  "GET /api/admin/audit": function (c) { return this.apiAudit(c); }
};

module.exports = { methods, API, Redirect, UserError, ACTION_FA, PROV_TABS, CAT_TABS, slug };
