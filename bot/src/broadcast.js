/* Broadcast (phase 4B, migration 9): a persistent queue of messages to many users.

   - A broadcast (table broadcasts) is a text, or a photo / video / document / animation (an upload or a Telegram file_id)
     with a caption, or a copy of an admin's message (the Telegram admin's «📣 پیام همگانی»); optional inline URL buttons
     (rows of «title | https://…», buttons of one row joined with «||»); an audience filter (the users filters of phase 4A:
     tag, plan, activity, idle, credits, wallet — and the Telegram language); {name}, {username} and {id} in the text are
     filled per user.
   - Life: draft → (test send to every admin; required unless bc_require_test is off) → running now, or scheduled at a
     time (shown and typed as a Jalali date and time in PANEL_TZ, default Asia/Tehran) → running → done. Running can be
     paused, resumed and cancelled. The recipients are written to broadcast_targets when it starts (one row per user,
     pending → sent | failed | blocked), so a restart resumes exactly where it stopped: tick() (every few seconds) starts
     due schedules and keeps every running broadcast pumping.
   - Rate: one broadcast at a time, at most `broadcast_rate` messages a second (≤ 25, under Telegram's ~30/s), a few in
     flight; a 429 holds every send for its retry_after and retries the same user; 403 / chat gone marks the user
     `blocked` (inactive) and the target «blocked»; another error is retried up to `bc_retries` times, then «failed».
   - An uploaded file waits in DATA_DIR/broadcast/ until its first send gives a file_id; the rest reuse that file_id.
   Every admin action is written to the audit log. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { TgError, userGone } = require("./tg");
const { UserError } = require("./wallet");
const J = require("./jalali");
const { fa } = require("./billing");

const MEDIA = { photo: ["sendPhoto", "photo"], video: ["sendVideo", "video"], document: ["sendDocument", "document"], animation: ["sendAnimation", "animation"] };
const KINDS = ["text", "photo", "video", "document", "animation", "copy"];
const STATUS = ["draft", "scheduled", "running", "paused", "done", "cancelled"];
const TEXT_MAX = 4096, CAPTION_MAX = 1024, ROWS_MAX = 10, PER_ROW = 4, UPLOAD_MAX = 50 * 1048576;
const FILTER_KEYS = ["tag", "plan", "seen", "idle", "cmin", "cmax", "wmin", "wmax", "lang"];
const URL_RE = /^(https?:\/\/|tg:\/\/)[^\s<>"]{1,400}$/i;

function nowS() { return Math.floor(Date.now() / 1000); }
/* the Telegram id of the admin who made it (phase 4C, broadcasts.admin_id) */
function adminOf(who) { if (who && typeof who === "object" && who.adminId) return Number(who.adminId) || null; const m = /^(?:tg|web-tg):(\d{1,15})$/.exec(actor(who)); return m ? Number(m[1]) : null; }
function actor(who) { return who && who.actor ? String(who.actor).slice(0, 80) : String(who || "system").slice(0, 80); }
function jparse(v, d) { try { const x = JSON.parse(v); return x == null ? d : x; } catch { return d; } }
function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
/* the kind of an uploaded file by its type and name */
function kindOf(type, name) {
  const t = String(type || "").toLowerCase(), n = String(name || "").toLowerCase();
  if (t === "image/gif" || /\.gif$/.test(n)) return "animation";
  if (/^image\/(jpeg|png|webp)$/.test(t)) return "photo";
  if (/^video\/(mp4|quicktime|x-matroska|webm)$/.test(t) || /\.(mp4|mov|mkv|webm)$/.test(n)) return "video";
  return "document";
}
/* "title | https://…" per line, several buttons of one row joined with "||" → [[{text, url}]] */
function parseButtons(v) {
  if (Array.isArray(v)) return parseButtons(v.map((row) => (Array.isArray(row) ? row : [row]).map((b) => (b.text || "") + " | " + (b.url || "")).join(" || ")).join("\n"));
  const rows = [];
  for (const line of String(v == null ? "" : v).replace(/\r\n/g, "\n").split("\n")) {
    if (!line.trim()) continue;
    const row = [];
    for (const item of line.split("||")) {
      const i = item.lastIndexOf("|");
      const text = (i < 0 ? "" : item.slice(0, i)).replace(/\s+/g, " ").trim(), url = (i < 0 ? item : item.slice(i + 1)).trim();
      if (!text || !url) throw new UserError("هر دکمه: «متن دکمه | نشانی»؛ این خط درست نیست: " + line.trim().slice(0, 80));
      if (text.length > 64) throw new UserError("متن دکمه حداکثر ۶۴ نویسه: " + text.slice(0, 40));
      if (!URL_RE.test(url)) throw new UserError("نشانی دکمه باید با https://، http:// یا tg:// شروع شود: " + url.slice(0, 60));
      row.push({ text, url });
    }
    if (row.length > PER_ROW) throw new UserError("حداکثر " + PER_ROW + " دکمه در یک ردیف.");
    rows.push(row);
  }
  if (rows.length > ROWS_MAX) throw new UserError("حداکثر " + ROWS_MAX + " ردیف دکمه.");
  return rows;
}
function buttonsText(rows) { return (rows || []).map((r) => r.map((b) => b.text + " | " + b.url).join(" || ")).join("\n"); }
/* only the filter keys the users search knows, as strings */
function normFilter(f) {
  const o = {};
  for (const k of FILTER_KEYS) { const v = f && f[k] != null ? String(f[k]).trim() : ""; if (v) o[k] = v.slice(0, 64); }
  return o;
}

