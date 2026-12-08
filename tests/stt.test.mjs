// node --test tests/   — speech to text timing helpers in zf-core.js (VAD, chunk plans, hallucination filter, cue segmentation, sync)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const Z = createRequire(import.meta.url)(join(root, "zf-core.js"));
const RATE = 1000; /* a low rate keeps the synthetic signals small; the functions take the rate as a parameter */

/* noise at `floor`, with tone bursts of amplitude `amp` in the given [a, b] second spans */
function signal(total, spans, amp = 0.3, floor = 0.001) {
  const x = new Float32Array(Math.round(total * RATE));
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < x.length; i++) x[i] = floor * rnd();
  for (const [a, b] of spans) for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) x[i] = amp * Math.sin(i * 0.9);
  return x;
}
const near = (a, b, eps = 0.05) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test("vadRegions: finds the speech, pads and merges short gaps", () => {
  const r = Z.vadRegions(signal(20, [[2, 5], [5.4, 7], [12, 14]]), RATE);
  assert.equal(r.length, 2);
  near(r[0][0], 1.7, 0.06); near(r[0][1], 7.3, 0.06);
  near(r[1][0], 11.7, 0.06); near(r[1][1], 14.3, 0.06);
});

test("vadRegions: quiet speech (−46 dBFS) is kept — no fixed 0.01 floor any more", () => {
  const r = Z.vadRegions(signal(20, [[3, 6]], 0.005, 0.00005), RATE);
  assert.ok(r && r.length === 1, JSON.stringify(r));
  near(r[0][0], 2.7, 0.06); near(r[0][1], 6.3, 0.06);
});

test("vadRegions: steady noise without contrast stays one region; digital silence gives null", () => {
  const steady = new Float32Array(10 * RATE).map((_, i) => 0.2 * Math.sin(i));
  assert.deepEqual(Z.vadRegions(steady, RATE), [[0, 10]]);
  assert.equal(Z.vadRegions(new Float32Array(10 * RATE), RATE), null);
});

test("quietIndex: lands in the middle of the pause", () => {
  const x = signal(30, [[0, 10], [10.6, 30]]);
  near(Z.quietIndex(x, RATE, 5, 20), 10.3, 0.12);
});

test("packRegions: never cuts a region that fits, keeps ~0.4 s of real quiet between regions, owns tile the timeline", () => {
  const regs = [[0, 100], [101, 250], [260, 400], [405, 500]];
  const ch = Z.packRegions(regs, { max: 300, total: 520 });
  assert.equal(ch.length, 2);
  /* the 260–400 region did not fit after 250 s and was moved whole to the next chunk */
  assert.equal(ch[0].parts.length, 2);
  near(ch[0].parts[1].o, 100.8); near(ch[0].parts[0].len, 100.2);
  assert.ok(ch.every((c) => c.parts.reduce((s, p) => s + p.len, 0) <= 300));
  assert.deepEqual(ch.map((c) => c.own[0]), [0, ch[0].own[1]]);
  assert.equal(ch[1].own[1], 520);
});

test("packRegions: a region longer than a chunk is cut at the quiet point cutAt gives", () => {
  const seen = [];
  const ch = Z.packRegions([[0, 700]], { max: 300, win: 20, total: 700, cutAt: (a, b) => { seen.push([a, b]); return b - 7; } });
  assert.deepEqual(seen[0], [260, 300]);
  near(ch[0].parts[0].len, 293);
  assert.equal(ch.length, 3);
  near(ch[1].parts[0].o, 293);
});

test("fixedChunks: cuts at the quiet point, overlaps neighbours, owns tile 0…total", () => {
  const c = Z.fixedChunks(700, { max: 300, overlap: 3, win: 20, cutAt: (a, b) => b - 5 });
  assert.equal(c.length, 3);
  assert.deepEqual(c[0], { a: 0, b: 298, own: [0, 295] });
  assert.deepEqual(c[1], { a: 292, b: 593, own: [295, 590] });
  assert.deepEqual(c[2], { a: 587, b: 700, own: [590, 700] });
  assert.deepEqual(Z.fixedChunks(120), [{ a: 0, b: 120, own: [0, 120] }]);
});

