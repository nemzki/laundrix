"""Simulated laundry orders for developing and demonstrating the disposal-risk model.

This module is PURE: it never touches the database. It only builds plain Python dictionaries that
`app/analytics/seeder.py` writes to the database. Because it is pure it is easy to test and the
same seed always produces the same data.

HOW REALISTIC IS IT?  It is a *simulation*. Outcomes are drawn from a made-up rule (unpaid orders,
first-time customers, weekend pick-ups and low totals are more likely to be left behind). The model
will therefore "discover" that rule. That proves the pipeline works end to end; it says nothing about
your real customers. Everything created here is marked (reference starts with SIM-, contact numbers
start with 0999, notes say SIMULATED) so it can be removed again with `flask analytics purge-seeded`.
"""
import math
import random
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

SIM_PREFIX = "SIM-"            # Order.reference prefix of every simulated order
SIM_CONTACT_PREFIX = "0999"    # Customer.contact_normalized prefix of every simulated customer
SIM_NOTE = "SIMULATED - created by flask analytics seed-simulated"
SHOP_UTC_OFFSET = 8            # Asia/Manila (matches app.core.timeutil.SHOP_TZ)

# Same words as app.models.OrderStatus / PaymentKind (kept literal so this file stays import-free).
RECEIVED, PENDING, PROCESSING = "order_received", "pending_processing", "processing"
READY, RELEASED, COMPLETED = "ready_for_pickup", "picked_up", "completed"

FIRST_NAMES = (
    "Ana Bea Carlo Dino Elena Felix Gina Hans Iris Jose Karla Luis Mara Nico Olga Paolo Queenie Rico Sofia "
    "Tina Uly Vic Wendy Xander Yna Zeke Aileen Benji Carmi Darwin Eunice Francis Grace Harold Ivy Jun Kath "
    "Lorna Marlon Nena Oscar Pia Quirino Rhea Sandy Tonyo Una Vince Wilma Yvonne Zandro Abby Bong Cherry "
    "Dante Edna Fe Gerry Hazel Isko Jovy Kiko Lea Mayet Nonoy Orly Peachy Rolly Sheng Tess Urs Vera Wally"
).split()
SURNAME_INITIALS = "ABCDEFGHJKLMNPRSTVZ"

# Used only when the shop's catalog tables are empty.
FALLBACK_CATALOG = (
    {"item_type": "package", "ref_id": None, "name": "Wash, Dry & Fold", "description": "3KG-5KG", "unit": "package", "price": Decimal("135")},
    {"item_type": "package", "ref_id": None, "name": "Wash, Dry & Fold", "description": "6KG-8KG", "unit": "package", "price": Decimal("185")},
    {"item_type": "package", "ref_id": None, "name": "Comforter", "description": "Queen", "unit": "package", "price": Decimal("205")},
    {"item_type": "service", "ref_id": None, "name": "Dry only", "description": "", "unit": "load", "price": Decimal("65")},
    {"item_type": "addon", "ref_id": None, "name": "Fabric conditioner", "description": "", "unit": "unit", "price": Decimal("15")},
    {"item_type": "addon", "ref_id": None, "name": "Liquid soap", "description": "", "unit": "unit", "price": Decimal("15")},
    {"item_type": "addon", "ref_id": None, "name": "Fold", "description": "", "unit": "unit", "price": Decimal("20")},
)

# --- the made-up rule that decides who leaves laundry behind (log-odds of being disposed) -------
BASE = -2.7              # starting point: disposal is uncommon (about 1 order in 8 overall)
PAY_LATER = 2.0          # chose "pay later" and had not paid when the order became ready
PARTIAL = 1.2            # only part paid when the order became ready
PER_EARLIER_ORDER = -0.30   # regulars (capped at 8 earlier orders) almost always come back
WEEKEND_READY = 0.9      # ready on Saturday/Sunday
PER_PESO_ABOVE_300 = -0.0035  # bigger orders are collected more reliably
NOISE_SD = 0.35          # randomness the model can never explain


