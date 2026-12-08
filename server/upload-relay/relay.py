#!/usr/bin/env python3
"""سرویس آپلود قابل ادامهٔ «زیرنویس» (zfup) + پاک‌سازی فایل‌های سرور Bot API — فقط با کتابخانهٔ استاندارد پایتون.

کنار سرور Bot API شخصی (../telegram-bot-api، حالت --local) اجرا می‌شود:

۱. آپلود تکه‌تکه: برنامه ویدیوی بزرگ را تکه‌تکه (۴ تا ۱۶ مگابایت) به این سرویس می‌فرستد. اگر اتصال قطع شد یا برنامه
   بسته شد، از آخرین تکه ادامه می‌دهد. بعد این سرویس فایل را با «مسیر محلی» (file:///uploads/…) به Bot API می‌دهد؛
   پس فایل دوباره از اینترنت رد نمی‌شود و حد ۲۰۰۰ مگابایت حالت local سر جایش است. فایل بعد از ارسال موفق پاک می‌شود.
۲. پاک‌سازی: Bot API در حالت local هر فایلی را که دانلود کرده (getFile) برای همیشه روی دیسک نگه می‌دارد. این سرویس
   هر JANITOR_EVERY_MIN دقیقه فایل‌های قدیمی‌تر از FILE_RETENTION_HOURS را از پوشه‌های فایل Bot API پاک می‌کند
   (فقط پوشه‌های فایل مثل videos و documents؛ پایگاه دادهٔ tdlib دست نمی‌خورد) و آپلودهای نیمه‌کارهٔ رهاشده را هم.

پروتکل (همه زیر /zfup/v1؛ توکن ربات در هدر X-Bot-Token، که با getMe روی همین Bot API بررسی می‌شود):
  GET    /ping                                 → {"ok":true,"zfup":1,"max":…,"chunk":…}
  POST   /uploads        {"name","size","key"} → {"id","offset","size","chunk"}   (همان key ⇒ همان آپلود، ادامه)
  GET    /uploads/<id>                         → {"id","offset","size"}
  PUT    /uploads/<id>   X-Offset: n, بدنه=تکه  → {"offset"}  (۴۰۹ + {"offset"} وقتی n جای فعلی فایل نیست)
  POST   /uploads/<id>/send {"method","field","params"} → همان پاسخ Bot API (و پاک شدن فایل اگر ok بود)
  DELETE /uploads/<id>

متغیرهای محیطی:
  BOT_API              ریشهٔ Bot API محلی؛ پیش‌فرض http://bot-api:8081
  UPLOAD_DIR           پوشهٔ آپلودها؛ پیش‌فرض /uploads — باید در کانتینر bot-api هم با همین مسیر سوار شده باشد
  PORT                 پیش‌فرض 8090
  MAX_SIZE_MB          بزرگ‌ترین فایل؛ پیش‌فرض 2000
  CHUNK_MB             اندازهٔ پیشنهادی هر تکه؛ پیش‌فرض 8 (هر تکه حداکثر ۶۴ مگابایت پذیرفته می‌شود)
  MIN_FREE_MB          حداقل فضای خالی که بعد از جا دادن فایل باید بماند؛ پیش‌فرض 500
  UPLOAD_TTL_HOURS     آپلود نیمه‌کاره‌ای که این‌قدر دست نخورده پاک می‌شود؛ پیش‌فرض 48
  ALLOWED_BOT_IDS      فقط این ربات‌ها (شناسهٔ عددی، اول توکن، با ویرگول)؛ خالی = هر رباتی که روی این Bot API کار کند
  BOTAPI_DATA          پوشهٔ دادهٔ Bot API؛ پیش‌فرض /var/lib/telegram-bot-api
  FILE_RETENTION_HOURS فایل‌های Bot API قدیمی‌تر از این پاک می‌شوند؛ پیش‌فرض 24 (۰ = خاموش)
  JANITOR_EVERY_MIN    هر چند دقیقه پاک‌سازی؛ پیش‌فرض 30
"""
import hashlib
import hmac
import json
import os
import re
import shutil
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MB = 1024 * 1024
PREFIX = "/zfup/v1"
CHUNK_MAX = 64 * MB
# Bot API methods that take one file, and the field it goes in
METHODS = {"sendVideo": "video", "sendDocument": "document", "sendAnimation": "animation", "sendAudio": "audio"}
# the file folders of a telegram-bot-api --local working directory (one per bot token); everything else is tdlib's
BOTAPI_FILE_DIRS = {"animations", "documents", "music", "photos", "profile_photos", "stickers", "temp", "thumbnails",
                    "video_notes", "videos", "voice", "wallpapers", "secret", "secret_thumbnails", "passport", "stories"}
