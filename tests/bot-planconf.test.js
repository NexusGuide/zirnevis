// node --test tests/bot-planconf.test.js — per-plan models and quality (bot/src/planconf.js, migration 7): the resolution
// order (a user's special override > the plan > the global settings), a removed or switched-off model falling back to
// the role's fallback and then the global default (and the job log saying so), the user's own model choice vs a locked
// plan model and the plan's allowed list, validation and the audit log, enforcement when a job starts (the model, the
// forced review pass, batch size, temperature, what the job records), queue priority, extra retries, and the panel
// (plan form, the user's override, the job page, JSON routes).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Api } = require("../bot/src/api");
const { Semaphore } = require("../bot/src/engine");
const { makeApp, msg, cb, SRT, USER } = require("./bot-fixtures");

const WHO = { actor: "web:owner", ip: "1.2.3.4" };
const kbOf = (call) => call.params.reply_markup.inline_keyboard.flat();
const btn = (call, re) => kbOf(call).find((b) => re.test(b.callback_data));
const doc = (uid, name, fileId) => msg(uid, undefined, { document: { file_id: fileId, file_name: name, file_size: 200 } });
const audit = (app, action) => app.store.all("SELECT * FROM admin_audit WHERE action=? ORDER BY id", action);

/* translations «فارسی <id>», the review pass «بهتر <id>»; every request logged with its body */
function fakeFetch(opt = {}) {
  const log = [];
  let n = 0;
  const f = async (url, init) => {
    const body = JSON.parse(init.body); log.push({ url, body });
    n++;
    if (opt.fail && n <= opt.fail) return new Response(JSON.stringify({ error: { message: "upstream busy" } }), { status: 500 });
    const sys = String(body.messages[0].content), user = JSON.parse(body.messages[1].content);
    const ok = (content) => Response.json({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 40 } });
    if (/senior subtitle editor/.test(sys)) return ok({ t: user.cues.map((x) => ({ id: x.id, fa: "بهتر " + x.id })) });
    return ok({ t: user.lines.map((x) => ({ id: x.id, fa: "فارسی " + x.id })) });
  };
  f.log = log;
  return f;
}
const ALL_ON = { sub_files: { on: true }, sub_lines: { on: true }, sub_chars: { on: true }, jobs_day: { on: true }, tokens: { on: true } };
function setup(extra) {
  const ctx = makeApp(extra);
  const { app } = ctx;
  app.settings.catalog.save({ id: "mid", title: "میانه", role: "translate", provider: "deepseek", model: "deepseek-mid", mult: 1.5 }, WHO);
  return ctx;
}
function plan(app, config, o = {}) {
  return app.settings.plans.save(Object.assign({ id: "gold", title: "طلایی", price: 100000, days: 30, quotas: ALL_ON, features: { sub_translate: { on: true }, media_fa: { on: true }, media_src: { on: true } }, config }, o), WHO, !app.settings.plans.get("gold"));
}
function grant(app, uid) { app.store.touchUser({ id: uid, first_name: "U" }); return app.settings.plans.grant(uid, "gold", { idem: "t:" + uid + ":" + Math.random(), source: "admin", who: WHO }); }

