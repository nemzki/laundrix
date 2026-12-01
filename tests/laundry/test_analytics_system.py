"""Analytics & Reports: system-trained model, charts and CSV export.

The test database is an in-memory SQLite that exists only while a test runs. Orders created here
exercise the real code paths; nothing is written to your real database.
Run: pytest tests/laundry/test_analytics_system.py -q
"""
import itertools
import re
from datetime import date, timedelta
from decimal import Decimal
from urllib.parse import parse_qs, urlparse

import pytest

from app.analytics import exports
from app.analytics.charts import get_chart_data, parse_period, period_bounds, reporting_period
from app.analytics.ml.policy import DISPOSAL_DAYS
from app.analytics.ml.predictions import get_waiting_orders
from app.analytics.ml.system_data import load_records, shop_today, summarize
from app.dashboard.routes import _trend
from app.extensions import db
from app.models import (
    AuditLog, Customer, HistoricalTransaction, Order, OrderDisposal, OrderItem, OrderStatus,
    OrderStatusHistory, Payment, PaymentMethod, UnclaimedModelRun,
)
from app.models.staff_credential import utcnow
from app.core.timeutil import to_local

_n = itertools.count(1)
NOT_READY = "Machine learning is not ready. More order records are needed for reliable training."


@pytest.fixture()
def method(app):
    m = PaymentMethod(code="cash", label="Cash")
    db.session.add(m)
    db.session.commit()
    return m


def make_order(*, days_ago, ready_after=1, picked_after=None, disposed=False, paid=False, total=185,
               customer_key=None, status=None, name=None, method=None):
    """One real order row with the history/payment/disposal records the system would have created."""
    n = next(_n)
    key = customer_key if customer_key is not None else n
    customer = db.session.execute(db.select(Customer).filter_by(contact_normalized=f"0917{key:07d}")).scalar_one_or_none()
    if customer is None:
        customer = Customer(full_name=f"Customer {key}", contact_number=f"0917{key:07d}",
                            contact_normalized=f"0917{key:07d}")
        db.session.add(customer)
        db.session.flush()
    created = utcnow() - timedelta(days=days_ago)
    ready = created + timedelta(days=ready_after)
    if status is None:
        status = OrderStatus.RELEASED if picked_after is not None else OrderStatus.READY
    order = Order(reference=f"T{n:06d}", customer_id=customer.id, customer_name=name or customer.full_name,
                  customer_contact=customer.contact_number, status=status, subtotal=Decimal(total),
                  total=Decimal(total), created_at=created, received_at=created, payment_arrangement="full")
    db.session.add(order)
    db.session.flush()
    db.session.add(OrderStatusHistory(order_id=order.id, to_status=OrderStatus.READY, created_at=ready))
    if picked_after is not None:
        db.session.add(OrderStatusHistory(order_id=order.id, from_status=OrderStatus.READY,
                                          to_status=OrderStatus.RELEASED,
                                          created_at=ready + timedelta(days=picked_after)))
    if disposed:
        db.session.add(OrderDisposal(order_id=order.id, disposed_at=ready + timedelta(days=15)))
    if paid and method is not None:
        db.session.add(Payment(order_id=order.id, kind="payment", method_id=method.id, method_code="cash",
                               method_label="Cash", amount=Decimal(total), paid_at=created))
    db.session.commit()
    return order


def seed_history(method, n=120):
    """Mature orders with confirmed outcomes: every 5th was disposed (and unpaid), the rest picked up."""
    for i in range(n):
        disposed = i % 5 == 0
        make_order(days_ago=200 - i, picked_after=None if disposed else 2, disposed=disposed,
                   paid=not disposed, customer_key=i % 25 + 1000, method=method)


def system_runs():
    return db.session.execute(
        db.select(UnclaimedModelRun).filter_by(data_source="system").order_by(UnclaimedModelRun.version)
    ).scalars().all()


# ------------------------------------------------------------------ machine learning
def test_not_ready_with_few_orders(app, admin_client, method):
    for i in range(5):
        make_order(days_ago=60 + i, picked_after=1, paid=True, method=method)
    html = admin_client.get("/admin/analytics/", follow_redirects=True).get_data(as_text=True)
    assert NOT_READY in html
    assert "Not ready" in html
    assert system_runs() == []


