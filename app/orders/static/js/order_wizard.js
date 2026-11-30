/* Guide staff through order entry and send their selections to the server. */
/* New Order wizard. The browser only sends WHAT was chosen (ids, measurements, quantities, the
   amounts staff typed as received). The server prices the order and validates the payment against
   its own total; figures shown here are for convenience only. All DOM text is inserted with
   textContent (no HTML injection). */
(function () {
  "use strict";
  var root = document.getElementById("wizard");
  if (!root) return;

  var URLS = { quote: root.dataset.quoteUrl, confirm: root.dataset.confirmUrl, search: root.dataset.searchUrl };
  var CSRF = root.dataset.csrf;
  var TOKEN = root.dataset.token;      // one-time token: a double-clicked confirm saves one order
  var TOTAL_STEPS = 5;
  var step = 1;
  var custMode = "existing";
  var customer = null;            // {id, full_name, contact_number} when an existing one is picked
  var confirmDuplicate = false;
  var busy = false;
  var submitting = false;
  var dueRaw = null;              // server total as a plain number string, for display/prefill only
  var shown = false;
  var sideQuote = null;
  var localEstimates = {};
  var quoteRevision = 0;
  var quoteTimer;
  var lockedControls = [];
  var lastReviewQuote = null;
  var activeReviewEdit = null;
  var reviewEditSnapshot = null;
  var reviewEditNodes = [];
  var reviewDialog = document.getElementById("review-edit-dialog");
  var reviewEditBody = document.getElementById("review-edit-body");
  var reviewEditError = document.getElementById("review-edit-errors");

  var $ = function (sel, ctx) { return (ctx || root).querySelector(sel); };
  var $$ = function (sel, ctx) { return Array.prototype.slice.call((ctx || root).querySelectorAll(sel)); };

  var bottomNavigation = document.querySelector(".lx-bottom-nav");
  if (bottomNavigation) {
    new ResizeObserver(function () {
      root.style.setProperty("--review-bottom-nav-height", bottomNavigation.getBoundingClientRect().height + "px");
    }).observe(bottomNavigation);
  }

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function key(cb) { return cb.dataset.kind + ":" + cb.dataset.id; }
  function selectedBoxes() { return $$('input[data-kind]:checked'); }

  var STEP_TITLES = {
    1: "Customer", 2: "Services", 3: "Details", 4: "Payment", 5: "Review"
  };
  var NEXT_LABELS = {
    1: "Continue to services",
    2: "Continue to details",
    3: "Continue to payment",
    4: "Continue to review"
  };

  // ---------------------------------------------------------------- navigation
  function syncProgress(n) {
    $$(".wiz-step").forEach(function (p) {
      var i = Number(p.dataset.pill);
      p.classList.toggle("is-current", i === n);
      p.classList.toggle("is-done", i < n);
      if (i === n) p.setAttribute("aria-current", "step");
      else p.removeAttribute("aria-current");
    });
    var num = $("#wiz-step-num");
    var title = $("#wiz-step-title");
    var fill = $("#wiz-step-fill");
    if (num) num.textContent = String(n);
    if (title) title.textContent = STEP_TITLES[n] || "";
    if (fill) fill.style.width = ((n / TOTAL_STEPS) * 100).toFixed(3) + "%";
    var nextLabel = $("[data-next-label]");
    if (nextLabel) nextLabel.textContent = NEXT_LABELS[n] || "Next";
    $("#side-step").textContent = "Step " + n + " of " + TOTAL_STEPS;
  }

  /* Display the requested wizard step and move keyboard focus to its heading when appropriate. */
  // WIZARD: Show the active wizard step
  function show(n, options) {
    quoteRevision += 1; clearTimeout(quoteTimer);
    step = n;
    var reviewing = n === TOTAL_STEPS;
    root.dataset.activeStep = String(n);
    $(".wizard-side").hidden = reviewing;
    $("#review-confirmation").hidden = !reviewing;
    $$(".wstep").forEach(function (s) { s.hidden = Number(s.dataset.step) !== n; });
    // Legacy class support if old markup remains
    $$(".step-pill").forEach(function (p) {
      var i = Number(p.dataset.pill);
      p.classList.toggle("is-current", i === n);
      p.classList.toggle("is-done", i < n);
    });
    syncProgress(n);
    $("#btn-back").hidden = n === 1;
    $("#btn-next").hidden = reviewing;
    $("#btn-confirm").hidden = !reviewing;
    clearErrors();
    if (n === 4) syncPayment();
    if (shown) {
      var heading = $('.wstep[data-step="' + n + '"] .wiz-heading');
      if (heading) { heading.setAttribute("tabindex", "-1"); heading.focus({ preventScroll: true }); }
      if (!(options && options.preserveScroll)) root.scrollIntoView({ block: "start", behavior: "auto" });
    }
    shown = true;
    if (n === 3) queueDetailsQuote();
  }

  /* Remove previous validation feedback before displaying new errors. */
  function clearErrors() {
    var box = $("#step-alert");
    box.hidden = true; box.textContent = "";
    $$("[data-error-for]").forEach(function (e) {
      e.hidden = true; e.textContent = "";
      e.removeAttribute("role"); e.removeAttribute("tabindex");
    });
    var d = $("#dupe-box"); if (d) d.hidden = true;
  }

  function errorGuidance(key, message) {
    var text = String(message || "Please review this field and try again.");
    if (key === "customer_contact" && /valid contact number/i.test(text)) {
      return "Enter 7–15 digits. You may include +, spaces, hyphens, or parentheses (for example, 0917 123 4567).";
    }
    if (key === "customer_name") {
      return /150 characters or fewer/i.test(text)
        ? "Shorten the customer's name to 150 characters or fewer."
        : "Enter a full name with at least 2 characters and no more than 150.";
    }
    if (key === "customer" && /select or register a customer/i.test(text)) {
      return "Choose a customer from the search results, or switch to New Customer and enter their name and contact number.";
    }
    if (key === "customer" && /no longer exists/i.test(text)) {
      return "Search again and select an existing customer, or enter them as a new customer.";
    }
    if (key === "notes" && /500 characters or fewer/i.test(text)) {
      return "Shorten the special instructions to 500 characters or fewer.";
    }
    if (/^service:|^package:/.test(key) && /instructions must be/i.test(text)) {
      return "Shorten the special instructions to 500 characters or fewer.";
    }
    if (/already included in the selected package/i.test(text)) {
      return text + " Keep the package selected or remove it and choose the service separately.";
    }
    if (/selected (service|package|extra) is no longer available/i.test(text)) {
      return "Remove the unavailable item and choose an active option from the catalog.";
    }
    var range = text.match(/^(.+?) must be between (.+?) and (.+?)\.$/i);
    if (range) return "Enter " + range[1].replace(/:$/, "").toLowerCase() + " between " + range[2] + " and " + range[3] + ".";
    var whole = text.match(/^(.+?) must be a whole number\.$/i);
    if (whole) return "Enter a whole number for " + whole[1].replace(/:$/, "").toLowerCase() + ".";
    var decimal = text.match(/^(.+?) can have at most (\d+) decimal places\.$/i);
    if (decimal) return "Enter " + decimal[1].replace(/:$/, "").toLowerCase() + " with no more than " + decimal[2] + " decimal places.";
    if (/^choose paid or customer-supplied for /i.test(text)) {
      return text + " Select one of those options to include the extra.";
    }
    return text;
  }

  function focusFirstError(errors) {
    var keys = Object.keys(errors || {});
    for (var i = 0; i < keys.length; i += 1) {
      var target = $('[data-error-for="' + keys[i] + '"]');
      if (!target || target.hidden || target.closest(".wstep[hidden]")) continue;
      target.tabIndex = -1;
      target.setAttribute("role", "alert");
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest", behavior: "auto" });
      return;
    }
  }

  /* Combine general validation messages in the wizard's alert area. */
  function showAlert(messages) {
    var box = $("#step-alert");
    box.textContent = "";
    if (messages.length === 1) { box.textContent = messages[0]; }
    else {
      var ul = el("ul");
      messages.forEach(function (m) { ul.appendChild(el("li", {}, m)); });
      box.appendChild(ul);
    }
    box.hidden = false;
  }

  // Place server errors next to their field; anything else goes in the top alert.
  // Returns the lowest step number that has an error (so we can send the user there).
  function applyErrors(errors) {
    clearErrors();
    var general = [], lowest = 99;
    Object.keys(errors || {}).forEach(function (k) {
      var target = $('[data-error-for="' + k + '"]');
      var s = k.indexOf("addon:") === 0 ? 2
            : (k.indexOf("customer") === 0 || k === "sms_consent") ? 1
            : k.indexOf("payment") === 0 ? 4
            : k === "submission_token" ? 5 : k === "items" || k === "extras" ? 2 : 3;
      var messages = (Array.isArray(errors[k]) ? errors[k] : [errors[k]]).map(function (message) { return errorGuidance(k, message); });
      if (target) { target.textContent = messages.join(" "); target.hidden = false; target.setAttribute("role", "alert"); }
      else { general = general.concat(messages); }
      if (k === "_general") s = step;
      lowest = Math.min(lowest, s);
    });
    if (general.length) showAlert(general);
    return lowest;
  }

  // ---------------------------------------------------------------- step 2: selection
  function refreshCompatibility() {
    var covered = {};
    $$('input[data-kind="package"]:checked').forEach(function (p) {
      (p.dataset.covers || "").split(",").forEach(function (c) { if (c) covered[c] = p.dataset.name; });
    });
    $$('input[data-kind="service"]').forEach(function (cb) {
      var unitMissing = !cb.dataset.unit;
      var inPkg = Object.prototype.hasOwnProperty.call(covered, cb.dataset.code);
      if (inPkg) cb.checked = false;
      cb.disabled = unitMissing || inPkg;
      var label = cb.closest(".choice");
      label.classList.toggle("is-disabled", cb.disabled);
      var avail = $("[data-avail]", label);
      if (inPkg) { avail.textContent = "Included in " + covered[cb.dataset.code]; avail.className = "avail no"; }
      else if (unitMissing) { avail.textContent = "Unavailable — pricing unit needs configuration."; avail.className = "avail no"; }
      else { avail.textContent = "Available"; avail.className = "avail ok"; }
    });
  }

  /* Update the summary beside the wizard with the current selections and estimate. */
  // ORDER: Refresh the order sidebar summary
  function renderSide() {
    var selectionHint = $("#service-selection-hint");
    if (selectionHint) selectionHint.hidden = selectedBoxes().length > 0;
    $("#side-customer").textContent = custMode === "existing" && customer ? customer.full_name : custMode === "new" ? ($("#new-name").value.trim() || "Not selected") : "Not selected";
    $("#side-contact").textContent = custMode === "existing" && customer ? customer.contact_number : custMode === "new" ? $("#new-contact").value.trim() : "";
    var list = $("#side-list"); list.textContent = "";
    function line(name, detail, amount) {
      var row = el("li"), text = el("span", { "class": "side-item-name" }, name);
      if (detail) text.appendChild(el("small", {}, detail));
      row.appendChild(text);
      if (amount) row.appendChild(el("span", { "class": "side-item-amount" }, amount));
      list.appendChild(row);
    }
    if (sideQuote) {
      sideQuote.forEach(function (item) {
        line(item.name, item.quantity + " " + item.unit + (item.measurement ? " · " + item.measurement + " " + item.measurement_unit : ""), item.customer_supplied ? "Customer-supplied" : item.line_total);
      });
      $("#side-count").textContent = sideQuote.length + (sideQuote.length === 1 ? " item" : " items");
      return;
    }
    var boxes = selectedBoxes();
    $$('.extra').forEach(function (x) {
      var m = $('input[type=radio]:checked', x);
      if (m && m.value) boxes.push({ dataset: { name: x.dataset.name + (m.value === "customer_supplied" ? " (customer-supplied)" : "") } });
    });
    var count = $("#side-count");
    if (!boxes.length) {
      list.appendChild(el("li", { "class": "muted" }, "Nothing selected yet."));
      if (count) count.textContent = "Nothing selected";
      return;
    }
    boxes.forEach(function (b) {
      var estimate = b.dataset.kind === "service" && localEstimates[key(b)];
      if (estimate) { line(b.dataset.name, "Estimate · " + estimate.quantity + " " + b.dataset.unit, estimate.amount); return; }
      var card = b.closest ? b.closest(".choice") : null;
      var price = card && $(".choice-price", card);
      line(b.dataset.name, price ? "Catalog rate · quantities in Details" : "", price ? price.textContent.trim() : "");
    });
    if (count) count.textContent = boxes.length + (boxes.length === 1 ? " item" : " items");
  }

  // ---------------------------------------------------------------- step 3: details
  function buildDetails() {
    var host = $("#details-list");
    var kept = {};
    $$("[data-detail]", host).forEach(function (i) { kept[i.dataset.detail] = i.value; });
    host.textContent = "";
    selectedBoxes().forEach(function (cb) {
      var k = key(cb), isPkg = cb.dataset.kind === "package";
      var card = el("div", { "class": "detail-card", "data-card": k });
      var identity = el("div", { "class": "detail-identity" });
      identity.appendChild(el("h3", {}, cb.dataset.name));
      identity.appendChild(el("p", { "class": "muted small" }, $(".choice-price", cb.closest(".choice")).textContent.trim()));
      card.appendChild(identity);
      var grid = el("div", { "class": "form-grid" });

      function field(id, label, attrs, hint) {
        var wrap = el("div", { "class": "field" });
        var l = el("label", { "for": "d-" + id }, label);
        var i = el("input", Object.assign({ "class": "input", id: "d-" + id, "data-detail": id, autocomplete: "off" }, attrs));
        if (kept[id] !== undefined) i.value = kept[id];
        else if (attrs.type === "number" && attrs.value === undefined) {
          // Start at one in the original unit, respecting catalog package bounds.
          i.value = String(Math.min(i.max ? Number(i.max) : Infinity, Math.max(1, i.min ? Number(i.min) : 1)));
        }
        wrap.appendChild(l); wrap.appendChild(i);
        if (attrs.type === "number") {
          var control = el("div", { "class": "detail-quantity", role: "group", "aria-label": label });
          var minus = el("button", { type: "button", "class": "detail-quantity__button", "aria-label": "Decrease " + cb.dataset.name + " " + label, title: "Decrease" }, "\u2212");
          var plus = el("button", { type: "button", "class": "detail-quantity__button", "aria-label": "Increase " + cb.dataset.name + " " + label, title: "Increase" }, "+");
          i.classList.add("detail-quantity__input");
          function syncStepper() {
            var value = Number(i.value);
            var validValue = i.value !== "" && isFinite(value);
            minus.disabled = validValue && !!i.min && value <= Number(i.min);
            plus.disabled = validValue && !!i.max && value >= Number(i.max);
          }
          function change(direction) {
            if (!i.value || !isFinite(Number(i.value))) i.value = i.min || "1";
            else if (attrs.step === "0.01") {
              // Kilogram buttons move by 1kg; step=0.01 still validates typed
              // decimal weights. Integer hundredths avoid addition artifacts.
              if (!i.checkValidity()) { i.reportValidity(); return; }
              var nextWeight = Math.round(Number(i.value) * 100) + direction * 100;
              if (i.min && nextWeight < Math.round(Number(i.min) * 100)) return;
              if (i.max && nextWeight > Math.round(Number(i.max) * 100)) return;
              i.value = String(nextWeight / 100);
            }
            else if (direction > 0) i.stepUp(); else i.stepDown();
            if (i.min && Number(i.value) < Number(i.min)) i.value = i.min;
            if (i.max && Number(i.value) > Number(i.max)) i.value = i.max;
            i.dispatchEvent(new Event("input", { bubbles: true }));
          }
          minus.addEventListener("click", function () { change(-1); });
          plus.addEventListener("click", function () { change(1); });
          i.addEventListener("input", syncStepper);
          syncStepper();
          control.appendChild(minus); control.appendChild(i); control.appendChild(plus); wrap.appendChild(control);
        }
        if (hint) wrap.appendChild(el("p", { "class": "hint" }, hint));
        return wrap;
      }

      if (isPkg) {
        var pieces = cb.dataset.measure === "pieces";
        grid.appendChild(field(k + ":measurement", pieces ? "Number of pieces" : "Weight (kg)",
          { type: "number", inputmode: "decimal", min: cb.dataset.min, max: cb.dataset.max, step: pieces ? "1" : "0.01", required: "required" },
          "Allowed range: " + cb.dataset.min + (cb.dataset.min === cb.dataset.max ? "" : "\u2013" + cb.dataset.max) + " " + cb.dataset.unitLabel));
        grid.appendChild(field(k + ":quantity", "Number of packages",
          { type: "number", min: "1", max: "20", step: "1", value: "1" }));
      } else {
        var u = cb.dataset.unit;
        var label = u === "kg" ? "Weight (kg)" : u === "load" ? "Number of loads" : "Number of pieces";
        grid.appendChild(field(k + ":quantity", label,
          { type: "number", inputmode: "decimal", min: u === "kg" ? "0.1" : "1", max: u === "kg" ? "200" : u === "load" ? "50" : "500", step: u === "kg" ? "0.01" : "1", required: "required" },
          "Billed " + cb.dataset.unitLabel));
      }
      card.appendChild(grid);
      card.appendChild(el("strong", { "class": "detail-line-total", "data-line-total": k, "aria-label": cb.dataset.name + " quoted line total" }, "—"));
      card.appendChild(el("p", { "class": "field-error", "data-error-for": k, hidden: "hidden" }));
      host.appendChild(card);
    });
  }

  function val(id) { var i = $('[data-detail="' + id + '"]'); return i ? i.value.trim() : ""; }

  // ---------------------------------------------------------------- step 4: payment (display helpers only)
  function arrangement() { var r = $('input[name="arrangement"]:checked'); return r ? r.value : null; }
  function pickedMethods() { return $$("input[data-pay-method]:checked").map(function (i) { return i.value; }); }
  function cents(v) { var n = parseFloat(v); return isFinite(n) ? Math.round(n * 100) : 0; }
  /* Format a number as a Philippine peso amount for display. */
  function peso(c) {
    return "\u20b1" + (c / 100).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  /* Update payment controls and amounts for the selected arrangement. */
  // PAYMENT: Update payment fields and balance preview
  function syncPayment() {
    var a = arrangement();
    var takesMoney = a === "full" || a === "partial";
    $("#pay-methods-block").hidden = !takesMoney;
    $("#pay-later-note").hidden = a !== "pay_later";
    var picked = pickedMethods();
    var gcash = $("#gcash-box");
    if (gcash) {
      gcash.hidden = !takesMoney || picked.indexOf("gcash") === -1;
      if (!gcash.hidden) loadGcashQR(gcash);
    }
    $$(".pay-entry").forEach(function (e) { e.hidden = !takesMoney || picked.indexOf(e.dataset.entry) === -1; });

    $$("[data-pay-amount]").forEach(function (inp) {
      var isOnlyMethod = a === "full" && picked.length === 1 && picked[0] === inp.dataset.payAmount;
      if (isOnlyMethod && dueRaw && (!inp.value || inp.dataset.auto === "1")) { inp.value = dueRaw; inp.dataset.auto = "1"; }
      else if (!isOnlyMethod && inp.dataset.auto === "1") { inp.value = ""; inp.dataset.auto = "0"; }
    });

    var summary = $("#pay-summary");
    if (a && dueRaw !== null) {
      var received = 0;
      if (takesMoney) picked.forEach(function (code) { received += cents($('[data-pay-amount="' + code + '"]').value); });
      $("#pay-received").textContent = peso(received);
      $("#pay-balance").textContent = peso(cents(dueRaw) - received);
      summary.hidden = false;
    } else { summary.hidden = true; }
  }

  /* Load and display the GCash QR code when it is available. */
  // PAYMENT: Load the saved GCash QR code
  function loadGcashQR(box) {
    if (!box.dataset.qrUrl || box.dataset.qrStarted) return;
    box.dataset.qrStarted = "true";
    var image = $("#gcash-qr-image"), link = $("#gcash-qr-link"), status = $("#gcash-qr-status");
    function unavailable() {
      link.hidden = true;
      status.textContent = "The configured QR image could not be loaded. Ask an Admin to check Payment Settings.";
    }
    image.addEventListener("error", unavailable);
    image.addEventListener("load", function () {
      link.hidden = false;
      status.textContent = "Select the QR to view the full-size image.";
    });
    // The existing route normalizes uploads to PNG. Its SVG response is only a
    // not-configured placeholder, never a real payment QR; do not display it.
    fetch(box.dataset.qrUrl, { credentials: "same-origin", cache: "no-cache" }).then(function (response) {
      if (!response.ok || (response.headers.get("Content-Type") || "").split(";")[0].trim() !== "image/png") { unavailable(); return; }
      image.src = box.dataset.qrUrl;
    }).catch(unavailable);
  }

  /* Collect the payment choices and amounts entered by staff. */
  function buildPayment() {
    var a = arrangement(), entries = [];
    if (a === "full" || a === "partial") {
      pickedMethods().forEach(function (code) {
        var ref = $('[data-pay-ref="' + code + '"]');
        var notes = $('[data-pay-notes="' + code + '"]');
        entries.push({ method: code, amount: $('[data-pay-amount="' + code + '"]').value.trim(), reference: ref ? ref.value.trim() : "", notes: notes ? notes.value.trim() : "" });
      });
    }
    return { arrangement: a, entries: entries };
  }

  // ---------------------------------------------------------------- payload
  function buildPayload(withCustomer, withPayment) {
    var items = selectedBoxes().map(function (cb) {
      var k = key(cb);
      var base = { kind: cb.dataset.kind, id: cb.dataset.id, quantity: val(k + ":quantity") };
      if (cb.dataset.kind === "package") base.measurement = val(k + ":measurement");
      return base;
    });
    var extras = [];
    $$(".extra").forEach(function (x) {
      var m = $("input[type=radio]:checked", x);
      if (m && m.value) extras.push({ id: x.dataset.id, mode: m.value, quantity: $("[data-extra-qty]", x).value });
    });
    var payload = { items: items, extras: extras };
    if (withCustomer) {
      payload.require_customer = true;
      if (custMode === "existing" && customer) payload.customer = { id: customer.id };
      else if (custMode === "new") payload.customer = {
        new: { full_name: $("#new-name").value, contact_number: $("#new-contact").value },
        confirm_duplicate: confirmDuplicate,
      };
      else payload.customer = null;
      payload.sms_consent = $("#sms-consent").checked; // Explicit Boolean, specific to this order only.
      var notes = $("#order-notes"); if (notes && notes.value.trim()) payload.notes = notes.value.trim();
    }
    if (withPayment) payload.payment = buildPayment();
    return payload;
  }

  /**
   * Send the wizard data as JSON using the form's request token.
   * @param {string} url - The quote or confirmation endpoint.
   * @param {object} payload - The current order details to send.
   * @returns {Promise<{status: number, body: object}>} The HTTP status and parsed response body.
   */
  // API: Send order data and CSRF token
  function post(url, payload) {
    return fetch(url, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CSRFToken": CSRF, "Accept": "application/json" },
      body: JSON.stringify(payload),
    }).then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); });
  }

  /* Update the loading state and prevent repeated actions while work is in progress. */
  function setBusy(b) {
    busy = b;
    $("[data-confirm-label]").textContent = submitting && b ? "Creating order…" : "Confirm Order";
    root.setAttribute("aria-busy", String(b));
    if (b) {
      lockedControls = $$("input, textarea, button").filter(function (control) { return !control.disabled; });
      lockedControls.forEach(function (control) { control.disabled = true; });
    } else {
      lockedControls.forEach(function (control) { control.disabled = false; });
      lockedControls = [];
    }
  }

  function guarded(promise) {
    setBusy(true);
    return promise.then(function (r) { setBusy(false); return r; }, function () {
      setBusy(false);
      showAlert(["Could not reach the server. Check your connection and try again."]);
      return null;
    });
  }

  // ---------------------------------------------------------------- step 1: customer
  var searchTimer = null;
  /* Request matching customers and display the results. */
  // API: Fetch matching customers from the server
  function runSearch() {
    var q = $("#cust-search").value.trim(), list = $("#cust-results");
    clearErrors();
    list.textContent = "";
    if (q.length < 2) {
      list.appendChild(el("li", { "class": "results-empty" }, q.length ? "Type one more character to search, or choose New Customer to add a record." : "Search by name or contact number. Type at least 2 characters to see matches."));
      return;
    }
    list.appendChild(el("li", { "class": "results-empty", "aria-live": "polite" }, "Searching customers…"));
    fetch(URLS.search + "?q=" + encodeURIComponent(q), { credentials: "same-origin", headers: { "Accept": "application/json" } })
      .then(function (r) { if (!r.ok) throw new Error("Lookup failed"); return r.json(); })
      .then(function (j) {
        if ($("#cust-search").value.trim() !== q || custMode !== "existing") return;
        list.textContent = "";
        if (!j.results.length) { list.appendChild(el("li", { "class": "muted" }, "No matching customers. Use \u201cNew customer\u201d to register one.")); return; }
        j.results.forEach(function (c) { list.appendChild(customerButton(c, pick)); });
      }).catch(function () { if (step === 1 && custMode === "existing" && $("#cust-search").value.trim() === q) showAlert(["Customer search is unavailable. Please try again."]); });
  }
  function customerButton(c, handler) {
    var li = el("li"), b = el("button", { type: "button" });
    b.appendChild(el("strong", {}, c.full_name));
    b.appendChild(el("span", { "class": "sub" }, c.contact_number));
    b.addEventListener("click", function () { handler(c); });
    li.appendChild(b); return li;
  }
  /* Save the selected customer and update the visible selection. */
  function pick(c) {
    setMode("existing"); customer = c;
    var box = $("#cust-picked");
    box.textContent = "Selected: " + c.full_name + " (" + c.contact_number + ")";
    box.hidden = false; $("#cust-results").textContent = "";
    $("#dupe-box").hidden = true;
    renderSide();
  }
  /* Switch between finding an existing customer and entering a new one. */
  function setMode(m) {
    clearErrors();
    custMode = m;
    $$("[data-cust-mode]").forEach(function (b) { b.classList.toggle("is-on", b.dataset.custMode === m); b.setAttribute("aria-pressed", String(b.dataset.custMode === m)); });
    $("#cust-existing").hidden = m !== "existing";
    $("#cust-new").hidden = m !== "new";
    if (m === "new") { customer = null; $("#cust-picked").hidden = true; confirmDuplicate = false; }
    renderSide();
  }
  /* Show matching records so staff can decide how to proceed. */
  function showDuplicates(dupes, message) {
    if (!dupes || !dupes.length) return;
    $("#dupe-text").textContent = message;
    var list = $("#dupe-list"); list.textContent = "";
    dupes.forEach(function (c) { list.appendChild(customerButton(c, pick)); });
    $("#dupe-box").hidden = false;
  }

  // ---------------------------------------------------------------- step 5: review
  function syncReviewConsent() {
    $("#rev-sms").textContent = $("#sms-consent").checked ? "Enabled" : "Not enabled";
  }

  // REVIEW: Expand each order summary section on demand.
  root.addEventListener("click", function (event) {
    var toggle = event.target.closest("[data-review-toggle]");
    if (!toggle || !root.contains(toggle)) return;
    var content = document.getElementById(toggle.getAttribute("aria-controls"));
    if (!content) return;
    var expanded = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    content.hidden = !expanded;
    toggle.closest(".review-block").classList.toggle("is-collapsed", !expanded);
  });

  function reviewLine(name, amount, details) {
    var row = el("li", { "class": "review-line" });
    var copy = el("div", { "class": "review-line-copy" });
    copy.appendChild(el("strong", {}, name));
    details.filter(Boolean).forEach(function (detail) {
      copy.appendChild(el("span", { "class": "review-line-meta" }, detail));
    });
    row.appendChild(copy);
    row.appendChild(el("strong", { "class": "review-line-amount" }, amount));
    return row;
  }

  /* Populate the final review with the current order and server quote. */
  function renderReview(data) {
    var existing = custMode === "existing" && customer;
    $("#rev-customer").textContent = existing ? customer.full_name : $("#new-name").value.trim() + " (new)";
    $("#rev-contact").textContent = existing ? customer.contact_number : $("#new-contact").value.trim();
    syncReviewConsent();
    $("#rev-notes").textContent = $("#order-notes").value.trim() || "None";

    var instructions = $("#rev-item-notes"), lines = $("#rev-lines");
    instructions.replaceChildren(); lines.replaceChildren();
    data.lines.forEach(function (line) {
      var quantity = line.quantity + " " + line.unit;
      if (line.instructions) {
        var note = el("li");
        note.appendChild(el("strong", {}, line.name + ": "));
        note.appendChild(el("span", {}, line.instructions));
        instructions.appendChild(note);
      }
      var row = el("tr"), item = el("th", { scope: "row" }), measure = el("td", {}, quantity);
      item.appendChild(el("strong", {}, line.name));
      if (line.description) item.appendChild(el("span", { "class": "review-line-meta" }, line.description));
      if (line.customer_supplied && line.description !== "Customer-supplied") {
        item.appendChild(el("span", { "class": "review-line-meta" }, "Customer-supplied"));
      }
      if (line.measurement) {
        measure.appendChild(el("span", { "class": "review-line-meta" }, line.measurement + " " + line.measurement_unit));
      }
      row.append(item, measure, el("td", {}, line.unit_price), el("td", {}, line.line_total));
      lines.appendChild(row);
    });
    instructions.hidden = !instructions.childElementCount;
    $("#rev-subtotal-row").hidden = data.subtotal === data.total;
    $("#rev-subtotal").textContent = data.subtotal;
    $("#rev-total").textContent = data.total;

    var payment = data.payment, facts = $("#rev-payment-summary"), entries = $("#rev-payment-entries");
    facts.hidden = !payment;
    entries.replaceChildren();
    entries.hidden = !payment || !payment.entries.length;
    if (payment) {
      $("#rev-arrangement").textContent = payment.arrangement_label;
      $("#rev-received").textContent = payment.received;
      $("#rev-balance").textContent = payment.balance;
      var status = $("#rev-payment-status");
      status.textContent = payment.status_label;
      status.dataset.paymentStatus = payment.status;
      var entered = buildPayment().entries;
      payment.entries.forEach(function (entry, index) {
        entries.appendChild(reviewLine(entry.method, entry.amount, [
          entry.reference ? "Ref. " + entry.reference : "",
          entered[index] && entered[index].notes
        ]));
      });
    }
  }

  // ---------------------------------------------------------------- actions
  function showQuoteErrors(result) {
    var errors = result.body.errors || { _general: ["The server could not validate this order."] };
    var lowest = applyErrors(errors);
    if (lowest >= 1 && lowest <= TOTAL_STEPS && lowest !== step) {
      show(lowest, { preserveScroll: true });
      applyErrors(errors);
    }
    focusFirstError(errors);
    if (result.body.duplicates && result.body.duplicates.length) {
      showDuplicates(result.body.duplicates, (errors.customer_duplicate || [""])[0]);
    }
  }
  /* Store the quoted total and use it to update the on-screen summary. */
  // LAYOUT: Replace estimates with confirmed server prices
  function acceptQuote(data) {
    lastReviewQuote = data;
    localEstimates = {};
    sideQuote = data.lines;
    dueRaw = data.total_raw;
    $("#pay-due").textContent = data.total;
    $("#side-total").textContent = data.total;
    $("#side-quote-status").textContent = "Prices checked against the current catalog.";
    data.lines.forEach(function (line) {
      var target = $('[data-line-total="' + line.key + '"]');
      if (target) { target.textContent = line.line_total; target.removeAttribute("data-estimated"); target.setAttribute("aria-label", line.name + " line total " + line.line_total); }
    });
    renderSide();
  }

  // Review editors temporarily move the existing wizard controls into a native
  // dialog. This keeps one source of truth and preserves the wizard's handlers.
  function captureReviewDraft() {
    var controls = $$('input, textarea, select').map(function (node) {
      return {
        id: node.id || "", detail: node.dataset.detail || "", kind: node.dataset.kind || "",
        dataId: node.dataset.id || "", payMethod: node.dataset.payMethod || "",
        payAmount: node.dataset.payAmount || "", payRef: node.dataset.payRef || "", payNotes: node.dataset.payNotes || "",
        extraId: node.closest(".extra") ? node.closest(".extra").dataset.id : "",
        name: node.name || "", nameValue: node.value, value: node.value,
        checked: typeof node.checked === "boolean" ? node.checked : null,
        auto: node.dataset.auto
      };
    });
    return {
      controls: controls, mode: custMode, customer: customer ? Object.assign({}, customer) : null,
      duplicate: confirmDuplicate, quote: lastReviewQuote
    };
  }

  function findDraftControl(saved) {
    var nodes = $$('input, textarea, select');
    return nodes.find(function (node) {
      if (saved.id && node.id === saved.id) return true;
      if (saved.detail && node.dataset.detail === saved.detail) return true;
      if (saved.kind && node.dataset.kind === saved.kind && node.dataset.id === saved.dataId) return true;
      if (saved.payMethod && node.dataset.payMethod === saved.payMethod) return true;
      if (saved.payAmount && node.dataset.payAmount === saved.payAmount) return true;
      if (saved.payRef && node.dataset.payRef === saved.payRef) return true;
      if (saved.payNotes && node.dataset.payNotes === saved.payNotes) return true;
      if (saved.extraId && node.closest(".extra") && node.closest(".extra").dataset.id === saved.extraId && node.name === saved.name && node.value === saved.nameValue) return true;
      return !saved.id && !saved.detail && !saved.kind && !saved.payMethod && !saved.payAmount && !saved.payRef && !saved.payNotes && !saved.extraId && saved.name && node.name === saved.name && node.value === saved.nameValue;
    });
  }

  function restoreReviewDraft(snapshot) {
    if (!snapshot) return;
    setMode(snapshot.mode);
    customer = snapshot.customer ? Object.assign({}, snapshot.customer) : null;
    confirmDuplicate = snapshot.duplicate;
    snapshot.controls.forEach(function (saved) {
      if (saved.detail && saved.detail.indexOf(":") > -1) return;
      var node = findDraftControl(saved);
      if (!node) return;
      if (saved.checked !== null) node.checked = saved.checked;
      else node.value = saved.value;
      if (saved.auto !== undefined) node.dataset.auto = saved.auto;
    });
    if (custMode === "existing" && customer) {
      var picked = $("#cust-picked");
      picked.textContent = "Selected: " + customer.full_name + " (" + customer.contact_number + ")";
      picked.hidden = false;
    } else if (!customer) { $("#cust-picked").hidden = true; }
    refreshCompatibility();
    buildDetails();
    snapshot.controls.forEach(function (saved) {
      if (!saved.detail || saved.detail.indexOf(":") === -1) return;
      var node = findDraftControl(saved);
      if (node) node.value = saved.value;
    });
    $$(".extra").forEach(function (x) {
      var selected = $("input[type=radio]:checked", x), qty = $("[data-extra-qty]", x);
      if (qty) qty.hidden = !selected || !selected.value;
    });
    syncPayment();
    var notes = $("#order-notes-count");
    if (notes) notes.textContent = $("#order-notes").value.length + "/500";
    lastReviewQuote = snapshot.quote;
    if (snapshot.quote) { acceptQuote(snapshot.quote); renderReview(snapshot.quote); }
    else renderSide();
  }

  function moveReviewNode(node) {
    if (!node) return;
    var placeholder = document.createComment("review editor field");
    node.parentNode.insertBefore(placeholder, node);
    reviewEditNodes.push({ node: node, placeholder: placeholder, hidden: node.hidden });
    node.hidden = false;
    reviewEditBody.appendChild(node);
  }

  function restoreReviewNodes() {
    reviewEditNodes.forEach(function (entry) {
      if (entry.placeholder.parentNode) entry.placeholder.parentNode.insertBefore(entry.node, entry.placeholder);
      entry.placeholder.remove();
      entry.node.hidden = entry.hidden;
    });
    reviewEditNodes = [];
  }

  function openReviewEditor(button) {
    if (busy || step !== 5 || !reviewDialog) return;
    var type = button.dataset.reviewStep;
    activeReviewEdit = type;
    reviewEditSnapshot = captureReviewDraft();
    reviewEditBody.replaceChildren();
    reviewEditError.hidden = true;
    reviewEditError.textContent = "";
    clearErrors();
    reviewDialog.classList.toggle("review-edit-dialog--services", type === "2");
    reviewDialog.classList.toggle("review-edit-dialog--payment", type === "4");
    var titles = { "1": "Change Customer", "2": "Edit Services & Extras", "3": "Edit Order Details", "4": "Edit Payment Arrangement" };
    document.getElementById("review-edit-title").textContent = titles[type];
    if (type === "1" || type === "2" || type === "4") moveReviewNode($('.wstep[data-step="' + type + '"]'));
    if (type === "2") {
      refreshCompatibility(); buildDetails();
      reviewEditBody.appendChild(el("h3", { "class": "review-edit-subheading" }, "Quantities & weights"));
      moveReviewNode($("#details-list"));
    }
    if (type === "3") moveReviewNode($(".order-instructions"));
    if (type === "4") syncPayment();
    reviewDialog.showModal();
  }

  function restoreEditorError(messages, errors, duplicates) {
    var all = (messages || []).slice();
    Object.keys(errors || {}).forEach(function (name) {
      var value = errors[name];
      if (!Array.isArray(value)) value = [String(value)];
      value = value.map(function (message) { return errorGuidance(name, message); });
      var target = $('[data-error-for="' + name + '"]');
      if (target) { target.textContent = value.join(" "); target.hidden = false; target.setAttribute("role", "alert"); }
      else all = all.concat(value);
    });
    if (duplicates && duplicates.length) showDuplicates(duplicates, ((errors || {}).customer_duplicate || [""])[0]);
    reviewEditError.textContent = all.join(" ") || "Please review the highlighted fields.";
    reviewEditError.hidden = false;
  }

  function closeReviewEditor(save) {
    if (!save) restoreReviewDraft(reviewEditSnapshot);
    restoreReviewNodes();
    reviewDialog.classList.remove("review-edit-dialog--services", "review-edit-dialog--payment");
    reviewEditSnapshot = null; activeReviewEdit = null;
    if (reviewDialog.open) reviewDialog.close();
  }

  function saveReviewEditor() {
    if (busy || !activeReviewEdit) return;
    var invalid = $$("input, textarea, select", reviewEditBody).find(function (node) {
      if (node.disabled) return false;
      if (node.closest("[hidden]")) return false;
      return !node.checkValidity();
    });
    if (invalid) { invalid.reportValidity(); return; }
    reviewEditError.hidden = true;
    reviewEditError.textContent = "";
    quoteRevision += 1; clearTimeout(quoteTimer);
    setBusy(true);
    post(URLS.quote, buildPayload(true, false)).then(function (first) {
      if (first.status !== 200 || !first.body.ok) {
        restoreEditorError([], first.body.errors || {}, first.body.duplicates);
        setBusy(false); return;
      }
      acceptQuote(first.body);
      syncPayment();
      return post(URLS.quote, buildPayload(true, true)).then(function (result) {
        if (result.status !== 200 || !result.body.ok) {
          restoreEditorError([], result.body.errors || {}, result.body.duplicates);
          setBusy(false); return;
        }
        acceptQuote(result.body);
        renderReview(result.body);
        setBusy(false);
        closeReviewEditor(true);
      });
    }).catch(function () {
      restoreEditorError(["Could not reach the server. Check your connection and try again."], {});
      setBusy(false);
    });
  }
  /* Mark the previous quote as out of date after relevant inputs change. */
  function invalidateQuote() {
    quoteRevision += 1; clearTimeout(quoteTimer);
    sideQuote = null;
    localEstimates = {};
    dueRaw = null;
    $("#side-total").textContent = "\u2014";
    $("#pay-due").textContent = "\u2014";
    $("#side-quote-status").textContent = "Enter valid quantities for a quote.";
    $$("[data-line-total]").forEach(function (line) { line.textContent = "—"; line.removeAttribute("data-estimated"); line.setAttribute("aria-label", "Line total unavailable"); });
    renderSide();
  }
  /* Wait briefly for more edits before asking the server for a new quote. */
  // API: Request updated prices after editing stops
  function queueDetailsQuote() {
    clearTimeout(quoteTimer);
    if (step !== 3 || busy) return;
    if (!sideQuote) renderLinearEstimates();
    var fields = $$('.wstep[data-step="3"] input, .wstep[data-step="3"] textarea');
    if (fields.some(function (field) { return !field.checkValidity(); })) return;
    var revision = quoteRevision;
    $("#side-quote-status").textContent = Object.keys(localEstimates).length ? "Local estimates; checking server quote…" : "Updating quote…";
    quoteTimer = setTimeout(function () {
      post(URLS.quote, buildPayload(true, false)).then(function (result) {
        if (revision !== quoteRevision || step !== 3 || busy) return;
        if (result.status === 200 && result.body.ok) { clearErrors(); acceptQuote(result.body); }
        else {
          invalidateQuote();
          $("#side-quote-status").textContent = "Check service details to get a quote.";
          if (result.body.errors) applyErrors(result.body.errors);
        }
      }).catch(function () {
        if (revision === quoteRevision && step === 3) {
          invalidateQuote();
          $("#side-quote-status").textContent = "Quote unavailable. Continue to retry validation.";
        }
      });
    }, 350);
  }
  /* Update on-screen estimates for services priced by length. */
  function renderLinearEstimates() {
    // Display-only estimates for the original linear service rule. Packages and
    // extras remain server-priced; no estimated amount enters the payload.
    localEstimates = {};
    function hundredths(text) {
      if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
      var parts = text.split(".");
      return BigInt(parts[0]) * 100n + BigInt(((parts[1] || "") + "00").slice(0, 2));
    }
    selectedBoxes().forEach(function (box) {
      if (box.dataset.kind !== "service" || ["kg", "load", "piece"].indexOf(box.dataset.unit) === -1) return;
      var input = $('[data-detail="' + key(box) + ':quantity"]');
      if (!input || !input.value || !input.checkValidity()) return;
      var rate = hundredths(box.dataset.unitPrice || ""), quantity = hundredths(input.value);
      if (rate === null || quantity === null) return;
      var centsValue = Number((rate * quantity + 50n) / 100n);
      if (!Number.isSafeInteger(centsValue)) return;
      var amount = peso(centsValue);
      localEstimates[key(box)] = { amount: amount, quantity: input.value };
      var target = $('[data-line-total="' + key(box) + '"]');
      if (target) { target.textContent = amount; target.setAttribute("data-estimated", "true"); target.setAttribute("aria-label", box.dataset.name + " estimated line total " + amount); }
    });
    renderSide();
  }
  /* Validate the current step and move forward when it is ready. */
  // FORM: Validate selections before moving forward
  function next() {
    if (busy) return;
    quoteRevision += 1; clearTimeout(quoteTimer);
    if (step === 1) {
      // The existing quote route independently validates customers. Item errors are
      // deliberately deferred until Services/Details; no price is accepted here.
      guarded(post(URLS.quote, buildPayload(true, false))).then(function (r) {
        if (!r) return;
        if (r.status !== 200 || !r.body || !r.body.errors) { showAlert(["Customer validation is unavailable. Please try again."]); return; }
        var customerErrors = {};
        Object.keys(r.body.errors).forEach(function (k) { if (k.indexOf("customer") === 0) customerErrors[k] = r.body.errors[k]; });
        if (Object.keys(customerErrors).length) {
          applyErrors(customerErrors);
          showDuplicates(r.body.duplicates, (customerErrors.customer_duplicate || [""])[0]);
          return;
        }
        show(2);
      });
      return;
    }
    if (step === 2) {
      if (!selectedBoxes().length) { clearErrors(); showAlert(["Choose at least one service or package above. Selected items are highlighted; included services are selected through their package."]); return; }
      buildDetails(); show(3); return;
    }
    if (step === 3) {
      guarded(post(URLS.quote, buildPayload(true, false))).then(function (r) {
        if (!r) return;
        if (!r.body.ok) { showQuoteErrors(r); return; }
        acceptQuote(r.body); show(4);
      });
      return;
    }
    if (step === 4) {
      if (!arrangement()) { clearErrors(); showAlert(["Choose Full Payment, Partial Payment or Pay Later."]); return; }
      if (arrangement() !== "pay_later" && !pickedMethods().length) {
        clearErrors(); showAlert(["Choose at least one payment method."]); return;
      }
      guarded(post(URLS.quote, buildPayload(true, true))).then(function (r) {
        if (!r) return;
        if (!r.body.ok) { showQuoteErrors(r); return; }
        acceptQuote(r.body); renderReview(r.body); show(5);
      });
    }
  }

  /* Return to the previous step of the wizard. */
  function back() { if (!busy && step > 1) show(step - 1); }

  /* Send the final order request and display the server response. */
  // FORM: Submit the reviewed order to Flask
  function confirmOrder() {
    if (busy) return;
    if (!window.confirm("Create this order and generate the stub? Prices and payment will be saved as shown.")) return;
    var payload = buildPayload(true, true);
    payload.submission_token = TOKEN;
    submitting = true;
    guarded(post(URLS.confirm, payload)).then(function (r) {
      if (!r) { submitting = false; return; }
      if (r.status === 200 && r.body.ok === true && typeof r.body.redirect === "string") {
        try { sessionStorage.setItem("laundrix.order-created", JSON.stringify({ path: new URL(r.body.redirect, window.location.href).pathname, at: Date.now() })); } catch { /* Toast is optional; saving and navigation must still work. */ }
        setBusy(true); window.location.assign(r.body.redirect); return;
      }
      submitting = false;
      var errs = r.body.errors || { _general: ["Something went wrong."] };
      applyErrors(errs);
      // Submission failures remain on Review. Change/Edit actions retain data
      // and allow correction; always surface even hidden-field errors here.
      var messages = [];
      Object.keys(errs).forEach(function (key) {
        var values = Array.isArray(errs[key]) ? errs[key] : [errs[key]];
        messages = messages.concat(values.map(function (message) { return errorGuidance(key, message); }));
      });
      showAlert(messages);
    });
  }

  // WIZARD: Connect wizard buttons to their actions
  $("#btn-next").addEventListener("click", next);
  $("#btn-back").addEventListener("click", back);
  $("#btn-confirm").addEventListener("click", confirmOrder);
  $("#sms-consent").addEventListener("change", syncReviewConsent);
  $$("[data-review-step]").forEach(function (button) {
    button.addEventListener("click", function () {
      openReviewEditor(button);
    });
  });
  $$('[data-review-edit-cancel]').forEach(function (button) {
    button.addEventListener("click", function () { if (!busy) closeReviewEditor(false); });
  });
  $("#review-edit-save").addEventListener("click", saveReviewEditor);
  reviewDialog.addEventListener("cancel", function (event) {
    if (busy) { event.preventDefault(); return; }
    event.preventDefault(); closeReviewEditor(false);
  });

  $$('input[data-kind]').forEach(function (cb) {
    cb.addEventListener("change", function () {
      refreshCompatibility();
      if (activeReviewEdit === "2") buildDetails();
      else {
        var active = selectedBoxes().map(key);
        $$("#details-list [data-card]").forEach(function (card) {
          if (active.indexOf(card.dataset.card) === -1) card.remove();
        });
      }
      invalidateQuote(); renderSide();
    });
  });
  $$(".extra").forEach(function (x) {
    var qty = $(".extra-qty", x);
    $$("input[type=radio]", x).forEach(function (r) {
      r.addEventListener("change", function () { qty.hidden = !$("input[type=radio]:checked", x).value; invalidateQuote(); renderSide(); });
    });
  });

  // SEARCH: Wait briefly before searching as users type
  $("#cust-search").addEventListener("input", function () { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 250); });
  $$("[data-cust-mode]").forEach(function (b) { b.addEventListener("click", function () { setMode(b.dataset.custMode); }); });
  $("#new-name").addEventListener("input", function () { confirmDuplicate = false; renderSide(); });
  $("#new-contact").addEventListener("input", function () { confirmDuplicate = false; renderSide(); });
  $("#dupe-create").addEventListener("click", function () {
    setMode("new"); confirmDuplicate = true; $("#dupe-box").hidden = true;
    if (activeReviewEdit !== "1") next();
  });

  $$('input[name="arrangement"]').forEach(function (r) { r.addEventListener("change", syncPayment); });
  $$("[data-pay-method]").forEach(function (c) { c.addEventListener("change", syncPayment); });
  $$("[data-pay-amount]").forEach(function (i) {
    i.addEventListener("input", function () { i.dataset.auto = "0"; syncPayment(); });
  });

  root.addEventListener("input", function (event) {
    if (event.target.id === "order-notes") $("#order-notes-count").textContent = event.target.value.length + "/500";
    if (event.target.matches("[data-detail], [data-extra-qty], #order-notes")) { invalidateQuote(); queueDetailsQuote(); }
  });
  refreshCompatibility();
  renderSide();
  show(1);
})();
