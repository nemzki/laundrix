// ORDER: Handle actions after an order is created
/* Connect the actions on the order confirmation screen. */
/* Toast handoff is UI state only; the page and all totals come from the saved order. */
(function () {
  "use strict";
  var confirmation = document.getElementById("order-created");
  if (!confirmation) return;
  try {
    var pending = JSON.parse(sessionStorage.getItem("laundrix.order-created") || "null");
    if (pending && pending.path === window.location.pathname) {
      sessionStorage.removeItem("laundrix.order-created");
      if (Date.now() - pending.at >= 0 && Date.now() - pending.at < 300000) {
        window.laundrixToast?.("success", "Order " + confirmation.dataset.orderReference + " created", "Order saved successfully.");
      }
    }
  } catch { /* The saved-order screen remains usable with storage disabled. */ }
})();
