"""Admin-only analytics and reporting routes."""
from datetime import date
from math import ceil

from flask import Response, abort, flash, jsonify, redirect, render_template, request, stream_with_context, url_for
from flask_login import current_user, login_required
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload

from app.analytics import bp
from app.analytics import exports
from app.analytics.charts import reporting_period
from app.analytics.ml.system_data import shop_today
from app.analytics.services import get_waiting_page_report
from app.audit import services as audit
from app.core.decorators import role_required
from app.core.timeutil import local_day_bounds_utc
from app.extensions import db, limiter
from app.models import Order, OrderDisposal, OrderStatus, Role


@bp.route("/", endpoint="index")
@login_required
@role_required(Role.ADMIN)
def index():
    """Keep bookmarked analytics URLs working after the dashboard merger."""
    try:
        _, _, period = reporting_period(request.args)
    except ValueError:
        period = {}
    return redirect(url_for("dashboard.admin_dashboard", _anchor="business-analytics", **period))


def _dashboard_redirect(anchor, fields=None):
    period = {}
    if fields and fields.get("days"):
        try:
            _, _, period = reporting_period(fields)
        except ValueError:
            pass
    return redirect(url_for("dashboard.admin_dashboard", _anchor=anchor, **period))


def _parse_export_request():
    """Read and validate everything an export needs from the query string.

    Shared by the preview and the download so they can never disagree.
    Unknown dataset -> 404. Anything else invalid -> ExportError (message is safe to show).
    """
    dataset = request.args.get("dataset", "orders")
    if dataset not in exports.DATASETS:
        abort(404)
    fmt = exports.parse_format(request.args.get("format"))
    start, end = exports.parse_range(request.args.get("start"), request.args.get("end"), shop_today())
    filters = exports.parse_filters(dataset, request.args.getlist)

    keys = request.args.getlist("columns")
    if keys:
        columns = exports.resolve_columns(dataset, keys)
    elif request.args.get("custom"):          # the form was used but nothing was ticked
        raise exports.ExportError("Please tick at least one column to export.")
    else:                                      # old links / bookmarks: export the standard columns
        columns = exports.resolve_columns(dataset)
    return dataset, fmt, start, end, columns, filters


def _export_redirect():
    period = {key: request.args.get(f"dashboard_{key}") for key in ("days", "start", "end")}
    return _dashboard_redirect("export-heading", period)


