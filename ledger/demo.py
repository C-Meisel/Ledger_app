"""Demo mode: Ledger with a made-up person's finances, for showing the app without showing yours.

    python demo.py            -> prints the address to open

The "Demo mode" button in the app starts this too. The demo is a second copy of the server with its own
temporary data folder, so it cannot read or write your data/ folder: not the database, not personal.json.
Every person, shop, amount, job and trip here is invented. Rows are generated relative to today, so the demo
always looks current. Each start is fresh, and the folder is deleted when the demo stops.
"""
import atexit
import calendar
import datetime as dt
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

YEARS_BACK = 3          # this year plus the three before it
ACCOUNTS = ("Brokerage", "Savings account")     # the names personal.py uses when there is no personal.json

# (item, subcategory, low, high, how many a month)
EVERYDAY = {
    "food": [("Green Basket Market", "Groceries", 28, 82, 5), ("Corner Grocer", "Groceries", 7, 26, 3),
             ("Noodle House", "Restaurants & takeout", 13, 24, 2.5), ("Taco Window", "Restaurants & takeout", 9, 17, 2.5),
             ("Olive & Thyme", "Restaurants & takeout", 26, 58, 1.2), ("Slice Shop", "Restaurants & takeout", 6, 15, 2),
             ("Bluebird Coffee", "Coffee & bakery", 4, 9, 6), ("Rise Bakery", "Coffee & bakery", 5, 14, 2)],
    "car": [("Gas station", "Gas", 27, 44, 2), ("Downtown garage", "Parking", 5, 18, 1.5), ("Bridge toll", "Tolls", 3, 8, 1)],
    "misc": [("Bus fare", "Transit", 2.75, 2.75, 7), ("Train to the city", "Transit", 8, 14, 1.5), ("Ride home", "Rideshare", 11, 27, 1.2),
             ("Hardware store", "Shopping & household", 8, 46, 1), ("Pharmacy", "Health & personal care", 6, 28, .8),
             ("Movie night", "Recreation & events", 12, 19, .8), ("Photo prints", "Other misc", 6, 21, .3), ("Plant shop", "Other misc", 9, 34, .3)],
    "beer": [("The Copper Mug", "Bars & breweries", 8, 24, 2.5), ("Hilltop Brewing", "Bars & breweries", 9, 28, 1.2),
             ("Cellar Wines", "Liquor & wine shops", 13, 31, .7)],
}
# (item, category, subcategory, day, amount the first year, rise per year)
MONTHLY = [("Electric bill", "living", "Utilities", 12, 62, 3), ("Home internet", "living", "Internet", 15, 55, 0),
           ("Phone plan", "living", "Phone", 18, 35, 0), ("Climbing gym", "misc", "Fitness & climbing", 3, 74, 3),
           ("Music streaming", "misc", "Subscriptions", 7, 10.99, .5), ("News subscription", "misc", "Subscriptions", 21, 8, 0),
           ("Food bank", "philanthropy", "Donations", 10, 30, 5)]
# (month, day, item, category, subcategory, amount); once every year, nudged a little
YEARLY = [(1, 20, "Car insurance", "car", "Insurance", 540), (7, 20, "Car insurance", "car", "Insurance", 555),
          (4, 9, "Car registration", "car", "Registration & inspection", 118), (3, 28, "Oil change", "car", "Maintenance", 72),
          (10, 6, "New tires", "car", "Maintenance", 410), (11, 28, "Winter coat", "big", "Clothing", 190),
          (5, 16, "Concert tickets", "big", "Events & experiences", 165), (8, 22, "Dentist", "big", "Health", 210),
          (12, 14, "Holiday gifts", "big", "Gifts", 280), (9, 12, "Standing desk", "big", "Gear & goods", 320),
          (6, 11, "Kayak repair", "big", "Other big", 95), (12, 5, "Animal shelter", "philanthropy", "Donations", 100)]
# (years ago, month, day, days, place, flights, lodging per night); {place} {year} is the trip's name
TRIPS = [(3, 7, 14, 4, "Lisbon", 640, 105), (2, 2, 9, 3, "Santa Fe", 280, 120), (2, 9, 5, 5, "Montreal", 310, 95),
         (1, 5, 22, 4, "Savannah", 240, 130), (1, 10, 10, 7, "Kyoto", 890, 90), (0, 3, 13, 3, "Chicago", 190, 140),
         (0, 8, 7, 6, "Reykjavik", 520, 150)]


