/* The Telegram side of phase 3: plans, card-to-card orders and receipts, the wallet and codes for users, and the review
   of receipts by every admin (the first decision wins; the other admins' messages are updated). Every text and button
   here is in the texts registry (texts.js, group «pay»), so the admin edits them in the panel.

   Callback data — users: p:l (plans) · p:v:<plan> · p:c:<plan> (card order) · p:w:<plan> (wallet) · p:s:<plan> (Stars)
   · p:d:<plan> (discount code) · p:o:<order> · p:r:<order> (send receipt) · p:f:<order> (submit) · p:x:<order>
   (cancel) · p:wal · p:g (gift code) · p:my (my orders). Admins: r:q (queue) · r:v:<order> · r:ok:<order> → r:okk
   (confirm) · r:no:<order> → r:rr:<order>:<i> (a ready reason) | r:rc:<order> (own reason) · r:bk:<order>.
   The same decisions are made in the panel (/admin/orders) and its JSON routes (a mini app can call those later). */
"use strict";
const TX = require("./texts");
const J = require("./jalali");
const { fa } = require("./billing");
const { fromTg } = require("./audit");
const { QUOTAS } = require("./plans");
const { STATUS_FA, fmtCard, maskCard } = require("./payments");

const PAY = {
  plans: "💎 پلن‌ها\n\nپلن مناسب را انتخاب کنید:",
  noPlans: "فعلاً پلنی برای فروش نیست.",
  plan: "💎 {title}\n\n{description}\n\n💰 قیمت: {price} تومان{special}\n⏳ مدت: {days} روز\n{quotas}",
  special: " (قیمت ویژهٔ شما)",
  discountLine: "🏷 تخفیف «{code}»: {discount} تومان — مبلغ نهایی: {net} تومان",
  order: "🧾 سفارش {code} — پلن «{title}»\n\nلطفاً دقیقاً این مبلغ را کارت به کارت کنید:\n💳 مبلغ: {amount} تومان\n\nشماره کارت:\n{card}\nبه نام: {holder}{bank}\n{iban}\n⏳ مهلت پرداخت: تا ساعت {until} ({min} دقیقه)\n\n⚠️ مبلغ را دقیقاً همین بزنید (حتی رقم‌های آخر)؛ پرداخت شما با همین مبلغ شناخته می‌شود.\nبعد از پرداخت «📤 ارسال رسید» را بزنید.",
  orderWallet: "👛 {wallet} تومان از کیف پول شما برای این سفارش کنار گذاشته شد.",
  receiptAsk: "📤 عکس رسید (تا {max} عکس) یا متن کامل پیامک بانک را همین‌جا بفرستید.",
  receiptGot: "✅ رسید دریافت شد ({n} مورد). اگر عکس دیگری دارید بفرستید؛ وگرنه «✅ ثبت نهایی» را بزنید.",
  submitted: "⏳ رسید سفارش {code} برای بررسی فرستاده شد. نتیجه همین‌جا اطلاع داده می‌شود.",
  approved: "✅ پرداخت سفارش {code} تأیید شد و پلن «{title}» فعال شد (تا {until}).",
  rejected: "❌ رسید سفارش {code} پذیرفته نشد.\nدلیل: {reason}\n\nاگر فکر می‌کنید اشتباه شده، از «🧾 پشتیبانی پرداخت» پیام بدهید.",
  expired: "⌛ مهلت پرداخت سفارش {code} تمام شد. اگر پرداخت کرده‌اید، رسید را از «🧾 پشتیبانی پرداخت» بفرستید؛ وگرنه دوباره پلن را انتخاب کنید.",
  cancelled: "سفارش {code} لغو شد.",
  reversed: "↩️ پرداخت سفارش {code} برگشت خورد.\nدلیل: {reason}",
  walletPaid: "✅ پلن «{title}» با کیف پول خریده و فعال شد (تا {until}).\nموجودی کیف پول: {balance} تومان",
  wallet: "👛 کیف پول: {balance} تومان\n\n{subs}",
  subLine: "💎 {title} — تا {until}",
  noSub: "اشتراک فعالی ندارید.",
  giftAsk: "🎁 کد هدیه را بفرستید:",
  giftOk: "🎁 {amount} تومان به کیف پول شما اضافه شد. موجودی: {balance} تومان",
  discountAsk: "🏷 کد تخفیف را بفرستید:",
  discountOk: "🏷 کد «{code}» اعمال شد: {discount} تومان تخفیف.",
  needPlan: "برای این کار پلن فعال لازم است. از «💎 خرید پلن» یکی را انتخاب کنید.",
  myOrders: "🧾 سفارش‌های شما:",
  noOrders: "هنوز سفارشی ثبت نکرده‌اید.",
  error: "⚠️ {msg}",
  starsTitle: "پلن {title}",
  starsDesc: "خرید پلن «{title}» ({days} روز) در ربات زیرنویس",
  starsPaid: "✅ پلن «{title}» با Telegram Stars خریده و فعال شد (تا {until}).",
  quotaLine: "• {title}: {value}",
  quotaLineDay: "• {title}: {value} در روز",
  quotaValue: "{n} {unit}",
  unlimited: "نامحدود",
  subQuota: "  • {title}: {value}",
  subQuotaDay: "  • {title}: {value} (امروز)",
  subLeft: "{left} از {limit} {unit} مانده",
  iban: "شبا: {iban}",
  status: "وضعیت: {status}",
  orderLine: "• {code} — {title} — {status} — {date}",
  orderLineAmount: "• {code} — {title} — {amount} تومان — {status} — {date}"
};
const PAY_BTN = {
  card: "💳 کارت به کارت", wallet: "👛 پرداخت از کیف پول ({balance})", stars: "⭐ پرداخت با Stars ({stars})", discount: "🏷 کد تخفیف", send: "📤 ارسال رسید", submit: "✅ ثبت نهایی",
  cancelOrder: "✖️ لغو سفارش", gift: "🎁 کد هدیه", myOrders: "🧾 سفارش‌های من", plans: "💎 خرید پلن", back: "↩️ بازگشت",
  planItem: "{title} — {price} تومان", planItemBadge: "{badge} {title} — {price} تومان", orderItem: "🧾 {code}"
};
TX.register("pay", "پلن، پرداخت و کیف پول", "pay.", PAY, {
  plans: "فهرست پلن‌ها", noPlans: "پلنی نیست", plan: "صفحهٔ پلن ({title} {description} {price} {special} {days} {quotas})", special: "نشان قیمت ویژه", discountLine: "خط تخفیف ({code} {discount} {net})",
  order: "سفارش کارت به کارت ({code} {title} {amount} {card} {holder} {bank} {iban} {until} {min})", orderWallet: "بخش کیف پول سفارش ({wallet})", receiptAsk: "درخواست رسید ({max})",
  receiptGot: "رسید دریافت شد ({n})", submitted: "رسید فرستاده شد ({code})", approved: "تأیید پرداخت ({code} {title} {until})", rejected: "رد رسید ({code} {reason})", expired: "انقضای سفارش ({code})",
  cancelled: "لغو سفارش ({code})", reversed: "برگشت پرداخت ({code} {reason})", walletPaid: "خرید با کیف پول ({title} {until} {balance})", wallet: "کیف پول ({balance} {subs})", subLine: "خط اشتراک ({title} {until})",
  noSub: "اشتراک ندارد", giftAsk: "درخواست کد هدیه", giftOk: "کد هدیه پذیرفته شد ({amount} {balance})", discountAsk: "درخواست کد تخفیف", discountOk: "کد تخفیف پذیرفته شد ({code} {discount})",
  needPlan: "پلن لازم است", myOrders: "سفارش‌های من", noOrders: "سفارشی نیست", error: "خطا ({msg})", starsTitle: "عنوان صورت‌حساب Stars ({title})", starsDesc: "توضیح صورت‌حساب Stars ({title} {days})",
  starsPaid: "خرید پلن با Stars ({title} {until})", quotaLine: "سهمیهٔ پلن ({title} {value})", quotaLineDay: "سهمیهٔ روزانهٔ پلن ({title} {value})", quotaValue: "مقدار سهمیه ({n} {unit})", unlimited: "نامحدود",
  subQuota: "مانده از سهمیهٔ اشتراک ({title} {value})", subQuotaDay: "مانده از سهمیهٔ امروز ({title} {value})", subLeft: "مقدار مانده ({left} {limit} {unit})", iban: "شبا در سفارش ({iban})",
  status: "وضعیت سفارش ({status})", orderLine: "هر سفارش در «سفارش‌های من» ({code} {title} {status} {date})", orderLineAmount: "هر سفارش با مبلغ ({code} {title} {amount} {status} {date})"
});
TX.register("paybtn", "دکمه‌های پرداخت", "pay.btn.", PAY_BTN, {
  card: "کارت به کارت", wallet: "پرداخت از کیف پول ({balance})", stars: "پرداخت با Stars ({stars})", discount: "کد تخفیف", send: "ارسال رسید", submit: "ثبت نهایی", cancelOrder: "لغو سفارش", gift: "کد هدیه",
  myOrders: "سفارش‌های من", plans: "خرید پلن", back: "بازگشت", planItem: "هر پلن در فهرست ({title} {price})", planItemBadge: "هر پلن با نشان ({badge} {title} {price})", orderItem: "سفارش باز ({code})"
});
/* what the user sees when a payment step is refused (the same codes the panel's JSON routes return) */
const PAY_ERR = {
  NO_PLAN: "این پلن در دسترس نیست.", METHOD_OFF: "این روش پرداخت فعلاً فعال نیست.", BANNED: "حساب شما محدود شده است.", NO_FUNDS: "موجودی کیف پول کافی نیست.",
  TOO_MANY: "سفارش باز دیگری دارید؛ اول آن را تمام یا لغو کنید.", NO_CARD: "الان کارتی برای پرداخت آماده نیست؛ کمی بعد دوباره امتحان کنید.", NOT_OPEN: "این سفارش دیگر باز نیست.",
  NO_ORDER: "این سفارش پیدا نشد.", MAX_TEXT: "متن رسید را قبلاً فرستاده‌اید.", SHORT: "متن رسید خیلی کوتاه است؛ کل پیامک بانک را بچسبانید.", DUP: "این رسید قبلاً برای سفارش دیگری فرستاده شده است.",
  NO_RECEIPT: "اول عکس رسید یا متن پیامک بانک را بفرستید.", EXPIRED: "مهلت این کد تمام شده.", USED_UP: "ظرفیت این کد تمام شده.", USED: "شما قبلاً از این کد استفاده کرده‌اید.", PLAN: "این کد برای این پلن نیست."
};
TX.register("payerr", "خطاهای پرداخت و کد", "pay.err.", PAY_ERR, {
  NO_PLAN: "پلن در دسترس نیست", METHOD_OFF: "روش پرداخت خاموش", BANNED: "حساب محدود", NO_FUNDS: "موجودی کیف پول کم", TOO_MANY: "سفارش باز دیگر", NO_CARD: "کارتی آماده نیست", NOT_OPEN: "سفارش دیگر باز نیست",
  NO_ORDER: "سفارش پیدا نشد", MAX_TEXT: "متن رسید تکراری", SHORT: "متن رسید کوتاه", DUP: "رسید تکراری", NO_RECEIPT: "رسیدی فرستاده نشده", EXPIRED: "کد منقضی", USED_UP: "ظرفیت کد تمام", USED: "کد قبلاً استفاده شده",
  PLAN: "کد برای این پلن نیست"
});

