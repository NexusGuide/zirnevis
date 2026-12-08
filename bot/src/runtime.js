/* The server settings the owner changes from the web panel (https://DOMAIN/admin): bot token, admin Telegram ids, storage
   channels, link-signing secret. They live in SQLite (kv "srv:<name>") and are laid over the .env values in place, on
   the same cfg object every module already holds (cfg.admins and cfg.storageChannels keep their array identity, so
   Billing, Uploader and the API see a change at once). .env stays as the first value for installs made before the
   panel; once the panel saves a value, the panel's value wins. */
"use strict";
const crypto = require("node:crypto");
const { list } = require("./config");

const KEYS = ["bot_token", "admin_ids", "storage_channels", "link_secret"];

function replaceArr(arr, vals) { arr.length = 0; for (const v of vals) arr.push(v); return arr; }
function parseAdmins(v) {
  const out = [];
  for (const x of (Array.isArray(v) ? v : String(v || "").split(/[\s,،]+/))) {
    const t = String(x).trim(); if (!t) continue;
    if (!/^\d{3,15}$/.test(t)) throw new Error("شناسهٔ تلگرام باید عدد باشد: " + t);
    if (!out.includes(Number(t))) out.push(Number(t));
  }
  return out;
}
function parseChannels(v) {
  const out = [];
  for (const x of (Array.isArray(v) ? v : String(v || "").split(/[\s,،]+/))) {
    const t = String(x).trim(); if (!t) continue;
    if (!/^(-100\d{5,15}|@[A-Za-z][A-Za-z0-9_]{3,31})$/.test(t)) throw new Error("کانال باید ‎-100…‎ یا ‎@username‎ باشد: " + t);
    if (!out.includes(t)) out.push(t);
  }
  return out;
}
function validToken(t) { return /^\d{5,15}:[A-Za-z0-9_-]{30,}$/.test(String(t || "").trim()); }

/* the .env values at start, kept so the panel can show where a value comes from */
function snapshotEnv(cfg) {
  if (!cfg._env) cfg._env = { bot_token: cfg.token, admin_ids: cfg.admins.slice(), storage_channels: cfg.storageChannels.slice(), link_secret: cfg.linkSecret };
  return cfg._env;
}
function get(store, k) { return store.kvGet("srv:" + k, undefined); }

/* panel values over .env, and a link secret made once when neither has one (an install that asked only the domain) */
function applyRuntime(cfg, store) {
  const env = snapshotEnv(cfg);
  const tok = get(store, "bot_token"), adm = get(store, "admin_ids"), ch = get(store, "storage_channels");
  let sec = get(store, "link_secret");
  cfg.token = tok !== undefined ? tok : env.bot_token;
  replaceArr(cfg.admins, adm !== undefined ? adm : env.admin_ids);
  replaceArr(cfg.storageChannels, ch !== undefined ? ch : env.storage_channels);
  if (sec === undefined && !(env.link_secret && env.link_secret.length >= 16)) { sec = crypto.randomBytes(32).toString("base64url"); store.kvSet("srv:link_secret", sec); }
  cfg.linkSecret = sec !== undefined ? sec : env.link_secret;
  return cfg;
}
/* one value from the panel: checked, saved, applied */
function setServer(cfg, store, k, v) {
  if (!KEYS.includes(k)) throw new Error("unknown server setting " + k);
  if (k === "bot_token") { v = String(v || "").trim(); if (v && !validToken(v)) throw new Error("توکن ربات درست نیست (شکلش 123456:ABC… است)."); }
  if (k === "admin_ids") v = parseAdmins(v);
  if (k === "storage_channels") v = parseChannels(v);
  if (k === "link_secret") { v = String(v || "").trim(); if (v.length < 16) throw new Error("کلید امضا دست‌کم ۱۶ نویسه باشد."); }
  store.kvSet("srv:" + k, v);
  applyRuntime(cfg, store);
  return v;
}
/* where the value in use comes from: "panel", "env" or "" */
function source(cfg, store, k) {
  if (get(store, k) !== undefined) return "panel";
  const e = snapshotEnv(cfg)[k];
  return (Array.isArray(e) ? e.length : e) ? "env" : "";
}

module.exports = { applyRuntime, setServer, source, parseAdmins, parseChannels, validToken, KEYS, list };
