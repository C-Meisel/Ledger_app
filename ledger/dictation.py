"""Turn a dictation (a Wispr Flow transcript, or any plain text) into draft entries to approve one by one.

    "Chase card. December 20th, Trader Joe's 45.20, MTA three dollars. December 21st, lunch at Chipotle 14.50."

Nothing is saved here and nothing leaves this Mac: it is all pattern matching, no AI service. The app shows the
drafts with the words each one came from, and only the ones you approve are written to the ledger.

How the words are read:
  amount    $45.20 | 45 dollars | forty five twenty | twelve dollars and fifty cents | 45 (last in its phrase)
  date      today, yesterday, 2 days ago, Friday, December 20th, the 20th, 12/20. A date said before the items
            holds for all of them until the next date; one said after an item is for that item only.
  category  said as its own phrase or after "for": "Target, 30, groceries" | "30 at Target for groceries"
  fixes     "Target 30, sorry, 32" uses 32. "Scratch that" flags the entry before it.
Whatever was said but not used is returned as `unused`, so nothing disappears unseen.
"""
import datetime as dt
import re

import db
import quickentry

# ------------------------------------------------------------------ cleaning up a transcript
STAMP = r"\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?"


def clean(text):
    """Drop what a transcript file adds around the words: headings, time stamps, speaker names, links."""
    text = text.replace("\ufeff", "").replace("\r\n", "\n").replace("\u2019", "'").replace("\u2018", "'")
    text = re.sub(r"\A\s*---\n.*?\n---\n", "", text, flags=re.S)            # note properties
    out = []
    for line in text.split("\n"):
        line = line.strip()
        if (not line or re.match(r"#{1,6}\s|-{3,}$|WEBVTT|\d+$|(source|summary|date|title|duration)\s*:", line, re.I)
                or re.match(rf"{STAMP}\s*-->", line)):
            continue
        line = re.sub(rf"^\[?\(?{STAMP}\)?\]?\s*[-:]?\s+", "", line)
        line = re.sub(r"^(speaker\s*\d+|me|you)\s*:\s*", "", line, flags=re.I)
        line = re.sub(r"^([-*•]|\d+[.)])\s+(\[[ x]\]\s*)?", "", line)
        line = line.replace("**", "").replace("[...]", " ")
        if line:
            out.append(line)
    return "\n".join(out)


# ------------------------------------------------------------------ spoken numbers
ONES = {w: i for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen "
                                   "fifteen sixteen seventeen eighteen nineteen".split())}
TENS = {w: i * 10 for i, w in enumerate("twenty thirty forty fifty sixty seventy eighty ninety".split(), 2)}
ORDINALS = {w: i for i, w in enumerate("first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth "
                                       "thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth".split(), 1)}
ORDINALS["thirtieth"] = 30
_NUM = "|".join([*ONES, *TENS, "hundred", "thousand"])
NUM_RUN = re.compile(rf"(?<!7-)\b(?:a (?=hundred|thousand))?(?:{_NUM})(?:(?:[ -]+(?:and )?|[ -]+)(?:{_NUM}|oh))*\b", re.I)


def _groups(words):
    """['forty','five','twenty'] -> [45, 20]: what was said, as separate numbers."""
    out, i = [], 0
    while i < len(words):
        w = words[i]
        if w == "oh" and i + 1 < len(words) and 0 < ONES.get(words[i + 1], 99) < 10:     # "twelve oh five"
            out.append(("oh", ONES[words[i + 1]]))
            i += 2
            continue
        if w in ("hundred", "thousand"):
            mult = 100 if w == "hundred" else 1000
            n = out.pop()[1] if out else 1
            rest, used = _small(words, i + 1)
            if mult == 1000 and rest is not None and words[i + 1 + used:i + 2 + used] == ["hundred"]:
                tail, more = _small(words, i + 2 + used)
                rest, used = rest * 100 + (tail or 0), used + 1 + more
            out.append(("n", n * mult + (rest or 0)))
            i += 1 + used
            continue
        n, used = _small(words, i)
        if n is None:
            i += 1
            continue
        out.append(("n", n))
        i += used
    return out