@dataclass(frozen=True)
class SimConfig:
    """Everything that controls one simulation run."""
    n_orders: int = 1000
    seed: int = 42
    today: object = None            # a datetime.date (the shop's local "today")
    span_days: int = 300            # how far back the first order is
    disposal_days: int = 30         # must match app.analytics.ml.policy.DISPOSAL_DAYS
    first_customer_number: int = 1  # simulated customers get contact 0999 + 7 digits from here


def _local_to_utc(moment):
    """Shop-local naive datetime -> naive UTC (the way the database stores times)."""
    return moment - timedelta(hours=SHOP_UTC_OFFSET)


def _money(value):
    return Decimal(str(value)).quantize(Decimal("0.01"))


def _pick_day_weights(rng, start, today, n):
    """n order dates between start and today; Fridays-Sundays are busier (like the real CSV)."""
    days = [start + timedelta(days=i) for i in range((today - start).days + 1)]
    weights = [{0: 0.7, 1: 1.0, 2: 0.9, 3: 1.1, 4: 1.9, 5: 2.0, 6: 1.1}[d.weekday()] for d in days]
    return sorted(rng.choices(days, weights=weights, k=n))


def _build_lines(rng, catalog):
    """1-3 main lines (package or service) plus 0-2 add-ons, as order item dictionaries."""
    mains = [c for c in catalog if c["item_type"] in ("package", "service")]
    addons = [c for c in catalog if c["item_type"] == "addon"]
    lines = []
    for entry in rng.choices(mains, weights=[3 if c["item_type"] == "package" else 1 for c in mains],
                             k=rng.choices((1, 2, 3), weights=(70, 22, 8))[0]):
        if entry["item_type"] == "package":
            quantity = rng.choices((1, 2), weights=(85, 15))[0]
        else:
            quantity = {"kg": rng.randint(3, 10), "load": rng.randint(1, 3)}.get(entry["unit"], rng.randint(1, 6))
        lines.append((entry, quantity))
    if addons:
        for entry in rng.sample(addons, k=min(len(addons), rng.choices((0, 1, 2), weights=(35, 45, 20))[0])):
            lines.append((entry, 1))
    return [
        {"item_type": e["item_type"], "ref_id": e["ref_id"], "name": e["name"], "description": e["description"] or None,
         "unit": e["unit"], "quantity": Decimal(q), "unit_price": _money(e["price"]), "line_total": _money(e["price"] * q)}
        for e, q in lines
    ]


def _risk(rng, arrangement, earlier, weekend, total, loyalty):
    """Chance (0..1) that this order is never collected, from the made-up rule above."""
    z = BASE + loyalty + rng.gauss(0, NOISE_SD)
    z += {"full": 0.0, "partial": PARTIAL, "pay_later": PAY_LATER}[arrangement]
    z += PER_EARLIER_ORDER * min(earlier, 8)
    z += WEEKEND_READY if weekend else 0.0
    z += PER_PESO_ABOVE_300 * (float(total) - 300.0)
    return 1.0 / (1.0 + math.exp(-z))


