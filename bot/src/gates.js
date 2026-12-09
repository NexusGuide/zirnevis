/* The gates in front of the bot (phase 4B, migration 9), checked on every message and button of a user who is not an
   admin, in this order:
   1. maintenance (setting maintenance): only the editable text «gate.maintenance»; queued jobs wait (waitOpen) and go on
      when it is turned off; admins are not stopped.
   2. new-user approval (approval_mode): a user who arrives while it is on is «pending» until an admin approves or rejects
      them (buttons in the admins' Telegram, or the panel); the first decision wins; audited. A rejected user stays out.
   3. rules (rules_enabled): the rules text (rules_text, or «terms» when empty) with «✅ می‌پذیرم»; the accepted version is
      kept per user (users.rules_ver), so raising rules_version asks everyone again.
   4. mandatory channels (join_channels: @channel or -100… with an invite link and a title): getChatMember for each, a
      join button per channel and «✅ عضو شدم» to check again; a positive answer is cached join_cache_sec. When the bot
      cannot see a channel's members (it is not an admin there) the check lets the user through and the admins are told
      (at most once an hour per channel) instead of locking everyone out.
   The first time a user passes every gate they are «activated» (users.activated_at); then an invite reward
   (ref_reward_toman, integer toman) goes to the inviter's wallet through Wallet.move with the idempotency key
   «ref:<invitee>», never for a self-invite, an inviter who joined later or is blocked, and at most ref_reward_max per
   inviter (0 = no cap). A /start link (a file) asked for while a gate was shown is delivered once the user passes.
   Every text and button here is registered in texts.js (group «gate»). */
"use strict";
const TX = require("./texts");
const { fa } = require("./billing");
const { userGone } = require("./tg");

const G = {
  maintenance: "🛠 ربات در حال به‌روزرسانی و تعمیر است؛ کمی بعد دوباره سر بزنید.\nکارهای در صف شما بعد از پایان تعمیر خودکار ادامه پیدا می‌کنند.",
  pending: "⏳ درخواست عضویت شما ثبت شد. پس از تأیید مدیر می‌توانید از ربات استفاده کنید؛ نتیجه همین‌جا خبر داده می‌شود.",
  approved: "✅ حساب شما تأیید شد؛ خوش آمدید!",
  rejected: "⛔ درخواست عضویت شما پذیرفته نشد.",
  rules: "📜 قوانین استفاده از ربات\n\n{rules}\n\nبرای ادامه «✅ قوانین را می‌پذیرم» را بزنید.",
  rulesChanged: "📜 قوانین ربات به‌روز شده است؛ لطفاً دوباره بخوانید و بپذیرید.\n\n{rules}",
  rulesOk: "✅ قوانین را پذیرفتید.",
  rulesOld: "قوانین همین حالا عوض شد؛ نسخهٔ تازه را بخوانید.",
  join: "📢 برای استفاده از ربات، اول در {n} کانال زیر عضو شوید:\n{channels}\n\nبعد «✅ عضو شدم» را بزنید.",
  joinItem: "• {title}",
  joinStill: "هنوز در همهٔ کانال‌ها عضو نشده‌اید؛ عضو شوید و دوباره بزنید.",
  joinOk: "✅ عضویت شما تأیید شد.",
  refReward: "🎉 {friend} با لینک دعوت شما عضو شد؛ {amount} تومان به کیف پول شما اضافه شد.",
  refStats: "\n\n👥 دوستانی که دعوت کرده‌اید: {count} (فعال: {active}){rewarded}",
  refRewarded: "\n💰 پاداش گرفته‌اید: {amount} تومان",
  refRewardInfo: "\n🎁 برای هر دوستی که عضو شود {amount} تومان به کیف پول شما اضافه می‌شود.",
  logMaint: "در انتظار پایان تعمیر ربات"
};
TX.register("gate", "ورود کاربران: تعمیر، تأیید، قوانین، عضویت و دعوت", "gate.", G, {
  maintenance: "حالت تعمیر (به کاربران)", pending: "در انتظار تأیید مدیر", approved: "حساب تأیید شد", rejected: "درخواست رد شد", rules: "پذیرش قوانین ({rules})",
  rulesChanged: "قوانین به‌روز شد ({rules})", rulesOk: "قوانین پذیرفته شد (پیام کوتاه دکمه)", rulesOld: "قوانین عوض شد (پیام کوتاه دکمه)", join: "عضویت اجباری ({n} {channels})", joinItem: "هر کانال در فهرست ({title})",
  joinStill: "هنوز عضو نیست (پیام کوتاه دکمه)", joinOk: "عضویت تأیید شد (پیام کوتاه دکمه)", refReward: "پاداش دعوت به دعوت‌کننده ({friend} {amount})", refStats: "آمار دعوت زیر لینک دعوت ({count} {active} {rewarded})",
  refRewarded: "پاداش‌های گرفته‌شده ({amount})", refRewardInfo: "پاداش هر دعوت ({amount})", logMaint: "گزارش کار: در انتظار تعمیر"
});
const GB = { channel: "📢 {title}", joined: "✅ عضو شدم", accept: "✅ قوانین را می‌پذیرم" };
TX.register("gatebtn", "ورود کاربران: دکمه‌ها", "gate.btn.", GB, { channel: "دکمهٔ هر کانال ({title})", joined: "عضو شدم", accept: "پذیرش قوانین" });

