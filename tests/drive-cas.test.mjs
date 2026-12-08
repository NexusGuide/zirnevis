// node --test tests/ — compare-and-swap cloud write (zf-sync.js casWrite) and the Google Drive backend (driveStore),
// against a fake Drive v3 served by a mocked fetch: If-Match / 412, headRevisionId, the revision list, races in the gap
// between the check and the write, two devices writing at once, bounded retries with backoff.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const S = createRequire(import.meta.url)(join(root, "zf-sync.js"));
const FILE = "zirnevis-sync.json";

/* ---------- a tiny fake of the Drive v3 endpoints the app uses ---------- */
function fakeDrive(opt) {
  opt = opt || {};
  const srv = { files: [], n: 0, honorIfMatch: opt.honorIfMatch !== false, etagStyle: opt.etagStyle || "rev", calls: [], hooks: {} };
  const rid = () => "r" + (++srv.n);
  const fid = () => "f" + (++srv.n);
  const byId = (id) => srv.files.find((f) => f.id === id);
  const head = (f) => f.revs[f.revs.length - 1];
  const etag = (f) => (srv.etagStyle === "rev" ? '"' + head(f).id + '"' : '"meta-' + f.version + '"');
  srv.write = (id, body) => { const f = byId(id); f.revs.push({ id: rid(), body }); f.version++; return f; };
  srv.create = (body) => { const f = { id: fid(), name: FILE, created: ++srv.n, version: 1, revs: [{ id: rid(), body }] }; srv.files.push(f); return f; };
  srv.content = () => JSON.parse(head(srv.files[0]).body);
  const res = (status, obj, headers) => new Response(obj == null ? "" : typeof obj === "string" ? obj : JSON.stringify(obj), { status, headers: Object.assign({ "Content-Type": "application/json" }, headers || {}) });
  srv.fetch = async (url, init) => {
    init = init || {};
    const u = new URL(url), m = (init.method || "GET").toUpperCase(), h = init.headers || {};
    srv.calls.push({ m, path: u.pathname, ifMatch: h["If-Match"] || null });
    let p = u.pathname.replace(/^\/(upload\/)?drive\/v3\/files/, "");
    if (m === "GET" && p === "") {
      const files = srv.files.slice().sort((a, b) => a.created - b.created).map((f) => ({ id: f.id, name: f.name, createdTime: String(f.created) }));
      return res(200, { files });
    }
    let mm;
    if ((mm = /^\/([^/]+)\/revisions\/([^/]+)$/.exec(p))) {
      const f = byId(mm[1]); const r = f && f.revs.find((x) => x.id === decodeURIComponent(mm[2]));
      return r ? res(200, r.body) : res(404, { error: "nf" });
    }
    if ((mm = /^\/([^/]+)\/revisions$/.exec(p))) {
      const f = byId(mm[1]); if (!f) return res(404, {});
      const size = +u.searchParams.get("pageSize") || 2, start = +(u.searchParams.get("pageToken") || 0);
      const page = f.revs.slice(start, start + Math.min(size, 2)); /* pages of two, to exercise nextPageToken */
      const next = start + page.length < f.revs.length ? String(start + page.length) : undefined;
      return res(200, { revisions: page.map((r) => ({ id: r.id })), nextPageToken: next });
    }
    if ((mm = /^\/([^/]+)$/.exec(p))) {
      const f = byId(mm[1]);
      if (m === "DELETE") { srv.files = srv.files.filter((x) => x !== f); return res(204, null); }
      if (!f) return res(404, { error: "nf" });
      if (m === "GET" && u.searchParams.get("alt") === "media") return res(200, head(f).body);
      if (m === "GET") return res(200, { version: String(f.version), headRevisionId: head(f).id }, { ETag: etag(f) });
      if (m === "PATCH") {
        if (srv.hooks.beforePatch) { const k = srv.hooks.beforePatch; srv.hooks.beforePatch = null; await k(); }
        if (srv.honorIfMatch && h["If-Match"] && h["If-Match"] !== etag(f)) return res(412, { error: "precondition" });
        srv.write(f.id, init.body);
        return res(200, { version: String(f.version), headRevisionId: head(f).id }, { ETag: etag(f) });
      }
    }
    if (m === "POST" && p === "") {
      const bd = /boundary=(.+)$/.exec(h["Content-Type"])[1];
      const parts = init.body.split("--" + bd).map((x) => x.split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, ""));
      if (srv.hooks.beforeCreate) { const k = srv.hooks.beforeCreate; srv.hooks.beforeCreate = null; await k(); }
      const f = srv.create(parts[2]);
      return res(200, { id: f.id, version: "1", headRevisionId: head(f).id });
    }
    return res(400, { error: "unhandled " + m + " " + p });
  };
  return srv;
}
/* the page's call(): throws with .status when the response is not ok */
const caller = (srv) => async (url, init) => { const r = await srv.fetch(url, init); if (!r.ok) { const e = new Error("drive " + r.status); e.status = r.status; throw e; } return r; };
const meta = (d, ver) => { Object.defineProperty(d, "__ver", { value: ver || "", enumerable: false, configurable: true }); return d; };
/* one device: a set of items; a payload carries them all */
function device(srv, name) {
  const dev = { name, items: new Set(), rev: 0, st: { fileId: "" } };
  dev.b = S.driveStore({ call: caller(srv), file: FILE, meta, state: dev.st });
  dev.build = () => ({ rev: dev.rev + 1, device: name, items: [...dev.items].sort() });
  dev.merge = async (cur) => { (cur.items || []).forEach((x) => dev.items.add(x)); dev.rev = Math.max(dev.rev, +cur.rev || 0); };
  dev.write = (seen, extra) => S.casWrite(dev.b, Object.assign({ seen, build: dev.build, merge: dev.merge, sleep: async () => {}, delay: () => 0 }, extra || {})).then((w) => { dev.rev = w.o.rev; return w; });
  return dev;
}
const seenOf = (d) => (d ? { ver: d.__ver, rev: d.rev } : null);

