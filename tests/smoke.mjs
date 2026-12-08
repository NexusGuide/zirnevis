// Browser smoke test (CI): serves the repo, opens the app in headless Chromium with the network cut off except for
// this server, walks through the main pages and fails on any uncaught error. Needs: npm i --no-save playwright
//   npx playwright install --with-deps chromium && node tests/smoke.mjs
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml" };
const srv = createServer(async (req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^([/\\])+/, "");
  try { const b = await readFile(join(root, p || "index.html")); res.writeHead(200, { "Content-Type": TYPES[extname(p)] || "application/octet-stream" }); res.end(b); }
  catch { res.writeHead(404); res.end("not found"); }
}).listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const base = `http://127.0.0.1:${srv.address().port}`;

const errors = [];
const browser = await chromium.launch();
const page = await browser.newPage();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|net::ERR_/.test(m.text())) errors.push("console.error: " + m.text()); });
await page.route("**/*", (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
await page.goto(base + "/index.html", { waitUntil: "load" });
await page.waitForTimeout(2500);
for (const route of ["projects", "create", "editor", "timing", "style", "export", "check", "settings", "providers", "telegram", "backup", "log"]) {
  await page.evaluate((r) => { location.hash = "#/" + r; }, route);
  await page.waitForTimeout(300);
}
const checks = await page.evaluate(() => ({ core: !!window.ZFC, mods: !!(window.ZFE && window.ZFS && window.ZFM && window.ZFM.mkvIndex), queue: !!(window.ZFQ && window.ZFQ.createStore), days: !!document.getElementById("tgLinkDays"), net: !!(window.ZFN && window.ZFN.holdSet), warn: !!document.getElementById("baseHttpWarn"),
  base2: !!document.getElementById("profBase2"), outbox: !!document.getElementById("tgOutBox") && !!(window.ZTG && window.ZTG.outbox) }));
await page.evaluate(() => { location.hash = "#/providers"; });
await page.waitForTimeout(300);
await page.fill("#baseUrl", "http://api.example.com/v1");
const warnPublic = await page.isVisible("#baseHttpWarn");
await page.fill("#baseUrl", "http://192.168.1.5:11434/v1");
const warnLan = await page.isVisible("#baseHttpWarn");
// «اتصال به ربات»: a connection code against a mocked bot API (GET /api/v1/info), then «قطع اتصال»
const KEY = "zfk_" + "S".repeat(43);
await page.route("https://bot.test/api/v1/**", (r) => {
  const ok = r.request().headers()["authorization"] === "Bearer " + KEY;
  r.fulfill({ status: ok ? 200 : 401, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" },
    body: JSON.stringify(ok ? { ok: true, version: "1", bot: { id: 1, username: "ZirSmokeBot" }, channels: [{ id: -1001, title: "Main" }, { id: -1002, title: "Archive" }], default_channel: -1001, link_ttl_days: 0, max_upload_mb: 1500, features: { upload: true, links: true, translate: true } } : { ok: false, error: "bad_key", message: "کلید نامعتبر" }) });
});
await page.evaluate(() => { location.hash = "#/telegram"; });
await page.waitForTimeout(300);
const code = await page.evaluate((k) => window.ZBA.encodeCode({ u: "https://bot.test", k, n: "smoke" }), KEY);
await page.fill("#tgBotCode", code);
await page.click("#tgBotConnect");
await page.waitForFunction(() => !document.getElementById("tgBotOn").hidden, null, { timeout: 5000 }).catch(() => {});
const bot = await page.evaluate(() => ({ on: !document.getElementById("tgBotOn").hidden, status: document.getElementById("tgBotStatus").textContent,
  chans: document.getElementById("tgBotChan").options.length, trOpt: !document.getElementById("trEngineBot").disabled, ztg: !!(window.ZTG.bot() && window.ZTG.bot().translate),
  stored: !!JSON.parse(localStorage.getItem("zf-tg") || "{}").bot }));
page.once("dialog", (d) => d.accept());
await page.evaluate(() => { window.uiConfirm = () => Promise.resolve(true); });
await page.click("#tgBotOff");
await page.waitForTimeout(300);
bot.offOk = await page.evaluate(() => !document.getElementById("tgBotForm").hidden && document.getElementById("trEngineBot").disabled && !window.ZTG.bot());
await browser.close();
srv.close();

const fail = [];
if (!checks.core) fail.push("window.ZFC missing");
if (!checks.mods) fail.push("zf-edit.js / zf-sync.js / zf-media.js not loaded");
if (!checks.net) fail.push("window.ZFN missing");
if (!checks.queue) fail.push("zf-queue.js (window.ZFQ) not loaded");
if (!checks.base2 || !checks.outbox) fail.push("backup Base URL field or Telegram send queue missing");
if (!checks.days || !checks.warn) fail.push("new settings fields missing");
if (!warnPublic) fail.push("http warning not shown for a public host");
if (warnLan) fail.push("http warning shown for a LAN host");
if (!bot.on || !/ZirSmokeBot/.test(bot.status) || bot.chans !== 2 || !bot.trOpt || !bot.ztg || !bot.stored) fail.push("bot connection code did not connect: " + JSON.stringify(bot));
if (!bot.offOk) fail.push("«قطع اتصال» did not disconnect");
console.log(JSON.stringify({ checks, warnPublic, warnLan, bot, errors }, null, 2));
if (errors.length || fail.length) { console.error("smoke test failed:", fail.concat(errors).join("\n")); process.exit(1); }
console.log("smoke test ok");
