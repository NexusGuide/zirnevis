// node scripts/check-inline.mjs index.html — syntax check of the inline <script> blocks (CI)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
const html = readFileSync(process.argv[2], "utf8");
// --keep <dir>: leave the extracted scripts there (CI lints them with eslint)
const ki = process.argv.indexOf("--keep"), keep = ki > 0 ? process.argv[ki + 1] : "";
if (keep) mkdirSync(keep, { recursive: true });
const re = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g; let m, i = 0, bad = 0;
while ((m = re.exec(html))) { if (/type="(application\/ld\+json|importmap|text\/template)"/.test(m[1])) continue; const f = join(keep || tmpdir(), `zf-inline-${i++}.js`); writeFileSync(f, m[2]); try { execFileSync(process.execPath, ["--check", f], { stdio: "pipe" }); } catch (e) { bad++; console.error(f, String(e.stderr).slice(0, 600)); } }
console.log(`inline scripts: ${i}, errors: ${bad}`); process.exit(bad ? 1 : 0);
