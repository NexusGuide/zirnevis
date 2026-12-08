// node --test tests/   — zf-botapi.js: connection code, API client (mock server through an injected fetch), resumable upload
// after a dropped link and after a restart, finish → deep link, links, translate job polling and the server's Persian errors
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const B = createRequire(import.meta.url)(join(root, "zf-botapi.js"));

const KEY = "zfk_" + "A".repeat(43), BASE = "https://bot.example.com";
const noSleep = () => Promise.resolve();

/* an in-memory bot server speaking API v1, reached through fetch(url, init) */
function mockServer(opt = {}) {
  const s = { uploads: new Map(), jobs: new Map(), calls: [], seq: 0, revoked: false, dropPut: opt.dropPut || [], chunk: opt.chunk || 256 * 1024,
    credit: opt.credit == null ? 100 : opt.credit, polls: 0, finished: [] };
  const json = (status, o) => ({ status, text: async () => JSON.stringify(o) });
  const err = (status, error, message) => json(status, { ok: false, error, message });
  s.fetch = async (url, init = {}) => {
    const u = new URL(url), m = init.method || "GET", path = u.pathname;
    const h = init.headers || {};
    s.calls.push(m + " " + path);
    if (!path.startsWith("/api/v1/")) return { status: 404, text: async () => "<html>not found</html>" };
    if (h.Authorization !== "Bearer " + KEY) return err(401, "bad_key", "کلید API نامعتبر است.");
    if (s.revoked) return err(403, "revoked", "این کلید باطل شده است.");
    const body = init.body;
    const p = path.slice("/api/v1".length);
    if (m === "GET" && p === "/info") return json(200, { ok: true, version: "1.0", bot: { id: 42, username: "ZirBot" }, channels: [{ id: -1001, title: "کانال اصلی" }, { id: -1002, title: "آرشیو" }], default_channel: -1001, link_ttl_days: 30, max_upload_mb: 2000, features: { upload: true, links: true, translate: !!opt.translate } });
    if (m === "POST" && p === "/uploads") {
      const meta = JSON.parse(body);
      if (meta.size > 2000 * 1048576) return err(413, "too_large", "فایل بزرگ است.");
      const id = "up" + (++s.seq);
      s.uploads.set(id, { meta, bytes: new Uint8Array(0) });
      return json(200, { ok: true, id, chunk_size: s.chunk });
    }
    let mm;
    if ((mm = /^\/uploads\/([^/]+)$/.exec(p))) {
      const up = s.uploads.get(mm[1]);
      if (!up) return err(404, "no_upload", "آپلود پیدا نشد.");
      if (m === "GET") return json(200, { ok: true, offset: up.bytes.length, size: up.meta.size });
      if (m === "PUT") {
        const off = +h["Upload-Offset"];
        if (off !== up.bytes.length) return err(409, "offset", "جای آپلود فرق دارد.");
        const chunk = new Uint8Array(await body.arrayBuffer());
        const n = s.calls.filter((c) => c.startsWith("PUT")).length;
        const drop = s.dropPut.includes(n);
        const take = drop ? chunk.subarray(0, Math.floor(chunk.length / 2)) : chunk;  // the link drops halfway through
        const nb = new Uint8Array(up.bytes.length + take.length); nb.set(up.bytes); nb.set(take, up.bytes.length); up.bytes = nb;
        if (drop) throw new TypeError("Failed to fetch");
        return json(200, { ok: true, offset: up.bytes.length });
      }
    }
    if (m === "POST" && (mm = /^\/uploads\/([^/]+)\/finish$/.exec(p))) {
      const up = s.uploads.get(mm[1]);
      if (!up) return err(404, "no_upload", "آپلود پیدا نشد.");
      if (up.bytes.length !== up.meta.size) return err(409, "incomplete", "فایل کامل نرسیده.");
      s.finished.push(up);
      return json(200, { ok: true, chat_id: up.meta.channel || -1001, message_id: 77, link: "https://t.me/ZirBot?start=abc" + mm[1] });
    }
    if (m === "POST" && p === "/links") { const b = JSON.parse(body); return json(200, { ok: true, link: "https://t.me/ZirBot?start=L" + b.message_ids.join("_") }); }
    if (m === "POST" && p === "/translate") {
      const b = JSON.parse(body);
      if (s.credit < b.segments.length) return err(402, "insufficient_credit", "اعتبار شما برای این ترجمه کافی نیست.");
      s.credit -= b.segments.length;
      const id = "j" + (++s.seq);
      s.jobs.set(id, { segs: b.segments, left: opt.jobPolls == null ? 2 : opt.jobPolls, fail: opt.jobFail });
      return json(200, { ok: true, job: id });
    }
    if (m === "GET" && (mm = /^\/jobs\/([^/]+)$/.exec(p))) {
      const j = s.jobs.get(mm[1]); s.polls++;
      if (opt.pollDrop && s.polls === 1) throw new TypeError("network down");
      if (j.left-- > 0) return json(200, { ok: true, status: "running", progress: 0.5 });
      if (j.fail) return json(200, { ok: true, status: "failed", progress: 1, message: j.fail });
      return json(200, { ok: true, status: "done", progress: 1, segments: j.segs.map((x) => ({ id: x.id, fa: "ف:" + x.text })), cost: j.segs.length });
    }
    return err(404, "not_found", "مسیر پیدا نشد.");
  };
  return s;
}
function blobOf(n) { const a = new Uint8Array(n); for (let i = 0; i < n; i++) a[i] = (i * 31 + 7) & 255; return new Blob([a]); }
async function same(up, blob) { const a = new Uint8Array(await blob.arrayBuffer()); assert.equal(up.bytes.length, a.length); assert.ok(up.bytes.every((v, i) => v === a[i]), "bytes differ"); }

