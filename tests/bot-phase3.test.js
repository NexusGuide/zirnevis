// node --test tests/bot-phase3.test.js — phase 3: Jalali dates, the toman wallet (idempotency keys, no negative,
// adjustments with a reason, gift and discount codes), plans (validation, special prices, subscriptions, quotas and
// who pays for a job, the catalog's «plans» visibility), card-to-card orders (cards, rotation, daily cap and hours,
// unique amounts, expiry, receipts, duplicates and risk, the first decision wins, rejection, reversal), the report and
// CSV, Stars for plans, editable texts, and the whole flow through the bot with two admins.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const J = require("../bot/src/jalali");
const P = require("../bot/src/payments");
const { normQuotas } = require("../bot/src/plans");
const { makeApp, msg, cb, SRT, ADMIN, USER } = require("./bot-fixtures");

const CARD1 = "6037997000000001", CARD2 = "6104331000000001", CARD3 = "5892101000000006", IBAN = "IR050170000000123456789012";
const WHO = { actor: "web:owner", ip: "1.2.3.4" };
const ADMIN2 = 1001;
function app2(extra = {}) { return makeApp(Object.assign({ env: { ADMIN_IDS: ADMIN + "," + ADMIN2 } }, extra)); }
function user(app, id, o = {}) { app.store.touchUser({ id, username: "u" + id, first_name: "U" + id }); if (o.old) app.store.run("UPDATE users SET created_at=? WHERE id=?", Math.floor(Date.now() / 1000) - 30 * 86400, id); return id; }
const Q = (o) => { const q = {}; for (const [k, v] of Object.entries(o)) q[k] = { on: true, limit: v }; return q; };
function basicPlan(app, o = {}) {
  return app.settings.plans.save(Object.assign({ id: "basic", title: "پایه", price: 100000, days: 30, quotas: Q({ sub_files: 10, sub_lines: 100000, sub_chars: 10000000, media_min: 60, jobs_day: 20 }),
    features: { sub_translate: { on: true }, media_src: { on: true }, media_fa: { on: true }, glossary: { on: true } } }, o), WHO, true);
}
function card(app, number = CARD1, o = {}) { return app.payments.saveCard(Object.assign({ number, holder: "علی رضایی", bank: "ملی", iban: IBAN }, o), WHO); }
const audits = (app, action) => app.store.all("SELECT * FROM admin_audit WHERE action=? ORDER BY id", action);

test("jalali: conversions both ways, leap years, parsing Persian digits, day boundaries in Tehran", () => {
  assert.deepEqual(J.toJalali(2025, 3, 21), [1404, 1, 1]);
  assert.deepEqual(J.toJalali(2026, 12, 9), [1405, 9, 18]);
  assert.deepEqual(J.toGregorian(1405, 9, 18), [2026, 12, 9]);
  assert.deepEqual(J.toGregorian(1403, 12, 30), [2025, 3, 20]);
  assert.equal(J.isLeapJ(1403), true); assert.equal(J.isLeapJ(1404), false);
  assert.equal(J.monthDays(1404, 12), 29); assert.equal(J.monthDays(1405, 1), 31); assert.equal(J.monthDays(1405, 7), 30);
  for (let t = 1700000000; t < 1700000000 + 400 * 86400; t += 86400 * 7) { const [y, m, d] = J.jday(t).split("/").map(Number); assert.deepEqual(J.toJalali(...J.toGregorian(y, m, d)), [y, m, d]); }
  const d = J.parse("۱۴۰۵/۹/۱۸");
  assert.equal(d.end - d.start, 86400);
  assert.equal(J.jday(d.start), "1405/09/18"); assert.equal(J.jday(d.end - 1), "1405/09/18"); assert.equal(J.jday(d.end), "1405/09/19");
  assert.equal(J.hhmm(d.start), "00:00", "midnight in Tehran");
  assert.equal(J.parse("1405/13/01"), null); assert.equal(J.parse("1404/12/30"), null); assert.equal(J.parse("x"), null);
});

test("wallet: integer toman only, one row per change with a unique key, never below zero, adjustments need a reason and are audited", () => {
  const { app } = makeApp(), W = app.settings.wallet;
  user(app, USER);
  assert.throws(() => W.move(USER, 1.5, "gift", "k1"), /integer/);
  assert.throws(() => W.move(USER, 10, "gift", ""), /idempotency/);
  assert.equal(W.move(USER, 5000, "gift", "k1").balance, 5000);
  const again = W.move(USER, 5000, "gift", "k1");
  assert.equal(again.dup, true); assert.equal(W.balance(USER), 5000, "the same key twice moves money once");
  assert.throws(() => W.move(USER, -6000, "plan", "k2"), (e) => e.code === "NO_FUNDS");
  assert.equal(W.balance(USER), 5000);
  assert.throws(() => W.adjust(USER, 1000, "", WHO), /دلیل/);
  assert.throws(() => W.adjust(USER, "12.5", "جبران", WHO), /صحیح/);
  const r = W.adjust(USER, "-۷٬۰۰۰", "اصلاح اشتباه", WHO, "n1");
  assert.equal(r.balance, -2000, "an admin may take the wallet below zero");
  assert.equal(W.adjust(USER, -7000, "اصلاح اشتباه", WHO, "n1").dup, true, "a double submit of the same form is a no-op");
  const a = audits(app, "wallet.adjust");
  assert.equal(a.length, 1); assert.equal(a[0].actor, "web:owner"); assert.match(a[0].after, /اصلاح اشتباه/);
  const h = W.history(USER);
  assert.deepEqual(h.map((x) => [x.delta, x.balance, x.kind]), [[-7000, -2000, "admin"], [5000, 5000, "gift"]]);
});

