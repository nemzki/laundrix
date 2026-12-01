import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page, staff = false) {
  await page.goto('/auth/login')
  await page.locator('#identifier').fill(staff ? 'staff@example.test' : 'browseradmin')
  await page.locator('#password').fill('Browser-Test-Password!42')
  await page.locator('form[data-auth-form] button[type=submit]').click()
  await expect(page.locator('#laundrix-dashboard')).toHaveAttribute('data-renderer', 'react')
}

const value = (page: Page, metric: string) => page.locator(`[data-metric="${metric}"] .dashboard-metric-value`)
const formatPeso = (amount: number | string | null) => amount == null
  ? String.fromCharCode(0x2014)
  : String.fromCharCode(0x20b1) + Number(amount).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

async function expectAnalyticsRecordFilterStyles(page: Page) {
  const form = page.locator('form.analytics-record-filters')
  const controls = await form.locator('input.input, select.input').evaluateAll(elements =>
    elements.map(element => {
      const style = getComputedStyle(element)
      return {
        borderWidth: style.borderTopWidth,
        borderStyle: style.borderTopStyle,
        borderColor: style.borderTopColor,
        borderRadius: style.borderTopLeftRadius,
      }
    }))
  expect(controls.length).toBeGreaterThan(1)
  for (const control of controls) {
    expect(control.borderWidth).toBe('1px')
    expect(control.borderStyle).not.toBe('none')
    expect(control.borderColor).not.toBe('transparent')
    expect(control.borderRadius).toBe('8px')
  }
  const apply = form.getByRole('button', { name: 'Apply', exact: true })
  await expect(apply).toHaveClass(/btn-primary/)
  const applyStyle = await apply.evaluate(element => {
    const style = getComputedStyle(element)
    return { background: style.backgroundColor, border: style.borderColor, radius: style.borderTopLeftRadius }
  })
  expect(applyStyle.background).toBe(applyStyle.border)
  expect(applyStyle.radius).toBe('8px')
  await apply.hover()
  const applyHover = await apply.evaluate(element => {
    const style = getComputedStyle(element)
    return { background: style.backgroundColor, border: style.borderColor, opacity: style.opacity }
  })
  expect(applyHover).toEqual({ background: applyStyle.background, border: applyStyle.border, opacity: '0.9' })

  const reset = form.getByRole('link', { name: 'Reset' })
  const resetStyle = await reset.evaluate(element => {
    const style = getComputedStyle(element)
    return {
      background: style.backgroundColor,
      border: style.borderColor,
      radius: style.borderTopLeftRadius,
    }
  })
  expect(resetStyle.radius).toBe('8px')
  await reset.hover()
  const resetHover = await reset.evaluate(element => {
    const style = getComputedStyle(element)
    return { background: style.backgroundColor, border: style.borderColor, color: style.color }
  })
  expect(resetHover.background).toBe(resetStyle.background)
  expect(resetHover.border).toBe(resetStyle.border)
  expect(resetHover.color).not.toBe(applyStyle.background)
}

test('pickup and disposal filters use shared bordered inputs and primary Apply buttons', async ({ page }) => {
  await signIn(page)
  for (const path of ['/admin/analytics/waiting-for-pickup', '/admin/analytics/marked-as-disposed']) {
    await page.goto(path)
    await expect(page.locator('form.analytics-record-filters')).toBeVisible()
    await expectAnalyticsRecordFilterStyles(page)
  }
})

test('status chart drill-down keeps its dashboard filter in order management', async ({ page }) => {
  await signIn(page)
  await page.getByRole('button', { name: 'Last 7 Days', exact: true }).click()
  await page.locator('.analytics-chart-links summary').click()
  const link = page.locator('[data-chart-status-link]').first()
  await expect(link).toHaveAttribute('href', /created_scope=period/)
  await expect(link).toHaveAttribute('href', /dashboard_filter=1/)
  await expect(link).toHaveAttribute('href', /dashboard_kpi=orders_by_status/)
  const response = await page.request.get(await link.getAttribute('href') || '')
  expect(response.ok()).toBeTruthy()
  const html = await response.text()
  expect(html).toContain('Current status · orders created during selected period')
  expect(html).toContain('Dashboard Filter Applied')
  expect(html).toContain('Orders by Status')
})