@bp.get("/waiting-for-pickup", endpoint="waiting_orders")
@login_required
@role_required(Role.ADMIN)
def waiting_orders():
    """Show the live, eligible pickup queue with scoped search, filters and pagination."""
    report = get_waiting_page_report()
    term = request.args.get("q", "").strip()[:150]
    risk = request.args.get("risk", "")
    if not report["ml"]["scores_available"] or risk not in ("High", "Medium", "Low"):
        risk = ""
    timing = request.args.get("timing", "")
    if timing not in ("overdue", "not_overdue"):
        timing = ""
    sort = request.args.get("sort", "risk_desc")
    sort_options = (
        ("risk_desc", "Highest risk first"),
        ("risk_asc", "Lowest risk first"),
        ("longest_waiting", "Longest waiting"),
        ("shortest_waiting", "Shortest waiting"),
        ("time_left", "Time left"),
        ("total_desc", "Highest total"),
    )
    if sort not in dict(sort_options):
        sort = "risk_desc"
    per_page = request.args.get("per_page", 15, type=int)
    if per_page not in (15, 30, 60):
        per_page = 15

    waiting = report["waiting"]
    if term:
        normalized_term = term.casefold()
        waiting = [
            item for item in waiting
            if normalized_term in item["reference"].casefold()
            or normalized_term in item["customer_name"].casefold()
        ]
    if risk:
        waiting = [item for item in waiting if item["band"] == risk]
    if timing == "overdue":
        waiting = [item for item in waiting if item["days_left"] < 0]
    elif timing == "not_overdue":
        waiting = [item for item in waiting if item["days_left"] >= 0]

    if sort == "risk_asc":
        waiting.sort(key=lambda item: (
            item["score_percent"] is None,
            item["score_percent"] if item["score_percent"] is not None else -1,
            item["days_left"], item["reference"],
        ))
    elif sort == "longest_waiting":
        waiting.sort(key=lambda item: (-item["days_waiting"], item["days_left"], item["reference"]))
    elif sort == "shortest_waiting":
        waiting.sort(key=lambda item: (item["days_waiting"], item["reference"]))
    elif sort == "time_left":
        waiting.sort(key=lambda item: (item["days_left"], item["reference"]))
    elif sort == "total_desc":
        waiting.sort(key=lambda item: (-item["total"], item["reference"]))

    total = len(waiting)
    pages = max(1, ceil(total / per_page))
    page = min(max(1, request.args.get("page", 1, type=int)), pages)
    first = (page - 1) * per_page
    page_items = waiting[first:first + per_page]
    args = {
        "q": term or None, "risk": risk or None, "timing": timing or None,
        "sort": sort, "per_page": per_page, "page": page,
    }
    active_filters = []
    if term:
        active_filters.append(dict(
            label=f"Search: {term}",
            url=url_for("analytics.waiting_orders", **dict(args, q=None, page=None)),
        ))
    if risk:
        active_filters.append(dict(
            label=f"Risk: {risk}",
            url=url_for("analytics.waiting_orders", **dict(args, risk=None, page=None)),
        ))
    if timing:
        timing_label = "Past due" if timing == "overdue" else "Not past due"
        active_filters.append(dict(
            label=f"Time left: {timing_label}",
            url=url_for("analytics.waiting_orders", **dict(args, timing=None, page=None)),
        ))
    if sort != "risk_desc":
        active_filters.append(dict(
            label=f"Sort: {dict(sort_options)[sort]}",
            url=url_for("analytics.waiting_orders", **dict(args, sort=None, page=None)),
        ))

    return render_template(
        "analytics/waiting.html", report=report, waiting_rows=page_items,
        term=term, risk=risk, timing=timing, sort=sort, sort_options=sort_options,
        per_page=per_page, page=page, pages=pages, total=total,
        first=first + 1 if page_items else 0, last=first + len(page_items),
        args=args, active_filters=active_filters,
        clear_url=url_for("analytics.waiting_orders"),
    )


