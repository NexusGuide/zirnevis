#!/usr/bin/env node
/* Entry point: node bot/src/main.js (the Docker image runs it). The HTTP server (app API, Telegram webhook and the web
   panel at /admin) starts at once; the bot itself starts when a token is set (in the panel, or BOT_TOKEN in .env for
   installs made before the panel) and restarts when the panel changes it. */
"use strict";
const path = require("node:path");
const { loadConfig } = require("./config");
const { Store } = require("./db");
const { applyRuntime } = require("./runtime");
const { App } = require("./app");
const { Api } = require("./api");
const { Runner } = require("./runner");

function log(...a) { console.log(new Date().toISOString().replace("T", " ").slice(0, 19), ...a); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const cfg = loadConfig();
  const store = new Store(path.join(cfg.dataDir, "bot.db"));
  applyRuntime(cfg, store);
  const app = new App({ cfg, store, log });
  const api = new Api(app);
  const runner = new Runner(app, { webhookPath: api.webhookPath });
  api.runner = runner;
  const addr = await api.listen(cfg.port, cfg.host);
  log(`HTTP :${addr.port} · panel ${cfg.publicUrl ? cfg.publicUrl + "/admin" : "/admin"} · Bot API ${cfg.botApi}${cfg.localApi ? " (local, " + cfg.maxUploadMb + " MB)" : ""}`);
  if (!cfg.token) log("توکن ربات هنوز تنظیم نشده؛ از پنل وب (/admin) واردش کنید.");
  if (!api.panel.hasUsers()) log("هنوز مدیری برای پنل وب ساخته نشده؛ لینک راه‌اندازی: zbot admin-link");
  runner.start();

  let stop = false;
  const shutdown = async (sig) => {
    if (stop) return; stop = true; log(sig, "→ stopping");
    await Promise.race([runner.stop(), sleep(3000)]);
    await api.close().catch(() => {});
    store.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  /* auto-deletes and stale uploads, independent of the update loop (nothing to do while the bot has no token) */
  (async () => {
    while (!stop) {
      let next = 30;
      if (app.me) { try { const n = await app.uploader.runDeletes(); if (n) next = Math.min(30, n); } catch (e) { log("auto-delete:", e.message); } }
      await sleep(next * 1000);
    }
  })();
  /* unpaid card-to-card orders past their time expire (the wallet part and the discount come back; the user is told) */
  setInterval(() => { try { app.payments.sweep(); } catch (e) { log("payments sweep:", e.message); } }, 60 * 1000).unref();
  setInterval(() => {
    try { const n = api.sweep(); if (n) log("expired uploads:", n); } catch (e) { log("sweep:", e.message); }
    try { const n = app.media.sweep(); if (n) log("old temp folders:", n); } catch (e) { log("tmp sweep:", e.message); }
    try { api.panel.sweep(); } catch (e) { log("session sweep:", e.message); }
    try { app.jobLog.sweep(app.settings.get("job_log_keep_days")); } catch (e) { log("job log sweep:", e.message); }
    try { app.admins.sweep(); const n = app.settings.audit && app.settings.audit.purge(app.settings.get("audit_retention_days"), "system"); if (n) log("audit entries past retention:", n); } catch (e) { log("audit sweep:", e.message); }
  }, 3600 * 1000).unref();
}

main().catch((e) => { console.error(e); process.exit(1); });
