// node --test tests/bot-panel-ui.test.js — the redesigned web panel over real HTTP: every page renders inside the shell
// with the strict CSP (no inline styles or scripts), the static assets, real numbers on the dashboard, users (search →
// detail, filters, pages, credits), jobs and payments filters, admins add/remove, settings sections with switches, and
// closing one session.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const runtime = require("../bot/src/runtime");
const { Store } = require("../bot/src/db");
const { loadConfig } = require("../bot/src/config");
const { sha } = require("../bot/src/web/auth");
const V = require("../bot/src/web/views");

class Client {
  constructor(base) { this.base = base; this.jar = {}; }
  cookieHeader() { return Object.entries(this.jar).map(([k, v]) => k + "=" + v).join("; "); }
  take(res) { for (const c of res.headers.getSetCookie()) { const [kv, ...attrs] = c.split(";"); const i = kv.indexOf("="); const k = kv.slice(0, i), v = kv.slice(i + 1); if (/max-age=0/i.test(attrs.join(";"))) delete this.jar[k]; else this.jar[k] = v; } }
  async get(p) { const r = await fetch(this.base + p, { headers: { Cookie: this.cookieHeader() }, redirect: "manual" }); this.take(r); return { status: r.status, loc: r.headers.get("location"), text: await r.text(), res: r }; }
  async post(p, form) {
    const r = await fetch(this.base + p, { method: "POST", redirect: "manual", body: new URLSearchParams(form).toString(), headers: { Cookie: this.cookieHeader(), "Content-Type": "application/x-www-form-urlencoded", Origin: this.base } });
    this.take(r); return { status: r.status, loc: r.headers.get("location"), text: await r.text(), res: r };
  }
}
const csrfOf = (html) => (/name="csrf" value="([^"]+)"/.exec(html) || [])[1];

const PAGES = ["/admin", "/admin/reports", "/admin/users", "/admin/users/1001", "/admin/payments", "/admin/jobs", "/admin/broadcast", "/admin/bot", "/admin/admins", "/admin/bot/storage",
  "/admin/keys", "/admin/settings/models", "/admin/settings/stt", "/admin/stt", "/admin/settings/price", "/admin/links", "/admin/settings/links", "/admin/apikeys",
  "/admin/settings/other", "/admin/backups", "/admin/update", "/admin/security",
  "/admin/providers", "/admin/providers/deepseek", "/admin/catalog", "/admin/usage", "/admin/usage?d=7", "/admin/audit",
  "/admin/orders", "/admin/orders?status=", "/admin/plans", "/admin/cards", "/admin/codes", "/admin/finance", "/admin/texts", "/admin/texts?g=pay", "/admin/settings/pay", "/admin/features", "/admin/settings/feat", "/admin/tickets", "/admin/tickets?status=all", "/admin/gates", "/admin/settings/gates", "/admin/settings/miniapp"];

test("views: every sidebar link is a page; helpers escape and format Persian numbers and dates", () => {
  const hrefs = V.NAV.flatMap((g) => g.items.map((i) => i.href));
  for (const h of hrefs) assert.ok(PAGES.includes(h), h + " is checked below");
  assert.equal(V.faNum(1234567), "۱٬۲۳۴٬۵۶۷");
  assert.equal(V.esc('<a href="x">'), "&lt;a href=&quot;x&quot;&gt;");
  assert.match(V.date(1735689600), /^[۰-۹]{4}\/[۰-۹]{2}\/[۰-۹]{2} [۰-۹]{2}:[۰-۹]{2}$/);
  const t = V.table(["a", "b"], [["<b>x</b>", "y"]]);
  assert.match(t, /data-label="a"/); assert.match(t, /class="table cards"/);
  assert.match(V.table(["a"], [], { empty: "EMPTY" }), /EMPTY/);
  const cb = V.confirmBtn({ label: "حذف", title: "حذف شود؟", action: "/admin/x", sess: { csrf: "c1" }, hidden: { id: 5 } });
  assert.match(cb, /<details class="confirm">/); assert.match(cb, /name="csrf" value="c1"/); assert.match(cb, /name="id" value="5"/);
  const sw = V.toggle("protect", "x", false);
  assert.ok(sw.indexOf('type="hidden" name="protect" value="off"') < sw.indexOf('type="checkbox"'), "an unchecked switch still posts «off»");
});

