/* Signed bot links (t.me/<bot>?start=<code>), byte-for-byte the format of server/uploader-bot/bot.py (make_code / parse_code)
   and zf-core.js (linkCode): old links keep working as long as LINK_SECRET stays the same.
     v1: ver=1 | chat_id int64 BE | n int8 | message_id uint32 BE * n                    (never expires)
     v2: ver=2 | chat_id int64 BE | exp uint32 BE (unix seconds) | n int8 | ids
     sig = HMAC-SHA256(secret, "zf1" + payload)[:12]; code = b64url(payload) + b64url(sig)   (the last 16 chars are the signature) */
"use strict";
const crypto = require("node:crypto");

const SIG_LEN = 12;
function b64e(buf) { return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
function b64d(s) {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}
function sign(secret, payload) {
  return crypto.createHmac("sha256", Buffer.from(String(secret).trim(), "utf8")).update(Buffer.concat([Buffer.from("zf1"), payload])).digest().subarray(0, SIG_LEN);
}
function payloadOf(chatId, ids, exp) {
  const v2 = exp > 0, head = v2 ? 14 : 10, b = Buffer.alloc(head + 4 * ids.length);
  b.writeUInt8(v2 ? 2 : 1, 0);
  b.writeBigInt64BE(BigInt(String(chatId)), 1);
  if (v2) { b.writeUInt32BE(Math.floor(exp) >>> 0, 9); b.writeInt8(ids.length, 13); } else b.writeInt8(ids.length, 9);
  ids.forEach((id, k) => b.writeUInt32BE(Number(id) >>> 0, head + 4 * k));
  return b;
}
function makeCode(secret, chatId, ids, exp = 0) {
  ids = [...ids].map(Number);
  if (!ids.length || ids.length > 10) throw new Error("one to ten messages per link");
  const p = payloadOf(chatId, ids, exp), code = b64e(p) + b64e(sign(secret, p));
  if (code.length > 64) throw new Error("too many messages for one link");
  return code;
}
function codeSig(code) { return String(code || "").slice(-16); }
/* → { chatId (string, exact int64), ids, exp } or null (malformed, forged or expired); now=0 ignores expiry */
function parseCode(secret, code, now) {
  code = String(code || "");
  if (!code || code.length > 64 || code.length <= 16) return null;
  let payload, sig;
  try { payload = b64d(code.slice(0, -16)); sig = b64d(code.slice(-16)); } catch { return null; }
  if (sig.length !== SIG_LEN || !crypto.timingSafeEqual(sig, sign(secret, payload))) return null;
  if (payload.length < 10 || (payload[0] !== 1 && payload[0] !== 2)) return null;
  let head, exp, n;
  const chatId = payload.readBigInt64BE(1).toString();
  if (payload[0] === 1) { n = payload.readInt8(9); head = 10; exp = 0; }
  else { if (payload.length < 14) return null; exp = payload.readUInt32BE(9); n = payload.readInt8(13); head = 14; }
  if (n < 1 || n > 10 || payload.length !== head + 4 * n) return null;
  const t = now === undefined || now === null ? Date.now() / 1000 : now;
  if (exp && t > exp) return null;
  const ids = [];
  for (let k = 0; k < n; k++) ids.push(payload.readUInt32BE(head + 4 * k));
  return { chatId, ids, exp };
}
/* a code, or a t.me/…?start=<code> link → the code */
function codeFromText(text) {
  let t = String(text || "").trim();
  if (t.includes("start=")) t = t.split("start=").slice(1).join("start=");
  return t ? t.split("&")[0].split(/\s+/)[0] : "";
}
function botLink(username, code) { return "https://t.me/" + username + "?start=" + code; }
/* a channel post's public address: t.me/<username>/<id> or t.me/c/<internal id>/<id> for a private channel */
function postUrl(chatId, mid, username) {
  if (username) return "https://t.me/" + username + "/" + mid;
  const s = String(chatId);
  return s.startsWith("-100") ? "https://t.me/c/" + s.slice(4) + "/" + mid : "";
}

module.exports = { makeCode, parseCode, codeSig, codeFromText, botLink, postUrl, b64e, b64d };
