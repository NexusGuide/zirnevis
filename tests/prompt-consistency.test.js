// node --test tests/prompt-consistency.test.js — one copy of the prompt texts and the normalizer for page and bot,
// the Persian-only line-break rule, and the quality judge's strict id matching.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const ZPR = require("../zf-prompt.js");
const ZTR = require("../zf-tr.js");
const ZLLM = require("../zf-llm.js");
const html = read("index.html");

/* ---------- 1. one source for TONES / FA_CRAFT / TR_CUES ---------- */
test("tones: zf-prompt.js is the only copy; the bot gets the full anime rules", () => {
  const keys = ["natural", "formal", "colloquial", "tehrani", "teen", "cinematic", "humor", "kids", "literary", "news", "edu", "anime", "dub"];
  assert.deepEqual(Object.keys(ZPR.TONES), keys);
  keys.forEach((k) => { const t = ZPR.TONES[k]; assert.ok(t.fa && t.h && t.p, k); });
  assert.equal(ZLLM.TONES, ZPR.TONES);
  assert.equal(ZLLM.FA_CRAFT, ZPR.FA_CRAFT);
  assert.equal(ZLLM.TR_CUES, ZPR.TR_CUES);
  const anime = ZPR.TONES.anime.p;
  ["polite plural", "keep each pair of characters consistent", "never written ones", "(8) do not end a line with a period"].forEach((s) => assert.ok(anime.includes(s), s));
  const sys = ZLLM.systemPrompt({ tone: "anime" });
  assert.ok(sys.includes(anime), "bot prompt carries the full anime text");
  assert.ok(sys.includes(ZPR.FA_CRAFT));
});

