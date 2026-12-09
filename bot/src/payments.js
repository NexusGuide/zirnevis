/* Card-to-card payments for plans (migration 5), with room for more methods.

   METHODS is the registry of payment methods: card (card-to-card with a receipt, reviewed by an admin), wallet (the
   toman wallet), stars (Telegram Stars, billing.js) are live; gateway and crypto are placeholders a later phase fills
   (an `available()` that says no). Each live method is switched on or off in the panel (pay_card_enabled, …).

   An order buys one plan. Card flow:
     createOrder → a card is chosen (enabled, inside its active hours, under its daily cap; rotation by
       settings.card_rotation: rr | least | random | weighted | priority) and a unique amount: the net price ± a random
       offset in [pay_offset_min, pay_offset_max] toman that no other open order on that card has (a partial UNIQUE
       index on orders(card_id, amount) backs it), valid for pay_expire_min minutes; a user may have pay_max_open open
       orders. A discount code is reserved, and with wallet_partial the wallet part is held (wallet_tx «hold»).
     attachReceipt → up to pay_max_photos photos and/or a pasted SMS text; each is hashed (photo bytes sha256,
       Telegram's file_unique_id, normalized text, the tracking number found in it) and compared with every other order's
       receipts: duplicates are flagged (or refused when dup_receipt_action = block).
     submit → «submitted», a risk score from labels (duplicates, amount not in the SMS, new account, earlier rejects,
       paid too fast, text only) with panel-set weights and thresholds; the bot sends it to every admin.
     decide → manual only: the first admin to decide wins (an UPDATE … WHERE status='submitted'); approval credits the
       paid amount to the wallet, takes the plan's charge from it and grants the plan, all in one transaction with
       idempotency keys; rejection gives back the held wallet part and the discount, with a reason.
     reverse → a wrongly approved receipt: the paid amount is taken back from the wallet (may go negative when
       wallet_negative_reversal is on) and, with reverse_revoke_plan, the plan is revoked and its charge given back.
   Every admin decision is in admin_audit; `events` emits submitted / decided / reversed / expired (hooks for the bot's
   messages today and the mini app of phase 5). */
"use strict";
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const J = require("./jalali");
const { UserError, toman, actor } = require("./wallet");
/* the Telegram id of the admin who decided (phase 4C, orders.decided_admin / reversed_admin); null for the system */
function adminOf(who) { if (who && typeof who === "object" && who.adminId) return Number(who.adminId) || null; const m = /^(?:tg|web-tg):(\d{1,15})$/.exec(actor(who)); return m ? Number(m[1]) : null; }

function nowS() { return Math.floor(Date.now() / 1000); }
function jparse(v, d) { try { const x = JSON.parse(v); return x == null ? d : x; } catch { return d; } }
const digits = (s) => String(s == null ? "" : s).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d));

const METHODS = {
  card: { title: "کارت به کارت", setting: "pay_card_enabled", live: true },
  wallet: { title: "کیف پول", setting: "pay_wallet_enabled", live: true },
  stars: { title: "Telegram Stars", setting: "pay_stars_enabled", live: true },
  gateway: { title: "درگاه پرداخت آنلاین", setting: null, live: false },
  crypto: { title: "رمزارز", setting: null, live: false }
};
const STATUS_FA = { open: "در انتظار پرداخت", submitted: "در انتظار بررسی", approved: "تأییدشده", rejected: "ردشده", expired: "منقضی", cancelled: "لغوشده", reversed: "برگشت‌خورده" };
const ROTATIONS = { rr: "نوبتی (به ترتیب)", least: "کم‌مصرف‌ترین کارت امروز", random: "تصادفی", weighted: "تصادفی وزنی", priority: "اولویت (اولین کارت مجاز)" };
const RISK_FA = { dup_photo: "عکس رسید تکراری", dup_text: "متن پیامک تکراری", dup_tracking: "شمارهٔ پیگیری تکراری", amount_mismatch: "مبلغ پیامک با سفارش نمی‌خواند",
  new_user: "حساب تازه", rejects: "رد شدن‌های قبلی", fast: "رسید خیلی زود فرستاده شد", text_only: "فقط متن (بدون عکس)", many_orders: "سفارش‌های زیاد امروز" };

