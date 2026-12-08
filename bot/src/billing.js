/* Credits and Telegram Stars.
   - cost(): what a file costs (per line or per 1000 source characters, times the model's multiplier, at least min_cost)
   - trial and referral bonuses
   - Stars: sendInvoice (currency XTR, empty provider_token), pre_checkout_query check, successful_payment (idempotent on
     telegram_payment_charge_id), refundStarPayment (takes the credits back, may leave the balance below zero) */
"use strict";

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
  parsePayload(p) {
    const m = /^pkg:([^:]+):(\d+):(\d+):(\d+)$/.exec(String(p || ""));
    return m ? { id: m[1], uid: Number(m[2]), stars: Number(m[3]), credits: Number(m[4]) } : null;
  }
  async sendInvoice(chatId, uid, pkgId) {
    const p = this.pkg(pkgId);
    if (!p) return null;
    return this.tg.call("sendInvoice", {
      chat_id: chatId,
      title: (p.title || "اعتبار ترجمه").slice(0, 32),
      description: ("خرید " + fa(p.credits) + " اعتبار ترجمهٔ زیرنویس").slice(0, 255),
      payload: this.payload(p, uid),
      provider_token: "",
      currency: "XTR",
      prices: [{ label: (fa(p.credits) + " اعتبار").slice(0, 32), amount: p.stars }]
    });
  }
  /* pre_checkout_query → answer; ok only for a package that still exists at that price, for the payer, who is not banned */
  async preCheckout(q) {
    const P = this.parsePayload(q.invoice_payload), p = P && this.pkg(P.id), u = this.store.user(q.from.id);
    let err = "";
    if (!P || !p || P.uid !== q.from.id) err = "این صورت‌حساب دیگر معتبر نیست؛ دوباره از «🛒 خرید اعتبار» بسته را انتخاب کنید.";
    else if (q.currency !== "XTR" || q.total_amount !== p.stars || P.stars !== p.stars || P.credits !== p.credits) err = "قیمت این بسته تغییر کرده؛ دوباره از «🛒 خرید اعتبار» انتخاب کنید.";
    else if (u && u.banned) err = "حساب شما محدود شده است.";
    await this.tg.call("answerPreCheckoutQuery", err ? { pre_checkout_query_id: q.id, ok: false, error_message: err } : { pre_checkout_query_id: q.id, ok: true });
    return !err;
  }
  /* message.successful_payment → {credits, balance, dup} ; the credits come from the payload (what the user agreed to) */
  paid(msg) {
    const sp = msg.successful_payment, uid = msg.from.id, P = this.parsePayload(sp.invoice_payload);
    const s = this.store;
    if (s.get("SELECT id FROM payments WHERE charge_id=?", sp.telegram_payment_charge_id)) return { dup: true, credits: 0, balance: s.user(uid).credits };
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
  /* admin refund of one payment → the payment row after; throws TgError when Telegram refuses */
  async refund(chargeId, byAdmin) {
    const s = this.store, p = s.get("SELECT * FROM payments WHERE charge_id=?", chargeId);
    if (!p) { const e = new Error("no such payment"); e.code = "NOT_FOUND"; throw e; }
    if (p.status === "refunded") { const e = new Error("already refunded"); e.code = "DONE"; throw e; }
    await this.tg.call("refundStarPayment", { user_id: p.user_id, telegram_payment_charge_id: chargeId });
    s.tx(() => {
      s.run("UPDATE payments SET status='refunded', refunded_at=? WHERE id=?", Math.floor(Date.now() / 1000), p.id);
      s.addCredits(p.user_id, -p.credits, "refund", chargeId, true);
    });
    this.log("refund", chargeId, "by", byAdmin);
    return s.get("SELECT * FROM payments WHERE id=?", p.id);
  }
}

function fa(n) { return String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[+d]); }

module.exports = { Billing, cost, earned, sourceSize, fa };
