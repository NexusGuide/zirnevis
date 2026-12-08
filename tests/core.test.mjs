// node --test tests/   — the pure parts of the app (zf-core.js) and the bot link format shared with server/uploader-bot/bot.py
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const Z = createRequire(import.meta.url)(join(root, "zf-core.js"));

test("timing: SRT / VTT / ASS stamps round and never go negative", () => {
  assert.equal(Z.srtTime(0), "00:00:00,000");
  assert.equal(Z.srtTime(3661.2345), "01:01:01,235");
  assert.equal(Z.srtTime(-4), "00:00:00,000");
  assert.equal(Z.srtTime(59.9996), "00:01:00,000");
  assert.equal(Z.vttTime(1.5), "00:00:01.500");
  assert.equal(Z.assTime(3661.236), "1:01:01.24");
  assert.equal(Z.assTime(0.004), "0:00:00.00");
});

test("parseTs reads SRT, VTT short form and ASS, and refuses junk", () => {
  assert.equal(Z.parseTs("00:00:01,500"), 1.5);
  assert.equal(Z.parseTs("02:03.250"), 123.25);
  assert.equal(Z.parseTs("1:02:03.45"), 3723.45);
  assert.ok(Number.isNaN(Z.parseTs("abc")));
  assert.ok(Number.isNaN(Z.parseTs("")));
});

test("SRT: normal file, index lines dropped, tags stripped, entities decoded", () => {
  const srt = "\ufeff1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>سلام</i> &amp; خوش آمدی\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nخط دوم\r\nادامه\r\n";
  const c = Z.parseSubs(srt);
  assert.equal(c.length, 2);
  assert.deepEqual([c[0].start, c[0].end, c[0].original], [1, 2.5, "سلام & خوش آمدی"]);
  assert.equal(c[1].original, "خط دوم\nادامه");
});

test("SRT without blank lines between cues does not glue cues together", () => {
  const srt = "1\n00:00:01,000 --> 00:00:02,000\nاول\n2\n00:00:02,500 --> 00:00:03,000\nدوم\n";
  const c = Z.parseSubs(srt);
  assert.deepEqual(c.map((x) => x.original), ["اول", "دوم"]);
});

test("VTT with cue settings and an id line", () => {
  const vtt = "WEBVTT\n\nintro\n00:01.000 --> 00:02.000 align:start position:10%\nA &lt;b&gt; tag\n\n00:00:03.000 --> 00:00:04.000\nB\n";
  const c = Z.parseSubs(vtt);
  assert.equal(c.length, 2);
  assert.equal(c[0].start, 1);
  assert.equal(c[0].end, 2);
  assert.equal(c[0].original, "A <b> tag");
});

test("ASS: Format order, commas inside the text, override tags and \\N", () => {
  const ass = "[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n" +
    "Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\an8}سلام، دنیا, hi\\Nline 2\nComment: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,ignored\n";
  const c = Z.parseSubs(ass);
  assert.equal(c.length, 1);
  assert.equal(c[0].start, 1);
  assert.equal(c[0].end, 2.5);
  assert.equal(c[0].original, "سلام، دنیا, hi\nline 2");
});

test("parseSubs hands TTML/SBV to the page's extra parser first", () => {
  const out = Z.parseSubs("<tt>x</tt>", (t) => (t.startsWith("<tt>") ? [{ start: 0, end: 1, original: "ttml" }] : null));
  assert.equal(out[0].original, "ttml");
});

test("VTT cue text is escaped and can never contain -->", () => {
  assert.equal(Z.vttText("a < b & c > d"), "a &lt; b &amp; c &gt; d");
  assert.ok(!Z.vttText("x --> y").includes("-->"));
  // and it reads back the same through the parser
  const back = Z.parseSubs("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n" + Z.vttText("a < b & c") + "\n");
  assert.equal(back[0].original, "a < b & c");
});