/* ---------- validation ---------- */
function luhn(n) { let s = 0; for (let i = 0; i < n.length; i++) { let d = +n[n.length - 1 - i]; if (i % 2) { d *= 2; if (d > 9) d -= 9; } s += d; } return s % 10 === 0; }
function cardNumber(v) {
  const n = digits(v).replace(/[\s-]/g, "");
  if (!/^\d{16}$/.test(n)) throw new UserError("شمارهٔ کارت باید ۱۶ رقم باشد.");
  if (!luhn(n)) throw new UserError("شمارهٔ کارت معتبر نیست (رقم کنترل نمی‌خواند).");
  return n;
}
function iban(v) {
  let t = digits(v).replace(/[\s-]/g, "").toUpperCase();
  if (!t) return "";
  if (/^\d{24}$/.test(t)) t = "IR" + t;
  if (!/^IR\d{24}$/.test(t)) throw new UserError("شماره شبا: IR و ۲۴ رقم.");
  const re = t.slice(4) + "1827" + t.slice(2, 4); // I=18 R=27
  let m = 0; for (const ch of re) m = (m * 10 + Number(ch)) % 97;
  if (m !== 1) throw new UserError("شماره شبا معتبر نیست (رقم کنترل نمی‌خواند).");
  return t;
}
function hm(v) {
  const t = digits(v).trim();
  if (!t) return "";
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (!m || +m[1] > 23 || +m[2] > 59) throw new UserError("ساعت را به شکل HH:MM بنویسید (مثلاً 08:00).");
  return String(+m[1]).padStart(2, "0") + ":" + m[2];
}
function fmtCard(n) { return String(n || "").replace(/(\d{4})(?=\d)/g, "$1-"); }
function maskCard(n) { const s = String(n || ""); return s.length === 16 ? s.slice(0, 6) + "******" + s.slice(12) : s; }
/* is "HH:MM" now inside [from, to) (an overnight window wraps); empty = always */
function inHours(from, to, t) {
  if (!from || !to || from === to) return true;
  const now = J.hhmm(t || nowS());
  return from < to ? now >= from && now < to : now >= from || now < to;
}

/* ---------- receipt text ---------- */
function normText(s) { return digits(s).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "").replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/\s+/g, " ").trim().toLowerCase(); }
function tracking(text) {
  const t = digits(text);
  const m = /(پیگیری|پيگيري|مرجع|سند|ارجاع|رهگیری|trace|ref(?:erence)?|rrn|stan)[^\d\n]{0,20}(\d{5,24})/i.exec(t);
  return m ? m[2] : null;
}
/* the amounts an SMS mentions → [{n, rial}] */
function amounts(text) {
  const t = digits(text), out = [];
  const re = /(\d{1,3}(?:[,٬]\d{3})+|\d{4,12})\s*(ریال|ريال|تومان|rial|irr)?/gi;
  let m;
  while ((m = re.exec(t))) { const n = Number(m[1].replace(/[,٬]/g, "")); if (n >= 1000) out.push({ n, unit: m[2] ? (/تومان/.test(m[2]) ? "toman" : "rial") : "" }); }
  return out;
}

class Payments {
  constructor({ store, settings, wallet, plans, log }) {
    this.store = store; this.settings = settings; this.wallet = wallet; this.plans = plans; this.log = log || (() => {});
    this.audit = settings.audit;
    this.events = new EventEmitter();
  }
  get s() { return this.store; }
  st(k) { return this.settings.get(k); }
  int(k, d) { const n = Number(this.st(k)); return Number.isFinite(n) ? Math.round(n) : d; }

  methodOn(m) { const d = METHODS[m]; return !!(d && d.live && (!d.setting || this.st(d.setting) !== false)); }
  methods() { return Object.entries(METHODS).map(([id, d]) => ({ id, title: d.title, live: d.live, on: this.methodOn(id) })); }