def test_trains_automatically_when_enough_confirmed_orders(app, admin_client, method):
    seed_history(method)
    make_order(days_ago=3, method=method)                      # a waiting order to score
    html = admin_client.get("/admin/analytics/", follow_redirects=True).get_data(as_text=True)
    runs = system_runs()
    assert len(runs) == 1 and runs[0].is_active
    assert runs[0].n_orders == 120 and runs[0].n_disposed == 24 and runs[0].labels_simulated is False
    assert "Trained" in html
    assert re.search(r'<th\b[^>]*>\s*Risk\s*</th>', html)
    admin_client.get("/admin/analytics/", follow_redirects=True)                      # no new data -> no retraining
    assert len(system_runs()) == 1


def test_retrains_after_enough_new_outcomes(app, admin_client, method):
    seed_history(method)
    admin_client.get("/admin/analytics/", follow_redirects=True)
    for i in range(10):
        disposed = i % 5 == 0
        make_order(days_ago=60 - i, picked_after=None if disposed else 2, disposed=disposed,
                   paid=not disposed, customer_key=i + 2000, method=method)
    admin_client.get("/admin/analytics/", follow_redirects=True)
    runs = system_runs()
    assert [r.version for r in runs] == [1, 2]
    assert [r.is_active for r in runs] == [False, True]


def test_unconfirmed_orders_are_never_training_labels(app, admin_client, method):
    seed_history(method)
    for _ in range(15):                                         # waiting 60 days, nothing recorded
        make_order(days_ago=60, method=method)
    html = admin_client.get("/admin/analytics/", follow_redirects=True).get_data(as_text=True)
    assert system_runs()[0].n_orders == 120
    assert f"waited more than {DISPOSAL_DAYS} days with no outcome recorded" in html


def test_imported_history_is_ignored(app, admin_client, method):
    for i in range(150):
        db.session.add(HistoricalTransaction(
            transaction_date=utcnow().date() - timedelta(days=200 - i), source_transaction_no=1,
            total_amount=185, import_source="x", source_row_key=f"k{i}",
            ready_date=utcnow().date() - timedelta(days=199 - i),
            outcome_status="disposed" if i % 4 == 0 else "claimed", status_source="simulated",
        ))
    db.session.commit()
    html = admin_client.get("/admin/analytics/", follow_redirects=True).get_data(as_text=True)
    assert NOT_READY in html and system_runs() == []


def test_unreliable_model_is_not_used(app, admin_client, method):
    # identical inputs for every order, so nothing can be learned: the model must not be used
    monday = shop_today() - timedelta(days=shop_today().weekday() + 7 * 30)
    for i in range(120):
        disposed = i % 5 == 0
        created = monday - timedelta(weeks=120 - i)
        make_order(days_ago=(shop_today() - created).days, picked_after=None if disposed else 2,
                   disposed=disposed, customer_key=5000 + i, method=method)
    make_order(days_ago=2, method=method)
    html = admin_client.get("/admin/analytics/", follow_redirects=True).get_data(as_text=True)
    assert system_runs() == []
    assert "Not reliable yet" in html and "<th>Risk</th>" not in html


def test_payment_after_ready_is_not_a_feature(app, method):
    seed_history(method, n=3)
    records, today = load_records()
    claimed = [r for r in records if r["outcome"] == "claimed"][0]
    assert claimed["features"][1] == 1.0                        # paid at creation, before ready
    late = make_order(days_ago=100, picked_after=2, method=None)
    db.session.add(Payment(order_id=late.id, kind="payment", method_id=method.id, method_code="cash",
                           method_label="Cash", amount=Decimal("185"), paid_at=utcnow() - timedelta(days=95)))
    db.session.commit()
    rec = [r for r in load_records()[0] if r["id"] == late.id][0]
    assert rec["features"][1] == 0.0                            # money arrived after it was ready


def test_summary_counts_only_mature_confirmed_orders(app, method):
    make_order(days_ago=60, picked_after=1, paid=True, method=method)      # claimed, mature
    make_order(days_ago=60, disposed=True, method=method)                  # disposed, mature
    make_order(days_ago=3, picked_after=1, paid=True, method=method)       # claimed but too recent
    make_order(days_ago=60, method=method)                                 # unresolved
    records, today = load_records()
    info = summarize(records, today)
    assert (info["labelled"], info["claimed"], info["disposed"], info["overdue_unresolved"]) == (2, 1, 1, 1)
    assert not info["enough"]