const RISK_ICON = { low: "🟢", medium: "🟡", high: "🔴" };
const RISK_LEVEL_FA = { low: "کم", medium: "متوسط", high: "بالا" };

function nowS() { return Math.floor(Date.now() / 1000); }
function n(v) { return fa(Number(v || 0).toLocaleString("en-US")).replace(/,/g, "٬"); }
function jt(t) { return fa(J.jdatetime(t)); }
function jd(t) { return fa(J.jday(t)); }

class PayBot {
  constructor(app) { this.app = app; this.discounts = new Map(); this.wireEvents(); }
  get s() { return this.app.store; }
  get st() { return this.app.settings; }
  get plans() { return this.app.settings.plans; }
  get wallet() { return this.app.settings.wallet; }
  get pay() { return this.app.payments; }
  t(k, o) { return this.app.t(k, o); }
  b(k, o) { return this.app.t("pay.btn." + k, o); }
  backKb() { return this.app.backKb(); }
  show(uid, msg, text, kb) {
    const extra = { reply_markup: { inline_keyboard: kb } };
    return msg ? this.app.edit(msg.chat.id, msg.message_id, text, extra).catch(() => this.app.send(uid, text, extra)) : this.app.send(uid, text, extra);
  }
  /* a refused step: the admin's text for its code (pay.err.*), else the message itself */
  errMsg(e) { const k = e && e.code ? "pay.err." + e.code : ""; return k && TX.REG.has(k) ? this.t(k) : e && e.message ? e.message : String(e); }
  err(e) { return this.t("pay.error", { msg: this.errMsg(e) }); }
  /* the bot's messages follow what happens anywhere (the panel, a sweep, another admin) */
  wireEvents() {
    const ev = this.app.payments.events;
    ev.on("submitted", (x) => this.app.track(this.notifyAdmins(x.order).catch((e) => this.app.log("pay submitted:", e.message))));
    ev.on("decided", (x) => { if (x.by !== "wallet") this.app.track(this.afterDecision(x).catch((e) => this.app.log("pay decided:", e.message))); });
    ev.on("expired", (x) => this.app.track(this.app.send(x.order.user_id, this.t("pay.expired", { code: x.order.code })).catch(() => {})));
    ev.on("reversed", (x) => this.app.track(this.app.send(x.order.user_id, this.t("pay.reversed", { code: x.order.code, reason: x.order.reverse_reason || "" })).catch(() => {})));
  }

