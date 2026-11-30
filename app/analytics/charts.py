"""Numbers for the Analytics charts. Read-only, built from real orders and payments."""
from collections import Counter, OrderedDict
from datetime import date, timedelta
from decimal import Decimal

from app.analytics.ml.system_data import shop_today
from app.core.timeutil import local_day_bounds_utc, to_local
from app.extensions import db
from app.models import Customer, Order, OrderItem, OrderStatus, Payment, PaymentKind
from app.orders.services import status_counts

PERIODS = (1, 7, 30, 90)
DEFAULT_PERIOD = 1
TOP_SERVICES = 6


def parse_period(raw):
    """Only offered periods are accepted; missing or invalid values default to Today."""
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return DEFAULT_PERIOD
    return value if value in PERIODS else DEFAULT_PERIOD


def reporting_period(args):
    """Return canonical inclusive shop-local dates and URL parameters.

    Preset-only URLs remain rolling ranges. When concrete dates are present, preserve those
    exact boundaries while retaining the selected preset label across drill-down navigation.
    """
    today = shop_today()
    raw_days = args.get("days")
    raw_start, raw_end = args.get("start"), args.get("end")
    if raw_days == "overall" and not raw_start and not raw_end:
        starts = [
            db.session.scalar(db.select(db.func.min(model.created_at)))
            for model in (Order, Customer)
        ]
        starts.append(db.session.scalar(db.select(db.func.min(Payment.paid_at))))
        dates = [to_local(value).date() for value in starts if value is not None]
        start = min(dates) if dates else today
        return start, today, {"days": "overall", "start": start.isoformat(), "end": today.isoformat()}
    if raw_days in ("custom", "overall") or raw_start or raw_end:
        try:
            if not raw_start or not raw_end:
                raise ValueError
            start = date.fromisoformat(raw_start)
            end = date.fromisoformat(raw_end)
            selected_days = (end - start).days + 1
            if end > today or selected_days < 1 or (raw_days != "overall" and selected_days > 366):
                raise ValueError
            if raw_days == "overall":
                pass
            elif raw_days != "custom":
                try:
                    preset = int(raw_days)
                except (TypeError, ValueError):
                    raise ValueError from None
                if preset not in PERIODS or selected_days != preset:
                    raise ValueError
            period_bounds(start, end)
        except (ValueError, OverflowError):
            raise ValueError("Choose an ordered date range of up to 366 days ending today or earlier.") from None
        days = "overall" if raw_days == "overall" else "custom" if raw_days == "custom" else str(preset)
        return start, end, {"days": days, "start": start.isoformat(), "end": end.isoformat()}
    days = parse_period(raw_days)
    start = today - timedelta(days=days - 1)
    return start, today, {"days": str(days), "start": start.isoformat(), "end": today.isoformat()}


def period_bounds(start, end):
    return local_day_bounds_utc(start)[0], local_day_bounds_utc(end)[1]


def daily_buckets(days, today):
    """Ordered {date: 0} for the last `days` shop days, ending today."""
    return OrderedDict((today - timedelta(days=i), 0) for i in range(days - 1, -1, -1))


def bucket_orders(created_times, days, today):
    """Orders per shop-local day. Pure function."""
    buckets = daily_buckets(days, today)
    for moment in created_times:
        day = to_local(moment).date()
        if day in buckets:
            buckets[day] += 1
    return buckets


def bucket_revenue(payment_rows, days, today):
    """Money collected per shop-local day, net of reversals. Pure function."""
    buckets = OrderedDict((d, Decimal("0.00")) for d in daily_buckets(days, today))
    for kind, amount, paid_at in payment_rows:
        day = to_local(paid_at).date()
        if day in buckets:
            buckets[day] += Decimal(amount) if kind == PaymentKind.PAYMENT else -Decimal(amount)
    return buckets


def get_chart_data(days, end=None, counts=None, status_bounds=None):
    """Collect the data for the Analytics page charts over the last `days` days.

    Counts orders per day, revenue per day (payments minus reversals), the most-used services and
    current status distribution, optionally scoped to orders created in the selected window."""
    today = end or shop_today()
    start_utc, end_utc = period_bounds(today - timedelta(days=days - 1), today)

    created = db.session.scalars(
        db.select(Order.created_at).where(Order.created_at >= start_utc, Order.created_at < end_utc)
    ).all()
    payments = db.session.execute(
        db.select(Payment.kind, Payment.amount, Payment.paid_at)
        .where(Payment.paid_at >= start_utc, Payment.paid_at < end_utc)
    ).all()
    used = db.func.count(db.distinct(OrderItem.order_id))
    services = db.session.execute(
        db.select(OrderItem.name, used.label("n"))
        .join(Order, Order.id == OrderItem.order_id)
        .where(OrderItem.item_type != "addon", Order.created_at >= start_utc, Order.created_at < end_utc)
        .group_by(OrderItem.name).order_by(used.desc(), OrderItem.name).limit(TOP_SERVICES)
    ).all()

    orders = bucket_orders(created, days, today)
    revenue = bucket_revenue(payments, days, today)
    # The integrated dashboard reports the current statuses of orders created in its selected
    # period. Standalone Analytics callers can omit status_bounds to retain the all-time view.
    counts = status_counts(status_bounds) if status_bounds is not None else (status_counts() if counts is None else counts)
    label = lambda d: f"{d:%b} {d.day}"  # noqa: E731  (e.g. "Nov 5")

    order_total = sum(orders.values())
    revenue_total = sum(revenue.values(), Decimal("0.00"))
    return {
        "days": days,
        "summary": {
            "orders": order_total,
            "revenue": revenue_total.quantize(Decimal("0.01")),
            "avg_order": (revenue_total / order_total).quantize(Decimal("0.01")) if order_total else None,
        },
        "orders": {"labels": [label(d) for d in orders], "values": list(orders.values()),
                   "keys": [d.isoformat() for d in orders]},
        "revenue": {"labels": [label(d) for d in revenue], "values": [float(v) for v in revenue.values()],
                    "keys": [d.isoformat() for d in revenue], "entries": len(payments)},
        "status": {
            "labels": [OrderStatus.LABELS[s] for s in OrderStatus.FLOW],
            "values": [counts.get(s, 0) for s in OrderStatus.FLOW],
            "keys": list(OrderStatus.FLOW),
        },
        "services": {"labels": [r.name for r in services], "values": [int(r.n) for r in services]},
    }