# ------------------------------------------------------------------ disposal action
def test_mark_disposed_and_undo(app, admin_client, staff_client, method):
    order = make_order(days_ago=3, method=method)
    assert staff_client.post(f"/admin/analytics/orders/{order.id}/dispose").status_code == 403
    assert admin_client.post(f"/admin/analytics/orders/{order.id}/dispose").status_code == 302
    assert db.session.scalar(db.select(db.func.count(OrderDisposal.id))) == 1
    assert db.session.get(Order, order.id).status == OrderStatus.READY       # Orders pages unchanged
    admin_client.post(f"/admin/analytics/orders/{order.id}/dispose")          # double click is harmless
    assert db.session.scalar(db.select(db.func.count(OrderDisposal.id))) == 1
    assert admin_client.post(f"/admin/analytics/orders/{order.id}/undo-dispose").status_code == 302
    assert db.session.scalar(db.select(db.func.count(OrderDisposal.id))) == 0


def test_disposals_page_uses_database_filters_paginates_and_undo_preserves_status(app, admin_client, staff_client):
    orders = [
        make_order(days_ago=20 + index, disposed=True, total=100 + index,
                   name="Target Customer" if index == 0 else f"Disposed Customer {index:02}")
        for index in range(17)
    ]
    page = admin_client.get("/admin/analytics/marked-as-disposed")
    page_html = page.get_data(as_text=True)
    assert page.status_code == 200
    assert "Showing 1–15 of 17 records" in page_html
    assert orders[0].reference in page_html and orders[14].reference in page_html
    assert orders[15].reference not in page_html
    for heading in ("Order", "Customer", "Marked On", "Total", "Action"):
        assert f"<th scope=\"col\">{heading}</th>" in page_html or f">{heading}</th>" in page_html

    next_page = admin_client.get("/admin/analytics/marked-as-disposed?page=2").get_data(as_text=True)
    assert "Showing 16–17 of 17 records" in next_page
    assert orders[15].reference in next_page and orders[16].reference in next_page

    searched = admin_client.get("/admin/analytics/marked-as-disposed?q=Target+Customer").get_data(as_text=True)
    assert "Showing 1–1 of 1 records" in searched
    assert "Search: Target Customer" in searched and orders[0].reference in searched

    disposed_date = to_local(orders[0].disposal.disposed_at).date().isoformat()
    date_filtered = admin_client.get(
        "/admin/analytics/marked-as-disposed",
        query_string={"from": disposed_date, "to": disposed_date},
    ).get_data(as_text=True)
    assert "Marked From: " + disposed_date in date_filtered
    assert orders[0].reference in date_filtered

    oldest_first = admin_client.get("/admin/analytics/marked-as-disposed?sort=oldest&per_page=30").get_data(as_text=True)
    assert oldest_first.index(orders[16].reference) < oldest_first.index(orders[0].reference)
    assert staff_client.get("/admin/analytics/marked-as-disposed").status_code == 403

    disposal = db.session.scalar(db.select(OrderDisposal).where(OrderDisposal.order_id == orders[0].id))
    disposal_id = disposal.id
    assert orders[0].status == OrderStatus.READY
    undo_response = admin_client.post(
        f"/admin/analytics/orders/{orders[0].id}/undo-dispose",
        data={"return_to": "disposals_page", "q": "Target Customer", "sort": "newest",
              "page": "1", "per_page": "15"},
    )
    assert undo_response.status_code == 302
    assert undo_response.location.startswith("/admin/analytics/marked-as-disposed?")
    assert db.session.get(Order, orders[0].id).status == OrderStatus.READY
    assert db.session.get(OrderDisposal, disposal_id) is None
    assert orders[0].reference in [row["reference"] for row in get_waiting_orders(None, shop_today())]


def test_only_ready_orders_can_be_marked_disposed(app, admin_client, method):
    order = make_order(days_ago=30, picked_after=1, method=method)
    admin_client.post(f"/admin/analytics/orders/{order.id}/dispose")
    assert db.session.scalar(db.select(db.func.count(OrderDisposal.id))) == 0


