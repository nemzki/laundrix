"""Current-user settings and narrowly scoped profile updates."""
from flask import abort, flash, make_response, redirect, render_template, request, Response, url_for
from flask_login import current_user, login_required
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from werkzeug.security import generate_password_hash

from app.audit import services as audit
from app.auth.bootstrap import USERNAME_RE, check_admin_password, password_problems
from app.core import bp, profile_avatars
from app.core.decorators import role_required
from app.extensions import db, limiter
from app.models import AccountStatus, Role, StaffCredential, User
from app.staff_auth.services import verify_staff_password


def _password_credential():
    """Return the current user's existing password credential, if password login is configured."""
    if current_user.role == Role.ADMIN:
        return current_user if current_user.password_hash else None
    return db.session.scalar(db.select(StaffCredential).filter_by(user_id=current_user.id))


def _settings(status=200, **context):
    """Render the personal settings page (status code and form errors are optional).

    The response is marked private/no-store so the browser does not cache account details."""
    credential = _password_credential()
    response = make_response(render_template(
        'core/personal_settings.html', account_labels=AccountStatus.LABELS,
        profile_errors=context.get('profile_errors', {}),
        profile_name=context.get('profile_name', current_user.full_name or ''),
        profile_username=context.get('profile_username', current_user.username or ''),
        password_errors=context.get('password_errors', {}),
        password_available=bool(credential and credential.password_hash),
    ), status)
    response.headers['Cache-Control'] = 'private, no-store'
    return response


@bp.get('/settings')
@login_required
@role_required(Role.ADMIN, Role.STAFF)
def personal_settings():
    """Show the signed-in user's personal settings page (GET /settings)."""
    return _settings()


@bp.post('/settings/profile')
@login_required
@role_required(Role.ADMIN, Role.STAFF)
@limiter.limit('20 per minute')
def update_profile():
    """Save the signed-in user's own name, username, and profile picture (POST /settings/profile).

    Validates the name and the upload, rejects any unexpected form fields, replaces or removes
    the picture, records an audit log entry and commits. On a database/file error it rolls
    back and cleans up the new file."""
    errors = {}
    raw_name = request.form.get('full_name', '')
    name = ' '.join(raw_name.split())
    if not 2 <= len(name) <= 150 or any(ord(char) < 32 and not char.isspace() for char in raw_name):
        errors['full_name'] = 'Enter your full name (2 to 150 characters).'
    allowed = {'csrf_token', 'full_name', 'username', 'remove_picture'}
    if set(request.form) - allowed or set(request.files) - {'profile_picture'}:
        errors['form'] = 'Only the profile fields available to your account can be updated.'
    if len(request.form.getlist('full_name')) != 1 or len(request.files.getlist('profile_picture')) > 1:
        errors['form'] = 'Submit one profile update at a time.'
    username = current_user.username or ''
    username_submitted = 'username' in request.form
    if username_submitted:
        raw_username = request.form.get('username', '')
        username = raw_username.strip().lower() or (current_user.username or '')
        if len(request.form.getlist('username')) != 1:
            errors['username'] = 'Enter one username.'
        elif raw_username.strip() and not USERNAME_RE.fullmatch(username):
            errors['username'] = 'Use 3–40 characters: lowercase letters, numbers, dots, hyphens, or underscores.'
        elif raw_username.strip() and db.session.scalar(db.select(User.id).where(
                User.username == username, User.id != current_user.id)) is not None:
            errors['username'] = 'That username is already in use.'
    remove = request.form.get('remove_picture', '')
    upload = request.files.get('profile_picture')
    has_upload = upload is not None and bool(upload.filename)
    if remove not in ('', 'on') or (remove and has_upload):
        errors['profile_picture'] = 'Choose a new picture or remove the current one, not both.'
    if errors:
        return _settings(422, profile_errors=errors, profile_name=raw_name,
                         profile_username=request.form.get('username', current_user.username or ''))
    new_file = None
    try:
        if has_upload:
            new_file, error = profile_avatars.save(upload)
            if error:
                return _settings(422, profile_errors={'profile_picture': error}, profile_name=raw_name,
                                 profile_username=username)
        old_file = profile_avatars.stored_name(current_user.picture_url)
        old_name = current_user.full_name
        current_user.full_name = name
        if new_file:
            current_user.picture_url = url_for('core.profile_avatar', filename=new_file)
        elif remove:
            # Empty string deliberately retains the initials fallback across future Google logins.
            current_user.picture_url = ''
        old_profile = {'full_name': old_name}
        new_profile = {'full_name': name}
        username_changed = username_submitted and username != (current_user.username or '')
        if username_changed:
            old_profile['username'] = current_user.username
            new_profile['username'] = username
            current_user.username = username
        old_vals, new_vals = audit.changes(old_profile, new_profile)
        if new_file or remove:
            old_vals = {**(old_vals or {}), 'profile_picture': 'set' if old_file else 'default'}
            new_vals = {**(new_vals or {}), 'profile_picture': 'removed' if remove else 'replaced'}
        if new_vals:
            audit.record(audit.AuditAction.UPDATE, audit.AuditModule.ACCOUNTS,
                         'Updated own profile', resource_id=current_user.id,
                         resource_label=f'Account: {name}', old=old_vals, new=new_vals)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        if new_file:
            profile_avatars.delete(new_file)
        return _settings(409, profile_errors={'username': 'That username is already in use.'},
                         profile_name=raw_name,
                         profile_username=request.form.get('username', current_user.username or ''))
    except (OSError, SQLAlchemyError):
        db.session.rollback()
        if new_file:
            profile_avatars.delete(new_file)
        return _settings(503, profile_errors={'form': 'Your profile could not be saved. Please try again.'},
                         profile_name=raw_name,
                         profile_username=request.form.get('username', current_user.username or ''))
    if old_file and (new_file or remove):
        profile_avatars.delete(old_file)
    flash('Your profile has been updated.', 'success')
    return redirect(url_for('core.personal_settings'), code=303)


