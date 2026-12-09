// node --test tests/bot-web.test.js — the web panel (bot/src/web): password hashes, setup links, sessions, rate limits,
// Telegram login check, server settings from the panel; and end to end over real HTTP: a bot with no token, the one-time
// setup link, CSRF and Origin checks, the wizard (token checked against a fake Telegram Bot API server → the bot starts
// long polling it → /start shows the inline menu → «make admin»), keys, settings, backups, update request, login/logout.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const A = require("../bot/src/web/auth");
const runtime = require("../bot/src/runtime");
const { Store } = require("../bot/src/db");
const { loadConfig } = require("../bot/src/config");

const TOKEN = "123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQ";
const memStore = () => new Store(":memory:");

/* ---------- unit ---------- */
test("passwords: scrypt hash with salt, verified in constant time; rules for a new password", async () => {
  const h = A.hashPassword("correct horse battery");
  assert.match(h, /^scrypt\$32768\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.notEqual(h, A.hashPassword("correct horse battery"), "salted");
  assert.equal(await A.verifyPassword("correct horse battery", h), true);
  assert.equal(await A.verifyPassword("correct horse batterY", h), false);
  assert.equal(await A.verifyPassword("x", "plain"), false);
  assert.match(A.checkNewPassword("ad", "x".repeat(12), "x".repeat(12)), /نام کاربری/);
  assert.match(A.checkNewPassword("owner", "short", "short"), /۱۰/);
  assert.match(A.checkNewPassword("owner", "aaaaaaaaaaaa", "aaaaaaaaaaab"), /یکی نیستند/);
  assert.match(A.checkNewPassword("owner", "my-owner-pass", "my-owner-pass"), /نام کاربری/);
  assert.equal(A.checkNewPassword("owner", "a long pass phrase", "a long pass phrase"), "");
});

test("setup link: only its hash is stored, works once, expires; a new link replaces the account and every session", () => {
  const s = memStore(), auth = new A.WebAuth(s);
  const t = auth.newSetupToken();
  assert.ok(!JSON.stringify(s.kvGet("web:setup")).includes(t), "token not stored");
  assert.equal(auth.setupValid(t), true); assert.equal(auth.setupValid(t + "x"), false); assert.equal(auth.setupValid("../../etc"), false);
  assert.throws(() => auth.completeSetup(t, "owner", "short"), /۱۰/);
  const u = auth.completeSetup(t, "owner", "a long pass phrase");
  assert.equal(u.username, "owner"); assert.ok(!u.pass_hash.includes("a long pass"));
  assert.equal(auth.setupValid(t), false, "used once");
  assert.throws(() => auth.completeSetup(t, "owner2", "another long phrase"), /معتبر نیست/);
  const se = auth.createSession({ userId: u.id });
  assert.ok(auth.session(se.id));
  const t2 = auth.newSetupToken();
  auth.completeSetup(t2, "owner2", "another long phrase");
  assert.equal(auth.session(se.id), null, "sessions dropped on reset");
  assert.equal(s.all("SELECT * FROM web_users").length, 1);
  const t3 = auth.newSetupToken(-1);
  assert.equal(auth.setupValid(t3), false, "expired");
});

test("login: wrong passwords are limited per IP (even the right one is refused while blocked); sessions expire when idle", async () => {
  const s = memStore(), auth = new A.WebAuth(s, { ipMax: 3 });
  auth.completeSetup(auth.newSetupToken(), "owner", "a long pass phrase");
  assert.ok((await auth.login("OWNER", "a long pass phrase", "1.1.1.1")).user, "username is case-insensitive");
  for (let i = 0; i < 3; i++) assert.match((await auth.login("owner", "nope", "2.2.2.2")).error, /درست نیست/);
  const r = await auth.login("owner", "a long pass phrase", "2.2.2.2");
  assert.ok(!r.user && r.wait > 0 && /دقیقه/.test(r.error));
  assert.ok((await auth.login("owner", "a long pass phrase", "3.3.3.3")).user, "another IP is not blocked");
  const se = auth.createSession({ userId: 1 });
  const row = auth.session(se.id); assert.ok(row && row.csrf.length > 20);
  assert.equal(s.get("SELECT COUNT(*) AS n FROM web_sessions WHERE id_hash=?", se.id).n, 0, "only the hash of the id is stored");
  s.run("UPDATE web_sessions SET seen_at=seen_at-90000");
  assert.equal(auth.session(se.id), null, "idle > 24 h");
});

test("Telegram login widget: HMAC with SHA-256(bot token), fresh auth_date, no replay, no tampering", () => {
  const crypto = require("node:crypto");
  const auth = new A.WebAuth(memStore());
  const sign = (q) => { const d = Object.keys(q).sort().map((k) => k + "=" + q[k]).join("\n"); return crypto.createHmac("sha256", crypto.createHash("sha256").update(TOKEN).digest()).update(d).digest("hex"); };
  const q = { id: "1000", first_name: "Ali", username: "ali", auth_date: String(Math.floor(Date.now() / 1000)) };
  const ok = Object.assign({ hash: sign(q) }, q);
  assert.equal(auth.checkTelegram(ok, TOKEN), "1000");
  assert.equal(auth.checkTelegram(ok, TOKEN), "", "replay");
  const q2 = Object.assign({}, q, { auth_date: String(Math.floor(Date.now() / 1000) - 5) });
  assert.equal(auth.checkTelegram(Object.assign({ hash: sign(q2) }, q2, { id: "2000" }), TOKEN), "", "tampered id");
  const old = Object.assign({}, q, { auth_date: String(Math.floor(Date.now() / 1000) - 7200) });
  assert.equal(auth.checkTelegram(Object.assign({ hash: sign(old) }, old), TOKEN), "", "stale");
  assert.equal(auth.checkTelegram(Object.assign({ hash: sign(q2) }, q2), "1:other"), "", "another bot");
});

test("runtime: panel values over .env, in place (same arrays), a link secret made once, values checked", () => {
  const s = memStore();
  const cfg = loadConfig({ ADMIN_IDS: "5", DATA_DIR: os.tmpdir() });
  const admins = cfg.admins, chans = cfg.storageChannels;
  runtime.applyRuntime(cfg, s);
  assert.equal(cfg.token, ""); assert.deepEqual(cfg.admins, [5]);
  assert.ok(cfg.linkSecret.length >= 40, "secret generated"); const sec = cfg.linkSecret;
  runtime.applyRuntime(cfg, s); assert.equal(cfg.linkSecret, sec, "kept");
  assert.equal(runtime.source(cfg, s, "admin_ids"), "env");
  assert.throws(() => runtime.setServer(cfg, s, "bot_token", "nope"), /توکن/);
  assert.throws(() => runtime.setServer(cfg, s, "admin_ids", "12a"), /عدد/);
  assert.throws(() => runtime.setServer(cfg, s, "storage_channels", "-55"), /کانال/);
  runtime.setServer(cfg, s, "bot_token", TOKEN);
  runtime.setServer(cfg, s, "admin_ids", "111, 222 111");
  runtime.setServer(cfg, s, "storage_channels", "-1001234567890 @mychan");
  assert.equal(cfg.token, TOKEN); assert.deepEqual(cfg.admins, [111, 222]); assert.deepEqual(cfg.storageChannels, ["-1001234567890", "@mychan"]);
  assert.equal(cfg.admins, admins, "same array"); assert.equal(cfg.storageChannels, chans);
  assert.equal(runtime.source(cfg, s, "admin_ids"), "panel");
  /* an install from before the panel: .env's secret is the one in use */
  const cfg2 = loadConfig({ LINK_SECRET: "0123456789abcdefXYZ", BOT_TOKEN: TOKEN, DATA_DIR: os.tmpdir() });
  runtime.applyRuntime(cfg2, memStore());
  assert.equal(cfg2.linkSecret, "0123456789abcdefXYZ"); assert.equal(cfg2.token, TOKEN);
});

/* ---------- end to end over HTTP ---------- */
function fakeTelegram() {
  const calls = [], queue = [], tokens = new Set([TOKEN]);
  let nextUpdate = 1, nextMid = 1;
  const srv = http.createServer(async (req, res) => {
    let b = ""; for await (const c of req) b += c;
    const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url);
    const send = (o) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
    if (!m) { res.writeHead(404); return res.end(); }
    const [, tok, method] = m, params = b ? JSON.parse(b) : {};
    if (!tokens.has(tok)) return send({ ok: false, error_code: 401, description: "Unauthorized" });
    calls.push({ method, params });
    if (method === "getMe") return send({ ok: true, result: { id: 4242, is_bot: true, username: "ZfWebBot", first_name: "Zf" } });
    if (method === "getUpdates") {
      const t0 = Date.now();
      while (!queue.length && Date.now() - t0 < 150) await new Promise((r) => setTimeout(r, 10));
      const ups = queue.splice(0).filter((u) => u.update_id >= (params.offset || 0));
      return send({ ok: true, result: ups });
    }
    if (method === "sendMessage" || method === "editMessageText") return send({ ok: true, result: { message_id: nextMid++, chat: { id: params.chat_id, type: "private" } } });
    return send({ ok: true, result: true });
  });
  return {
    calls, tokens,
    push(from, text) { queue.push({ update_id: nextUpdate++, message: { message_id: nextMid++, from: { id: from, first_name: "U" + from, username: "u" + from }, chat: { id: from, type: "private" }, date: 0, text } }); },
    listen: () => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port))),
    close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(() => r()); })
  };
}
async function waitFor(fn, ms = 5000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 20)); } }