test("codes: gift once per user and up to max uses; discount by percent with a cap, fixed, per plan, minimum price, expiry", () => {
  const { app } = makeApp(), W = app.settings.wallet;
  [USER, 2001, 2002].forEach((u) => user(app, u));
  assert.throws(() => W.saveCode({ code: "a", kind: "gift", amount: 100 }, WHO, true), /۳ تا ۳۲/);
  assert.throws(() => W.saveCode({ code: "GIFT1", kind: "gift" }, WHO, true), /مبلغ هدیه/);
  W.saveCode({ code: "GIFT1", kind: "gift", amount: 20000, maxUses: 2 }, WHO, true);
  assert.throws(() => W.saveCode({ code: "gift1", kind: "gift", amount: 1 }, WHO, true), /از قبل/, "codes are case-insensitive");
  assert.equal(W.redeemGift(USER, "gift1", null).balance, 20000);
  assert.throws(() => W.redeemGift(USER, "GIFT1"), (e) => e.code === "USED");
  W.redeemGift(2001, "GIFT1");
  assert.throws(() => W.redeemGift(2002, "GIFT1"), (e) => e.code === "USED_UP");
  assert.throws(() => W.redeemGift(2002, "NOPE"), (e) => e.code === "BAD_CODE");
  W.saveCode({ code: "OFF20", kind: "discount", percent: 20, maxOff: 15000, plans: "basic", minPrice: 50000 }, WHO, true);
  assert.deepEqual(W.quote(USER, "basic", 100000, "off20"), { code: "OFF20", discount: 15000 }, "20% capped at 15000");
  assert.deepEqual(W.quote(USER, "basic", 60000, "OFF20"), { code: "OFF20", discount: 12000 });
  assert.throws(() => W.quote(USER, "pro", 100000, "OFF20"), (e) => e.code === "PLAN");
  assert.throws(() => W.quote(USER, "basic", 40000, "OFF20"), (e) => e.code === "MIN");
  W.saveCode({ code: "FIX", kind: "discount", amount: 30000, expiresAt: Math.floor(Date.now() / 1000) - 10 }, WHO, true);
  assert.throws(() => W.quote(USER, "basic", 100000, "FIX"), (e) => e.code === "EXPIRED");
  W.saveCode({ code: "FIX", expiresAt: 0 }, WHO);
  assert.equal(W.quote(USER, "basic", 20000, "FIX").discount, 20000, "never more than the price");
  app.settings.set("discount_enabled", false, WHO);
  assert.throws(() => W.quote(USER, "basic", 20000, "FIX"), (e) => e.code === "OFF");
  assert.equal(audits(app, "code.add").length, 3); assert.equal(audits(app, "code.update").length, 1);
});

test("plans: defined by the admin (validation, every quota and feature, models from the catalog), special price, ordering, audit", () => {
  const { app } = makeApp(), PL = app.settings.plans;
  assert.throws(() => PL.save({ id: "x y", title: "x", price: 1 }, WHO, true), /شناسهٔ پلن/);
  assert.throws(() => PL.save({ id: "x", title: "x" }, WHO, true), /قیمت/);
  assert.throws(() => PL.save({ id: "x", title: "x", price: "12.5" }, WHO, true), /صحیح/);
  assert.throws(() => PL.save({ id: "x", title: "x", price: 1, days: 0 }, WHO, true), /دست‌کم 1/);
  assert.throws(() => PL.save({ id: "x", title: "x", price: 1, models: ["nope"] }, WHO, true), /کاتالوگ/);
  assert.throws(() => PL.save({ id: "x", title: "x", price: 1, quotas: { sub_files: { on: true, limit: "-3" } } }, WHO, true), /نامنفی/);
  const p = PL.save({ id: "pro", title: "حرفه‌ای", price: "۲۵۰٬۰۰۰", days: 30, models: ["pro"], quotas: { media_min: { on: "on", limit: "" }, sub_files: { on: true, limit: "50" } }, features: { tones: { on: true, list: "natural, formal" } } }, WHO, true);
  assert.equal(p.price, 250000);
  assert.deepEqual(p.quotas.media_min, { on: true, limit: null }, "empty = unlimited");
  assert.deepEqual(p.quotas.sub_files, { on: true, limit: 50 });
  assert.deepEqual(p.quotas.tokens, { on: false, limit: null }, "every quota has a value");
  assert.deepEqual(p.features.tones, { on: true, list: ["natural", "formal"] });
  assert.equal(p.features.dubbing.on, false);
  basicPlan(app);
  assert.deepEqual(PL.list().map((x) => x.id), ["pro", "basic"]);
  PL.move("basic", -1, WHO);
  assert.deepEqual(PL.list().map((x) => x.id), ["basic", "pro"]);
  PL.setSpecialPrice("pro", USER, "199000", WHO);
  assert.equal(PL.priceFor(USER, p), 199000); assert.equal(PL.priceFor(2001, p), 250000);
  PL.setSpecialPrice("pro", USER, "", WHO);
  assert.equal(PL.priceFor(USER, p), 250000);
  for (const a of ["plan.add", "plan.move", "plan.price_set", "plan.price_delete"]) assert.ok(audits(app, a).length, a);
});

