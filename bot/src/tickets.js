/* Support tickets (phase 4A, migration 8). A user opens a ticket from the bot (the menu's «🎫 پشتیبانی» button or
   /support; payment support /paysupport writes to a ticket of topic «payment»); each message — text, or a photo,
   document, video, voice or audio kept by its Telegram file_id — is a support_messages row of that ticket. A user has at
   most one ticket that is not closed: a new message goes to it (and opens it again when it was answered).

   Statuses: open (waiting for an admin) → answered (an admin replied) → closed (by an admin or the user). Admins reply
   from the panel (/admin/tickets/<id>) or from the bot (the «💬 پاسخ» button under each ticket message, or 🛠 مدیریت ›
   🎫 تیکت‌ها); the reply reaches the user with buttons to write again or close it. Every admin action is audited. */
"use strict";
const TX = require("./texts");
const { UserError } = require("./wallet");

const STATUS = ["open", "answered", "closed"];
const FILE_KINDS = ["photo", "document", "video", "voice", "audio", "animation"];
const SEND = { photo: "sendPhoto", document: "sendDocument", video: "sendVideo", voice: "sendVoice", audio: "sendAudio", animation: "sendAnimation" };

const T = {
  "sup.ask": "🎫 پشتیبانی\n\nسؤال یا مشکلتان را همین‌جا بنویسید؛ عکس یا فایل هم می‌شود فرستاد. پاسخ همین‌جا می‌آید.",
  "sup.openView": "🎫 تیکت #{id} ({status})\n{subject}\n\nپیام تازه‌ای بنویسید تا به همین تیکت اضافه شود، یا اگر مشکل حل شده آن را ببندید.",
  "sup.created": "✅ تیکت #{id} ثبت شد. پاسخ پشتیبانی همین‌جا می‌آید.",
  "sup.added": "✅ پیامتان به تیکت #{id} اضافه شد.",
  "sup.reply": "💬 پاسخ پشتیبانی (تیکت #{id}):\n\n{text}",
  "sup.closed": "✔️ تیکت #{id} بسته شد. هر وقت لازم بود دوباره از «پشتیبانی» پیام دهید.",
  "sup.empty": "پیامی نرسید؛ متن بنویسید یا عکس یا فایل بفرستید.",
  "sup.st.open": "در انتظار پاسخ",
  "sup.st.answered": "پاسخ داده شد",
  "sup.st.closed": "بسته",
  "sup.btn.menu": "🎫 پشتیبانی",
  "sup.btn.write": "✍️ نوشتن پیام",
  "sup.btn.close": "✔️ بستن تیکت"
};
TX.register("support", "تیکت پشتیبانی", "", T, {
  "sup.ask": "درخواست پیام (تیکت تازه)", "sup.openView": "تیکت باز ({id} {status} {subject})", "sup.created": "تیکت ثبت شد ({id})", "sup.added": "پیام به تیکت اضافه شد ({id})",
  "sup.reply": "پاسخ مدیر به کاربر ({id} {text})", "sup.closed": "تیکت بسته شد ({id})", "sup.empty": "پیام خالی", "sup.st.open": "وضعیت: باز", "sup.st.answered": "وضعیت: پاسخ داده شد",
  "sup.st.closed": "وضعیت: بسته", "sup.btn.menu": "دکمهٔ پشتیبانی در منو", "sup.btn.write": "نوشتن پیام", "sup.btn.close": "بستن تیکت"
});
const ST_FA = { open: "باز", answered: "پاسخ داده شد", closed: "بسته" }; // admin-only (panel and admin menu)

function nowS() { return Math.floor(Date.now() / 1000); }
function actor(who) { return who && who.actor ? String(who.actor).slice(0, 80) : String(who || "system").slice(0, 80); }
/* the file of a Telegram message → {file_id, kind} | null */
function fileOf(m) {
  if (!m) return null;
  if (m.photo && m.photo.length) return { file_id: m.photo[m.photo.length - 1].file_id, kind: "photo" };
  for (const k of ["document", "video", "voice", "audio", "animation"]) if (m[k] && m[k].file_id) return { file_id: m[k].file_id, kind: k };
  return null;
}

class Tickets {
  constructor(app) { this.app = app; }
  get s() { return this.app.store; }
  get audit() { return this.app.settings.audit; }
  t(k, v) { return this.app.t(k, v); }