test("mapTime / mapSeg: a segment across a joint is split, not stretched over the removed silence", () => {
  const map = [{ c: 0, o: 10, len: 5 }, { c: 5, o: 60, len: 5 }];
  assert.equal(Z.mapTime(map, 0, 2, false), 12);
  assert.equal(Z.mapTime(map, 0, 5, true), 15);
  assert.equal(Z.mapTime(map, 0, 5, false), 60);
  assert.equal(Z.mapTime(null, 30, 2), 32);
  const one = Z.mapSeg(map, 0, 1, 4.9, "inside");
  assert.deepEqual(one, [{ start: 11, end: 14.9, text: "inside" }]);
  const two = Z.mapSeg(map, 0, 3, 8, "one two three four five");
  assert.equal(two.length, 2);
  assert.deepEqual([two[0].start, two[0].end, two[1].start, two[1].end], [13, 15, 60, 63]);
  assert.equal(two[0].text + " " + two[1].text, "one two three four five");
  const tiny = Z.mapSeg(map, 0, 4.9, 8, "mostly later");
  assert.deepEqual(tiny, [{ start: 60, end: 63, text: "mostly later" }]);
});

test("splitByFrac keeps every word, in order", () => {
  const p = Z.splitByFrac("a bb ccc dddd eeeee", [0.3, 0.7]);
  assert.equal(p.join(" "), "a bb ccc dddd eeeee");
  assert.equal(p.length, 2);
  assert.deepEqual(Z.splitByFrac("一二三四五六", [0.5, 0.5]), ["一二三", "四五六"]);
});

test("mergeSeams: midpoint rule plus text fallback at the seam", () => {
  const owns = [[0, 300], [300, 600]];
  const a = [{ start: 290, end: 296, text: "we went to the" }, { start: 297, end: 302, text: "old market again" }];
  const b = [{ start: 297.1, end: 301.9, text: "old market again" }, { start: 302, end: 305, text: "and bought fish" }];
  const m = Z.mergeSeams([a, b], owns);
  assert.deepEqual(m.map((c) => c.text), ["we went to the", "old market again", "and bought fish"]);
  const c1 = [{ start: 295, end: 299.5, text: "I really think that" }];
  const c2 = [{ start: 299, end: 303, text: "really think that we should go" }];
  const m2 = Z.mergeSeams([c1, c2], owns);
  assert.deepEqual(m2.map((c) => c.text), ["I really think that", "we should go"]);
});

test("collapseLoops: phrase loops and long single-word runs; normal repetition stays", () => {
  assert.equal(Z.collapseLoops("I know I know I know I know what you did"), "I know what you did");
  assert.equal(Z.collapseLoops("no no no"), "no no no");
  assert.equal(Z.collapseLoops("no no no no no no no"), "no no no");
  assert.equal(Z.collapseLoops("Thank you. Thank you. Thank you. Bye"), "Thank you. Bye");
  assert.equal(Z.collapseLoops("哈哈哈哈哈哈哈哈哈哈"), "哈哈");
  assert.equal(Z.collapseLoops("a normal sentence"), "a normal sentence");
});

test("outroKind: credits always, channel outros only as weak", () => {
  assert.equal(Z.outroKind("Subtitles by the Amara.org community"), "strong");
  assert.equal(Z.outroKind("زیرنویس از: علی"), "strong");
  assert.equal(Z.outroKind("www.example.com"), "strong");
  assert.equal(Z.outroKind("Thanks for watching!"), "weak");
  assert.equal(Z.outroKind("ممنون از تماشای شما"), "weak");
  assert.equal(Z.outroKind("He was watching the door"), "");
});

test("halluFilter: probability rules, compression ratio, outros, repeats, silence", () => {
  const segs = [
    { start: 0, end: 2, text: "Hello there.", no_speech_prob: 0.1, avg_logprob: -0.3, compression_ratio: 1.2 },
    { start: 2, end: 4, text: "Hmm.", no_speech_prob: 0.8, avg_logprob: -1.4 },
    { start: 4, end: 6, text: "la la la la la la la la la", compression_ratio: 3.1 },
    { start: 6, end: 8, text: "Go." }, { start: 8, end: 9, text: "Go." }, { start: 9, end: 10, text: "Go." },
    { start: 12, end: 14, text: "Ghost line", no_speech_prob: 0.2 },
    { start: 14, end: 16, text: "I said it I said it I said it" },
    { start: 20, end: 22, text: "Thanks for watching!" }
  ];
  const r = Z.halluFilter(segs, { regions: [[0, 11], [14, 16]] });
  assert.deepEqual(r.segs.map((s) => s.text), ["Hello there.", "Go.", "I said it"]);
  assert.equal(r.segs[2].collapsed, true);
  assert.equal(r.loop, true);
  assert.ok(r.dropped.some((d) => d[0] === 2) && r.dropped.some((d) => d[0] === 12) && r.dropped.some((d) => d[0] === 20));
  /* a weak outro in the middle of real speech stays */
  const k = Z.halluFilter([{ start: 0, end: 2, text: "Thanks for watching the kids." }, { start: 2, end: 4, text: "Sure." }]);
  assert.equal(k.segs.length, 2);
});