test("plans: who pays for a job — credits without a plan, the plan's quotas, features, models, limits, fallback to credits, plan_only, release", () => {
  const { app } = makeApp(), PL = app.settings.plans;
  user(app, USER);
  basicPlan(app, { quotas: Q({ sub_files: 2, sub_lines: 1000, sub_chars: 100000, jobs_day: 2, max_lines: 500 }), features: { sub_translate: { on: true }, tones: { on: true, list: ["natural"] } }, models: ["eco"] });
  const need = (o) => Object.assign({ metrics: { sub_files: 1, sub_lines: 10, sub_chars: 100, jobs_day: 1 }, each: { max_lines: 10 }, features: ["sub_translate"], tone: "natural", model: "eco" }, o);
  assert.deepEqual(PL.decide(USER, need()), { via: "credits" });
  app.settings.set("plan_mode", "plan_only", WHO);
  assert.deepEqual(PL.decide(USER, need()), { deny: "need_plan" });
  assert.deepEqual(PL.decide(USER, need(), { admin: true }), { via: "credits" }, "admins are never locked out");
  const sub = PL.grant(USER, "basic", { idem: "t1", source: "admin", who: WHO });
  assert.equal(PL.grant(USER, "basic", { idem: "t1" }).id, sub.id, "the same idem → the same subscription");
  assert.equal(PL.decide(USER, need()).via, "plan");
  assert.match(PL.decide(USER, need({ features: ["sub_translate", "glossary"] })).deny, /واژه‌نامه/);
  assert.match(PL.decide(USER, need({ tone: "formal" })).deny, /لحن/);
  assert.match(PL.decide(USER, need({ model: "pro" })).deny, /مدل/);
  assert.match(PL.decide(USER, need({ each: { max_lines: 600 } })).deny, /حداکثر/);
  PL.consume(sub, USER, { sub_files: 1, jobs_day: 1, sub_lines: 10 }, "job:a");
  PL.consume(sub, USER, { sub_files: 1, jobs_day: 1, sub_lines: 10 }, "job:a");
  assert.equal(PL.left(sub, "sub_files"), 1, "consume is idempotent per job");
  PL.consume(sub, USER, { sub_files: 1, jobs_day: 1 }, "job:b");
  assert.match(PL.decide(USER, need()).deny, /مانده/);
  PL.release("job:b"); PL.release("job:b");
  assert.equal(PL.left(sub, "sub_files"), 1, "release is idempotent too");
  assert.equal(PL.left(sub, "jobs_day"), 1);
  /* plan_first with the fallback: what the plan cannot cover goes to credits, with the reason */
  app.settings.set("plan_mode", "plan_first", WHO);
  const fb = PL.decide(USER, need({ metrics: { sub_files: 5 } }));
  assert.equal(fb.via, "credits"); assert.match(fb.why, /مانده/);
  app.settings.set("plan_fallback_credits", false, WHO);
  assert.match(PL.decide(USER, need({ metrics: { sub_files: 5 } })).deny, /مانده/);
  assert.equal(PL.summary(USER)[0].quotas.find((q) => q.key === "sub_files").left, 1);
  PL.revoke(sub.id, WHO, "test");
  assert.deepEqual(PL.decide(USER, need()), { via: "credits" });
  assert.ok(audits(app, "sub.grant").length && audits(app, "sub.revoke").length);
});

test("plans: renew stacks or runs in parallel; the catalog's «plans» visibility shows a model to subscribers only", () => {
  const { app } = makeApp(), PL = app.settings.plans;
  user(app, USER); user(app, 2001);
  basicPlan(app);
  app.settings.catalog.save({ id: "vip", title: "ویژه", role: "translate", provider: "deepseek", model: "deepseek-v4-pro", visibility: "plans", plans: ["basic"] }, WHO);
  const ids = (u) => app.engine.models(u).map((m) => m.id);
  assert.ok(!ids(USER).includes("vip"));
  const a = PL.grant(USER, "basic", { idem: "a" });
  assert.ok(ids(USER).includes("vip")); assert.ok(!ids(2001).includes("vip"));
  const b = PL.grant(USER, "basic", { idem: "b" });
  assert.equal(b.startsAt, a.startsAt, "parallel by default");
  app.settings.set("plan_renew", "stack", WHO);
  const c = PL.grant(USER, "basic", { idem: "c" });
  assert.equal(c.startsAt, Math.max(a.endsAt, b.endsAt), "stack: starts when the current one ends");
});