test("quotaHit: refused keys, daily caps and credit run out; per-minute limits are not", () => {
  assert.equal(Z.quotaHit(401, ""), true);
  assert.equal(Z.quotaHit(402, ""), true);
  assert.equal(Z.quotaHit(400, "Invalid API key provided"), true);
  assert.equal(Z.quotaHit(429, "Rate limit reached for requests per min (RPM)"), false);
  assert.equal(Z.quotaHit(429, "You exceeded your requests per day limit (RPD)"), true);
  assert.equal(Z.quotaHit(429, "RESOURCE_EXHAUSTED: quota exceeded"), true);
  assert.equal(Z.quotaHit(400, "Your credit balance is too low"), true);
  assert.equal(Z.quotaHit(500, "internal"), false);
});

test("ovlHit: a busy model is not a dead key", () => {
  assert.equal(Z.ovlHit(503, "The model is overloaded. Please try again later."), true);
  assert.equal(Z.ovlHit(503, '{"error":{"status":"UNAVAILABLE","message":"high demand"}}'), true);
  assert.equal(Z.ovlHit(503, "insufficient credit balance"), false);
  assert.equal(Z.ovlHit(429, "RESOURCE_EXHAUSTED high demand"), true);
  assert.equal(Z.ovlHit(429, "RESOURCE_EXHAUSTED quota per day"), false);
  assert.equal(Z.ovlHit(500, "internal error"), false);
  assert.equal(Z.ovlHit(400, "overloaded"), false);
});

test("audio refusal vs a dropped connection", () => {
  assert.equal(Z.audioRefusal(400, "input_audio is not supported by this model"), true);
  assert.equal(Z.audioRefusal(415, "Unsupported content type"), true);
  // a text-only relay (cantrustai-style) refusing the multimodal message
  assert.equal(Z.audioRefusal(400, "Invalid request: multimodal content is not supported (content must be a string)"), true);
  assert.equal(Z.audioRefusal(400, "max_tokens too large"), false);
  assert.equal(Z.audioRefusal(0, "Broken pipe"), false);
  assert.equal(Z.netDrop("Network error: Failed to fetch"), true);
  assert.equal(Z.netDrop("HTTP 500"), false);
});

test("zfQuiet keeps the last errors, folds repeats, and never throws", () => {
  Z.quietClear();
  const e = new Error("boom");
  Z.zfQuiet(e); Z.zfQuiet(e); Z.zfQuiet("plain"); Z.zfQuiet(null); Z.zfQuiet({ get message() { throw new Error("evil"); } });
  const l = Z.quietList();
  assert.equal(l[0].msg, "boom");
  assert.equal(l[0].n, 2);
  assert.ok(l.length >= 3);
  for (let i = 0; i < 200; i++) Z.zfQuiet(new Error("e" + i));
  assert.ok(Z.quietList().length <= 80);
});

test("bot link: the app's codes are exactly what bot.py makes and accepts (v1 and v2)", async () => {
  const secret = "test-secret-0123456789abcdef";
  const cases = [
    { chat: "-1001234567890", ids: [42], exp: 0 },
    { chat: "-1001234567890", ids: [42, 43], exp: 0 },
    { chat: "-1009876543210", ids: [7], exp: 4102444800 },
    { chat: "-1009876543210", ids: [1, 2, 3, 4, 5], exp: 4102444800 },
  ];
  for (const c of cases) {
    const js = await Z.linkCode(secret, c.chat, c.ids, c.exp, webcrypto.subtle);
    assert.ok(js.length <= 64, "Telegram allows 64 characters");
    const py = execFileSync("python3", ["-c",
      "import sys,json; sys.path.insert(0,'server/uploader-bot'); import bot; a=json.loads(sys.argv[1]);" +
      "c=bot.make_code(a['s'],int(a['chat']),a['ids'],a['exp']); r=bot.parse_code(a['s'],a['js'],now=0); print(json.dumps([c, r and [r[0], r[1], r[2]]]))",
      JSON.stringify({ s: secret, chat: c.chat, ids: c.ids, exp: c.exp, js })], { cwd: root }).toString();
    const [pyCode, parsed] = JSON.parse(py);
    assert.equal(js, pyCode);
    assert.deepEqual(parsed, [Number(c.chat), c.ids, c.exp]);
  }
  await assert.rejects(Z.linkCode(secret, "-1001234567890", [1, 2, 3, 4, 5, 6, 7], 4102444800, webcrypto.subtle));
});
