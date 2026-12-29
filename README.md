# Ledger_app

Ledger: a cash flow app. I vibe coded it to track my expenses, and you are welcome to use it to track yours.

It is a local budgeting app for the Mac. It runs only on your own computer and sends nothing anywhere.
You start with an empty ledger. To look around first, click **Demo mode** at the bottom of the window, which uses made-up data.
See [ledger/README.md](ledger/README.md) for how to use it.

## Set up
You need a Mac with Python 3.
```
git clone https://github.com/C-Meisel/Ledger_app.git
cd Ledger_app
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python ledger/desktop.py
```
To make a double-click app, run `ledger/make_app.sh`.

## What is not in this repo
No financial data, mine or yours. The database and your own figures (`ledger/data/`) stay on your computer.
`.gitignore` leaves out everything that is not listed in it.

## License
MIT. See [LICENSE](LICENSE).
