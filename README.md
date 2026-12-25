# Ledger_app

Ledger: a cash flow app. This is a private repo containing a vibe coded app to track my expenses

It is a local budgeting app for the Mac. It runs only on your own computer and sends nothing anywhere.
See [ledger/README.md](ledger/README.md) for how to use it.

## Set up
```
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python ledger/desktop.py
```
To make a double-click app, run `ledger/make_app.sh`.

## What is not in this repo
No financial data. The database and your own figures (`ledger/data/`) stay on your computer.
`.gitignore` leaves out everything that is not listed in it.
