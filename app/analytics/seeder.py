"""Writes simulated orders into the database (and removes them again).

Everything is created through the normal tables (customers, orders, order items, status history,
payments, disposals) so the Analytics page, the model training and the predictions treat it exactly
like real data. Every simulated row can be recognised and removed:

    orders     reference starts with  SIM-
    customers  contact number starts with 0999
"""
from decimal import Decimal

from sqlalchemy import exists, func

from app.analytics import simulation as sim
from app.extensions import db
from app.models import (
    Customer,
    Order,
    OrderDisposal,
    OrderItem,
    OrderStatusHistory,
    Payment,
    PaymentMethod,
    Service,
    ServiceAddon,
    ServicePackage,
    UnclaimedModelRun,
)


class SeedError(ValueError):
    """A normal, explainable problem (message is safe to show to the person running the command)."""


def load_catalog():
    """The shop's real, active prices as simple dicts (so simulated totals look like real totals)."""
    entries = []
    for svc in db.session.scalars(db.select(Service).where(Service.is_active.is_(True))):
        if svc.pricing_unit:
            entries.append({"item_type": "service", "ref_id": svc.id, "name": svc.name,
                            "description": svc.description, "unit": svc.pricing_unit, "price": Decimal(svc.price)})
    for pkg in db.session.scalars(db.select(ServicePackage).where(ServicePackage.is_active.is_(True))):
        entries.append({"item_type": "package", "ref_id": pkg.id, "name": pkg.name,
                        "description": pkg.description, "unit": "package", "price": Decimal(pkg.price)})
    for add in db.session.scalars(db.select(ServiceAddon).where(ServiceAddon.is_active.is_(True),
                                                                 ServiceAddon.is_chargeable.is_(True))):
        entries.append({"item_type": "addon", "ref_id": add.id, "name": add.name,
                        "description": add.description, "unit": "unit", "price": Decimal(add.price)})
    if not any(e["item_type"] in ("service", "package") for e in entries):
        return None                        # empty catalog -> the simulation uses its built-in price list
    return entries


def simulated_counts():
    """How many simulated rows exist right now."""
    return {
        "orders": db.session.scalar(db.select(func.count(Order.id)).where(Order.reference.like(f"{sim.SIM_PREFIX}%"))) or 0,
        "customers": db.session.scalar(
            db.select(func.count(Customer.id)).where(Customer.contact_normalized.like(f"{sim.SIM_CONTACT_PREFIX}%"))) or 0,
    }


def _summary(orders, customers, catalog_used):
    dates = [o["created_at"].date() for o in orders]
    return {
        "orders": len(orders), "customers": len(customers),
        "items": sum(len(o["items"]) for o in orders), "payments": sum(len(o["payments"]) for o in orders),
        "history_rows": sum(len(o["history"]) for o in orders),
        "disposed": sum(1 for o in orders if o["disposed_at"]),
        "picked_up": sum(1 for o in orders if any(b in (sim.RELEASED, sim.COMPLETED) for _a, b, _t in o["history"])),
        "first_day": min(dates), "last_day": max(dates), "catalog": "your catalog prices" if catalog_used else "built-in price list",
    }


