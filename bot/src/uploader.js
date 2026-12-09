/* The uploader bot's delivery (port of server/uploader-bot/bot.py): /start <signed code> copies the channel post(s) to the
   user, with FORCE_JOIN, AUTO_DELETE (kept in SQLite so a restart does not forget it), PROTECT_CONTENT, ALLOWED_CHATS,
   revoked links and download stats. */
"use strict";
const links = require("./links");
const { TgError } = require("./tg");
const { fa } = require("./billing");
const TX = require("./texts");

const TXT = {
  bad: "این لینک درست نیست یا باطل شده.",
  expired: "مهلت این لینک تمام شده.",
  gone: "این فایل دیگر در کانال نیست.",
  join: "برای دریافت فایل، اول عضو کانال زیر شوید و بعد «دریافت فایل» را بزنید.",
  join_btn: "عضویت",
  retry_btn: "دریافت فایل",
  slow: "کمی صبر کنید و دوباره امتحان کنید.",
  autodel: "این فایل {m} دیگر از این گفتگو پاک می‌شود؛ اگر لازمش دارید، همین حالا ذخیره‌اش کنید.",
  deleted: "فایل طبق زمان‌بندی پاک شد. برای دریافت دوباره، همان لینک را باز کنید.",
  hours: "{n} ساعت",
  minutes: "{n} دقیقه",
  seconds: "{n} ثانیه"
};
/* editable in the panel like the bot's other texts: up.<key>, the two buttons as up.btn.join / up.btn.retry */
const UP = Object.fromEntries(Object.entries(TXT).filter(([k]) => !k.endsWith("_btn")));
TX.register("up", "دریافت فایل از لینک", "up.", UP, {
  bad: "لینک نادرست یا باطل", expired: "لینک منقضی", gone: "فایل در کانال نیست", join: "عضویت اجباری", slow: "درخواست پشت‌سرهم", autodel: "هشدار حذف خودکار ({m})", deleted: "فایل حذف شد",
  hours: "واحد ساعت ({n})", minutes: "واحد دقیقه ({n})", seconds: "واحد ثانیه ({n})"
});
TX.register("upbtn", "دکمه‌های دریافت فایل", "up.btn.", { join: TXT.join_btn, retry: TXT.retry_btn }, { join: "عضویت در کانال", retry: "دریافت فایل" });
const DEFAULT_TEXTS = new TX.Texts(null);
function humanWait(sec, t) {
  const T = t || ((k, o) => DEFAULT_TEXTS.get(k, o));
  return fa(sec % 3600 === 0 ? T("up.hours", { n: sec / 3600 }) : sec >= 60 ? T("up.minutes", { n: Math.round(sec / 60) }) : T("up.seconds", { n: sec }));
}
function today() { return new Date().toISOString().slice(0, 10); }

