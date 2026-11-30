/* Shared data-table formatting: explicit missing values, readable long text,
   and aligned numeric columns. Works with Jinja and dynamically rendered tables. */
(function () {
  "use strict";

  var numericHeading = /(?:^|\b)(?:amount|total|balance|price|revenue|collected|paid|payment|count|entries|orders|quantity|qty|weight|days|risk|average|avg\.?|rate|percent|percentage|subtotal|tax|fee)(?:\b|$)/i;
  var numericValue = /^\s*[+-]?\s*(?:\u20b1|PHP\s*)?\s*(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?\s*%?\s*$/i;
  var hasAction = "button, input, select, textarea, [role='button'], [data-no-truncate]";

  function formatTable(table) {
    if (!table || table.dataset.noTableFormat === "true" || !table.tHead || !table.tBodies.length) return;
    table.classList.add("lx-data-table");

    var numericColumns = new Set();
    Array.prototype.forEach.call(table.tHead.rows, function (row) {
      Array.prototype.forEach.call(row.cells, function (cell, index) {
        var header = cell.textContent.trim();
        if (cell.classList.contains("num") || cell.classList.contains("analytics-num") || numericHeading.test(header)) {
          numericColumns.add(index);
          cell.classList.add("lx-data-cell--numeric");
        }
      });
    });

    Array.prototype.forEach.call(table.tBodies, function (body) {
      Array.prototype.forEach.call(body.rows, function (row) {
        Array.prototype.forEach.call(row.cells, function (cell, index) {
          if (cell.colSpan > 1 || cell.classList.contains("lx-data-cell--missing")) return;

          var content = cell.textContent.replace(/[\u00a0\u2007\u202f]/g, " ").trim();
          if (/^(?:null|undefined|none)$/i.test(content)) {
            cell.textContent = "\u2014";
            cell.classList.add("lx-data-cell--missing");
            return;
          }
          if (!content && !cell.querySelector(hasAction + ", svg, img")) {
            cell.textContent = "\u2014";
            cell.classList.add("lx-data-cell--missing");
            return;
          }

          if (numericColumns.has(index) || (content && numericValue.test(content))) {
            cell.classList.add("lx-data-cell--numeric");
            cell.classList.remove("lx-data-cell--truncate");
            return;
          }

          if (content.length > 34 && !cell.querySelector(hasAction)) {
            cell.classList.add("lx-data-cell--truncate");
            if (!cell.hasAttribute("title")) cell.title = content;
          }
        });
      });
    });
  }

  function scan(root) {
    if (root.matches && root.matches("table")) formatTable(root);
    if (root.querySelectorAll) root.querySelectorAll("table").forEach(formatTable);
  }

  function start() {
    scan(document);
    if (!window.MutationObserver || !document.body) return;
    var observer = new MutationObserver(function (mutations) {
      mutations.forEach(function (mutation) {
        mutation.addedNodes.forEach(function (node) {
          if (node.nodeType === 1) scan(node);
        });
        if (mutation.target.nodeType === 1) {
          var table = mutation.target.closest("table");
          if (table) formatTable(table);
        }
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
