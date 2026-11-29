"""Read-only audit history for active administrators."""
from flask import abort, current_app, make_response, render_template, request
from flask_login import current_user
from sqlalchemy.exc import SQLAlchemyError

from app.audit import bp
from app.audit import queries
from app.audit.services import AuditAction, AuditModule
from app.extensions import db
from app.models import Order, OrderStatus, Role


def _safe_changes(row):
    """Show known workflow values only. Historical JSON never goes directly to the view."""
    validators = {
        "status": lambda value: isinstance(value, str) and (
            value in OrderStatus.FLOW or value in OrderStatus.LABELS.values()
        ),
        "is_active": lambda value: type(value) is bool,
        "laundry_received": lambda value: type(value) is bool,
        "items": lambda value: type(value) is int and 0 <= value <= 10000,
    }
    old = row.old_values if isinstance(row.old_values, dict) else {}
    new = row.new_values if isinstance(row.new_values, dict) else {}
    for field, valid in validators.items():
        before, after = old.get(field), new.get(field)
        if before != after and all(value is None or valid(value) for value in (before, after)):
            yield field, before, after


@bp.before_request
def _admin_only():
    """Allow only signed-in, active administrators; others get the login page or a 403."""
    if not current_user.is_authenticated:
        return current_app.login_manager.unauthorized()
    if current_user.role != Role.ADMIN or not current_user.is_active:
        abort(403)
    return None


@bp.get("/")
def index():
    filters = queries.parse_filters(request.args)
    pagination, orders, changes, status = None, set(), {}, 200
    try:
        pagination = db.paginate(queries.build_query(filters), page=queries.page_number(request.args),
                                 per_page=queries.PAGE_SIZE, error_out=False)
        references = {row.resource_id for row in pagination.items if row.module == AuditModule.ORDERS and row.resource_id}
        if references:
            orders = set(db.session.scalars(db.select(Order.reference).where(Order.reference.in_(references))))
        changes = {row.id: list(_safe_changes(row)) for row in pagination.items}
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.error("Could not load the audit history.")
        status = 503
    response = make_response(render_template(
        "audit/index.html", f=filters, pg=pagination, action_labels=AuditAction.LABELS,
        action_tones=AuditAction.TONES, module_labels=AuditModule.LABELS,
        order_references=orders, changes=changes, unavailable=status == 503,
    ), status)
    response.headers["Cache-Control"] = "private, no-store"
    return response
