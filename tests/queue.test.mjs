// node --test tests/ — «صف پردازش» kept in IndexedDB (zf-queue.js): records survive a restart, a job that was running
// is never dropped (resumable «متوقف» or a clear «خطا»), big files come back as «فایل باید دوباره انتخاب شود» and are
// attached again by name + size, finished items and their kept files are cleaned up. The logic runs on memoryBackend();
// the real IndexedDB backend is also run against fake-indexeddb when that package is installed (skipped otherwise).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const Q = require(join(root, "zf-queue.js"));
const MB = 1048576;

function file(name, size) { return { name, size, type: "video/mp4", lastModified: 1700000000000 }; }
function item(name, size, extra) { return Object.assign({ file: file(name, size), epId: "e-" + name, st: "wait", msg: "" }, extra || {}); }

test("save → load: the queue comes back in order with its files (small ones kept in the store)", async () => {
  const be = Q.memoryBackend(), st = Q.createStore(be);
  const queue = [item("S01E01.mp4", 50 * MB), item("S01E02.mp4", 60 * MB), item("S01E03.mkv", 70 * MB, { kind: "hs", cfg: { engine: "ocr", lang: "fa" } })];
  await st.save(queue, 1000);
  assert.equal(Object.keys(be.rec).length, 3);
  assert.equal(Object.keys(be.blobs).length, 3, "small files are written once into the blob store");
  queue.forEach((q) => assert.ok(q.id && q.keep));
  const res = await Q.createStore(be).load();
  assert.equal(res.items.length, 3);
  assert.deepEqual(res.items.map((q) => q.file.name), ["S01E01.mp4", "S01E02.mp4", "S01E03.mkv"]);
  assert.deepEqual(res.items.map((q) => q.st), ["wait", "wait", "wait"]);
  assert.equal(res.items[2].kind, "hs");
  assert.deepEqual(res.items[2].cfg, { engine: "ocr", lang: "fa" });
  assert.equal(res.interrupted, 0);
  assert.equal(res.held, 0);
});

test("a job that was running when the app died is resumable (normal) or a clear failure (extraction), never dropped", async () => {
  const be = Q.memoryBackend(), st = Q.createStore(be);
  const queue = [item("a.mp4", 10 * MB, { st: "done", msg: "۱۲۰ زیرنویس" }), item("b.mp4", 10 * MB, { st: "run" }), item("c.mp4", 10 * MB, { st: "run", kind: "hs", cfg: {} }), item("d.mp4", 10 * MB)];
  await st.save(queue);
  const res = await Q.createStore(be).load();
  assert.equal(res.interrupted, 2);
  assert.deepEqual(res.items.map((q) => q.file.name), ["b.mp4", "c.mp4", "d.mp4"], "the finished one is not brought back");
  assert.equal(res.items[0].st, "paused");
  assert.equal(res.items[0].msg, Q.MSG_RUN_CUT);
  assert.match(res.items[0].msg, /ادامهٔ صف/);
  assert.equal(res.items[1].st, "fail");
  assert.equal(res.items[1].msg, Q.MSG_HS_CUT);
  assert.equal(res.items[2].st, "wait");
  assert.ok(!be.rec[queue[0].id] && !be.blobs[queue[0].id], "the finished record and its kept file are deleted on load");
});

test("big files are not copied into the store; after a restart they wait to be picked again and go back in place", async () => {
  const be = Q.memoryBackend(), st = Q.createStore(be, { blobMax: 100 * MB, blobTotal: 150 * MB });
  const queue = [item("e1.mp4", 80 * MB), item("e2.mp4", 90 * MB), item("e3.mp4", 900 * MB, { st: "paused" })];
  await st.save(queue);
  assert.ok(be.blobs[queue[0].id], "first small file kept");
  assert.ok(!be.blobs[queue[1].id], "second one would pass the total budget");
  assert.ok(!be.blobs[queue[2].id], "too big for the store");
  const res = await Q.createStore(be).load();
  assert.equal(res.held, 2);
  const [a, b, c] = res.items;
  assert.equal(a.st, "wait");
  assert.ok(a.file);
  assert.deepEqual([b.st, c.st], ["hold", "hold"]);
  assert.equal(b.msg, Q.MSG_HOLD);
  assert.equal(b.file, null);
  assert.equal(b.meta.name, "e2.mp4");
  // a file with the same name but another size is not taken for it
  assert.equal(Q.matchHeld(res.items, file("e3.mp4", 1)), null);
  const f3 = file("e3.mp4", 900 * MB), h = Q.matchHeld(res.items, f3);
  assert.equal(h, c);
  Q.reattach(h, f3);
  assert.equal(c.st, "paused", "goes back to the state it had");
  assert.equal(c.file, f3);
  Q.reattach(Q.matchHeld(res.items, file("e2.mp4", 90 * MB)), file("e2.mp4", 90 * MB));
  assert.equal(b.st, "wait");
});

