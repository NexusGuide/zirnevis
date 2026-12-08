// node --test tests/ — editor helpers (zf-edit.js): cue copies, split / merge, full overlap check, ripple, debounce,
// autosave queue, quota errors, tab ownership, ASS escaping, and export round trips (write → parse → same cues).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(import.meta.url);
const Z = req(join(root, "zf-core.js"));
const E = req(join(root, "zf-edit.js"));

const full = () => ({ start: 1, end: 5, text: "سلام دنیا خوبی", original: "hello world how are you", spk: "A", top: true, ck: 3, ocr: true, sel: true,
  lp: { x: 40, y: 60 }, tr: { en: "hello world how", ar: "مرحبا بالعالم كيف" }, qj: { s: 2 }, tmSug: "x", future: { a: [1, 2] } });

test("cloneCue copies every field deeply and applies overrides", () => {
  const c = full(), k = E.cloneCue(c, { text: "تازه", ocr: undefined });
  assert.equal(k.text, "تازه");
  assert.ok(!("ocr" in k));
  assert.deepEqual(k.tr, c.tr); assert.notEqual(k.tr, c.tr);
  assert.deepEqual(k.lp, c.lp); assert.notEqual(k.lp, c.lp);
  assert.deepEqual(k.future, c.future); assert.notEqual(k.future.a, c.future.a);
  k.tr.en = "changed"; assert.equal(c.tr.en, "hello world how");
});

test("splitCueData keeps tr / spk / top / lp / unknown fields on both halves and splits other languages", () => {
  const c = full();
  const [a, b] = E.splitCueData(c, 3, { text: ["سلام", "دنیا خوبی"], original: ["hello world", "how are you"], tr: { en: ["hello", "world how"] } });
  assert.deepEqual([a.start, a.end, b.start, b.end], [1, 3, 3, 5]);
  assert.deepEqual([a.text, b.text, a.original, b.original], ["سلام", "دنیا خوبی", "hello world", "how are you"]);
  for (const x of [a, b]) { assert.equal(x.spk, "A"); assert.equal(x.top, true); assert.deepEqual(x.lp, { x: 40, y: 60 }); assert.equal(x.ck, 3); assert.deepEqual(x.future, { a: [1, 2] }); assert.ok(!("qj" in x) && !("tmSug" in x)); }
  assert.deepEqual([a.tr.en, b.tr.en], ["hello", "world how"]);
  assert.equal(a.tr.ar, "مرحبا بالعالم كيف"); /* a language without a split stays whole on both */
  assert.notEqual(a.tr, b.tr);
});

test("mergeCueData joins text, original and every tr language; fills spk / top / lp from the second", () => {
  const a = { start: 1, end: 2, text: "اول", original: "first", tr: { en: "one" } };
  const b = { start: 2.1, end: 3, text: "دوم", original: "second", spk: "B", top: true, lp: { x: 1, y: 2 }, tr: { en: "two", ar: "اثنان" } };
  const m = E.mergeCueData(a, b, (t) => t.toUpperCase());
  assert.deepEqual([m.start, m.end, m.text, m.original, m.spk, m.top], [1, 3, "اول دوم", "first second", "B", true]);
  assert.deepEqual(m.tr, { en: "ONE TWO", ar: "اثنان" });
  assert.deepEqual(m.lp, { x: 1, y: 2 });
});

test("overlapMap finds every overlapping pair, not only neighbours", () => {
  const segs = [{ start: 0, end: 10 }, { start: 1, end: 2 }, { start: 3, end: 4 }, { start: 9.9995, end: 12 }, { start: 11, end: 13 }];
  const m = E.overlapMap(segs);
  assert.deepEqual(m[0], [1, 2]);       /* a long cue covers two later ones; 3 starts within the 0.5 ms tolerance */
  assert.deepEqual(m[1], [0]);
  assert.deepEqual(m[2], [0]);
  assert.deepEqual(m[3], [4]);
  assert.deepEqual(m[4], [3]);
  /* unsorted input */
  const u = E.overlapMap([{ start: 5, end: 6 }, { start: 0, end: 5.5 }]);
  assert.deepEqual(u, [[1], [0]]);
});

test("rippleShift moves the tail and never moves it back over the previous cue", () => {
  const segs = [{ start: 0, end: 1 }, { start: 2, end: 3 }, { start: 4, end: 5 }];
  assert.equal(E.rippleShift(segs, 1, 0.5), 0.5);
  assert.deepEqual(segs.map((s) => s.start), [0, 2.5, 4.5]);
  assert.equal(E.rippleShift(segs, 1, -5), -1.5); /* clamped to the end of cue 0 */
  assert.deepEqual(segs.map((s) => [s.start, s.end]), [[0, 1], [1, 2], [3, 4]]);
  assert.equal(E.rippleShift(segs, 9, 1), 0);
});