test("tones: index.html loads zf-prompt.js and keeps no copy of its own; PWA, Android and bot image ship it", () => {
  assert.ok(!/var TONES = \{/.test(html), "no inline TONES table");
  assert.ok(!/var FA_CRAFT = "/.test(html), "no inline FA_CRAFT");
  assert.ok(!/natural: \{ h: "/.test(html));
  assert.ok(/var TONES = ZPR\.TONES, FA_CRAFT = ZPR\.FA_CRAFT, TR_CUES = ZPR\.TR_CUES;/.test(html));
  const tag = html.indexOf('<script src="zf-prompt.js"></script>'), inline = html.indexOf("<script>", html.indexOf('<script src="zf-tr.js"></script>'));
  assert.ok(tag > 0 && tag < inline, "zf-prompt.js loads before the page's inline script");
  assert.ok(/'\.\/zf-prompt\.js'/.test(/const CORE = \[[^\]]*\]/.exec(read("sw.js"))[0]), "precached by the service worker");
  assert.ok(/"zf-prompt\.js"/.test(read("scripts/copy-web.mjs")), "copied into www/ for Capacitor");
  assert.ok(/COPY [^\n]*zf-prompt\.js/.test(read("bot/Dockerfile")), "copied into the bot image");
  assert.ok(/^!zf-prompt\.js$/m.test(read(".dockerignore")), "not ignored by the docker build context");
});

/* ---------- 2. one Persian normalizer ---------- */
function zfaWith(ZTRmod) {
  const win = { ZTR: ZTRmod };
  vm.runInContext(read("zf-fa.js"), vm.createContext({ window: win, localStorage: { getItem: () => null, setItem: () => {} }, console }), { filename: "zf-fa.js" });
  return win.ZFA;
}
test("normalize: times stay, a colon before a Persian word gets a space, no بی/هم joining", () => {
  const n = (t) => ZTR.faNormalize(t);
  assert.equal(n("ساعت ۱۰:۳۰ است"), "ساعت ۱۰:۳۰ است");
  assert.equal(n("ساعت 10:30 بیا"), "ساعت 10:30 بیا");
  assert.equal(n("نسبت ۲:۱ بود"), "نسبت ۲:۱ بود");
  assert.equal(n("سلام:خوبی"), "سلام: خوبی");
  assert.equal(n("گفت:برو"), "گفت: برو");
  assert.equal(n("بی ادب"), "بی ادب");
  assert.equal(n("هم کلاسی"), "هم کلاسی");
  assert.equal(n("که ای کاش"), "که ای کاش");
  assert.equal(n("<i>مي دونم</i>"), "<i>می\u200cدونم</i>");
});

test("normalize: «یکدست‌سازی» (ZFA.normalize), the translation path and the bot run the same code", () => {
  const ZFA = zfaWith(ZTR);
  assert.equal(ZFA.normalize, ZTR.normalize, "ZFA.normalize is ZTR.normalize");
  const { zfa } = require("../bot/src/shared.js");
  const cases = ["ساعت ۱۰:۳۰", "سلام:خوبی", "من مي خواهم برم", "کتاب ها رو بیار", "نمی دونم چی بگم ,باشه ?", "گفت \"برو\" و رفت", "خیلی خسته ام", "صبر کن ... بعد"];
  cases.forEach((c) => {
    const want = ZTR.normalize(c);
    assert.equal(ZTR.faNormalize(c), want, c);
    assert.equal(zfa().normalize(c), want, "bot zf-fa: " + c);
  });
  assert.equal(ZLLM.fit("ساعت ۱۰:۳۰ بیا"), "ساعت ۱۰:۳۰ بیا", "bot fit()");
  assert.ok(/function faNormalize\(t\) \{ return ZTR\.faNormalize\(t, \{ lang: tgt\(\)/.test(html), "the page's translation path uses the shared normalizer");
});

/* ---------- 3. the «را» / ezafe line-break rule only for Persian ---------- */
test("line-break rule: Persian grammar for a Persian target, a neutral rule for every other language", () => {
  const R = { lines: 2, cpl: 42 };
  const fa = ZPR.fitRule(R, 17, "fa"), en = ZPR.fitRule(R, 17, "en"), ar = ZPR.fitRule(R, 17, "ar"), faIR = ZPR.fitRule(R, 17, "fa-IR");
  assert.ok(fa.includes("«را»") && fa.includes("ezafe"));
  assert.ok(faIR.includes("«را»"));
  [en, ar].forEach((x) => { assert.ok(!x.includes("«را»") && !x.includes("ezafe"), x); assert.ok(x.includes("natural phrase boundaries")); assert.ok(x.includes("at most 2 line(s) of at most 42")); });
  // the bot translates into Persian only
  assert.ok(ZLLM.systemPrompt({}).includes("«را»"));
  // the page builds the rule from the target language instead of a fixed Persian sentence
  assert.ok(/x \+= ZPR\.fitRule\(R, ZTR\.cpsOf\(R, isRtlTgt\(\)\), tgt\(\)\);/.test(html));
  assert.ok(!/never before «را» or right after a preposition/.test(html), "no Persian-only rule hard-coded in index.html");
});

/* ---------- 4. the quality judge matches scores by id only ---------- */
test("judgeMatch: a skipped line never shifts scores onto the wrong cue", () => {
  const ids = [10, 11, 12];
  // the model drops cue 11 and leaves out the ids: nothing may be mapped by position
  let m = ZTR.judgeMatch([{ score: 5 }, { score: 1 }], ids);
  assert.equal(m.ok, false); assert.deepEqual(m.got, {}); assert.deepEqual(m.missing, ids);
  // the model drops cue 11 but keeps ids: 10 and 12 get their own scores, 11 none
  m = ZTR.judgeMatch([{ id: 10, score: 5 }, { id: 12, score: 2, issue: "  لفظی  " }], ids);
  assert.equal(m.ok, false); assert.deepEqual(m.missing, [11]);
  assert.deepEqual(m.got, { 10: { sc: 5, why: "" }, 12: { sc: 2, why: "لفظی" } });
  // complete, ids as strings, any order
  m = ZTR.judgeMatch([{ id: "12", score: 4 }, { id: "10", score: 5 }, { id: 11, score: "3", issue: "x" }], ids);
  assert.equal(m.ok, true); assert.equal(m.got[11].sc, 3); assert.equal(m.got[12].sc, 4);
  // a foreign id, a bad score, a duplicate, an extra entry: never ok, and the duplicated id is dropped
  m = ZTR.judgeMatch([{ id: 10, score: 5 }, { id: 10, score: 1 }, { id: 11, score: 9 }, { id: 99, score: 5 }, { id: 12, score: 4 }], ids);
  assert.equal(m.ok, false); assert.deepEqual(m.dup, [10]); assert.ok(!m.got[10] && !m.got[11]); assert.equal(m.got[12].sc, 4);
  m = ZTR.judgeMatch([{ id: 10, score: 4.5 }], [10]);
  assert.equal(m.ok, false); assert.deepEqual(m.got, {});
  // not an array
  assert.equal(ZTR.judgeMatch(null, ids).ok, false);
  assert.equal(ZTR.judgeMatch([1, 2, 3], ids).ok, false);
});

test("judge in index.html: strict id matching, one retry, translation memory only for score 5", () => {
  const a = html.indexOf("async function qjJudge("), b = html.indexOf("function qjStart()", a), fn = html.slice(a, b);
  assert.ok(a > 0 && b > a);
  assert.ok(fn.includes("ZTR.judgeMatch(arr, b)"));
  assert.ok(!/b\[j\]/.test(fn), "no positional fallback");
  assert.ok(/for \(var att = 0; att < 2; att\+\+\)/.test(fn), "asked again once");
  assert.ok(/g\.sc === 5 && s\.original/.test(fn), "memory only on 5");
  assert.ok(!/sc >= 4 && s\.original/.test(fn));
  assert.ok(/Every object MUST carry the id of its cue/.test(fn));
});
