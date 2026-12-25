"""Your own figures and names, kept out of the code.

They live in data/personal.json, which is never committed (see .gitignore). Every key is optional: without
the file the app runs on the neutral defaults. See personal.example.json for the layout.
"""
import json
import os
from pathlib import Path

DATA_DIR = Path(os.environ.get("LEDGER_DATA", Path(__file__).parent / "data"))
PATH = DATA_DIR / "personal.json"


def _load():
    try:
        return json.loads(PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


DATA = _load()


def get(key, default=None):
    return DATA.get(key, default)


# The two accounts in the Savings tile, in tile order. The *_cell keys say where the month sheets keep them.
SAVINGS_ACCOUNTS = get("savings_accounts", [{"name": "Brokerage"}, {"name": "Savings account"}])
SAVINGS_NAMES = tuple(a["name"] for a in SAVINGS_ACCOUNTS)
