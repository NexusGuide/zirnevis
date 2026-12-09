// node --test tests/bot-admins.test.js — phase 4C: several admins with roles and permissions (admins.js), permissions
// enforced on every panel page, JSON route and Telegram admin action (deny by default; every registered route and
// callback has a rule), per-admin panel login with a one-time code / link from the bot, two-step verification (TOTP,
// RFC 6238) with hashed recovery codes, invites, the full audit log (who, source, IP / browser, diff, Jalali, CSV,
// append-only, retention) and which admin decided a receipt or made a broadcast.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const T = require("../bot/src/totp");
const PERM = require("../bot/src/web/perms");
const ADM = require("../bot/src/admin");
const { PERMS } = require("../bot/src/admins");
const { Api } = require("../bot/src/api");
const { makeApp, msg, cb, ADMIN, USER } = require("./bot-fixtures");

const SRC = path.join(__dirname, "..", "bot", "src");
const SYS = { actor: "system" };
const SUPPORT = 3000, FIN = 3001;
const csrfOf = (html) => (/name="csrf" value="([^"]+)"/.exec(html) || [])[1];
const preOf = (html) => (/name="pre" value="([^"]+)"/.exec(html) || [])[1];
const nav = (html) => (/<nav class="side-nav">([\s\S]*?)<\/nav>/.exec(html) || [])[1] || "";
const main = (html) => (/<main[^>]*>([\s\S]*?)<\/main>/.exec(html) || [])[1] || html;
const audit = (app, action) => app.store.all("SELECT * FROM admin_audit WHERE action=? ORDER BY id", action);

class Client {
  constructor(base) { this.base = base; this.jar = {}; }
  hd(x) { return Object.assign({ Cookie: this.ck() }, this.ua ? { "User-Agent": this.ua } : {}, x || {}); }
  ck() { return Object.entries(this.jar).map(([k, v]) => k + "=" + v).join("; "); }
  take(res) { for (const c of res.headers.getSetCookie()) { const [kv, ...attrs] = c.split(";"); const i = kv.indexOf("="); const k = kv.slice(0, i), v = kv.slice(i + 1); if (/max-age=0/i.test(attrs.join(";"))) delete this.jar[k]; else this.jar[k] = v; } }
  async get(p) { const r = await fetch(this.base + p, { headers: this.hd(), redirect: "manual" }); this.take(r); return { status: r.status, loc: r.headers.get("location"), text: await r.text(), headers: r.headers }; }
  async post(p, form) { const r = await fetch(this.base + p, { method: "POST", redirect: "manual", body: new URLSearchParams(form).toString(), headers: this.hd({ "Content-Type": "application/x-www-form-urlencoded", Origin: this.base }) }); this.take(r); return { status: r.status, loc: r.headers.get("location"), text: await r.text() }; }
  async api(method, p, body, csrf) { const r = await fetch(this.base + p, { method, headers: this.hd({ "X-CSRF": csrf || "", "Content-Type": "application/json", Origin: this.base }), body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json() }; }
}
async function serve(app) { const api = new Api(app), a = await api.listen(0, "127.0.0.1"); return { api, base: "http://127.0.0.1:" + a.port, close: () => api.close() }; }
function sessionClient(api, base, o) { const se = api.panel.auth.createSession(o), c = new Client(base); c.jar["__Host-zb_s"] = se.id; c.csrf = se.csrf; return c; }

/* ---------- TOTP ---------- */
test("TOTP: RFC 6238 / 4226 vectors, ±1 step, a code works once, base32, otpauth URI, recovery codes are hashed and single-use", () => {
  const key = Buffer.from("12345678901234567890");
  /* RFC 6238 appendix B (SHA-1, 8 digits) and RFC 4226 appendix D (HOTP, 6 digits) */
  assert.equal(T.hotp(key, Math.floor(59 / 30), 8), "94287082");
  assert.equal(T.hotp(key, Math.floor(1111111109 / 30), 8), "07081804");
  assert.equal(T.hotp(key, Math.floor(1234567890 / 30), 8), "89005924");
  assert.equal(T.hotp(key, Math.floor(20000000000 / 30), 8), "65353130");
  assert.deepEqual([0, 1, 9].map((c) => T.hotp(key, c)), ["755224", "287082", "520489"]);
  const sec = T.b32encode(key);
  assert.equal(sec, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"); assert.deepEqual(T.b32decode(sec), key);
  const now = 1700000000000, code = T.totp(sec, now);
  assert.ok(T.verify(sec, code, { now })); assert.ok(T.verify(sec, T.totp(sec, now - 30000), { now }), "one step of drift");
  assert.equal(T.verify(sec, T.totp(sec, now - 90000), { now }), 0, "three steps back is refused");
  const step = T.verify(sec, code, { now });
  assert.equal(T.verify(sec, code, { now, lastStep: step }), 0, "a used code is refused");
  assert.ok(T.verify(sec, code.replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]), { now }), "Persian digits");
  assert.equal(T.verify(sec, "12345", { now }), 0);
  assert.match(T.uri(T.newSecret(), "owner", "Zirnevis"), /^otpauth:\/\/totp\/Zirnevis%3Aowner\?secret=[A-Z2-7]{32}&issuer=Zirnevis&algorithm=SHA1&digits=6&period=30$/);
  const rc = T.newRecovery();
  assert.equal(rc.codes.length, 10); assert.ok(rc.hashes.every((h) => /^[0-9a-f]{64}$/.test(h)));
  assert.ok(!rc.hashes.includes(rc.codes[0]), "only hashes are stored");
  const left = T.useRecovery(rc.hashes, rc.codes[3].toUpperCase());
  assert.equal(left.length, 9); assert.equal(T.useRecovery(left, rc.codes[3]), null, "once");
});

