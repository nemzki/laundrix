"""Forgot password: link on the sign-in page; Google verification, then a new password (single-use, expiring)."""
import time

import pytest
from flask import redirect
from werkzeug.security import check_password_hash

from app.auth import password_reset as pr
from app.extensions import db, oauth
from app.models import AccountStatus, AuthEvent, Role
from tests.staffmgmt.conftest import GOOD_PASSWORD
from tests.staffmgmt.test_unified_login import make_admin, make_staff, sign_in, signed_in

NEW_PASSWORD = "Brand-New-Passw0rd!x"


@pytest.fixture()
def google(monkeypatch):
    """Fake Google: `google.as_(email)` sets who the next callback will report."""
    state = {"info": None}
    monkeypatch.setattr(oauth.google, "authorize_redirect",
                        lambda uri, **kw: redirect("https://accounts.google.test/choose"))
    monkeypatch.setattr(oauth.google, "authorize_access_token", lambda: {"userinfo": state["info"]})

    class G:
        @staticmethod
        def as_(email, sub="g-sub-1", verified=True):
            state["info"] = {"sub": sub, "email": email, "email_verified": verified}
    return G


def verify(client, google, email, **kw):
    """Run 'Forgot password' -> Google -> callback as this Google account. Returns the callback response."""
    google.as_(email, **kw)
    assert client.post("/auth/forgot-password").status_code == 302
    return client.get("/auth/callback")


def set_password(client, password=NEW_PASSWORD, confirm=None):
    return client.post("/auth/reset-password",
                       data={"password": password, "confirm_password": password if confirm is None else confirm})


def test_login_page_links_to_forgot_password(app):
    page = app.test_client().get("/auth/login").get_data(as_text=True)
    assert "Forgot password?" in page and "/auth/forgot-password" in page
    assert page.index('id="password"') < page.index("Forgot password?") < page.index("data-auth-submit")


def test_forgot_page_offers_google_verification(app):
    page = app.test_client().get("/auth/forgot-password")
    assert page.status_code == 200 and b"Verify with Google" in page.data


def test_reset_page_needs_verification_first(app):
    r = app.test_client().get("/auth/reset-password")
    assert r.status_code == 302 and r.headers["Location"].endswith("/auth/forgot-password")
    assert set_password(app.test_client()).status_code == 302


def test_admin_verifies_with_google_then_resets(app, make_user, google):
    admin = make_admin(make_user, email="boss@gmail.com")
    c = app.test_client()
    r = verify(c, google, "Boss@Gmail.com")
    assert r.headers["Location"].endswith("/auth/reset-password")
    assert not signed_in(c)                                   # verification does not sign anyone in
    assert c.get("/auth/reset-password").status_code == 200

    done = set_password(c)
    assert done.status_code == 302 and done.headers["Location"].endswith("/auth/login")
    db.session.refresh(admin)
    assert check_password_hash(admin.password_hash, NEW_PASSWORD)
    sign_in(c, "admin", NEW_PASSWORD)
    assert signed_in(c)


def test_verification_is_single_use(app, make_user, google):
    make_admin(make_user, email="boss@gmail.com")
    c = app.test_client()
    verify(c, google, "boss@gmail.com")
    set_password(c)
    again = c.get("/auth/reset-password")                     # session was cleared after success
    assert again.status_code == 302 and again.headers["Location"].endswith("/auth/forgot-password")


def test_replayed_session_is_void_after_password_change(app, make_user, google):
    admin = make_admin(make_user, email="boss@gmail.com")
    c = app.test_client()
    verify(c, google, "boss@gmail.com")
    pr_before = c.get("/auth/reset-password")
    assert pr_before.status_code == 200
    from werkzeug.security import generate_password_hash
    admin.password_hash = generate_password_hash("Changed-Elsewhere-77!")   # e.g. changed by an admin meanwhile
    db.session.commit()
    assert c.get("/auth/reset-password").status_code == 302                  # fingerprint no longer matches


def test_staff_can_reset_and_lockout_is_cleared(app, google):
    staff = make_staff()
    staff.staff_credential.failed_attempts = 3
    db.session.commit()
    c = app.test_client()
    verify(c, google, "sam@example.com")
    set_password(c)
    db.session.refresh(staff.staff_credential)
    assert check_password_hash(staff.staff_credential.password_hash, NEW_PASSWORD)
    assert staff.staff_credential.failed_attempts == 0
    sign_in(c, "sam@example.com", NEW_PASSWORD)
    assert signed_in(c)


def test_weak_or_mismatched_password_rejected(app, make_user, google):
    admin = make_admin(make_user, email="boss@gmail.com")
    c = app.test_client()
    verify(c, google, "boss@gmail.com")
    assert set_password(c, "short").status_code == 400
    assert set_password(c, NEW_PASSWORD, NEW_PASSWORD + "x").status_code == 400
    db.session.refresh(admin)
    assert check_password_hash(admin.password_hash, GOOD_PASSWORD)        # unchanged
    assert set_password(c).status_code == 302                             # can still finish afterwards


def test_expired_verification_rejected(app, make_user, google):
    make_admin(make_user, email="boss@gmail.com")
    c = app.test_client()
    verify(c, google, "boss@gmail.com")
    with c.session_transaction() as sess:
        sess["pw_reset_at"] = int(time.time()) - 3600
    assert c.get("/auth/reset-password").status_code == 302
    assert set_password(c).status_code == 302
    assert not check_password_hash(db.session.execute(db.select(pr.User)).scalars().first().password_hash, NEW_PASSWORD)


@pytest.mark.parametrize("who, kw", [
    ("nobody@gmail.com", {}),                       # no such account
    ("boss@gmail.com", {"verified": False}),        # Google says the email is unverified
])
def test_wrong_or_unverified_google_account_denied(app, make_user, google, who, kw):
    make_admin(make_user, email="boss@gmail.com")
    c = app.test_client()
    r = verify(c, google, who, **kw)
    assert r.headers["Location"].endswith("/auth/forgot-password")
    assert c.get("/auth/reset-password").status_code == 302
    assert db.session.execute(db.select(AuthEvent).filter_by(event="password_reset_denied")).first()


def test_google_only_blocked_and_other_google_id_denied(app, make_user, google):
    make_user("g@gmail.com", role=Role.ADMIN)                                      # no password at all
    make_admin(make_user, username="susp", email="susp@gmail.com", status=AccountStatus.SUSPENDED)
    make_admin(make_user, username="linked", email="linked@gmail.com", google_sub="someone-else")
    for email in ("g@gmail.com", "susp@gmail.com", "linked@gmail.com"):
        c = app.test_client()
        r = verify(c, google, email)
        assert r.headers["Location"].endswith("/auth/forgot-password"), email


def test_reset_is_audited_without_secrets(app, make_user, google):
    make_admin(make_user, email="boss@gmail.com")
    c = app.test_client()
    verify(c, google, "boss@gmail.com")
    set_password(c)
    events = list(db.session.execute(db.select(AuthEvent)).scalars())
    assert {"password_reset_verified", "password_reset_completed"} <= {e.event for e in events}
    assert all(NEW_PASSWORD not in (e.detail or "") for e in events)


def test_normal_google_sign_in_is_unaffected(app, make_user, monkeypatch):
    admin = make_user("boss@gmail.com", role=Role.ADMIN)
    monkeypatch.setattr(oauth.google, "authorize_access_token", lambda: {
        "userinfo": {"sub": "g-normal", "email": admin.email, "email_verified": True}})
    c = app.test_client()
    assert c.get("/auth/callback").status_code == 302
    assert signed_in(c)