class Client {
  constructor(base) { this.base = base; this.jar = {}; }
  cookieHeader() { return Object.entries(this.jar).map(([k, v]) => k + "=" + v).join("; "); }
  take(res) { for (const c of res.headers.getSetCookie()) { const [kv, ...attrs] = c.split(";"); const i = kv.indexOf("="); const k = kv.slice(0, i), v = kv.slice(i + 1); if (/max-age=0/i.test(attrs.join(";"))) delete this.jar[k]; else this.jar[k] = v; } }
  async get(p) { const r = await fetch(this.base + p, { headers: { Cookie: this.cookieHeader() }, redirect: "manual" }); this.take(r); return { status: r.status, loc: r.headers.get("location"), text: await r.text(), res: r }; }
  async post(p, form, origin) {
    const r = await fetch(this.base + p, { method: "POST", redirect: "manual", body: new URLSearchParams(form).toString(),
      headers: { Cookie: this.cookieHeader(), "Content-Type": "application/x-www-form-urlencoded", Origin: origin === undefined ? this.base : origin } });
    this.take(r); return { status: r.status, loc: r.headers.get("location"), text: await r.text(), res: r };
  }
}
const csrfOf = (html) => (/name="csrf" value="([^"]+)"/.exec(html) || [])[1];
const preOf = (html) => (/name="pre" value="([^"]+)"/.exec(html) || [])[1];

