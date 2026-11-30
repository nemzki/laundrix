"""Forgot-password: signed, expiring, single-use reset links for administrators and staff.

Design (no new database table):

* The link carries a signed token (itsdangerous, SECRET_KEY) holding the user id and a short
  fingerprint of the CURRENT password hash. Changing the password changes the fingerprint, so a link
  stops working the moment it is used (or the password changes any other way). It also expires after
  PASSWORD_RESET_MAX_AGE_MINUTES.
* Only accounts that can actually sign in with a password get a link (same rules as the sign-in form).
  Google-only, blocked or unknown accounts get nothing, and the page says the same thing in every case.
* Nothing is e-mailed (for now). The public "Forgot password?" page only records the request in the
  audit log; an administrator issues the link with `flask reset-password-link <username-or-email>` and
  hands it to the person.
* Passwords are validated and hashed exactly like the rest of the app (bootstrap.password_problems).
"""
import hashlib
from flask import current_app, url_for
from itsdangerous import BadData, URLSafeTimedSerializer
from werkzeug.security import generate_password_hash

from app.auth.bootstrap import password_problems
from app.auth.credentials import _find_user, _may_try_password, _password_enabled
from app.core.audit import record_event
from app.extensions import db
from app.models import Role

_SALT = "laundrix-password-reset"


# ---- tokens ------------------------------------------------------------------------------
def _serializer():
    """Signer bound to this app's SECRET_KEY."""
    return URLSafeTimedSerializer(current_app.config["SECRET_KEY"], salt=_SALT)


def _current_hash(user):
    """The stored password hash this user currently signs in with (admin or staff)."""
    if user.role == Role.ADMIN:
        return user.password_hash or ""
    cred = user.staff_credential
    return (cred.password_hash if cred else "") or ""


def _fingerprint(user):
    """Short digest of the current password hash; it changes whenever the password does."""
    return hashlib.sha256(_current_hash(user).encode()).hexdigest()[:20]


def make_token(user) -> str:
    """Create a reset token for this user (valid until it expires or the password changes)."""
    return _serializer().dumps({"uid": user.id, "fp": _fingerprint(user)})


def user_from_token(token):
    """Return the user a token is valid for, or None (bad, expired, already used, or ineligible)."""
    max_age = current_app.config["PASSWORD_RESET_MAX_AGE_MINUTES"] * 60
    try:
        data = _serializer().loads(token or "", max_age=max_age)
        uid, fp = int(data["uid"]), str(data["fp"])
    except (BadData, KeyError, TypeError, ValueError):
        return None
    user = db.session.get(_user_model(), uid)
    if user is None or not eligible(user) or fp != _fingerprint(user):
        return None
    return user


def _user_model():
    """Late import keeps this module free of import cycles."""
    from app.models import User
    return User


def eligible(user) -> bool:
    """True if this account may sign in with a password, and so may reset it."""
    cred = user.staff_credential if user.role == Role.STAFF else None
    return bool(_password_enabled(user, cred) and _may_try_password(user) and _current_hash(user))


# ---- the actions ---------------------------------------------------------------------------------
def request_reset(identifier) -> None:
    """Handle 'I forgot my password': note it in the audit log so an administrator can follow up.

    Always returns None and behaves the same for every identifier, so the page can't be used to find
    out which accounts exist. No link is created or sent here."""
    user, ident = _find_user(identifier, None)
    ok = user is not None and eligible(user)
    record_event("password_reset_requested", success=ok, target=user if ok else None,
                 email=ident or None, commit=True)


def issue_link(user) -> str:
    """Administrator action (CLI): a fresh reset link for this account, built from APP_BASE_URL."""
    with current_app.test_request_context():
        path = url_for("auth.reset_password", token=make_token(user))
    record_event("password_reset_link_issued", target=user, detail="Issued by an administrator", commit=True)
    return current_app.config["APP_BASE_URL"] + path


def complete_reset(user, new_password, confirm):
    """Set the new password. Returns an error string, or None on success."""
    if new_password != confirm:
        return "The two passwords do not match."
    problems = password_problems(new_password, user.username or (user.email or "").split("@")[0])
    if problems:
        return "Your password " + "; ".join(problems) + "."
    new_hash = generate_password_hash(new_password)
    if user.role == Role.ADMIN:
        user.password_hash = new_hash
        user.failed_login_attempts, user.locked_until = 0, None
    else:
        cred = user.staff_credential
        cred.password_hash = new_hash
        cred.failed_attempts, cred.locked_until = 0, None
    record_event("password_reset_completed", actor=user, target=user, detail="Password reset by link")
    db.session.commit()
    return None