test("connection code: encode/parse round trip, Persian label, text around it", () => {
  const code = B.encodeCode({ u: "bot.example.com/", k: KEY, n: "ربات من" });
  assert.match(code, /^zfb1\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(B.parseCode(code), { u: BASE, k: KEY, n: "ربات من" });
  assert.deepEqual(B.parseCode("کد اتصال:\n\u200f" + code + " \n"), { u: BASE, k: KEY, n: "ربات من" });
  assert.equal(B.parseAny(code).k, KEY);
});
test("connection code: bad input gives a Persian bad_code error", () => {
  for (const bad of ["", "zfb1.", "zfb1.!!!!", "zfb1." + B.b64uEncode("not json"), "zfb1." + B.b64uEncode(JSON.stringify({ u: "http://evil.com", k: KEY })), "zfb1." + B.b64uEncode(JSON.stringify({ u: BASE, k: "nope" }))]) {
    assert.throws(() => B.parseCode(bad), (e) => e instanceof B.BotApiError && e.code === "bad_code" && /[\u0600-\u06FF]/.test(e.fa), bad);
  }
});
test("Base URL + key in two fields; pasted bot message; base normalisation", () => {
  assert.deepEqual(B.parseFields(" https://bot.example.com/api/v1/ ", KEY), { u: BASE, k: KEY, n: "" });
  assert.equal(B.normBase("bot.example.com/sub/"), "https://bot.example.com/sub");
  assert.equal(B.normBase("http://192.168.1.5:8080"), "http://192.168.1.5:8080");
  assert.equal(B.normBase("http://bot.example.com"), "");
  assert.equal(B.normBase("https://user:pw@bot.example.com"), "");
  assert.deepEqual(B.parseAny("Base URL: https://bot.example.com\nAPI key: " + KEY), { u: BASE, k: KEY, n: "" });
  assert.throws(() => B.parseFields(BASE, "zfk_short"), /zfk_/);
  const code = B.encodeCode({ u: BASE, k: KEY });
  assert.equal(B.parseFields(code, "").k, KEY);
});
test("upload math: ranges, reconcile, chunk clamps, retryable", () => {
  assert.deepEqual(B.nextRange(0, 10, 4 * 1048576), { start: 0, end: 10 });
  assert.equal(B.nextRange(10, 10, 4), null);
  assert.deepEqual(B.nextRange(0, 1e9, 1), { start: 0, end: B.MIN_CHUNK });
  assert.equal(B.clampChunk(1e12), B.MAX_CHUNK);
  assert.equal(B.clampChunk(0), B.DEF_CHUNK);
  assert.equal(B.reconcile(-5, 100), 0); assert.equal(B.reconcile("x", 100), 0); assert.equal(B.reconcile(500, 100), 100);
  assert.equal(B.retryable({ status: 0 }), true); assert.equal(B.retryable({ status: 503 }), true); assert.equal(B.retryable({ status: 429 }), true);
  assert.equal(B.retryable({ status: 401 }), false); assert.equal(B.retryable({ status: -1 }), false); assert.equal(B.retryable({ status: 413 }), false);
});

test("info: bot, channels, features; pickChannel", async () => {
  const s = mockServer({ translate: true });
  const api = B.client({ base: BASE, key: KEY, fetch: s.fetch });
  const info = await api.info();
  assert.equal(info.bot.username, "ZirBot");
  assert.equal(info.channels.length, 2);
  assert.equal(info.features.translate, true);
  assert.equal(info.max_upload_mb, 2000);
  assert.equal(B.pickChannel(info, -1002), -1002);
  assert.equal(B.pickChannel(info, -9), -1001);
  assert.equal(B.pickChannel(info, null), -1001);
});
test("auth errors carry the server's Persian message and status", async () => {
  const s = mockServer();
  await assert.rejects(B.client({ base: BASE, key: "zfk_" + "B".repeat(43), fetch: s.fetch }).info(), (e) => e.status === 401 && e.code === "bad_key" && e.fa === "کلید API نامعتبر است.");
  s.revoked = true;
  await assert.rejects(B.client({ base: BASE, key: KEY, fetch: s.fetch }).info(), (e) => e.status === 403 && e.fa === "این کلید باطل شده است." && !B.retryable(e));
});
test("errors without a JSON body: 404 page, filter page, no answer", async () => {
  const api = (f) => B.client({ base: BASE, key: KEY, fetch: f });
  await assert.rejects(api(async () => ({ status: 404, text: async () => "<html>nginx</html>" })).info(), (e) => e.status === 404 && /404/.test(e.fa));
  await assert.rejects(api(async () => ({ status: 200, text: async () => '<iframe src="http://10.10.34.34/"></iframe>' })).info(), (e) => e.code === "filter");
  await assert.rejects(api(async () => { throw new TypeError("Failed to fetch"); }).info(), (e) => e.status === 0 && e.code === "network" && B.retryable(e));
  await assert.rejects(api(async () => ({ status: 502, text: async () => "Bad Gateway" })).info(), (e) => e.status === 502 && B.retryable(e));
});

test("resumable upload: a link dropped mid-chunk resumes from the server's offset; finish gives the deep link", async () => {
  const s = mockServer({ dropPut: [2, 4] });
  const api = B.client({ base: BASE, key: KEY, fetch: s.fetch });
  const blob = blobOf(256 * 1024 * 3 + 1000), seen = [], states = [];
  const res = await B.uploadFile(api, blob, { name: "e01.mp4", size: blob.size, mime: "video/mp4", kind: "video", caption: "قسمت ۱" },
    { sleep: noSleep, onProgress: (l, t) => seen.push([l, t]), onState: (st) => states.push({ ...st }) });
  assert.equal(res.link, "https://t.me/ZirBot?start=abcup1");
  assert.equal(res.message_id, 77);
  assert.equal(s.uploads.size, 1, "one upload on the server, not a new one per retry");
  await same(s.uploads.get("up1"), blob);
  assert.ok(s.calls.filter((c) => c === "GET /api/v1/uploads/up1").length >= 2, "asked the server where it is after each drop");
  assert.deepEqual(seen[seen.length - 1], [blob.size, blob.size]);
  assert.equal(states[states.length - 1].done, true);
});
test("resumable upload: after a failure (app closed), the kept state continues the same upload", async () => {
  const s = mockServer({ dropPut: [2, 3, 4] });
  const api = B.client({ base: BASE, key: KEY, fetch: s.fetch });
  const blob = blobOf(256 * 1024 * 4), state = {};
  const meta = { name: "e02.mkv", size: blob.size, mime: "video/x-matroska", kind: "video" };
  await assert.rejects(B.uploadFile(api, blob, meta, { sleep: noSleep, retries: 1, state }), (e) => e.status === 0);
  assert.equal(state.id, "up1"); assert.ok(state.offset > 0);
  const kept = JSON.parse(JSON.stringify(state));   // what the send queue would have in IndexedDB
  let resumedAt = -1;
  const res = await B.uploadFile(api, blob, meta, { sleep: noSleep, state: kept, onResume: (o) => { resumedAt = o; } });
  assert.ok(resumedAt > 0, "resumed, not restarted");
  assert.equal(s.calls.filter((c) => c === "POST /api/v1/uploads").length, 1);
  await same(s.uploads.get("up1"), blob);
  assert.match(res.link, /start=abcup1$/);
});
test("resumable upload: an expired upload id starts a new upload; 413 is not retried", async () => {
  const s = mockServer();
  const api = B.client({ base: BASE, key: KEY, fetch: s.fetch });
  const blob = blobOf(1000);
  const res = await B.uploadFile(api, blob, { name: "a.srt", size: 1000, mime: "application/x-subrip", kind: "subtitle" }, { sleep: noSleep, state: { id: "gone", size: 1000, offset: 500 } });
  assert.match(res.link, /up1$/);
  const big = { size: 3000 * 1048576, slice: () => new Blob([]) };
  await assert.rejects(B.uploadFile(api, big, { name: "big.mp4", size: big.size, kind: "video" }, { sleep: noSleep }), (e) => e.status === 413 && e.fa === "فایل بزرگ است.");
});
test("upload: cancel stops between chunks with status -1", async () => {
  const s = mockServer();
  const api = B.client({ base: BASE, key: KEY, fetch: s.fetch });
  const blob = blobOf(256 * 1024 * 3);
  let n = 0;
  await assert.rejects(B.uploadFile(api, blob, { name: "x", size: blob.size, kind: "video" }, { sleep: noSleep, onProgress: () => { n++; }, cancelled: () => n > 2 }), (e) => e.status === -1 && e.code === "cancelled");
});
test("links: one deep link for several messages", async () => {
  const s = mockServer();
  const r = await B.client({ base: BASE, key: KEY, fetch: s.fetch }).links(-1001, [77, 78], 7);
  assert.equal(r.link, "https://t.me/ZirBot?start=L77_78");
});

test("translate job: submit, poll (through a dropped poll), result by id", async () => {
  const s = mockServer({ translate: true, jobPolls: 2, pollDrop: true });
  const api = B.client({ base: BASE, key: KEY, fetch: s.fetch });
  const prog = [];
  const r = await B.translateJob(api, [{ id: "1", text: "Hello" }, { id: "2", text: "Bye" }], "en", { tone: "casual" }, { sleep: noSleep, onProgress: (f, st) => prog.push(st) });
  assert.deepEqual(r.map, { 1: "ف:Hello", 2: "ف:Bye" });
  assert.equal(r.cost, 2);
  assert.ok(prog.includes("running") && prog.includes("done"));
});
test("translateAll: batches, empty lines skipped, cache avoids paying twice", async () => {
  const s = mockServer({ translate: true, jobPolls: 0 });
  const api = B.client({ base: BASE, key: KEY, fetch: s.fetch });
  const cache = {}, texts = ["One", "", "Two\nlines", "Three", "Four"];
  const out = await B.translateAll(api, texts, "en", {}, { sleep: noSleep, batch: 2, cache });
  assert.deepEqual(out, ["ف:One", "", "ف:Two lines", "ف:Three", "ف:Four"]);
  assert.equal(s.credit, 96);
  await B.translateAll(api, texts, "en", {}, { sleep: noSleep, batch: 2, cache });
  assert.equal(s.credit, 96, "cached jobs are not sent again");
});
test("translate: not enough credit and a failed job show the server's Persian message", async () => {
  const s = mockServer({ translate: true, credit: 1 });
  const api = B.client({ base: BASE, key: KEY, fetch: s.fetch });
  await assert.rejects(B.translateJob(api, [{ id: "1", text: "a" }, { id: "2", text: "b" }], "en", {}, { sleep: noSleep }), (e) => e.status === 402 && e.code === "insufficient_credit" && e.fa === "اعتبار شما برای این ترجمه کافی نیست.");
  const s2 = mockServer({ translate: true, jobPolls: 0, jobFail: "مدل ترجمه در دسترس نیست." });
  await assert.rejects(B.translateJob(B.client({ base: BASE, key: KEY, fetch: s2.fetch }), [{ id: "1", text: "a" }], "en", {}, { sleep: noSleep }), (e) => e.fa === "مدل ترجمه در دسترس نیست.");
});
test("translate: cancel while polling", async () => {
  const s = mockServer({ translate: true, jobPolls: 50 });
  let polls = 0;
  await assert.rejects(B.translateJob(B.client({ base: BASE, key: KEY, fetch: s.fetch }), [{ id: "1", text: "a" }], "en", {}, { sleep: noSleep, onProgress: () => { polls++; }, cancelled: () => polls >= 3 }), (e) => e.status === -1);
});