function nowS() { return Math.floor(Date.now() / 1000); }
/* "@chan عنوان" | "https://t.me/chan" | "-100123 https://t.me/+invite عنوان" per line → [{chat, url, title}] */
function parseChannels(v) {
  if (Array.isArray(v)) return v.filter((x) => x && x.chat).map((x) => ({ chat: String(x.chat), url: String(x.url || ""), title: String(x.title || x.chat) }));
  const out = [];
  for (const line of String(v == null ? "" : v).split("\n").map((l) => l.trim()).filter(Boolean)) {
    if (line === "-") continue;
    let chat = "", url = "";
    const rest = [];
    for (const tok of line.split(/\s+/)) {
      const m = /^(?:https?:\/\/)?t\.me\/([A-Za-z]\w{3,31})\/?$/.exec(tok);
      if (!chat && /^@[A-Za-z]\w{3,31}$/.test(tok)) chat = tok;
      else if (!chat && /^-100\d{5,16}$/.test(tok)) chat = tok;
      else if (!chat && m) { chat = "@" + m[1]; url = "https://t.me/" + m[1]; }
      else if (!url && /^https:\/\/t\.me\/\S+$/.test(tok)) url = tok;
      else rest.push(tok);
    }
    if (!chat) throw new Error("هر خط با @نام‌کانال یا شناسهٔ -100… شروع شود: " + line.slice(0, 60));
    if (!url && chat.startsWith("@")) url = "https://t.me/" + chat.slice(1);
    if (!url) throw new Error("برای کانال " + chat + " لینک دعوت ‎https://t.me/+…‎ را هم بنویسید.");
    out.push({ chat, url, title: rest.join(" ").slice(0, 40) || chat });
  }
  if (out.length > 10) throw new Error("حداکثر ۱۰ کانال.");
  return out;
}
function channelsText(list) { return (list || []).map((c) => c.chat + (c.url && c.url !== "https://t.me/" + String(c.chat).slice(1) ? " " + c.url : "") + (c.title && c.title !== c.chat ? " " + c.title : "")).join("\n"); }

class Gates {
  constructor(app) {
    this.app = app;
    this.cache = new Map();   // "uid" → ms until a positive membership answer is trusted
    this.warned = new Map();  // channel → ms of the last «the bot cannot see members» warning
    this.after = new Map();   // uid → the /start argument to deliver once the gates are passed
    this.pollMs = 3000;       // how often waiting jobs look at maintenance again
  }
  get s() { return this.app.store; }
  get st() { return this.app.settings; }
  t(k, v) { return this.app.t(k, v); }
  channels() { try { return parseChannels(this.st.get("join_channels") || []); } catch { return []; } }
  maintenance() { return this.st.get("maintenance") === true; }
  rulesVersion() { const n = Number(this.st.get("rules_version")); return Number.isSafeInteger(n) && n > 0 ? n : 1; }
  rulesText() { return String(this.st.get("rules_text") || "").trim() || String(this.st.get("terms") || ""); }

