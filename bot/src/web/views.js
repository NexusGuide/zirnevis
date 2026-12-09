/* The panel's views: the app shell (sidebar in groups, top bar, bottom bar on phones, toasts) and every shared component
   the pages are built from — page header and tabs, cards, stat cards, tables that turn into cards on phones, search and
   filter bars, pagination, form fields, switches, confirm dialogs, alerts, badges, empty states, key–value lists and
   inline SVG bar charts. Server-rendered Persian RTL; every value goes through esc(). No inline styles or scripts (CSP). */
"use strict";
const crypto = require("node:crypto");
const { icon, SPRITE } = require("./icons");
const { CSS } = require("./styles");
const { JS } = require("./client");

function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
const FA = "۰۱۲۳۴۵۶۷۸۹";
function fa(n) { return String(n == null ? "" : n).replace(/\d/g, (d) => FA[d]); }
function faNum(n, digits) {
  const x = Number(n);
  if (!Number.isFinite(x)) return esc(n);
  const s = digits != null ? x.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }) : x.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return fa(s).replace(/,/g, "٬").replace(/\./g, "٫");
}
/* short numbers for stat cards: ۱٫۲ هزار, ۳٫۴ میلیون */
function faShort(n) {
  const x = Number(n) || 0, a = Math.abs(x);
  if (a >= 1e6) return faNum(Math.round(x / 1e5) / 10) + " میلیون";
  if (a >= 1e4) return faNum(Math.round(x / 100) / 10) + " هزار";
  return faNum(x);
}
function usd(n) { return "$" + (Number(n) || 0).toFixed(2); }

