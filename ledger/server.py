"""Local web server for the ledger app. Binds to 127.0.0.1 only.

    python server.py            -> http://127.0.0.1:5057
"""
import csv
import datetime as dt
import io
import os
import statistics
from collections import defaultdict

from flask import Flask, Response, abort, jsonify, request, send_from_directory

import db
import demo
import dictation
import personal
import quickentry
import rules
import trips as trip_seed

PORT = int(os.environ.get("LEDGER_PORT", 5057))
app = Flask(__name__, static_folder="static", static_url_path="/static")


@app.before_request
def only_this_app():
    """Refuse requests that a website open in your browser could send here. The host check stops a site whose
    address is pointed at 127.0.0.1 from reading the ledger; the origin check stops any other site from writing to it."""
    if request.host.rsplit(":", 1)[0] not in ("127.0.0.1", "localhost"):
        abort(403)
    if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get("Origin", request.host_url[:-1]) != request.host_url[:-1]:
        abort(403)

db.DEFAULT_SETTINGS.update({
    # Used before the first budget row in Settings, and until data/personal.json sets one.
    "weekly_budget": personal.get("weekly_budget", 400),
    "weekly_excludes": ["living"],
})


# First-start contents of the Notes tab, from data/personal.json: [{"title", "amount", "body"}].
SEED_NOTES = personal.get("notes", [])


def load_big_things_once():
    """First start after Investments and the Big Things fund were added (2026-12-21): pull the
    monthly investments and yearly rollovers from the Excel ledgers next to this project, and
    seed the Notes tab. Later re-imports refresh the investments and rollovers."""
    try:
        c = db.connect()
        db.init(c)
        if not c.execute("SELECT COUNT(*) FROM notes").fetchone()[0]:
            with c:
                c.executemany("INSERT INTO notes(title, amount, body, sort, source) VALUES (?, ?, ?, ?, ?)",
                              [(n["title"], n.get("amount"), n.get("body", ""), i, personal.get("notes_source", "personal.json"))
                               for i, n in enumerate(SEED_NOTES, 1)])
        if c.execute("SELECT COUNT(*) FROM transactions WHERE category = 'invest'").fetchone()[0]:
            return
        from pathlib import Path
        import importer
        folder = Path(__file__).resolve().parent.parent.parent   # ~/Documents/Ledgers
        files = sorted(folder.glob("Ledger_[0-9][0-9][0-9][0-9].xlsx"))
        if files:
            importer.import_bt(c, files)
    except Exception as e:  # never block the app from starting
        print("Big Things fund: could not load from the spreadsheets:", e)


load_big_things_once()


# Budget eras: budget = take home x checks - house saving goal. First-start rows come from
# data/personal.json; after that they are edited in Settings.
SEED_ERAS = personal.get("budget_eras", [])


def seed_budget_eras_once():
    try:
        c = db.connect()
        db.init(c)
        if SEED_ERAS and not c.execute("SELECT 1 FROM settings WHERE key = 'budget_eras'").fetchone():
            db.set_settings(c, {"budget_eras": SEED_ERAS})
    except Exception as e:
        print("Budget eras: could not seed:", e)


seed_budget_eras_once()


def budget_eras(settings):
    """Eras sorted by start, each with its monthly and weekly budget worked out."""
    out, prev = [], None
    for e in sorted(settings.get("budget_eras") or [], key=lambda x: x.get("start") or ""):
        e = dict(e)
        th = e.get("take_home")
        monthly = (float(th) * float(e.get("checks") or 1) - float(e.get("house_saving") or 0)) if th not in (None, "") else prev
        if monthly is None:
            monthly = settings["monthly_budget"]
        e["monthly"] = round(monthly, 2)
        e["weekly"] = round((monthly - float(e.get("rent") or 0)) * 12 / 52, 2)
        e["inherited"] = th in (None, "")
        out.append(e)
        prev = monthly
    return out


def budget_for(settings, iso):
    """The budget in force on a date (YYYY-MM-DD or YYYY-MM): the last era starting on or before it.
    Before the first era, the plain monthly/weekly settings."""
    iso = iso if len(iso) > 7 else iso + "-01"
    eras = [e for e in budget_eras(settings) if e["start"] <= iso]
    if eras:
        return eras[-1]
    return {"monthly": settings["monthly_budget"], "weekly": settings["weekly_budget"], "job": "", "home": "", "start": ""}


def conn():
    c = db.connect()
    db.init(c)
    return c


def today():
    t = request.args.get("today")
    return dt.date.fromisoformat(t) if t else dt.date.today()


def with_this_year(years):
    """Years with entries, plus every year since up to this one. So a new year has its tab from January 1,
    before its first entry, and a year with nothing in it is not skipped."""
    now = dt.date.today().year
    years = set(years)
    return sorted(years | set(range(min(now, max(years, default=now)), now + 1)))


def ledger_years(c):
    return with_this_year(r[0] for r in c.execute("SELECT DISTINCT year FROM transactions"))


def expense_cats():
    return [k for k, v in db.CATEGORIES.items() if v["in_expenses"]]


def row_dict(r):
    d = dict(r)
    d["tags"] = [t for t in (d.get("tags") or "").split(",") if t]
    return d


# ------------------------------------------------------------------ pages
@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


