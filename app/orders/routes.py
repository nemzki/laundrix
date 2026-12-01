"""Order pages and JSON endpoints: order list, new-order wizard, quote, confirmation, customer directory and status updates."""

import secrets
from datetime import date

from flask import abort, current_app, flash, jsonify, redirect, render_template, request, url_for
from flask_login import current_user
from sqlalchemy import func

from app.core.decorators import role_required
from app.core.dashboard_filter import dashboard_filter_context
from app.core.timeutil import local_day_bounds_utc
from app.extensions import db
from app.models import Customer, Order, OrderStatus, Role, Service, ServiceAddon, ServicePackage
from app.orders import bp, services
from app.orders.pricing import build_quote
from app.payments import forms as payment_forms
from app.sms import services as sms_services
from app.payments import services as payment_services
from app.tracking.qr import generate_qr_data_uri

@bp.before_request
def _require_operational_user():
    """Every route in this blueprint is for signed-in Admin or Staff only (backend enforced)."""
    if not current_user.is_authenticated:
        return current_app.login_manager.unauthorized()
    if current_user.role not in (Role.ADMIN, Role.STAFF) or not current_user.is_active:
        abort(403)


def _peso(value):
    """Format a number as pesos (₱1,234.50) for JSON replies."""
    return f"\u20b1{value:,.2f}"


def _get_order_or_404(reference):
    """Load an order by its reference code, or return a 404 page if it does not exist."""
    order = db.session.execute(db.select(Order).filter_by(reference=reference)).scalar_one_or_none()
    if order is None:
        abort(404)
    return order


# ----------------------------------------------------------------------------- list
@bp.route("/")
def index():
    """Order list page with search, status and payment filters, and pagination."""
    term = request.args.get("q", "").strip()
    status = request.args.get("status", "")
    if status not in (*OrderStatus.FLOW, "pending_queue"):
        status = ""
    payment = request.args.get("payment", "")
    service = request.args.get("service", "").strip()[:150]
    waiting_pickup = request.args.get("waiting_pickup") == "1"
    if payment not in ("unpaid", "partial", "paid"):
        payment = ""
    receipt = request.args.get("receipt", "")
    if receipt != "awaiting":
        receipt = ""
    raw_from, raw_to = request.args.get("from", ""), request.args.get("to", "")
    try:
        d_from = date.fromisoformat(raw_from) if raw_from else None
        d_to = date.fromisoformat(raw_to) if raw_to else None
    except ValueError:
        d_from = d_to = None
    dashboard_filter = dashboard_filter_context(request.args)
    local_from = local_day_bounds_utc(d_from)[0] if d_from else None
    local_to = local_day_bounds_utc(d_to)[1] if d_to else None
    base_from = local_day_bounds_utc(dashboard_filter["start"])[0] if dashboard_filter else None
    base_to = local_day_bounds_utc(dashboard_filter["end"])[1] if dashboard_filter else None
    created_from = max(v for v in (local_from, base_from) if v is not None) if local_from or base_from else None
    created_to = min(v for v in (local_to, base_to) if v is not None) if local_to or base_to else None
    page = request.args.get("page", 1, type=int)
    counts = services.status_counts((created_from, created_to)) if created_from or created_to else services.status_counts()
    pagination = db.paginate(
        services.order_query(term, status, payment, receipt, created_from, created_to, service, waiting_pickup), page=max(page, 1), per_page=services.PAGE_SIZE, error_out=False
    )
    return render_template(
        "orders/index.html", pagination=pagination, orders=pagination.items,
        term=term, status=status, payment=payment, receipt=receipt, from_date=d_from.isoformat() if d_from else (dashboard_filter["start"].isoformat() if dashboard_filter else ""),
        to_date=d_to.isoformat() if d_to else (dashboard_filter["end"].isoformat() if dashboard_filter else ""), service=service, waiting_pickup=waiting_pickup,
        statuses=OrderStatus, counts=counts, dashboard_filter=dashboard_filter,
    )


