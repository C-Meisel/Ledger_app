import json
import sqlite3

import personal

DATA_DIR = personal.DATA_DIR
DB_PATH = DATA_DIR / "ledger.db"

# Mirrors the spreadsheet columns. in_expenses follows the sheets' "Expences" cell (C2),
# which sums Food, Living, Car, Misc, Beer+, Big Expenses but not Philanthropy.
CATEGORIES = {
    "food":         {"label": "Food",         "in_expenses": True,  "color": "#E69F00", "words": ["food", "restaurant", "grocery", "groceries", "groc", "lunch", "dinner", "breakfast", "coffee"]},
    "living":       {"label": "Living",       "in_expenses": True,  "color": "#0072B2", "words": ["living", "rent", "utilities", "utility", "phone", "internet"]},
    "car":          {"label": "Car",          "in_expenses": True,  "color": "#56B4E9", "words": ["car", "gas", "fuel", "parking", "toll"]},
    "misc":         {"label": "Misc",         "in_expenses": True,  "color": "#009E73", "words": ["misc", "transit", "subway", "uber"]},
    "beer":         {"label": "Beer+",        "in_expenses": True,  "color": "#CC79A7", "words": ["beer", "beer+", "bar", "drinks", "wine", "booze"]},
    "big":          {"label": "Big Expenses", "in_expenses": True,  "color": "#D55E00", "words": ["big", "trip", "flight", "travel"]},
    "philanthropy": {"label": "Philanthropy", "in_expenses": False, "color": "#7B5EA7", "words": ["philanthropy", "donation", "donate", "charity"]},
    "invest":       {"label": "Investments",  "in_expenses": False, "color": "#5D6D7E", "words": ["invest", "investment", "investments", "savings", *personal.get("savings_words", [])]},
    "income":       {"label": "Income",       "in_expenses": False, "color": "#333333", "words": ["income", "paycheck", "salary", "pay", "reimbursement", "refund"]},
}

DEFAULT_SETTINGS = {
    # Used before the first budget row in Settings.
    "monthly_budget": personal.get("monthly_budget", 3000),
    "week_start": "monday",
    "category_budgets": {},
    "trip_days": {},  # e.g. {"food": 600}; empty -> trailing 12-month average shown as reference
    # Take-home pay per paycheck, by year (Total!A9 on the sheets), for "spend ratio after tax"
    # = expenses / (take-home x paychecks per year).
    "take_home": personal.get("take_home", {}),
    "paychecks_per_year": 26,
    # Budget eras (2026-12-21): one row per job x apartment, each in force from `start` until the next.
    # Monthly budget = take_home x checks - house_saving (the Total sheets' "budget goal" = 2 x take home
    # - house saving goal); checks = 2 for biweekly pay, 1 for a monthly stipend. Weekly budget =
    # (monthly - rent) x 12 / 52 (the 2026 sheet's "After rent"). An era with no take_home keeps the
    # previous era's monthly budget. Seeded by server.py from the paycheck and rent rows; edit in Settings.
    "budget_eras": [],
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS transactions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    date        TEXT NOT NULL,             -- YYYY-MM-DD
    period      TEXT NOT NULL,             -- YYYY-MM ledger month it counts toward
    description TEXT NOT NULL DEFAULT '',
    amount      REAL NOT NULL,             -- positive = money out (or in, for income)
    category    TEXT NOT NULL,             -- one of the 8 ledger categories
    subcategory TEXT NOT NULL DEFAULT 'Uncategorized',
    tags        TEXT NOT NULL DEFAULT '',  -- comma separated, e.g. groceries,trip:Lisbon 2027,taxes
    source      TEXT NOT NULL DEFAULT 'app',  -- 'app' or xlsx:YEAR:Sheet!Cell it came from
    edited      INTEGER NOT NULL DEFAULT 0,   -- 1 = changed in the app; re-import keeps your version
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    year        INTEGER GENERATED ALWAYS AS (CAST(substr(period, 1, 4) AS INTEGER)) VIRTUAL,
    month       INTEGER GENERATED ALWAYS AS (CAST(substr(period, 6, 2) AS INTEGER)) VIRTUAL,
    day         INTEGER GENERATED ALWAYS AS (CAST(substr(date, 9, 2) AS INTEGER)) VIRTUAL
);
-- friendly view: one row per purchase / money movement
CREATE VIEW IF NOT EXISTS ledger AS
    SELECT id, date, year, month, day, description AS item, amount AS price,
           category, subcategory, tags, source
    FROM transactions;
CREATE INDEX IF NOT EXISTS ix_tx_period ON transactions(period);
CREATE INDEX IF NOT EXISTS ix_tx_date ON transactions(date);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Big Things (BT) fund, as on the sheets: each month BT = income - expenses - philanthropy - investments.
-- Investments are rows in the 'invest' category (one per savings account and month).
-- Fund balance carried into a year (Total!S2, "BT <prev year> Rollover"). Years without one
-- carry over the previous year's end balance.
CREATE TABLE IF NOT EXISTS bt_rollover (
    year   INTEGER PRIMARY KEY,
    amount REAL NOT NULL,
    source TEXT NOT NULL DEFAULT 'app'
);
-- Free notes (Notes tab).
CREATE TABLE IF NOT EXISTS notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL DEFAULT '',
    amount     REAL,                        -- optional
    body       TEXT NOT NULL DEFAULT '',
    sort       INTEGER NOT NULL DEFAULT 0,
    source     TEXT NOT NULL DEFAULT 'app', -- 'app' or where it was copied from
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- To-do list (To-do tab): things to do or tweak. Done items stay, ticked, until deleted.
CREATE TABLE IF NOT EXISTS todos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    text       TEXT NOT NULL DEFAULT '',
    done       INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    done_at    TEXT
);
"""


def connect():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init(conn):
    conn.executescript(SCHEMA)


def get_settings(conn):
    s = dict(DEFAULT_SETTINGS)
    for row in conn.execute("SELECT key, value FROM settings"):
        s[row["key"]] = json.loads(row["value"])
    return s


def set_settings(conn, updates):
    with conn:
        for k, v in updates.items():
            if k in DEFAULT_SETTINGS:
                conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)", (k, json.dumps(v)))
