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

/* ---------- wider VideoDecoder support: codec strings, MP4 audio track, Matroska / WebM demux ---------- */
test("codec strings from the streams' own records (HEVC, AV1, VP9, AAC)", () => {
  // HEVC Main, level 3.1 (93), tier Main, compat flags 0x60000000 → reversed 6, constraint byte 0xB0
  const hvcC = new Uint8Array(23); hvcC[0] = 1; hvcC[1] = 0x01; hvcC.set([0x60, 0, 0, 0], 2); hvcC[6] = 0xB0; hvcC[12] = 93; hvcC[22] = 1;
  assert.equal(M.hevcCodec("hvc1", hvcC), "hvc1.1.6.L93.B0");
  const hvcC10 = hvcC.slice(); hvcC10[1] = 0x22; hvcC10.set([0x20, 0, 0, 0], 2); hvcC10[12] = 120; // Main 10, high tier
  assert.equal(M.hevcCodec("hev1", hvcC10), "hev1.2.4.H120.B0");
  assert.equal(M.av1Codec(new Uint8Array([0x81, 0x08, 0x0C, 0x00])), "av01.0.08M.08");
  assert.equal(M.av1Codec(new Uint8Array([0x81, 0x0D, 0x40, 0x00])), "av01.0.13M.10");
  assert.equal(M.vp9Codec({ profile: 0, level: 41, bitDepth: 8 }), "vp09.00.41.08");
  assert.equal(M.vp9Codec({ frame: new Uint8Array([0xA2]), width: 1280, height: 720 }), "vp09.01.31.08", "profile from the frame header");
  assert.equal(M.vp9Codec({ frame: new Uint8Array([0x92]), width: 3840, height: 2160 }), "vp09.02.51.10");
  assert.deepEqual(M.vp9Private(new Uint8Array([1, 1, 2, 2, 1, 41, 3, 1, 10])), { profile: 2, level: 41, bitDepth: 10 });
  assert.equal(M.aacCodec(new Uint8Array([0x11, 0x90])), "mp4a.40.2");
  assert.equal(M.aacCodec(new Uint8Array([0x2B, 0x92, 0x08])), "mp4a.40.5");
  assert.deepEqual(M.ascInfo(new Uint8Array([0x12, 0x10])), { rate: 44100, channels: 2 });
  assert.equal(M.mkvVideoConf({ codecId: "V_MPEGH/ISO/HEVC", priv: hvcC }).codec, "hvc1.1.6.L93.B0");
  const inband = hvcC.slice(); inband[22] = 0; // no parameter set arrays: they travel in the stream (hev1, no description)
  assert.deepEqual(M.mkvVideoConf({ codecId: "V_MPEGH/ISO/HEVC", priv: inband }), { codec: "hev1.1.6.L93.B0", description: null });
  assert.equal(M.mkvVideoConf({ codecId: "V_MPEG4/ISO/AVC", priv: AVCC }).codec, "avc1.42e01f");
  assert.equal(M.mkvVideoConf({ codecId: "V_THEORA" }).codec, "", "a format WebCodecs cannot decode has no codec string");
});

test("mp4Index also reads the sound track (AAC config, rate, channels, every packet)", async () => {
  const v = frames(60), audio = { codec: "aac", channels: 2, asc: new Uint8Array([0x11, 0x90]), chunks: [] };
  for (let i = 0; i < 90; i++) audio.chunks.push({ ts: Math.round(i * 1024 * 1e6 / 48000), data: bytes(100 + (i % 30), 300 + i) });
  const file = new Uint8Array(await M.Mp4.mux({ width: 640, height: 360, fps: 30, avcC: AVCC, video: v, audio }).arrayBuffer());
  const idx = await M.mp4Index(async (o, l) => file.subarray(o, o + l), file.length);
  assert.equal(idx.samples.length, 60, "video unchanged");
  const a = idx.audio;
  assert.ok(a);
  assert.equal(a.codec, "mp4a.40.2");
  assert.deepEqual([a.sampleRate, a.channels], [48000, 2]);
  assert.ok(eq(a.description, audio.asc));
  assert.equal(a.samples.length, 90);
  a.samples.forEach((s, i) => { assert.ok(eq(file.subarray(s.off, s.off + s.size), audio.chunks[i].data), "audio packet " + i); assert.ok(Math.abs(s.pts - audio.chunks[i].ts) <= 25); });
});

