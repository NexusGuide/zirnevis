/* Credits and Telegram Stars.
   - cost(): what a file costs (per line or per 1000 source characters, times the model's multiplier, at least min_cost)
   - trial and referral bonuses
   - Stars: sendInvoice (currency XTR, empty provider_token), pre_checkout_query check, successful_payment (idempotent on
     telegram_payment_charge_id), refundStarPayment (takes the credits back, may leave the balance below zero) */
"use strict";
const TX = require("./texts");

/* the Stars invoice for a credit package and the answers to a refused checkout (editable in the panel) */
const STARS = {
  pkgTitle: "اعتبار ترجمه", pkgDesc: "خرید {credits} اعتبار ترجمهٔ زیرنویس", pkgLabel: "{credits} اعتبار",
  planGone: "این صورت‌حساب دیگر معتبر نیست؛ دوباره پلن را انتخاب کنید.", planPrice: "قیمت این پلن تغییر کرده؛ دوباره انتخاب کنید.",
  pkgGone: "این صورت‌حساب دیگر معتبر نیست؛ دوباره از «🛒 خرید اعتبار» بسته را انتخاب کنید.", pkgPrice: "قیمت این بسته تغییر کرده؛ دوباره از «🛒 خرید اعتبار» انتخاب کنید.",
  banned: "حساب شما محدود شده است."
};
TX.register("stars", "صورت‌حساب Telegram Stars", "stars.", STARS, {
  pkgTitle: "عنوان صورت‌حساب بسته (اگر بسته نام ندارد)", pkgDesc: "توضیح صورت‌حساب بسته ({credits})", pkgLabel: "برچسب مبلغ ({credits})", planGone: "پلن دیگر معتبر نیست", planPrice: "قیمت پلن عوض شده",
  pkgGone: "بسته دیگر معتبر نیست", pkgPrice: "قیمت بسته عوض شده", banned: "حساب محدود"
});
const DEFAULT_TEXTS = new TX.Texts(null);

function cost(settings, lines, chars, mult) {
  const mode = settings.get("price_mode");
  const base = mode === "kchar" ? (chars / 1000) * Number(settings.get("price_per_kchar") || 0) : lines * Number(settings.get("price_per_line") || 0);
  const m = Number(mult) > 0 ? Number(mult) : 1;
  return Math.max(Math.round(Number(settings.get("min_cost") || 0)), Math.ceil(base * m - 1e-9));
}
/* the part of `full` that `translated` of `lines` lines earned (what is kept after a partial job; the rest is refunded) */
function earned(full, lines, translated) {
  if (!lines || translated >= lines) return full;
  if (translated <= 0) return 0;
  return Math.min(full, Math.ceil((full * translated) / lines));
}
function sourceSize(cues) {
  let chars = 0, lines = 0;
  for (const c of cues) { const t = String(c.original || c.text || "").replace(/\s+/g, " ").trim(); if (t) { lines++; chars += t.length; } }
  return { lines, chars };
}

