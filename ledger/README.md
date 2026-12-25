# Ledger — local budgeting app

Everything runs on this Mac: a Python/Flask server bound to `127.0.0.1`, a SQLite file,
and a native window. Nothing is sent anywhere.

## Run
- **Double-click `Ledger.app`** (rebuild with `./make_app.sh` if you move this folder; its log is `~/Library/Logs/Ledger.log`), or
- `../.venv/bin/python desktop.py` (native window), or `../.venv/bin/python server.py` → http://127.0.0.1:5057

## Demo mode
**Demo mode**, at the right of the hotkey bar, opens the app with a made-up person's finances, for showing
it to someone. The bar is gold while it is on. The demo is a separate server (`demo.py`) with its own temporary
folder, so it never touches `data/`. It starts fresh each time. `../.venv/bin/python demo.py` runs it alone.

## Entering spending
Type into the bar on the dashboard (press `/` from anywhere) and hit Enter:

| You type | Becomes |
|---|---|
| `Trader Joes 45.20 yesterday` | Food / Groceries, from your history |
| `MTA 3` | Misc / Transit |
| `Noodle bar $38.50 dec 9 #date-night` | Food / Restaurants, tagged |
| `flight to Lisbon 412 big trip: Lisbon 2027` | Big Expenses / Flights, trip-tagged |
| `+ Acme paycheck 2500.00 12/13` | Income |

Dates: today, yesterday, mon–sun, 12/3, dec 3, 2026-12-03. Category words (food, living, car,
misc, beer, big, philanthropy, income) override history. Everything is editable before saving
and afterwards (click any cell). Dictation: press fn twice (macOS dictation).

## Your own figures
`data/personal.json` holds pay, rent history, savings accounts, trips, first notes and local shop names.
It stays on this Mac and is never committed. Without it the app uses neutral defaults.
Copy `personal.example.json` there to start.

## Data
`data/ledger.db` (SQLite). The `ledger` view has one row per purchase / money movement:
`date, year, month, day, item, price, category, subcategory, tags, source`.
`source` points at the spreadsheet cell a row came from (e.g. `xlsx:2026:Nov!D7`) or `app`.

Re-import the spreadsheets (keeps rows you edited in the app, keeps rows added in the app):

    ../.venv/bin/python importer.py ~/Documents/Ledgers

The importer checks every month's category totals against the sheet's own `SUM` cells.
- `rules.py` — subcategory rules (merchant → subcategory). Edit and re-import.
- `trips.py` — which spreadsheet trip calculations seed the `trip:` tags, and trip lengths.
