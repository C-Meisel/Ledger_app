"""What a dictation should turn into. Every shop and amount here is made up.

    python test_dictation.py
"""
import datetime as dt
import os
import tempfile
import unittest

os.environ["LEDGER_DATA"] = tempfile.mkdtemp(prefix="ledger-test-")      # never the real ledger

import db  # noqa: E402
import dictation  # noqa: E402

TODAY = dt.date(2026, 12, 25)       # a Friday
HISTORY = [("Trader Joes", "food", "Groceries", 31.0, "2026-11-02"), ("MTA", "misc", "Transit", 2.9, "2026-11-03"),
           ("Copper Mug", "beer", "Bars & breweries", 18.0, "2026-12-18"), ("Rent", "living", "Rent", 1000.0, "2026-11-01")]


class Dictation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.conn = db.connect()
        db.init(cls.conn)
        with cls.conn:
            cls.conn.executemany("INSERT INTO transactions(description, category, subcategory, amount, date, period) VALUES (?, ?, ?, ?, ?, ?)",
                                 [(*h, h[4][:7]) for h in HISTORY])

    def hear(self, text):
        return dictation.drafts(text, self.conn, TODAY)

    def check(self, text, *expected):
        """expected: (item, amount, 'MM-DD') in the order said."""
        got = [(d["description"], d["amount"], d["date"][5:]) for d in self.hear(text)["drafts"]]
        self.assertEqual(got, list(expected), text)

    def test_a_list_under_dates(self):
        self.check("December 20th, Trader Joe's 45.20, MTA $3. December 21st, Noodle House, 14.50.",
                   ("Trader Joes", 45.2, "12-20"), ("MTA", 3, "12-20"), ("Noodle House", 14.5, "12-21"))

    def test_a_date_after_an_item_is_for_that_item(self):
        self.check("Trader Joe's 45.20 yesterday, MTA 3 dollars, Noodle House 14.50 on December 19th",
                   ("Trader Joes", 45.2, "12-24"), ("MTA", 3, "12-25"), ("Noodle House", 14.5, "12-19"))
        self.check("Trader Joe's, 45.20, December 20th, Noodle House, 12.50, December 19th",
                   ("Trader Joes", 45.2, "12-20"), ("Noodle House", 12.5, "12-19"))

        self.check("Two days ago, MTA 3. Copper Mug, 22, today. Noodle House 9", ("MTA", 3, "12-23"), ("Copper Mug", 22, "12-25"), ("Noodle House", 9, "12-23"))

    def test_other_dates(self):
        self.check("On Monday, MTA 3. Two days ago, MTA 4. The 18th, MTA 5. 12/30 MTA 6",
                   ("MTA", 3, "12-21"), ("MTA", 4, "12-23"), ("MTA", 5, "12-18"), ("MTA", 6, "12-30"))
        self.assertEqual(self.hear("12/30 MTA 6")["drafts"][0]["date"], "2025-12-30")       # never in the future
        self.check("December twenty first, MTA 3", ("MTA", 3, "12-21"))

    def test_spoken_amounts(self):
        for said, amount in {"forty five twenty": 45.2, "forty-five dollars and twenty cents": 45.2, "twelve oh five": 12.05, "fourteen fifty": 14.5,
                             "a hundred and twenty dollars": 120, "one twenty three forty five": 123.45, "$1,200": 1200, "45 bucks": 45,
                             "twelve hundred dollars": 1200, "45": 45, "ninety nine cents": .99, "2 thousand 3 hundred": None}.items():
            if amount:
                self.check(f"Noodle House {said}", ("Noodle House", amount, "12-25"))

    def test_numbers_in_names_stay_in_names(self):
        self.check("Five Guys 14.50, 7-Eleven 8.25, Seven Eleven four fifty, 2 coffees 9.75, Pier 1 32.50",
                   ("Five Guys", 14.5, "12-25"), ("7-Eleven", 8.25, "12-25"), ("7-Eleven", 4.5, "12-25"), ("2 coffees", 9.75, "12-25"), ("Pier 1", 32.5, "12-25"))

    def test_the_way_people_talk(self):
        self.check("Okay, so, uh, looking at my Amex. Um, I spent 45.20 at Trader Joe's and then $12 for lunch at Noodle House, and, uh, MTA was three dollars.",
                   ("Trader Joes", 45.2, "12-25"), ("Lunch at Noodle House", 12, "12-25"), ("MTA", 3, "12-25"))

    def test_no_punctuation(self):
        self.check("Trader Joe's 45.20 Noodle House 12.50 MTA 3", ("Trader Joes", 45.2, "12-25"), ("Noodle House", 12.5, "12-25"), ("MTA", 3, "12-25"))

        self.check("Friday December 18th Slice Shop 9.50 Noodle House 18 Monday December 21st MTA 3",
                   ("Slice Shop", 9.5, "12-18"), ("Noodle House", 18, "12-18"), ("MTA", 3, "12-21"))
        self.check("On the 20th I got gas for $38 and groceries for 54.12 at Trader Joe's and then on the 21st I spent 12 bucks at Noodle House",
                   ("Gas", 38, "12-20"), ("Trader Joes", 54.12, "12-20"), ("Noodle House", 12, "12-21"))
        self.check("Spent $9 on tacos and $4 on coffee", ("Tacos", 9, "12-25"), ("Coffee", 4, "12-25"))

    def test_dots_and_commas_that_do_not_end_a_phrase(self):
        self.check("Paycheck 2,050 on December 18. Dr. Smith copay $30.", ("Paycheck", 2050, "12-18"), ("Dr Smith copay", 30, "12-25"))

    def test_an_item_that_is_also_a_category(self):
        self.check("The 24th, MTA 3, and Copper Mug, 22 dollars. Rent, 1400 on December 1st",
                   ("MTA", 3, "12-24"), ("Copper Mug", 22, "12-24"), ("Rent", 1400, "12-01"))

    def test_a_transcript_file(self):
        self.check("# Expenses\n\nSource: Wispr Flow\n\n---\n\n[06:48] Speaker 1: December 20th, Trader Joe's 45.20,\n\n[07:02] Speaker 1: Noodle House 12.50.\n",
                   ("Trader Joes", 45.2, "12-20"), ("Noodle House", 12.5, "12-20"))
        self.check("- Trader Joes 45.20\n- Noodle House 12\n", ("Trader Joes", 45.2, "12-25"), ("Noodle House", 12, "12-25"))

    def test_categories(self):
        d = self.hear("Trader Joe's 45.20, Target, 30, groceries, Target 20 for clothing, rent, 1200, refund from Target 15")["drafts"]
        self.assertEqual([(x["description"], x["category"], x["subcategory"]) for x in d][:4],
                         [("Trader Joes", "food", "Groceries"), ("Target", "food", "Groceries"), ("Target", "misc", "Clothing"), ("Rent", "living", "Rent")])
        self.assertEqual(d[4]["category"], "income")

    def test_corrections(self):
        self.check("Noodle House 30, sorry, 32", ("Noodle House", 32, "12-25"))
        d = self.hear("Noodle House 30. Scratch that. MTA 3")["drafts"]
        self.assertEqual([x["flag"] for x in d], [True, False])

    def test_already_in_the_ledger(self):
        d = self.hear("December 19th, Copper Mug 18, Copper Mug 22")["drafts"]
        self.assertEqual([x["flag"] for x in d], [True, False])

    def test_nothing_disappears_unseen(self):
        r = self.hear("My Chase card. Something at the hardware store. Noodle House 12.50. The dentist, I forget how much.")
        self.assertEqual(len(r["drafts"]), 1)
        self.assertIn("hardware store", " ".join(r["unused"]))
        self.assertIn("dentist", " ".join(r["unused"]))
        self.assertEqual(self.hear("")["drafts"], [])

    def test_nothing_is_saved(self):
        n = lambda: self.conn.execute("SELECT COUNT(*) FROM transactions").fetchone()[0]
        before = n()
        self.hear("Trader Joe's 45.20")
        self.assertEqual(n(), before)


if __name__ == "__main__":
    unittest.main()