def _small(words, i):
    """A number under 100 starting at words[i]: (value or None, words used)."""
    if i < len(words) and words[i] in TENS:
        if i + 1 < len(words) and 0 < ONES.get(words[i + 1], 0) < 10:
            return TENS[words[i]] + ONES[words[i + 1]], 2
        return TENS[words[i]], 1
    if i < len(words) and words[i] in ONES:
        return ONES[words[i]], 1
    return None, 0


def _spoken(m):
    text = m.group(0)
    g = _groups([w for w in re.split(r"[ -]+", text.lower()) if w not in ("and", "a")])
    v = [n for _, n in g]
    if len(g) == 1:       # only where a price, a date or a count of days can be, so "Five Guys" keeps its name
        after = m.string[m.end():]
        return str(v[0]) if re.match(rf"\s*(?:$|[.,;!?\n]|(?:dollars?|bucks?|cents?|days ago|and|then|at|for|from|on)\b)", after, re.I) else text
    cents = g[-1][0] == "oh" or 10 <= v[-1] <= 99
    if len(g) == 2 and cents:                               # forty five twenty -> 45.20
        return f"{v[0]}.{v[1]:02d}"
    if len(g) == 3 and v[0] < 10 and 10 <= v[1] <= 99 and cents:      # one twenty three forty five -> 123.45
        return f"{v[0] * 100 + v[1]}.{v[2]:02d}"
    return text


def numbers(text):
    text = re.sub(r"\b(?:seven[ -]eleven|7[ -]?(?:eleven|11))\b", "7-Eleven", text, flags=re.I)      # the shop
    tens = "|".join(TENS)
    text = re.sub(rf"\b({tens})[ -]({'|'.join(list(ORDINALS)[:9])})\b",
                  lambda m: _th(TENS[m[1].lower()] + ORDINALS[m[2].lower()]), text, flags=re.I)
    text = re.sub(rf"\b((?:{MONTH})\.? (?:the )?|on the |the )({'|'.join(ORDINALS)})\b",
                  lambda m: m[0] if m[1].lower() == "the " and ORDINALS[m[2].lower()] < 4 else m[1] + _th(ORDINALS[m[2].lower()]), text, flags=re.I)
    text = re.sub(rf"\b({MONTH}) ({tens}|{'|'.join(ONES)})(?:[ -]({'|'.join(list(ONES)[1:10])}))?\b(?=\s*(?:$|[,.;\n]))",
                  lambda m: f"{m[1]} {sum({**ONES, **TENS}[w.lower()] for w in m.groups()[1:] if w)}", text, flags=re.I)
    return NUM_RUN.sub(_spoken, text)


def _th(n):
    return f"{n}{'th' if 10 < n % 100 < 14 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


# ------------------------------------------------------------------ dates
MONTH = (r"jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?"
         r"|nov(?:ember)?|dec(?:ember)?")
WEEKDAY = "monday|tuesday|wednesday|thursday|friday|saturday|sunday"


def _past(y, mo, d, today):
    """This year, or last year if that would be in the future: '12/30' said on Jan 2 means last year."""
    if y:
        return dt.date(int(y) + (2000 if int(y) < 100 else 0), mo, d)
    date = dt.date(today.year, mo, d)
    return date if date <= today + dt.timedelta(days=1) else date.replace(year=today.year - 1)


def _day_of_month(d, today):
    first = today.replace(day=1)
    for _ in range(3):                      # the most recent month that had that day
        try:
            if first.replace(day=d) <= today:
                return first.replace(day=d)
        except ValueError:
            pass
        first = (first - dt.timedelta(days=1)).replace(day=1)
    raise ValueError(d)


def _month(s):
    return quickentry.MONTHS[s[:3].lower()]