# ------------------------------------------------------------------ charts
def test_chart_numbers_come_from_real_orders(app, method):
    for _ in range(2):
        o = make_order(days_ago=0, paid=True, method=method, total=200)
        db.session.add(OrderItem(order_id=o.id, item_type="service", name="Wash", quantity=1, unit="load",
                                 unit_price=200, line_total=200))
    db.session.commit()
    data = get_chart_data(7)
    assert data["summary"]["orders"] == 2 and data["summary"]["revenue"] == Decimal("400.00")
    assert data["summary"]["avg_order"] == Decimal("200.00")
    assert data["services"]["labels"] == ["Wash"] and data["services"]["values"] == [2]
    assert sum(data["status"]["values"]) == 2 and len(data["orders"]["labels"]) == 7


def test_dashboard_period_boundaries_are_inclusive_shop_days_and_exclusive_at_end(app, admin_client, method):
    today = shop_today()
    first_day = today - timedelta(days=6)
    start_utc, end_exclusive_utc = period_bounds(first_day, today)
    assert to_local(start_utc).date() == first_day and to_local(start_utc).hour == 0
    assert to_local(end_exclusive_utc).date() == today + timedelta(days=1)

    included = make_order(days_ago=40, paid=True, total=120, method=method)
    excluded = make_order(days_ago=40, paid=True, total=300, method=method)
    included.created_at = start_utc
    included.payments[0].paid_at = start_utc
    excluded.created_at = end_exclusive_utc
    excluded.payments[0].paid_at = end_exclusive_utc
    db.session.commit()

    query = {"days": "7", "start": first_day.isoformat(), "end": today.isoformat()}
    response = admin_client.get("/dashboard/admin/data", query_string=query)
    assert response.status_code == 200
    data = response.json
    assert data["charts"]["summary"]["orders"] == 1
    assert data["charts"]["summary"]["revenue"] == "120.00"
    assert sum(data["charts"]["status"]["values"]) == 1  # current statuses scoped to period-created orders

    metrics = {metric["key"]: metric for metric in data["dashboard"]["metrics"]}
    order_rows = admin_client.get("/dashboard/admin/records/orders", query_string=query).get_data(as_text=True)
    assert included.reference in order_rows and excluded.reference not in order_rows
    payment_rows = admin_client.get("/dashboard/admin/records/revenue", query_string=query).get_data(as_text=True)
    assert included.reference in payment_rows and excluded.reference not in payment_rows


def test_default_and_invalid_periods_resolve_to_today(monkeypatch):
    today = date(2026, 1, 5)
    monkeypatch.setattr("app.analytics.charts.shop_today", lambda: today)
    assert [parse_period(x) for x in ("7", "30", "90", "5", "abc", None)] == [7, 30, 90, 1, 1, 1]
    assert reporting_period({}) == (today, today, {"days": "1", "start": "2026-01-05", "end": "2026-01-05"})
    assert reporting_period({"days": "30"}) == (
        date(2025, 12, 7), today, {"days": "30", "start": "2025-12-07", "end": "2026-01-05"}
    )


def test_kpi_trend_direction_zero_baselines_and_ambiguous_financial_change():
    start, end = date(2026, 11, 1), date(2026, 11, 7)
    up = _trend(120, 100, start, end)
    assert up["direction"] == "up" and up["tone"] == "positive" and up["label"] == "+20.0%"
    down = _trend(80, 100, start, end)
    assert down["direction"] == "down" and down["tone"] == "negative" and down["label"] == "−20.0%"
    assert _trend(0, 0, start, end)["label"] == "No change"
    assert _trend(1, 0, start, end)["label"] == "New"
    assert _trend(0, None)["label"] == "Insufficient comparison data"
    ambiguous = _trend(10, -10, start, end, ambiguous=True)
    assert ambiguous["direction"] == "up" and ambiguous["tone"] == "neutral"
    overall = _trend(200, None, overall=True)
    assert overall["tone"] == "neutral" and overall["label"] == "All-time total"


def test_overall_period_and_dashboard_metrics_use_real_all_time_totals(app, admin_client, method):
    current = make_order(days_ago=0, paid=True, total=200, method=method)
    result = admin_client.get("/dashboard/admin/data", query_string={"days": "overall"})
    assert result.status_code == 200
    data = result.json
    assert data["dashboard"]["filter"]["params"]["days"] == "overall"
    metrics = {metric["key"]: metric for metric in data["dashboard"]["metrics"]}
    assert metrics["period_orders"]["value"] == str(data["charts"]["summary"]["orders"])
    assert metrics["period_orders"]["trend"]["label"] == "All-time total"
    assert metrics["new_customers"]["trend"]["label"] == "All-time total"
    assert metrics["revenue"]["value"] == "₱200.00"
    assert "trend" not in metrics["owing_total"]
    assert metrics["pending"]["label"] == "Pending Processing"
    assert current.reference in admin_client.get(metrics["period_orders"]["href"]).get_data(as_text=True)
    new_customer_rows = admin_client.get(metrics["new_customers"]["href"]).get_data(as_text=True)
    assert "customers registered during Overall" in new_customer_rows
    assert "Dashboard Filter Applied" in new_customer_rows and current.customer_name in new_customer_rows


