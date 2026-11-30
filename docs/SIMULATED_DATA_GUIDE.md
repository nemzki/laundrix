# Laundrix: more simulated data for the machine-learning model

## Read this first: which data does the model actually use?

Your project has **two** kinds of history, and only one of them feeds the model:

| Data | Where it lives | Used by the model? |
|---|---|---|
| `washup_laundry_shop_history.csv` imported with `flask analytics import-history` | table `historical_transactions` | **No.** Since the system-trained model, Analytics ignores it. |
| Real orders, status history, payments and disposals | tables `orders`, `order_status_history`, `payments`, `order_disposals` | **Yes.** This is the only training source. |

So this package does both jobs you asked for:

1. **The CSV is bigger.** It went from 224 to **2,227 rows** (Jan 5 to Nov 16, 2026). Your 224 original rows are kept untouched.
2. **A seed script writes simulated orders straight into the live tables**, which is the data the model really trains on.

> **Simulated means made-up.** The outcomes follow a rule I wrote (unpaid orders, first-time customers, weekend pick-ups and small orders are left behind more often). The model will find that rule, which proves your cleaning → training → prediction pipeline works end to end. It tells you **nothing** about your real customers. Everything simulated is clearly marked and can be deleted with one command.

---

## What you get

| File | New / changed | Purpose |
|---|---|---|
| `washup_laundry_shop_history.csv` | updated | 2,227 rows (224 originals + 2,003 simulated). Keep it **outside Git** (it is gitignored). |
| `scripts/generate_washup_history.py` | new | Rebuilds the extra CSV rows (repeatable, any size) |
| `app/analytics/simulation.py` | new | Builds simulated orders in memory (no database) |
| `app/analytics/seeder.py` | new | Saves them to the database, or removes them |
| `app/analytics/__init__.py` | changed | Adds `flask analytics seed-simulated` and `flask analytics purge-seeded` |
| `tests/analytics/test_seeding.py` | new | Tests for all of the above |

No migration. No new packages. The seeder uses only tables you already have.

### How simulated rows are marked (so they can never be confused with real ones)
- Order reference starts with **`SIM-`** (for example `SIM-20260915-0231`)
- Customer phone number starts with **`0999`** and the name looks like `Ana B.`
- Order notes say `SIMULATED`

### What the default run creates (1,000 orders)
About 246 customers, 2,192 order lines, 1,008 payments and 5,220 status-history rows, with order dates from early February to today. About **885** orders become usable training examples (789 picked up, 96 disposed), around **34** are still waiting for pickup (so the Predictions table has rows to score), and a few are "waiting too long with nothing recorded" (they show up under *needs review*). Your thresholds are 100 orders and 10 of each outcome, so this is roughly 9× the minimum.

---

## Step by step

### Step 0: Safety first (2 minutes)
1. Work on a branch: `git checkout -b simulated-data`
2. **Use your local database first**, not TiDB. Simulated orders show up in the Dashboard, Orders, Payments and revenue charts exactly like real ones until you purge them.
3. If you ever seed a shared or live database, take a backup first.

### Step 1: Copy the files
Copy these into your project, keeping the same paths. Replace `app/analytics/__init__.py` when asked (if you changed it since the zip, merge by hand: the only change is the block of two new commands before the last line):
```
app/analytics/simulation.py
app/analytics/seeder.py
app/analytics/__init__.py
scripts/generate_washup_history.py
tests/analytics/test_seeding.py
docs/SIMULATED_DATA_GUIDE.md
washup_laundry_shop_history.csv      (keep it OUT of Git; it contains customer first names)
```

### Step 2: Make sure the app still starts
```powershell
flask check-db
flask analytics --help
```
You should see `seed-simulated` and `purge-seeded` in the list.

### Step 3: Run the tests
```powershell
python -m pytest tests/analytics/test_seeding.py -q
python -m pytest -q
```
All should pass. (Use `python -m pytest`; plain `pytest` may not find the `app` package.)

### Step 4: Preview the seed (writes nothing)
```powershell
flask analytics seed-simulated
```
Expected (numbers can differ a little because "today" differs):
```
Database target: laundrix_db on localhost
Mode: DRY-RUN (nothing is written)
Prices from: your catalog prices
Orders: 1000  Customers: 246  Items: ~2200  Payments: ~1000  Status history rows: ~5200
Picked up: ~890   Disposed: ~96
Dry-run completed. Add --execute to save these rows.
```
"Prices from: your catalog prices" means totals use the real services, packages and add-ons from your catalog. If your catalog is empty it falls back to a built-in price list.

### Step 5: Write the simulated orders
```powershell
flask analytics seed-simulated --execute --train
```
- It saves everything in **one transaction**: either all of it is written or none of it.
- `--train` trains the model straight after. Without it, the model trains automatically the first time an admin opens Analytics, or you can run `flask analytics train`.
- Want a different size? `--orders 2000` (100 to 5,000), `--span-days 365`, and `--seed 7` for a different random draw. The same seed always gives the same data.
- **Seeding TiDB (remote):** the command refuses unless you add `--allow-remote`. That is on purpose. Expect several minutes because each order is a few round trips to the cloud.