test("wordsOutside / speechIn", () => {
  const w = [{ start: 0, end: 1, word: "a" }, { start: 2, end: 3, word: "b" }];
  assert.deepEqual(Z.wordsOutside(w, [[1.9, 3.1]]).map((x) => x.word), ["a"]);
  assert.equal(Z.wordsOutside(w, []).length, 2);
  assert.equal(Z.speechIn([[0, 3], [5, 6]], 2, 5.5), 1.5);
  assert.equal(Z.speechIn(null, 2, 5), 3);
});

test("distributeText: sentences over speech regions, never across a pause, bounded by reading time", () => {
  const R = { cps: 17, minDur: 0.8, maxDur: 7, cpl: 42, lines: 2 };
  const c = Z.distributeText("First sentence here. Second one is a bit longer than that! Third?", [[0, 4], [10, 16]], R);
  assert.equal(c.length, 3);
  assert.deepEqual(c.map((x) => x.text), ["First sentence here.", "Second one is a bit longer than that!", "Third?"]);
  for (const x of c) { assert.ok(x.end > x.start); assert.ok(x.end - x.start <= 7); }
  /* a cue never runs from the first region into the second */
  for (const x of c) assert.ok(!(x.start < 4 && x.end > 4.001));
  assert.ok(c[2].start >= 10);
  assert.deepEqual(Z.distributeText("", [[0, 3]], R), []);
  const long = Z.distributeText("word ".repeat(60).trim() + ".", [[0, 60]], R);
  assert.ok(long.length >= 3 && long.every((x) => x.text.length <= 84));
});

test("alignTokens: words take their punctuation from the segment text", () => {
  const words = [{ word: "Hello" }, { word: "world" }, { word: "dont" }, { word: "stop" }];
  assert.deepEqual(Z.alignTokens(words, ["Hello, world!", "«Don't stop.»"]), ["Hello,", "world!", "«Don't", "stop.»"]);
  assert.deepEqual(Z.alignTokens([{ word: "xyz" }], ["abc"]), ["xyz"]);
});

test("segmentWords: breaks at sentence ends and pauses, no orphans, respects limits, extends to reading time", () => {
  const R = { cpl: 42, lines: 2, cps: 17, minDur: 0.8, maxDur: 7, gap: 0.08 };
  const mk = (txt, t0, step = 0.35) => txt.split(" ").map((w, i) => ({ start: t0 + i * step, end: t0 + i * step + 0.3, text: w }));
  const words = [...mk("This is the first sentence of the talk.", 0), ...mk("And here comes another one right after it.", 2.9), ...mk("Bye.", 7)];
  const c = Z.segmentWords(words, R);
  assert.deepEqual(c.map((x) => x.text), ["This is the first sentence of the talk.", "And here comes another one right after it.", "Bye."]);
  assert.ok(c[2].end - c[2].start >= 0.799);
  /* a long run without punctuation is split within the line space and not on a function word */
  const run = mk("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty the end", 0, 0.3);
  const c2 = Z.segmentWords(run, R);
  assert.ok(c2.length >= 2);
  for (const x of c2) assert.ok(x.text.length <= 84 && x.end - x.start <= 7.01);
  assert.ok(!/\bthe$/.test(c2[0].text));
  assert.equal(c2.map((x) => x.text).join(" "), run.map((w) => w.text).join(" "));
  /* a long pause always splits */
  const gap = [...mk("before the pause", 0), ...mk("after it", 5)];
  assert.deepEqual(Z.segmentWords(gap, R).map((x) => x.text), ["before the pause", "after it"]);
});