# ----------------------------------------------------------------------------- wizard
@bp.route("/new")
def new_order():
    """Show the new-order wizard with the active services, packages (grouped by category), extras and payment options.

    Also creates a one-time submission token so a double-click can only save one order."""
    svc = db.session.execute(
        db.select(Service).where(Service.is_active.is_(True)).order_by(Service.category, Service.id)
    ).scalars().all()
    pkgs = db.session.execute(
        db.select(ServicePackage).where(ServicePackage.is_active.is_(True))
        .order_by(ServicePackage.category, ServicePackage.min_value)
    ).scalars().all()
    addons = db.session.execute(
        db.select(ServiceAddon).where(ServiceAddon.is_active.is_(True)).order_by(ServiceAddon.id)
    ).scalars().all()
    package_groups = {}
    for p in pkgs:
        package_groups.setdefault(p.category, []).append(p)
    return render_template(
        "orders/new.html", services=svc, package_groups=package_groups, addons=addons,
        methods=payment_services.active_methods(), pay_settings=payment_services.get_settings(),
        submission_token=secrets.token_urlsafe(18),   # one per wizard load: a double-click saves one order
    )


@bp.post("/new/quote")
def quote():
    """Price an order as the wizard is filled in and return the result as JSON.

    Returns the priced lines, totals, any errors and, when requested, the customer and payment checks."""
    payload = request.get_json(silent=True)
    q = build_quote(payload)
    errors = {k: list(v) for k, v in q.errors.items()}
    duplicates = []
    if isinstance(payload, dict) and payload.get("require_customer"):
        _, _, cust_errors, duplicates = services.validate_customer(payload.get("customer"))
        errors.update(cust_errors)
    payment_preview = None
    if isinstance(payload, dict) and "payment" in payload and q.ok:
        plan = payment_services.validate_payment_plan(payload.get("payment"), q.total)
        errors.update(plan.errors)
        if not plan.errors:
            payment_preview = plan.preview()
    return jsonify(
        ok=not errors, errors=errors, duplicates=duplicates,
        payment=payment_preview, total_raw=str(q.total),
        lines=[{
            "key": l.key, "name": l.name, "description": l.description,
            "quantity": f"{l.quantity.normalize():f}", "unit": l.unit,
            "measurement": None if l.measurement is None else f"{l.measurement.normalize():f}",
            "measurement_unit": l.measurement_unit, "customer_supplied": l.customer_supplied,
            "instructions": l.instructions,
            "unit_price": _peso(l.unit_price), "line_total": _peso(l.line_total),
        } for l in q.lines],
        subtotal=_peso(q.subtotal), total=_peso(q.total),
    )


@bp.post("/new/confirm")
def confirm():
    """Save the order from the wizard.

    On success returns the confirmation page URL as JSON; on validation problems returns the errors with status 422."""
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify(ok=False, errors={"_general": ["Invalid request."]}), 400
    order, errors, duplicates = services.create_order(payload, current_user)
    if errors:
        return jsonify(ok=False, errors=errors, duplicates=duplicates), 422
    return jsonify(ok=True, redirect=url_for("orders.confirmation", reference=order.reference))


@bp.get("/customers/search")
def customer_search():
    """Search customers by name or phone number for the wizard's customer picker (JSON)."""
    found = services.search_customers(request.args.get("q", ""))
    return jsonify(results=[
        {"id": c.id, "full_name": c.full_name, "contact_number": c.contact_number} for c in found
    ])