def generate_orders(config, catalog=None, payment_methods=("cash", "gcash")):
    """Build `config.n_orders` simulated orders. Returns (orders, customers).

    customers: list of {"name", "contact"} dicts, indexed by an order's "customer_index".
    orders: list of dicts with everything the seeder needs (times are naive UTC).
    """
    catalog = list(catalog) if catalog else list(FALLBACK_CATALOG)
    payment_methods = tuple(payment_methods) or ("cash",)
    rng = random.Random(config.seed)
    today = config.today
    now_local = datetime(today.year, today.month, today.day, 17, 0)
    start = today - timedelta(days=config.span_days)
    dates = _pick_day_weights(rng, start, today, config.n_orders)

    customers, visits, loyalty, orders = [], [], [], []
    for n, day in enumerate(dates, start=1):
        p_new = 0.35 if len(customers) < 20 else min(0.40, max(0.12, 0.40 - len(customers) / (config.n_orders * 0.9)))
        if not customers or rng.random() < p_new:
            number = config.first_customer_number + len(customers)
            customers.append({"name": f"{rng.choice(FIRST_NAMES)} {rng.choice(SURNAME_INITIALS)}.",
                              "contact": f"{SIM_CONTACT_PREFIX}{number:07d}"})
            visits.append(0)
            loyalty.append(rng.gauss(0, 0.5))
            idx = len(customers) - 1
        else:
            idx = rng.choices(range(len(customers)), weights=[v + 1 for v in visits])[0]
        earlier = visits[idx]
        visits[idx] += 1

        # ---- the order itself
        created = datetime(day.year, day.month, day.day, rng.randint(8, 18), rng.randint(0, 59))
        created = min(created, now_local - timedelta(minutes=rng.randint(5, 120)))   # nothing is created in the future
        lines = _build_lines(rng, catalog)
        total = sum((line["line_total"] for line in lines), Decimal("0"))
        arrangement = rng.choices(("full", "partial", "pay_later"), weights=(60, 10, 30))[0]

        # ---- progress through the workflow (all shop-local times)
        pending = created + timedelta(minutes=rng.randint(10, 60))
        processing = pending + timedelta(hours=rng.randint(1, 5))
        delay = rng.choices((0, 1, 2), weights=(45, 40, 15))[0]
        ready = created + timedelta(days=delay, hours=rng.randint(3, 8))
        ready = max(ready, processing + timedelta(hours=1))
        weekend = ready.weekday() >= 5

        disposed_p = _risk(rng, arrangement, earlier, weekend, total, loyalty[idx])
        will_dispose = rng.random() < disposed_p
        picked = disposed_at = None
        if will_dispose:
            disposed_at = ready + timedelta(days=config.disposal_days + rng.randint(0, 6), hours=rng.randint(-2, 3))
            if rng.random() < 0.04:                     # shop forgot to record it -> "needs review"
                disposed_at = None
        else:
            wait = rng.choices(("fast", "mid", "late"), weights=(50, 35, 15))[0]
            days = {"fast": rng.randint(0, 1), "mid": rng.randint(2, 7), "late": rng.randint(8, config.disposal_days - 5)}[wait]
            picked = ready + timedelta(days=days, hours=rng.randint(0, 5), minutes=rng.randint(0, 59))
        if picked is not None and picked > now_local:
            picked = None                                   # not collected YET
        if disposed_at is not None and disposed_at > now_local:
            disposed_at = None                              # not disposed YET

        # ---- history rows that actually happened by "now"
        steps = [(None, RECEIVED, created), (RECEIVED, PENDING, pending), (PENDING, PROCESSING, processing),
                 (PROCESSING, READY, ready)]
        if picked is not None:
            steps.append((READY, RELEASED, picked))
            if rng.random() < 0.45:
                steps.append((RELEASED, COMPLETED, picked + timedelta(minutes=rng.randint(20, 180))))
        steps = [s for s in steps if s[2] <= now_local]
        status = steps[-1][1]

        # ---- payments (cash or e-wallet), only those dated before "now"
        method = lambda: rng.choices(payment_methods, weights=[65] + [35 / max(1, len(payment_methods) - 1)] * (len(payment_methods) - 1))[0]
        payments = []
        if arrangement == "full":
            payments.append((created, total))
        elif arrangement == "partial":
            payments.append((created, _money(total / 2)))
        if picked is not None and arrangement != "full":
            payments.append((picked, total - sum((p[1] for p in payments), Decimal("0"))))
        payments = [{"paid_at": _local_to_utc(when), "amount": amount, "method_code": method()}
                    for when, amount in payments if when <= now_local and amount > 0]

        orders.append({
            "reference": f"{SIM_PREFIX}{day:%Y%m%d}-{n:04d}", "customer_index": idx,
            "created_at": _local_to_utc(created), "status": status, "arrangement": arrangement,
            "items": lines, "total": total, "payments": payments,
            "history": [(a, b, _local_to_utc(t)) for a, b, t in steps],
            "disposed_at": _local_to_utc(disposed_at) if disposed_at else None,
        })
    return orders, customers
