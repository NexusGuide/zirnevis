/* Subtitle files out (phase 2): SRT, WebVTT, ASS and plain text, one language or bilingual (the translation with the
   source line under it), and the speaker labels. Times come from zf-core (srtTime / vttTime / assTime), the same writers
   the app's export uses. A track is [{start, end, text, src?, spk?}]. The ASS style (font, size, outline, margin) is the
   admin's (settings burn_*), so a burned-in video and a downloaded .ass look the same. */
"use strict";
const { ZFC } = require("./shared");

const EXT = { srt: "srt", vtt: "vtt", ass: "ass", txt: "txt" };
const MIME = { srt: "application/x-subrip", vtt: "text/vtt", ass: "text/x-ssa", txt: "text/plain" };
const RTL_MARK = "\u202b";

function clean(t) { return String(t == null ? "" : t).replace(/\r/g, "").trim(); }
/* the speaker label of a cue: «A: text» (label) or «- text» when the speaker changes (dash) */
function withSpeaker(track, style) {
  if (!style || style === "none") return track.map((c) => Object.assign({}, c));
  let prev = null;
  return track.map((c) => {
    const x = Object.assign({}, c), s = String(c.spk || "").trim();
    if (s) {
      if (style === "dash") { if (prev != null && s !== prev) x.text = "- " + clean(x.text); }
      else x.text = s + ": " + clean(x.text);
    }
    prev = s || prev;
    return x;
  });
}
/* one cue's lines: the translation, and in a bilingual file the source under it */
function linesOf(c, bilingual) {
  const t = clean(c.text), s = clean(c.src);
  return bilingual && s && s !== t ? t + "\n" + s : t;
}

function toSrt(track, o = {}) {
  return track.map((c, i) => String(i + 1) + "\n" + ZFC.srtTime(c.start) + " --> " + ZFC.srtTime(c.end) + "\n" + linesOf(c, o.bilingual) + "\n").join("\n");
}
function toVtt(track, o = {}) {
  return "WEBVTT\n\n" + track.map((c, i) => String(i + 1) + "\n" + ZFC.vttTime(c.start) + " --> " + ZFC.vttTime(c.end) + "\n" + linesOf(c, o.bilingual).replace(/-->/g, "→") + "\n").join("\n");
}
function toTxt(track, o = {}) { return track.map((c) => linesOf(c, o.bilingual)).join("\n") + "\n"; }
/* style: {font, size, outline, margin, width, height} — PlayRes is the video's size when known (burn-in), else 1920×1080 */
function assHeader(style) {
  const st = Object.assign({ font: "Vazirmatn", size: 54, outline: 3, margin: 40, width: 1920, height: 1080 }, style || {});
  return "[Script Info]\nScriptType: v4.00+\nWrapStyle: 0\nScaledBorderAndShadow: yes\nPlayResX: " + st.width + "\nPlayResY: " + st.height + "\n\n" +
    "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n" +
    "Style: Default," + String(st.font).replace(/,/g, " ") + "," + st.size + ",&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1," + st.outline + ",0,2," + st.margin + "," + st.margin + "," + st.margin + ",1\n" +
    "Style: Source," + String(st.font).replace(/,/g, " ") + "," + Math.round(st.size * 0.7) + ",&H00D0D0D0,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1," + Math.max(1, st.outline - 1) + ",0,2," + st.margin + "," + st.margin + "," + st.margin + ",1\n\n" +
    "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n";
}
function assText(t, rtl) { return (rtl ? RTL_MARK : "") + clean(t).replace(/[{}]/g, "").replace(/\n/g, "\\N" + (rtl ? RTL_MARK : "")); }
function toAss(track, o = {}) {
  const rows = [];
  for (const c of track) {
    const s = clean(c.src), t = clean(c.text);
    let body = assText(t, o.rtl);
    if (o.bilingual && s && s !== t) body += "\\N{\\rSource}" + assText(s, false);
    rows.push("Dialogue: 0," + ZFC.assTime(c.start) + "," + ZFC.assTime(c.end) + ",Default,,0,0,0,," + body);
  }
  return assHeader(o.style) + rows.join("\n") + "\n";
}
const WRITERS = { srt: toSrt, vtt: toVtt, ass: toAss, txt: toTxt };
/* track → {text, ext, mime}; a BOM for SRT and TXT (old Windows players read them as UTF-8 then) */
function render(fmt, track, o = {}) {
  const f = WRITERS[fmt] ? fmt : "srt", t = WRITERS[f](withSpeaker(track, o.speakers), o);
  return { text: (f === "srt" || f === "txt" ? "\ufeff" : "") + t, ext: EXT[f], mime: MIME[f] };
}
/* an SRT the bot stored (jobs.result) → a track again, so a finished job can be downloaded in another format */
function fromSrt(srt) {
  return ZFC.parseSubs(String(srt || "").replace(/^\ufeff/, "")).map((c) => ({ start: c.start, end: c.end, text: c.original || c.text || "" }));
}
/* the translated track and the source track (same cues) → one bilingual track */
function zip(tr, src) { return tr.map((c, i) => Object.assign({}, c, { src: src && src[i] ? src[i].text : "" })); }
function fileName(base, lang, fmt, bilingual) { return String(base || "subtitle").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 80) + (lang ? "." + lang : "") + (bilingual ? ".dual" : "") + "." + (EXT[fmt] || "srt"); }

module.exports = { toSrt, toVtt, toAss, toTxt, render, fromSrt, zip, withSpeaker, assHeader, fileName, EXT, MIME };