for (const width of [320, 390, 768, 1024, 1440, 1920]) {
  test(`unified dashboard fits at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await signIn(page)
    await expect(page.getByRole('heading', { name: 'Admin Dashboard' })).toBeVisible()
    const analyticsHeading = page.getByRole('heading', { name: 'Analytics & Reports', level: 2, exact: true })
    await expect(analyticsHeading).toHaveCount(1)
    await expect(analyticsHeading).toHaveCSS('font-size', '24px')
    await expect(analyticsHeading).toHaveCSS('font-family', /Geist Sans/)
    await expect(page.getByText('Business activity, unclaimed-order predictions and data exports.', { exact: true })).toBeVisible()
    await expect(page.locator('.analytics-kpis [data-analytics-kpi]')).toHaveCount(4)
    await expect(page.locator('.analytics-section-heading + .analytics-kpis')).toHaveCount(1)
    await expect(page.locator('.analytics-kpis + .analytics-activity')).toHaveCount(1)
    const analyticsCards = page.locator('.analytics-kpis')
    expect(await analyticsCards.evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length))
      .toBe(width >= 1200 ? 4 : width >= 600 ? 2 : 1)
    const initial = JSON.parse((await page.locator('#laundrix-dashboard-data').textContent())!)
    expect(initial.filter.params.days).toBe('1')
    expect(initial.filter.start).toBe(initial.filter.today)
    expect(initial.filter.end).toBe(initial.filter.today)
    await expect(page.locator('.dashboard-filter-context')).toHaveText(`${initial.filter.today} – ${initial.filter.today} · Philippine time`)
    await expect(page.getByRole('button', { name: 'Reset', exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Back to Dashboard', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Back to Dashboard', exact: true })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Popular Services' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Most used services' })).toBeVisible()
    await expect(page.locator('[data-metric]')).toHaveCount(8)
    await expect(page.locator('.dashboard-group-key [data-metric]')).toHaveCount(4)
    for (const key of ['period_orders', 'new_customers', 'revenue', 'owing_total', 'pending', 'processing', 'ready', 'owing_count']) {
      await expect(page.locator(`[data-metric=${key}]`)).toHaveCount(1)
    }
    await expect(page.locator('.dashboard-group-heading')).toHaveCount(2)
    const keyMetrics = page.locator('.dashboard-group-key .dashboard-metrics')
    expect(await keyMetrics.evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length))
      .toBe(width >= 1200 ? 4 : width >= 600 ? 2 : 1)
    const operational = page.getByRole('region', { name: 'Operational Status' }).locator('.dashboard-metrics')
    expect(await operational.evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length))
      .toBe(width >= 1200 ? 4 : width >= 600 ? 2 : 1)
    await expect(page.locator('[data-metric=period_orders] .dashboard-metric-trend')).toBeVisible()
    await expect(page.locator('[data-metric=owing_total] .dashboard-metric-trend')).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Dashboard date filter' })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(page.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: 'Today', exact: true })).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(page.getByRole('button', { name: 'Overall', exact: true })).toBeVisible()
    await expect(page.getByRole('img', { name: 'Orders per day' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Unclaimed order prediction' })).toBeVisible()
    await expect(page.getByText('Not ready', { exact: true })).toBeVisible()
    await expect(page.locator('#export-form')).toBeHidden()
    const columns = await page.locator('.analytics-grid').evaluate(grid =>
      getComputedStyle(grid).gridTemplateColumns.split(' ').length)
    expect(columns).toBe(width >= 1024 ? 2 : 1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (width < 768) await expect(page.getByRole('navigation', { name: 'Primary mobile navigation' })).toBeVisible()
    await page.getByRole('button', { name: 'Export Data', exact: true }).click()
    await expect(page.locator('#export-dataset')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.getByRole('button', { name: 'Export Data', exact: true }).click()
    if (width === 320 || width === 1440) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
      await page.screenshot({ path: testInfo.outputPath('dashboard.png') })
    }
    if (width === 1440) {
      const canvas = page.getByRole('img', { name: 'Revenue per day' })
      const before = await canvas.evaluate(element => getComputedStyle(element.closest('.dashboard-card')!).backgroundColor)
      await page.evaluate(() => { document.documentElement.dataset.lxTheme = 'dark' })
      await expect.poll(() => canvas.evaluate(element => getComputedStyle(element.closest('.dashboard-card')!).backgroundColor)).not.toBe(before)
      await expect(canvas).toBeVisible()
    }
  })
}

test('presets, custom date validation, history, chart updates and exact linked records', async ({ page }) => {
  test.setTimeout(60000)
  await signIn(page)
  const source = JSON.parse((await page.locator('#laundrix-dashboard-data').textContent())!)
  expect(source.filter.params.days).toBe('1')
  expect(source.filter.start).toBe(source.filter.today)
  expect(source.filter.end).toBe(source.filter.today)
  await expect(page.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.dashboard-filter-context')).toHaveText(`${source.filter.today} – ${source.filter.today} · Philippine time`)
  await page.locator('body').evaluate(body => { body.dataset.testDashboardDocument = 'same' })
  const chartValues = async (selector: string) => page.locator(selector).evaluate(canvas => {
    const chartApi = (window as unknown as {
      Chart: { getChart(element: Element): { data: { datasets: Array<{ data: number[] }> } } }
    }).Chart
    return chartApi.getChart(canvas).data.datasets[0].data
  })
  for (const [days, label] of [[7, 'Last 7 Days'], [30, 'Last 30 Days'], [1, 'Today'], [90, 'Last 90 Days']] as const) {
    const expectedResponse = await page.request.get(`/dashboard/admin/data?days=${days}`)
    expect(expectedResponse.ok()).toBeTruthy()
    const expected = await expectedResponse.json()
    await page.getByRole('button', { name: label, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`days=${days}(?:&|#)`))
    await expect(page.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true')
    const range = expected.dashboard.filter
    expect(range.params.days).toBe(String(days))
    expect(Date.parse(`${range.end}T00:00:00Z`) - Date.parse(`${range.start}T00:00:00Z`)).toBe((days - 1) * 86_400_000)
    await expect(page.locator('.dashboard-filter-context')).toHaveText(`${range.start} – ${range.end} · Philippine time`)
    const expectedMetrics = Object.fromEntries(expected.dashboard.metrics.map((metric: { key: string; value: string }) => [metric.key, metric.value]))
    await expect(value(page, 'period_orders')).toHaveText(expectedMetrics.period_orders)
    await expect(value(page, 'new_customers')).toHaveText(expectedMetrics.new_customers)
    await expect(value(page, 'revenue')).toHaveText(expectedMetrics.revenue)
    const orderTrend = expected.dashboard.metrics.find((metric: { key: string }) => metric.key === 'period_orders').trend
    await expect(page.locator('[data-metric=period_orders] .dashboard-metric-trend')).toHaveAttribute('data-tone', orderTrend.tone)
    await expect(page.locator('[data-metric=period_orders] .dashboard-metric-trend')).toContainText(orderTrend.label)
    await expect(page.locator('[data-analytics-value=period_orders]')).toHaveText(String(expected.charts.summary.orders))
    await expect(page.locator('[data-analytics-value=revenue]')).toHaveText(formatPeso(expected.charts.summary.revenue))
    await expect(page.locator('[data-analytics-value=avg_order]')).toHaveText(formatPeso(expected.charts.summary.avg_order))
    await expect(page.locator('[data-analytics-value=waiting]')).toHaveText(String(expected.waiting_summary.count))
    await expect(page.locator('[data-analytics-orders-label]')).toHaveText(days === 1 ? 'Orders · today' : `Orders · last ${days} days`)
    expect(await chartValues('#chart-orders')).toEqual(expected.charts.orders.values)
    expect(await chartValues('#chart-revenue')).toEqual(expected.charts.revenue.values)
    expect(await chartValues('#chart-status')).toEqual(expected.charts.status.values)
    expect(await chartValues('#chart-services')).toEqual(expected.charts.services.values)
  }
  await expect(page.locator('.dashboard-filter > .active-filter-banner')).toHaveCount(0)
  const last90Response = await page.request.get('/dashboard/admin/data?days=90')
  const last90 = (await last90Response.json()).dashboard.filter
  await expect(page.locator('.dashboard-filter-context')).toHaveText(`${last90.start} – ${last90.end} · Philippine time`)
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(page).toHaveURL(/days=1(?:&|#|$)/)
  await expect(page.locator('.dashboard-filter-context')).toHaveText(`${source.filter.today} – ${source.filter.today} · Philippine time`)
  await page.getByRole('button', { name: 'Last 90 Days', exact: true }).click()
  await expect(page.locator('.dashboard-filter > .active-filter-banner')).toHaveCount(0)
  await expect(page.locator('body')).toHaveAttribute('data-test-dashboard-document', 'same')
  await page.locator('.analytics-chart-links summary').click()
  const statusRecordLink = page.locator('[data-chart-status-link]').first()
  await expect(statusRecordLink).toHaveAttribute('href', /created_scope=period/)
  await expect(statusRecordLink).toHaveAttribute('href', /dashboard_filter=1/)
  await expect(statusRecordLink).toHaveAttribute('href', /dashboard_kpi=orders_by_status/)
  const statusResponse = await page.request.get(await statusRecordLink.getAttribute('href') || '')
  expect(statusResponse.ok()).toBeTruthy()
  const statusPage = await statusResponse.text()
  expect(statusPage).toContain('Current status · orders created during selected period')
  expect(statusPage).toContain('class="dashboard-kpi-filter active-filter-banner"')

  await page.getByRole('button', { name: 'Custom Date Range' }).click()
  const filter = page.getByRole('dialog', { name: 'Custom Date Range' })
  await filter.getByLabel('From', { exact: true }).fill(source.filter.today)
  await filter.getByLabel('To', { exact: true }).fill('2000-01-01')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page.getByRole('alert')).toContainText('Choose an ordered date range')
  await filter.getByLabel('From', { exact: true }).fill('2000-01-01')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/days=custom/)
  await expect(page.locator('[data-analytics-orders-label]')).toHaveText('Orders · selected period')
  await expect(page.locator('[data-analytics-value=period_orders]')).toHaveText('0')
  await expect(page.locator('[data-analytics-value=revenue]')).toHaveText(formatPeso(0))
  await expect(page.locator('[data-analytics-value=avg_order]')).toHaveText(formatPeso(null))
  await expect(value(page, 'period_orders')).toHaveText('0')
  await expect(value(page, 'new_customers')).toHaveText('0')
  await expect(page.getByRole('img', { name: 'Orders per day' })).toBeHidden()
  await expect(page.getByRole('img', { name: 'Order status distribution' })).toBeHidden()
  await expect(page.locator('[data-chart="status"] .analytics-empty')).toHaveText('No current orders in this period.')
  await page.goBack()
  await expect(page.getByRole('button', { name: 'Last 90 Days' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('img', { name: 'Orders per day' })).toBeVisible()
  await page.goForward()
  await expect(page.locator('[data-analytics-value=period_orders]')).toHaveText('0')
  await page.getByRole('button', { name: 'Reset' }).click()
  await expect(page).toHaveURL(/days=1(?:&|#)/)
  await expect(page.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.dashboard-filter-context')).toHaveText(`${source.filter.today} – ${source.filter.today} · Philippine time`)
  await expect(page.locator('[data-analytics-value=period_orders]')).toHaveText('28')
  await page.reload()
  await expect(page.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.dashboard-filter-context')).toHaveText(`${source.filter.today} – ${source.filter.today} · Philippine time`)
  const overallResponse = await page.request.get('/dashboard/admin/data?days=overall')
  expect(overallResponse.ok()).toBeTruthy()
  const overallData = await overallResponse.json()
  expect(overallData.dashboard.filter.params.days).toBe('overall')
  await page.getByRole('button', { name: 'Overall', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Overall', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(/days=overall/)
  await expect(value(page, 'period_orders')).toHaveText(String(overallData.charts.summary.orders))
  await expect(page.locator('[data-metric=period_orders] .dashboard-metric-trend')).toContainText('All-time total')
  await expect(page.locator('[data-metric=period_orders] .dashboard-metric-trend')).toHaveAttribute('data-tone', 'neutral')
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Custom Date Range' }).click()
  await expect(page.getByRole('dialog', { name: 'Custom Date Range' }).getByLabel('From', { exact: true })).toHaveValue(source.filter.today)
  await expect(page.getByRole('dialog', { name: 'Custom Date Range' }).getByLabel('To', { exact: true })).toHaveValue(source.filter.today)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Last 30 Days', exact: true }).click()
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(page).toHaveURL(/days=1(?:&|#)/)
  await expect(page.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.dashboard-filter-context')).toHaveText(`${source.filter.today} – ${source.filter.today} · Philippine time`)
  await page.getByRole('button', { name: 'Last 7 Days', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Last 7 Days' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('navigation', { name: 'Business Activity period' })).toHaveCount(0)

  const chart = page.getByRole('img', { name: 'Orders per day' })
  const point = await chart.evaluate(canvas => {
    const { Chart } = window as unknown as {
      Chart: { getChart(element: Element): { getDatasetMeta(index: number): { data: { x: number; y: number }[] } } }
    }
    const bar = Chart.getChart(canvas).getDatasetMeta(0).data.at(-1)!
    return { x: bar.x, y: bar.y + 5 }
  })
  await chart.click({ position: point })
  await expect(page).toHaveURL(/days=custom/)
  await expect(page.locator('[data-orders-announcement]')).toContainText('28 matching orders loaded.')
  await page.goto('/dashboard/admin?days=7')

  await page.locator('[data-metric=period_orders]').click()
  await expect(page.locator('.dashboard-kpi-filter')).toContainText('Orders Created')
  await expect(page.locator('[data-orders-announcement]')).toContainText('28 matching orders loaded.')
  await expect(page.locator('.mo-rows tr')).toHaveCount(15)
  await page.getByRole('link', { name: 'Next', exact: true }).click()
  await expect(page.locator('.mo-rows tr')).toHaveCount(13)
  await page.getByRole('searchbox', { name: 'Search Orders' }).fill('Customer 00')
  await expect(page.locator('[data-orders-announcement]')).toContainText('1 matching orders loaded.')
  await expect(page.locator('.mo-rows tr')).toHaveCount(1)
  await page.goto('/dashboard/admin?days=7')
  await page.locator('[data-metric=revenue]').click()
  await expect(page.locator('.dashboard-kpi-filter')).toContainText('Revenue Collected')
  await expect(page.locator('.payment-records-table tbody tr').first()).toBeVisible()

  await page.goto('/dashboard/admin?days=7')
  await page.locator('a[data-metric="new_customers"]').click()
  await expect(page).toHaveURL(/\/orders\/customers\?.*scope=created/)
})

test('all linked KPI datasets use the same action-free records layout', async ({ page }) => {
  test.setTimeout(120000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await signIn(page)
  await page.getByRole('button', { name: 'Last 7 Days', exact: true }).click()
  await expect(page).toHaveURL(/days=7(?:&|#|$)/)
  const links = await page.locator('a[data-metric]').evaluateAll(cards =>
    cards.map(card => ({ key: (card as HTMLElement).dataset.metric, href: (card as HTMLAnchorElement).href })))
  expect(links.map(link => link.key)).toEqual(expect.arrayContaining([
    'period_orders', 'new_customers', 'revenue', 'owing_total', 'pending', 'processing', 'ready', 'owing_count',
  ]))
  for (const [index, link] of links.entries()) {
    await page.setViewportSize({ width: [320, 390, 768, 1024, 1440, 1920][index % 6], height: 900 })
    const response = await page.goto(link.href)
    expect(response?.status(), link.key).toBe(200)
    if (link.key === 'new_customers') {
      await expect(page).toHaveURL(/\/orders\/customers\?.*scope=created/)
      await expect(page.getByText(/matching customers/)).toBeVisible()
      continue
    }
    const records = page.locator('.dashboard-records')
    await expect(records.getByRole('table')).toBeVisible()
    await expect(records.getByRole('columnheader', { name: /^actions?$/i })).toHaveCount(0)
    await expect(records.locator('.dashboard-records-footer')).toContainText(/Showing 1–\d+ of \d+ records/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(page.getByRole('link', { name: 'Back to Dashboard' })).toHaveAttribute('href', /days=7(?:&|#|$)/)
    await expect(records.locator('a.dashboard-record-primary').first()).toHaveAttribute('href', /^\/orders\/LX-/)
    if (['processing', 'ready'].includes(link.key)) {
      await expect(records.getByLabel('Laundry status', { exact: true })).toHaveCount(0)
    }
    const next = records.getByRole('link', { name: 'Next', exact: true })
    if (await next.count()) {
      await next.click()
      await expect(records.locator('.dashboard-records-footer')).toContainText('Showing 16–')
      await expect(page).toHaveURL(/dashboard_days=7/)
      await records.getByRole('link', { name: 'Previous', exact: true }).click()
      await expect(records.locator('.dashboard-records-footer')).toContainText('Showing 1–')
    }
    await records.getByLabel('Search', { exact: true }).fill('no matching account')
    await records.getByLabel('Search', { exact: true }).press('Enter')
    await expect(records.getByText('No matching records')).toBeVisible()
    await records.getByRole('link', { name: 'Reset', exact: true }).click()
    await expect(records.getByRole('table')).toBeVisible()
    await expect(page).toHaveURL(/dashboard_days=7/)
    if (link.key === 'period_orders') {
      await records.getByLabel('Rows per page').selectOption('30')
      await expect(page).toHaveURL(/per_page=30/)
      const footer = await records.locator('.dashboard-records-footer').innerText()
      const total = Number(footer.match(/of ([\d,]+) records/)?.[1].replaceAll(',', ''))
      expect(await records.locator('tbody tr').count()).toBe(Math.min(30, total))
    }
  }
  expect(errors).toEqual([])
})

test('legacy URL, collapsed export downloads and Staff restrictions', async ({ page, browser }, testInfo) => {
  test.setTimeout(60000)
  await signIn(page)
  await page.goto('/admin/analytics/?days=7')
  await expect(page).toHaveURL(/dashboard\/admin\?days=7(?:&|#).*#business-analytics$/)
  await expect(page.getByRole('button', { name: 'Last 7 Days' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Export Data', exact: true }).click()
  await expect(page.locator('#export-summary')).toContainText('will be exported')
  const csv = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download CSV' }).click()
  expect((await csv).suggestedFilename()).toMatch(/\.csv$/)
  await page.locator('#export-form input[value="xlsx"]').check()
  await expect(page.locator('#export-summary')).toContainText('will be exported')
  const excel = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download Excel (.xlsx)', exact: true }).click()
  expect((await excel).suggestedFilename()).toMatch(/\.xlsx$/)

  const staffContext = await browser.newContext({ baseURL: testInfo.project.use.baseURL })
  try {
    const staff = await staffContext.newPage()
    await signIn(staff, true)
    await expect(staff.getByRole('heading', { name: 'Staff Dashboard' })).toBeVisible()
    await expect(staff.getByRole('heading', { name: 'Analytics & Reports' })).toHaveCount(0)
    await expect(staff.locator('[data-analytics-kpi]')).toHaveCount(0)
    await expect(staff.locator('[data-metric="revenue"]')).toHaveCount(0)
    for (const path of ['/admin/analytics/', '/admin/analytics/export', '/dashboard/admin/data', '/dashboard/admin/records/revenue']) {
      expect((await staff.request.get(path)).status()).toBe(403)
    }
  } finally {
    await staffContext.close()
  }
})

test('current pickup monitoring keeps the selected range through disposal and undo', async ({ page }) => {
  test.setTimeout(60000)
  await signIn(page)
  await page.getByRole('button', { name: 'Last 7 Days' }).click()
  await expect(page).toHaveURL(/days=7(?:&|#|$)/)
  const waiting = page.getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Time left' }) })
  const readyRow = waiting.getByRole('row').filter({ hasText: 'Customer 03' })
  await expect(readyRow.getByRole('link')).toHaveAttribute('href', /^\/orders\/LX-/)
  await readyRow.getByRole('button', { name: 'Mark as Disposed', exact: true }).click()
  await expect(page).toHaveURL(/days=7(?:&|#).*#waiting-for-pickup$/)
  await expect(readyRow).toHaveCount(0)
  await page.getByRole('row').filter({ hasText: 'Customer 03' }).getByRole('button', { name: 'Undo' }).click()
  await expect(page).toHaveURL(/days=7(?:&|#).*#dashboard-disposals$/)
  await expect(readyRow).toBeVisible()
})

test('pickup queue opens as a full page with scoped filters and disposal', async ({ page }) => {
  test.setTimeout(90000)
  await signIn(page)
  const waitingHeading = page.locator('#dashboard-waiting .analytics-heading-title')
  await expect(waitingHeading.getByRole('heading', { name: 'Orders waiting for pickup' })).toBeVisible()
  await expect(waitingHeading.locator('.analytics-pill')).toContainText('waiting')
  const dashboardCount = Number(await page.locator('[data-analytics-value=waiting]').textContent())
  const dashboardTable = page.locator('#dashboard-waiting table.analytics-table')
  const dashboardTableStyle = await dashboardTable.evaluate((table) => {
    const header = table.querySelector('th')
    const cell = table.querySelector('td')
    const numericCell = table.querySelector('.analytics-num')
    const headerStyle = getComputedStyle(header!)
    const cellStyle = getComputedStyle(cell!)
    return {
      tableLayout: getComputedStyle(table).tableLayout,
      minWidth: getComputedStyle(table).minWidth,
      headerPadding: headerStyle.padding,
      headerColor: headerStyle.color,
      headerFontSize: headerStyle.fontSize,
      cellPadding: cellStyle.padding,
      cellFontSize: cellStyle.fontSize,
      numericAlignment: getComputedStyle(numericCell!).textAlign,
    }
  })
  const viewAll = page.locator('#dashboard-waiting').getByRole('link', { name: 'View all' })
  await expect(viewAll).toHaveAttribute('href', '/admin/analytics/waiting-for-pickup')
  await viewAll.click()
  await expect(page).toHaveURL(/\/admin\/analytics\/waiting-for-pickup$/)
  await expect(page.getByRole('heading', { name: 'Orders Waiting for Pickup', exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Operations')
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Orders Waiting for Pickup')
  await expect(page.getByRole('link', { name: 'Back to Dashboard' })).toBeVisible()
  const table = page.getByRole('table', { name: 'Orders waiting for pickup' })
  const fullPageTableStyle = await table.evaluate((element) => {
    const header = element.querySelector('th')
    const cell = element.querySelector('td')
    const numericCell = element.querySelector('.analytics-num')
    const headerStyle = getComputedStyle(header!)
    const cellStyle = getComputedStyle(cell!)
    return {
      tableLayout: getComputedStyle(element).tableLayout,
      minWidth: getComputedStyle(element).minWidth,
      headerPadding: headerStyle.padding,
      headerColor: headerStyle.color,
      headerFontSize: headerStyle.fontSize,
      cellPadding: cellStyle.padding,
      cellFontSize: cellStyle.fontSize,
      numericAlignment: getComputedStyle(numericCell!).textAlign,
    }
  })
  expect(fullPageTableStyle).toEqual(dashboardTableStyle)
  for (const column of ['Order', 'Customer', 'Ready', 'Time Left', 'Total', 'Risk', 'Action']) {
    await expect(table.getByRole('columnheader', { name: column, exact: true })).toBeVisible()
  }
  await expect(page.locator('.dashboard-records-footer')).toContainText(`of ${dashboardCount} orders`)
  await expect(page.locator('#waiting-sort')).toHaveValue('risk_desc')

  await page.goBack()
  await expect(page.locator('[data-analytics-kpi=waiting]')).toBeVisible()
  await page.goForward()
  await expect(page).toHaveURL(/\/admin\/analytics\/waiting-for-pickup$/)

  await page.getByRole('searchbox', { name: 'Search orders' }).fill('Customer 03')
  await page.getByRole('button', { name: 'Apply', exact: true }).click()
  await expect(page.locator('.active-filter-banner')).toContainText('Search: Customer 03')
  const matchingRow = table.locator('tbody tr').filter({ hasText: 'Customer 03' })
  await expect(matchingRow).toHaveCount(1)
  await expect(matchingRow.locator('[name=return_to]')).toHaveValue('waiting_page')
  await matchingRow.getByRole('button', { name: 'Mark as Disposed', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/analytics\/waiting-for-pickup/)
  await expect(page.locator('.active-filter-banner')).toContainText('Search: Customer 03')
  await expect(page.locator('table tbody tr').filter({ hasText: 'Customer 03' })).toHaveCount(0)

  await page.getByRole('link', { name: 'Back to Dashboard' }).click()
  const disposedRow = page.locator('#dashboard-disposals tr').filter({ hasText: 'Customer 03' })
  await expect(disposedRow.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
  await disposedRow.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.locator('#dashboard-waiting')).toContainText('Customer 03')
})

test('marked-as-disposed dashboard table opens a styled, filterable full-page view', async ({ page }) => {
  test.setTimeout(90000)
  await signIn(page)
  const readyRow = page.locator('#dashboard-waiting tbody tr').filter({ hasText: 'Customer 03' })
  const reference = await readyRow.locator('td').first().innerText()
  await readyRow.getByRole('button', { name: 'Mark as Disposed', exact: true }).click()
  await expect(page.locator('#dashboard-disposals')).toContainText(reference)
  const disposalsHeading = page.locator('#dashboard-disposals .analytics-heading-title')
  await expect(disposalsHeading.getByRole('heading', { name: 'Marked as disposed' })).toBeVisible()
  await expect(disposalsHeading.locator('.analytics-pill')).toContainText('total')

  const dashboardTable = page.locator('#dashboard-disposals table.analytics-table')
  const dashboardCountText = await page.locator('#dashboard-disposals .analytics-pill').textContent()
  const dashboardCount = Number(dashboardCountText?.match(/\d+/)?.[0] || 0)
  const tableStyle = await dashboardTable.evaluate((table) => {
    const header = table.querySelector('th')
    const cell = table.querySelector('td')
    const numericCell = table.querySelector('.analytics-num')
    const headerStyle = getComputedStyle(header!)
    const cellStyle = getComputedStyle(cell!)
    return {
      tableLayout: getComputedStyle(table).tableLayout,
      minWidth: getComputedStyle(table).minWidth,
      headerPadding: headerStyle.padding,
      headerColor: headerStyle.color,
      headerFontSize: headerStyle.fontSize,
      cellPadding: cellStyle.padding,
      cellFontSize: cellStyle.fontSize,
      numericAlignment: getComputedStyle(numericCell!).textAlign,
    }
  })
  const viewAll = page.locator('#dashboard-disposals').getByRole('link', { name: 'View all' })
  await expect(viewAll).toHaveAttribute('href', '/admin/analytics/marked-as-disposed')
  await viewAll.click()
  await expect(page).toHaveURL(/\/admin\/analytics\/marked-as-disposed$/)
  await expect(page.getByRole('heading', { name: 'Marked as Disposed', exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Marked as Disposed')
  await expect(page.getByRole('link', { name: 'Back to Dashboard' })).toBeVisible()
  const table = page.getByRole('table', { name: 'Orders marked as disposed' })
  for (const column of ['Order', 'Customer', 'Marked On', 'Total', 'Action']) {
    await expect(table.getByRole('columnheader', { name: column, exact: true })).toBeVisible()
  }
  await expect(page.locator('.dashboard-records-footer')).toContainText(`of ${dashboardCount} records`)
  expect(await table.evaluate((element) => {
    const header = element.querySelector('th')
    const cell = element.querySelector('td')
    const numericCell = element.querySelector('.analytics-num')
    const headerStyle = getComputedStyle(header!)
    const cellStyle = getComputedStyle(cell!)
    return {
      tableLayout: getComputedStyle(element).tableLayout,
      minWidth: getComputedStyle(element).minWidth,
      headerPadding: headerStyle.padding,
      headerColor: headerStyle.color,
      headerFontSize: headerStyle.fontSize,
      cellPadding: cellStyle.padding,
      cellFontSize: cellStyle.fontSize,
      numericAlignment: getComputedStyle(numericCell!).textAlign,
    }
  })).toEqual(tableStyle)
  await expect(table.getByRole('button', { name: 'Undo', exact: true }).first()).toBeVisible()

  await page.goBack()
  await expect(page.locator('#dashboard-disposals')).toBeVisible()
  await page.goForward()
  await expect(page).toHaveURL(/\/admin\/analytics\/marked-as-disposed$/)
  await page.getByRole('searchbox', { name: 'Search orders or customers' }).fill(reference)
  await page.getByRole('button', { name: 'Apply', exact: true }).click()
  await expect(page.locator('.active-filter-banner')).toContainText(`Search: ${reference}`)
  const searchedRow = page.getByRole('table', { name: 'Orders marked as disposed' }).locator('tbody tr')
  await expect(searchedRow).toHaveCount(1)
  await searchedRow.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/analytics\/marked-as-disposed/)
  await expect(page.locator('.active-filter-banner')).toContainText(`Search: ${reference}`)
  await expect(page.getByRole('table', { name: 'Orders marked as disposed' }).locator('tbody tr')).toHaveCount(0)
  await page.getByRole('link', { name: 'Back to Dashboard' }).click()
  await expect(page.locator('#dashboard-waiting')).toContainText('Customer 03')
})

test('export ranges, filters and saved columns stay independent of the dashboard', async ({ page }) => {
  await signIn(page)
  await page.getByRole('button', { name: 'Export Data', exact: true }).click()
  const form = page.locator('#export-form')
  const start = form.locator('#export-start')
  const end = form.locator('#export-end')
  const dataset = form.locator('#export-dataset')
  const activeFilters = form.locator('#export-active-filters')
  await expect(activeFilters).toBeHidden()
  const last = await end.inputValue()
  for (const days of [7, 30, 90]) {
    await form.getByRole('button', { name: `${days} days`, exact: true }).click()
    expect(Date.parse(last) - Date.parse(await start.inputValue())).toBe((days - 1) * 86_400_000)
  }
  await form.getByRole('button', { name: 'This month' }).click()
  await expect(start).toHaveValue(`${last.slice(0, 7)}-01`)
  await form.getByRole('button', { name: '7 days', exact: true }).click()
  await expect(activeFilters).toContainText('Date range:')
  await activeFilters.getByRole('button', { name: /^Remove Date range:/ }).click()
  await expect(activeFilters).toBeHidden()
  await form.getByRole('button', { name: '7 days', exact: true }).click()
  const exportStart = await start.inputValue()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(page).toHaveURL(/days=1(?:&|#|$)/)
  await expect(start).toHaveValue(exportStart)

  const statusFilter = form.locator('.export-filterset[data-dataset=orders] input[name=status]').first()
  await statusFilter.locator('xpath=..').click()
  await expect(activeFilters).toContainText('Order status:')
  await activeFilters.getByRole('button', { name: /^Remove Order status:/ }).click()
  await expect(activeFilters).toContainText('Date range:')
  await expect(activeFilters).not.toContainText('Order status:')

  await form.getByRole('button', { name: 'Clear', exact: true }).click()
  const ordersColumns = form.locator('.export-columnset[data-dataset=orders] input[name=columns]')
  await expect(ordersColumns.first()).toBeVisible()
  await ordersColumns.first().check()
  await expect(ordersColumns.and(form.locator(':checked'))).toHaveCount(1)
  for (const value of ['items', 'payments']) {
    await dataset.selectOption(value)
    await expect(activeFilters).toContainText('Records:')
    await expect(form.locator(`.export-filterset[data-dataset=${value}]`)).toBeVisible()
    await expect(form.locator('#export-summary')).toContainText('will be exported')
  }
  await dataset.selectOption('orders')
  await expect(form.locator('.export-columnset[data-dataset=orders] input:checked')).toHaveCount(1)
  await page.reload()
  await page.getByRole('button', { name: 'Export Data', exact: true }).click()
  await expect(form.locator('.export-columnset[data-dataset=orders] input:checked')).toHaveCount(1)
})

test('an open dashboard refreshes live pickup records without changing the selected period', async ({ page }) => {
  await page.clock.install()
  await signIn(page)
  await page.getByRole('button', { name: 'Last 7 Days' }).click()
  await expect(page).toHaveURL(/days=7(?:&|#|$)/)
  const row = page.locator('#dashboard-waiting tbody tr').filter({ hasText: 'Customer 03' })
  await expect(row).toBeVisible()
  const waitingMetric = page.locator('[data-analytics-value=waiting]')
  const waitingCount = Number(await waitingMetric.textContent())
  const form = row.locator('form')
  const action = (await form.getAttribute('action'))!
  const csrf = await form.locator('[name=csrf_token]').inputValue()
  const disposal = await page.request.post(action, { form: { csrf_token: csrf }, maxRedirects: 0 })
  expect(disposal.status()).toBe(302)
  await page.clock.fastForward(30_000)
  await expect(row).toHaveCount(0)
  await expect(waitingMetric).toHaveText(String(waitingCount - 1))
  await expect(page.locator('#dashboard-disposals')).toContainText('Customer 03')
  await expect(page).toHaveURL(/days=7(?:&|#|$)/)
  await expect(page.getByRole('button', { name: 'Last 7 Days' })).toHaveAttribute('aria-pressed', 'true')
  await page.locator('#dashboard-disposals tr').filter({ hasText: 'Customer 03' }).getByRole('button', { name: 'Undo' }).click()
  await expect(row).toBeVisible()

  const order = (await row.getByRole('link').getAttribute('href'))!
  const ready = Number(await value(page, 'ready').textContent())
  const chartStatus = page.locator('[data-chart-status-link="ready_for_pickup"]')
  const move = async (status: string) => {
    const response = await page.request.post(`${order}/status`, {
      form: { csrf_token: csrf, status, note: 'Dashboard refresh test' }, maxRedirects: 0,
    })
    expect(response.status()).toBe(302)
    await page.clock.fastForward(30_000)
  }
  await move('processing')
  await expect(value(page, 'ready')).toHaveText(String(ready - 1))
  await expect(chartStatus).toHaveText(`Ready for Pickup (${ready - 1})`)
  await expect(row).toHaveCount(0)
  await move('ready_for_pickup')
  await expect(value(page, 'ready')).toHaveText(String(ready))
  await expect(row).toBeVisible()
})
