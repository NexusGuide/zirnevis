// node --test tests/bot-panel-p3.test.js — the phase-3 panel over real HTTP: plans (every quota and feature from the
// form, edit, special price, errors), bank cards, the pay settings section, orders (review page with the receipt photo
// served from Telegram, approve, a second decision refused, reject needs a reason, reverse), codes, the Jalali report and
// its CSV, the bot's texts, the user's wallet (adjust with a mandatory reason) and subscriptions, and the JSON routes
// (session + X-CSRF). Every change is in the audit log; no card number is shown unmasked in the audit log.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Api } = require("../bot/src/api");
const J = require("../bot/src/jalali");
const { makeApp, USER } = require("./bot-fixtures");

const CARD1 = "6037997000000001", IBAN = "IR050170000000123456789012";
class Client {
  constructor(base, sid) { this.base = base; this.sid = sid; }
  async get(p) { const r = await fetch(this.base + p, { headers: { Cookie: "__Host-zb_s=" + this.sid }, redirect: "manual" }); return { status: r.status, loc: r.headers.get("location"), type: r.headers.get("content-type"), text: await r.text(), res: r }; }
  async post(p, form) { const r = await fetch(this.base + p, { method: "POST", redirect: "manual", body: new URLSearchParams(form).toString(), headers: { Cookie: "__Host-zb_s=" + this.sid, "Content-Type": "application/x-www-form-urlencoded", Origin: this.base } }); return { status: r.status, loc: r.headers.get("location"), text: await r.text() }; }
  async api(method, p, body, csrf) {
    const h = { Cookie: "__Host-zb_s=" + this.sid, Origin: this.base };
    if (csrf !== false) h["X-CSRF"] = csrf || this.csrf;
    if (body !== undefined) h["Content-Type"] = "application/json";
    const r = await fetch(this.base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: r.status, json: JSON.parse(await r.text()) };
  }
}
async function serve() {
  const ctx = makeApp();
  await ctx.app.init();
  ctx.api = new Api(ctx.app);
  const a = await ctx.api.listen(0, "127.0.0.1");
  ctx.base = "http://127.0.0.1:" + a.port;
  const auth = ctx.api.panel.auth;
  auth.completeSetup(auth.newSetupToken(), "owner", "a long pass phrase");
  const se = auth.createSession({ userId: 1 });
  ctx.c = new Client(ctx.base, se.id); ctx.c.csrf = se.csrf;
  ctx.close = async () => { await ctx.api.close(); await ctx.app.idle(); ctx.app.store.close(); };
  return ctx;
}
const audit = (app, action) => app.store.all("SELECT * FROM admin_audit WHERE action=?", action);