  /* ---------- a new user ---------- */
  onNew(uid) {
    if (this.app.isAdmin(uid) || this.st.get("approval_mode") !== true) return;
    this.s.run("UPDATE users SET approval='pending' WHERE id=? AND approval IS NULL", uid);
    if (this.st.get("approval_notify") !== false) this.app.track(this.notifyAdmins(uid).catch((e) => this.app.log("approval notify:", e && e.message)));
  }
  async notifyAdmins(uid) {
    const u = this.s.user(uid);
    if (!u) return;
    const text = "🆕 کاربر تازه در انتظار تأیید:\n" + (u.first_name || "") + (u.username ? " @" + u.username : "") + "\nشناسه: " + u.id + (u.src ? "\nمنبع: " + u.src : "") + (u.lang ? "\nزبان: " + u.lang : ""); // admin-only
    const kb = { inline_keyboard: [[{ text: "✅ تأیید", callback_data: "ap:" + u.id + ":ok" }, { text: "⛔ رد", callback_data: "ap:" + u.id + ":no" }]] };
    for (const a of this.app.cfg.admins.filter((x) => this.app.can(x, "users.edit"))) { try { await this.app.tg.call("sendMessage", { chat_id: a, text, reply_markup: kb }); } catch { /* admin never started the bot */ } }
  }
  /* an admin's decision → {user, changed}. From the Telegram buttons (o.firstOnly) the first decision wins; the panel may
     also turn an earlier decision around (or approve any user who is not approved yet) */
  async decide(uid, ok, who, o = {}) {
    const u = this.s.user(Number(uid));
    if (!u) { const e = new Error("چنین کاربری نیست."); e.user = true; throw e; }
    const st = ok ? "approved" : "rejected", actor = who && who.actor ? who.actor : "system";
    const r = o.firstOnly ? this.s.run("UPDATE users SET approval=?, approval_at=?, approval_by=? WHERE id=? AND approval='pending'", st, nowS(), actor, u.id)
      : this.s.run("UPDATE users SET approval=?, approval_at=?, approval_by=? WHERE id=? AND COALESCE(approval,'')<>?", st, nowS(), actor, u.id, st);
    if (!r.changes) return { user: this.s.user(u.id), changed: false };
    this.st.audit.log(who, ok ? "user.approve" : "user.reject", String(u.id), { approval: u.approval }, { approval: st });
    try {
      if (ok) {
        await this.app.send(u.id, this.t("gate.approved"), { noMenu: true });
        const g = await this.which(u.id);
        if (g) await this.show(u.id, g); else { this.activate(u.id); await this.app.showMenu(u.id); }
      } else await this.app.send(u.id, this.t("gate.rejected"), { noMenu: true });
    } catch (e) { if (!userGone(e)) this.app.log("approval message:", e && e.message); }
    return { user: this.s.user(u.id), changed: true };
  }
  pendingList(limit = 50) { return this.s.all("SELECT * FROM users WHERE approval='pending' ORDER BY created_at LIMIT ?", limit); }

  /* ---------- membership ---------- */
  memberOk(m) { const st = m && m.status; return st === "creator" || st === "administrator" || st === "member" || (st === "restricted" && m.is_member !== false); }
  async joined(uid, fresh) {
    const list = this.channels();
    if (!list.length) return true;
    const key = String(uid), until = this.cache.get(key) || 0;
    if (!fresh && until > Date.now()) return true;
    for (const ch of list) {
      let m;
      try { m = await this.app.tg.call("getChatMember", { chat_id: ch.chat, user_id: uid }); }
      catch (e) { this.cantSee(ch, e); continue; } // the bot cannot check this channel: let the user through
      if (!this.memberOk(m)) { this.cache.delete(key); return false; }
    }
    const sec = Number(this.st.get("join_cache_sec"));
    this.cache.set(key, Date.now() + (Number.isFinite(sec) && sec >= 0 ? sec : 600) * 1000);
    return true;
  }
  cantSee(ch, e) {
    this.app.log("join check", ch.chat, "failed:", e && e.message);
    const last = this.warned.get(ch.chat) || 0;
    if (Date.now() - last < 3600 * 1000) return;
    this.warned.set(ch.chat, Date.now());
    const text = "⚠️ عضویت اجباری: ربات نمی‌تواند عضویت کانال " + ch.chat + " را بررسی کند (" + String(e && e.message || e).slice(0, 120) + ").\nربات را ادمین آن کانال کنید؛ تا آن موقع کاربران بدون این بررسی وارد می‌شوند."; // admin-only
    for (const a of this.app.cfg.admins) this.app.tg.call("sendMessage", { chat_id: a, text }).catch(() => {});
  }
  /* for the panel: is the bot an admin of each channel → [{chat, title, url, ok, status, error}] */
  async checkBot() {
    const me = this.app.me, out = [];
    for (const ch of this.channels()) {
      try {
        if (!me) throw new Error("ربات هنوز روشن نیست");
        const m = await this.app.tg.call("getChatMember", { chat_id: ch.chat, user_id: me.id });
        out.push(Object.assign({}, ch, { ok: m.status === "administrator" || m.status === "creator", status: m.status }));
      } catch (e) { out.push(Object.assign({}, ch, { ok: false, error: String(e && e.message || e).slice(0, 160) })); }
    }
    return out;
  }