ID_RE = re.compile(r"^[a-f0-9]{32}$")
KEY_RE = re.compile(r"^[A-Za-z0-9_.:|@-]{1,160}$")
TOKEN_RE = re.compile(r"^(\d{4,}):[A-Za-z0-9_-]{30,}$")


def env_int(name, default):
    try:
        return int(os.environ.get(name, "") or default)
    except ValueError:
        return default


# ---------------------------------------------------------------- pure helpers (tests/test_relay.py)

def safe_name(name):
    """a file name for the disk and for Telegram: no folders, no control characters, at most 120 characters"""
    n = str(name or "").replace("\\", "/").split("/")[-1]
    n = re.sub(r"[\x00-\x1f\x7f<>:\"|?*]", "_", n).strip().strip(".")
    if not n:
        n = "video.mp4"
    if len(n) > 120:
        root, dot, ext = n.rpartition(".")
        n = (root[: 120 - len(ext) - 1] + "." + ext) if dot and len(ext) <= 10 else n[:120]
    return n


def safe_join(base, *parts):
    """base/parts…, or None when the result (after resolving .. and symlinks) is not inside base"""
    b = os.path.realpath(base)
    p = os.path.realpath(os.path.join(b, *parts))
    try:
        if os.path.commonpath([b, p]) != b or p == b:
            return None
    except ValueError:
        return None
    return p


def upload_id(bot_id, key):
    """the same file (key) from the same bot always maps to the same upload, so a restart resumes it"""
    return hmac.new(str(bot_id).encode(), ("zfup1|" + str(key)).encode(), hashlib.sha256).hexdigest()[:32]


def parse_offset(v):
    try:
        n = int(str(v).strip())
    except (TypeError, ValueError):
        return None
    return n if n >= 0 else None


def check_send(method, field):
    """(method, field) for a send request, or raise ValueError"""
    if method not in METHODS:
        raise ValueError("method not allowed")
    field = field or METHODS[method]
    if field != METHODS[method]:
        raise ValueError("field does not match the method")
    return method, field


def send_params(params, field, path):
    """the Bot API request: the client's fields (without any other file), the file by its local path"""
    out = {}
    for k, v in (params or {}).items():
        if not isinstance(k, str) or not re.match(r"^[a-z_]{1,40}$", k) or k in METHODS.values() or k == "thumbnail":
            continue
        out[k] = v
    out[field] = "file://" + path
    return out


def stale_files(root, max_age_s, now, folders=None):
    """files under root/<bot>/<folder>/… older than max_age_s, only in the given folders (Bot API file folders)"""
    folders = BOTAPI_FILE_DIRS if folders is None else folders
    out = []
    try:
        bots = os.listdir(root)
    except OSError:
        return out
    for b in bots:
        bp = os.path.join(root, b)
        if not os.path.isdir(bp) or os.path.islink(bp):
            continue
        for f in folders:
            fp = os.path.join(bp, f)
            if not os.path.isdir(fp) or os.path.islink(fp):
                continue
            for dp, dns, fns in os.walk(fp, followlinks=False):
                for n in fns:
                    p = os.path.join(dp, n)
                    try:
                        st = os.lstat(p)
                    except OSError:
                        continue
                    if os.path.isfile(p) and not os.path.islink(p) and now - st.st_mtime > max_age_s:
                        out.append(p)
    return out