# ------------------------------------------------------------------ metadata
def subcategory_options(c):
    """The built-in subcategories plus any typed in the app ("New subcategory…"), so those stay in the dropdowns.
    Added ones go just above the catch-all ("Other …") that ends each list."""
    out = rules.subcategories()
    for cat, sub in c.execute("SELECT DISTINCT category, subcategory FROM transactions "
                              "WHERE subcategory NOT IN ('', 'Uncategorized') ORDER BY 1, 2").fetchall():
        subs = out.setdefault(cat, [])
        if sub not in subs:
            subs.insert(len(subs) - 1 if subs and subs[-1].startswith("Other") else len(subs), sub)
    return out


@app.get("/api/meta")
def meta():
    c = conn()
    years = ledger_years(c)
    trips = sorted({t[5:] for (tags,) in c.execute("SELECT tags FROM transactions WHERE tags LIKE '%trip:%'")
                    for t in tags.split(",") if t.startswith("trip:")})
    s = db.get_settings(c)
    return jsonify(categories=db.CATEGORIES, subcategories=subcategory_options(c),
                   settings=s, budgets=budget_eras(s), years=years, trips=trips,
                   savings_accounts=SAVINGS_ACCOUNTS, demo=app.config.get("DEMO"),
                   today=dt.date.today().isoformat())


@app.put("/api/settings")
def put_settings():
    c = conn()
    db.set_settings(c, request.get_json(force=True))
    return jsonify(db.get_settings(c))


@app.post("/api/demo")
def start_demo():
    """Demo mode: starts a separate server on made-up data (demo.py) and says where it is."""
    try:
        return jsonify(url=demo.start(request.host_url))
    except (OSError, RuntimeError) as e:
        return jsonify(error=f"Demo mode did not start: {e}"), 500


# ------------------------------------------------------------------ transactions
@app.get("/api/transactions")
def list_tx():
    c = conn()
    where, args = [], []
    for key, col in (("year", "year"), ("period", "period"), ("category", "category"), ("subcategory", "subcategory")):
        v = request.args.get(key)
        if v:
            where.append(f"{col} = ?")
            args.append(v)
    if request.args.get("tag"):
        where.append("(',' || tags || ',') LIKE ?")
        args.append(f"%,{request.args['tag']},%")
    if request.args.get("q"):
        where.append("(description LIKE ? OR tags LIKE ? OR subcategory LIKE ?)")
        args += [f"%{request.args['q']}%"] * 3
    if request.args.get("min"):
        where.append("amount >= ?")
        args.append(float(request.args["min"]))
    sql = "SELECT id, date, period, year, month, day, description, amount, category, subcategory, tags, source FROM transactions"
    if where:
        sql += " WHERE " + " AND ".join(where)
    order = {"amount": "amount DESC", "date_asc": "date ASC, id ASC"}.get(request.args.get("sort"), "date DESC, id DESC")
    sql += f" ORDER BY {order} LIMIT ?"
    args.append(int(request.args.get("limit", 5000)))
    rows = [row_dict(r) for r in c.execute(sql, args)]
    return jsonify(rows)


def _clean(body, existing=None):
    d = dict(existing or {})
    d.update({k: v for k, v in body.items() if k in ("date", "description", "amount", "category", "subcategory", "tags")})
    if d.get("category") not in db.CATEGORIES:
        raise ValueError("unknown category")
    d["date"] = dt.date.fromisoformat(d["date"]).isoformat()
    d["amount"] = float(d["amount"])
    tags = d.get("tags") or []
    if isinstance(tags, str):
        tags = [t.strip() for t in tags.split(",")]
    d["tags"] = ",".join(t for t in tags if t)
    if not d.get("subcategory"):
        d["subcategory"], _ = rules.classify(d["category"], d.get("description", ""), tags)
    d["period"] = body.get("period") or d["date"][:7]
    return d


@app.post("/api/transactions")
def add_tx():
    c = conn()
    try:
        d = _clean(request.get_json(force=True))
    except (ValueError, KeyError, TypeError) as e:
        return jsonify(error=str(e)), 400
    with c:
        cur = c.execute("INSERT INTO transactions(date, period, description, amount, category, subcategory, tags, source)"
                        " VALUES (?,?,?,?,?,?,?, 'app')",
                        (d["date"], d["period"], d.get("description", ""), d["amount"], d["category"], d["subcategory"], d["tags"]))
    r = c.execute("SELECT * FROM transactions WHERE id = ?", (cur.lastrowid,)).fetchone()
    return jsonify(row_dict(r)), 201


@app.patch("/api/transactions/<int:tid>")
def edit_tx(tid):
    c = conn()
    old = c.execute("SELECT * FROM transactions WHERE id = ?", (tid,)).fetchone()
    if not old:
        return jsonify(error="not found"), 404
    body = request.get_json(force=True)
    existing = dict(old)
    existing["tags"] = existing["tags"].split(",") if existing["tags"] else []
    if "date" in body and "period" not in body:
        body["period"] = body["date"][:7]
    else:
        body.setdefault("period", old["period"])
    try:
        d = _clean(body, existing)
    except (ValueError, KeyError, TypeError) as e:
        return jsonify(error=str(e)), 400
    with c:
        c.execute("UPDATE transactions SET date=?, period=?, description=?, amount=?, category=?, subcategory=?, tags=?, edited=1 WHERE id=?",
                  (d["date"], d["period"], d.get("description", ""), d["amount"], d["category"], d["subcategory"], d["tags"], tid))
        if body.get("apply_to_same_item"):
            c.execute("UPDATE transactions SET category=?, subcategory=?, edited=1 WHERE lower(trim(description)) = lower(trim(?)) AND category = ?",
                      (d["category"], d["subcategory"], old["description"], old["category"]))
    return jsonify(row_dict(c.execute("SELECT * FROM transactions WHERE id = ?", (tid,)).fetchone()))