test("resolution order: global settings < the plan < the user's special override, for models and for every quality value", () => {
  const { app } = setup(), pc = app.settings.planconf;
  let rc = pc.resolve(USER);
  assert.equal(rc.plan, null); assert.equal(rc.models.translate.id, "eco"); assert.equal(rc.models.translate.src, "global");
  assert.equal(rc.models.review.id, "eco", "review defaults to the translation model"); assert.equal(rc.models.stt.id, "stt");
  assert.equal(rc.q.tr_batch, 40); assert.equal(rc.qsrc.tr_batch, "global"); assert.equal(rc.q.review, "user"); assert.equal(rc.q.no_think, "on"); assert.equal(rc.q.stt_proofread, "auto");
  app.settings.set("tr_batch_size", 25, WHO);
  assert.equal(pc.resolve(USER).q.tr_batch, 25, "a global change applies");
  plan(app, { models: { translate: { id: "pro" }, speakers: { id: "mid" } }, q: { tr_batch: 10, review: "on", burn_crf: 30, stt_max_min: 600, priority: 5 } });
  grant(app, USER);
  rc = pc.resolve(USER);
  assert.equal(rc.plan, "gold"); assert.equal(rc.models.translate.id, "pro"); assert.equal(rc.models.translate.src, "plan");
  assert.equal(rc.models.review.id, "pro", "review follows the plan's translation model"); assert.equal(rc.models.speakers.id, "mid");
  assert.equal(rc.q.tr_batch, 10); assert.equal(rc.qsrc.tr_batch, "plan"); assert.equal(rc.q.review, "on"); assert.equal(rc.q.priority, 5);
  const sv = pc.view(rc);
  assert.equal(sv.get("burn_crf"), 30); assert.equal(sv.get("stt_max_min"), 600); assert.equal(sv.get("burn_font"), "Noto Sans Arabic", "anything not overridden comes from settings");
  assert.equal(sv.get("stt_proofread"), "auto"); assert.equal(sv.plans, app.settings.plans);
  assert.equal(pc.apply(rc, { review: false }).review, true, "review forced on");
  /* the user's special override wins over the plan, value by value */
  pc.setUser(USER, { models: { review: { id: "eco" } }, q: { tr_batch: "۷", review: "off", vad: "off", temperature: "0.55" } }, WHO, "VIP");
  rc = pc.resolve(USER);
  assert.equal(rc.user, true); assert.equal(rc.q.tr_batch, 7); assert.equal(rc.qsrc.tr_batch, "user"); assert.equal(rc.q.burn_crf, 30, "not overridden: still the plan's");
  assert.equal(rc.models.review.id, "eco"); assert.equal(rc.models.review.src, "user"); assert.equal(rc.models.translate.id, "pro");
  assert.equal(pc.apply(rc, { review: true, vad: true }).review, false); assert.equal(pc.apply(rc, { vad: true }).vad, false);
  assert.deepEqual(pc.llm(rc), { review: "eco", temperature: 0.55, noThink: true, retries: 0, size: 7, priority: 5 });
  /* a user without a plan and without an override: the globals */
  assert.equal(pc.resolve(USER + 1).q.tr_batch, 25);
});

test("fallback: a plan model switched off or deleted → the role's fallback → the global default, each skip recorded", () => {
  const { app } = setup(), pc = app.settings.planconf;
  plan(app, { models: { translate: { id: "pro", fb: "mid" }, stt: { id: "stt" } } }, { models: ["pro", "eco"] });
  grant(app, USER);
  assert.equal(pc.resolve(USER).models.translate.id, "pro");
  app.settings.catalog.save({ id: "pro", enabled: false }, WHO);
  let rc = pc.resolve(USER);
  assert.equal(rc.models.translate.id, "mid"); assert.equal(rc.models.translate.src, "plan_fb");
  assert.deepEqual(rc.fb, [{ role: "translate", from: "pro", to: "mid" }]);
  app.settings.catalog.delete("mid", WHO);
  rc = pc.resolve(USER);
  assert.equal(rc.models.translate.id, "eco"); assert.equal(rc.models.translate.src, "global"); assert.deepEqual(rc.fb, [{ role: "translate", from: "pro", to: "eco" }]);
  /* the stored config still names the deleted model; saving the plan's other fields is not blocked by it */
  assert.equal(app.settings.plans.save({ id: "gold", title: "طلایی ۲" }, WHO).title, "طلایی ۲");
  /* a user override on a deleted model: the plan, then global */
  app.settings.catalog.save({ id: "pro", enabled: true }, WHO);
  pc.setUser(USER, { models: { translate: { id: "pro" } } }, WHO);
  app.settings.catalog.delete("pro", WHO);
  rc = pc.resolve(USER);
  assert.equal(rc.models.translate.id, "eco"); assert.equal(rc.fb[0].from, "pro");
  /* a disabled stt entry: the global chain (none enabled → null) */
  app.settings.catalog.save({ id: "stt", enabled: false }, WHO);
  assert.equal(pc.resolve(USER).models.stt, null);
});

