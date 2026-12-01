/* Refresh the orders list and open order summaries from the list. */
/* Manage Orders: original authenticated HTML queries and native dialogs. */
(function () {
  "use strict";
  var root = document.querySelector("[data-manage-orders]");
  if (!root || !window.fetch || !window.AbortController) return;
  var form = root.querySelector(".mo-filters");
  var search = form.querySelector("[name=q]");
  var statusInput = form.querySelector("[name=status]");
  var paymentInput = form.querySelector("[name=payment]");
  var receiptInput = form.querySelector("[name=receipt]");
  var waitingPickupInput = form.querySelector("[name=waiting_pickup]");
  var fromInput = form.querySelector("[name=from]");
  var toInput = form.querySelector("[name=to]");
  var serviceInput = form.querySelector("[name=service]");
  /* Format valid Philippine mobile numbers for display only. */
  function formatContacts(container) {
    container.querySelectorAll(".mo-contact").forEach(function (cell) {
      var original = cell.textContent.trim();
      if (!original || !/^\+?[\d\s().-]+$/.test(original)) return;
      var digits = original.replace(/\D/g, "");
      var local;
      if (/^09\d{9}$/.test(digits)) local = digits;
      else if (/^9\d{9}$/.test(digits)) local = "0" + digits;
      else if (/^(?:63|\+63)9\d{9}$/.test(original.replace(/[\s().-]/g, ""))) local = "0" + digits.slice(-10);
      else return;
      cell.textContent = local.slice(0, 4) + " " + local.slice(4, 7) + " " + local.slice(7);
    });
  }
  formatContacts(root);
  // A cached page with the legacy hidden status input can still use its native controls.
  if (!statusInput || statusInput.tagName !== "SELECT") {
    document.documentElement.classList.remove("orders-enhanced");
    return;
  }
  var controller, debounce, lastURL = new URL(location.href);
  var index = new URL(root.dataset.indexUrl, location.origin);
  /* Build the address used to request the filtered orders list. */
  function requestURL(page) {
    var url = new URL(index);
    if (search.value.trim()) url.searchParams.set("q", search.value.trim());
    if (statusInput.value) url.searchParams.set("status", statusInput.value);
    if (paymentInput.value) url.searchParams.set("payment", paymentInput.value);
    if (receiptInput.value) url.searchParams.set("receipt", receiptInput.value);
    if (waitingPickupInput && waitingPickupInput.value) url.searchParams.set("waiting_pickup", waitingPickupInput.value);
    if (fromInput && fromInput.value) url.searchParams.set("from", fromInput.value);
    if (toInput && toInput.value) url.searchParams.set("to", toInput.value);
    if (serviceInput && serviceInput.value.trim()) url.searchParams.set("service", serviceInput.value.trim());
    ["dashboard_filter", "dashboard_days", "dashboard_start", "dashboard_end", "dashboard_kpi", "created_scope"].forEach(function (name) {
      var field = form.querySelector('[name="' + name + '"]');
      if (field && field.value) url.searchParams.set(name, field.value);
    });
    if (page && page > 1) url.searchParams.set("page", page);
    return url;
  }
  /* Update the visible filter controls to match the current URL. */
  function syncControls(url) {
    search.value = url.searchParams.get("q") || "";
    statusInput.value = url.searchParams.get("status") || "";
    paymentInput.value = url.searchParams.get("payment") || "";
    receiptInput.value = url.searchParams.get("receipt") || "";
    if (waitingPickupInput) waitingPickupInput.value = url.searchParams.get("waiting_pickup") || "";
    if (fromInput) fromInput.value = url.searchParams.get("from") || "";
    if (toInput) toInput.value = url.searchParams.get("to") || "";
    if (serviceInput) serviceInput.value = url.searchParams.get("service") || "";
    ["dashboard_filter", "dashboard_days", "dashboard_start", "dashboard_end", "dashboard_kpi", "created_scope"].forEach(function (name) {
      var field = form.querySelector('[name="' + name + '"]');
      if (field) field.value = url.searchParams.get(name) || "";
    });
    root.querySelector("[data-clear-search]").hidden = !search.value;
    root.querySelectorAll("[data-clear-filters]").forEach(function (link) { link.hidden = !search.value && !statusInput.value && !paymentInput.value && !receiptInput.value && !(waitingPickupInput && waitingPickupInput.value) && !(fromInput && fromInput.value) && !(toInput && toInput.value) && !(serviceInput && serviceInput.value) && !url.searchParams.get("dashboard_filter"); });
  }
  // ORDER: Refresh filtered orders from Flask
  async function load(url, push, clamp) {
    lastURL = new URL(url);
    clearTimeout(debounce);
    if (controller) controller.abort();
    var current = new AbortController(); controller = current;
    var timer = setTimeout(function () { current.abort(); }, 12000);
    root.dataset.state = "loading"; root.setAttribute("aria-busy", "true");
    try {
      var response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal: current.signal });
      if (!response.ok || response.redirected) throw new Error("Orders unavailable");
      var doc = new DOMParser().parseFromString(await response.text(), "text/html");
      if (controller !== current) return;
      var results = doc.querySelector("[data-orders-results]"), statusOptions = doc.querySelector("#orders-status");
      if (!results) throw new Error("Orders unavailable");
      formatContacts(results);
      var pages = Number(results.dataset.pages), page = Number(results.dataset.page);
      if (!clamp && page > Math.max(1, pages)) {
        if (pages > 1) url.searchParams.set("page", pages);
        else url.searchParams.delete("page");
        return load(url, push, true);
      }
      root.querySelector("[data-orders-results]").replaceWith(results);
      if (statusOptions) statusInput.replaceChildren(...statusOptions.options);
      syncControls(url);
      root.dataset.state = "ready";
      root.querySelector("[data-orders-announcement]").textContent = results.dataset.total + " matching orders loaded.";
      if (push) history.pushState(null, "", url);
      else if (clamp) history.replaceState(null, "", url);
    } catch {
      if (controller === current) root.dataset.state = "error";
    } finally {
      clearTimeout(timer);
      if (controller === current) root.removeAttribute("aria-busy");
    }
  }
  /* Run this handler when the form is submitted. */
  form.addEventListener("submit", function (event) { event.preventDefault(); load(requestURL(1), true); });
  statusInput.addEventListener("change", function () { load(requestURL(1), true); });
  paymentInput.addEventListener("change", function () { load(requestURL(1), true); });
  if (fromInput) fromInput.addEventListener("change", function () { load(requestURL(1), true); });
  if (toInput) toInput.addEventListener("change", function () { load(requestURL(1), true); });
  if (serviceInput) serviceInput.addEventListener("input", function () { clearTimeout(debounce); debounce = setTimeout(function () { load(requestURL(1), true); }, 350); });
  search.addEventListener("input", function () {
    root.querySelector("[data-clear-search]").hidden = !search.value;
    clearTimeout(debounce); debounce = setTimeout(function () { load(requestURL(1), true); }, 350);
  });
  root.addEventListener("click", function (event) {
    var clearSearch = event.target.closest("[data-clear-search]");
    if (clearSearch) { search.value = ""; search.focus(); load(requestURL(1), true); return; }
    if (event.target.closest("[data-orders-retry]")) { load(new URL(lastURL), lastURL.href !== location.href); return; }
    var link = event.target.closest(".mo-pagination a, [data-clear-filters], [data-remove-table-filter], .dashboard-kpi-filter-clear");
    if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.button === 0) {
      event.preventDefault(); var url = new URL(link.href); syncControls(url); load(url, true);
    }
  });
  /* Restore the page state when the user moves through browser history. */
  window.addEventListener("popstate", function () { var url = new URL(location.href); syncControls(url); load(url, false); });
  document.addEventListener("visibilitychange", function () { if (!document.hidden) load(new URL(location.href), false); });

  /* Put the supplied value into the element as plain text. */
  function setText(container, name, value) {
    container.querySelector('[data-field="' + name + '"]').textContent = value == null ? "Not tracked" : value;
  }
  /* Update the status. */
  function setStatus(container, name, label, tone) {
    var node = container.querySelector('[data-field="' + name + '"]');
    node.textContent = label; node.className = "status status-" + tone;
  }
  var summaryEl = document.getElementById("orderSummaryModal");
  var summary = window.laundrixDialog(summaryEl);
  var summaryURL, expectedRef, summaryController, summaryTrigger;
  /* Fetch the selected order and fill the summary panel. */
  // API: Fetch order data for the summary dialog
  async function loadSummary() {
    var restoreFocus = summaryEl.contains(document.activeElement);
    if (summaryController) summaryController.abort();
    var current = new AbortController(); summaryController = current;
    var timer = setTimeout(function () { current.abort(); }, 12000);
    summaryEl.querySelector("[data-summary-content]").hidden = true;
    summaryEl.querySelector("[data-summary-footer]").hidden = true;
    summaryEl.querySelector("[data-summary-error]").hidden = true;
    summaryEl.querySelector("[data-summary-loading]").hidden = false;
    try {
      var response = await fetch(summaryURL, { credentials: "same-origin", cache: "no-store", signal: current.signal });
      if (!response.ok || response.redirected) throw new Error("Summary unavailable");
      var doc = new DOMParser().parseFromString(await response.text(), "text/html");
      var projection = doc.getElementById("order-summary-data");
      if (!projection) throw new Error("Summary unavailable");
      var data = JSON.parse(projection.textContent);
      if (current !== summaryController) return;
      if (data.reference !== expectedRef) throw new Error("Wrong order");
      ["ref", "customer", "contact", "created", "total", "paid", "balance"].forEach(function (name) { setText(summaryEl, name, data[name === "ref" ? "reference" : name]); });
      setStatus(summaryEl, "laundry", data.laundry, data.laundryTone);
      setStatus(summaryEl, "payment", data.payment, data.paymentTone);
      summaryEl.querySelector('[data-field="laundry"]').dataset.laundryStatus = data.laundryValue;
      summaryEl.querySelector('[data-field="payment"]').dataset.paymentStatus = data.paymentValue;
      summaryEl.querySelector('[data-field="balance"]').classList.toggle("is-unpaid", data.owing);
      summaryEl.querySelector('[data-field="awaiting"]').hidden = !data.awaiting;
      summaryEl.querySelector('[data-field="detail"]').href = data.detailUrl;
      summaryEl.querySelector('[data-field="stub"]').href = data.stubUrl;
      var receipt = summaryEl.querySelector("[data-confirm-received]");
      receipt.dataset.action = data.receiptUrl; receipt.dataset.ref = data.reference;
      summaryEl.querySelector("[data-summary-receipt]").hidden = !data.awaiting;
      summaryEl.querySelector("[data-summary-content]").hidden = false;
      summaryEl.querySelector("[data-summary-footer]").hidden = false;
    } catch {
      if (current === summaryController) summaryEl.querySelector("[data-summary-error]").hidden = false;
    } finally {
      clearTimeout(timer);
      if (current === summaryController) {
        summaryEl.querySelector("[data-summary-loading]").hidden = true;
        if (restoreFocus && summaryEl.classList.contains("show")) summaryEl.focus({ preventScroll: true });
      }
    }
  }
  document.addEventListener("click", function (event) {
    var button = event.target.closest("[data-order-summary]");
    if (!button || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault(); summaryTrigger = button; summaryURL = button.href; expectedRef = button.closest("[data-ref]").dataset.ref;
    loadSummary(); summary.show();
  });
  summaryEl.querySelector("[data-summary-retry]").addEventListener("click", loadSummary);
  summaryEl.addEventListener("dialog:hidden", function () { if (summaryController) summaryController.abort(); summaryController = null; if (summaryTrigger && summaryTrigger.isConnected) summaryTrigger.focus({ preventScroll: true }); });
  /* Set up the confirm modal. */
  function initConfirmModal() {
    var modalEl = document.getElementById("confirmReceivedModal");
    var form = document.getElementById("confirmReceivedForm");
    if (!modalEl || !form || typeof window.laundrixDialog === "undefined") return;

    var modal = window.laundrixDialog(modalEl);
    var refEl = modalEl.querySelector("[data-confirm-ref]");
    var submitBtn = form.querySelector("[data-confirm-submit]");
    var label = submitBtn && submitBtn.querySelector("[data-label]");
    var busy = submitBtn && submitBtn.querySelector("[data-busy]");
    var submitting = false;

    /* Update the loading state and prevent repeated actions while work is in progress. */
    function setBusy(on) {
      submitting = on;
      if (!submitBtn) return;
      submitBtn.disabled = on;
      if (label) label.hidden = on;
      if (busy) busy.hidden = !on;
    }

    document.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-confirm-received]");
      if (!btn) return;
      var action = btn.getAttribute("data-action");
      var ref = btn.getAttribute("data-ref");
      if (!action || !ref) return;
      form.setAttribute("action", action);
      if (refEl) refEl.textContent = ref;
      setBusy(false);
      var summary = document.getElementById("orderSummaryModal");
      if (summary.classList.contains("show")) {
        summary.addEventListener("dialog:hidden", function () { modal.show(); }, { once: true });
        window.laundrixDialog(summary).hide();
      } else modal.show();
    });

    /* Run this handler when the form is submitted. */
    form.addEventListener("submit", function (e) {
      if (submitting) {
        e.preventDefault();
        return;
      }
      if (!form.getAttribute("action") || form.getAttribute("action") === "#") {
        e.preventDefault();
        return;
      }
      setBusy(true);
    });

    modalEl.addEventListener("dialog:hidden", function () {
      if (!submitting) {
        form.setAttribute("action", "#");
        if (refEl) refEl.textContent = "—";
        setBusy(false);
      }
    });
  }


  initConfirmModal();
  window.laundrixOrdersReady = true;
  load(new URL(location.href), false);
})();
