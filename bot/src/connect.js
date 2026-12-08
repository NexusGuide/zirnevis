/* «اتصال برنامه»: the connection code and the API keys of docs/bot-api.md
   code = "zfb1." + base64url(JSON {u: base url (https, no trailing slash), k: api key, n: label})
   key  = "zfk_" + base64url(32 random bytes), stored only as its sha256 (hex) */
"use strict";
const crypto = require("node:crypto");
const { b64e, b64d } = require("./links");

function newKey() { return "zfk_" + b64e(crypto.randomBytes(32)); }
function hashKey(k) { return crypto.createHash("sha256").update(String(k || "").trim(), "utf8").digest("hex"); }
function cleanBase(u) { return String(u || "").trim().replace(/\/+$/, ""); }
function encodeConn(u, k, n) { return "zfb1." + b64e(Buffer.from(JSON.stringify({ u: cleanBase(u), k: k, n: String(n || "") }), "utf8")); }
/* → {u, k, n} or null */
function decodeConn(code) {
  const s = String(code || "").trim();
  if (!s.startsWith("zfb1.")) return null;
  try {
    const o = JSON.parse(b64d(s.slice(5)).toString("utf8"));
    if (!o || typeof o.u !== "string" || typeof o.k !== "string" || !/^https?:\/\//i.test(o.u) || !/^zfk_[A-Za-z0-9_-]{20,}$/.test(o.k)) return null;
    return { u: cleanBase(o.u), k: o.k, n: typeof o.n === "string" ? o.n : "" };
  } catch { return null; }
}
module.exports = { newKey, hashKey, encodeConn, decodeConn, cleanBase };
