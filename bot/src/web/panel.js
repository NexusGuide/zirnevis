/* The web panel at https://DOMAIN/admin: the owner runs the whole service from here — the bot token and admins (a setup
   wizard: token → admin → keys), provider keys, prices, models, speech to text, users and credits, payments and refunds,
   broadcast, app-connection keys, file links, backups, update, password.

   Security: a one-time setup link (24 h) creates the only account; passwords are scrypt hashes; the session cookie is
   __Host-, HttpOnly, Secure, SameSite=Strict; every POST needs the session's CSRF token and a same-origin Origin; login
   is rate-limited per IP and per username; pages are no-store with a strict CSP and frame-ancestors 'none'. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { TgError, Tg } = require("../tg");
const { WebAuth, rnd, eq } = require("./auth");
const V = require("./views");
const { EDIT, GROUPS, mask } = require("../admin");
const { ZLLM } = require("../shared");
const runtime = require("../runtime");
const connect = require("../connect");
const links = require("../links");
const { qrPng } = require("../qr");
const S = require("../stt");

const { esc, fa, faNum, date, layout, card, form, field, table, pre, badge } = V;
const COOKIE = "__Host-zb_s", PRE = "__Host-zb_pre";
const BOOL_KEYS = ["protect", "api_translate", "stt_enabled", "stt_words", "stt_vad"];
const FLASH = { saved: "ذخیره شد.", token: "توکن ذخیره شد و ربات دوباره راه افتاد.", admin: "ادمین ذخیره شد.", keys: "کلیدها ذخیره شدند.", credit: "اعتبار به‌روز شد.", ban: "انجام شد.", refund: "بازپرداخت انجام شد.", bc: "ارسال پیام همگانی شروع شد؛ گزارشش در همین صفحه می‌آید.", revoked: "کلید باطل شد.", link: "انجام شد.", backup: "پشتیبان ساخته شد.", deleted: "پاک شد.", update: "درخواست به‌روزرسانی ثبت شد؛ چند دقیقهٔ دیگر این صفحه را تازه کنید.", pw: "رمز عوض شد؛ دوباره وارد شوید.", sec: "ذخیره شد.", model: "انجام شد.", welcome: "خوش آمدید! حالا ربات را راه بیندازید." };

function nowS() { return Math.floor(Date.now() / 1000); }
function cookies(req) { const o = {}; String(req.headers.cookie || "").split(/;\s*/).forEach((p) => { const i = p.indexOf("="); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }); return o; }
function isPrivate(ip) { return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|::ffff:(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\.)/i.test(String(ip || "")); }
/* behind Caddy (a private address on the compose network) the client is the last X-Forwarded-For entry Caddy added */
function clientIp(req) {
  const ra = (req.socket && req.socket.remoteAddress) || "";
  const xf = String(req.headers["x-forwarded-for"] || "").split(",").map((x) => x.trim()).filter(Boolean);
  return isPrivate(ra) && xf.length ? xf[xf.length - 1] : ra;
}
class Redirect { constructor(to) { this.to = to; } }

