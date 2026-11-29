/* Shared presentation for server flashes and frontend notifications. */
(function () {
  "use strict";
  var viewport = document.getElementById("laundrix-toasts");
  if (!viewport) return;

  var entries = new Map();
  var hovered = null;
  var variants = ["success", "error", "warning", "info"];
  var home = viewport.parentNode;
  var liveRegions = Array.from(document.querySelectorAll("[data-toast-live]"));
  var activeDialog = null;

  function placeViewport() {
    // A native modal makes siblings inert. Keep the same viewport and live regions in its top layer.
    var dialog = document.activeElement?.closest("dialog:modal") || document.querySelector("dialog:modal");
    if (!dialog || dialog === activeDialog) return;
    activeDialog = dialog;
    dialog.append(viewport, ...liveRegions);
    dialog.addEventListener("close", function () {
      if (activeDialog !== dialog) return;
      activeDialog = null;
      home.append(viewport, ...liveRegions);
      placeViewport();
    }, { once: true });
  }

  function remove(item, restoreFocus) {
    var focused = item.node.contains(document.activeElement);
    var next = item.node.nextElementSibling || item.node.previousElementSibling;
    clearTimeout(item.timer);
    entries.delete(item.key);
    item.node.remove();
    if (item.announcement) item.announcement.remove();
    if (hovered === item) hovered = null;
    if (restoreFocus && focused) {
      var target = item.previousFocus;
      if (target && target.isConnected && target.getClientRects().length) target.focus({ preventScroll: true });
      else if (next) next.querySelector("[data-toast-close]").focus();
    }
  }

  function pause(item) {
    if (!item.timer) return;
    clearTimeout(item.timer);
    item.timer = null;
    item.remaining = Math.max(0, item.remaining - (performance.now() - item.started));
  }

  function resume(item) {
    if (!item.timed || item.timer || item === hovered || item.node.contains(document.activeElement)) return;
    item.started = performance.now();
    item.timer = setTimeout(function () { remove(item, false); }, item.remaining);
  }

  function register(node, key) {
    var variant = node.dataset.variant;
    var item = { node: node, key: key, remaining: 6500, timed: variant === "success" || variant === "info" };
    entries.set(key, item);
    node.addEventListener("focusin", function (event) {
      if (!node.contains(event.relatedTarget)) item.previousFocus = event.relatedTarget;
      pause(item);
    });
    node.addEventListener("focusout", function () { queueMicrotask(function () { if (node.isConnected) resume(item); }); });
    var close = node.querySelector("[data-toast-close]");
    close.hidden = false;
    close.addEventListener("click", function () { remove(item, true); });
    resume(item);
    return item;
  }

  // Toast copy is click-through. Track the pointer so it still pauses dismissal.
  function setHovered(item) {
    if (item === hovered) return;
    var previous = hovered;
    hovered = item;
    if (previous) resume(previous);
    if (hovered) pause(hovered);
  }
  document.addEventListener("pointermove", function (event) {
    if (!entries.size || event.pointerType === "touch") return;
    var bounds = viewport.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX >= bounds.right ||
        event.clientY < bounds.top || event.clientY >= bounds.bottom) {
      setHovered(null);
      return;
    }
    for (var item of entries.values()) {
      var rect = item.node.getBoundingClientRect();
      if (event.clientX >= rect.left && event.clientX < rect.right &&
          event.clientY >= rect.top && event.clientY < rect.bottom) {
        setHovered(item);
        return;
      }
    }
    setHovered(null);
  }, { passive: true });
  document.documentElement.addEventListener("pointerleave", function () { setHovered(null); });

  function messageKey(variant, title, description) {
    return JSON.stringify([variant, title, description]);
  }

  viewport.querySelectorAll("[data-toast]").forEach(function (node) {
    var key = messageKey(node.dataset.variant, node.querySelector("[data-toast-title]").textContent,
      node.querySelector("[data-toast-message]").textContent);
    if (entries.has(key)) node.remove();
    else register(node, key);
  });

  window.laundrixToast = function (variant, title, description, id) {
    placeViewport();
    if (!variants.includes(variant)) variant = "info";
    description = description || "";
    var key = id ? variant + ":" + id : messageKey(variant, title, description);
    var item = entries.get(key);
    if (item && item.node.querySelector("[data-toast-title]").textContent === title &&
        item.node.querySelector("[data-toast-message]").textContent === description) return;
    if (!item) {
      var node = document.querySelector('[data-toast-template="' + variant + '"]').content.firstElementChild.cloneNode(true);
      node.querySelector("[data-toast-title]").textContent = title;
      node.querySelector("[data-toast-message]").textContent = description;
      viewport.append(node);
      item = register(node, key);
      if (!viewport.contains(document.activeElement)) viewport.scrollTop = viewport.scrollHeight;
    } else {
      item.node.querySelector("[data-toast-title]").textContent = title;
      item.node.querySelector("[data-toast-message]").textContent = description;
      pause(item);
      item.remaining = 6500;
      resume(item);
    }
    if (item.announcement) item.announcement.remove();
    var live = document.querySelector('[data-toast-live="' + (variant === "error" ? "assertive" : "polite") + '"]');
    item.announcement = document.createElement("span");
    item.announcement.textContent = description ? title + ". " + description : title;
    live.append(item.announcement);
  };
})();