  /* ---------- users ---------- */
  quotaLines(q) {
    const lines = [];
    for (const [k, d] of Object.entries(QUOTAS)) {
      const v = q[k];
      if (!v || !v.on) continue;
      lines.push(this.t(d.k === "day" ? "pay.quotaLineDay" : "pay.quotaLine", { title: d.t, value: v.limit == null ? this.t("pay.unlimited") : this.t("pay.quotaValue", { n: n(v.limit), unit: d.u }) }));
    }
    return lines.join("\n");
  }
  async showPlans(uid, msg) {
    const list = this.plans.list(true);
    if (!list.length) return this.show(uid, msg, this.t("pay.noPlans"), [[{ text: this.t("btn.menu"), callback_data: "u:menu" }]]);
    const kb = list.map((p) => [{ text: this.b(p.badge ? "planItemBadge" : "planItem", { badge: p.badge || "", title: p.title, price: n(this.plans.priceFor(uid, p)) }), callback_data: "p:v:" + p.id }]);
    kb.push([{ text: this.t("btn.wallet"), callback_data: "p:wal" }, { text: this.t("btn.menu"), callback_data: "u:menu" }]);
    return this.show(uid, msg, this.t("pay.plans"), kb);
  }
  planView(uid, id) {
    const p = this.plans.get(id);
    if (!p || !p.enabled) return null;
    const price = this.plans.priceFor(uid, p), dc = this.discounts.get(uid);
    let text = this.t("pay.plan", { title: p.title, description: p.description || "", price: n(price), special: price !== p.price ? this.t("pay.special") : "", days: fa(p.days), quotas: this.quotaLines(p.quotas) });
    let net = price;
    if (dc && dc.plan === p.id) {
      try { const q = this.pay.quote(uid, p.id, dc.code); net = q.net; text += "\n\n" + this.t("pay.discountLine", { code: q.code, discount: n(q.discount), net: n(q.net) }); }
      catch (e) { this.discounts.delete(uid); text += "\n\n" + this.err(e); }
    }
    const kb = [], bal = this.wallet.balance(uid);
    if (this.pay.methodOn("card")) kb.push([{ text: this.b("card"), callback_data: "p:c:" + p.id }]);
    if (this.pay.methodOn("wallet") && bal >= net) kb.push([{ text: this.b("wallet", { balance: n(bal) }), callback_data: "p:w:" + p.id }]);
    if (this.pay.methodOn("stars") && p.stars > 0) kb.push([{ text: this.b("stars", { stars: fa(p.stars) }), callback_data: "p:s:" + p.id }]);
    if (this.st.get("discount_enabled") !== false) kb.push([{ text: this.b("discount"), callback_data: "p:d:" + p.id }]);
    kb.push([{ text: this.b("back"), callback_data: "p:l" }]);
    return { text, kb };
  }
  orderView(o) {
    const c = o.card_id ? this.pay.cardRow(o.card_id) : null, left = Math.max(0, Math.ceil((o.expires_at - nowS()) / 60));
    let text = this.t("pay.order", { code: o.code, title: o.title, amount: n(o.amount), card: c ? fmtCard(c.number) : "—", holder: c ? c.holder : "", bank: c && c.bank ? " (" + c.bank + ")" : "",
      iban: c && c.iban ? this.t("pay.iban", { iban: c.iban }) + "\n" : "", until: fa(J.hhmm(o.expires_at)), min: fa(left) });
    if (o.wallet_used > 0) text += "\n\n" + this.t("pay.orderWallet", { wallet: n(o.wallet_used) });
    if (o.discount > 0) text += "\n" + this.t("pay.discountLine", { code: o.discount_code, discount: n(o.discount), net: n(o.price - o.discount) });
    const kb = o.status === "open" ? [[{ text: this.b("send"), callback_data: "p:r:" + o.id }], [{ text: this.b("cancelOrder"), callback_data: "p:x:" + o.id }, { text: this.t("btn.menu"), callback_data: "u:menu" }]] : [[{ text: this.t("btn.menu"), callback_data: "u:menu" }]];
    if (o.status !== "open") text += "\n\n" + this.t("pay.status", { status: STATUS_FA[o.status] || o.status });
    return { text, kb };
  }
  walletView(uid) {
    const subs = this.plans.summary(uid).map((x) => this.t("pay.subLine", { title: x.sub.title, until: jd(x.sub.endsAt) }) + (x.quotas.length ? "\n" + x.quotas.map((q) => this.t(q.kind === "day" ? "pay.subQuotaDay" : "pay.subQuota", { title: q.title, value: q.left == null ? this.t("pay.unlimited") : this.t("pay.subLeft", { left: n(q.left), limit: n(q.limit), unit: q.unit }) })).join("\n") : "")).join("\n\n");
    const text = this.t("pay.wallet", { balance: n(this.wallet.balance(uid)), subs: subs || this.t("pay.noSub") });
    const kb = [[{ text: this.b("plans"), callback_data: "p:l" }]];
    const row = [];
    if (this.st.get("gift_enabled") !== false) row.push({ text: this.b("gift"), callback_data: "p:g" });
    row.push({ text: this.b("myOrders"), callback_data: "p:my" });
    kb.push(row, [{ text: this.t("btn.menu"), callback_data: "u:menu" }]);
    return { text, kb };
  }
  openOrderFor(uid) { return this.s.get("SELECT * FROM orders WHERE user_id=? AND status='open' ORDER BY id DESC LIMIT 1", uid); }

