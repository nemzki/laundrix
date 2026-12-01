/* Read report data and draw the analytics charts. */
/* Draws the Analytics charts with the Chart.js copy that ships with Laundrix (no CDN).
   Data comes from a JSON block in the page; there is no inline script (the site's CSP forbids it). */
(function () {
  "use strict";
  var dataEl = document.getElementById("analytics-chart-data");
  if (!dataEl) { return; }

  var data;
  try { data = JSON.parse(dataEl.textContent); } catch (e) { return; }

  var root = document.getElementById("dashboard-charts-slot");
  if (!root) { return; }
  var period = JSON.parse(root.dataset.period);
  var chartSnapshot = JSON.stringify(data);
  var periodSnapshot = JSON.stringify(period);
  var charts = [];
  var narrow = window.matchMedia("(max-width: 600px)");
  if (typeof Chart !== "undefined") { Chart.defaults.font.family = getComputedStyle(root).fontFamily; }

  /* Look up a CSS value so chart colors can match the page theme. */
  function css(name, fallback) {
    var v = getComputedStyle(root).getPropertyValue(name).trim();
    return v || fallback;
  }

  function palette() {
    return {
      primary: css("--lx-primary", css("--primary", "#3478F6")),
      text: css("--muted-foreground", "#64748b"),
      grid: css("--border", "#e2e8f0")
    };
  }

  /* Format a number as a Philippine peso amount for display. */
  function peso(v) { return "\u20B1" + Number(v).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  /* Set chart options shared by the charts in this file. */
  function baseOptions(p) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false }, ticks: { color: p.text, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 } },
        y: { beginAtZero: true, grid: { color: p.grid }, ticks: { color: p.text, precision: 0 } }
      }
    };
  }

  function make(id, config) {
    var canvas = document.getElementById(id);
    if (!canvas || canvas.hidden) { return; }
    charts.push(new Chart(canvas, config));
  }

  function recordUrl(metric, filters) {
    filters = filters || {};
    var dateFrom = filters.start || period.start;
    var dateTo = filters.end || period.end;
    var payments = metric === "revenue";
    var url = new URL(payments ? root.dataset.paymentsUrl : root.dataset.ordersUrl, location.origin);
    if (payments) {
      if (dateFrom && (filters.start || period.days !== "overall")) url.searchParams.set("from", dateFrom);
      if (dateTo && (filters.end || period.days !== "overall")) url.searchParams.set("to", dateTo);
    } else {
      if (metric !== "waiting" && dateFrom && (filters.start || period.days !== "overall")) url.searchParams.set("from", dateFrom);
      if (metric !== "waiting" && dateTo && (filters.end || period.days !== "overall")) url.searchParams.set("to", dateTo);
      if (filters.status) url.searchParams.set("status", filters.status);
      if (filters.service) url.searchParams.set("service", filters.service);
      if (filters.created_scope) url.searchParams.set("created_scope", filters.created_scope);
      if (metric === "waiting") { url.searchParams.set("status", "ready"); url.searchParams.set("waiting_pickup", "1"); }
    }
    if (metric !== "waiting" && dateFrom && dateTo &&
        url.searchParams.has("from") && url.searchParams.has("to")) {
      var source = payments ? "revenue_collected" :
        filters.service ? "orders_by_service" : filters.status ? "orders_by_status" : "orders_created";
      url.searchParams.set("dashboard_filter", "1");
      url.searchParams.set("dashboard_days", filters.days || period.days);
      url.searchParams.set("dashboard_start", dateFrom);
      url.searchParams.set("dashboard_end", dateTo);
      url.searchParams.set("dashboard_kpi", source);
    }
    return url.href;
  }

  function kpiUrl(metric, selectedPeriod) {
    var url = new URL(recordUrl(metric, selectedPeriod), location.origin);
    url.searchParams.set("dashboard_filter", "1");
    url.searchParams.set("dashboard_days", selectedPeriod.days);
    url.searchParams.set("dashboard_start", selectedPeriod.start);
    url.searchParams.set("dashboard_end", selectedPeriod.end);
    url.searchParams.set("dashboard_kpi", metric === "orders" ? "orders_created" : "revenue_collected");
    return url.href;
  }

  function refreshKpis(charts, waitingSummary) {
    var summary = charts && charts.summary;
    if (!summary) { return; }
    root.querySelectorAll("[data-analytics-value]").forEach(function (node) {
      var key = node.dataset.analyticsValue;
      if (key === "period_orders") { node.textContent = String(summary.orders); }
      else if (key === "revenue") { node.textContent = peso(summary.revenue); }
      else if (key === "avg_order") { node.textContent = summary.avg_order == null ? "\u2014" : peso(summary.avg_order); }
      else if (key === "waiting" && waitingSummary) { node.textContent = String(waitingSummary.count); }
    });
    var label = root.querySelector("[data-analytics-orders-label]");
    if (label) {
      var days = period.days;
      label.textContent = days === "custom" ? "Orders \u00b7 selected period" : days === "overall" ? "Orders \u00b7 overall" : days === "1" ? "Orders \u00b7 today" : "Orders \u00b7 last " + days + " days";
    }
    root.querySelectorAll("[data-analytics-kpi]").forEach(function (card) {
      var metric = card.dataset.analyticsKpi;
      if (metric === "orders") { card.href = kpiUrl("orders", period); }
      else if (metric === "revenue") { card.href = kpiUrl("revenue", period); }
      else if (metric === "waiting") { card.href = recordUrl("waiting", period); }
    });
  }

  function enableDrilldown(options, destination) {
    options.onClick = function (_event, active) {
      if (!active.length) { return; }
      var href = destination(active[0].index);
      if (href) { location.assign(href); }
    };
    options.onHover = function (_event, active, chart) {
      chart.canvas.style.cursor = active.length && destination(active[0].index) ? "pointer" : "default";
    };
    return options;
  }

  function forDay(metric, day) {
    return recordUrl(metric, { days: "custom", start: day, end: day });
  }

  // API: Draw reports using server data
  function build() {
    if (typeof Chart === "undefined") { return; }
    var p = palette();
    charts.forEach(function (c) { c.destroy(); });
    charts = [];

    var hasData = {
      orders: data.orders.values.some(Boolean), revenue: data.revenue.entries > 0,
      status: data.status.values.some(Boolean), services: data.services.labels.length > 0
    };
    Object.keys(hasData).forEach(function (kind) {
      var container = root.querySelector('[data-chart="' + kind + '"]');
      container.querySelector("canvas").hidden = !hasData[kind];
      container.querySelector(".analytics-empty").hidden = hasData[kind];
    });
    root.querySelectorAll("[data-chart-period-link]").forEach(function (link) {
      link.href = recordUrl(link.dataset.chartPeriodLink, period);
    });
    root.querySelectorAll("[data-chart-status-link]").forEach(function (link, index) {
      link.href = recordUrl("status", Object.assign({}, period, { status: link.dataset.chartStatusLink, created_scope: "period" }));
      link.textContent = data.status.labels[index] + " (" + data.status.values[index] + ")";
    });

    var ordersOpts = enableDrilldown(baseOptions(p), function (index) {
      return forDay("orders", data.orders.keys[index]);
    });
    make("chart-orders", {
      type: "bar",
      data: { labels: data.orders.labels, datasets: [{ label: "Orders", data: data.orders.values, backgroundColor: p.primary, borderRadius: 4 }] },
      options: ordersOpts
    });

    var revOpts = enableDrilldown(baseOptions(p), function (index) {
      return forDay("revenue", data.revenue.keys[index]);
    });
    revOpts.scales.y.ticks.precision = undefined;
    revOpts.scales.y.ticks.callback = function (v) { return peso(v).replace(".00", ""); };
    revOpts.plugins.tooltip = { callbacks: { label: function (c) { return " " + peso(c.parsed.y); } } };
    make("chart-revenue", {
      type: "line",
      data: { labels: data.revenue.labels, datasets: [{ label: "Revenue", data: data.revenue.values, borderColor: p.primary, backgroundColor: p.primary, tension: 0.25, pointRadius: 2, fill: false }] },
      options: revOpts
    });

    make("chart-status", {
      type: "doughnut",
      data: { labels: data.status.labels, datasets: [{ data: data.status.values, backgroundColor: ["#94a3b8", "#d97706", "#7c3aed", "#0891b2", "#2563eb", "#059669"], borderWidth: 0 }] },
      options: enableDrilldown({
        responsive: true, maintainAspectRatio: false, animation: false, cutout: "62%",
        plugins: { legend: { position: narrow.matches ? "bottom" : "right", labels: { color: p.text, boxWidth: 10, boxHeight: 10, usePointStyle: true } } }
      }, function (index) {
        return recordUrl("status", Object.assign({}, period, { status: data.status.keys[index] }));
      })
    });

    var svcOpts = enableDrilldown(baseOptions(p), function (index) {
      return recordUrl("service", Object.assign({}, period, { service: data.services.labels[index] }));
    });
    svcOpts.indexAxis = "y";
    svcOpts.scales.x = { beginAtZero: true, grid: { color: p.grid }, ticks: { color: p.text, precision: 0 } };
    svcOpts.scales.y = { grid: { display: false }, ticks: { color: p.text } };
    make("chart-services", {
      type: "bar",
      data: { labels: data.services.labels, datasets: [{ label: "Orders", data: data.services.values, backgroundColor: p.primary, borderRadius: 4 }] },
      options: svcOpts
    });
  }

  document.fonts.ready.then(build);

  function refreshTable(id, html) {
    var section = document.getElementById(id);
    if (!section || typeof html !== "string" || section.contains(document.activeElement) ||
        section.querySelector(".analytics-action[open]")) { return; }
    var fragment = document.createElement("template");
    fragment.innerHTML = html;
    // The signed form token may change between requests even when the records stay the same.
    var withoutTokens = function (markup) { return markup.replace(/name="csrf_token" value="[^"]*"/g, 'name="csrf_token"'); };
    if (withoutTokens(section.innerHTML) === withoutTokens(fragment.innerHTML)) { return; }
    var before = section.querySelector(".analytics-scroll");
    var scrollTop = before ? before.scrollTop : 0;
    var scrollLeft = before ? before.scrollLeft : 0;
    section.replaceChildren(fragment.content);
    var after = section.querySelector(".analytics-scroll");
    if (after) { after.scrollTop = scrollTop; after.scrollLeft = scrollLeft; }
  }

  document.addEventListener("dashboard:period", function (event) {
    var next = event.detail;
    root.querySelectorAll("[data-dashboard-preset]").forEach(function (link) {
      if (link.dataset.dashboardPreset === next.filter.params.days) { link.setAttribute("aria-current", "page"); }
      else { link.removeAttribute("aria-current"); }
    });
    refreshTable("dashboard-waiting", event.detail.waiting);
    refreshTable("dashboard-disposals", event.detail.disposals);
    period = event.detail.filter.params;
    refreshKpis(event.detail.charts, event.detail.waitingSummary);
    var nextCharts = JSON.stringify(event.detail.charts);
    var nextPeriod = JSON.stringify(event.detail.filter.params);
    if (chartSnapshot === nextCharts && periodSnapshot === nextPeriod) { return; }
    chartSnapshot = nextCharts;
    periodSnapshot = nextPeriod;
    data = event.detail.charts;
    document.querySelectorAll("#laundrix-analytics form:has([data-dashboard-period])").forEach(function (form) {
      form.querySelectorAll("[data-dashboard-period]").forEach(function (input) { input.remove(); });
      Object.entries(period).forEach(function (entry) {
        var input = document.createElement("input");
        input.type = "hidden";
        input.name = (form.id === "export-form" ? "dashboard_" : "") + entry[0];
        input.value = entry[1];
        input.dataset.dashboardPeriod = "";
        form.append(input);
      });
    });
    build();
  });
  narrow.addEventListener("change", build);
  // Redraw with the right colours when the light/dark theme is switched.
  new MutationObserver(build).observe(document.documentElement, { attributes: true, attributeFilter: ["data-lx-theme"] });
})();