  /* ---------- bank cards ---------- */
  cardRow(id) { return this.s.get("SELECT * FROM bank_cards WHERE id=?", Number(id)); }
  cards() { return this.s.all("SELECT * FROM bank_cards ORDER BY sort, id").map((c) => Object.assign(c, { usedToday: this.usedToday(c.id), open: this.inHoursCard(c) })); }
  inHoursCard(c, t) { return inHours(c.active_from, c.active_to, t); }
  saveCard(c, who) {
    const old = c.id ? this.cardRow(c.id) : null;
    if (c.id && !old) throw new UserError("چنین کارتی نیست.");
    const number = c.number != null ? cardNumber(c.number) : old && old.number;
    if (!number) throw new UserError("شمارهٔ کارت را بنویسید.");
    const holder = c.holder != null ? String(c.holder).trim().slice(0, 80) : old ? old.holder : "";
    if (!holder) throw new UserError("نام صاحب کارت را بنویسید.");
    const cap = c.dailyCap != null && c.dailyCap !== "" ? toman(c.dailyCap) : old ? old.daily_cap : 0;
    if (!Number.isSafeInteger(cap) || cap < 0) throw new UserError("سقف روزانه باید عدد صحیح نامنفی (تومان) باشد؛ ۰ = بی‌سقف.");
    const weight = c.weight != null && c.weight !== "" ? toman(c.weight) : old ? old.weight : 1;
    if (!Number.isSafeInteger(weight) || weight < 0 || weight > 1000) throw new UserError("وزن بین ۰ و ۱۰۰۰.");
    const pv = old || { bank: "", iban: "", active_from: "", active_to: "" };
    const row = [number, holder, c.bank != null ? String(c.bank).trim().slice(0, 60) : pv.bank, c.iban != null ? iban(c.iban) : pv.iban, cap,
      c.activeFrom != null ? hm(c.activeFrom) : pv.active_from, c.activeTo != null ? hm(c.activeTo) : pv.active_to, weight,
      c.enabled != null ? (c.enabled === true || c.enabled === "on" || c.enabled === 1 || c.enabled === "1" ? 1 : 0) : old ? old.enabled : 1, c.notes != null ? String(c.notes).slice(0, 300) : old ? old.notes : ""];
    const t = nowS();
    let id = old && old.id;
    if (old) this.s.run("UPDATE bank_cards SET number=?, holder=?, bank=?, iban=?, daily_cap=?, active_from=?, active_to=?, weight=?, enabled=?, notes=?, updated_at=? WHERE id=?", ...row, t, old.id);
    else id = Number(this.s.run("INSERT INTO bank_cards(number,holder,bank,iban,daily_cap,active_from,active_to,weight,enabled,notes,sort,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", ...row, (this.s.get("SELECT COALESCE(MAX(sort),0) AS s FROM bank_cards").s || 0) + 1, t, t).lastInsertRowid);
    const after = this.cardRow(id);
    this.audit.log(who, old ? "card.update" : "card.add", String(id), old ? cardAudit(old) : undefined, cardAudit(after));
    return after;
  }
  deleteCard(id, who) {
    const c = this.cardRow(id);
    if (!c) throw new UserError("چنین کارتی نیست.");
    if (this.s.get("SELECT COUNT(*) AS n FROM orders WHERE card_id=? AND status IN ('open','submitted')", c.id).n) throw new UserError("این کارت سفارش باز دارد؛ اول خاموشش کنید و صبر کنید سفارش‌ها بسته شوند.");
    if (this.s.get("SELECT COUNT(*) AS n FROM orders WHERE card_id=?", c.id).n) { this.s.run("UPDATE bank_cards SET enabled=0, updated_at=? WHERE id=?", nowS(), c.id); this.audit.log(who, "card.disable", String(c.id), cardAudit(c), cardAudit(this.cardRow(c.id))); return "disabled"; }
    this.s.run("DELETE FROM bank_cards WHERE id=?", c.id);
    this.audit.log(who, "card.delete", String(c.id), cardAudit(c), null);
    return "deleted";
  }
  /* toman taken on card id today (panel time zone): approved and still open orders */
  usedToday(cardId) {
    const t = nowS(), d = J.parse(J.jday(t));
    return this.s.get("SELECT COALESCE(SUM(amount),0) AS n FROM orders WHERE card_id=? AND status IN ('open','submitted','approved') AND created_at>=? AND created_at<?", cardId, d.start, d.end).n;
  }
  /* the cards that may take `amount` now, in rotation order */
  eligibleCards(amount, t) {
    return this.s.all("SELECT * FROM bank_cards WHERE enabled=1 ORDER BY sort, id").filter((c) => this.inHoursCard(c, t) && (!c.daily_cap || this.usedToday(c.id) + amount <= c.daily_cap));
  }
  rotate(list, amount) {
    if (list.length < 2) return list;
    const mode = this.st("card_rotation") || "rr";
    if (mode === "priority") return list;
    if (mode === "least") return list.map((c) => [c, this.usedToday(c.id)]).sort((a, b) => a[1] - b[1] || a[0].sort - b[0].sort).map((x) => x[0]);
    if (mode === "random") return list.map((c) => [c, crypto.randomInt(1e9)]).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
    if (mode === "weighted") {
      const pool = list.slice(), out = [];
      while (pool.length) {
        const tot = pool.reduce((a, c) => a + Math.max(0, c.weight), 0);
        let r = tot > 0 ? crypto.randomInt(tot) : 0, i = 0;
        if (tot > 0) { for (i = 0; i < pool.length; i++) { r -= Math.max(0, pool[i].weight); if (r < 0) break; } }
        out.push(pool.splice(Math.min(i, pool.length - 1), 1)[0]);
      }
      return out;
    }
    const last = Number(this.s.kvGet("pay:rr_last", 0)) || 0, i = list.findIndex((c) => c.id > last);
    return i <= 0 ? list : list.slice(i).concat(list.slice(0, i));
  }
  /* a random offset with no clash on card c → amount, or null */
  uniqueAmount(c, base) {
    let lo = Math.max(0, this.int("pay_offset_min", 1)), hi = Math.max(0, this.int("pay_offset_max", 999));
    if (hi < lo) [lo, hi] = [hi, lo];
    const sub = this.st("pay_offset_mode") === "sub", taken = new Set(this.s.all("SELECT amount FROM orders WHERE card_id=? AND status IN ('open','submitted')", c.id).map((r) => r.amount));
    const make = (off) => (sub ? base - off : base + off), ok = (a) => a > 0 && !taken.has(a) && (!c.daily_cap || this.usedToday(c.id) + a <= c.daily_cap);
    const span = hi - lo + 1;
    for (let i = 0; i < Math.min(60, span); i++) { const a = make(lo + crypto.randomInt(span)); if (ok(a)) return a; }
    for (let off = lo; off <= hi && off - lo < 100000; off++) { const a = make(off); if (ok(a)) return a; }
    return null;
  }