test("extendEnds: up to reading time, never into the next cue", () => {
  const c = Z.extendEnds([{ start: 0, end: 0.5, text: "x".repeat(34) }, { start: 1, end: 1.5, text: "short" }], { cps: 17, minDur: 0.8, gap: 0.08 });
  near(c[0].end, 0.92, 0.001);
  near(c[1].end, 1.8, 0.001);
});

test("fixChatTimes: strings, milliseconds, overrun, going back in time", () => {
  const a = Z.fixChatTimes([{ start: "00:01.5", end: "00:03", text: "a" }, { start: 2, end: 1, text: "b" }, { start: 1, end: 2, text: "c" }, "junk"], 60);
  assert.deepEqual(a.items.map((x) => [x.start, x.end]), [[1.5, 3], [2, 3], [2, 3]]);
  const ms = Z.fixChatTimes([{ start: 1000, end: 2500, text: "a" }, { start: 30000, end: 31000, text: "b" }], 60);
  assert.equal(ms.scale, 0.001);
  assert.deepEqual(ms.items.map((x) => [x.start, x.end]), [[1, 2.5], [30, 31]]);
  const over = Z.fixChatTimes([{ start: 0, end: 100, text: "a" }, { start: 200, end: 400, text: "b" }], 300);
  near(over.items[1].end, 300, 1e-9); near(over.items[1].start, 150, 1e-9);
});

test("alignChatTimes: edges move onto the speech heard, never across lines", () => {
  const U = [[1.0, 3.0], [4.0, 6.5], [8.0, 9.0]];
  const items = [
    { start: 1.6, end: 2.4, text: "a" }, /* inside its utterance: start back to 1.0, end on to 3.0 */
    { start: 3.3, end: 6.0, text: "b" }, /* start in silence: on to 4.0; end inside: on to 6.5 */
    { start: 7.2, end: 9.8, text: "c" }, /* start in silence 0.8 s before speech; end in silence 0.8 s after: back to 9.0 */
  ];
  const r = Z.alignChatTimes(items, null, RATE, 12, U);
  assert.deepEqual(r.items.map((x) => [x.start, x.end]), [[1, 3], [4, 6.5], [8, 9]]);
  assert.equal(r.moved, 3);
  /* two lines in one utterance: the second keeps its start, the first is not stretched over it */
  const two = Z.alignChatTimes([{ start: 0.2, end: 2, text: "x" }, { start: 2.1, end: 4.5, text: "y" }], null, RATE, 10, [[0, 5]]);
  assert.equal(two.items[0].start, 0);
  assert.equal(two.items[1].start, 2.1);
  assert.ok(two.items[0].end <= two.items[1].start);
  near(two.items[1].end, 5, 1e-9);
  /* far from any speech: nothing moves */
  const far = Z.alignChatTimes([{ start: 20, end: 22, text: "z" }], null, RATE, 30, [[1, 2]]);
  assert.deepEqual([far.items[0].start, far.items[0].end], [20, 22]);
  assert.equal(far.moved, 0);
});

test("alignChatTimes: a long line on the previous line's last word moves to the next speech", () => {
  const U = [[0, 3.6], [3.9, 4.5], [5.2, 8]];
  const r = Z.alignChatTimes([{ start: 0.1, end: 3.6, src: "We have two eggs and half a loaf." }, { start: 3.9, end: 8, src: "Then it's toast for me and eggs for you." }], null, RATE, 10, U);
  assert.equal(r.items[1].start, 5.2);
  assert.equal(r.items[0].end, 4.5);
  /* a short reply on a short burst stays */
  const k = Z.alignChatTimes([{ start: 0.1, end: 3.6, src: "Did you see it?" }, { start: 3.9, end: 4.5, src: "No." }], null, RATE, 10, U);
  assert.equal(k.items[1].start, 3.9);
});

