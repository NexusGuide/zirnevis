// Shared by tests/bot-*.test.js: a fake Telegram (records every call), a fake model service, and a bot App in a temp dir.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SECRET = "unit-test-secret-0123456789";
/* provider keys are encrypted with this master key in tests (no DATA_DIR/master.key per temp dir, no warning each time) */
if (!process.env.ZBOT_MASTER_KEY) process.env.ZBOT_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
const ADMIN = 1000, USER = 2000;

class FakeTg {
  constructor() {
    this.calls = []; this.files = {}; this.nextMid = 100; this.fail = {};
    this.channel = { id: -1001234567890, title: "ذخیره", username: "" };
    this.members = {};
  }
  of(method) { return this.calls.filter((c) => c.method === method); }
  last(method) { const a = this.of(method); return a[a.length - 1]; }
  async call(method, params = {}) {
    this.calls.push({ method, params });
    if (this.fail[method]) { const f = this.fail[method]; if (typeof f === "function") { const r = f(params); if (r) throw r; } else throw f; }
    const chat = { id: params.chat_id, type: "private" };
    switch (method) {
      case "getMe": return { id: 42, is_bot: true, username: "ZfTestBot" };
      case "sendMessage": case "sendInvoice": case "copyMessage": case "sendDocument": case "sendPhoto": return { message_id: this.nextMid++, chat };
      case "copyMessages": return params.message_ids.map(() => ({ message_id: this.nextMid++ }));
      case "editMessageText": return { message_id: params.message_id, chat };
      case "getChat": return { id: this.channel.id, title: this.channel.title, username: this.channel.username };
      case "getChatMember": return { status: this.members[params.user_id] || "member" };
      default: return true;
    }
  }
  async upload(method, params, files) {
    const f = {};
    for (const [k, v] of Object.entries(files || {})) f[k] = { name: v.name, type: v.type, data: v.buffer ? Buffer.from(v.buffer) : fs.readFileSync(v.path) };
    this.calls.push({ method, params, files: f });
    const isChannel = String(params.chat_id).startsWith("-100") || String(params.chat_id).startsWith("@");
    const m = { message_id: this.nextMid++, chat: isChannel ? { id: this.channel.id, type: "channel" } : { id: params.chat_id, type: "private" } };
    if (method === "sendDocument") m.document = { file_id: "F" + m.message_id };
    return m;
  }
  async download(fileId) { if (!(fileId in this.files)) throw new Error("no file " + fileId); return Buffer.from(this.files[fileId]); }
  async downloadTo(fileId, dest, maxBytes) {
    this.calls.push({ method: "getFile", params: { file_id: fileId } });
    if (!(fileId in this.files)) throw new Error("no file " + fileId);
    const buf = Buffer.from(this.files[fileId]);
    if (maxBytes && buf.length > maxBytes) { const { TgError } = require("../bot/src/tg"); throw new TgError(413, "file too large"); }
    fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, buf);
    return { path: dest, size: buf.length, local: false };
  }
}

/* an OpenAI-compatible service that translates every line as "فا <id>" (or what `fn` returns) */
function fakeModel(opt = {}) {
  const log = [];
  const f = async (url, init) => {
    const body = JSON.parse(init.body); log.push({ url, body, headers: init.headers });
    if (opt.status) return new Response(JSON.stringify({ error: { message: opt.message || "error" } }), { status: opt.status });
    const items = JSON.parse(body.messages[1].content).lines;
    const t = items.map((x) => ({ id: x.id, fa: opt.fn ? opt.fn(x) : "ترجمهٔ خط " + x.id }));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ t }) }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 400 } }), { status: 200 });
  };
  f.log = log;
  return f;
}

function makeApp(extra = {}) {
  const { App } = require("../bot/src/app");
  const { loadConfig } = require("../bot/src/config");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zfbot-"));
  const cfg = loadConfig(Object.assign({ BOT_TOKEN: "1:x", LINK_SECRET: SECRET, ADMIN_IDS: String(ADMIN), DATA_DIR: dir, STORAGE_CHANNELS: "-1001234567890", PUBLIC_URL: "https://bot.example.com" }, extra.env || {}));
  const tg = new FakeTg();
  const app = new App({ cfg, tg, fetch: extra.fetch || fakeModel(), log: () => {} });
  app.settings.set("providers", { deepseek: { key: "sk-test" } });
  return { app, tg, cfg, dir };
}
function msg(from, text, extra) { return { update_id: Math.floor(Math.random() * 1e9), message: Object.assign({ message_id: Math.floor(Math.random() * 1e6), from: { id: from, first_name: "U" + from, username: "u" + from }, chat: { id: from, type: "private" }, date: 0, text }, extra || {}) }; }
function cb(from, data, message) { return { update_id: Math.floor(Math.random() * 1e9), callback_query: { id: "q" + Math.random(), from: { id: from, username: "u" + from }, data, message: message || { message_id: 1, chat: { id: from } } } }; }
const SRT = "1\n00:00:01,000 --> 00:00:02,500\nHello there.\n\n2\n00:00:03,000 --> 00:00:05,000\nHow are you?\n\n3\n00:00:06,000 --> 00:00:08,000\nI'm fine, thanks.\n";

module.exports = { FakeTg, fakeModel, makeApp, msg, cb, SRT, SECRET, ADMIN, USER };
