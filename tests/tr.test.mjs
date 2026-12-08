// node --test tests/   — the pure parts of the translation pipeline (zf-tr.js)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const T = createRequire(import.meta.url)(join(root, "zf-tr.js"));
const R37 = T.rules({ on: true, cpl: 37, lines: 2, cpsFa: 15, cpsEn: 15, minDur: 1, maxDur: 7, gap: 0.08, spaces: true }, { cpl: 42, lines: 2, cps: 17 });
const R42 = T.rules({ on: false }, { cpl: 42, lines: 2, cps: 17, minDur: 0.8, maxDur: 7, gap: 0.08 });

test("parseArr: plain array, fenced, wrapped in an object, prose around it, junk", () => {
  assert.deepEqual(T.parseArr('["a","b"]'), ["a", "b"]);
  assert.deepEqual(T.parseArr('```json\n["a"]\n```'), ["a"]);
  assert.deepEqual(T.parseArr('{"lines":["x","y"]}'), ["x", "y"]);
  assert.deepEqual(T.parseArr('Here you go: ["x"] — done'), ["x"]);
  assert.equal(T.parseArr("no json here"), null);
  assert.equal(T.parseArr(""), null);
});

test("parseIdOut reads the ID protocol in its usual shapes", () => {
  assert.deepEqual(T.parseIdOut('{"t":[{"id":3,"fa":"الف"},{"id":"5","fa":"ب"}]}'), [{ id: "3", fa: "الف" }, { id: "5", fa: "ب" }]);
  assert.deepEqual(T.parseIdOut('```json\n[{"id":"#7","text":"x"}]\n```'), [{ id: "7", fa: "x" }]);
  assert.deepEqual(T.parseIdOut('{"12":"a","13":"b"}'), [{ id: "12", fa: "a" }, { id: "13", fa: "b" }]);
  assert.deepEqual(T.parseIdOut('Sure! {"translations":[{"index":1,"translation":"y"}]} hope it helps'), [{ id: "1", fa: "y" }]);
  assert.deepEqual(T.parseIdOut('["a","b"]'), [{ id: null, fa: "a" }, { id: null, fa: "b" }]);
  assert.equal(T.parseIdOut("I cannot do that"), null);
});

test("matchIds: by id, positional only for an exact-length plain list, missing and stray ids", () => {
  const ids = [10, 11, 12];
  let m = T.matchIds(T.parseIdOut('{"t":[{"id":10,"fa":"a"},{"id":12,"fa":"c"},{"id":99,"fa":"stray"},{"id":10,"fa":"dup"}]}'), ids);
  assert.deepEqual(m.got, { 10: "a", 12: "c" });
  assert.deepEqual(m.missing, [11]);
  m = T.matchIds(T.parseIdOut('["a","b","c"]'), ids);
  assert.deepEqual(m.missing, []);
  assert.equal(m.got[11], "b");
  m = T.matchIds(T.parseIdOut('["a","b"]'), ids);         // a short plain list can not be trusted by position
  assert.deepEqual(m.missing, ids);
  m = T.matchIds(T.parseIdOut('{"t":[{"id":10,"fa":"  "}]}'), [10]);
  assert.deepEqual(m.missing, [10]);
  assert.deepEqual(T.matchIds(null, [1]).missing, [1]);
});

test("ctxIds: previous/next windows, in-between context, and near-only for repairs", () => {
  assert.deepEqual(T.ctxIds([10, 11, 13, 14], 30), { prev: [4, 5, 6, 7, 8, 9], mid: [12], next: [15, 16, 17] });
  assert.deepEqual(T.ctxIds([0, 1], 3), { prev: [], mid: [], next: [2] });
  assert.deepEqual(T.ctxIds([12, 20], 30, { near: 2, prev: 2, next: 1 }), { prev: [10, 11], mid: [13, 14, 18, 19], next: [21] });
});

test("halves, outBudget and finishLen", () => {
  assert.deepEqual(T.halves([1, 2, 3]), [[1, 2], [3]]);
  const small = T.outBudget([{ text: "hi" }]), big = T.outBudget(Array.from({ length: 40 }, () => ({ text: "x".repeat(80) })));
  assert.ok(small >= 512 && big > small && big <= 32000);
  assert.ok(T.outBudget([{ text: "x".repeat(400) }], 3) > T.outBudget([{ text: "x".repeat(400) }]));
  assert.equal(T.finishLen("length"), true);
  assert.equal(T.finishLen("MAX_TOKENS"), true);
  assert.equal(T.finishLen("stop"), false);
});

