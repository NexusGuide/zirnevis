/* The app's DOM-free modules, loaded from the repo root (in the image: /app/zf-*.js next to /app/bot).
   zf-fa.js publishes window.ZFA only, so it runs in a small sandbox with a window object of its own (holding ZTR, whose
   normalize() it shares). zf-avsync.js (offline subtitle-to-audio sync) the same way. */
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

/* zf-avsync.js (the app's «همگام‌سازی بدون اینترنت با صدای گفتار») publishes window.ZSYNC only: the same sandbox trick; its
   UI part stops at once without a document */
let ZSYNC = null;
function zsync() {
  if (ZSYNC) return ZSYNC;
  const win = {};
  const ctx = vm.createContext({ window: win, console, Math, Float32Array, Float64Array, Uint8Array, Int16Array });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "zf-avsync.js"), "utf8"), ctx, { filename: "zf-avsync.js" });
  ZSYNC = win.ZSYNC;
  return ZSYNC;
}

module.exports = { ROOT, ZFC, ZTR, ZFJ, ZLLM, ZMOD, zfa, zsync };
