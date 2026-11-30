import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page, staff = false) {
  await page.goto('/auth/login')
  await page.locator('#identifier').fill(staff ? 'staff@example.test' : 'browseradmin')
  await page.locator('#password').fill('Browser-Test-Password!42')
  await page.locator('form[data-auth-form] button[type=submit]').click()
  await expect(page.locator('#laundrix-dashboard')).toHaveAttribute('data-renderer', 'react')
}

const value = (page: Page, metric: string) => page.locator(`[data-metric="${metric}"] .dashboard-metric-value`)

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
    await expect(page.locator('.analytics-kpis, [data-analytics-kpi]')).toHaveCount(0)
    const initial = JSON.parse((await page.locator('#laundrix-dashboard-data').textContent())!)
    expect(initial.filter.params.days).toBe('1')
    expect(initial.filter.start).toBe(initial.filter.today)
    expect(initial.filter.end).toBe(initial.filter.today)
    await expect(page.locator('.dashboard-filter-context')).toHaveText(`${initial.filter.today} – ${initial.filter.today} · Philippine time`)
    await expect(page.getByRole('button', { name: 'Reset', exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Back to Dashboard', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Back to Dashboard', exact: true })).toHaveCount(0)
    await expect(page.locator('.analytics-section-heading + .analytics-activity')).toHaveCount(1)
    await expect(page.locator('[data-metric]')).toHaveCount(12)
    await expect(page.locator('.dashboard-group-heading')).toHaveCount(3)
    const financial = page.getByRole('region', { name: 'Financial Overview' }).locator('.dashboard-metrics')
    expect(await financial.evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length))
      .toBe(width >= 1200 ? 4 : width >= 600 ? 2 : 1)
    await expect(financial.locator('[data-metric=revenue] .dashboard-metric-value')).toHaveText(/^₱[\d,]+\.\d{2}$/)
    await expect(page.getByRole('region', { name: 'Dashboard date filter' })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(page.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: 'Today', exact: true })).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(page.getByRole('img', { name: 'Orders per day' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Unclaimed order prediction' })).toBeVisible()
    await expect(page.getByText('Not ready', { exact: true })).toBeVisible()
    await expect(page.locator('#export-form')).toBeHidden()
    const columns = await page.locator('.analytics-grid').evaluate(grid =>
      getComputedStyle(grid).gridTemplateColumns.split(' ').length)
    expect(columns).toBe(width >= 1024 ? 2 : 1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (width < 768) await expect(page.getByRole('navigation', { name: 'Primary mobile navigation' })).toBeVisible()
    await page.locator('.dashboard-export summary').click()
    await expect(page.locator('#export-dataset')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.locator('.dashboard-export summary').click()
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
    await expect(value(page, 'revenue')).toHaveText(expectedMetrics.revenue)
    await expect(value(page, 'avg_order')).toHaveText(expectedMetrics.avg_order)
    expect(await chartValues('#chart-orders')).toEqual(expected.charts.orders.values)
    expect(await chartValues('#chart-revenue')).toEqual(expected.charts.revenue.values)
    expect(await chartValues('#chart-services')).toEqual(expected.charts.services.values)
  }
  await expect(page.locator('body')).toHaveAttribute('data-test-dashboard-document', 'same')

  await page.getByRole('button', { name: 'Custom Date Range' }).click()
  const filter = page.getByRole('dialog', { name: 'Custom Date Range' })
  await filter.getByLabel('From', { exact: true }).fill(source.filter.today)
  await filter.getByLabel('To', { exact: true }).fill('2000-01-01')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page.getByRole('alert')).toContainText('Choose an ordered date range')
  await filter.getByLabel('From', { exact: true }).fill('2000-01-01')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/days=custom/)
  await expect(value(page, 'period_orders')).toHaveText('0')
  await expect(value(page, 'revenue')).toHaveText('₱0.00')
  await expect(value(page, 'avg_order')).toHaveText('—')
  await expect(value(page, 'total_orders')).toHaveText('28')
  await expect(value(page, 'customers')).toHaveText('28')
  await expect(page.getByRole('img', { name: 'Orders per day' })).toBeHidden()
  await expect(page.getByRole('img', { name: 'Order status distribution' })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('button', { name: 'Last 90 Days' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('img', { name: 'Orders per day' })).toBeVisible()
  await page.goForward()
  await expect(value(page, 'period_orders')).toHaveText('0')
  await page.getByRole('button', { name: 'Reset' }).click()
  await expect(page).toHaveURL(/days=1(?:&|#)/)
  await expect(page.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.dashboard-filter-context')).toHaveText(`${source.filter.today} – ${source.filter.today} · Philippine time`)
  await expect(value(page, 'period_orders')).toHaveText('28')
  await page.reload()
  await expect(page.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.dashboard-filter-context')).toHaveText(`${source.filter.today} – ${source.filter.today} · Philippine time`)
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
  await expect(page.locator('.dashboard-records-count')).toContainText('28 matching orders')
  await page.getByRole('link', { name: 'Back to Dashboard' }).click()

  await page.locator('a[data-metric="period_orders"]').click()
  await expect(page.getByRole('heading', { name: 'Orders Created During Period' })).toBeVisible()
  await expect(page.locator('.dashboard-records-count')).toContainText('28 matching orders')
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(15)
  await page.getByRole('link', { name: 'Next', exact: true }).click()
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(13)
  await page.getByLabel('Search', { exact: true }).fill('Customer 00')
  await page.getByRole('combobox', { name: 'Sort' }).selectOption('oldest')
  await expect(page).toHaveURL(/sort=oldest/)
  await expect(page.locator('.dashboard-records-count')).toContainText('1 matching order')
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(1)
  await page.getByRole('link', { name: 'Back to Dashboard' }).click()
  const collected = await value(page, 'revenue').textContent()
  await page.locator('a[data-metric="revenue"]').click()
  await expect(page.locator('.dashboard-records-count')).toContainText(`Net collected ${collected}`)

  await page.getByRole('link', { name: 'Back to Dashboard' }).click()
  await page.locator('a[data-metric="customers"]').click()
  await expect(page).toHaveURL(/\/orders\/customers/)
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
    'total_orders', 'period_orders', 'today', 'customers', 'processing', 'ready',
    'awaiting_receipt', 'waiting', 'owing_count', 'owing_total', 'collected_today', 'revenue',
  ]))
  for (const [index, link] of links.entries()) {
    await page.setViewportSize({ width: [320, 390, 768, 1024, 1440, 1920][index % 6], height: 900 })
    const response = await page.goto(link.href)
    expect(response?.status(), link.key).toBe(200)
    const records = page.locator('.dashboard-records')
    await expect(records.getByRole('table')).toBeVisible()
    await expect(records.getByRole('columnheader', { name: /^actions?$/i })).toHaveCount(0)
    await expect(records.locator('.dashboard-records-footer')).toContainText(/Showing 1–\d+ of \d+ records/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(page.getByRole('link', { name: 'Back to Dashboard' })).toHaveAttribute('href', /days=7(?:&|#|$)/)
    if (link.key === 'customers') {
      await records.locator('[data-view-customer]').first().click()
      await expect(page.locator('#customerSheet')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Edit Details' })).toBeVisible()
      await page.getByRole('button', { name: 'Close customer details' }).click()
      await records.getByLabel('Sort', { exact: true }).selectOption('za')
      await expect(page).toHaveURL(/sort=za/)
    } else {
      await expect(records.locator('a.dashboard-record-primary').first()).toHaveAttribute('href', /^\/orders\/LX-/)
    }
    if (['processing', 'ready', 'waiting'].includes(link.key)) {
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
    if (link.key === 'customers' || link.key === 'period_orders') {
      await records.getByLabel('Rows per page').selectOption('30')
      await expect(records.getByRole('row')).toHaveCount(29)
      await expect(page).toHaveURL(/per_page=30/)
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
  await page.locator('.dashboard-export summary').click()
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
  await readyRow.getByText('Mark Disposed', { exact: true }).click()
  await readyRow.getByRole('button', { name: 'Confirm disposed' }).click()
  await expect(page).toHaveURL(/days=7(?:&|#).*#waiting-for-pickup$/)
  await expect(readyRow).toHaveCount(0)
  await page.getByRole('row').filter({ hasText: 'Customer 03' }).getByRole('button', { name: 'Undo' }).click()
  await expect(page).toHaveURL(/days=7(?:&|#).*#dashboard-disposals$/)
  await expect(readyRow).toBeVisible()
})

test('export ranges, filters and saved columns stay independent of the dashboard', async ({ page }) => {
  await signIn(page)
  await page.locator('.dashboard-export summary').click()
  const form = page.locator('#export-form')
  const start = form.locator('#export-start')
  const end = form.locator('#export-end')
  const dataset = form.locator('#export-dataset')
  const last = await end.inputValue()
  for (const days of [7, 30, 90]) {
    await form.getByRole('button', { name: `${days} days`, exact: true }).click()
    expect(Date.parse(last) - Date.parse(await start.inputValue())).toBe((days - 1) * 86_400_000)
  }
  await form.getByRole('button', { name: 'This month' }).click()
  await expect(start).toHaveValue(`${last.slice(0, 7)}-01`)
  await form.getByRole('button', { name: '7 days', exact: true }).click()
  const exportStart = await start.inputValue()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(page).toHaveURL(/days=1(?:&|#|$)/)
  await expect(start).toHaveValue(exportStart)

  await form.getByRole('button', { name: 'Clear', exact: true }).click()
  const ordersColumns = form.locator('.export-columnset[data-dataset=orders] input[name=columns]')
  await expect(ordersColumns.first()).toBeVisible()
  await ordersColumns.first().check()
  await expect(ordersColumns.and(form.locator(':checked'))).toHaveCount(1)
  for (const value of ['items', 'payments']) {
    await dataset.selectOption(value)
    await expect(form.locator(`.export-filterset[data-dataset=${value}]`)).toBeVisible()
    await expect(form.locator('#export-summary')).toContainText('will be exported')
  }
  await dataset.selectOption('orders')
  await expect(form.locator('.export-columnset[data-dataset=orders] input:checked')).toHaveCount(1)
  await page.reload()
  await page.locator('.dashboard-export summary').click()
  await expect(form.locator('.export-columnset[data-dataset=orders] input:checked')).toHaveCount(1)
})

test('an open dashboard refreshes live pickup records without changing the selected period', async ({ page }) => {
  await page.clock.install()
  await signIn(page)
  await page.getByRole('button', { name: 'Last 7 Days' }).click()
  await expect(page).toHaveURL(/days=7(?:&|#|$)/)
  const row = page.locator('#dashboard-waiting tbody tr').filter({ hasText: 'Customer 03' })
  await expect(row).toBeVisible()
  const waitingMetric = value(page, 'waiting')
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
