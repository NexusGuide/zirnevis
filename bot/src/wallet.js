/* The toman wallet (migration 5): users.wallet is an integer number of toman and changes only through Wallet.move(),
   one wallet_tx row per change with a UNIQUE idempotency key (`idem`): the same key twice is a no-op that returns the
   first result, so a retried approval, a double-tapped button or a replayed request can never move money twice.
   Kinds: receipt (an approved card-to-card payment), plan (a plan bought from the wallet), hold / release (the wallet
   part of an open order, given back when it expires or is rejected), gift (a gift code), admin (a manual adjustment,
   reason required), reversal (a wrongly approved receipt taken back), refund.

   Gift and discount codes (table codes, code_uses): a gift code adds toman to the wallet once per user; a discount code
   takes a percent (with an optional cap) or a fixed amount off a plan's price, for some plans or all, above a minimum
   price, until it runs out (max_uses, per_user) or expires. A discount is reserved by an open order (code_uses row) and
   freed when the order expires, is rejected or cancelled. Every admin change is written to admin_audit. */
"use strict";
const { Audit } = require("./audit");

function nowS() { return Math.floor(Date.now() / 1000); }
class UserError extends Error { constructor(m, code) { super(m); this.user = true; if (code) this.code = code; } }
const CODE_RE = /^[A-Za-z0-9_-]{3,32}$/;
function jparse(v, d) { try { const x = JSON.parse(v); return x == null ? d : x; } catch { return d; } }
/* "۱۲٬۵۰۰" | "12,500" | 12500 → 12500 (integer toman) or NaN */
function toman(v) {
  if (typeof v === "number") return Number.isSafeInteger(v) ? v : NaN;
  const t = String(v == null ? "" : v).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[٬,\s_]/g, "").replace(/تومان$/, "").trim();
  if (!/^-?\d{1,15}$/.test(t)) return NaN;
  return Number(t);
}

