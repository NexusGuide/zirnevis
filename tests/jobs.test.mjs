// node --test tests/ — translation jobs (zf-jobs.js): every job owns its cues, several jobs run at once without touching
// each other or the editor, only the job of the file the editor shows reaches it, and a finished job merges into an edited copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(import.meta.url);
const J = req(join(root, "zf-jobs.js"));

const cues = (pre, n = 3) => Array.from({ length: n }, (_, i) => ({ start: i * 2, end: i * 2 + 1.5, text: "", original: pre + " line " + i, spk: "", top: false }));
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
/* a fake model: "fa(<source>)" after a delay, with progress after every line */
const fakeTranslate = (delay, log) => async (texts, job, onProg) => {
  const out = [];
  for (let i = 0; i < texts.length; i++) { log && log.push(job.name + ":" + i); await tick(delay); out.push("fa(" + texts[i] + ")"); onProg(i + 1, texts.length); }
  return out;
};

test("createJob copies the cues: editing the job never changes the source array or its cue objects", () => {
  const src = cues("a"); src[0].tr = { en: "x" };
  const j = J.createJob({ key: "p:1", name: "a", segments: src });
  assert.notEqual(j.segments, src); assert.notEqual(j.segments[0], src[0]); assert.notEqual(j.segments[0].tr, src[0].tr);
  j.segments[0].text = "changed"; j.segments[0].tr.en = "y";
  assert.equal(src[0].text, ""); assert.equal(src[0].tr.en, "x");
  const shared = J.createJob({ segments: src, share: true });
  assert.equal(shared.segments, src, "the editor's own job keeps the very array");
  assert.ok(j.run && typeof j.run.tr === "object"); assert.equal(j.st, "wait"); assert.equal(j.total, 3);
});

test("prepareSource: source only in «text» moves to «original»; empty or target-language files are refused", () => {
  const a = [{ start: 0, end: 1, text: "Hello", original: "" }];
  assert.deepEqual(J.prepareSource(a), { ok: true, moved: 1 });
  assert.equal(a[0].original, "Hello"); assert.equal(a[0].text, "");
  const b = cues("b"); assert.deepEqual(J.prepareSource(b), { ok: true, moved: 0 });
  assert.equal(J.prepareSource([{ text: " ", original: "" }]).why, "empty");
  assert.equal(J.prepareSource([{ text: "سلام", original: "" }], () => true).why, "target");
});

test("two jobs translate at the same time, each only its own cues; the editor's array is left alone", async () => {
  const editor = cues("editor");
  const before = JSON.stringify(editor);
  const A = J.createJob({ key: "p:A", name: "A", segments: cues("A", 4) });
  const B = J.createJob({ key: "p:B", name: "B", segments: cues("B", 4) });
  const log = [], shown = [];
  const deps = { translate: fakeTranslate(5, log), fit: (t) => t.toUpperCase(), isShown: () => false, show: (j) => shown.push(j.name) };
  const [ra, rb] = await Promise.all([J.translateJob(A, deps), J.translateJob(B, deps)]);
  assert.ok(ra && rb);
  /* interleaved: B started before A finished */
  assert.ok(log.indexOf("B:0") < log.indexOf("A:3"), "jobs ran concurrently: " + log.join(","));
  A.segments.forEach((s, i) => assert.equal(s.text, "FA(A LINE " + i + ")"));
  B.segments.forEach((s, i) => assert.equal(s.text, "FA(B LINE " + i + ")"));
  assert.equal(JSON.stringify(editor), before, "editor untouched");
  assert.deepEqual(shown, []);
  assert.equal(A.st, "done"); assert.equal(A.lines, 4); assert.equal(A.done, 4);
});

test("only the job of the file the editor shows reaches the editor (board view, alt keys)", async () => {
  const board = new J.Board();
  const A = board.add(J.createJob({ key: "p:A", name: "A", segments: cues("A") }));
  const B = board.add(J.createJob({ key: "e:B", alt: ["p:B"], name: "B", segments: cues("B") }));
  board.setView(["p:B"]);
  assert.equal(board.find("p:B"), B); assert.ok(!board.isShown(A)); assert.ok(board.isShown(B));
  const shown = [];
  const deps = { translate: fakeTranslate(1), isShown: (j) => board.isShown(j), show: (j) => shown.push(j.name) };
  await Promise.all([J.translateJob(A, deps), J.translateJob(B, deps)]);
  assert.deepEqual(shown, ["B"]);
  board.setView("");
  assert.ok(!board.isShown(B));
  assert.ok(J.isFor(A, ["x", "p:A"])); assert.ok(!J.isFor(A, []));
});