/* a setting → the text the form shows (what EDIT's parser reads back) */
function fieldText(k, v) {
  if (k === "packages") return (v || []).map((p) => p.stars + " " + p.credits + " " + (p.title || "")).join("\n");
  if (k === "model_prices") return (v || []).map((x) => x.join(" ")).join("\n");
  if (k === "stt_chain") return (v || []).map((e) => e.svc + " | " + e.model).join("\n");
  if (k === "force_join") return (v || []).join(" ");
  if (k === "models") return EDIT.models[3](v);
  if (v == null) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

class Panel {
  constructor(app, opt = {}) {
    this.app = app; this.cfg = app.cfg; this.s = app.store;
    this.auth = new WebAuth(app.store, opt);
    this.runner = null; // set by main.js (Api.runner)
    this.secure = opt.secure !== false;
  }
  hasUsers() { return this.auth.hasUsers(); }
  sweep() { this.auth.sweep(); }
  get dataDir() { return this.cfg.dataDir; }
  get backupDir() { return path.join(this.dataDir, "backups"); }

  /* ---------- HTTP plumbing ---------- */
  headers(res, extra) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (this.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" + (extra && extra.tgWidget ? "; script-src https://telegram.org; frame-src https://oauth.telegram.org" : ""));
  }
  html(res, status, body, extra) {
    this.headers(res, extra);
    const b = Buffer.from(body);
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Content-Length": b.length });
    res.end(b);
  }
  redirect(res, to, cookieList) {
    this.headers(res);
    const h = { Location: to };
    if (cookieList && cookieList.length) h["Set-Cookie"] = cookieList;
    res.writeHead(303, h); res.end();
  }
  cookie(name, val, maxAge) { return name + "=" + encodeURIComponent(val) + "; Path=/; HttpOnly; SameSite=Strict" + (this.secure || name.startsWith("__Host-") ? "; Secure" : "") + (maxAge != null ? "; Max-Age=" + maxAge : ""); }
  async body(req, limit = 256 * 1024) {
    const ct = String(req.headers["content-type"] || "");
    if (!/^application\/x-www-form-urlencoded/i.test(ct)) { req.resume(); throw Object.assign(new Error("bad content type"), { status: 415 }); }
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error("too large"), { status: 413 }); parts.push(c); }
    return Object.fromEntries(new URLSearchParams(Buffer.concat(parts).toString("utf8")));
  }
  /* same origin: the Origin a browser sends with a form POST must be this host */
  sameOrigin(req) {
    const o = req.headers.origin;
    if (!o) return true; // very old browsers; the CSRF token still has to match
    const host = String(req.headers.host || "");
    return o === "https://" + host || o === "http://" + host || (this.cfg.publicUrl && o === this.cfg.publicUrl);
  }

  async handle(req, res, url) {
    const p = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (p === "/admin/static/panel.css") { res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" }); return res.end(V.CSS); }
      if (req.method !== "GET" && req.method !== "POST") { res.writeHead(405); return res.end(); }
      const ck = cookies(req), ip = clientIp(req);
      const m = /^\/admin\/setup\/([A-Za-z0-9_-]{1,200})$/.exec(p);
      if (m) return await this.setup(req, res, m[1], ck, ip);
      if (p === "/admin/login") return await this.login(req, res, url, ck, ip);
      if (p === "/admin/tg-auth") return await this.tgAuth(req, res, url, ip);
      const sess = this.auth.session(ck[COOKIE]);
      if (!sess) {
        if (req.method === "POST") { res.writeHead(403); return res.end(); }
        return this.redirect(res, "/admin/login");
      }
      let form = null;
      if (req.method === "POST") {
        form = await this.body(req);
        if (!this.sameOrigin(req) || !form.csrf || !eq(form.csrf, sess.csrf)) return this.html(res, 403, layout({ title: "درخواست رد شد", body: card("", "<p>این فرم از همین پنل فرستاده نشده (CSRF). صفحه را تازه کنید و دوباره بفرستید.</p>"), sess, path: p }));
      }
      const ctx = { req, res, url, p, sess, form, ip, flash: FLASH[url.searchParams.get("m")] || "" };
      const out = await this.route(ctx);
      if (out instanceof Redirect) return this.redirect(res, out.to);
      if (out === undefined) return; // the handler answered (a download)
      if (out === null) return this.html(res, 404, layout({ title: "پیدا نشد", body: card("", "<p>این صفحه نیست.</p>"), sess, path: p }));
      return this.html(res, out.status || 200, layout(Object.assign({ sess, path: p, flash: ctx.flash }, out)));
    } catch (e) {
      if (e && e.status) { if (!res.headersSent) { res.writeHead(e.status); res.end(); } return; }
      this.app.log("panel", req.method, p, "error:", e && (e.stack || e.message));
      if (!res.headersSent) this.html(res, 500, layout({ title: "خطا", body: card("", "<p>خطای داخلی سرور. گزارش ربات (zbot logs) جزئیات را دارد.</p>"), path: p }));
    }
  }
  route(c) {
    const p = c.p, get = c.req.method === "GET";
    if (p === "/admin" && get) return this.home(c);
    if (p === "/admin/logout" && !get) { this.auth.destroy(cookies(c.req)[COOKIE]); return this.redirect(c.res, "/admin/login", [this.cookie(COOKIE, "", 0)]); }
    if (p === "/admin/bot") return get ? this.botPage(c) : this.botSave(c);
    if (p === "/admin/bot/admin-add" && !get) return this.adminAdd(c);
    if (p === "/admin/keys") return get ? this.keysPage(c) : this.keysSave(c);
    const g = /^\/admin\/settings\/(\w+)$/.exec(p);
    if (g && GROUPS[g[1]]) return get ? this.groupPage(c, g[1]) : this.groupSave(c, g[1]);
    if (p === "/admin/stt/model" && !get) return this.sttModel(c);
    if (p === "/admin/users" && get) return this.usersPage(c);
    if (p === "/admin/users/credit" && !get) return this.userCredit(c);
    if (p === "/admin/users/ban" && !get) return this.userBan(c);
    if (p === "/admin/payments" && get) return this.paymentsPage(c);
    if (p === "/admin/payments/refund" && !get) return this.refund(c);
    if (p === "/admin/broadcast") return get ? this.broadcastPage(c) : this.broadcastSend(c);
    if (p === "/admin/apikeys" && get) return this.apiKeysPage(c);
    if (p === "/admin/apikeys/new" && !get) return this.apiKeyNew(c);
    if (p === "/admin/apikeys/revoke" && !get) return this.apiKeyRevoke(c);
    if (p === "/admin/links") return get ? this.linksPage(c) : this.linksSave(c);
    if (p === "/admin/backups" && get) return this.backupsPage(c);
    if (p === "/admin/backups/new" && !get) return this.backupNew(c);
    if (p === "/admin/backups/delete" && !get) return this.backupDelete(c);
    const dl = /^\/admin\/backups\/dl\/([\w.-]+)$/.exec(p);
    if (dl && get) return this.backupDownload(c, dl[1]);
    if (p === "/admin/update") return get ? this.updatePage(c) : this.updateRequest(c);
    if (p === "/admin/security") return get ? this.securityPage(c) : this.securitySave(c);
    return null;
  }

  /* ---------- setup link and login ---------- */
  async setup(req, res, token, ck, ip) {
    const valid = this.auth.setupValid(token);
    if (!valid) {
      this.auth.ipLimit.hit(ip); // guessing links costs the same as guessing passwords
      return this.html(res, 404, layout({ title: "لینک راه‌اندازی", body: '<div class="center">' + card("", "<p>این لینک معتبر نیست، استفاده شده یا بیش از ۲۴ ساعت از ساختش گذشته است.</p><p class=\"help\">روی سرور یک لینک تازه بسازید:</p>" + pre("zbot admin-link")) + "</div>" }));
    }
    let error = "";
    if (req.method === "POST") {
      const f = await this.body(req);
      if (!this.sameOrigin(req) || !f.pre || !ck[PRE] || !eq(f.pre, ck[PRE])) error = "فرم منقضی شده؛ صفحه را تازه کنید.";
      else if (f.password !== f.password2) error = "دو رمز یکی نیستند.";
      else {
        try {
          const u = this.auth.completeSetup(token, String(f.username || "").trim(), String(f.password || ""));
          const se = this.auth.createSession({ userId: u.id, ip, ua: req.headers["user-agent"] });
          this.app.log("web panel: owner account created (" + u.username + ")");
          return this.redirect(res, "/admin?m=welcome", [this.cookie(COOKIE, se.id), this.cookie(PRE, "", 0)]);
        } catch (e) { error = e.message; }
      }
    }
    const pre1 = ck[PRE] && /^[A-Za-z0-9_-]{20,}$/.test(ck[PRE]) ? ck[PRE] : rnd(24);
    res.setHeader("Set-Cookie", this.cookie(PRE, pre1, 3600));
    const redo = this.auth.hasUsers() ? '<p class="err">حساب مدیر از قبل هست؛ ساختن حساب تازه با این لینک، حساب قبلی و همهٔ نشست‌ها را حذف می‌کند (بازیابی دسترسی).</p>' : "";
    const body = '<div class="center">' + card("ساخت حساب مدیر", redo + "<p class=\"help\">این لینک فقط یک بار کار می‌کند. نام کاربری و رمزی بسازید که فقط خودتان بدانید؛ بعد از آن همهٔ تنظیمات ربات از همین پنل انجام می‌شود.</p>" +
      '<form method="post"><input type="hidden" name="pre" value="' + esc(pre1) + '">' +
      field("username", "نام کاربری", { dir: "ltr", auto: "username", required: true, help: "۳ تا ۳۲ نویسهٔ انگلیسی، عدد یا ‎_ . @ -‎" }) +
      field("password", "رمز", { type: "password", dir: "ltr", auto: "new-password", required: true, help: "دست‌کم ۱۰ نویسه؛ عبارت بلند بهتر از رمز کوتاه پیچیده است." }) +
      field("password2", "تکرار رمز", { type: "password", dir: "ltr", auto: "new-password", required: true }) +
      "<button>ساخت حساب و ورود</button></form>") + "</div>";
    return this.html(res, error ? 400 : 200, layout({ title: "راه‌اندازی پنل", body, error }));
  }
  async login(req, res, url, ck, ip) {
    if (this.auth.session(ck[COOKIE])) return this.redirect(res, "/admin");
    let error = "";
    if (!this.auth.hasUsers()) error = "هنوز حساب مدیری ساخته نشده. روی سرور «zbot admin-link» را بزنید و لینک راه‌اندازی را باز کنید.";
    if (req.method === "POST") {
      const f = await this.body(req);
      if (!this.sameOrigin(req) || !f.pre || !ck[PRE] || !eq(f.pre, ck[PRE])) error = "فرم منقضی شده؛ دوباره امتحان کنید.";
      else {
        const r = await this.auth.login(f.username, f.password, ip);
        if (r.user) {
          const se = this.auth.createSession({ userId: r.user.id, ip, ua: req.headers["user-agent"] });
          this.app.log("web panel: login", r.user.username, ip);
          return this.redirect(res, "/admin", [this.cookie(COOKIE, se.id), this.cookie(PRE, "", 0)]);
        }
        error = r.error;
        this.app.log("web panel: failed login", String(f.username || "").slice(0, 40), ip);
      }
    }
    if (url.searchParams.get("e") === "tg") error = "ورود با تلگرام پذیرفته نشد (فقط ادمین‌های ربات، و فقط وقتی در «امنیت» روشن باشد).";
    const pre1 = ck[PRE] && /^[A-Za-z0-9_-]{20,}$/.test(ck[PRE]) ? ck[PRE] : rnd(24);
    res.setHeader("Set-Cookie", this.cookie(PRE, pre1, 3600));
    const tgOn = this.s.kvGet("web:tg_login", false) && this.app.username && this.cfg.publicUrl;
    const widget = tgOn ? '<p class="help">یا با حساب تلگرام ادمین:</p><script async src="https://telegram.org/js/telegram-widget.js?22" data-telegram-login="' + esc(this.app.username) + '" data-size="large" data-auth-url="' + esc(this.cfg.publicUrl + "/admin/tg-auth") + '" data-request-access="write"></script>' : "";
    const body = '<div class="center">' + card("ورود", '<form method="post"><input type="hidden" name="pre" value="' + esc(pre1) + '">' +
      field("username", "نام کاربری", { dir: "ltr", auto: "username", required: true }) + field("password", "رمز", { type: "password", dir: "ltr", auto: "current-password", required: true }) + "<button>ورود</button></form>" + widget) + "</div>";
    return this.html(res, error && req.method === "POST" ? 401 : 200, layout({ title: "ورود به پنل", body, error }), { tgWidget: !!tgOn });
  }
  async tgAuth(req, res, url, ip) {
    const q = Object.fromEntries(url.searchParams);
    const blocked = this.auth.ipLimit.blocked(ip);
    const id = !blocked && this.s.kvGet("web:tg_login", false) ? this.auth.checkTelegram(q, this.cfg.token) : "";
    if (!id || !this.app.isAdmin(Number(id))) { this.auth.ipLimit.hit(ip); return this.redirect(res, "/admin/login?e=tg"); }
    const se = this.auth.createSession({ tgId: Number(id), ip, ua: req.headers["user-agent"] });
    this.app.log("web panel: telegram login", id, ip);
    return this.redirect(res, "/admin", [this.cookie(COOKIE, se.id)]);
  }

  /* ---------- home: status and the setup wizard ---------- */
  steps() {
    const st = this.runner ? this.runner.status() : { state: this.cfg.token ? "running" : "no_token" };
    return [
      { done: !!this.cfg.token && st.state === "running", title: "توکن ربات", text: st.state === "bad_token" ? "توکن پذیرفته نشد؛ دوباره وارد کنید." : "از ‎@BotFather‎ بگیرید و در صفحهٔ «ربات» بگذارید.", href: "/admin/bot" },
      { done: this.cfg.admins.length > 0, title: "ادمین ربات", text: "به ربات «/start» بدهید و در صفحهٔ «ربات» خودتان را ادمین کنید (یا شناسهٔ عددی را بنویسید).", href: "/admin/bot#admins" },
      { done: this.app.engine.ready(), title: "کلید ترجمه", text: "کلید یکی از سرویس‌ها (مثلاً DeepSeek) را در «کلیدها» بگذارید.", href: "/admin/keys" },
      { done: this.app.stt.ready(), title: "گفتار به متن (اختیاری)", text: "کلید Groq یا OpenAI برای ساخت زیرنویس از ویدیو و صدا.", href: "/admin/keys", optional: true }
    ];
  }
  home(c) {
    const st = this.runner ? this.runner.status() : null, steps = this.steps();
    const need = steps.filter((x) => !x.done && !x.optional).length;
    const stateFa = { no_token: "منتظر توکن", starting: "در حال اتصال…", running: "روشن", bad_token: "توکن نادرست", error: "خطا" };
    let html = "";
    html += card(need ? "راه‌اندازی (" + fa(steps.length - need - steps.filter((x) => x.optional).length) + " از " + fa(steps.filter((x) => !x.optional).length) + ")" : "✅ ربات آماده است",
      '<ol class="steps">' + steps.map((x) => "<li>" + (x.done ? "✅ " : x.optional ? "▫️ " : "⬜ ") + '<a href="' + x.href + '"><b>' + esc(x.title) + "</b></a> — <span class=\"muted\">" + esc(x.text) + "</span></li>").join("") + "</ol>");
    if (st) html += card("وضعیت", "<p>ربات: " + badge(st.state === "running", stateFa[st.state] || st.state) + (st.username ? ' · <a href="https://t.me/' + esc(st.username) + '" rel="noreferrer">@' + esc(st.username) + "</a>" : "") + " · " + (st.mode === "webhook" ? "webhook" : "long polling") + "</p>" + (st.error ? '<p class="err">' + esc(st.error) + "</p>" : "") +
      "<p>ترجمه: " + badge(this.app.engine.ready(), this.app.engine.ready() ? "آماده" : "کلید ندارد") + " · گفتار به متن: " + badge(this.app.stt.ready(), this.app.settings.get("stt_enabled") === false ? "خاموش" : this.app.stt.ready() ? "آماده" : "موتوری آماده نیست") + "</p>" +
      "<p class=\"help\">آدرس API برنامه: <span class=\"mono\">" + esc(this.cfg.publicUrl || "—") + "</span> · Bot API: <span class=\"mono\">" + esc(this.cfg.botApi) + "</span>" + (this.cfg.localApi ? " (فایل تا " + fa(this.cfg.maxDownloadMb) + " مگابایت)" : " (ویدیو و صدا تا ۲۰ مگابایت؛ برای فایل بزرگ‌تر روی سرور: zbot localapi)") + "</p>");
    html += card("آمار", pre(this.app.admin.statsText()));
    return { title: "خانه", body: html };
  }

  /* ---------- bot: token, admins, storage channels, link secret ---------- */
  botPage(c, error, vals) {
    const s = this.s, cfg = this.cfg, src = (k) => ({ panel: "از پنل", env: "از ‎.env‎", "": "" })[runtime.source(cfg, s, k)];
    const st = this.runner ? this.runner.status() : {};
    let html = card("۱. توکن ربات", (cfg.token ? "<p>توکن فعلی: <span class=\"mono\">" + esc(mask(cfg.token)) + "</span> <span class=\"muted\">" + esc(src("bot_token")) + "</span>" + (st.username ? " · ‎@" + esc(st.username) : "") + "</p>" : "<p>هنوز توکنی نیست. در تلگرام به ‎@BotFather‎ بروید، ‎/newbot‎ و توکن را اینجا بچسبانید.</p>") +
      form("/admin/bot", c.sess, '<input type="hidden" name="what" value="token">' + field("token", "توکن تازه", { dir: "ltr", type: "password", placeholder: "123456789:AA…", help: "پیش از ذخیره با getMe بررسی می‌شود. با توکن ربات دیگری، کاربران و اعتبارها همین می‌مانند ولی پیام‌ها از ربات تازه می‌آیند." }), "بررسی و ذخیره"));
    const recent = s.all("SELECT id, username, first_name, last_seen FROM users ORDER BY last_seen DESC LIMIT 8");
    html += '<a id="admins"></a>' + card("۲. ادمین‌های ربات", "<p>ادمین‌ها در تلگرام هم منوی مدیریت دارند و پیام‌های پرداخت و پشتیبانی برایشان می‌آید. " + (cfg.admins.length ? "" : "<b>هنوز ادمینی نیست.</b>") + "</p>" +
      form("/admin/bot", c.sess, '<input type="hidden" name="what" value="admins">' + field("admins", "شناسه‌های عددی تلگرام (با فاصله یا ویرگول)", { dir: "ltr", value: vals && vals.admins != null ? vals.admins : cfg.admins.join(", "), help: src("admin_ids") }), "ذخیره") +
      "<p class=\"help\">آسان‌تر: به ربات " + (st.username ? "‎@" + esc(st.username) + " " : "") + "پیام «/start» بدهید، این صفحه را تازه کنید و کنار نام خودتان «ادمین کن» را بزنید.</p>" +
      table(["کاربر", "شناسه", "آخرین پیام", ""], recent.map((u) => [esc((u.first_name || "") + (u.username ? " @" + u.username : "")), '<span class="mono">' + u.id + "</span>", date(u.last_seen),
        cfg.admins.includes(u.id) ? badge(true, "ادمین") : form("/admin/bot/admin-add", c.sess, '<input type="hidden" name="id" value="' + u.id + '">', "ادمین کن", { cls: "inline" })])));
    html += card("کانال ذخیره و امضای لینک", form("/admin/bot", c.sess, '<input type="hidden" name="what" value="channels">' +
      field("channels", "کانال(های) ذخیرهٔ آپلود برنامه", { dir: "ltr", value: vals && vals.channels != null ? vals.channels : cfg.storageChannels.join(" "), help: "‎-100…‎ یا ‎@username‎؛ ربات باید ادمین کانال باشد. اولی پیش‌فرض است. " + src("storage_channels") }), "ذخیره") +
      form("/admin/bot", c.sess, '<input type="hidden" name="what" value="secret">' + field("secret", "کلید امضای لینک‌های فایل", { dir: "ltr", type: "password", placeholder: mask(cfg.linkSecret), help: "فقط برای جابه‌جایی از ربات آپلودر قدیمی یا برنامه: همان کلید را بگذارید تا لینک‌های قبلی کار کنند. عوض کردنش همهٔ لینک‌های ساخته‌شده را باطل می‌کند. " + src("link_secret") }), "ذخیره", { danger: true }));
    return { title: "ربات", body: html, error };
  }
  async botSave(c) {
    const f = c.form;
    try {
      if (f.what === "token") {
        const t = String(f.token || "").trim();
        if (!runtime.validToken(t)) throw new Error("توکن ربات درست نیست (شکلش 123456:ABC… است).");
        let me;
        try { me = await new Tg({ token: t, base: this.cfg.botApi, fetch: this.app.tg.fetch }).call("getMe", {}, { timeout: 15000 }); }
        catch (e) { throw new Error(e instanceof TgError && e.code === 401 ? "تلگرام این توکن را نپذیرفت (401)." : "تلگرام جواب نداد: " + e.message); }
        runtime.setServer(this.cfg, this.s, "bot_token", t);
        this.app.log("web panel: bot token set (@" + me.username + ")");
        if (this.runner) this.runner.restart();
        return new Redirect("/admin/bot?m=token");
      }
      if (f.what === "admins") { runtime.setServer(this.cfg, this.s, "admin_ids", f.admins); this.afterAdmins(); return new Redirect("/admin/bot?m=admin"); }
      if (f.what === "channels") { runtime.setServer(this.cfg, this.s, "storage_channels", f.channels); return new Redirect("/admin/bot?m=saved"); }
      if (f.what === "secret") { if (!String(f.secret || "").trim()) return new Redirect("/admin/bot"); runtime.setServer(this.cfg, this.s, "link_secret", f.secret); return new Redirect("/admin/bot?m=saved"); }
    } catch (e) { return Object.assign(this.botPage(c, e.message, f), { status: 400 }); }
    return new Redirect("/admin/bot");
  }
  adminAdd(c) {
    const id = Number(c.form.id);
    if (!this.s.user(id)) return new Redirect("/admin/bot");
    runtime.setServer(this.cfg, this.s, "admin_ids", this.cfg.admins.concat([id]));
    this.afterAdmins();
    return new Redirect("/admin/bot?m=admin");
  }
  afterAdmins() { if (this.app.me) this.app.setCommands().catch((e) => this.app.log("setMyCommands:", e.message)); }

  /* ---------- provider keys ---------- */
  keysPage(c, error) {
    const P = this.app.settings.providers(), sc = this.app.settings.get("stt_custom") || {};
    const names = Object.keys(ZLLM.PRESETS);
    let inner = names.map((p) => field("key_" + p, (ZLLM.PRESETS[p].name || p) + (p === "groq" ? " (ترجمه و گفتار به متن)" : p === "openai" ? " (ترجمه و گفتار به متن)" : ""), { dir: "ltr", type: "password", placeholder: P[p] && P[p].key ? "فعلی: " + mask(P[p].key) : "—" }) +
      (P[p] && P[p].key ? '<label class="help"><input type="checkbox" name="del_' + p + '" value="1" style="width:auto"> حذف این کلید</label>' : "")).join("");
    inner += field("custom_base", "سرویس سازگار با OpenAI (custom): آدرس", { dir: "ltr", value: (P.custom && P.custom.base) || "", placeholder: "https://api.example.com/v1" }) +
      field("key_custom", "کلید custom", { dir: "ltr", type: "password", placeholder: P.custom && P.custom.key ? "فعلی: " + mask(P.custom.key) : "—" });
    inner += field("sttcustom_base", "سرور گفتار به متن سفارشی (sttcustom، ‎/audio/transcriptions‎): آدرس", { dir: "ltr", value: sc.base || "", placeholder: "http://whisper:8000/v1" }) +
      field("key_sttcustom", "کلید sttcustom (اختیاری)", { dir: "ltr", type: "password", placeholder: sc.key ? "فعلی: " + mask(sc.key) : "—" });
    const html = card("کلیدهای API", "<p class=\"help\">خانهٔ خالی یعنی «بدون تغییر». چند کلید یک سرویس را با ویرگول جدا کنید (وقتی سهمیهٔ یکی تمام شود، بعدی). کلیدها در پایگاه دادهٔ ربات می‌مانند و بلافاصله به کار می‌روند.</p>" + form("/admin/keys", c.sess, inner, "ذخیرهٔ کلیدها")) +
      card("وضعیت", "<p>ترجمه با مدل پیش‌فرض: " + badge(this.app.engine.ready(), this.app.engine.ready() ? "آماده" : "کلید سرویس مدل پیش‌فرض نیست") + "</p><p>گفتار به متن: " + badge(this.app.stt.ready(), this.app.stt.ready() ? "آماده" : "موتوری آماده نیست") + "</p><p class=\"help\">کدام سرویس برای ترجمه به کار برود: «مدل‌ها»؛ ترتیب موتورهای گفتار به متن: «گفتار به متن».</p>");
    return { title: "کلیدها", body: html, error };
  }
  keysSave(c) {
    const f = c.form, st = this.app.settings, P = Object.assign({}, st.get("providers") || {});
    const clean = (v) => String(v || "").split(/[\s,]+/).filter(Boolean).join(",");
    try {
      for (const p of Object.keys(ZLLM.PRESETS)) {
        if (f["del_" + p]) { delete P[p]; continue; }
        const k = clean(f["key_" + p]); if (k) P[p] = Object.assign({}, P[p], { key: k });
      }
      const cb = String(f.custom_base || "").trim().replace(/\/+$/, ""), ck = clean(f.key_custom);
      if (cb && !/^https?:\/\/[^\s]+$/.test(cb)) throw new Error("آدرس custom باید با http(s):// شروع شود.");
      if (!cb) delete P.custom; else P.custom = { base: cb, key: ck || (P.custom && P.custom.key) || "" };
      if (P.custom && !P.custom.key) throw new Error("سرویس custom کلید لازم دارد.");
      st.set("providers", P);
      const sb = String(f.sttcustom_base || "").trim().replace(/\/+$/, ""), old = st.get("stt_custom") || {};
      if (sb && !/^https?:\/\/[^\s]+$/.test(sb)) throw new Error("آدرس sttcustom باید با http(s):// شروع شود.");
      st.set("stt_custom", sb ? { base: sb, key: clean(f.key_sttcustom) || old.key || "" } : {});
    } catch (e) { return Object.assign(this.keysPage(c, e.message), { status: 400 }); }
    return new Redirect("/admin/keys?m=keys");
  }

  /* ---------- the setting groups of the Telegram panel ---------- */
  groupPage(c, g, error, vals) {
    const keys = Object.keys(EDIT).filter((k) => EDIT[k][1] === g), st = this.app.settings;
    const inner = keys.map((k) => {
      const E = EDIT[k], v = vals && vals[k] != null ? vals[k] : fieldText(k, st.get(k));
      if (BOOL_KEYS.includes(k)) return field(k, E[0], { type: "select", value: vals && vals[k] != null ? vals[k] : st.get(k) ? "on" : "off", options: [["on", "روشن"], ["off", "خاموش"]], help: E[4] });
      if (k === "stt_proofread") { const x = st.get(k); return field(k, E[0], { type: "select", value: vals ? vals[k] : x === true ? "on" : x === false ? "off" : "auto", options: [["auto", "خودکار"], ["on", "روشن"], ["off", "خاموش"]], help: E[4] }); }
      if (k === "price_mode") return field(k, E[0], { type: "select", value: v, options: [["line", "هر خط"], ["kchar", "هر ۱۰۰۰ نویسه"]] });
      if (k === "default_model") return field(k, E[0], { type: "select", value: v, options: this.app.engine.models().map((m) => [m.id, m.title + " (" + m.id + ")"]) });
      const multi = ["packages", "models", "model_prices", "stt_chain", "terms", "support", "welcome"].includes(k);
      return field(k, E[0], { type: multi ? "textarea" : "text", rows: k === "terms" || k === "support" || k === "welcome" ? 6 : 4, value: v, dir: ["terms", "support", "welcome"].includes(k) ? "rtl" : "ltr", help: E[4] });
    }).join("");
    let html = card(GROUPS[g], form("/admin/settings/" + g, c.sess, inner, "ذخیره"));
    if (g === "stt") html += this.sttStatus(c);
    if (g === "models") html += card("", "<p class=\"help\">کلید سرویس‌ها در صفحهٔ <a href=\"/admin/keys\">کلیدها</a> است.</p>");
    return { title: GROUPS[g].replace(/^\S+\s/, ""), body: html, error };
  }
  groupSave(c, g) {
    const keys = Object.keys(EDIT).filter((k) => EDIT[k][1] === g), st = this.app.settings, f = c.form, errs = [], put = {};
    for (const k of keys) {
      if (!(k in f)) continue;
      let raw = String(f[k]).replace(/\r\n/g, "\n");
      if (BOOL_KEYS.includes(k)) raw = raw === "on" ? "on" : "off";
      if (k === "welcome" && !raw.trim()) raw = "-";
      if (k === "force_join" && !raw.trim()) raw = "-";
      if (k === "model_prices" && !raw.trim()) { put[k] = []; continue; }
      try { put[k] = EDIT[k][2](raw); } catch (e) { errs.push("«" + EDIT[k][0] + "»: " + e.message); }
    }
    if (put.default_model && !this.app.engine.models().concat(put.models || []).some((x) => x.id === put.default_model)) errs.push("مدل پیش‌فرض در فهرست مدل‌ها نیست.");
    if (errs.length) return Object.assign(this.groupPage(c, g, errs.join(" · "), f), { status: 400 });
    for (const [k, v] of Object.entries(put)) if (JSON.stringify(v) !== JSON.stringify(st.get(k))) st.set(k, v);
    return new Redirect("/admin/settings/" + g + "?m=saved");
  }
  sttStatus(c) {
    const stt = this.app.stt, local = stt.localModels(), dl = [...stt.downloads.entries()];
    const rows = stt.chain().map((e, i) => [i ? "جایگزین " + fa(i) : "اصلی", '<span class="mono">' + esc(e.svc + " | " + e.model) + "</span>", e.ok ? badge(true, "آماده") : badge(false, e.why)]);
    const want = [...new Set(stt.chain().filter((e) => e.svc === "local").map((e) => e.model))].filter((n) => !stt.hasModel(n) && !stt.downloads.has(n));
    let inner = table(["", "موتور", "وضعیت"], rows);
    inner += "<p>whisper.cpp روی سرور: " + (stt.binOk === false ? "نصب نیست" : stt.binOk ? "نصب است" : "نامعلوم") + "</p>";
    inner += table(["مدل محلی", "حجم", ""], local.map((x) => [esc(x.name), fa(Math.round(x.size / 1048576)) + " MB", form("/admin/stt/model", c.sess, '<input type="hidden" name="act" value="rm"><input type="hidden" name="name" value="' + esc(x.name) + '">', "حذف", { cls: "inline", danger: true })]));
    dl.forEach(([n, x]) => { inner += "<p>⬇️ در حال دانلود " + esc(n) + ": " + fa(Math.round(x.got / 1048576)) + (x.total ? " از " + fa(Math.round(x.total / 1048576)) : "") + " MB</p>"; });
    want.forEach((n) => { inner += form("/admin/stt/model", c.sess, '<input type="hidden" name="act" value="dl"><input type="hidden" name="name" value="' + esc(n) + '">', "دانلود مدل محلی " + n); });
    inner += "<p class=\"help\">large-v3 حدود ۳ گیگ دیسک و ۴ گیگ رم می‌خواهد و روی CPU چند برابر مدت ویدیو طول می‌کشد؛ large-v3-q5_0 حدود ۱ گیگ است. tiny، base و small کیفیت پایینی دارند.</p>";
    return card("وضعیت موتورها", inner);
  }
  sttModel(c) {
    const n = String(c.form.name || ""), stt = this.app.stt;
    if (!S.LOCAL_MODELS.includes(n)) return new Redirect("/admin/settings/stt");
    if (c.form.act === "rm") stt.deleteModel(n);
    else if (c.form.act === "dl" && !stt.hasModel(n) && !stt.downloads.has(n)) this.app.track(stt.downloadModel(n).then(() => this.app.log("model downloaded:", n)).catch((e) => this.app.log("model download failed:", n, e.message)));
    return new Redirect("/admin/settings/stt?m=model");
  }

  /* ---------- users ---------- */
  usersPage(c, error) {
    const q = String(c.url.searchParams.get("q") || "").trim();
    let html = card("جست‌وجو", '<form method="get" action="/admin/users" class="row">' + '<input name="q" dir="ltr" placeholder="شناسهٔ عددی یا ‎@username‎" value="' + esc(q) + '" style="flex:1"><button class="small">جست‌وجو</button></form>');
    if (q) {
      const u = this.app.admin.findUser(q);
      if (!u) html += card("", "<p>کاربر پیدا نشد (کاربر باید یک بار ربات را باز کرده باشد).</p>");
      else {
        const j = this.s.get("SELECT COUNT(*) AS c, COALESCE(SUM(translated),0) AS l FROM jobs WHERE user_id=?", u.id), pp = this.s.get("SELECT COUNT(*) AS c, COALESCE(SUM(stars),0) AS st FROM payments WHERE user_id=? AND status='paid'", u.id);
        html += card("👤 " + ((u.first_name || "") + (u.username ? " @" + u.username : "")),
          "<p>شناسه: <span class=\"mono\">" + u.id + "</span> · اعتبار: <b>" + faNum(u.credits) + "</b> · عضویت: " + date(u.created_at) + " · آخرین بازدید: " + date(u.last_seen) + "</p><p>کارها: " + faNum(j.c) + " (" + faNum(j.l) + " خط) · خرید: " + faNum(pp.c) + " (" + faNum(pp.st) + "⭐)" + (u.banned ? " · " + badge(false, "مسدود") : "") + (u.blocked ? " · ربات را بسته" : "") + "</p>" +
          form("/admin/users/credit", c.sess, '<input type="hidden" name="id" value="' + u.id + '">' + field("amount", "دادن یا گرفتن اعتبار (منفی = کم کردن)", { dir: "ltr", placeholder: "500" }), "اعمال") +
          (this.app.isAdmin(u.id) ? "" : form("/admin/users/ban", c.sess, '<input type="hidden" name="id" value="' + u.id + '"><input type="hidden" name="on" value="' + (u.banned ? 0 : 1) + '">', u.banned ? "رفع مسدودیت" : "مسدود کردن", { danger: !u.banned })));
      }
    }
    const recent = this.s.all("SELECT id, username, first_name, credits, created_at, banned FROM users ORDER BY created_at DESC LIMIT 25");
    html += card("کاربران تازه", table(["کاربر", "شناسه", "اعتبار", "عضویت"], recent.map((u) => ['<a href="/admin/users?q=' + u.id + '">' + esc((u.first_name || "—") + (u.username ? " @" + u.username : "")) + "</a>" + (u.banned ? " ⛔" : ""), '<span class="mono">' + u.id + "</span>", faNum(u.credits), date(u.created_at)])));
    return { title: "کاربران", body: html, error };
  }
  async userCredit(c) {
    const u = this.s.user(Number(c.form.id)), n = Math.round(Number(String(c.form.amount || "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٬,\s]/g, "")));
    if (!u || !Number.isFinite(n) || !n || Math.abs(n) > 1e9) return new Redirect("/admin/users?q=" + (u ? u.id : ""));
    const b = this.s.addCredits(u.id, n, "admin", "web:" + (c.sess.user ? c.sess.user.username : c.sess.tg_id), true);
    if (n > 0 && this.app.me) this.app.send(u.id, "🎁 " + fa(n) + " اعتبار به حساب شما اضافه شد. اعتبار فعلی: " + fa(b)).catch(() => {});
    return new Redirect("/admin/users?m=credit&q=" + u.id);
  }
  userBan(c) {
    const u = this.s.user(Number(c.form.id));
    if (u && !this.app.isAdmin(u.id)) this.s.run("UPDATE users SET banned=? WHERE id=?", c.form.on === "1" ? 1 : 0, u.id);
    return new Redirect("/admin/users?m=ban&q=" + (u ? u.id : ""));
  }

  /* ---------- payments ---------- */
  paymentsPage(c, error) {
    const rows = this.s.all("SELECT p.*, u.username FROM payments p LEFT JOIN users u ON u.id=p.user_id ORDER BY p.id DESC LIMIT 50");
    const html = card("آخرین پرداخت‌ها", table(["تاریخ", "کاربر", "Stars", "اعتبار", "وضعیت", ""], rows.map((p) => [date(p.created_at), '<a href="/admin/users?q=' + p.user_id + '">' + esc(p.username ? "@" + p.username : p.user_id) + "</a>", faNum(p.stars) + "⭐", faNum(p.credits),
      p.status === "refunded" ? "بازپرداخت‌شده" : "پرداخت‌شده",
      p.status === "paid" ? form("/admin/payments/refund", c.sess, '<input type="hidden" name="id" value="' + p.id + '"><label class="help"><input type="checkbox" name="sure" value="1" style="width:auto" required> مطمئنم</label>', "بازپرداخت", { cls: "inline", danger: true }) : ""])) +
      "<p class=\"help\">بازپرداخت: Stars به کاربر برمی‌گردد و همان مقدار اعتبار از حسابش کم می‌شود (ممکن است منفی شود).</p>");
    return { title: "پرداخت‌ها", body: html, error };
  }
  async refund(c) {
    const p = this.s.get("SELECT * FROM payments WHERE id=?", Number(c.form.id));
    if (!p || c.form.sure !== "1") return new Redirect("/admin/payments");
    try {
      const r = await this.app.billing.refund(p.charge_id, "web");
      this.app.send(r.user_id, "↩️ " + fa(r.stars) + " Stars به شما برگشت داده شد و " + fa(r.credits) + " اعتبار از حسابتان کم شد.").catch(() => {});
    } catch (e) {
      return Object.assign(this.paymentsPage(c, "بازپرداخت نشد: " + (e.code === "DONE" ? "قبلاً بازپرداخت شده." : e.desc || e.message)), { status: 400 });
    }
    return new Redirect("/admin/payments?m=refund");
  }

  /* ---------- broadcast (text) ---------- */
  broadcastPage(c, error) {
    const n = this.s.get("SELECT COUNT(*) AS n FROM users WHERE blocked=0 AND banned=0").n, a = this.app.admin, last = a.lastBroadcast;
    const html = card("پیام همگانی", (a.bcRunning ? '<p class="ok">یک پیام همگانی در حال ارسال است…</p>' : "") + (last ? "<p class=\"help\">آخرین ارسال (" + date(last.at) + "): " + faNum(last.ok) + " رسید · " + faNum(last.gone) + " ربات را بسته بودند · " + faNum(last.fail) + " خطا</p>" : "") +
      form("/admin/broadcast", c.sess, field("text", "متن پیام (برای " + faNum(n) + " کاربر)", { type: "textarea", rows: 6, dir: "rtl" }) + '<label class="help"><input type="checkbox" name="sure" value="1" style="width:auto" required> برای همه فرستاده شود</label>', "ارسال") +
      "<p class=\"help\">برای عکس، فایل یا پیام قالب‌دار، از منوی مدیریت در خود ربات «📣 پیام همگانی» را بزنید.</p>");
    return { title: "پیام همگانی", body: html, error };
  }
  broadcastSend(c) {
    const text = String(c.form.text || "").trim();
    if (!text || c.form.sure !== "1") return Object.assign(this.broadcastPage(c, "متن خالی است."), { status: 400 });
    if (text.length > 4000) return Object.assign(this.broadcastPage(c, "متن بیش از ۴۰۰۰ نویسه است."), { status: 400 });
    if (!this.app.me) return Object.assign(this.broadcastPage(c, "ربات هنوز روشن نیست."), { status: 400 });
    if (this.app.admin.bcRunning) return Object.assign(this.broadcastPage(c, "یک پیام همگانی در حال ارسال است."), { status: 409 });
    this.app.track(this.app.admin.broadcastWith(this.cfg.admins[0] || 0, (id) => this.app.tg.call("sendMessage", { chat_id: id, text, disable_web_page_preview: true })));
    return new Redirect("/admin/broadcast?m=bc");
  }

  /* ---------- app connection keys ---------- */
  apiKeysPage(c, extra) {
    const rows = this.s.all("SELECT * FROM api_keys ORDER BY id DESC LIMIT 30");
    let html = extra || "";
    html += card("ساخت کلید تازه", this.cfg.publicUrl ? form("/admin/apikeys/new", c.sess, field("label", "نام اتصال", { placeholder: "مثلاً گوشی من" }), "ساخت کلید") : '<p class="err">آدرس عمومی (DOMAIN در ‎.env‎) تنظیم نشده.</p>');
    html += card("کلیدها", table(["نام", "ساخت", "آخرین استفاده", ""], rows.map((k) => [esc(k.label || "بی‌نام") + (k.revoked ? " " + badge(false, "باطل") : ""), date(k.created_at), date(k.last_used),
      k.revoked ? "" : form("/admin/apikeys/revoke", c.sess, '<input type="hidden" name="id" value="' + k.id + '">', "باطل کردن", { cls: "inline", danger: true })])));
    return { title: "اتصال برنامه", body: html };
  }
  apiKeyNew(c) {
    const pub = this.cfg.publicUrl;
    if (!pub) return new Redirect("/admin/apikeys");
    const label = (String(c.form.label || "").trim() || "برنامه " + new Date().toISOString().slice(0, 10)).slice(0, 40);
    const key = connect.newKey();
    const owner = this.cfg.admins[0] || (c.sess.tg_id || 0);
    if (owner && !this.s.user(owner)) this.s.touchUser({ id: owner });
    this.s.run("INSERT INTO api_keys(hash,label,owner_id,created_at) VALUES(?,?,?,?)", connect.hashKey(key), label, owner, nowS());
    const code = connect.encodeConn(pub, key, label), png = qrPng(code);
    const shown = card("✅ کلید «" + label + "» ساخته شد", "<p>این کلید فقط همین یک بار نشان داده می‌شود. کد اتصال را در برنامه (تنظیمات › تلگرام › اتصال به ربات) بچسبانید یا QR را اسکن کنید.</p>" +
      "<label>کد اتصال</label>" + pre(code) + "<label>Base URL</label>" + pre(pub) + "<label>API key</label>" + pre(key) + (png ? '<p><img class="qr" alt="QR" src="data:image/png;base64,' + png.toString("base64") + '"></p>' : "") +
      (owner ? "" : '<p class="err">هنوز ادمینی تعریف نشده؛ ترجمه از راه API از اعتبار ادمین اول کم می‌شود.</p>'));
    return Object.assign(this.apiKeysPage(c, shown), { title: "اتصال برنامه" });
  }
  apiKeyRevoke(c) { this.s.run("UPDATE api_keys SET revoked=1 WHERE id=?", Number(c.form.id)); return new Redirect("/admin/apikeys?m=revoked"); }

  /* ---------- file links ---------- */
  linksPage(c, error) {
    const html = card("لینک‌های فایل", pre(this.app.uploader.statsText())) +
      card("باطل یا فعال کردن یک لینک", form("/admin/links", c.sess, field("link", "لینک ‎t.me/…?start=…‎ یا کد آن", { dir: "ltr" }) + field("act", "کار", { type: "select", value: "revoke", options: [["revoke", "باطل کردن"], ["unrevoke", "فعال کردن دوباره"]] }), "انجام")) +
      card("", "<p class=\"help\">عضویت اجباری، حذف خودکار، جلوگیری از فوروارد و مهلت لینک‌ها: <a href=\"/admin/settings/links\">تنظیمات لینک</a>.</p>");
    return { title: "لینک فایل", body: html, error };
  }
  linksSave(c) {
    const code = links.codeFromText(c.form.link);
    if (!code || !links.parseCode(this.cfg.linkSecret, code, 0)) return Object.assign(this.linksPage(c, "لینک یا کد معتبر نیست (یا با کلید امضای دیگری ساخته شده)."), { status: 400 });
    this.app.uploader.setRevoked(code, c.form.act !== "unrevoke", 0);
    return new Redirect("/admin/links?m=link");
  }

  /* ---------- backups (VACUUM INTO, a consistent copy while the bot runs) ---------- */
  backups() {
    try { return fs.readdirSync(this.backupDir).filter((f) => /^bot-[\w-]+\.db$/.test(f)).map((f) => { const st = fs.statSync(path.join(this.backupDir, f)); return { name: f, size: st.size, at: Math.floor(st.mtimeMs / 1000) }; }).sort((a, b) => b.at - a.at); } catch { return []; }
  }
  backupsPage(c, error) {
    const html = card("پشتیبان پایگاه داده", "<p class=\"help\">پشتیبان همهٔ کاربران، اعتبارها، پرداخت‌ها، تنظیمات و کلیدها را دارد؛ جای امنی نگهش دارید. بازگردانی روی سرور: <span class=\"mono\">zbot restore</span> (پشتیبان کامل با ‎.env‎: <span class=\"mono\">zbot backup</span>).</p>" +
      form("/admin/backups/new", c.sess, "", "ساخت پشتیبان تازه") +
      table(["فایل", "حجم", "زمان", "", ""], this.backups().map((b) => ['<span class="mono">' + esc(b.name) + "</span>", fa((b.size / 1048576).toFixed(1)) + " MB", date(b.at), '<a href="/admin/backups/dl/' + encodeURIComponent(b.name) + '">دانلود</a>',
        form("/admin/backups/delete", c.sess, '<input type="hidden" name="name" value="' + esc(b.name) + '">', "حذف", { cls: "inline", danger: true })])));
    return { title: "پشتیبان", body: html, error };
  }
  backupNew() {
    fs.mkdirSync(this.backupDir, { recursive: true });
    const name = "bot-" + new Date().toISOString().replace(/[:T]/g, "-").replace(/\..*$/, "") + ".db", out = path.join(this.backupDir, name);
    if (fs.existsSync(out)) fs.unlinkSync(out);
    this.s.db.prepare("VACUUM INTO ?").run(out);
    try { fs.chmodSync(out, 0o600); } catch { /* ok */ }
    return new Redirect("/admin/backups?m=backup");
  }
  backupFile(name) { return /^bot-[\w-]+\.db$/.test(name) ? path.join(this.backupDir, name) : null; }
  backupDelete(c) { const f = this.backupFile(String(c.form.name || "")); if (f) { try { fs.unlinkSync(f); } catch { /* gone */ } } return new Redirect("/admin/backups?m=deleted"); }
  backupDownload(c, name) {
    const f = this.backupFile(name);
    if (!f || !fs.existsSync(f)) return null;
    this.headers(c.res);
    c.res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": fs.statSync(f).size, "Content-Disposition": "attachment; filename=\"" + name + "\"" });
    fs.createReadStream(f).pipe(c.res);
    return undefined;
  }

  /* ---------- update: the host's updater (installed by install.sh as a systemd path unit) pulls the new image ---------- */
  readJson(f) { try { return JSON.parse(fs.readFileSync(path.join(this.dataDir, f), "utf8")); } catch { return null; } }
  updatePage(c, error) {
    const up = this.readJson("updater.json"), st = this.readJson("update-status.json"), pending = fs.existsSync(path.join(this.dataDir, "update-request"));
    let inner = "<p>نسخهٔ فعلی: <span class=\"mono\">" + esc(process.env.ZBOT_VERSION || "نامعلوم") + "</span></p>";
    if (st) inner += "<p>آخرین به‌روزرسانی: " + date(st.at) + " · " + (st.ok ? badge(true, "موفق") : badge(false, "ناموفق")) + (st.image ? " · <span class=\"mono\">" + esc(String(st.image).slice(0, 90)) + "</span>" : "") + (st.message ? "<br><span class=\"muted\">" + esc(String(st.message).slice(0, 300)) + "</span>" : "") + "</p>";
    if (!up) inner += '<p class="err">به‌روزرسان سرور نصب نیست (نصب قدیمی یا سرور بدون systemd). روی سرور: <span class="mono">zbot update</span> — یا خط نصب را یک بار دیگر اجرا کنید تا این دکمه فعال شود.</p>';
    else if (pending) inner += '<p class="ok">درخواست به‌روزرسانی ثبت شده و در انتظار اجراست…</p>';
    else inner += form("/admin/update", c.sess, "<p class=\"help\">آخرین ایمیج ربات گرفته و ربات دوباره روشن می‌شود (حدود یک دقیقه قطعی). کارهای در حال اجرا ناموفق و اعتبارشان برگشت داده می‌شود. تنظیمات و داده‌ها می‌مانند.</p>" + '<label class="help"><input type="checkbox" name="sure" value="1" style="width:auto" required> به‌روزرسانی کن</label>', "به‌روزرسانی ربات");
    return { title: "به‌روزرسانی", body: card("به‌روزرسانی ربات", inner), error };
  }
  updateRequest(c) {
    if (c.form.sure !== "1" || !this.readJson("updater.json")) return new Redirect("/admin/update");
    const f = path.join(this.dataDir, "update-request");
    if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ at: nowS(), by: c.sess.user ? c.sess.user.username : "tg:" + c.sess.tg_id }) + "\n", { mode: 0o644 });
    this.app.log("web panel: update requested");
    return new Redirect("/admin/update?m=update");
  }

  /* ---------- security ---------- */
  securityPage(c, error) {
    const n = this.s.get("SELECT COUNT(*) AS n FROM web_sessions").n, tg = this.s.kvGet("web:tg_login", false);
    let html = "";
    if (c.sess.user) html += card("تغییر رمز", form("/admin/security", c.sess, '<input type="hidden" name="what" value="pw">' + field("old", "رمز فعلی", { type: "password", dir: "ltr", auto: "current-password" }) + field("pw", "رمز تازه", { type: "password", dir: "ltr", auto: "new-password", help: "دست‌کم ۱۰ نویسه" }) + field("pw2", "تکرار رمز تازه", { type: "password", dir: "ltr", auto: "new-password" }), "تغییر رمز"));
    html += card("ورود با تلگرام", "<p class=\"help\">ادمین‌های ربات با دکمهٔ «Log in with Telegram» در صفحهٔ ورود وارد می‌شوند. پیش از روشن کردن، در ‎@BotFather‎ دستور ‎/setdomain‎ را برای ربات بزنید و دامنهٔ " + esc((this.cfg.publicUrl || "").replace(/^https?:\/\//, "") || "—") + " را بدهید.</p>" +
      form("/admin/security", c.sess, '<input type="hidden" name="what" value="tg">' + field("tg", "ورود با تلگرام", { type: "select", value: tg ? "on" : "off", options: [["off", "خاموش"], ["on", "روشن"]] }), "ذخیره"));
    html += card("نشست‌ها", "<p>" + faNum(n) + " نشست باز.</p>" + form("/admin/security", c.sess, '<input type="hidden" name="what" value="out">', "خروج همهٔ نشست‌ها (از جمله همین)", { danger: true }) +
      "<p class=\"help\">رمز را فراموش کردید؟ روی سرور <span class=\"mono\">zbot admin-link</span> لینک راه‌اندازی تازه می‌دهد.</p>");
    return { title: "امنیت", body: html, error };
  }
  async securitySave(c) {
    const f = c.form;
    if (f.what === "pw" && c.sess.user) {
      try { await this.auth.changePassword(c.sess.user.id, f.old, f.pw, f.pw2); } catch (e) { return Object.assign(this.securityPage(c, e.message), { status: 400 }); }
      return this.redirect(c.res, "/admin/login", [this.cookie(COOKIE, "", 0)]);
    }
    if (f.what === "tg") { this.s.kvSet("web:tg_login", f.tg === "on"); return new Redirect("/admin/security?m=sec"); }
    if (f.what === "out") { this.auth.destroyAll(); return this.redirect(c.res, "/admin/login", [this.cookie(COOKIE, "", 0)]); }
    return new Redirect("/admin/security");
  }
}

module.exports = { Panel, fieldText, clientIp, COOKIE, PRE };