  async onCallback(q, d, ans) {
    const uid = q.from.id, msg = q.message, [act, a1] = d.split(":"), app = this.app;
    try {
      if (act === "l") { await ans(); return this.showPlans(uid, msg); }
      if (act === "v") { await ans(); const v = this.planView(uid, a1); return v ? this.show(uid, msg, v.text, v.kb) : this.showPlans(uid, msg); }
      if (act === "wal") { await ans(); const v = this.walletView(uid); return this.show(uid, msg, v.text, v.kb); }
      if (act === "g") { await ans(); app.state.set(uid, { kind: "pay_gift" }); return this.show(uid, msg, this.t("pay.giftAsk"), [[{ text: this.t("btn.cancel"), callback_data: "p:wal" }]]); }
      if (act === "d") { await ans(); app.state.set(uid, { kind: "pay_discount", plan: a1 }); return this.show(uid, msg, this.t("pay.discountAsk"), [[{ text: this.t("btn.cancel"), callback_data: "p:v:" + a1 }]]); }
      if (act === "my") {
        await ans();
        const rows = this.s.all("SELECT * FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 10", uid);
        if (!rows.length) return this.show(uid, msg, this.t("pay.noOrders"), [[{ text: this.b("back"), callback_data: "p:wal" }]]);
        const text = this.t("pay.myOrders") + "\n\n" + rows.map((o) => this.t(o.amount ? "pay.orderLineAmount" : "pay.orderLine", { code: o.code, title: o.title, amount: n(o.amount), status: STATUS_FA[o.status] || o.status, date: jd(o.created_at) })).join("\n");
        return this.show(uid, msg, text, rows.filter((o) => o.status === "open").map((o) => [{ text: this.b("orderItem", { code: o.code }), callback_data: "p:o:" + o.id }]).concat([[{ text: this.b("back"), callback_data: "p:wal" }]]));
      }
      if (act === "c" || act === "w") {
        const dc = this.discounts.get(uid), code = dc && dc.plan === a1 ? dc.code : null;
        const o = this.pay.createOrder(uid, a1, { code, method: act === "w" ? "wallet" : "card" });
        this.discounts.delete(uid);
        await ans();
        if (o.method === "wallet") return this.show(uid, msg, this.t("pay.walletPaid", { title: o.title, until: jd(this.plans.subView(this.s.get("SELECT * FROM subscriptions WHERE id=?", o.sub_id)).endsAt), balance: n(this.wallet.balance(uid)) }), this.backKb().inline_keyboard);
        const v = this.orderView(o);
        return this.show(uid, msg, v.text, v.kb);
      }
      if (act === "s") {
        await ans();
        return app.billing.sendPlanInvoice(uid, uid, a1);
      }
      const o = this.pay.order(Number(a1));
      if (!o || o.user_id !== uid) return ans(this.t("gone"));
      if (act === "o") { await ans(); const v = this.orderView(o); return this.show(uid, msg, v.text, v.kb); }
      if (act === "x") { const r = this.pay.cancel(o.id, uid); app.state.delete(uid); await ans(); return this.show(uid, msg, this.t("pay.cancelled", { code: r.code }), this.backKb().inline_keyboard); }
      if (act === "r") {
        if (o.status !== "open") return ans(STATUS_FA[o.status] || o.status, true);
        await ans();
        app.state.set(uid, { kind: "pay_receipt", order: o.id });
        return app.send(uid, this.t("pay.receiptAsk", { max: fa(this.st.get("pay_max_photos")) }), { reply_markup: { inline_keyboard: [[{ text: this.b("submit"), callback_data: "p:f:" + o.id }], [{ text: this.b("back"), callback_data: "p:o:" + o.id }]] } });
      }
      if (act === "f") {
        const r = this.pay.submit(o.id, uid);
        app.state.delete(uid);
        await ans();
        return this.show(uid, msg, this.t("pay.submitted", { code: r.code }), this.backKb().inline_keyboard);
      }
      return ans();
    } catch (e) {
      if (!e.user) throw e;
      return ans(this.errMsg(e), true);
    }
  }
  /* a message while waiting for a receipt, a gift code or a discount code → true when handled */
  async onState(m, st) {
    const uid = m.from.id, app = this.app, text = String(m.text || m.caption || "").trim();
    if (st.kind === "pay_gift") {
      if (!text) return app.send(uid, this.t("pay.giftAsk"));
      app.state.delete(uid);
      try { const r = this.wallet.redeemGift(uid, text.split(/\s+/)[0], fromTg(uid)); return app.send(uid, this.t("pay.giftOk", { amount: n(r.amount), balance: n(r.balance) }), { reply_markup: { inline_keyboard: [[{ text: this.t("btn.wallet"), callback_data: "p:wal" }]] } }); }
      catch (e) { if (!e.user) throw e; return app.send(uid, this.err(e), { reply_markup: { inline_keyboard: [[{ text: this.b("gift"), callback_data: "p:g" }, { text: this.t("btn.menu"), callback_data: "u:menu" }]] } }); }
    }
    if (st.kind === "pay_discount") {
      if (!text) return app.send(uid, this.t("pay.discountAsk"));
      app.state.delete(uid);
      try {
        const q = this.pay.quote(uid, st.plan, text.split(/\s+/)[0]);
        this.discounts.set(uid, { plan: st.plan, code: q.code });
        await app.send(uid, this.t("pay.discountOk", { code: q.code, discount: n(q.discount) }), { noMenu: true });
      } catch (e) { if (!e.user) throw e; await app.send(uid, this.err(e), { noMenu: true }); }
      const v = this.planView(uid, st.plan);
      return v ? app.send(uid, v.text, { reply_markup: { inline_keyboard: v.kb } }) : this.showPlans(uid);
    }
    if (st.kind === "pay_receipt") return this.onReceipt(m, st.order);
    return null;
  }
  /* a photo or a pasted SMS for an order (orderId null: the user's open order) */
  async onReceipt(m, orderId) {
    const uid = m.from.id, app = this.app, o = orderId ? this.pay.order(orderId) : this.openOrderFor(uid);
    const kb = (id) => ({ inline_keyboard: [[{ text: this.b("submit"), callback_data: "p:f:" + id }], [{ text: this.b("cancelOrder"), callback_data: "p:x:" + id }]] });
    if (!o) { app.state.delete(uid); return app.send(uid, this.t("gone")); }
    try {
      if (m.photo && m.photo.length) {
        const ph = m.photo[m.photo.length - 1];
        let bytes = null;
        try { bytes = await app.tg.download(ph.file_id, 10 * 1048576); } catch (e) { app.log("receipt download:", e.message); }
        this.pay.attachReceipt(o.id, uid, { kind: "photo", fileId: ph.file_id, fileUniqueId: ph.file_unique_id, bytes });
        if (m.caption && m.caption.trim().length >= 8) { try { this.pay.attachReceipt(o.id, uid, { kind: "text", text: m.caption }); } catch { /* the photo counts */ } }
      } else if (m.text && !m.text.startsWith("/")) this.pay.attachReceipt(o.id, uid, { kind: "text", text: m.text });
      else return app.send(uid, this.t("pay.receiptAsk", { max: fa(this.st.get("pay_max_photos")) }), { reply_markup: kb(o.id) });
    } catch (e) {
      if (!e.user) throw e;
      return app.send(uid, this.err(e), { reply_markup: kb(o.id) });
    }
    app.state.set(uid, { kind: "pay_receipt", order: o.id });
    return app.send(uid, this.t("pay.receiptGot", { n: fa(this.pay.receipts(o.id).length) }), { reply_markup: kb(o.id) });
  }