  /* ---------- orders ---------- */
  order(id) { return this.s.get("SELECT * FROM orders WHERE id=?", Number(id)); }
  orderByCode(code) { return this.s.get("SELECT * FROM orders WHERE code=?", String(code || "")); }
  openOrders(uid) { return this.s.all("SELECT * FROM orders WHERE user_id=? AND status IN ('open','submitted') ORDER BY id DESC", uid); }
  receipts(orderId) { return this.s.all("SELECT * FROM receipts WHERE order_id=? ORDER BY id", orderId); }
  newCode() { for (;;) { const c = "P" + crypto.randomInt(10000000, 99999999); if (!this.orderByCode(c)) return c; } }
  /* the price uid pays for plan p with an optional discount code → {plan, price, discount, code, net} */
  quote(uid, planId, code) {
    const p = this.plans.get(planId);
    if (!p || !p.enabled) throw new UserError("این پلن در دسترس نیست.", "NO_PLAN");
    const price = this.plans.priceFor(uid, p);
    let discount = 0, dc = null;
    if (code) { const q = this.wallet.quote(uid, p.id, price, code); discount = q.discount; dc = q.code; }
    return { plan: p, price, discount, code: dc, net: price - discount };
  }
  /* method "card" (default) or "wallet" → the order row. o: {code, method} */
  createOrder(uid, planId, o = {}) {
    this.sweep();
    const method = o.method || "card";
    if (!this.methodOn(method)) throw new UserError("این روش پرداخت فعلاً فعال نیست.", "METHOD_OFF");
    const u = this.s.user(uid);
    if (!u) throw new UserError("چنین کاربری نیست.");
    if (u.banned) throw new UserError("حساب شما محدود شده است.", "BANNED");
    const q = this.quote(uid, planId, o.code);
    const t = nowS(), bal = this.wallet.balance(uid);
    if (method === "wallet") {
      if (bal < q.net) throw new UserError("موجودی کیف پول کافی نیست.", "NO_FUNDS");
      return this.s.tx(() => {
        const id = this.insertOrder({ uid, q, method: "wallet", walletUsed: q.net, amount: 0, charge: 0, cardId: null, status: "approved", expires: 0 });
        if (q.code) this.wallet.reserve(q.code, uid, id, q.discount);
        this.wallet.move(uid, -q.net, "plan", "order:" + id + ":wallet", { ref: "order:" + id, note: q.plan.title });
        const sub = this.plans.grant(uid, q.plan.id, { idem: "order:" + id, orderId: id, source: "wallet" });
        this.s.run("UPDATE orders SET sub_id=?, decided_at=?, decided_by='wallet' WHERE id=?", sub.id, t, id);
        const ord = this.order(id);
        this.events.emit("decided", { order: ord, approved: true, by: "wallet" });
        return ord;
      });
    }
    const max = this.int("pay_max_open", 1);
    if (max > 0 && this.openOrders(uid).length >= max) throw new UserError("سفارش باز دیگری دارید؛ اول آن را تمام یا لغو کنید.", "TOO_MANY");
    const partial = this.st("wallet_partial") !== false && this.methodOn("wallet");
    const walletUsed = partial ? Math.max(0, Math.min(bal, q.net)) : 0;
    const toPay = q.net - walletUsed;
    if (toPay <= 0) return this.createOrder(uid, planId, Object.assign({}, o, { method: "wallet" }));
    const cards = this.rotate(this.eligibleCards(toPay, t), toPay);
    if (!cards.length) throw new UserError("الان کارتی برای پرداخت آماده نیست؛ کمی بعد دوباره امتحان کنید.", "NO_CARD");
    const sub = this.st("pay_offset_mode") === "sub";
    for (const c of cards) {
      const amount = this.uniqueAmount(c, toPay);
      if (amount == null) continue;
      try {
        return this.s.tx(() => {
          const id = this.insertOrder({ uid, q, method: "card", walletUsed, amount, charge: sub ? amount : toPay, cardId: c.id, status: "open", expires: t + Math.max(1, this.int("pay_expire_min", 30)) * 60 });
          if (q.code) this.wallet.reserve(q.code, uid, id, q.discount);
          if (walletUsed > 0) this.wallet.move(uid, -walletUsed, "hold", "order:" + id + ":hold", { ref: "order:" + id });
          this.s.kvSet("pay:rr_last", c.id);
          return this.order(id);
        });
      } catch (e) { if (!/UNIQUE/.test(String(e.message))) throw e; }
    }
    throw new UserError("الان کارتی برای پرداخت آماده نیست؛ کمی بعد دوباره امتحان کنید.", "NO_CARD");
  }
  insertOrder({ uid, q, method, walletUsed, amount, charge, cardId, status, expires }) {
    return Number(this.s.run("INSERT INTO orders(code,user_id,plan_id,title,method,price,discount,discount_code,wallet_used,amount,charge,card_id,status,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      this.newCode(), uid, q.plan.id, q.plan.title, method, q.price, q.discount, q.code, walletUsed, amount, charge, cardId, status, expires, nowS()).lastInsertRowid);
  }
  /* open → cancelled by its user */
  cancel(orderId, uid) {
    return this.s.tx(() => {
      const r = this.s.run("UPDATE orders SET status='cancelled', decided_at=? WHERE id=? AND user_id=? AND status='open'", nowS(), orderId, uid);
      if (!r.changes) throw new UserError("این سفارش دیگر باز نیست.", "NOT_OPEN");
      this.releaseHold(this.order(orderId));
      return this.order(orderId);
    });
  }
  releaseHold(o) {
    if (o.wallet_used > 0) this.wallet.move(o.user_id, o.wallet_used, "release", "order:" + o.id + ":release", { ref: "order:" + o.id });
    if (o.discount_code) this.wallet.release(o.id);
  }
  /* open orders past their time → expired (the hold and the discount come back) → the expired rows */
  sweep() {
    const t = nowS(), out = [];
    for (const o of this.s.all("SELECT * FROM orders WHERE status='open' AND expires_at>0 AND expires_at<=?", t)) {
      this.s.tx(() => {
        const r = this.s.run("UPDATE orders SET status='expired', decided_at=? WHERE id=? AND status='open'", t, o.id);
        if (r.changes) { this.releaseHold(o); out.push(this.order(o.id)); }
      });
    }
    for (const o of out) this.events.emit("expired", { order: o });
    return out;
  }

  /* ---------- receipts ---------- */
  /* r: {kind: photo|text, fileId, fileUniqueId, bytes (Buffer, optional), text} → the receipt row */
  attachReceipt(orderId, uid, r) {
    this.sweep();
    const o = this.order(orderId);
    if (!o || o.user_id !== uid) throw new UserError("این سفارش پیدا نشد.", "NO_ORDER");
    if (o.status !== "open") throw new UserError(o.status === "submitted" ? "رسید این سفارش فرستاده شده و در انتظار بررسی است." : "این سفارش دیگر باز نیست.", "NOT_OPEN");
    const have = this.receipts(o.id), max = Math.max(1, this.int("pay_max_photos", 5));
    if (r.kind === "photo" && have.filter((x) => x.kind === "photo").length >= max) throw new UserError("حداکثر " + max + " عکس برای هر سفارش.", "MAX_PHOTOS");
    if (r.kind === "text" && have.filter((x) => x.kind === "text").length >= 3) throw new UserError("متن رسید را قبلاً فرستاده‌اید.", "MAX_TEXT");
    const text = r.kind === "text" ? String(r.text || "").slice(0, Math.max(50, this.int("pay_max_text", 1500))) : null;
    if (r.kind === "text" && normText(text).length < 8) throw new UserError("متن رسید خیلی کوتاه است؛ کل پیامک بانک را بچسبانید.", "SHORT");
    const photoHash = r.bytes ? crypto.createHash("sha256").update(r.bytes).digest("hex") : null;
    const textHash = text ? crypto.createHash("sha256").update(normText(text)).digest("hex") : null;
    const track = text ? tracking(text) : null;
    let seen = null;
    if (text) { const am = amounts(text), match = am.find((a) => a.n === o.amount || a.n === o.amount * 10); seen = match ? (match.n === o.amount * 10 && match.unit !== "toman" ? match.n / 10 : match.n) : am.length ? -1 : null; }
    const dup = [];
    const other = (sql, v) => v && this.s.get("SELECT r.order_id FROM receipts r JOIN orders o ON o.id=r.order_id WHERE " + sql + " AND r.order_id<>? AND o.status NOT IN ('cancelled','expired') LIMIT 1", v, o.id);
    let x;
    if ((x = other("r.photo_hash=?", photoHash)) || (x = other("r.file_unique_id=?", r.fileUniqueId))) dup.push({ id: "dup_photo", order: x.order_id });
    if ((x = other("r.text_hash=?", textHash))) dup.push({ id: "dup_text", order: x.order_id });
    if ((x = other("r.tracking=?", track))) dup.push({ id: "dup_tracking", order: x.order_id });
    if (dup.length && this.st("dup_receipt_action") === "block") throw new UserError("این رسید قبلاً برای سفارش دیگری فرستاده شده است.", "DUP");
    const id = Number(this.s.run("INSERT INTO receipts(order_id,user_id,kind,file_id,file_unique_id,photo_hash,text,text_hash,tracking,amount_seen,dup,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      o.id, uid, r.kind, r.fileId || null, r.fileUniqueId || null, photoHash, text, textHash, track, seen, JSON.stringify(dup), nowS()).lastInsertRowid);
    return this.s.get("SELECT * FROM receipts WHERE id=?", id);
  }
  /* open → submitted, with its risk → the order */
  submit(orderId, uid) {
    const o = this.order(orderId);
    if (!o || o.user_id !== uid) throw new UserError("این سفارش پیدا نشد.", "NO_ORDER");
    if (!this.receipts(o.id).length) throw new UserError("اول عکس رسید یا متن پیامک بانک را بفرستید.", "NO_RECEIPT");
    const risk = this.risk(o);
    const r = this.s.run("UPDATE orders SET status='submitted', submitted_at=?, risk=?, risk_score=? WHERE id=? AND status='open'", nowS(), JSON.stringify(risk.labels), risk.score, o.id);
    if (!r.changes) throw new UserError("این سفارش دیگر باز نیست.", "NOT_OPEN");
    const ord = this.order(o.id);
    this.events.emit("submitted", { order: ord });
    return ord;
  }
  weights() {
    const w = Object.assign({}, DEFAULT_WEIGHTS), v = this.st("risk_weights");
    if (v && typeof v === "object") for (const [k, n] of Object.entries(v)) if (Number.isFinite(Number(n))) w[k] = Number(n);
    return w;
  }
  /* → {score, level: low|medium|high, labels: [{id, fa, w, order?}]} */
  risk(o) {
    const W = this.weights(), labels = [], add = (id, extra) => { if (!labels.some((l) => l.id === id)) labels.push(Object.assign({ id, fa: RISK_FA[id] || id, w: W[id] || 0 }, extra || {})); };
    const recs = this.receipts(o.id);
    for (const r of recs) for (const d of jparse(r.dup, [])) add(d.id, { order: d.order });
    if (recs.some((r) => r.amount_seen === -1)) add("amount_mismatch");
    if (!recs.some((r) => r.kind === "photo")) add("text_only");
    const u = this.s.user(o.user_id), hrs = this.int("risk_new_user_hours", 24);
    if (u && hrs > 0 && nowS() - u.created_at < hrs * 3600) add("new_user");
    const rej = this.s.get("SELECT COUNT(*) AS n FROM orders WHERE user_id=? AND status IN ('rejected','reversed') AND id<>?", o.user_id, o.id).n, rc = this.int("risk_reject_count", 2);
    if (rc > 0 && rej >= rc) add("rejects", { n: rej });
    const fast = this.int("risk_fast_sec", 60), first = recs.length ? recs[0].created_at : nowS();
    if (fast > 0 && first - o.created_at < fast) add("fast");
    const d = J.parse(J.jday(nowS())), many = this.int("risk_many_orders", 5);
    if (many > 0 && this.s.get("SELECT COUNT(*) AS n FROM orders WHERE user_id=? AND created_at>=?", o.user_id, d.start).n >= many) add("many_orders");
    const score = labels.reduce((a, l) => a + l.w, 0);
    return { score, level: this.level(score), labels };
  }
  level(score) { return score >= this.int("risk_high", 70) ? "high" : score >= this.int("risk_medium", 30) ? "medium" : "low"; }

  /* ---------- review (manual only) ---------- */
  pending(limit = 50) { return this.s.all("SELECT * FROM orders WHERE status='submitted' ORDER BY submitted_at, id LIMIT ?", limit); }
  reasons() { const v = this.st("pay_reject_reasons"); return Array.isArray(v) ? v.filter(Boolean) : []; }
  /* approve or reject a submitted order; the first decision wins. d: {approve, reason, who, adminId}
     → {won, order, sub?} (won false: someone decided first; order shows how) */
  decide(orderId, d) {
    const s = this.s, t = nowS(), by = actor(d.who);
    let reason = d.approve ? null : String(d.reason || "").trim().slice(0, 300);
    if (!d.approve && !reason) throw new UserError("دلیل رد را انتخاب کنید یا بنویسید.");
    let sub = null;
    const won = s.tx(() => {
      const r = s.run("UPDATE orders SET status=?, decided_at=?, decided_by=?, decided_admin=?, reason=? WHERE id=? AND status='submitted'", d.approve ? "approved" : "rejected", t, by, adminOf(d.who), reason, Number(orderId));
      if (!r.changes) return false;
      const o = this.order(orderId);
      if (d.approve) {
        this.wallet.move(o.user_id, o.amount, "receipt", "order:" + o.id + ":pay", { ref: "order:" + o.id, actor: by, note: "کارت به کارت " + o.code });
        this.wallet.move(o.user_id, -o.charge, "plan", "order:" + o.id + ":plan", { ref: "order:" + o.id, actor: by, note: o.title, allowNegative: true });
        sub = this.plans.grant(o.user_id, o.plan_id, { idem: "order:" + o.id, orderId: o.id, source: "order" });
        s.run("UPDATE orders SET sub_id=? WHERE id=?", sub.id, o.id);
      } else this.releaseHold(o);
      return true;
    });
    const o = this.order(orderId);
    if (!o) throw new UserError("چنین سفارشی نیست.");
    if (won) {
      this.audit.log(d.who, d.approve ? "order.approve" : "order.reject", o.code, { status: "submitted" }, { status: o.status, amount: o.amount, plan: o.plan_id, user: o.user_id, reason });
      this.events.emit("decided", { order: o, approved: !!d.approve, by, sub });
    }
    return { won, order: o, sub };
  }
  /* a wrongly approved receipt → reversed. → the order */
  reverse(orderId, who, reason) {
    const why = String(reason || "").trim();
    if (why.length < 3) throw new UserError("دلیل برگشت را بنویسید (اجباری).");
    const s = this.s, t = nowS(), by = actor(who);
    const ok = s.tx(() => {
      const r = s.run("UPDATE orders SET status='reversed', reversed_at=?, reversed_by=?, reversed_admin=?, reverse_reason=? WHERE id=? AND status='approved' AND method='card'", t, by, adminOf(who), why.slice(0, 300), Number(orderId));
      if (!r.changes) return false;
      const o = this.order(orderId), neg = this.st("wallet_negative_reversal") !== false;
      if (this.st("reverse_revoke_plan") !== false && o.sub_id) {
        this.plans.revoke(o.sub_id, who, why);
        this.wallet.move(o.user_id, o.charge, "refund", "order:" + o.id + ":unplan", { ref: "order:" + o.id, actor: by, note: "لغو پلن به‌خاطر برگشت رسید" });
        if (o.wallet_used > 0) this.wallet.move(o.user_id, o.wallet_used, "refund", "order:" + o.id + ":unhold", { ref: "order:" + o.id, actor: by });
      }
      this.wallet.move(o.user_id, -o.amount, "reversal", "order:" + o.id + ":reverse", { ref: "order:" + o.id, actor: by, note: why, allowNegative: neg });
      return true;
    });
    if (!ok) throw new UserError("فقط سفارش کارت‌به‌کارت تأییدشده برگشت می‌خورد.", "NOT_APPROVED");
    const o = this.order(orderId);
    this.audit.log(who, "order.reverse", o.code, { status: "approved" }, { status: "reversed", amount: o.amount, user: o.user_id, reason: why });
    this.events.emit("reversed", { order: o, by });
    return o;
  }
  reviewAdd(orderId, adminId, chatId, messageId, kind) { this.s.run("INSERT OR IGNORE INTO review_msgs(order_id,admin_id,chat_id,message_id,kind) VALUES(?,?,?,?,?)", orderId, adminId, chatId, messageId, kind || "text"); }
  reviewMsgs(orderId) { return this.s.all("SELECT * FROM review_msgs WHERE order_id=?", orderId); }

  /* ---------- report (Jalali days, panel time zone) ---------- */
  /* from, to: "YYYY/MM/DD" (inclusive) → {from, to, days: [{day, approved, amount, rejected, reversed, reversedAmount, gifts, adjust, wallet}], plans, totals, stars} */
  report(from, to) {
    const a = J.parse(from), b = J.parse(to);
    if (!a || !b) throw new UserError("تاریخ را شمسی و به شکل ۱۴۰۵/۰۹/۰۱ بنویسید.");
    if (b.end <= a.start) throw new UserError("تاریخ پایان پیش از تاریخ شروع است.");
    if (b.end - a.start > 400 * 86400) throw new UserError("بازهٔ گزارش حداکثر ۴۰۰ روز.");
    const s = this.s, days = new Map(), day = (t) => { const k = J.jday(t); if (!days.has(k)) days.set(k, { day: k, approved: 0, amount: 0, net: 0, rejected: 0, reversed: 0, reversedAmount: 0, walletOrders: 0, walletSpent: 0, gifts: 0, adjust: 0, stars: 0 }); return days.get(k); };
    for (let t = a.start; t < b.end; t += 86400) day(t + 3600);
    for (const o of s.all("SELECT * FROM orders WHERE decided_at>=? AND decided_at<?", a.start, b.end)) {
      const d = day(o.decided_at);
      if (o.method === "card" && (o.status === "approved" || o.status === "reversed")) { d.approved++; d.amount += o.amount; d.net += o.amount; }
      if (o.status === "rejected") d.rejected++;
      if (o.method === "wallet" && o.status === "approved") { d.walletOrders++; d.walletSpent += o.wallet_used; }
    }
    for (const o of s.all("SELECT * FROM orders WHERE status='reversed' AND reversed_at>=? AND reversed_at<?", a.start, b.end)) { const d = day(o.reversed_at); d.reversed++; d.reversedAmount += o.amount; d.net -= o.amount; }
    for (const w of s.all("SELECT kind, delta, created_at FROM wallet_tx WHERE kind IN ('gift','admin') AND created_at>=? AND created_at<?", a.start, b.end)) { const d = day(w.created_at); if (w.kind === "gift") d.gifts += w.delta; else d.adjust += w.delta; }
    for (const p of s.all("SELECT stars, created_at FROM payments WHERE status='paid' AND created_at>=? AND created_at<?", a.start, b.end)) day(p.created_at).stars += p.stars;
    const list = [...days.values()].sort((x, y) => (x.day < y.day ? -1 : 1));
    const totals = list.reduce((t, d) => { for (const k of Object.keys(d)) if (k !== "day") t[k] = (t[k] || 0) + d[k]; return t; }, {});
    const plans = s.all("SELECT plan_id, title, method, COUNT(*) AS n, COALESCE(SUM(amount),0) AS amount, COALESCE(SUM(price-discount),0) AS value FROM orders WHERE status='approved' AND decided_at>=? AND decided_at<? GROUP BY plan_id, method ORDER BY value DESC", a.start, b.end);
    return { from: J.jday(a.start + 3600), to: J.jday(b.start + 3600), start: a.start, end: b.end, days: list, totals, plans };
  }
  /* CSV (UTF-8 with BOM for Excel), Jalali dates. what: orders | wallet */
  csv(from, to, what) {
    const R = this.report(from, to), q = (v) => { const t = v == null ? "" : String(v); return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    let head, rows;
    if (what === "wallet") {
      head = ["شناسه", "تاریخ", "کاربر", "تغییر (تومان)", "موجودی پس از آن", "نوع", "مرجع", "توضیح", "انجام‌دهنده"];
      rows = this.s.all("SELECT * FROM wallet_tx WHERE created_at>=? AND created_at<? ORDER BY id", R.start, R.end).map((w) => [w.id, J.jdatetime(w.created_at), w.user_id, w.delta, w.balance, w.kind, w.ref, w.note, w.actor]);
    } else {
      head = ["کد سفارش", "تاریخ ثبت", "تاریخ تصمیم", "کاربر", "پلن", "روش", "قیمت", "تخفیف", "کد تخفیف", "از کیف پول", "مبلغ کارت", "کارت", "وضعیت", "امتیاز ریسک", "تصمیم‌گیرنده", "دلیل"];
      rows = this.s.all("SELECT o.*, c.number AS card_number FROM orders o LEFT JOIN bank_cards c ON c.id=o.card_id WHERE o.created_at>=? AND o.created_at<? ORDER BY o.id", R.start, R.end)
        .map((o) => [o.code, J.jdatetime(o.created_at), o.decided_at ? J.jdatetime(o.decided_at) : "", o.user_id, o.title || o.plan_id, METHODS[o.method] ? METHODS[o.method].title : o.method, o.price, o.discount, o.discount_code, o.wallet_used, o.amount,
          o.card_number ? maskCard(o.card_number) : "", STATUS_FA[o.status] || o.status, o.risk_score, o.decided_by, o.reason || o.reverse_reason]);
    }
    return "\ufeff" + [head].concat(rows).map((r) => r.map(q).join(",")).join("\r\n") + "\r\n";
  }
}
const DEFAULT_WEIGHTS = { dup_photo: 100, dup_text: 100, dup_tracking: 100, amount_mismatch: 40, new_user: 15, rejects: 30, fast: 10, text_only: 10, many_orders: 15 };
function cardAudit(c) { if (!c) return null; return { number: maskCard(c.number), holder: c.holder, bank: c.bank, iban: c.iban ? c.iban.slice(0, 6) + "…" + c.iban.slice(-4) : "", daily_cap: c.daily_cap, active_from: c.active_from, active_to: c.active_to, weight: c.weight, enabled: !!c.enabled, notes: c.notes }; }

module.exports = { Payments, METHODS, STATUS_FA, ROTATIONS, RISK_FA, DEFAULT_WEIGHTS, cardNumber, iban, hm, luhn, fmtCard, maskCard, inHours, normText, tracking, amounts };
