/* The Telegram side of the bot, started and stopped by the web panel. The HTTP server (API + panel) runs from the first
   second; the bot itself waits until a token is set, checks it with getMe, then long-polls (or sets the webhook). A new
   token or Bot API address from the panel → restart(): the current long poll is aborted and the loop starts over with
   the new values. State for the panel: no_token | starting | running | bad_token | error. */
"use strict";
const { TgError } = require("./tg");

const ALLOWED = ["message", "callback_query", "pre_checkout_query"];
const sleep = (ms, signal) => new Promise((r) => { const t = setTimeout(r, ms); if (signal) signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });

class Runner {
  constructor(app, opt = {}) {
    this.app = app; this.cfg = app.cfg; this.log = app.log;
    this.state = "no_token"; this.error = ""; this.since = Date.now();
    this.stopped = false; this.ctl = new AbortController();
    this.webhookPath = opt.webhookPath || "/tg/webhook";
    this.pollTimeout = opt.pollTimeout == null ? 50 : opt.pollTimeout;
    this.retryMs = opt.retryMs || 5000;
    this.loopDone = null;
  }
  set(state, error) { if (state !== this.state) this.since = Date.now(); this.state = state; this.error = error || ""; }
  status() { return { state: this.state, error: this.error, since: this.since, username: this.app.username, id: this.app.me ? this.app.me.id : null, mode: this.cfg.webhook ? "webhook" : "polling" }; }
  start() { this.loopDone = this.loop(); return this; }
  /* the panel changed the token (or something the loop reads at start): drop the current round and begin again */
  restart() { const old = this.ctl; this.ctl = new AbortController(); old.abort(); }
  async stop() { this.stopped = true; this.restart(); try { await this.loopDone; } catch { /* stopping */ } }
  async loop() {
    while (!this.stopped) {
      const signal = this.ctl.signal;
      try { await this.round(signal); }
      catch (e) { if (!signal.aborted) { this.set("error", e.message); this.log("bot:", e.message); await sleep(this.retryMs, signal); } }
    }
  }
  /* one life of the bot with one token */
  async round(signal) {
    const app = this.app, cfg = this.cfg;
    if (!cfg.token) { this.set("no_token"); app.me = null; await new Promise((r) => signal.addEventListener("abort", r, { once: true })); return; }
    app.tg.token = cfg.token; app.tg.base = cfg.botApi;
    this.set("starting");
    try { await app.init(); }
    catch (e) {
      if (e instanceof TgError && e.code === 401) {
        app.me = null;
        this.set("bad_token", cfg.localApi ? "توکن پذیرفته نشد (401). اگر ربات را به سرور Bot API شخصی منتقل کرده‌اید، BOT_API باید همان سرور باشد." : "توکن پذیرفته نشد (401).");
        this.log("BOT_TOKEN rejected (401)");
        await new Promise((r) => signal.addEventListener("abort", r, { once: true }));
        return;
      }
      throw e;
    }
    try { await app.setCommands(); } catch (e) { this.log("setMyCommands:", e.message); }
    try { await app.uploader.checkForce(app.me.id, cfg.admins); } catch (e) { this.log("force-join check:", e.message); }
    this.log("@" + app.username + " ready · " + (cfg.webhook ? "webhook" : "long polling") + " · admins " + cfg.admins.length);
    if (cfg.webhook) {
      if (!cfg.publicUrl) throw new Error("WEBHOOK=1 به PUBLIC_URL یا DOMAIN نیاز دارد.");
      await app.tg.call("setWebhook", { url: cfg.publicUrl + this.webhookPath, secret_token: cfg.webhookSecret || undefined, allowed_updates: ALLOWED, max_connections: 40 });
      this.set("running");
      await new Promise((r) => signal.addEventListener("abort", r, { once: true }));
      return;
    }
    try { await app.tg.call("deleteWebhook", {}); } catch (e) { this.log("deleteWebhook:", e.message); }
    /* the offset belongs to one bot: a new token starts from its own (the key without an id is the pre-panel one) */
    const key = "offset:" + app.me.id;
    let offset = app.store.kvGet(key, undefined);
    if (offset === undefined) { offset = app.store.kvGet("offset", 0); app.store.kvSet("offset", 0); }
    this.set("running");
    while (!signal.aborted && !this.stopped) {
      let ups;
      try { ups = await app.tg.call("getUpdates", { offset, timeout: this.pollTimeout, allowed_updates: ALLOWED }, { timeout: (this.pollTimeout + 20) * 1000, signal }); }
      catch (e) {
        if (signal.aborted) return;
        if (e instanceof TgError && e.code === 401) { this.set("bad_token", "توکن دیگر پذیرفته نمی‌شود (401)."); await new Promise((r) => signal.addEventListener("abort", r, { once: true })); return; }
        if (e instanceof TgError && e.code === 409) { this.log("409: webhook فعال است یا برنامهٔ دیگری getUpdates می‌گیرد؛ deleteWebhook…"); try { await app.tg.call("deleteWebhook", {}); } catch { /* retry later */ } }
        else this.log("getUpdates:", e.message);
        await sleep(Math.max(3, (e && e.retry) || 0) * 1000, signal);
        continue;
      }
      for (const u of ups) { offset = Math.max(offset, u.update_id + 1); app.handleUpdate(u); }
      if (ups.length) app.store.kvSet(key, offset);
    }
  }
}

module.exports = { Runner, ALLOWED };