@app.delete("/api/transactions/<int:tid>")
def del_tx(tid):
    c = conn()
    with c:
        c.execute("DELETE FROM transactions WHERE id = ?", (tid,))
    return jsonify(ok=True)


@app.post("/api/parse")
def parse():
    c = conn()
    text = request.get_json(force=True).get("text", "")
    return jsonify(quickentry.parse(text, c, today()))


@app.post("/api/dictation")
def dictation_drafts():
    """Draft entries from a dictation, for review. Saves nothing: approved ones come back through add_tx."""
    text = (request.get_json(silent=True) or {}).get("text")
    if not isinstance(text, str) or len(text) > 200_000:
        return jsonify(error="That file is too long, or is not text"), 400
    return jsonify(dictation.drafts(text, conn(), today()))


@app.get("/api/suggest")
def suggest():
    """Item names seen before, for autocomplete."""
    q = request.args.get("q", "").strip()
    if len(q) < 2:
        return jsonify([])
    c = conn()
    rows = c.execute(
        "SELECT description, category, subcategory, COUNT(*) n, ROUND(AVG(amount), 2) avg FROM transactions "
        "WHERE description LIKE ? AND category != 'income' GROUP BY lower(trim(description)) "
        "ORDER BY (lower(description) LIKE lower(?)) DESC, n DESC, MAX(date) DESC LIMIT 6",
        ("%" + q + "%", q + "%")).fetchall()
    return jsonify([dict(r) for r in rows])


# ------------------------------------------------------------------ summaries
def month_matrix(c, year):
    """{period: {category: total}} for one year."""
    m = defaultdict(lambda: defaultdict(float))
    for r in c.execute("SELECT period, category, SUM(amount) s FROM transactions WHERE year = ? GROUP BY 1, 2", (year,)):
        m[r["period"]][r["category"]] = r["s"]
    return m


def big_things(c, year, upto=None):
    """Big Things fund for one year, as on the sheets: each month BT = income - expenses -
    philanthropy - investments (GS + F). Balance = rollover into the year + this year's BT.
    upto="YYYY-MM" stops at that month. Years with no rollover on record carry over the
    previous year's end balance."""
    exp = expense_cats()
    m = month_matrix(c, year)
    months, bal = [], None
    r = c.execute("SELECT amount FROM bt_rollover WHERE year = ?", (year,)).fetchone()
    if r:
        rollover, from_sheet = r["amount"], True
    else:
        first = c.execute("SELECT MIN(year) FROM transactions").fetchone()[0]
        rollover = big_things(c, year - 1)["balance"] if first is not None and year > first else 0.0
        from_sheet = False
    bal = rollover
    for mo in range(1, 13):
        p = f"{year}-{mo:02d}"
        if upto and p > upto:
            break
        cats = m.get(p, {})
        e = sum(cats.get(k, 0.0) for k in exp)
        x = {"period": p, "income": cats.get("income", 0.0), "expenses": e, "philanthropy": cats.get("philanthropy", 0.0),
             "investments": cats.get("invest", 0.0), "has_data": p in m}
        x["bt"] = x["income"] - e - x["philanthropy"] - x["investments"]
        bal += x["bt"]
        x["balance"] = bal
        months.append({k: round(v, 2) if isinstance(v, float) else v for k, v in x.items()})
    ytd = sum(x["bt"] for x in months)
    return {"year": year, "months": months, "ytd": round(ytd, 2), "rollover": round(rollover, 2),
            "rollover_on_sheet": from_sheet, "balance": round(rollover + ytd, 2)}


@app.get("/api/bigthings")
def bigthings_all():
    """Every year's Big Things fund: carried in, change over the year, end balance."""
    c = conn()
    t = dt.date.today()
    out = []
    for y in ledger_years(c):
        b = big_things(c, y, upto=t.strftime("%Y-%m") if y == t.year else None)
        out.append({k: b[k] for k in ("year", "rollover", "rollover_on_sheet", "ytd", "balance")})
    return jsonify(years=out)


@app.get("/api/bigthings/<int:year>")
def bigthings(year):
    return jsonify(big_things(conn(), year))


@app.get("/api/year/<int:year>")
def year_summary(year):
    c = conn()
    m = month_matrix(c, year)
    exp = expense_cats()
    months = []
    for mo in range(1, 13):
        p = f"{year}-{mo:02d}"
        cats = {k: round(m.get(p, {}).get(k, 0.0), 2) for k in db.CATEGORIES}     # not m[p]: that would add the month
        months.append({"period": p, "month": mo, "categories": cats,
                       "expenses": round(sum(cats[k] for k in exp), 2), "income": cats["income"],
                       "has_data": p in m})
    subs = [dict(r) for r in c.execute(
        "SELECT category, subcategory, ROUND(SUM(amount), 2) total, COUNT(*) n FROM transactions WHERE year = ? "
        "GROUP BY 1, 2 ORDER BY total DESC", (year,))]
    top = [row_dict(r) for r in c.execute(
        "SELECT * FROM transactions WHERE year = ? AND category IN (%s) ORDER BY amount DESC LIMIT 12"
        % ",".join("?" * len(exp)), (year, *exp))]
    return jsonify(year=year, months=months, subcategories=subs, top=top)


