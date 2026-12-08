// Keeps the service worker's cache name in step with the files it precaches.
//   node scripts/sw-version.mjs          → when a CORE file changed since the last stamp: bump vNN by one and write the new hash
//   node scripts/sw-version.mjs --check  → exit 1 when a CORE file changed but sw.js was not bumped (CI runs this)
// Without it, forgetting to raise the version leaves installed apps on the old copy of the changed file.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const swPath = join(root, "sw.js");
let sw = readFileSync(swPath, "utf8");
const core = /const CORE = \[([^\]]*)\]/.exec(sw);
if (!core) { console.error("sw-version: CORE list not found in sw.js"); process.exit(2); }
const files = [...core[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).filter((f) => f !== "./").map((f) => f.replace(/^\.\//, ""));
const h = createHash("sha256");
for (const f of files.sort()) {
  h.update(f + "\0");
  // sw.js is not in CORE, but its own code (minus the stamp line) counts too
  h.update(readFileSync(join(root, f)));
}
h.update(sw.replace(/const CACHE = '[^']*';\n\/\* core-hash: [0-9a-f]+[^\n]*\n/, ""));
const hash = h.digest("hex").slice(0, 8);
const cur = /\/\* core-hash: ([0-9a-f]+)/.exec(sw);
const ver = /const CACHE = 'zirnevis-v(\d+)'/.exec(sw);
if (!cur || !ver) { console.error("sw-version: stamp or CACHE line missing in sw.js"); process.exit(2); }
if (cur[1] === hash) { console.log(`sw-version: up to date (v${ver[1]}, ${hash})`); process.exit(0); }
if (process.argv.includes("--check")) {
  console.error(`sw-version: precached files changed (hash ${hash}, stamped ${cur[1]}). Run: node scripts/sw-version.mjs`);
  process.exit(1);
}
const next = Number(ver[1]) + 1;
sw = sw.replace(`const CACHE = 'zirnevis-v${ver[1]}'`, `const CACHE = 'zirnevis-v${next}'`).replace(`core-hash: ${cur[1]}`, `core-hash: ${hash}`);
writeFileSync(swPath, sw);
// the hash covered the old CACHE line's neighbourhood only through the stripped text, so it is stable across this write
console.log(`sw-version: v${ver[1]} → v${next} (${hash})`);