class Billing {
  constructor({ store, settings, tg, admins = [], log = () => {} }) {
    this.store = store; this.settings = settings; this.tg = tg; this.admins = admins; this.log = log;
  }
  packages() { return (this.settings.get("packages") || []).filter((p) => p && p.id && p.stars > 0 && p.credits > 0); }
  pkg(id) { return this.packages().find((p) => p.id === id) || null; }
  /* a new user: trial credits, and the invite bonus when they came with ref_<id> (never their own id) */
  welcomeNew(uid, refBy) {
    const s = this.store, trial = Math.round(Number(this.settings.get("trial_credits") || 0));
    if (trial > 0) s.addCredits(uid, trial, "trial");
    if (refBy && refBy !== uid && s.user(refBy)) {
      s.run("UPDATE users SET ref_by=? WHERE id=?", refBy, uid);
      const nb = Math.round(Number(this.settings.get("ref_bonus_new") || 0));
      if (nb > 0) s.addCredits(uid, nb, "ref_new", refBy);
      return { trial, refBonus: nb };
    }
    return { trial, refBonus: 0 };
  }
  payload(pkg, uid) { return "pkg:" + pkg.id + ":" + uid + ":" + pkg.stars + ":" + pkg.credits; }
  /* a plan bought with Stars (phase 3): "plan:<plan id>:<uid>:<stars>" */
  planPayload(p, uid) { return "plan:" + p.id + ":" + uid + ":" + p.stars; }
  parsePlanPayload(p) { const m = /^plan:([^:]+):(\d+):(\d+)$/.exec(String(p || "")); return m ? { id: m[1], uid: Number(m[2]), stars: Number(m[3]) } : null; }
  starsPlan(id) { const P = this.settings.plans, p = P && P.get(id); return p && p.enabled && p.stars > 0 && this.settings.get("pay_stars_enabled") !== false ? p : null; }
  async sendPlanInvoice(chatId, uid, planId) {
    const p = this.starsPlan(planId);
    if (!p) return null;
    const t = (k, o) => this.t(k, o);
    return this.tg.call("sendInvoice", {
      chat_id: chatId, title: t("pay.starsTitle", { title: p.title }).slice(0, 32), description: t("pay.starsDesc", { title: p.title, days: fa(p.days) }).slice(0, 255),
      payload: this.planPayload(p, uid), provider_token: "", currency: "XTR", prices: [{ label: p.title.slice(0, 32), amount: p.stars }]
    });
  }
  /* the same invoices as a link (createInvoiceLink) for the mini app's Telegram.WebApp.openInvoice; the payment then
     arrives as the usual pre_checkout_query / successful_payment with the same payload → the link, or null */
  async invoiceLink(uid, what, id) {
    if (what === "plan") {
      const p = this.starsPlan(id);
      if (!p) return null;
      return this.tg.call("createInvoiceLink", { title: this.t("pay.starsTitle", { title: p.title }).slice(0, 32), description: this.t("pay.starsDesc", { title: p.title, days: fa(p.days) }).slice(0, 255),
        payload: this.planPayload(p, uid), provider_token: "", currency: "XTR", prices: [{ label: p.title.slice(0, 32), amount: p.stars }] });
    }
    const p = this.settings.get("pay_stars_enabled") === false ? null : this.pkg(id);
    if (!p) return null;
    return this.tg.call("createInvoiceLink", { title: (p.title || this.t("stars.pkgTitle")).slice(0, 32), description: this.t("stars.pkgDesc", { credits: fa(p.credits) }).slice(0, 255),
      payload: this.payload(p, uid), provider_token: "", currency: "XTR", prices: [{ label: this.t("stars.pkgLabel", { credits: fa(p.credits) }).slice(0, 32), amount: p.stars }] });
  }
  parsePayload(p) {
    const m = /^pkg:([^:]+):(\d+):(\d+):(\d+)$/.exec(String(p || ""));
    return m ? { id: m[1], uid: Number(m[2]), stars: Number(m[3]), credits: Number(m[4]) } : null;
  }
  /* a text from the panel's registry (the app sets this.texts; without it, the defaults) */
  t(k, o) { return (this.texts || DEFAULT_TEXTS).get(k, o); }
  async sendInvoice(chatId, uid, pkgId) {
    const p = this.pkg(pkgId);
    if (!p) return null;
    return this.tg.call("sendInvoice", {
      chat_id: chatId,
      title: (p.title || this.t("stars.pkgTitle")).slice(0, 32),
      description: this.t("stars.pkgDesc", { credits: fa(p.credits) }).slice(0, 255),
      payload: this.payload(p, uid),
      provider_token: "",
      currency: "XTR",
      prices: [{ label: this.t("stars.pkgLabel", { credits: fa(p.credits) }).slice(0, 32), amount: p.stars }]
    });
  }
  /* pre_checkout_query → answer; ok only for a package that still exists at that price, for the payer, who is not banned */
  async preCheckout(q) {
    const PP = this.parsePlanPayload(q.invoice_payload);
    if (PP) {
      const plan = this.starsPlan(PP.id), u = this.store.user(q.from.id);
      let err = "";
      if (!plan || PP.uid !== q.from.id) err = this.t("stars.planGone");
      else if (q.currency !== "XTR" || q.total_amount !== plan.stars || PP.stars !== plan.stars) err = this.t("stars.planPrice");
      else if (u && u.banned) err = this.t("stars.banned");
      await this.tg.call("answerPreCheckoutQuery", err ? { pre_checkout_query_id: q.id, ok: false, error_message: err } : { pre_checkout_query_id: q.id, ok: true });
      return !err;
    }
    const P = this.parsePayload(q.invoice_payload), p = P && this.pkg(P.id), u = this.store.user(q.from.id);
    let err = "";
    if (!P || !p || P.uid !== q.from.id) err = this.t("stars.pkgGone");
    else if (q.currency !== "XTR" || q.total_amount !== p.stars || P.stars !== p.stars || P.credits !== p.credits) err = this.t("stars.pkgPrice");
    else if (u && u.banned) err = this.t("stars.banned");
    await this.tg.call("answerPreCheckoutQuery", err ? { pre_checkout_query_id: q.id, ok: false, error_message: err } : { pre_checkout_query_id: q.id, ok: true });
    return !err;
  }
  /* message.successful_payment → {credits, balance, dup} ; the credits come from the payload (what the user agreed to) */
  paid(msg) {
    const sp = msg.successful_payment, uid = msg.from.id, P = this.parsePayload(sp.invoice_payload);
    const s = this.store;
    if (s.get("SELECT id FROM payments WHERE charge_id=?", sp.telegram_payment_charge_id)) return { dup: true, credits: 0, balance: s.user(uid).credits };
    const PP = this.parsePlanPayload(sp.invoice_payload);
    if (PP) return this.paidPlan(msg, PP);
    const credits = P ? P.credits : 0;
    let refPaid = null;
    const balance = s.tx(() => {
      s.run("INSERT INTO payments(user_id,charge_id,provider_charge_id,stars,credits,package_id,status,created_at) VALUES(?,?,?,?,?,?,'paid',?)",
        uid, sp.telegram_payment_charge_id, sp.provider_payment_charge_id || null, sp.total_amount, credits, P ? P.id : null, Math.floor(Date.now() / 1000));
      const b = s.addCredits(uid, credits, "stars", sp.telegram_payment_charge_id);
      const u = s.user(uid), bonus = Math.round(Number(this.settings.get("ref_bonus") || 0));
      if (u.ref_by && !u.ref_paid && bonus > 0 && s.user(u.ref_by)) {
        s.run("UPDATE users SET ref_paid=1 WHERE id=?", uid);
        s.addCredits(u.ref_by, bonus, "ref", uid);
        refPaid = { to: u.ref_by, bonus };
      }
      return b;
    });
    return { dup: false, credits, balance, refPaid, stars: sp.total_amount };
  }
  /* a plan paid with Stars: payments row (0 credits), an approved «stars» order and the subscription, in one transaction;
     the plan as it is now (the price was checked in pre_checkout) */
  paidPlan(msg, PP) {
    const sp = msg.successful_payment, uid = msg.from.id, s = this.store, P = this.settings.plans, ch = sp.telegram_payment_charge_id, t = Math.floor(Date.now() / 1000);
    const plan = P.get(PP.id);
    let sub = null;
    s.tx(() => {
      s.run("INSERT INTO payments(user_id,charge_id,provider_charge_id,stars,credits,package_id,status,created_at) VALUES(?,?,?,?,0,?,'paid',?)", uid, ch, sp.provider_payment_charge_id || null, sp.total_amount, "plan:" + PP.id, t);
      if (!plan) return;
      const id = Number(s.run("INSERT INTO orders(code,user_id,plan_id,title,method,price,status,created_at,decided_at,decided_by,ext_ref) VALUES(?,?,?,?,'stars',0,'approved',?,?,'stars',?)",
        "S" + ch.slice(-10).replace(/\W/g, "") + t % 1000, uid, plan.id, plan.title, t, t, ch).lastInsertRowid);
      sub = P.grant(uid, plan.id, { idem: "stars:" + ch, orderId: id, source: "stars" });
      s.run("UPDATE orders SET sub_id=? WHERE id=?", sub.id, id);
    });
    return { dup: false, credits: 0, balance: s.user(uid).credits, plan, sub, stars: sp.total_amount };
  }
  /* admin refund of one payment → the payment row after; throws TgError when Telegram refuses */
  async refund(chargeId, byAdmin) {
    const s = this.store, p = s.get("SELECT * FROM payments WHERE charge_id=?", chargeId);
    if (!p) { const e = new Error("no such payment"); e.code = "NOT_FOUND"; throw e; }
    if (p.status === "refunded") { const e = new Error("already refunded"); e.code = "DONE"; throw e; }
    await this.tg.call("refundStarPayment", { user_id: p.user_id, telegram_payment_charge_id: chargeId });
    s.tx(() => {
      s.run("UPDATE payments SET status='refunded', refunded_at=? WHERE id=?", Math.floor(Date.now() / 1000), p.id);
      if (p.credits) s.addCredits(p.user_id, -p.credits, "refund", chargeId, true);
      /* a plan bought with Stars: its subscription ends with the refund */
      const o = String(p.package_id || "").startsWith("plan:") && s.get("SELECT * FROM orders WHERE ext_ref=?", chargeId);
      if (o) {
        s.run("UPDATE orders SET status='reversed', reversed_at=?, reversed_by=?, reverse_reason='Stars refund' WHERE id=?", Math.floor(Date.now() / 1000), typeof byAdmin === "number" ? "tg:" + byAdmin : String(byAdmin || "system"), o.id);
        if (o.sub_id && this.settings.plans) this.settings.plans.revoke(o.sub_id, { actor: typeof byAdmin === "number" ? "tg:" + byAdmin : String(byAdmin || "system") }, "Stars refund");
      }
    });
    this.log("refund", chargeId, "by", byAdmin);
    return s.get("SELECT * FROM payments WHERE id=?", p.id);
  }
}

function fa(n) { return String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[+d]); }

module.exports = { Billing, cost, earned, sourceSize, fa };