test("cards: validation (Luhn, IBAN, hours), audit with the number masked; rotation, daily cap and active hours choose the card", () => {
  const { app } = makeApp(), PY = app.payments;
  assert.throws(() => card(app, "6037997000000002"), /رقم کنترل/);
  assert.throws(() => card(app, "123"), /۱۶ رقم/);
  assert.throws(() => card(app, CARD1, { iban: "IR000000000000000000000000" }), /شبا/);
  assert.throws(() => card(app, CARD1, { activeFrom: "25:00" }), /HH:MM/);
  const c1 = card(app, "۶۰۳۷-۹۹۷۰-۰۰۰۰-۰۰۰۱"), c2 = card(app, CARD2, { iban: "" });
  assert.equal(c1.number, CARD1);
  const au = audits(app, "card.add");
  assert.equal(au.length, 2); assert.ok(!au[0].after.includes(CARD1), "the audit log keeps the card number masked"); assert.match(au[0].after, /603799\*\*\*\*\*\*0001/);
  /* rr alternates */
  app.settings.set("card_rotation", "rr", WHO);
  let first = PY.rotate(PY.eligibleCards(1000), 1000)[0].id; app.store.kvSet("pay:rr_last", first);
  assert.notEqual(PY.rotate(PY.eligibleCards(1000), 1000)[0].id, first);
  /* priority: the first by order */
  app.settings.set("card_rotation", "priority", WHO);
  assert.equal(PY.rotate(PY.eligibleCards(1000), 1000)[0].id, c1.id);
  /* a cap the amount would pass, and hours that are closed now, take a card out */
  PY.saveCard({ id: c1.id, dailyCap: 500 }, WHO);
  assert.deepEqual(PY.eligibleCards(1000).map((x) => x.id), [c2.id]);
  const now = J.hhmm(Math.floor(Date.now() / 1000)), h = Number(now.slice(0, 2));
  const closed = [String((h + 2) % 24).padStart(2, "0") + ":00", String((h + 3) % 24).padStart(2, "0") + ":00"];
  PY.saveCard({ id: c2.id, activeFrom: closed[0], activeTo: closed[1] }, WHO);
  assert.deepEqual(PY.eligibleCards(1000), []);
  assert.equal(P.inHours("22:00", "06:00", null) === P.inHours("22:00", "06:00"), true);
  assert.equal(P.inHours("", "", 0), true);
});

test("orders: unique amounts per card, open-order cap, wallet part held, expiry gives it back; wallet pays a whole plan at once", () => {
  const { app } = makeApp(), PY = app.payments, W = app.settings.wallet;
  basicPlan(app); card(app);
  app.settings.set("pay_offset_min", 1, WHO); app.settings.set("pay_offset_max", 5, WHO); app.settings.set("pay_max_open", 1, WHO);
  const amounts = new Set();
  for (let u = 3000; u < 3005; u++) { user(app, u); const o = PY.createOrder(u, "basic"); assert.ok(o.amount >= 100001 && o.amount <= 100005, String(o.amount)); amounts.add(o.amount); assert.equal(o.status, "open"); assert.match(o.code, /^P\d{8}$/); }
  assert.equal(amounts.size, 5, "five open orders, five different amounts");
  user(app, 3005);
  assert.throws(() => PY.createOrder(3005, "basic"), (e) => e.code === "NO_CARD", "the range is full on the only card");
  assert.throws(() => PY.createOrder(3000, "basic"), (e) => e.code === "TOO_MANY");
  /* sub mode: a little less than the price */
  app.settings.set("pay_offset_mode", "sub", WHO); app.settings.set("pay_offset_max", 999, WHO);
  user(app, 3006);
  const os = PY.createOrder(3006, "basic");
  assert.ok(os.amount < 100000 && os.amount >= 99001); assert.equal(os.charge, os.amount);
  app.settings.set("pay_offset_mode", "add", WHO);
  /* wallet part held, discount reserved; expiry gives both back */
  user(app, 3007); W.move(3007, 30000, "gift", "g3007");
  W.saveCode({ code: "HALF", kind: "discount", percent: 50, maxUses: 1 }, WHO, true);
  const o = PY.createOrder(3007, "basic", { code: "half" });
  assert.equal(o.discount, 50000); assert.equal(o.wallet_used, 30000); assert.ok(o.amount > 20000 && o.amount < 21000); assert.equal(o.charge, 20000);
  assert.equal(W.balance(3007), 0);
  assert.throws(() => W.quote(3006, "basic", 100000, "HALF"), (e) => e.code === "USED_UP", "reserved by the open order");
  app.store.run("UPDATE orders SET expires_at=? WHERE id=?", Math.floor(Date.now() / 1000) - 1, o.id);
  const ex = PY.sweep();
  assert.deepEqual(ex.map((x) => x.id), [o.id]); assert.equal(PY.order(o.id).status, "expired");
  assert.equal(W.balance(3007), 30000, "the hold came back");
  assert.equal(W.quote(3006, "basic", 100000, "HALF").discount, 50000, "the discount is free again");
  /* the wallet pays a whole plan: approved at once, plan granted */
  W.move(3007, 70000, "gift", "g3007b");
  const ow = PY.createOrder(3007, "basic", { method: "wallet" });
  assert.equal(ow.status, "approved"); assert.equal(ow.method, "wallet"); assert.equal(W.balance(3007), 0);
  assert.equal(app.settings.plans.active(3007)[0].planId, "basic");
  /* cancelling an open order */
  user(app, 3008);
  const oc = PY.createOrder(3008, "basic");
  assert.equal(PY.cancel(oc.id, 3008).status, "cancelled");
  assert.throws(() => PY.cancel(oc.id, 3008), (e) => e.code === "NOT_OPEN");
  app.settings.set("pay_card_enabled", false, WHO);
  assert.throws(() => PY.createOrder(3008, "basic"), (e) => e.code === "METHOD_OFF");
});