def test_dashboard_without_range_defaults_to_today(app, admin_client):
    today = shop_today().isoformat()
    response = admin_client.get("/dashboard/admin/data")
    assert response.status_code == 200
    dashboard = response.json["dashboard"]
    assert dashboard["filter"]["params"] == {"days": "1", "start": today, "end": today}
    assert dashboard["filter"]["start"] == dashboard["filter"]["end"] == today
    assert response.json["charts"]["days"] == 1
    assert len(response.json["charts"]["orders"]["labels"]) == 1


def test_page_renders_with_no_data(app, admin_client):
    html = admin_client.get("/admin/analytics/?days=90", follow_redirects=True).get_data(as_text=True)
    assert "No orders in this period." in html and NOT_READY in html


def test_dashboard_preserves_prediction_failure_and_independent_export_dates(app, admin_client, monkeypatch):
    def failed_training(records, today):
        return None, "error", "Could not train the model.", summarize(records, today)

    monkeypatch.setattr("app.analytics.services.ensure_model", failed_training)
    today = shop_today()
    response = admin_client.get("/dashboard/admin?days=custom&start=2000-01-01&end=2000-01-02&ui=jinja")
    assert response.status_code == 200
    html = response.get_data(as_text=True)
    assert "Training failed" in html and "Could not train the model." in html
    assert f'id="export-start" value="{today - timedelta(days=29)}"' in html
    assert 'name="start" value="2000-01-01"' in html
    assert 'name="dashboard_start" value="2000-01-01"' in html
    rejected = admin_client.get("/admin/analytics/export?format=invalid&dashboard_days=7")
    assert rejected.location.startswith("/dashboard/admin?days=7&start=")
    assert rejected.location.endswith("#export-heading")


