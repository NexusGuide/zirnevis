// node --test tests/ — sync merge logic (zf-sync.js): tombstones, id matching, line-level three-way merge, diff, versions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const S = createRequire(import.meta.url)(join(root, "zf-sync.js"));
const clone = (x) => JSON.parse(JSON.stringify(x));

const cue = (start, text, original) => ({ start, end: start + 1, text, original: original || "", spk: "", top: false });
const ep = (id, num, updated, segs) => ({ id, season: 1, num, title: "", updated, data: { segments: segs || [] } });
const ser = (id, name, eps, mt) => ({ id, name, mt: mt || 0, glossary: "", seasons: [1], episodes: eps });

test("a deleted episode does not come back from the other device", () => {
  const local = { series: [ser("s1", "Show", [ep("e1", 1, 100)])], tomb: { "e:e2": 500 } };
  const remote = { series: [ser("s1", "Show", [ep("e1", 1, 100), ep("e2", 2, 200)])] };
  const r = S.mergeLib(local, remote, { now: 1000 });
  assert.deepEqual(r.series[0].episodes.map((e) => e.id), ["e1"]);
  assert.equal(r.tomb["e:e2"], 500);
  assert.ok(r.report.removed.length === 0 || r.report.removed.every((x) => /Show/.test(x)));
});

test("an episode edited after it was deleted elsewhere survives (edit wins over an older delete)", () => {
  const local = { series: [ser("s1", "Show", [])], tomb: { "e:e2": 100 } };
  const remote = { series: [ser("s1", "Show", [ep("e2", 2, 300)])] };
  const r = S.mergeLib(local, remote, { now: 1000 });
  assert.deepEqual(r.series[0].episodes.map((e) => e.id), ["e2"]);
});

test("a deleted series stays deleted, unless it holds the episode open here", () => {
  const remote = { series: [ser("s1", "Show", [ep("e1", 1, 100)]), ser("s2", "Other", [ep("e9", 1, 100)])] };
  const local = { series: [ser("s2", "Other", [ep("e9", 1, 100)])], tomb: { "s:s1": 900, "e:e1": 900 } };
  assert.deepEqual(S.mergeLib(local, remote, { now: 1000 }).series.map((s) => s.id), ["s2"]);
  const l2 = { series: [ser("s1", "Show", [ep("e1", 1, 100)])], tomb: { "s:s1": 900 } };
  assert.deepEqual(S.mergeLib(l2, { series: [] }, { keep: ["e1"], now: 1000 }).series.map((s) => s.id), ["s1"]);
});

test("a renamed series is matched by id: no duplicate, the newer name wins", () => {
  const local = { series: [ser("s1", "Old name", [ep("e1", 1, 100)], 10)] };
  const remote = { series: [ser("s1", "New name", [ep("e1", 1, 100)], 20)] };
  const r = S.mergeLib(local, remote, { now: 1000 });
  assert.equal(r.series.length, 1);
  assert.equal(r.series[0].name, "New name");
  const r2 = S.mergeLib(remote, local, { now: 1000 });
  assert.equal(r2.series.length, 1);
  assert.equal(r2.series[0].name, "New name");
});

test("series made on two devices with different ids still meet by name; episodes by season + number", () => {
  const local = { series: [ser("a", "Show", [ep("x1", 1, 100)])] };
  const remote = { series: [ser("b", "show", [ep("y1", 1, 200, [cue(1, "r")]), ep("y2", 2, 50)])] };
  const r = S.mergeLib(local, remote, { now: 1000 });
  assert.equal(r.series.length, 1);
  assert.equal(r.series[0].id, "a");
  assert.deepEqual(r.series[0].episodes.map((e) => [e.id, e.num, e.updated]), [["x1", 1, 200], ["y2", 2, 50]]);
});

test("the episode open on this device is never replaced", () => {
  const local = { series: [ser("s1", "Show", [ep("e1", 1, 100, [cue(1, "local")])])] };
  const remote = { series: [ser("s1", "Show", [ep("e1", 1, 900, [cue(1, "remote")])])] };
  const r = S.mergeLib(local, remote, { keep: ["e1"], now: 1000 });
  assert.equal(r.series[0].episodes[0].data.segments[0].text, "local");
  assert.equal(r.report.kept.length, 1);
});

test("line-level merge: both devices edited different lines of one episode → both edits kept", () => {
  const base = [cue(1, "یک", "one"), cue(2, "دو", "two"), cue(3, "سه", "three"), cue(4, "چهار", "four")];
  const local = clone(base); local[0].text = "یکِ اینجا"; local.splice(3, 1); /* edit line 1, delete line 4 */
  const remote = clone(base); remote[2].text = "سهِ ابر"; remote.push(cue(5, "پنج", "five")); /* edit line 3, add line 5 */
  const m = S.mergeCues(base, local, remote, "local");
  assert.deepEqual(m.cues.map((c) => c.text), ["یکِ اینجا", "دو", "سهِ ابر", "پنج"]);
  assert.equal(m.stats.conflicts, 0);
});

test("line-level merge: the same line changed differently → the preferred side, reported", () => {
  const base = [cue(1, "a", "A"), cue(2, "b", "B")];
  const local = clone(base); local[1].text = "local-b";
  const remote = clone(base); remote[1].text = "remote-b";
  const m = S.mergeCues(base, local, remote, "remote");
  assert.deepEqual(m.cues.map((c) => c.text), ["a", "remote-b"]);
  assert.equal(m.conflicts.length, 1);
  assert.deepEqual([m.conflicts[0].local, m.conflicts[0].remote], ["local-b", "remote-b"]);
});