/* ---------- casWrite on its own ---------- */
test("casWrite: an unconditional write goes straight through", async () => {
  let puts = 0;
  const w = await S.casWrite({ put: async (o, seen) => { puts++; assert.equal(seen, null); return { ver: "v1" }; } }, { build: () => ({ rev: 1 }) });
  assert.equal(puts, 1); assert.equal(w.retries, 0); assert.equal(w.r.ver, "v1");
});

test("casWrite: the cloud moved since the read → re-read, merge, back off, write again", async () => {
  const cloud = { ver: "v2", rev: 2, items: ["theirs"] }, merged = [], waits = [];
  const b = {
    head: async () => ({ ver: cloud.ver, rev: cloud.rev }),
    get: async () => Object.assign(meta({ rev: cloud.rev, items: cloud.items.slice() }, cloud.ver)),
    put: async (o, seen) => { assert.equal(seen.ver, cloud.ver); cloud.ver = "v3"; cloud.rev = o.rev; cloud.items = o.items; return { ver: "v3" }; }
  };
  const local = ["mine"];
  const w = await S.casWrite(b, {
    seen: { ver: "v1", rev: 1 },
    build: () => ({ rev: 3, items: local.slice().sort() }),
    merge: async (cur, why) => { merged.push(why.kind); cur.items.forEach((x) => local.includes(x) || local.push(x)); },
    sleep: async (ms) => { waits.push(ms); }, delay: (n) => n * 100
  });
  assert.deepEqual(merged, ["moved"]); assert.deepEqual(waits, [100]);
  assert.deepEqual(cloud.items, ["mine", "theirs"]); assert.equal(w.retries, 1);
});

test("casWrite: retries are bounded and end in a race error (409)", async () => {
  let puts = 0, waits = 0;
  const b = { put: async () => { puts++; return { conflict: true }; }, get: async () => meta({ rev: 1 }, "vX") };
  await assert.rejects(S.casWrite(b, { seen: null, tries: 3, build: () => ({ rev: 1 }), sleep: async () => { waits++; } }), (e) => e.race === true && e.status === 409 && e.log.length === 4);
  assert.equal(puts, 4); assert.equal(waits, 3);
});

test("casWrite: a write that raced is merged from the missed copy and written on top of our own", async () => {
  const seenArgs = []; let n = 0;
  const b = {
    put: async (o, seen) => { seenArgs.push(seen); n++; return n === 1 ? { ver: "mine1", raced: true, missed: "theirs" } : { ver: "mine2" }; },
    getAt: async (v) => { assert.equal(v, "theirs"); return meta({ rev: 5, items: ["t"] }, v); }
  };
  let got = null;
  const w = await S.casWrite(b, { seen: { ver: "old", rev: 4 }, build: () => ({ rev: 6 }), merge: async (c) => { got = c; }, sleep: async () => {} });
  assert.deepEqual(got.items, ["t"]);
  assert.deepEqual(seenArgs[1], { ver: "mine1", rev: 6 });
  assert.equal(w.r.ver, "mine2");
});

test("backoff grows, is capped and jittered", () => {
  for (let i = 0; i < 50; i++) {
    const a = S.backoff(1, 400, 8000), b = S.backoff(3, 400, 8000), c = S.backoff(20, 400, 8000);
    assert.ok(a >= 200 && a <= 400); assert.ok(b >= 800 && b <= 1600); assert.ok(c >= 4000 && c <= 8000);
  }
});

/* ---------- the Drive backend ---------- */
test("drive: first write creates the file, the next one is conditional (If-Match on the read revision)", async () => {
  const srv = fakeDrive(), A = device(srv, "A");
  A.items.add("a1");
  await A.write(null);
  assert.equal(srv.files.length, 1); assert.deepEqual(srv.content().items, ["a1"]);
  const cur = await A.b.get();
  A.items.add("a2");
  await A.write(seenOf(cur));
  const patch = srv.calls.filter((c) => c.m === "PATCH");
  assert.equal(patch.length, 1); assert.equal(patch[0].ifMatch, '"' + cur.__ver + '"');
  assert.deepEqual(srv.content().items, ["a1", "a2"]);
});

