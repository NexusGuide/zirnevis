// node --test tests/   — zf-net.js: job counter, upload watchdog, request deadline, key rotation, filter page, backup Base URLs, chunks
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const N = createRequire(import.meta.url)(join(root, "zf-net.js"));

/* a hand-driven clock and interval/timeout queue */
function fakeTime() {
  let t = 1000, id = 0;
  const iv = new Map(), to = new Map();
  return {
    now: () => t,
    setInterval: (fn, ms) => { iv.set(++id, { fn, ms, next: t + ms }); return id; },
    clearInterval: (h) => iv.delete(h),
    setTimeout: (fn, ms) => { to.set(++id, { fn, at: t + ms }); return id; },
    clearTimeout: (h) => to.delete(h),
    advance(ms) {
      const end = t + ms;
      while (t < end) {
        t = Math.min(end, t + 250);
        for (const [h, x] of [...iv]) if (iv.has(h) && t >= x.next) { x.next = t + x.ms; x.fn(); }
        for (const [h, x] of [...to]) if (t >= x.at) { to.delete(h); x.fn(); }
      }
    },
    intervals: () => iv.size
  };
}

test("holdSet: the service stays up until the last tag is released, across queue items", () => {
  const h = N.holdSet();
  assert.equal(h.add("queue"), true, "first tag starts the service");
  assert.equal(h.add("op"), false);
  assert.equal(h.del("op"), false, "item ended, queue still holds");
  assert.equal(h.add("tg"), false, "telegram upload between items");
  assert.equal(h.del("tg"), false);
  assert.equal(h.add("op"), false, "next item: no new start from the background");
  assert.equal(h.del("op"), false);
  assert.equal(h.del("queue"), true, "queue done → service may stop");
  assert.equal(h.del("queue"), false, "a second release is harmless");
  assert.equal(h.size(), 0);
  h.add("op"); h.add("op");
  assert.equal(h.del("op"), false, "tags are counted");
  assert.equal(h.del("op"), true);
  h.add("a"); h.add("b");
  assert.equal(h.clear(), true);
  assert.equal(h.has(), false);
});

test("stallWatch fires after no progress while uploading, not while progress keeps coming", () => {
  const ft = fakeTime(); const fired = [];
  const w = N.stallWatch({ stallMs: 60000, respMs: 0, now: ft.now, setInterval: ft.setInterval, clearInterval: ft.clearInterval, onStall: (k) => fired.push(k) });
  for (let i = 1; i <= 10; i++) { ft.advance(30000); w.progress(i * 1000); }
  assert.deepEqual(fired, [], "steady progress every 30 s never stalls");
  ft.advance(30000); w.progress(10000); /* same byte count again: not progress */
  ft.advance(31000);
  assert.deepEqual(fired, ["stall"]);
  assert.equal(ft.intervals(), 0, "timer cleared after firing");
  ft.advance(120000);
  assert.deepEqual(fired, ["stall"], "fires once");
});

test("stallWatch: after the last byte it waits respMs for the answer, then fires 'resp'", () => {
  const ft = fakeTime(); const fired = [];
  const w = N.stallWatch({ stallMs: 60000, respMs: 300000, now: ft.now, setInterval: ft.setInterval, clearInterval: ft.clearInterval, onStall: (k) => fired.push(k) });
  w.progress(5); w.sent();
  ft.advance(200000);
  assert.deepEqual(fired, [], "processing on the server is not a stall");
  ft.advance(101000);
  assert.deepEqual(fired, ["resp"]);
  const w2 = N.stallWatch({ stallMs: 60000, respMs: 300000, now: ft.now, setInterval: ft.setInterval, clearInterval: ft.clearInterval, onStall: (k) => fired.push("x" + k) });
  w2.sent(); ft.advance(1000); w2.stop(); ft.advance(400000);
  assert.deepEqual(fired, ["resp"], "stop() ends the watch");
  assert.equal(N.stallCheck({ phase: "up", lastAt: 0, stallMs: 0 }, 1e9), "", "stallMs 0 = off");
});