test("e2e: no token → setup link → wizard sets the token (checked with getMe) → the bot polls and answers with the inline menu → panel actions", async () => {
  const tgs = fakeTelegram(), tport = await tgs.listen();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zfweb-"));
  const cfg = loadConfig({ DATA_DIR: dir, BOT_API: "http://127.0.0.1:" + tport, LOCAL_BOT_API: "0", PUBLIC_URL: "https://bot.example.com" });
  const store = new Store(path.join(dir, "bot.db"));
  runtime.applyRuntime(cfg, store);
  const { App } = require("../bot/src/app");
  const { Api } = require("../bot/src/api");
  const { Runner } = require("../bot/src/runner");
  const app = new App({ cfg, store, log: () => {} });
  const api = new Api(app);
  const runner = new Runner(app, { webhookPath: api.webhookPath, pollTimeout: 0, retryMs: 50 });
  api.runner = runner;
  const addr = await api.listen(0, "127.0.0.1");
  runner.start();
  const c = new Client("http://127.0.0.1:" + addr.port);
  try {
    assert.equal(runner.status().state, "no_token");
    assert.equal((await c.get("/healthz")).status, 200);
    let r = await c.get("/admin");
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin/login");
    r = await c.get("/admin/login");
    assert.match(r.text, /zbot admin-link/, "no account yet: says how to get the link");
    assert.match(r.res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.equal((await c.post("/admin/bot", { what: "token", token: TOKEN })).status, 403, "no session");
    assert.equal((await c.get("/admin/setup/" + "x".repeat(43))).status, 404);

    /* the one-time setup link */
    const tok = api.panel.auth.newSetupToken();
    r = await c.get("/admin/setup/" + tok);
    assert.equal(r.status, 200); assert.match(r.text, /ساخت حساب مدیر/);
    const pre = preOf(r.text); assert.ok(pre && c.jar["__Host-zb_pre"] === pre);
    r = await c.post("/admin/setup/" + tok, { pre, username: "owner", password: "a long pass phrase", password2: "a long pass phrasE" });
    assert.equal(r.status, 400); assert.match(r.text, /یکی نیستند/);
    r = await c.post("/admin/setup/" + tok, { pre: "forged-forged-forged-forged", username: "owner", password: "a long pass phrase", password2: "a long pass phrase" });
    assert.equal(r.status, 400, "pre-session token must match its cookie");
    r = await c.post("/admin/setup/" + tok, { pre, username: "owner", password: "a long pass phrase", password2: "a long pass phrase" });
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin?m=welcome");
    const sc = r.res.headers.getSetCookie().find((x) => x.startsWith("__Host-zb_s="));
    assert.match(sc, /HttpOnly/); assert.match(sc, /Secure/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Path=\//);
    assert.equal((await c.get("/admin/setup/" + tok)).status, 404, "used once");

    r = await c.get("/admin");
    assert.equal(r.status, 200); assert.match(r.text, /راه‌اندازی/); assert.match(r.text, /منتظر توکن/);
    const csrf = csrfOf(r.text); assert.ok(csrf);

    /* CSRF and Origin */
    assert.equal((await c.post("/admin/bot", { what: "token", token: TOKEN })).status, 403, "no csrf");
    assert.equal((await c.post("/admin/bot", { csrf, what: "token", token: TOKEN }, "https://evil.example")).status, 403, "cross-origin");

    /* step 1: a token Telegram refuses is not saved; a good one starts the bot */
    r = await c.post("/admin/bot", { csrf, what: "token", token: "999999999:ZZbbCCddEEffGGhhIIjjKKllMMnnOOppQQ" });
    assert.equal(r.status, 400); assert.match(r.text, /401/); assert.equal(cfg.token, "");
    r = await c.post("/admin/bot", { csrf, what: "token", token: TOKEN });
    assert.equal(r.status, 303); assert.equal(cfg.token, TOKEN);
    await waitFor(() => runner.status().state === "running");
    assert.equal(app.username, "ZfWebBot");
    await waitFor(() => tgs.calls.some((x) => x.method === "getUpdates"));

    /* a user writes /start: the inline menu, no command list */
    tgs.push(777, "/start");
    const menu = await waitFor(() => tgs.calls.find((x) => x.method === "sendMessage" && x.params.chat_id === 777 && x.params.reply_markup));
    const btns = menu.params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
    assert.ok(btns.includes("u:my") && btns.includes("u:bal") && btns.includes("buyl") && !btns.includes("a:main"));
    assert.ok(!/\/balance|\/glossary|\/invite/.test(menu.params.text));

    /* step 2: «make admin» from the users who wrote to the bot */
    r = await c.get("/admin/bot/admins");
    assert.match(r.text, /ادمین کن/); assert.match(r.text, /777/);
    r = await c.post("/admin/bot/admin-add", { csrf, id: "777" });
    assert.equal(r.status, 303); assert.deepEqual(cfg.admins, [777]);
    assert.deepEqual(store.kvGet("srv:admin_ids"), [777]);
    tgs.push(777, "/start");
    const menus = () => tgs.calls.filter((x) => x.method === "sendMessage" && x.params.chat_id === 777 && x.params.reply_markup);
    await waitFor(() => menus().length >= 2);
    const m2 = menus().pop();
    const b2 = m2.params.reply_markup.inline_keyboard.flat();
    assert.ok(b2.some((b) => b.callback_data === "a:main")); assert.ok(b2.some((b) => b.url === "https://bot.example.com/admin"));

    /* step 3: keys (an empty field keeps the key; delete works) */
    r = await c.post("/admin/keys", { csrf, key_deepseek: "sk-one, sk-two", key_groq: "gsk-1" });
    assert.equal(r.status, 303);
    assert.equal(app.settings.providers().deepseek.key, "sk-one,sk-two"); assert.ok(app.engine.ready()); assert.ok(app.stt.ready());
    assert.match(app.settings.get("providers").deepseek.key, /^enc:v1:/, "stored encrypted");
    await c.post("/admin/keys", { csrf, key_deepseek: "" });
    assert.equal(app.settings.providers().deepseek.key, "sk-one,sk-two");
    r = await c.get("/admin/keys");
    assert.ok(!r.text.includes("sk-one,sk-two") && !r.text.includes("gsk-1"), "keys are shown masked only");
    r = await c.get("/admin");
    assert.match(r.text, /ربات آماده است/);

    /* settings groups: parsed with the Telegram panel's rules, errors in Persian, nothing saved on error */
    r = await c.get("/admin/settings/price");
    assert.match(r.text, /50 1000/);
    r = await c.post("/admin/settings/price", { csrf, price_per_line: "abc" });
    assert.equal(r.status, 400); assert.match(r.text, /عدد بفرستید/);
    r = await c.post("/admin/settings/price", { csrf, price_mode: "kchar", price_per_line: "۲", packages: "100 2500 بستهٔ تازه\n300 9000" });
    assert.equal(r.status, 303);
    assert.equal(app.settings.get("price_mode"), "kchar"); assert.equal(app.settings.get("price_per_line"), 2);
    assert.deepEqual(app.settings.get("packages").map((p) => [p.stars, p.credits]), [[100, 2500], [300, 9000]]);
    r = await c.post("/admin/settings/stt", { csrf, stt_enabled: "off", stt_chain: "groq | whisper-large-v3-turbo\nlocal | large-v3", stt_proofread: "off" });
    assert.equal(r.status, 303);
    assert.equal(app.settings.get("stt_enabled"), false); assert.equal(app.settings.get("stt_proofread"), false);
    assert.deepEqual(app.settings.get("stt_chain"), [{ svc: "groq", model: "whisper-large-v3-turbo" }, { svc: "local", model: "large-v3" }]);
    r = await c.get("/admin/stt");
    assert.match(r.text, /دانلود مدل محلی large-v3/);

    /* users and credits */
    r = await c.post("/admin/users/credit", { csrf, id: "777", amount: "-50" });
    assert.equal(r.status, 303); assert.equal(store.user(777).credits, 250);

    /* app connection key: shown once, stored hashed */
    assert.equal((await c.post("/admin/apikeys/new", { csrf, label: "بی‌صاحب" })).status, 400, "an owner must be chosen");
    r = await c.post("/admin/apikeys/new", { csrf, label: "گوشی", owner: "777" });
    const key = (/zfk_[A-Za-z0-9_-]+/.exec(r.text) || [])[0];
    assert.equal(store.get("SELECT owner_id FROM api_keys WHERE label='گوشی'").owner_id, 777, "bound to the chosen user");
    assert.ok(key && /zfb1\./.test(r.text));
    assert.ok(!JSON.stringify(store.all("SELECT * FROM api_keys")).includes(key));

    /* backups: made, listed, downloaded (a SQLite file), names checked */
    r = await c.post("/admin/backups/new", { csrf });
    assert.equal(r.status, 303);
    r = await c.get("/admin/backups");
    const name = (/bot-[\w-]+\.db/.exec(r.text) || [])[0]; assert.ok(name);
    r = await fetch(c.base + "/admin/backups/dl/" + name, { headers: { Cookie: c.cookieHeader() } });
    assert.equal(r.status, 200); assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 15).toString(), "SQLite format 3");
    assert.equal((await c.get("/admin/backups/dl/..%2Fbot.db")).status, 404);

    /* update: only with the host's updater; then a request file for it */
    r = await c.get("/admin/update");
    assert.match(r.text, /به‌روزرسان سرور نصب نیست/);
    fs.writeFileSync(path.join(dir, "updater.json"), JSON.stringify({ installed: true }));
    r = await c.post("/admin/update", { csrf, sure: "1" });
    assert.equal(r.status, 303); assert.ok(fs.existsSync(path.join(dir, "update-request")));

    /* logout, then login: wrong password, right password */
    r = await c.post("/admin/logout", { csrf });
    assert.equal(r.status, 303); assert.equal((await c.get("/admin")).status, 303);
    r = await c.get("/admin/login");
    const pre2 = preOf(r.text);
    r = await c.post("/admin/login", { pre: pre2, username: "owner", password: "wrong wrong wrong" });
    assert.equal(r.status, 401); assert.match(r.text, /درست نیست/);
    r = await c.post("/admin/login", { pre: pre2, username: "owner", password: "a long pass phrase" });
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin");
    assert.equal((await c.get("/admin")).status, 200);

    /* a new token from the panel restarts the bot side with it */
    const T2 = "222222222:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQ";
    tgs.tokens.add(T2);
    const csrf2 = csrfOf((await c.get("/admin/bot")).text);
    r = await c.post("/admin/bot", { csrf: csrf2, what: "token", token: T2 });
    assert.equal(r.status, 303);
    await waitFor(() => app.tg.token === T2 && runner.status().state === "running");
  } finally {
    await runner.stop();
    await api.close();
    await tgs.close();
    store.close();
  }
});

