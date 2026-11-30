// FORM: Preview profile edits before saving
/* Handle interactive parts of the personal settings page. */
/* Preview only; profile writes use the existing authenticated form/CSRF session. */
(function () {
  'use strict';
  var form = document.querySelector('[data-profile-form]');
  if (!form) return;
  var file = form.querySelector('input[type=file]');
  var fileNote = form.querySelector('[data-selected-file]');
  var original = form.querySelector('[data-avatar-original]');
  var preview = form.querySelector('[data-avatar-preview]');
  var remove = form.querySelector('[data-remove-picture]');
  var error = form.querySelector('[data-picture-error]');
  var notice = form.querySelector('[data-profile-unsaved]');
  var name = form.querySelector('[name=full_name]');
  var username = form.querySelector('[name=username]');
  var dialog = document.querySelector('[data-profile-dialog]');
  var reader;
  /* Reset the preview. */
  function clearPreview() {
    if (reader && reader.readyState === 1) reader.abort();
    preview.onload = null; preview.onerror = null;
    preview.hidden = true;
    preview.removeAttribute('src');
    original.hidden = false;
    if (fileNote) fileNote.textContent = '';
  }
  function dirty() { notice.textContent = 'Unsaved Changes'; }
  function reject(message) {
    file.value = '';
    clearPreview();
    error.textContent = message;
    file.setCustomValidity('');
  }
  function openProfile(choosePicture) {
    if (dialog && !dialog.open) dialog.showModal();
    if (choosePicture) window.requestAnimationFrame(function () { file.click(); });
  }
  function discardProfileDraft() {
    form.reset();
    name.value = form.dataset.savedName || '';
    if (username) username.value = form.dataset.savedUsername || '';
    clearPreview();
    error.textContent = '';
    name.removeAttribute('aria-invalid');
    document.getElementById('profile-name-error').textContent = '';
    if (username) {
      username.removeAttribute('aria-invalid');
      document.getElementById('profile-username-error').textContent = '';
    }
    notice.textContent = '';
  }
  document.querySelectorAll('[data-open-profile]').forEach(function (button) {
    button.addEventListener('click', function () { openProfile(false); });
  });
  document.querySelectorAll('[data-open-picture]').forEach(function (button) {
    button.addEventListener('click', function () { openProfile(true); });
  });
  document.querySelectorAll('[data-close-profile],[data-cancel-profile]').forEach(function (button) {
    button.addEventListener('click', function () {
      discardProfileDraft();
      if (dialog && dialog.open) dialog.close();
    });
  });
  if (dialog) {
    dialog.addEventListener('close', discardProfileDraft);
    if (dialog.dataset.profileErrors === 'true') dialog.showModal();
  }
  form.querySelector('[data-select-picture]').addEventListener('click', function () { file.click(); });
  name.addEventListener('input', function () {
    dirty(); name.removeAttribute('aria-invalid');
    document.getElementById('profile-name-error').textContent = '';
  });
  if (username) username.addEventListener('input', function () {
    dirty(); username.removeAttribute('aria-invalid');
    document.getElementById('profile-username-error').textContent = '';
  });
  file.addEventListener('change', function () {
    clearPreview();
    error.textContent = '';
    var chosen = file.files[0];
    if (!chosen) return;
    if (!/\.(png|jpe?g|webp)$/i.test(chosen.name) || (chosen.type && ['image/png', 'image/jpeg', 'image/webp'].indexOf(chosen.type) === -1)) {
      reject('Choose a PNG, JPEG, or WebP image.'); return;
    }
    if (chosen.size > 1024 * 1024) { reject('The image must be 1 MB or smaller.'); return; }
    if (fileNote) fileNote.textContent = chosen.name;
    if (remove) remove.checked = false;
    reader = new FileReader();
    reader.addEventListener('load', function () {
      preview.onload = function () { original.hidden = true; preview.hidden = false; dirty(); };
      preview.onerror = function () { reject('That file could not be previewed. Choose a valid image.'); };
      preview.src = reader.result;
    });
    reader.addEventListener('error', function () { reject('The file could not be read.'); });
    reader.readAsDataURL(chosen);
  });
  if (remove) remove.addEventListener('change', function () {
    file.value = ''; clearPreview(); dirty();
    notice.textContent = remove.checked ? 'The default avatar will be used after saving.' : 'Unsaved Changes';
  });
  /* Run this handler when the form is submitted. */
  form.addEventListener('submit', function (event) {
    name.value = name.value.trim();
    if (!name.value || name.value.length < 2 || name.value.length > 150) {
      event.preventDefault();
      name.setAttribute('aria-invalid', 'true');
      document.getElementById('profile-name-error').textContent = 'Enter your full name (2 to 150 characters).';
      name.focus();
      return;
    }
    if (username && username.value.trim()) {
      username.value = username.value.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username.value)) {
        event.preventDefault();
        username.setAttribute('aria-invalid', 'true');
        document.getElementById('profile-username-error').textContent = 'Use 3–40 characters: lowercase letters, numbers, dots, hyphens, or underscores.';
        username.focus();
      }
    }
  });
})();

/* Let users reveal one password field at a time without changing its value. */
(function () {
  'use strict';
  document.querySelectorAll('[data-password-toggle]').forEach(function (button) {
    button.addEventListener('click', function () {
      var input = button.parentElement.querySelector('input');
      var visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(visible));
      button.setAttribute('aria-label', (visible ? 'Hide ' : 'Show ') + input.labels[0].textContent.replace('*', '').trim().toLowerCase());
      button.querySelector('[data-eye-open]').hidden = visible;
      button.querySelector('[data-eye-closed]').hidden = !visible;
    });
  });
  document.querySelectorAll('[data-password-form]').forEach(function (form) {
    form.addEventListener('reset', function () {
      window.setTimeout(function () {
        form.querySelectorAll('[data-password-toggle]').forEach(function (button) {
          var input = button.parentElement.querySelector('input');
          input.type = 'password'; button.setAttribute('aria-pressed', 'false');
          button.setAttribute('aria-label', 'Show ' + input.labels[0].textContent.replace('*', '').trim().toLowerCase());
          button.querySelector('[data-eye-open]').hidden = false;
          button.querySelector('[data-eye-closed]').hidden = true;
        });
      }, 0);
    });
  });
})();