test("respWaitMs grows with the file and has a ceiling", () => {
  assert.equal(N.respWaitMs(0, true), 120000);
  assert.ok(N.respWaitMs(50 * 1048576, true) > N.respWaitMs(1048576, true));
  assert.equal(N.respWaitMs(1e12, true), 15 * 60000);
  assert.equal(N.respWaitMs(1e12, false), 60 * 60000);
});

test("timeoutFor: 10 min plus body time, 30 min at most", () => {
  assert.equal(N.timeoutFor({}), 600000);
  assert.equal(N.timeoutFor({ body: "x".repeat(32 * 1024 * 10) }), 610000);
  assert.equal(N.timeoutFor({ body: new Uint8Array(1e9) }), 1800000);
  assert.equal(N.timeoutFor({ body: new Blob(["abc"]) }), 601000);
  const fd = new FormData(); fd.append("file", new Blob([new Uint8Array(64 * 1024)])); fd.append("model", "whisper-1");
  assert.equal(N.bodyBytes(fd), 64 * 1024 + 9);
  assert.equal(N.timeoutFor({}, 60000), 60000);
});

test("withTimeout: deadline vs the caller's own cancel", () => {
  const ft = fakeTime();
  const t1 = N.withTimeout(null, 5000, ft);
  ft.advance(5000);
  assert.equal(t1.signal.aborted, true); assert.equal(t1.timedOut(), true);
  assert.equal(t1.signal.reason && t1.signal.reason.zfTimeout, true, "the reason is a timeout TypeError, not an AbortError");
  const parent = new AbortController();
  const t2 = N.withTimeout(parent.signal, 5000, ft);
  parent.abort();
  assert.equal(t2.signal.aborted, true); assert.equal(t2.timedOut(), false, "a cancel is not a timeout");
  const t3 = N.withTimeout(null, 5000, ft); t3.clear(); ft.advance(10000);
  assert.equal(t3.signal.aborted, false, "cleared deadline never fires");
  const pre = new AbortController(); pre.abort();
  assert.equal(N.withTimeout(pre.signal, 1000, ft).signal.aborted, true);
  const e = N.timeoutError(300000);
  assert.ok(e instanceof TypeError); assert.equal(e.zfTimeout, true); assert.match(e.message, /300 s/);
});

test("keyOf / swapKey: Bearer, x-goog-api-key, x-api-key and ?key=", () => {
  let h = { Authorization: "Bearer sk-a", "Content-Type": "application/json" };
  assert.deepEqual(N.keyOf("https://x/v1/chat", h), { where: "auth", name: "Authorization", key: "sk-a" });
  assert.equal(N.swapKey("https://x/v1/chat", h, "sk-b"), "https://x/v1/chat"); assert.equal(h.Authorization, "Bearer sk-b");
  h = { "Content-Type": "application/json", "x-goog-api-key": "AIza-1" };
  assert.equal(N.keyOf("https://g/v1beta/models/m:generateContent", h).key, "AIza-1");
  N.swapKey("https://g/v1beta/models/m:generateContent", h, "AIza-2"); assert.equal(h["x-goog-api-key"], "AIza-2");
  h = { "X-Api-Key": "k1" }; N.swapKey("u", h, "k2"); assert.equal(h["X-Api-Key"], "k2", "header names are case-insensitive");
  const u = "https://g/v1beta/models/m:generateContent?alt=sse&key=AIza%2B1&x=1";
  assert.equal(N.keyOf(u, {}).key, "AIza+1");
  assert.equal(N.swapKey(u, {}, "AIza/2"), "https://g/v1beta/models/m:generateContent?alt=sse&key=AIza%2F2&x=1");
  assert.equal(N.keyOf("https://g/x?key=", {}), null);
  assert.equal(N.keyOf("https://g/x", { Authorization: "Basic abc" }), null);
  const H = new Headers({ "x-goog-api-key": "a" }); N.swapKey("u", H, "b"); assert.equal(H.get("x-goog-api-key"), "b");
});