test("mergeRunOn: back-to-back lines become one two-line cue, within limits", () => {
  const r = Z.mergeRunOn([
    { start: 1, end: 2, text: "صبح بخیر.", src: "Morning." },
    { start: 2.1, end: 4, text: "ایمیل را دیدی؟", src: "Did you see the email?" },
    { start: 4.1, end: 5, text: "نه.", src: "No." }, /* the cue before already has two lines */
    { start: 6, end: 7, text: "خب؟" }, /* 1 s later: not back to back */
    { start: 7.1, end: 15, text: "خیلی طولانی" }, /* together over 7 s */
  ]);
  assert.equal(r.merged, 1);
  assert.equal(r.items.length, 4);
  assert.equal(r.items[0].text, "صبح بخیر.\nایمیل را دیدی؟");
  assert.equal(r.items[0].src, "Morning.\nDid you see the email?");
  assert.deepEqual([r.items[0].start, r.items[0].end], [1, 4]);
  /* two different speakers are kept apart */
  const sp = Z.mergeRunOn([{ start: 0, end: 1, text: "a", speaker: "A" }, { start: 1.1, end: 2, text: "b", speaker: "B" }]);
  assert.equal(sp.items.length, 2);
  /* too long to read as one subtitle */
  assert.equal(Z.mergeRunOn([{ start: 0, end: 2, text: "x".repeat(50) }, { start: 2.1, end: 4, text: "y".repeat(40) }]).items.length, 2);
});

test("alignChatTimes on a real signal / chatCover finds speech with no line", () => {
  const x = signal(10, [[1, 3], [5, 7]]);
  const U = Z.speechUnits(x, RATE);
  assert.equal(U.length, 2);
  const r = Z.alignChatTimes([{ start: 1.5, end: 2.5, text: "a" }], x, RATE, 10);
  assert.ok(Math.abs(r.items[0].start - 1) < 0.2 && Math.abs(r.items[0].end - 3) < 0.2);
  const cov = Z.chatCover(r.items, U);
  assert.equal(cov.gaps.length, 1);
  assert.ok(cov.gaps[0][0] > 4.5 && cov.gaps[0][1] < 7.5);
  assert.equal(Z.chatCover([{ start: 1, end: 3 }, { start: 5, end: 7 }], U).gaps.length, 0);
});

test("langIso / langConfident / promptTail", () => {
  assert.equal(Z.langIso("english"), "en");
  assert.equal(Z.langIso("FA"), "fa");
  assert.equal(Z.langIso("auto"), "");
  assert.equal(Z.langConfident([{ text: "short" }]), false);
  assert.equal(Z.langConfident([{ text: "x".repeat(50), avg_logprob: -0.3, no_speech_prob: 0.1 }]), true);
  assert.equal(Z.langConfident([{ text: "x".repeat(50), avg_logprob: -1.3 }]), false);
  assert.equal(Z.langConfident([], 0.95), true);
  const t = Z.promptTail([{ original: "alpha beta gamma delta" }, { text: "epsilon zeta" }], 20);
  assert.equal(t, "delta epsilon zeta");
  assert.equal(Z.promptTail([{ text: "short" }]), "short");
});

test("remapDone: keeps finished work when the chunk layout changes", () => {
  const old = [[0, 300], [300, 600], [600, 900], [900, 1000]];
  const r = Z.remapDone(old, [0, 1, 3], [[0, 200], [200, 600], [600, 1000]]);
  assert.deepEqual(r, [[0], [0, 1], null]);
  assert.deepEqual(Z.remapDone(old, [], [[0, 300]]), [null]);
});

test("robustFit + piecewiseFit: one global offset vs. an ad break in the middle", () => {
  const P = [];
  for (let x = 10; x < 600; x += 15) P.push({ x, y: x + 2 });
  const g = Z.robustFit(P);
  near(g.a, 1, 1e-6); near(g.b, 2, 1e-6);
  assert.equal(Z.piecewiseFit(P, P.map((p) => p.x)), null);
  const Q = [];
  for (let x = 10; x < 600; x += 10) Q.push({ x, y: x + (x < 300 ? 2 : 32) + (x % 7) * 0.02 });
  const cues = Q.map((p) => p.x).filter((x) => x !== 300);
  const gq = Z.robustFit(Q);
  const pw = Z.piecewiseFit(Q, cues, { global: gq });
  assert.ok(pw && pw.sections.length === 2, JSON.stringify(pw));
  near(pw.sections[0].b, 2.06, 0.1); near(pw.sections[1].b, 32.06, 0.1);
  assert.ok(pw.sections[0].to > 290 && pw.sections[0].to < 300);
  assert.equal(Z.sectionAt(pw.sections, 100), pw.sections[0]);
  assert.equal(Z.sectionAt(pw.sections, 500), pw.sections[1]);
  assert.equal(Z.preferPiecewise(gq, pw, "auto"), true);
  assert.equal(Z.preferPiecewise(gq, pw, "off"), false);
  assert.equal(Z.preferPiecewise(g, null, "on"), false);
});