test("the user's own model choice: among the models they see and the paying plan allows; a locked plan model ignores it", () => {
  const { app } = setup(), pc = app.settings.planconf;
  const sub0 = null;
  assert.equal(pc.resolve(USER, { opts: { model: "eco" } }).models.translate.src, "global", "the default model is not a choice");
  assert.equal(pc.resolve(USER, { opts: { model: "eco", mp: true } }).models.translate.id, "eco");
  assert.equal(pc.resolve(USER, { opts: { model: "pro", mp: true } }).models.translate.src, "user_choice");
  assert.equal(pc.resolve(USER, { opts: { model: "mid" }, sub: sub0 }).models.translate.id, "mid");
  plan(app, { models: { translate: { id: "pro" } } }, { models: ["pro", "eco"] });
  const sub = grant(app, USER);
  let rc = pc.resolve(USER, { opts: { model: "eco", mp: true }, sub });
  assert.equal(rc.models.translate.id, "eco"); assert.equal(app.needModel(rc), "eco", "a user's pick is checked against the plan");
  rc = pc.resolve(USER, { opts: { model: "mid", mp: true }, sub });
  assert.equal(rc.models.translate.id, "pro", "mid is not in the plan's allowed list: the plan's model"); assert.equal(app.needModel(rc), null);
  plan(app, { models: { translate: { id: "pro" } }, q: { model_choice: "locked" } }, { models: ["pro", "eco"] });
  assert.equal(pc.resolve(USER, { opts: { model: "eco", mp: true }, sub }).models.translate.id, "pro", "locked");
  /* a model hidden from the user cannot be picked */
  app.settings.catalog.save({ id: "mid", visibility: "users", users: "1" }, WHO);
  plan(app, { models: {} }, { models: [] });
  assert.equal(pc.resolve(USER, { opts: { model: "mid", mp: true } }).models.translate.id, "eco");
});

test("validation and audit: unknown model, wrong role, plan model outside the allowed list, bad values; plan.update and user.config logged", () => {
  const { app } = setup(), pc = app.settings.planconf;
  assert.throws(() => plan(app, { models: { translate: { id: "nope" } } }), /در کاتالوگ نیست/);
  assert.throws(() => plan(app, { models: { translate: { id: "stt" } } }), /کاربرد stt/);
  assert.throws(() => plan(app, { models: { translate: { id: "pro", fb: "pro" } } }), /همان مدل اصلی/);
  assert.throws(() => plan(app, { models: { translate: { id: "pro" } } }, { models: ["eco"] }), /مدل‌های مجاز/);
  assert.throws(() => plan(app, { q: { tr_batch: 3 } }), /۵|5/);
  assert.throws(() => plan(app, { q: { review: "maybe" } }), /یکی از/);
  assert.throws(() => plan(app, { q: { burn_max_height: 100 } }), /۱۴۴/);
  assert.throws(() => plan(app, { q: { line_profile: "zzz" } }), /قواعد خط/);
  assert.throws(() => plan(app, { q: { temperature: "3" } }), /بین/);
  plan(app, { models: { translate: { id: "eco" } }, q: { tr_batch: "20", line_profile: "netflix", temperature: "۰٫۳" } });
  const p = app.settings.plans.get("gold");
  assert.deepEqual(p.config, { models: { translate: { id: "eco", fb: null } }, q: { line_profile: "netflix", tr_batch: 20, temperature: 0.3 } });
  plan(app, { models: { translate: { id: "pro" } }, q: { tr_batch: 30 } });
  const a = audit(app, "plan.update").pop();
  assert.equal(JSON.parse(a.before).config.q.tr_batch, 20); assert.equal(JSON.parse(a.after).config.q.tr_batch, 30); assert.equal(a.actor, "web:owner");
  pc.setUser(USER, { q: { retries: 2 } }, WHO, "slow network");
  let u = audit(app, "user.config");
  assert.equal(u.length, 1); assert.equal(u[0].target, String(USER)); assert.equal(JSON.parse(u[0].before), null); assert.equal(JSON.parse(u[0].after).q.retries, 2);
  pc.setUser(USER, { q: { retries: 2 } }, WHO, "same");
  assert.equal(audit(app, "user.config").length, 1, "no change → no audit line");
  pc.setUser(USER, {}, WHO);
  u = audit(app, "user.config");
  assert.equal(u.length, 2); assert.equal(JSON.parse(u[1].after), null); assert.equal(pc.userRow(USER), undefined, "an empty override is removed");
  assert.throws(() => pc.setUser(USER, { q: { retries: 9 } }, WHO), /۰ تا ۵|0 تا 5/);
});