# ----------------------------------------------------------------------------- customers (admin)
@bp.route("/customers")
@role_required(Role.ADMIN)
def customers():
    """Customer directory page with search, an owing/settled filter and pagination."""
    term = request.args.get("q", "").strip()
    page = request.args.get("page", 1, type=int)
    # Approved customer-directory integration: stable paging and existing ledger eligibility.
    dashboard_range = None
    dashboard_args = {}
    dashboard_filter = dashboard_filter_context(request.args)
    new_customers_only = request.args.get("scope") == "created"
    if "dashboard_days" in request.args:
        from app.analytics.charts import reporting_period

        try:
            start, end, period = reporting_period({
                key: request.args.get(f"dashboard_{key}", "") for key in ("days", "start", "end")
            })
        except ValueError as exc:
            abort(400, str(exc))
        dashboard_range = (start, end)
        dashboard_args = {f"dashboard_{key}": value for key, value in period.items()}
        if dashboard_filter:
            dashboard_args["dashboard_filter"] = "1"
            dashboard_args["dashboard_kpi"] = dashboard_filter["kpi_key"]
        if new_customers_only:
            dashboard_args["scope"] = "created"
    sort = "za" if dashboard_args and request.args.get("sort") == "za" else "az"
    page_sizes = (services.PAGE_SIZE, 30, 60)
    per_page = request.args.get("per_page", services.PAGE_SIZE, type=int) if dashboard_args else services.PAGE_SIZE
    if per_page not in page_sizes:
        per_page = services.PAGE_SIZE
    customer_filter = request.args.get("filter", "all")
    if customer_filter not in ("all", "owing", "settled"):
        customer_filter = "all"
    q = db.select(Customer).order_by(Customer.full_name.desc() if sort == "za" else Customer.full_name, Customer.id)
    if new_customers_only and dashboard_range:
        from app.analytics.charts import period_bounds

        created_start, created_end = period_bounds(*dashboard_range)
        q = q.where(Customer.created_at >= created_start, Customer.created_at < created_end)
    if term:
        like = f"%{services._like_escape(term)}%"
        q = q.where(Customer.full_name.ilike(like, escape="\\") | Customer.contact_number.like(like))
    if customer_filter != "all":
        owing = payment_services.orders_by_payment_status("outstanding").with_only_columns(Order.customer_id).order_by(None)
        q = q.where(Customer.id.in_(owing) if customer_filter == "owing" else Customer.id.not_in(owing))
    pagination = db.paginate(q, page=max(page, 1), per_page=per_page, error_out=False)
    return render_template(
        "orders/customers.html", pagination=pagination, customers=pagination.items, term=term,
        customer_filter=customer_filter, profiles=services.directory_profiles(pagination.items),
        directory_count=db.session.scalar(db.select(func.count(Customer.id))),
        dashboard_args=dashboard_args, dashboard_range=dashboard_range, sort=sort, page_sizes=page_sizes,
        dashboard_filter=dashboard_filter,
    )


def _directory_customer_response(customer):
    """Return a customer's data and rendered profile card as JSON."""
    profile = services.directory_profiles([customer])[customer.id]
    return jsonify(ok=True, customer={
        "id": customer.id, "full_name": customer.full_name, "contact_number": customer.contact_number,
        "url": url_for("orders.directory_customer", customer_id=customer.id),
        "profile_html": render_template("orders/_customer_profile.html", profile=profile),
    })


# Approved minimal Admin-only directory endpoints. Auth/CSRF and payment flows stay unchanged.
@bp.post("/customers")
@role_required(Role.ADMIN)
def create_customer():
    """Add a new customer from the directory (JSON); returns validation errors with status 422."""
    customer, errors, duplicates = services.save_directory_customer(request.get_json(silent=True), current_user)
    if errors:
        return jsonify(ok=False, errors=errors, duplicates=duplicates), 422
    return _directory_customer_response(customer)


@bp.route("/customers/<int:customer_id>", methods=["GET", "POST"])
@role_required(Role.ADMIN)
def directory_customer(customer_id):
    """View a customer's profile (GET) or save edits to it (POST), as JSON."""
    customer = db.get_or_404(Customer, customer_id)
    if request.method == "POST":
        customer, errors, duplicates = services.save_directory_customer(request.get_json(silent=True), current_user, customer)
        if errors:
            return jsonify(ok=False, errors=errors, duplicates=duplicates), 422
    return _directory_customer_response(customer)


# ----------------------------------------------------------------------------- single order
@bp.route("/<reference>")
def detail(reference):
    """Order detail page: items, payments, allowed status changes and the SMS panel."""
    order = _get_order_or_404(reference)
    return_to = request.args.get("return_to", "")
    if not return_to.startswith("/orders/") or return_to.startswith("//"):
        return_to = url_for("orders.index")
    return render_template(
        "orders/detail.html", order=order, transitions=services.allowed_transitions(order, current_user),
        statuses=OrderStatus, methods=payment_services.active_methods(),
        idempotency_key=secrets.token_urlsafe(12), is_admin=current_user.role == Role.ADMIN,
        sms=sms_services.view(order), return_to=return_to,
    )


@bp.route("/<reference>/confirmation")
def confirmation(reference):
    """Page shown after an order is saved."""
    return render_template("orders/confirmation.html", order=_get_order_or_404(reference))


