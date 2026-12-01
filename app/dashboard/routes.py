"""Dashboard routes: the Admin Dashboard and the Staff Dashboard."""

from datetime import timedelta
from decimal import Decimal, ROUND_HALF_UP

from flask import abort, jsonify, make_response, render_template, request, url_for
from flask_login import current_user, login_required
from sqlalchemy.orm import joinedload, selectinload

from app.analytics import exports
from app.analytics.charts import PERIODS, get_chart_data, period_bounds, reporting_period
from app.analytics.ml.system_data import shop_today
from app.analytics.services import get_analytics_report, refresh_monitoring
from app.core.decorators import role_required
from app.dashboard import bp
from app.extensions import db
from app.core.filters import peso
from app.models import Customer, Order, OrderItem, OrderStatus, OrderStatusHistory, Payment, PaymentKind, PaymentStatus, Role
from app.models.staff_credential import utcnow
from app.orders.services import PAGE_SIZE, _like_escape, dashboard_stats, order_query
from app.payments.services import collections_total, orders_by_payment_status, outstanding_summary


def _admin_data(strict=False):
    error = None
    try:
        start, end, filters = reporting_period(request.args)
    except ValueError as exc:
        if strict:
            raise
        error = str(exc)
        start, end, filters = reporting_period({})
    today = shop_today()
    current_bounds = period_bounds(start, end)
    stats = dashboard_stats(current_bounds)
    charts = get_chart_data((end - start).days + 1, end, stats["counts"], status_bounds=current_bounds)
    current_customers = db.session.scalar(
        db.select(db.func.count(Customer.id)).where(Customer.created_at >= current_bounds[0], Customer.created_at < current_bounds[1])
    ) or 0
    _, current_balance = outstanding_summary(*current_bounds)
    overall = filters["days"] == "overall"
    if overall:
        trends = {key: _trend(value, None, overall=True) for key, value in {
            "orders_created": charts["summary"]["orders"], "new_customers": current_customers,
            "revenue": charts["summary"]["revenue"],
        }.items()}
    else:
        duration = (end - start).days + 1
        if start.toordinal() <= duration:
            trends = {key: _trend(value, None) for key, value in {
                "orders_created": charts["summary"]["orders"], "new_customers": current_customers,
                "revenue": charts["summary"]["revenue"],
            }.items()}
        else:
            previous_end = start - timedelta(days=1)
            previous_start = previous_end - timedelta(days=duration - 1)
            previous_bounds = period_bounds(previous_start, previous_end)
            previous_orders = db.session.scalar(
                db.select(db.func.count(Order.id)).where(Order.created_at >= previous_bounds[0], Order.created_at < previous_bounds[1])
            ) or 0
            previous_customers = db.session.scalar(
                db.select(db.func.count(Customer.id)).where(Customer.created_at >= previous_bounds[0], Customer.created_at < previous_bounds[1])
            ) or 0
            previous_revenue = collections_total(*previous_bounds)
            trends = {
                "orders_created": _trend(charts["summary"]["orders"], previous_orders, previous_start, previous_end),
                "new_customers": _trend(current_customers, previous_customers, previous_start, previous_end),
                "revenue": _trend(charts["summary"]["revenue"], previous_revenue, previous_start, previous_end,
                                  ambiguous=charts["summary"]["revenue"] < 0 or previous_revenue < 0),
            }
    return dict(
        admin_area=True, dashboard_title="Admin Dashboard",
        dashboard_description="Business overview, performance, and analytics.",
        stats=stats, charts=charts, periods=(*PERIODS, "overall"), period=filters, period_error=error,
        period_start=start.isoformat(), period_end=end.isoformat(), today=today.isoformat(),
        period_customer_count=int(current_customers),
        period_balance=current_balance, metric_trends=trends,
        order_status=OrderStatus,
    )


