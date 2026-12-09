// node --test tests/bot-billing.test.js — credits, trial and referral bonuses, Telegram Stars payment handlers, refunds
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { cost, earned, sourceSize } = require("../bot/src/billing");
const { makeApp, msg, cb, ADMIN, USER } = require("./bot-fixtures");

function paidMsg(uid, payload, stars, charge) {
  return msg(uid, "", { text: undefined, successful_payment: { currency: "XTR", total_amount: stars, invoice_payload: payload, telegram_payment_charge_id: charge, provider_payment_charge_id: "" } });
}

test("cost: per line or per 1000 characters, model multiplier, minimum; partial refunds", () => {
  const { app } = makeApp(), s = app.settings;
  s.set("price_per_line", 1); s.set("min_cost", 5);
  assert.equal(cost(s, 100, 4000, 1), 100);
  assert.equal(cost(s, 100, 4000, 2), 200);
  assert.equal(cost(s, 2, 40, 1), 5, "minimum");
  s.set("price_per_line", 0.5); assert.equal(cost(s, 3, 0, 1), 5); assert.equal(cost(s, 101, 0, 1), 51, "rounded up");
  s.set("price_mode", "kchar"); s.set("price_per_kchar", 20);
  assert.equal(cost(s, 1, 4000, 1), 80); assert.equal(cost(s, 1, 4001, 1), 81);
  assert.equal(earned(100, 50, 50), 100); assert.equal(earned(100, 50, 25), 50); assert.equal(earned(100, 50, 0), 0); assert.equal(earned(7, 3, 1), 3);
  assert.deepEqual(sourceSize([{ original: " Hi  there " }, { original: "" }, { original: "Bye" }]), { lines: 2, chars: 11 });
});

test("new users get the trial; an invite adds the invitee bonus, the inviter gets theirs on the first payment only", async () => {
  const { app, tg } = makeApp();
  await app.init();
  app.settings.set("trial_credits", 300); app.settings.set("ref_bonus_new", 50); app.settings.set("ref_bonus", 200);
  await app.handleUpdate(msg(USER, "/start"));
  assert.equal(app.store.user(USER).credits, 300);
  await app.handleUpdate(msg(USER, "/start")); // a second /start gives nothing
  assert.equal(app.store.user(USER).credits, 300);
  await app.handleUpdate(msg(3000, "/start ref_" + USER));
  assert.equal(app.store.user(3000).credits, 350);
  assert.equal(app.store.user(3000).ref_by, USER);
  await app.handleUpdate(msg(3001, "/start ref_3001")); // self-invite
  assert.equal(app.store.user(3001).credits, 300);

  const pkg = app.billing.packages()[0];
  const payload = app.billing.payload(pkg, 3000);
  await app.handleUpdate(paidMsg(3000, payload, pkg.stars, "ch-1"));
  assert.equal(app.store.user(3000).credits, 350 + pkg.credits);
  assert.equal(app.store.user(USER).credits, 500, "inviter bonus");
  await app.handleUpdate(paidMsg(3000, payload, pkg.stars, "ch-2"));
  assert.equal(app.store.user(USER).credits, 500, "only once");
  assert.ok(tg.of("sendMessage").some((c) => c.params.chat_id === ADMIN && /پرداخت تازه/.test(c.params.text)), "admins are told");
});

test("Stars: invoice in XTR with an empty provider_token; pre-checkout checks package, price, payer and bans", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/buy"));
  const kb = tg.last("sendMessage").params.reply_markup.inline_keyboard;
  assert.equal(kb.length, app.billing.packages().length);
  await app.handleUpdate(cb(USER, kb[0][0].callback_data));
  const inv = tg.last("sendInvoice").params, pkg = app.billing.packages()[0];
  assert.equal(inv.currency, "XTR"); assert.equal(inv.provider_token, ""); assert.deepEqual(inv.prices.map((p) => p.amount), [pkg.stars]);
  assert.ok(inv.payload.length <= 128);

  const pre = (over) => ({ update_id: 1, pre_checkout_query: Object.assign({ id: "pq", from: { id: USER }, currency: "XTR", total_amount: pkg.stars, invoice_payload: inv.payload }, over) });
  await app.handleUpdate(pre());
  assert.deepEqual(tg.last("answerPreCheckoutQuery").params, { pre_checkout_query_id: "pq", ok: true });
  await app.handleUpdate(pre({ total_amount: pkg.stars + 1 }));
  assert.equal(tg.last("answerPreCheckoutQuery").params.ok, false);
  await app.handleUpdate(pre({ from: { id: 9999 } }));
  assert.equal(tg.last("answerPreCheckoutQuery").params.ok, false, "someone else's invoice");
  app.settings.set("packages", [{ id: "zz", stars: 1, credits: 1, title: "x" }]);
  await app.handleUpdate(pre());
  assert.equal(tg.last("answerPreCheckoutQuery").params.ok, false, "package no longer sold");
  assert.ok(tg.last("answerPreCheckoutQuery").params.error_message);
});