class Broadcasts {
  constructor(app) {
    this.app = app;
    this.pumping = null;   // the running pump (one at a time)
    this.next = 0;         // ms: when the next send may start (rate)
    this.hold = 0;         // ms: a 429 holds every send until then
    this.timer = null;
    this.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  }
  get s() { return this.app.store; }
  get st() { return this.app.settings; }
  get audit() { return this.app.settings.audit; }
  get dir() { return path.join(this.app.cfg.dataDir, "broadcast"); }
  rate() { return Math.max(1, Math.min(25, Number(this.st.get("broadcast_rate")) || 20)); }
  retries() { const n = Number(this.st.get("bc_retries")); return Number.isFinite(n) && n >= 0 ? Math.min(10, Math.floor(n)) : 2; }

  /* ---------- reading ---------- */
  row(id) { return this.s.get("SELECT * FROM broadcasts WHERE id=?", Number(id)); }
  need(id) { const b = this.row(id); if (!b) throw new UserError("چنین پیام همگانی‌ای نیست."); return b; }
  counts(id) {
    const o = { pending: 0, sent: 0, failed: 0, blocked: 0 };
    for (const r of this.s.all("SELECT status, COUNT(*) AS n FROM broadcast_targets WHERE broadcast_id=? GROUP BY status", Number(id))) o[r.status] = r.n;
    o.total = o.pending + o.sent + o.failed + o.blocked;
    o.done = o.total - o.pending;
    return o;
  }
  view(b) {
    if (!b) return null;
    const c = this.counts(b.id), rate = this.rate();
    return { id: b.id, title: b.title, kind: b.kind, text: b.text, html: !!b.html, fileId: b.file_id || null, fileName: b.file_name || null, hasFile: !!(b.file_id || b.file_path || b.from_mid),
      buttons: jparse(b.buttons, []), filter: jparse(b.filter, {}), status: b.status, scheduledAt: b.scheduled_at || null, scheduled: b.scheduled_at ? J.jdatetime(b.scheduled_at) : null,
      testedAt: b.tested_at || null, total: b.total || c.total, counts: c, progress: c.total ? c.done / c.total : 0, etaSec: b.status === "running" ? Math.ceil(c.pending / rate) : null,
      error: b.error || null, actor: b.actor, adminId: b.admin_id || null, createdAt: b.created_at, startedAt: b.started_at || null, finishedAt: b.finished_at || null };
  }
  list(limit = 30, offset = 0) { return this.s.all("SELECT * FROM broadcasts ORDER BY id DESC LIMIT ? OFFSET ?", limit, offset).map((b) => this.view(b)); }
  active() { return this.s.get("SELECT * FROM broadcasts WHERE status='running' ORDER BY COALESCE(started_at, created_at), id LIMIT 1") || null; }
  running() { return !!this.active(); }
  /* the users a filter reaches now: not banned, not blocked (they closed the bot), not rejected or waiting at approval */
  where(f) {
    const { where, args } = this.app.users.filter(normFilter(f));
    const base = "u.banned=0 AND u.blocked=0 AND COALESCE(u.approval,'') NOT IN ('rejected','pending')";
    return { where: where ? where + " AND " + base : " WHERE " + base, args };
  }
  audience(f) { const w = this.where(f); return this.s.get("SELECT COUNT(*) AS n FROM users u" + w.where, ...w.args).n; }

