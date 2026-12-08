/* Series glossaries. The bot keeps per-user series (name, glossary lines "term = tr # note", characters, pair rules) and reads
   the share files of the app's «بستهٔ مشترک مجموعه» (zf-gloss.js: JSON glossary-pack v1, typed CSV, plain CSV
   term,translation,note, and plain "term = tr" lines). zf-gloss.js itself is a page card with no exports, so its file format
   is read here the same way. */
"use strict";

function gNorm(v) { v = String(v || "").trim().toLowerCase(); return /^(m|male|man|مرد|آقا|مذکر)$/.test(v) ? "m" : /^(f|female|woman|زن|خانم|مونث|مؤنث)$/.test(v) ? "f" : ""; }
function rNorm(v) { v = String(v || "").trim().toLowerCase(); return /^(to|تو|informal)$/.test(v) ? "to" : /^(shoma|شما|formal)$/.test(v) ? "shoma" : /^(mixed|ترکیبی)$/.test(v) ? "mixed" : ""; }
function glossLines(t) { return String(t || "").split("\n").map((l) => l.trim()).filter(Boolean); }
function glossParse(line) {
  let note = "";
  const i = line.indexOf(" # ");
  if (i >= 0) { note = line.slice(i + 3).trim(); line = line.slice(0, i); }
  const k = line.indexOf("=");
  return k < 0 ? { term: line.trim(), tr: "", note } : { term: line.slice(0, k).trim(), tr: line.slice(k + 1).trim(), note };
}
function glossFmt(o) { return o.term + " = " + o.tr + (o.note ? " # " + o.note : ""); }
/* RFC 4180-ish CSV (quotes, doubled quotes, CRLF) */
function csvParse(text) {
  const rows = []; let row = [], cell = "", q = false;
  const s = String(text || "").replace(/^\ufeff/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && s[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
function fromJson(o) {
  if (!o || typeof o !== "object") throw new Error("json");
  if (o.kind === "library" && Array.isArray(o.series)) throw new Error("library");
  const P = { name: (o.series && o.series.name) || "", glossary: [], chars: [], pairs: [] };
  (Array.isArray(o.glossary) ? o.glossary : typeof o.glossary === "string" ? glossLines(o.glossary).map(glossParse) : []).forEach((x) => {
    const t = String(x.term || x.source || "").trim();
    if (t) P.glossary.push({ term: t, tr: String(x.tr || x.translation || "").trim(), note: String(x.note || "").trim() });
  });
  (Array.isArray(o.chars) ? o.chars : Array.isArray(o.characters) ? o.characters : []).forEach((c) => {
    const n = String(c.name || "").trim();
    if (n) P.chars.push({ name: n, al: (Array.isArray(c.al) ? c.al : String(c.al || c.aliases || "").split(/[|,،]/)).map((a) => String(a).trim()).filter(Boolean), g: gNorm(c.g || c.gender), reg: rNorm(c.reg || c.register), note: String(c.note || "").trim() });
  });
  (Array.isArray(o.pairs) ? o.pairs : []).forEach((r) => { const reg = rNorm(r.reg); if (r.a && r.b && (reg === "to" || reg === "shoma")) P.pairs.push({ a: String(r.a), b: String(r.b), reg, both: !!r.both }); });
  return P;
}
function fromCsv(text) {
  const rows = csvParse(text), P = { name: "", glossary: [], chars: [], pairs: [] };
  if (!rows.length) throw new Error("empty");
  const h = rows[0].map((x) => String(x).trim().toLowerCase()), typed = h[0] === "type";
  if (typed || /^(term|source|واژه)$/.test(h[0])) rows.shift();
  rows.forEach((r) => {
    const c = r.map((x) => String(x == null ? "" : x).trim());
    if (!typed) { if (c[0]) P.glossary.push({ term: c[0], tr: c[1] || "", note: c[2] || "" }); return; }
    const t = c[0].toLowerCase();
    if (t === "term" && c[1]) P.glossary.push({ term: c[1], tr: c[2] || "", note: c[3] || "" });
    else if (t === "char" && c[1]) P.chars.push({ name: c[1], al: String(c[5] || "").split(/[|،]/).map((a) => a.trim()).filter(Boolean), g: gNorm(c[4]), reg: rNorm(c[6]), note: c[3] || "" });
    else if (t === "pair" && c[1] && c[2]) { const reg = rNorm(c[6]); if (reg === "to" || reg === "shoma") P.pairs.push({ a: c[1], b: c[2], reg, both: /^(both|true|1|دوطرفه|بله)$/i.test(c[3]) }); }
  });
  return P;
}
/* any of the formats → {name, glossary, chars, pairs} */
function readPack(text, name) {
  const s = String(text || "").replace(/^\ufeff/, "").trim();
  if (/^[{[]/.test(s)) return fromJson(JSON.parse(s));
  if (/\.csv$/i.test(name || "") || (/,/.test(s.split("\n")[0]) && !/=/.test(s.split("\n")[0]))) return fromCsv(s);
  return { name: "", glossary: glossLines(s).map(glossParse).filter((o) => o.term && o.tr), chars: [], pairs: [] };
}
/* merge a pack into stored series data (new terms added, same term → the new translation); → {glossary text, chars, pairs, added} */
function merge(series, P) {
  const by = new Map();
  glossLines(series.glossary).map(glossParse).forEach((o) => { if (o.term) by.set(o.term.toLowerCase(), o); });
  let added = 0;
  P.glossary.forEach((o) => { if (!o.term) return; if (!by.has(o.term.toLowerCase())) added++; by.set(o.term.toLowerCase(), o); });
  const chars = Array.isArray(series.chars) ? series.chars.slice() : [];
  P.chars.forEach((c) => { const i = chars.findIndex((x) => x.name.toLowerCase() === c.name.toLowerCase()); if (i >= 0) chars[i] = Object.assign({}, chars[i], c); else { chars.push(c); added++; } });
  const pairs = Array.isArray(series.pairs) ? series.pairs.slice() : [];
  P.pairs.forEach((r) => { if (!pairs.some((x) => x.a === r.a && x.b === r.b)) { pairs.push(r); added++; } });
  return { glossary: [...by.values()].map(glossFmt).join("\n"), chars, pairs, added };
}
/* stored series → what the prompt takes: glossary lines "term = tr" (notes go along as in the app) + characters with ids */
function promptParts(series) {
  if (!series) return { glossary: [], chars: [], pairs: [] };
  const chars = (Array.isArray(series.chars) ? series.chars : []).map((c, i) => Object.assign({ id: "c" + i, al: [] }, c));
  const byName = {}; chars.forEach((c) => { byName[c.name] = c.id; });
  const pairs = (Array.isArray(series.pairs) ? series.pairs : []).map((r) => ({ a: byName[r.a] || r.a, b: byName[r.b] || r.b, reg: r.reg, both: r.both }));
  /* a term with no translation (an import with an empty column) would reach the prompt as «term = »: left out */
  return { glossary: glossLines(series.glossary).filter((l) => { const o = glossParse(l); return o.term && o.tr; }), chars, pairs };
}

module.exports = { readPack, merge, promptParts, glossLines, glossParse, glossFmt, csvParse, fromJson, fromCsv };