### Step 6: Train and check the result
```powershell
flask analytics train
```
Expected shape of the output:
```
Model version 1 trained and set as the active model.
Confirmed orders used: ~885 (disposed: ~96), ready dates 2026-02-... to 2026-10-...
Test on the newest ~222 orders (~29 disposed): accuracy ~0.76, precision ~0.30, recall ~0.62, ROC-AUC ~0.83.
```
ROC-AUC between **0.70 and 0.85** is expected, and anything above 0.60 passes your reliability rule. It is deliberately not near 1.0: the data contains randomness the model cannot explain, like real life.

### Step 7: Look at it in the app
Run `flask run`, sign in as admin, and open **Analytics & Reports**:
- Model status says **Trained**, with the training count and the four metrics.
- The Predictions table lists the waiting orders with **risk scores and bands**.
- A few orders waiting more than 30 days with nothing recorded show as **needs review**. Press *Mark disposed* on one to see the real workflow.
- Dashboard, Orders and Payments now contain `SIM-` orders. That is expected.

### Step 8: Optional, put the bigger CSV in the database too
This fills the older `historical_transactions` table. It is useful for your own exploration or thesis tables, but the current model does not read it.
```powershell
flask analytics import-history --file ".\washup_laundry_shop_history.csv"             # dry-run
flask analytics import-history --file ".\washup_laundry_shop_history.csv" --execute
```
Expected if you imported the 224-row file before **under the same file name**: `CSV rows: 2227`, `New records: 2003`, `Identical records skipped: 224`. If you used `--source SOMETHING` before, pass the same `--source` again or you will get a second copy of the 224 rows.

To rebuild or resize the CSV rows later: `python scripts/generate_washup_history.py --file washup_laundry_shop_history.csv --per-day 10` (rows dated 2026-09-11 or later are never changed).

### Step 9: Remove the simulated data when you are done
```powershell
flask analytics purge-seeded                          # shows the counts only
flask analytics purge-seeded --execute --reset-model  # deletes SIM- orders/customers and switches off the model trained on them
```
It deletes only `SIM-` orders (with their items, history, payments and disposals) and `0999` customers that have no remaining orders. Real data is never touched. Use `--reset-model` so the Analytics page does not keep scoring with a model that learned from simulated data; it retrains by itself once enough real orders exist.

### Step 10: Commit
```powershell
git status                      # the CSV must NOT be listed
git add app/analytics/simulation.py app/analytics/seeder.py app/analytics/__init__.py scripts/generate_washup_history.py tests/analytics/test_seeding.py docs/SIMULATED_DATA_GUIDE.md
git commit -m "Add simulated data generator and seeding commands for the unclaimed-order model"
```

---

## Tuning the simulation

Open `app/analytics/simulation.py`. The "rule" is the block of constants near the top:

| Constant | Effect |
|---|---|
| `BASE` | Overall disposal rate. Raise it (for example `-2.2`) for more disposed orders. |
| `PAY_LATER`, `PARTIAL` | How much unpaid orders raise the risk |
| `PER_EARLIER_ORDER` | How much loyal regulars lower the risk |
| `WEEKEND_READY` | Extra risk when ready on a weekend |
| `NOISE_SD` | Randomness. Higher means a lower, more "realistic" AUC. |

Change a number, `purge-seeded --execute`, then seed again.

## Things to know
- **Audit log:** the seeder does not write audit entries, and audit rows can never be deleted. Nothing needs cleaning there.
- **SMS:** no SMS records are created and no messages are sent.
- **Dashboard and exports:** simulated payments count toward revenue and appear in CSV/Excel exports until purged. Filter on the `SIM-` reference or purge first when you need real figures.
- **Disposal period:** the simulation reads `DISPOSAL_DAYS` from `app/analytics/ml/policy.py` (30), so changing the policy and re-seeding keeps them consistent.
- **Tests:** `test_seeding.py` seeds 400 orders into the in-memory test database and checks the full path: seed → train → purge → re-seed.

## Troubleshooting
| Message | Meaning / fix |
|---|---|
| `There are no active payment methods` | Add Cash under the admin Payments settings, then retry. |
| `Simulated data already exists` | Run `flask analytics purge-seeded --execute`, then seed again (this prevents doubling). |
| `This database is not on your computer` | Your `.env` points at TiDB. Switch to the local database, or add `--allow-remote` if you truly mean it. |
| `Not trained: ... not reliable` | The test slice happened to be unlucky. Try `--seed 43`, or `--orders 1500`. |
| Plain `pytest` says `No module named 'app'` | Use `python -m pytest`. |
