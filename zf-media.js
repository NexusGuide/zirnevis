/* zf-media.js — the media byte work of «ساخت ویدیو (سریع)», kept out of the page so it can be tested under Node and so the
   output never has to be held in memory twice (window.ZFM in the page, module.exports for tests/).
   - Ebml / muxWebm / Mp4: the WebM and MP4 muxers. They describe the file as a list of parts: small header byte arrays
     plus references to the encoded chunks. A chunk keeps its bytes in RAM ({ data }) or only its place in a spool file
     on disk ({ off, size }); the muxers only need sizes.
   - writeParts(): streams those parts into a sink (an OPFS file), reading spooled chunks through a sliding window.
   - mp4Index(): a small MP4 demuxer (moov sample tables → each video sample's offset, size, time and key flag) so the
     fast export can decode the source with VideoDecoder instead of seeking the <video> element frame by frame.
   - frameSource(): VideoDecoder over mp4Index() samples, frame by frame in presentation order (browser only). */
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
  /* moov bytes → { codec, description, width, height, timescale, rotated, samples: [{ off, size, dts, pts, key }] (µs) } */
  function mp4Parse(b) {
    var top = boxes(b, 0, b.length)[0];
    if (!top || top.type !== "moov") throw new Error("mp4: not a moov box");
    var traks = boxes(b, top.s, top.e).filter(function (x) { return x.type === "trak"; }), tk = null;
    for (var i = 0; i < traks.length && !tk; i++) { var hd = path(b, traks[i], ["mdia", "hdlr"]); if (hd && typ(b, hd.s + 8) === "vide") tk = traks[i]; }
    if (!tk) throw new Error("mp4: no video track");
    var mdhd = path(b, tk, ["mdia", "mdhd"]);
    if (!mdhd) throw new Error("mp4: no mdhd");
    var ts = b[mdhd.s] === 1 ? rd32(b, mdhd.s + 20) : rd32(b, mdhd.s + 12);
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
      if (kind === "avc1" || kind === "avc3") {
        var avcC = sub.filter(function (x) { return x.type === "avcC"; })[0];
        if (avcC) { desc = b.slice(avcC.s, avcC.e); codec = kind + "." + hex2(desc[1]) + hex2(desc[2]) + hex2(desc[3]); }
      }
    }
    var tbl = {};
    boxes(b, stbl.s, stbl.e).forEach(function (x) { tbl[x.type] = x; });
    function cnt(x) { return x ? rd32(b, x.s + 4) : 0; }
    var n = 0, sizes = [];
    if (tbl.stsz) { var fixed = rd32(b, tbl.stsz.s + 4); n = rd32(b, tbl.stsz.s + 8); for (var k = 0; k < n; k++) sizes.push(fixed || rd32(b, tbl.stsz.s + 12 + 4 * k)); }
    var dts = [], t = 0, q = 0;
    if (tbl.stts) for (var e = 0; e < cnt(tbl.stts); e++) { var sc = rd32(b, tbl.stts.s + 8 + 8 * e), dl = rd32(b, tbl.stts.s + 12 + 8 * e); for (var z = 0; z < sc && q < n; z++, q++) { dts.push(t); t += dl; } }
    var cto = []; for (var c0 = 0; c0 < n; c0++) cto.push(0);
    if (tbl.ctts) {
      var cv = b[tbl.ctts.s], q2 = 0;
      for (var e2 = 0; e2 < cnt(tbl.ctts); e2++) { var c2 = rd32(b, tbl.ctts.s + 8 + 8 * e2), o2 = rd32(b, tbl.ctts.s + 12 + 8 * e2); if (cv === 1) o2 = o2 | 0; for (var z2 = 0; z2 < c2 && q2 < n; z2++, q2++) cto[q2] = o2; }
    }
    var keys = null;
    if (tbl.stss) { keys = {}; for (var e3 = 0; e3 < cnt(tbl.stss); e3++) keys[rd32(b, tbl.stss.s + 8 + 4 * e3) - 1] = 1; }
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
    return { kind: kind, codec: codec, description: desc, width: width, height: height, timescale: ts, rotated: rotated, samples: samples };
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

  var ZFM = { Ebml: Ebml, opusHead: opusHead, u8fixed: u8fixed, webmParts: webmParts, muxWebm: muxWebm, Mp4: Mp4, partsSize: partsSize, toBlob: toBlob,
    windowReader: windowReader, writeParts: writeParts, mp4Index: mp4Index, mp4Parse: mp4Parse, keyBefore: keyBefore, frameSource: frameSource };
  root.ZFM = ZFM;
  if (typeof module !== "undefined" && module.exports) module.exports = ZFM;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
