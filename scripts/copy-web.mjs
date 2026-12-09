// Copies the static web app (repo root) into www/ for Capacitor. GitHub Pages keeps serving the repo root unchanged.
import { cpSync, mkdirSync, rmSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "www");
const FILES = ["index.html", "app.css", "zf-core.js", "zf-tr.js", "zf-prompt.js", "zf-edit.js", "zf-jobs.js", "zf-sync.js", "zf-media.js", "zf-queue.js", "zf-net.js", "zf-avsync.js", "zf-fa.js", "zf-gloss.js", "zf-opensubs.js", "zf-backup.js", "zf-cast.js", "zf-tools.js", "zf-editor.js", "zf-editor.css", "ui.js", "zf-native.js", "zf-bg.js", "zf-botapi.js", "zf-models.js", "zf-telegram.js", "of-worker.js", "sw.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", ".nojekyll"];
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let n = 0;
for (const f of FILES) { const p = join(root, f); if (existsSync(p)) { cpSync(p, join(out, f)); n++; } }
// any other top-level web asset added later (js/css/png/svg/json/webmanifest/wasm)
for (const f of readdirSync(root)) {
  const p = join(root, f);
  if (FILES.includes(f) || !statSync(p).isFile()) continue;
  if (/\.(js|css|png|svg|ico|webmanifest|wasm|woff2?)$/i.test(f) && !/^(capacitor\.config|package)/.test(f)) { cpSync(p, join(out, f)); n++; }
}
// data/ (Persian word list for «یکدست‌سازی», fetched on first use)
if (existsSync(join(root, "data"))) { cpSync(join(root, "data"), join(out, "data"), { recursive: true }); n++; }
console.log(`copy-web: ${n} files → www/`);