  /* ---------- writing ---------- */
  /* o: {title, kind (auto | text | photo | video | document | animation | copy), text, html, buttons, filter,
     fileId, file: {buffer, name, type}, fromChat, fromMid} → the new draft's view */
  create(o, who) {
    const text = String(o.text == null ? "" : o.text).replace(/\r\n/g, "\n").trim();
    const up = o.file && o.file.buffer && o.file.buffer.length ? o.file : null, fileId = String(o.fileId || "").trim();
    let kind = String(o.kind || "auto");
    if (o.fromChat != null && o.fromMid != null) kind = "copy";
    else if (up) kind = MEDIA[kind] ? kind : kindOf(up.type, up.name);
    else if (fileId) { if (!MEDIA[kind]) throw new UserError("نوع فایلی را که با file_id می‌فرستید انتخاب کنید (عکس، ویدیو، فایل یا گیف)."); }
    else kind = "text";
    if (!KINDS.includes(kind)) throw new UserError("نوع پیام درست نیست.");
    if (kind === "text" && !text) throw new UserError("متن پیام را بنویسید یا فایلی بگذارید.");
    if (text.length > (kind === "text" ? TEXT_MAX : CAPTION_MAX)) throw new UserError(kind === "text" ? "متن حداکثر " + TEXT_MAX + " نویسه." : "توضیح فایل حداکثر " + CAPTION_MAX + " نویسه.");
    if (fileId && !/^[\w-]{10,250}$/.test(fileId)) throw new UserError("شناسهٔ فایل تلگرام (file_id) درست نیست.");
    if (up && up.buffer.length > UPLOAD_MAX) throw new UserError("فایل حداکثر ۵۰ مگابایت؛ فایل بزرگ‌تر را یک بار برای ربات بفرستید و file_id آن را بگذارید.");
    const buttons = parseButtons(o.buttons), filter = normFilter(o.filter), t = nowS(), title = String(o.title || "").replace(/\s+/g, " ").trim().slice(0, 80) || text.split("\n")[0].slice(0, 60);
    const id = Number(this.s.run("INSERT INTO broadcasts(title,kind,text,html,file_id,file_name,file_type,from_chat,from_mid,buttons,filter,actor,admin_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      title, kind, text, o.html ? 1 : 0, fileId || null, up ? String(up.name || "").slice(0, 120) : null, up ? String(up.type || "").slice(0, 80) : null,
      kind === "copy" ? Number(o.fromChat) : null, kind === "copy" ? Number(o.fromMid) : null, JSON.stringify(buttons), JSON.stringify(filter), actor(who), adminOf(who), t, t).lastInsertRowid);
    if (up) {
      fs.mkdirSync(this.dir, { recursive: true });
      const fp = path.join(this.dir, id + "-" + String(up.name || "file").replace(/[^\w.-]+/g, "_").slice(-60));
      fs.writeFileSync(fp, up.buffer, { mode: 0o600 });
      this.s.run("UPDATE broadcasts SET file_path=? WHERE id=?", fp, id);
    }
    const v = this.view(this.row(id));
    this.audit.log(who, "broadcast.create", String(id), undefined, { kind, title, text: text.slice(0, 300), buttons, filter, file: up ? up.name : fileId ? "file_id" : undefined, audience: this.audience(filter) });
    return v;
  }
  set(id, status, extra, who, action, from) {
    const b = this.need(id);
    if (from && !from.includes(b.status)) throw new UserError("این کار در وضعیت فعلی پیام («" + b.status + "») ممکن نیست.");
    const cols = Object.assign({ status, updated_at: nowS() }, extra || {}), keys = Object.keys(cols);
    this.s.run("UPDATE broadcasts SET " + keys.map((k) => k + "=?").join(", ") + " WHERE id=? AND status=?", ...keys.map((k) => cols[k]), b.id, b.status);
    const after = this.row(b.id);
    if (after.status !== status) throw new UserError("وضعیت پیام هم‌زمان عوض شد؛ صفحه را تازه کنید.");
    this.audit.log(who, action, String(b.id), { status: b.status }, Object.assign({ status }, extra && extra.scheduled_at ? { scheduled: J.jdatetime(extra.scheduled_at) } : {}));
    return after;
  }
  needTest(b) { if (this.st.get("bc_require_test") !== false && !b.tested_at && b.kind !== "copy") throw new UserError("اول «ارسال آزمایشی به ادمین‌ها» را بزنید و پیام را ببینید."); }
  /* start now: the recipients are fixed now (the filter as the users are at this moment) */
  start(id, who) {
    const b = this.need(id);
    this.needTest(b);
    if (!["draft", "scheduled"].includes(b.status)) throw new UserError("فقط پیش‌نویس یا زمان‌بندی‌شده شروع می‌شود.");
    const r = this.begin(b, who, "broadcast.start");
    this.kick();
    return this.view(r);
  }
  begin(b, who, action) {
    return this.s.tx(() => {
      const w = this.where(jparse(b.filter, {}));
      this.s.run("INSERT OR IGNORE INTO broadcast_targets(broadcast_id,user_id) SELECT ?, u.id FROM users u" + w.where, b.id, ...w.args);
      const total = this.counts(b.id).total;
      return this.set(b.id, "running", { started_at: nowS(), total }, who, action, ["draft", "scheduled"]);
    });
  }
  /* at: unix seconds (the panel turns a Jalali date and time into it) */
  schedule(id, at, who) {
    const b = this.need(id), t = Math.floor(Number(at));
    this.needTest(b);
    if (!Number.isFinite(t) || t < nowS() - 60) throw new UserError("زمان ارسال باید در آینده باشد.");
    if (t > nowS() + 366 * 86400) throw new UserError("زمان ارسال حداکثر تا یک سال دیگر.");
    return this.view(this.set(b.id, "scheduled", { scheduled_at: t }, who, "broadcast.schedule", ["draft", "scheduled"]));
  }
  unschedule(id, who) { return this.view(this.set(id, "draft", { scheduled_at: null }, who, "broadcast.unschedule", ["scheduled"])); }
  pause(id, who) { return this.view(this.set(id, "paused", null, who, "broadcast.pause", ["running"])); }
  resume(id, who) { const r = this.set(id, "running", null, who, "broadcast.resume", ["paused"]); this.kick(); return this.view(r); }
  cancel(id, who) { const r = this.set(id, "cancelled", { finished_at: nowS() }, who, "broadcast.cancel", ["draft", "scheduled", "running", "paused"]); this.dropFile(r); return this.view(r); }
  remove(id, who) {
    const b = this.need(id);
    if (!["draft", "done", "cancelled"].includes(b.status)) throw new UserError("پیام در جریان را اول لغو کنید.");
    this.s.tx(() => { this.s.run("DELETE FROM broadcast_targets WHERE broadcast_id=?", b.id); this.s.run("DELETE FROM broadcasts WHERE id=?", b.id); });
    this.dropFile(b);
    this.audit.log(who, "broadcast.delete", String(b.id), { status: b.status, title: b.title }, null);
  }
  dropFile(b) { if (b && b.file_path) { try { fs.unlinkSync(b.file_path); } catch { /* gone */ } } }

