// Translation evaluation: sample clips in tests/eval/*.json (source cues + a reference Persian translation), scored with chrF
// and the subtitle rules (line length, lines per cue, reading speed) after the app's own line breaker and normaliser.
//
//   node scripts/eval.mjs                       → checks the samples (well-formed, references within the rules) and exits
//   ZF_BASE_URL=https://api.openai.com/v1 ZF_API_KEY=sk-… ZF_MODEL=gpt-4.1-mini node scripts/eval.mjs
//                                               → translates every sample with the app's ID protocol and prints the scores
//   node scripts/eval.mjs --hyp out.srt --sample friends-casual
//                                               → scores a subtitle exported from the app against one sample (cue by cue, in order)
// Options: --json (machine-readable report), --only <name>, --rules netflix|bbc|yt (default netflix).
// The report is the number to compare before and after a prompt or pipeline change; it is not run in CI (it needs a key).
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const T = require(join(root, "zf-tr.js"));
const Z = require(join(root, "zf-core.js"));

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const PRESETS = {
  netflix: { on: true, cpsFa: 17, cpsEn: 20, cpl: 42, lines: 2, minDur: 0.833, maxDur: 7, gap: 0.083 },
  bbc: { on: true, cpsFa: 15, cpsEn: 15, cpl: 37, lines: 2, minDur: 1, maxDur: 7, gap: 0.08 },
  yt: { on: true, cpsFa: 17, cpsEn: 21, cpl: 42, lines: 2, minDur: 0.8, maxDur: 7, gap: 0.08 },
};
const R = T.rules(PRESETS[opt("--rules") || "netflix"] || PRESETS.netflix, {});

const dir = join(root, "tests", "eval");
let samples = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
if (opt("--only")) samples = samples.filter((s) => s.name === opt("--only"));

function ruleIssues(text, dur) {
  const out = [], lines = String(text || "").split("\n");
  if (lines.length > R.lines) out.push("lines");
  if (lines.some((l) => T.visLen(l) > R.cpl)) out.push("cpl");
  if (dur > 0 && T.visLen(T.flat(text), R.spaces) / dur > R.cpsFa + 0.05) out.push("cps");
  return out;
}
function score(sample, hyps) {
  const per = sample.cues.map((c, i) => {
    const h = hyps[i] == null ? "" : hyps[i];
    return { id: c.id, chrF: +T.chrF(h, c.ref).toFixed(1), issues: ruleIssues(h, c.end - c.start), empty: !String(h).trim() };
  });
  const corpus = T.chrF(hyps.map((h) => h || "").join(" "), sample.cues.map((c) => c.ref).join(" "));
  const issues = {};
  per.forEach((p) => p.issues.forEach((k) => { issues[k] = (issues[k] || 0) + 1; }));
  return { name: sample.name, cues: per.length, chrF: +corpus.toFixed(1), meanCueChrF: +(per.reduce((a, p) => a + p.chrF, 0) / per.length).toFixed(1), empty: per.filter((p) => p.empty).length, issues, per };
}
function check(sample) {
  const bad = [];
  if (!sample.name || !Array.isArray(sample.cues) || !sample.cues.length) bad.push("no cues");
  sample.cues.forEach((c, i) => {
    if (c.id !== i) bad.push(`cue ${i}: id`);
    if (!(c.end > c.start)) bad.push(`cue ${i}: timing`);
    if (!String(c.src || "").trim() || !String(c.ref || "").trim()) bad.push(`cue ${i}: text`);
    const iss = ruleIssues(T.faBreak(c.ref, R), c.end - c.start);
    if (iss.length && !args.includes("--json")) console.warn(`note: ${sample.name} cue ${i}: the reference itself is over the ${opt("--rules") || "netflix"} rules (${iss.join(",")})`);
  });
  return bad;
}