test("filterHit: the 10.10.34.x page, not real answers", () => {
  const page = '<html><head><meta http-equiv="Content-Type" content="text/html; charset=windows-1256"><title>M3-5</title></head><body><iframe src="http://10.10.34.34?type=Invalid Site&policy=MainPolicy " style="width: 100%; height: 100%" scrolling="no" marginwidth="0" marginheight="0" frameborder="0" vspace="0" hspace="0"></iframe></body></html>';
  assert.equal(N.filterHit(403, page), true);
  assert.equal(N.filterHit(200, page), true);
  assert.equal(N.filterHit(200, '<a href="https://peyvandha.ir">x</a>'), true);
  assert.equal(N.filterHit(0, "", "http://10.10.34.36/?type=x"), true);
  assert.equal(N.filterHit(200, '{"choices":[{"message":{"content":"10.10.34.34"}}]}'), false, "JSON that mentions the IP is a real answer");
  assert.equal(N.filterHit(404, "Not Found"), false);
  assert.equal(N.filterHit(502, "<html>Bad gateway</html>"), false);
  assert.equal(N.filterHit(200, "x".repeat(30000) + "10.10.34.34"), false);
  assert.match(N.FILTER_FA, /فیلتر/);
});

test("baseList / rebase: backup Base URLs", () => {
  assert.deepEqual(N.baseList("https://api.a.com/v1/", "https://b.workers.dev/v1, https://api.a.com/v1 ;\nhttps://c.ir/v1 junk"), ["https://api.a.com/v1", "https://b.workers.dev/v1", "https://c.ir/v1"]);
  assert.deepEqual(N.baseList("", ""), []);
  assert.equal(N.rebase("https://api.a.com/v1/chat/completions", "https://api.a.com/v1/", "https://b.dev/v1"), "https://b.dev/v1/chat/completions");
  assert.equal(N.rebase("https://other/x", "https://api.a.com/v1", "https://b.dev/v1"), "https://other/x");
});

test("chunks: plan, server offset, stable upload key", () => {
  const MB = 1048576;
  assert.equal(N.chunkSize(10 * MB), 4 * MB); assert.equal(N.chunkSize(100 * MB), 8 * MB); assert.equal(N.chunkSize(1000 * MB), 16 * MB);
  assert.deepEqual(N.nextChunk(0, 10, 4), { start: 0, end: 4 });
  assert.deepEqual(N.nextChunk(8, 10, 4), { start: 8, end: 10 });
  assert.equal(N.nextChunk(10, 10, 4), null);
  let off = 0, n = 0; for (let c; (c = N.nextChunk(off, 9 * MB + 5)); off = c.end) n++;
  assert.equal(n, 3); assert.equal(off, 9 * MB + 5);
  assert.equal(N.reconcile(5, 10), 5); assert.equal(N.reconcile(11, 10), 0); assert.equal(N.reconcile("x", 10), 0); assert.equal(N.reconcile(-1, 10), 0);
  const k = N.uploadKey("ep1.mp4", 123456, 1700000000000, "@ch");
  assert.equal(k, N.uploadKey("ep1.mp4", 123456, 1700000000000, "@ch"));
  assert.notEqual(k, N.uploadKey("ep1.mp4", 123457, 1700000000000, "@ch"));
  assert.notEqual(k, N.uploadKey("ep1.mp4", 123456, 1700000000000, "@other"));
  assert.match(k, /^[0-9a-z]{18,}$/);
});

test("outbox backoff and network classification", () => {
  assert.equal(N.backoffMs(1), 30000); assert.equal(N.backoffMs(3), 120000); assert.equal(N.backoffMs(20), 30 * 60000);
  assert.equal(N.outboxDue({ st: "wait", tries: 0 }, 0, true), true);
  assert.equal(N.outboxDue({ st: "wait", tries: 0 }, 0, false), false, "offline: wait for the network");
  assert.equal(N.outboxDue({ st: "fail", tries: 2, at2: 1000 }, 1000 + 59000, true), false);
  assert.equal(N.outboxDue({ st: "fail", tries: 2, at2: 1000 }, 1000 + 60000, true), true);
  assert.equal(N.outboxDue({ st: "hold", tries: 0 }, 0, true), false);
  assert.equal(N.netLost({ code: 0 }), true); assert.equal(N.netLost({ code: 400, desc: "Bad Request" }), false);
  assert.equal(N.netLost(new TypeError("Failed to fetch")), true);
});
