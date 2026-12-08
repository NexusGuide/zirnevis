// node --test tests/bot-links.test.js — the Node bot's signed links are the Python uploader's and zf-core's, byte for byte;
// and the «اتصال برنامه» connection code round-trips
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const L = require("../bot/src/links");
const C = require("../bot/src/connect");
const ZFC = require("../zf-core.js");
const { SECRET } = require("./bot-fixtures");

const BOT_DIR = path.join(__dirname, "..", "server", "uploader-bot");
function py(code) {
  return execFileSync("python3", ["-c", "import sys, json; sys.path.insert(0, " + JSON.stringify(BOT_DIR) + "); import bot\n" + code], { encoding: "utf8" }).trim();
}

test("same code as Python make_code (v1 and v2), and each side reads the other's", () => {
  const cases = [["-1001234567890", [10, 11], 0], ["-100555", [3], 2000000000], ["-1009876543210", [1, 2, 3, 4, 5, 6], 0], ["123456789", [4294967295], 0]];
  for (const [chat, ids, exp] of cases) {
    const js = L.makeCode(SECRET, chat, ids, exp);
    const pyc = py(`print(bot.make_code(${JSON.stringify(SECRET)}, ${chat}, ${JSON.stringify(ids)}, ${exp}))`);
    assert.equal(js, pyc, "code for " + chat + " " + ids);
    const back = JSON.parse(py(`print(json.dumps(bot.parse_code(${JSON.stringify(SECRET)}, ${JSON.stringify(js)}, now=0)))`));
    assert.deepEqual(back, [Number(chat), ids, exp]);
    assert.deepEqual(L.parseCode(SECRET, pyc, 0), { chatId: chat, ids, exp });
  }
});

test("same code as zf-core linkCode (the app) — LINK_SECRET is the app's key, with or without stray spaces", async () => {
  const subtle = require("node:crypto").webcrypto.subtle;
  const a = await ZFC.linkCode(SECRET, "-1001234567890", [7, 8], 0, subtle);
  assert.equal(L.makeCode(SECRET, "-1001234567890", [7, 8]), a);
  const b = await ZFC.linkCode("  " + SECRET + "\n", -100555, [3], 2000000000, subtle);
  assert.equal(L.makeCode(SECRET, -100555, [3], 2000000000), b);
});

test("forged, wrong secret, expired, malformed", () => {
  const c = L.makeCode(SECRET, "-100555", [3]);
  assert.equal(L.parseCode("another-secret-000000000", c), null);
  assert.equal(L.parseCode(SECRET, (c[0] === "A" ? "B" : "A") + c.slice(1)), null);
  assert.equal(L.parseCode(SECRET, ""), null);
  assert.equal(L.parseCode(SECRET, "x".repeat(65)), null);
  assert.equal(L.parseCode(SECRET, "!!!!" + c.slice(4)), null);
  const old = L.makeCode(SECRET, "-100555", [3], Math.floor(Date.now() / 1000) - 5);
  assert.equal(L.parseCode(SECRET, old), null);
  assert.ok(L.parseCode(SECRET, old, 0), "now=0 tells an expired link from a forged one");
  assert.throws(() => L.makeCode(SECRET, "-100555", [1, 2, 3, 4, 5, 6, 7, 8], 2000000000));
  assert.equal(L.codeFromText("https://t.me/MyBot?start=" + c), c);
  assert.equal(L.codeFromText("  " + c + "  "), c);
  assert.equal(L.codeSig(c), c.slice(-16));
  assert.equal(L.postUrl("-1001234567890", 5), "https://t.me/c/1234567890/5");
  assert.equal(L.postUrl("-1001234567890", 5, "mychan"), "https://t.me/mychan/5");
});

test("connection code: zfb1. + base64url(JSON {u, k, n}); keys are zfk_ + 32 random bytes, stored hashed", () => {
  const k = C.newKey();
  assert.match(k, /^zfk_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(C.newKey(), k);
  const code = C.encodeConn("https://bot.example.com/", k, "گوشی من");
  assert.match(code, /^zfb1\.[A-Za-z0-9_-]+$/);
  const raw = JSON.parse(Buffer.from(code.slice(5), "base64url").toString("utf8"));
  assert.deepEqual(raw, { u: "https://bot.example.com", k, n: "گوشی من" });
  assert.deepEqual(C.decodeConn(code), { u: "https://bot.example.com", k, n: "گوشی من" });
  assert.equal(C.decodeConn("zfb1.bm90IGpzb24"), null);
  assert.equal(C.decodeConn("zfb2." + code.slice(5)), null);
  assert.equal(C.hashKey(k), require("node:crypto").createHash("sha256").update(k).digest("hex"));
});
