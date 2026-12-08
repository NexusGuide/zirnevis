/* Telegram Bot API over fetch: JSON calls, multipart uploads (a file on disk is streamed with fs.openAsBlob, so a 2000 MB
   video never sits in memory), getFile downloads. BOT_API may be the self-hosted telegram-bot-api (server/telegram-bot-api):
   in its --local mode getFile returns an absolute path on that server, read here when the volume is shared. */
"use strict";
const fs = require("node:fs");

class TgError extends Error {
  constructor(code, desc, retry) { super(code + ": " + desc); this.code = code; this.desc = String(desc || ""); this.retry = retry || 0; }
}

class Tg {
  constructor({ token, base = "https://api.telegram.org", fetch: f }) {
    this.token = token;
    this.base = String(base).replace(/\/+$/, "");
    this.fetch = f || globalThis.fetch;
  }
  url(method) { return this.base + "/bot" + this.token + "/" + method; }
  async parse(res) {
    let j = null;
    try { j = await res.json(); } catch { throw new TgError(res.status, "not JSON (HTTP " + res.status + ")"); }
    if (!j || !j.ok) throw new TgError((j && j.error_code) || res.status, (j && j.description) || "error", (j && j.parameters && j.parameters.retry_after) || 0);
    return j.result;
  }
  /* call(method, params, {timeout ms}) */
  async call(method, params = {}, opt = {}) {
    const body = {};
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) body[k] = v;
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), opt.timeout || 60000);
    try {
      const res = await this.fetch(this.url(method), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
      return await this.parse(res);
    } finally { clearTimeout(t); }
  }
  /* files: { field: { path | buffer, name, type } } — the other params as in call() */
  async upload(method, params, files, opt = {}) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null) fd.append(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    for (const [k, f] of Object.entries(files || {})) {
      if (!f) continue;
      const blob = f.path ? await fs.openAsBlob(f.path, { type: f.type || "application/octet-stream" }) : new Blob([f.buffer], { type: f.type || "application/octet-stream" });
      fd.append(k, blob, f.name || "file");
    }
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), opt.timeout || 2 * 3600 * 1000);
    try {
      const res = await this.fetch(this.url(method), { method: "POST", body: fd, signal: ctl.signal });
      return await this.parse(res);
    } finally { clearTimeout(t); }
  }
  /* → Buffer of a file a user sent (at most maxBytes) */
  async download(fileId, maxBytes) {
    const f = await this.call("getFile", { file_id: fileId });
    if (maxBytes && f.file_size && f.file_size > maxBytes) throw new TgError(413, "file too large");
    const p = String(f.file_path || "");
    if (p.startsWith("/") && fs.existsSync(p)) return fs.readFileSync(p);
    const res = await this.fetch(this.base + "/file/bot" + this.token + "/" + p);
    if (!res.ok) throw new TgError(res.status, "download failed");
    const buf = Buffer.from(await res.arrayBuffer());
    if (maxBytes && buf.length > maxBytes) throw new TgError(413, "file too large");
    return buf;
  }
}

/* errors that are about the user, not the bot: blocked, deactivated, chat gone */
function userGone(e) { return e instanceof TgError && (e.code === 403 || (e.code === 400 && /chat not found|user is deactivated/i.test(e.desc))); }
function notModified(e) { return e instanceof TgError && e.code === 400 && /message is not modified/i.test(e.desc); }

module.exports = { Tg, TgError, userGone, notModified };