test("panel: plans with every quota and feature, cards, pay settings", async () => {
  const ctx = await serve(), { c, app } = ctx, csrf = c.csrf;
  try {
    let r = await c.get("/admin/plans");
    assert.equal(r.status, 200); assert.match(r.text, /هنوز پلنی تعریف نشده/); assert.match(r.text, /name="q_media_min_on"/); assert.match(r.text, /name="f_dubbing_on"/); assert.match(r.text, /name="m_eco"/);
    r = await c.post("/admin/plans/save", { csrf, create: "1", id: "basic", title: "پایه", price: "12.5", days: "30" });
    assert.equal(r.status, 400); assert.match(r.text, /صحیح/);
    const form = { csrf, create: "1", id: "basic", title: "پایه <b>", price: "۱۰۰٬۰۰۰", days: "30", stars: "0", description: "برای شروع", enabled: "on",
      q_sub_files_on: "on", q_sub_files_limit: "20", q_media_min_on: "on", q_media_min_limit: "", q_max_lines_on: "on", q_max_lines_limit: "3000", q_tokens_on: "off", q_tokens_limit: "",
      f_sub_translate_on: "on", f_media_src_on: "on", f_tones_on: "on", f_tones_list: "natural, formal", f_ocr_on: "off", m_eco: "on" };
    r = await c.post("/admin/plans/save", form);
    assert.equal(r.status, 303); assert.equal(r.loc, "/admin/plans?m=saved&edit=basic");
    const p = app.settings.plans.get("basic");
    assert.equal(p.price, 100000); assert.deepEqual(p.quotas.sub_files, { on: true, limit: 20 }); assert.deepEqual(p.quotas.media_min, { on: true, limit: null }); assert.equal(p.quotas.tokens.on, false);
    assert.deepEqual(p.features.tones, { on: true, list: ["natural", "formal"] }); assert.equal(p.features.media_fa.on, false); assert.deepEqual(p.models, ["eco"]);
    r = await c.get("/admin/plans?edit=basic");
    assert.ok(r.text.includes("پایه &lt;b&gt;")); assert.ok(!r.text.includes("پایه <b>")); assert.match(r.text, /قیمت ویژهٔ کاربران/);
    r = await c.post("/admin/plans/price", { csrf, plan: "basic", user: String(USER), price: "80000" });
    assert.equal(r.status, 303); assert.equal(app.settings.plans.priceFor(USER, p), 80000);
    /* cards */
    r = await c.post("/admin/cards/save", { csrf, number: "6037997000000002", holder: "x" });
    assert.equal(r.status, 400); assert.match(r.text, /رقم کنترل/);
    r = await c.post("/admin/cards/save", { csrf, number: CARD1, holder: "علی", bank: "ملی", iban: IBAN, dailyCap: "50000000", weight: "1", activeFrom: "", activeTo: "", enabled: "on" });
    assert.equal(r.status, 303);
    r = await c.get("/admin/cards");
    assert.match(r.text, /6037-9970-0000-0001/); assert.match(r.text, /علی/);
    assert.ok(!audit(app, "card.add")[0].after.includes(CARD1));
    /* pay settings: a section saves only its keys; choices and lists */
    r = await c.get("/admin/settings/pay");
    assert.match(r.text, /روش‌های پرداخت/); assert.match(r.text, /name="card_rotation"/); assert.match(r.text, /dup_photo 100/);
    r = await c.post("/admin/settings/pay", { csrf, _sec: "cards", card_rotation: "least", pay_offset_min: "10", pay_offset_max: "5", pay_offset_mode: "add", pay_expire_min: "20", pay_max_open: "2", pay_max_photos: "3", pay_max_text: "1000" });
    assert.equal(r.status, 400); assert.match(r.text, /کمترین اختلاف/);
    r = await c.post("/admin/settings/pay", { csrf, _sec: "cards", card_rotation: "least", pay_offset_min: "10", pay_offset_max: "500", pay_offset_mode: "add", pay_expire_min: "20", pay_max_open: "2", pay_max_photos: "3", pay_max_text: "1000" });
    assert.equal(r.status, 303); assert.equal(app.settings.get("card_rotation"), "least"); assert.equal(app.settings.get("pay_expire_min"), 20);
    r = await c.post("/admin/settings/pay", { csrf, _sec: "review", pay_reject_reasons: "دلیل یک\nدلیل دو", dup_receipt_action: "block" });
    assert.deepEqual(app.settings.get("pay_reject_reasons"), ["دلیل یک", "دلیل دو"]); assert.equal(app.settings.get("dup_receipt_action"), "block");
    r = await c.post("/admin/settings/pay", { csrf, _sec: "methods", pay_card_enabled: "on", pay_wallet_enabled: "off", pay_stars_enabled: "on" });
    assert.equal(app.settings.get("pay_wallet_enabled"), false);
  } finally { await ctx.close(); }
});