@app.get("/api/investments")
def investments():
    """Savings moved to each account: every year by account, every month, every row."""
    c = conn()
    years = defaultdict(lambda: defaultdict(float))
    months = defaultdict(lambda: defaultdict(float))
    for r in c.execute("SELECT year, period, subcategory, SUM(amount) s FROM transactions WHERE category = 'invest' GROUP BY 1, 2, 3"):
        years[r["year"]][r["subcategory"]] += r["s"]
        months[r["period"]][r["subcategory"]] += r["s"]
    for y in with_this_year(years):
        years[y]        # a year without transfers still gets its (empty) tab
    accounts = sorted({a for v in years.values() for a in v}, key=lambda a: (-SAVINGS_ACCOUNTS.index(a) if a in SAVINGS_ACCOUNTS else 1, a))
    return jsonify(
        accounts=accounts,
        years=[{"year": y, "accounts": {k: round(v, 2) for k, v in a.items()}, "total": round(sum(a.values()), 2)} for y, a in sorted(years.items())],
        months=[{"period": p, "accounts": {k: round(v, 2) for k, v in a.items()}, "total": round(sum(a.values()), 2)} for p, a in sorted(months.items())],
        rows=[row_dict(r) for r in c.execute("SELECT * FROM transactions WHERE category = 'invest' ORDER BY date DESC, id DESC")])


SAVINGS_ACCOUNTS = personal.SAVINGS_NAMES


def _money(v):
    v = round(float(v), 2)
    if not 0 <= v < 1e7:      # also refuses nan and inf
        raise ValueError("amount must be 0 or more")
    return v


@app.put("/api/savings")
def put_savings():
    """Month tab: set what went to one account in one month. {period: YYYY-MM, account, amount}
    Writes ordinary Investments rows (dated the 1st, like the sheet imports), so tab 4 and the Big Things
    fund pick it up. With several rows in the month, the newest one takes the difference."""
    c = conn()
    b = request.get_json(force=True)
    try:
        first = dt.date.fromisoformat(b["period"] + "-01").isoformat()
        amount, acct = _money(b["amount"]), b["account"]
        if acct not in SAVINGS_ACCOUNTS:
            raise ValueError("unknown account")
    except (ValueError, KeyError, TypeError) as e:
        return jsonify(error=str(e)), 400
    rows = c.execute("SELECT id, amount, source FROM transactions WHERE category = 'invest' AND subcategory = ? AND period = ?"
                     " ORDER BY date, id", (acct, b["period"])).fetchall()
    before = round(sum(r["amount"] for r in rows), 2)
    if amount != before:
        with c:
            if not rows:
                c.execute("INSERT INTO transactions(date, period, description, amount, category, subcategory, tags, source)"
                          " VALUES (?, ?, ?, ?, 'invest', ?, '', 'app')", (first, b["period"], acct, amount, acct))
            else:
                last = rows[-1]
                new = round(last["amount"] + amount - before, 2)
                if new < 0:
                    return jsonify(error=f"{acct} has {len(rows)} entries this month; change them on the Investments tab"), 400
                if new == 0 and last["source"] == "app":
                    c.execute("DELETE FROM transactions WHERE id = ?", (last["id"],))
                else:         # a sheet row stays, at 0, so a re-import cannot bring the old amount back
                    c.execute("UPDATE transactions SET amount = ?, edited = 1 WHERE id = ?", (new, last["id"]))
    return jsonify(period=b["period"], account=acct, before=before, amount=amount)


@app.put("/api/savings-goal")
def put_savings_goal():
    """Dashboard: the monthly savings goal, from ?period on. {period: YYYY-MM, goal}
    The goal is the budget eras' house_saving, so the monthly and weekly budgets follow it. Earlier months
    keep theirs: if the era in force began before this month, it is split at the 1st."""
    c = conn()
    s = db.get_settings(c)
    b = request.get_json(force=True)
    try:
        first = dt.date.fromisoformat(b["period"] + "-01").isoformat()
        goal = _money(b["goal"])
    except (ValueError, KeyError, TypeError) as e:
        return jsonify(error=str(e)), 400
    eras = sorted((dict(e) for e in s.get("budget_eras") or []), key=lambda e: e["start"])
    past = [e for e in eras if e["start"] <= first]
    if not past:
        return jsonify(error="no budget row in Settings covers this month"), 400
    if past[-1]["start"] != first:
        eras.append(dict(past[-1], start=first))
    for e in eras:
        if e["start"][:7] == b["period"]:
            e["house_saving"] = goal
    eras.sort(key=lambda e: e["start"])
    db.set_settings(c, {"budget_eras": eras})
    s = db.get_settings(c)
    return jsonify(settings=s, budgets=budget_eras(s))


@app.get("/api/yoy")
def yoy():
    """Year over year: spend ratios and what food costs per day and per meal."""
    c = conn()
    s = db.get_settings(c)
    exp = expense_cats()
    t = today()
    per = defaultdict(lambda: defaultdict(float))
    for r in c.execute("SELECT period, category, SUM(amount) s FROM transactions GROUP BY 1, 2"):
        per[r["period"]][r["category"]] += r["s"]
    out = []
    for y in sorted({int(p[:4]) for p in per}):
        ps = sorted(p for p in per if p.startswith(str(y)) and any(per[p].get(k) for k in exp))
        if not ps:
            continue
        days = 0
        for p in ps:
            mo = int(p[5:])
            start = dt.date(y, mo, 1)
            end = (start + dt.timedelta(days=32)).replace(day=1)
            if start <= t < end:
                days += t.day
            elif start <= t:
                days += (end - start).days
        e = sum(per[p].get(k, 0) for p in ps for k in exp)
        inc = sum(per[p].get("income", 0) for p in ps)
        food = sum(per[p].get("food", 0) for p in ps)
        th = (s.get("take_home") or {}).get(str(y))
        # after-tax pay for the months with data (the whole year once it is over)
        net_pay = th * s.get("paychecks_per_year", 26) * len(ps) / 12 if th else None
        out.append({"year": y, "months": len(ps), "days": days, "expenses": round(e, 2), "income": round(inc, 2),
                    "food": round(food, 2),
                    "food_per_day": round(food / days, 2) if days else None,
                    "food_per_meal_2": round(food / days / 2, 2) if days else None,
                    "food_per_meal_3": round(food / days / 3, 2) if days else None,
                    "real_ratio": round(e / inc, 4) if inc else None,
                    "take_home": th, "after_tax_pay": round(net_pay, 2) if net_pay else None,
                    "after_tax_ratio": round(e / net_pay, 4) if net_pay else None})
    return jsonify(years=out, paychecks_per_year=s.get("paychecks_per_year", 26))