def stale_uploads(up_root, ttl_s, now):
    """upload folders (UPLOAD_DIR/<bot>/<id>) not touched for ttl_s"""
    out = []
    try:
        bots = os.listdir(up_root)
    except OSError:
        return out
    for b in bots:
        bp = os.path.join(up_root, b)
        if not os.path.isdir(bp):
            continue
        for u in os.listdir(bp):
            up = os.path.join(bp, u)
            if not ID_RE.match(u) or not os.path.isdir(up):
                continue
            newest = 0
            for n in os.listdir(up):
                try:
                    newest = max(newest, os.path.getmtime(os.path.join(up, n)))
                except OSError:
                    pass
            if now - (newest or os.path.getmtime(up)) > ttl_s:
                out.append(up)
    return out


# ---------------------------------------------------------------- service

class Relay:
    def __init__(self):
        self.api = (os.environ.get("BOT_API") or "http://bot-api:8081").rstrip("/")
        self.root = os.path.realpath(os.environ.get("UPLOAD_DIR") or "/uploads")
        self.max = env_int("MAX_SIZE_MB", 2000) * MB
        self.chunk = max(1, min(64, env_int("CHUNK_MB", 8))) * MB
        self.min_free = env_int("MIN_FREE_MB", 500) * MB
        self.ttl = env_int("UPLOAD_TTL_HOURS", 48) * 3600
        self.allowed = {x.strip() for x in (os.environ.get("ALLOWED_BOT_IDS") or "").split(",") if x.strip()}
        self.data = os.environ.get("BOTAPI_DATA") or "/var/lib/telegram-bot-api"
        self.keep = env_int("FILE_RETENTION_HOURS", 24) * 3600
        self.every = max(1, env_int("JANITOR_EVERY_MIN", 30)) * 60
        self.tokens = {}  # sha256(token) → (bot_id, checked_at)
        self.locks = {}
        self.glock = threading.Lock()
        os.makedirs(self.root, exist_ok=True)

    def log(self, *a):
        print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)

    def lock_for(self, uid):
        with self.glock:
            return self.locks.setdefault(uid, threading.Lock())

    def bot(self, token):
        """the bot id behind a token, checked once in 10 minutes with getMe on the local Bot API; None when refused"""
        token = (token or "").strip()
        m = TOKEN_RE.match(token)
        if not m:
            return None
        h = hashlib.sha256(token.encode()).hexdigest()
        c = self.tokens.get(h)
        if c and time.time() - c[1] < 600:
            return c[0]
        try:
            with urllib.request.urlopen(urllib.request.Request(self.api + "/bot" + token + "/getMe"), timeout=20) as r:
                j = json.loads(r.read().decode())
        except Exception:
            return None
        if not j.get("ok"):
            return None
        bid = str(j["result"]["id"])
        if bid != m.group(1) or (self.allowed and bid not in self.allowed):
            return None
        self.tokens[h] = (bid, time.time())
        return bid

    def paths(self, bid, uid):
        d = safe_join(self.root, bid, uid)
        if not d:
            raise ValueError("bad path")
        return d, os.path.join(d, "meta.json")

    def meta(self, bid, uid):
        d, mp = self.paths(bid, uid)
        try:
            with open(mp, encoding="utf-8") as f:
                m = json.load(f)
        except (OSError, ValueError):
            return None
        m["path"] = os.path.join(d, m["name"])
        m["offset"] = os.path.getsize(m["path"]) if os.path.exists(m["path"]) else 0
        return m

    def create(self, bid, name, size, key):
        if name == "meta.json":
            name = "_meta.json"
        uid = upload_id(bid, key)
        d, mp = self.paths(bid, uid)
        with self.lock_for(uid):
            m = self.meta(bid, uid)
            if m and m["size"] == size and m["name"] == name:
                return uid, m["offset"]
            if m:
                shutil.rmtree(d, ignore_errors=True)
            free = shutil.disk_usage(self.root).free
            if free - size < self.min_free:
                raise OSError("no space")
            os.makedirs(d, exist_ok=True)
            open(os.path.join(d, name), "wb").close()
            with open(mp, "w", encoding="utf-8") as f:
                json.dump({"name": name, "size": size, "key": key, "at": int(time.time())}, f)
            return uid, 0

    def janitor_once(self, now=None):
        now = now or time.time()
        n = 0
        if self.keep > 0:
            for p in stale_files(self.data, self.keep, now):
                try:
                    os.remove(p)
                    n += 1
                except OSError:
                    pass
        u = 0
        for d in stale_uploads(self.root, self.ttl, now):
            shutil.rmtree(d, ignore_errors=True)
            u += 1
        if n or u:
            self.log(f"janitor: {n} Bot API file(s) older than {self.keep // 3600} h, {u} abandoned upload(s) removed")

    def janitor(self):
        while True:
            try:
                self.janitor_once()
            except Exception as e:
                self.log("janitor:", repr(e))
            time.sleep(self.every)


