"""Admin analytics and reporting pages."""
import click
from flask import Blueprint, current_app

bp = Blueprint(
    "analytics",
    __name__,
    template_folder="templates",
    static_folder="static",
)


@bp.cli.command("train")
def train():
    """Train the unclaimed-order model from Laundrix's own confirmed orders (if there is enough data)."""
    from app.analytics.ml.training import NotReady, NotReliable, train_model

    try:
        run = train_model()
    except (NotReady, NotReliable) as exc:
        raise click.ClickException(str(exc)) from exc

    metrics = run.metrics
    click.echo(f"Model version {run.version} trained and set as the active model.")
    click.echo(f"Confirmed orders used: {run.n_orders} (disposed: {run.n_disposed}), "
               f"ready dates {run.data_start} to {run.data_end}")
    click.echo(
        f"Test on the newest {metrics['test_orders']} orders ({metrics['test_disposed']} disposed): "
        f"accuracy {metrics['accuracy']}, precision {metrics['precision']}, "
        f"recall {metrics['recall']}, ROC-AUC {metrics['roc_auc']}."
    )


@bp.cli.command("purge-simulated")
@click.option("--execute", is_flag=True, help="Delete the rows. Without this flag only counts them.")
def purge_simulated(execute):
    """Remove imported history rows whose outcomes are marked 'simulated' (placeholder data)."""
    from app.extensions import db
    from app.models import HistoricalTransaction

    rows = db.session.scalar(
        db.select(db.func.count(HistoricalTransaction.id)).where(HistoricalTransaction.status_source == "simulated")
    )
    click.echo(f"Imported rows with simulated outcomes: {rows}")
    if not execute:
        click.echo("Dry-run. Nothing was deleted. Add --execute to delete them.")
        return
    db.session.execute(db.delete(HistoricalTransaction).where(HistoricalTransaction.status_source == "simulated"))
    db.session.commit()
    click.echo("Deleted.")


@bp.cli.command("import-history")
@click.option(
    "--file",
    "file_path",
    required=True,
    type=click.Path(exists=True, dir_okay=False, path_type=str),
    help="Path to the historical CSV file.",
)
@click.option(
    "--source",
    "import_source",
    default=None,
    help="Stable source name used to identify imported records.",
)
@click.option(
    "--execute",
    is_flag=True,
    help="Write validated records to the database. Without this flag, runs a dry-run.",
)
def import_history(file_path, import_source, execute):
    """Validate or import historical transaction records."""
    from sqlalchemy.engine import make_url

    from app.analytics.importers.service import (
        import_historical_transactions,
    )

    database_uri = current_app.config.get("SQLALCHEMY_DATABASE_URI")
    database_name = make_url(database_uri).database

    click.echo(f"Database target: {database_name or 'unknown'}")
    click.echo(f"Mode: {'EXECUTE' if execute else 'DRY-RUN'}")

    try:
        result = import_historical_transactions(
            file_path=file_path,
            import_source=import_source,
            execute=execute,
        )
    except Exception as exc:
        raise click.ClickException(str(exc)) from exc

    click.echo(f"Source: {result['import_source']}")
    click.echo(f"CSV rows: {result['total_rows']}")
    click.echo(f"New records: {result['inserted']}")
    click.echo(f"Existing records with outcome updates: {result['updated']}")
    click.echo(f"Identical records skipped: {result['skipped']}")

    if execute:
        click.echo("Import completed.")
    else:
        click.echo("Dry-run completed. No database records were written.")


def _local_hosts():
    return {None, "", "localhost", "127.0.0.1", "::1"}


def _announce_target(execute):
    """Print which database a command will touch, and refuse remote ones unless explicitly allowed."""
    from sqlalchemy.engine import make_url

    url = make_url(current_app.config.get("SQLALCHEMY_DATABASE_URI"))
    click.echo(f"Database target: {url.database or 'unknown'} on {url.host or 'local file'}")
    click.echo(f"Mode: {'EXECUTE' if execute else 'DRY-RUN (nothing is written)'}")
    return url.host in _local_hosts()