test("mkvIndex reads our WebM back: VP9 video frames, key flags, times, Opus packets", async () => {
  const v = frames(150), audio = { codec: "opus", channels: 2, preskip: 312, head: M.opusHead(2, 312), chunks: [] };
  for (let i = 0; i < 250; i++) audio.chunks.push({ ts: i * 20000, data: bytes(40 + (i % 90), 7 + i) });
  const file = new Uint8Array(await M.muxWebm({ width: 640, height: 360, vCodecId: "V_VP9", durationMs: 5000, video: v, audio }).arrayBuffer());
  let reads = 0;
  const idx = await M.mkvIndex(async (o, l) => { reads++; return file.subarray(o, o + l); }, file.length, { window: 65536 });
  assert.equal(idx.container, "webm");
  assert.deepEqual([idx.width, idx.height, idx.rotated], [640, 360, false]);
  assert.match(idx.codec, /^vp09\.0[0-3]\.\d\d\.(08|10)$/);
  assert.equal(idx.samples.length, 150);
  idx.samples.forEach((s, i) => {
    assert.ok(eq(file.subarray(s.off, s.off + s.size), v[i].data), "frame " + i + " bytes");
    assert.equal(s.key, v[i].key, "key " + i);
    assert.ok(Math.abs(s.pts - v[i].ts) <= 1000, "pts " + i);
  });
  assert.equal(M.keyBefore(idx.samples, 1.5e6), 30);
  assert.equal(idx.audio.codec, "opus");
  assert.equal(idx.audio.samples.length, 250);
  idx.audio.samples.forEach((s, i) => assert.ok(eq(file.subarray(s.off, s.off + s.size), audio.chunks[i].data), "opus packet " + i));
  assert.ok(reads < 200, "read through a window, not per element (" + reads + ")");
});

test("mkvIndex: H.264 in Matroska gets its avcC; not-EBML and ContentEncoding are refused clearly", async () => {
  const E = M.Ebml;
  const track = (extra) => E.el(0xAE, [E.el(0xD7, E.u(1)), E.el(0x83, E.u(1)), E.el(0x86, E.s("V_MPEG4/ISO/AVC")), E.el(0x63A2, AVCC), E.el(0xE0, [E.el(0xB0, E.u(320)), E.el(0xBA, E.u(240))])].concat(extra || []));
  const build = (tr) => {
    const blk = E.cat([E.idB(0xA3), E.vint(4 + 5), new Uint8Array([0x81, 0, 0, 0x80]), bytes(5, 1)]);
    const cl = E.el(0x1F43B675, [E.el(0xE7, E.u(0)), blk]);
    const seg = E.el(0x18538067, [E.el(0x1549A966, [E.el(0x2AD7B1, E.u(1000000))]), E.el(0x1654AE6B, [tr]), cl]);
    return E.cat([E.el(0x1A45DFA3, [E.el(0x4282, E.s("matroska"))]), seg]);
  };
  const f = build(track());
  const idx = await M.mkvIndex(async (o, l) => f.subarray(o, o + l), f.length);
  assert.equal(idx.codec, "avc1.42e01f");
  assert.ok(eq(idx.description, AVCC));
  assert.equal(idx.samples.length, 1);
  assert.equal(idx.samples[0].key, true);
  const enc = build(track([E.el(0x6D80, [E.el(0x6240, [])])]));
  await assert.rejects(() => M.mkvIndex(async (o, l) => enc.subarray(o, o + l), enc.length), /ContentEncoding/);
  const junk = bytes(64, 3);
  await assert.rejects(() => M.mkvIndex(async (o, l) => junk.subarray(o, o + l), junk.length), /not an EBML/);
});