test("panel: review an order (photo from Telegram, approve, a second decision refused, reject needs a reason, reverse), codes, report and CSV, texts, wallet, JSON", async () => {
  const ctx = await serve(), { c, app, tg } = ctx, csrf = c.csrf, WHO = { actor: "test" };
  try {
    app.settings.plans.save({ id: "basic", title: "پایه", price: 100000, days: 30 }, WHO, true);
    app.payments.saveCard({ number: CARD1, holder: "علی", bank: "ملی" }, WHO);
    app.store.touchUser({ id: USER, username: "buyer" });
    const o = app.payments.createOrder(USER, "basic");
    tg.files.PH1 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    app.payments.attachReceipt(o.id, USER, { kind: "photo", fileId: "PH1", fileUniqueId: "u1", bytes: Buffer.from("x") });
    app.payments.submit(o.id, USER);
    let r = await c.get("/admin/orders");
    assert.match(r.text, new RegExp(o.code)); assert.match(r.text, /بررسی/);
    r = await c.get("/admin");
    assert.match(r.text, /رسید در انتظار بررسی">۱</, "the sidebar counts receipts waiting");
    r = await c.get("/admin/orders/" + o.id);
    assert.equal(r.status, 200); assert.match(r.text, /تأیید و فعال‌سازی پلن/); assert.match(r.text, /src="\/admin\/orders\/receipt\/1"/);
    r = await c.get("/admin/orders/receipt/1");
    assert.equal(r.status, 200); assert.equal(r.type, "image/jpeg");
    assert.equal((await c.get("/admin/orders/receipt/999")).status, 404);
    r = await c.post("/admin/orders/decide", { csrf, id: o.id, decision: "reject", reason: "", reason_custom: "" });
    assert.equal(r.status, 400); assert.match(r.text, /دلیل رد/);
    r = await c.post("/admin/orders/decide", { id: o.id, decision: "approve" });
    assert.equal(r.status, 403, "no CSRF, no decision"); assert.equal(app.payments.order(o.id).status, "submitted");
    r = await c.post("/admin/orders/decide", { csrf, id: o.id, decision: "approve" });
    assert.equal(r.status, 303); assert.equal(app.payments.order(o.id).status, "approved"); assert.equal(app.payments.order(o.id).decided_by, "web:owner");
    await app.idle();
    assert.ok(tg.of("sendMessage").some((m) => m.params.chat_id === USER && /فعال شد/.test(m.params.text)), "the user is told");
    r = await c.post("/admin/orders/decide", { csrf, id: o.id, decision: "reject", reason: "x" });
    assert.equal(r.status, 409); assert.match(r.text, /زودتر بررسی کرد/);
    r = await c.post("/admin/orders/reverse", { csrf, id: o.id, reason: "" });
    assert.equal(r.status, 400);
    r = await c.post("/admin/orders/reverse", { csrf, id: o.id, reason: "برگشت بانکی" });
    assert.equal(r.status, 303); assert.equal(app.payments.order(o.id).status, "reversed"); assert.equal(app.settings.wallet.balance(USER), 0);
    /* codes */
    r = await c.post("/admin/codes/save", { csrf, create: "1", code: "NOWRUZ", kind: "discount", percent: "10", expires: "1499/01/01", plans: "basic", enabled: "on" });
    assert.equal(r.status, 303);
    const code = app.settings.wallet.codeView(app.settings.wallet.codeRow("nowruz"));
    assert.equal(code.percent, 10); assert.equal(J.jday(code.expiresAt), "1499/01/01");
    r = await c.post("/admin/codes/save", { csrf, create: "1", code: "G", kind: "gift" });
    assert.equal(r.status, 400);
    r = await c.get("/admin/codes");
    assert.match(r.text, /NOWRUZ/);
    /* report and CSV */
    const m = J.monthOf(Math.floor(Date.now() / 1000));
    r = await c.get("/admin/finance");
    assert.match(r.text, /روزبه‌روز/); assert.match(r.text, /CSV سفارش‌ها/);
    r = await c.get("/admin/finance?from=bad&to=x");
    assert.match(r.text, /شمسی/);
    r = await c.get("/admin/finance.csv?from=" + encodeURIComponent(m.from) + "&to=" + encodeURIComponent(m.to) + "&what=orders");
    assert.equal(r.status, 200); assert.match(r.type, /text\/csv/); assert.match(r.res.headers.get("content-disposition"), /attachment/);
    const raw = Buffer.from(await (await fetch(c.base + "/admin/finance.csv?from=" + encodeURIComponent(m.from) + "&to=" + encodeURIComponent(m.to), { headers: { Cookie: "__Host-zb_s=" + c.sid } })).arrayBuffer());
    assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 BOM for Excel"); assert.match(r.text, new RegExp(o.code)); assert.match(r.text, /برگشت‌خورده/);
    /* texts */
    r = await c.get("/admin/texts?g=pay");
    assert.match(r.text, /name="t:pay.order"/);
    r = await c.post("/admin/texts", { csrf, g: "btn", "t:btn.plans": "🛍 خرید اشتراک", "t:btn.menu": "" });
    assert.equal(r.status, 303); assert.equal(app.t("btn.plans"), "🛍 خرید اشتراک");
    /* the user's wallet and subscriptions */
    r = await c.get("/admin/users/" + USER);
    assert.match(r.text, /کیف پول/); assert.match(r.text, /گردش کیف پول/);
    r = await c.post("/admin/users/wallet", { csrf, id: USER, amount: "50000", reason: "", nonce: "n1" });
    assert.equal(r.status, 400); assert.match(r.text, /دلیل/);
    r = await c.post("/admin/users/wallet", { csrf, id: USER, amount: "50000", reason: "جبران تأخیر", nonce: "n1" });
    await c.post("/admin/users/wallet", { csrf, id: USER, amount: "50000", reason: "جبران تأخیر", nonce: "n1" });
    assert.equal(app.settings.wallet.balance(USER), 50000, "the same form twice adds once");
    r = await c.post("/admin/users/grant", { csrf, id: USER, plan: "basic", days: "7", note: "هدیه", nonce: "g1" });
    assert.equal(r.status, 303);
    const sub = app.settings.plans.active(USER)[0];
    assert.equal(sub.endsAt - sub.startsAt, 7 * 86400);
    r = await c.post("/admin/users/revoke-sub", { csrf, id: USER, sub: sub.id });
    assert.equal(app.settings.plans.active(USER).length, 0);
    /* JSON routes */
    let j = await c.api("GET", "/api/admin/orders?status=reversed", undefined, false);
    assert.equal(j.status, 403);
    j = await c.api("GET", "/api/admin/orders?status=reversed");
    assert.equal(j.json.ok, true); assert.equal(j.json.orders[0].code, o.code); assert.equal(j.json.orders[0].receipts[0].image, "/admin/orders/receipt/1");
    const o2 = app.payments.createOrder(USER, "basic");
    app.payments.attachReceipt(o2.id, USER, { kind: "text", text: "واریز شد پیگیری 556677889" }); app.payments.submit(o2.id, USER);
    j = await c.api("POST", "/api/admin/orders/decide", { id: o2.id, approve: false, reason: "نرسید" });
    assert.equal(j.json.won, true); assert.equal(j.json.order.status, "rejected");
    j = await c.api("POST", "/api/admin/orders/decide", { id: o2.id, approve: true });
    assert.equal(j.json.won, false);
    j = await c.api("POST", "/api/admin/wallet/adjust", { user: USER, amount: 1000, reason: "" });
    assert.equal(j.status, 400); assert.match(j.json.message, /دلیل/);
    j = await c.api("GET", "/api/admin/finance?from=" + encodeURIComponent(m.from) + "&to=" + encodeURIComponent(m.to));
    assert.equal(j.json.report.totals.reversed, 1);
    j = await c.api("GET", "/api/admin/plans");
    assert.ok(j.json.quotas.media_min && j.json.features.dubbing); assert.deepEqual(j.json.methods.map((x) => x.id), ["card", "wallet", "stars", "gateway", "crypto"]);
    /* the audit log page names the new actions */
    r = await c.get("/admin/audit?action=order");
    assert.match(r.text, /تأیید رسید/); assert.match(r.text, /برگشت رسید/);
    for (const a of ["plan.add", "card.add", "order.approve", "order.reverse", "order.reject", "code.add", "wallet.adjust", "sub.grant", "sub.revoke"]) assert.ok(audit(app, a).length, a);
  } finally { await ctx.close(); }
});
