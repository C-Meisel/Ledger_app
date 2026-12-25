"""Import the yearly Ledger_YYYY.xlsx workbooks into the local SQLite database.

Every monthly sheet uses the same layout: a category block of three columns
(date, description, amount) whose header label sits in row 4 with the
category total (=SUM(...)) in the cell to its right. Rows below are entries.

Usage:  python importer.py /path/to/Ledgers [--years 2019 2020 ...]
Re-running replaces everything that came from the spreadsheets but keeps
entries typed into the app (source = 'app').
"""
import argparse
import datetime as dt
import re
import sys
from pathlib import Path

import openpyxl
from openpyxl.utils import column_index_from_string, get_column_letter

import db
import personal
import rules
import trips

# column of the header label (1-based) -> (category key, word the row-4 label must contain)
BLOCKS = {
    2: ("food", "food"),
    6: ("living", "living"),
    10: ("car", "car"),
    14: ("misc", "misc"),
    18: ("beer", "beer"),
    22: ("income", "cash"),
    26: ("big", "big"),
    30: ("philanthropy", "philan"),
}
MONTHS = {m: i for i, m in enumerate(
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}
SKIP_SHEETS = {"total", "all", "invest", "monthly totals", "big expences", "trip totals"}
REF = re.compile(r"(?<![A-Z!'])\$?([A-Z]{1,2})\$?(\d+)(?::\$?([A-Z]{1,2})\$?(\d+))?")


def sheet_month(name):
    key = name.strip().lower()[:3]
    return MONTHS.get(key)


def expand_refs(formula):
    """Return {(col, row)} referenced by a same-sheet formula like =SUM(D5:D9,D12)+D14."""
    if "!" in formula:
        return set()
    cells = set()
    for c1, r1, c2, r2 in REF.findall(formula):
        a, ra = column_index_from_string(c1), int(r1)
        if c2:
            b, rb = column_index_from_string(c2), int(r2)
            for c in range(min(a, b), max(a, b) + 1):
                for r in range(min(ra, rb), max(ra, rb) + 1):
                    cells.add((c, r))
        else:
            cells.add((a, ra))
    return cells


def to_float(v):
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = v.strip().replace("$", "").replace(",", "")
        try:
            return float(s)
        except ValueError:
            return None
    return None


def parse_workbook(path, year):
    wf = openpyxl.load_workbook(path)                  # formulas
    wv = openpyxl.load_workbook(path, data_only=True)  # cached values
    rows, checks = [], []
    trip_of = trips.trip_tags(path, year)
    for ws in wv.worksheets:
        if ws.title.strip().lower() in SKIP_SHEETS:
            continue
        month = sheet_month(ws.title)
        if not month:
            print(f"  skip sheet {ws.title!r} (not a month)", file=sys.stderr)
            continue
        fs = wf[ws.title]
        period = f"{year}-{month:02d}"

        # grocery subtotal rows (e.g. 'Groc total' =SUM(D5:D9,D12)) -> tag those cells
        grocery_cells = set()
        for r in range(5, ws.max_row + 1):
            label = fs.cell(r, 2).value
            f = fs.cell(r, 3).value
            if isinstance(label, str) and "groc" in label.lower() and isinstance(f, str) and f.startswith("="):
                grocery_cells |= expand_refs(f)

        for col, (cat, word) in BLOCKS.items():
            header = ws.cell(4, col).value
            if not isinstance(header, str) or word not in header.lower():
                if isinstance(header, str):
                    print(f"  {ws.title}: column {get_column_letter(col)} is {header!r}, not {cat}; skipped", file=sys.stderr)
                continue
            for r in range(5, ws.max_row + 1):
                amt = to_float(ws.cell(r, col + 2).value)
                if amt is None:
                    continue
                d = ws.cell(r, col).value
                desc = ws.cell(r, col + 1).value
                desc = "" if desc is None else str(desc).strip()
                if isinstance(d, dt.datetime):
                    date = d.date().isoformat()
                    date_flag = False
                elif isinstance(d, dt.date):
                    date = d.isoformat()
                    date_flag = False
                else:
                    date = f"{period}-01"
                    date_flag = True
                    if d not in (None, ""):
                        desc = f"{d} {desc}".strip()
                tags = []
                if not date_flag:
                    # Excel stamps '12/31' typed in January with the new year; snap to the year
                    # closest to the sheet's month (same month/day), and say so with a tag.
                    d0 = dt.date.fromisoformat(date)
                    mid = dt.date(year, month, 15)
                    best = d0
                    for yy in (year - 1, year, year + 1):
                        try:
                            cand = d0.replace(year=yy)
                        except ValueError:
                            continue
                        if abs((cand - mid).days) < abs((best - mid).days):
                            best = cand
                    if best != d0 and abs((d0 - mid).days) > 120:
                        date = best.isoformat()
                        tags.append("date-fixed")
                if (col + 2, r) in grocery_cells:
                    tags.append("groceries")
                if date_flag:
                    tags.append("no-date")
                source = f"xlsx:{year}:{ws.title}!{get_column_letter(col + 2)}{r}"
                if source in trip_of:
                    tags.append("trip:" + trip_of[source])
                sub, extra = rules.classify(cat, desc, tags)
                tags += [t for t in extra if t not in tags]
                rows.append(dict(
                    date=date, period=period, description=desc, amount=amt,
                    category=cat, subcategory=sub, tags=",".join(tags), source=source,
                ))
            # what the sheet itself says the total is
            cached = to_float(ws.cell(4, col + 1).value)
            checks.append((period, ws.title, cat, cached))
        exp_cached = to_float(ws.cell(2, 3).value)
        checks.append((period, ws.title, "_expenses", exp_cached))
        rows += invest_rows(ws, year, period)
    return rows, checks


# Savings accounts that say where a month sheet keeps their amount and label (data/personal.json)
INVEST_CELLS = tuple((a["amount_cell"], a["label_cell"], a["label_starts"], a["name"])
                     for a in reversed(personal.SAVINGS_ACCOUNTS) if "amount_cell" in a)


def invest_rows(ws, year, period):
    """Savings moved to each account on one month sheet.
    They are not spending, but they come out of the Big Things fund. Dated the 1st of the month."""
    out = []
    for cell, label_cell, word, name in INVEST_CELLS:
        label = str(ws[label_cell].value or "").strip().lower()
        amt = to_float(ws[cell].value)
        if not label.startswith(word) or not amt:
            continue
        out.append(dict(date=f"{period}-01", period=period, description=name, amount=amt,
                        category="invest", subcategory=name, tags="", source=f"xlsx:{year}:{ws.title}!{cell}"))
    return out


def rollover(wv):
    """Big Things fund carried into the year: Total!S2, next to 'BT <prev year> Rollover' in Q2."""
    for name in wv.sheetnames:
        if name.strip().lower() == "total":
            label = wv[name]["Q2"].value
            if isinstance(label, str) and "rollover" in label.lower():
                return to_float(wv[name]["S2"].value)
    return None


def import_rollovers(conn, files):
    roll = []
    for f in files:
        wv = openpyxl.load_workbook(f, data_only=True, read_only=True)
        r = rollover(wv)
        wv.close()
        if r is not None:
            roll.append({"year": int(f.stem[-4:]), "amount": r})
    with conn:
        conn.execute("DELETE FROM bt_rollover WHERE source = 'xlsx'")
        conn.executemany("INSERT OR IGNORE INTO bt_rollover(year, amount, source) VALUES (:year, :amount, 'xlsx')", roll)
    return roll


def import_bt(conn, files):
    """Only the Big Things fund inputs: investment rows and rollovers. Leaves every other row alone."""
    rows = []
    for f in files:
        year = int(f.stem[-4:])
        wv = openpyxl.load_workbook(f, data_only=True, read_only=True)
        for name in wv.sheetnames:
            month = sheet_month(name)
            if name.strip().lower() in SKIP_SHEETS or not month:
                continue
            rows += invest_rows(wv[name], year, f"{year}-{month:02d}")
        wv.close()
    with conn:
        conn.execute("DELETE FROM transactions WHERE category = 'invest' AND source LIKE 'xlsx:%' AND edited = 0")
        have = {r[0] for r in conn.execute("SELECT source FROM transactions WHERE source LIKE 'xlsx:%'")}
        conn.executemany(
            "INSERT INTO transactions(date, period, description, amount, category, subcategory, tags, source, edited)"
            " VALUES (:date,:period,:description,:amount,:category,:subcategory,:tags,:source,0)",
            [r for r in rows if r["source"] not in have])
    roll = import_rollovers(conn, files)
    print(f"Big Things fund: {len(rows)} investment rows, rollovers for {', '.join(str(r['year']) for r in roll) or 'no years'}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ledger_dir")
    ap.add_argument("--years", nargs="*", type=int)
    ap.add_argument("--bt-only", action="store_true", help="only refresh the Big Things fund inputs (investments, rollovers)")
    args = ap.parse_args()
    folder = Path(args.ledger_dir).expanduser()
    files = sorted(folder.glob("Ledger_[0-9][0-9][0-9][0-9].xlsx"))
    if args.years:
        files = [f for f in files if int(f.stem[-4:]) in args.years]

    conn = db.connect()
    db.init(conn)
    if args.bt_only:
        import_bt(conn, files)
        return 0
    all_rows, all_checks = [], []
    for f in files:
        year = int(f.stem[-4:])
        rows, checks = parse_workbook(f, year)
        print(f"{f.name}: {len(rows)} entries")
        all_rows += rows
        all_checks += checks

    # ---- verification against the sheets' own totals ----
    sums = {}
    for r in all_rows:
        sums[(r["period"], r["category"])] = sums.get((r["period"], r["category"]), 0) + r["amount"]
    expense_cats = {k for k, v in db.CATEGORIES.items() if v["in_expenses"]}
    bad_list = []
    bad = 0
    for period, title, cat, cached in all_checks:
        if cat == "_expenses":
            mine = sum(sums.get((period, c), 0) for c in expense_cats)
        else:
            mine = sums.get((period, cat), 0)
        sheet = cached or 0.0
        if abs(mine - sheet) > 0.01:
            bad += 1
            bad_list.append((period, title, cat, mine, sheet))
            print(f"  MISMATCH {period} [{title}] {cat}: parsed {mine:.2f} vs sheet {sheet:.2f}")
    print(f"checked {len(all_checks)} totals, {bad} mismatches")

    # keep anything you changed in the app (category, subcategory, tags, item, price, date)
    kept = {r["source"]: dict(r) for r in conn.execute(
        "SELECT source, date, period, description, amount, category, subcategory, tags FROM transactions "
        "WHERE edited = 1 AND source LIKE 'xlsx:%'")}
    for r in all_rows:
        if r["source"] in kept:
            r.update(kept[r["source"]])
    print(f"kept {len(kept)} rows you edited in the app")
    for r in all_rows:
        r["edited"] = 1 if r["source"] in kept else 0
    with conn:
        conn.execute("DELETE FROM transactions WHERE source LIKE 'xlsx:%'")
        conn.executemany(
            "INSERT INTO transactions(date, period, description, amount, category, subcategory, tags, source, edited)"
            " VALUES (:date,:period,:description,:amount,:category,:subcategory,:tags,:source,:edited)", all_rows)
    print(f"wrote {len(all_rows)} rows to {db.DB_PATH}")
    roll = import_rollovers(conn, files)
    print(f"Big Things fund rollovers for {', '.join(str(r['year']) for r in roll) or 'no years'}")
    return 0  # mismatches are reported above; known ones are sheet formula ranges


if __name__ == "__main__":
    sys.exit(main())