def test_unified_dashboard_period_and_record_queries_match(app, admin_client, staff_client, method):
    old = make_order(days_ago=40, paid=True, method=method, total=120, name="Older client")
    db.session.get(Customer, old.customer_id).created_at = old.created_at
    current = make_order(days_ago=0, paid=True, method=method, total=200, name="Period client")
    original = old.payments[0]
    db.session.add(Payment(order_id=old.id, kind="reversal", reverses_payment_id=original.id,
                           method_id=method.id, method_code="cash", method_label="Cash",
                           amount=original.amount, paid_at=current.created_at))
    for _ in range(2):
        db.session.add(OrderItem(order_id=current.id, item_type="service", name="Wash", quantity=1,
                                 unit="load", unit_price=100, line_total=100))
    db.session.commit()
    today = shop_today().isoformat()
    for days, count in (("1", 1), ("7", 1), ("30", 1), ("90", 2), ("custom", 1)):
        start = today if days == "custom" else (shop_today() - timedelta(days=int(days) - 1)).isoformat()
        params = {"days": days, "start": start, "end": today}
        result = admin_client.get("/dashboard/admin/data", query_string=params)
        assert result.status_code == 200
        data = result.json
        metrics = {m["key"]: m for m in data["dashboard"]["metrics"]}
        for key in ("period_orders", "revenue", "owing_total"):
            query = parse_qs(urlparse(metrics[key]["href"]).query)
            assert query.get("from") == [start]
            assert query.get("to") == [today]
            assert query.get("dashboard_filter") == ["1"]
            assert query.get("dashboard_days") == [days]
            assert query.get("dashboard_start") == [start]
            assert query.get("dashboard_end") == [today]
        assert data["charts"]["summary"]["orders"] == count
        assert metrics["period_orders"]["value"] == str(count)
        assert metrics["new_customers"]["value"] == str(count)
        assert metrics["ready"]["value"] == "2"
        assert metrics["owing_count"]["value"] == "1"
        assert metrics["owing_total"]["value"] == ("\u20b1120.00" if days == "90" else "\u20b10.00")
        assert metrics["revenue"]["value"] == ("\u20b1200.00" if days == "90" else "\u20b180.00")
        trend = metrics["period_orders"]["trend"]
        previous_end = date.fromisoformat(start) - timedelta(days=1)
        previous_start = previous_end - timedelta(days=(date.fromisoformat(today) - date.fromisoformat(start)).days)
        assert trend["caption"] in ("vs. previous period", "No prior baseline")
        assert trend["detail"] == f"Compared with {previous_start.isoformat()} – {previous_end.isoformat()}"
        assert data["waiting_summary"]["count"] == 2
        assert data["charts"]["services"]["values"] == [1]
        orders = admin_client.get("/dashboard/admin/records/orders", query_string=params).get_data(as_text=True)
        assert current.reference in orders and (old.reference in orders) == (count == 2)
        assert f"<strong>{count}</strong> matching order" in orders

    ready_records = admin_client.get(metrics["ready"]["href"]).get_data(as_text=True)
    assert current.reference in ready_records and old.reference in ready_records
    assert "of <strong>2</strong> orders" in ready_records
    assert staff_client.get(metrics["ready"]["href"]).status_code == 200
    dashboard_html = admin_client.get("/dashboard/admin?ui=jinja").get_data(as_text=True)
    assert 'href="/admin/analytics/waiting-for-pickup"' in dashboard_html
    waiting_page = admin_client.get("/admin/analytics/waiting-for-pickup")
    assert waiting_page.status_code == 200
    waiting_html = waiting_page.get_data(as_text=True)
    assert "Showing 1–2 of 2 orders" in waiting_html
    for heading in ("Order", "Customer", "Ready", "Time Left", "Total", "Risk", "Action"):
        assert f"<th scope=\"col\">{heading}</th>" in waiting_html or f">{heading}</th>" in waiting_html
    no_matches = admin_client.get("/admin/analytics/waiting-for-pickup?q=no-such-customer")
    assert "No orders match your filters." in no_matches.get_data(as_text=True)
    assert "Search: no-such-customer" in no_matches.get_data(as_text=True)
    assert staff_client.get("/admin/analytics/waiting-for-pickup").status_code == 403
    customer_query = parse_qs(urlparse(metrics["new_customers"]["href"]).query)
    assert customer_query["scope"] == ["created"]
    assert customer_query["dashboard_filter"] == ["1"]
    customer_page = admin_client.get(metrics["new_customers"]["href"]).get_data(as_text=True)
    assert 'card cm-panel' in customer_page and 'class="cm-table"' in customer_page
    assert 'class="dashboard-kpi-filter active-filter-banner"' in customer_page and 'Clear Dashboard Filter' in customer_page
    payments = admin_client.get(metrics["revenue"]["href"]).get_data(as_text=True)
    assert current.reference in payments and old.reference in payments
    assert 'payment-records-table' in payments and 'class="dashboard-kpi-filter active-filter-banner"' in payments
    assert "\u20b1200.00" in payments and "-\u20b1120.00" in payments and "Reversal" in payments
    outstanding = admin_client.get(metrics["owing_total"]["href"]).get_data(as_text=True)
    assert "Outstanding Balance" in outstanding and 'class="ob-table"' in outstanding
    assert 'class="dashboard-kpi-filter active-filter-banner"' in outstanding and 'Clear Dashboard Filter' in outstanding
    service = admin_client.get("/dashboard/admin/records/service", query_string={**params, "service": "Wash"}).get_data(as_text=True)
    assert "<strong>1</strong> matching order" in service and current.reference in service
    assert admin_client.get("/dashboard/admin/data?days=custom").status_code == 400
    assert staff_client.get("/dashboard/admin/data").status_code == 403
    assert staff_client.get("/dashboard/admin/records/revenue", query_string=params).status_code == 403
    staff = staff_client.get("/dashboard/staff/data")
    assert staff.status_code == 200 and staff.json["dashboard"]["role"] == "staff"
    assert staff.json["charts"] is None and staff.json["waiting"] is None
    assert admin_client.get("/dashboard/staff/data").status_code == 403
    legacy = admin_client.get("/admin/analytics/?days=90")
    assert legacy.status_code == 302 and legacy.location.startswith("/dashboard/admin?days=90&start=")
    assert legacy.location.endswith("#business-analytics")


