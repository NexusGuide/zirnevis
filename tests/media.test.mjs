// node --test tests/ — fast-export byte work (zf-media.js): muxers as parts, streaming them out of a spool file gives the
// same bytes as the in-memory way, and the MP4 demuxer reads our own MP4 back (sample sizes, offsets, times, key frames).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const M = createRequire(import.meta.url)(join(root, "zf-media.js"));

function bytes(n, seed) { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed * 7) & 255; return b; }
const AVCC = new Uint8Array([1, 0x42, 0xe0, 0x1f, 0xff, 0xe1, 0, 0]);
function frames(n) { const v = []; for (let i = 0; i < n; i++) v.push({ ts: i * 33333, key: i % 30 === 0, data: bytes(200 + ((i * 97) % 3000), i) }); return v; }
/* the same frames, but only their place in a spool "file" (what the OPFS path keeps in RAM) */
function spooled(v) {
  const total = v.reduce((a, c) => a + c.data.length, 0), spool = new Uint8Array(total); let off = 0;
  const refs = v.map((c) => { spool.set(c.data, off); const r = { ts: c.ts, key: c.key, off, size: c.data.length }; off += c.data.length; return r; });
  return { refs, read: async (o, l) => spool.subarray(o, Math.min(spool.length, o + l)) };
}
async function sinkOf(parts, read) { const out = []; let n = 0; await M.writeParts(parts, { write: async (b) => { out.push(b.slice()); n += b.length; } }, read); const all = new Uint8Array(n); let o = 0; out.forEach((b) => { all.set(b, o); o += b.length; }); return all; }
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

test("MP4: streamed from a spool file = built in memory, byte for byte", async () => {
  const v = frames(240), audio = { codec: "aac", channels: 2, asc: new Uint8Array([0x11, 0x90]), chunks: [] };
  for (let i = 0; i < 300; i++) audio.chunks.push({ ts: i * 21333, data: bytes(60 + (i % 50), 1000 + i) });
  const mem = new Uint8Array(await M.Mp4.mux({ width: 640, height: 360, fps: 30, avcC: AVCC, video: v, audio }).arrayBuffer());
  const sp = spooled(v), lay = M.Mp4.parts({ width: 640, height: 360, fps: 30, avcC: AVCC, video: sp.refs, audio });
  assert.equal(lay.size, mem.length);
  assert.ok(eq(await sinkOf(lay.parts, sp.read), mem));
});

test("WebM: streamed from a spool file = built in memory, byte for byte", async () => {
  const v = frames(200), audio = { codec: "opus", channels: 2, preskip: 312, head: M.opusHead(2, 312), chunks: [] };
  for (let i = 0; i < 330; i++) audio.chunks.push({ ts: i * 20000, data: bytes(40 + (i % 90), 7 + i) });
  const o = { width: 640, height: 360, vCodecId: "V_VP9", durationMs: 6700, audio };
  const mem = new Uint8Array(await M.muxWebm(Object.assign({ video: v }, o)).arrayBuffer());
  const sp = spooled(v), lay = M.webmParts(Object.assign({ video: sp.refs }, o));
  assert.equal(lay.size, mem.length);
  assert.ok(eq(await sinkOf(lay.parts, sp.read), mem));
});

test("writeParts refuses a spooled chunk without a reader, and reads through one window", async () => {
  const sp = spooled(frames(50));
  await assert.rejects(() => M.writeParts([{ ref: sp.refs[0] }], { write: async () => {} }), /no reader/);
  let reads = 0;
  const lay = M.webmParts({ width: 64, height: 64, vCodecId: "V_VP8", durationMs: 1000, video: sp.refs });
  await sinkOf(lay.parts, async (o, l) => { reads++; return sp.read(o, l); });
  assert.ok(reads < 5, "neighbouring chunks share one read (" + reads + ")");
});

test("mp4Index reads our MP4 back: sizes, offsets, times, key frames, codec", async () => {
  const v = frames(90), file = new Uint8Array(await M.Mp4.mux({ width: 640, height: 360, fps: 30, avcC: AVCC, video: v, audio: null }).arrayBuffer());
  const idx = await M.mp4Index(async (o, l) => file.subarray(o, o + l), file.length);
  assert.equal(idx.codec, "avc1.42e01f");
  assert.deepEqual([idx.width, idx.height, idx.rotated], [640, 360, false]);
  assert.equal(idx.samples.length, 90);
  idx.samples.forEach((s, i) => {
    assert.equal(s.size, v[i].data.length);
    assert.ok(eq(file.subarray(s.off, s.off + s.size), v[i].data), "sample " + i + " bytes");
    assert.equal(s.key, v[i].key);
    assert.ok(Math.abs(s.pts - v[i].ts) <= 12, "pts " + i);
  });
  assert.equal(M.keyBefore(idx.samples, 1.5e6), 30);
  assert.equal(M.keyBefore(idx.samples, 0), 0);
});

test("mp4Index fails clearly on a file without moov", async () => {
  const junk = new Uint8Array(64); junk.set([0, 0, 0, 64, 0x66, 0x72, 0x65, 0x65]);
  await assert.rejects(() => M.mp4Index(async (o, l) => junk.subarray(o, o + l), junk.length), /no moov/);
});