test("enforcement at job start: the plan's model, forced review, batch size and temperature reach the requests; the job records what it used", async () => {
  const fetch = fakeFetch();
  const { app, tg } = setup({ fetch });
  await app.init();
  plan(app, { models: { translate: { id: "pro" } }, q: { review: "on", tr_batch: 5, temperature: 0.7, priority: 3 } }, { models: ["pro", "eco"] });
  grant(app, USER);
  tg.files.F1 = SRT.repeat(1).replace(/\n$/, "") + "\n\n" + [4, 5, 6, 7, 8, 9, 10].map((i) => i + "\n00:00:" + String(10 + i).padStart(2, "0") + ",000 --> 00:00:" + String(10 + i).padStart(2, "0") + ",900\nLine " + i + ".\n").join("\n");
  await app.handleUpdate(doc(USER, "Ep1.srt", "F1"));
  const card = tg.last("sendMessage");
  assert.match(card.params.text, /باکیفیت/, "the card shows the plan's model"); assert.match(card.params.text, /بازبینی دور دوم: روشن/, "and the forced review");
  await app.handleUpdate(cb(USER, btn(card, /:go$/).callback_data, { message_id: 50, chat: { id: USER } }));
  await app.idle();
  const tr = fetch.log.filter((x) => /You translate subtitles/.test(x.body.messages[0].content)), rv = fetch.log.filter((x) => /senior subtitle editor/.test(x.body.messages[0].content));
  assert.ok(tr.length >= 2, "10 lines in batches of 5 → at least 2 requests (" + tr.length + ")");
  assert.ok(tr.every((x) => x.body.model === "deepseek-v4-pro" && x.body.temperature === 0.7));
  assert.ok(rv.length >= 1 && rv.every((x) => x.body.model === "deepseek-v4-pro"), "the review pass ran although the user did not turn it on");
  const job = app.store.get("SELECT * FROM jobs WHERE source='bot'");
  assert.equal(job.status, "done"); assert.equal(job.model, "deepseek-v4-pro");
  const rc = JSON.parse(job.resolved);
  assert.equal(rc.plan, "gold"); assert.equal(rc.models.translate.id, "pro"); assert.equal(rc.q.tr_batch, 5); assert.equal(rc.qsrc.review, "plan");
  const log = app.jobLog.list(job.id).map((x) => x.text).join("\n");
  assert.match(log, /مدل‌ها: ترجمه: باکیفیت/); assert.match(log, /بازبینی دور دوم/);
});

test("enforcement: a plan model switched off after the card was shown → the global default runs, the job log and server log say so", async () => {
  const fetch = fakeFetch(), logs = [];
  const { app, tg } = setup({ fetch });
  app.log = (...a) => logs.push(a.join(" "));
  await app.init();
  plan(app, { models: { translate: { id: "pro" } } });
  grant(app, USER);
  tg.files.F1 = SRT;
  await app.handleUpdate(doc(USER, "Ep1.srt", "F1"));
  const card = tg.last("sendMessage");
  app.settings.catalog.save({ id: "pro", enabled: false }, WHO);
  await app.handleUpdate(cb(USER, btn(card, /:go$/).callback_data, { message_id: 50, chat: { id: USER } }));
  await app.idle();
  const job = app.store.get("SELECT * FROM jobs WHERE source='bot'");
  assert.equal(job.status, "done"); assert.equal(job.model, "deepseek-flash");
  assert.ok(fetch.log.every((x) => x.body.model === "deepseek-flash"));
  assert.match(app.jobLog.list(job.id).map((x) => x.text).join("\n"), /مدل «pro» برای ترجمه در دسترس نبود؛ «eco» به کار رفت/);
  assert.ok(logs.some((l) => /planconf: job .* translate model pro is not usable/.test(l)));
  assert.equal(JSON.parse(job.resolved).fb[0].to, "eco");
});