def test_waiting_page_paginates_and_applies_scoped_filters(app, admin_client, monkeypatch):
    today = shop_today()
    waiting = []
    for number in range(1, 18):
        score = 100 - number * 3
        waiting.append({
            "order_id": number,
            "reference": f"WAIT-{number:02}",
            "customer_name": f"Customer {number:02}",
            "ready_date": today - timedelta(days=number),
            "total": Decimal(number * 100),
            "score_percent": score,
            "band": "High" if score >= 85 else "Medium" if score >= 70 else "Low",
            "days_waiting": number,
            "days_left": DISPOSAL_DAYS - number,
        })
    monkeypatch.setattr(
        "app.analytics.routes.get_waiting_page_report",
        lambda: {"ml": {"scores_available": True}, "waiting": waiting,
                 "waiting_summary": {"count": len(waiting)}},
    )

    first_page = admin_client.get("/admin/analytics/waiting-for-pickup")
    first_html = first_page.get_data(as_text=True)
    assert first_page.status_code == 200
    assert "Showing 1–15 of 17 orders" in first_html
    assert "WAIT-01" in first_html and "WAIT-15" in first_html and "WAIT-16" not in first_html
    assert 'id="waiting-sort" name="sort"' in first_html
    assert 'value="risk_desc" selected' in first_html

    second_html = admin_client.get("/admin/analytics/waiting-for-pickup?page=2").get_data(as_text=True)
    assert "Showing 16–17 of 17 orders" in second_html
    assert "WAIT-16" in second_html and "WAIT-17" in second_html and "WAIT-01" not in second_html

    high_risk = admin_client.get("/admin/analytics/waiting-for-pickup?risk=High").get_data(as_text=True)
    assert "Showing 1–5 of 5 orders" in high_risk
    assert "Risk: High" in high_risk

    overdue_total = sum(item["days_left"] < 0 for item in waiting)
    overdue = admin_client.get("/admin/analytics/waiting-for-pickup?timing=overdue").get_data(as_text=True)
    assert f"of {overdue_total} orders" in overdue and "Time left: Past due" in overdue

    lowest_first = admin_client.get("/admin/analytics/waiting-for-pickup?sort=risk_asc").get_data(as_text=True)
    assert lowest_first.index("WAIT-17") < lowest_first.index("WAIT-16")

    searched = admin_client.get("/admin/analytics/waiting-for-pickup?q=Customer+17").get_data(as_text=True)
    assert "Showing 1–1 of 1 orders" in searched
    assert "Search: Customer 17" in searched
    assert "WAIT-17" in searched and "WAIT-16" not in searched

    no_scores = [{**item, "score_percent": None, "band": None} for item in waiting]
    monkeypatch.setattr(
        "app.analytics.routes.get_waiting_page_report",
        lambda: {"ml": {"scores_available": False}, "waiting": no_scores,
                 "waiting_summary": {"count": len(no_scores)}},
    )
    unavailable_risk = admin_client.get("/admin/analytics/waiting-for-pickup?risk=High").get_data(as_text=True)
    assert "Showing 1–15 of 17 orders" in unavailable_risk
    assert "Risk scoring unavailable" in unavailable_risk
    assert "Risk: High" not in unavailable_risk


def test_kpi_record_filters_preserve_period_and_fixed_status(app, admin_client, staff_client, method):
    complete = make_order(days_ago=2, status=OrderStatus.COMPLETED, paid=True, method=method)
    processing = make_order(days_ago=1, status=OrderStatus.PROCESSING, method=method)
    older = make_order(days_ago=40, status=OrderStatus.COMPLETED, paid=True, method=method)
    period = {"days": "7", "dashboard_days": "30"}

    orders = admin_client.get("/dashboard/admin/records/orders", query_string={
        **period, "laundry": OrderStatus.COMPLETED, "payment": "paid", "per_page": "30",
    }).get_data(as_text=True)
    assert complete.reference in orders
    assert processing.reference not in orders and older.reference not in orders
    assert "Showing 1–1 of 1 records" in orders
    assert 'name="dashboard_days" value="30"' in orders

    fixed = admin_client.get("/dashboard/admin/records/status", query_string={
        **period, "status": OrderStatus.PROCESSING, "laundry": OrderStatus.COMPLETED,
    }).get_data(as_text=True)
    assert processing.reference in fixed and complete.reference not in fixed
    assert 'name="laundry"' not in fixed

    payments = admin_client.get("/dashboard/admin/records/revenue", query_string={
        **period, "method": "cash", "kind": "payment",
    }).get_data(as_text=True)
    assert complete.reference in payments and older.reference not in payments
    assert 'name="method"' in payments and 'name="kind"' in payments
    assert staff_client.get("/orders/customers?dashboard_days=30").status_code == 403