test("debounce runs once after the pause; flush runs now; cancel drops", () => {
  let now = 0, q = [];
  const T = { set: (f, ms) => { const t = { f, at: now + ms }; q.push(t); return t; }, clear: (t) => { q = q.filter((x) => x !== t); } };
  const tick = (ms) => { now += ms; const due = q.filter((t) => t.at <= now); q = q.filter((t) => t.at > now); due.forEach((t) => t.f()); };
  let n = 0, last = null;
  const d = E.debounce((x) => { n++; last = x; }, 300, T);
  d(1); tick(100); d(2); tick(100); d(3);
  assert.equal(n, 0); assert.ok(d.pending());
  tick(299); assert.equal(n, 0); tick(1); assert.equal(n, 1); assert.equal(last, 3);
  d(4); d.flush(); assert.equal(n, 2); assert.equal(last, 4); assert.ok(!d.pending());
  d(5); d.cancel(); tick(1000); assert.equal(n, 2);
});

test("serial: a call during a run is queued once (not dropped) and every caller waits for a later run", async () => {
  let runs = 0, gate;
  const fn = () => { runs++; return new Promise((r) => { gate = r; }); };
  const s = E.serial(fn);
  const p1 = s(); const p2 = s(); const p3 = s();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(runs, 1);
  gate(); await p1; await Promise.resolve(); await new Promise((r) => setTimeout(r, 0));
  assert.equal(runs, 2); /* p2 and p3 share the one queued run */
  gate(); await p2; await p3;
  assert.equal(runs, 2);
  const p4 = s(); await new Promise((r) => setTimeout(r, 0)); gate(); await p4; assert.equal(runs, 3);
});

test("isQuota recognises full-storage errors in each browser's words", () => {
  assert.ok(E.isQuota({ name: "QuotaExceededError", message: "" }));
  assert.ok(E.isQuota({ name: "Error", code: 22 }));
  assert.ok(E.isQuota({ name: "NS_ERROR_DOM_QUOTA_REACHED" }));
  assert.ok(E.isQuota(new Error("The quota has been exceeded.")));
  assert.ok(!E.isQuota(new Error("Transaction aborted")));
  assert.ok(!E.isQuota(null));
});

test("tabRole: the newest claim owns the autosave", () => {
  assert.equal(E.tabRole({ id: "a", at: 1, owner: true }, []), "owner");
  assert.equal(E.tabRole({ id: "a", at: 1, owner: true }, [{ id: "b", at: 2, owner: true }]), "follower");
  assert.equal(E.tabRole({ id: "b", at: 2, owner: true }, [{ id: "a", at: 1, owner: true }]), "owner");
  assert.equal(E.tabRole({ id: "a", at: 1, owner: false }, []), "follower");
});

test("ASS: backslash, braces and commas in font names are escaped", () => {
  const t = E.assText("C:\\Users\\N {x} \\h");
  assert.ok(!/\\[Nnh]/.test(t), "no ASS code survives: " + JSON.stringify(t));
  assert.ok(!/[{}]/.test(t));
  assert.equal(E.assFont("Vazirmatn, Tahoma, sans-serif"), "Vazirmatn");
  assert.equal(E.assFont("'B Nazanin'"), "B Nazanin");
  assert.equal(E.assFont(""), "Arial");
  assert.equal(E.assField("Ali, Reza"), "Ali  Reza");
});

/* ---------- export round trips ---------- */
const CUES = [
  { start: 1, end: 2.5, t: "سلام دنیا" },
  { start: 3.04, end: 5, t: "خط اول\nخط دوم" },
  { start: 61.2, end: 63.999, t: "a < b & c > d" },
  { start: 70, end: 72, t: "زمان 1 --> 2 در متن" },
  { start: 80, end: 81, t: "نیم‌فاصله و \u200fجهت" },
  { start: 3725.5, end: 3727, t: "C:\\path\\to and {braces}" },
  { start: 4000, end: 4001, t: "12" }
];
const norm = (cs, f) => cs.map((c) => [Math.round(c.start * 100), Math.round(c.end * 100), f ? f(c.original) : c.original]);
const want = (f) => CUES.map((c) => [Math.round(c.start * 100), Math.round(c.end * 100), f ? f(c.t) : c.t]);

test("round trip: SRT", () => {
  const back = Z.parseSubs(E.srtDoc(CUES));
  assert.equal(back.length, CUES.length);
  assert.deepEqual(norm(back, (t) => t.replace(/\u200b/g, "")), want());
});

test("round trip: VTT", () => {
  const back = Z.parseSubs(E.vttDoc(CUES));
  assert.deepEqual(norm(back, (t) => t.replace(/\u200b/g, "")), want());
});

test("round trip: SBV", () => {
  const back = E.parseSbv(E.sbvDoc(CUES));
  assert.deepEqual(norm(back), want((t) => t.replace(/<[^>]+>/g, "").trim()).map((x, i) => [x[0], x[1], Z.cleanTags(CUES[i].t)]));
});