test("cacheKey is stable across key order and changes with content", () => {
  assert.equal(T.cacheKey({ a: 1, b: [2, { c: 3 }] }), T.cacheKey({ b: [2, { c: 3 }], a: 1 }));
  assert.notEqual(T.cacheKey({ a: 1 }), T.cacheKey({ a: 2 }));
  assert.match(T.cacheKey("x"), /^[0-9a-f]{16}$/);
});

test("one rule source: the card wins when on, the line rules otherwise; ZWNJ and marks are not counted", () => {
  assert.equal(R37.cpl, 37); assert.equal(R37.cpsFa, 15);
  assert.equal(R42.cpl, 42); assert.equal(R42.cpsFa, 17);
  assert.equal(T.visLen("می\u200cرم"), 4);
  assert.equal(T.visLen("\u200fسلام\u200e"), 4);
  assert.equal(T.visLen("راهِ"), 3);
  assert.equal(T.visLen("a b", false), 2);
  assert.equal(T.cueMax(2, R37, true), 30);
  assert.equal(T.cueMax(20, R37, true), 74);
  assert.equal(T.cueMax(0, R42, true), 84);
});

test("rebreak (faBreak): short lines stay whole, the model's valid \\n stays, Persian break rules hold", () => {
  assert.equal(T.faBreak("سلام  دنیا", R42), "سلام دنیا");
  assert.equal(T.faBreak("سلام\nخوبی؟", R42), "سلام\nخوبی؟");
  assert.equal(T.faBreak("- کجا بودی؟\n- خونه", R42), "- کجا بودی؟\n- خونه");
  assert.equal(T.faBreak("سلام\\nخوبی؟", R42), "سلام\nخوبی؟");
  // a kept break must not leave «را» at the start of a line
  const bad = "من فکر می‌کنم که باید همین الان کتاب\nرا به او بدهیم و برویم";
  const out = T.faBreak(bad, R37);
  assert.ok(!out.split("\n").some((l) => /^را(\s|$)/.test(l)), out);
  const long = "من فکر می‌کنم که باید همین الان کتاب را به او بدهیم و برویم";
  for (const R of [R37, R42]) {
    const r = T.faBreak(long, R), L = r.split("\n");
    assert.ok(L.length <= 2, r);
    assert.ok(L.every((l) => T.visLen(l) <= R.cpl), r);
    for (let i = 1; i < L.length; i++) {
      const a = L[i - 1].split(" ").pop(), b = L[i].split(" ")[0];
      assert.notEqual(b, "را"); assert.ok(!["به", "از", "با", "در", "و", "که"].includes(a), r);
    }
  }
  // an ezafe marked with a kasra is not split
  const ez = T.faBreak("این ماجرا داستانِ مردی است که هیچ‌وقت تسلیم نشد و تا آخر ماند", R37);
  assert.ok(!/داستانِ\n/.test(ez), ez);
  // too long for two lines: as few lines as fit, none over the limit
  const three = T.faBreak("این یک جملهٔ خیلی خیلی طولانی است که باید در سه خط شکسته شود چون جا نمی‌شود اصلاً و ابداً و هرگز", R37);
  assert.ok(three.split("\n").every((l) => T.visLen(l) <= 37), three);
  // English keeps articles with their noun
  const en = T.faBreak("I told you that the money was in the car the whole time", { cpl: 30, lines: 2 });
  assert.ok(!/ the\n/.test(en), en);
});

test("faNormalize: the shared normalizer (as «یکدست‌سازی»): letters, ZWNJ, ه‌ای/ه‌اند, …, direction marks, ٪, punctuation, times", () => {
  const n = (t, o) => T.faNormalize(t, o);
  assert.equal(n("علي كجاست?"), "علی کجاست؟");
  assert.equal(n("من مي خواهم مي روم"), "من می\u200cخواهم می\u200cروم");
  assert.equal(n("کتاب ها و بزرگ ترین"), "کتاب\u200cها و بزرگ\u200cترین");
  assert.equal(n("خسته ای؟ رفته اند."), "خسته\u200cای؟ رفته\u200cاند.");
  assert.equal(n("که ای کاش"), "که ای کاش");
  // no «بی»/«هم» joining rule any more (it lived only in the old translation-side copy)
  assert.equal(n("بی خیال، هم کلاسی من"), "بی خیال، هم کلاسی من");
  assert.equal(n("صبر کن..."), "صبر کن…");
  assert.equal(n("\u200fسلام\u202b"), "سلام");
  assert.equal(n("۵۰ % تخفیف"), "۵۰٪ تخفیف");
  assert.equal(n("خانۀ ما"), "خانهٔ ما");
  assert.equal(n("گفت \"نه\""), "گفت «نه»");
  assert.equal(n("سلام ،خوبی"), "سلام، خوبی");
  assert.equal(n("ساعت ۱۰:۳۰ بیا"), "ساعت ۱۰:۳۰ بیا");
  assert.equal(n("سلام:خوبی"), "سلام: خوبی");
  assert.equal(n("مدينة", { lang: "fa", taMarbuta: true }), "مدینه");
  assert.equal(n("كتاب", { lang: "ar" }), "كتاب");
  assert.equal(n(""), "");
});