_YEAR = r"(?:,? (20\d\d)\b)?"
DATES = [
    (r"(\d{4})-(\d{2})-(\d{2})", lambda m, t: dt.date(int(m[1]), int(m[2]), int(m[3]))),
    (rf"(?:(?:{WEEKDAY}),? )?({MONTH})\.? (?:the )?(\d{{1,2}})(?:st|nd|rd|th)?(?![\d.]*\d)(?! (?:dollars|bucks|cents)){_YEAR}",
     lambda m, t: _past(m[3], _month(m[1]), int(m[2]), t)),
    (rf"(?:the )?(\d{{1,2}})(?:st|nd|rd|th) of ({MONTH}){_YEAR}", lambda m, t: _past(m[3], _month(m[2]), int(m[1]), t)),
    (r"(\d{1,2})/(\d{1,2})(?:/(\d{4}|\d{2}))?", lambda m, t: _past(m[3], int(m[1]), int(m[2]), t)),
    (r"(?:the )?day before yesterday", lambda m, t: t - dt.timedelta(days=2)),
    (r"(\d{1,2}|a couple(?: of)?) days ago", lambda m, t: t - dt.timedelta(days=int(m[1]) if m[1].isdigit() else 2)),
    (r"a week ago", lambda m, t: t - dt.timedelta(days=7)),
    (r"yesterday(?: (?:morning|afternoon|evening|night))?|last night", lambda m, t: t - dt.timedelta(days=1)),
    (r"today|tonight|this (?:morning|afternoon|evening)", lambda m, t: t),
    (rf"(?<!ruby )(?:last |this |past )?({WEEKDAY})(?: (?:morning|afternoon|evening|night))?",
     lambda m, t: t - dt.timedelta(days=(t.weekday() - quickentry.DAYS.index(m[1][:3].lower())) % 7)),
    (r"the (\d{1,2})(?:st|nd|rd|th)", lambda m, t: _day_of_month(int(m[1]), t)),
]

# ------------------------------------------------------------------ amounts
_N = r"\d{1,3}(?:,\d{3})+|\d+"
AMOUNTS = [     # sure ones: they say they are money
    (rf"\$? ?({_N})(?:\.00)? (?:dollars?|bucks?),? (?:and )?(\d{{1,2}}) ?cents?", lambda m: _num(m[1]) + int(m[2]) / 100),
    (rf"\$ ?({_N}) (?:and )?(\d{{1,2}}) cents?", lambda m: _num(m[1]) + int(m[2]) / 100),
    (rf"\$? ?((?:{_N})\.\d{{1,2}})(?!\d)(?: ?(?:dollars?|bucks?|usd))?", lambda m: _num(m[1])),
    (rf"\$ ?({_N})(?![\d.]*\d)(?: ?(?:dollars?|bucks?|usd))?", lambda m: _num(m[1])),
    (rf"({_N}) (?:dollars?|bucks?|usd)(?: (?:and )?(\d\d)(?![\w.]))?", lambda m: _num(m[1]) + int(m[2] or 0) / 100),
    (r"(\d{1,2}) cents?", lambda m: int(m[1]) / 100),
]
# a bare whole number counts only at the end of its phrase or before at/for/from: not "2 coffees", not "Pier 1 imports"
BARE = re.compile(rf"(?<![\w.\-/])({_N})(?= *$| *\x02| +(?:at|for|from|on)\b)")


def _num(s):
    return float(s.replace(",", ""))


# ------------------------------------------------------------------ words around the item
FILLER = re.compile(r"\b(?:u+h+m*|u+m+|e+r+m?|hmm+|mhm|you know|let's see|let me see|kind of|sort of|i guess|basically)\b,?", re.I)
LEAD = re.compile(r"^(?:(?:and|then|next|also|plus|okay|ok|so|alright|all right|well|like|now|yeah|yep|there's|there is|there was|"
                  r"we have|we've got|i have|i've got|i got|i bought|i spent|i paid|spent|paid|bought|it was|it's|that was|that's|"
                  r"was|is|for|at|from|on|to|of|a|an|another|charge|purchase|transaction)\b[ ,:]*)+", re.I)