@bp.cli.command("seed-simulated")
@click.option("--orders", default=1000, show_default=True, type=click.IntRange(100, 5000),
              help="How many simulated orders to create.")
@click.option("--span-days", default=300, show_default=True, type=click.IntRange(60, 730),
              help="How many days back the first order is.")
@click.option("--seed", default=42, show_default=True, help="Same seed = same data every time.")
@click.option("--execute", is_flag=True, help="Write to the database. Without this flag it only shows a plan.")
@click.option("--allow-remote", is_flag=True,
              help="Required when the database is not on this computer (for example TiDB). Think twice.")
@click.option("--train", "train_after", is_flag=True, help="Train the model right after seeding.")
def seed_simulated(orders, span_days, seed, execute, allow_remote, train_after):
    """Create simulated orders (marked SIM-) so the model has enough data to train on."""
    from app.analytics import seeder, simulation
    from app.analytics.ml.policy import DISPOSAL_DAYS
    from app.analytics.ml.system_data import shop_today

    is_local = _announce_target(execute)
    if execute and not is_local and not allow_remote:
        raise click.ClickException(
            "This database is not on your computer. Simulated orders would mix into REAL reports. "
            "Seed a local database instead, or add --allow-remote if you really mean it."
        )

    config = simulation.SimConfig(n_orders=orders, seed=seed, today=shop_today(),
                                  span_days=span_days, disposal_days=DISPOSAL_DAYS)

    def show(done, total):
        click.echo(f"  saved {done}/{total} orders")

    try:
        plan = seeder.seed(config, execute=execute, progress=show if execute else None)
    except seeder.SeedError as exc:
        raise click.ClickException(str(exc)) from exc

    click.echo(f"Prices from: {plan['catalog']}")
    click.echo(f"Orders: {plan['orders']}  Customers: {plan['customers']}  Items: {plan['items']}  "
               f"Payments: {plan['payments']}  Status history rows: {plan['history_rows']}")
    click.echo(f"Order dates: {plan['first_day']} to {plan['last_day']}")
    click.echo(f"Picked up: {plan['picked_up']}   Disposed: {plan['disposed']}")
    if not execute:
        click.echo("Dry-run completed. Add --execute to save these rows.")
        return
    click.echo("Seeding completed. Remove it any time with: flask analytics purge-seeded --execute")
    if train_after:
        from app.analytics.ml.training import NotReady, NotReliable, train_model

        try:
            run = train_model()
            click.echo(f"Model version {run.version} trained (ROC-AUC {run.metrics['roc_auc']}).")
        except (NotReady, NotReliable) as exc:
            click.echo(f"Not trained: {exc}")


@bp.cli.command("purge-seeded")
@click.option("--execute", is_flag=True, help="Delete the rows. Without this flag it only counts them.")
@click.option("--reset-model", is_flag=True,
              help="Also switch off the active model so it is retrained from what remains.")
@click.option("--allow-remote", is_flag=True, help="Required when the database is not on this computer.")
def purge_seeded(execute, reset_model, allow_remote):
    """Remove every simulated order and customer created by seed-simulated."""
    from app.analytics import seeder

    is_local = _announce_target(execute)
    if execute and not is_local and not allow_remote:
        raise click.ClickException("This database is not on your computer. Add --allow-remote to confirm.")
    result = seeder.purge(execute=execute, reset_model=reset_model)
    click.echo(f"Simulated orders: {result['orders']}   Simulated customers: {result['customers']}")
    if not execute:
        click.echo("Dry-run. Nothing was deleted. Add --execute to delete them.")
        return
    click.echo("Deleted.")
    if not reset_model:
        click.echo("Note: a model trained on simulated data may still be active. "
                   "Re-run with --reset-model (or `flask analytics train` once real data is enough).")

from app.analytics import routes  # noqa: E402,F401
