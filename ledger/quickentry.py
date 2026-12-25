"""Turn a one-line entry like  'Trader Joes 45.20 yesterday #groceries'  into a transaction.

Recognised pieces (any order):
  amount       45.20 | $45 | 45     (a number with $ or decimals wins; else the last bare number)
  date         today | yesterday | mon..sun (most recent) | 12/3 | 12/3/26 | dec 3 | 2026-12-03
  category     food | living | car | misc | beer | big | philanthropy | income  (or a subcategory
               name such as groceries, transit, rent, flights, subscriptions)
  tags         #word   or   trip:Lisbon 2027  (rest of line after 'trip:' up to a # or end)
  income       a leading +  (e.g. '+ Acme paycheck 2500.00')
Everything else is the item description. With no category given, the item's history decides
(most common category for the same merchant), then the subcategory rules.
"""
import datetime as dt
import re

import db
import rules

MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


def _subcat_index():
    idx = {}
    for cat, subs in rules.subcategories().items():
        for s in subs:
            key = s.lower()
            if key.startswith("other") or key == "uncategorized":
                continue
            idx.setdefault(key, (cat, s))
            first = key.split()[0].strip("&")
            if len(first) > 3:
                idx.setdefault(first, (cat, s))
    return idx


def parse(text, conn, today=None):
    today = today or dt.date.today()
    s = " " + text.strip() + " "
    out = {"date": today.isoformat(), "amount": None, "category": None, "subcategory": None,
           "tags": [], "description": "", "notes": []}

    if s.strip().startswith("+"):
        out["category"] = "income"
        s = s.replace("+", " ", 1)

    m = re.search(r"\btrip:\s*([^#]+)", s, re.I)
    if m:
        out["tags"].append("trip:" + m.group(1).strip())
        s = s[:m.start()] + " " + s[m.end():]
    for m in re.findall(r"#([\w\-:+&]+)", s):
        out["tags"].append(m.lower())
    s = re.sub(r"#[\w\-:+&]+", " ", s)

    # ---- date ----
    def take(rx, fn):
        nonlocal s
        m = re.search(rx, s, re.I)
        if not m:
            return False
        try:
            d = fn(m)
        except ValueError:
            return False
        out["date"] = d.isoformat()
        s = s[:m.start()] + " " + s[m.end():]
        return True

    def ymd(given, mo, d):
        y = int(given) if given else today.year
        if y < 100:
            y += 2000
        date = dt.date(y, int(mo), int(d))
        if not given and date > today + dt.timedelta(days=1):  # '12/30' typed on Jan 2 means last year
            date = date.replace(year=y - 1)
        return date

    (take(r"\b(\d{4})-(\d{2})-(\d{2})\b", lambda m: dt.date(int(m[1]), int(m[2]), int(m[3])))
     or take(r"\btoday\b", lambda m: today)
     or take(r"\byesterday\b", lambda m: today - dt.timedelta(days=1))
     or take(r"\b(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?\b", lambda m: ymd(m[3], m[1], m[2]))
     or take(r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|t|tember|ober|ember)?\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?![\d.])\b",
             lambda m: ymd(None, MONTHS[m[1].lower()], m[2]))
     or take(r"\b(mon|tue|wed|thu|fri|sat|sun)(?:day|sday|s|nesday|r|rs|rsday|urday)?\b",
             lambda m: today - dt.timedelta(days=(today.weekday() - DAYS.index(m[1].lower()[:3])) % 7)))

    # ---- amount ----
    m = re.search(r"(?<![\w.])\$\s?(\d[\d,]*(?:\.\d{1,2})?)\b", s) or re.search(r"(?<![\w.])(\d[\d,]*\.\d{1,2})\b", s)
    if not m:
        nums = list(re.finditer(r"(?<![\w.])(\d[\d,]*)(?![\w.])", s))
        m = nums[-1] if nums else None
    if m:
        out["amount"] = float(m.group(1).replace(",", ""))
        s = s[:m.start()] + " " + s[m.end():]

    return categorize(out, s, conn)


def categorize(out, s, conn):
    """Fill in description, category, subcategory and tags from the item text `s`. A category or subcategory
    already in `out` is kept. dictation.py uses this too."""
    # ---- category words (removed from the description; an explicit category wins) ----
    labels = {v["label"].lower(): k for k, v in db.CATEGORIES.items()}
    keep = []
    for w in s.split():
        lw = w.lower().strip(",.")
        cat = lw if lw in db.CATEGORIES else "beer" if lw == "beer+" else labels.get(lw)
        if cat and out["category"] in (None, cat) and not (cat == "big" and keep and keep[-1].lower() == "the"):
            out["category"] = cat
            continue
        keep.append(w)
    # ---- subcategory words (kept in the description: 'rent', 'groceries', 'flight' ...) ----
    sub_idx = _subcat_index()
    for w in keep:
        lw = w.lower().strip(",.")
        if lw in sub_idx and len(keep) > 1:
            cat, sub = sub_idx[lw]
            if out["category"] in (None, cat):
                out["category"], out["subcategory"] = cat, sub
                break
    out["description"] = " ".join(keep).strip(" ,-")

    # ---- learn from history ----
    if out["description"] and (out["category"] is None or out["subcategory"] is None):
        row = conn.execute(
            "SELECT category, subcategory, COUNT(*) n FROM transactions WHERE lower(trim(description)) = lower(?)"
            + (" AND category = ?" if out["category"] else "")
            + " GROUP BY 1, 2 ORDER BY n DESC LIMIT 1",
            (out["description"], out["category"]) if out["category"] else (out["description"],)).fetchone()
        if not row:
            row = conn.execute(
                "SELECT category, subcategory, COUNT(*) n FROM transactions WHERE lower(description) LIKE lower(?)"
                + (" AND category = ?" if out["category"] else "")
                + " GROUP BY 1, 2 ORDER BY n DESC LIMIT 1",
                (out["description"].split()[0] + "%", out["category"]) if out["category"] else (out["description"].split()[0] + "%",)).fetchone()
        if row:
            if out["category"] is None:
                out["category"] = row["category"]
            if out["subcategory"] is None and row["category"] == out["category"]:
                out["subcategory"] = row["subcategory"]
            out["notes"].append(f"from history ({row['n']} similar)")

    if out["category"] is None:
        # try the rules against each expense category; take the first specific hit
        for cat in ("food", "misc", "car", "living", "beer", "big"):
            sub, _ = rules.classify(cat, out["description"])
            if not sub.lower().startswith(("other", "restaurants", "bars", "uncategorized")):
                out["category"], out["subcategory"] = cat, sub
                out["notes"].append("from rules")
                break
    if out["category"] is None:
        out["category"] = "misc"
        out["notes"].append("no match, defaulted to Misc")
    if out["subcategory"] is None:
        sub, extra = rules.classify(out["category"], out["description"], out["tags"])
        out["subcategory"] = sub
        out["tags"] += [t for t in extra if t not in out["tags"]]
    if out["subcategory"] == "Groceries" and "groceries" not in out["tags"]:
        out["tags"].append("groceries")
    if out["amount"] is None:
        out["notes"].append("no amount found")
    return out