  /* ---------- sending ---------- */
  /* the Telegram call for user u (a users row, or {id}) */
  payload(b, u) {
    const fill = (s) => String(s || "").replace(/\{(name|username|id)\}/g, (m, k) => { const v = k === "name" ? (u.first_name || u.username || "") : k === "username" ? (u.username ? "@" + u.username : "") : String(u.id); return b.html ? esc(v) : v; });
    const rows = jparse(b.buttons, []), extra = rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
    if (b.html) extra.parse_mode = "HTML";
    if (b.kind === "copy") return { method: "copyMessage", params: Object.assign({ chat_id: u.id, from_chat_id: b.from_chat, message_id: b.from_mid }, rows.length ? extra : {}) };
    if (b.kind === "text") return { method: "sendMessage", params: Object.assign({ chat_id: u.id, text: fill(b.text), disable_web_page_preview: true }, extra) };
    const [method, field] = MEDIA[b.kind], params = Object.assign({ chat_id: u.id }, extra);
    if (b.text) params.caption = fill(b.text).slice(0, CAPTION_MAX);
    if (b.file_id) return { method, params: Object.assign(params, { [field]: b.file_id }) };
    if (!b.file_path || !fs.existsSync(b.file_path)) throw Object.assign(new Error("فایل این پیام روی سرور نیست."), { fatal: true });
    return { method, params, files: { [field]: { path: b.file_path, name: b.file_name || path.basename(b.file_path), type: b.file_type || "application/octet-stream" } } };
  }
  async sendTo(b, u) {
    const p = this.payload(b, u), tg = this.app.tg;
    if (!p.files) return tg.call(p.method, p.params);
    const r = await tg.upload(p.method, p.params, p.files);
    const got = r && (r.photo ? r.photo[r.photo.length - 1] : r.video || r.animation || r.document);
    if (got && got.file_id) { this.s.run("UPDATE broadcasts SET file_id=? WHERE id=?", got.file_id, b.id); b.file_id = got.file_id; }
    return r;
  }
  /* a test send to every admin (nothing is counted) → {ok, fail, errors} */
  async test(id, who) {
    const b = this.need(id), admins = (this.app.cfg.admins || []).map(Number).filter(Number.isSafeInteger);
    if (!admins.length) throw new UserError("هنوز ادمینی برای ربات تعریف نشده (ربات › ادمین‌ها).");
    let ok = 0; const errors = [];
    for (const a of admins) {
      const u = this.s.user(a) || { id: a };
      try { await this.sendTo(b, u); ok++; } catch (e) { errors.push(a + ": " + String(e && e.message || e).slice(0, 200)); }
    }
    if (ok) this.s.run("UPDATE broadcasts SET tested_at=?, updated_at=? WHERE id=?", nowS(), nowS(), b.id);
    this.audit.log(who, "broadcast.test", String(b.id), undefined, { admins: admins.length, ok, errors: errors.length ? errors : undefined });
    return { ok, fail: errors.length, errors };
  }
  /* wait for this send's turn: `rate` a second for all broadcasts, and after any 429's retry_after */
  async slot() {
    const gap = 1000 / this.rate(), now = Date.now(), at = Math.max(now, this.next, this.hold);
    this.next = at + gap;
    if (at > now) await this.sleep(at - now);
    if (this.hold > Date.now()) await this.sleep(this.hold - Date.now());
  }
  /* one user: → "sent" | "blocked" | "failed" | "retry" | "stop" */
  async one(b, uid) {
    const cur = this.s.get("SELECT status FROM broadcasts WHERE id=?", b.id);
    if (!cur || cur.status !== "running") return "stop";
    await this.slot();
    const u = this.s.user(uid) || { id: uid }, t = nowS();
    try {
      await this.sendTo(b, u);
      this.s.run("UPDATE broadcast_targets SET status='sent', at=?, error=NULL WHERE broadcast_id=? AND user_id=?", t, b.id, uid);
      return "sent";
    } catch (e) {
      if (e && e.fatal) throw e;
      if (e instanceof TgError && e.code === 429) { this.hold = Math.max(this.hold, Date.now() + Math.max(1, e.retry || 5) * 1000); return "retry"; }
      if (userGone(e)) {
        this.s.tx(() => {
          this.s.run("UPDATE broadcast_targets SET status='blocked', at=?, error=? WHERE broadcast_id=? AND user_id=?", t, String(e.message).slice(0, 200), b.id, uid);
          this.s.run("UPDATE users SET blocked=1 WHERE id=?", uid);
        });
        return "blocked";
      }
      const tr = this.s.get("SELECT tries FROM broadcast_targets WHERE broadcast_id=? AND user_id=?", b.id, uid), tries = (tr ? tr.tries : 0) + 1, last = tries > this.retries();
      this.s.run("UPDATE broadcast_targets SET tries=?, error=?, at=?, status=? WHERE broadcast_id=? AND user_id=?", tries, String(e && e.message || e).slice(0, 200), t, last ? "failed" : "pending", b.id, uid);
      return last ? "failed" : "retry";
    }
  }
  /* send the pending targets of b until none is left (→ done) or it is paused / cancelled */
  async runOne(b) {
    const par = Math.max(1, Math.min(8, this.rate()));
    for (;;) {
      const cur = this.row(b.id);
      if (!cur || cur.status !== "running") return;
      Object.assign(b, cur);
      const ids = this.s.all("SELECT user_id FROM broadcast_targets WHERE broadcast_id=? AND status='pending' ORDER BY tries, user_id LIMIT 200", b.id).map((r) => r.user_id);
      if (!ids.length) return this.finish(b);
      /* an upload goes once, alone; every later send uses its file_id */
      if (!b.file_id && b.file_path && MEDIA[b.kind]) { if ((await this.one(b, ids.shift())) === "stop") return; }
      let i = 0, stop = false;
      const worker = async () => { while (!stop && i < ids.length) { const r = await this.one(b, ids[i++]); if (r === "stop") stop = true; } };
      await Promise.all(Array.from({ length: Math.min(par, ids.length || 1) }, worker));
      if (stop) return;
    }
  }
  async finish(b) {
    const r = this.s.run("UPDATE broadcasts SET status='done', finished_at=?, updated_at=? WHERE id=? AND status='running'", nowS(), nowS(), b.id);
    if (!r.changes) return;
    this.dropFile(b);
    const c = this.counts(b.id);
    this.app.log("broadcast", b.id, "done:", c.sent, "sent,", c.blocked, "blocked,", c.failed, "failed");
    const m = /^tg:(\d+)$/.exec(b.actor || "");
    if (m) { try { await this.app.send(Number(m[1]), "📣 پیام همگانی تمام شد (#" + fa(b.id) + "): " + fa(c.sent) + " رسید · " + fa(c.blocked) + " ربات را بسته بودند · " + fa(c.failed) + " خطا"); } catch { /* admin left */ } } // admin-only
  }
  async pump() {
    for (;;) {
      const b = this.active();
      if (!b) return;
      try { await this.runOne(b); }
      catch (e) {
        this.app.log("broadcast", b.id, "stopped:", e && e.message);
        this.s.run("UPDATE broadcasts SET status='paused', error=?, updated_at=? WHERE id=? AND status='running'", String(e && e.message || e).slice(0, 300), nowS(), b.id);
      }
    }
  }
  /* make sure a pump runs while something is running */
  kick() {
    if (this.pumping || !this.running()) return this.pumping;
    this.pumping = this.app.track(this.pump().finally(() => { this.pumping = null; }));
    return this.pumping;
  }
  /* due schedules start; a running broadcast (also after a restart) keeps going */
  tick() {
    for (const b of this.s.all("SELECT * FROM broadcasts WHERE status='scheduled' AND scheduled_at<=?", nowS())) {
      try { this.begin(b, { actor: "system:schedule" }, "broadcast.start"); } catch (e) { this.app.log("broadcast schedule", b.id, e && e.message); }
    }
    return this.kick();
  }
  startTimer(ms = 5000) {
    if (this.timer) return;
    this.timer = setInterval(() => { try { this.tick(); } catch (e) { this.app.log("broadcast tick:", e && e.message); } }, ms);
    if (this.timer.unref) this.timer.unref();
  }
  stopTimer() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
}

module.exports = { Broadcasts, parseButtons, buttonsText, normFilter, kindOf, KINDS, STATUS, FILTER_KEYS, UPLOAD_MAX };