test("receipts and review: photo/SMS hashes, duplicates flagged or refused, risk labels, approval moves exact toman and grants the plan, first decision wins, rejection, reversal", () => {
  const { app } = makeApp(), PY = app.payments, W = app.settings.wallet;
  basicPlan(app); card(app);
  user(app, USER, { old: true }); user(app, 2001); W.move(USER, 10000, "gift", "gU");
  const o = PY.createOrder(USER, "basic");
  assert.equal(o.wallet_used, 10000); assert.equal(o.charge, 90000);
  assert.throws(() => PY.submit(o.id, USER), (e) => e.code === "NO_RECEIPT");
  assert.throws(() => PY.attachReceipt(o.id, 2001, { kind: "text", text: "x" }), (e) => e.code === "NO_ORDER");
  PY.attachReceipt(o.id, USER, { kind: "photo", fileId: "F1", fileUniqueId: "U1", bytes: Buffer.from("photo-1") });
  const sms = "بانک ملی\nانتقال کارت به کارت\nمبلغ: " + (o.amount * 10).toLocaleString("en-US") + " ریال\nشماره پیگیری: ۱۲۳۴۵۶۷۸۹\n۱۴۰۵/۰۹/۱۸";
  const r = PY.attachReceipt(o.id, USER, { kind: "text", text: sms });
  assert.equal(r.tracking, "123456789"); assert.equal(r.amount_seen, o.amount, "the rial amount in the SMS matches the order");
  app.settings.set("pay_max_photos", 1, WHO);
  assert.throws(() => PY.attachReceipt(o.id, USER, { kind: "photo", fileId: "F2" }), (e) => e.code === "MAX_PHOTOS");
  const s1 = PY.submit(o.id, USER);
  assert.equal(s1.status, "submitted");
  assert.deepEqual(JSON.parse(s1.risk).map((l) => l.id), ["fast"], "a receipt a moment after the order");
  assert.throws(() => PY.attachReceipt(o.id, USER, { kind: "text", text: "another text here" }), (e) => e.code === "NOT_OPEN");
  /* another user re-uses the same photo and tracking number: flagged */
  const o2 = PY.createOrder(2001, "basic");
  PY.attachReceipt(o2.id, 2001, { kind: "photo", fileId: "F9", fileUniqueId: "U9", bytes: Buffer.from("photo-1") });
  PY.attachReceipt(o2.id, 2001, { kind: "text", text: "پیگیری 123456789 مبلغ 5,000,000 ریال" });
  const s2 = PY.submit(o2.id, 2001), labels = JSON.parse(s2.risk).map((l) => l.id).sort();
  assert.deepEqual(labels, ["amount_mismatch", "dup_photo", "dup_tracking", "fast", "new_user"]);
  assert.equal(PY.level(s2.risk_score), "high");
  /* block mode refuses a duplicate */
  app.settings.set("dup_receipt_action", "block", WHO);
  user(app, 2002);
  const o3 = PY.createOrder(2002, "basic");
  assert.throws(() => PY.attachReceipt(o3.id, 2002, { kind: "photo", fileId: "F7", fileUniqueId: "U1" }), (e) => e.code === "DUP");
  /* approval: +amount, −charge, plan granted; the second decision loses */
  assert.throws(() => PY.decide(o.id, { approve: false, who: WHO }), /دلیل/);
  const d1 = PY.decide(o.id, { approve: true, who: { actor: "tg:" + ADMIN } });
  assert.equal(d1.won, true); assert.equal(d1.order.status, "approved"); assert.ok(d1.sub);
  const d2 = PY.decide(o.id, { approve: false, reason: "x", who: { actor: "tg:" + ADMIN2 } });
  assert.equal(d2.won, false); assert.equal(d2.order.decided_by, "tg:" + ADMIN);
  assert.equal(W.balance(USER), o.amount - 90000, "the offset stays in the wallet");
  assert.deepEqual(W.history(USER).map((x) => [x.kind, x.delta]).reverse(), [["gift", 10000], ["hold", -10000], ["receipt", o.amount], ["plan", -90000]]);
  assert.equal(app.settings.plans.active(USER).length, 1);
  assert.equal(audits(app, "order.approve")[0].actor, "tg:" + ADMIN);
  /* reversal: the wallet is back where it was before the order, the plan revoked */
  assert.throws(() => PY.reverse(o.id, WHO, ""), /دلیل/);
  const rv = PY.reverse(o.id, WHO, "واریز برگشت خورد");
  assert.equal(rv.status, "reversed"); assert.equal(W.balance(USER), 10000);
  assert.equal(app.settings.plans.active(USER).length, 0);
  assert.throws(() => PY.reverse(o.id, WHO, "دوباره"), (e) => e.code === "NOT_APPROVED");
  assert.equal(audits(app, "order.reverse").length, 1);
  const rj = PY.decide(o2.id, { approve: false, reason: "رسید تکراری", who: WHO });
  assert.equal(rj.won, true); assert.equal(rj.order.reason, "رسید تکراری");
});