test("line-level merge: deleted on one side, edited on the other → the edit stays", () => {
  const base = [cue(1, "a", "A"), cue(2, "b", "B")];
  const local = [clone(base[0])];
  const remote = clone(base); remote[1].text = "edited";
  const m = S.mergeCues(base, local, remote);
  assert.deepEqual(m.cues.map((c) => c.text), ["a", "edited"]);
  assert.equal(m.stats.conflicts, 1);
});

test("line-level merge without a base: union, equal lines once", () => {
  const a = [cue(1, "a", "A"), cue(2, "b", "B")];
  const b = [cue(1, "a", "A"), cue(3, "c", "C")];
  const m = S.mergeCues(null, a, b);
  assert.deepEqual(m.cues.map((c) => c.text), ["a", "b", "c"]);
});

test("mergeLib with lines: an episode changed on both devices is merged cue by cue against the base", () => {
  const baseSegs = [cue(1, "one", "1"), cue(2, "two", "2")];
  const base = { series: [ser("s1", "Show", [ep("e1", 1, 100, baseSegs)])] };
  const l = clone(base.series[0].episodes[0]); l.updated = 200; l.data.segments[0].text = "ONE";
  const r = clone(base.series[0].episodes[0]); r.updated = 300; r.data.segments[1].text = "TWO";
  const out = S.mergeLib({ series: [ser("s1", "Show", [l])] }, { series: [ser("s1", "Show", [r])] }, { base, lines: true, now: 1000 });
  assert.deepEqual(out.series[0].episodes[0].data.segments.map((c) => c.text), ["ONE", "TWO"]);
  assert.equal(out.report.merged.length, 1);
  /* without lines the newer episode wins whole (as before) */
  const plain = S.mergeLib({ series: [ser("s1", "Show", [clone(l)])] }, { series: [ser("s1", "Show", [clone(r)])] }, { now: 1000 });
  assert.deepEqual(plain.series[0].episodes[0].data.segments.map((c) => c.text), ["one", "TWO"]);
});

test("align handles large lists (prefix / suffix trimmed) and keeps order", () => {
  const A = [], B = [];
  for (let i = 0; i < 3000; i++) { A.push(cue(i, "t" + i, "o" + i)); B.push(cue(i, "t" + i, "o" + i)); }
  B.splice(1500, 1); B.splice(10, 0, cue(10.5, "new", "new"));
  const p = S.align(A, B);
  assert.equal(p.length, 2999);
  for (let k = 1; k < p.length; k++) assert.ok(p[k][0] > p[k - 1][0] && p[k][1] > p[k - 1][1]);
});

test("diffLib lists what differs, including deletions and changed lines", () => {
  const local = { series: [ser("s1", "Show", [ep("e1", 1, 100, [cue(1, "a", "A")]), ep("e3", 3, 100)])], tomb: { "e:e2": 50 } };
  const remote = { series: [ser("s1", "Show!", [ep("e1", 1, 200, [cue(1, "b", "A")]), ep("e2", 2, 10)]), ser("s9", "New", [])] };
  const rows = S.diffLib(local, remote);
  const what = rows.map((r) => r.kind + ":" + r.what).sort();
  assert.deepEqual(what, ["episode:deleted-here", "episode:newer-there", "episode:only-here", "series:only-there", "series:renamed"].sort());
  const ch = rows.find((r) => r.what === "newer-there");
  assert.equal(ch.cues.changed, 1);
  assert.deepEqual([ch.cues.samples[0].a, ch.cues.samples[0].b], ["a", "b"]);
});

test("tombstones: merge keeps the latest time, prune drops very old ones", () => {
  const t = S.tombMerge({ "e:a": 5, "e:b": 1 }, { "e:a": 3, "s:c": 9 });
  assert.deepEqual(t, { "e:a": 5, "e:b": 1, "s:c": 9 });
  const now = 1e12;
  assert.deepEqual(S.tombPrune({ "e:old": now - S.TOMB_KEEP - 1, "e:new": now - 1 }, now), { "e:new": now - 1 });
});

test("version check: a cloud copy that moved since we read it is detected", () => {
  assert.equal(S.moved({ ver: "abc", rev: 3 }, { ver: "abc" }), false);
  assert.equal(S.moved({ ver: "abc", rev: 3 }, { ver: "def" }), true);
  assert.equal(S.moved({ ver: "", rev: 3 }, { rev: 4 }), true);
  assert.equal(S.moved(null, { ver: "x" }), true);   /* we saw nothing, now there is a copy */
  assert.equal(S.moved(null, null), false);
  assert.equal(S.moved({ ver: "a" }, null), false);   /* gone: writing creates it again */
  assert.equal(S.nextRev({ rev: 7 }), 8);
  assert.equal(S.nextRev(null), 1);
});

test("old payloads without tomb / mt / rev still merge as before", () => {
  const local = { series: [{ id: "s1", name: "Show", seasons: [], episodes: [{ id: "e1", season: 0, num: 1, updated: 10, data: null }] }] };
  const remote = { series: [{ id: "s1", name: "Show", seasons: [2], episodes: [{ id: "e1", season: 0, num: 1, updated: 20, data: { segments: [] } }] }] };
  const r = S.mergeLib(local, remote);
  assert.equal(r.series[0].episodes[0].updated, 20);
  assert.deepEqual(r.series[0].seasons, [2]);
  assert.deepEqual(r.tomb, {});
});