class Uploader {
  constructor({ store, settings, tg, cfg, log = () => {} }) {
    this.store = store; this.settings = settings; this.tg = tg; this.cfg = cfg; this.log = log;
    this.last = new Map(); this.joinLinks = new Map(); this.username = "";
    this.texts = new TX.Texts(settings);
  }
  t(k, o) { return this.texts.get(k, o); }
  menu() { return { inline_keyboard: [[{ text: this.t("btn.menu"), callback_data: "u:menu" }]] }; }
  allowedChats() { return (this.cfg.allowedChats || []).map(String); }
  isRevoked(code) { return !!this.store.get("SELECT 1 AS x FROM revoked WHERE sig=?", links.codeSig(code)); }
  setRevoked(code, on, by) {
    if (on) this.store.run("INSERT OR IGNORE INTO revoked(sig,at,by) VALUES(?,?,?)", links.codeSig(code), Math.floor(Date.now() / 1000), by || null);
    else this.store.run("DELETE FROM revoked WHERE sig=?", links.codeSig(code));
  }
  tooFast(uid) {
    const now = Date.now();
    if (this.last.size > 5000) for (const [u, t] of this.last) if (now - t > 60000) this.last.delete(u);
    if (now - (this.last.get(uid) || 0) < 3000) return true;
    this.last.set(uid, now);
    return false;
  }
  async joinUrl(ch) {
    if (this.joinLinks.has(ch)) return this.joinLinks.get(ch);
    let url = "";
    if (ch.startsWith("@")) url = "https://t.me/" + ch.slice(1);
    else {
      try {
        const info = await this.tg.call("getChat", { chat_id: ch });
        url = info.username ? "https://t.me/" + info.username : info.invite_link || "";
        if (!url) url = await this.tg.call("exportChatInviteLink", { chat_id: ch });
      } catch (e) { this.log("join link for", ch, "failed:", e.message); }
    }
    this.joinLinks.set(ch, url);
    return url;
  }
  async missingJoins(uid) {
    const miss = [];
    for (const ch of this.settings.get("force_join") || []) {
      try {
        const m = await this.tg.call("getChatMember", { chat_id: ch, user_id: uid });
        if (m.status === "left" || m.status === "kicked") miss.push(ch);
      } catch (e) { this.log("getChatMember", ch, "failed:", e.message); /* fail open, as bot.py */ }
    }
    return miss;
  }
  async deliver(uid, code) {
    const send = (text, extra) => this.tg.call("sendMessage", Object.assign({ chat_id: uid, text, reply_markup: this.menu() }, extra || {}));
    if (this.tooFast(uid)) return send(this.t("up.slow"));
    const got = links.parseCode(this.cfg.linkSecret, code);
    if (!got) return send(links.parseCode(this.cfg.linkSecret, code, 0) ? this.t("up.expired") : this.t("up.bad"));
    const allowed = this.allowedChats();
    if ((allowed.length && !allowed.includes(got.chatId)) || this.isRevoked(code)) return send(this.t("up.bad"));
    const miss = await this.missingJoins(uid);
    if (miss.length) {
      const rows = [];
      for (const c of miss) { const u = await this.joinUrl(c); if (u) rows.push([{ text: this.t("up.btn.join"), url: u }]); }
      rows.push([{ text: this.t("up.btn.retry"), url: links.botLink(this.username, code) }]);
      return send(this.t("up.join"), { reply_markup: { inline_keyboard: rows } });
    }
    const protect = !!this.settings.get("protect") || undefined;
    let sent = [];
    try {
      const res = await this.tg.call("copyMessages", { chat_id: uid, from_chat_id: got.chatId, message_ids: got.ids, protect_content: protect });
      sent = res.map((m) => m.message_id);
    } catch (e) {
      if (e instanceof TgError && (e.code === 404 || /method/i.test(e.desc))) {
        for (const mid of got.ids) {
          try { sent.push((await this.tg.call("copyMessage", { chat_id: uid, from_chat_id: got.chatId, message_id: mid, protect_content: protect })).message_id); }
          catch (e2) { this.log("copyMessage", got.chatId, mid, "→", uid, "failed:", e2.message); }
        }
      } else this.log("copyMessages", got.chatId, got.ids, "→", uid, "failed:", e.message);
    }
    if (!sent.length) return send(this.t("up.gone"));
    this.hit(got.chatId, got.ids, uid);
    const ad = Number(this.settings.get("auto_delete")) || 0;
    if (ad > 0) {
      const note = await send(this.t("up.autodel", { m: humanWait(ad, (k, o) => this.t(k, o)) }));
      sent.push(note.message_id);
      this.store.run("INSERT INTO deletes(due,chat_id,mids) VALUES(?,?,?)", Math.floor(Date.now() / 1000) + ad, uid, JSON.stringify(sent));
    }
    return sent;
  }
  hit(chatId, ids, uid) {
    const t = Math.floor(Date.now() / 1000), s = this.store;
    s.run("INSERT INTO files(chat_id,msg_id,created_at,hits,last_hit) VALUES(?,?,?,1,?) ON CONFLICT(chat_id,msg_id) DO UPDATE SET hits=hits+1, last_hit=excluded.last_hit", String(chatId), ids[0], t, t);
    s.run("INSERT INTO hit_days(day,n) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET n=n+1", today());
    s.run("INSERT OR IGNORE INTO link_users(user_id,first_at) VALUES(?,?)", uid, t);
  }
  /* due auto-deletes; → seconds until the next one (or null) */
  async runDeletes() {
    const t = Math.floor(Date.now() / 1000);
    const due = this.store.all("SELECT * FROM deletes WHERE due<=? ORDER BY due LIMIT 200", t);
    for (const d of due) {
      this.store.run("DELETE FROM deletes WHERE id=?", d.id);
      const mids = JSON.parse(d.mids);
      try { await this.tg.call("deleteMessages", { chat_id: d.chat_id, message_ids: mids }); }
      catch { for (const m of mids) { try { await this.tg.call("deleteMessage", { chat_id: d.chat_id, message_id: m }); } catch { /* already gone */ } } }
      try { await this.tg.call("sendMessage", { chat_id: d.chat_id, text: this.t("up.deleted"), reply_markup: this.menu() }); } catch { /* user left */ }
    }
    const next = this.store.get("SELECT MIN(due) AS d FROM deletes");
    return next && next.d ? Math.max(1, next.d - Math.floor(Date.now() / 1000)) : null;
  }
  statsText() {
    const s = this.store;
    const total = s.get("SELECT COALESCE(SUM(hits),0) AS n FROM files").n;
    const td = (s.get("SELECT n FROM hit_days WHERE day=?", today()) || { n: 0 }).n;
    const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const week = s.get("SELECT COALESCE(SUM(n),0) AS n FROM hit_days WHERE day>?", since).n;
    const lines = [
      "📥 لینک‌های فایل",
      "دریافت کل: " + fa(total),
      "امروز: " + fa(td) + " · ۷ روز اخیر: " + fa(week),
      "گیرندگان: " + fa(s.get("SELECT COUNT(*) AS n FROM link_users").n),
      "فایل‌ها: " + fa(s.get("SELECT COUNT(*) AS n FROM files").n),
      "در صف حذف خودکار: " + fa(s.get("SELECT COUNT(*) AS n FROM deletes").n),
      "لینک‌های باطل‌شده: " + fa(s.get("SELECT COUNT(*) AS n FROM revoked").n)
    ];
    const top = s.all("SELECT chat_id, msg_id, hits FROM files WHERE hits>0 ORDER BY hits DESC LIMIT 10");
    if (top.length) {
      lines.push("", "پردریافت‌ترین‌ها:");
      top.forEach((f) => lines.push(fa(f.hits) + " × " + (links.postUrl(f.chat_id, f.msg_id) || f.chat_id + "/" + f.msg_id)));
    }
    return lines.join("\n");
  }
  /* FORCE_JOIN works only when the bot is an admin of each channel: say so at startup instead of failing silently */
  async checkForce(botId, admins) {
    const bad = [];
    for (const ch of this.settings.get("force_join") || []) {
      try { const m = await this.tg.call("getChatMember", { chat_id: ch, user_id: botId }); if (m.status !== "administrator" && m.status !== "creator") bad.push(ch); }
      catch { bad.push(ch); }
    }
    if (!bad.length) return;
    const msg = "⚠️ عضویت اجباری برای این کانال‌ها کار نمی‌کند چون ربات ادمینشان نیست: " + bad.join("، ") + "\nتا ربات ادمین نشود، کاربران بدون عضویت هم فایل می‌گیرند.";
    this.log(msg);
    for (const a of admins) { try { await this.tg.call("sendMessage", { chat_id: a, text: msg }); } catch { /* admin never started the bot */ } }
  }
}

module.exports = { Uploader, TXT, humanWait };