def _trend(current, previous, previous_start=None, previous_end=None, *, overall=False, ambiguous=False):
    """Describe a real period comparison. Directions always follow the numeric change."""
    if overall:
        return {"direction": "none", "tone": "neutral", "label": "All-time total",
                "caption": "", "detail": "No previous all-time comparison"}
    if previous is None:
        return {"direction": "none", "tone": "neutral", "label": "Insufficient comparison data",
                "caption": "Insufficient comparison data", "detail": ""}
    current_value, previous_value = Decimal(str(current)), Decimal(str(previous))
    detail = f"Compared with {previous_start.isoformat()} – {previous_end.isoformat()}"
    if previous_value == 0:
        if current_value == 0:
            return {"direction": "flat", "tone": "neutral", "label": "No change",
                    "caption": "vs. previous period", "detail": detail}
        direction = "up" if current_value > 0 else "down"
        tone = "neutral" if ambiguous else ("positive" if direction == "up" else "negative")
        return {"direction": direction, "tone": tone, "label": "New" if current_value > 0 else "No prior baseline",
                "caption": "No prior baseline", "detail": detail}
    change = ((current_value - previous_value) / abs(previous_value) * Decimal("100")).quantize(
        Decimal("0.1"), rounding=ROUND_HALF_UP
    )
    if change == 0:
        direction, tone, label = "flat", "neutral", "No change"
    else:
        direction = "up" if change > 0 else "down"
        tone = "neutral" if ambiguous else ("positive" if direction == "up" else "negative")
        label = f"{'+' if change > 0 else '−'}{abs(change):.1f}%"
    return {"direction": direction, "tone": tone, "label": label,
            "caption": "vs. previous period", "detail": detail}


def _render(admin_area: bool):
    """Render the shared dashboard page with the right title and the current statistics."""
    if admin_area:
        context = _admin_data()
        today = shop_today()
        export_start, export_end = exports.parse_range(None, None, today)
        return render_template(
            "dashboard/index.html", **context,
            report=get_analytics_report(context["charts"]["days"], charts=context["charts"]),
            export_datasets=exports.DATASETS, export_formats=exports.FORMATS,
            export_config=exports.ui_config(),
            export_defaults={"start": export_start.isoformat(), "end": export_end.isoformat(), "max": today.isoformat()},
        )
    return render_template("dashboard/index.html", **_staff_data())


QUEUE_LIMIT = 8


