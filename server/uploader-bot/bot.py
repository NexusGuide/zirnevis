#!/usr/bin/env python3
"""ربات آپلودر «زیرنویس فارسی» — لینک اختصاصی ربات (t.me/YourBot?start=CODE). [قدیمی: جایگزینش ربات Node در bot/ است]

برنامهٔ وب فایل را با ربات به کانال ذخیره می‌فرستد و یک لینک start امضاشده می‌سازد.
این ربات وقتی کاربر لینک را باز می‌کند، امضا را با LINK_SECRET بررسی می‌کند و همان پیام(ها)
را از کانال برای کاربر کپی می‌کند (copyMessages) — بدون پایگاه داده، فقط با کتابخانهٔ استاندارد پایتون.

قالب کد (base64url بدون =):
  v1: payload = ver(1)=1 | chat_id(int64, big-endian, signed) | n(1) | message_id(uint32) * n          (بدون انقضا)
  v2: payload = ver(1)=2 | chat_id(int64) | exp(uint32, ثانیهٔ یونیکس؛ ۰ = هرگز) | n(1) | message_id * n
  sig     = HMAC-SHA256(LINK_SECRET, b"zf1" + payload)[:12]
  code    = b64url(payload) + b64url(sig)   (۱۶ نویسهٔ آخر امضاست)

دستورهای ادمین (فقط ADMIN_IDS): /stats · /revoke <لینک یا کد> (باطل کردن یک لینک) · /unrevoke <لینک یا کد>

متغیرهای محیطی:
  BOT_TOKEN        توکن ربات (همانی که در برنامه وارد کرده‌اید)                 — لازم
  LINK_SECRET      کلید امضای لینک (همانی که در «تنظیمات › تلگرام» هست)          — لازم
  BOT_API          ریشهٔ سرور Bot API؛ پیش‌فرض https://api.telegram.org
  ALLOWED_CHATS    شناسه‌های عددی کانال‌های مجاز، با ویرگول (خالی = هر کانالی که امضا درست باشد)
  FORCE_JOIN       کانال‌هایی که کاربر باید عضوشان باشد (@name یا -100…)، با ویرگول
  AUTO_DELETE      حذف فایل از گفتگوی کاربر بعد از این چند ثانیه (۰ = هرگز)
  PROTECT_CONTENT  1 = کاربر نتواند فایل را فوروارد یا ذخیره کند
  WELCOME          متن /start بدون کد
  ADMIN_IDS        شناسهٔ عددی ادمین‌ها، با ویرگول؛ فقط آن‌ها /stats، /revoke و /unrevoke را دارند
  WORKERS          چند درخواست هم‌زمان (پیش‌فرض ۸)؛ یک کاربر کند یا محدودیت تلگرام بقیه را معطل نمی‌کند
  DATA_DIR         پوشهٔ ذخیرهٔ آمار و زمان‌بندی حذف خودکار؛ پیش‌فرض /data (یا ./data)

آمار (state.json در DATA_DIR) فقط شمارش است: چند بار هر فایل گرفته شده و شناسهٔ کاربرانی که چیزی گرفته‌اند.
حذف‌های زمان‌بندی‌شده هم همان‌جا نوشته می‌شوند تا بعد از ری‌استارت ربات از قلم نیفتند.
offset آخرین پیام گرفته‌شده (getUpdates) هم همان‌جا می‌ماند: بعد از ری‌استارت، پیام‌های قبلی دوباره پردازش نمی‌شوند
و پیامی هم که وسط ری‌استارت رسیده گم نمی‌شود.
"""
import base64
import concurrent.futures
import hashlib
import hmac
import json
import tempfile
import os
import struct
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

VER = 1  # make_code without exp keeps writing v1, which older bots read too
SIG_LEN = 12  # bytes → 16 base64url chars