  get(id) { return this.s.get("SELECT * FROM tickets WHERE id=?", Number(id)); }
  openOf(uid) { return this.s.get("SELECT * FROM tickets WHERE user_id=? AND status!='closed' ORDER BY id DESC LIMIT 1", Number(uid)); }
  messages(id, limit = 200) { return this.s.all("SELECT * FROM support_messages WHERE ticket_id=? ORDER BY id DESC LIMIT ?", Number(id), limit).reverse(); }
  counts() { const o = { open: 0, answered: 0, closed: 0 }; for (const r of this.s.all("SELECT status, COUNT(*) AS n FROM tickets GROUP BY status")) o[r.status] = r.n; return o; }
  /* f: {status, user, q} → {rows, total} (newest activity first) */
  list(f = {}, limit = 25, offset = 0) {
    const w = [], a = [];
    if (STATUS.includes(f.status)) { w.push("t.status=?"); a.push(f.status); }
    if (f.user) { w.push("t.user_id=?"); a.push(Number(f.user)); }
    if (f.q) { w.push("(t.subject LIKE ? OR CAST(t.id AS TEXT)=? OR EXISTS (SELECT 1 FROM support_messages m WHERE m.ticket_id=t.id AND m.text LIKE ?))"); a.push("%" + f.q + "%", String(f.q).replace(/^#/, ""), "%" + f.q + "%"); }
    const W = w.length ? " WHERE " + w.join(" AND ") : "";
    return {
      total: this.s.get("SELECT COUNT(*) AS n FROM tickets t" + W, ...a).n,
      rows: this.s.all("SELECT t.*, u.username, u.first_name, (SELECT COUNT(*) FROM support_messages m WHERE m.ticket_id=t.id) AS n FROM tickets t LEFT JOIN users u ON u.id=t.user_id" + W +
        " ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'answered' THEN 1 ELSE 2 END, t.updated_at DESC LIMIT ? OFFSET ?", ...a, limit, offset)
    };
  }

  /* ---------- the user side ---------- */
  /* a message from the user (m: the Telegram message, or {text, file}) → {ticket, created, msgId}; topic for a new ticket */
  add(uid, m, topic = "general") {
    const text = String((m && (m.text || m.caption)) || "").trim().slice(0, 4000), file = (m && m.file) || fileOf(m);
    if (!text && !file) throw new UserError(this.t("sup.empty"));
    const t = nowS();
    return this.s.tx(() => {
      let tk = this.openOf(uid), created = false;
      if (!tk) {
        const subject = (text || "[" + file.kind + "]").replace(/\s+/g, " ").slice(0, 80);
        tk = this.get(this.s.run("INSERT INTO tickets(user_id,subject,topic,status,created_at,updated_at) VALUES(?,?,?,'open',?,?)", uid, subject, topic, t, t).lastInsertRowid);
        created = true;
      } else this.s.run("UPDATE tickets SET status='open', updated_at=? WHERE id=?", t, tk.id);
      const msgId = Number(this.s.run("INSERT INTO support_messages(user_id,direction,topic,text,tg_message_id,created_at,ticket_id,file_id,file_kind) VALUES(?,?,?,?,?,?,?,?,?)",
        uid, "in", tk.topic || topic, text, m && m.message_id != null ? m.message_id : null, t, tk.id, file ? file.file_id : null, file ? file.kind : null).lastInsertRowid);
      return { ticket: this.get(tk.id), created, msgId };
    });
  }
  userKb(id) { return { inline_keyboard: [[{ text: this.t("sup.btn.write"), callback_data: "t:w" }, { text: this.t("sup.btn.close"), callback_data: "t:c:" + id }], [{ text: this.t("btn.menu"), callback_data: "u:menu" }]] }; }
  /* the support screen: the open ticket or the question */
  screen(uid) {
    const tk = this.openOf(uid);
    if (!tk) return { ask: true, text: this.t("sup.ask"), kb: { inline_keyboard: [[{ text: this.t("btn.cancel"), callback_data: "u:menu" }]] } };
    return { ask: false, ticket: tk, text: this.t("sup.openView", { id: tk.id, status: this.t("sup.st." + tk.status), subject: tk.subject }), kb: this.userKb(tk.id) };
  }
  /* a message the user sent in the «support» state (or /support <text>) → stored, admins told, the user answered */
  async fromUser(m, topic = "general", extraAdmin) {
    const uid = m.from.id;
    let r;
    try { r = this.add(uid, m, topic); } catch (e) { if (!e.user) throw e; return this.app.send(uid, e.message); }
    await this.notifyAdmins(r, m.from, extraAdmin);
    return this.app.send(uid, this.t(r.created ? "sup.created" : "sup.added", { id: r.ticket.id }), { reply_markup: this.userKb(r.ticket.id) });
  }
  async closeByUser(uid, id) {
    const tk = this.get(id);
    if (!tk || tk.user_id !== uid) return null;
    if (tk.status !== "closed") {
      this.s.run("UPDATE tickets SET status='closed', closed_at=?, closed_by=?, updated_at=? WHERE id=?", nowS(), "user:" + uid, nowS(), tk.id);
      for (const a of this.app.cfg.admins) { try { await this.app.send(a, "✔️ کاربر تیکت #" + tk.id + " را بست.", { noMenu: true }); } catch { /* ok */ } }
    }
    return this.get(tk.id);
  }

  /* ---------- the admins ---------- */
  async notifyAdmins(r, from, extra) {
    if (this.app.settings.get("ticket_notify_admins") === false) return;
    const tk = r.ticket, msg = this.s.get("SELECT * FROM support_messages WHERE id=?", r.msgId);
    const who = (from && from.username ? "@" + from.username + " " : "") + tk.user_id;
    const head = "🎫 تیکت #" + tk.id + (r.created ? " (تازه)" : "") + " از " + who + (tk.topic === "payment" ? " · پرداخت" : "") + ":\n" + (msg.text || "") + (extra ? "\n\n" + extra : ""); // admin-only
    const kb = { inline_keyboard: [[{ text: "💬 پاسخ", callback_data: "a:tr:" + tk.id }, { text: "✔️ بستن", callback_data: "a:tc:" + tk.id }, { text: "👤 کاربر", callback_data: "a:ui:" + tk.user_id }]] }; // admin-only
    for (const a of this.app.cfg.admins.filter((x) => this.app.can(x, "tickets.reply"))) {
      try {
        if (msg.file_id && SEND[msg.file_kind]) await this.app.tg.call(SEND[msg.file_kind], { chat_id: a, [msg.file_kind]: msg.file_id, caption: head.slice(0, 1024), reply_markup: kb });
        else await this.app.send(a, head.slice(0, 4000), { reply_markup: kb });
      } catch { /* the admin never started the bot */ }
    }
  }
  /* an admin's reply: o {text, fileId, kind} (kind: photo | document | …) or {file: {buffer, name, type}}; who: audit actor,
     adminId: the admin's Telegram id when replying from the bot → the stored message */
  async reply(id, o, who, adminId) {
    const tk = this.get(id);
    if (!tk) throw new UserError("چنین تیکتی نیست.");
    const text = String(o.text == null ? "" : o.text).replace(/\r\n/g, "\n").trim();
    let fileId = String(o.fileId || "").trim() || null, kind = FILE_KINDS.includes(o.kind) ? o.kind : null;
    const up = o.file && o.file.buffer && o.file.buffer.length ? o.file : null;
    if (up) kind = /^image\/(jpeg|png|webp)$/.test(up.type || "") ? "photo" : "document";
    else if (fileId && !kind) kind = "document";
    if (!text && !fileId && !up) throw new UserError("متن پاسخ را بنویسید یا فایلی بگذارید.");
    if (text.length > (fileId || up ? 1000 : 3800)) throw new UserError("پاسخ بلند است.");
    if (fileId && !/^[\w-]{10,200}$/.test(fileId)) throw new UserError("شناسهٔ فایل تلگرام (file_id) درست نیست.");
    const body = this.t("sup.reply", { id: tk.id, text }), kb = this.userKb(tk.id);
    let r;
    if (up) {
      r = await this.app.tg.upload(SEND[kind], { chat_id: tk.user_id, caption: body.slice(0, 1024), reply_markup: JSON.stringify(kb) }, { [kind]: { buffer: up.buffer, name: up.name || "file", type: up.type } });
      const got = r && (r.photo ? r.photo[r.photo.length - 1] : r.document);
      if (got && got.file_id) fileId = got.file_id;
    } else if (fileId) r = await this.app.tg.call(SEND[kind], { chat_id: tk.user_id, [kind]: fileId, caption: body.slice(0, 1024), reply_markup: kb });
    else r = await this.app.send(tk.user_id, body, { reply_markup: kb });
    const t = nowS();
    const mid = Number(this.s.run("INSERT INTO support_messages(user_id,direction,admin_id,topic,text,tg_message_id,created_at,ticket_id,file_id,file_kind) VALUES(?,?,?,?,?,?,?,?,?,?)",
      tk.user_id, "out", adminId == null ? null : adminId, tk.topic, text, r && r.message_id != null ? r.message_id : null, t, tk.id, fileId, fileId ? kind : null).lastInsertRowid);
    this.s.run("UPDATE tickets SET status='answered', updated_at=?, closed_at=NULL, closed_by=NULL WHERE id=?", t, tk.id);
    this.s.run("UPDATE support_messages SET read_at=? WHERE ticket_id=? AND direction='in' AND read_at IS NULL", t, tk.id);
    this.audit.log(who, "ticket.reply", String(tk.id), { status: tk.status }, { status: "answered", user: tk.user_id, text: text.slice(0, 300), file: fileId ? kind : undefined });
    return this.s.get("SELECT * FROM support_messages WHERE id=?", mid);
  }
  /* an admin sets the status; closing tells the user */
  async setStatus(id, status, who) {
    const tk = this.get(id);
    if (!tk) throw new UserError("چنین تیکتی نیست.");
    if (!STATUS.includes(status)) throw new UserError("وضعیت یکی از open، answered، closed.");
    if (tk.status === status) return tk;
    const t = nowS();
    if (status === "closed") this.s.run("UPDATE tickets SET status='closed', closed_at=?, closed_by=?, updated_at=? WHERE id=?", t, actor(who), t, tk.id);
    else this.s.run("UPDATE tickets SET status=?, closed_at=NULL, closed_by=NULL, updated_at=? WHERE id=?", status, t, tk.id);
    this.audit.log(who, "ticket.status", String(tk.id), { status: tk.status }, { status });
    if (status === "closed") { try { await this.app.send(tk.user_id, this.t("sup.closed", { id: tk.id })); } catch { /* the user left */ } }
    return this.get(tk.id);
  }
}

module.exports = { Tickets, fileOf, STATUS, ST_FA, FILE_KINDS };
