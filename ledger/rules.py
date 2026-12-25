"""Subcategory rules. First match wins. Edit freely, then re-run the importer
(or POST /api/reclassify) to apply them to history.
Your own local shops, employers and so on go in data/personal.json under "rules".

Each rule: (categories it applies to or None for any expense, regex on the lowercased
description, subcategory, extra tags)
"""
import re

import personal

TRANSIT = r"\bmta\b|\bnjt\b|nj ?transit|\bpath\b|metrocard|subway ride|smart ?trip|amtrak|\btrain\b|\brail\b|\bbus\b|\bbart\b|light rail|port authority|megabus|greyhound|ferry|\bmetro\b|\bomny\b|transit"
FLIGHTS = r"\bflights?\b|airline|airways|southwest|\bunited\b(?! way)|\bdelta\b|frontier|jetblue|american airlines|\blan\b|spirit air|alaska air|air canada|ryanair|easyjet|qantas|jetstar|virgin australia"

RULES = [
    # ---- across categories ----
    # Taxes only under Misc and Big Expenses (2026-12-21: not under Food or the others)
    (("misc", "big"), r"\btax(es)?\b(?! return)|\birs\b", "Taxes", ["taxes"]),
    (("misc", "big"), FLIGHTS, "Flights", []),
    (("misc", "big"), TRANSIT, "Transit", []),
    (("misc", "big"), r"\buber\b|\blyft\b|taxi|\bcab\b|rideshare|ride share|\bola\b|\bgrab\b", "Rideshare", []),

    # ---- food ----
    (("food",), r"grocer|groc\b|trader joe|\btjs\b|whole foods|safeway|\baldi\b|costco|kroger|wegmans|sprouts|h-?e-?b\b|publix|target groc|penzey|penzys|7-?11|circle k|circel k", "Groceries", []),
    (("food",), r"coffee|caf[eé]|espresso|bakery|bagel|doughnut|donut|starbucks|dunkin|tim hortons|pastry|pasticceria|boulangerie|croissant", "Coffee & bakery", []),
    (("food",), r".", "Restaurants & takeout", []),

    # ---- living ----
    (("living",), r"rent|sublease|lease", "Rent", []),
    (("living",), r"deposit|fees?\b|application|broker|move in|moving", "Deposits & fees", []),
    (("living",), r"energy|electric|\bwater\b|\bgas\b|utility|utilities|sewage|trash", "Utilities", []),
    (("living",), r"internet|wifi|comcast|xfinity|verizon fios|spectrum|starlink", "Internet", []),
    (("living",), r"verizon|t-mobile|at&t|mint mobile|phone|visible|google fi", "Phone", []),
    (("living",), r"hostel|airbnb|hotel|lodg", "Lodging (travel)", []),
    (("living",), r"parking", "Parking", []),
    (("living",), r"renters|insurance|lemonade", "Insurance", []),
    (("living",), r".", "Other living", []),

    # ---- car ----
    (("car",), r"car purchase|down payment", "Car purchase", []),
    (("car",), r"ez ?pass|expass|e-zpass|toll", "Tolls", []),
    (("car",), r"car wash|wash", "Car wash", []),
    (("car",), r"parking|garage|meter", "Parking", []),
    (("car",), r"insurance|geico|progressive|state farm|allstate", "Insurance", []),
    (("car",), r"regist|license|dmv|title|emission|inspection", "Registration & inspection", []),
    (("car",), r"oil|tire|battery|maint|service|repair|goodyear|brake|mechanic|wiper|jiffy|alignment|bulb", "Maintenance", []),
    (("car",), r"\bgas\b|fuel|sunoco|exxon|shell|chevron|conoco|sheetz|wawa|speedway|bp\b|citgo|marathon|phillips|costco gas|valero|mobil", "Gas", []),
    (("car",), r"rental|enterprise|hertz|avis|turo", "Rental car", []),
    (("car",), r".", "Other car", []),

    # ---- misc ----
    (("misc",), r"spotify|claude|chatgpt|openai|kindle|netflix|hulu|disney|\bnyt\b|new york times|icloud|apple (music|one|tv)|youtube|patreon|substack|audible|subscription|strava|duolingo|google (one|storage)|dropbox|hbo|peacock|paramount", "Subscriptions", []),
    (("misc", "big"), r"lead climbing|boulder|climb|\bgym\b|yoga|crossfit|bouldering project", "Fitness & climbing", []),
    (("misc",), r"hair ?cut|barber|grooming|toothbrush|cvs|walgreens|rite aid|copay|contacts|dentist|dental|teeth|er visit|urgent care|medic|clinic|clinique|hospital|warby|glasses|covid|doctor|physical therap|pharmacy", "Health & personal care", []),
    (("misc", "big"), r"j ?crew|bonobos|marine layer|ll ?bean|lands end|bombas|uniqlo|patagonia|rhone|ten thousand|foot locker|on cloud|cloudsurfer|fleet feet|nordstrom|hautelook|tailor|clothes|shirt|socks?\\b|socs|pants|jacket|sweater|polo|shorts|hoodie|flannel|beanie|\\bshoes\\b", "Clothing", []),
    (("misc", "big"), r"annual fee|membership fee|experian|global entry|passport|\\bfee\\b|membership|society|license|liscense|application fee", "Fees & memberships", []),
    (("misc",), r"laundry|dry clean", "Laundry", []),
    (("misc",), r"parking", "Parking", []),
    (("misc", "big"), r"cash|atm|withdraw|taking out|money exchange|converting", "Cash & currency exchange", []),
    (("misc",), r"ski|ikon|epic|lift ticket|golf|fantasy|ff dues|dues|tour|class|gondola|gondala|race|10k|registration|hot springs|movie|cinema|concert|museum|ticket|bowling|park pass|parks pass|show|theat|game", "Recreation & events", []),
    (("misc",), r"\brei\b|patagonia|arc'?teryx|backcountry|outdoor|camping|gear|mec\b", "Outdoor gear", []),
    (("misc",), r"target|amazon|home depot|lowe'?s|kohl'?s|kmart|staples|office depot|ikea|walmart|wallmart|bed bath|hardware|container store|best buy|uniqlo|clothes|shirt|socks|usps|ups\b|fedex|post office", "Shopping & household", []),
    (("misc",), r"gift|birthday|wedding|flowers", "Gifts", []),
    (("misc",), r".", "Other misc", []),

    # ---- beer+ ----
    (("beer",), r"liquor|liquer|wine|total wine|spirits|bottle|beer store|six ?pack|\b6 ?pack", "Liquor & wine shops", []),
    (("beer",), r".", "Bars & breweries", []),

    # ---- big expenses ----
    (("big",), r"airbnb|vrbo|virbo|hotel|hyatt|marriott|hilton|lodge|hostel|inn\b", "Lodging", []),
    (("big",), r"ikon|epic pass|ski|snowboard|lift", "Ski", []),
    (("big",), r"dentist|dental|teeth|er visit|urgent care|medic|clinic|clinique|hospital|warby|glasses|covid|doctor|physical therap|pharmacy", "Health", []),
    (("big",), r"moving|uhaul|u-haul|piece of cake|movers", "Moving", []),
    (("big",), r"fine|citation|ticket \(?traffic|traffic ticket|court", "Fines", []),
    (("big",), r"bach|wedding|nye|tour|diving|dive|experience|dues|fantasy|draft|registration|marathon|race|concert|festival|tickets?\b|class|course|day pass|island", "Events & experiences", []),
    (("big",), r"gift", "Gifts", []),
    (("big",), r"rei|skis|boots?|jacket|shoes|watch|peak design|brooklinen|blanket|fleece|computer|laptop|phone|ipad|camera|bike|rope|resole|furniture|mattress", "Gear & goods", []),
    (("big",), r"rental car|enterprise|hertz|avis", "Rental car", []),
    (("big",), r".", "Other big", []),

    # ---- philanthropy ----
    (("philanthropy",), r".", "Donations", []),

    # ---- investments (savings: not spending, but they come out of the Big Things fund) ----
    *[(("invest",), a.get("match") or re.escape(a["name"].lower()), a["name"], []) for a in reversed(personal.SAVINGS_ACCOUNTS)],
    (("invest",), r".", "Other savings", []),

    # ---- income ----
    (("income",), r"tax return|tax refund|refund.*tax|irs", "Tax refunds", []),
    (("income",), r"stimulus", "Stimulus", []),
    (("income",), r"stipend|fellowship|grant", "Stipend & fellowship", []),
    (("income",), r"security deposit|deposit", "Deposits returned", []),
    (("income",), r"birthday|gift|christmas", "Gifts", []),
    (("income",), r"reimburs|venmo|zelle|splitwise|pay ?pal|refund|return", "Reimbursements & transfers", []),
    (("income",), r"payroll|paycheck|pay\b|salary|bonus|consult", "Salary & wages", []),
    (("income",), r".", "Other income", []),
]

# Your own search terms, added to the rule they belong to: {"food/Groceries": "corner shop|..."}
_EXTRA = personal.get("rules", {})
RULES = [(cats, rx + ("|" + _EXTRA[f"{cats[0]}/{sub}"] if cats and f"{cats[0]}/{sub}" in _EXTRA else ""), sub, tags)
         for cats, rx, sub, tags in RULES]

_COMPILED = [(cats, re.compile(rx, re.I), sub, tags) for cats, rx, sub, tags in RULES]


def classify(category, description, existing_tags=()):
    """Return (subcategory, extra_tags)."""
    d = (description or "").lower()
    if category == "food" and "groceries" in existing_tags:
        return "Groceries", []
    for cats, rx, sub, tags in _COMPILED:
        if cats is None and category in ("income", "philanthropy"):
            continue
        if cats is not None and category not in cats:
            continue
        if rx.search(d):
            return sub, list(tags)
    return "Uncategorized", []


def subcategories():
    out = {}
    for cats, _, sub, _ in RULES:
        for c in (cats or ("food", "living", "car", "misc", "beer", "big")):
            out.setdefault(c, [])
            if sub not in out[c]:
                out[c].append(sub)
    return out