test("enforcement on the video card: the plan's longest-file limit and file-size limits replace the global ones", async () => {
  const { app, tg } = setup();
  app.settings.set("providers", { deepseek: { key: "sk-test" }, openai: { key: "sk-openai" } }, WHO);
  await app.init();
  const video = (uid, dur) => msg(uid, undefined, { video: { file_id: "V" + dur, file_name: "a.mp4", duration: dur, file_size: 1000 } });
  await app.handleUpdate(video(USER, 30 * 60));
  assert.doesNotMatch(tg.last("sendMessage").params.text, /بیشترین مدت/, "30 min is under the global 240");
  plan(app, { q: { stt_max_min: 20, max_lines: 2 } });
  grant(app, USER);
  await app.handleUpdate(video(USER, 30 * 60 + 1));
  assert.match(tg.last("sendMessage").params.text, /بیشترین مدت ۲۰ دقیقه/);
  tg.files.F1 = SRT;
  await app.handleUpdate(doc(USER, "Ep1.srt", "F1"));
  assert.match(tg.last("sendMessage").params.text, /بیش از ۲\)/, "3 lines > the plan's 2-line limit");
  assert.doesNotMatch(tg.last("sendMessage").params.text, /هزینه/);
});

test("queue priority: waiting work leaves by priority, then in order", async () => {
  const s = new Semaphore(1), order = [];
  let release;
  const first = s.use(() => new Promise((r) => { release = r; }));
  const a = s.use(async () => order.push("a"), 0), b = s.use(async () => order.push("b"), 5), c = s.use(async () => order.push("c"), 0), d = s.use(async () => order.push("d"), 5);
  await new Promise((r) => setImmediate(r));
  assert.equal(s.waiting, 4);
  release(); await Promise.all([first, a, b, c, d]);
  assert.deepEqual(order, ["b", "d", "a", "c"]);
});

test("retries: a passing error (5xx) is tried again the configured number of times; a config error is not", async () => {
  const fetch = fakeFetch({ fail: 3 });
  const { app } = setup({ fetch });
  const eng = app.engine, m = eng.model("eco"), body = { model: "x", messages: [{ role: "system", content: "You translate subtitles" }, { role: "user", content: JSON.stringify({ lines: [{ id: 0, text: "Hi" }] }) }] };
  eng.retryDelayMs = 0;
  const f = { json: true, sleep: async () => {} };
  await assert.rejects(() => eng.ask(m, body, f, { retries: 0 }), (e) => e.status === 500);
  const fetch2 = fakeFetch({ fail: 3 });
  const { app: app2 } = setup({ fetch: fetch2 });
  app2.engine.retryDelayMs = 0;
  const r = await app2.engine.ask(app2.engine.model("eco"), body, f, { retries: 1 });
  assert.match(r.text, /فارسی 0/); assert.equal(fetch2.log.length, 4);
  /* a key / config / quota error or a cancel is not retried */
  const { passing } = require("../bot/src/engine");
  assert.equal(passing({ status: 503, config: true }), false); assert.equal(passing({ status: 429 }), true); assert.equal(passing({ status: -1 }), false); assert.equal(passing({ status: 402, quota: true }), false);
});