test("panel pages: shell, CSP, real data, users, jobs, payments, admins, settings sections, sessions", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zfui-"));
  const cfg = loadConfig({ DATA_DIR: dir, LOCAL_BOT_API: "0", PUBLIC_URL: "https://bot.example.com" });
  const store = new Store(path.join(dir, "bot.db"));
  runtime.applyRuntime(cfg, store);
  const { App } = require("../bot/src/app");
  const { Api } = require("../bot/src/api");
  const app = new App({ cfg, store, log: () => {} });
  const api = new Api(app);
  const addr = await api.listen(0, "127.0.0.1");
  const c = new Client("http://127.0.0.1:" + addr.port);
  try {
    /* data: users (one banned), jobs (done and failed), a payment */
    const t = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 30; i++) store.run("INSERT INTO users(id,username,first_name,credits,created_at,last_seen,banned) VALUES(?,?,?,?,?,?,?)", 1000 + i, "user" + i, "کاربر " + i, i * 10, t - i * 3600, t - i * 60, i === 3 ? 1 : 0);
    store.run("UPDATE users SET username='alice' WHERE id=1001");
    store.run("INSERT INTO jobs(id,user_id,source,name,status,lines,translated,cost,created_at,finished_at) VALUES('j1',1001,'bot','Movie.S01E01.srt','done',100,100,100,?,?)", t - 100, t - 40);
    store.run("INSERT INTO jobs(id,user_id,source,name,status,lines,cost,refunded,error,created_at) VALUES('j2',1002,'bot','Broken.srt','failed',50,50,50,'model timeout',?)", t - 50);
    store.run("INSERT INTO payments(user_id,charge_id,stars,credits,status,created_at) VALUES(1001,'ch1',50,1000,'paid',?)", t - 10);

    const auth = api.panel.auth;
    auth.completeSetup(auth.newSetupToken(), "owner", "a long pass phrase");
    const se = auth.createSession({ userId: 1 });
    c.jar["__Host-zb_s"] = se.id;

    /* static assets */
    let r = await c.get("/admin/static/panel.css");
    assert.equal(r.status, 200); assert.match(r.res.headers.get("content-type"), /text\/css/); assert.match(r.text, /--primary/);
    r = await c.get("/admin/static/panel.js");
    assert.equal(r.status, 200); assert.match(r.res.headers.get("content-type"), /javascript/);
    r = await fetch(c.base + "/admin/static/vazirmatn.woff2");
    assert.equal(r.status, 200); assert.equal(r.headers.get("content-type"), "font/woff2");

    /* every page: 200, inside the shell, CSP-safe markup */
    for (const p of PAGES) {
      r = await c.get(p);
      assert.equal(r.status, 200, p);
      assert.match(r.text, /<aside class="sidebar"/, p); assert.match(r.text, /<h1>/, p);
      assert.ok(!/\sstyle="/.test(r.text), p + ": no inline style attributes (CSP style-src 'self')");
      assert.ok(!/<script(?![^>]*\ssrc=)/.test(r.text), p + ": no inline scripts");
      assert.match(r.res.headers.get("content-security-policy"), /script-src 'self'/);
      assert.match(r.res.headers.get("content-security-policy"), /font-src 'self'/);
    }
    assert.equal((await c.get("/admin/nope")).status, 404);
    assert.equal((await c.get("/admin/users/999999")).status, 404);

    /* dashboard: numbers from the database */
    r = await c.get("/admin");
    assert.match(r.text, /منتظر توکن/); assert.match(r.text, /راه‌اندازی/);
    assert.match(r.text, />۳۰</, "30 users"); assert.match(r.text, /Movie\.S01E01\.srt/); assert.match(r.text, /کارهای ناموفق/);
    assert.match(r.text, /class="count"[^>]*>۱</, "one failed job in the sidebar");

    /* users: an exact match goes to the user's page; filters and pages */
    r = await c.get("/admin/users?q=%40alice");
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin/users/1001");
    r = await c.get("/admin/users?f=banned");
    assert.match(r.text, /user3/); assert.ok(!/user4</.test(r.text));
    r = await c.get("/admin/users?page=2");
    assert.match(r.text, /۲۶–۳۰ از ۳۰/);
    r = await c.get("/admin/users?q=" + encodeURIComponent("کاربر 1"));
    assert.equal(r.status, 200); assert.match(r.text, /user12/);
    const csrf = csrfOf((await c.get("/admin/users/1001")).text);
    r = await c.post("/admin/users/credit", { csrf, id: "1001", amount: "۱۵۰" });
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin/users/1001?m=credit"); assert.equal(store.user(1001).credits, 160);
    r = await c.post("/admin/users/credit", { csrf, id: "1001", amount: "abc" });
    assert.equal(r.status, 400); assert.match(r.text, /مقدار معتبر نیست/);
    r = await c.post("/admin/users/ban", { csrf, id: "1004", on: "1" });
    assert.equal(r.status, 400, "a block needs a reason"); assert.equal(store.user(1004).banned, 0);
    r = await c.post("/admin/users/ban", { csrf, id: "1004", on: "1", reason: "اسپم" });
    assert.equal(r.loc, "/admin/users/1004?m=ban"); assert.equal(store.user(1004).banned, 1);

    /* jobs and payments filters */
    r = await c.get("/admin/jobs?status=failed");
    assert.match(r.text, /Broken\.srt/); assert.match(r.text, /model timeout/); assert.ok(!r.text.includes("Movie.S01E01.srt"));
    r = await c.get("/admin/jobs?user=1001");
    assert.match(r.text, /Movie\.S01E01\.srt/); assert.ok(!r.text.includes("Broken.srt"));
    r = await c.get("/admin/payments?status=refunded");
    assert.match(r.text, /پرداختی با این مشخصات نیست/);
    r = await c.get("/admin/payments?status=paid");
    assert.match(r.text, /بازپرداخت/);

    /* admins: add from the recent users, remove (phase 4C: the first admin of an install is its owner and stays) */
    r = await c.post("/admin/bot/admin-add", { csrf, id: "1002" });
    assert.equal(r.loc, "/admin/admins?m=admin"); assert.deepEqual(cfg.admins, [1002]);
    assert.equal((await c.get("/admin/bot/admins")).loc, "/admin/admins");
    r = await c.get("/admin/admins");
    assert.match(r.text, /مالک — قفل/);
    r = await c.post("/admin/bot/admin-remove", { csrf, id: "1002" });
    assert.equal(r.status, 400); assert.match(r.text, /مالک ربات حذف نمی‌شود/); assert.deepEqual(cfg.admins, [1002]);
    r = await c.post("/admin/bot/admin-add", { csrf, id: "1003" });
    assert.deepEqual(cfg.admins, [1002, 1003]);
    r = await c.get("/admin/admins/1003");
    assert.match(r.text, /حذف ادمین/);
    r = await c.post("/admin/bot/admin-remove", { csrf, id: "1003" });
    assert.equal(r.loc, "/admin/admins?m=unadmin"); assert.deepEqual(cfg.admins, [1002]);

    /* settings: one section's form saves only its keys; a switch posts off, or off then on */
    const before = app.settings.get("auto_delete");
    r = await c.post("/admin/settings/links", [["csrf", csrf], ["_sec", "access"], ["force_join", ""], ["protect", "off"], ["protect", "on"]]);
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin/settings/links?m=saved#sec-access");
    assert.equal(app.settings.get("protect"), true); assert.equal(app.settings.get("auto_delete"), before);
    r = await c.post("/admin/settings/links", { csrf, protect: "off" });
    assert.equal(app.settings.get("protect"), false);
    r = await c.post("/admin/settings/stt", { csrf, stt_chunk_sec: "10" });
    assert.equal(r.status, 400); assert.match(r.text, /۶۰ و ۷۲۰/);

    /* sessions: close another one */
    const other = auth.createSession({ userId: 1, ip: "9.9.9.9", ua: "Mozilla/5.0 (Android) Chrome/120" });
    r = await c.get("/admin/security");
    assert.match(r.text, /9\.9\.9\.9/); assert.match(r.text, /همین نشست/);
    r = await c.post("/admin/security", { csrf, what: "kill", id: sha(other.id) });
    assert.equal(r.loc, "/admin/security?m=kill"); assert.equal(auth.session(other.id), null); assert.ok(auth.session(se.id));

    /* theme cookie → no flash of the wrong theme */
    c.jar.zb_theme = "dark";
    r = await c.get("/admin");
    assert.match(r.text, /<html lang="fa" dir="rtl" data-theme="dark">/);
  } finally {
    await api.close();
    store.close();
  }
});
