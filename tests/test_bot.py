"""python3 -m unittest discover -s tests   — the uploader bot's link codes (no network, no token needed)"""
import os
import sys
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server", "uploader-bot"))
import bot  # noqa: E402

S = "unit-test-secret-0123456789"


class LinkCode(unittest.TestCase):
    def test_v1_round_trip(self):
        c = bot.make_code(S, -1001234567890, [10, 11])
        self.assertEqual(bot.parse_code(S, c), (-1001234567890, [10, 11], 0))

    def test_v2_expiry(self):
        future = int(time.time()) + 3600
        c = bot.make_code(S, -100555, [3], future)
        self.assertEqual(bot.parse_code(S, c)[2], future)
        past = int(time.time()) - 5
        old = bot.make_code(S, -100555, [3], past)
        self.assertIsNone(bot.parse_code(S, old))
        self.assertIsNotNone(bot.parse_code(S, old, now=0), "now=0 tells an expired link from a forged one")

    def test_forged_and_wrong_secret(self):
        c = bot.make_code(S, -100555, [3])
        self.assertIsNone(bot.parse_code("another-secret-000000000", c))
        flipped = ("A" if c[0] != "A" else "B") + c[1:]
        self.assertIsNone(bot.parse_code(S, flipped))
        self.assertIsNone(bot.parse_code(S, ""))
        self.assertIsNone(bot.parse_code(S, "x" * 65))

    def test_length_limit(self):
        with self.assertRaises(ValueError):
            bot.make_code(S, -100555, list(range(1, 8)), int(time.time()) + 60)

    def test_code_from_text(self):
        c = bot.make_code(S, -100555, [3])
        self.assertEqual(bot.code_from_text("https://t.me/MyBot?start=" + c), c)
        self.assertEqual(bot.code_from_text("  " + c + "  "), c)
        self.assertEqual(bot.code_sig(c), c[-16:])


class StoreRevoke(unittest.TestCase):
    def test_revoke_persists(self):
        import tempfile
        d = tempfile.mkdtemp()
        p = os.path.join(d, "state.json")
        st = bot.Store(p)
        st.set_revoked("abc", True)
        self.assertTrue(bot.Store(p).is_revoked("abc"))
        st.set_revoked("abc", False)
        self.assertFalse(bot.Store(p).is_revoked("abc"))


class StoreOffset(unittest.TestCase):
    def test_offset_survives_a_restart(self):
        import tempfile
        p = os.path.join(tempfile.mkdtemp(), "state.json")
        st = bot.Store(p)
        self.assertEqual(st.get_offset(), 0)
        st.set_offset(1234)
        self.assertEqual(bot.Store(p).get_offset(), 1234, "written at once, read back after a restart")
        st.set_revoked("x", True)
        self.assertEqual(bot.Store(p).get_offset(), 1234, "other saves keep it")

    def test_bad_offset_reads_as_zero(self):
        import tempfile
        p = os.path.join(tempfile.mkdtemp(), "state.json")
        with open(p, "w") as f:
            f.write('{"offset": "junk"}')
        self.assertEqual(bot.Store(p).get_offset(), 0)


if __name__ == "__main__":
    unittest.main()