@bp.get('/settings/avatar/<filename>')
@login_required
@role_required(Role.ADMIN, Role.STAFF)
def profile_avatar(filename):
    """Send the user's own profile picture file (only their current picture is allowed)."""
    if profile_avatars.stored_name(current_user.picture_url) != filename:
        abort(404)
    path = profile_avatars.path_for(filename)
    if path is None:
        abort(404)
    try:
        data = path.read_bytes()
    except OSError:
        abort(404)
    response = Response(data, mimetype='image/png')
    response.headers['Cache-Control'] = 'private, no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    return response


@bp.post('/settings/password')
@login_required
@role_required(Role.ADMIN, Role.STAFF)
@limiter.limit('5 per hour')
def update_password():
    """Change the signed-in user's password after checking their current credential."""
    allowed = {'csrf_token', 'current_password', 'new_password', 'confirm_password'}
    errors = {}
    if set(request.form) != allowed or any(len(request.form.getlist(key)) != 1 for key in allowed):
        errors['form'] = 'Submit one complete password change at a time.'

    credential = _password_credential()
    if credential is None or not credential.password_hash:
        errors['form'] = 'Password changes are not available for this sign-in method.'

    current_password = request.form.get('current_password', '')
    new_password = request.form.get('new_password', '')
    confirm_password = request.form.get('confirm_password', '')
    if credential and credential.password_hash:
        valid_current = (check_admin_password(current_user, current_password)
                         if current_user.role == Role.ADMIN
                         else verify_staff_password(credential, current_password))
        if not valid_current:
            errors['current_password'] = 'Current password is incorrect.'

    if current_user.role == Role.ADMIN:
        problems = password_problems(new_password, current_user.username or '')
        if problems:
            errors['new_password'] = 'New password ' + '; '.join(problems) + '.'
    elif not 12 <= len(new_password) <= 256:
        errors['new_password'] = 'New password must be between 12 and 256 characters.'

    if new_password != confirm_password:
        errors['confirm_password'] = 'The passwords do not match.'
    if credential and credential.password_hash:
        same_as_current = (check_admin_password(current_user, new_password)
                           if current_user.role == Role.ADMIN
                           else verify_staff_password(credential, new_password))
        if same_as_current:
            errors['new_password'] = 'Choose a password you have not used as your current password.'

    if errors:
        return _settings(422, password_errors=errors)

    try:
        credential.password_hash = generate_password_hash(new_password)
        if current_user.role == Role.ADMIN:
            credential.failed_login_attempts = 0
            credential.locked_until = None
        else:
            credential.failed_attempts = 0
            credential.locked_until = None
        audit.record(audit.AuditAction.UPDATE, audit.AuditModule.ACCOUNTS,
                     'Changed own password', resource_id=current_user.id,
                     resource_label=f'Account: {current_user.email}')
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        return _settings(503, password_errors={
            'form': 'Your password could not be updated. Please try again.'})

    flash('Your password has been updated.', 'success')
    return redirect(url_for('core.personal_settings'), code=303)