test("round trip: ASS (font with commas, backslashes, braces as full-width look-alikes)", () => {
  const doc = E.assDoc(CUES, "Vazirmatn, Tahoma, sans-serif", 48);
  assert.match(doc, /^Style: Default,Vazirmatn,48,/m);
  const style = doc.match(/^Style: .*$/m)[0].split(",");
  assert.equal(style.length, 23, "style line keeps its 23 fields");
  const back = Z.parseSubs(doc);
  assert.deepEqual(norm(back), want((t) => t.replace(/\{/g, "\uff5b").replace(/\}/g, "\uff5d")));
});

test("round trip: ASS keeps a literal \\N, \\h and a {comment}-looking text", () => {
  const cs = [{ start: 1, end: 2, t: "\\N is not a break, \\h not a space\nreal break" }, { start: 3, end: 4, t: "{not an override}" }];
  const back = Z.parseSubs(E.assDoc(cs, "Arial"));
  assert.equal(back[0].original, "\\N is not a break, \\h not a space\nreal break");
  assert.equal(back[1].original, "\uff5bnot an override\uff5d");
});

test("SRT / VTT parsing keeps plain {braces} and a lone < >, strips {\\an8} and real tags", () => {
  const c = Z.parseSubs("1\n00:00:01,000 --> 00:00:02,000\n{\\an8}<i>x</i> {y} 2 < 3 > 1 <font color=\"red\">z</font>\n");
  assert.equal(c[0].original, "x {y} 2 < 3 > 1 z");
});

test("SRT writer breaks a timing-looking text line but leaves normal arrows alone", () => {
  assert.equal(E.srtLine("a -> b"), "a -> b");
  assert.ok(!/\d\s*-->\s*\d/.test(E.srtLine("1 --> 2")));
});

/* «شکستن» (split) plan: a line not translated yet has its source cut instead of failing */
const words = (t, r) => { const w = String(t).trim().split(/\s+/).filter(Boolean); if (w.length < 2) return null; const k = Math.min(w.length - 1, Math.max(1, Math.round(w.length * (r || 0.5)))); return [w.slice(0, k).join(" "), w.slice(k).join(" ")]; };
const orig = (t, r) => words(t, r) || [String(t).trim(), ""];
const H = { splitText: words, splitOrig: orig };

test("splitPlan: an untranslated line (empty text) splits its original and leaves both translations empty", () => {
  const p = E.splitPlan({ start: 10, end: 14, text: "", original: "where are you going tonight" }, { ...H, pos: -1, t: NaN });
  assert.ok(!p.err);
  assert.equal(p.field, "original");
  assert.deepEqual(p.text, ["", ""]);
  assert.equal(p.original.join(" "), "where are you going tonight");
  assert.ok(p.original[0] && p.original[1]);
  assert.equal(p.by, "chars");
  assert.ok(p.mid > 10 && p.mid < 14);
  const [a, b] = E.splitCueData({ start: 10, end: 14, text: "", original: "where are you going tonight", spk: "A" }, p.mid, { text: p.text, original: p.original });
  assert.deepEqual([a.text, b.text, a.spk, b.spk], ["", "", "A", "A"]);
  assert.equal(a.original + " " + b.original, "where are you going tonight");
  assert.equal(a.end, b.start);
});

test("splitPlan: the playhead inside the cue sets the time and where the original is cut", () => {
  const p = E.splitPlan({ start: 0, end: 10, text: "", original: "one two three four five six seven eight" }, { ...H, t: 2.5 });
  assert.equal(p.by, "playhead"); assert.equal(p.mid, 2.5);
  assert.equal(p.original[0], "one two");
});

test("splitPlan: a translated line is cut at the caret and its original by time; the old behaviour stays", () => {
  const c = { start: 0, end: 4, text: "سلام دنیا خوبی", original: "hello world how are you" };
  const p = E.splitPlan(c, { ...H, pos: 4 });
  assert.equal(p.field, "text");
  assert.deepEqual(p.text, ["سلام", "دنیا خوبی"]);
  assert.ok(p.original[0] && p.original[1]);
  const q = E.splitPlan({ start: 0, end: 4, text: "one two", original: "" }, H);
  assert.deepEqual(q.original, ["", ""]);
});

test("splitPlan: nothing to cut, one word, or too short → an error code, never a throw", () => {
  assert.equal(E.splitPlan({ start: 0, end: 3, text: "", original: "" }, H).err, "empty");
  assert.equal(E.splitPlan({ start: 0, end: 3, text: "", original: "hello" }, H).err, "oneword");
  assert.equal(E.splitPlan({ start: 0, end: 3, text: "سلام", original: "hello there" }, H).err, "oneword");
  assert.equal(E.splitPlan({ start: 0, end: 0.1, text: "", original: "a b" }, H).err, "short");
});
