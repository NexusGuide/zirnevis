/* zf-media.js — the media byte work of «ساخت ویدیو (سریع)», kept out of the page so it can be tested under Node and so the
   output never has to be held in memory twice (window.ZFM in the page, module.exports for tests/).
   - Ebml / muxWebm / Mp4: the WebM and MP4 muxers. They describe the file as a list of parts: small header byte arrays
     plus references to the encoded chunks. A chunk keeps its bytes in RAM ({ data }) or only its place in a spool file
     on disk ({ off, size }); the muxers only need sizes.
   - writeParts(): streams those parts into a sink (an OPFS file), reading spooled chunks through a sliding window.
   - mp4Index(): a small MP4 demuxer (moov sample tables → each video sample's offset, size, time and key flag) so the
     fast export can decode the source with VideoDecoder instead of seeking the <video> element frame by frame.
   - mkvIndex(): the same sample table for Matroska / WebM (video + first audio track).
   - codec strings for VideoDecoder from the stream's own record: H.264 (avcC), HEVC (hvcC), AV1 (av1C), VP9 (vpcC or
     the first key frame), VP8.
   - frameSource(): VideoDecoder over mp4Index() / mkvIndex() samples, frame by frame in presentation order (browser only).
   - audioStream(): the source's audio packets → AudioDecoder → stereo 48 kHz blocks, a few packets at a time (browser
     only), with its pure pieces (downmix, Resampler, Framer, audioRange, placeBlock) tested under Node. */