@bp.get("/marked-as-disposed", endpoint="disposals_page")
@login_required
@role_required(Role.ADMIN)
def disposals_page():
    """Show real disposal records with scoped search, date filters, sorting and pagination."""
    term = request.args.get("q", "").strip()[:150]
    raw_from = request.args.get("from", "").strip()
    raw_to = request.args.get("to", "").strip()
    try:
        from_day = date.fromisoformat(raw_from) if raw_from else None
        to_day = date.fromisoformat(raw_to) if raw_to else None
    except ValueError:
        from_day = to_day = None
    if from_day and to_day and from_day > to_day:
        from_day = to_day = None
    from_date = from_day.isoformat() if from_day else ""
    to_date = to_day.isoformat() if to_day else ""

    sort_options = (
        ("newest", "Newest marked first"),
        ("oldest", "Oldest marked first"),
        ("total_high", "Highest total"),
        ("total_low", "Lowest total"),
        ("customer", "Customer A–Z"),
    )
    sort = request.args.get("sort", "newest")
    if sort not in dict(sort_options):
        sort = "newest"
    per_page = request.args.get("per_page", 15, type=int)
    if per_page not in (15, 30, 60):
        per_page = 15

    conditions = []
    if term:
        escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        conditions.append(or_(
            Order.reference.ilike(pattern, escape="\\"),
            Order.customer_name.ilike(pattern, escape="\\"),
        ))
    if from_day:
        conditions.append(OrderDisposal.disposed_at >= local_day_bounds_utc(from_day)[0])
    if to_day:
        conditions.append(OrderDisposal.disposed_at < local_day_bounds_utc(to_day)[1])

    total = db.session.scalar(
        db.select(db.func.count(OrderDisposal.id))
        .join(OrderDisposal.order)
        .where(*conditions)
    ) or 0
    pages = max(1, ceil(total / per_page))
    page = min(max(1, request.args.get("page", 1, type=int)), pages)
    ordering = {
        "newest": (OrderDisposal.disposed_at.desc(), OrderDisposal.id.desc()),
        "oldest": (OrderDisposal.disposed_at.asc(), OrderDisposal.id.asc()),
        "total_high": (Order.total.desc(), OrderDisposal.id.desc()),
        "total_low": (Order.total.asc(), OrderDisposal.id.desc()),
        "customer": (Order.customer_name.asc(), Order.reference.asc(), OrderDisposal.id.desc()),
    }[sort]
    disposal_records = db.session.scalars(
        db.select(OrderDisposal)
        .join(OrderDisposal.order)
        .options(joinedload(OrderDisposal.order))
        .where(*conditions)
        .order_by(*ordering)
        .offset((page - 1) * per_page)
        .limit(per_page)
    ).unique().all()
    disposal_rows = [
        {
            "order_id": item.order.id,
            "reference": item.order.reference,
            "customer_name": item.order.customer_name,
            "disposed_at": item.disposed_at,
            "total": item.order.total,
        }
        for item in disposal_records
    ]

    args = {
        "q": term or None, "from": from_date or None, "to": to_date or None,
        "sort": sort, "per_page": per_page, "page": page,
    }
    active_filters = []
    if term:
        active_filters.append(dict(
            label=f"Search: {term}",
            url=url_for("analytics.disposals_page", **dict(args, q=None, page=None)),
        ))
    if from_date:
        active_filters.append(dict(
            label=f"Marked From: {from_date}",
            url=url_for("analytics.disposals_page", **dict(args, **{"from": None, "page": None})),
        ))
    if to_date:
        active_filters.append(dict(
            label=f"Marked To: {to_date}",
            url=url_for("analytics.disposals_page", **dict(args, **{"to": None, "page": None})),
        ))
    if sort != "newest":
        active_filters.append(dict(
            label=f"Sort: {dict(sort_options)[sort]}",
            url=url_for("analytics.disposals_page", **dict(args, sort=None, page=None)),
        ))

    return render_template(
        "analytics/disposals.html", disposal_rows=disposal_rows,
        term=term, from_date=from_date, to_date=to_date,
        sort=sort, sort_options=sort_options, per_page=per_page,
        page=page, pages=pages, total=total,
        first=(page - 1) * per_page + 1 if disposal_rows else 0,
        last=(page - 1) * per_page + len(disposal_rows),
        args=args, active_filters=active_filters,
        clear_url=url_for("analytics.disposals_page"),
    )


@bp.get("/export/preview", endpoint="export_preview")
@login_required
@role_required(Role.ADMIN)
@limiter.limit("60 per minute")
def export_preview():
    """How many rows would this export contain? (JSON for the live counter in the export form.)"""
    try:
        dataset, _fmt, start, end, _columns, filters = _parse_export_request()
    except exports.ExportError as exc:
        return jsonify(ok=False, error=str(exc)), 400
    rows = exports.count_rows(dataset, start, end, filters)
    return jsonify(ok=True, rows=rows, limit=exports.MAX_ROWS, too_many=rows > exports.MAX_ROWS)


