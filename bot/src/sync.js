/* Sync an existing subtitle to the audio of a video (phase 2) with the app's offline aligner (zf-avsync.js, alass-style:
   the speech signal of the audio against the on/off signal of the cues, FFT cross-correlation over the common frame-rate
   mismatches, then split points so a cut scene moves only the cues after it). No API key and no model: ffmpeg gives
   16 kHz mono PCM, the speech detector runs on it in blocks of 10 minutes (so a 2-hour film never needs the whole file as
   floats in memory), and the cues get their new times. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { zsync } = require("./shared");
const { extractPcm, SttError } = require("./transcribe");
const S = require("./stt");

const BLOCK_SEC = 600;

/* the PCM file → the speech signal (Uint8Array, one value per 10 ms) */
function speechOf(pcmPath, secs) {
  const Z = zsync(), FR = Z.FR, total = Math.floor(secs * FR), v = new Uint8Array(total);
  const fd = fs.openSync(pcmPath, "r"), blockBytes = BLOCK_SEC * S.BYTES_PER_SEC;
  try {
    for (let off = 0, at = 0; at < total; off += blockBytes) {
      const buf = Buffer.alloc(blockBytes), got = fs.readSync(fd, buf, 0, blockBytes, off);
      if (!got) break;
      const n = got >> 1, mono = new Float32Array(n);
      for (let i = 0; i < n; i++) mono[i] = buf.readInt16LE(i * 2) / 32768;
      const part = Z.vad(mono, S.RATE);
      const len = Math.min(Math.floor(n / (S.RATE / FR)), total - at);
      if (part) v.set(part.subarray(0, len), at);
      at += len;
      if (got < blockBytes) break;
    }
  } finally { fs.closeSync(fd); }
  return v;
}
/* cues [{start, end, …}] + media file → {cues (new times, the rest kept), offset, factor, conf, splits}
   o: {dir, cancelled, maxSecs, split (default true), maxShift (seconds, 0 = any), onProgress(stage, frac)} */
async function syncToAudio(file, cues, o = {}) {
  if (!cues.length) throw new SttError("زیرنویس خالی است.", "no cues");
  const pcm = path.join(o.dir, "sync.pcm"), prog = o.onProgress || (() => {});
  prog("extract", 0);
  const { secs } = await extractPcm(file, pcm, o.cancelled, (t) => prog("extract", o.duration ? Math.min(1, t / o.duration) : 0), o.maxSecs);
  try {
    prog("align", 0);
    const v = speechOf(pcm, secs);
    if (!v.some((x) => x)) throw new SttError("گفتاری در صدای این فایل پیدا نشد.", "no speech", { noSpeech: true });
    const Z = zsync();
    const r = Z.align(null, S.RATE, cues.map((c) => ({ start: +c.start || 0, end: Math.max(+c.end || 0, (+c.start || 0) + 0.1) })), { vad: v, ratios: true, maxShift: o.maxShift || 0, split: o.split !== false });
    if (!r) throw new SttError("صدای این فایل برای همگام‌سازی کوتاه است.", "too short");
    const nw = Z.mapped(cues, r);
    return { cues: cues.map((c, i) => Object.assign({}, c, { start: nw[i][0], end: nw[i][1] })), offset: r.b, factor: r.a, conf: r.conf, splits: r.splits || 0, secs };
  } finally { try { fs.unlinkSync(pcm); } catch { /* ok */ } }
}

module.exports = { syncToAudio, speechOf };
