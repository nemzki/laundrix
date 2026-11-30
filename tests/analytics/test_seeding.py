"""Simulated data: the generator, the database seeder, the purge and the CLI commands."""
from datetime import date

import pytest

from app.analytics import seeder, simulation as sim
from app.analytics.ml.policy import DISPOSAL_DAYS, MIN_PER_OUTCOME, MIN_TRAINING_ORDERS
from app.analytics.ml.system_data import load_records, summarize
from app.analytics.ml.training import train_model
from app.extensions import db
from app.models import (
    Customer, Order, OrderDisposal, OrderItem, OrderStatusHistory, Payment, PaymentMethod, UnclaimedModelRun,
)
from app.models.staff_credential import utcnow

TODAY = date(2026, 11, 29)


def config(n=400, seed=42):
    return sim.SimConfig(n_orders=n, seed=seed, today=TODAY, disposal_days=DISPOSAL_DAYS)


@pytest.fixture()
def cash(app):
    method = PaymentMethod(code="cash", label="Cash", is_active=True, requires_reference=False)
    db.session.add(method)
    db.session.commit()
    return method


# ------------------------------------------------------------------ the generator (no database)
def test_generator_is_repeatable_and_marked():
    a, ca = sim.generate_orders(config())
    b, cb = sim.generate_orders(config())
    assert a == b and ca == cb
    assert len(a) == 400
    assert all(o["reference"].startswith(sim.SIM_PREFIX) and len(o["reference"]) <= 24 for o in a)
    assert len({o["reference"] for o in a}) == 400
    assert all(c["contact"].startswith(sim.SIM_CONTACT_PREFIX) for c in ca)
    assert sim.generate_orders(config(seed=7))[0] != a              # a different seed gives different data


def test_generated_orders_are_internally_valid():
    orders, _ = sim.generate_orders(config())
    now = sim._local_to_utc(sim.datetime(2026, 11, 29, 17, 0))
    for o in orders:
        assert o["total"] == sum(line["line_total"] for line in o["items"]) and o["total"] > 0
        times = [t for _a, _b, t in o["history"]]
        assert times == sorted(times) and times[0] == o["created_at"] and times[-1] <= now
        assert o["history"][0][0] is None and o["history"][0][1] == sim.RECEIVED
        paid = sum(p["amount"] for p in o["payments"])
        assert all(p["amount"] > 0 and p["paid_at"] <= now for p in o["payments"]) and paid <= o["total"]
        if o["disposed_at"]:
            assert o["disposed_at"] <= now
            assert not any(b in (sim.RELEASED, sim.COMPLETED) for _a, b, _t in o["history"])   # never both


def test_generator_has_enough_of_each_outcome_to_train():
    orders, _ = sim.generate_orders(config(1000))
    disposed = sum(1 for o in orders if o["disposed_at"])
    picked = sum(1 for o in orders if any(b == sim.RELEASED for _a, b, _t in o["history"]))
    assert disposed >= 60 and picked >= 600


# ------------------------------------------------------------------ the database seeder
def test_dry_run_writes_nothing(app, cash):
    plan = seeder.seed(config(), execute=False)
    assert plan["orders"] == 400 and plan["executed"] is False
    assert db.session.scalar(db.select(db.func.count(Order.id))) == 0
    assert db.session.scalar(db.select(db.func.count(Customer.id))) == 0


def test_seed_writes_every_table_and_is_trainable(app, cash):
    plan = seeder.seed(config(), execute=True, batch=40)
    assert db.session.scalar(db.select(db.func.count(Order.id))) == 400
    assert db.session.scalar(db.select(db.func.count(Customer.id))) == plan["customers"]
    assert db.session.scalar(db.select(db.func.count(OrderItem.id))) == plan["items"]
    assert db.session.scalar(db.select(db.func.count(Payment.id))) == plan["payments"]
    assert db.session.scalar(db.select(db.func.count(OrderStatusHistory.id))) == plan["history_rows"]
    assert db.session.scalar(db.select(db.func.count(OrderDisposal.id))) == plan["disposed"]

    # the live order properties agree with what was simulated
    order = db.session.execute(db.select(Order).order_by(Order.id)).scalars().first()
    assert order.total == sum(i.line_total for i in order.items) and order.payment_status in ("paid", "partial", "unpaid")

    records, today = load_records(TODAY)
    info = summarize(records, TODAY)
    assert info["enough"], info["missing"]
    assert info["labelled"] >= MIN_TRAINING_ORDERS and info["disposed"] >= MIN_PER_OUTCOME
    run = train_model(records, TODAY)
    assert run.is_active and run.n_orders == info["labelled"] and run.metrics["roc_auc"] >= 0.6


def test_seeding_twice_is_refused(app, cash):
    seeder.seed(config(), execute=True)
    with pytest.raises(seeder.SeedError, match="already exists"):
        seeder.seed(config(), execute=False)


def test_seeding_needs_a_payment_method(app):
    with pytest.raises(seeder.SeedError, match="payment method"):
        seeder.seed(config(), execute=False)


def test_purge_removes_only_simulated_rows(app, cash):
    real_customer = Customer(full_name="Real Person", contact_number="09171234567", contact_normalized="09171234567")
    db.session.add(real_customer)
    db.session.flush()
    db.session.add(Order(reference="T000001", customer_id=real_customer.id, customer_name="Real Person",
                         customer_contact="09171234567", status="order_received", subtotal=100, total=100,
                         created_at=utcnow(), payment_arrangement="full"))
    db.session.commit()
    seeder.seed(config(), execute=True)

    dry = seeder.purge(execute=False)
    assert dry["orders"] == 400 and db.session.scalar(db.select(db.func.count(Order.id))) == 401

    seeder.purge(execute=True)
    assert [o.reference for o in db.session.scalars(db.select(Order)).all()] == ["T000001"]
    assert [c.full_name for c in db.session.scalars(db.select(Customer)).all()] == ["Real Person"]
    assert db.session.scalar(db.select(db.func.count(Payment.id))) == 0
    seeder.seed(config(), execute=False)                            # can be seeded again after a purge


def test_purge_can_switch_off_the_model(app, cash):
    seeder.seed(config(), execute=True)
    train_model(*load_records(TODAY))
    assert db.session.scalar(db.select(db.func.count(UnclaimedModelRun.id)).where(UnclaimedModelRun.is_active.is_(True))) == 1
    result = seeder.purge(execute=True, reset_model=True)
    assert result["model_reset"] is True
    assert db.session.scalar(db.select(db.func.count(UnclaimedModelRun.id)).where(UnclaimedModelRun.is_active.is_(True))) == 0


# ------------------------------------------------------------------ the flask commands
def test_cli_dry_run_then_execute_then_purge(app, cash):
    runner = app.test_cli_runner()
    out = runner.invoke(args=["analytics", "seed-simulated", "--orders", "100"])
    assert out.exit_code == 0 and "Dry-run completed" in out.output
    assert db.session.scalar(db.select(db.func.count(Order.id))) == 0

    out = runner.invoke(args=["analytics", "seed-simulated", "--orders", "100", "--execute"])
    assert out.exit_code == 0 and "Seeding completed" in out.output
    assert db.session.scalar(db.select(db.func.count(Order.id))) == 100

    out = runner.invoke(args=["analytics", "seed-simulated", "--orders", "100", "--execute"])
    assert out.exit_code != 0 and "already exists" in out.output

    out = runner.invoke(args=["analytics", "purge-seeded", "--execute"])
    assert out.exit_code == 0 and "Deleted" in out.output
    assert db.session.scalar(db.select(db.func.count(Order.id))) == 0
