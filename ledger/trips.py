"""Seed trip tags from the trip side-calculations in the ledgers.

Each entry names a trip and the cell holding its total. The formula behind that
cell is followed (across sheets of the same workbook) down to the ledger rows it
sums; those rows get the tag  trip:<Name>.  Hard-coded numbers inside formulas
(e.g. +12.34) are not ledger rows and are not counted.
"""
import re

import openpyxl
from openpyxl.utils import column_index_from_string

import personal

# (year, sheet, total cell, trip name)
# Listed in data/personal.json under "trips".
TRIP_ROOTS = [(t["year"], t["sheet"], t["total_cell"], t["name"]) for t in personal.get("trips", [])]

# Days per trip, {name: days}, from data/personal.json (others are estimated from the dates of
# on-trip food/drink rows and can be edited in the Trips tab).
TRIP_DAYS = personal.get("trip_days", {})

AMOUNT_COLS = {4, 8, 12, 16, 20, 28, 32}  # expense amount columns (income X=24 excluded)
REF = re.compile(r"(?<![A-Za-z0-9])(?:(?:'([^']+)'|([A-Za-z][A-Za-z0-9]*))(!))?\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?")


def _refs(formula, here):
    out = []
    body = formula[1:]
    for m in REF.finditer(body):
        q, bare, bang, c1, r1, c2, r2 = m.groups()
        sheet = (q or bare) if bang else here
        a, ra = column_index_from_string(c1), int(r1)
        b, rb = (column_index_from_string(c2), int(r2)) if c2 else (a, ra)
        for c in range(min(a, b), max(a, b) + 1):
            for r in range(min(ra, rb), max(ra, rb) + 1):
                out.append((sheet, c, r))
    return out


def resolve(wb, sheet, cell):
    """Return the set of (sheet, col, row) ledger amount cells behind a formula cell."""
    ws = wb[sheet]
    c = ws[cell]
    seen, leaves = set(), set()
    stack = [(sheet, c.column, c.row)]
    while stack:
        key = stack.pop()
        if key in seen:
            continue
        seen.add(key)
        s, col, row = key
        if s not in wb.sheetnames:
            continue
        v = wb[s].cell(row, col).value
        if col in AMOUNT_COLS and row >= 5:
            leaves.add(key)
            continue
        if isinstance(v, str) and v.startswith("="):
            stack.extend(_refs(v, s))
    return leaves


def trip_tags(path, year):
    """Map source id 'xlsx:YEAR:Sheet!D12' -> trip name, for one workbook."""
    from openpyxl.utils import get_column_letter
    wb = openpyxl.load_workbook(path)
    tags = {}
    for y, sheet, cell, name in TRIP_ROOTS:
        if y != year or sheet not in wb.sheetnames:
            continue
        for s, col, row in resolve(wb, sheet, cell):
            tags.setdefault(f"xlsx:{year}:{s}!{get_column_letter(col)}{row}", name)
    return tags