@bp.get("/export", endpoint="export")
@login_required
@role_required(Role.ADMIN)
def export():
    """Download real records as a CSV or Excel file. Admin only; every export is written to the audit log."""
    try:
        dataset, fmt, start, end, columns, filters = _parse_export_request()
    except exports.ExportError as exc:
        flash(str(exc), "error")
        return _export_redirect()

    rows = exports.count_rows(dataset, start, end, filters)
    if rows > exports.MAX_ROWS:
        flash(f"That selection has {rows:,} rows; please choose a shorter range or add filters (limit {exports.MAX_ROWS:,}).", "error")
        return _export_redirect()
    if rows == 0:
        flash("There are no records that match that date range and those filters.", "info")
        return _export_redirect()

    details = f"{len(columns)} of {len(exports.COLUMNS[dataset])} columns"
    if filters.describe():
        details += f"; {filters.describe()}"
    audit.record(
        audit.AuditAction.EXPORT, audit.AuditModule.ORDERS,
        f"Exported {dataset} {exports.FORMATS[fmt]} ({rows} rows, {start} to {end}; {details})",
    )
    db.session.commit()

    filename = f"laundrix_{dataset}_{start.isoformat()}_to_{end.isoformat()}.{fmt}"
    if fmt == "xlsx":
        who = getattr(current_user, "full_name", None) or getattr(current_user, "email", "")
        response = Response(
            exports.xlsx_bytes(dataset, start, end, columns, filters, generated_by=who),
            mimetype=exports.XLSX_MIMETYPE,
        )
    else:
        response = Response(
            stream_with_context(exports.csv_stream(dataset, start, end, columns, filters)),
            mimetype="text/csv",
        )
        response.headers["Content-Type"] = "text/csv; charset=utf-8"
    response.headers["Content-Disposition"] = f'attachment; filename="{filename}"'
    response.headers["Cache-Control"] = "no-store"
    return response


@bp.post("/orders/<int:order_id>/dispose", endpoint="dispose")
@login_required
@role_required(Role.ADMIN)
def dispose(order_id):
    """Record that an unclaimed Ready-for-Pickup order was disposed of.

    Only writes to order_disposals (plus an audit row). The order's own status is not changed.
    """
    order = db.session.get(Order, order_id)
    if order is None:
        abort(404)
    if order.status != OrderStatus.READY:
        flash("Only orders that are Ready for Pickup can be marked as disposed.", "error")
    elif db.session.scalar(db.select(OrderDisposal.id).where(OrderDisposal.order_id == order.id)):
        flash(f"Order {order.reference} is already marked as disposed.", "info")
    else:
        try:
            db.session.add(OrderDisposal(order_id=order.id, disposed_by_id=current_user.id))
            audit.record(
                audit.AuditAction.UPDATE, audit.AuditModule.ORDERS,
                f"Marked unclaimed order {order.reference} as disposed",
                resource_id=order.id, resource_label=f"Order {order.reference}",
            )
            db.session.commit()
            flash(f"Order {order.reference} marked as disposed.", "success")
        except IntegrityError:  # double-click / two admins at once
            db.session.rollback()
            flash(f"Order {order.reference} is already marked as disposed.", "info")
    if request.form.get("return_to") == "waiting_page":
        return_args = {
            key: request.form.get(key)
            for key in ("q", "risk", "timing", "sort", "page", "per_page")
            if request.form.get(key)
        }
        return redirect(url_for("analytics.waiting_orders", **return_args))
    return _dashboard_redirect("waiting-for-pickup", request.form)


@bp.post("/orders/<int:order_id>/undo-dispose", endpoint="undo_dispose")
@login_required
@role_required(Role.ADMIN)
def undo_dispose(order_id):
    """Remove a 'disposed' mark that was made by mistake."""
    disposal = db.session.scalar(db.select(OrderDisposal).where(OrderDisposal.order_id == order_id))
    if disposal is None:
        abort(404)
    reference = disposal.order.reference
    db.session.delete(disposal)
    audit.record(
        audit.AuditAction.UPDATE, audit.AuditModule.ORDERS,
        f"Undid the disposed mark on order {reference}",
        resource_id=order_id, resource_label=f"Order {reference}",
    )
    db.session.commit()
    flash(f"Disposed mark removed from order {reference}.", "success")
    if request.form.get("return_to") == "disposals_page":
        return_args = {
            key: request.form.get(key)
            for key in ("q", "from", "to", "sort", "page", "per_page")
            if request.form.get(key)
        }
        return redirect(url_for("analytics.disposals_page", **return_args))
    return _dashboard_redirect("dashboard-disposals", request.form)
