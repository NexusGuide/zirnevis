/* Burn-in (phase 2): the subtitle drawn onto the video with ffmpeg's libass «subtitles» filter, like the app's «ساخت ویدیو با
   زیرنویس» but on the server. The ASS file is formats.toAss with the admin's style (settings burn_*), sized to the output
   video; the output is H.264 + AAC MP4 at most burn_max_height pixels high (crf / preset from the panel). Fonts: the
   system's fontconfig (the image adds Noto Arabic) and the panel's Vazirmatn folder. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { run, SttError } = require("./transcribe");
const F = require("./formats");

const FONT_DIR = path.join(__dirname, "web", "assets");

/* ffprobe → {duration, hasVideo, width, height} of the first video stream */
async function probeVideo(file, runner) {
  const r = await (runner || run)("ffprobe", ["-v", "error", "-protocol_whitelist", "file,pipe", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file], { timeout: 120000 });
  if (r.code !== 0) throw new SttError("این فایل خوانده نشد.", "ffprobe: " + String(r.err).slice(-300));
  let j = {}; try { j = JSON.parse(String(r.out)); } catch { /* empty */ }
  const v = (j.streams || []).find((s) => s.codec_type === "video" && s.width > 0);
  return { duration: Number(j.format && j.format.duration) || 0, hasVideo: !!v, width: v ? v.width : 0, height: v ? v.height : 0 };
}
/* the output size: the source scaled down to maxH (even numbers, as libx264 needs) */
function outSize(w, h, maxH) {
  if (!w || !h) return { width: 1280, height: 720 };
  const H = maxH > 0 && h > maxH ? maxH : h, W = Math.round(w * H / h);
  return { width: W - (W % 2), height: H - (H % 2) };
}
/* the burn style from the settings, scaled to the output height */
function styleFor(settings, size) {
  const pct = Number(settings.get("burn_font_size")) || 5;
  return { font: String(settings.get("burn_font") || "Noto Sans Arabic"), size: Math.max(10, Math.round(size.height * pct / 100)), outline: Math.max(0, Number(settings.get("burn_outline")) || 0),
    margin: Math.max(0, Math.round(size.height * (Number(settings.get("burn_margin")) || 0) / 100)), width: size.width, height: size.height };
}
function ffArgs(input, assPath, out, size, o) {
  const esc = (p) => p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  const vf = "scale=" + size.width + ":" + size.height + ",subtitles=filename='" + esc(assPath) + "':fontsdir='" + esc(o.fontsDir || FONT_DIR) + "'";
  return ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-protocol_whitelist", "file,pipe", "-i", input].concat(o.maxSecs > 0 ? ["-t", String(Math.ceil(o.maxSecs))] : [],
    ["-vf", vf, "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", String(o.preset || "veryfast"), "-crf", String(o.crf == null ? 23 : o.crf), "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", out]);
}
/* input video + track → out (MP4). o: {settings, rtl, bilingual, speakers, dir, cancelled, onProgress(frac), duration, runner}
   → {path, size, width, height} */
async function burn(input, track, out, o) {
  const settings = o.settings, R = o.runner || run;
  const pv = await probeVideo(input, o.runner);
  if (!pv.hasVideo) throw new SttError("این فایل تصویر ندارد؛ زیرنویس سوخته فقط برای ویدیو است.", "no video stream", { noVideo: true });
  const size = outSize(pv.width, pv.height, Number(settings.get("burn_max_height")) || 0);
  const assPath = path.join(o.dir, "burn.ass");
  fs.writeFileSync(assPath, F.render("ass", track, { style: styleFor(settings, size), rtl: o.rtl, bilingual: o.bilingual, speakers: o.speakers }).text);
  const dur = o.duration || pv.duration || 0;
  let buf = "";
  const r = await R("ffmpeg", ffArgs(input, assPath, out, size, { preset: settings.get("burn_preset"), crf: settings.get("burn_crf"), maxSecs: o.maxSecs, fontsDir: o.fontsDir }), {
    cancelled: o.cancelled, timeout: 6 * 3600 * 1000,
    onData: (d) => { buf += d; const m = buf.match(/out_time_ms=(\d+)/g); if (m && dur && o.onProgress) { const us = Number(m[m.length - 1].slice(12)); o.onProgress(Math.min(1, us / 1e6 / dur)); } if (buf.length > 4096) buf = buf.slice(-1024); }
  });
  try { fs.unlinkSync(assPath); } catch { /* ok */ }
  if (o.cancelled && o.cancelled()) throw new SttError("لغو شد.", "cancelled", { cancelled: true });
  if (r.code !== 0 || !fs.existsSync(out)) throw new SttError("ساخت ویدیو با زیرنویس ممکن نشد.", "ffmpeg burn: " + String(r.err).slice(-400));
  return { path: out, size: fs.statSync(out).size, width: size.width, height: size.height };
}

module.exports = { burn, probeVideo, outSize, styleFor, ffArgs, FONT_DIR };