/* ---- the app's ID protocol against an OpenAI-compatible service ---- */
const BASE = (process.env.ZF_BASE_URL || "").replace(/\/+$/, ""), KEY = process.env.ZF_API_KEY || "", MODEL = process.env.ZF_MODEL || "";
let requests = 0, repairs = 0;
async function ask(items, ctx, glossary) {
  const texts = items.map((x) => x.text).concat(ctx.previous.map((x) => x.src), ctx.next.map((x) => x.src));
  const g = T.glossFor(glossary || [], texts);
  const sys = "You translate subtitles into natural, fluent Persian (Farsi)." + T.ID_PROMPT +
    " Each item is a separate timed cue: a sentence running across several items stays split across those same items; never merge, drop or move words between items." +
    " People talking to each other speak spoken Persian; narration uses written Persian. Use Persian punctuation and the half-space where standard." +
    (g.length ? " Always use this glossary (source = Persian): " + g.join("; ") + "." : "") +
    ` Each subtitle must fit in at most ${R.lines} line(s) of at most ${R.cpl} characters each; where an item gives "max", stay under it.`;
  const body = { model: MODEL, temperature: 0.2, response_format: { type: "json_object" }, max_tokens: T.outBudget(items),
    messages: [{ role: "system", content: sys }, { role: "user", content: JSON.stringify({ previous: ctx.previous, lines: items, fixed: ctx.fixed, next: ctx.next }) }] };
  for (let attempt = 0; attempt < 2; attempt++) {
    requests++;
    const r = await fetch(BASE + "/chat/completions", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + KEY }, body: JSON.stringify(body) });
    const t = await r.text();
    if (r.status === 400 && attempt === 0 && /response_format|max_tokens/i.test(t)) { delete body.response_format; if (/max_tokens/i.test(t)) delete body.max_tokens; continue; }
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${t.slice(0, 300)}`);
    const d = JSON.parse(t), ch = d.choices && d.choices[0];
    let c = ch && ch.message && ch.message.content;
    if (Array.isArray(c)) c = c.map((p) => (typeof p === "string" ? p : p.text || "")).join("");
    return { text: String(c || ""), finish: ch ? ch.finish_reason : "" };
  }
  throw new Error("refused");
}
async function translateSample(sample) {
  const texts = sample.cues.map((c) => c.src), out = new Array(texts.length);
  const item = (i) => { const c = sample.cues[i], d = c.end - c.start; const o = { id: i, text: T.flat(c.src), dur: +d.toFixed(1), max: T.cueMax(d, R, true) }; if (c.spk) o.spk = c.spk; return o; };
  const ctxOf = (ids, near) => {
    const k = T.ctxIds(ids, texts.length, { prev: 6, next: 3, near });
    const one = (i) => { const o = { id: i, src: T.flat(texts[i]) }; if (out[i]) o.fa = out[i]; return o; };
    return { previous: k.prev.map(one), fixed: k.mid.map(one).filter((o) => o.fa), next: k.next.map(one) };
  };
  for (let k0 = 0; k0 < texts.length; k0 += 40) {
    let todo = texts.slice(k0, k0 + 40).map((_, j) => k0 + j);
    for (let round = 0; round < 3 && todo.length; round++) {
      if (round) repairs += todo.length;
      const r = await ask(todo.map(item), ctxOf(todo, round ? 2 : null), sample.glossary);
      const m = T.matchIds(T.parseIdOut(r.text), todo);
      Object.keys(m.got).forEach((id) => { out[+id] = m.got[id]; });
      todo = m.missing;
    }
  }
  return out.map((t) => (t ? T.faNormalize(T.faBreak(t, R)) : ""));
}

function print(rep) {
  if (args.includes("--json")) { console.log(JSON.stringify(rep, null, 1)); return; }
  for (const s of rep.samples) {
    console.log(`${s.name.padEnd(16)} chrF ${String(s.chrF).padStart(5)}  (cue mean ${s.meanCueChrF})  empty ${s.empty}  rules ${JSON.stringify(s.issues)}`);
  }
  if (rep.total) console.log(`${"TOTAL".padEnd(16)} chrF ${String(rep.total.chrF).padStart(5)}  requests ${rep.total.requests}  re-asked lines ${rep.total.repairs}`);
}

const problems = samples.flatMap((s) => check(s).map((b) => `${s.name}: ${b}`));
if (problems.length) { console.error("eval samples are not valid:\n" + problems.join("\n")); process.exit(1); }

if (opt("--hyp")) {
  const s = samples.find((x) => x.name === opt("--sample"));
  if (!s) { console.error("--sample <name> is required with --hyp (one of: " + samples.map((x) => x.name).join(", ") + ")"); process.exit(2); }
  const cues = Z.parseSubs(readFileSync(opt("--hyp"), "utf8"));
  print({ samples: [score(s, cues.map((c) => c.original))] });
} else if (BASE && KEY && MODEL) {
  const rep = { model: MODEL, rules: R, samples: [] };
  for (const s of samples) rep.samples.push(score(s, await translateSample(s)));
  const all = rep.samples;
  rep.total = { chrF: +(all.reduce((a, s) => a + s.chrF * s.cues, 0) / all.reduce((a, s) => a + s.cues, 0)).toFixed(1), requests, repairs };
  print(rep);
} else {
  console.log(`eval: ${samples.length} samples, ${samples.reduce((a, s) => a + s.cues.length, 0)} cues, all valid. ` +
    "Set ZF_BASE_URL, ZF_API_KEY and ZF_MODEL to translate them and get scores, or use --hyp <file.srt> --sample <name>.");
}