def b64e(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def sign(secret: str, payload: bytes) -> bytes:
    return hmac.new(secret.encode(), b"zf1" + payload, hashlib.sha256).digest()[:SIG_LEN]


def make_code(secret: str, chat_id: int, ids, exp: int = 0) -> str:
    ids = list(ids)
    if exp:
        head = struct.pack(">BqIb", 2, int(chat_id), int(exp), len(ids))
    else:
        head = struct.pack(">Bqb", 1, int(chat_id), len(ids))
    payload = head + b"".join(struct.pack(">I", int(i)) for i in ids)
    code = b64e(payload) + b64e(sign(secret, payload))
    if len(code) > 64:
        raise ValueError("too many messages for one link")
    return code


def code_sig(code: str) -> str:
    """the signature part of a code: what /revoke stores"""
    return code[-16:]


def parse_code(secret: str, code: str, now=None):
    """returns (chat_id, [message_ids], exp) or None when the code is malformed, forged or expired"""
    if not code or len(code) > 64 or len(code) <= 16:
        return None
    try:
        payload, sig = b64d(code[:-16]), b64d(code[-16:])
    except Exception:
        return None
    if len(sig) != SIG_LEN or not hmac.compare_digest(sig, sign(secret, payload)):
        return None
    if len(payload) < 10 or payload[0] not in (1, 2):
        return None
    if payload[0] == 1:
        _, chat_id, n = struct.unpack(">Bqb", payload[:10])
        head, exp = 10, 0
    else:
        if len(payload) < 14:
            return None
        _, chat_id, exp, n = struct.unpack(">BqIb", payload[:14])
        head = 14
    if n < 1 or n > 10 or len(payload) != head + 4 * n:
        return None
    if exp and (now if now is not None else time.time()) > exp:
        return None
    ids = [struct.unpack(">I", payload[head + 4 * k:head + 4 + 4 * k])[0] for k in range(n)]
    return chat_id, ids, exp


def code_from_text(text: str) -> str:
    """a code, or a t.me/…?start=<code> link → the code"""
    t = (text or "").strip()
    if "start=" in t:
        t = t.split("start=", 1)[1]
    return t.split("&", 1)[0].split()[0] if t else ""


class TgError(Exception):
    def __init__(self, code, desc, retry=0):
        super().__init__(f"{code}: {desc}")
        self.code, self.desc, self.retry = code, desc, retry


class Bot:
    def __init__(self, token, api):
        self.base = api.rstrip("/") + "/bot" + token + "/"

    def call(self, method, _http=40, **params):
        data = {k: (json.dumps(v) if isinstance(v, (dict, list, bool)) else str(v)) for k, v in params.items() if v is not None}
        req = urllib.request.Request(self.base + method, data=urllib.parse.urlencode(data).encode())
        try:
            with urllib.request.urlopen(req, timeout=_http) as r:
                j = json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            try:
                j = json.loads(e.read().decode())
            except Exception:
                raise TgError(e.code, str(e))
        if not j.get("ok"):
            raise TgError(j.get("error_code", 0), j.get("description", ""), (j.get("parameters") or {}).get("retry_after", 0))
        return j["result"]


def env_list(name):
    return [x.strip() for x in os.environ.get(name, "").split(",") if x.strip()]


TXT = {
    "welcome": "سلام! برای گرفتن فایل، لینکی را که در کانال گذاشته شده باز کنید.",
    "bad": "این لینک درست نیست یا باطل شده.",
    "expired": "مهلت این لینک تمام شده.",
    "gone": "این فایل دیگر در کانال نیست.",
    "join": "برای دریافت فایل، اول عضو کانال زیر شوید و بعد «دریافت فایل» را بزنید.",
    "join_btn": "عضویت",
    "retry_btn": "دریافت فایل",
    "slow": "کمی صبر کنید و دوباره امتحان کنید.",
    "autodel": "این فایل {m} دیگر از این گفتگو پاک می‌شود؛ اگر لازمش دارید، همین حالا ذخیره‌اش کنید.",
    "deleted": "فایل طبق زمان‌بندی پاک شد. برای دریافت دوباره، همان لینک را باز کنید.",
}


class Store:
    """state.json: {"files": {"chat:msg": {"n": count, "last": ts}}, "users": [uid…], "days": {"YYYY-MM-DD": count},
    "deletes": [[due, uid, [mids]]], "revoked": [sig…], "offset": next getUpdates offset}"""

    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.d = {"files": {}, "users": [], "days": {}, "deletes": [], "revoked": []}
        self._users = set()
        self.dirty = False
        try:
            with open(path, encoding="utf-8") as f:
                self.d.update(json.load(f))
        except FileNotFoundError:
            pass
        except Exception as e:
            print("state.json خوانده نشد؛ از نو شروع می‌شود:", e, flush=True)
        self._users = set(self.d.get("users") or [])

    def save(self, force=False):
        with self.lock:
            if not self.dirty and not force:
                return
            self.d["users"] = sorted(self._users)
            data = json.dumps(self.d, ensure_ascii=False)
            self.dirty = False
        try:
            os.makedirs(os.path.dirname(self.path) or ".", exist_ok=True)
            fd, tmp = tempfile.mkstemp(dir=os.path.dirname(self.path) or ".", suffix=".tmp")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(data)
            os.replace(tmp, self.path)
        except Exception as e:
            print("state.json ذخیره نشد:", e, flush=True)

    def hit(self, chat_id, ids, uid):
        with self.lock:
            k = f"{chat_id}:{ids[0]}"
            f = self.d["files"].setdefault(k, {"n": 0, "last": 0})
            f["n"] += 1
            f["last"] = int(time.time())
            day = time.strftime("%Y-%m-%d")
            self.d["days"][day] = self.d["days"].get(day, 0) + 1
            if len(self.d["days"]) > 60:
                for old in sorted(self.d["days"])[:-60]:
                    del self.d["days"][old]
            self._users.add(uid)
            self.dirty = True

    def is_revoked(self, sig):
        with self.lock:
            return sig in (self.d.get("revoked") or [])

    def set_revoked(self, sig, on):
        with self.lock:
            r = self.d.setdefault("revoked", [])
            if on and sig not in r:
                r.append(sig)
            elif not on and sig in r:
                r.remove(sig)
            self.dirty = True
        self.save()

    def add_delete(self, due, uid, mids):
        with self.lock:
            self.d["deletes"].append([due, uid, mids])
            self.dirty = True
        self.save()

    def get_offset(self):
        with self.lock:
            try:
                return max(0, int(self.d.get("offset") or 0))
            except (TypeError, ValueError):
                return 0

    def set_offset(self, offset):
        """the next update to ask for; written at once so a restart neither repeats nor drops updates"""
        with self.lock:
            if int(offset) == int(self.d.get("offset") or 0):
                return
            self.d["offset"] = int(offset)
            self.dirty = True
        self.save()

    def pop_deletes(self, now):
        with self.lock:
            due = [x for x in self.d["deletes"] if x[0] <= now]
            if due:
                self.d["deletes"] = [x for x in self.d["deletes"] if x[0] > now]
                self.dirty = True
            return due


def fa_num(n):
    return str(n).translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))


