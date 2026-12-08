/* The app's DOM-free modules, loaded from the repo root (in the image: /app/zf-*.js next to /app/bot).
   zf-fa.js publishes window.ZFA only, so it runs in a small sandbox with a window object of its own (holding ZTR, whose
   normalize() it shares). */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = process.env.ZF_ROOT || path.join(__dirname, "..", "..");
const ZFC = require(path.join(ROOT, "zf-core.js"));
const ZTR = require(path.join(ROOT, "zf-tr.js"));
const ZFJ = require(path.join(ROOT, "zf-jobs.js"));
const ZLLM = require(path.join(ROOT, "zf-llm.js"));
const ZMOD = require(path.join(ROOT, "zf-models.js")); // the model-list rules the app uses (fetchModels / parseModels)

let ZFA = null;
function zfa() {
  if (ZFA) return ZFA;
  const win = { ZTR }; /* zf-fa.js takes its normalizer from zf-tr.js (window.ZTR), the same copy the translation path uses */
  const ctx = vm.createContext({ window: win, localStorage: { getItem: () => null, setItem: () => {} }, console });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "zf-fa.js"), "utf8"), ctx, { filename: "zf-fa.js" });
  ZFA = win.ZFA;
  return ZFA;
}

module.exports = { ROOT, ZFC, ZTR, ZFJ, ZLLM, ZMOD, zfa };
