"""Forgot password: the person proves they own the account's Google email, then sets a new password.

Flow (no admin, no e-mail, no new database table, no new Google redirect URI):

1. "Forgot password?" starts the normal Google account chooser, flagged as a password reset.
2. The existing Google callback sees the flag and calls `user_from_google`: the verified Google email
   (or the Google account already linked to the user) must match a Laundrix account that signs in with a
   password. Nobody is signed in by this; it only proves ownership of the account.
3. `start_verified_reset` remembers, in the signed session cookie, which account was verified, when, and
   a fingerprint of its current password hash.
4. The reset page only works while that verification is fresh (PASSWORD_RESET_MAX_AGE_MINUTES) and the
   fingerprint still matches, so it is single-use: once the password changes, the verification is void.

Accounts that cannot sign in with a password, are blocked, or whose Google email does not match get the
same generic failure. Passwords are validated and hashed like everywhere else (bootstrap.password_problems).
"""
import hashlib
import time

from flask import current_app, session
from werkzeug.security import generate_password_hash

from app.auth.bootstrap import password_problems
from app.auth.credentials import _may_try_password, _password_enabled
from app.core.audit import record_event
from app.extensions import db
from app.models import Role, User

PENDING_KEY = "pw_reset_pending"          # set when Google sign-in was started from "Forgot password"
_UID, _FP, _AT = "pw_reset_uid", "pw_reset_fp", "pw_reset_at"
DENIED = "We couldn't verify that Google account for a Laundrix password. Use the Google account that matches your Laundrix email."


# ---- eligibility ---------------------------------------------------------------------------
def _current_hash(user):
    """The stored password hash this user currently signs in with (admin or staff)."""
    if user.role == Role.ADMIN:
        return user.password_hash or ""
    cred = user.staff_credential
    return (cred.password_hash if cred else "") or ""


def _fingerprint(user):
    """Short digest of the current password hash; it changes whenever the password does."""
    return hashlib.sha256(_current_hash(user).encode()).hexdigest()[:20]


def eligible(user) -> bool:
    """True if this account may sign in with a password, and so may reset it."""
    cred = user.staff_credential if user.role == Role.STAFF else None
    return bool(_password_enabled(user, cred) and _may_try_password(user) and _current_hash(user))


# ---- proving ownership with Google ---------------------------------------------------------------
def user_from_google(userinfo):
    """Return the account these Google details prove ownership of, or None.

    Needs a verified Google email. The account is the one already linked to this Google id, or else the
    one with that exact email; an email linked to a DIFFERENT Google id is refused."""
    sub = userinfo.get("sub")
    email = (userinfo.get("email") or "").strip().lower()
    if not sub or not email or not userinfo.get("email_verified"):
        return None
    user = db.session.execute(db.select(User).filter_by(google_sub=sub)).scalar_one_or_none()
    if user is None:
        user = db.session.execute(db.select(User).filter_by(email=email)).scalar_one_or_none()
        if user is not None and user.google_sub and user.google_sub != sub:
            return None
    if user is None or not eligible(user):
        return None
    return user


def verify_from_google(userinfo):
    """Check the Google account, audit the outcome and start the reset window. Returns True on success."""
    user = user_from_google(userinfo)
    email = (userinfo.get("email") or "").strip().lower() or None
    if user is None:
        record_event("password_reset_denied", success=False, email=email, commit=True)
        return False
    record_event("password_reset_verified", actor=user, target=user, detail="Verified with Google")
    db.session.commit()
    start_verified_reset(user)
    return True


# ---- the verified window (kept in the signed session) ---------------------------------------------
def start_verified_reset(user):
    """Remember that this person just proved they own the account."""
    session[_UID], session[_FP], session[_AT] = user.id, _fingerprint(user), int(time.time())


def clear_reset_session():
    """Forget any verification (after success, or to start over)."""
    for key in (PENDING_KEY, _UID, _FP, _AT):
        session.pop(key, None)


def verified_user():
    """The account verified a moment ago, or None (nothing verified, too old, or password already changed)."""
    uid, fp, at = session.get(_UID), session.get(_FP), session.get(_AT)
    if not (uid and fp and at):
        return None
    if time.time() - at > current_app.config["PASSWORD_RESET_MAX_AGE_MINUTES"] * 60:
        return None
    user = db.session.get(User, uid)
    if user is None or not eligible(user) or fp != _fingerprint(user):
        return None
    return user


# ---- setting the password -------------------------------------------------------------------------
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
    record_event("password_reset_completed", actor=user, target=user, detail="Password reset after Google verification")
    db.session.commit()
    return None
