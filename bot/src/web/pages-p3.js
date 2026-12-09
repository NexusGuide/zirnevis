/* Panel pages and JSON routes of phase 3 (mixed into Panel like pages-p1.js): plans (/admin/plans, with every quota and
   feature on/off + limit, the catalog models, special per-user prices), bank cards (/admin/cards), orders and receipts
   (/admin/orders, /admin/orders/<id>: approve / reject with a ready or own reason / reverse; the receipt photos are read
   from Telegram through /admin/orders/receipt/<id>), gift and discount codes (/admin/codes), the financial report in
   Jalali dates with CSV (/admin/finance, /admin/finance.csv), the bot's texts and buttons (/admin/texts), and on the
   user page the wallet (adjust with a mandatory reason), subscriptions (grant, revoke) and wallet history.
   Every change goes through Plans / Payments / Wallet / Texts, which write admin_audit. JSON routes under
   /api/admin/* (session + X-CSRF) do the same work — the hooks a Telegram mini app can use in phase 5. */
"use strict";
const crypto = require("node:crypto");
const V = require("./views");
const J = require("../jalali");
const { fromSession } = require("../audit");
const { QUOTAS, FEATURES, KIND_FA } = require("../plans");
const { METHODS, STATUS_FA, ROTATIONS, RISK_FA, fmtCard, maskCard } = require("../payments");
const { toman } = require("../wallet");
const TXR = require("../texts");
const { Redirect, UserError } = require("./pages-p1");

const { esc, fa, faNum, when, card, stat, btn, form, confirmBtn, field, toggle, grid, table, empty, alert, badge, hidden, icon, toolbar, kv, pager, meter } = V;

const SALES_TABS = [["/admin/orders", "رسیدها و سفارش‌ها", "inbox"], ["/admin/plans", "پلن‌ها", "layers"], ["/admin/cards", "کارت‌های بانکی", "card"], ["/admin/codes", "کدهای هدیه و تخفیف", "gift"], ["/admin/finance", "گزارش مالی", "chart"], ["/admin/settings/pay", "تنظیمات پرداخت", "sliders"]];
const ST_TONE = { open: "info", submitted: "warn", approved: "good", rejected: "bad", expired: "plain", cancelled: "plain", reversed: "bad" };
const LEVEL = { low: ["کم", "good"], medium: ["متوسط", "warn"], high: ["بالا", "bad"] };
const WTX_FA = { receipt: "پرداخت کارت به کارت", plan: "خرید پلن", hold: "کنار گذاشتن برای سفارش", release: "برگشت از سفارش", gift: "کد هدیه", admin: "تغییر دستی مدیر", reversal: "برگشت رسید", refund: "بازگشت وجه", referral: "پاداش دعوت" };
const ACTIONS_P3 = { "plan.add": "افزودن پلن", "plan.update": "ویرایش پلن", "plan.delete": "حذف پلن", "plan.move": "جابه‌جایی پلن", "plan.price_set": "قیمت ویژه", "plan.price_delete": "حذف قیمت ویژه",
  "card.add": "افزودن کارت", "card.update": "ویرایش کارت", "card.delete": "حذف کارت", "card.disable": "خاموش کردن کارت", "order.approve": "تأیید رسید", "order.reject": "رد رسید", "order.reverse": "برگشت رسید",
  "wallet.adjust": "تغییر کیف پول", "code.add": "افزودن کد", "code.update": "ویرایش کد", "code.delete": "حذف کد", "sub.grant": "دادن اشتراک", "sub.revoke": "لغو اشتراک" };

function who(c) { return fromSession(c.sess, c.ip); }
function toman$(n) { return faNum(n) + " تومان"; }
function stBadge(s) { return badge(false, STATUS_FA[s] || s, ST_TONE[s] || "plain"); }
function bodyOf(c) { return c.body && typeof c.body === "object" ? c.body : {}; }
function nonce() { return crypto.randomBytes(9).toString("base64url"); }
function userTag(s, id) { const u = s.user(id); return '<a href="/admin/users/' + id + '"><span class="cell-title">' + esc(u ? (u.first_name || (u.username ? "@" + u.username : String(id))) : String(id)) + '</span></a><span class="cell-sub ltr">' + id + "</span>"; }
const on = (v) => v === "on" || v === true || v === "1";