def _jobs(y0):
    """Budget eras: one row per made-up job and home."""
    keys = ("start", "job", "home", "take_home", "checks", "house_saving", "rent")
    rows = [(f"{y0}-01-01", "Museum assistant", "Maple Street", 1650.0, 2, 600, 1100),
            (f"{y0 + 1}-06-01", "Exhibit designer", "Maple Street", 1850.0, 2, 800, 1150),
            (f"{y0 + 2}-09-01", "Senior exhibit designer", "Harbor Lofts", 2050.0, 2, 900, 1400)]
    return [dict(zip(keys, r)) for r in rows]


def make_rows(today):
    """[(date, item, amount, category, subcategory, tags)] from January three years ago to today."""
    rng = random.Random(1234)
    y0 = today.year - YEARS_BACK
    jobs = _jobs(y0)
    out = []

    def add(d, item, amount, cat, sub, tags=""):
        if d <= today:
            out.append((d.isoformat(), item, round(amount, 2), cat, sub, tags))

    def job_on(d):
        return [j for j in jobs if j["start"] <= d.isoformat()][-1]

    away = {}       # date -> trip tag, so everyday spending pauses while traveling
    for ago, mo, day, n, place, fare, night in TRIPS:
        y = today.year - ago
        first, tag = dt.date(y, mo, day), f"trip:{place} {y}"
        if first + dt.timedelta(days=n) > today:
            continue
        add(first - dt.timedelta(days=38), f"Flight to {place}", fare, "big", "Flights", tag)
        add(first, f"Hotel in {place}", night * (n - 1), "big", "Lodging", tag)
        for i in range(n):
            d = first + dt.timedelta(days=i)
            away[d] = tag
            add(d, "Cafe breakfast", rng.uniform(7, 15), "food", "Coffee & bakery", tag)
            add(d, "Dinner out", rng.uniform(22, 55), "food", "Restaurants & takeout", tag)
            if rng.random() < .5:
                add(d, "Hotel bar", rng.uniform(9, 26), "beer", "Bars & breweries", tag)
            if rng.random() < .6:
                add(d, "City transit pass", rng.uniform(4, 12), "misc", "Transit", tag)
        add(first + dt.timedelta(days=1), "Walking tour", rng.uniform(25, 60), "misc", "Recreation & events", tag)

    for y in range(y0, today.year + 1):
        k = y - y0
        for mo in range(1, 13):
            days = calendar.monthrange(y, mo)[1]
            job = job_on(dt.date(y, mo, 1))
            add(dt.date(y, mo, 1), "Rent", job["rent"], "living", "Rent")
            for item, cat, sub, day, amt, rise in MONTHLY:
                wobble = rng.uniform(-14, 18) if sub == "Utilities" else 0
                add(dt.date(y, mo, day), item, amt + rise * k + wobble, cat, sub)
            # savings meet the goal, except that July is skipped and the current month is only half done
            for acct in ACCOUNTS:
                if mo != 7 and not (acct == ACCOUNTS[1] and (y, mo) == (today.year, today.month)):
                    add(dt.date(y, mo, 1), acct, job["house_saving"] / 2, "invest", acct)
            for cat, items in EVERYDAY.items():
                for item, sub, lo, hi, per_month in items:
                    n = int(per_month) + (rng.random() < per_month % 1)
                    for _ in range(n):
                        d = dt.date(y, mo, rng.randint(1, days))
                        if cat == "beer" and d.weekday() < 3:       # bars lean toward the weekend
                            d = min(d + dt.timedelta(days=4 - d.weekday()), dt.date(y, mo, days))
                        amount = rng.uniform(lo, hi) * (1 + .04 * k)
                        if d not in away:
                            add(d, item, amount, cat, sub, "groceries" if sub == "Groceries" else "")
        for mo, day, item, cat, sub, amt in YEARLY:
            add(dt.date(y, mo, day), item, amt * rng.uniform(.9, 1.12), cat, sub)
        if y == today.year - 2:
            add(dt.date(y, 8, 24), "Used hatchback", 9800, "car", "Car purchase")
        add(dt.date(y, 4, 18), "Tax refund", rng.uniform(380, 720), "income", "Tax refunds")
        add(dt.date(y, 11, 3), "Birthday gift", 100, "income", "Gifts")
    # a paycheck every other Friday
    d = dt.date(y0, 1, 1)
    d += dt.timedelta(days=(4 - d.weekday()) % 7)
    while d <= today:
        job = job_on(d)
        add(d, f"{job['job']} paycheck", job["take_home"], "income", "Salary & wages")
        d += dt.timedelta(days=14)
    out.sort(key=lambda r: r[0])
    return out