def _waiting(since):
    """Short, readable time since `since` (a naive UTC datetime): '25 min', '3 h' or '2 d'."""
    minutes = max(0, int((utcnow() - since).total_seconds() // 60))
    if minutes < 60:
        return f"{max(minutes, 1)} min"
    if minutes < 60 * 24:
        return f"{minutes // 60} h"
    return f"{minutes // (60 * 24)} d"


def _balance(order):
    """What the staff member needs to collect: the amount due, 'Paid', or a dash when untracked."""
    if not order.is_payment_tracked:
        return "\u2014", False
    due = order.balance_due
    return (peso(due), True) if due > 0 else ("Paid", False)


def _staff_queues():
    """The three work lists staff act on every day, oldest first so the longest-waiting order leads."""
    ready_since = db.func.coalesce(
        db.select(db.func.max(OrderStatusHistory.created_at))
        .where(OrderStatusHistory.order_id == Order.id, OrderStatusHistory.to_status == OrderStatus.READY)
        .scalar_subquery(),
        Order.updated_at,
    )
    specs = (
        ("ready", "Ready for Pickup", Order.status == OrderStatus.READY, ready_since, False,
         url_for("orders.index", status=OrderStatus.READY)),
        ("process", "To Process",
         Order.status.in_((OrderStatus.RECEIVED, OrderStatus.PENDING, OrderStatus.PROCESSING)),
         Order.created_at, True, url_for("orders.index")),
        ("receipt", "Awaiting Receipt Confirmation", Order.received_at.is_(None),
         Order.created_at, True, url_for("orders.index")),
    )
    queues = []
    for key, title, condition, since, show_status, href in specs:
        found = db.session.execute(
            db.select(Order, since.label("since")).where(condition).options(selectinload(Order.payments))
            .order_by(since.asc(), Order.id.asc()).limit(QUEUE_LIMIT)
        ).all()
        total = db.session.scalar(db.select(db.func.count(Order.id)).where(condition)) or 0
        rows = []
        for order, started in found:
            balance, owing = _balance(order)
            rows.append(dict(
                reference=order.reference, customer=order.customer_name, contact=order.customer_contact,
                status=OrderStatus.LABELS.get(order.status, order.status), value=order.status,
                tone=OrderStatus.TONES.get(order.status, "neutral"),
                url=url_for("orders.detail", reference=order.reference),
                balance=balance, owing=owing, waiting=_waiting(started),
            ))
        queues.append(dict(key=key, title=title, total=int(total), href=href, show_status=show_status, rows=rows))
    return queues


def _staff_data():
    return dict(
        dashboard_title="Staff Dashboard",
        dashboard_description="Prioritize orders awaiting confirmation, processing, and pickup.",
        admin_area=False,
        stats=dashboard_stats(),
        staff_queues=_staff_queues(),
        order_status=OrderStatus,
    )


@bp.route("/")
@login_required
def index():
    """Keep the existing dashboard URL working for signed-in users."""
    if current_user.role == Role.ADMIN:
        return _render(True)
    if current_user.role == Role.STAFF:
        return _render(False)
    abort(403)


@bp.route("/admin")
@login_required
@role_required(Role.ADMIN)
def admin_dashboard():
    """Admin dashboard page (admins only)."""
    return _render(True)


@bp.get("/admin/data")
@login_required
@role_required(Role.ADMIN)
def admin_data():
    """Refresh period metrics and charts without rerunning model training."""
    try:
        context = _admin_data(strict=True)
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    return _data_response(context, monitoring=refresh_monitoring())


@bp.get("/staff/data")
@login_required
@role_required(Role.STAFF)
def staff_data():
    return _data_response(_staff_data())


def _data_response(context, monitoring=None):
    response = make_response(render_template("dashboard/_payload.json", **context, report=monitoring))
    response.mimetype = "application/json"
    response.headers["Cache-Control"] = "no-store"
    return response


@bp.get("/admin/records/<metric>")
@login_required
@role_required(Role.ADMIN)
def records(metric):
    """Inspect the records used by a KPI or chart, using the same date and status definitions."""
    try:
        start, end, period = reporting_period(request.args)
    except ValueError as exc:
        abort(400, str(exc))
    first, last = period_bounds(start, end)
    term = request.args.get("q", "").strip()[:150]
    status = request.args.get("status", "")
    service = request.args.get("service", "").strip()[:200]
    balance_scope = request.args.get("balance_scope") if metric == "balance" else None
    default_sort = "oldest" if metric == "waiting" else "newest"
    sort = request.args.get("sort", default_sort)
    if sort not in ("newest", "oldest"):
        sort = default_sort
    per_page = request.args.get("per_page", PAGE_SIZE, type=int)
    if per_page not in (PAGE_SIZE, 30, 60):
        per_page = PAGE_SIZE
    context = f"{start:%b %d, %Y} – {end:%b %d, %Y}"
    payment_view = metric == "revenue"
    waiting_by_id = None
    filters = []
    selected = {}
    if payment_view:
        title = "Revenue Collected"
        query = db.select(Payment).join(Order, Order.id == Payment.order_id).where(
            Payment.paid_at >= first, Payment.paid_at < last
        ).options(joinedload(Payment.order), joinedload(Payment.reversal))
        methods = db.session.execute(
            db.select(Payment.method_code, db.func.max(Payment.method_label))
            .where(Payment.paid_at >= first, Payment.paid_at < last)
            .group_by(Payment.method_code).order_by(Payment.method_code)
        ).all()
        kinds = [(PaymentKind.PAYMENT, "Payment"), (PaymentKind.REVERSAL, "Reversal")]
        for name, label, column, options in (
            ("method", "Payment method", Payment.method_code, methods),
            ("kind", "Transaction type", Payment.kind, kinds),
        ):
            filters.append((name, label, options))
            value = request.args.get(name, "")
            if value in dict(options):
                selected[name] = value
                query = query.where(column == value)
        if term:
            pattern = f"%{_like_escape(term)}%"
            query = query.where(db.or_(
                Order.reference.ilike(pattern, escape="\\"),
                Order.customer_name.ilike(pattern, escape="\\"),
                Payment.method_label.ilike(pattern, escape="\\"),
                Payment.reference.ilike(pattern, escape="\\"),
            ))
        timestamp, key = Payment.paid_at, Payment.id
    else:
        laundry_options = [(key, OrderStatus.LABELS[key]) for key in OrderStatus.FLOW]
        payment_options = list(PaymentStatus.LABELS.items())
        laundry = request.args.get("laundry", "")
        payment = request.args.get("payment", "")
        if metric not in ("status", "waiting", "pending"):
            filters.append(("laundry", "Laundry status", laundry_options))
            if laundry in dict(laundry_options):
                selected["laundry"] = laundry
        if metric != "waiting":
            if metric == "balance":
                payment_options = payment_options[:2]
            filters.append(("payment", "Payment status", payment_options))
            if payment in dict(payment_options):
                selected["payment"] = payment
        query = order_query(term, status=selected.get("laundry"), payment=selected.get("payment"))
        if selected.get("payment") == PaymentStatus.NOT_TRACKED:
            query = query.where(Order.payment_arrangement.is_(None))
        timestamp, key = Order.created_at, Order.id
        if metric == "orders":
            title = "Orders Created During Period"
            query = query.where(Order.created_at >= first, Order.created_at < last)
        elif metric == "all-orders":
            title, context = "Total Orders", "All time"
        elif metric == "waiting":
            title, context = "Orders Waiting for Pickup", "Current pickup monitoring queue"
            waiting_by_id = {item["order_id"]: item for item in refresh_monitoring()["waiting"]}
            query = query.where(Order.id.in_(list(waiting_by_id)))
            timestamp = db.select(db.func.min(OrderStatusHistory.created_at)).where(
                OrderStatusHistory.order_id == Order.id, OrderStatusHistory.to_status == OrderStatus.READY
            ).scalar_subquery()
        elif metric == "service" and service:
            title = f"Orders using {service}"
            matching = db.select(OrderItem.id).where(
                OrderItem.order_id == Order.id, OrderItem.item_type != "addon", OrderItem.name == service
            ).exists()
            query = query.where(Order.created_at >= first, Order.created_at < last, matching)
        elif metric == "status" and status in OrderStatus.FLOW:
            chart_period = request.args.get("created_scope") == "period"
            title = OrderStatus.LABELS[status]
            context = ("Current status · orders created during selected period" if chart_period
                       else "Current order status · all dates")
            query = query.where(Order.status == status)
            if chart_period:
                query = query.where(Order.created_at >= first, Order.created_at < last)
        elif metric == "pending":
            title, context = "Pending Processing", "Current pending status · all dates"
            query = query.where(Order.status.in_((OrderStatus.RECEIVED, OrderStatus.PENDING)))
        elif metric == "awaiting":
            title, context = "Awaiting Receipt Confirmation", "Current orders · all dates"
            query = query.where(Order.received_at.is_(None))
        elif metric == "balance":
            title, context = "Outstanding Balance", "Current unpaid balances · all dates"
            outstanding = orders_by_payment_status().with_only_columns(Order.id).order_by(None)
            query = query.where(Order.id.in_(outstanding))
            if balance_scope == "period":
                title, context = "Outstanding Balance", "Current balances · orders created during selected period"
                query = query.where(Order.created_at >= first, Order.created_at < last)
        else:
            abort(404)
        if waiting_by_id is None:
            query = query.options(selectinload(Order.payments))
    query = query.order_by(None).order_by(
        *(column.asc() if sort == "oldest" else column.desc() for column in (timestamp, key))
    )
    page = db.paginate(query, page=max(1, request.args.get("page", 1, type=int)),
                       per_page=per_page, error_out=False)
    base_args = {**period, "metric": metric, "status": status, "service": service}
    if metric == "status" and request.args.get("created_scope") == "period":
        base_args["created_scope"] = "period"
    if balance_scope == "period":
        base_args["balance_scope"] = balance_scope
    dashboard_period = period
    if "dashboard_days" in request.args:
        try:
            _, _, dashboard_period = reporting_period({
                key: request.args.get(f"dashboard_{key}", "") for key in ("days", "start", "end")
            })
        except ValueError:
            pass
    base_args.update({f"dashboard_{k}": v for k, v in dashboard_period.items()})
    page_args = {**base_args, **selected, "sort": sort, "q": term, "per_page": per_page}
    amount = None
    if not term and not selected:
        if payment_view:
            amount = collections_total(first, last)
        elif metric == "balance":
            amount = outstanding_summary(first, last)[1] if balance_scope == "period" else outstanding_summary()[1]
    return render_template(
        "dashboard/records.html", title=title, context=context, pagination=page, args=page_args,
        dash_url=url_for("dashboard.admin_dashboard", **dashboard_period),
        payment_view=payment_view, balance_view=metric == "balance", amount=amount,
        waiting_by_id=waiting_by_id,
        base_args=base_args, filters=filters, selected=selected, page_sizes=(PAGE_SIZE, 30, 60),
        dashboard_range=reporting_period(dashboard_period)[:2],
        metric_range=(start, end),
        sort_options=(
            (("oldest", "Longest waiting"), ("newest", "Shortest waiting")) if waiting_by_id is not None
            else (("newest", "Newest first"), ("oldest", "Oldest first"))
        ),
    )


@bp.route("/staff")
@login_required
@role_required(Role.STAFF)
def staff_dashboard():
    """Staff dashboard page."""
    return _render(False)