TRAIL = re.compile(r"(?:[ ,:\-]+(?:and|then|for|at|from|on|was|is|it was|that was|cost|costs|cost me|came to|comes to|of|like|a|an|the|to))+$", re.I)
CARD = re.compile(r"^(?:(?:this is|looking at|look at|going to|moving to|moving on to|switching to|opening|starting with|here's|in|with|on|now)\s+)*"
                  r"(?:(?:my|the|from|on)\s+)*(?:(?:amex|american express|chase|venmo|apple|debit|credit|checking|visa|mastercard|"
                  r"discover|citi|capital one|other|second|first|next)\s*)+(?:card|app|account|tab|statement|charges?|transactions?|"
                  r"\s)*$", re.I)
INCOME = re.compile(r"\b(?:refund(?:ed)?|reimburse(?:d|ment)|paycheck|got paid|paid me|venmo(?:e)?d me|sent me|cash ?back)\b", re.I)
FIX = re.compile(r"^(?:sorry|actually|no|wait|i mean|make that|correction|i meant|oops|rather|\W)+$", re.I)
SCRATCH = re.compile(r"\b(?:scratch that|delete that|never ?mind|forget that|ignore that)\b", re.I)


def _hint(words):
    """(category, subcategory or None) if the words are nothing but a category name."""
    w = words.lower().strip(" .,!?")
    w = re.sub(r"^(?:for|under|in|as|that's|it's|category|the|a|some)\s+", "", w)
    for k, v in db.CATEGORIES.items():
        if w in (k, v["label"].lower()):
            return k, None
    sub = quickentry._subcat_index().get(w)
    if sub:
        return sub
    for k, v in db.CATEGORIES.items():
        if w in v["words"]:
            return k, None
    return None


def _norm(s):
    return re.sub(r"[^a-z0-9]+", " ", s.lower().replace("'", "")).strip()