test("a failing or cancelled job keeps its error and state; the other job still finishes", async () => {
  const A = J.createJob({ name: "A", segments: cues("A") }), B = J.createJob({ name: "B", segments: cues("B") });
  const bad = async () => { await tick(2); const e = new Error("x"); e.fa = "خطای سرور"; e.status = 500; throw e; };
  const cancel = async () => { const e = new Error("c"); e.status = -1; throw e; };
  const C = J.createJob({ name: "C", segments: cues("C") });
  const res = await Promise.all([J.translateJob(A, { translate: bad }), J.translateJob(B, { translate: fakeTranslate(1) }), J.translateJob(C, { translate: cancel })]);
  assert.deepEqual(res, [false, true, false]);
  assert.equal(A.st, "fail"); assert.equal(A.msg, "خطای سرور");
  assert.equal(C.st, "cancel"); assert.equal(B.st, "done");
  assert.ok(A.segments.every((s) => s.text === ""), "nothing written on failure");
});

test("runAll: never more than n at a time, a failure does not stop the rest, stop() ends before the next item", async () => {
  let live = 0, peak = 0;
  const res = await J.runAll([1, 2, 3, 4, 5, 6], 2, async (x) => { live++; peak = Math.max(peak, live); await tick(3); live--; if (x === 3) throw new Error("bad"); return x * 10; });
  assert.equal(peak, 2);
  assert.deepEqual(res.map((r) => r.ok), [true, true, false, true, true, true]);
  assert.equal(res[5].value, 60);
  let started = 0;
  const r2 = await J.runAll([1, 2, 3, 4], 1, async () => { started++; }, () => started >= 2);
  assert.equal(started, 2); assert.equal(r2.filter(Boolean).length, 2);
});

test("mergeInto fills only untranslated lines of an edited copy, matched by time and source", () => {
  const job = cues("s", 4).map((c) => ({ ...c, text: "ت " + c.original }));
  const editor = cues("s", 4);
  editor[1].text = "ترجمهٔ دستی";                         // the user translated this one meanwhile
  editor[2].start += 0.5;                                  // moved: no match
  editor.splice(3, 1, { start: 6, end: 6.7, text: "", original: "s line" }, { start: 6.7, end: 7.5, text: "", original: "3" }); // split
  editor.push({ start: 9, end: 10, text: "s line 0", original: "" }); // source only in text, but at another time
  const n = J.mergeInto(editor, job);
  assert.equal(n, 1);
  assert.equal(editor[0].text, "ت s line 0");
  assert.equal(editor[1].text, "ترجمهٔ دستی");
  assert.equal(editor[2].text, "");
  assert.equal(editor[3].text, ""); assert.equal(editor[4].text, "");
  const loose = [{ start: 0, end: 1.5, text: "s line 0", original: "" }];
  assert.equal(J.mergeInto(loose, job), 1);
  assert.deepEqual([loose[0].original, loose[0].text], ["s line 0", "ت s line 0"]);
});

test("applyTranslations: empty answers leave the line, fit is applied", () => {
  const s = cues("x");
  assert.equal(J.applyTranslations(s, ["  a ", "", null], (t) => "[" + t + "]"), 1);
  assert.deepEqual(s.map((c) => c.text), ["[a]", "", ""]);
});

test("index.html: generate() works on a job (no direct state.segments), the batch runs jobs, «شکستن» uses ZFE.splitPlan", () => {
  const html = readFileSync(join(root, "index.html"), "utf8");
  const g = html.slice(html.indexOf("        async function generate(opts) {"), html.indexOf("        function cleanSegments(list, total) {"));
  assert.ok(g.length > 1000);
  assert.ok(!/state\.segments/.test(g), "generate() reads and writes job.segments only");
  assert.ok(/opts\.job && !opts\.job\.ed\) return runJob\(/.test(g));
  assert.ok(/ZFJ\.runAll\(todo, SB\.par/.test(html));
  const sp = html.slice(html.indexOf("        function splitCue(i) {"), html.indexOf("        function cueEditBar(i) {"));
  assert.ok(/ZFE\.splitPlan\(/.test(sp));
  assert.ok(html.indexOf('<script src="zf-jobs.js"></script>') > 0);
  assert.ok(readFileSync(join(root, "sw.js"), "utf8").includes("'./zf-jobs.js'"));
  assert.ok(readFileSync(join(root, "scripts/copy-web.mjs"), "utf8").includes('"zf-jobs.js"'));
});