@app.get("/api/notes")
def notes_list():
    c = conn()
    return jsonify(notes=[dict(r) for r in c.execute("SELECT * FROM notes ORDER BY sort, id")])


@app.post("/api/notes")
def notes_add():
    c = conn()
    b = request.get_json(force=True) or {}
    with c:
        n = c.execute("SELECT COALESCE(MAX(sort), 0) + 1 FROM notes").fetchone()[0]
        cur = c.execute("INSERT INTO notes(title, amount, body, sort) VALUES (?, ?, ?, ?)",
                        (b.get("title", ""), b.get("amount"), b.get("body", ""), n))
    return jsonify(dict(c.execute("SELECT * FROM notes WHERE id = ?", (cur.lastrowid,)).fetchone()))


@app.patch("/api/notes/<int:nid>")
def notes_edit(nid):
    c = conn()
    b = request.get_json(force=True) or {}
    sets = {k: b[k] for k in ("title", "amount", "body", "sort") if k in b}
    if sets:
        with c:
            c.execute("UPDATE notes SET %s, updated_at = datetime('now') WHERE id = ?" % ", ".join(f"{k} = ?" for k in sets),
                      (*sets.values(), nid))
    r = c.execute("SELECT * FROM notes WHERE id = ?", (nid,)).fetchone()
    return (jsonify(dict(r)) if r else (jsonify(error="no such note"), 404))


@app.delete("/api/notes/<int:nid>")
def notes_delete(nid):
    c = conn()
    r = c.execute("SELECT * FROM notes WHERE id = ?", (nid,)).fetchone()
    with c:
        c.execute("DELETE FROM notes WHERE id = ?", (nid,))
    return jsonify(dict(r) if r else {})


@app.get("/api/todos")
def todos_list():
    c = conn()
    return jsonify(todos=[dict(r) for r in c.execute("SELECT * FROM todos ORDER BY done, CASE WHEN done THEN done_at END DESC, id")])


@app.post("/api/todos")
def todos_add():
    c = conn()
    b = request.get_json(force=True) or {}
    text = (b.get("text") or "").strip()
    if not text:
        return jsonify(error="empty to-do"), 400
    done = int(bool(b.get("done")))
    with c:
        cur = c.execute("INSERT INTO todos(text, done, done_at) VALUES (?, ?, ?)", (text, done, b.get("done_at") if done else None))
    return jsonify(dict(c.execute("SELECT * FROM todos WHERE id = ?", (cur.lastrowid,)).fetchone()))


@app.patch("/api/todos/<int:tid>")
def todos_edit(tid):
    c = conn()
    b = request.get_json(force=True) or {}
    with c:
        if "text" in b and b["text"].strip():
            c.execute("UPDATE todos SET text = ? WHERE id = ?", (b["text"].strip(), tid))
        if "done" in b:
            d = int(bool(b["done"]))
            c.execute("UPDATE todos SET done = ?, done_at = CASE WHEN ? THEN datetime('now', 'localtime') END WHERE id = ?", (d, d, tid))
    r = c.execute("SELECT * FROM todos WHERE id = ?", (tid,)).fetchone()
    return (jsonify(dict(r)) if r else (jsonify(error="no such to-do"), 404))


@app.delete("/api/todos/<int:tid>")
def todos_delete(tid):
    c = conn()
    r = c.execute("SELECT * FROM todos WHERE id = ?", (tid,)).fetchone()
    with c:
        c.execute("DELETE FROM todos WHERE id = ?", (tid,))
    return jsonify(dict(r) if r else {})


@app.get("/api/history")
def history():
    """Every year: totals per category, plus every month's expenses (for the long view)."""
    c = conn()
    exp = expense_cats()
    years = defaultdict(lambda: defaultdict(float))
    months = defaultdict(lambda: defaultdict(float))
    for r in c.execute("SELECT year, period, category, SUM(amount) s FROM transactions GROUP BY 1, 2, 3"):
        years[r["year"]][r["category"]] += r["s"]
        months[r["period"]][r["category"]] += r["s"]
    out_years = []
    for y in sorted(years):
        n_months = len({p for p in months if p.startswith(str(y))})
        cats = {k: round(v, 2) for k, v in years[y].items()}
        out_years.append({"year": y, "months": n_months, "categories": cats,
                          "expenses": round(sum(cats.get(k, 0) for k in exp), 2), "income": cats.get("income", 0)})
    out_months = [{"period": p, "expenses": round(sum(v.get(k, 0) for k in exp), 2), "income": round(v.get("income", 0), 2),
                   "categories": {k: round(x, 2) for k, x in v.items()}} for p, v in sorted(months.items())]
    # Transit (MTA, NJT, PATH, trains: subcategory Transit in any category) and the Big Things fund, per year
    transit = {r[0]: r[1] for r in c.execute("SELECT year, SUM(amount) FROM transactions WHERE subcategory = 'Transit' GROUP BY 1")}
    t = dt.date.today()
    for y in out_years:
        y["transit"] = round(transit.get(y["year"], 0.0), 2)
        b = big_things(c, y["year"], upto=t.strftime("%Y-%m") if y["year"] == t.year else None)
        y["bt_balance"], y["bt_change"] = b["balance"], b["ytd"]
        y["invested"] = round(y["categories"].get("invest", 0.0), 2)
    return jsonify(years=out_years, months=out_months)