  /* ---------- admins: review ---------- */
  reviewText(o) {
    const u = this.s.user(o.user_id) || { id: o.user_id }, c = o.card_id ? this.pay.cardRow(o.card_id) : null, recs = this.pay.receipts(o.id);
    const risk = JSON.parse(o.risk || "[]"), level = this.pay.level(o.risk_score);
    const L = ["🧾 رسید — سفارش " + o.code, "👤 " + (u.first_name || "") + (u.username ? " @" + u.username : "") + " (" + o.user_id + ")", "💎 پلن: " + o.title,
      "💰 مبلغ کارت: " + n(o.amount) + " تومان" + (o.discount ? " · تخفیف " + n(o.discount) + " (" + o.discount_code + ")" : "") + (o.wallet_used ? " · کیف پول " + n(o.wallet_used) : ""),
      "💳 کارت: " + (c ? maskCard(c.number) + (c.bank ? " (" + c.bank + ")" : "") : "—"), "⏰ ثبت: " + jt(o.created_at) + (o.submitted_at ? " · رسید: " + jt(o.submitted_at) : ""),
      RISK_ICON[level] + " ریسک: " + RISK_LEVEL_FA[level] + " (" + fa(o.risk_score) + ")" + (risk.length ? " — " + risk.map((r) => r.fa + (r.order ? " #" + r.order : "")).join("، ") : "")];
    const txt = recs.filter((r) => r.kind === "text");
    for (const r of txt) L.push("📝 " + r.text.slice(0, 400) + (r.tracking ? "\n🔢 پیگیری: " + r.tracking : ""));
    const ph = recs.filter((r) => r.kind === "photo").length;
    if (ph) L.push("🖼 " + fa(ph) + " عکس رسید");
    if (o.status !== "submitted") L.push("", (o.status === "approved" ? "✅ تأیید شد" : o.status === "rejected" ? "❌ رد شد" : "• " + (STATUS_FA[o.status] || o.status)) + (o.decided_by ? " توسط " + o.decided_by : "") + (o.decided_at ? " · " + jt(o.decided_at) : "") + (o.reason ? "\nدلیل: " + o.reason : ""));
    return L.join("\n");
  }
  reviewKb(o) { return { inline_keyboard: [[{ text: "✅ تأیید", callback_data: "r:ok:" + o.id }, { text: "❌ رد", callback_data: "r:no:" + o.id }], [{ text: "👤 کاربر", callback_data: "a:ui:" + o.user_id }]] }; }
  /* to every admin: the first photo with the summary and the buttons (or the summary alone), then the other photos */
  async notifyAdmins(o, only) {
    const app = this.app, recs = this.pay.receipts(o.id), photos = recs.filter((r) => r.kind === "photo"), text = this.reviewText(o);
    for (const a of only ? [only] : app.cfg.admins.filter((x) => app.can(x, "receipts.review"))) {
      try {
        let m;
        if (photos.length && text.length <= 1024) { m = await app.tg.call("sendPhoto", { chat_id: a, photo: photos[0].file_id, caption: text, reply_markup: this.reviewKb(o) }); this.pay.reviewAdd(o.id, a, a, m.message_id, "photo"); }
        else {
          if (photos.length) await app.tg.call("sendPhoto", { chat_id: a, photo: photos[0].file_id, caption: "رسید ۱ از " + fa(photos.length) + " — " + o.code });
          m = await app.tg.call("sendMessage", { chat_id: a, text, reply_markup: this.reviewKb(o), disable_web_page_preview: true }); this.pay.reviewAdd(o.id, a, a, m.message_id, "text");
        }
        for (let i = 1; i < photos.length; i++) await app.tg.call("sendPhoto", { chat_id: a, photo: photos[i].file_id, caption: "رسید " + fa(i + 1) + " از " + fa(photos.length) + " — " + o.code });
      } catch (e) { app.log("review notify", a, e.message); }
    }
  }
  /* after any decision (bot or panel): every admin's review message shows it, the buttons go; the user is told */
  async afterDecision({ order: o, approved, sub }) {
    const app = this.app, text = this.reviewText(o);
    for (const r of this.pay.reviewMsgs(o.id)) {
      try {
        if (r.kind === "photo") await app.tg.call("editMessageCaption", { chat_id: r.chat_id, message_id: r.message_id, caption: text.slice(0, 1024), reply_markup: { inline_keyboard: [] } });
        else await app.tg.call("editMessageText", { chat_id: r.chat_id, message_id: r.message_id, text, reply_markup: { inline_keyboard: [] }, disable_web_page_preview: true });
      } catch (e) { app.log("review edit", r.chat_id, e.message); }
    }
    const t = approved ? this.t("pay.approved", { code: o.code, title: o.title, until: sub ? jd(sub.endsAt) : "—" }) : this.t("pay.rejected", { code: o.code, reason: o.reason || "" });
    try { await app.send(o.user_id, t); } catch (e) { app.log("pay notify user:", e.message); }
  }
  async decide(adminId, orderId, approve, reason, ans) {
    const r = this.pay.decide(orderId, { approve, reason, who: fromTg(adminId) });
    if (!r.won) return ans("این رسید را " + (r.order.decided_by || "ادمین دیگری") + " زودتر بررسی کرد (" + (STATUS_FA[r.order.status] || r.order.status) + ").", true);
    return ans(approve ? "تأیید شد ✅" : "رد شد ❌");
  }
  async onReviewCb(q, d, ans) {
    const uid = q.from.id, msg = q.message, [act, a1, a2] = d.split(":"), app = this.app;
    const setKb = (kb) => app.tg.call("editMessageReplyMarkup", { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: { inline_keyboard: kb } }).catch(() => {});
    try {
      if (act === "q") {
        await ans();
        const list = this.pay.pending(20);
        const text = list.length ? "🧾 رسیدهای در انتظار بررسی: " + fa(list.length) : "رسیدی در انتظار بررسی نیست.";
        return app.send(uid, text, { reply_markup: { inline_keyboard: list.map((o) => [{ text: o.code + " · " + n(o.amount) + " · " + (RISK_ICON[this.pay.level(o.risk_score)] || ""), callback_data: "r:v:" + o.id }]).concat([[{ text: "↩️ پنل", callback_data: "a:main" }]]) } });
      }
      const o = this.pay.order(Number(a1));
      if (!o) return ans("چنین سفارشی نیست.", true);
      if (act === "v") { await ans(); return this.notifyAdmins(o, uid); }
      if (o.status !== "submitted") { await ans((STATUS_FA[o.status] || o.status) + (o.decided_by ? " — " + o.decided_by : ""), true); return setKb([]); }
      if (act === "ok") { await ans(); return setKb([[{ text: "✅ بله، تأیید و فعال‌سازی پلن", callback_data: "r:okk:" + o.id }], [{ text: "↩️ بازگشت", callback_data: "r:bk:" + o.id }]]); }
      if (act === "okk") return this.decide(uid, o.id, true, null, ans);
      if (act === "bk") { await ans(); return setKb(this.reviewKb(o).inline_keyboard); }
      if (act === "no") {
        await ans();
        const rs = this.pay.reasons();
        return setKb(rs.map((r, i) => [{ text: r.slice(0, 60), callback_data: "r:rr:" + o.id + ":" + i }]).concat([[{ text: "✍️ دلیل دیگر", callback_data: "r:rc:" + o.id }], [{ text: "↩️ بازگشت", callback_data: "r:bk:" + o.id }]]));
      }
      if (act === "rr") { const r = this.pay.reasons()[Number(a2)]; if (!r) return ans("این دلیل دیگر نیست.", true); return this.decide(uid, o.id, false, r, ans); }
      if (act === "rc") { await ans(); app.state.set(uid, { kind: "adm_reject", order: o.id }); return app.send(uid, "✍️ دلیل رد سفارش " + o.code + " را بنویسید (برای کاربر فرستاده می‌شود):", { reply_markup: { inline_keyboard: [[{ text: "✖️ انصراف", callback_data: "a:main" }]] } }); }
      return ans();
    } catch (e) { if (!e.user) throw e; return ans(e.message, true); }
  }
  async onRejectText(uid, st, text) {
    const app = this.app;
    if (!text) return app.send(uid, "متن دلیل را بنویسید.");
    app.state.delete(uid);
    const r = this.pay.decide(st.order, { approve: false, reason: text, who: fromTg(uid) });
    return app.send(uid, r.won ? "❌ رد شد و به کاربر اطلاع داده شد." : "این رسید را " + (r.order.decided_by || "ادمین دیگری") + " زودتر بررسی کرد (" + (STATUS_FA[r.order.status] || r.order.status) + ").", { reply_markup: { inline_keyboard: [[{ text: "↩️ پنل", callback_data: "a:main" }]] } });
  }
}

module.exports = { PayBot, PAY, PAY_BTN, PAY_ERR };
