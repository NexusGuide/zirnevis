/* A small multipart/form-data reader for the few panel forms that send a file (an admin's message or ticket reply with
   a photo or document). No dependency: the whole body is read up to a limit, then split on the boundary.
   → {fields: {name: string}, files: {name: {name, type, buffer}}} — an empty file input is left out. */
"use strict";

const CRLF = Buffer.from("\r\n");

function boundaryOf(ct) {
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(ct || ""));
  return m ? (m[1] || m[2]).trim() : null;
}
function parse(buf, boundary) {
  const fields = {}, files = {}, sep = Buffer.from("--" + boundary), next = Buffer.concat([CRLF, sep]);
  let pos = buf.indexOf(sep);
  if (pos < 0) return { fields, files };
  for (;;) {
    pos += sep.length;
    if (buf[pos] === 45 && buf[pos + 1] === 45) break; // "--": the end
    if (buf[pos] === 13 && buf[pos + 1] === 10) pos += 2;
    const he = buf.indexOf("\r\n\r\n", pos);
    if (he < 0) break;
    const head = buf.subarray(pos, he).toString("utf8"), end = buf.indexOf(next, he + 4);
    if (end < 0) break;
    const body = buf.subarray(he + 4, end);
    const name = /(?:^|;)\s*name="([^"]*)"/im.exec(head), fn = /filename="([^"]*)"/i.exec(head), type = /^content-type:\s*([^\r\n;]+)/im.exec(head);
    if (name) {
      if (fn) { if (body.length && fn[1]) files[name[1]] = { name: fn[1].replace(/^.*[\\/]/, "").slice(0, 120), type: type ? type[1].trim().toLowerCase() : "application/octet-stream", buffer: Buffer.from(body) }; }
      else fields[name[1]] = body.toString("utf8");
    }
    pos = end + 2;
  }
  return { fields, files };
}
async function readMultipart(req, limit) {
  const b = boundaryOf(req.headers["content-type"]);
  if (!b) { req.resume(); throw Object.assign(new Error("no boundary"), { status: 400 }); }
  const parts = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error("too large"), { status: 413 }); parts.push(c); }
  return parse(Buffer.concat(parts), b);
}

module.exports = { readMultipart, parse, boundaryOf };