@app.get("/api/daily")
def daily():
    """Spending per day and category: [{date, categories: {k: total}}], expense categories only.
    ?year=YYYY for one year (by date, not ledger month). Rows dated after today are left out."""
    c = conn()
    exp = expense_cats()
    args = [*exp, today().isoformat()]
    sql = "SELECT date, category, SUM(amount) s FROM transactions WHERE category IN (%s) AND date <= ?" % ",".join("?" * len(exp))
    if request.args.get("year"):
        sql += " AND substr(date, 1, 4) = ?"
        args.append(request.args["year"])
    days = defaultdict(dict)
    for r in c.execute(sql + " GROUP BY 1, 2 ORDER BY 1", args):
        days[r["date"]][r["category"]] = round(r["s"], 2)
    return jsonify(days=[{"date": d, "categories": v} for d, v in days.items()])


@app.get("/api/weekday")
def weekday():
    """Everyday spending in ?year=YYYY: the average per weekday, Monday first, and the total per day (`daily`). Leaves out Living, Big
    Expenses and outlier purchases: any single purchase above mean + 5 sigma of that year's purchases. The cut
    is repeated until nothing more drops, because one huge purchase (a car) inflates sigma and hides the rest."""
    c = conn()
    y = int(request.args["year"])
    cats = [k for k in expense_cats() if k not in ("living", "big")]
    first = c.execute("SELECT MIN(date) FROM transactions").fetchone()[0]
    start = max(dt.date(y, 1, 1), dt.date.fromisoformat(first)) if first else dt.date(y, 1, 1)
    end = min(dt.date(y, 12, 31), today())
    rows = c.execute("SELECT date, description, amount, category FROM transactions WHERE category IN (%s) AND date BETWEEN ? AND ?"
                     % ",".join("?" * len(cats)), (*cats, start.isoformat(), end.isoformat())).fetchall()
    out, cut = [], None
    while rows:
        a = [r["amount"] for r in rows]
        cut = statistics.fmean(a) + 5 * statistics.pstdev(a)
        drop = [r for r in rows if r["amount"] > cut]
        if not drop:
            break
        out += drop
        rows = [r for r in rows if r["amount"] <= cut]
    n = [0] * 7
    for i in range((end - start).days + 1):
        n[(start + dt.timedelta(days=i)).weekday()] += 1
    tot = [dict.fromkeys(cats, 0.0) for _ in range(7)]
    daily_tot = defaultdict(lambda: defaultdict(float))
    for r in rows:
        daily_tot[r["date"]][r["category"]] += r["amount"]
        tot[dt.date.fromisoformat(r["date"]).weekday()][r["category"]] += r["amount"]
    return jsonify(
        year=y, categories=cats, cutoff=round(cut, 2) if cut is not None else None,
        days=[{"n": n[w], "categories": {k: round(v / n[w], 2) if n[w] else 0 for k, v in tot[w].items()},
               "total": round(sum(tot[w].values()) / n[w], 2) if n[w] else 0} for w in range(7)],
        daily={d: {k: round(v, 2) for k, v in x.items()} for d, x in daily_tot.items()},
        outliers=[dict(r) for r in sorted(out, key=lambda r: -r["amount"])])