/* dates: the Persian (Jalali) calendar in the panel's time zone (PANEL_TZ, default Asia/Tehran), Persian digits */
const TZ = process.env.PANEL_TZ || "Asia/Tehran";
let DTF = null, DF = null, DS = null;
try {
  DTF = new Intl.DateTimeFormat("fa-IR-u-ca-persian-nu-arabext", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  DF = new Intl.DateTimeFormat("fa-IR-u-ca-persian-nu-arabext", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
  DS = new Intl.DateTimeFormat("fa-IR-u-ca-persian-nu-arabext", { timeZone: TZ, month: "short", day: "numeric" });
} catch { /* no ICU: Gregorian below */ }
function parts(f, t) { const o = {}; f.formatToParts(new Date(t * 1000)).forEach((p) => { o[p.type] = p.value; }); return o; }
function date(t) {
  if (!t) return "—";
  if (!DTF) return fa(new Date(t * 1000).toISOString().slice(0, 16).replace("T", " "));
  const p = parts(DTF, t); return p.year + "/" + p.month + "/" + p.day + " " + p.hour + ":" + p.minute;
}
function day(t) { if (!t) return "—"; if (!DF) return fa(new Date(t * 1000).toISOString().slice(0, 10)); const p = parts(DF, t); return p.year + "/" + p.month + "/" + p.day; }
function dayShort(t) { return DS ? DS.format(new Date(t * 1000)) : fa(new Date(t * 1000).toISOString().slice(5, 10)); }
function ago(t) {
  if (!t) return "—";
  const s = Math.floor(Date.now() / 1000) - t;
  if (s < 60) return "همین حالا";
  if (s < 3600) return fa(Math.floor(s / 60)) + " دقیقه پیش";
  if (s < 86400) return fa(Math.floor(s / 3600)) + " ساعت پیش";
  if (s < 30 * 86400) return fa(Math.floor(s / 86400)) + " روز پیش";
  return day(t);
}
function when(t) { return t ? '<time title="' + esc(date(t)) + '">' + esc(ago(t)) + "</time>" : '<span class="muted">—</span>'; }
function bytes(n) { n = Number(n) || 0; if (n >= 1073741824) return faNum(n / 1073741824, 1) + " GB"; if (n >= 1048576) return faNum(n / 1048576, 1) + " MB"; if (n >= 1024) return faNum(Math.round(n / 1024)) + " KB"; return faNum(n) + " B"; }

/* ---------- information architecture: the sidebar ---------- */
const NAV = [
  { title: "نمای کلی", items: [
    { href: "/admin", label: "داشبورد", icon: "dashboard", exact: true },
    { href: "/admin/reports", label: "گزارش‌ها و آمار", icon: "chart" }] },
  { title: "کاربران و فروش", items: [
    { href: "/admin/users", label: "کاربران", icon: "users" },
    { href: "/admin/tickets", label: "تیکت‌های پشتیبانی", icon: "message", badge: "tickets", badgeTitle: "تیکت در انتظار پاسخ" },
    { href: "/admin/orders", label: "رسیدها و سفارش‌ها", icon: "inbox", badge: "pending", badgeTitle: "رسید در انتظار بررسی" },
    { href: "/admin/plans", label: "پلن‌ها و کارت‌ها", icon: "layers", also: ["/admin/cards", "/admin/codes", "/admin/settings/pay"] },
    { href: "/admin/finance", label: "گزارش مالی", icon: "chart" },
    { href: "/admin/payments", label: "پرداخت‌های Stars", icon: "star" },
    { href: "/admin/jobs", label: "کارها", icon: "layers", badge: "failed" },
    { href: "/admin/broadcast", label: "پیام همگانی", icon: "megaphone" },
    { href: "/admin/gates", label: "ورود کاربران", icon: "shield", also: ["/admin/settings/gates"], badge: "approvals", badgeTitle: "کاربر در انتظار تأیید" }] },
  { title: "ربات", items: [
    { href: "/admin/bot", label: "اتصال ربات", icon: "bot", exact: true },
    { href: "/admin/admins", label: "ادمین‌ها و نقش‌ها", icon: "shield", also: ["/admin/bot/admins", "/admin/settings/admins"] },
    { href: "/admin/bot/storage", label: "کانال و امضای لینک", icon: "hash" }] },
  { title: "ترجمه و هوش مصنوعی", items: [
    { href: "/admin/providers", label: "سرویس‌ها و کلیدها", icon: "plug", also: ["/admin/keys"] },
    { href: "/admin/catalog", label: "کاتالوگ مدل‌ها", icon: "cpu", also: ["/admin/settings/models"] },
    { href: "/admin/usage", label: "مصرف و سلامت کلیدها", icon: "activity" },
    { href: "/admin/settings/stt", label: "گفتار به متن", icon: "mic", also: ["/admin/stt"] },
    { href: "/admin/features", label: "قابلیت‌ها و گزینه‌ها", icon: "layers", also: ["/admin/settings/feat"] },
    { href: "/admin/settings/price", label: "قیمت‌ها و بسته‌ها", icon: "tag" }] },
  { title: "لینک و اتصال", items: [
    { href: "/admin/links", label: "لینک‌های فایل", icon: "link", also: ["/admin/settings/links"] },
    { href: "/admin/apikeys", label: "اتصال برنامه (API)", icon: "plug" },
    { href: "/admin/settings/miniapp", label: "مینی‌اپ تلگرام", icon: "bot" }] },
  { title: "سیستم", items: [
    { href: "/admin/settings/other", label: "تنظیمات عمومی", icon: "sliders" },
    { href: "/admin/texts", label: "متن‌ها و دکمه‌های ربات", icon: "message" },
    { href: "/admin/audit", label: "گزارش تغییرات", icon: "file" },
    { href: "/admin/backups", label: "پشتیبان‌گیری", icon: "database" },
    { href: "/admin/update", label: "به‌روزرسانی", icon: "upgrade" },
    { href: "/admin/security", label: "امنیت و نشست‌ها", icon: "lock" }] }
];
const BOTTOM = [["/admin", "خانه", "dashboard", true], ["/admin/users", "کاربران", "users"], ["/admin/orders", "رسیدها", "inbox"], ["/admin/jobs", "کارها", "layers"]];
function isOn(item, path) {
  if (item.exact) return path === item.href;
  return [item.href].concat(item.also || []).some((h) => path === h || path.startsWith(h + "/"));
}
function navTitle(path) { for (const g of NAV) for (const it of g.items) if (isOn(it, path)) return [g.title, it]; return null; }

/* ---------- static assets (cache-busted by content hash) ---------- */
const VER = crypto.createHash("sha256").update(CSS + JS).digest("hex").slice(0, 10);

function csrf(sess) { return sess ? '<input type="hidden" name="csrf" value="' + esc(sess.csrf) + '">' : ""; }
function hidden(o) { return Object.entries(o || {}).map(([k, v]) => '<input type="hidden" name="' + esc(k) + '" value="' + esc(v) + '">').join(""); }
function initial(s) { const t = String(s || "").replace(/^@/, "").trim(); return esc((t[0] || "?").toUpperCase()); }

function head(title, theme, extra) {
  return "<!doctype html><html lang=\"fa\" dir=\"rtl\"" + (theme === "dark" || theme === "light" ? ' data-theme="' + theme + '"' : "") + "><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">" +
    "<meta name=\"robots\" content=\"noindex,nofollow\"><meta name=\"color-scheme\" content=\"light dark\"><title>" + esc(title) + " · پنل زیرنویس</title>" +
    '<link rel="preload" href="/admin/static/vazirmatn.woff2" as="font" type="font/woff2" crossorigin>' +
    '<link rel="stylesheet" href="/admin/static/panel.css?v=' + VER + '"><script src="/admin/static/panel.js?v=' + VER + '" defer></script>' + (extra || "") + "</head>";
}
function brand(sub) { return '<a class="brand" href="/admin"><span class="brand-mark">' + icon("captions") + '</span><span><span class="brand-name">زیرنویس</span><span class="brand-sub">' + esc(sub || "پنل مدیریت ربات") + "</span></span></a>"; }
function toasts(flash, error) {
  let h = "";
  if (flash) h += '<div class="toast" role="status">' + icon("ok") + '<span class="t">' + esc(flash) + '</span><button type="button" class="toast-x" data-close aria-label="بستن">' + icon("x", "ic-sm") + "</button></div>";
  return h ? '<div class="toasts">' + h + "</div>" : "";
}

/* the signed-in shell. page: {title, desc, actions, tabs:[[href,label,icon]], body, error, crumbs} */
function layout(o) {
  const { title, body, sess, path = "", flash, error, theme, botState, counts = {} } = o;
  if (!sess) return authLayout(o);
  const who = sess.user ? sess.user.username : "تلگرام " + sess.tg_id;
  /* phase 4C: only what this admin may open (perms.js) */
  const may = (href) => !sess.can || sess.can(require("./perms").pagePerm("GET", href));
  const nav = NAV.map((g) => Object.assign({}, g, { items: g.items.filter((it) => may(it.href)) })).filter((g) => g.items.length).map((g) => '<div class="nav-group"><div class="nav-label">' + esc(g.title) + "</div>" + g.items.map((it) =>
    '<a class="nav-item' + (isOn(it, path) ? " on" : "") + '" href="' + it.href + '"' + (isOn(it, path) ? ' aria-current="page"' : "") + ">" + icon(it.icon) + "<span>" + esc(it.label) + "</span>" +
    (it.badge && counts[it.badge] ? '<span class="count" title="' + esc(it.badgeTitle || "ناموفق در ۲۴ ساعت") + '">' + faNum(counts[it.badge]) + "</span>" : "") + "</a>").join("") + "</div>").join("");
  const nt = navTitle(path);
  const crumbs = '<nav class="crumbs" aria-label="مسیر">' + (nt && nt[1].href !== "/admin" ? '<span class="hide-sm">' + esc(nt[0]) + "</span>" + icon("left") : "") + "<b>" + esc(title) + "</b></nav>";
  const bs = botState || {};
  const pill = '<a class="status-pill" href="/admin/bot" title="وضعیت ربات"><span class="dot ' + (bs.tone || "") + '"></span><span class="lbl">' + esc(bs.label || "ربات") + "</span></a>";
  const tabs = o.tabs && o.tabs.length ? '<nav class="tabs" aria-label="زیربخش‌ها">' + o.tabs.map(([h, t, ic]) => '<a class="tab' + (h === path ? " on" : "") + '" href="' + h + '">' + (ic ? icon(ic, "ic-sm") : "") + esc(t) + "</a>").join("") + "</nav>" : "";
  const bottom = '<nav class="bottom-nav" aria-label="بخش‌های اصلی">' + BOTTOM.filter(([h]) => may(h)).map(([h, t, ic, ex]) => '<a href="' + h + '"' + ((ex ? path === h : path === h || path.startsWith(h + "/")) ? ' class="on"' : "") + ">" + icon(ic) + "<span>" + esc(t) + "</span></a>").join("") +
    '<label for="nav-toggle">' + icon("menu") + "<span>منو</span></label></nav>";
  return head(title, theme, '<meta name="zb-csrf" content="' + esc(sess.csrf) + '">') + "<body>" + SPRITE + '<input type="checkbox" id="nav-toggle" class="nav-toggle" aria-label="منو">' +
    '<div class="app"><aside class="sidebar" aria-label="منوی پنل">' + brand() + '<nav class="side-nav">' + nav + "</nav>" +
    '<div class="side-foot"><div class="me"><span class="avatar">' + initial(who) + '</span><span class="me-name">' + esc(who) + '<span class="me-role">' + esc(sess.roleTitle || (sess.user ? "مدیر پنل" : "ادمین ربات")) + "</span></span></div>" +
    '<button type="button" class="btn btn-ghost btn-icon btn-sm" data-theme-toggle title="تغییر پوسته" aria-label="تغییر پوسته">' + icon("moon") + "</button>" +
    '<form method="post" action="/admin/logout" class="inline">' + csrf(sess) + '<button class="btn btn-ghost btn-icon btn-sm" title="خروج" aria-label="خروج">' + icon("logout") + "</button></form></div></aside>" +
    '<label for="nav-toggle" class="scrim" aria-hidden="true"></label>' +
    '<div class="main"><header class="topbar"><label for="nav-toggle" class="btn btn-ghost btn-icon menu-btn" aria-label="باز کردن منو">' + icon("menu") + "</label>" + crumbs +
    '<div class="top-actions">' + pill + '<button type="button" class="btn btn-ghost btn-icon btn-sm show-sm" data-theme-toggle aria-label="تغییر پوسته">' + icon("moon") + "</button></div></header>" +
    '<main class="content" id="main">' + pageHead(title, o.desc, o.actions) + tabs + (error ? alert("bad", error, { title: "انجام نشد" }) : "") + (body || "") + "</main></div>" + bottom + "</div>" +
    toasts(flash) + "</body></html>";
}
/* login, setup link, errors without a session */
function authLayout({ title, body, error, flash, theme, head: extra, sub }) {
  return head(title, theme, extra) + '<body class="auth">' + SPRITE + '<div class="auth-box">' + brand(sub) + (error ? alert("bad", error) : "") + (body || "") +
    '<p class="auth-foot">پنل مدیریت ربات «زیرنویس فارسی»</p></div>' + toasts(flash) + "</body></html>";
}
function pageHead(title, desc, actions) {
  return '<div class="page-head"><div><h1>' + esc(title) + "</h1>" + (desc ? '<p class="page-desc">' + desc + "</p>" : "") + "</div>" + (actions ? '<div class="page-actions">' + actions + "</div>" : "") + "</div>";
}

/* ---------- components ---------- */
/* card(title, inner, opt) — opt: {icon, desc, action (html in the header), foot, flush, id, cls} */
function card(title, inner, opt) {
  if (typeof opt === "string") opt = { cls: opt };
  opt = opt || {};
  const hd = title || opt.action ? '<div class="card-head"><div>' + (title ? "<h2>" + (opt.icon ? icon(opt.icon) : "") + esc(title) + "</h2>" : "") + (opt.desc ? '<p class="card-desc">' + opt.desc + "</p>" : "") + "</div>" + (opt.action || "") + "</div>" : "";
  return '<section class="card' + (opt.cls ? " " + opt.cls : "") + '"' + (opt.id ? ' id="' + esc(opt.id) + '"' : "") + ">" + hd +
    '<div class="card-body' + (opt.flush ? " flush" : "") + '">' + inner + "</div>" + (opt.foot ? '<div class="card-foot">' + opt.foot + "</div>" : "") + "</section>";
}
function stat({ label, value, unit, sub, icon: ic, tone, href }) {
  const tag = href ? 'a href="' + href + '"' : "div";
  return "<" + tag + ' class="stat"><div class="stat-top"><span>' + esc(label) + '</span><span class="stat-ic' + (tone ? " " + tone : "") + '">' + icon(ic || "activity") + "</span></div>" +
    '<div class="stat-val">' + value + (unit ? " <small>" + esc(unit) + "</small>" : "") + "</div>" + (sub ? '<div class="stat-sub">' + sub + "</div>" : "") + "</" + (href ? "a" : "div") + ">";
}
/* btn(label, {href, icon, kind: primary|secondary|ghost|danger|danger-soft, size: sm|lg, type, attrs}) */
function btn(label, o = {}) {
  const cls = "btn btn-" + (o.kind || "primary") + (o.size ? " btn-" + o.size : "") + (o.block ? " btn-block" : "") + (!label ? " btn-icon" : "") + (o.cls ? " " + o.cls : "");
  const inner = (o.icon ? icon(o.icon) : "") + (label ? "<span>" + esc(label) + "</span>" : "");
  if (o.href) return '<a class="' + cls + '" href="' + esc(o.href) + '"' + (o.attrs || "") + ">" + inner + "</a>";
  return '<button class="' + cls + '"' + (o.type ? ' type="' + o.type + '"' : "") + (o.name ? ' name="' + esc(o.name) + '" value="' + esc(o.value) + '"' : "") + (o.form ? ' form="' + esc(o.form) + '"' : "") + (o.attrs || "") + (label ? "" : ' aria-label="' + esc(o.title || "") + '"') + (o.title ? ' title="' + esc(o.title) + '"' : "") + ">" + inner + "</button>";
}
/* a POST form. btnLabel/opt kept from the first version: opt {cls, danger, icon, kind, size, hidden, id, foot} */
function form(action, sess, inner, btnLabel, opt = {}) {
  const b = btnLabel ? btn(btnLabel, { kind: opt.kind || (opt.danger ? "danger" : "primary"), icon: opt.icon, size: opt.size }) : "";
  return '<form method="post" action="' + esc(action) + '"' + (opt.id ? ' id="' + esc(opt.id) + '"' : "") + (opt.cls ? ' class="' + opt.cls + '"' : "") + ">" + csrf(sess) + hidden(opt.hidden) + inner +
    (b ? (opt.foot === false ? b : '<div class="btn-row mt-4">' + b + "</div>") : "") + "</form>";
}
/* a destructive or important action behind a confirm dialog (a <details> modal; no JavaScript needed).
   o: {label, icon, title, text, action, sess, hidden, confirm, kind, size, formId (submit another form), tone, block} */
function confirmBtn(o) {
  const kind = o.kind || "danger-soft";
  const sum = '<summary class="btn btn-' + kind + (o.size ? " btn-" + o.size : "") + (o.block ? " btn-block" : "") + (o.label ? "" : " btn-icon") + '"' + (o.label ? "" : ' aria-label="' + esc(o.title) + '" title="' + esc(o.title) + '"') + ">" + (o.icon ? icon(o.icon) : "") + (o.label ? "<span>" + esc(o.label) + "</span>" : "") + "</summary>";
  const yes = btn(o.confirm || o.label || "تأیید", { kind: o.tone === "brand" ? "primary" : "danger", icon: o.icon, form: o.formId, name: o.formId ? "sure" : null, value: "1" });
  const act = o.formId ? yes : '<form method="post" action="' + esc(o.action) + '">' + csrf(o.sess) + hidden(o.hidden) + yes + "</form>";
  return '<details class="confirm">' + sum + '<div class="modal" role="dialog" aria-modal="true"><div class="modal-ic' + (o.tone === "brand" ? " brand" : "") + '">' + icon(o.tone === "brand" ? "info" : "warn", "ic-lg") + "</div><h3>" + esc(o.title) + "</h3>" +
    (o.text ? "<p>" + o.text + "</p>" : "") + '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-close>انصراف</button>' + act + "</div></div></details>";
}
/* field(name, label, opt) — opt: {type: text|password|number|textarea|select|segmented, value, options, help, dir, placeholder,
   required, auto, rows, suffix, icon, full, mono, attrs} */
function field(name, label, opt = {}) {
  const id = "f_" + name.replace(/[^\w-]/g, "_"), v = opt.value == null ? "" : opt.value;
  const dir = opt.dir ? ' dir="' + opt.dir + '"' : "";
  let input;
  if (opt.type === "textarea") input = '<textarea class="textarea' + (opt.mono || opt.dir === "ltr" ? " code" : "") + '" id="' + id + '" name="' + esc(name) + '" rows="' + (opt.rows || 4) + '" dir="' + (opt.dir || "auto") + '"' + (opt.placeholder ? ' placeholder="' + esc(opt.placeholder) + '"' : "") + (opt.required ? " required" : "") + (opt.attrs || "") + ">" + esc(v) + "</textarea>";
  else if (opt.type === "select") input = '<select class="select" id="' + id + '" name="' + esc(name) + '"' + (opt.attrs || "") + ">" + opt.options.map(([k, t]) => '<option value="' + esc(k) + '"' + (String(k) === String(v) ? " selected" : "") + ">" + esc(t) + "</option>").join("") + "</select>";
  else if (opt.type === "segmented") input = '<div class="segmented" role="radiogroup" aria-label="' + esc(label) + '">' + opt.options.map(([k, t]) => '<label><input type="radio" name="' + esc(name) + '" value="' + esc(k) + '"' + (String(k) === String(v) ? " checked" : "") + "><span>" + esc(t) + "</span></label>").join("") + "</div>";
  else {
    input = '<input class="input" id="' + id + '" name="' + esc(name) + '" type="' + (opt.type || "text") + '" value="' + esc(v) + '"' + (opt.placeholder ? ' placeholder="' + esc(opt.placeholder) + '"' : "") +
      (opt.auto ? ' autocomplete="' + opt.auto + '"' : ' autocomplete="off"') + dir + (opt.required ? " required" : "") + (opt.inputmode ? ' inputmode="' + opt.inputmode + '"' : "") + (opt.attrs || "") + ">";
    if (opt.icon || opt.suffix) input = '<div class="input-wrap' + (opt.suffix ? " has-suffix" : "") + '">' + (opt.icon ? '<span class="input-ic">' + icon(opt.icon, "ic-sm") + "</span>" : "") + input + (opt.suffix ? '<span class="suffix">' + esc(opt.suffix) + "</span>" : "") + "</div>";
  }
  const lab = opt.type === "segmented" ? '<span class="label">' + esc(label) + "</span>" : '<label for="' + id + '">' + esc(label) + (opt.required ? '<span class="req">*</span>' : "") + "</label>";
  return '<div class="field' + (opt.full ? " full" : "") + '">' + lab + input + (opt.help ? '<p class="help">' + esc(opt.help).replace(/\n/g, "<br>") + "</p>" : "") + "</div>";
}
/* an on/off switch that always posts: a hidden «off» before the checkbox (the last value wins) */
function toggle(name, label, on, help, vals = ["on", "off"]) {
  return '<div class="switch-row full"><div><label class="t" for="f_' + esc(name) + '">' + esc(label) + "</label>" + (help ? '<p class="help">' + esc(help).replace(/\n/g, "<br>") + "</p>" : "") + "</div>" +
    '<span class="switch"><input type="hidden" name="' + esc(name) + '" value="' + esc(vals[1]) + '"><input type="checkbox" role="switch" id="f_' + esc(name) + '" name="' + esc(name) + '" value="' + esc(vals[0]) + '"' + (on ? " checked" : "") + "><span></span></span></div>";
}
function grid(inner, cls) { return '<div class="form-grid' + (cls ? " " + cls : "") + '">' + inner + "</div>"; }
/* table(head, rows, opt) — head: ["title" | {t, cls}]; rows: arrays of html cells; on phones each row becomes a card
   (first column as its title, the last as actions when opt.actions). opt: {empty: html, cards: true} */
function table(head, rows, opt = {}) {
  const H = head.map((h) => (typeof h === "string" ? { t: h } : h));
  if (!rows.length) return opt.empty != null ? opt.empty : empty("inbox", "چیزی برای نمایش نیست", "");
  return '<div class="table-wrap"><table class="table' + (opt.cards === false ? "" : " cards") + '"><thead><tr>' + H.map((h) => "<th" + (h.cls ? ' class="' + h.cls + '"' : "") + ">" + esc(h.t) + "</th>").join("") + "</tr></thead><tbody>" +
    rows.map((r) => "<tr>" + r.map((c, i) => {
      const h = H[i] || {}, cls = [h.cls, i === 0 && opt.primary !== false ? "primary" : ""].filter(Boolean).join(" ");
      return '<td data-label="' + esc(h.t || "") + '"' + (cls ? ' class="' + cls + '"' : "") + "><div class=\"cv\">" + (c == null || c === "" ? '<span class="muted">—</span>' : c) + "</div></td>";
    }).join("") + "</tr>").join("") + "</tbody></table></div>";
}
function empty(ic, title, text, action) {
  return '<div class="empty"><span class="empty-ic">' + icon(ic || "inbox") + "</span><h3>" + esc(title) + "</h3>" + (text ? "<p>" + text + "</p>" : "") + (action || "") + "</div>";
}
function alert(tone, html, o = {}) {
  const ic = { good: "ok", warn: "warn", bad: "error", info: "info" }[tone] || "info";
  return '<div class="alert ' + tone + (o.compact ? " compact" : "") + '" role="' + (tone === "bad" ? "alert" : "status") + '">' + icon(ic) + '<div class="a-body">' + (o.title ? '<span class="a-title">' + esc(o.title) + "</span>" : "") + (o.raw ? html : esc(html)) + "</div></div>";
}
function badge(ok, t, tone) { return '<span class="badge ' + (tone || (ok ? "good" : "warn")) + '">' + esc(t) + "</span>"; }
function pre(text, id) { return '<pre class="code"' + (id ? ' id="' + esc(id) + '"' : "") + ">" + esc(text) + "</pre>"; }
function copyable(text, id) { return '<div class="code-row">' + pre(text, id) + '<button type="button" class="btn btn-secondary btn-sm copy-btn" data-copy="' + esc(id) + '">' + icon("copy") + "<span>کپی</span></button></div>"; }
function kv(pairs) { return '<dl class="kv">' + pairs.filter(Boolean).map(([k, v]) => "<dt>" + esc(k) + "</dt><dd>" + v + "</dd>").join("") + "</dl>"; }
function tabs(list) { return list; }
/* search and filter bar (GET). o: {action, q, placeholder, selects: [[name, value, options]], chips: [[href,label,on,count]]} */
function toolbar(o) {
  let h = '<form method="get" action="' + esc(o.action) + '" class="toolbar" role="search">';
  if (o.placeholder !== false) h += '<div class="search"><div class="input-wrap"><span class="input-ic">' + icon("search", "ic-sm") + '</span><input class="input" type="search" name="q" value="' + esc(o.q || "") + '" placeholder="' + esc(o.placeholder || "جست‌وجو…") + '" autocomplete="off"></div></div>';
  (o.selects || []).forEach(([name, v, options, label]) => { h += '<select class="select" name="' + esc(name) + '" aria-label="' + esc(label || name) + '" data-autosubmit>' + options.map(([k, t]) => '<option value="' + esc(k) + '"' + (String(k) === String(v) ? " selected" : "") + ">" + esc(t) + "</option>").join("") + "</select>"; });
  h += (o.keep ? hidden(o.keep) : "") + btn("جست‌وجو", { kind: "secondary", icon: "search" }) + "</form>";
  if (o.chips) h += '<div class="toolbar"><div class="chips">' + o.chips.map(([href, t, on, n]) => '<a class="chip' + (on ? " on" : "") + '" href="' + esc(href) + '">' + esc(t) + (n != null ? '<span class="n">' + faNum(n) + "</span>" : "") + "</a>").join("") + "</div></div>";
  return h;
}
/* pagination: page (1-based), per, total, base href builder */
function pager(page, per, total, href) {
  const pages = Math.max(1, Math.ceil(total / per));
  if (total <= per) return total ? '<div class="pager"><span>' + faNum(total) + " مورد</span></div>" : "";
  const from = (page - 1) * per + 1, to = Math.min(total, page * per);
  return '<nav class="pager" aria-label="صفحه‌ها"><span>' + faNum(from) + "–" + faNum(to) + " از " + faNum(total) + '</span><div class="btn-row">' +
    (page > 1 ? btn("قبلی", { href: href(page - 1), kind: "secondary", size: "sm", icon: "right" }) : "") +
    '<span class="small">صفحهٔ ' + faNum(page) + " از " + faNum(pages) + "</span>" +
    (page < pages ? btn("بعدی", { href: href(page + 1), kind: "secondary", size: "sm", icon: "left" }) : "") + "</div></nav>";
}
/* bar chart: series [{t (unix, the day), v, v2?}] — inline SVG, one bar per day, a hover title per bar */
function barChart(series, o = {}) {
  const max = Math.max(1, ...series.map((x) => (x.v || 0) + (x.v2 || 0)));
  const n = series.length, W = 100, H = 40, gap = n > 20 ? 0.35 : 0.6, bw = W / n - gap;
  let bars = "";
  series.forEach((x, i) => {
    const xx = (i * W / n + gap / 2).toFixed(3), h1 = (x.v || 0) / max * (H - 1), h2 = (x.v2 || 0) / max * (H - 1);
    const tt = dayShort(x.t) + ": " + faNum(x.v || 0) + (o.unit ? " " + o.unit : "") + (o.label2 ? " · " + o.label2 + " " + faNum(x.v2 || 0) : "");
    bars += "<g><title>" + esc(tt) + "</title>";
    if (h1 > 0) bars += '<rect class="bar" x="' + xx + '" y="' + (H - h1 - h2).toFixed(3) + '" width="' + bw.toFixed(3) + '" height="' + Math.max(h1, 0.4).toFixed(3) + '" rx="0.6"/>';
    if (h2 > 0) bars += '<rect class="bar2" x="' + xx + '" y="' + (H - h2).toFixed(3) + '" width="' + bw.toFixed(3) + '" height="' + Math.max(h2, 0.4).toFixed(3) + '" rx="0.6"/>';
    if (h1 <= 0 && h2 <= 0) bars += '<rect class="grid-l" x="' + xx + '" y="' + (H - 0.3) + '" width="' + bw.toFixed(3) + '" height="0.3"/>';
    bars += "</g>";
  });
  const grid = [0.25, 0.5, 0.75].map((f) => '<line class="grid-l" x1="0" x2="100" y1="' + (H * f) + '" y2="' + (H * f) + '"/>').join("");
  return '<svg class="chart" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="' + esc(o.aria || "نمودار") + '">' + grid + bars + "</svg>" +
    '<div class="chart-axis"><span>' + esc(dayShort(series[0].t)) + "</span><span>" + esc(dayShort(series[Math.floor(n / 2)].t)) + "</span><span>" + esc(dayShort(series[n - 1].t)) + "</span></div>";
}
function meter(used, total) {
  const p = total ? Math.min(100, Math.round(used / total * 100)) : 0;
  return '<progress class="bar' + (p > 90 ? " bad" : p > 75 ? " warn" : "") + '" max="100" value="' + p + '">' + p + "%</progress>";
}

module.exports = {
  esc, fa, faNum, faShort, usd, date, day, dayShort, ago, when, bytes, layout, authLayout, pageHead, csrf, hidden, card, stat, btn, form, confirmBtn,
  field, toggle, grid, table, empty, alert, badge, pre, copyable, kv, tabs, toolbar, pager, barChart, meter, icon, initial, NAV, CSS, JS, VER, TZ
};
