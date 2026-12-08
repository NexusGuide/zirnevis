#!/usr/bin/env node
/* Entry point: node bot/src/main.js (the Docker image runs it). Long polling by default; WEBHOOK=1 with PUBLIC_URL (or DOMAIN)
   sets a webhook at <PUBLIC_URL>/tg/<WEBHOOK_SECRET> instead. The HTTP API (docs/bot-api.md) listens on PORT either way. */
"use strict";
const { loadConfig } = require("./config");
const { App } = require("./app");
const { Api } = require("./api");
const { TgError } = require("./tg");

function log(...a) { console.log(new Date().toISOString().replace("T", " ").slice(0, 19), ...a); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const cfg = loadConfig();
  if (!cfg.token) { console.error("BOT_TOKEN را در .env بنویسید."); process.exit(2); }
  if (!cfg.linkSecret || cfg.linkSecret.length < 16) { console.error("LINK_SECRET دست‌کم ۱۶ نویسه باشد (همان کلیدی که برنامه ساخته، تا لینک‌های قبلی کار کنند)."); process.exit(2); }
  if (!cfg.admins.length) log("هشدار: ADMIN_IDS خالی است؛ هیچ‌کس به /panel دسترسی ندارد.");
  const app = new App({ cfg, log });
  for (;;) {
    try { await app.init(); break; }
    catch (e) {
      if (e instanceof TgError && e.code === 401) { console.error("BOT_TOKEN پذیرفته نشد (401). اگر ربات را به سرور Bot API شخصی منتقل کرده‌اید، BOT_API باید همان سرور باشد."); process.exit(2); }
      log("getMe:", e.message); await sleep(5000);
    }
  }
  try { await app.setCommands(); } catch (e) { log("setMyCommands:", e.message); }
  try { await app.uploader.checkForce(app.me.id, cfg.admins); } catch (e) { log("force-join check:", e.message); }
  const api = new Api(app);
  const addr = await api.listen(cfg.port, cfg.host);
  log(`@${app.username} ready · API :${addr.port} · ${cfg.webhook ? "webhook" : "long polling"} · Bot API ${cfg.botApi}${cfg.localApi ? " (local, " + cfg.maxUploadMb + " MB)" : ""} · admins ${cfg.admins.length} · channels ${cfg.storageChannels.join(",") || "-"}`);

  let stop = false;
  const shutdown = async (sig) => {
    if (stop) return; stop = true; log(sig, "→ stopping");
    await api.close().catch(() => {});
    app.store.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  /* auto-deletes and stale uploads, independent of the update loop */
  (async () => {
    while (!stop) {
      let next = 30;
      try { const n = await app.uploader.runDeletes(); if (n) next = Math.min(30, n); } catch (e) { log("auto-delete:", e.message); }
      await sleep(next * 1000);
    }
  })();
  setInterval(() => { try { const n = api.sweep(); if (n) log("expired uploads:", n); } catch (e) { log("sweep:", e.message); } try { const n = app.media.sweep(); if (n) log("old temp folders:", n); } catch (e) { log("tmp sweep:", e.message); } }, 3600 * 1000).unref();

  const allowed = ["message", "callback_query", "pre_checkout_query"];
  if (cfg.webhook) {
    if (!cfg.publicUrl) { console.error("WEBHOOK=1 به PUBLIC_URL یا DOMAIN نیاز دارد."); process.exit(2); }
    await app.tg.call("setWebhook", { url: cfg.publicUrl + api.webhookPath, secret_token: cfg.webhookSecret || undefined, allowed_updates: allowed, max_connections: 40 });
    log("webhook:", cfg.publicUrl + "/tg/…");
    return;
  }
  try { await app.tg.call("deleteWebhook", {}); } catch (e) { log("deleteWebhook:", e.message); }
  let offset = app.store.kvGet("offset", 0);
  if (offset) log("ادامه از update", offset);
  while (!stop) {
    let ups;
    try { ups = await app.tg.call("getUpdates", { offset, timeout: 50, allowed_updates: allowed }, { timeout: 70000 }); }
    catch (e) {
      if (e instanceof TgError && e.code === 409) { log("409: webhook فعال است یا برنامهٔ دیگری getUpdates می‌گیرد؛ deleteWebhook…"); try { await app.tg.call("deleteWebhook", {}); } catch { /* retry later */ } }
      else log("getUpdates:", e.message);
      await sleep(Math.max(3, (e && e.retry) || 0) * 1000);
      continue;
    }
    for (const u of ups) { offset = Math.max(offset, u.update_id + 1); app.handleUpdate(u); }
    if (ups.length) app.store.kvSet("offset", offset);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