@bp.route("/<reference>/stub")
def stub(reference):
    """Printable claim stub for an order.

    Includes a QR code that links to the public tracking page and a customer-safe payment summary."""
    order = _get_order_or_404(reference)

    tracking_path = url_for(
        "tracking.view_order",
        token=order.tracking_token,
    )
    tracking_url = current_app.config["APP_BASE_URL"] + tracking_path

    qr_code = generate_qr_data_uri(tracking_url)

    # Customer-facing payment summary: net per method. No references, no staff, no audit data.
    per_method = {}
    for p in order.payments:
        per_method[p.method_label] = per_method.get(p.method_label, 0) + (
            p.amount if p.kind == "payment" else -p.amount)
    payment_lines = [(label, amount) for label, amount in per_method.items() if amount != 0]
    cashier = None
    if order.created_by is not None:
        cashier = ((order.created_by.full_name or "").split() or ["Staff"])[0]

    return render_template(
        "orders/stub.html",
        order=order,
        tracking_url=tracking_url,
        qr_code=qr_code,
        payment_lines=payment_lines,
        cashier=cashier,
        pay_settings=payment_services.get_settings(),
    )

@bp.post("/<reference>/status")
def update_status(reference):
    """Change an order's status from the detail page and flash the result."""
    order = _get_order_or_404(reference)
    updated, error = services.change_status(
        order.id, request.form.get("status", ""), current_user, request.form.get("note")
    )
    if error:
        flash(error, "error")
    else:
        flash(f"Status updated to {OrderStatus.LABELS[updated.status]}.", "success")
    return redirect(url_for("orders.detail", reference=reference))

@bp.post("/<reference>/payments")
def record_payment(reference):
    """Record a later payment (e.g. settling a balance). Amounts are validated against the live
    server-side balance; the browser's idea of the balance is never used."""
    order = _get_order_or_404(reference)
    entries, key = payment_forms.entries_from_request(request)
    if entries is None:
        payments, errors, duplicate = [], {"payment": ["Invalid request."]}, False
    else:
        payments, errors, duplicate = payment_services.record_payments(order.id, entries, current_user, key)
    if request.is_json:
        if errors:
            return jsonify(ok=False, errors=errors), 422
        return jsonify(
            ok=True, duplicate=duplicate, payment_ids=[p.id for p in payments],
            balance=payment_services.peso(order.balance_due), payment_status=order.payment_status,
        )
    if errors:
        for messages in errors.values():
            for m in messages:
                flash(m, "error")
    elif duplicate:
        flash("That payment was already recorded.", "info")
    else:
        flash("Payment recorded.", "success")
    return redirect(url_for("orders.detail", reference=reference))


@bp.post("/<reference>/confirm-received")
def confirm_received(reference):
    """Staff confirm the physical laundry was received. Independent of payment."""
    order = _get_order_or_404(reference)
    updated, error, already = services.confirm_received(order.id, current_user)
    if request.is_json:
        if error:
            return jsonify(ok=False, error=error), 422
        return jsonify(ok=True, already=already)
    if error:
        flash(error, "error")
    elif already:
        flash("The laundry was already confirmed as received.", "info")
    else:
        flash("Laundry confirmed as received.", "success")
    return redirect(url_for("orders.detail", reference=reference))

@bp.post("/<reference>/sms/retry")
def sms_retry(reference):
    """Send (or manually retry a definite failure of) the ready-for-pickup SMS. Staff/Admin only, CSRF
    protected. The notification is taken from the order in the URL, never from a submitted id."""
    order = _get_order_or_404(reference)
    notification = order.sms_notification
    if notification is None:
        flash("No SMS notification exists for this order yet.", "error")
    else:
        result = sms_services.submit_notification(notification.id)
        flash(result.message, "success" if result.ok else "error")
    return redirect(url_for("orders.detail", reference=reference))


@bp.post("/<reference>/sms/refresh")
def sms_refresh(reference):
    """Ask UniSMS for the latest status of the stored reference. Never sends a message."""
    order = _get_order_or_404(reference)
    notification = order.sms_notification
    if notification is None:
        flash("No SMS notification exists for this order yet.", "error")
    else:
        result = sms_services.refresh_status(notification.id)
        flash(result.message, "success" if result.ok else "error")
    return redirect(url_for("orders.detail", reference=reference))

