"""Validated context carried by dashboard KPI drill-down links."""


def dashboard_filter_context(args):
    """Return a display context only for valid, explicitly marked KPI date ranges."""
    if args.get("dashboard_filter") != "1":
        return None
    # Import lazily to avoid loading the analytics blueprint while other blueprints initialize.
    from app.analytics.charts import reporting_period

    try:
        start, end, period = reporting_period({
            key: args.get(f"dashboard_{key}", "") for key in ("days", "start", "end")
        })
    except ValueError:
        return None
    labels = {"1": "Today", "7": "Last 7 Days", "30": "Last 30 Days",
              "90": "Last 90 Days", "overall": "Overall", "custom": "Custom Date Range"}
    sources = {"orders_created": "Orders Created", "total_customers": "Total Customers",
               "revenue_collected": "Revenue Collected", "outstanding_balance": "Outstanding Balance",
               "orders_by_status": "Orders by Status", "orders_by_service": "Orders by Service"}
    source_key = args.get("dashboard_kpi", "")
    source = sources.get(source_key)
    if not source:
        return None
    return {
        "label": labels.get(period["days"], "Selected Date Range"),
        "days": period["days"], "start": start, "end": end, "kpi": source,
        "kpi_key": source_key,
    }
