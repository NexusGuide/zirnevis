"""python3 -m unittest discover -s tests   — the upload relay's pure parts and one real upload against a fake Bot API"""
import http.server
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server", "upload-relay"))
import relay  # noqa: E402

TOKEN = "123456789:" + "A" * 35


class Pure(unittest.TestCase):
    def test_safe_name(self):
        self.assertEqual(relay.safe_name("../../etc/passwd"), "passwd")
        self.assertEqual(relay.safe_name("a\\b\\ep 01.mp4"), "ep 01.mp4")
        self.assertEqual(relay.safe_name("bad\x00:name?.mkv"), "bad__name_.mkv")
        self.assertEqual(relay.safe_name(""), "video.mp4")
        self.assertEqual(relay.safe_name(".."), "video.mp4")
        long = relay.safe_name("x" * 300 + ".mp4")
        self.assertEqual(len(long), 120)
        self.assertTrue(long.endswith(".mp4"))

    def test_safe_join_refuses_escapes(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertIsNotNone(relay.safe_join(d, "1", "abc"))
            self.assertIsNone(relay.safe_join(d, "..", "x"))
            self.assertIsNone(relay.safe_join(d, "1/../../x"))
            self.assertIsNone(relay.safe_join(d, "/etc/passwd"))
            self.assertIsNone(relay.safe_join(d, "."), "the base itself is not a place for a file")
            os.symlink("/tmp", os.path.join(d, "link"))
            self.assertIsNone(relay.safe_join(d, "link", "x"), "a symlink out of the base is refused")
            sib = d + "2"
            self.assertIsNone(relay.safe_join(d, "../" + os.path.basename(sib)), "a sibling with the same prefix is outside")

    def test_upload_id_and_offsets(self):
        a = relay.upload_id("123", "k1")
        self.assertRegex(a, r"^[a-f0-9]{32}$")
        self.assertEqual(a, relay.upload_id("123", "k1"))
        self.assertNotEqual(a, relay.upload_id("124", "k1"))
        self.assertEqual(relay.parse_offset("42"), 42)
        self.assertIsNone(relay.parse_offset("-1"))
        self.assertIsNone(relay.parse_offset("x"))

    def test_send_checks(self):
        self.assertEqual(relay.check_send("sendVideo", None), ("sendVideo", "video"))
        self.assertEqual(relay.check_send("sendDocument", "document"), ("sendDocument", "document"))
        with self.assertRaises(ValueError):
            relay.check_send("deleteMessage", None)
        with self.assertRaises(ValueError):
            relay.check_send("sendVideo", "document")
        p = relay.send_params({"chat_id": "@c", "caption": "x", "video": "file:///etc/passwd", "thumbnail": "x", "Bad-Key": 1,
                               "reply_parameters": {"message_id": 3}}, "video", "/uploads/1/a/v.mp4")
        self.assertEqual(p, {"chat_id": "@c", "caption": "x", "reply_parameters": {"message_id": 3}, "video": "file:///uploads/1/a/v.mp4"})

    def test_stale_files_only_in_file_folders(self):
        with tempfile.TemporaryDirectory() as d:
            bot = os.path.join(d, TOKEN)
            for sub in ("videos", "documents", "temp"):
                os.makedirs(os.path.join(bot, sub))
            old = time.time() - 3 * 86400
            files = {}
            for rel in ("videos/file_1.mp4", "documents/file_2.srt", "temp/x", "td.binlog", "db.sqlite"):
                p = os.path.join(bot, rel)
                open(p, "w").close()
                os.utime(p, (old, old))
                files[rel] = p
            fresh = os.path.join(bot, "videos", "file_3.mp4")
            open(fresh, "w").close()
            got = sorted(relay.stale_files(d, 86400, time.time()))
            self.assertEqual(got, sorted([files["videos/file_1.mp4"], files["documents/file_2.srt"], files["temp/x"]]))
            self.assertNotIn(files["td.binlog"], got)


class FakeBotApi(http.server.BaseHTTPRequestHandler):
    sent = []

    def log_message(self, *a):
        pass

    def _j(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path == "/bot" + TOKEN + "/getMe":
            return self._j(200, {"ok": True, "result": {"id": 123456789, "username": "zf_bot"}})
        self._j(401, {"ok": False, "error_code": 401, "description": "Unauthorized"})

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        j = json.loads(self.rfile.read(n) or b"{}")
        FakeBotApi.sent.append((self.path, j))
        path = j.get("video", "")[len("file://"):]
        size = os.path.getsize(path) if os.path.exists(path) else -1
        self._j(200, {"ok": True, "result": {"message_id": 7, "chat": {"id": -100, "title": "c"}, "size": size}})


class EndToEnd(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.api = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeBotApi)
        threading.Thread(target=self.api.serve_forever, daemon=True).start()
        os.environ["no_proxy"] = os.environ["NO_PROXY"] = "127.0.0.1,localhost"  # a CI or sandbox proxy must not take local calls
        os.environ.update({"ZFUP_QUIET": "1", "BOT_API": "http://127.0.0.1:%d" % self.api.server_port, "UPLOAD_DIR": self.tmp.name, "MIN_FREE_MB": "0", "MAX_SIZE_MB": "5"})
        relay.Handler.R = relay.Relay()
        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), relay.Handler)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d/zfup/v1" % self.srv.server_port

    def tearDown(self):
        self.srv.shutdown()
        self.api.shutdown()
        self.tmp.cleanup()

    def call(self, method, path, body=None, headers=None, token=TOKEN):
        h = {"X-Bot-Token": token}
        h.update(headers or {})
        data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
        if isinstance(body, dict):
            h["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode() or "{}")

    def test_resumable_upload_then_send_by_local_path(self):
        self.assertEqual(self.call("GET", "/ping")[1]["zfup"], 1)
        self.assertEqual(self.call("POST", "/uploads", {"name": "a.mp4", "size": 10, "key": "k"}, token="1:bad")[0], 401)
        data = bytes(range(256)) * 40  # 10240 bytes
        st, j = self.call("POST", "/uploads", {"name": "../ep 1.mp4", "size": len(data), "key": "file-1"})
        self.assertEqual((st, j["offset"]), (200, 0))
        uid = j["id"]
        self.assertEqual(self.call("PUT", "/uploads/" + uid, data[:4000], {"X-Offset": "0"})[1]["offset"], 4000)
        st, j = self.call("PUT", "/uploads/" + uid, data[:10], {"X-Offset": "0"})
        self.assertEqual((st, j["offset"]), (409, 4000), "a repeated chunk is refused with the real offset")
        # "the app restarted": the same key resumes the same upload
        st, j = self.call("POST", "/uploads", {"name": "../ep 1.mp4", "size": len(data), "key": "file-1"})
        self.assertEqual((j["id"], j["offset"]), (uid, 4000))
        self.assertEqual(self.call("POST", "/uploads/" + uid + "/send", {"method": "sendVideo", "params": {"chat_id": "@c"}})[0], 409, "not complete yet")
        self.assertEqual(self.call("PUT", "/uploads/" + uid, data[4000:], {"X-Offset": "4000"})[1]["offset"], len(data))
        self.assertEqual(self.call("PUT", "/uploads/" + uid, b"x", {"X-Offset": str(len(data))})[0], 400, "nothing past the end")
        self.assertEqual(self.call("POST", "/uploads/" + uid + "/send", {"method": "deleteMessage", "params": {}})[0], 400)
        st, j = self.call("POST", "/uploads/" + uid + "/send", {"method": "sendVideo", "params": {"chat_id": "@c", "caption": "hi", "video": "file:///etc/passwd"}})
        self.assertEqual(st, 200)
        self.assertEqual(j["result"]["size"], len(data), "the Bot API got the whole file by its local path")
        path, body = FakeBotApi.sent[-1]
        self.assertTrue(path.endswith("/sendVideo"))
        self.assertTrue(body["video"].startswith("file://" + os.path.realpath(self.tmp.name)))
        self.assertTrue(body["video"].endswith("/ep 1.mp4"))
        self.assertEqual(self.call("GET", "/uploads/" + uid)[0], 404, "deleted after a successful send")

    def test_too_big_and_bad_requests(self):
        self.assertEqual(self.call("POST", "/uploads", {"name": "a", "size": 6 * 1024 * 1024, "key": "k"})[0], 413)
        self.assertEqual(self.call("POST", "/uploads", {"name": "a", "size": 5, "key": "bad key with spaces"})[0], 400)
        self.assertEqual(self.call("PUT", "/uploads/../../x", b"x", {"X-Offset": "0"})[0], 404)


if __name__ == "__main__":
    unittest.main()