test("panel: the plan form's «مدل‌ها و کیفیت», the user's special override, the job page and the JSON routes; all audited", async () => {
  const ctx = setup();
  const { app } = ctx;
  await app.init();
  const api = new Api(app), a = await api.listen(0, "127.0.0.1"), base = "http://127.0.0.1:" + a.port;
  const auth = api.panel.auth;
  auth.completeSetup(auth.newSetupToken(), "owner", "a long pass phrase");
  const se = auth.createSession({ userId: 1 }), csrf = se.csrf, H = { Cookie: "__Host-zb_s=" + se.id, Origin: base };
  const get = async (p) => { const r = await fetch(base + p, { headers: H, redirect: "manual" }); return { status: r.status, text: await r.text() }; };
  const post = async (p, form) => { const r = await fetch(base + p, { method: "POST", redirect: "manual", body: new URLSearchParams(form).toString(), headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded" }, H) }); return { status: r.status, loc: r.headers.get("location"), text: await r.text() }; };
  const japi = async (method, p, body) => { const r = await fetch(base + p, { method, headers: Object.assign({ "X-CSRF": csrf, "Content-Type": "application/json" }, H), body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: JSON.parse(await r.text()) }; };
  try {
    let r = await get("/admin/plans");
    assert.equal(r.status, 200); assert.match(r.text, /مدل‌ها و کیفیت/); assert.match(r.text, /name="c_m_translate"/); assert.match(r.text, /name="c_fb_stt"/); assert.match(r.text, /name="c_q_tr_batch"/); assert.match(r.text, /پیش‌فرض کلی: ۴۰ خط/);
    const form = { csrf, create: "1", id: "gold", title: "طلایی", price: "100000", days: "30", enabled: "on", f_sub_translate_on: "on", m_pro: "on", c_m_translate: "pro", c_fb_translate: "eco", c_q_review: "on", c_q_burn_crf: "۲۸", c_q_priority: "4" };
    r = await post("/admin/plans/save", Object.assign({}, form, { c_m_translate: "mid" }));
    assert.equal(r.status, 400); assert.match(r.text, /مدل‌های مجاز/);
    r = await post("/admin/plans/save", form);
    assert.equal(r.status, 303);
    const p = app.settings.plans.get("gold");
    assert.deepEqual(p.config, { models: { translate: { id: "pro", fb: "eco" } }, q: { review: "on", burn_crf: 28, priority: 4 } });
    assert.equal(JSON.parse(audit(app, "plan.add")[0].after).config.q.burn_crf, 28);
    r = await get("/admin/plans?edit=gold");
    assert.match(r.text, /<option value="pro" selected>/); assert.match(r.text, /name="c_q_burn_crf" type="text" value="28"/);
    /* the user's special override */
    app.store.touchUser({ id: USER, first_name: "U" });
    grant(app, USER);
    r = await get("/admin/users/" + USER);
    assert.match(r.text, /تنظیم ویژهٔ مدل و کیفیت این کاربر/); assert.match(r.text, /آنچه الان برای این کاربر اعمال می‌شود/); assert.match(r.text, /طلایی|gold/);
    r = await post("/admin/users/config", { csrf, id: String(USER), c_q_tr_batch: "abc" });
    assert.equal(r.status, 400); assert.match(r.text, /عدد صحیح/);
    r = await post("/admin/users/config", { csrf, id: String(USER), c_q_tr_batch: "12", c_m_review: "mid", c_note: "مشتری ویژه" });
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin/users/" + USER + "?m=saved#user-conf");
    assert.equal(app.settings.planconf.resolve(USER).q.tr_batch, 12);
    const u = audit(app, "user.config");
    assert.equal(u.length, 1); assert.equal(u[0].actor, "web:owner"); assert.equal(JSON.parse(u[0].after).models.review.id, "mid");
    r = await get("/admin/audit");
    assert.match(r.text, /تنظیم ویژهٔ مدل و کیفیت کاربر/);
    /* the job page shows what the job used */
    const rc = app.settings.planconf.resolve(USER);
    app.store.run("INSERT INTO jobs(id,user_id,source,name,status,cost,model,provider,resolved,created_at) VALUES('jx',?,'bot','a.srt','done',0,'deepseek-v4-pro','deepseek',?,0)", USER, JSON.stringify(rc));
    r = await get("/admin/jobs/jx");
    assert.match(r.text, /مدل و کیفیت به‌کاررفته/); assert.match(r.text, /تنظیم ویژهٔ کاربر/); assert.match(r.text, /deepseek \| deepseek-v4-pro/);
    /* the global defaults of the other roles in the models settings */
    r = await get("/admin/settings/models");
    assert.match(r.text, /name="review_model"/); assert.match(r.text, /name="llm_retries"/);
    /* JSON */
    let j = await japi("GET", "/api/admin/planconf");
    assert.equal(j.status, 200); assert.ok(j.json.roles.translate && j.json.quality.burn_crf); assert.equal(j.json.globals.tr_batch, 40);
    j = await japi("POST", "/api/admin/users/config", { id: USER, config: { q: { priority: 9 } }, note: "api" });
    assert.equal(j.status, 200); assert.deepEqual(j.json.config, { models: {}, q: { priority: 9 } });
    j = await japi("GET", "/api/admin/users/config?id=" + USER);
    assert.equal(j.json.resolved.q.priority, 9); assert.equal(j.json.resolved.q.burn_crf, 28);
    j = await japi("GET", "/api/admin/jobs/get?id=jx");
    assert.equal(j.json.job.resolved.plan, "gold");
    assert.equal(audit(app, "user.config").length, 2);
  } finally { await api.close(); await app.idle(); app.store.close(); }
});