@app.get("/api/superlatives")
def superlatives():
    """Records (History tab): biggest and quietest days and months, longest stretch with no spending,
    top and bottom single expenses. Expense categories only (not income, investments or philanthropy).
    ?year=YYYY limits to one year. Months count only once they are over; rows after today are left out."""
    c = conn()
    exp = expense_cats()
    t = today()
    year = request.args.get("year")
    where = "category IN (%s) AND date <= ?" % ",".join("?" * len(exp))
    args = [*exp, t.isoformat()]
    if year:   # rows in this ledger year or dated in this calendar year; filtered again below
        where += " AND (year = ? OR substr(date, 1, 4) = ?)"
        args += [int(year), str(year)]
    rows = c.execute(f"SELECT * FROM transactions WHERE {where}", args).fetchall()
    day_rows = [r for r in rows if not year or r["date"][:4] == str(year)]     # day records: by the date
    month_rows = [r for r in rows if not year or r["year"] == int(year)]       # month records: by ledger month
    if not day_rows:
        return jsonify(empty=True)
    by_day = defaultdict(lambda: [0.0, 0])
    for r in day_rows:
        by_day[r["date"]][0] += r["amount"]
        by_day[r["date"]][1] += 1
    top_day = max(by_day.items(), key=lambda kv: kv[1][0])
    busy_day = max(by_day.items(), key=lambda kv: (kv[1][1], kv[1][0]))
    # months: by ledger month (period), finished months only
    by_month = defaultdict(lambda: [0.0, 0])
    for r in month_rows:
        by_month[r["period"]][0] += r["amount"]
        by_month[r["period"]][1] += 1
    # 2019-09 is the first full month on the sheets (Aug 2019 has a few stray rows)
    done = [(p, v) for p, v in by_month.items() if "2019-09" <= p < t.strftime("%Y-%m")]

    def month(pick, key):
        if not done:
            return None
        p, (total, n) = pick(done, key=key)
        return {"period": p, "total": round(total, 2), "n": n}
    month_hi = month(max, lambda kv: kv[1][0])
    month_lo = month(min, lambda kv: kv[1][0])
    month_few = month(min, lambda kv: (kv[1][1], kv[1][0]))
    month_many = month(max, lambda kv: (kv[1][1], kv[1][0]))
    # longest run of days with no expense, between the first and last day with one
    dates = sorted(dt.date.fromisoformat(d) for d in by_day)
    gap = {"days": 0}
    for a, b in zip(dates, dates[1:]):
        if (b - a).days - 1 > gap["days"]:
            gap = {"days": (b - a).days - 1, "from": (a + dt.timedelta(days=1)).isoformat(), "to": (b - dt.timedelta(days=1)).isoformat()}
    # longest run of days in a row with at least one expense
    streak, best = 1, {"days": 1, "from": dates[0].isoformat(), "to": dates[0].isoformat()}
    for a, b in zip(dates, dates[1:]):
        streak = streak + 1 if (b - a).days == 1 else 1
        if streak > best["days"]:
            best = {"days": streak, "from": (b - dt.timedelta(days=streak - 1)).isoformat(), "to": b.isoformat()}
    span = (dates[-1] - dates[0]).days + 1
    # most bought item (by name)
    names = defaultdict(lambda: [0, 0.0, ""])
    for r in day_rows:
        k = r["description"].strip().lower()
        if k:
            names[k][0] += 1
            names[k][1] += r["amount"]
            names[k][2] = names[k][2] or r["description"].strip()
    fav = max(names.values(), key=lambda v: v[0]) if names else None
    # priciest week (Monday to Sunday)
    weeks = defaultdict(float)
    for d, (s, _) in by_day.items():
        dd = dt.date.fromisoformat(d)
        weeks[(dd - dt.timedelta(days=dd.weekday())).isoformat()] += s
    wk = max(weeks.items(), key=lambda kv: kv[1])
    cols = "id, date, description, amount, category, subcategory, tags"
    if year:
        where, args = where.replace("(year = ? OR substr(date, 1, 4) = ?)", "substr(date, 1, 4) = ?"), args[:-2] + [str(year)]
    top5 = [row_dict(r) for r in c.execute(f"SELECT {cols} FROM transactions WHERE {where} AND subcategory != 'Rent' ORDER BY amount DESC LIMIT 5", args)]   # rent would fill it
    bottom5 = [row_dict(r) for r in c.execute(f"SELECT {cols} FROM transactions WHERE {where} AND amount > 0.01 ORDER BY amount ASC, date DESC LIMIT 5", args)]
    return jsonify(
        first=dates[0].isoformat(), last=dates[-1].isoformat(), days=span, days_with_spend=len(by_day),
        top_day={"date": top_day[0], "total": round(top_day[1][0], 2), "n": top_day[1][1]},
        busy_day={"date": busy_day[0], "total": round(busy_day[1][0], 2), "n": busy_day[1][1]},
        month_hi=month_hi, month_lo=month_lo, month_few=month_few, month_many=month_many,
        no_spend=gap, spend_streak=best,
        favorite={"name": fav[2], "n": fav[0], "total": round(fav[1], 2)} if fav else None,
        top_week={"start": wk[0], "total": round(wk[1], 2)},
        top5=top5, bottom5=bottom5)


def week_start(d, settings):
    offset = 0 if settings.get("week_start", "monday") == "monday" else 1
    return d - dt.timedelta(days=(d.weekday() + offset) % 7)