  /* ---------- which gate (null = none) ---------- */
  async which(uid) {
    if (this.app.isAdmin(uid)) return null;
    if (this.maintenance()) return "maintenance";
    const u = this.s.user(uid);
    if (!u) return null;
    if (u.approval === "rejected") return "rejected";
    if (u.approval === "pending" && this.st.get("approval_mode") === true) return "pending";
    if (this.st.get("rules_enabled") === true && (u.rules_ver || 0) < this.rulesVersion()) return "rules";
    if (!(await this.joined(uid))) return "join";
    return null;
  }
  view(uid, g) {
    const sup = [[{ text: this.t("sup.btn.menu"), callback_data: "u:tk" }]];
    if (g === "maintenance") return { text: this.t("gate.maintenance"), kb: null };
    if (g === "pending") return { text: this.t("gate.pending"), kb: sup };
    if (g === "rejected") return { text: this.t("gate.rejected"), kb: sup };
    if (g === "rules") {
      const u = this.s.user(uid), v = this.rulesVersion();
      return { text: this.t(u && u.rules_ver ? "gate.rulesChanged" : "gate.rules", { rules: this.rulesText() }), kb: [[{ text: this.t("gate.btn.accept"), callback_data: "gt:acc:" + v }]] };
    }
    const list = this.channels();
    return { text: this.t("gate.join", { n: fa(list.length), channels: list.map((c) => this.t("gate.joinItem", { title: c.title })).join("\n") }),
      kb: list.map((c) => [{ text: this.t("gate.btn.channel", { title: c.title }), url: c.url }]).concat([[{ text: this.t("gate.btn.joined"), callback_data: "gt:join" }]]) };
  }
  show(uid, g, msg) {
    const v = this.view(uid, g), extra = v.kb ? { reply_markup: { inline_keyboard: v.kb } } : { noMenu: true };
    if (msg) { const e = Object.assign({}, extra); delete e.noMenu; return this.app.edit(msg.chat.id, msg.message_id, v.text, e).catch(() => this.app.send(uid, v.text, extra)); }
    return this.app.send(uid, v.text, extra);
  }
  /* support stays open behind every gate but maintenance */
  allowed(g, o) { return g !== "maintenance" && !!o.support; }
  /* a message: true when a gate answered it (the route stops) */
  async guard(uid, o = {}) {
    const g = await this.which(uid);
    if (!g) { this.activate(uid); return false; }
    if (this.allowed(g, o)) return false;
    if (o.arg && /^[\w-]{4,200}$/.test(o.arg) && !/^ref_\d+$/.test(o.arg)) this.after.set(uid, o.arg);
    await this.show(uid, g);
    return true;
  }
  /* a button that is not a gate button: true when a gate answered it */
  async guardCb(q, ans, o = {}) {
    const uid = q.from.id, g = await this.which(uid);
    if (!g) { this.activate(uid); return false; }
    if (this.allowed(g, o)) return false;
    if (g === "maintenance") { await ans(this.t("gate.maintenance").slice(0, 190), true); return true; }
    await ans();
    await this.show(uid, g, q.message);
    return true;
  }
  /* gt:join · gt:acc:<version> */
  async onCallback(q, d, ans) {
    const uid = q.from.id, msg = q.message;
    if (d === "join") {
      if (!(await this.joined(uid, true))) return ans(this.t("gate.joinStill"), true);
      await ans(this.t("gate.joinOk"));
    } else if (d.startsWith("acc:")) {
      if (!this.accept(uid, Number(d.slice(4)))) { await ans(this.t("gate.rulesOld"), true); return this.show(uid, "rules", msg); }
      await ans(this.t("gate.rulesOk"));
    } else return ans();
    return this.next(uid, msg);
  }
  /* the rules of version v accepted (the bot's button and the mini app) → false when the rules changed meanwhile */
  accept(uid, v) {
    const cur = this.rulesVersion();
    if (Number(v) !== cur) return false;
    this.s.run("UPDATE users SET rules_ver=?, rules_at=? WHERE id=?", cur, nowS(), uid);
    return true;
  }
  /* after one gate: the next one, or the menu (and a waiting /start link) */
  async next(uid, msg) {
    const g = await this.which(uid);
    if (g) return this.show(uid, g, msg);
    this.activate(uid);
    const arg = this.after.get(uid);
    this.after.delete(uid);
    if (arg) return this.app.uploader.deliver(uid, arg);
    return this.app.showMenu(uid, msg);
  }