# ------------------------------------------------------------------ reading the phrases
class _Reader:
    def __init__(self, today, marks, leading):
        self.today, self.marks, self.leading = today, marks, leading
        self.entries, self.unused = [], []
        self.date = None            # said before the items: holds until the next one
        self.names = []             # said, still without an amount
        self.pending_date = None    # said with one of those names
        self.cur = None

    def drop_names(self, keep=0):
        while len(self.names) > keep:
            self.unused.append(self.names.pop(0))

    def add(self, name, amount, heard, own_date=None):
        self.cur = {"name": name, "amount": amount, "date": own_date or self.date, "hint": None, "heard": [heard], "notes": [], "flag": False}
        self.entries.append(self.cur)

    def on_date(self, d, alone, said_on, hard, last, heard):
        """A date with no item before it in its phrase. Said right after an item ("Target, 30, on Friday", or the
        last words of the sentence), it is that item's; otherwise it holds for the items that follow."""
        if alone and self.cur and not self.names and not hard and (said_on or last or not self.leading):
            self.cur["date"] = d
            self.cur["heard"].append(heard)
        else:
            self.date = d

    def phrase(self, text, hard, last):
        """One phrase (between commas and full stops), with \x01n\x02 standing for dates and \x03n\x02 for amounts."""
        heard = self.plain(text)
        if SCRATCH.search(text):
            if self.cur:
                self.cur.update(flag=True, notes=self.cur["notes"] + ["you said “scratch that”"])
            self.names.clear()
            text = SCRATCH.sub(" ", text)
        own = None
        m = re.search(r"\x01(\d+)\x02", text)
        if m:
            d, before, after = self.marks[int(m[1])], text[:m.start()], text[m.end():]
            words_before = LEAD.sub("", self.strip_marks(before).strip() + " ").strip(" ,.")
            said_on = bool(re.search(r"\bon\s*$", before, re.I))
            has_amount = "\x03" in text or BARE.search(self.strip_dates(text))
            if words_before and has_amount:
                own = d                                          # "Target yesterday 30" | "Target 30 on Friday"
            elif words_before and not has_amount:
                own = d
                self.pending_date = d                            # "Target on Friday, 30"
            elif has_amount and "\x03" in before:
                own = d                                          # "$30 yesterday at Target"
            else:
                self.on_date(d, not has_amount and not after.strip(" ,"), said_on, hard, last, heard)
            text = re.sub(r"\bon\s*$", " ", before, flags=re.I) + " " + after
            text = re.sub(r"\x01\d+\x02", " ", text)
        am = list(re.finditer(r"\x03(\d+)\x02", text))
        if am:
            m = am[-1]
            amount, words = self.marks[int(m[1])], (text[:m.start()], text[m.end():])
        else:
            bare = list(BARE.finditer(text))
            m = bare[-1] if bare else None
            amount, words = (_num(m[1]), (text[:m.start()], text[m.end():])) if m else (None, (text, ""))
        before, after = (re.sub(r"\s+", " ", self.strip_marks(w)).strip(" ,.;:!?-") for w in words)

        if amount is None:
            words = before
            if not words or not TRAIL.sub("", LEAD.sub("", words + " ")).strip(" ,"):
                return
            hint = _hint(words)
            if hint and self.cur and not self.cur["hint"] and not self.names and self.cur["name"]:
                self.cur["hint"], self.cur["hint_from"] = hint, words
                self.cur["heard"].append(heard)
            elif self.cur and not self.cur["name"] and not hard:         # "45.20, Trader Joe's"
                self.cur["name"] = words
                self.cur["heard"].append(heard)
            else:
                if hard:
                    self.drop_names()
                self.names.append(words)
            return

        # an amount: which words name it?
        name = before
        said_name = " ".join([*self.names, name]).strip()
        if said_name and FIX.match(said_name + " ") and not after and self.cur:           # "sorry, 32"
            self.names.clear()
            self.cur["notes"].append(f"changed from {self.cur['amount']:.2f} to {amount:.2f} as you said")
            self.cur["amount"] = amount
            self.cur["heard"].append(heard)
            return
        hint, m = None, re.search(r"^(.*?)\b(?:for|under|as)\s+([\w &+]+)$", after, re.I)
        if m and _hint(m[2]):
            hint, after = _hint(m[2]), m[1].strip()
        name_core = TRAIL.sub("", " " + LEAD.sub("", name + " ").strip(" ,")).strip()
        if not name_core and self.names:
            name_core = self.names.pop()
            if _hint(name_core) and self.names:                 # "Target, groceries, 30"
                hint, name_core = _hint(name_core), self.names.pop()
            heard = f"{name_core}, {heard}"
        elif not name_core and not after and self.cur and self.cur.get("hint_from") and not hard:      # "..., rent, 1200"
            name_core = self.cur.pop("hint_from")
            self.cur["hint"] = None
            self.cur["heard"].pop()
            heard = f"{name_core}, {heard}"
        name = " ".join(x for x in (name_core, after) if x)
        self.drop_names()
        self.add(name, amount, heard, own or self.pending_date)
        self.pending_date = None
        self.cur["hint"] = hint

    def strip_dates(self, s):
        return re.sub(r"\s*(?:\bon )?\x01\d+\x02\s*", " ", s).strip()

    def strip_marks(self, s):
        return re.sub(r"[\x01\x03]\d+\x02|\x04", " ", s)

    def plain(self, s):
        return re.sub(r"\s+", " ", re.sub(r"[\x01\x03](\d+)\x02", lambda m: self.marks[-1 - int(m[1])], s.replace("\x04", ""))).strip(" ,;")


def _has_amount(s):
    return "\x03" in s or bool(BARE.search(re.sub(r"\s*(?:\bon )?\x01\d+\x02\s*", " ", s).strip()))