class Handler(BaseHTTPRequestHandler):
    server_version = "zfup/1"
    R = None  # type: Relay

    def log_message(self, fmt, *a):  # one short line per request, never the token
        if os.environ.get("ZFUP_QUIET"):
            return
        sys.stdout.write("%s %s\n" % (self.command, re.sub(r"bot\d+:[^/]+", "bot…", self.path)))

    def reply(self, code, obj=None, raw=None, ctype="application/json"):
        body = raw if raw is not None else json.dumps(obj or {}, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def body_json(self, limit=64 * 1024):
        n = parse_offset(self.headers.get("Content-Length"))
        if n is None or n > limit:
            raise ValueError("body")
        try:
            return json.loads(self.rfile.read(n).decode() or "{}")
        except ValueError:
            raise ValueError("json")

    def route(self):
        p = self.path.split("?", 1)[0]
        if not p.startswith(PREFIX):
            return None, None
        rest = p[len(PREFIX):].strip("/").split("/")
        return rest, p

    def authed(self):
        bid = self.R.bot(self.headers.get("X-Bot-Token"))
        if not bid:
            self.reply(401, {"ok": False, "error": "bot token refused"})
        return bid

    def do_GET(self):
        rest, _ = self.route()
        if rest == ["ping"]:
            return self.reply(200, {"ok": True, "zfup": 1, "max": self.R.max, "chunk": self.R.chunk})
        if rest and len(rest) == 2 and rest[0] == "uploads" and ID_RE.match(rest[1]):
            bid = self.authed()
            if not bid:
                return
            m = self.R.meta(bid, rest[1])
            return self.reply(200, {"id": rest[1], "offset": m["offset"], "size": m["size"]}) if m else self.reply(404, {"error": "no such upload"})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        rest, _ = self.route()
        if not rest:
            return self.reply(404, {"error": "not found"})
        bid = self.authed()
        if not bid:
            return
        try:
            if rest == ["uploads"]:
                j = self.body_json()
                size = parse_offset(j.get("size"))
                key = str(j.get("key") or "")
                if not size or not KEY_RE.match(key):
                    return self.reply(400, {"error": "size and key are needed"})
                if size > self.R.max:
                    return self.reply(413, {"error": "file too large", "max": self.R.max})
                try:
                    uid, off = self.R.create(bid, safe_name(j.get("name")), size, key)
                except OSError:
                    return self.reply(507, {"error": "not enough disk space on the server"})
                return self.reply(200, {"id": uid, "offset": off, "size": size, "chunk": self.R.chunk})
            if len(rest) == 3 and rest[0] == "uploads" and ID_RE.match(rest[1]) and rest[2] == "send":
                return self.send_file(bid, rest[1], self.body_json())
        except ValueError as e:
            return self.reply(400, {"error": str(e)})
        self.reply(404, {"error": "not found"})

    def send_file(self, bid, uid, j):
        try:
            method, field = check_send(j.get("method"), j.get("field"))
        except ValueError as e:
            return self.reply(400, {"ok": False, "error_code": 400, "description": str(e)})
        m = self.R.meta(bid, uid)
        if not m:
            return self.reply(404, {"ok": False, "error_code": 404, "description": "no such upload"})
        if m["offset"] != m["size"]:
            return self.reply(409, {"ok": False, "error_code": 409, "description": "upload not complete", "offset": m["offset"]})
        token = self.headers.get("X-Bot-Token").strip()
        data = json.dumps(send_params(j.get("params"), field, m["path"])).encode()
        req = urllib.request.Request(self.R.api + "/bot" + token + "/" + method, data=data, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=3600) as r:
                code, raw = r.status, r.read()
        except urllib.error.HTTPError as e:
            code, raw = e.code, e.read()
        except Exception as e:
            return self.reply(502, {"ok": False, "error_code": 502, "description": "local Bot API: " + str(e)[:200]})
        try:
            ok = bool(json.loads(raw.decode()).get("ok"))
        except ValueError:
            ok = False
        if ok:
            d, _ = self.R.paths(bid, uid)
            shutil.rmtree(d, ignore_errors=True)
            self.R.log(f"sent {method} {m['size'] // MB} MB for bot {bid}")
        self.reply(code, raw=raw)

    def do_PUT(self):
        rest, _ = self.route()
        if not rest or len(rest) != 2 or rest[0] != "uploads" or not ID_RE.match(rest[1]):
            return self.reply(404, {"error": "not found"})
        bid = self.authed()
        if not bid:
            return
        uid = rest[1]
        off, n = parse_offset(self.headers.get("X-Offset")), parse_offset(self.headers.get("Content-Length"))
        if off is None or n is None or n > CHUNK_MAX:
            return self.reply(400, {"error": "X-Offset and Content-Length (at most 64 MB) are needed"})
        with self.R.lock_for(uid):
            m = self.R.meta(bid, uid)
            if not m:
                return self.reply(404, {"error": "no such upload"})
            if off != m["offset"]:
                self.rfile.read(n)  # drained, so the connection stays usable
                return self.reply(409, {"error": "offset mismatch", "offset": m["offset"]})
            if off + n > m["size"]:
                return self.reply(400, {"error": "chunk goes past the end of the file", "offset": m["offset"]})
            got = 0
            with open(m["path"], "ab") as f:
                while got < n:
                    b = self.rfile.read(min(1 << 20, n - got))
                    if not b:
                        break
                    f.write(b)
                    got += len(b)
            # a chunk cut short (the link dropped) keeps what arrived; the client asks for the offset and goes on
            return self.reply(200 if got == n else 400, {"offset": off + got})

    def do_DELETE(self):
        rest, _ = self.route()
        if not rest or len(rest) != 2 or rest[0] != "uploads" or not ID_RE.match(rest[1]):
            return self.reply(404, {"error": "not found"})
        bid = self.authed()
        if not bid:
            return
        d, _ = self.R.paths(bid, rest[1])
        shutil.rmtree(d, ignore_errors=True)
        self.reply(200, {"ok": True})


def main():
    r = Relay()
    Handler.R = r
    threading.Thread(target=r.janitor, daemon=True).start()
    port = env_int("PORT", 8090)
    srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    srv.daemon_threads = True
    r.log(f"zfup on :{port} → {r.api}, uploads in {r.root}, max {r.max // MB} MB, Bot API files kept {r.keep // 3600} h"
          + (f", bots {','.join(sorted(r.allowed))}" if r.allowed else ""))
    srv.serve_forever()


if __name__ == "__main__":
    main()
