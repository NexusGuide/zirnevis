/* Subtitle files in and out: SRT / VTT / ASS / SSA in (zf-core parseSubs), Persian SRT out */
"use strict";
const { ZFC } = require("./shared");

const EXT = /\.(srt|vtt|ass|ssa)$/i;
function isSubName(name) { return EXT.test(String(name || "")); }
/* bytes → text: UTF-8 (with or without BOM), UTF-16 with BOM, else Windows-1256 (old Persian/Arabic SRTs) or Latin-1 */
function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf.subarray(2));
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^\ufeff/, ""); }
  catch {
    try { return new TextDecoder("windows-1256").decode(buf); } catch { return new TextDecoder("latin1").decode(buf); }
  }
}
function parse(text) { return ZFC.parseSubs(text).filter((c) => String(c.original || "").trim()); }
/* cues {start, end, original} + translations (same order) → SRT text; an empty translation keeps the source line */
function toSrt(cues, out) {
  const rows = [];
  cues.forEach((c, i) => {
    const t = String((out && out[i]) || c.text || c.original || "").trim();
    rows.push(String(i + 1) + "\n" + ZFC.srtTime(c.start) + " --> " + ZFC.srtTime(c.end) + "\n" + t + "\n");
  });
  return rows.join("\n");
}
function faName(name) { return String(name || "subtitle").replace(/\.(srt|vtt|ass|ssa)$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 80) + ".fa.srt"; }

module.exports = { isSubName, decode, parse, toSrt, faName };
