/* Connect password visibility and submission feedback to the sign-in page. */
(function () {
  "use strict";

  // FORM: Show or hide the password text
  function initPasswordToggles() {
    document.querySelectorAll("[data-password-toggle]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var input = document.getElementById(btn.getAttribute("data-password-toggle"));
        if (!input) return;
        var show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.querySelectorAll('[data-toggle-icon="show"]').forEach(function (icon) { icon.hidden = show; });
        btn.querySelectorAll('[data-toggle-icon="hide"]').forEach(function (icon) { icon.hidden = !show; });
        btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
        btn.setAttribute("aria-pressed", show ? "true" : "false");
      });
    });
  }

  // RESET PASSWORD: Reflect the password policy while the user types.
  function initPasswordChecklist() {
    var input = document.getElementById("password");
    var checklist = document.querySelector("[data-password-checklist]");
    if (!input || !checklist) return;

    var count = checklist.querySelector("[data-password-count]");
    var rules = {
      length: function (value) { return Array.from(value).length >= 12; },
      lowercase: function (value) { return /[a-z]/.test(value); },
      uppercase: function (value) { return /[A-Z]/.test(value); },
      digit: function (value) { return /\d/.test(value); },
      symbol: function (value) { return /[^A-Za-z0-9]/.test(value); }
    };

    function update() {
      var value = input.value;
      var typeCount = 0;
      Object.keys(rules).forEach(function (name) {
        var met = rules[name](value);
        var item = checklist.querySelector('[data-password-rule="' + name + '"]');
        if (item) item.setAttribute("data-met", met ? "true" : "false");
        if (name !== "length" && met) typeCount += 1;
      });
      if (count) count.textContent = typeCount + " of 4 types met";
    }

    input.addEventListener("input", update);
    update();
  }

  // LOGIN: Show progress while signing in
  function initSubmitLoading() {
    document.querySelectorAll("[data-auth-form]").forEach(function (form) {
      /* Show immediate feedback while the browser submits the sign-in form. */
      form.addEventListener("submit", function () {
        if (form.dataset.submitting === "1") {
          return;
        }
        form.dataset.submitting = "1";
        var submit = form.querySelector("[data-auth-submit]");
        var label = form.querySelector("[data-auth-submit-label]");
        if (submit) {
          submit.disabled = true;
          submit.classList.add("is-loading");
        }
        if (label) label.textContent = "Signing in…";
      });
    });
  }

  /* Show Google redirect feedback and reset it if the browser restores this page. */
  // LOGIN: Set up Google sign-in
  function initGoogle() {
    var buttons = document.querySelectorAll("[data-google-btn]");
    if (!buttons.length) return;
    buttons.forEach(function (btn) {
      btn.addEventListener("click", function () {
        btn.classList.add("is-loading");
        var span = btn.querySelector("span");
        if (span) span.textContent = "Redirecting to Google…";
      });
    });
    window.addEventListener("pageshow", function (event) {
      if (!event.persisted) return;
      buttons.forEach(function (btn) {
        btn.classList.remove("is-loading");
        var span = btn.querySelector("span");
        if (span) span.textContent = "Continue with Google";
      });
      document.querySelectorAll("[data-auth-form]").forEach(function (form) {
        form.dataset.submitting = "";
        var submit = form.querySelector("[data-auth-submit]");
        var label = form.querySelector("[data-auth-submit-label]");
        if (submit) {
          submit.disabled = false;
          submit.classList.remove("is-loading");
        }
        if (label) label.textContent = "Sign In";
      });
    });
  }

  initPasswordToggles();
  initPasswordChecklist();
  initSubmitLoading();
  initGoogle();
})();
