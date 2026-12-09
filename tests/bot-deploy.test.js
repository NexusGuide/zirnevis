// node --test tests/bot-deploy.test.js — deploy/install.sh: valid bash, self-contained (the compose file and Caddyfile it
// writes are deploy/docker-compose.yml and deploy/Caddyfile, nothing is fetched from this repo), and a dry run writes a
// working .env and the zbot helper
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const sh = fs.readFileSync(path.join(root, "deploy", "install.sh"), "utf8");
function heredoc(tag) {
  const m = new RegExp("<<'" + tag + "'\\n([\\s\\S]*?)\\n" + tag + "\\n").exec(sh);
  assert.ok(m, tag + " heredoc"); return m[1] + "\n";
}

test("install.sh is valid bash and embeds the repo's compose file and Caddyfile verbatim", () => {
  execFileSync("bash", ["-n", path.join(root, "deploy", "install.sh")]);
  assert.equal(heredoc("ZBOT_COMPOSE"), fs.readFileSync(path.join(root, "deploy", "docker-compose.yml"), "utf8"));
  assert.equal(heredoc("ZBOT_CADDY"), fs.readFileSync(path.join(root, "deploy", "Caddyfile"), "utf8"));
});

test("install.sh fetches nothing from this repository (it must work when the repo is private)", () => {
  const urls = sh.match(/https?:\/\/[^\s"'<>)]+/g) || [];
  assert.ok(!urls.some((u) => /github(usercontent)?\.com\/NexusGuide\/zirnevis(?![\w-])/i.test(u)), urls.join(" "));
  assert.ok(urls.some((u) => /get\.docker\.com/.test(u)));
  assert.match(sh, /ghcr\.io\/nexusguide\/zirnevis-bot/);
});

test("dry run: only the domain is asked; .env with a generated LINK_SECRET and HTTPS, the zbot helper with admin-link", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zbot-install-"));
  const env = Object.assign({}, process.env, { ZBOT_DRY_RUN: "1", ZBOT_NONINTERACTIVE: "1", ZBOT_DIR: dir, ZBOT_BIN: path.join(dir, "zbot"), DOMAIN: "https://Bot.Example.com/admin" });
  for (const k of ["BOT_TOKEN", "ADMIN_IDS", "STORAGE_CHANNEL", "LINK_SECRET", "LOCAL_API"]) delete env[k];
  execFileSync("bash", [path.join(root, "deploy", "install.sh")], { env, stdio: "pipe" });
  const read = () => Object.fromEntries(fs.readFileSync(path.join(dir, ".env"), "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  const e = read();
  assert.equal(e.DOMAIN, "bot.example.com"); assert.equal(e.PUBLIC_URL, "https://bot.example.com");
  assert.equal(e.COMPOSE_PROFILES, "https");
  assert.equal(e.BOT_API, "https://api.telegram.org");
  assert.match(e.LINK_SECRET, /^[A-Za-z0-9_-]{40,}$/);
  assert.equal(e.BOT_TOKEN, undefined, "the token is set in the web panel");
  assert.equal(fs.statSync(path.join(dir, ".env")).mode & 0o777, 0o600);
  assert.ok(fs.existsSync(path.join(dir, "docker-compose.yml")) && fs.existsSync(path.join(dir, "Caddyfile")));
  const z = fs.readFileSync(path.join(dir, "zbot"), "utf8");
  assert.ok(z.includes('ZBOT_DIR="${ZBOT_DIR:-' + dir + '}"'));
  assert.match(z, /admin-link\)/); assert.match(z, /panel-update\)/); assert.match(z, /localapi\)/);
  execFileSync("bash", ["-n", path.join(dir, "zbot")]);
  const { loadConfig } = require("../bot/src/config");
  const cfg = loadConfig(Object.assign({}, e, { DATA_DIR: dir }));
  assert.equal(cfg.token, ""); assert.deepEqual(cfg.admins, []); assert.equal(cfg.publicUrl, "https://bot.example.com"); assert.equal(cfg.localApi, false);
  // a second run keeps the settings (update mode)
  const before = fs.readFileSync(path.join(dir, ".env"), "utf8");
  execFileSync("bash", [path.join(root, "deploy", "install.sh")], { env: Object.assign({}, env, { DOMAIN: "" }), stdio: "pipe" });
  assert.equal(fs.readFileSync(path.join(dir, ".env"), "utf8"), before);
});