test("report and CSV: Jalali days, approved / rejected / reversed / gifts / adjustments, CSV with BOM and Jalali dates", () => {
  const { app } = makeApp(), PY = app.payments, W = app.settings.wallet;
  basicPlan(app); card(app);
  user(app, USER, { old: true }); user(app, 2001, { old: true });
  const a = PY.createOrder(USER, "basic"); PY.attachReceipt(a.id, USER, { kind: "photo", fileId: "A", fileUniqueId: "A" }); PY.submit(a.id, USER); PY.decide(a.id, { approve: true, who: WHO });
  const b = PY.createOrder(2001, "basic"); PY.attachReceipt(b.id, 2001, { kind: "photo", fileId: "B", fileUniqueId: "B" }); PY.submit(b.id, 2001); PY.decide(b.id, { approve: false, reason: "نرسید", who: WHO });
  W.adjust(2001, 5000, "جبران", WHO);
  const m = J.monthOf(Math.floor(Date.now() / 1000)), R = PY.report(m.from, m.to);
  assert.equal(R.totals.approved, 1); assert.equal(R.totals.amount, a.amount); assert.equal(R.totals.rejected, 1); assert.equal(R.totals.adjust, 5000);
  assert.equal(R.days.length, J.monthDays(...m.from.split("/").slice(0, 2).map(Number)));
  assert.deepEqual(R.plans.map((p) => [p.plan_id, p.n]), [["basic", 1]]);
  assert.throws(() => PY.report("1405/09/10", "1405/09/01"), /پیش از/);
  assert.throws(() => PY.report("bad", "1405/09/01"), /شمسی/);
  const csv = PY.csv(m.from, m.to, "orders");
  assert.ok(csv.startsWith("\ufeff")); assert.match(csv, /کد سفارش/); assert.match(csv, new RegExp(a.code)); assert.match(csv, /14\d\d\/\d\d\/\d\d \d\d:\d\d/);
  assert.ok(!csv.includes(CARD1), "the card number is masked in the CSV");
  assert.match(PY.csv(m.from, m.to, "wallet"), /جبران/);
});