class Wallet {
  constructor(store, settings) { this.store = store; this.settings = settings; this.audit = (settings && settings.audit) || new Audit(store); }
  get s() { return this.store; }
  balance(uid) { const r = this.s.get("SELECT wallet FROM users WHERE id=?", uid); return r ? r.wallet : 0; }
  /* the one function that moves toman. → {balance, dup, id}. o: {ref, note, actor, allowNegative} */
  move(uid, delta, kind, idem, o = {}) {
    if (!Number.isSafeInteger(delta)) throw new Error("wallet: amount must be an integer number of toman");
    if (!idem) throw new Error("wallet: an idempotency key is required");
    const s = this.s;
    return s.tx(() => {
      const ex = s.get("SELECT id, balance FROM wallet_tx WHERE idem=?", String(idem));
      if (ex) return { dup: true, balance: this.balance(uid), id: ex.id };
      const u = s.get("SELECT wallet FROM users WHERE id=?", uid);
      if (!u) throw new UserError("چنین کاربری نیست.");
      const nb = u.wallet + delta;
      if (delta < 0 && nb < 0 && !o.allowNegative) throw new UserError("موجودی کیف پول کافی نیست.", "NO_FUNDS");
      s.run("UPDATE users SET wallet=? WHERE id=?", nb, uid);
      const r = s.run("INSERT INTO wallet_tx(user_id,delta,balance,kind,idem,ref,note,actor,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        uid, delta, nb, String(kind), String(idem), o.ref == null ? null : String(o.ref), o.note == null ? null : String(o.note).slice(0, 500), o.actor || null, nowS());
      return { dup: false, balance: nb, id: Number(r.lastInsertRowid) };
    });
  }
  /* a manual admin change: reason required; `nonce` (the form's one-time value) makes a double submit harmless */
  adjust(uid, delta, reason, who, nonce) {
    const d = toman(delta);
    if (!Number.isSafeInteger(d) || !d) throw new UserError("مبلغ باید عددی صحیح و غیرصفر (تومان) باشد؛ منفی برای کم کردن.");
    if (Math.abs(d) > 1e12) throw new UserError("مبلغ بیش از حد بزرگ است.");
    const why = String(reason || "").trim();
    if (why.length < 3) throw new UserError("دلیل تغییر کیف پول را بنویسید (اجباری).");
    if (!this.s.user(uid)) throw new UserError("چنین کاربری نیست.");
    const before = this.balance(uid);
    const r = this.move(uid, d, "admin", "adj:" + (nonce ? String(nonce).slice(0, 64) : uid + ":" + Date.now() + ":" + Math.random()), { note: why, actor: actor(who), allowNegative: true });
    if (!r.dup) this.audit.log(who, "wallet.adjust", String(uid), { wallet: before }, { wallet: r.balance, delta: d, reason: why });
    return r;
  }
  history(uid, limit = 20) { return this.s.all("SELECT * FROM wallet_tx WHERE user_id=? ORDER BY id DESC LIMIT ?", uid, limit); }

  /* ---------- codes ---------- */
  codeRow(code) { return this.s.get("SELECT * FROM codes WHERE code=?", String(code || "").trim()); }
  codeView(r) {
    if (!r) return null;
    const uses = this.s.get("SELECT COUNT(*) AS n FROM code_uses WHERE code=?", r.code).n;
    return { code: r.code, kind: r.kind, amount: r.amount, percent: r.percent, maxOff: r.max_off, plans: jparse(r.plans, []), minPrice: r.min_price, maxUses: r.max_uses, perUser: r.per_user,
      expiresAt: r.expires_at, enabled: !!r.enabled, note: r.note, uses, createdAt: r.created_at };
  }
  codes(kind) { return (kind ? this.s.all("SELECT * FROM codes WHERE kind=? ORDER BY created_at DESC", kind) : this.s.all("SELECT * FROM codes ORDER BY created_at DESC")).map((r) => this.codeView(r)); }
  /* create or update. c: {code, kind, amount, percent, maxOff, plans, minPrice, maxUses, perUser, expiresAt (unix, 0 = never), enabled, note} */
  saveCode(c, who, create) {
    const code = String(c.code || "").trim();
    if (!CODE_RE.test(code)) throw new UserError("کد: ۳ تا ۳۲ حرف انگلیسی، عدد، - یا _.");
    const old = this.codeRow(code);
    if (create && old) throw new UserError("این کد از قبل هست.");
    const kind = c.kind === "discount" ? "discount" : c.kind === "gift" ? "gift" : old ? old.kind : "";
    if (!kind) throw new UserError("نوع کد: هدیه یا تخفیف.");
    const int = (v, name, d) => { if (v == null || v === "") return d; const n = toman(v); if (!Number.isSafeInteger(n) || n < 0) throw new UserError("«" + name + "» باید عدد صحیح نامنفی باشد."); return n; };
    const amount = int(c.amount, "مبلغ", old ? old.amount : 0), percent = int(c.percent, "درصد", old ? old.percent : 0);
    if (percent > 100) throw new UserError("درصد تخفیف بین ۰ و ۱۰۰.");
    if (kind === "gift" && !amount) throw new UserError("مبلغ هدیه (تومان) را بنویسید.");
    if (kind === "discount" && !amount && !percent) throw new UserError("درصد یا مبلغ تخفیف را بنویسید.");
    if (kind === "discount" && amount && percent) throw new UserError("کد تخفیف یا درصدی است یا مبلغ ثابت؛ یکی را بنویسید.");
    const plans = c.plans != null ? (Array.isArray(c.plans) ? c.plans : String(c.plans).split(/[\s,،]+/)).map((x) => String(x).trim()).filter(Boolean) : old ? jparse(old.plans, []) : [];
    const row = [kind, amount, percent, int(c.maxOff, "سقف تخفیف", old ? old.max_off : 0), JSON.stringify(plans), int(c.minPrice, "کمترین قیمت", old ? old.min_price : 0),
      int(c.maxUses, "سقف استفاده", old ? old.max_uses : 0), Math.max(1, int(c.perUser, "استفادهٔ هر کاربر", old ? old.per_user : 1)), int(c.expiresAt, "انقضا", old ? old.expires_at : 0),
      c.enabled != null ? (c.enabled === true || c.enabled === "on" || c.enabled === 1 || c.enabled === "1" ? 1 : 0) : old ? old.enabled : 1, c.note != null ? String(c.note).slice(0, 300) : old ? old.note : ""];
    const t = nowS(), before = old ? this.codeView(old) : undefined;
    if (old) this.s.run("UPDATE codes SET kind=?, amount=?, percent=?, max_off=?, plans=?, min_price=?, max_uses=?, per_user=?, expires_at=?, enabled=?, note=?, updated_at=? WHERE code=?", ...row, t, old.code);
    else this.s.run("INSERT INTO codes(kind,amount,percent,max_off,plans,min_price,max_uses,per_user,expires_at,enabled,note,created_at,updated_at,code) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)", ...row, t, t, code);
    const after = this.codeView(this.codeRow(code));
    this.audit.log(who, old ? "code.update" : "code.add", code, before, after);
    return after;
  }
  deleteCode(code, who) {
    const r = this.codeRow(code);
    if (!r) throw new UserError("چنین کدی نیست.");
    this.s.run("DELETE FROM codes WHERE code=?", r.code);
    this.audit.log(who, "code.delete", r.code, this.codeView(r), null);
  }
  /* is the code usable now by uid (kind)? → the row, or throws a UserError with the Persian reason */
  usable(code, uid, kind) {
    const r = this.codeRow(code);
    if (!r || r.kind !== kind || !r.enabled) throw new UserError(kind === "gift" ? "این کد هدیه معتبر نیست." : "این کد تخفیف معتبر نیست.", "BAD_CODE");
    if (r.expires_at && r.expires_at < nowS()) throw new UserError("مهلت این کد تمام شده.", "EXPIRED");
    const used = this.s.get("SELECT COUNT(*) AS n FROM code_uses WHERE code=?", r.code).n;
    if (r.max_uses && used >= r.max_uses) throw new UserError("ظرفیت این کد تمام شده.", "USED_UP");
    const mine = this.s.get("SELECT COUNT(*) AS n FROM code_uses WHERE code=? AND user_id=?", r.code, uid).n;
    if (mine >= (kind === "gift" ? 1 : r.per_user)) throw new UserError("شما قبلاً از این کد استفاده کرده‌اید.", "USED");
    return r;
  }
  /* a gift code → wallet; once per user (code_uses + the wallet idempotency key) */
  redeemGift(uid, code, who) {
    if (this.settings && this.settings.get("gift_enabled") === false) throw new UserError("کد هدیه فعلاً فعال نیست.", "OFF");
    return this.s.tx(() => {
      const r = this.usable(code, uid, "gift");
      this.s.run("INSERT INTO code_uses(code,user_id,order_id,amount,created_at) VALUES(?,?,NULL,?,?)", r.code, uid, r.amount, nowS());
      const m = this.move(uid, r.amount, "gift", "gift:" + r.code.toLowerCase() + ":" + uid, { ref: r.code, actor: actor(who) });
      return { amount: r.amount, balance: m.balance, code: r.code };
    });
  }
  /* the discount a code gives on `price` of plan `planId` for uid → {code, discount} (throws when not usable) */
  quote(uid, planId, price, code) {
    if (this.settings && this.settings.get("discount_enabled") === false) throw new UserError("کد تخفیف فعلاً فعال نیست.", "OFF");
    const r = this.usable(code, uid, "discount"), plans = jparse(r.plans, []);
    if (plans.length && !plans.includes(planId)) throw new UserError("این کد برای این پلن نیست.", "PLAN");
    if (r.min_price && price < r.min_price) throw new UserError("این کد برای خرید بالای " + r.min_price + " تومان است.", "MIN");
    let off = r.percent ? Math.floor((price * r.percent) / 100) : r.amount;
    if (r.percent && r.max_off) off = Math.min(off, r.max_off);
    return { code: r.code, discount: Math.max(0, Math.min(price, off)) };
  }
  reserve(code, uid, orderId, amount) { this.s.run("INSERT OR IGNORE INTO code_uses(code,user_id,order_id,amount,created_at) VALUES(?,?,?,?,?)", code, uid, orderId, amount, nowS()); }
  release(orderId) { this.s.run("DELETE FROM code_uses WHERE order_id=?", orderId); }
}
function actor(who) { if (!who) return "system"; if (typeof who === "string") return who; return who.actor || "system"; }

module.exports = { Wallet, UserError, toman, CODE_RE, actor };