test("only what a batch needs: glossary lines, characters, a trimmed style sample", () => {
  const g = ["Walter = والتر", "Jesse = جسی", "meth = شیشه", "Heisenberg = هایزنبرگ"];
  assert.deepEqual(T.glossFor(g, ["Walter, where's the meth?"]), ["Walter = والتر", "meth = شیشه"]);
  assert.deepEqual(T.glossFor(g, ["the Walters came"]), ["Walter = والتر"]);
  assert.deepEqual(T.glossFor(g, ["methane"]), []);
  const chars = [{ id: "c1", name: "والتر", al: ["Walter", "A"] }, { id: "c2", name: "جسی", al: ["Jesse"] }, { id: "c3", name: "اسکایلر", al: ["Skyler"] }];
  assert.deepEqual(T.charsFor(chars, [], ["Hi Jesse"], []), { c2: 1 });
  assert.deepEqual(T.charsFor(chars, [], ["…"], ["A"]), { c1: 1 });
  assert.deepEqual(T.charsFor(chars, [{ a: "c1", b: "c3" }], ["…"], ["A"]), { c1: 1, c3: 1 });
  const sample = Array.from({ length: 100 }, (_, i) => "خط شمارهٔ " + i).join("\n");
  const s = T.sampleTrim(sample, 300);
  assert.ok(s.length <= 300 && s.includes("خط شمارهٔ 0") && /خط شمارهٔ [6-9]\d/.test(s));
});

test("normCharSugs: gender, تو/شما, pair rules; people already in the series are skipped", () => {
  const out = T.normCharSugs([
    { source: "Walter", target: "والتر", gender: "male", reg: "to", address: [{ to: "Skyler", reg: "shoma" }, { to: "X", reg: "??" }] },
    { source: "Jesse", target: "جسی" },
    { source: "Skyler", target: "اسکایلر", gender: "زن", reg: "شما" },
    { source: "walter", target: "دوباره" }
  ], [{ name: "جسی", al: ["Jesse"] }]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { source: "Walter", name: "والتر", g: "m", reg: "to", to: [{ who: "Skyler", reg: "shoma" }] });
  assert.equal(out[1].g, "f"); assert.equal(out[1].reg, "shoma");
  assert.deepEqual(T.normCharSugs(null), []);
});

test("offline helpers: sentence groups, split back by weights, name locks", () => {
  assert.deepEqual(T.sentGroups(["I think that", "we should go now.", "Yes.", "But if you", "want,", "fine."]), [[0, 1], [2], [3, 4, 5]]);
  assert.deepEqual(T.sentGroups(["One.", "Two."]), [[0], [1]]);
  const parts = T.splitByWeights("من فکر می‌کنم که باید همین الان برویم", [12, 16]);
  assert.equal(parts.length, 2); assert.equal(parts.join(" "), "من فکر می‌کنم که باید همین الان برویم");
  assert.ok(parts.every(Boolean));
  assert.deepEqual(T.splitByWeights("یک", [1, 1]), ["یک", ""]);
  const L = T.lockNames("Walter told Jesse about Walter.", [{ a: "Walter", b: "والتر" }, { a: "Jesse", b: "جسی" }]);
  assert.equal(L.text, "9001 told 9002 about 9001.");
  assert.equal(T.unlockNames("۹۰۰۱ به 9002 گفت", L.map), "والتر به جسی گفت");
  assert.equal(T.lockNames("call 9001 now, Walter", [{ a: "Walter", b: "والتر" }]).text, "call 9001 now, 9002");
});

test("chrF: identical = 100, unrelated is low, closer is higher", () => {
  assert.equal(T.chrF("سلام دنیا", "سلام دنیا"), 100);
  assert.ok(T.chrF("سلام", "خداحافظ") < 10);
  assert.ok(T.chrF("من به خانه رفتم", "من به خونه رفتم") > T.chrF("او آمد", "من به خونه رفتم"));
});

test("eval samples are well-formed (scripts/eval.mjs without a key only checks them)", async () => {
  const { execFileSync } = await import("node:child_process");
  const out = execFileSync(process.execPath, [join(root, "scripts", "eval.mjs")], { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString();
  assert.match(out, /all valid/);
});