test("bot: plans and wallet in the menu, a card order, a receipt photo, review by two admins (first wins, the other's message updated), the user told", async () => {
  const { app, tg } = app2();
  await app.init();
  basicPlan(app); card(app);
  tg.files.R1 = "receipt-bytes";
  await app.handleUpdate(msg(USER, "/start"));
  const menu = JSON.stringify(tg.last("sendMessage").params.reply_markup);
  assert.match(menu, /p:l/); assert.match(menu, /p:wal/);
  await app.handleUpdate(cb(USER, "p:l"));
  assert.match(JSON.stringify(tg.last("editMessageText").params.reply_markup), /p:v:basic/);
  await app.handleUpdate(cb(USER, "p:v:basic"));
  let e = tg.last("editMessageText").params;
  assert.match(e.text, /پایه/); assert.match(e.text, /۱۰۰٬۰۰۰ تومان/); assert.match(JSON.stringify(e.reply_markup), /p:c:basic/);
  await app.handleUpdate(cb(USER, "p:c:basic"));
  e = tg.last("editMessageText").params;
  const o = app.payments.openOrders(USER)[0];
  assert.ok(e.text.includes(P.fmtCard(CARD1))); assert.match(e.text, /علی رضایی/); assert.match(e.text, new RegExp(o.code));
  /* a photo without pressing «send receipt» still counts */
  await app.handleUpdate(msg(USER, undefined, { photo: [{ file_id: "R0s", file_unique_id: "r0s", width: 90 }, { file_id: "R1", file_unique_id: "r1", width: 1280 }] }));
  assert.match(tg.last("sendMessage").params.text, /رسید دریافت شد/);
  assert.equal(app.payments.receipts(o.id)[0].photo_hash.length, 64, "the photo's bytes are hashed");
  await app.handleUpdate(cb(USER, "p:f:" + o.id));
  await app.idle();
  const photos = tg.of("sendPhoto").filter((c) => c.params.reply_markup);
  assert.deepEqual(photos.map((c) => c.params.chat_id).sort(), [ADMIN, ADMIN2], "every admin gets it");
  assert.match(photos[0].params.caption, /ریسک/); assert.match(JSON.stringify(photos[0].params.reply_markup), /r:ok:/);
  /* admin 1 confirms, admin 2 is late */
  await app.handleUpdate(cb(ADMIN, "r:ok:" + o.id));
  assert.match(JSON.stringify(tg.last("editMessageReplyMarkup").params.reply_markup), /r:okk:/);
  await app.handleUpdate(cb(ADMIN, "r:okk:" + o.id));
  await app.idle();
  assert.equal(app.payments.order(o.id).status, "approved");
  const edits = tg.of("editMessageCaption");
  assert.equal(edits.length, 2, "both admins' review messages are updated"); assert.match(edits[0].params.caption, /تأیید شد توسط tg:1000/);
  assert.ok(tg.of("sendMessage").some((c) => c.params.chat_id === USER && /تأیید شد و پلن «پایه» فعال شد/.test(c.params.text)));
  await app.handleUpdate(cb(ADMIN2, "r:okk:" + o.id));
  assert.match(tg.last("answerCallbackQuery").params.text, /تأییدشده/);
  /* the wallet screen shows the plan and what is left */
  await app.handleUpdate(cb(USER, "p:wal"));
  assert.match(tg.last("editMessageText").params.text, /پایه — تا/);
});

test("bot: rejection with a ready reason or an admin's own words; gift and discount codes from the bot", async () => {
  const { app, tg } = app2();
  await app.init();
  basicPlan(app); card(app);
  app.settings.wallet.saveCode({ code: "HELLO", kind: "gift", amount: 25000 }, WHO, true);
  app.settings.wallet.saveCode({ code: "OFF", kind: "discount", amount: 20000 }, WHO, true);
  await app.handleUpdate(msg(USER, "/start"));
  await app.handleUpdate(cb(USER, "p:g"));
  await app.handleUpdate(msg(USER, "hello"));
  assert.match(tg.last("sendMessage").params.text, /۲۵٬۰۰۰ تومان به کیف پول/);
  await app.handleUpdate(cb(USER, "p:d:basic"));
  await app.handleUpdate(msg(USER, "off"));
  assert.ok(tg.of("sendMessage").some((c) => /کد «OFF» اعمال شد/.test(c.params.text)));
  assert.match(tg.last("sendMessage").params.text, /مبلغ نهایی: ۸۰٬۰۰۰ تومان/);
  await app.handleUpdate(cb(USER, "p:c:basic"));
  const o = app.payments.openOrders(USER)[0];
  assert.equal(o.discount, 20000); assert.equal(o.wallet_used, 25000);
  await app.handleUpdate(cb(USER, "p:r:" + o.id));
  await app.handleUpdate(msg(USER, "مبلغ " + o.amount + " تومان واریز شد پیگیری 98765432"));
  await app.handleUpdate(cb(USER, "p:f:" + o.id));
  await app.idle();
  assert.ok(tg.of("sendMessage").some((c) => c.params.chat_id === ADMIN && /98765432/.test(c.params.text)), "a text receipt goes as text");
  await app.handleUpdate(cb(ADMIN, "r:no:" + o.id));
  assert.match(JSON.stringify(tg.last("editMessageReplyMarkup").params.reply_markup), /r:rr:/);
  await app.handleUpdate(cb(ADMIN, "r:rc:" + o.id));
  await app.handleUpdate(msg(ADMIN, "مبلغ به حساب نیامده"));
  await app.idle();
  const ord = app.payments.order(o.id);
  assert.equal(ord.status, "rejected"); assert.equal(ord.reason, "مبلغ به حساب نیامده");
  assert.equal(app.settings.wallet.balance(USER), 25000, "the held wallet part is back");
  assert.ok(tg.of("sendMessage").some((c) => c.params.chat_id === USER && /دلیل: مبلغ به حساب نیامده/.test(c.params.text)));
});