(function (root) {
  "use strict";
  function sz(c) { return c.data ? c.data.length : +c.size || 0; }
  function ref(c) { return { ref: c }; }
  function partsSize(parts) { var n = 0; parts.forEach(function (p) { n += p.ref ? sz(p.ref) : p.length; }); return n; }
  /* the in-memory way (no OPFS): every chunk must still hold its bytes */
  function toBlob(r) { return new Blob(r.parts.map(function (p) { return p.ref ? p.ref.data : p; }), { type: r.type }); }

  var Ebml = (function () {
    var te = new TextEncoder();
    function cat(list) {
      var n = 0, i; for (i = 0; i < list.length; i++) n += list[i].length;
      var out = new Uint8Array(n), o = 0;
      for (i = 0; i < list.length; i++) { out.set(list[i], o); o += list[i].length; }
      return out;
    }
    function idB(id) { var b = []; while (id > 0) { b.unshift(id % 256); id = Math.floor(id / 256); } return new Uint8Array(b); }
    function vint(n) {
      var len = 1; while (len < 8 && n >= Math.pow(2, 7 * len) - 1) len++;
      var b = new Uint8Array(len), v = n;
      for (var i = len - 1; i >= 0; i--) { b[i] = v % 256; v = Math.floor(v / 256); }
      b[0] |= 0x80 >> (len - 1);
      return b;
    }
    function u(n) { var b = []; do { b.unshift(n % 256); n = Math.floor(n / 256); } while (n > 0); return new Uint8Array(b); }
    function f(x) { var b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x); return b; }
    function s(t) { return te.encode(t); }
    function el(id, payload) {
      var p = Array.isArray(payload) ? cat(payload) : payload;
      return cat([idB(id), vint(p.length), p]);
    }
    return { cat: cat, el: el, u: u, f: f, s: s, idB: idB, vint: vint };
  })();

  function opusHead(ch, preskip) {
    var b = new Uint8Array(19), dv = new DataView(b.buffer);
    b.set(new TextEncoder().encode("OpusHead"), 0);
    b[8] = 1; b[9] = ch; dv.setUint16(10, preskip, true); dv.setUint32(12, 48000, true); dv.setInt16(16, 0, true); b[18] = 0;
    return b;
  }

  /* WebM: the Segment gets its real size, a SeekHead up front (fixed 8-byte positions), and Cues (one per video keyframe
     cluster) at the end for seeking. Clusters are header bytes + chunk references. */
  function u8fixed(n) { var b = new Uint8Array(8); for (var i = 7; i >= 0; i--) { b[i] = n % 256; n = Math.floor(n / 256); } return b; }
  function webmParts(o) {
    var E = Ebml, parts = [];
    var head = E.el(0x1A45DFA3, [
      E.el(0x4286, E.u(1)), E.el(0x42F7, E.u(1)), E.el(0x42F2, E.u(4)), E.el(0x42F3, E.u(8)),
      E.el(0x4282, E.s("webm")), E.el(0x4287, E.u(4)), E.el(0x4285, E.u(2))
    ]);
    var info = E.el(0x1549A966, [
      E.el(0x2AD7B1, E.u(1000000)), E.el(0x4D80, E.s("zirnevis-farsi")), E.el(0x5741, E.s("zirnevis-farsi")),
      E.el(0x4489, E.f(o.durationMs))
    ]);
    var tracks = [E.el(0xAE, [
      E.el(0xD7, E.u(1)), E.el(0x73C5, E.u(1)), E.el(0x83, E.u(1)), E.el(0x9C, E.u(0)), E.el(0x86, E.s(o.vCodecId)),
      E.el(0xE0, [E.el(0xB0, E.u(o.width)), E.el(0xBA, E.u(o.height))])
    ])];
    if (o.audio) tracks.push(E.el(0xAE, [
      E.el(0xD7, E.u(2)), E.el(0x73C5, E.u(2)), E.el(0x83, E.u(2)), E.el(0x9C, E.u(0)), E.el(0x86, E.s("A_OPUS")),
      E.el(0x63A2, o.audio.head), E.el(0x56AA, E.u(Math.round(o.audio.preskip / 48000 * 1e9))), E.el(0x56BB, E.u(80000000)),
      E.el(0xE1, [E.el(0xB5, E.f(48000)), E.el(0x9F, E.u(o.audio.channels))])
    ]));
    var trackEl = E.el(0x1654AE6B, tracks);
    var blocks = o.video.map(function (c) { return { tr: 1, ms: Math.max(0, Math.round(c.ts / 1000)), key: c.key, c: c }; });
    if (o.audio) o.audio.chunks.forEach(function (c) { blocks.push({ tr: 2, ms: Math.max(0, Math.round(c.ts / 1000)), key: true, c: c }); });
    blocks.sort(function (a, b) { return a.ms - b.ms || a.tr - b.tr; });
    /* a cluster: [cluster id + size, timecode element, (SimpleBlock header bytes, chunk ref)…] */
    var clusters = [], cl = null, clMs = 0, kMs = null;
    function flush() {
      if (!cl || cl.items.length < 2) { cl = null; return; }
      var hd = E.cat([E.idB(0x1F43B675), E.vint(cl.len)]);
      clusters.push({ kms: kMs, items: [hd].concat(cl.items), len: hd.length + cl.len });
      cl = null;
    }
    blocks.forEach(function (b) {
      if (!cl || (b.tr === 1 && b.key && b.ms > clMs) || b.ms - clMs > 30000) { flush(); clMs = b.ms; kMs = null; var tc = E.el(0xE7, E.u(clMs)); cl = { items: [tc], len: tc.length }; }
      if (b.tr === 1 && b.key && kMs == null) kMs = b.ms;
      var rel = b.ms - clMs, n = sz(b.c);
      var sb = E.cat([E.idB(0xA3), E.vint(4 + n), new Uint8Array([0x80 | b.tr, (rel >> 8) & 0xff, rel & 0xff, b.key ? 0x80 : 0])]);
      cl.items.push(sb, ref(b.c)); cl.len += sb.length + n;
    });
    flush();
    blocks = null;
    function seekHead(pi, pt, pc) {
      var seek = function (id, pos) { return E.el(0x4DBB, [E.el(0x53AB, E.u(id)), E.el(0x53AC, u8fixed(pos))]); };
      return E.el(0x114D9B74, [seek(0x1549A966, pi), seek(0x1654AE6B, pt), seek(0x1C53BB6B, pc)]);
    }
    var shLen = seekHead(0, 0, 0).length, pInfo = shLen, pTracks = pInfo + info.length, pos = pTracks + trackEl.length, cuePts = [];
    clusters.forEach(function (c) {
      if (c.kms != null) cuePts.push(E.el(0xBB, [E.el(0xB3, E.u(c.kms)), E.el(0xB7, [E.el(0xF7, E.u(1)), E.el(0xF1, E.u(pos))])]));
      pos += c.len;
    });
    var cues = cuePts.length ? E.el(0x1C53BB6B, cuePts) : new Uint8Array(0);
    var sh = seekHead(pInfo, pTracks, cuePts.length ? pos : 0);
    var segSize = pos + cues.length;
    var segHd = new Uint8Array(12); segHd.set([0x18, 0x53, 0x80, 0x67, 0x01], 0); segHd.set(u8fixed(segSize).subarray(1), 5);
    parts.push(head, segHd, sh, info, trackEl);
    clusters.forEach(function (c) { c.items.forEach(function (p) { parts.push(p); }); });
    parts.push(cues);
    return { parts: parts, type: "video/webm", size: partsSize(parts) };
  }
  function muxWebm(o) { return toBlob(webmParts(o)); }

  /* MP4: ftyp, moov (mvhd + one trak per stream with stsd avc1/avcC, mp4a/esds or Opus/dOps, stts, stss, stsc, stsz,
     stco/co64), then mdat with samples interleaved in ~1 s chunks. */
  var Mp4 = (function () {
    var te = new TextEncoder(), cat = Ebml.cat;
    function u32(n) { var b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0); return b; }
    function u16(n) { return new Uint8Array([(n >> 8) & 255, n & 255]); }
    function u64(n) { var b = new Uint8Array(8), dv = new DataView(b.buffer); dv.setUint32(0, Math.floor(n / 4294967296)); dv.setUint32(4, n % 4294967296); return b; }
    function u32s(list) { var b = new Uint8Array(list.length * 4), dv = new DataView(b.buffer); for (var i = 0; i < list.length; i++) dv.setUint32(i * 4, list[i] >>> 0); return b; }
    function str(s) { return te.encode(s); }
    function z(n) { return new Uint8Array(n); }
    function box(type, list) { var body = cat(list || []); return cat([u32(body.length + 8), str(type), body]); }
    function full(type, ver, flags, list) { return box(type, [new Uint8Array([ver, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255])].concat(list || [])); }
    function matrix() { return u32s([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]); }
    function desc(tag, body) { return cat([new Uint8Array([tag, body.length]), body]); }
    function runs(vals) { var out = []; vals.forEach(function (v) { var l = out[out.length - 1]; if (l && l[1] === v) l[0]++; else out.push([1, v]); }); return out; }
    function audioEntry(a) {
      var common = [z(6), u16(1), z(8), u16(a.channels), u16(16), u16(0), u16(0), u32(48000 * 65536)];
      if (a.codec === "opus") return box("Opus", common.concat([box("dOps", [new Uint8Array([0, a.channels]), u16(a.preskip || 312), u32(48000), u16(0), new Uint8Array([0])])]));
      var asc = a.asc && a.asc.length ? a.asc : new Uint8Array([0x11, a.channels === 1 ? 0x88 : 0x90]);
      var dcd = desc(4, cat([new Uint8Array([0x40, 0x15, 0, 0, 0]), u32(0), u32(128000), desc(5, asc)]));
      var es = desc(3, cat([u16(1), new Uint8Array([0]), dcd, desc(6, new Uint8Array([2]))]));
      return box("mp4a", common.concat([full("esds", 0, 0, [es])]));
    }
    function videoEntry(v) {
      return box("avc1", [z(6), u16(1), z(16), u16(v.width), u16(v.height), u32(0x00480000), u32(0x00480000), u32(0), u16(1), z(32), u16(0x18), u16(0xFFFF), box("avcC", [v.avcC])]);
    }
    /* a track: { id, kind, timescale, dts[], dur[], sizes[], keys[] (1-based), entry, width, height } */
    function trak(t, chunks, offsets, co64, movieDur) {
      var isV = t.kind === "video", n = t.sizes.length;
      var tsDur = t.dur.reduce(function (a, b) { return a + b; }, 0);
      var stts = runs(t.dur), sttsB = [];
      stts.forEach(function (r) { sttsB.push(r[0], r[1]); });
      var spc = chunks.map(function (c) { return c.count; }), stsc = [];
      spc.forEach(function (c, i) { var l = stsc[stsc.length - 1]; if (!l || l[1] !== c) stsc.push([i + 1, c, 1]); });
      var stscB = []; stsc.forEach(function (r) { stscB.push(r[0], r[1], r[2]); });
      var co = co64 ? full("co64", 0, 0, [u32(offsets.length), cat(offsets.map(u64))]) : full("stco", 0, 0, [u32(offsets.length), u32s(offsets)]);
      var stbl = [full("stsd", 0, 0, [u32(1), t.entry]), full("stts", 0, 0, [u32(stts.length), u32s(sttsB)])];
      if (isV) stbl.push(full("stss", 0, 0, [u32(t.keys.length), u32s(t.keys)]));
      stbl.push(full("stsc", 0, 0, [u32(stsc.length), u32s(stscB)]), full("stsz", 0, 0, [u32(0), u32(n), u32s(t.sizes)]), co);
      var minf = box("minf", [isV ? full("vmhd", 0, 1, [z(8)]) : full("smhd", 0, 0, [z(4)]), box("dinf", [full("dref", 0, 0, [u32(1), full("url ", 0, 1, [])])]), box("stbl", stbl)]);
      var mdia = box("mdia", [
        full("mdhd", 0, 0, [u32(0), u32(0), u32(t.timescale), u32(tsDur), u16(0x55C4), u16(0)]),
        full("hdlr", 0, 0, [u32(0), str(isV ? "vide" : "soun"), z(12), str((isV ? "VideoHandler" : "SoundHandler") + "\0")]),
        minf
      ]);
      var tkhd = full("tkhd", 0, 3, [u32(0), u32(0), u32(t.id), u32(0), u32(Math.round(tsDur * 1000 / t.timescale)), z(8), u16(0), u16(0), u16(isV ? 0 : 0x0100), u16(0), matrix(), u32((t.width || 0) * 65536), u32((t.height || 0) * 65536)]);
      return box("trak", [tkhd, mdia]);
    }
    function layout(o) {
      var tracks = [], datas = [];
      var vs = o.video.slice().sort(function (a, b) { return a.ts - b.ts; });
      var vt = { id: 1, kind: "video", timescale: 90000, width: o.width, height: o.height, entry: videoEntry({ width: o.width, height: o.height, avcC: o.avcC }), dts: [], dur: [], sizes: [], keys: [] };
      vs.forEach(function (c, i) { vt.dts.push(Math.round(c.ts * 0.09)); vt.sizes.push(sz(c)); if (c.key) vt.keys.push(i + 1); });
      vt.dts.forEach(function (d, i) { vt.dur.push(i + 1 < vt.dts.length ? Math.max(1, vt.dts[i + 1] - d) : Math.round(90000 / (o.fps || 30))); });
      tracks.push(vt); datas.push(vs);
      if (o.audio && o.audio.chunks.length) {
        var as = o.audio.chunks.slice().sort(function (a, b) { return a.ts - b.ts; }), fl = o.audio.codec === "opus" ? 960 : 1024;
        var at = { id: 2, kind: "audio", timescale: 48000, entry: audioEntry(o.audio), dts: [], dur: [], sizes: [], keys: [] };
        as.forEach(function (c) { at.dts.push(Math.round(c.ts * 0.048)); at.sizes.push(sz(c)); });
        at.dts.forEach(function (d, i) { at.dur.push(i + 1 < at.dts.length ? Math.max(1, at.dts[i + 1] - d) : fl); });
        tracks.push(at); datas.push(as);
      }
      /* ~1 s chunks per track, interleaved by start time */
      var all = [];
      tracks.forEach(function (t, ti) {
        var cur = null;
        t.chunks = [];
        t.dts.forEach(function (d, i) {
          if (!cur || d - cur.d0 >= t.timescale) { cur = { ti: ti, first: i, count: 0, size: 0, d0: d, sec: d / t.timescale }; t.chunks.push(cur); all.push(cur); }
          cur.count++; cur.size += t.sizes[i];
        });
      });
      all.sort(function (a, b) { return a.sec - b.sec || a.ti - b.ti; });
      var payload = all.reduce(function (a, c) { return a + c.size; }, 0);
      var co64 = payload > 4000000000, bigMdat = payload + 16 > 4294967295;
      var ftyp = box("ftyp", [str("isom"), u32(0x200), str("isom"), str("iso2"), str("avc1"), str("mp41")]);
      var movieDur = Math.round(Math.max.apply(null, tracks.map(function (t) { return t.dur.reduce(function (a, b) { return a + b; }, 0) * 1000 / t.timescale; })));
      function moov(offs) {
        return box("moov", [full("mvhd", 0, 0, [u32(0), u32(0), u32(1000), u32(movieDur), u32(0x00010000), u16(0x0100), z(10), matrix(), z(24), u32(tracks.length + 1)])]
          .concat(tracks.map(function (t, ti) { return trak(t, t.chunks, offs[ti], co64, movieDur); })));
      }
      var zeroOffs = tracks.map(function (t) { return t.chunks.map(function () { return 0; }); });
      var moovLen = moov(zeroOffs).length, mdatHd = bigMdat ? 16 : 8, at0 = ftyp.length + moovLen + mdatHd;
      var offs = tracks.map(function () { return []; }), p = at0;
      all.forEach(function (c) { offs[c.ti].push(p); p += c.size; });
      var parts = [ftyp, moov(offs)];
      if (bigMdat) parts.push(cat([u32(1), str("mdat"), u64(payload + 16)])); else parts.push(cat([u32(payload + 8), str("mdat")]));
      all.forEach(function (c) { var d = datas[c.ti]; for (var i = c.first; i < c.first + c.count; i++) parts.push(ref(d[i])); });
      return { parts: parts, type: "video/mp4", size: partsSize(parts) };
    }
    function mux(o) { return toBlob(layout(o)); }
    return { mux: mux, parts: layout };
  })();


  /* ---------- streaming the parts out ----------
     sink: { write(Uint8Array) → Promise } (an OPFS FileSystemWritableFileStream). readRange(off, len) → Promise<Uint8Array>
     reads the spool file; neighbouring chunks are served from one window read instead of one read per frame. */
  function windowReader(readRange, win) {
    win = win || 4 * 1048576;
    var w0 = -1, wb = null;
    return async function (off, len) {
      if (wb && off >= w0 && off + len <= w0 + wb.length) return wb.subarray(off - w0, off - w0 + len);
      if (len >= win) { wb = null; return readRange(off, len); }
      wb = await readRange(off, win); w0 = off;
      if (wb.length < len) throw new Error("spool read short at " + off);
      return wb.subarray(0, len);
    };
  }
  async function writeParts(parts, sink, readRange, onProgress) {
    var rd = readRange ? windowReader(readRange) : null, buf = [], bufN = 0, done = 0, total = partsSize(parts), FL = 1048576;
    async function out() { if (!bufN) return; var b = buf.length === 1 ? buf[0] : Ebml.cat(buf); buf = []; bufN = 0; await sink.write(b); }
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i], b, spooled = false;
      if (p.ref) {
        if (p.ref.data) b = p.ref.data;
        else {
          if (!rd) throw new Error("chunk " + i + " is spooled but no reader was given");
          b = (await rd(p.ref.off, p.ref.size)).slice(); spooled = true; /* own copy: the window is reused */
        }
      } else b = p;
      if (!b.length) continue;
      if (b.length >= FL) { await out(); await sink.write(b); }
      else { buf.push(b); bufN += b.length; if (bufN >= FL) await out(); }
      done += b.length;
      if (onProgress && i % 200 === 0) onProgress(done / Math.max(1, total));
      if (spooled) b = null;
    }
    await out();
    if (onProgress) onProgress(1);
    return done;
  }

  /* ---------- MP4 demux (video track sample table) ---------- */
  function rd32(b, o) { return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]; }
  function rd64(b, o) { return rd32(b, o) * 4294967296 + rd32(b, o + 4); }
  function typ(b, o) { return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]); }
  /* children of a box body [s, e) → [{ type, s (body start), e }] */
  function boxes(b, s, e) {
    var out = [];
    while (s + 8 <= e) {
      var size = rd32(b, s), t = typ(b, s + 4), hd = 8;
      if (size === 1) { size = rd64(b, s + 8); hd = 16; } else if (size === 0) size = e - s;
      if (size < hd || s + size > e) break;
      out.push({ type: t, s: s + hd, e: s + size }); s += size;
    }
    return out;
  }
  function child(b, box, t) { if (!box) return null; var l = boxes(b, box.s, box.e); for (var i = 0; i < l.length; i++) if (l[i].type === t) return l[i]; return null; }
  function path(b, box, names) { var x = box; for (var i = 0; i < names.length && x; i++) x = child(b, x, names[i]); return x; }
  function hex2(n) { return (n < 16 ? "0" : "") + n.toString(16); }
  /* top level: walk the file box by box with small reads until moov is found (it may sit before or after mdat) */
  async function mp4Index(readRange, fileSize) {
    var pos = 0, moov = null;
    while (pos + 8 <= fileSize) {
      var h = await readRange(pos, Math.min(16, fileSize - pos)), size = rd32(h, 0), t = typ(h, 4);
      if (size === 1) size = rd64(h, 8); else if (size === 0) size = fileSize - pos;
      if (size < 8) throw new Error("mp4: bad box at " + pos);
      if (t === "moov") { if (size > 256 * 1048576) throw new Error("mp4: moov too large"); moov = await readRange(pos, size); break; }
      pos += size;
    }
    if (!moov) throw new Error("mp4: no moov box");
    return mp4Parse(moov);
  }
  /* ---------- codec strings for WebCodecs (from the stream's own configuration record) ---------- */
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function avcCodec(fourcc, avcC) { return avcC && avcC.length >= 4 ? (fourcc || "avc1") + "." + hex2(avcC[1]) + hex2(avcC[2]) + hex2(avcC[3]) : ""; }
  /* HEVCDecoderConfigurationRecord → "hvc1.1.6.L93.B0" (ISO/IEC 14496-15 annex E) */
  function hevcCodec(fourcc, c) {
    if (!c || c.length < 23) return "";
    var space = c[1] >> 6, tier = (c[1] >> 5) & 1, prof = c[1] & 31, compat = rd32(c, 2), rev = 0, i;
    for (i = 0; i < 32; i++) { rev = (rev * 2) + (compat & 1); compat = compat >>> 1; }
    var cons = [];
    for (i = 6; i < 12; i++) cons.push(c[i]);
    while (cons.length && !cons[cons.length - 1]) cons.pop();
    return (fourcc || "hvc1") + "." + ["", "A", "B", "C"][space] + prof + "." + rev.toString(16).toUpperCase() + "." + (tier ? "H" : "L") + c[12] +
      cons.map(function (x) { return "." + x.toString(16).toUpperCase(); }).join("");
  }
  /* AV1CodecConfigurationRecord → "av01.0.08M.08" */
  function av1Codec(c) {
    if (!c || c.length < 4 || !(c[0] & 0x80)) return "";
    var prof = c[1] >> 5, lvl = c[1] & 31, tier = c[2] >> 7, hi = (c[2] >> 6) & 1, tw = (c[2] >> 5) & 1;
    return "av01." + prof + "." + pad2(lvl) + (tier ? "H" : "M") + "." + pad2(tw ? 12 : hi ? 10 : 8);
  }
  /* VP9: from vpcC (MP4: profile, level, bit depth) or, without one, the first key frame's header + the picture size */
  function vp9Level(w, h) { var a = (w || 1920) * (h || 1080); return a <= 921600 ? 31 : a <= 2228224 ? 41 : 51; }
  function vp9Codec(o) {
    o = o || {};
    var prof = o.profile, depth = o.bitDepth, lvl = o.level;
    if (prof == null && o.frame && o.frame.length && (o.frame[0] >> 6) === 2) prof = (((o.frame[0] >> 4) & 1) << 1) | ((o.frame[0] >> 5) & 1);
    if (prof == null) prof = 0;
    if (!depth) depth = prof >= 2 ? 10 : 8;
    if (!lvl) lvl = vp9Level(o.width, o.height);
    return "vp09." + pad2(prof) + "." + pad2(lvl) + "." + pad2(depth);
  }
  /* Matroska CodecPrivate for V_VP9: optional (id, length, value) features — 1 profile, 2 level, 3 bit depth */
  function vp9Private(p) {
    var o = {}, i = 0;
    while (p && i + 2 <= p.length) { var id = p[i], n = p[i + 1], v = p[i + 2]; if (n === 1) { if (id === 1) o.profile = v; else if (id === 2) o.level = v; else if (id === 3) o.bitDepth = v; } i += 2 + n; }
    return o;
  }
  /* MPEG-4 descriptors inside esds: the size is 1–4 bytes with a continuation bit */
  function descAt(b, p, e) {
    if (p + 2 > e) return null;
    var tag = b[p++], n = 0, k = 0, x;
    do { x = b[p++]; n = (n << 7) | (x & 127); k++; } while ((x & 128) && k < 4 && p < e);
    return { tag: tag, s: p, e: Math.min(e, p + n) };
  }
  /* esds → { oti, asc }: oti 0x40 is AAC (asc = AudioSpecificConfig), 0x69 / 0x6B MP3 */
  function esdsInfo(b, s, e) {
    var es = descAt(b, s + 4, e);
    if (!es || es.tag !== 3) return null;
    var p = es.s + 2, fl = b[p++];
    if (fl & 0x80) p += 2;
    if (fl & 0x40) p += 1 + b[p];
    if (fl & 0x20) p += 2;
    var dc = descAt(b, p, es.e);
    if (!dc || dc.tag !== 4) return null;
    var out = { oti: b[dc.s], asc: null }, ds = descAt(b, dc.s + 13, dc.e);
    if (ds && ds.tag === 5) out.asc = b.slice(ds.s, ds.e);
    return out;
  }
  function aacCodec(asc) {
    if (!asc || !asc.length) return "mp4a.40.2";
    var aot = asc[0] >> 3;
    if (aot === 31 && asc.length > 1) aot = 32 + (((asc[0] & 7) << 3) | (asc[1] >> 5));
    return "mp4a.40." + aot;
  }
  /* AudioSpecificConfig → { rate, channels } (the sample entry's own numbers can be wrong for HE-AAC) */
  var AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  function ascInfo(asc) {
    if (!asc || asc.length < 2) return null;
    var fi = ((asc[0] & 7) << 1) | (asc[1] >> 7), ch = (asc[1] >> 3) & 15;
    if ((asc[0] >> 3) === 31 || fi === 15) return null;
    return { rate: AAC_RATES[fi] || 0, channels: ch === 7 ? 8 : ch };
  }

  /* one trak's sample table → [{ off, size, dts, pts, key }] (µs, in decode order) */
  function trakSamples(b, tk, ts, stbl, keyed) {
    var tbl = {};
    boxes(b, stbl.s, stbl.e).forEach(function (x) { tbl[x.type] = x; });
    function cnt(x) { return x ? rd32(b, x.s + 4) : 0; }
    var n = 0, sizes = [];
    if (tbl.stsz) { var fixed = rd32(b, tbl.stsz.s + 4); n = rd32(b, tbl.stsz.s + 8); for (var k = 0; k < n; k++) sizes.push(fixed || rd32(b, tbl.stsz.s + 12 + 4 * k)); }
    var dts = [], t = 0, q = 0;
    if (tbl.stts) for (var e = 0; e < cnt(tbl.stts); e++) { var sc = rd32(b, tbl.stts.s + 8 + 8 * e), dl = rd32(b, tbl.stts.s + 12 + 8 * e); for (var z = 0; z < sc && q < n; z++, q++) { dts.push(t); t += dl; } }
    while (dts.length < n) dts.push(t);
    var cto = []; for (var c0 = 0; c0 < n; c0++) cto.push(0);
    if (tbl.ctts) {
      var cv = b[tbl.ctts.s], q2 = 0;
      for (var e2 = 0; e2 < cnt(tbl.ctts); e2++) { var c2 = rd32(b, tbl.ctts.s + 8 + 8 * e2), o2 = rd32(b, tbl.ctts.s + 12 + 8 * e2); if (cv === 1) o2 = o2 | 0; for (var z2 = 0; z2 < c2 && q2 < n; z2++, q2++) cto[q2] = o2; }
    }
    var keys = null;
    if (keyed && tbl.stss) { keys = {}; for (var e3 = 0; e3 < cnt(tbl.stss); e3++) keys[rd32(b, tbl.stss.s + 8 + 4 * e3) - 1] = 1; }
    var offs = [];
    if (tbl.stco) for (var e4 = 0; e4 < cnt(tbl.stco); e4++) offs.push(rd32(b, tbl.stco.s + 8 + 4 * e4));
    else if (tbl.co64) for (var e5 = 0; e5 < cnt(tbl.co64); e5++) offs.push(rd64(b, tbl.co64.s + 8 + 8 * e5));
    var stsc = [];
    if (tbl.stsc) for (var e6 = 0; e6 < cnt(tbl.stsc); e6++) stsc.push([rd32(b, tbl.stsc.s + 8 + 12 * e6), rd32(b, tbl.stsc.s + 12 + 12 * e6)]);
    /* edit list: the first edit's media_time shifts presentation (what <video>.currentTime shows) */
    var shift = 0, elst = path(b, tk, ["edts", "elst"]);
    if (elst && cnt(elst)) { var mt = b[elst.s] === 1 ? rd64(b, elst.s + 16) : rd32(b, elst.s + 12) | 0; if (mt > 0) shift = mt; }
    var samples = [], si = 0;
    for (var ch = 0; ch < offs.length && si < n; ch++) {
      var per = 0; for (var r = 0; r < stsc.length; r++) { if (stsc[r][0] - 1 <= ch) per = stsc[r][1]; else break; }
      var off = offs[ch];
      for (var p = 0; p < per && si < n; p++, si++) {
        samples.push({ off: off, size: sizes[si], dts: Math.round(dts[si] * 1e6 / ts), pts: Math.round((dts[si] + cto[si] - shift) * 1e6 / ts), key: keys ? !!keys[si] : true });
        off += sizes[si];
      }
    }
    return samples;
  }
  function trakTs(b, tk) { var mdhd = path(b, tk, ["mdia", "mdhd"]); if (!mdhd) throw new Error("mp4: no mdhd"); return b[mdhd.s] === 1 ? rd32(b, mdhd.s + 20) : rd32(b, mdhd.s + 12); }
  /* the first sound track: { kind, codec, description, sampleRate, channels, samples } or null when there is none.
     codec is "" for a format WebCodecs has no name for (AC-3, ALAC…): the caller then falls back. */
  function mp4Audio(b, traks) {
    var tk = null;
    for (var i = 0; i < traks.length && !tk; i++) { var hd = path(b, traks[i], ["mdia", "hdlr"]); if (hd && typ(b, hd.s + 8) === "soun") tk = traks[i]; }
    if (!tk) return null;
    var ts = trakTs(b, tk), stbl = path(b, tk, ["mdia", "minf", "stbl"]);
    if (!stbl) return null;
    var stsd = child(b, stbl, "stsd"), ent = stsd ? boxes(b, stsd.s + 8, stsd.e)[0] : null;
    if (!ent) return null;
    var ver = (b[ent.s + 8] << 8) | b[ent.s + 9], ch = (b[ent.s + 16] << 8) | b[ent.s + 17], rate = rd32(b, ent.s + 24) >>> 16;
    var kidAt = ent.s + 28 + (ver === 1 ? 16 : ver === 2 ? 36 : 0), sub = boxes(b, kidAt, ent.e);
    var codec = "", desc = null, kind = ent.type;
    if (kind === "mp4a") {
      var es = sub.filter(function (x) { return x.type === "esds"; })[0], info = es ? esdsInfo(b, es.s, es.e) : null;
      if (info && info.oti === 0x40) { desc = info.asc; codec = aacCodec(desc); var ai = ascInfo(desc); if (ai) { if (ai.rate) rate = ai.rate; if (ai.channels) ch = ai.channels; } }
      else if (info && (info.oti === 0x69 || info.oti === 0x6B)) codec = "mp3";
    } else if (kind === "Opus") { codec = "opus"; rate = 48000; }
    else if (kind === ".mp3") codec = "mp3";
    return { kind: kind, codec: codec, description: desc, sampleRate: rate || 48000, channels: ch || 2, timescale: ts, samples: trakSamples(b, tk, ts, stbl, false) };
  }
  /* moov bytes → { kind, codec, description, width, height, timescale, rotated, samples: [{ off, size, dts, pts, key }] (µs),
     audio: mp4Audio() }. codec is "" when the video format is one WebCodecs cannot be asked about. */
  function mp4Parse(b) {
    var top = boxes(b, 0, b.length)[0];
    if (!top || top.type !== "moov") throw new Error("mp4: not a moov box");
    var traks = boxes(b, top.s, top.e).filter(function (x) { return x.type === "trak"; }), tk = null;
    for (var i = 0; i < traks.length && !tk; i++) { var hd = path(b, traks[i], ["mdia", "hdlr"]); if (hd && typ(b, hd.s + 8) === "vide") tk = traks[i]; }
    if (!tk) throw new Error("mp4: no video track");
    var ts = trakTs(b, tk);
    var tkhd = child(b, tk, "tkhd"), rotated = false;
    if (tkhd) {
      var mo = tkhd.s + (b[tkhd.s] === 1 ? 52 : 40);
      var ma = rd32(b, mo) | 0, mb = rd32(b, mo + 4) | 0, mc = rd32(b, mo + 12) | 0, md = rd32(b, mo + 16) | 0;
      rotated = !(ma > 0 && md > 0 && mb === 0 && mc === 0);
    }
    var stbl = path(b, tk, ["mdia", "minf", "stbl"]);
    if (!stbl) throw new Error("mp4: no stbl");
    var stsd = child(b, stbl, "stsd"), ent = stsd ? boxes(b, stsd.s + 8, stsd.e)[0] : null;
    var codec = "", desc = null, width = 0, height = 0, kind = ent ? ent.type : "";
    if (ent) {
      width = (b[ent.s + 24] << 8) | b[ent.s + 25]; height = (b[ent.s + 26] << 8) | b[ent.s + 27];
      var sub = boxes(b, ent.s + 78, ent.e);
      var cfg = function (t) { return sub.filter(function (x) { return x.type === t; })[0]; };
      if (kind === "avc1" || kind === "avc3") {
        var avcC = cfg("avcC");
        if (avcC) { desc = b.slice(avcC.s, avcC.e); codec = avcCodec(kind, desc); }
      } else if (kind === "hvc1" || kind === "hev1") {
        var hvcC = cfg("hvcC");
        if (hvcC) { desc = b.slice(hvcC.s, hvcC.e); codec = hevcCodec(kind, desc); }
      } else if (kind === "av01") {
        var av1C = cfg("av1C");
        codec = av1C ? av1Codec(b.subarray(av1C.s, av1C.e)) : "av01.0.08M.08";
      } else if (kind === "vp09") {
        var vpcC = cfg("vpcC");
        codec = vpcC ? vp9Codec({ profile: b[vpcC.s + 4], level: b[vpcC.s + 5], bitDepth: b[vpcC.s + 6] >> 4, width: width, height: height }) : vp9Codec({ width: width, height: height });
      } else if (kind === "vp08") codec = "vp8";
    }
    var samples = trakSamples(b, tk, ts, stbl, true), audio = null;
    try { audio = mp4Audio(b, traks); } catch (e) { audio = null; }
    return { kind: kind, codec: codec, description: desc, width: width, height: height, timescale: ts, rotated: rotated, samples: samples, audio: audio };
  }

  /* ---------- Matroska / WebM demux (video + first audio track) ----------
     Walks the file element by element through a sliding window (Cues are not needed: every block is visited once), so
     memory holds only the sample table. → { container: "webm", durationUs, video: { codec, description, width, height,
     rotated: false, samples }, audio: { codec, description, sampleRate, channels, samples } | null }. A track with
     ContentEncoding (header stripping / compression) is refused: its blocks are not plain frames. */
  var MKV_TOP = [0x1F43B675, 0x1C53BB6B, 0x1254C367, 0x1043A770, 0x1941A469, 0x1549A966, 0x1654AE6B, 0x114D9B74];
  function vlenW(x) { for (var w = 1; w <= 8; w++) if (x & (0x80 >> (w - 1))) return w; return 0; }
  function ebHead(u, p) {
    var wi = vlenW(u[p]); if (!wi || wi > 4 || p + wi >= u.length) return null;
    var id = 0, k; for (k = 0; k < wi; k++) id = id * 256 + u[p + k];
    var q = p + wi, ws = vlenW(u[q]); if (!ws || q + ws > u.length) return null;
    var sz = u[q] & (0xff >> ws), ones = sz === (0xff >> ws);
    for (k = 1; k < ws; k++) { sz = sz * 256 + u[q + k]; if (u[q + k] !== 255) ones = false; }
    return { id: id, size: ones ? -1 : sz, hl: wi + ws };
  }
  function ebKids(u, s, e) { var out = [], p = s; while (p < e) { var h = ebHead(u, p); if (!h || h.size < 0) break; out.push({ id: h.id, s: p + h.hl, e: Math.min(e, p + h.hl + h.size) }); p += h.hl + h.size; } return out; }
  function ebUint(u, s, e) { var v = 0; for (var p = s; p < e; p++) v = v * 256 + u[p]; return v; }
  function ebFloat(u, s, e) { var dv = new DataView(u.buffer, u.byteOffset + s, e - s); return e - s === 4 ? dv.getFloat32(0) : e - s === 8 ? dv.getFloat64(0) : 0; }
  function ebStr(u, s, e) { return String.fromCharCode.apply(null, u.subarray(s, e)).replace(/\0+$/, ""); }
  function mkvTrack(u, s, e) {
    var t = { num: 0, type: 0, codecId: "", priv: null, width: 0, height: 0, sr: 0, ch: 0, delay: 0, encoded: false };
    ebKids(u, s, e).forEach(function (c) {
      if (c.id === 0xD7) t.num = ebUint(u, c.s, c.e);
      else if (c.id === 0x83) t.type = ebUint(u, c.s, c.e);
      else if (c.id === 0x86) t.codecId = ebStr(u, c.s, c.e);
      else if (c.id === 0x63A2) t.priv = u.slice(c.s, c.e);
      else if (c.id === 0x56AA) t.delay = ebUint(u, c.s, c.e);
      else if (c.id === 0x6D80) t.encoded = true;
      else if (c.id === 0xE0) ebKids(u, c.s, c.e).forEach(function (v) { if (v.id === 0xB0) t.width = ebUint(u, v.s, v.e); if (v.id === 0xBA) t.height = ebUint(u, v.s, v.e); });
      else if (c.id === 0xE1) ebKids(u, c.s, c.e).forEach(function (a) { if (a.id === 0xB5) t.sr = ebFloat(u, a.s, a.e); if (a.id === 0x9F) t.ch = ebUint(u, a.s, a.e); });
    });
    return t;
  }
  /* Matroska codec ids → WebCodecs config ("" when WebCodecs has no name for it) */
  function mkvVideoConf(t, firstFrame) {
    var c = t.codecId;
    if (c === "V_VP8") return { codec: "vp8", description: null };
    if (c === "V_VP9") { var o = vp9Private(t.priv); o.frame = firstFrame; o.width = t.width; o.height = t.height; return { codec: vp9Codec(o), description: null }; }
    if (c === "V_AV1") return { codec: av1Codec(t.priv) || "av01.0.08M.08", description: null };
    if (c === "V_MPEG4/ISO/AVC") return { codec: avcCodec("avc1", t.priv), description: t.priv };
    if (c === "V_MPEGH/ISO/HEVC") { var inBand = t.priv && t.priv.length >= 23 && t.priv[22] === 0; return { codec: hevcCodec(inBand ? "hev1" : "hvc1", t.priv), description: inBand ? null : t.priv }; }
    return { codec: "", description: null };
  }
  function mkvAudioConf(t) {
    var c = t.codecId, sr = Math.round(t.sr || 48000), ch = t.ch || 2;
    if (/^A_AAC/.test(c)) {
      var asc = t.priv;
      if (!asc || asc.length < 2) { var fi = AAC_RATES.indexOf(sr); if (fi < 0) fi = 4; asc = new Uint8Array([(2 << 3) | (fi >> 1), ((fi & 1) << 7) | (ch << 3)]); }
      return { codec: aacCodec(asc), description: asc, sampleRate: sr, channels: ch };
    }
    if (c === "A_OPUS") return { codec: "opus", description: t.priv || null, sampleRate: 48000, channels: ch };
    if (c === "A_VORBIS") return { codec: "vorbis", description: t.priv, sampleRate: sr, channels: ch };
    if (c === "A_FLAC") return { codec: "flac", description: t.priv, sampleRate: sr, channels: ch };
    if (c === "A_MPEG/L3") return { codec: "mp3", description: null, sampleRate: sr, channels: ch };
    return { codec: "", description: null, sampleRate: sr, channels: ch };
  }
  async function mkvIndex(readRange, fileSize, opt) {
    opt = opt || {};
    var rd = windowReader(readRange, opt.window || 1048576), pos = 0;
    async function head(at) { var n = Math.min(12, fileSize - at); if (n < 2) return null; var u = await rd(at, n); return ebHead(u, 0); }
    var h = await head(0);
    if (!h || h.id !== 0x1A45DFA3) throw new Error("mkv: not an EBML file");
    pos = h.hl + h.size;
    var seg = await head(pos);
    if (!seg || seg.id !== 0x18538067) throw new Error("mkv: no Segment");
    pos += seg.hl;
    var segEnd = seg.size < 0 ? fileSize : Math.min(fileSize, pos + seg.size);
    var scale = 1e6, dur = 0, vt = null, at = null, vs = [], as = [], firstV = null, stopUs = opt.untilUs == null ? Infinity : opt.untilUs;
    async function block(off, size, cts, isSimple, key) {
      var hb = await rd(off, Math.min(size, 4096)), w = vlenW(hb[0]), tn = hb[0] & (0xff >> w), k;
      for (k = 1; k < w; k++) tn = tn * 256 + hb[k];
      var tr = vt && tn === vt.num ? "v" : at && tn === at.num ? "a" : "";
      if (!tr) return 0;
      var tc = (hb[w] << 8) | hb[w + 1]; if (tc & 0x8000) tc -= 0x10000;
      var fl = hb[w + 2], lac = (fl >> 1) & 3, p = w + 3, us = Math.round((cts + tc) * scale / 1000);
      if (isSimple) key = !!(fl & 0x80);
      var list = [];
      if (!lac) list.push([p, size]);
      else {
        if (tr === "v") throw new Error("mkv: laced video blocks");
        var nf = hb[p++] + 1, sz = [], b, sum = 0;
        if (lac === 1) { for (k = 0; k < nf - 1; k++) { var s1 = 0; do { b = hb[p++]; s1 += b; } while (b === 255); sz.push(s1); } }
        else if (lac === 3) {
          var vw = vlenW(hb[p]), v = hb[p] & (0xff >> vw); for (k = 1; k < vw; k++) v = v * 256 + hb[p + k]; p += vw; sz.push(v);
          for (k = 1; k < nf - 1; k++) { vw = vlenW(hb[p]); var dv = hb[p] & (0xff >> vw); for (var q = 1; q < vw; q++) dv = dv * 256 + hb[p + q]; p += vw; dv -= Math.pow(2, 7 * vw - 1) - 1; v += dv; sz.push(v); }
        } else { var each = Math.floor((size - p) / nf); for (k = 0; k < nf - 1; k++) sz.push(each); }
        for (k = 0; k < sz.length; k++) sum += sz[k];
        sz.push(size - p - sum);
        for (k = 0; k < nf; k++) { list.push([p, p + sz[k]]); p += sz[k]; }
      }
      list.forEach(function (x) {
        if (x[1] <= x[0]) return;
        var smp = { off: off + x[0], size: x[1] - x[0], dts: us, pts: us, key: tr === "a" ? true : key };
        (tr === "v" ? vs : as).push(smp);
      });
      if (tr === "v" && !firstV && list.length) firstV = (await rd(off + list[0][0], Math.min(16, list[0][1] - list[0][0]))).slice();
      return tr === "v" ? us : 0;
    }
    while (pos < segEnd) {
      var x = await head(pos);
      if (!x) break;
      var dat = pos + x.hl;
      if (x.id === 0x1549A966 || x.id === 0x1654AE6B) {
        if (x.size < 0 || x.size > 64 * 1048576) throw new Error("mkv: bad header element");
        var u = await readRange(dat, x.size), kids = ebKids(u, 0, u.length);
        if (x.id === 0x1549A966) kids.forEach(function (c) { if (c.id === 0x2AD7B1) scale = ebUint(u, c.s, c.e) || 1e6; if (c.id === 0x4489) dur = ebFloat(u, c.s, c.e); });
        else kids.forEach(function (te) {
          if (te.id !== 0xAE) return;
          var t = mkvTrack(u, te.s, te.e);
          if (t.type === 1 && !vt) vt = t; else if (t.type === 2 && !at) at = t;
        });
        if (x.id === 0x1654AE6B) {
          if (!vt) throw new Error("mkv: no video track");
          if (vt.encoded) throw new Error("mkv: video track uses ContentEncoding");
          if (at && at.encoded) at = null;
        }
        pos = dat + x.size;
      } else if (x.id === 0x1F43B675) {
        if (!vt) throw new Error("mkv: cluster before tracks");
        var cend = x.size < 0 ? segEnd : Math.min(segEnd, dat + x.size), cts = 0, lastV = 0;
        pos = dat;
        while (pos < cend) {
          var c = await head(pos);
          if (!c) { pos = cend; break; }
          if (x.size < 0 && MKV_TOP.indexOf(c.id) >= 0) break;
          if (c.size < 0) throw new Error("mkv: unknown size inside a cluster");
          var cd = pos + c.hl;
          if (c.id === 0xE7) cts = ebUint(await rd(cd, c.size), 0, c.size);
          else if (c.id === 0xA3) lastV = (await block(cd, c.size, cts, true, false)) || lastV;
          else if (c.id === 0xA0) {
            var bl = null, ref = false, gp = cd;
            /* the group's children: Block (A1) and ReferenceBlock (FB = not a key frame); read headers one by one */
            while (gp < cd + c.size) { var g = await head(gp); if (!g || g.size < 0) break; if (g.id === 0xA1) bl = { off: gp + g.hl, size: g.size }; else if (g.id === 0xFB) ref = true; gp += g.hl + g.size; }
            if (bl) lastV = (await block(bl.off, bl.size, cts, false, !ref)) || lastV;
          }
          pos = cd + c.size;
        }
        if (x.size >= 0) pos = cend;
        if (lastV > stopUs) break;
      } else {
        if (x.size < 0) break;
        pos = dat + x.size;
      }
    }
    if (!vt) throw new Error("mkv: no video track");
    var vc = mkvVideoConf(vt, firstV), ac = at ? mkvAudioConf(at) : null;
    var delayUs = at ? Math.round(at.delay / 1000) : 0;
    if (ac && delayUs) as.forEach(function (s) { s.pts -= delayUs; });
    return {
      container: "webm", durationUs: Math.round(dur * scale / 1000),
      kind: vt.codecId, codec: vc.codec, description: vc.description, width: vt.width, height: vt.height, rotated: false, samples: vs,
      audio: ac ? { kind: at.codecId, codec: ac.codec, description: ac.description, sampleRate: ac.sampleRate, channels: ac.channels, samples: as } : null
    };
  }

  /* ---------- streaming audio: pure pieces (tested under Node) ----------
     downmix(): any channel count → 1 or 2 (5.1 → stereo the way Web Audio does it: L + 0.7071·(C + SL)).
     Resampler: linear interpolation that carries its state across blocks, so cutting the stream into blocks adds no clicks.
     Framer: blocks of any length → fixed-size frames (960 for Opus, 1024 for AAC), the remainder kept for the next block.
     audioRange(): which packets to decode for [t0, t1). */
  function downmix(planes, outCh) {
    var n = planes.length ? planes[0].length : 0, inCh = planes.length;
    if (inCh === outCh) return planes;
    if (outCh === 1) { var m = new Float32Array(n), k = 1 / Math.min(2, inCh); for (var i = 0; i < n; i++) m[i] = (planes[0][i] + (inCh > 1 ? planes[1][i] : 0)) * k; return [m]; }
    if (inCh === 1) return [planes[0], planes[0].slice()];
    var L = new Float32Array(n), R = new Float32Array(n), g = 0.7071067811865476;
    for (var j = 0; j < n; j++) {
      var l = planes[0][j], r = planes[1][j];
      if (inCh >= 6) { var c = planes[2][j], sl = planes[4][j], sr = planes[5][j]; l += g * (c + sl); r += g * (c + sr); }
      else if (inCh >= 3) { var c3 = planes[2][j]; l += g * c3; r += g * c3; }
      L[j] = l; R[j] = r;
    }
    return [L, R];
  }
  function Resampler(inRate, outRate, ch) {
    this.r = inRate / outRate; this.ch = ch; this.pos = 0; this.last = null; this.same = inRate === outRate;
  }
  /* planes: Float32Array per channel (same length) → resampled planes */
  Resampler.prototype.push = function (planes) {
    if (this.same) return planes;
    var n = planes[0].length, ch = this.ch, r = this.r;
    if (!n) return planes.map(function () { return new Float32Array(0); });
    /* x[-1] is the previous block's last sample: index i of the joined stream is planes[i - 1] (or last for i = 0) */
    if (!this.last) this.pos = 1; /* first block: nothing before it, start on its own first sample */
    var prev = this.last || planes.map(function (p) { return p[0]; });
    var avail = n, outN = Math.max(0, Math.ceil((avail - this.pos) / r)), out = [], c, k;
    for (c = 0; c < ch; c++) out.push(new Float32Array(outN));
    var p = this.pos;
    for (k = 0; k < outN; k++, p += r) {
      var i = Math.floor(p), f = p - i;
      for (c = 0; c < ch; c++) {
        var src = planes[c], a = i === 0 ? prev[c] : src[i - 1], b = i < n ? src[i] : src[n - 1];
        out[c][k] = a + (b - a) * f;
      }
    }
    this.pos = p - n;
    this.last = planes.map(function (pl) { return pl[n - 1]; });
    return out;
  };
  function Framer(ch, size) { this.ch = ch; this.size = size; this.buf = []; this.n = 0; for (var c = 0; c < ch; c++) this.buf.push(new Float32Array(size)); }
  /* → array of frames, each an array of `ch` Float32Array(size); end=true also returns the short last frame */
  Framer.prototype.push = function (planes, end) {
    var out = [], n = planes && planes.length ? planes[0].length : 0, o = 0, c;
    while (o < n) {
      var take = Math.min(this.size - this.n, n - o);
      for (c = 0; c < this.ch; c++) this.buf[c].set(planes[c].subarray(o, o + take), this.n);
      this.n += take; o += take;
      if (this.n === this.size) { out.push(this.buf); this.buf = []; for (c = 0; c < this.ch; c++) this.buf.push(new Float32Array(this.size)); this.n = 0; }
    }
    if (end && this.n) { var last = this.buf.map(function (b, i) { return b.subarray(0, this.n); }, this); out.push(last); this.n = 0; }
    return out;
  };
  /* packets [i0, i1) to decode for [t0Us, t1Us): a little earlier than t0 (AAC needs one packet of warm-up) */
  function audioRange(samples, t0Us, t1Us, padUs) {
    padUs = padUs == null ? 100000 : padUs;
    var i0 = 0, i1 = samples.length;
    while (i0 < samples.length && samples[i0].pts < t0Us - padUs) i0++;
    if (isFinite(t1Us)) { i1 = i0; while (i1 < samples.length && samples[i1].pts < t1Us + padUs) i1++; }
    return [i0, i1];
  }
  /* where decoded audio goes on the output timeline: trims what is before t0, fills a gap with silence, never runs past
     the wanted length. Pure; returns { skip, pad, take } in samples for a block of n samples starting at tsUs. */
  function placeBlock(st, tsUs, n, rate) {
    var at = Math.round((tsUs - st.t0Us) * rate / 1e6), skip = 0, pad = 0;
    if (!st.started) {
      if (at + n <= 0) return { skip: n, pad: 0, take: 0 };
      st.started = true;
      if (at < 0) skip = -at; else pad = at;
    } else if (at - st.written > rate * 0.05) pad = at - st.written;
    var room = Math.max(0, st.total - st.written);
    pad = Math.min(pad, room);
    var take = Math.max(0, Math.min(n - skip, room - pad));
    st.written += pad + take;
    return { skip: skip, pad: pad, take: take };
  }


  /* the last key sample whose presentation time is at or before tUs (decoding starts there) */
  function keyBefore(samples, tUs) {
    var best = 0;
    for (var i = 0; i < samples.length; i++) if (samples[i].key && samples[i].pts <= tUs) best = i;
    return best;
  }

  /* ---------- VideoDecoder frame source (browser only) ----------
     at(tUs) → the decoded VideoFrame on screen at that time. The source owns it (do not close it); it stays valid until
     the next at(). Frames leave the decoder in presentation order; only a handful are held at once. */
  function frameSource(file, idx, t0Us) {
    var VD = root.VideoDecoder, EVC = root.EncodedVideoChunk;
    var s = idx.samples, next = keyBefore(s, t0Us), queue = [], cur = null, err = null, flushed = false, wake = null;
    function poke() { if (wake) { var w = wake; wake = null; w(); } }
    var dec = new VD({ output: function (f) { queue.push(f); poke(); }, error: function (e) { err = e; poke(); } });
    dec.configure({ codec: idx.codec, description: idx.description || undefined });
    function nap(ms) { return new Promise(function (r) { var t = setTimeout(function () { wake = null; r(); }, ms); wake = function () { clearTimeout(t); r(); }; }); }
    async function feed(k) {
      for (var j = 0; j < k && next < s.length; j++, next++) {
        var x = s[next], data = new Uint8Array(await file.slice(x.off, x.off + x.size).arrayBuffer());
        dec.decode(new EVC({ type: x.key ? "key" : "delta", timestamp: x.pts, data: data }));
      }
    }
    return {
      at: async function (tUs) {
        for (var guard = 0; guard < 200000; guard++) {
          if (err) throw err;
          while (queue.length && queue[0].timestamp <= tUs) { if (cur) cur.close(); cur = queue.shift(); }
          if (queue.length) break;
          if (next < s.length) { if (dec.decodeQueueSize < 8) await feed(4); else await nap(20); if (!queue.length) await nap(15); continue; }
          if (!flushed) { flushed = true; await dec.flush(); continue; }
          break;
        }
        if (err) throw err;
        return cur || queue[0] || null;
      },
      close: function () {
        try { if (cur) cur.close(); queue.forEach(function (f) { f.close(); }); queue = []; cur = null; if (dec.state !== "closed") dec.close(); }
        catch (e) { if (root.zfQuiet) root.zfQuiet(e); }
      }
    };
  }

  /* ---------- streaming audio decode (browser only) ----------
     The source's own audio packets (mp4Index / mkvIndex) → AudioDecoder → downmix → 48 kHz → onPcm(planes), a few
     packets at a time. Nothing the size of the file or of its decoded sound is ever held: the old way read the whole
     file into memory and decoded all of it with decodeAudioData before encoding a single frame.
     o: { outCh, rate (48000), onPcm(planes) → Promise, cancelled() → bool, onProgress(fraction) }. Resolves the number
     of samples written, or -1 when cancelled. Throws (with a reason) when the browser cannot decode this format. */
  function adPlanes(ad) {
    var n = ad.numberOfFrames, ch = ad.numberOfChannels, out = [], c;
    try { for (c = 0; c < ch; c++) { var p = new Float32Array(n); ad.copyTo(p, { planeIndex: c, format: "f32-planar" }); out.push(p); } return out; }
    catch (e) { out = []; }
    var f = String(ad.format || ""), planar = /-planar$/.test(f), base = f.replace(/-planar$/, "");
    function conv(buf) {
      if (base === "f32") return new Float32Array(buf);
      if (base === "s16") { var a = new Int16Array(buf), r = new Float32Array(a.length); for (var i = 0; i < a.length; i++) r[i] = a[i] / 32768; return r; }
      if (base === "s32") { var b = new Int32Array(buf), r2 = new Float32Array(b.length); for (var j = 0; j < b.length; j++) r2[j] = b[j] / 2147483648; return r2; }
      var u = new Uint8Array(buf), r3 = new Float32Array(u.length); for (var k = 0; k < u.length; k++) r3[k] = (u[k] - 128) / 128; return r3;
    }
    if (planar) { for (c = 0; c < ch; c++) { var bb = new ArrayBuffer(ad.allocationSize({ planeIndex: c })); ad.copyTo(bb, { planeIndex: c }); out.push(conv(bb)); } return out; }
    var ib = new ArrayBuffer(ad.allocationSize({ planeIndex: 0 })); ad.copyTo(ib, { planeIndex: 0 });
    var all = conv(ib);
    for (c = 0; c < ch; c++) { var pl = new Float32Array(n); for (var x = 0; x < n; x++) pl[x] = all[x * ch + c]; out.push(pl); }
    return out;
  }
  function audioConfig(track) {
    var cfg = { codec: track.codec, sampleRate: track.sampleRate, numberOfChannels: track.channels };
    if (track.description) cfg.description = track.description;
    return cfg;
  }
  async function audioStream(file, track, t0Us, t1Us, o) {
    var AD = root.AudioDecoder, EAC = root.EncodedAudioChunk, rate = o.rate || 48000, outCh = o.outCh || 2;
    if (!AD || !EAC) throw new Error("AudioDecoder not available");
    if (!track || !track.codec) throw new Error("audio codec has no WebCodecs name (" + ((track && track.kind) || "none") + ")");
    var cfg = audioConfig(track), sup = null;
    try { sup = await AD.isConfigSupported(cfg); } catch (e) { sup = null; }
    if (!sup || !sup.supported) throw new Error("AudioDecoder does not support " + track.codec);
    var s = track.samples, rg = audioRange(s, t0Us, t1Us), outs = [], err = null, wake = null;
    function poke() { if (wake) { var w = wake; wake = null; w(); } }
    var dec = new AD({ output: function (ad) { outs.push(ad); poke(); }, error: function (e) { err = e; poke(); } });
    dec.configure(cfg);
    var st = { t0Us: t0Us, total: isFinite(t1Us) ? Math.max(0, Math.round((t1Us - t0Us) * rate / 1e6)) : Infinity, written: 0, started: false };
    var rs = null, read = windowReader(function (off, len) { return file.slice(off, off + len).arrayBuffer().then(function (b) { return new Uint8Array(b); }); }, 2 * 1048576);
    function quiet(n) { var l = []; for (var c = 0; c < outCh; c++) l.push(new Float32Array(n)); return l; }
    async function handle(ad) {
      var planes = downmix(adPlanes(ad), outCh);
      if (!rs) rs = new Resampler(ad.sampleRate, rate, outCh);
      var r = rs.push(planes), pl = placeBlock(st, ad.timestamp, r[0].length, rate);
      for (var left = pl.pad; left > 0; left -= rate) await o.onPcm(quiet(Math.min(rate, left)));
      if (pl.take) await o.onPcm(r.map(function (p) { return p.subarray(pl.skip, pl.skip + pl.take); }));
    }
    async function drain() { while (outs.length) { var ad = outs.shift(); try { await handle(ad); } finally { ad.close(); } } }
    function stop() { try { outs.forEach(function (a) { a.close(); }); outs = []; if (dec.state !== "closed") dec.close(); } catch (e) { if (root.zfQuiet) root.zfQuiet(e); } }
    try {
      for (var i = rg[0]; i < rg[1]; i++) {
        if (o.cancelled && o.cancelled()) { stop(); return -1; }
        if (err) throw err;
        var x = s[i], data = (await read(x.off, x.size)).slice();
        dec.decode(new EAC({ type: "key", timestamp: x.pts, data: data }));
        for (var g = 0; dec.decodeQueueSize > 16 && g < 500 && !err; g++) await new Promise(function (r) { var t = setTimeout(function () { wake = null; r(); }, 10); wake = function () { clearTimeout(t); r(); }; });
        await drain();
        if (o.onProgress && i % 200 === 0) o.onProgress((i - rg[0]) / Math.max(1, rg[1] - rg[0]));
        if (st.written >= st.total) break;
      }
      if (err) throw err;
      await dec.flush();
      await drain();
      if (err) throw err;
    } finally { stop(); }
    return st.written;
  }

  var ZFM = { Ebml: Ebml, opusHead: opusHead, u8fixed: u8fixed, webmParts: webmParts, muxWebm: muxWebm, Mp4: Mp4, partsSize: partsSize, toBlob: toBlob,
    windowReader: windowReader, writeParts: writeParts, mp4Index: mp4Index, mp4Parse: mp4Parse, keyBefore: keyBefore, frameSource: frameSource,
    avcCodec: avcCodec, hevcCodec: hevcCodec, av1Codec: av1Codec, vp9Codec: vp9Codec, vp9Private: vp9Private, aacCodec: aacCodec, ascInfo: ascInfo,
    mkvIndex: mkvIndex, mkvVideoConf: mkvVideoConf, mkvAudioConf: mkvAudioConf,
    downmix: downmix, Resampler: Resampler, Framer: Framer, audioRange: audioRange, placeBlock: placeBlock,
    adPlanes: adPlanes, audioConfig: audioConfig, audioStream: audioStream };
  root.ZFM = ZFM;
  if (typeof module !== "undefined" && module.exports) module.exports = ZFM;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