def seed(config, execute=False, batch=50, progress=None):
    """Generate simulated orders and (when execute=True) save them in ONE transaction.

    Returns a summary dict. Raises SeedError for problems such as no payment methods, or simulated
    rows that already exist (run purge-seeded first so the data never doubles up).
    """
    methods = db.session.scalars(
        db.select(PaymentMethod).where(PaymentMethod.is_active.is_(True)).order_by(PaymentMethod.sort_order, PaymentMethod.id)
    ).all()
    if not methods:
        raise SeedError("There are no active payment methods. Open Admin > Payments and add Cash first.")
    by_code = {m.code: m for m in methods}
    catalog = load_catalog()

    existing = simulated_counts()
    if existing["orders"] or existing["customers"]:
        raise SeedError(
            f"Simulated data already exists ({existing['orders']} orders, {existing['customers']} customers). "
            "Run `flask analytics purge-seeded --execute` first, then seed again."
        )

    orders, customers = sim.generate_orders(config, catalog, tuple(by_code))
    summary = _summary(orders, customers, catalog is not None)
    summary["executed"] = execute
    if not execute:
        return summary

    try:
        first_seen = {}
        for o in orders:
            first_seen.setdefault(o["customer_index"], o["created_at"])
        rows = [Customer(full_name=c["name"], contact_number=c["contact"], contact_normalized=c["contact"],
                         created_at=first_seen[i]) for i, c in enumerate(customers)]
        db.session.add_all(rows)
        db.session.flush()                                   # gives every customer its id

        for start in range(0, len(orders), batch):
            for o in orders[start:start + batch]:
                customer = rows[o["customer_index"]]
                order = Order(
                    reference=o["reference"], customer_id=customer.id, customer_name=customer.full_name,
                    customer_contact=customer.contact_number, status=o["status"], subtotal=o["total"],
                    discount_total=Decimal("0.00"), total=o["total"], notes=sim.SIM_NOTE,
                    created_at=o["created_at"], received_at=o["created_at"], updated_at=o["history"][-1][2],
                    payment_arrangement=o["arrangement"], sms_consent=False,
                )
                for line in o["items"]:
                    order.items.append(OrderItem(
                        item_type=line["item_type"], name=line["name"], description=line["description"],
                        quantity=line["quantity"], unit=line["unit"], unit_price=line["unit_price"],
                        line_total=line["line_total"], customer_supplied=False,
                        service_id=line["ref_id"] if line["item_type"] == "service" else None,
                        package_id=line["ref_id"] if line["item_type"] == "package" else None,
                        addon_id=line["ref_id"] if line["item_type"] == "addon" else None,
                    ))
                for from_status, to_status, when in o["history"]:
                    order.history.append(OrderStatusHistory(
                        from_status=from_status, to_status=to_status, note="Simulated", created_at=when))
                for p in o["payments"]:
                    method = by_code.get(p["method_code"]) or methods[0]
                    Payment(order=order, kind="payment", method_id=method.id, method_code=method.code,
                            method_label=method.label, amount=p["amount"], paid_at=p["paid_at"],
                            created_at=p["paid_at"], notes="Simulated",
                            reference=f"SIM{o['reference'][-8:]}" if method.requires_reference else None)
                if o["disposed_at"]:
                    OrderDisposal(order=order, disposed_at=o["disposed_at"])
                db.session.add(order)
            db.session.flush()
            if progress:
                progress(min(start + batch, len(orders)), len(orders))
        db.session.commit()                                  # all or nothing
    except Exception:
        db.session.rollback()
        raise
    return summary


def purge(execute=False, reset_model=False):
    """Delete every simulated order/customer (and optionally switch off the model trained on them)."""
    ids = db.session.scalars(db.select(Order.id).where(Order.reference.like(f"{sim.SIM_PREFIX}%"))).all()
    result = {"orders": len(ids), "customers": simulated_counts()["customers"], "executed": execute, "model_reset": False}
    if not execute:
        return result
    try:
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            for model in (Payment, OrderDisposal, OrderStatusHistory, OrderItem):   # children first (payments are RESTRICT)
                db.session.execute(db.delete(model).where(model.order_id.in_(chunk)))
            db.session.execute(db.delete(Order).where(Order.id.in_(chunk)))
        db.session.execute(
            db.delete(Customer).where(Customer.contact_normalized.like(f"{sim.SIM_CONTACT_PREFIX}%"),
                                      ~exists().where(Order.customer_id == Customer.id))
        )
        if reset_model:
            db.session.execute(db.update(UnclaimedModelRun).where(UnclaimedModelRun.data_source == "system")
                               .values(is_active=False))
            result["model_reset"] = True
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise
    return result