test("bot: a translation paid by the plan costs no credits and uses its quota; a failed one gives the quota back", async () => {
  const { app, tg } = makeApp();
  await app.init();
  user(app, USER);
  basicPlan(app);
  app.settings.plans.grant(USER, "basic", { idem: "g", source: "admin" });
  const before = app.store.user(USER).credits;
  tg.files.S1 = SRT;
  await app.handleUpdate(msg(USER, undefined, { document: { file_id: "S1", file_name: "a.srt", file_size: SRT.length } }));
  assert.match(tg.last("sendMessage").params.text, /از سهمیهٔ پلن «پایه»/);
  const b = app.openBatch(USER);
  await app.handleUpdate(cb(USER, "b:" + b.id + ":go"));
  await app.idle();
  assert.equal(app.store.user(USER).credits, before, "no credits taken");
  const sub = app.settings.plans.active(USER)[0];
  assert.equal(app.settings.plans.left(sub, "sub_files"), 9);
  assert.equal(app.settings.plans.left(sub, "sub_lines"), 100000 - 3);
  /* a model service that fails → the quota comes back */
  const { app: a2, tg: t2 } = makeApp({ fetch: async () => new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 }) });
  await a2.init();
  user(a2, USER); basicPlan(a2); a2.settings.plans.grant(USER, "basic", { idem: "g", source: "admin" });
  t2.files.S1 = SRT;
  await a2.handleUpdate(msg(USER, undefined, { document: { file_id: "S1", file_name: "a.srt", file_size: SRT.length } }));
  await a2.handleUpdate(cb(USER, "b:" + a2.openBatch(USER).id + ":go"));
  await a2.idle();
  const s2 = a2.settings.plans.active(USER)[0];
  assert.equal(a2.settings.plans.left(s2, "sub_files"), 10, "the failed file's quota is back");
  assert.ok(t2.of("sendMessage").some((c) => /سهمیهٔ پلنِ این فایل برگشت/.test(c.params.text)));
  /* plan_only without a plan: the card says so */
  app.settings.set("plan_mode", "plan_only", WHO);
  user(app, 2005);
  await app.handleUpdate(msg(2005, undefined, { document: { file_id: "S1", file_name: "b.srt", file_size: SRT.length } }));
  assert.match(tg.last("sendMessage").params.text, /پلن فعال لازم است/);
});

test("Stars for plans: the invoice, pre-checkout checks the price, the payment grants the plan once, a refund revokes it", async () => {
  const { app, tg } = makeApp();
  await app.init();
  basicPlan(app, { stars: 300 });
  await app.handleUpdate(msg(USER, "/start"));
  await app.handleUpdate(cb(USER, "p:s:basic"));
  const inv = tg.last("sendInvoice").params;
  assert.equal(inv.currency, "XTR"); assert.deepEqual(inv.prices, [{ label: "پایه", amount: 300 }]); assert.equal(inv.payload, "plan:basic:" + USER + ":300");
  await app.handleUpdate({ update_id: 1, pre_checkout_query: { id: "pc1", from: { id: USER }, currency: "XTR", total_amount: 200, invoice_payload: inv.payload } });
  assert.equal(tg.last("answerPreCheckoutQuery").params.ok, false);
  await app.handleUpdate({ update_id: 2, pre_checkout_query: { id: "pc2", from: { id: USER }, currency: "XTR", total_amount: 300, invoice_payload: inv.payload } });
  assert.equal(tg.last("answerPreCheckoutQuery").params.ok, true);
  const paid = msg(USER, undefined, { successful_payment: { currency: "XTR", total_amount: 300, invoice_payload: inv.payload, telegram_payment_charge_id: "chg-1" } });
  await app.handleUpdate(paid); await app.handleUpdate(paid);
  assert.equal(app.settings.plans.active(USER).length, 1, "once");
  assert.ok(tg.of("sendMessage").some((c) => /با Telegram Stars خریده و فعال شد/.test(c.params.text)));
  await app.billing.refund("chg-1", ADMIN);
  assert.equal(app.settings.plans.active(USER).length, 0);
  app.settings.set("pay_stars_enabled", false, WHO);
  assert.equal(app.billing.starsPlan("basic"), null);
});

test("texts: every registered text and button can be changed (effective at once, audited) and reset to the default", async () => {
  const { app, tg } = makeApp();
  await app.init();
  const keys = app.texts.list().map((x) => x.key);
  for (const k of ["welcome", "btn.plans", "pay.order", "pay.btn.card", "media.busy"]) assert.ok(keys.includes(k), k);
  app.texts.save({ welcome: "سلام سفارشی", "btn.plans": "🛍 پلن‌ها" }, WHO);
  await app.handleUpdate(msg(USER, "/start"));
  const m = tg.last("sendMessage").params;
  assert.equal(m.text, "سلام سفارشی"); assert.match(JSON.stringify(m.reply_markup), /🛍 پلن‌ها|p:wal/);
  assert.throws(() => app.texts.save({ "btn.plans": "x".repeat(65) }, WHO), /۶۴/);
  app.texts.save({ welcome: "" }, WHO);
  assert.notEqual(app.t("welcome"), "سلام سفارشی");
  assert.ok(audits(app, "setting.set").some((a) => a.target === "texts"));
  assert.deepEqual(normQuotas({}).sub_files, { on: false, limit: null });
});
