"""Which requests the server answers, and which years it lists. Runs on an empty temporary ledger.

    python test_server.py
"""
import datetime as dt
import os
import shutil
import tempfile
import unittest
from unittest import mock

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


def tearDownModule():
    shutil.rmtree(FOLDER, ignore_errors=True)


class NewYear(unittest.TestCase):
    """The only entry is from January 2026. Later years get their tabs without one."""
    def years(self, today):
        class Day(dt.date):
            @classmethod
            def today(cls):
                return cls.fromisoformat(today)
        web = server.app.test_client()
        with mock.patch.object(server.dt, "date", Day):
            get = lambda path: web.get(path, base_url=HOME).get_json()["years"]
            return get("/api/meta"), [y["year"] for y in get("/api/investments")], get("/api/bigthings")

    def test_tabs_follow_the_calendar(self):
        for today, want in (("2026-12-31", [2026]), ("2027-01-01", [2026, 2027]), ("2029-01-01", [2026, 2027, 2028, 2029]),
                            ("2025-06-01", [2025, 2026])):
            meta, invest, fund = self.years(today)
            self.assertEqual(meta, want, today)
            self.assertEqual(invest, want, today)
            self.assertEqual([y["year"] for y in fund], want, today)

    def test_the_fund_carries_into_an_empty_year(self):
        old, new = self.years("2027-01-01")[2]
        self.assertEqual((new["rollover"], new["ytd"], new["balance"]), (old["balance"], 0, old["balance"]))

    def test_only_months_with_entries_count_as_data(self):
        for year, want in ((2026, [1]), (2027, [])):
            months = server.app.test_client().get(f"/api/year/{year}", base_url=HOME).get_json()["months"]
            self.assertEqual([m["month"] for m in months if m["has_data"]], want, year)


class OnlyThisApp(unittest.TestCase):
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