test("a held item stays held (with its earlier state) across a second restart", async () => {
  const be = Q.memoryBackend();
  await Q.createStore(be, { blobMax: 1 }).save([item("x.mp4", 10 * MB, { st: "paused" })]);
  const st2 = Q.createStore(be, { blobMax: 1 }), r1 = await st2.load();
  assert.equal(r1.items[0].st, "hold");
  await st2.save(r1.items);
  const r2 = await Q.createStore(be, { blobMax: 1 }).load();
  assert.equal(r2.items[0].st, "hold");
  Q.reattach(r2.items[0], file("x.mp4", 10 * MB));
  assert.equal(r2.items[0].st, "paused");
});

test("removed and finished items lose their records and kept files; blobs are written only once", async () => {
  const be = Q.memoryBackend(), st = Q.createStore(be);
  let writes = 0;
  const put = be.putBlob; be.putBlob = async (id, b) => { writes++; return put(id, b); };
  const queue = [item("1.mp4", MB), item("2.mp4", MB), item("3.mp4", MB)];
  await st.save(queue);
  await st.save(queue);
  assert.equal(writes, 3, "the second save does not copy the files again");
  const [one, two] = queue;
  two.st = "done";
  await st.save(queue);
  assert.ok(!be.blobs[two.id], "a done item's kept file is dropped right away");
  assert.ok(be.rec[two.id], "its record stays (finished) until the next load");
  queue.splice(0, 1);
  await st.save(queue);
  assert.ok(!be.rec[one.id] && !be.blobs[one.id], "a removed item is deleted");
  const res = await Q.createStore(be).load();
  assert.deepEqual(res.items.map((q) => q.file.name), ["3.mp4"]);
});

test("a failing blob write keeps the record (the item just has to be picked again later)", async () => {
  const be = Q.memoryBackend(), errs = [];
  be.fail.putBlob = new Error("QuotaExceededError");
  const st = Q.createStore(be, { onError: (e) => errs.push(e) }), q = item("big.mp4", 5 * MB);
  await st.save([q]);
  assert.equal(errs.length, 1);
  assert.equal(q.keep, false);
  assert.equal(be.rec[q.id].keep, false);
  delete be.fail.putBlob;
  const res = await Q.createStore(be).load();
  assert.equal(res.items[0].st, "hold");
});

test("records hold nothing structured clone could refuse (no File, functions dropped from cfg)", () => {
  const r = Q.toRecord({ id: "q1", file: file("a.mp4", 3), epId: "e", st: "wait", msg: "x".repeat(500), kind: "hs", cfg: { a: 1, f: function () {} } }, 4, 99);
  assert.deepEqual(r.cfg, { a: 1 });
  assert.equal(r.pos, 4);
  assert.equal(r.msg.length, 300);
  assert.equal(r.name, "a.mp4");
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(r))), JSON.stringify(r));
});

test("planKeep respects the per-file cap and the total budget", () => {
  const qs = [item("a", 300 * MB), item("b", 500 * MB), item("c", 300 * MB), item("d", 300 * MB), item("e", 400 * MB)];
  qs.forEach((q, i) => { q.id = "i" + i; });
  const plan = Q.planKeep(qs, 400 * MB, 1000 * MB);
  assert.deepEqual(Object.keys(plan), ["i0", "i2", "i3"]);
});

/* the real IndexedDB backend, when fake-indexeddb is installed (npm i --no-save fake-indexeddb) */
let fake = null;
try { fake = require(process.env.FAKE_IDB_DIR || "fake-indexeddb"); } catch (e) { fake = null; }
test("idbBackend on fake-indexeddb: the same round trip through real IndexedDB transactions", { skip: !fake && "fake-indexeddb not installed" }, async () => {
  const idb = fake.indexedDB || fake.default;
  const name = "zf-queue-test-" + Date.now();
  const st = Q.createStore(Q.idbBackend(idb, name));
  const queue = [item("r1.mp4", 2 * MB, { st: "run" }), item("r2.mp4", 2 * MB)];
  await st.save(queue);
  const res = await Q.createStore(Q.idbBackend(idb, name)).load();
  assert.deepEqual(res.items.map((q) => [q.file.name, q.st]), [["r1.mp4", "paused"], ["r2.mp4", "wait"]]);
  queue.pop();
  await st.save(queue);
  const res2 = await Q.createStore(Q.idbBackend(idb, name)).load();
  assert.equal(res2.items.length, 1);
});