const methods = {
  routeP3(c) {
    const p = c.p, get = c.req.method === "GET";
    if (p === "/admin/plans" && get) return this.plansPage(c);
    if (p === "/admin/plans/save" && !get) return this.planSave(c);
    if (p === "/admin/plans/delete" && !get) return this.planDelete(c);
    if (p === "/admin/plans/move" && !get) return this.planMove(c);
    if (p === "/admin/plans/price" && !get) return this.planPrice(c);
    if (p === "/admin/cards" && get) return this.cardsPage(c);
    if (p === "/admin/cards/save" && !get) return this.cardSave(c);
    if (p === "/admin/cards/delete" && !get) return this.cardDelete(c);
    if (p === "/admin/orders" && get) return this.ordersPage(c);
    if (p === "/admin/orders/decide" && !get) return this.orderDecide(c);
    if (p === "/admin/orders/reverse" && !get) return this.orderReverse(c);
    let m = /^\/admin\/orders\/(\d{1,12})$/.exec(p);
    if (m && get) return this.orderPage(c, Number(m[1]));
    m = /^\/admin\/orders\/receipt\/(\d{1,12})$/.exec(p);
    if (m && get) return this.receiptImage(c, Number(m[1]));
    if (p === "/admin/codes" && get) return this.codesPage(c);
    if (p === "/admin/codes/save" && !get) return this.codeSave(c);
    if (p === "/admin/codes/delete" && !get) return this.codeDelete(c);
    if (p === "/admin/finance" && get) return this.financePage(c);
    if (p === "/admin/finance.csv" && get) return this.financeCsv(c);
    if (p === "/admin/texts") return get ? this.textsPage(c) : this.textsSave(c);
    if (p === "/admin/users/wallet" && !get) return this.userWallet(c);
    if (p === "/admin/users/grant" && !get) return this.userGrant(c);
    if (p === "/admin/users/revoke-sub" && !get) return this.userRevokeSub(c);
    return null;
  },
  get plans() { return this.app.settings.plans; },
  get wallet() { return this.app.settings.wallet; },
  get pay() { return this.app.payments; },

  /* ---------- plans ---------- */
  plansPage(c, error, vals) {
    const list = this.plans.list(), sp = c.url.searchParams, editId = sp.get("edit") || "", e0 = editId ? this.plans.get(editId) : null;
    const subs = (id) => this.s.get("SELECT COUNT(*) AS n FROM subscriptions WHERE plan_id=? AND status='active' AND ends_at>?", id, Math.floor(Date.now() / 1000)).n;
    let html = "";
    if (!this.pay.methods().some((m) => m.on && m.id !== "wallet")) html += alert("warn", "هیچ روش پرداختی روشن نیست؛ در «تنظیمات پرداخت» روشنش کنید.", { compact: true });
    html += card("پلن‌ها", table(["پلن", { t: "قیمت", cls: "num" }, { t: "Stars", cls: "num" }, "مدت", "سهمیه‌ها", "اشتراک فعال", "وضعیت", { t: "", cls: "act" }], list.map((p, i) => {
      const qs = Object.entries(QUOTAS).filter(([k]) => p.quotas[k].on).map(([k, d]) => d.t + ": " + (p.quotas[k].limit == null ? "∞" : faNum(p.quotas[k].limit)));
      return ['<span class="cell-title">' + (p.badge ? esc(p.badge) + " " : "") + esc(p.title) + '</span><span class="cell-sub ltr">' + esc(p.id) + "</span>", toman$(p.price), p.stars ? faNum(p.stars) + " ⭐" : "—", faNum(p.days) + " روز",
        '<span class="small">' + esc(qs.slice(0, 4).join(" · ") || "—") + (qs.length > 4 ? " …" : "") + "</span>", faNum(subs(p.id)), p.enabled ? badge(true, "روشن") : badge(false, "خاموش", "plain"),
        '<div class="btn-row">' + (i > 0 ? form("/admin/plans/move", c.sess, hidden({ id: p.id, dir: -1 }), "", { cls: "inline", foot: false }).replace("</form>", btn("", { kind: "ghost", size: "sm", icon: "up", title: "بالا" }) + "</form>") : "") +
        (i < list.length - 1 ? form("/admin/plans/move", c.sess, hidden({ id: p.id, dir: 1 }), "", { cls: "inline", foot: false }).replace("</form>", btn("", { kind: "ghost", size: "sm", icon: "down", title: "پایین" }) + "</form>") : "") +
        btn("ویرایش", { href: "/admin/plans?edit=" + encodeURIComponent(p.id) + "#plan-form", kind: "secondary", size: "sm", icon: "sliders" }) +
        confirmBtn({ icon: "trash", size: "sm", title: "پلن «" + p.title + "» حذف شود؟", text: "اشتراک‌هایی که قبلاً خریده شده‌اند می‌مانند. اگر فقط نمی‌خواهید فروخته شود، خاموشش کنید.", action: "/admin/plans/delete", sess: c.sess, hidden: { id: p.id }, confirm: "حذف پلن" }) + "</div>"];
    }), { empty: empty("layers", "هنوز پلنی تعریف نشده", "با فرم پایین اولین پلن را بسازید؛ همه‌چیز آن (قیمت، مدت، سهمیه‌ها و قابلیت‌ها) دست شماست.") }), { icon: "layers", flush: true });
    html += this.planForm(c, e0, vals);
    if (e0) {
      const sp2 = this.plans.specialPrices(e0.id);
      html += card("قیمت ویژهٔ کاربران برای «" + e0.title + "»", table(["کاربر", { t: "قیمت ویژه", cls: "num" }, "یادداشت", { t: "", cls: "act" }], sp2.map((x) => [userTag(this.s, x.user_id), toman$(x.price), esc(x.note || ""),
        form("/admin/plans/price", c.sess, hidden({ plan: e0.id, user: x.user_id, price: "" }), "حذف", { cls: "inline", size: "sm", kind: "ghost", icon: "trash", foot: false })]), { empty: '<p class="small muted card-body">قیمت ویژه‌ای تعریف نشده.</p>' }) +
        '<div class="card-body">' + form("/admin/plans/price", c.sess, hidden({ plan: e0.id }) + grid(field("user", "شناسهٔ عددی کاربر", { dir: "ltr", inputmode: "numeric", required: true }) +
          field("price", "قیمت ویژه", { dir: "ltr", inputmode: "numeric", suffix: "تومان", required: true }) + field("note", "یادداشت", { full: true })), "ذخیرهٔ قیمت ویژه", { icon: "check" }) + "</div>", { icon: "tag", flush: true });
    }
    return { title: "پلن‌های فروش", desc: "هر پلن را خودتان تعریف می‌کنید: قیمت (تومان)، مدت، سهمیه‌ها، قابلیت‌ها و مدل‌ها. کاربران از «💎 خرید پلن» در ربات می‌خرند.", tabs: SALES_TABS, body: html, error };
  },
  planForm(c, e, vals) {
    const v = vals || {}, isEdit = !!e, val = (k, d) => (v[k] != null ? v[k] : d);
    const q = (k) => (e ? e.quotas[k] : { on: false, limit: null }), f = (k) => (e ? e.features[k] : { on: k === "sub_translate" || k === "media_src" || k === "media_fa" || k === "glossary", list: [] });
    const qrows = Object.entries(QUOTAS).map(([k, d]) => {
      const qq = q(k), lim = val("q_" + k + "_limit", qq.limit == null ? "" : String(qq.limit)), isOn = v["q_" + k + "_on"] != null ? v["q_" + k + "_on"] === "on" : qq.on;
      return [toggle("q_" + k + "_on", d.t, isOn, (d.k === "each" || d.k === "concurrent" ? "خاموش: محدودیت جداگانه ندارد (حد کلی ربات)" : "خاموش: پلن این را پوشش نمی‌دهد") + (d.h ? " — " + d.h : "") + (d.live ? "" : " (برای فازهای بعد)")),
        '<span class="small muted">' + esc(KIND_FA[d.k]) + "</span>",
        '<div class="input-wrap has-suffix"><input class="input" name="q_' + k + '_limit" value="' + esc(lim) + '" dir="ltr" inputmode="numeric" placeholder="∞ نامحدود" aria-label="سقف ' + esc(d.t) + '"><span class="suffix">' + esc(d.u) + "</span></div>"];
    });
    const frows = Object.entries(FEATURES).map(([k, d]) => {
      const ff = f(k), isOn = v["f_" + k + "_on"] != null ? v["f_" + k + "_on"] === "on" : ff.on;
      return [toggle("f_" + k + "_on", d.t + (d.live ? "" : " (برای فازهای بعد)"), isOn, d.h || ""), d.type === "list" ? '<input class="input" name="f_' + k + '_list" value="' + esc(val("f_" + k + "_list", (ff.list || []).join(", "))) + '" dir="ltr" placeholder="خالی = همه" aria-label="' + esc(d.t) + '">' : ""];
    });
    const models = this.catalog.list().filter((m) => m.role === "translate" || m.role === "stt");
    const chosen = e ? e.models : [];
    const mfield = models.length ? '<div class="field full"><span class="label">مدل‌های مجاز با این پلن (هیچ‌کدام = همهٔ مدل‌هایی که کاربر می‌بیند)</span>' + models.map((m) => toggle("m_" + m.id, m.title + " (" + m.id + " · " + m.role + ")", v["m_" + m.id] != null ? v["m_" + m.id] === "on" : chosen.includes(m.id), m.visibility === "plans" ? "فقط مشترکان پلن‌های: " + (m.plans.join("، ") || "—") : "")).join("") +
      '<p class="help">برای مدلی که فقط مشترکان ببینند، در <a href="/admin/catalog">کاتالوگ</a> دسترسی را «مشترکان پلن‌های مشخص» بگذارید و شناسهٔ این پلن را بنویسید.</p></div>' : "";
    return '<form method="post" action="/admin/plans/save" id="plan-form">' + V.csrf(c.sess) + hidden({ create: isEdit ? "0" : "1" }) +
      card(isEdit ? "ویرایش پلن «" + e.title + "»" : "پلن تازه", grid(
        field("id", "شناسه (انگلیسی، یکتا)", { dir: "ltr", value: val("id", e ? e.id : ""), required: true, attrs: isEdit ? " readonly" : "", help: isEdit ? "شناسه عوض نمی‌شود." : "مثلاً basic یا pro-30" }) +
        field("title", "نام پلن", { value: val("title", e ? e.title : ""), required: true }) +
        field("price", "قیمت", { dir: "ltr", inputmode: "numeric", suffix: "تومان", value: val("price", e ? e.price : ""), required: true, help: "عدد صحیح تومان" }) +
        field("days", "مدت", { dir: "ltr", inputmode: "numeric", suffix: "روز", value: val("days", e ? e.days : 30), required: true }) +
        field("stars", "قیمت با Telegram Stars (اختیاری)", { dir: "ltr", inputmode: "numeric", suffix: "Stars", value: val("stars", e ? e.stars : 0), help: "۰ = با Stars فروخته نشود" }) +
        field("badge", "برچسب کوتاه (اختیاری)", { value: val("badge", e ? e.badge : ""), placeholder: "🔥 پرفروش" }) +
        field("description", "توضیح برای کاربر", { type: "textarea", full: true, rows: 3, value: val("description", e ? e.description : "") }) +
        toggle("enabled", "روشن (در ربات فروخته شود)", v.enabled != null ? v.enabled === "on" : e ? e.enabled : true)) +
        '<h3 class="mt-4">سهمیه‌ها و محدودیت‌ها</h3><p class="help">هر مورد را روشن کنید و سقفش را بنویسید؛ خالی = نامحدود.</p>' + table(["مورد", "نوع", "سقف"], qrows, { cards: true }) +
        '<h3 class="mt-4">قابلیت‌ها</h3>' + table(["قابلیت", "فهرست"], frows, { cards: true }) + '<div class="mt-4">' + mfield + "</div>" +
        '<h3 class="mt-4" id="plan-conf">مدل‌ها و کیفیت</h3><p class="help">برای هر نقش، مدلی که این پلن به کار می‌برد و برای هر تنظیم کیفیت، مقدار این پلن؛ خالی = پیش‌فرض کلی. تنظیم ویژهٔ یک کاربر (صفحهٔ کاربر) بر این مقدم است. مدل ترجمه پیش‌فرض کارت کاربر است و باید یکی از «مدل‌های مجاز» بالا باشد (اگر فهرستی انتخاب شده).</p>' + this.confFields(e ? e.config : null, vals, "plan"),
      { icon: isEdit ? "sliders" : "plus", foot: '<div class="btn-row">' + btn(isEdit ? "ذخیرهٔ پلن" : "ساخت پلن", { icon: "check" }) + (isEdit ? btn("انصراف", { href: "/admin/plans", kind: "ghost" }) : "") + "</div>" }) + "</form>";
  },
  planFromForm(f) {
    const quotas = {}, features = {}, models = [];
    for (const k of Object.keys(QUOTAS)) quotas[k] = { on: on(f["q_" + k + "_on"]), limit: String(f["q_" + k + "_limit"] || "").trim() };
    for (const k of Object.keys(FEATURES)) features[k] = { on: on(f["f_" + k + "_on"]), list: f["f_" + k + "_list"] || "" };
    for (const k of Object.keys(f)) if (k.startsWith("m_") && on(f[k])) models.push(k.slice(2));
    return { id: f.id, title: f.title, description: f.description, price: f.price, stars: f.stars, days: f.days, badge: f.badge, enabled: on(f.enabled), quotas, features, models, config: this.confFromForm(f) };
  },
  planSave(c) {
    const f = c.form;
    try { const p = this.plans.save(this.planFromForm(f), who(c), f.create === "1"); return new Redirect("/admin/plans?m=saved&edit=" + encodeURIComponent(p.id)); }
    catch (e) { if (!e.user) throw e; return Object.assign(this.plansPage(Object.assign({}, c, { url: new URL("http://x/admin/plans" + (f.create === "1" ? "" : "?edit=" + encodeURIComponent(f.id || ""))) }), e.message, f), { status: 400 }); }
  },
  planDelete(c) { try { this.plans.delete(String(c.form.id || ""), who(c)); } catch (e) { if (!e.user) throw e; return Object.assign(this.plansPage(c, e.message), { status: 400 }); } return new Redirect("/admin/plans?m=deleted"); },
  planMove(c) { try { this.plans.move(String(c.form.id || ""), Number(c.form.dir) < 0 ? -1 : 1, who(c)); } catch (e) { if (!e.user) throw e; } return new Redirect("/admin/plans"); },
  planPrice(c) {
    const f = c.form;
    try { this.plans.setSpecialPrice(String(f.plan || ""), String(f.user || "").trim().replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)), f.price, who(c), f.note); }
    catch (e) { if (!e.user) throw e; return Object.assign(this.plansPage(Object.assign({}, c, { url: new URL("http://x/admin/plans?edit=" + encodeURIComponent(f.plan || "")) }), e.message), { status: 400 }); }
    return new Redirect("/admin/plans?m=saved&edit=" + encodeURIComponent(f.plan || ""));
  },

  /* ---------- bank cards ---------- */
  cardsPage(c, error, vals) {
    const cards = this.pay.cards(), v = vals || {}, rot = this.app.settings.get("card_rotation");
    let html = '<div class="stats">' + stat({ label: "کارت روشن", value: faNum(cards.filter((x) => x.enabled).length), icon: "card", tone: "good", sub: "از " + faNum(cards.length) }) +
      stat({ label: "الان آمادهٔ دریافت", value: faNum(cards.filter((x) => x.enabled && x.open && (!x.daily_cap || x.usedToday < x.daily_cap)).length), icon: "clock", tone: "info", sub: "در ساعت کاری و زیر سقف" }) +
      stat({ label: "دریافتی امروز", value: faNum(cards.reduce((a, x) => a + x.usedToday, 0)), unit: "تومان", icon: "coins", tone: "warn" }) +
      stat({ label: "روش چرخش", value: '<span class="small">' + esc(ROTATIONS[rot] || rot) + "</span>", icon: "restore", href: "/admin/settings/pay#sec-cards" }) + "</div>";
    if (!cards.some((x) => x.enabled)) html += alert("warn", "هیچ کارت روشنی نیست؛ پرداخت کارت به کارت تا افزودن کارت کار نمی‌کند.", { compact: true });
    const cardForm = (x) => grid(
      field("number", "شمارهٔ کارت (۱۶ رقم)", { dir: "ltr", inputmode: "numeric", value: x ? x.number : v.number || "", required: true }) +
      field("holder", "نام صاحب کارت", { value: x ? x.holder : v.holder || "", required: true }) +
      field("bank", "بانک", { value: x ? x.bank : v.bank || "" }) +
      field("iban", "شماره شبا (اختیاری)", { dir: "ltr", value: x ? x.iban : v.iban || "", placeholder: "IR…" }) +
      field("dailyCap", "سقف دریافت روزانه", { dir: "ltr", inputmode: "numeric", suffix: "تومان", value: x ? x.daily_cap : v.dailyCap || "0", help: "۰ = بی‌سقف" }) +
      field("weight", "وزن (برای چرخش وزنی)", { dir: "ltr", inputmode: "numeric", value: x ? x.weight : v.weight || "1" }) +
      field("activeFrom", "ساعت شروع دریافت", { dir: "ltr", value: x ? x.active_from : v.activeFrom || "", placeholder: "08:00", help: "خالی = همیشه (به وقت پنل)" }) +
      field("activeTo", "ساعت پایان دریافت", { dir: "ltr", value: x ? x.active_to : v.activeTo || "", placeholder: "23:00", help: "پایان کمتر از شروع = تا صبح فردا" }) +
      field("notes", "یادداشت (فقط برای مدیر)", { type: "textarea", full: true, rows: 2, value: x ? x.notes : v.notes || "" }) +
      toggle("enabled", "روشن", x ? !!x.enabled : v.enabled != null ? v.enabled === "on" : true));
    html += card("کارت‌ها", table(["کارت", "صاحب و بانک", "امروز", "ساعت دریافت", "وزن", "وضعیت", { t: "", cls: "act" }], cards.map((x) => [
      '<span class="mono ltr">' + esc(fmtCard(x.number)) + "</span>" + (x.iban ? '<span class="cell-sub ltr">' + esc(x.iban) + "</span>" : ""), esc(x.holder) + '<span class="cell-sub">' + esc(x.bank || "") + "</span>",
      toman$(x.usedToday) + (x.daily_cap ? '<span class="cell-sub">از ' + toman$(x.daily_cap) + "</span>" + meter(x.usedToday, x.daily_cap) : '<span class="cell-sub">بی‌سقف</span>'),
      x.active_from && x.active_to ? '<span class="ltr">' + esc(x.active_from) + "–" + esc(x.active_to) + "</span>" + (x.open ? "" : " " + badge(false, "خارج از ساعت", "warn")) : "همیشه", faNum(x.weight),
      x.enabled ? badge(true, "روشن") : badge(false, "خاموش", "plain"),
      '<div class="btn-row">' + dialogForm("ویرایش", "ویرایش کارت " + maskCard(x.number), form("/admin/cards/save", c.sess, hidden({ id: x.id }) + cardForm(x), "ذخیره", { icon: "check" })) +
      confirmBtn({ icon: "trash", size: "sm", title: "کارت " + maskCard(x.number) + " حذف شود؟", text: "کارتی که سفارش داشته حذف نمی‌شود، خاموش می‌شود (برای گزارش‌ها).", action: "/admin/cards/delete", sess: c.sess, hidden: { id: x.id }, confirm: "حذف" }) + "</div>"]),
    { empty: empty("card", "هنوز کارتی اضافه نشده", "کارت‌هایی که کاربران به آن‌ها کارت به کارت می‌کنند.") }), { icon: "card", flush: true, desc: "برای هر سفارش یک کارت روشن، در ساعت دریافتش و زیر سقف روزانه‌اش، به روش چرخش انتخاب می‌شود." });
    html += card("افزودن کارت", form("/admin/cards/save", c.sess, cardForm(null), "افزودن کارت", { icon: "plus" }), { icon: "plus" });
    return { title: "کارت‌های بانکی", desc: "کارت‌های مقصد کارت به کارت، سقف روزانه، ساعت دریافت و چرخش بینشان.", tabs: SALES_TABS, body: html, error };
  },
  cardSave(c) {
    const f = c.form;
    try { this.pay.saveCard({ id: f.id ? Number(f.id) : null, number: f.number, holder: f.holder, bank: f.bank, iban: f.iban, dailyCap: f.dailyCap, weight: f.weight, activeFrom: f.activeFrom, activeTo: f.activeTo, notes: f.notes, enabled: on(f.enabled) }, who(c)); }
    catch (e) { if (!e.user) throw e; return Object.assign(this.cardsPage(c, e.message, f.id ? null : f), { status: 400 }); }
    return new Redirect("/admin/cards?m=saved");
  },
  cardDelete(c) { try { this.pay.deleteCard(Number(c.form.id), who(c)); } catch (e) { if (!e.user) throw e; return Object.assign(this.cardsPage(c, e.message), { status: 400 }); } return new Redirect("/admin/cards?m=deleted"); },

  /* ---------- orders ---------- */
  ordersPage(c) {
    this.pay.sweep();
    const sp = c.url.searchParams, st = sp.has("status") ? sp.get("status") : "submitted", q = String(sp.get("q") || "").trim(), page = Math.max(1, Number(sp.get("page")) || 1), PER = 25;
    const where = [], args = [];
    if (STATUS_FA[st]) { where.push("o.status=?"); args.push(st); }
    if (q) {
      const qq = q.replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
      if (/^[PS]\w+$/i.test(qq)) { where.push("o.code=?"); args.push(qq.toUpperCase()); }
      else { const u = this.app.admin.findUser(qq); where.push("o.user_id=?"); args.push(u ? u.id : -1); }
    }
    const W = where.length ? " WHERE " + where.join(" AND ") : "";
    const total = this.s.get("SELECT COUNT(*) AS n FROM orders o" + W, ...args).n;
    const rows = this.s.all("SELECT o.*, c.number AS card_number FROM orders o LEFT JOIN bank_cards c ON c.id=o.card_id" + W + " ORDER BY " + (st === "submitted" ? "o.submitted_at, o.id" : "o.id DESC") + " LIMIT ? OFFSET ?", ...args, PER, (page - 1) * PER);
    const d = J.parse(J.jday(Math.floor(Date.now() / 1000)));
    const today = this.s.get("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS a FROM orders WHERE method='card' AND status='approved' AND decided_at>=?", d.start);
    const pend = this.pay.pending(500), high = pend.filter((o) => this.pay.level(o.risk_score) === "high").length;
    let html = '<div class="stats">' + stat({ label: "در انتظار بررسی", value: faNum(pend.length), icon: "inbox", tone: pend.length ? "warn" : "", href: "/admin/orders?status=submitted" }) +
      stat({ label: "پرریسک در انتظار", value: faNum(high), icon: "warn", tone: high ? "bad" : "" }) +
      stat({ label: "تأییدشدهٔ امروز", value: faNum(today.a), unit: "تومان", icon: "coins", tone: "good", sub: faNum(today.n) + " سفارش" }) +
      stat({ label: "سفارش باز (منتظر پرداخت)", value: faNum(this.s.get("SELECT COUNT(*) AS n FROM orders WHERE status='open'").n), icon: "clock", tone: "info", href: "/admin/orders?status=open" }) + "</div>";
    const link = (o) => { const u = new URLSearchParams(); const s1 = o.status != null ? o.status : st; u.set("status", s1); if (q && o.q !== "") u.set("q", q); if (o.page > 1) u.set("page", o.page); return "/admin/orders?" + u.toString(); };
    const cnt = (s1) => this.s.get("SELECT COUNT(*) AS n FROM orders" + (s1 ? " WHERE status=?" : ""), ...(s1 ? [s1] : [])).n;
    html += card("", toolbar({ action: "/admin/orders", q, placeholder: "کد سفارش، شناسه یا ‎@username‎", keep: { status: st }, chips: [["submitted", "در انتظار بررسی"], ["open", "منتظر پرداخت"], ["approved", "تأییدشده"], ["rejected", "ردشده"], ["reversed", "برگشتی"], ["expired", "منقضی"], ["", "همه"]].map(([k, t]) => [link({ status: k, page: 1 }), t, k === st, cnt(k)]) }) +
      table(["سفارش", "کاربر", "پلن", { t: "مبلغ", cls: "num" }, "روش / کارت", "ریسک", "وضعیت", "زمان", { t: "", cls: "act" }], rows.map((o) => {
        const lv = LEVEL[this.pay.level(o.risk_score)];
        return ['<a href="/admin/orders/' + o.id + '"><span class="cell-title mono">' + esc(o.code) + "</span></a>", userTag(this.s, o.user_id), esc(o.title || o.plan_id),
          o.amount ? toman$(o.amount) : o.wallet_used ? toman$(o.wallet_used) + '<span class="cell-sub">کیف پول</span>' : "—",
          esc(METHODS[o.method] ? METHODS[o.method].title : o.method) + (o.card_number ? '<span class="cell-sub ltr">' + esc(maskCard(o.card_number)) + "</span>" : ""),
          o.status === "submitted" || o.risk_score ? badge(false, lv[0] + " (" + faNum(o.risk_score) + ")", lv[1]) : "—", stBadge(o.status), when(o.submitted_at || o.created_at),
          btn(o.status === "submitted" ? "بررسی" : "جزئیات", { href: "/admin/orders/" + o.id, kind: o.status === "submitted" ? "primary" : "secondary", size: "sm" })];
      }), { empty: empty("inbox", st === "submitted" ? "رسیدی در انتظار بررسی نیست" : "سفارشی با این مشخصات نیست", "") }) + pager(page, PER, total, (n) => link({ page: n })), { flush: true });
    return { title: "رسیدها و سفارش‌ها", desc: "تأیید فقط دستی است؛ اولین تصمیم (در ربات یا همین‌جا) ثبت می‌شود و پیام بقیهٔ ادمین‌ها به‌روز می‌شود.", tabs: SALES_TABS, body: html };
  },
  orderPage(c, id, error) {
    const o = this.pay.order(id);
    if (!o) return null;
    const recs = this.pay.receipts(o.id), risk = JSON.parse(o.risk || "[]"), live = o.status === "submitted" ? this.pay.risk(o) : null;
    const labels = live ? live.labels : risk, score = live ? live.score : o.risk_score, lv = LEVEL[this.pay.level(score)];
    const cardRow = o.card_id ? this.pay.cardRow(o.card_id) : null;
    let html = '<div class="stats">' + stat({ label: "مبلغ کارت به کارت", value: faNum(o.amount), unit: "تومان", icon: "coins", tone: "warn" }) + stat({ label: "وضعیت", value: '<span class="small">' + esc(STATUS_FA[o.status] || o.status) + "</span>", icon: "inbox", tone: ST_TONE[o.status] === "bad" ? "bad" : ST_TONE[o.status] === "good" ? "good" : "info" }) +
      stat({ label: "ریسک", value: faNum(score), icon: "warn", tone: lv[1], sub: lv[0] }) + stat({ label: "کیف پول کاربر", value: faNum(this.wallet.balance(o.user_id)), unit: "تومان", icon: "coins", href: "/admin/users/" + o.user_id }) + "</div>";
    html += '<div class="grid g2">' + card("سفارش " + o.code, kv([["کاربر", userTag(this.s, o.user_id)], ["پلن", esc(o.title || o.plan_id)], ["روش", esc(METHODS[o.method] ? METHODS[o.method].title : o.method)],
      ["قیمت", toman$(o.price)], o.discount ? ["تخفیف", toman$(o.discount) + " (" + esc(o.discount_code) + ")"] : null, o.wallet_used ? ["از کیف پول", toman$(o.wallet_used)] : null, ["مبلغ کارت", toman$(o.amount)], ["برداشت از کیف پول برای پلن", toman$(o.charge)],
      cardRow ? ["کارت مقصد", '<span class="mono ltr">' + esc(fmtCard(cardRow.number)) + "</span> · " + esc(cardRow.holder) + " " + esc(cardRow.bank || "")] : null,
      ["ثبت", esc(fa(J.jdatetime(o.created_at)))], o.submitted_at ? ["ارسال رسید", esc(fa(J.jdatetime(o.submitted_at)))] : null, o.expires_at && o.status === "open" ? ["مهلت پرداخت", esc(fa(J.jdatetime(o.expires_at)))] : null,
      o.decided_at ? ["تصمیم", esc(fa(J.jdatetime(o.decided_at))) + " · " + esc(o.decided_by || "") + (o.decided_admin ? ' <a class="ltr" href="/admin/admins/' + Number(o.decided_admin) + '">#' + Number(o.decided_admin) + "</a>" : "") + (o.reason ? "<br>" + esc(o.reason) : "")] : null,
      o.reversed_at ? ["برگشت", esc(fa(J.jdatetime(o.reversed_at))) + " · " + esc(o.reversed_by || "") + "<br>" + esc(o.reverse_reason || "")] : null]), { icon: "inbox" }) +
      card("برچسب‌های ریسک", labels.length ? '<ul class="list">' + labels.map((l) => "<li>" + badge(false, "+" + faNum(l.w), l.w >= 50 ? "bad" : "warn") + " " + esc(l.fa || RISK_FA[l.id] || l.id) + (l.order ? ' — <a href="/admin/orders/' + Number(l.order) + '">سفارش دیگر</a>' : "") + "</li>").join("") + "</ul>" : '<p class="small muted">برچسبی نیست.</p>',
        { icon: "shield", desc: "وزن‌ها و آستانه‌ها در «تنظیمات پرداخت». تأیید همیشه دستی است." }) + "</div>";
    html += card("رسیدها", recs.length ? '<div class="receipts">' + recs.map((r) => r.kind === "photo" ? '<figure class="receipt"><a href="/admin/orders/receipt/' + r.id + '" target="_blank" rel="noopener"><img src="/admin/orders/receipt/' + r.id + '" alt="رسید" loading="lazy"></a><figcaption>' + when(r.created_at) + (JSON.parse(r.dup || "[]").length ? " " + badge(false, "تکراری", "bad") : "") + "</figcaption></figure>"
      : '<div class="receipt-text"><pre class="code">' + esc(r.text) + '</pre><p class="small">' + (r.tracking ? "شمارهٔ پیگیری: <span class=\"mono\">" + esc(r.tracking) + "</span> · " : "") + (r.amount_seen > 0 ? "مبلغ پیامک با سفارش می‌خواند ✓" : r.amount_seen === -1 ? "⚠️ مبلغ پیامک با سفارش نمی‌خواند" : "مبلغی در پیامک پیدا نشد") + (JSON.parse(r.dup || "[]").length ? " " + badge(false, "تکراری", "bad") : "") + "</p></div>").join("") + "</div>" : '<p class="small muted">رسیدی فرستاده نشده.</p>', { icon: "file" });
    if (o.status === "submitted") {
      const rs = this.pay.reasons();
      html += '<div class="grid g2">' + card("تأیید", '<p class="small">با تأیید، ' + toman$(o.amount) + " به کیف پول کاربر می‌رود، هزینهٔ پلن از آن برداشته می‌شود و پلن «" + esc(o.title) + "» فعال می‌شود.</p>" +
        confirmBtn({ label: "تأیید و فعال‌سازی پلن", icon: "check", kind: "primary", tone: "brand", title: "رسید سفارش " + o.code + " تأیید شود؟", text: "مطمئن شوید " + toman$(o.amount) + " به کارت رسیده است.", action: "/admin/orders/decide", sess: c.sess, hidden: { id: o.id, decision: "approve" }, confirm: "تأیید" }), { icon: "ok" }) +
        card("رد", form("/admin/orders/decide", c.sess, hidden({ id: o.id, decision: "reject" }) + field("reason", "دلیل آماده", { type: "select", full: true, options: [["", "— انتخاب کنید —"]].concat(rs.map((r) => [r, r])) }) +
          field("reason_custom", "یا دلیل دیگر (برای کاربر فرستاده می‌شود)", { type: "textarea", full: true, rows: 2 }), "رد رسید", { kind: "danger", icon: "ban" }), { icon: "ban", desc: 'دلیل‌های آماده در <a href="/admin/settings/pay#sec-review">تنظیمات پرداخت</a>.' }) + "</div>";
    }
    if (o.status === "approved" && o.method === "card") {
      html += card("برگشت رسیدِ اشتباه تأییدشده", form("/admin/orders/reverse", c.sess, hidden({ id: o.id }) + field("reason", "دلیل (اجباری)", { type: "textarea", full: true, rows: 2, required: true }), "برگشت رسید", { kind: "danger", icon: "restore" }),
        { icon: "restore", desc: "مبلغ " + toman$(o.amount) + " از کیف پول کاربر برداشته می‌شود" + (this.app.settings.get("reverse_revoke_plan") !== false ? " و پلن این سفارش لغو و هزینه‌اش برگردانده می‌شود" : "") + (this.app.settings.get("wallet_negative_reversal") !== false ? " (کیف پول ممکن است منفی شود)." : ".") });
    }
    const wtx = this.s.all("SELECT * FROM wallet_tx WHERE ref=? ORDER BY id", "order:" + o.id);
    if (wtx.length) html += card("گردش کیف پول این سفارش", table(["زمان", { t: "تغییر", cls: "num" }, { t: "موجودی", cls: "num" }, "نوع", "انجام‌دهنده"], wtx.map((w) => [when(w.created_at), '<span class="ltr strong ' + (w.delta < 0 ? "bad-t" : "good-t") + '">' + (w.delta > 0 ? "+" : "") + faNum(w.delta) + "</span>", faNum(w.balance), esc(WTX_FA[w.kind] || w.kind), '<span class="mono small">' + esc(w.actor || "") + "</span>"])), { icon: "coins", flush: true });
    return { title: "سفارش " + o.code, desc: '<a href="/admin/orders">' + icon("right", "ic-sm") + " همهٔ سفارش‌ها</a>", body: html, error };
  },
  orderDecide(c) {
    const f = c.form, id = Number(f.id), approve = f.decision === "approve";
    let r;
    try { r = this.pay.decide(id, { approve, reason: String(f.reason_custom || "").trim() || String(f.reason || ""), who: who(c) }); }
    catch (e) { if (!e.user) throw e; return Object.assign(this.orderPage(c, id, e.message) || {}, { status: 400 }); }
    if (!r.won) return Object.assign(this.orderPage(c, id, "این رسید را " + (r.order.decided_by || "ادمین دیگری") + " زودتر بررسی کرد (" + (STATUS_FA[r.order.status] || r.order.status) + ")."), { status: 409 });
    return new Redirect("/admin/orders/" + id + "?m=saved");
  },
  orderReverse(c) {
    const id = Number(c.form.id);
    try { this.pay.reverse(id, who(c), c.form.reason); } catch (e) { if (!e.user) throw e; return Object.assign(this.orderPage(c, id, e.message) || {}, { status: 400 }); }
    return new Redirect("/admin/orders/" + id + "?m=saved");
  },
  async receiptImage(c, id) {
    const r = this.s.get("SELECT * FROM receipts WHERE id=? AND kind='photo'", id);
    if (!r) return null;
    let buf;
    try { buf = await this.app.tg.download(r.file_id, 10 * 1048576); } catch { return null; }
    const png = buf[0] === 0x89 && buf[1] === 0x50;
    c.res.writeHead(200, { "Content-Type": png ? "image/png" : "image/jpeg", "Content-Length": buf.length, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" });
    c.res.end(buf);
    return undefined;
  },

  /* ---------- codes ---------- */
  codesPage(c, error, vals) {
    const v = vals || {}, editCode = c.url.searchParams.get("edit") || "", e = editCode ? this.wallet.codeView(this.wallet.codeRow(editCode)) : null, list = this.wallet.codes();
    const plans = this.plans.list();
    let html = "";
    if (this.app.settings.get("gift_enabled") === false || this.app.settings.get("discount_enabled") === false) html += alert("info", "کد " + [this.app.settings.get("gift_enabled") === false ? "هدیه" : "", this.app.settings.get("discount_enabled") === false ? "تخفیف" : ""].filter(Boolean).join(" و ") + ' خاموش است (<a href="/admin/settings/pay#sec-wallet">تنظیمات</a>).', { compact: true, raw: true });
    html += card("کدها", table(["کد", "نوع", "مقدار", "پلن‌ها", "استفاده", "انقضا", "وضعیت", { t: "", cls: "act" }], list.map((x) => ['<span class="mono strong">' + esc(x.code) + "</span>" + (x.note ? '<span class="cell-sub">' + esc(x.note) + "</span>" : ""),
      x.kind === "gift" ? badge(true, "هدیه", "brand") : badge(true, "تخفیف", "info"), x.kind === "gift" ? toman$(x.amount) : x.percent ? faNum(x.percent) + "٪" + (x.maxOff ? " (تا " + toman$(x.maxOff) + ")" : "") : toman$(x.amount),
      x.plans.length ? '<span class="mono small">' + esc(x.plans.join(", ")) + "</span>" : "همه", faNum(x.uses) + (x.maxUses ? " از " + faNum(x.maxUses) : ""), x.expiresAt ? esc(fa(J.jday(x.expiresAt))) : "—",
      x.enabled ? badge(true, "روشن") : badge(false, "خاموش", "plain"),
      '<div class="btn-row">' + btn("ویرایش", { href: "/admin/codes?edit=" + encodeURIComponent(x.code) + "#code-form", kind: "secondary", size: "sm" }) + confirmBtn({ icon: "trash", size: "sm", title: "کد «" + x.code + "» حذف شود؟", action: "/admin/codes/delete", sess: c.sess, hidden: { code: x.code }, confirm: "حذف" }) + "</div>"]),
    { empty: empty("gift", "هنوز کدی نساخته‌اید", "کد هدیه مبلغی به کیف پول می‌دهد؛ کد تخفیف از قیمت پلن کم می‌کند.") }), { icon: "gift", flush: true });
    const val = (k, d) => (v[k] != null ? v[k] : d);
    html += '<form method="post" action="/admin/codes/save" id="code-form">' + V.csrf(c.sess) + hidden({ create: e ? "0" : "1" }) + card(e ? "ویرایش کد «" + e.code + "»" : "کد تازه", grid(
      field("code", "کد", { dir: "ltr", value: val("code", e ? e.code : ""), required: true, attrs: e ? " readonly" : "", help: "۳ تا ۳۲ حرف انگلیسی، عدد، - یا _؛ بزرگی و کوچکی حروف مهم نیست." }) +
      field("kind", "نوع", { type: "segmented", value: val("kind", e ? e.kind : "discount"), options: [["discount", "تخفیف پلن"], ["gift", "هدیه به کیف پول"]] }) +
      field("amount", "مبلغ (هدیه، یا تخفیف ثابت)", { dir: "ltr", inputmode: "numeric", suffix: "تومان", value: val("amount", e ? e.amount || "" : "") }) +
      field("percent", "درصد تخفیف", { dir: "ltr", inputmode: "numeric", suffix: "٪", value: val("percent", e ? e.percent || "" : ""), help: "یا درصد یا مبلغ ثابت" }) +
      field("maxOff", "سقف تخفیف درصدی", { dir: "ltr", inputmode: "numeric", suffix: "تومان", value: val("maxOff", e ? e.maxOff || "" : ""), help: "خالی = بی‌سقف" }) +
      field("minPrice", "کمترین قیمت پلن", { dir: "ltr", inputmode: "numeric", suffix: "تومان", value: val("minPrice", e ? e.minPrice || "" : "") }) +
      field("maxUses", "سقف کل استفاده", { dir: "ltr", inputmode: "numeric", value: val("maxUses", e ? e.maxUses || "" : ""), help: "خالی یا ۰ = بی‌سقف" }) +
      field("perUser", "استفادهٔ هر کاربر (تخفیف)", { dir: "ltr", inputmode: "numeric", value: val("perUser", e ? e.perUser : 1), help: "کد هدیه برای هر کاربر یک بار است." }) +
      field("expires", "تاریخ انقضا (شمسی)", { dir: "ltr", value: val("expires", e && e.expiresAt ? J.jday(e.expiresAt) : ""), placeholder: "1405/12/29", help: "خالی = بدون انقضا؛ تا پایان همان روز" }) +
      field("plans", "فقط برای این پلن‌ها", { dir: "ltr", value: val("plans", e ? e.plans.join(", ") : ""), help: "شناسهٔ پلن‌ها با ویرگول؛ خالی = همه. پلن‌ها: " + (plans.map((p) => p.id).join("، ") || "—") }) +
      field("note", "یادداشت", { full: true, value: val("note", e ? e.note : "") }) + toggle("enabled", "روشن", v.enabled != null ? v.enabled === "on" : e ? e.enabled : true)),
    { icon: "plus", foot: '<div class="btn-row">' + btn(e ? "ذخیره" : "ساخت کد", { icon: "check" }) + (e ? btn("انصراف", { href: "/admin/codes", kind: "ghost" }) : "") + "</div>" }) + "</form>";
    return { title: "کدهای هدیه و تخفیف", desc: "کد هدیه به کیف پول تومانی کاربر اضافه می‌شود؛ کد تخفیف هنگام خرید پلن اعمال می‌شود.", tabs: SALES_TABS, body: html, error };
  },
  codeSave(c) {
    const f = c.form;
    try {
      let exp = 0;
      if (String(f.expires || "").trim()) { const d = J.parse(f.expires); if (!d) throw new UserError("تاریخ انقضا را شمسی بنویسید، مثلاً ۱۴۰۵/۱۲/۲۹."); exp = d.end - 1; }
      this.wallet.saveCode({ code: f.code, kind: f.kind, amount: f.amount, percent: f.percent, maxOff: f.maxOff, minPrice: f.minPrice, maxUses: f.maxUses, perUser: f.perUser, expiresAt: exp, plans: f.plans, note: f.note, enabled: on(f.enabled) }, who(c), f.create === "1");
    } catch (e) { if (!e.user) throw e; return Object.assign(this.codesPage(c, e.message, f), { status: 400 }); }
    return new Redirect("/admin/codes?m=saved");
  },
  codeDelete(c) { try { this.wallet.deleteCode(String(c.form.code || ""), who(c)); } catch (e) { if (!e.user) throw e; return Object.assign(this.codesPage(c, e.message), { status: 400 }); } return new Redirect("/admin/codes?m=deleted"); },

  /* ---------- financial report (Jalali) ---------- */
  financeRange(c) {
    const m = J.monthOf(Math.floor(Date.now() / 1000)), sp = c.url.searchParams;
    return { from: String(sp.get("from") || m.from).trim(), to: String(sp.get("to") || m.to).trim() };
  },
  financePage(c) {
    const R0 = this.financeRange(c);
    let R, error = "";
    try { R = this.pay.report(R0.from, R0.to); } catch (e) { if (!e.user) throw e; error = e.message; R = this.pay.report(J.monthOf(Math.floor(Date.now() / 1000)).from, J.monthOf(Math.floor(Date.now() / 1000)).to); }
    const T = R.totals, qs = "from=" + encodeURIComponent(R.from) + "&to=" + encodeURIComponent(R.to);
    let html = '<form method="get" action="/admin/finance" class="toolbar">' + '<div class="field"><label for="f_from">از تاریخ</label><input class="input" id="f_from" name="from" dir="ltr" value="' + esc(R0.from) + '" placeholder="1405/09/01"></div>' +
      '<div class="field"><label for="f_to">تا تاریخ</label><input class="input" id="f_to" name="to" dir="ltr" value="' + esc(R0.to) + '" placeholder="1405/09/30"></div>' + btn("نمایش", { kind: "secondary", icon: "search" }) +
      btn("CSV سفارش‌ها", { href: "/admin/finance.csv?" + qs + "&what=orders", kind: "ghost", icon: "download" }) + btn("CSV کیف پول", { href: "/admin/finance.csv?" + qs + "&what=wallet", kind: "ghost", icon: "download" }) + "</form>";
    html += '<div class="stats">' + stat({ label: "دریافتی کارت به کارت", value: faNum(T.amount || 0), unit: "تومان", icon: "coins", tone: "good", sub: faNum(T.approved || 0) + " سفارش تأییدشده" }) +
      stat({ label: "برگشتی", value: faNum(T.reversedAmount || 0), unit: "تومان", icon: "restore", tone: T.reversed ? "bad" : "", sub: faNum(T.reversed || 0) + " سفارش" }) +
      stat({ label: "خالص", value: faNum(T.net || 0), unit: "تومان", icon: "chart", tone: "info", sub: faNum(T.rejected || 0) + " رسید رد شد" }) +
      stat({ label: "هدیه / تغییر دستی", value: faNum(T.gifts || 0) + " / " + faNum(T.adjust || 0), unit: "تومان", icon: "gift", sub: "Stars: " + faNum(T.stars || 0) + " ⭐" }) + "</div>";
    html += card("فروش پلن‌ها", table(["پلن", "روش", { t: "تعداد", cls: "num" }, { t: "ارزش فروش", cls: "num" }, { t: "دریافتی کارت", cls: "num" }], R.plans.map((p) => [esc(p.title || p.plan_id), esc(METHODS[p.method] ? METHODS[p.method].title : p.method), faNum(p.n), toman$(p.value), toman$(p.amount)]), { empty: '<p class="small muted card-body">در این بازه فروشی نبوده.</p>' }), { icon: "layers", flush: true });
    html += card("روزبه‌روز (" + esc(fa(R.from)) + " تا " + esc(fa(R.to)) + ")", table(["روز", { t: "تأیید", cls: "num" }, { t: "دریافتی", cls: "num" }, { t: "رد", cls: "num" }, { t: "برگشت", cls: "num" }, { t: "خالص", cls: "num" }, { t: "خرید با کیف پول", cls: "num" }, { t: "هدیه", cls: "num" }, { t: "دستی", cls: "num" }, { t: "Stars", cls: "num" }],
      R.days.map((d) => [esc(fa(d.day)), faNum(d.approved), faNum(d.amount), faNum(d.rejected), d.reversed ? faNum(d.reversedAmount) + " (" + faNum(d.reversed) + ")" : "۰", faNum(d.net), faNum(d.walletSpent), faNum(d.gifts), faNum(d.adjust), faNum(d.stars)])), { icon: "chart", flush: true, desc: "روزها به تقویم شمسی و وقت پنل (" + esc(J.TZ) + "). مبلغ‌ها به تومان." });
    return { title: "گزارش مالی", desc: "دریافتی‌ها، برگشتی‌ها، هدیه‌ها و فروش پلن‌ها در بازهٔ دلخواه با خروجی CSV.", tabs: SALES_TABS, body: html, error };
  },
  financeCsv(c) {
    const R0 = this.financeRange(c), what = c.url.searchParams.get("what") === "wallet" ? "wallet" : "orders";
    let csv;
    try { csv = this.pay.csv(R0.from, R0.to, what); } catch (e) { if (!e.user) throw e; return Object.assign(this.financePage(c), { status: 400, error: e.message }); }
    const name = "zirnevis-" + what + "-" + R0.from.replace(/\//g, "") + "-" + R0.to.replace(/\//g, "") + ".csv";
    const b = Buffer.from(csv, "utf8");
    c.res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Length": b.length, "Content-Disposition": 'attachment; filename="' + name.replace(/[^\w.-]/g, "_") + '"', "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    c.res.end(b);
    return undefined;
  },

  /* ---------- texts and buttons ---------- */
  textsPage(c, error) {
    const all = this.app.texts.list(), groups = [...new Set(all.map((x) => x.group))], g = c.url.searchParams.get("g") || groups[0];
    let html = '<div class="toolbar"><div class="chips">' + groups.map((x) => { const one = all.find((t) => t.group === x); return '<a class="chip' + (x === g ? " on" : "") + '" href="/admin/texts?g=' + encodeURIComponent(x) + '">' + esc(one.groupTitle) + '<span class="n">' + faNum(all.filter((t) => t.group === x && t.custom).length) + "</span></a>"; }).join("") + "</div></div>";
    const items = all.filter((x) => x.group === g);
    const chip = (v, id, cls) => '<button type="button" class="chip' + (cls ? " " + cls : "") + '" data-tx-var="' + esc(v) + '" data-for="' + id + '" title="افزودن به متن">' + esc(v) + "</button>";
    html += '<form method="post" action="/admin/texts" data-tx-samples="' + esc(JSON.stringify(TXR.SAMPLES)) + '">' + V.csrf(c.sess) + hidden({ g }) + card(items.length ? items[0].groupTitle : "", items.map((x) => {
      const btnKey = x.button, id = "t_" + x.key.replace(/\W/g, "_"), html1 = /<\/?(b|i|code)>/.test(x.def) ? ' data-html="1"' : "";
      return '<div class="field full">' + '<label for="' + esc(id) + '">' + esc(x.label) + ' <span class="mono small muted">' + esc(x.key) + "</span>" + (x.custom ? " " + badge(false, "ویرایش‌شده", "info") : "") + "</label>" +
        (btnKey ? '<input class="input" id="' + esc(id) + '" name="t:' + esc(x.key) + '" value="' + esc(x.value) + '" placeholder="' + esc(x.def) + '" maxlength="64" data-preview="tx">'
          : '<textarea class="textarea" id="' + esc(id) + '" name="t:' + esc(x.key) + '" rows="' + Math.min(8, Math.max(2, x.def.split("\n").length + 1)) + '" dir="rtl" placeholder="' + esc(x.def) + '" data-preview="tx"' + html1 + ">" + esc(x.value) + "</textarea>") +
        '<div class="tx-vars">' + x.vars.map((v) => chip(v, id)).join("") + x.globals.map((v) => chip(v, id, "muted")).join("") + "</div>" +
        '<div class="tx-prev" data-tx-prev-for="' + esc(id) + '" aria-live="polite"></div>' +
        '<p class="help">خالی = متن پیش‌فرض (در جای‌نما دیده می‌شود).' + (x.vars.length ? " جای‌خالی‌های همین متن: <span class=\"mono ltr\">" + esc(x.vars.join(" ")) + "</span>." : "") + " کمرنگ‌ها در همهٔ متن‌ها کار می‌کنند (کاربری که ربات جوابش را می‌دهد). روی هر کدام بزنید تا به متن اضافه شود؛ پیش‌نمایش با مقدارهای نمونه است.</p></div>";
    }).join(""), { icon: "message", foot: btn("ذخیره", { icon: "check" }) }) + "</form>";
    return { title: "متن‌ها و دکمه‌های ربات", desc: "هر متن یا دکمه‌ای که کاربر در ربات می‌بیند؛ تغییر بلافاصله اعمال می‌شود و در «گزارش تغییرات» ثبت می‌شود.", body: html, error };
  },
  textsSave(c) {
    const f = c.form, vals = {};
    for (const [k, v] of Object.entries(f)) if (k.startsWith("t:")) vals[k.slice(2)] = v;
    try { this.app.texts.save(vals, who(c)); } catch (e) { if (!e.user) throw e; return Object.assign(this.textsPage(c, e.message), { status: 400 }); }
    return new Redirect("/admin/texts?m=saved&g=" + encodeURIComponent(String(f.g || "")));
  },

  /* ---------- the user page: wallet, subscriptions ---------- */
  userPayHtml(c, u) {
    const bal = this.wallet.balance(u.id), subs = this.plans.subs(u.id, 10), t = Math.floor(Date.now() / 1000), plans = this.plans.list();
    let html = '<div class="grid g2">' + card("کیف پول: " + toman$(bal), form("/admin/users/wallet", c.sess, hidden({ id: u.id, nonce: nonce() }) + grid(
      field("amount", "مبلغ (منفی = کم کردن)", { dir: "ltr", inputmode: "numeric", suffix: "تومان", required: true, placeholder: "50000" }) +
      field("reason", "دلیل (اجباری؛ در گزارش تغییرات ثبت می‌شود)", { full: true, required: true })), "اعمال", { icon: "check" }), { icon: "coins" }) +
      card("دادن اشتراک", plans.length ? form("/admin/users/grant", c.sess, hidden({ id: u.id, nonce: nonce() }) + grid(field("plan", "پلن", { type: "select", options: plans.map((p) => [p.id, p.title + " (" + p.days + " روز)"]) }) +
        field("days", "مدت (اختیاری)", { dir: "ltr", inputmode: "numeric", suffix: "روز", help: "خالی = مدت پلن" }) + field("note", "یادداشت / دلیل", { full: true })), "دادن اشتراک", { icon: "gift" }) : '<p class="small muted">اول در <a href="/admin/plans">پلن‌ها</a> پلنی بسازید.</p>', { icon: "gift" }) + "</div>";
    html += card("اشتراک‌ها", table(["پلن", "از", "تا", "منبع", "وضعیت", { t: "", cls: "act" }], subs.map((s) => [esc(s.title || s.planId) + (s.orderId ? '<span class="cell-sub"><a href="/admin/orders/' + s.orderId + '">سفارش</a></span>' : ""), esc(fa(J.jday(s.startsAt))), esc(fa(J.jday(s.endsAt))), esc({ order: "کارت به کارت", wallet: "کیف پول", stars: "Stars", admin: "مدیر" }[s.source] || s.source),
      s.status === "revoked" ? badge(false, "لغوشده", "bad") : s.endsAt <= t ? badge(false, "تمام‌شده", "plain") : s.startsAt > t ? badge(false, "در نوبت", "info") : badge(true, "فعال"),
      s.status === "active" && s.endsAt > t ? confirmBtn({ label: "لغو", icon: "ban", size: "sm", title: "اشتراک «" + s.title + "» لغو شود؟", text: "پولی برنمی‌گردد؛ اگر لازم است از کیف پول جبران کنید.", action: "/admin/users/revoke-sub", sess: c.sess, hidden: { id: u.id, sub: s.id }, confirm: "لغو اشتراک" }) : ""]),
    { empty: '<p class="small muted card-body">اشتراکی ندارد.</p>' }), { icon: "layers", flush: true });
    const sum = this.plans.summary(u.id);
    if (sum.length) html += card("سهمیهٔ باقی‌مانده", '<ul class="list">' + sum.map((x) => "<li><b>" + esc(x.sub.title) + "</b>: " + (x.quotas.map((q) => esc(q.title) + " " + (q.left == null ? "نامحدود" : faNum(q.left) + " از " + faNum(q.limit)) + (q.kind === "day" ? " (امروز)" : "")).join(" · ") || "—") + "</li>").join("") + "</ul>", { icon: "activity" });
    const w = this.wallet.history(u.id, 15);
    html += card("گردش کیف پول", table(["زمان", { t: "تغییر", cls: "num" }, { t: "موجودی", cls: "num" }, "نوع", "توضیح", "انجام‌دهنده"], w.map((x) => [when(x.created_at), '<span class="ltr strong ' + (x.delta < 0 ? "bad-t" : "good-t") + '">' + (x.delta > 0 ? "+" : "") + faNum(x.delta) + "</span>", faNum(x.balance), esc(WTX_FA[x.kind] || x.kind),
      esc(x.note || "") + (x.ref && /^order:\d+$/.test(x.ref) ? ' <a href="/admin/orders/' + x.ref.slice(6) + '">سفارش</a>' : ""), '<span class="mono small">' + esc(x.actor || "") + "</span>"]), { empty: '<p class="small muted card-body">گردشی نیست.</p>' }), { icon: "coins", flush: true });
    return html;
  },
  userWallet(c) {
    const f = c.form, id = Number(f.id);
    try { this.wallet.adjust(id, f.amount, f.reason, who(c), f.nonce); }
    catch (e) { if (!e.user) throw e; return Object.assign(this.userPage(c, id, e.message) || {}, { status: 400 }); }
    return new Redirect("/admin/users/" + id + "?m=saved");
  },
  userGrant(c) {
    const f = c.form, id = Number(f.id);
    try {
      if (!this.s.user(id)) throw new UserError("چنین کاربری نیست.");
      const days = String(f.days || "").trim() ? toman(f.days) : null;
      if (days != null && (!Number.isSafeInteger(days) || days < 1 || days > 3650)) throw new UserError("مدت بین ۱ و ۳۶۵۰ روز.");
      this.plans.grant(id, String(f.plan || ""), { idem: "admin:" + (f.nonce || Date.now()), source: "admin", who: who(c), note: String(f.note || "").slice(0, 200) || null, days });
    } catch (e) { if (!e.user) throw e; return Object.assign(this.userPage(c, id, e.message) || {}, { status: 400 }); }
    return new Redirect("/admin/users/" + id + "?m=saved");
  },
  userRevokeSub(c) {
    const id = Number(c.form.id), sid = Number(c.form.sub);
    try { const s0 = this.s.get("SELECT user_id FROM subscriptions WHERE id=?", sid); if (!s0 || s0.user_id !== id) throw new UserError("چنین اشتراکی نیست."); this.plans.revoke(sid, who(c), "لغو از پنل"); }
    catch (e) { if (!e.user) throw e; return Object.assign(this.userPage(c, id, e.message) || {}, { status: 400 }); }
    return new Redirect("/admin/users/" + id + "?m=saved");
  },

  /* ---------- JSON ---------- */
  apiOrder(o) {
    if (!o) return null;
    return Object.assign({}, o, { risk: JSON.parse(o.risk || "[]"), level: this.pay.level(o.risk_score), receipts: this.pay.receipts(o.id).map((r) => ({ id: r.id, kind: r.kind, text: r.text, tracking: r.tracking, amountSeen: r.amount_seen, dup: JSON.parse(r.dup || "[]"), at: r.created_at, image: r.kind === "photo" ? "/admin/orders/receipt/" + r.id : null })) });
  }
};
/* a <details> dialog with a form inside (no JavaScript) */
function dialogForm(label, title, inner) {
  return '<details class="confirm"><summary class="btn btn-secondary btn-sm">' + icon("sliders") + "<span>" + esc(label) + '</span></summary><div class="modal modal-wide" role="dialog" aria-modal="true"><h3>' + esc(title) + "</h3>" + inner + "</div></details>";
}

const API = {
  "GET /api/admin/orders": function (c) {
    const st = c.url.searchParams.get("status") || "submitted";
    const rows = STATUS_FA[st] ? this.s.all("SELECT * FROM orders WHERE status=? ORDER BY id DESC LIMIT 100", st) : this.s.all("SELECT * FROM orders ORDER BY id DESC LIMIT 100");
    return { orders: rows.map((o) => this.apiOrder(o)), reasons: this.pay.reasons() };
  },
  "GET /api/admin/orders/get": function (c) { const o = this.pay.order(Number(c.url.searchParams.get("id"))); if (!o) throw new UserError("چنین سفارشی نیست."); return { order: this.apiOrder(o) }; },
  "POST /api/admin/orders/decide": function (c) { const b = bodyOf(c); return this.apiWrap(() => { const r = this.pay.decide(Number(b.id), { approve: !!b.approve, reason: b.reason, who: who(c) }); return { won: r.won, order: this.apiOrder(r.order) }; }); },
  "POST /api/admin/orders/reverse": function (c) { const b = bodyOf(c); return this.apiWrap(() => ({ order: this.apiOrder(this.pay.reverse(Number(b.id), who(c), b.reason)) })); },
  "GET /api/admin/plans": function () { return { plans: this.plans.list(), quotas: QUOTAS, features: FEATURES, methods: this.pay.methods() }; },
  "POST /api/admin/plans/save": function (c) { const b = bodyOf(c); return this.apiWrap(() => ({ plan: this.plans.save(b, who(c), !!b.create) })); },
  "GET /api/admin/finance": function (c) { const R = this.financeRange(c); return this.apiWrap(() => ({ report: this.pay.report(R.from, R.to) })); },
  "POST /api/admin/wallet/adjust": function (c) { const b = bodyOf(c); return this.apiWrap(() => { const r = this.wallet.adjust(Number(b.user), b.amount, b.reason, who(c), b.nonce); return { balance: r.balance, dup: r.dup }; }); }
};

module.exports = { methods, API, SALES_TABS, ACTIONS_P3 };
