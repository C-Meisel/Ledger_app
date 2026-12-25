# Ledger — local budgeting app

Everything runs on this Mac: a Python/Flask server bound to `127.0.0.1`, a SQLite file,
and a native window. Nothing is sent anywhere.

## Run
- **Double-click `Ledger.app`** (rebuild with `./make_app.sh` if you move this folder; its log is `~/Library/Logs/Ledger.log`), or
- `../.venv/bin/python desktop.py` (native window), or `../.venv/bin/python server.py` → http://127.0.0.1:5057

## Focus mode
Ledger opens in focus mode: the entry bar, this week's and this month's budget, the month's income and savings
(click an account's amount to type it in), and the month's spending by week and by category. The arrows above the entry bar
show earlier months. No tabs, so you
enter your data and get out. **⌥F** (or Settings) shows all the tabs and goes back.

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

## Dictation
Read your expenses out loud while you look through your card and bank apps, then click **Load dictation…** under the entry bar (or press **⌥D**) and load the file
(a Wispr Flow transcript or any text), paste it, or speak into the box. Ledger makes draft entries, and you add,
edit or skip each one. Nothing is saved before that, and it all happens on this Mac.

- Say a date, then the items and prices under it: `December 20th, Trader Joe's 45.20, train 8.50.`
  A date said after an item (`Taxi 18 on Friday`) is for that item only.
- Spoken prices work (`forty five twenty`), and so do fixes (`Target 30, sorry, 32`; `scratch that`).
- Drafts are marked to check first when they look like an entry you already have, or were said twice.
- What was said without a price is listed under the drafts, so you can see what was left out.

`dictation.py` does the reading; `test_dictation.py` shows what it should make of each kind of sentence.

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