test("bot menus: buttons instead of commands — balance, payment support as a message, the admin's «reply» and «revoke link» buttons", async () => {
  const { makeApp, msg, cb, ADMIN, USER } = require("./bot-fixtures");
  const links = require("../bot/src/links");
  const { app, tg, cfg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  const menu = tg.of("sendMessage").filter((c) => c.params.chat_id === USER && c.params.reply_markup).pop();
  assert.ok(menu.params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "u:bal"));
  await app.handleUpdate(cb(USER, "u:bal", { message_id: 9, chat: { id: USER } }));
  assert.match(tg.last("editMessageText").params.text, /اعتبار شما/);
  /* payment support: the button asks for one message; it reaches the admin with a «reply» button */
  await app.handleUpdate(cb(USER, "u:sup", { message_id: 9, chat: { id: USER } }));
  await app.handleUpdate(msg(USER, "پرداخت کردم ولی اعتبار نیامد"));
  const toAdmin = tg.of("sendMessage").filter((c) => c.params.chat_id === ADMIN).pop();
  assert.match(toAdmin.params.text, /اعتبار نیامد/);
  const rp = toAdmin.params.reply_markup.inline_keyboard.flat().find((b) => /^a:tr:\d+$/.test(b.callback_data));
  await app.handleUpdate(cb(ADMIN, rp.callback_data));
  await app.handleUpdate(msg(ADMIN, "بررسی شد، اضافه شد."));
  assert.match(tg.of("sendMessage").filter((c) => c.params.chat_id === USER).pop().params.text, /پاسخ پشتیبانی[^\n]*:\n+بررسی شد/);
  /* revoke a file link with buttons */
  const code = links.makeCode(cfg.linkSecret, "-1001234567890", [5], 0);
  await app.handleUpdate(cb(ADMIN, "a:rvk"));
  await app.handleUpdate(msg(ADMIN, "https://t.me/ZfTestBot?start=" + code));
  assert.match(tg.last("sendMessage").params.text, /باطل شد/);
  /* no command list in Telegram's menu: every scope an older version set is cleared, nothing is set */
  await app.setCommands();
  assert.equal(tg.of("setMyCommands").length, 0);
  const scopes = tg.of("deleteMyCommands").map((c) => JSON.stringify(c.params.scope || null));
  assert.deepEqual(scopes, ["null", JSON.stringify({ type: "all_private_chats" }), JSON.stringify({ type: "chat", chat_id: ADMIN })]);
});
