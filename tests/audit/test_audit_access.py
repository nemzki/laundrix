"""Only administrators can read Audit Logs, and nobody can write through the web."""
from app.extensions import db
from app.models import AuditLog
from tests.audit.conftest import add_row

SETTINGS = "/settings"
AUDIT_URL = "/admin/audit-logs/"


def test_admin_sees_a_standalone_page_and_it_is_not_cached(admin_client):
    add_row(description="Hello audit")
    r = admin_client.get(AUDIT_URL)
    html = r.get_data(as_text=True)
    assert r.status_code == 200 and "Hello audit" in html and 'id="audit-logs"' in html
    assert "Review recorded system activities and user actions." in html
    assert "no-store" in r.headers["Cache-Control"]
    settings = admin_client.get(SETTINGS).get_data(as_text=True)
    assert "Account &amp; security" in settings and "Hello audit" not in settings and 'id="audit-logs"' not in settings


def test_staff_settings_page_never_contains_audit_data(staff_client):
    add_row(description="TOP-SECRET-ROW")
    for q in ("", "?q=sam&action=update&page=2"):
        r = staff_client.get(SETTINGS + q)
        html = r.get_data(as_text=True)
        assert r.status_code == 200
        assert "TOP-SECRET-ROW" not in html and 'id="audit-logs"' not in html and "Audit logs" not in html


def test_audit_url_is_admin_only(anon_client, staff_client, admin_client):
    r = anon_client.get(AUDIT_URL)
    assert r.status_code == 302 and "/auth/login" in r.headers["Location"]
    assert staff_client.get(AUDIT_URL + "?q=x").status_code == 403
    assert admin_client.get(AUDIT_URL + "?q=sam").status_code == 200


def test_sidebar_link_is_only_available_to_admins(admin_client, staff_client):
    assert AUDIT_URL in admin_client.get("/orders/").get_data(as_text=True)
    assert AUDIT_URL in admin_client.get("/dashboard/").get_data(as_text=True)
    assert AUDIT_URL not in staff_client.get("/orders/").get_data(as_text=True)


def test_audit_page_omits_stored_change_metadata(admin_client):
    add_row(old_values={"status": "Old status", "password": "private-value",
                        "payload": "raw-value", "metadata": {"token": "nested-value"}},
            new_values={"status": "New status"})
    html = admin_client.get(AUDIT_URL).get_data(as_text=True)
    assert "Updated something" in html
    assert all(value not in html for value in ("Old status", "New status", "private-value", "raw-value", "nested-value"))


def test_details_only_show_allowlisted_metadata(admin_client):
    add_row(description="Order moved", old_values={"status": "Processing", "api_key": "private-secret"},
            new_values={"status": "Ready for Pickup", "biometric": {"raw": "private-document"}})
    html = admin_client.get(AUDIT_URL).get_data(as_text=True)
    assert "Recorded changes" in html and "Processing" in html and "Ready for Pickup" in html
    assert "private-secret" not in html and "private-document" not in html


def test_audit_query_failure_offers_retry(admin_client, monkeypatch):
    from sqlalchemy.exc import SQLAlchemyError
    from app.audit import queries

    def fail(_):
        raise SQLAlchemyError("private-db-error")

    monkeypatch.setattr(queries, "build_query", fail)
    response = admin_client.get(AUDIT_URL + "?actor=Sam")
    html = response.get_data(as_text=True)
    assert response.status_code == 503
    assert "Audit logs could not be loaded." in html and "?actor=Sam" in html
    assert "private-db-error" not in html


def test_there_is_no_way_to_write_or_delete_over_http(admin_client, staff_client):
    row = add_row()
    for client in (admin_client, staff_client):
        for method in ("post", "put", "patch", "delete"):
            r = getattr(client, method)(AUDIT_URL + str(row.id), json={"description": "x"})
            assert r.status_code in (403, 404, 405), (method, r.status_code)
        assert client.post(AUDIT_URL, json={}).status_code in (403, 405)
    db.session.expire_all()
    assert db.session.scalar(db.select(db.func.count(AuditLog.id))) == 1
    assert db.session.get(AuditLog, row.id).description == "Updated something"