def _split(text, leading):
    """Phrases as (text, hard, last): hard = first after a full stop or a new line, last = the last before one.
    A phrase holds one amount at most."""
    out = []
    for sentence in re.split(r"[.!?;]+(?=\s|$)|\n+", text):
        ps = []
        sentence = re.sub(r"(\x02)\s+(?:and then|and|plus|then)\s+", r"\1, ", sentence)
        for part in re.split(r"\s*,(?!\d)\s*(?:and then\b|then\b|and\b|next\b)?|\s+and then\s+|\s+(?:-|\u2013|\u2014)\s+", sentence):
            ps += [p for p in _one_amount_each(part, leading) if p.strip()]
        out += [(p, i == 0, i == len(ps) - 1) for i, p in enumerate(ps)]
    return out


def _one_amount_each(part, leading):
    """Cut a run said without a pause: "Target 45 Chipotle 12", "$9 on tacos and $4 on coffee"."""
    for m in re.finditer(r"\s*(?:\bon )?\x01\d+\x02", part, re.I):         # a date between two items with prices
        if _has_amount(part[:m.start()]) and _has_amount(part[m.end():]):
            cut = m.start() if leading else m.end()
            return _one_amount_each(part[:cut], leading) + _one_amount_each(part[cut:], leading)
    price_first = re.match(r"\W*\x03", LEAD.sub("", part.strip() + " "))
    if part.count("\x03") < 2:
        m = re.match(r"(.*\x03\d+\x02)(\s+(?!at\b|for\b|from\b|on\b)[^\x03]*\w[^\x03]*)$", part)
        return [m[1], m[2]] if m and not price_first and _has_amount(m[2]) else [part]
    for m in re.finditer(r"\s+(?:and|plus|then)\s+", part):
        left, right = part[:m.start()], part[m.end():]
        if "\x03" in left and "\x03" in right and (price_first or re.match(r"\x03", right) or re.search(r"\x03\d+\x02\s+(?:at|on|for|from)\b", left)):
            return _one_amount_each(left, leading) + _one_amount_each(right, leading)
    if price_first:
        return re.split(r"(?=\x03)", part)
    return re.split(r"(?<=\x04)", re.sub(r"(\x03\d+\x02)(?=\s+(?!at\b|for\b|from\b|on\b|\x01)\S)", "\\1\x04", part))


def read(text, today):
    """The entries said, before categories: ([{name, amount, date, hint, heard, notes, flag}], [unused words])."""
    s = numbers(FILLER.sub(" ", clean(text)))
    s = re.sub(rf"\b({MONTH})\.(?= \d)", r"\1", s, flags=re.I)
    s = re.sub(r"\b(Dr|St|Mr|Mrs|Ms|Mt|Ft)\.(?= [A-Z])", r"\1", s)            # not the end of a sentence
    vals, said = [], []

    def mark(rx, fn, sign):
        def sub(m):
            try:
                v = fn(m)
            except ValueError:
                return m[0]
            vals.append(v)
            said.append(m[0].strip())
            return f" {sign}{len(vals) - 1}\x02 " if m[0][-1:] != "\n" else m[0]
        return re.sub(rx, sub, s, flags=re.I)

    for rx, fn in DATES:
        s = mark(rf"(?<![\w$.\x01])(?:{rx})(?![\w])(?!\.\d)", lambda m, fn=fn: fn(m, today), "\x01")
    for rx, fn in AMOUNTS:
        s = mark(rf"(?<![\w.\-\x01\x03])(?:{rx})(?!\w)", fn, "\x03")
    first_date, first_amount = s.find("\x01"), re.search(r"\x03|\d(?!\d*\x02)", s)
    leading = first_date >= 0 and (not first_amount or first_date < first_amount.start())
    s = re.sub(r"(\x02) +(?=[,.;!?\n])", r"\1", s)
    r = _Reader(today, vals + said[::-1], leading)
    for phrase in _split(s, leading):
        r.phrase(*phrase)
    r.drop_names()
    unused = [u.strip() for u in r.unused if len(u.strip()) > 2 and not CARD.match(u.strip())]
    return r.entries, unused