@app.get("/api/dashboard")
def dashboard():
    c = conn()
    s = db.get_settings(c)
    t = today()
    period = t.strftime("%Y-%m")
    exp = expense_cats()

    month = {k: 0.0 for k in db.CATEGORIES}
    for r in c.execute("SELECT category, SUM(amount) s FROM transactions WHERE period = ? GROUP BY 1", (period,)):
        month[r["category"]] = r["s"]
    month_exp = sum(month[k] for k in exp)

    # trailing-12-month category averages (complete months only) as a reference line
    first = (t.replace(day=1) - dt.timedelta(days=365)).replace(day=1).strftime("%Y-%m")
    avg = {k: 0.0 for k in db.CATEGORIES}
    for r in c.execute("SELECT category, SUM(amount) / 12.0 s FROM transactions WHERE period >= ? AND period < ? GROUP BY 1",
                       (first, period)):
        avg[r["category"]] = r["s"]

    # weeks touching this month
    wk_excl = set(s.get("weekly_excludes", []))
    wk_cats = [k for k in exp if k not in wk_excl]
    month_start = t.replace(day=1)
    next_month = (month_start + dt.timedelta(days=32)).replace(day=1)
    weeks = []
    w = week_start(month_start, s)
    while w < next_month:
        we = w + dt.timedelta(days=6)
        rows = c.execute("SELECT category, SUM(amount) s FROM transactions WHERE date BETWEEN ? AND ? AND category IN (%s) GROUP BY 1"
                         % ",".join("?" * len(wk_cats)), (w.isoformat(), we.isoformat(), *wk_cats)).fetchall()
        cats = {r["category"]: round(r["s"], 2) for r in rows}
        weeks.append({"start": w.isoformat(), "end": we.isoformat(), "categories": cats,
                      "total": round(sum(cats.values()), 2), "current": w <= t <= we, "future": w > t})
        w += dt.timedelta(days=7)
    this_week = next((x for x in weeks if x["current"]), None)

    recent = [row_dict(r) for r in c.execute(
        "SELECT * FROM transactions ORDER BY date DESC, id DESC LIMIT 12")]
    # most recent charges by charge date (up to today; pre-entered future bills and income left out),
    # for checking against the card statement what still needs entering
    last_charges = [row_dict(r) for r in c.execute(
        "SELECT * FROM transactions WHERE category NOT IN ('income', 'invest') AND date <= ? ORDER BY date DESC, id DESC LIMIT 5",
        (t.isoformat(),))]
    days_in_month = (next_month - month_start).days
    bt = big_things(c, t.year, upto=period)
    bt["month"] = bt["months"][-1]   # this month so far
    era = budget_for(s, t.isoformat())
    # the even pace starts from rent: what was entered this month, else the rent in Settings
    rent = c.execute("SELECT SUM(amount) FROM transactions WHERE period = ? AND category = 'living' AND subcategory = 'Rent'",
                     (period,)).fetchone()[0]
    rent = float(rent if rent is not None else era.get("rent") or 0)
    return jsonify(
        today=t.isoformat(), period=period, settings=s, era=era,
        month={"categories": {k: round(v, 2) for k, v in month.items()}, "expenses": round(month_exp, 2),
               "income": round(month["income"], 2), "budget": era["monthly"], "rent": round(rent, 2),
               "day": t.day, "days": days_in_month},
        avg12={k: round(v, 2) for k, v in avg.items()},
        bt=bt,
        weeks=weeks, this_week=this_week, weekly_budget=era["weekly"], weekly_categories=wk_cats,
        recent=recent, last_charges=last_charges)


@app.get("/api/trips")
def trips():
    c = conn()
    agg = {}
    for r in c.execute("SELECT * FROM transactions WHERE tags LIKE '%trip:%'"):
        for tag in r["tags"].split(","):
            if not tag.startswith("trip:"):
                continue
            name = tag[5:]
            a = agg.setdefault(name, {"name": name, "total": 0.0, "n": 0, "first": r["date"], "last": r["date"],
                                      "categories": defaultdict(float), "subcategories": defaultdict(float)})
            a["total"] += r["amount"]
            a["n"] += 1
            a["first"] = min(a["first"], r["date"])
            a["last"] = max(a["last"], r["date"])
            if r["category"] in ("food", "beer"):
                a.setdefault("on_trip", []).append(r["date"])
            a["categories"][r["category"]] += r["amount"]
            a["subcategories"][r["subcategory"]] += r["amount"]
    out = []
    overrides = db.get_settings(c).get("trip_days", {})
    for a in agg.values():
        on = sorted(a.pop("on_trip", []))
        est = (dt.date.fromisoformat(on[-1]) - dt.date.fromisoformat(on[0])).days + 1 if on else 1
        a["days"] = overrides.get(a["name"]) or trip_seed.TRIP_DAYS.get(a["name"]) or est
        a["days_source"] = "you" if a["name"] in overrides else "sheet" if a["name"] in trip_seed.TRIP_DAYS else "estimated"
        a["per_day"] = round(a["total"] / a["days"], 2) if a["days"] else None
        year = next((int(w) for w in a["name"].split() if w.isdigit() and len(w) == 4), int(a["last"][:4]))
        out.append({**a, "year": year, "total": round(a["total"], 2),
                    "categories": {k: round(v, 2) for k, v in a["categories"].items()},
                    "subcategories": {k: round(v, 2) for k, v in a["subcategories"].items()}})
    out.sort(key=lambda x: (x["year"], x["first"]))
    return jsonify(out)


@app.get("/api/review")
def review():
    """Items filed under a catch-all subcategory, grouped by name."""
    c = conn()
    rows = c.execute(
        "SELECT MIN(description) description, category, subcategory, COUNT(*) n, ROUND(SUM(amount), 2) total, "
        "MIN(date) first, MAX(date) last FROM transactions "
        "WHERE subcategory LIKE 'Other%' OR subcategory = 'Uncategorized' "
        "GROUP BY lower(trim(description)), category, subcategory ORDER BY total DESC").fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/recategorize")
def recategorize():
    """Move every row with this item name (in one category) to a new category/subcategory."""
    b = request.get_json(force=True)
    if b.get("new_category") not in db.CATEGORIES or not b.get("new_subcategory"):
        return jsonify(error="need new_category and new_subcategory"), 400
    c = conn()
    with c:
        cur = c.execute("UPDATE transactions SET category = ?, subcategory = ?, edited = 1 "
                        "WHERE lower(trim(description)) = lower(trim(?)) AND category = ?",
                        (b["new_category"], b["new_subcategory"], b["description"], b["category"]))
    return jsonify(updated=cur.rowcount)


@app.get("/api/export.csv")
def export_csv():
    c = conn()
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["date", "year", "month", "item", "price", "category", "subcategory", "tags", "source"])
    for r in c.execute("SELECT date, year, month, item, price, category, subcategory, tags, source FROM ledger ORDER BY date"):
        w.writerow(list(r))
    return Response(buf.getvalue(), mimetype="text/csv",
                    headers={"Content-Disposition": "attachment; filename=ledger.csv"})


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=PORT, debug=bool(os.environ.get("LEDGER_DEBUG")))