/* ---------- admins, roles, permissions ---------- */
test("admins: the owner from ADMIN_IDS always has everything and stays; roles and custom sets; nobody grants what they lack; invites; every change audited", async () => {
  const { app, tg } = makeApp();
  const A = app.admins;
  assert.equal(A.ownerId(), ADMIN); assert.equal(A.row(ADMIN).role, "owner");
  assert.equal(A.permsOf(ADMIN).size, PERMS.length); assert.equal(A.permsOf(USER).size, 0);
  await app.handleUpdate(msg(SUPPORT, "/start"));
  A.add(SUPPORT, { role: "support", name: "سارا" }, { actor: "tg:" + ADMIN, adminId: ADMIN, source: "bot" });
  assert.deepEqual(app.cfg.admins, [ADMIN, SUPPORT]); assert.deepEqual(app.store.kvGet("srv:admin_ids"), [ADMIN, SUPPORT]);
  assert.ok(app.can(SUPPORT, "tickets.reply")); assert.ok(!app.can(SUPPORT, "wallet.adjust")); assert.ok(!app.can(SUPPORT, "admins.manage"));
  const add = audit(app, "admin.add").pop();
  assert.equal(add.admin_id, ADMIN); assert.equal(add.source, "bot"); assert.equal(JSON.parse(add.after).role, "support");
  /* the owner cannot be removed or demoted; a manual list without the owner keeps the owner */
  assert.throws(() => A.remove(ADMIN, SYS), /مالک ربات حذف نمی‌شود/);
  assert.throws(() => A.update(ADMIN, { role: "support" }, SYS), /مالک/);
  A.setList([SUPPORT], SYS);
  assert.deepEqual(app.cfg.admins.sort(), [ADMIN, SUPPORT].sort());
  /* a support admin with admins.manage cannot hand out wallet.adjust */
  A.update(SUPPORT, { role: "support", custom: true, perms: ["users.view", "admins.manage", "tickets.reply"] }, SYS);
  assert.ok(app.can(SUPPORT, "admins.manage")); assert.ok(!app.can(SUPPORT, "users.edit"), "a custom set replaces the role's");
  const sup = { actor: "tg:" + SUPPORT, adminId: SUPPORT };
  assert.throws(() => A.add(FIN, { role: "finance" }, sup), /خودتان ندارید/);
  assert.throws(() => A.update(SUPPORT, { role: "admin" }, sup), /خودتان/);
  A.add(FIN, { role: "support", custom: true, perms: ["users.view"] }, sup);
  assert.deepEqual([...A.permsOf(FIN)], ["users.view"]);
  assert.throws(() => A.saveRole({ id: "owner", title: "x", perms: [] }, sup), /خودتان ندارید|مالک/);
  /* roles: predefined ones are edited, not deleted; a custom one is deleted when unused */
  A.saveRole({ id: "finance", title: "حسابداری", perms: ["reports.view", "receipts.review"] }, SYS);
  assert.deepEqual(A.role("finance").perms, ["reports.view", "receipts.review"]);
  assert.throws(() => A.deleteRole("finance", SYS), /حذف نمی‌شوند/);
  A.saveRole({ id: "night", title: "شیفت شب", perms: ["tickets.reply"] }, SYS);
  A.update(FIN, { role: "night" }, SYS);
  assert.throws(() => A.deleteRole("night", SYS), /ادمین دارد/);
  A.update(FIN, { role: "support" }, SYS); A.deleteRole("night", SYS);
  assert.throws(() => A.saveRole({ id: "x y", title: "a", perms: [] }, SYS), /شناسهٔ نقش/);
  assert.throws(() => A.saveRole({ id: "bad", title: "a", perms: ["root.all"] }, SYS), /ناشناخته/);
  /* removing an admin ends their panel sessions */
  const auth = new (require("../bot/src/web/auth").WebAuth)(app.store);
  auth.createSession({ tgId: FIN });
  A.remove(FIN, SYS);
  assert.ok(!app.isAdmin(FIN)); assert.equal(app.store.get("SELECT COUNT(*) AS n FROM web_sessions WHERE tg_id=?", FIN).n, 0);
  assert.equal(A.row(FIN).status, "removed");
  for (const a of ["admin.update", "admin.remove", "role.save", "role.delete"]) assert.ok(audit(app, a).length, a);

  /* invite: one-time, before the gates, the role it carries */
  app.settings.set("approval_mode", true);
  const inv = A.createInvite({ role: "finance" }, SYS);
  assert.match(inv.payload, /^adm_[A-Za-z0-9_-]{24}$/);
  assert.equal(app.store.get("SELECT code_hash FROM admin_invites WHERE id=?", inv.id).code_hash.length, 64, "only the hash is stored");
  tg.calls.length = 0;
  await app.handleUpdate(msg(4000, "/start " + inv.payload));
  assert.ok(app.isAdmin(4000)); assert.equal(A.row(4000).role, "finance");
  assert.match(tg.last("sendMessage").params.text, /ادمین ربات شدید/);
  assert.equal(app.store.user(4000).src, "admin-invite", "the code is not kept as the user's source");
  await app.handleUpdate(msg(4001, "/start " + inv.payload));
  assert.ok(!app.isAdmin(4001)); assert.match(tg.last("sendMessage").params.text, /معتبر نیست/);
  const inv2 = A.createInvite({ role: "support" }, SYS); A.revokeInvite(inv2.id, SYS);
  assert.equal(A.redeem(4002, inv2.payload.slice(4)).ok, false);
  const addInv = audit(app, "admin.add").pop();
  assert.equal(addInv.admin_id, 4000); assert.match(addInv.actor, /^invite:/);
});

