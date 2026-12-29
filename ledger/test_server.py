"""Which requests the server answers. Runs on an empty temporary ledger.

    python test_server.py
"""
import os
import shutil
import tempfile
import unittest

FOLDER = tempfile.mkdtemp(prefix="ledger-test-")
os.environ["LEDGER_DATA"] = FOLDER      # never the real ledger

import db  # noqa: E402

_conn = db.connect()
db.init(_conn)
with _conn:     # one made-up savings row, so that server.py does not look for spreadsheets to import
    _conn.execute("INSERT INTO transactions(date, period, amount, category) VALUES ('2026-01-01', '2026-01', 1, 'invest')")
_conn.close()

import server  # noqa: E402

HOME = "http://127.0.0.1:5057"


class OnlyThisApp(unittest.TestCase):
    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(FOLDER, ignore_errors=True)

    def setUp(self):
        self.web = server.app.test_client()

    def add(self, base=HOME, **headers):
        return self.web.post("/api/todos", base_url=base, headers=headers, data='{"text": "x"}', content_type="text/plain").status_code

    def test_the_app_itself_works(self):
        for base in (HOME, "http://localhost:5057"):
            self.assertEqual(self.web.get("/api/meta", base_url=base).status_code, 200)
            self.assertEqual(self.add(base, Origin=base), 200)
        self.assertEqual(self.add(), 200)       # no Origin: not sent by a website

    def test_another_site_cannot_write(self):
        for origin in ("https://evil.example", "null", "http://127.0.0.1:9999", HOME + ".evil.example"):
            self.assertEqual(self.add(Origin=origin), 403, origin)

    def test_another_address_cannot_read(self):
        for base in ("http://evil.example:5057", "http://127.0.0.1.evil.example:5057"):
            self.assertEqual(self.web.get("/api/transactions", base_url=base).status_code, 403, base)


if __name__ == "__main__":
    unittest.main()