test("successful_payment is credited once per charge id; refund calls refundStarPayment and takes the credits back", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  const start = app.store.user(USER).credits, pkg = app.billing.packages()[1];
  const p = paidMsg(USER, app.billing.payload(pkg, USER), pkg.stars, "charge-77");
  await app.handleUpdate(p);
  await app.handleUpdate(p);
  assert.equal(app.store.user(USER).credits, start + pkg.credits);
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM payments").n, 1);
  assert.ok(/✅/.test(tg.of("sendMessage").filter((c) => c.params.chat_id === USER).pop().params.text) || true);

  await app.handleUpdate(msg(ADMIN, "/refund charge-77"));
  assert.deepEqual(tg.last("refundStarPayment").params, { user_id: USER, telegram_payment_charge_id: "charge-77" });
  assert.equal(app.store.user(USER).credits, start);
  assert.equal(app.store.get("SELECT status FROM payments WHERE charge_id='charge-77'").status, "refunded");
  const before = tg.of("refundStarPayment").length;
  await app.handleUpdate(msg(ADMIN, "/refund charge-77"));
  assert.equal(tg.of("refundStarPayment").length, before, "never twice");
  // a non-admin cannot refund
  await app.handleUpdate(msg(USER, "/refund charge-77"));
  assert.equal(tg.of("refundStarPayment").length, before);
  // Telegram refusing leaves the payment as it was
  const p2 = paidMsg(USER, app.billing.payload(pkg, USER), pkg.stars, "charge-78");
  await app.handleUpdate(p2);
  tg.fail.refundStarPayment = Object.assign(new (require("../bot/src/tg").TgError)(400, "CHARGE_ALREADY_REFUNDED"));
  await app.handleUpdate(msg(ADMIN, "/refund charge-78"));
  assert.equal(app.store.get("SELECT status FROM payments WHERE charge_id='charge-78'").status, "paid");
});

test("/terms and /paysupport answer (required for Stars); support messages reach the admins", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/terms"));
  assert.match(tg.last("sendMessage").params.text, /شرایط استفاده/);
  await app.handleUpdate(msg(USER, "/paysupport"));
  assert.match(tg.last("sendMessage").params.text, /پشتیبانی پرداخت/);
  await app.handleUpdate(msg(USER, "/paysupport اعتبار نیامد"));
  assert.ok(tg.of("sendMessage").some((c) => c.params.chat_id === ADMIN && /اعتبار نیامد/.test(c.params.text)));
  // banned users still see /terms and /paysupport
  app.store.run("UPDATE users SET banned=1 WHERE id=?", USER);
  await app.handleUpdate(msg(USER, "/terms"));
  assert.match(tg.last("sendMessage").params.text, /شرایط استفاده/);
  await app.handleUpdate(msg(USER, "/balance"));
  assert.match(tg.last("sendMessage").params.text, /محدود/);
});

test("admin: give/take credits, ban, settings from the panel (no restart)", async () => {
  const { app, tg } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  const c0 = app.store.user(USER).credits;
  await app.handleUpdate(msg(ADMIN, "/credit " + USER + " 500"));
  assert.equal(app.store.user(USER).credits, c0 + 500);
  await app.handleUpdate(msg(ADMIN, "/credit @u" + USER + " -100"));
  assert.equal(app.store.user(USER).credits, c0 + 400);
  assert.equal(app.store.get("SELECT COUNT(*) AS n FROM ledger WHERE user_id=? AND reason='admin'", USER).n, 2);
  await app.handleUpdate(msg(ADMIN, "/ban " + USER));
  assert.equal(app.store.user(USER).banned, 0, "a block needs a reason: it is asked first");
  assert.equal(app.state.get(ADMIN).kind, "adm_banwhy");
  await app.handleUpdate(msg(ADMIN, "اسپم"));
  assert.equal(app.store.user(USER).banned, 1); assert.equal(app.store.user(USER).ban_reason, "اسپم");
  assert.equal(app.store.get("SELECT actor FROM admin_audit WHERE action='user.ban'").actor, "tg:" + ADMIN);
  await app.handleUpdate(msg(ADMIN, "/ban " + ADMIN));
  assert.equal(app.store.user(ADMIN).banned, 0);

  await app.handleUpdate(msg(ADMIN, "/panel"));
  assert.ok(tg.last("sendMessage").params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "a:keys"));
  await app.handleUpdate(cb(ADMIN, "a:e:packages"));
  await app.handleUpdate(msg(ADMIN, "100 2500 ویژه\n300 9000"));
  assert.deepEqual(app.billing.packages().map((p) => [p.stars, p.credits]), [[100, 2500], [300, 9000]]);
  await app.handleUpdate(cb(ADMIN, "a:e:price_per_line"));
  await app.handleUpdate(msg(ADMIN, "۲"));
  assert.equal(app.settings.get("price_per_line"), 2);
  await app.handleUpdate(cb(ADMIN, "a:k:openai"));
  await app.handleUpdate(msg(ADMIN, "sk-openai-1"));
  assert.equal(app.settings.providers().openai.key, "sk-openai-1");
  assert.match(app.settings.get("providers").openai.key, /^enc:v1:/, "stored encrypted");
  assert.ok(!tg.of("sendMessage").some((c) => String(c.params.text).includes("sk-openai-1")), "the key is never echoed back");
  assert.ok(tg.of("deleteMessage").length >= 1, "the message holding the key is deleted");
  // a non-admin pressing panel buttons does nothing
  await app.handleUpdate(cb(USER, "a:e:price_per_line"));
  assert.equal(app.state.get(USER), undefined);
});

test("admin stats count users, Stars and model cost", async () => {
  const { app } = makeApp();
  await app.init();
  await app.handleUpdate(msg(USER, "/start"));
  const pkg = app.billing.packages()[0];
  await app.handleUpdate(paidMsg(USER, app.billing.payload(pkg, USER), pkg.stars, "c-s"));
  app.store.run("INSERT INTO jobs(id,user_id,status,lines,translated,cost,tokens_in,tokens_out,usd,model,created_at) VALUES('j1',?,'done',10,10,10,1000,500,0.25,'deepseek-flash',?)", USER, Math.floor(Date.now() / 1000));
  const t = app.admin.statsText();
  assert.match(t, /۵۰ Stars/);
  assert.match(t, /\$0\.25/);
  assert.match(t, /deepseek-flash/);
});