def human_wait(sec):
    return fa_num(_human_wait(sec))


def _human_wait(sec):
    if sec % 3600 == 0:
        return f"{sec // 3600} ساعت"
    if sec >= 60:
        return f"{round(sec / 60)} دقیقه"
    return f"{sec} ثانیه"


class Uploader:
    def __init__(self):
        self.token = os.environ.get("BOT_TOKEN", "").strip()
        self.secret = os.environ.get("LINK_SECRET", "").strip()
        if not self.token or not self.secret:
            sys.exit("BOT_TOKEN و LINK_SECRET را تنظیم کنید.")
        if len(self.secret) < 16:
            sys.exit("LINK_SECRET دست‌کم ۱۶ نویسه باشد (همان کلیدی که برنامه ساخته).")
        self.bot = Bot(self.token, os.environ.get("BOT_API", "https://api.telegram.org"))
        self.allowed = {int(x) for x in env_list("ALLOWED_CHATS")}
        self.force = env_list("FORCE_JOIN")
        self.auto_delete = int(os.environ.get("AUTO_DELETE", "0") or 0)
        self.protect = os.environ.get("PROTECT_CONTENT", "0").strip() in ("1", "true", "yes")
        self.welcome = os.environ.get("WELCOME", "").replace("\\n", "\n") or TXT["welcome"]
        self.last = {}  # user_id → time of last request with a code (simple flood guard)
        self.last_lock = threading.Lock()
        self.workers = max(1, int(os.environ.get("WORKERS", "8") or 8))
        self.username = ""
        self.join_links = {}
        self.admins = {int(x) for x in env_list("ADMIN_IDS")}
        data_dir = os.environ.get("DATA_DIR") or ("/data" if os.path.isdir("/data") else os.path.join(os.path.dirname(os.path.abspath(__file__)), "data"))
        self.store = Store(os.path.join(data_dir, "state.json"))

    def log(self, *a):
        print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)

    # ---------- force-join ----------
    def join_url(self, ch):
        if ch in self.join_links:
            return self.join_links[ch]
        url = ""
        if ch.startswith("@"):
            url = "https://t.me/" + ch[1:]
        else:
            try:
                info = self.bot.call("getChat", chat_id=ch)
                url = ("https://t.me/" + info["username"]) if info.get("username") else info.get("invite_link") or ""
                if not url:
                    url = self.bot.call("exportChatInviteLink", chat_id=ch)
            except TgError as e:
                self.log("join link for", ch, "failed:", e)
        self.join_links[ch] = url
        return url

    def missing_joins(self, uid):
        miss = []
        for ch in self.force:
            try:
                st = self.bot.call("getChatMember", chat_id=ch, user_id=uid)["status"]
                if st in ("left", "kicked"):
                    miss.append(ch)
            except TgError as e:
                # the bot must be admin of that channel to see members; fail open and say so in the log
                self.log("getChatMember", ch, "failed:", e)
        return miss

    # ---------- delivery ----------
    def too_fast(self, uid):
        """flood guard, checked before any Telegram call a code costs (getChatMember, copyMessages)"""
        now = time.time()
        with self.last_lock:
            if len(self.last) > 5000:  # keep the flood guard small on a busy bot
                self.last = {u: t for u, t in self.last.items() if now - t < 60}
            if now - self.last.get(uid, 0) < 3:
                return True
            self.last[uid] = now
            return False

    def deliver(self, uid, code):
        if self.too_fast(uid):
            self.bot.call("sendMessage", chat_id=uid, text=TXT["slow"])
            return
        got = parse_code(self.secret, code)
        if not got:
            expired = parse_code(self.secret, code, now=0)
            self.bot.call("sendMessage", chat_id=uid, text=TXT["expired"] if expired else TXT["bad"])
            return
        chat_id, ids, _exp = got
        if (self.allowed and chat_id not in self.allowed) or self.store.is_revoked(code_sig(code)):
            self.bot.call("sendMessage", chat_id=uid, text=TXT["bad"])
            return
        miss = self.missing_joins(uid)
        if miss:
            rows = [[{"text": TXT["join_btn"], "url": u}] for u in (self.join_url(c) for c in miss) if u]
            rows.append([{"text": TXT["retry_btn"], "url": f"https://t.me/{self.username}?start={code}"}])
            self.bot.call("sendMessage", chat_id=uid, text=TXT["join"], reply_markup={"inline_keyboard": rows})
            return
        try:
            res = self.bot.call("copyMessages", chat_id=uid, from_chat_id=chat_id, message_ids=ids, protect_content=self.protect or None)
            sent = [m["message_id"] for m in res]
        except TgError as e:
            if e.code == 404 or "method" in e.desc.lower():
                sent = []  # older Bot API without copyMessages
                for mid in ids:
                    try:
                        sent.append(self.bot.call("copyMessage", chat_id=uid, from_chat_id=chat_id, message_id=mid, protect_content=self.protect or None)["message_id"])
                    except TgError as e2:
                        self.log("copyMessage", chat_id, mid, "→", uid, "failed:", e2)
            else:
                self.log("copyMessages", chat_id, ids, "→", uid, "failed:", e)
                sent = []
        if not sent:
            self.bot.call("sendMessage", chat_id=uid, text=TXT["gone"])
            return
        self.log("delivered", chat_id, ids, "→", uid)
        self.store.hit(chat_id, ids, uid)
        if self.auto_delete > 0:
            note = self.bot.call("sendMessage", chat_id=uid, text=TXT["autodel"].format(m=human_wait(self.auto_delete)))
            sent.append(note["message_id"])
            # written to state.json so a restart does not forget it; the poll loop runs it when due
            self.store.add_delete(int(time.time()) + self.auto_delete, uid, sent)

    def run_deletes(self):
        for _, uid, mids in self.store.pop_deletes(time.time()):
            self.cleanup(uid, mids)
        self.store.save()

    def stats_text(self):
        d = self.store.d
        files = d.get("files", {})
        total = sum(f["n"] for f in files.values())
        today = time.strftime("%Y-%m-%d")
        week = sum(n for day, n in d.get("days", {}).items() if time.time() - time.mktime(time.strptime(day, "%Y-%m-%d")) < 7 * 86400)
        lines = [
            "📊 آمار ربات",
            f"دریافت کل: {fa_num(total)}",
            f"امروز: {fa_num(d.get('days', {}).get(today, 0))} · ۷ روز اخیر: {fa_num(week)}",
            f"کاربران: {fa_num(len(self.store._users))}",
            f"فایل‌ها: {fa_num(len(files))}",
            f"در صف حذف خودکار: {fa_num(len(d.get('deletes', [])))}",
            f"لینک‌های باطل‌شده: {fa_num(len(d.get('revoked', [])))}",
        ]
        top = sorted(files.items(), key=lambda kv: -kv[1]["n"])[:10]
        if top:
            lines.append("")
            lines.append("پردریافت‌ترین‌ها:")
            for k, f in top:
                chat, mid = k.split(":")
                link = f"https://t.me/c/{chat[4:]}/{mid}" if chat.startswith("-100") else f"{chat}/{mid}"
                lines.append(f"{fa_num(f['n'])} × {link}")
        return "\n".join(lines)

    def cleanup(self, uid, mids):
        try:
            self.bot.call("deleteMessages", chat_id=uid, message_ids=mids)
        except TgError:
            for m in mids:
                try:
                    self.bot.call("deleteMessage", chat_id=uid, message_id=m)
                except TgError:
                    pass
        try:
            self.bot.call("sendMessage", chat_id=uid, text=TXT["deleted"])
        except TgError:
            pass

    def handle(self, upd):
        m = upd.get("message")
        if not m or m.get("chat", {}).get("type") != "private":
            return
        text = (m.get("text") or "").strip()
        uid = m["chat"]["id"]
        cmd = text.split(maxsplit=1)[0].split("@")[0] if text else ""
        if cmd == "/stats" and uid in self.admins:
            self.bot.call("sendMessage", chat_id=uid, text=self.stats_text(), disable_web_page_preview=True)
            return
        if cmd in ("/revoke", "/unrevoke") and uid in self.admins:
            parts = text.split(maxsplit=1)
            code = code_from_text(parts[1]) if len(parts) == 2 else ""
            if not code or not parse_code(self.secret, code, now=0):
                self.bot.call("sendMessage", chat_id=uid, text="لینک یا کد معتبر بفرستید: " + cmd + " https://t.me/…?start=…")
                return
            on = cmd == "/revoke"
            self.store.set_revoked(code_sig(code), on)
            self.log("revoke" if on else "unrevoke", code_sig(code), "by", uid)
            self.bot.call("sendMessage", chat_id=uid, text="این لینک باطل شد." if on else "این لینک دوباره فعال شد.")
            return
        if text.startswith("/start"):
            parts = text.split(maxsplit=1)
            if len(parts) == 2:
                self.deliver(uid, parts[1].strip())
            else:
                self.bot.call("sendMessage", chat_id=uid, text=self.welcome)
        elif text:
            self.bot.call("sendMessage", chat_id=uid, text=self.welcome)

    def check_force(self, bot_id):
        """FORCE_JOIN only works when the bot is an admin of each channel; otherwise getChatMember fails and the check is skipped.
        Say so at startup (log + admins) instead of letting force-join silently do nothing."""
        bad = []
        for ch in self.force:
            try:
                st = self.bot.call("getChatMember", chat_id=ch, user_id=bot_id)["status"]
                if st not in ("administrator", "creator"):
                    bad.append(ch)
            except TgError as e:
                self.log("FORCE_JOIN", ch, "check failed:", e)
                bad.append(ch)
        if not bad:
            return
        msg = "⚠️ عضویت اجباری برای این کانال‌ها کار نمی‌کند چون ربات ادمینشان نیست: " + "، ".join(bad) + "\nتا ربات ادمین نشود، کاربران بدون عضویت هم فایل می‌گیرند."
        self.log(msg)
        for a in self.admins:
            try:
                self.bot.call("sendMessage", chat_id=a, text=msg)
            except TgError:
                pass

    def handle_safe(self, u):
        try:
            self.handle(u)
        except TgError as e:
            self.log("update", u.get("update_id"), "failed:", e)
            if e.retry:
                time.sleep(e.retry)  # only this worker waits; the others keep answering
        except Exception as e:
            self.log("update", u.get("update_id"), "error:", repr(e))

    def run(self):
        while True:
            try:
                me = self.bot.call("getMe")
                break
            except TgError as e:
                if e.code == 401:
                    sys.exit("BOT_TOKEN پذیرفته نشد (401). اگر ربات را به سرور شخصی منتقل کرده‌اید، BOT_API باید همان سرور باشد.")
                self.log("getMe:", e); time.sleep(5)
            except Exception as e:
                self.log("getMe network:", e); time.sleep(5)
        self.username = me.get("username", "")
        self.check_force(me.get("id"))
        self.log(f"@{self.username} ready (force_join={self.force or '-'}, auto_delete={self.auto_delete}s, protect={self.protect}, admins={len(self.admins)}, state={self.store.path})")
        offset = self.store.get_offset()
        if offset:
            self.log(f"ادامه از update {offset}")
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=self.workers)
        while True:
            try:
                self.run_deletes()
            except Exception as e:
                self.log("auto-delete:", repr(e))
            try:
                # short poll while deletions are pending so they run close to their time
                wait = 50 if not self.store.d["deletes"] else max(1, min(50, int(min(x[0] for x in self.store.d["deletes"]) - time.time())))
                ups = self.bot.call("getUpdates", _http=wait + 20, offset=offset, timeout=wait, allowed_updates=["message"])
            except TgError as e:
                if e.code == 409:
                    self.log("409: webhook روی این ربات فعال است یا برنامهٔ دیگری getUpdates می‌گیرد. deleteWebhook…")
                    try:
                        self.bot.call("deleteWebhook")
                    except TgError:
                        pass
                time.sleep(max(3, e.retry))
                continue
            except Exception as e:
                self.log("network:", e)
                time.sleep(3)
                continue
            for u in ups:
                offset = max(offset, u["update_id"] + 1)
                pool.submit(self.handle_safe, u)
            if ups:
                self.store.set_offset(offset)


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "code":
        # آزمایش: python3 bot.py code <chat_id> <msg_id> [msg_id…] [--days N]   (LINK_SECRET از محیط)
        args = sys.argv[2:]
        exp = 0
        if "--days" in args:
            k = args.index("--days")
            exp = int(time.time() + float(args[k + 1]) * 86400)
            args = args[:k] + args[k + 2:]
        print(make_code(os.environ["LINK_SECRET"], int(args[0]), [int(x) for x in args[1:]], exp))
    else:
        Uploader().run()
