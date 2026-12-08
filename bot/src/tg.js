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
    /* opt.signal: the runner stops a long poll at once when the token changes */
    const onAbort = () => ctl.abort();
    if (opt.signal) { if (opt.signal.aborted) ctl.abort(); else opt.signal.addEventListener("abort", onAbort, { once: true }); }
    try {
      if (!this.token) throw new TgError(401, "no bot token yet");
      const res = await this.fetch(this.url(method), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
      return await this.parse(res);
    } finally { clearTimeout(t); if (opt.signal) opt.signal.removeEventListener("abort", onAbort); }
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
  /* a file a user sent → {path, size, local}: with the local Bot API (--local) getFile gives an absolute path on the
     shared volume and it is read in place (no copy, any size up to 2000 MB); otherwise it is streamed to `dest`.
     413 = bigger than maxBytes or than what this Bot API serves (20 MB on api.telegram.org). */
  async downloadTo(fileId, dest, maxBytes) {
    let f;
    try { f = await this.call("getFile", { file_id: fileId }, { timeout: 30 * 60 * 1000 }); }
    catch (e) { if (e instanceof TgError && /too big/i.test(e.desc)) throw new TgError(413, "file is too big"); throw e; }
    if (maxBytes && f.file_size && f.file_size > maxBytes) throw new TgError(413, "file too large");
    const p = String(f.file_path || "");
    if (p.startsWith("/")) {
      try { fs.accessSync(p, fs.constants.R_OK); return { path: p, size: fs.statSync(p).size, local: true }; }
      catch (e) { const err = new TgError(500, "local Bot API file not readable: " + p + " (" + (e.code || e.message) + ")"); err.localPath = true; throw err; }
    }
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 2 * 3600 * 1000);
    try {
      const res = await this.fetch(this.base + "/file/bot" + this.token + "/" + p, { signal: ctl.signal });
      if (!res.ok || !res.body) throw new TgError(res.status, "download failed");
      const ws = fs.createWriteStream(dest);
      let n = 0;
      try {
        for await (const chunk of res.body) {
          n += chunk.length;
          if (maxBytes && n > maxBytes) throw new TgError(413, "file too large");
          if (!ws.write(chunk)) await new Promise((r) => ws.once("drain", r));
        }
      } finally { await new Promise((r) => ws.end(r)); }
      return { path: dest, size: n, local: false };
    } finally { clearTimeout(t); }
  }
}

/* errors that are about the user, not the bot: blocked, deactivated, chat gone */
function userGone(e) { return e instanceof TgError && (e.code === 403 || (e.code === 400 && /chat not found|user is deactivated/i.test(e.desc))); }
function notModified(e) { return e instanceof TgError && e.code === 400 && /message is not modified/i.test(e.desc); }

module.exports = { Tg, TgError, userGone, notModified };
