"""Forgot password: link on the sign-in page, generic responses, single-use expiring links."""
import re

import pytest
from werkzeug.security import check_password_hash

from app.auth import password_reset as pr
from app.extensions import db
from app.models import AccountStatus, AuthEvent, Role, User
from tests.staffmgmt.conftest import GOOD_PASSWORD
from tests.staffmgmt.test_unified_login import make_admin, make_staff, sign_in, signed_in

NEW_PASSWORD = "Brand-New-Passw0rd!x"


@pytest.fixture()
def captured(app):
    """Stand-in for the administrator step: `captured.issue(user)` returns the link the CLI would print."""
    class Links(list):
        def issue(self, user):
            link = pr.issue_link(user)
            self.append((user.email, link))
            return link
    return Links()


def test_login_page_links_to_forgot_password(app):
    page = app.test_client().get("/auth/login").get_data(as_text=True)
    assert "Forgot password?" in page and "/auth/forgot-password" in page
    # sits after the password field and before the Sign In button
    assert page.index('id="password"') < page.index("Forgot password?") < page.index("data-auth-submit")


def test_forgot_page_renders(app):
    page = app.test_client().get("/auth/forgot-password")
    assert page.status_code == 200 and b"Request Reset" in page.data


def test_same_answer_for_known_and_unknown_accounts(app, make_user):
    make_admin(make_user)
    c = app.test_client()
    known = c.post("/auth/forgot-password", data={"identifier": "admin"})
    unknown = c.post("/auth/forgot-password", data={"identifier": "nobody"})
    assert known.status_code == unknown.status_code == 200
    assert b"contact your administrator" in known.data
    assert known.data == unknown.data or b"contact your administrator" in unknown.data


def test_request_is_logged_but_sends_nothing(app, make_user):
    admin = make_admin(make_user)
    app.test_client().post("/auth/forgot-password", data={"identifier": "admin"})
    ev = db.session.execute(db.select(AuthEvent).filter_by(event="password_reset_requested")).scalar_one()
    assert ev.target_user_id == admin.id and ev.success
    assert not hasattr(pr, "_send_link") and not hasattr(pr, "mail_configured")   # no e-mail code left


def test_admin_can_reset_and_link_is_single_use(app, make_user, captured):
    admin = make_admin(make_user)
    c = app.test_client()
    link = captured.issue(admin)
    assert c.get(link).status_code == 200

    done = c.post(link, data={"password": NEW_PASSWORD, "confirm_password": NEW_PASSWORD})
    assert done.status_code == 302 and done.headers["Location"].endswith("/auth/login")
    db.session.refresh(admin)
    assert check_password_hash(admin.password_hash, NEW_PASSWORD)
    sign_in(c, "admin", NEW_PASSWORD)
    assert signed_in(c)
    c2 = app.test_client()
    assert c2.get(link).status_code == 400          # the same link no longer works


def test_staff_can_reset_and_lockout_is_cleared(app, captured):
    staff = make_staff()
    staff.staff_credential.failed_attempts = 3
    db.session.commit()
    c = app.test_client()
    link = captured.issue(staff)
    c.post(link, data={"password": NEW_PASSWORD, "confirm_password": NEW_PASSWORD})
    db.session.refresh(staff.staff_credential)
    assert check_password_hash(staff.staff_credential.password_hash, NEW_PASSWORD)
    assert staff.staff_credential.failed_attempts == 0
    sign_in(c, "sam@example.com", NEW_PASSWORD)
    assert signed_in(c)


def test_weak_or_mismatched_password_rejected(app, make_user, captured):
    admin = make_admin(make_user)
    c = app.test_client()
    link = captured.issue(admin)
    assert c.post(link, data={"password": "short", "confirm_password": "short"}).status_code == 400
    assert c.post(link, data={"password": NEW_PASSWORD, "confirm_password": NEW_PASSWORD + "x"}).status_code == 400
    db.session.refresh(admin)
    assert check_password_hash(admin.password_hash, GOOD_PASSWORD)        # unchanged


def test_expired_and_tampered_links_rejected(app, make_user):
    admin = make_admin(make_user)
    token = pr.make_token(admin)
    c = app.test_client()
    assert c.get(f"/auth/reset-password/{token}").status_code == 200
    assert c.get(f"/auth/reset-password/{token}x").status_code == 400
    app.config["PASSWORD_RESET_MAX_AGE_MINUTES"] = 0
    import time; time.sleep(1.1)
    assert c.get(f"/auth/reset-password/{token}").status_code == 400


def test_google_only_and_blocked_accounts_cannot_reset(app, make_user):
    google_only = make_user("g@example.com", role=Role.ADMIN)                     # no password
    suspended = make_admin(make_user, username="susp", email="susp@example.com",
                           status=AccountStatus.SUSPENDED)
    assert not pr.eligible(google_only) and not pr.eligible(suspended)
    c = app.test_client()
    assert c.get(f"/auth/reset-password/{pr.make_token(suspended)}").status_code == 400


def test_reset_is_audited_without_secrets(app, make_user, captured):
    admin = make_admin(make_user)
    c = app.test_client()
    link = captured.issue(admin)
    c.post(link, data={"password": NEW_PASSWORD, "confirm_password": NEW_PASSWORD})
    events = list(db.session.execute(db.select(AuthEvent)).scalars())
    assert {"password_reset_link_issued", "password_reset_completed"} <= {e.event for e in events}
    for e in events:
        assert NEW_PASSWORD not in (e.detail or "") and "reset-password" not in (e.detail or "")


def test_empty_identifier_rejected(app):
    assert app.test_client().post("/auth/forgot-password", data={"identifier": " "}).status_code == 400