# ------------------------------------------------------------------ CSV export
def _export(client, **params):
    today = shop_today()
    query = {"dataset": "orders", "start": (today - timedelta(days=1)).isoformat(),
             "end": (today + timedelta(days=1)).isoformat(), **params}
    return client.get("/admin/analytics/export", query_string=query)


def test_orders_csv_is_excel_friendly_and_has_no_phone_numbers(app, admin_client, method):
    order = make_order(days_ago=0, paid=True, method=method, name="Ana Cruz")
    db.session.add(OrderItem(order_id=order.id, item_type="service", name="Wash", quantity=2, unit="load",
                             unit_price=80, line_total=160))
    db.session.commit()
    resp = _export(admin_client)
    assert resp.status_code == 200
    assert resp.headers["Content-Type"].startswith("text/csv")
    assert "attachment" in resp.headers["Content-Disposition"] and "no-store" in resp.headers["Cache-Control"]
    text = resp.get_data().decode("utf-8")
    assert text.startswith("\ufeffOrder Reference,Created At,Customer Name")
    assert order.reference in text and "Ana Cruz" in text and "paid" in text.lower()
    assert "\r\n" in text and "09170000" not in text        # customer phone numbers are not exported


def test_items_and_payments_csv(app, admin_client, method):
    order = make_order(days_ago=0, paid=True, method=method)
    db.session.add(OrderItem(order_id=order.id, item_type="service", name="Fold", quantity=3, unit="kg",
                             unit_price=20, line_total=60))
    db.session.commit()
    items = _export(admin_client, dataset="items").get_data(as_text=True)
    assert "Item Name" in items and "Fold" in items
    pays = _export(admin_client, dataset="payments").get_data(as_text=True)
    assert "Payment ID" in pays and order.reference in pays and "Cash" in pays


def test_csv_neutralises_spreadsheet_formulas(app, admin_client, method):
    make_order(days_ago=0, name="=HYPERLINK(\"http://evil\")", method=method)
    text = _export(admin_client).get_data(as_text=True)
    assert "'=HYPERLINK" in text and ",=HYPERLINK" not in text


def test_export_is_admin_only_and_audited(app, admin_client, staff_client, anon_client, method):
    make_order(days_ago=0, method=method)
    assert _export(staff_client).status_code == 403
    assert _export(anon_client).status_code in (302, 401)
    assert _export(admin_client).status_code == 200
    log = db.session.execute(db.select(AuditLog).filter_by(action="export")).scalars().all()
    assert len(log) == 1 and "orders CSV" in log[0].description


def test_export_validation(app, admin_client, method, monkeypatch):
    make_order(days_ago=0, method=method)
    assert _export(admin_client, dataset="users").status_code == 404
    assert _export(admin_client, start="nope").status_code == 302
    assert _export(admin_client, start="2026-12-31", end="2026-01-01").status_code == 302
    assert _export(admin_client, start="2020-01-01", end="2026-01-01").status_code == 302
    far = (shop_today() - timedelta(days=1000)).isoformat()
    assert _export(admin_client, start=far, end=far).status_code == 302      # empty range -> message
    monkeypatch.setattr(exports, "MAX_ROWS", 0)
    preview = admin_client.get("/admin/analytics/export/preview")
    assert preview.json == {"ok": True, "rows": 1, "limit": 0, "too_many": True}
    refused = admin_client.get("/admin/analytics/export", follow_redirects=True)
    assert "please choose a shorter range or add filters" in refused.get_data(as_text=True)


def test_cell_and_range_helpers():
    assert exports.cell("=1+1") == "'=1+1" and exports.cell("-5") == "'-5" and exports.cell("@x") == "'@x"
    assert exports.cell("a\nb") == "a b" and exports.cell(None) == "" and exports.cell(Decimal("185")) == "185.00"
    assert exports.cell(Decimal("-5")) == "-5.00" and exports.cell(True) == "Yes"
    today = shop_today()
    assert exports.parse_range(None, None, today) == (today - timedelta(days=29), today)
    with pytest.raises(exports.ExportError):
        exports.parse_range("2026-02-01", "2026-01-01", today)
