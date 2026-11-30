"""Grow washup_laundry_shop_history.csv with more SIMULATED past orders.

Run from the project folder (nothing needs to be installed):

    python scripts/generate_washup_history.py --file washup_laundry_shop_history.csv

What it does
  * keeps every row dated 2026-09-11 or later EXACTLY as it is (your original 224 rows),
  * regenerates everything before that date: simulated rows for the months before September,
  * writes the file in the same format (UTF-8 with BOM, Windows line breaks, same 15 columns),
  * marks every new row  Status Source = simulated.

Re-running it is safe: the earlier rows are rebuilt from the same --seed, so you get the same file.
The old importer (`flask analytics import-history`) treats the kept rows as "skipped" and adds the new ones.
"""
import argparse
import csv
import random
import sys
from datetime import date, timedelta
from pathlib import Path

COLUMNS = ["Date", "No", "Name", "Kilo/Gram", "Fold", "Liquid Soap", "Surf/Downy", "Load Amount",
           "Total Amount", "Payment Status", "Ready Date", "Status", "Claimed Date", "Disposed Date", "Status Source"]
KEEP_FROM = date(2026, 9, 11)          # rows on/after this day are your original rows and are never touched
DISPOSE_AFTER_DAYS = 14                # the original rows were all disposed exactly 14 days after ready

EXTRA_NAMES = ("Aira Bernie Cedric Dolly Ervin Faye Glen Hera Ivan Jessa Kent Lyka Migs Nika Omar Pauline Quincy "
               "Ronnie Shiela Tom Uma Vanessa Wency Yuri Zia Alden Bianca Cyril Donna Emil Fritz Gwen Hugo Ina "
               "Jomar Kyla Leo Mica Neil Ofel Pearl Rafa Sean Trisha Ulysses Vilma Warren Xyra Yasmin Zoe").split()

# (label, weight, [(total, weight), ...]) -- copied from how the original rows look
BASKETS = (
    ("8 kls", 71, ((185, 96), (155, 1), (200, 2), (205, 1))),
    ("Comp.", 20, ((205, 60), (185, 38), (200, 2))),
    ("Dry only", 7, ((85, 28), (65, 14), (80, 14), (50, 7), (130, 7), (150, 7), (170, 7), (185, 16))),
    ("7 kls", 1, ((185, 1),)),
    ("5 kls", 1, ((185, 1),)),
)


def read_original(path):
    """Rows on/after KEEP_FROM exactly as written (as lists of strings), plus the customer names used."""
    kept = []
    with open(path, "r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.reader(handle)
        header = next(reader)
        if header != COLUMNS:
            sys.exit(f"Unexpected columns in {path}:\n{header}")
        for row in reader:
            if row and date.fromisoformat(row[0]) >= KEEP_FROM:
                kept.append(row)
    if not kept:
        sys.exit(f"No rows dated {KEEP_FROM} or later found in {path}. Refusing to continue.")
    return kept


def build_rows(original, seed, start, orders_per_day):
    """Simulated rows for every day from `start` up to the day before KEEP_FROM."""
    rng = random.Random(seed)
    names = {}
    for row in original:
        names[row[2]] = names.get(row[2], 0) + 1
    pool = list(names) + EXTRA_NAMES
    weights = [names.get(n, 0) + 1 for n in pool]
    seen = {}                                   # how many earlier orders each customer has

    rows, day = [], start
    while day < KEEP_FROM:
        busy = {0: 0.6, 1: 0.9, 2: 0.8, 3: 1.0, 4: 1.9, 5: 2.1, 6: 0.9}[day.weekday()]
        count = max(0, round(rng.gauss(orders_per_day * busy, 2.0)))
        for number in range(1, count + 1):
            name = rng.choices(pool, weights=weights)[0]
            earlier = seen.get(name.lower(), 0)
            seen[name.lower()] = earlier + 1
            shown = name
            if rng.random() < 0.03:             # a little real-life messiness the cleaning step can normalise
                shown = rng.choice((name.upper(), name.lower()))
            label, _w, totals = rng.choices(BASKETS, weights=[b[1] for b in BASKETS])[0]
            total = rng.choices([t for t, _ in totals], weights=[w for _, w in totals])[0]

            ready = day + timedelta(days=rng.choices((0, 1, 2), weights=(45, 40, 15))[0])
            unpaid = rng.random() < 0.20
            # chance the order is never collected: unpaid, first-time customers and weekend-ready orders risk more
            z = -2.9 + (1.9 if unpaid else 0) + (0.7 if earlier == 0 else 0) + (0.4 if ready.weekday() >= 5 else 0)
            z -= 0.12 * min(earlier, 8)
            disposed = rng.random() < 1 / (1 + 2.718281828 ** -z)
            claimed = disposed_on = ""
            if disposed:
                disposed_on = (ready + timedelta(days=DISPOSE_AFTER_DAYS)).isoformat()
            else:
                wait = rng.choices(("fast", "mid", "late"), weights=(50, 35, 15))[0]
                days = {"fast": rng.randint(0, 1), "mid": rng.randint(2, 5), "late": rng.randint(6, 13)}[wait]
                claimed = (ready + timedelta(days=days)).isoformat()
            rows.append([day.isoformat(), str(number), shown, label, "20", "15", "15", "135", str(total),
                         "unpaid" if unpaid else "paid", ready.isoformat(), "disposed" if disposed else "claimed",
                         claimed, disposed_on, "simulated"])
        day += timedelta(days=1)
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--file", default="washup_laundry_shop_history.csv", help="the CSV to grow (updated in place)")
    parser.add_argument("--start", default="2026-01-05", help="first day to simulate (YYYY-MM-DD)")
    parser.add_argument("--per-day", type=float, default=7.0, help="average orders per day (your real CSV: about 7)")
    parser.add_argument("--seed", type=int, default=2026)
    args = parser.parse_args()

    path = Path(args.file)
    original = read_original(path)
    new_rows = build_rows(original, args.seed, date.fromisoformat(args.start), args.per_day)
    all_rows = sorted(new_rows + original, key=lambda r: (r[0], int(r[1])))

    with open(path, "w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\r\n")
        writer.writerow(COLUMNS)
        writer.writerows(all_rows)

    disposed = sum(1 for r in all_rows if r[11] == "disposed")
    print(f"Wrote {len(all_rows)} rows to {path}: kept {len(original)} original, generated {len(new_rows)} simulated.")
    print(f"Dates {all_rows[0][0]} to {all_rows[-1][0]}; disposed {disposed}; "
          f"claimed {sum(1 for r in all_rows if r[11] == 'claimed')}; waiting {sum(1 for r in all_rows if r[11] == 'unclaimed')}.")


if __name__ == "__main__":
    main()