test("dry run, unattended extras and an old install without a domain: values kept, the domain added with HTTPS", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zbot-install-"));
  const env = Object.assign({}, process.env, {
    ZBOT_DRY_RUN: "1", ZBOT_NONINTERACTIVE: "1", ZBOT_DIR: dir, ZBOT_BIN: path.join(dir, "zbot"), DOMAIN: "bot.example.com",
    BOT_TOKEN: "123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKKlll", ADMIN_IDS: "111, 222", STORAGE_CHANNEL: "-1001234567890",
    LOCAL_API: "1", TELEGRAM_API_ID: "12345", TELEGRAM_API_HASH: "abcdef"
  });
  execFileSync("bash", [path.join(root, "deploy", "install.sh")], { env, stdio: "pipe" });
  const txt = fs.readFileSync(path.join(dir, ".env"), "utf8");
  assert.match(txt, /^BOT_TOKEN=123456789:/m); assert.match(txt, /^ADMIN_IDS=111,222$/m); assert.match(txt, /^COMPOSE_PROFILES=https,localapi$/m); assert.match(txt, /^BOT_API=http:\/\/telegram-bot-api:8081$/m);
  /* an install made before the panel: no DOMAIN, no https profile */
  fs.writeFileSync(path.join(dir, ".env"), "BOT_TOKEN=1:x\nDOMAIN=\nCOMPOSE_PROFILES=localapi\nLINK_SECRET=0123456789abcdefgh\n");
  execFileSync("bash", [path.join(root, "deploy", "install.sh")], { env: Object.assign({}, env, { DOMAIN: "", NEWDOMAIN: "New.Example.org" }), stdio: "pipe" });
  const t2 = fs.readFileSync(path.join(dir, ".env"), "utf8");
  assert.match(t2, /^DOMAIN=new\.example\.org$/m); assert.match(t2, /^PUBLIC_URL=https:\/\/new\.example\.org$/m); assert.match(t2, /^COMPOSE_PROFILES=localapi,https$/m);
  assert.match(t2, /^BOT_TOKEN=1:x$/m); assert.match(t2, /^LINK_SECRET=0123456789abcdefgh$/m);
});

test("bad answers stop the installer", () => {
  for (const extra of [{ DOMAIN: "" }, { DOMAIN: "not a domain" }, { DOMAIN: "bot.example.com", BOT_TOKEN: "nope" }]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zbot-install-"));
    const env = Object.assign({}, process.env, { ZBOT_DRY_RUN: "1", ZBOT_NONINTERACTIVE: "1", ZBOT_DIR: dir, ZBOT_BIN: path.join(dir, "zbot") }, extra);
    assert.throws(() => execFileSync("bash", [path.join(root, "deploy", "install.sh")], { env, stdio: "pipe" }), JSON.stringify(extra));
    assert.ok(!fs.existsSync(path.join(dir, ".env")));
  }
});

test("Dockerfile copies exactly the shared modules the bot requires", () => {
  const df = fs.readFileSync(path.join(root, "bot", "Dockerfile"), "utf8");
  const src = fs.readdirSync(path.join(root, "bot", "src"), { recursive: true }).filter((f) => f.endsWith(".js")).map((f) => fs.readFileSync(path.join(root, "bot", "src", f), "utf8")).join("\n");
  const used = [...new Set([...src.matchAll(/"(zf-[a-z]+\.js)"/g)].map((m) => m[1]))].sort();
  for (const f of used) { assert.ok(df.includes(f), f + " is copied"); assert.ok(fs.readFileSync(path.join(root, ".dockerignore"), "utf8").includes("!" + f), f + " is not ignored"); }
  assert.deepEqual(used, ["zf-avsync.js", "zf-core.js", "zf-fa.js", "zf-jobs.js", "zf-llm.js", "zf-models.js", "zf-tr.js"]);
});