# ------------------------------------------------------------------ item names and categories
def _known(conn):
    """{normalized item name: how you usually write it}, the most used spelling winning."""
    rows = conn.execute("SELECT trim(description) d, COUNT(*) n FROM transactions WHERE trim(description) != '' GROUP BY 1 ORDER BY n").fetchall()
    return {_norm(r["d"]): r["d"] for r in rows}


def _item(name, known):
    name = TRAIL.sub("", " " + LEAD.sub("", name.strip(" ,.") + " ").strip()).strip(" ,.")
    tries = [name] + [name[m.end():] for m in re.finditer(r"\b(?:at|from)\s+", name, re.I)]
    for t in tries:
        if _norm(t) in known:
            return known[_norm(t)], name
    return (name[:1].upper() + name[1:], name)


def drafts(text, conn, today=None):
    """{"drafts": [...], "unused": [...]}: what the app shows for review. Writes nothing."""
    today = today or dt.date.today()
    entries, unused = read(text, today)
    known, out = _known(conn), []
    for e in entries:
        item, full = _item(e["name"], known)
        d = {"date": (e["date"] or today).isoformat(), "amount": round(e["amount"], 2), "category": None, "subcategory": None,
             "tags": [], "description": "", "notes": []}
        if e["hint"]:
            d["category"], d["subcategory"] = e["hint"]
        elif INCOME.search(full):
            d["category"] = "income"
        else:
            seen = conn.execute("SELECT category, subcategory FROM transactions WHERE lower(trim(description)) = lower(?) "
                                "GROUP BY 1, 2 ORDER BY COUNT(*) DESC LIMIT 1", (item,)).fetchone()
            if seen:
                d["category"], d["subcategory"] = seen["category"], seen["subcategory"]
            else:       # "Lunch at Chipotle": the first word says what it was
                m = re.match(r"(\w+) (?:at|from|in)\b", full, re.I)
                if m and _hint(m[1]):
                    d["category"], d["subcategory"] = _hint(m[1])
        d = quickentry.categorize(d, " " + item + " ", conn)
        notes = list(e["notes"])
        if not e["date"]:
            notes.append("no date heard: today")
        elif (today - e["date"]).days > 60:
            notes.append("over 60 days ago: check the date")
        elif e["date"] > today:
            notes.append("in the future: check the date")
        if not item:
            notes.append("no item name heard")
        if {"no match, defaulted to Misc", "from rules"} & set(d["notes"]):
            notes.append("new item: check the category")
        flag = e["flag"]
        twin = _twin(conn, item, d["amount"], d["date"])
        if twin:
            flag = True
            notes.append(f"may already be in: {twin['description']} {twin['amount']:.2f} on {twin['date']}")
        elif any(_norm(o["description"]) == _norm(item) and o["amount"] == d["amount"] and o["date"] == d["date"] for o in out):
            flag = True
            notes.append("said twice?")
        out.append({"description": item, "amount": d["amount"], "date": d["date"], "category": d["category"], "subcategory": d["subcategory"],
                    "tags": d["tags"], "heard": ", ".join(e["heard"]), "notes": notes, "flag": flag})
    return {"drafts": out, "unused": unused}


def _twin(conn, item, amount, date):
    """An entry already in the ledger that looks like this one: same amount, and same day or same name within 3 days."""
    day = dt.date.fromisoformat(date)
    span = [(day + dt.timedelta(days=n)).isoformat() for n in (-3, 3)]
    rows = conn.execute("SELECT description, amount, date FROM transactions WHERE date BETWEEN ? AND ? AND ABS(amount - ?) < .005", (*span, amount)).fetchall()
    return next((r for r in rows if r["date"] == date or _norm(r["description"]) == _norm(item)), None)
