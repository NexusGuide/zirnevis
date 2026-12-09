/* Two-step verification for the web panel: TOTP (RFC 6238 over HOTP, RFC 4226) with node:crypto only — HMAC-SHA1,
   6 digits, a 30-second step, ±1 step of clock drift, and a code is accepted once (the last used step is remembered).
   The shared secret is 20 random bytes in RFC 4648 base32 (what authenticator apps read from the otpauth:// URI).
   Recovery codes: 10 random codes shown once; only their SHA-256 is stored, and each works once. */
"use strict";
const crypto = require("node:crypto");

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32encode(buf) {
  let bits = 0, val = 0, out = "";
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function b32decode(s) {
  const t = String(s || "").toUpperCase().replace(/[\s=-]/g, ""), out = [];
  let bits = 0, val = 0;
  for (const ch of t) { const i = B32.indexOf(ch); if (i < 0) throw new Error("bad base32"); val = (val << 5) | i; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function newSecret() { return b32encode(crypto.randomBytes(20)); }
/* RFC 4226: dynamic truncation of HMAC-SHA1(key, counter) */
function hotp(secret, counter, digits = 6, algo = "sha1") {
  const key = Buffer.isBuffer(secret) ? secret : b32decode(secret), c = Buffer.alloc(8);
  c.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac(algo, key).update(c).digest(), o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, "0");
}
function stepOf(ms = Date.now(), period = 30) { return Math.floor(ms / 1000 / period); }
function totp(secret, ms = Date.now(), o = {}) { return hotp(secret, stepOf(ms, o.period || 30), o.digits || 6, o.algo || "sha1"); }
/* → the matched step, or 0. lastStep: a step already used (a code is accepted once) */
function verify(secret, code, o = {}) {
  const c = String(code || "").replace(/[\s-]/g, "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
  if (!/^\d{6}$/.test(c) || !secret) return 0;
  const now = stepOf(o.now || Date.now()), win = o.window == null ? 1 : o.window;
  for (let d = -win; d <= win; d++) {
    const st = now + d;
    if (o.lastStep && st <= o.lastStep) continue;
    const want = hotp(secret, st);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return st;
  }
  return 0;
}
function uri(secret, label, issuer) {
  const l = encodeURIComponent(String(issuer || "Zirnevis") + ":" + String(label || "admin"));
  return "otpauth://totp/" + l + "?secret=" + secret + "&issuer=" + encodeURIComponent(String(issuer || "Zirnevis")) + "&algorithm=SHA1&digits=6&period=30";
}
function sha(x) { return crypto.createHash("sha256").update(String(x)).digest("hex"); }
function normRecovery(c) { return String(c || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }
/* → {codes (shown once), hashes (stored)} */
function newRecovery(n = 10) {
  const codes = [];
  for (let i = 0; i < n; i++) { const r = b32encode(crypto.randomBytes(5)).toLowerCase(); codes.push(r.slice(0, 4) + "-" + r.slice(4, 8)); }
  return { codes, hashes: codes.map((c) => sha(normRecovery(c))) };
}
/* → the remaining hashes when code matches one, else null */
function useRecovery(hashes, code) {
  const h = sha(normRecovery(code)), list = Array.isArray(hashes) ? hashes : [];
  if (normRecovery(code).length < 8) return null;
  const i = list.findIndex((x) => x.length === h.length && crypto.timingSafeEqual(Buffer.from(x), Buffer.from(h)));
  return i < 0 ? null : list.filter((_, j) => j !== i);
}

module.exports = { b32encode, b32decode, newSecret, hotp, totp, verify, uri, stepOf, newRecovery, useRecovery, normRecovery };