def fill(conn, today, default_settings):
    y0 = today.year - YEARS_BACK
    jobs = _jobs(y0)
    now = jobs[-1]
    monthly = now["take_home"] * now["checks"] - now["house_saving"]
    # Every setting is written, so none of the app's own defaults can show through.
    settings = {
        "monthly_budget": monthly,
        "weekly_budget": round((monthly - now["rent"]) * 12 / 52, 2),
        "weekly_excludes": ["living"],
        "week_start": "monday",
        "category_budgets": {},
        "trip_days": {f"{place} {today.year - ago}": n for ago, _, _, n, place, _, _ in TRIPS},
        "take_home": {str(y): [j for j in jobs if j["start"] <= f"{y}-12-31"][-1]["take_home"] for y in range(y0, today.year + 1)},
        "paychecks_per_year": 26,
        "budget_eras": jobs,
    }
    missing = set(default_settings) - set(settings)
    if missing:
        raise RuntimeError(f"demo.py has no made-up value for: {', '.join(sorted(missing))}")
    notes = [("Emergency fund goal", 9000, "Three months of rent and groceries."),
             ("Owed by Robin", 48.5, "Half of the concert snacks and parking."),
             ("Car insurance renews", None, "January and July. Compare prices first."),
             ("Trip ideas", None, "Oaxaca in spring, or a train trip along the coast.")]
    todos = [("Compare car insurance prices", 0), ("Set a food budget for next month", 0), ("Book the dentist", 0), ("Cancel the unused subscription", 1)]
    with conn:
        conn.executemany("INSERT INTO transactions(date, period, description, amount, category, subcategory, tags) VALUES (?, ?, ?, ?, ?, ?, ?)",
                         [(d, d[:7], item, amt, cat, sub, tags) for d, item, amt, cat, sub, tags in make_rows(today)])
        conn.executemany("INSERT INTO settings(key, value) VALUES (?, ?)", [(k, json.dumps(v)) for k, v in settings.items()])
        conn.execute("INSERT INTO bt_rollover(year, amount) VALUES (?, 1500)", (y0,))
        conn.executemany("INSERT INTO notes(title, amount, body, sort) VALUES (?, ?, ?, ?)", [(*n, i) for i, n in enumerate(notes, 1)])
        conn.executemany("INSERT INTO todos(text, done, done_at) VALUES (?, ?, CASE WHEN ? THEN datetime('now', 'localtime') END)",
                         [(t, done, done) for t, done in todos])


# ------------------------------------------------------------------ the demo server (its own process)
def serve():
    """Build the made-up ledger in a temporary folder and serve it until stopped. When the app started this
    (LEDGER_DEMO_HOME is set), it also stops as soon as the app is gone, however the app ended."""
    from werkzeug.serving import make_server
    home = os.environ.get("LEDGER_DEMO_HOME", "")
    folder = Path(tempfile.mkdtemp(prefix="ledger-demo-"))
    try:
        os.environ["LEDGER_DATA"] = str(folder)      # before db, personal and server are imported: they read it once
        import db
        conn = db.connect()
        db.init(conn)
        fill(conn, dt.date.today(), db.DEFAULT_SETTINGS)
        conn.close()
        import server
        server.app.config["DEMO"] = {"home": home}
        httpd = make_server("127.0.0.1", 0, server.app, threaded=True)
        print(f"http://127.0.0.1:{httpd.server_port}/", flush=True)
        if home:
            def stop_with_app():
                sys.stdin.read()          # returns when the app closes its end, or dies
                httpd.shutdown()
            threading.Thread(target=stop_with_app, daemon=True).start()
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        shutil.rmtree(folder, ignore_errors=True)


# ------------------------------------------------------------------ called by the real app
_lock = threading.Lock()
_child = None


def stop():
    global _child
    if _child:
        _child.stdin.close()
        try:
            _child.wait(5)
        except subprocess.TimeoutExpired:
            _child.kill()
        _child.stdout.close()
        _child = None


def start(home):
    """Start a fresh demo and return its address. `home` is where its Exit button leads."""
    global _child
    with _lock:
        stop()
        env = {k: v for k, v in os.environ.items() if not k.startswith("LEDGER_")}
        _child = subprocess.Popen([sys.executable, os.path.abspath(__file__)], env={**env, "LEDGER_DEMO_HOME": home},
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        for line in _child.stdout:
            if line.startswith("http://127.0.0.1:"):
                return line.strip()
        stop()
        raise RuntimeError("the demo did not start; see the lines above in the log")


atexit.register(stop)

if __name__ == "__main__":
    serve()