/* ---------- every route and action has a rule ---------- */
function routesOf(file) {
  const s = fs.readFileSync(path.join(SRC, "web", file), "utf8"), out = [];
  for (const m of s.matchAll(/p === "(\/admin[^"]*)"(\)?\s*&&\s*(!?)get)?/g)) out.push({ path: m[1], methods: m[3] === "!" ? ["POST"] : m[2] ? ["GET"] : ["GET", "POST"] });
  for (const m of s.matchAll(/\/\^(\\\/admin[^$]*)\$\/\.exec\(p\)/g)) {
    const sample = m[1].replace(/\\\//g, "/").replace(/\((?:[^()]|\([^()]*\))*\)/g, (g) => /\\d/.test(g) ? "1" : /2fa/.test(g) ? "2fa/begin" : /\\w\+\)$/.test(g) && !/[.-]/.test(g) ? "other" : /\\w\.-/.test(g) ? "bot-1.db" : /a-z\]\[a-z0-9_-\]/.test(g) ? "deepseek" : "j1abc").replace(/\\(.)/g, "$1");
    out.push({ path: sample, methods: ["GET", "POST"], any: true });
  }
  return out;
}
const PRE_SESSION = /^\/admin\/(login|setup\/|tg-auth|static\/)/;
test("permissions: every panel page / form and every JSON route has a rule (deny by default); every Telegram admin command, button and pending answer too", () => {
  const files = fs.readdirSync(path.join(SRC, "web")).filter((f) => /^(panel|pages-.*)\.js$/.test(f));
  const routes = files.flatMap(routesOf).filter((r) => !PRE_SESSION.test(r.path) && r.path !== "/admin/login");
  assert.ok(routes.length > 90, "found " + routes.length + " routes");
  const missing = routes.filter((r) => (r.any ? !r.methods.some((m) => PERM.pagePerm(m, r.path)) : !r.methods.every((m) => PERM.pagePerm(m, r.path))));
  assert.deepEqual(missing.map((r) => r.methods.join("|") + " " + r.path), [], "routes without a permission rule");
  for (const g of Object.keys(require("../bot/src/admin").GROUPS)) assert.ok(PERM.pagePerm("GET", "/admin/settings/" + g), "settings group " + g);
  assert.equal(PERM.pagePerm("GET", "/admin/nope"), null); assert.equal(PERM.pagePerm("GET", "/admin/settings/nope"), null);
  const { Panel } = require("../bot/src/web/panel");
  void Panel;
  const api = Object.keys(require("../bot/src/web/pages-p1").API).concat(Object.keys(require("../bot/src/web/pages-p2").API), Object.keys(require("../bot/src/web/pages-p3").API), Object.keys(require("../bot/src/web/pages-conf").API),
    Object.keys(require("../bot/src/web/pages-p4").API), Object.keys(require("../bot/src/web/pages-p4b").API), Object.keys(require("../bot/src/web/pages-p4c").API), ["GET /api/admin/health"]);
  assert.deepEqual(api.filter((k) => !PERM.API[k]), [], "JSON routes without a permission");
  for (const v of Object.values(PERM.API).concat(PERM.PAGES.map((r) => r[2]), Object.values(PERM.GROUP_PERM))) assert.ok(v === "any" || PERMS.includes(v), v);
  /* Telegram: the a:… buttons, the commands and the answers the admin menu waits for */
  const a = fs.readFileSync(path.join(SRC, "admin.js"), "utf8");
  const acts = [...new Set([...a.matchAll(/act === "(\w+)"/g)].map((m) => m[1]))];
  assert.ok(acts.length > 30);
  assert.deepEqual(acts.filter((x) => !ADM.cbPerm(x, x === "g" ? "price" : x === "e" ? "price_per_line" : "1")), [], "buttons without a permission");
  const cmds = [...new Set([...a.matchAll(/cmd === "(\/\w+)"/g)].map((m) => m[1]))];
  assert.deepEqual(cmds.filter((x) => !ADM.CMD_PERMS[x]), [], "commands without a permission");
  const kinds = [...new Set([...a.matchAll(/kind === "(adm_\w+)"/g), ...fs.readFileSync(path.join(SRC, "paybot.js"), "utf8").matchAll(/kind: "(adm_\w+)"/g), ...a.matchAll(/kind: "(adm_\w+)"/g)].map((m) => m[1]))];
  assert.deepEqual(kinds.filter((k) => !ADM.statePerm({ kind: k, key: "price_per_line" })), [], "pending answers without a permission");
  for (const v of Object.values(ADM.CB_PERMS).concat(Object.values(ADM.CMD_PERMS), Object.values(ADM.STATE_PERMS))) assert.ok(v === "any" || PERMS.includes(v), v);
  assert.equal(ADM.cbPerm("zz"), null); assert.equal(ADM.cbPerm("g", "nope"), null);
});

/* ---------- the panel enforces them ---------- */
test("panel: a support admin sees only their sections; 403 pages and JSON in Persian; the owner sees everything; a removed admin's session ends", async () => {
  const { app } = makeApp();
  for (const u of [SUPPORT, USER]) await app.handleUpdate(msg(u, "/start"));
  app.admins.add(SUPPORT, { role: "support" }, SYS);
  const S = await serve(app);
  try {
    const sup = sessionClient(S.api, S.base, { tgId: SUPPORT }), own = sessionClient(S.api, S.base, { tgId: ADMIN });
    let r = await sup.get("/admin");
    assert.equal(r.status, 200);
    assert.match(nav(r.text), /href="\/admin\/users"/); assert.match(nav(r.text), /href="\/admin\/tickets"/);
    assert.doesNotMatch(nav(r.text), /href="\/admin\/backups"/); assert.doesNotMatch(nav(r.text), /href="\/admin\/admins"/); assert.doesNotMatch(nav(r.text), /href="\/admin\/providers"/);
    assert.match(r.text, /پشتیبانی/, "the role in the sidebar");
    assert.equal((await sup.get("/admin/users")).status, 200);
    assert.equal((await sup.get("/admin/users/" + USER)).status, 200);
    for (const p of ["/admin/backups", "/admin/admins", "/admin/audit", "/admin/providers", "/admin/settings/pay", "/admin/bot", "/admin/finance.csv", "/admin/nope"]) {
      r = await sup.get(p);
      assert.equal(r.status, 403, p); assert.match(r.text, /دسترسی ندارید/, p);
    }
    const csrf = csrfOf((await sup.get("/admin/users/" + USER)).text);
    r = await sup.post("/admin/users/credit", { csrf, id: String(USER), amount: "500" });
    assert.equal(r.status, 403);
    const before = app.store.user(USER).credits;
    r = await sup.post("/admin/users/tags", { csrf, id: String(USER), tags: "vip" });
    assert.equal(r.status, 303);
    assert.equal(app.store.user(USER).credits, before);
    r = await sup.api("GET", "/api/admin/audit", null, sup.csrf);
    assert.equal(r.status, 403); assert.equal(r.json.error, "forbidden"); assert.match(r.json.message, /دسترسی ندارید/);
    r = await sup.api("POST", "/api/admin/wallet/adjust", { user: USER, amount: 1000, reason: "x" }, sup.csrf);
    assert.equal(r.status, 403);
    r = await sup.api("GET", "/api/admin/users", null, sup.csrf);
    assert.equal(r.status, 200);
    r = await sup.api("GET", "/api/admin/me", null, sup.csrf);
    assert.equal(r.json.admin.id, SUPPORT); assert.ok(r.json.admin.perms.includes("tickets.reply")); assert.ok(!r.json.admin.perms.includes("audit.view"));
    /* the owner: everything, an unknown page is a 404 */
    for (const p of ["/admin/backups", "/admin/admins", "/admin/audit", "/admin/settings/admins", "/admin/admins/" + SUPPORT]) assert.equal((await own.get(p)).status, 200, p);
    assert.equal((await own.get("/admin/nope")).status, 404);
    /* the owner changes the role → the support admin's page follows at once; removing them ends the session */
    const oc = csrfOf((await own.get("/admin/admins/" + SUPPORT)).text);
    r = await own.post("/admin/admins/save", { csrf: oc, id: String(SUPPORT), role: "support", custom: "on", "p_users.view": "on", "p_audit.view": "on" });
    assert.equal(r.status, 303);
    assert.equal((await sup.get("/admin/audit")).status, 200);
    assert.equal((await sup.get("/admin/tickets")).status, 403);
    r = await own.post("/admin/admins/remove", { csrf: oc, id: String(ADMIN) });
    assert.equal(r.status, 400); assert.match(r.text, /مالک ربات حذف نمی‌شود/);
    r = await own.post("/admin/admins/remove", { csrf: oc, id: String(SUPPORT) });
    assert.equal(r.status, 303);
    assert.equal((await sup.get("/admin")).status, 303, "a removed admin is signed out");
    /* the owner makes an invite from the panel; the link is shown once */
    r = await own.post("/admin/admins/invite", { csrf: oc, role: "finance", hours: "2" });
    assert.equal(r.status, 200); assert.match(r.text, /adm_[A-Za-z0-9_-]{24}/);
    assert.ok(audit(app, "admin.invite").length);
  } finally { await S.close(); }
});

/* ---------- per-admin login: code, link, 2FA ---------- */
test("panel login: a one-time code from the bot (same answer for strangers, 5 tries), the link button, then TOTP when on (recovery code once); sessions listed, logout all; every login audited", async () => {
  const { app, tg } = makeApp();
  await app.handleUpdate(msg(SUPPORT, "/start"));
  app.admins.add(SUPPORT, { role: "support" }, SYS);
  const S = await serve(app);
  try {
    const c = new Client(S.base);
    let r = await c.get("/admin/login");
    assert.match(r.text, /ورود ادمین‌ها با کد تلگرام/);
    let pre = preOf(r.text);
    /* a stranger: the same answer, nothing sent */
    tg.calls.length = 0;
    r = await c.post("/admin/login/code", { pre, who: String(USER) });
    assert.equal(r.status, 200); assert.match(r.text, /اگر این شناسه ادمین ربات باشد/);
    assert.equal(tg.of("sendMessage").length, 0);
    pre = preOf(r.text);
    r = await c.post("/admin/login/code", { pre, who: "@u" + SUPPORT });
    const sent = tg.last("sendMessage");
    assert.equal(sent.params.chat_id, SUPPORT); assert.equal(sent.params.protect_content, true);
    const code = /کد ورود به پنل وب: (\d{6})/.exec(sent.params.text)[1];
    assert.match(sent.params.reply_markup.inline_keyboard[0][0].url, /^https:\/\/bot\.example\.com\/admin\/login\/link\/[A-Za-z0-9_-]{32}$/);
    assert.ok(!app.store.all("SELECT code_hash FROM admin_logins").some((x) => x.code_hash.includes(code)), "only a hash");
    pre = preOf(r.text);
    r = await c.post("/admin/login/verify", { pre, who: "@u" + SUPPORT, code: code === "000000" ? "111111" : "000000" });
    assert.equal(r.status, 400); assert.match(r.text, /کد درست نیست/);
    r = await c.post("/admin/login/verify", { pre: preOf(r.text), who: "@u" + SUPPORT, code });
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin");
    assert.equal((await c.get("/admin")).status, 200);
    assert.equal((await c.get("/admin/backups")).status, 403);
    assert.equal(app.store.get("SELECT method FROM web_sessions WHERE tg_id=?", SUPPORT).method, "code");
    const login = audit(app, "panel.login").pop();
    assert.equal(login.admin_id, SUPPORT); assert.equal(login.source, "panel"); assert.ok(login.ua !== undefined);
    assert.equal(app.store.get("SELECT last_login FROM admins WHERE tg_id=?", SUPPORT).last_login > 0, true);
    /* a used code does not work again */
    const c2 = new Client(S.base);
    r = await c2.get("/admin/login");
    r = await c2.post("/admin/login/verify", { pre: preOf(r.text), who: String(SUPPORT), code });
    assert.equal(r.status, 400);

    /* 2FA: begin → QR → enable with a code → recovery codes once */
    let page = await c.get("/admin/security");
    let csrf = csrfOf(page.text);
    r = await c.post("/admin/security/2fa/begin", { csrf });
    page = await c.get("/admin/security");
    assert.match(page.text, /src="data:image\/png;base64,/); 
    const secret = /id="totp-secret">([A-Z2-7]{32})</.exec(page.text)[1];
    r = await c.post("/admin/security/2fa/enable", { csrf, code: "000000" === T.totp(secret) ? "111111" : "000000" });
    assert.equal(r.status, 400);
    r = await c.post("/admin/security/2fa/enable", { csrf, code: T.totp(secret) });
    assert.equal(r.status, 200);
    const codes = /id="rc-codes">([^<]+)</.exec(r.text)[1].split("\n");
    assert.equal(codes.length, 10);
    assert.equal(app.store.get("SELECT totp_on FROM admins WHERE tg_id=?", SUPPORT).totp_on, 1);
    assert.match(app.store.get("SELECT totp_secret FROM admins WHERE tg_id=?", SUPPORT).totp_secret, /^enc:v1:/, "the TOTP secret is encrypted at rest");
    assert.ok(audit(app, "admin.2fa_on").length);

    /* the link button now asks for the second step; a recovery code works once */
    const c3 = new Client(S.base);
    r = await c3.get("/admin/login");
    await c3.post("/admin/login/code", { pre: preOf(r.text), who: String(SUPPORT) });
    const tok = /\/admin\/login\/link\/([A-Za-z0-9_-]+)$/.exec(tg.last("sendMessage").params.reply_markup.inline_keyboard[0][0].url)[1];
    r = await c3.get("/admin/login/link/" + tok);
    assert.equal(r.loc, "/admin/login/2fa");
    assert.equal((await c3.get("/admin")).status, 303, "no session before the second step");
    r = await c3.get("/admin/login/2fa");
    r = await c3.post("/admin/login/2fa", { pre: preOf(r.text), code: "123456" === T.totp(secret) ? "654321" : "123456" });
    assert.equal(r.status, 401); assert.match(r.text, /دومرحله‌ای درست نیست/);
    r = await c3.post("/admin/login/2fa", { pre: preOf(r.text), code: codes[0] });
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin");
    assert.equal((await c3.get("/admin")).status, 200);
    assert.equal(app.store.get("SELECT method FROM web_sessions WHERE tg_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1", SUPPORT).method, "link+2fa");
    assert.equal(JSON.parse(app.store.get("SELECT recovery FROM admins WHERE tg_id=?", SUPPORT).recovery).length, 9);
    assert.equal((await c3.get("/admin/login/link/" + tok)).status, 401, "a link works once");

    /* sessions: only one's own; logout all of mine */
    page = await c3.get("/admin/security");
    assert.match(page.text, /نشست‌های باز شما/); assert.match(page.text, /همین نشست/);
    assert.equal((page.text.match(/تلگرام 3000/g) || []).length >= 2, true);
    r = await c3.post("/admin/security/sessions", { csrf: csrfOf(page.text), what: "out" });
    assert.equal(r.loc, "/admin/login");
    assert.equal(app.store.get("SELECT COUNT(*) AS n FROM web_sessions WHERE tg_id=?", SUPPORT).n, 0);
    assert.equal((await c.get("/admin")).status, 303);
    assert.ok(audit(app, "panel.logout_all").length);

    /* 2FA required for everyone: an admin without it reaches only the security page */
    app.settings.set("panel_require_2fa", true);
    const own = sessionClient(S.api, S.base, { tgId: ADMIN });
    assert.equal((await own.get("/admin/users")).loc, "/admin/security?m=need2fa");
    assert.equal((await own.get("/admin/security")).status, 200);
    assert.equal((await own.api("GET", "/api/admin/users", null, own.csrf)).json.error, "need_2fa");
  } finally { await S.close(); }
});

test("panel login: the owner's password account keeps working after the upgrade (its own 2FA), can be switched off, and a new setup link brings it back", async () => {
  const { app } = makeApp();
  const S = await serve(app);
  try {
    const auth = S.api.panel.auth;
    auth.completeSetup(auth.newSetupToken(), "owner", "a long pass phrase");
    const c = new Client(S.base);
    let r = await c.get("/admin/login");
    r = await c.post("/admin/login", { pre: preOf(r.text), username: "owner", password: "a long pass phrase" });
    assert.equal(r.loc, "/admin");
    for (const p of ["/admin/admins", "/admin/backups", "/admin/audit"]) assert.equal((await c.get(p)).status, 200, p);
    /* its own 2FA */
    let page = await c.get("/admin/security"), csrf = csrfOf(page.text);
    await c.post("/admin/security/2fa/begin", { csrf });
    page = await c.get("/admin/security");
    const secret = /id="totp-secret">([A-Z2-7]{32})</.exec(page.text)[1];
    r = await c.post("/admin/security/2fa/enable", { csrf, code: T.totp(secret) });
    assert.equal(app.store.get("SELECT totp_on FROM web_users").totp_on, 1);
    const c2 = new Client(S.base);
    r = await c2.get("/admin/login");
    r = await c2.post("/admin/login", { pre: preOf(r.text), username: "owner", password: "a long pass phrase" });
    assert.equal(r.loc, "/admin/login/2fa");
    r = await c2.get("/admin/login/2fa");
    /* the code just used to turn it on is refused (once); the next step's works */
    const next = T.hotp(secret, T.stepOf() + 1);
    r = await c2.post("/admin/login/2fa", { pre: preOf(r.text), code: next });
    assert.equal(r.loc, "/admin");
    /* switched off → refused; a new setup link → back on */
    app.settings.set("panel_password_login", false);
    const c3 = new Client(S.base);
    r = await c3.get("/admin/login");
    r = await c3.post("/admin/login", { pre: preOf(r.text), username: "owner", password: "a long pass phrase" });
    assert.equal(r.status, 401); assert.match(r.text, /ورود با رمز خاموش است/);
    const tok = auth.newSetupToken();
    r = await c3.get("/admin/setup/" + tok);
    r = await c3.post("/admin/setup/" + tok, { pre: preOf(r.text), username: "owner2", password: "another long phrase", password2: "another long phrase" });
    assert.equal(r.status, 303); assert.equal(app.settings.get("panel_password_login"), true);
  } finally { await S.close(); }
});

/* ---------- the audit log ---------- */
test("audit log: admin id, source, IP and browser, before → after diff with secrets masked, Jalali time, filters, CSV; append-only; retention purge is itself audited", async () => {
  const { app } = makeApp();
  await app.handleUpdate(msg(SUPPORT, "/start"));
  app.admins.add(SUPPORT, { role: "operator" }, SYS);
  const S = await serve(app);
  try {
    const op = sessionClient(S.api, S.base, { tgId: SUPPORT });
    op.ua = "Mozilla/5.0 (X11; Linux) Firefox/120.0";
    const csrf = csrfOf((await op.get("/admin")).text);
    let r = await op.api("POST", "/api/admin/keys/add", { provider: "deepseek", secret: "sk-abcdefghijklmnopqrstuvwxyz123456" }, op.csrf);
    assert.equal(r.status, 200);
    const k = audit(app, "key.add").pop();
    assert.equal(k.admin_id, SUPPORT); assert.equal(k.source, "api"); assert.equal(k.ip, "127.0.0.1");
    assert.doesNotMatch(String(k.after), /abcdefghijklmnop/, "the key is masked");
    r = await op.post("/admin/settings/other", { csrf, _sec: "limits", max_lines: "1234" });
    assert.equal(r.status, 303);
    const set = audit(app, "setting.set").filter((x) => x.target === "max_lines").pop();
    assert.equal(set.admin_id, SUPPORT); assert.equal(set.source, "panel");
    /* Telegram admin actions: source bot */
    await app.handleUpdate(cb(ADMIN, "a:mt"));
    const mt = audit(app, "setting.set").filter((x) => x.target === "maintenance").pop();
    assert.equal(mt.admin_id, ADMIN); assert.equal(mt.source, "bot");
    /* the page: the owner filters by admin and source, sees the diff and the Jalali time; CSV of the same filter */
    const own = sessionClient(S.api, S.base, { tgId: ADMIN });
    let page = await own.get("/admin/audit?admin=" + SUPPORT);
    assert.equal(page.status, 200);
    assert.match(page.text, /key\.add/); assert.doesNotMatch(page.text, /setting\.set<\/span>[^]*maintenance/);
    assert.match(page.text, /1[34]\d\d\/\d\d\/\d\d \d\d:\d\d/, "Jalali time"); assert.match(page.text, /Firefox · Linux/);
    assert.match(page.text, /max_lines/);
    page = await own.get("/admin/audit?source=bot");
    assert.match(page.text, /maintenance/); assert.doesNotMatch(page.text, /key\.add<\/span>/);
    page = await own.get("/admin/audit?from=1300/01/01&to=1300/01/02");
    assert.match(page.text, /چیزی پیدا نشد/);
    page = await own.get("/admin/audit?from=bad");
    assert.match(page.text, /تاریخ را شمسی/);
    const j = await own.api("GET", "/api/admin/audit?source=api&admin=" + SUPPORT, null, own.csrf);
    assert.equal(j.status, 200); assert.ok(j.json.entries.length >= 1 && j.json.entries.every((e) => e.source === "api" && e.admin_id === SUPPORT));
    assert.match(j.json.entries[0].jalali, /^1[34]\d\d\//); assert.ok(Array.isArray(j.json.entries[0].diff));
    const csv = await own.get("/admin/audit.csv?admin=" + SUPPORT);
    assert.equal(csv.status, 200); assert.match(csv.headers.get("content-type"), /text\/csv/);
    assert.ok(csv.text.replace(/^\ufeff/, "").startsWith("id,time,time_iso,admin_id")); assert.ok(app.settings.audit.csv({}).startsWith("\ufeffid,"), "UTF-8 BOM for Excel");
    assert.match(csv.text, /key\.add/); assert.doesNotMatch(csv.text, /,maintenance,/); assert.doesNotMatch(csv.text, /abcdefghijklmnop/);
    /* append-only: no panel route edits or deletes, the database refuses */
    assert.equal((await own.post("/admin/audit", { csrf: own.csrf, id: "1" })).status, 404);
    assert.throws(() => app.store.run("DELETE FROM admin_audit"), /append-only/);
    assert.throws(() => app.store.run("UPDATE admin_audit SET actor='x'"), /append-only/);
    /* retention: entries older than the setting go, and the purge is written down */
    app.store.run("INSERT INTO admin_audit(at,actor,action) VALUES(?,?,?)", Date.now() - 400 * 86400000, "tg:1", "old.thing");
    assert.equal(app.settings.audit.purge(0), 0, "0 = kept forever");
    assert.equal(app.settings.audit.purge(365, "system"), 1);
    assert.equal(audit(app, "old.thing").length, 0); assert.equal(JSON.parse(audit(app, "audit.purge").pop().after).removed, 1);
  } finally { await S.close(); }
});

/* ---------- Telegram admin menu ---------- */
test("telegram: the admin menu shows only what an admin may use; a refused button or command answers in Persian; receipts and approvals need their permission; a receipt decision and a broadcast record the admin", async () => {
  const { app, tg } = makeApp();
  for (const u of [SUPPORT, FIN, USER]) await app.handleUpdate(msg(u, "/start"));
  app.admins.add(SUPPORT, { role: "support" }, SYS);
  app.admins.add(FIN, { role: "finance" }, SYS);
  tg.calls.length = 0;
  await app.handleUpdate(msg(SUPPORT, "/panel"));
  const kb = tg.last("sendMessage").params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.ok(kb.includes("a:tl") && kb.includes("a:users"));
  assert.ok(!kb.includes("a:pay") && !kb.includes("a:g:price") && !kb.includes("a:keys") && !kb.includes("r:q") && !kb.includes("a:bc"));
  await app.handleUpdate(msg(ADMIN, "/panel"));
  assert.ok(tg.last("sendMessage").params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "a:keys"), "the owner sees everything");
  tg.calls.length = 0;
  await app.handleUpdate(cb(SUPPORT, "a:g:price"));
  const no = tg.last("answerCallbackQuery");
  assert.equal(no.params.show_alert, true); assert.match(no.params.text, /دسترسی ندارید/);
  await app.handleUpdate(cb(SUPPORT, "a:e:price_per_line"));
  assert.equal(app.state.get(SUPPORT), undefined, "no pending answer was opened");
  await app.handleUpdate(msg(SUPPORT, "/credit " + USER + " 500"));
  assert.match(tg.last("sendMessage").params.text, /دسترسی ندارید/);
  const c0 = app.store.user(USER).credits;
  await app.handleUpdate(msg(SUPPORT, "/credit " + USER + " 500"));
  assert.equal(app.store.user(USER).credits, c0, "nothing changed");
  await app.handleUpdate(cb(SUPPORT, "r:q"));
  assert.match(tg.last("answerCallbackQuery").params.text, /دسترسی ندارید/);
  await app.handleUpdate(cb(FIN, "ap:" + USER + ":ok"));
  assert.match(tg.last("answerCallbackQuery").params.text, /دسترسی ندارید/);
  /* an allowed one goes through */
  await app.handleUpdate(cb(SUPPORT, "a:tl"));
  assert.notEqual(tg.last("answerCallbackQuery").params.show_alert, true);

  /* a receipt decided by the finance admin records their id (the first decision still wins) */
  const P = app.payments;
  app.settings.plans.save({ id: "gold", title: "طلایی", price: 100000, days: 30 }, SYS, true);
  P.saveCard({ number: "6037997000000001", holder: "علی رضایی", bank: "ملی", iban: "IR050170000000123456789012" }, SYS);
  const o = P.createOrder(USER, "gold");
  P.attachReceipt(o.id, USER, { kind: "text", text: "واریز شد پیگیری 556677889" }); P.submit(o.id, USER);
  const d = P.decide(o.id, { approve: true, who: { actor: "tg:" + FIN, adminId: FIN, source: "bot" } });
  assert.equal(d.won, true);
  assert.equal(app.store.get("SELECT decided_admin FROM orders WHERE id=?", o.id).decided_admin, FIN);
  assert.equal(P.decide(o.id, { approve: false, reason: "x", who: { actor: "tg:" + SUPPORT, adminId: SUPPORT } }).won, false);
  assert.equal(audit(app, "order.approve").pop().admin_id, FIN);
  /* a broadcast names its admin */
  const b = app.broadcasts.create({ text: "سلام" }, { actor: "web-tg:" + ADMIN, adminId: ADMIN });
  assert.equal(app.broadcasts.row(b.id).admin_id, ADMIN);
});