  /* ---------- activation and the invite reward ---------- */
  activate(uid) {
    const r = this.s.run("UPDATE users SET activated_at=? WHERE id=? AND activated_at IS NULL", nowS(), uid);
    if (r.changes) this.app.track(this.reward(uid).catch((e) => this.app.log("referral reward:", e && e.message)));
  }
  async reward(uid) {
    const u = this.s.user(uid), amount = Math.floor(Number(this.st.get("ref_reward_toman")) || 0);
    if (!u || !u.ref_by || amount <= 0 || u.ref_by === u.id) return null;
    const inv = this.s.user(u.ref_by);
    if (!inv || inv.banned || inv.created_at > u.created_at || inv.approval === "rejected") return null;
    const max = Math.floor(Number(this.st.get("ref_reward_max")) || 0);
    if (max > 0 && this.s.get("SELECT COUNT(*) AS n FROM wallet_tx WHERE user_id=? AND kind='referral'", inv.id).n >= max) return null;
    const r = this.st.wallet.move(inv.id, amount, "referral", "ref:" + u.id, { ref: String(u.id), note: "دعوت " + (u.username ? "@" + u.username : u.id), actor: "system:referral" });
    if (!r.dup) { try { await this.app.send(inv.id, this.t("gate.refReward", { friend: u.first_name || (u.username ? "@" + u.username : String(u.id)), amount: fa(amount) })); } catch { /* inviter left */ } }
    return r;
  }
  /* the lines under the invite link */
  inviteStats(uid) {
    const count = this.s.get("SELECT COUNT(*) AS n FROM users WHERE ref_by=?", uid).n, active = this.s.get("SELECT COUNT(*) AS n FROM users WHERE ref_by=? AND activated_at IS NOT NULL", uid).n;
    const got = this.s.get("SELECT COALESCE(SUM(delta),0) AS n FROM wallet_tx WHERE user_id=? AND kind='referral'", uid).n, amount = Math.floor(Number(this.st.get("ref_reward_toman")) || 0);
    return this.t("gate.refStats", { count: fa(count), active: fa(active), rewarded: got ? this.t("gate.refRewarded", { amount: fa(got) }) : "" }) + (amount > 0 ? this.t("gate.refRewardInfo", { amount: fa(amount) }) : "");
  }

  /* ---------- maintenance: jobs wait ---------- */
  /* resolves when maintenance is off (admins' jobs never wait); cancelled() stops the wait; onWait() runs once */
  async waitOpen(uid, cancelled, onWait) {
    let told = false;
    while (this.maintenance() && !this.app.isAdmin(uid)) {
      if (cancelled && cancelled()) return;
      if (!told) { told = true; if (onWait) { try { onWait(); } catch { /* fine */ } } }
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
  }
}

module.exports = { Gates, parseChannels, channelsText, G, GB };