/* ---------- streaming audio pieces ---------- */
test("Resampler: 44.1 → 48 kHz in blocks equals one pass (no seams), and keeps the length ratio", () => {
  const n = 44100, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.sin(2 * Math.PI * 440 * i / 44100);
  const one = new M.Resampler(44100, 48000, 1).push([x])[0];
  const rs = new M.Resampler(44100, 48000, 1), parts = [];
  for (let o = 0; o < n; o += 1000 + (o % 7) * 13) parts.push(rs.push([x.subarray(o, Math.min(n, o + 1000 + (o % 7) * 13))])[0]);
  const joined = new Float32Array(parts.reduce((a, p) => a + p.length, 0)); let k = 0; parts.forEach((p) => { joined.set(p, k); k += p.length; });
  assert.equal(joined.length, one.length);
  let maxd = 0; for (let i = 0; i < one.length; i++) maxd = Math.max(maxd, Math.abs(one[i] - joined[i]));
  assert.ok(maxd < 1e-6, "blocks = one pass (" + maxd + ")");
  assert.ok(Math.abs(one.length - 48000) <= 1, "length " + one.length);
  // the resampled sine is still a 440 Hz sine at 48 kHz
  let err = 0; for (let i = 0; i < 47000; i++) err = Math.max(err, Math.abs(one[i] - Math.sin(2 * Math.PI * 440 * i / 48000)));
  assert.ok(err < 0.01, "waveform error " + err);
  const same = new M.Resampler(48000, 48000, 1), blk = [new Float32Array(10)];
  assert.equal(same.push(blk), blk, "same rate passes through");
});

test("Framer: any block sizes → fixed frames, remainder carried, short last frame on end", () => {
  const fr = new M.Framer(2, 960), out = [];
  let v = 0;
  for (const n of [100, 2000, 7, 960, 333]) {
    const L = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n; i++) { L[i] = v; R[i] = -v; v++; }
    out.push(...fr.push([L, R]));
  }
  out.push(...fr.push(null, true));
  const total = 100 + 2000 + 7 + 960 + 333;
  assert.equal(out.length, Math.ceil(total / 960));
  assert.ok(out.slice(0, -1).every((f) => f[0].length === 960 && f[1].length === 960));
  assert.equal(out[out.length - 1][0].length, total % 960);
  let w = 0; for (const f of out) for (let i = 0; i < f[0].length; i++) { assert.equal(f[0][i], w); assert.equal(f[1][i], -w); w++; }
});

test("downmix: 5.1 → stereo the Web Audio way, mono → both sides, stereo → mono average", () => {
  const p = [0.1, 0.2, 0.3, 0.9, 0.4, 0.5].map((x) => new Float32Array([x]));
  const [L, R] = M.downmix(p, 2), g = Math.SQRT1_2;
  assert.ok(Math.abs(L[0] - (0.1 + g * (0.3 + 0.4))) < 1e-6);
  assert.ok(Math.abs(R[0] - (0.2 + g * (0.3 + 0.5))) < 1e-6);
  const m = M.downmix([new Float32Array([0.5])], 2);
  assert.deepEqual([m[0][0], m[1][0]], [0.5, 0.5]);
  assert.ok(Math.abs(M.downmix([new Float32Array([0.2]), new Float32Array([0.4])], 1)[0][0] - 0.3) < 1e-6);
});

test("audioRange + placeBlock: trim before t0, fill gaps with silence, stop at the wanted length", () => {
  const s = []; for (let i = 0; i < 100; i++) s.push({ pts: i * 20000 });
  assert.deepEqual(M.audioRange(s, 500000, 1000000), [20, 55]);
  assert.deepEqual(M.audioRange(s, 0, Infinity), [0, 100]);
  const st = { t0Us: 1000000, total: 48000, written: 0, started: false };
  assert.deepEqual(M.placeBlock(st, 900000, 960, 48000), { skip: 960, pad: 0, take: 0 }, "all before t0");
  assert.deepEqual(M.placeBlock(st, 990000, 960, 48000), { skip: 480, pad: 0, take: 480 }, "straddles t0");
  assert.deepEqual(M.placeBlock(st, 1010000, 960, 48000), { skip: 0, pad: 0, take: 960 });
  // a 0.5 s hole in the source becomes silence so the sound stays in sync with the picture
  const r = M.placeBlock(st, 1530000, 960, 48000);
  assert.equal(r.pad, Math.round(0.53 * 48000) - 1440);
  assert.equal(r.take, 960);
  const before = st.written, end = M.placeBlock(st, 1550000 + 10, 48000, 48000);
  assert.equal(before + end.pad + end.take, 48000, "never past the wanted length");
  assert.equal(st.written, 48000);
  const late = { t0Us: 0, total: 48000, written: 0, started: false };
  assert.deepEqual(M.placeBlock(late, 100000, 960, 48000), { skip: 0, pad: 4800, take: 960 }, "sound that starts late is preceded by silence");
});