test("drive: another device wrote between our check and our write → 412 → merge and retry; nothing is lost", async () => {
  const srv = fakeDrive(), A = device(srv, "A"), B = device(srv, "B");
  A.items.add("a"); await A.write(null);
  const seenA = seenOf(await A.b.get()), curB = await B.b.get();
  await B.merge(curB);
  B.items.add("b");
  srv.hooks.beforePatch = async () => { await B.write(seenOf(curB)); }; /* B lands in A's gap */
  A.items.add("a2");
  const w = await A.write(seenA);
  assert.equal(w.retries, 1); assert.deepEqual(w.log, ["precondition"]);
  assert.deepEqual(srv.content().items, ["a", "a2", "b"]);
});

test("drive: If-Match ignored by the server → the revision list catches the race after the write", async () => {
  const srv = fakeDrive({ honorIfMatch: false }), A = device(srv, "A"), B = device(srv, "B");
  A.items.add("a"); await A.write(null);
  const seenA = seenOf(await A.b.get()), curB = await B.b.get();
  await B.merge(curB); B.items.add("b");
  srv.hooks.beforePatch = async () => { await B.write(seenOf(curB)); };
  A.items.add("a2");
  const w = await A.write(seenA);
  assert.deepEqual(w.log, ["raced"]);
  assert.deepEqual(srv.content().items, ["a", "a2", "b"]);
});

test("drive: a 412 while the revision did not move (unusable ETag) drops If-Match instead of looping", async () => {
  const srv = fakeDrive({ etagStyle: "meta" }), A = device(srv, "A");
  A.items.add("a"); await A.write(null);
  const cur = await A.b.get();
  /* a metadata-only change lands right before the write: the ETag differs from the one read, the content revision does not */
  srv.hooks.beforePatch = async () => { srv.files[0].version += 7; };
  A.items.add("a2");
  const w = await A.write(seenOf(cur));
  assert.equal(w.retries, 0); assert.equal(A.b._ifMatch(), false);
  assert.deepEqual(srv.content().items, ["a", "a2"]);
});

test("drive: the cloud copy moved before our check → merged before the write, no If-Match needed", async () => {
  const srv = fakeDrive(), A = device(srv, "A"), B = device(srv, "B");
  A.items.add("a"); await A.write(null);
  const seenA = seenOf(await A.b.get());
  await B.merge(await B.b.get()); B.items.add("b"); await B.write(seenOf(await B.b.get()));
  A.items.add("a2");
  const w = await A.write(seenA);
  assert.deepEqual(w.log, ["moved"]);
  assert.deepEqual(srv.content().items, ["a", "a2", "b"]);
});

test("drive: two devices hammering the same file concurrently never lose an item", async () => {
  for (const honorIfMatch of [true, false]) {
    const srv = fakeDrive({ honorIfMatch }), A = device(srv, "A"), B = device(srv, "B");
    A.items.add("seed"); await A.write(null);
    const run = async (D, k) => {
      for (let i = 0; i < 6; i++) {
        const cur = await D.b.get(); await D.merge(cur);
        D.items.add(D.name + i);
        await new Promise((r) => setTimeout(r, (i * 7 + k) % 3));
        await D.write(seenOf(cur), { tries: 20, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), delay: () => Math.floor(Math.random() * 3) });
      }
    };
    await Promise.all([run(A, 0), run(B, 1)]);
    const want = ["seed", ...[0, 1, 2, 3, 4, 5].flatMap((i) => ["A" + i, "B" + i])].sort();
    assert.deepEqual(srv.content().items, want, "honorIfMatch=" + honorIfMatch);
  }
});

test("drive: two devices create the file at once → the oldest file wins, ours is merged into it and deleted", async () => {
  const srv = fakeDrive(), A = device(srv, "A"), B = device(srv, "B");
  B.items.add("b");
  srv.hooks.beforeCreate = async () => { await B.write(null); };
  A.items.add("a");
  const w = await A.write(null);
  assert.deepEqual(w.log, ["precondition"]);
  assert.equal(srv.files.length, 1);
  assert.deepEqual(srv.content().items, ["a", "b"]);
});

test("drive: the file was deleted elsewhere → the write creates it again", async () => {
  const srv = fakeDrive(), A = device(srv, "A");
  A.items.add("a"); await A.write(null);
  const cur = await A.b.get();
  srv.files = [];
  A.items.add("a2");
  const w = await A.write(seenOf(cur));
  assert.equal(srv.files.length, 1); assert.deepEqual(srv.content().items, ["a", "a2"]);
  assert.equal(w.retries, 0);
});

test("drive: getAt reads an older revision, head reports headRevisionId", async () => {
  const srv = fakeDrive(), A = device(srv, "A");
  A.items.add("a"); await A.write(null);
  const first = srv.files[0].revs[0].id;
  A.items.add("a2"); await A.write(seenOf(await A.b.get()));
  const old = await A.b.getAt(first);
  assert.deepEqual(old.items, ["a"]); assert.equal(old.__ver, first);
  assert.equal((await A.b.head()).ver, srv.files[0].revs[1].id);
  assert.deepEqual(await A.b.revisions(srv.files[0].id), srv.files[0].revs.map((r) => r.id));
});
