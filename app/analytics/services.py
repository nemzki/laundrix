"""Everything the Analytics & Reports page shows. Read-only apart from the automatic model
training described in app/analytics/ml/training.py."""
from app.analytics.charts import get_chart_data
from app.analytics.ml.policy import DISPOSAL_DAYS
from app.analytics.ml.predictions import get_waiting_orders, summarize_model
from app.analytics.ml.system_data import load_records
from app.analytics.ml.training import ensure_model, get_active_run
from app.extensions import db
from app.models import Order, OrderDisposal


def get_recent_disposals(limit=10):
    """Live orders an admin marked as disposed (newest first), so a mistake can be undone."""
    rows = db.session.execute(
        db.select(Order.id, Order.reference, Order.customer_name, Order.total, OrderDisposal.disposed_at)
        .join(OrderDisposal, OrderDisposal.order_id == Order.id)
        .order_by(OrderDisposal.disposed_at.desc(), OrderDisposal.id.desc())
        .limit(limit)
    ).all()
    total = db.session.scalar(db.select(db.func.count(OrderDisposal.id))) or 0
    return {
        "total": int(total),
        "rows": [
            {"order_id": r.id, "reference": r.reference, "customer_name": r.customer_name,
             "total": r.total, "disposed_at": r.disposed_at}
            for r in rows
        ],
    }


def _monitoring(run, today, records):
    waiting = get_waiting_orders(run, today, records)
    return {
        "waiting": waiting,
        "waiting_summary": {
            "count": len(waiting),
            "high_risk": sum(w["band"] == "High" for w in waiting),
            "overdue": sum(w["days_left"] < 0 for w in waiting),
        },
        "disposals": get_recent_disposals(),
    }


def refresh_monitoring():
    """Read the current pickup queue and predictions using the active model."""
    records, today = load_records()
    run = get_active_run()
    return {"ml": {"scores_available": run is not None}, **_monitoring(run, today, records)}


def get_waiting_page_report():
    """Build the pickup queue with the same model setup and eligible records as the dashboard."""
    records, today = load_records()
    run, _status, _message, _info = ensure_model(records, today)
    return {"ml": {"scores_available": run is not None}, **_monitoring(run, today, records)}


def get_analytics_report(days, charts=None):
    """Build everything the Analytics & Reports page needs.

    Loads the history, makes sure a trained model exists, scores the orders still waiting for pickup,
    and returns the charts, the model summary, the waiting orders with their risk and recent disposals."""
    records, today = load_records()
    run, status, message, info = ensure_model(records, today)
    return {
        "today": today,
        "disposal_days": DISPOSAL_DAYS,
        "charts": get_chart_data(days) if charts is None else charts,
        "ml": {
            "status": status,            # trained / not_ready / not_reliable / error
            "message": message,
            "info": info,
            "model": summarize_model(run),
            "scores_available": run is not None,
        },
        **_monitoring(run, today, records),
    }
